import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { botLabels, botTeams, OWN_TEAM, type TeamBot } from '../../../shared/bot-teams';
import type { Bot, BotView } from '../../../shared/bots';
import { HubError } from '../cli/engine-adapter';
import { BotTeams, BotTrash, MAX_TEAMS, type Removal } from './teams';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const setup = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-teams-')); roots.push(root); return { root, teams: new BotTeams(root, () => new Date('2026-12-15T10:00:00Z')), trash: new BotTrash(root), file: path.join(root, 'bot-teams.json') }; };
const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222'; const C = '33333333-3333-4333-8333-333333333333';
const member = (id: string, folder: BotView['folder'], name = id): TeamBot & { name: string } => ({ id, name, folder, state: 'idle' });
const project = (directory: string): BotView['folder'] => ({ kind: 'project', directory });

describe('teams’ records (bot-teams.json)', () => {
  it('reads as no records while the file is missing, and teams are still worked out from the bots’ folders', () => {
    const { teams, file } = setup();
    expect(fs.existsSync(file)).toBe(false); expect(teams.records()).toEqual([]); expect(teams.unreadable()).toBe(false); expect(teams.role(A)).toBe('teammate');
    expect(teams.paused({ folder: project('C:\\Work\\App') })).toBe(false); expect(teams.leads({ id: A, folder: project('C:\\Work\\App') })).toBe(false);
    expect(botTeams([member(A, project('C:\\Work\\App')), member(B, { kind: 'own' })], teams.records()).map((team) => [team.key, team.bots.length, team.paused, team.lead])).toEqual([['project:c:/work/app', 1, false, null], [OWN_TEAM, 1, false, null]]);
    // Nothing is written by reading.
    expect(fs.existsSync(file)).toBe(false);
  });
  it('adds to the teams worked out what only a record can say: a team with no bots, its pause and its lead', () => {
    const { teams, file } = setup();
    const empty = teams.ensure('D:\\Sites\\Academy'); expect(empty).toMatchObject({ directory: 'D:\\Sites\\Academy', paused: false, lead: null, createdAt: '2026-12-15T10:00:00.000Z' });
    teams.change('C:\\Work\\App', (team) => ({ ...team, paused: true, lead: A }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ teams: [empty, { id: expect.any(String), directory: 'C:\\Work\\App', paused: true, lead: A, createdAt: '2026-12-15T10:00:00.000Z' }], bots: {} });
    const made = botTeams([member(A, project('C:\\Work\\App')), member(B, project('C:\\Work\\App'))], teams.records());
    expect(made.map((team) => [team.name, team.bots.map((bot) => bot.id), team.paused, team.lead])).toEqual([['Academy', [], false, null], ['App', [A, B], true, A]]);
    // Membership is the bots' folders alone: a lead that is no longer in the folder reads as none, and the record is left.
    expect(botTeams([member(B, project('C:\\Work\\App')), member(A, { kind: 'own' })], teams.records()).find((team) => team.name === 'App')).toMatchObject({ lead: null, paused: true });
    // Making a record twice makes one.
    expect(teams.ensure('D:\\Sites\\Academy').id).toBe(empty.id); expect(teams.records()).toHaveLength(2);
  });
  it('takes one folder in two spellings as one team, as Windows does: case, slashes and a trailing slash aside', () => {
    const { teams } = setup(); const made = teams.ensure('C:\\Work\\Coding-Hub');
    expect(teams.ensure('c:/work/coding-hub/').id).toBe(made.id); expect(teams.records()).toHaveLength(1); expect(teams.record('C:/WORK/Coding-Hub')?.id).toBe(made.id);
    teams.change('c:/work/CODING-HUB', (team) => ({ ...team, paused: true })); expect(teams.records()).toEqual([{ ...made, paused: true }]);
    expect(teams.paused({ folder: project('C:\\WORK\\coding-hub\\') })).toBe(true); expect(teams.paused({ folder: project('C:\\Work\\Other') })).toBe(false); expect(teams.paused({ folder: { kind: 'own' } })).toBe(false);
    // A bot in either spelling is in the record's team, which keeps the folder as it was first written.
    const one = botTeams([member(A, project('c:/work/coding-hub')), member(B, project('C:\\Work\\Coding-Hub\\'))], teams.records());
    expect(one).toHaveLength(1); expect(one[0]).toMatchObject({ key: 'project:c:/work/coding-hub', paused: true }); expect(one[0].bots).toHaveLength(2);
  });
  it('tolerates a file it cannot read: teams still derive, without pauses, leads or roles, and nothing overwrites the file', () => {
    const { teams, file } = setup(); teams.change('C:\\Work\\App', (team) => ({ ...team, paused: true, lead: A })); teams.setMember(A, { role: 'reviewer' });
    for (const broken of ['{ not json', JSON.stringify({ teams: [{ id: 'x' }], bots: {} }), JSON.stringify({ teams: 'none' })]) {
      fs.writeFileSync(file, broken);
      expect(teams.unreadable()).toBe(true); expect(teams.records()).toEqual([]); expect(teams.paused({ folder: project('C:\\Work\\App') })).toBe(false); expect(teams.role(A)).toBe('teammate');
      expect(botTeams([member(A, project('C:\\Work\\App'))], teams.records())).toMatchObject([{ name: 'App', paused: false, lead: null }]);
      // A change is refused with a sentence, and the file is left as it was for the person to look at.
      expect(() => teams.ensure('C:\\Work\\App')).toThrow(HubError); expect(() => teams.setMember(A, { role: 'tester' })).toThrow(/bot-teams\.json could not be read/); expect(fs.readFileSync(file, 'utf8')).toBe(broken);
      expect(() => teams.forgetBot(A)).not.toThrow();
    }
  });
  it('drops a key a later Trace wrote rather than refusing the file', () => {
    const { teams, file } = setup(); const record = { id: A, directory: '/w/app', paused: true, lead: null, createdAt: '2026-12-15T10:00:00.000Z' };
    fs.writeFileSync(file, JSON.stringify({ teams: [{ ...record, room: 'later' }], bots: { [B]: { role: 'architect', shift: 'night' } }, rooms: {} }));
    expect(teams.unreadable()).toBe(false); expect(teams.records()).toEqual([record]); expect(teams.role(B)).toBe('teammate');
    // A file with only teams, or only bots, reads too.
    fs.writeFileSync(file, JSON.stringify({ teams: [record] })); expect(teams.records()).toEqual([record]); fs.writeFileSync(file, '{}'); expect(teams.records()).toEqual([]);
  });
  it('keeps each bot’s role, and the title it had before it led, apart from who leads (the record points at the lead)', () => {
    const { teams } = setup();
    teams.setMember(A, { role: 'reviewer' }); expect(teams.role(A)).toBe('reviewer'); expect(teams.member(A)).toEqual({ role: 'reviewer' });
    // Team lead is never a kept role: asked for, it is kept as Teammate, and the record says who leads.
    teams.setMember(B, { role: 'lead' }); expect(teams.role(B)).toBe('teammate');
    teams.setMember(A, { was: 'Release manager' }); expect(teams.member(A)).toEqual({ role: 'reviewer', was: 'Release manager' }); teams.setMember(A, { was: '' }); expect(teams.member(A)).toEqual({ role: 'reviewer', was: '' });
    teams.setMember(A, { was: null }); expect(teams.member(A)).toEqual({ role: 'reviewer' });
    teams.change('/w/app', (team) => ({ ...team, lead: A })); expect(teams.leads({ id: A, folder: project('/w/app') })).toBe(true); expect(teams.leads({ id: A, folder: project('/w/other') })).toBe(false); expect(teams.leads({ id: B, folder: project('/w/app') })).toBe(false);
    // Removed for good: its role goes and no team is led by it. Put back as they were, for an Undo.
    teams.restoreMembers({ [B]: null, [C]: { role: 'writer' } }); expect(teams.member(B)).toBeUndefined(); expect(teams.role(C)).toBe('writer');
    teams.forgetBot(A); expect(teams.member(A)).toBeUndefined(); expect(teams.record('/w/app')?.lead).toBeNull();
  });
  it('takes a team’s record out and puts it back as it was', () => {
    const { teams } = setup(); const record = teams.change('/w/app', (team) => ({ ...team, paused: true, lead: A }));
    expect(teams.remove('/W/APP/')).toEqual(record); expect(teams.records()).toEqual([]); expect(teams.remove('/w/app')).toBeNull();
    // A team added for the folder meanwhile gives way to the one brought back.
    teams.ensure('/w/app'); teams.restore(record); expect(teams.records()).toEqual([record]);
    expect(MAX_TEAMS).toBe(100);
  });
});

describe('what was removed and can still be brought back (bot-removed.json)', () => {
  const bot = (id: string, name: string) => ({ id, name, chatSessionId: `a${id.slice(1)}`, title: '', routines: [] }) as unknown as Bot;
  it('keeps a removal whole until it is taken off, and names the bot a removed chat belonged to', () => {
    const { trash, root } = setup(); expect(trash.list()).toEqual([]); expect(trash.chatOf('x')).toBeNull();
    const removal: Removal = { id: C, at: '2026-12-15T10:00:00.000Z', kind: 'team', bots: [{ bot: bot(A, 'Scout'), index: 0 }, { bot: bot(B, 'Vera'), index: 2 }], team: null, directory: '/w/app' };
    trash.add(removal); expect(trash.list()).toEqual([removal]); expect(JSON.parse(fs.readFileSync(path.join(root, 'bot-removed.json'), 'utf8')).removals[0].bots[1].bot.name).toBe('Vera');
    expect(trash.chatOf(bot(B, 'Vera').chatSessionId)).toBe('Vera'); expect(trash.chatOf(A)).toBeNull();
    expect(trash.take(A)).toBeNull(); expect(trash.take(C)).toEqual(removal); expect(trash.list()).toEqual([]); expect(trash.take(C)).toBeNull();
  });
  it('refuses to keep a removal while its file cannot be read, so nothing is removed that could not be brought back', () => {
    const { trash, root } = setup(); fs.writeFileSync(path.join(root, 'bot-removed.json'), 'broken');
    expect(() => trash.add({ id: C, at: '2026-12-15T10:00:00.000Z', kind: 'bot', bots: [{ bot: bot(A, 'Scout'), index: 0 }] })).toThrow(/bot-removed\.json could not be read/); expect(trash.chatOf('x')).toBeNull();
  });
});

describe('telling two bots of one name apart, for the phone and Discord', () => {
  it('says nothing for a name alone, the folder’s last part for the same name in two teams, and the start of the id when that does not tell them apart', () => {
    const bots = [member(A, project('C:\\Work\\App'), 'Quill'), member(B, project('D:\\Sites\\Academy'), 'quill '), member(C, project('C:\\Work\\App'), 'Vera')];
    expect([...botLabels(bots)]).toEqual([[A, 'App'], [B, 'Academy'], [C, '']]);
    const own = [member(A, { kind: 'own' }, 'Ops'), member(B, { kind: 'own' }, 'Ops'), member(C, project('/w/app'), 'Ops')];
    expect([...botLabels(own)]).toEqual([[A, '1111'], [B, '2222'], [C, 'app']]);
    expect([...botLabels([member(A, project('/w/app'), 'Ops'), member(B, project('/w/app/'), 'Ops')])]).toEqual([[A, 'app 1111'], [B, 'app 2222']]);
  });
  it('never carries a path: two folders that end alike get the id, not their parents, and a root gives no drive or separator', () => {
    // The rail names these teams "dev/app" and "prod/app", or by their whole folders: none of that leaves the computer.
    const alike = [member(A, project('C:\\Clients\\dev\\app'), 'Quill'), member(B, project('D:\\Clients\\prod\\App'), 'Quill')];
    expect(botTeams(alike).map((team) => team.name)).toEqual(['dev/app', 'prod/App']); expect([...botLabels(alike)]).toEqual([[A, 'app 1111'], [B, 'App 2222']]);
    const whole = [member(A, project('C:\\one\\app'), 'Quill'), member(B, project('D:\\one\\app'), 'Quill'), member(C, project('C:\\'), 'Quill'), member('44444444-4444-4444-8444-444444444444', project('/'), 'Quill')];
    expect(botTeams(whole).some((team) => /[\\/:]/.test(team.name))).toBe(true);
    for (const label of [...botLabels(alike).values(), ...botLabels(whole).values()]) { expect(label).not.toMatch(/[\\/:]/); expect(label).not.toMatch(/Clients|dev|prod|one/); expect(label).toBeTruthy(); }
    // A drive's root has no folder name to give: the start of the id, never the drive's letter (docs/bots.md, section 24.1).
    expect(botLabels(whole).get(C)).toBe('3333'); expect(botLabels(whole).get('44444444-4444-4444-8444-444444444444')).toBe('4444');
  });
});
