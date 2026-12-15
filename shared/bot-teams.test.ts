import { describe, expect, it } from 'vitest';
import type { BotView } from './bots';
import { botDoing, botDoingKind, botTeams, countWords, memberLabel, OWN_TEAM, OWN_TEAM_NAME, teamKey, teamOf, teamWords, type TeamBot } from './bot-teams';
import { folderKey, sameFolder } from './channel-name';

const bot = (id: string, folder: BotView['folder'], state: BotView['state'] = 'idle', pending = 0): TeamBot => ({ id, folder, state, learning: { pending } });
const project = (directory: string): BotView['folder'] => ({ kind: 'project', directory });

describe('a team for each project folder', () => {
  it('puts bots whose folder is one folder in one team, whatever its case, slashes or trailing slash', () => {
    const teams = botTeams([bot('a', project('C:\\Work\\Coding-Hub')), bot('b', project('c:/work/coding-hub/')), bot('c', project('C:\\Work\\\\Coding-Hub\\'))]);
    expect(teams).toHaveLength(1); expect(teams[0].bots.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    // Named after the folder's last part, as its first bot wrote it; the key is the folder as it is compared.
    expect(teams[0]).toMatchObject({ name: 'Coding-Hub', directory: 'C:\\Work\\Coding-Hub', key: 'project:c:/work/coding-hub' });
    expect(teamKey(project('C:/WORK/Coding-Hub'))).toBe(teams[0].key); expect(folderKey('C:\\Work\\Coding-Hub\\')).toBe('c:/work/coding-hub'); expect(sameFolder('C:\\Work\\App', 'c:/work/app/')).toBe(true);
  });
  it('keeps two folders with the same last part apart: the same name, two teams', () => {
    const teams = botTeams([bot('a', project('C:/one/app')), bot('b', project('D:/two/app'))]);
    expect(teams.map((team) => [team.name, team.key])).toEqual([['app', 'project:c:/one/app'], ['app', 'project:d:/two/app']]);
  });
  it('puts every bot with a folder of its own in one group, named Not in a project', () => {
    const teams = botTeams([bot('a', { kind: 'own' }), bot('b', { kind: 'own' })]);
    expect(teams).toEqual([{ key: OWN_TEAM, name: OWN_TEAM_NAME, directory: null, bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' })], pending: 0, working: 0 }]);
    expect(OWN_TEAM_NAME).toBe('Not in a project');
    // A project bot with no folder written has no project to be in.
    expect(teamKey(project(''))).toBe(OWN_TEAM); expect(botTeams([bot('c', project(''))])[0].name).toBe(OWN_TEAM_NAME);
  });
  it('orders teams by name, whatever their case, with the own-folder group last, and keeps each team’s bots in their saved order', () => {
    const teams = botTeams([bot('solo', { kind: 'own' }), bot('z1', project('/w/zeta')), bot('a1', project('/w/Alpha')), bot('z2', project('/w/zeta/')), bot('m1', project('/w/beta')), bot('a2', project('/w/alpha'))]);
    expect(teams.map((team) => team.name)).toEqual(['Alpha', 'beta', 'zeta', OWN_TEAM_NAME]);
    expect(teams.map((team) => team.bots.map((item) => item.id))).toEqual([['a1', 'a2'], ['m1'], ['z1', 'z2'], ['solo']]);
    expect(botTeams([])).toEqual([]);
  });
  it('counts each team’s lessons waiting for approval and its bots at work', () => {
    const teams = botTeams([bot('a', project('/w/app'), 'running', 2), bot('b', project('/w/app'), 'idle', 1), bot('c', project('/w/app'), 'paused'), bot('d', { kind: 'own' }, 'running')]);
    expect(teams.map((team) => [team.name, team.bots.length, team.pending, team.working])).toEqual([['app', 3, 3, 1], [OWN_TEAM_NAME, 1, 0, 1]]);
    // A bot whose learning could not be read counts none.
    expect(botTeams([{ id: 'e', folder: { kind: 'own' }, state: 'idle' }])[0].pending).toBe(0);
  });
  it('finds a bot’s team', () => {
    const teams = botTeams([bot('a', project('/w/app')), bot('b', { kind: 'own' })]);
    expect(teamOf(teams, 'b')?.key).toBe(OWN_TEAM); expect(teamOf(teams, 'a')?.name).toBe('app'); expect(teamOf(teams, 'gone')).toBeNull();
  });
  it('writes nothing: the bots are as they were', () => {
    const bots = [bot('a', project('/w/app')), bot('b', { kind: 'own' })]; const before = JSON.stringify(bots); botTeams(bots); expect(JSON.stringify(bots)).toBe(before);
  });
});

describe('a team and a bot in words', () => {
  it('says a team’s numbers in one line, leaving out what is none', () => {
    expect(countWords(0, 'bot')).toBe('no bots'); expect(countWords(1, 'bot')).toBe('1 bot'); expect(countWords(3, 'bot')).toBe('3 bots');
    expect(teamWords({ bots: [bot('a', { kind: 'own' })], pending: 0, working: 0 })).toBe('1 bot');
    expect(teamWords({ bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' })], pending: 1, working: 1 })).toBe('2 bots, 1 working, 1 lesson waiting for approval');
    expect(teamWords({ bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' }), bot('c', { kind: 'own' })], pending: 4, working: 0 })).toBe('3 bots, 4 lessons waiting for approval');
  });
  it('says what a bot is doing in words, never by colour alone', () => {
    const view = (state: BotView['state'], more: Partial<Pick<BotView, 'paused' | 'doing'>> & { pending?: number } = {}) => ({ state, paused: more.paused ?? false, ...(more.doing ? { doing: more.doing } : {}), learning: { pending: more.pending ?? 0 } });
    expect(botDoing(view('idle'))).toBe('Ready'); expect(botDoingKind(view('idle'))).toBe('idle');
    expect(botDoing(view('running', { doing: { routineId: 'r', routine: 'Morning check' } }))).toBe('Working on Morning check'); expect(botDoing(view('running'))).toBe('Working'); expect(botDoingKind(view('running'))).toBe('working');
    expect(botDoing(view('held'))).toBe('Waiting for its chat'); expect(botDoing(view('queued'))).toBe('Waiting to start'); expect(botDoingKind(view('held'))).toBe('waiting'); expect(botDoingKind(view('queued'))).toBe('waiting');
    expect(botDoing(view('idle', { pending: 1 }))).toBe('Wants to keep a lesson'); expect(botDoing(view('idle', { pending: 3 }))).toBe('Wants to keep 3 lessons'); expect(botDoingKind(view('idle', { pending: 1 }))).toBe('needs');
    // Paused by its own switch, or with every bot (the one switch): the words say which. A run under way comes before lessons that wait.
    expect(botDoing(view('paused', { paused: true }), true)).toBe('Paused'); expect(botDoing(view('paused'), true)).toBe('Paused with every bot'); expect(botDoing(view('paused', { paused: true, pending: 2 }))).toBe('Paused'); expect(botDoingKind(view('paused'))).toBe('paused');
    expect(botDoing(view('running', { pending: 2 }))).toBe('Working');
  });
  it('names a roster button with the bot’s name, its title and what it is doing', () => {
    expect(memberLabel({ name: 'Ops', title: 'Release manager' }, 'Ready')).toBe('Ops, Release manager, Ready'); expect(memberLabel({ name: 'Ops', title: ' ' }, 'Paused')).toBe('Ops, Paused');
  });
});
