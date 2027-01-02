import fs from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotData } from '../../../shared/bots';
import type { RemoteBotAction, RemoteBots } from '../../../shared/remote';
import type { RemoteBotChat } from '../../../shared/bot-chat';
import type { ChatRequest } from '../../../shared/chat';
import { RemoteServer } from '../remote/remote-server';
import { botActionRequest, phoneTeamKey, remoteBots } from '../remote/phone-data';
import { botTeamKey, teamKey } from '../../../shared/bot-teams';

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
const data: BotData = { pausedAll: false, runnerRoutines: true, bots: [{
  id: '11111111-1111-4111-8111-111111111111', name: 'ops', title: 'Release manager', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'custom', agent: 'hermes', model: '' }, folder: { kind: 'project', directory: 'C:\\Users\\me\\secret-project' },
  instructions: 'Private instructions', facts: ['Private fact'], skills: [], apps: [{ name: 'Linear', url: 'https://mcp.linear.app/mcp' }], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 },
  chatSessionId: '22222222-2222-4222-8222-222222222222', paused: false, createdAt: '2026-12-07T00:00:00.000Z', memoryKey: 'bot-11111111', directory: 'C:\\Users\\me\\secret-project', nextAt: '2026-12-08T08:00:00.000Z', state: 'idle', routineNext: {},
  lastRun: { id: '33333333-3333-4333-8333-333333333333', botId: '11111111-1111-4111-8111-111111111111', routineId: '44444444-4444-4444-8444-444444444444', trigger: 'schedule', at: '2026-12-07T08:00:00.000Z', endedAt: '2026-12-07T08:01:00.000Z', result: 'done', note: 'Replied in the bot’s chat.' },
  routines: [{ id: '44444444-4444-4444-8444-444444444444', name: 'Morning check', instruction: 'Private routine text', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' }, target: 'chat', paused: false, checkedAt: '2026-12-07T00:00:00.000Z' }],
}] };

describe('bots on the phone', () => {
  it('shows what the Bots page shows, without settings, instructions, folders or apps', () => {
    const bots = remoteBots(data, (id) => id === 'hermes' ? 'Hermes Agent' : id);
    // Its team (docs/bots.md, section 24): a key that is a hash, and a name that is only the project folder's last part.
    const own = botTeamKey(data.bots[0]); const key = phoneTeamKey(own); expect(key).toMatch(/^t[0-9a-f]{20}$/);
    // Keyed with a secret only this run of Trace has: no hash of the folder that a paired device could work out equals it (or holds its digits), so a guessed path cannot be checked.
    const directory = data.bots[0].folder.kind === 'project' ? data.bots[0].folder.directory : '';
    for (const guess of [own, directory, directory.toLowerCase(), directory.replace(/\\/g, '/'), directory.replace(/\\/g, '/').toLowerCase(), `project:${directory}`, `trace-team\n${own}`])
      for (const algorithm of ['sha256', 'sha1', 'md5', 'sha512']) { const plain = createHash(algorithm).update(guess).digest('hex'); expect(plain.includes(key.slice(1))).toBe(false); expect(createHmac(algorithm, '').update(guess).digest('hex').includes(key.slice(1))).toBe(false); }
    expect(phoneTeamKey(own)).toBe(key); expect(phoneTeamKey('project:c:/users/me/other')).not.toBe(key);
    expect(bots).toEqual({ pausedAll: false, teams: [{ key, name: 'secret-project', paused: false, lead: null }], bots: [{ id: data.bots[0].id, name: 'ops', title: 'Release manager', avatar: { initial: 'O', color: '#4f8cff' }, agent: 'Hermes Agent', state: 'idle', paused: false, lastRun: { at: '2026-12-07T08:01:00.000Z', result: 'done', note: 'Replied in the bot’s chat.' }, nextAt: '2026-12-08T08:00:00.000Z', chatSessionId: data.bots[0].chatSessionId, routines: [{ id: data.bots[0].routines[0].id, name: 'Morning check', trigger: 'Weekdays at 08:00 (Europe/London)', paused: false }], teamKey: key, doing: 'Ready' }] });
    // Nothing of the folder but its last part: no drive, no parent folder, no separator.
    const text = JSON.stringify(bots); expect(text).not.toMatch(/Private|linear|Users|C:|\\\\|\/me\b/); expect(text.match(/secret-project/g)).toHaveLength(1);
    // A Gemini CLI bot has a chat to open, as every bot has.
    const gemini = remoteBots({ ...data, bots: [{ ...data.bots[0], engine: { engine: 'gemini', model: '' } }] }, (id) => id).bots[0];
    expect(gemini).toMatchObject({ agent: 'Gemini CLI', chatSessionId: data.bots[0].chatSessionId }); expect(gemini).not.toHaveProperty('chat');
  });

  it('tells two bots of one name apart by their team, and says when a bot is paused with its team', () => {
    // Names are a team's own (docs/bots.md, section 21): only a bot whose name another has carries its team's name; no other folder reaches a phone.
    const twin = { ...data.bots[0], id: '55555555-5555-4555-8555-555555555555', name: 'Ops', folder: { kind: 'project' as const, directory: 'D:\\Sites\\Academy' }, state: 'paused' as const, teamPaused: true as const };
    const alone = { ...data.bots[0], id: '66666666-6666-4666-8666-666666666666', name: 'Vera', folder: { kind: 'project' as const, directory: 'C:\\Users\\me\\hidden-work' } };
    const bots = remoteBots({ ...data, bots: [data.bots[0], twin, alone], teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: 'D:\\Sites\\Academy', paused: true, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] }, (id) => id).bots;
    expect(bots.map((bot) => [bot.name, bot.team, bot.teamPaused, bot.state])).toEqual([['ops', 'secret-project', undefined, 'idle'], ['Ops', 'Academy', true, 'paused'], ['Vera', undefined, undefined, 'idle']]);
    expect(JSON.stringify(bots)).not.toMatch(/hidden-work|Sites|Users/);
    // Two folders that end alike (the rail tells them apart by their parents, or their whole paths): the phone gets the last part and the start of the id, never a path; a project at a drive's root has no part to give, not its drive's letter.
    const dev = { ...data.bots[0], id: '88888888-8888-4888-8888-888888888888', name: 'Quill', folder: { kind: 'project' as const, directory: 'C:\\Clients\\acme-dev\\app' } }; const prod = { ...dev, id: '99999999-9999-4999-8999-999999999999', folder: { kind: 'project' as const, directory: 'D:\\Clients\\acme-prod\\app' } };
    const root = { ...dev, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', folder: { kind: 'project' as const, directory: 'E:\\' } };
    const alike = remoteBots({ ...data, bots: [dev, prod, root] }, (id) => id).bots; expect(alike.map((bot) => bot.team)).toEqual(['app 8888', 'app 9999', 'aaaa']);
    for (const bot of alike) { expect(bot.team).not.toMatch(/[\\/:]/); expect(JSON.stringify(bot)).not.toMatch(/Clients|acme/); }
  });

  it('groups the bots by team for a phone: each team’s name, pause and lead, never its folder (docs/bots.md, section 24)', () => {
    const bot = (id: string, name: string, directory: string | null, more: Partial<BotData['bots'][number]> = {}) => ({ ...data.bots[0], id, name, title: 'Reviewer', folder: directory ? { kind: 'project' as const, directory } : { kind: 'own' as const }, ...more });
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const hub = 'C:\\Users\\k\\Claude\\Projects\\Coding-Hub';
    const all: BotData = { ...data, bots: [bot(A, 'Vera', hub, { state: 'paused', teamPaused: true, learning: { on: true, pending: 2, offers: [] } }), bot(B, 'Scout', 'c:/users/k/claude/projects/coding-hub/', { title: 'Team lead', state: 'paused', teamPaused: true }), bot(C, 'Quill', 'D:\\Clients\\acme-dev\\app', { state: 'running', doing: { routineId: data.bots[0].routines[0].id, routine: 'Morning check' } }), bot(D, 'Tess', 'E:\\Clients\\acme-prod\\app', { secretLost: ['44444444-4444-4444-8444-444444444444'] }), bot(E, 'Solo', null)],
      teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: hub, paused: true, lead: B, createdAt: '2026-12-07T00:00:00.000Z' }, { id: '78787878-7878-4787-8787-787878787878', directory: 'F:\\Work\\Empty-Site', paused: false, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] };
    const waits = (id: string) => ({ id, kind: 'lesson' as const, status: 'pending' as const, routineId: data.bots[0].routines[0].id, routine: 'Morning check', run: null, at: '2026-12-07T08:00:00.000Z', text: 'Use the branch name.' });
    const phone = remoteBots(all, (id) => id, (botId) => botId === A ? [waits('10101010-1010-4101-8101-101010101010'), waits('20202020-2020-4202-8202-202020202020')] : []);
    // The computer's order (by name, Not in a project last); two folders that end alike get a number, never more of their path.
    expect(phone.teams!.map((team) => [team.name, team.paused, team.lead, team.own])).toEqual([['app', false, null, undefined], ['app (2)', false, null, undefined], ['Coding-Hub', true, B, undefined], ['Empty-Site', false, null, undefined], ['Not in a project', false, null, true]]);
    expect(new Set(phone.teams!.map((team) => team.key)).size).toBe(5); expect(phone.teams!.at(-1)!.key).toBe('own');
    const of = (id: string) => phone.bots.find((item) => item.id === id)!; const team = (name: string) => phone.teams!.find((item) => item.name === name)!.key;
    // One folder in two spellings is one team; each bot says its team, what it is doing in the computer's words, and what waits.
    expect([of(A).teamKey, of(B).teamKey, of(C).teamKey, of(D).teamKey, of(E).teamKey]).toEqual([team('Coding-Hub'), team('Coding-Hub'), team('app'), team('app (2)'), 'own']);
    expect([of(A).doing, of(B).doing, of(C).doing, of(D).doing, of(E).doing]).toEqual(['Paused with the team', 'Paused with the team', 'Working on Morning check', 'A routine needs a new secret', 'Ready']);
    expect([of(A).needs, of(B).needs, of(C).needs, of(D).needs, of(E).needs]).toEqual([2, undefined, undefined, 1, undefined]);
    expect(of(B).title).toBe('Team lead');
    // What is wrong with a bot is told in words, to list under Needs you; and nothing is counted that is not sent: lessons the summary counts but the list could not read are no number.
    expect(of(D).problem).toBe('A routine needs a new secret'); expect(of(A).problem).toBeUndefined(); expect(of(A).waiting).toHaveLength(2);
    const unread = remoteBots(all, (id) => id, () => []); expect(unread.bots.find((item) => item.id === A)!.needs).toBeUndefined(); expect(remoteBots(all, (id) => id).bots.find((item) => item.id === A)!.needs).toBeUndefined();
    // No folder reaches the phone: no drive, parent folder or separator, in the names, the keys or anywhere else.
    const text = JSON.stringify(phone); expect(text).not.toMatch(/Users|Claude|Projects|Clients|acme|\bWork\b|[A-Fa-f]:|\\\\|coding-hub\//);
    for (const item of phone.teams!) expect(`${item.key}${item.name}`).not.toMatch(/[\\/:]/);
  });

  it('names no team by a drive’s letter or a share’s name, and no two teams alike, a folder really named "app (2)" among them (docs/bots.md, section 24)', () => {
    const bot = (id: string, name: string, directory: string) => ({ ...data.bots[0], id: `${id.repeat(8)}-${id.repeat(4)}-4${id.repeat(3)}-8${id.repeat(3)}-${id.repeat(12)}`, name, folder: { kind: 'project' as const, directory } });
    const roots = remoteBots({ ...data, bots: [bot('a', 'Vera', 'D:\\'), bot('b', 'Tess', 'e:'), bot('c', 'Rhea', '\\\\fileserver\\clients\\'), bot('d', 'Bram', '//nas/media'), bot('e', 'Nova', '/'), bot('f', 'Quill', 'C:\\work\\d')] }, (id) => id);
    // A drive's root, a share's root and the disk's root have no last part that is a name: "Project", numbered; a folder really named d keeps its name.
    expect(roots.teams!.map((team) => team.name).sort()).toEqual(['Project', 'Project (2)', 'Project (3)', 'Project (4)', 'Project (5)', 'd']);
    expect(JSON.stringify(roots)).not.toMatch(/fileserver|clients|nas|media|[A-Za-z]:|\\\\/); for (const item of roots.bots) expect(item.team).toBeUndefined();
    // Two folders named app, and one really named "app (2)": the number passes over the name that is taken.
    const named = (directories: string[]) => { const sent = remoteBots({ ...data, bots: directories.map((directory, index) => bot('abcdef'[index], `Bot ${index}`, directory)) }, (id) => id); return directories.map((_directory, index) => sent.teams!.find((team) => team.key === sent.bots[index].teamKey)!.name); };
    expect(named(['C:\\one\\app', 'D:\\two\\app', 'E:\\three\\app (2)'])).toEqual(['app', 'app (3)', 'app (2)']);
    expect(named(['C:\\one\\app', 'D:\\two\\app', 'E:\\three\\app', 'F:\\four\\APP (2)', 'G:\\five\\app (3)'])).toEqual(['app', 'app (4)', 'app (5)', 'APP (2)', 'app (3)']);
    // The numbers go by the teams' folders, not by the order asked or shown: the same teams in another order keep theirs, and a team added after them (by its folder) moves none.
    expect(named(['D:\\two\\app', 'C:\\one\\app'])).toEqual(['app (2)', 'app']); expect(named(['C:\\one\\app', 'D:\\two\\app', 'Z:\\late\\app'])).toEqual(['app', 'app (2)', 'app (3)']);
    // What is still not fixed: a team whose folder sorts before another's of the same name takes the lower number from it.
    expect(named(['C:\\one\\app', 'D:\\two\\app', 'A:\\early\\app'])).toEqual(['app (2)', 'app (3)', 'app']);
  });

  it('sends the lessons and skills that wait: a lesson whole, to approve or dismiss; a skill without its text, to dismiss', () => {
    const lesson = { id: '10101010-1010-4101-8101-101010101010', kind: 'lesson' as const, status: 'pending' as const, routineId: data.bots[0].routines[0].id, routine: 'Morning check', run: null, at: '2026-12-07T08:00:00.000Z', text: `${'a'.repeat(299)}\n${'b'.repeat(299)}\n${'c'.repeat(299)}` };
    const skill = { id: `skill:${data.bots[0].routines[0].id}`, kind: 'skill' as const, status: 'offered' as const, routineId: data.bots[0].routines[0].id, routine: 'Morning check', run: null, at: '2026-12-07T09:00:00.000Z', text: 'Private routine text', skill: { name: 'Morning check', description: 'How ops does it.', instructions: 'Private routine text' } };
    const saved = { ...lesson, id: '20202020-2020-4202-8202-202020202020', status: 'saved' as const, text: 'Kept.' };
    const bot = remoteBots(data, (id) => id, () => [skill, lesson, saved]).bots[0];
    expect(bot.waiting).toEqual([{ kind: 'skill', id: data.bots[0].routines[0].id, routine: 'Morning check', at: '2026-12-07T09:00:00.000Z' }, { kind: 'lesson', id: lesson.id, routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: lesson.text }]);
    expect(bot.needs).toBe(2); expect(JSON.stringify(bot)).not.toMatch(/Private/);
    expect(remoteBots(data, (id) => id, () => [saved]).bots[0].waiting).toBeUndefined();
  });

  it('turns a phone’s action into the bots’ own request: a team by its key; saving a skill is never one of them', () => {
    const key = phoneTeamKey(botTeamKey(data.bots[0])); const own = { ...data.bots[0], id: '55555555-5555-4555-8555-555555555555', folder: { kind: 'own' as const } };
    expect(botActionRequest({ action: 'team-pause', team: key }, data)).toEqual({ action: 'bot-team-pause', directory: 'C:\\Users\\me\\secret-project', paused: true });
    expect(botActionRequest({ action: 'team-resume', team: key }, data)).toEqual({ action: 'bot-team-pause', directory: 'C:\\Users\\me\\secret-project', paused: false });
    // A team that has no bots yet is found by its record; one the computer does not have, and the own-folder group, are refused in words.
    const empty = { ...data, bots: [], teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: 'D:\\Sites\\Academy', paused: false, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] };
    expect(botActionRequest({ action: 'team-pause', team: phoneTeamKey(teamKey('d:/sites/academy/')) }, empty)).toEqual({ action: 'bot-team-pause', directory: 'D:\\Sites\\Academy', paused: true });
    expect(() => botActionRequest({ action: 'team-pause', team: 't00000000000000000000' }, data)).toThrow(/no longer on the computer/);
    expect(() => botActionRequest({ action: 'team-pause', team: 'own' }, { ...data, bots: [own] })).toThrow(/paused one at a time/);
    const id = '10101010-1010-4101-8101-101010101010'; const botId = data.bots[0].id; const routineId = data.bots[0].routines[0].id;
    expect(botActionRequest({ action: 'lesson-approve', botId, id }, data)).toEqual({ action: 'bot-learning-approve', botId, id });
    expect(botActionRequest({ action: 'lesson-dismiss', botId, id }, data)).toEqual({ action: 'bot-learning-dismiss', botId, id });
    expect(botActionRequest({ action: 'lesson-undismiss', botId, id }, data)).toEqual({ action: 'bot-learning-undismiss', botId, id });
    expect(botActionRequest({ action: 'skill-dismiss', botId, routineId }, data)).toEqual({ action: 'bot-skill-dismiss', botId, routineId });
    // An offered skill is saved as the Bots page saves one (the owner's decision of 2026-12-19): by `bot-skill-save`, which screens it and keeps to 20 skills.
    const skill = { name: 'Morning check', description: 'How ops does it.', instructions: 'Check the board.' };
    expect(botActionRequest({ action: 'skill-approve', botId, routineId, skill }, data)).toEqual({ action: 'bot-skill-save', botId, routineId, skill });
    // What the phone always could do is asked as before.
    expect(botActionRequest({ action: 'run', botId, routineId }, data)).toEqual({ action: 'bot-run-now', botId, routineId });
    expect(botActionRequest({ action: 'pause', botId }, data)).toEqual({ action: 'bot-pause', id: botId, paused: true });
    expect(botActionRequest({ action: 'resume-all' }, data)).toEqual({ action: 'bot-pause-all', paused: false });
  });

  it('shows what a bot learned to read, the newest 20, each at most 600 characters', () => {
    const items = Array.from({ length: 25 }, (_, index) => ({ id: `${index}`, kind: 'lesson' as const, status: 'saved' as const, routineId: 'r', routine: 'Morning check', run: null, at: '2026-12-07T08:00:00.000Z', text: index === 0 ? 'x'.repeat(700) : `Lesson ${index}` }));
    const bot = remoteBots(data, (id) => id, () => items).bots[0];
    expect(bot.learned).toHaveLength(20); expect(bot.learned![0]).toEqual({ kind: 'lesson', status: 'saved', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: 'x'.repeat(600) });
    expect(remoteBots(data, (id) => id, () => []).bots[0].learned).toBeUndefined();
    // A skill's text is instructions (an offered one's drafted from its routine's): the phone gets its kind, status and routine.
    const skills = [{ ...items[1], kind: 'skill' as const, status: 'offered' as const, text: 'Check the board.' }, { ...items[2], kind: 'skill' as const, text: 'Check the board.' }, { ...items[3], status: 'pending' as const, text: 'Use the branch name.' }];
    expect(remoteBots(data, (id) => id, () => skills).bots[0].learned).toEqual([{ kind: 'skill', status: 'offered', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z' }, { kind: 'skill', status: 'saved', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z' }, { kind: 'lesson', status: 'pending', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: 'Use the branch name.' }]);
  });

  it('lets every paired phone see bots, and only one that may start agents run or pause them', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const actions: RemoteBotAction[] = [];
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, bots: () => remoteBots(data, (id) => id), botAction: async (action) => { actions.push(action); } }, 0, '', async () => 'sent');
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    expect((await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots).bots[0].name).toBe('ops');
    const run = { action: 'run', botId: data.bots[0].id, routineId: data.bots[0].routines[0].id };
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(run) })).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(run) })).status).toBe(200);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify({ action: 'pause-all' }) })).status).toBe(200);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify({ action: 'delete', botId: data.bots[0].id }) })).status).toBe(400);
    expect(actions).toEqual([run, { action: 'pause-all' }]);
    expect((await fetch(`${base}/api/bots`)).status).toBe(401);
  });

  it('refuses a watch-only phone every write to bots on the computer (403), the team’s pause and the lessons and skills too, before its request is even read; a phone that may start agents does each, a skill’s approval too, as long as its text keeps to the Bots page’s limits (docs/bots.md, sections 24.6 and 24.9)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const actions: RemoteBotAction[] = []; const key = phoneTeamKey(botTeamKey(data.bots[0])); const botId = data.bots[0].id; const routineId = data.bots[0].routines[0].id; const id = '10101010-1010-4101-8101-101010101010';
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, bots: () => remoteBots(data, (name) => name), botAction: async (action) => { actions.push(action); if (action.action === 'team-pause' && action.team !== key) throw new (await import('../cli/engine-adapter')).HubError('TEAM_MISSING', 'This team is no longer on the computer. Refresh the list.'); } }, 0, '', async () => 'sent');
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }; const send = (body: unknown) => fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(body) });
    const writes: RemoteBotAction[] = [{ action: 'run', botId, routineId }, { action: 'pause', botId }, { action: 'resume', botId }, { action: 'pause-all' }, { action: 'resume-all' }, { action: 'team-pause', team: key }, { action: 'team-resume', team: key },
      { action: 'lesson-approve', botId, id }, { action: 'lesson-dismiss', botId, id }, { action: 'lesson-undismiss', botId, id }, { action: 'skill-dismiss', botId, routineId }, { action: 'skill-approve', botId, routineId, skill: { name: 'Morning check', description: 'How ops does it.', instructions: 'x'.repeat(20_000) } }];
    // Watch-only: it reads the teams, and every write is refused by the computer before anything reaches the bots.
    const seen = await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots; expect(seen.teams).toEqual([{ key, name: 'secret-project', paused: false, lead: null }]); expect(seen.bots[0].teamKey).toBe(key);
    for (const write of [...writes, { action: 'skill-approve', botId, routineId, skill: { name: 'x', description: 'y', instructions: 'z' } }, { action: 'team-pause', team: 'C:\\not-a-key' }, 'not even an object']) { const refused = await send(write); expect([JSON.stringify(write), refused.status]).toEqual([JSON.stringify(write), 403]); expect((await refused.json() as { error: string }).error).toMatch(/Can start and stop agents/); }
    expect(actions).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    for (const write of writes) expect([write.action, (await send(write)).status]).toEqual([write.action, 200]);
    expect(actions).toEqual(writes);
    // A skill keeps to the Bots page's schema (botSkillSchema): a name, up to 500 characters of use, up to 20,000 of text; no more fields; a skill is needed.
    const skill = { name: 'Morning check', description: 'How ops does it.', instructions: 'Check the board.' };
    for (const bad of [{ action: 'skill-approve', botId, routineId }, { action: 'skill-approve' }, { action: 'skill-approve', botId, routineId, skill: { ...skill, instructions: 'x'.repeat(20_001) } }, { action: 'skill-approve', botId, routineId, skill: { ...skill, description: 'y'.repeat(501) } }, { action: 'skill-approve', botId, routineId, skill: { ...skill, name: ' ' } }, { action: 'skill-approve', botId, routineId, skill: { ...skill, instructions: '  ' } }, { action: 'skill-approve', botId, routineId, skill: { ...skill, path: '/x' } }, { action: 'skill-approve', botId, routineId, skill, extra: 1 }])
      expect([JSON.stringify(bad).slice(0, 80), (await send(bad)).status]).toEqual([JSON.stringify(bad).slice(0, 80), 400]);
    expect(actions).toEqual(writes);
    // Checked on the computer: a team is named only by a key (never a folder), ids are ids, nothing more is taken.
    for (const bad of [{ action: 'team-pause', team: 'C:\\Users\\me\\secret-project' }, { action: 'team-pause', team: 'project:c:/users/me/secret-project' }, { action: 'team-pause' }, { action: 'team-pause', team: key, directory: 'C:\\' }, { action: 'lesson-approve', botId, id: 'nope' }, { action: 'skill-dismiss', botId, routineId, skill: { name: 'x', description: 'y', instructions: 'z' } }, { action: 'team-remove', team: key }])
      expect([JSON.stringify(bad), (await send(bad)).status]).toEqual([JSON.stringify(bad), 400]);
    // The computer's own refusal reaches the phone as a sentence.
    const gone = await send({ action: 'team-pause', team: 't00000000000000000000' }); expect(gone.status).toBe(409); expect((await gone.json() as { error: string }).error).toBe('This team is no longer on the computer. Refresh the list.');
    expect(actions).toHaveLength(writes.length + 1);
  });

  it('lets every paired phone read bots’ chats, and only one that may start agents write to one; a bot’s chat the host runs is followed and answered as a channel’s chat (docs/bots.md, section 22)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const said: { botId: string; text: string; images: number }[] = []; const chats: ChatRequest[] = []; const pushes: { title: string; botId?: string | null }[] = [];
    const chatSession = data.bots[0].chatSessionId; const list: RemoteBotChat[] = [{ botId: data.bots[0].id, sessionId: chatSession, running: true, runId: '12121212-1212-4121-8121-121212121212', busy: false, waiting: 'Approve Write: notes.txt', workspace: false, queued: 0, engine: 'custom', agentName: 'Hermes Agent' }];
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, chat: (request) => { chats.push(request); },
      botChats: () => [chatSession], botChatList: () => list, botChatSay: async (botId, text, images) => { said.push({ botId, text, images: images.length }); return {}; }, botChatName: (sessionId) => sessionId === chatSession ? { botId: data.bots[0].id, name: 'ops' } : null,
    }, 0, '', async (_push, payload) => { pushes.push(payload as { title: string; botId?: string | null }); return 'sent'; });
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    // Reading: every paired phone.
    expect(await (await fetch(`${base}/api/bot-chats`, { headers })).json()).toEqual(list);
    // Writing, from a watch-only phone: refused by the computer, before anything reaches the bot.
    const message = { botId: data.bots[0].id, text: 'What needs me?' };
    const refused = await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify(message) }); expect(refused.status).toBe(403);
    const answer = { action: 'answer', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', requestId: 'perm-1', allow: true };
    expect((await fetch(`${base}/api/chat`, { method: 'POST', headers, body: JSON.stringify(answer) })).status).toBe(403);
    expect(said).toEqual([]); expect(chats).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect(await (await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify(message) })).json()).toEqual({ ok: true });
    expect(said).toEqual([{ botId: data.bots[0].id, text: 'What needs me?', images: 0 }]);
    // A running one: answered through /api/chat with its session id, though it is no channel.
    expect((await fetch(`${base}/api/chat`, { method: 'POST', headers, body: JSON.stringify(answer) })).status).toBe(200); expect(chats).toEqual([answer]);
    expect((await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify({ botId: 'nope', text: 'x' }) })).status).toBe(400);
    // Replies that end in a bot's chat are counted for phones (a failed one, and a channel's, are not): what a phone has not read (docs/bots.md, section 24).
    const run = '12121212-1212-4121-8121-121212121212'; const done = (sessionId: string, isError = false) => server.onChat({ sessionId, runId: run, event: { type: 'done', isError, error: isError ? 'Failed.' : null } });
    done(chatSession); done(chatSession); done(chatSession, true); done('33333333-3333-4333-8333-333333333333');
    const counted = await (await fetch(`${base}/api/bot-chats`, { headers })).json() as RemoteBotChat[]; expect(counted[0].replies).toMatchObject({ count: 2 }); expect(Number.isNaN(Date.parse(counted[0].replies!.since))).toBe(false);
    // Its approval's alert names the bot and opens the phone's Bots at it.
    await fetch(`${base}/api/alerts`, { method: 'POST', headers, body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }) });
    server.onSessionEvent({ type: 'attention', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00Z' });
    for (let i = 0; i < 50 && !pushes.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pushes[0]).toMatchObject({ title: 'ops needs you', view: 'bots', botId: data.bots[0].id });
    // Its failure too: named by its bot, opening the phone's Bots at it (the phone has no channel for it).
    server.onSessionEvent({ type: 'exit', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', exitCode: 1, diagnostic: 'CLI exited with code 1.\nNot signed in' });
    for (let i = 0; i < 50 && pushes.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pushes[1]).toMatchObject({ title: 'ops’s chat stopped with an error', body: 'Not signed in (CLI exited with code 1.)', view: 'bots', botId: data.bots[0].id });
  });
});
