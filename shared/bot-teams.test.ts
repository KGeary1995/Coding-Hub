import { describe, expect, it } from 'vitest';
import type { BotView } from './bots';
import { calledBots, copyNotes, botTeamKey, teamNames, botDoing, botDoingKind, botProblem, botTeams, botWaiting, countWords, DOING_WORD, memberLabel, OWN_TEAM, OWN_TEAM_NAME, teamDoing, teamKey, teamNeeds, teamOf, teamWords, type TeamBot } from './bot-teams';
import { folderKey, sameFolder } from './channel-name';

const bot = (id: string, folder: BotView['folder'], state: BotView['state'] = 'idle', pending = 0): TeamBot => ({ id, folder, state, learning: { pending } });
const project = (directory: string): BotView['folder'] => ({ kind: 'project', directory });

describe('a team for each project folder', () => {
  it('puts bots whose folder is one folder in one team, whatever its case, slashes or trailing slash', () => {
    const teams = botTeams([bot('a', project('C:\\Work\\Coding-Hub')), bot('b', project('c:/work/coding-hub/')), bot('c', project('C:\\Work\\\\Coding-Hub\\'))]);
    expect(teams).toHaveLength(1); expect(teams[0].bots.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    // Named after the folder's last part, as its first bot wrote it; the key is the folder as it is compared.
    expect(teams[0]).toMatchObject({ name: 'Coding-Hub', directory: 'C:\\Work\\Coding-Hub', key: 'project:c:/work/coding-hub' });
    expect(teamKey('C:/WORK/Coding-Hub')).toBe(teams[0].key); expect(folderKey('C:\\Work\\Coding-Hub\\')).toBe('c:/work/coding-hub'); expect(sameFolder('C:\\Work\\App', 'c:/work/app/')).toBe(true);
  });
  it('tells two folders that end alike apart by their parent folder, in the name the rail shows and says, and by the whole folder when that is the same too', () => {
    const teams = botTeams([bot('a', project('C:/one/app')), bot('b', project('D:\\two\\App')), bot('c', project('/w/site'))]);
    expect(teams.map((team) => [team.name, team.key])).toEqual([['one/app', 'project:c:/one/app'], ['site', 'project:/w/site'], ['two/App', 'project:d:/two/app']]);
    expect(botTeams([bot('a', project('C:/one/app')), bot('b', project('D:/one/app'))]).map((team) => team.name)).toEqual(['C:/one/app', 'D:/one/app']);
    // A name alone in the list stays short, and the own-folder group never takes part.
    expect(botTeams([bot('a', project('/w/app')), bot('b', { kind: 'own' })]).map((team) => team.name)).toEqual(['app', OWN_TEAM_NAME]);
  });
  it('keeps a project at a root a project’s team: the key is by the folder’s kind, never by an empty text', () => {
    expect(teamKey('/')).toBe('project:'); expect(teamKey('\\')).toBe('project:'); expect(teamKey('C:\\')).toBe('project:c:');
    const teams = botTeams([bot('a', project('/')), bot('b', { kind: 'own' }), bot('c', project('C:\\'))]);
    expect(teams.map((team) => [team.key, team.name, team.directory])).toEqual([['project:', '/', '/'], ['project:c:', 'C:', 'C:\\'], [OWN_TEAM, OWN_TEAM_NAME, null]]);
  });
  it('puts every bot with a folder of its own in one group, named Not in a project', () => {
    const teams = botTeams([bot('a', { kind: 'own' }), bot('b', { kind: 'own' })]);
    expect(teams).toEqual([{ key: OWN_TEAM, name: OWN_TEAM_NAME, directory: null, bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' })], paused: false, lead: null, pending: 0, offers: 0, problems: 0, working: 0 }]);
    expect(OWN_TEAM_NAME).toBe('Not in a project');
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
    // Skills offered and bots with something wrong are counted too: the rail's number is all three.
    const needy = botTeams([{ ...bot('a', project('/w/app'), 'idle', 1), learning: { pending: 1, offers: [{}, {}] } }, { ...bot('b', project('/w/app')), secretLost: ['r'] }, { ...bot('c', project('/w/app')), discord: { on: false, full: false, handoffs: false, channel: null, note: 'Its channel was deleted.', talk: true, level: 'ask', minutes: 15 } }])[0];
    expect([needy.pending, needy.offers, needy.problems, teamNeeds(needy)]).toEqual([1, 2, 2, 5]);
    expect(teamWords(needy)).toBe('3 bots, 1 lesson waiting for approval, 2 skills to review, 2 bots need you');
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
    const none = { offers: 0, problems: 0 };
    expect(teamWords({ ...none, bots: [bot('a', { kind: 'own' })], pending: 0, working: 0 })).toBe('1 bot');
    expect(teamWords({ ...none, bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' })], pending: 1, working: 1 })).toBe('2 bots, 1 working, 1 lesson waiting for approval');
    expect(teamWords({ ...none, bots: [bot('a', { kind: 'own' }), bot('b', { kind: 'own' }), bot('c', { kind: 'own' })], pending: 4, working: 0 })).toBe('3 bots, 4 lessons waiting for approval');
    expect(teamWords({ bots: [bot('a', { kind: 'own' })], pending: 0, working: 0, offers: 1, problems: 1 })).toBe('1 bot, 1 skill to review, 1 bot needs you');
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
  it('counts a skill offered with the lessons that wait, and says both', () => {
    const view = (pending: number, offers: number) => ({ state: 'idle' as const, paused: false, learning: { pending, offers: Array.from({ length: offers }, () => ({})) } });
    expect(botWaiting(view(2, 1))).toBe(3); expect(botDoingKind(view(0, 1))).toBe('needs');
    expect(botDoing(view(0, 1))).toBe('Wants to save a skill'); expect(botDoing(view(0, 2))).toBe('Wants to save 2 skills'); expect(botDoing(view(1, 1))).toBe('Wants to keep a lesson and save a skill'); expect(botDoing(view(3, 2))).toBe('Wants to keep 3 lessons and save 2 skills');
  });
  it('says in a few words what is wrong with a bot that only the person can put right, whatever else it is doing', () => {
    const discord = { on: false, full: false, handoffs: false, channel: null, note: 'Its channel was deleted in Discord.', talk: true, level: 'ask' as const, minutes: 15 };
    expect(botProblem({})).toBe(''); expect(botProblem({ runnerProblem: {}, secretLost: [], discord: { ...discord, note: null } })).toBe('');
    expect(botProblem({ discord })).toBe('Post to Discord was turned off'); expect(botProblem({ runnerProblem: { r: 'its folder is gone' }, discord })).toBe('A routine won’t run while Trace is closed'); expect(botProblem({ secretLost: ['r'], runnerProblem: { r: 'x' } })).toBe('A routine needs a new secret');
    const view = (state: BotView['state'], paused = false) => ({ state, paused, secretLost: ['r'], learning: { pending: 0 } });
    expect(botDoing(view('idle'))).toBe('A routine needs a new secret'); expect(botDoingKind(view('idle'))).toBe('needs');
    // A paused bot with something wrong is not left looking only paused; one at work says its work first, and still what is wrong.
    expect(botDoing(view('paused', true))).toBe('Paused. A routine needs a new secret'); expect(botDoingKind(view('paused', true))).toBe('needs');
    expect(botDoing(view('running'))).toBe('Working. A routine needs a new secret'); expect(botDoingKind(view('running'))).toBe('working');
    expect(botDoing({ ...view('idle'), learning: { pending: 1 } })).toBe('Wants to keep a lesson. A routine needs a new secret');
  });
  it('has one word for each state, for a roster too narrow for the sentence', () => {
    expect(DOING_WORD).toEqual({ paused: 'Paused', working: 'Working', waiting: 'Waiting', needs: 'Needs you', idle: 'Ready' });
  });
  it('names a roster button with the bot’s name, its title and what it is doing', () => {
    expect(memberLabel({ name: 'Ops', title: 'Release manager' }, 'Ready')).toBe('Ops, Release manager, Ready'); expect(memberLabel({ name: 'Ops', title: ' ' }, 'Paused')).toBe('Ops, Paused');
  });
});

describe('a team’s name outside this computer (docs/bots.md, section 24)', () => {
  it('is the last part of its folder, and nothing for a drive’s, a share’s or the disk’s root', async () => {
    const { teamLabel } = await import('./bot-teams');
    expect(teamLabel('C:\\Users\\k\\Projects\\Coding-Hub')).toBe('Coding-Hub'); expect(teamLabel('/home/k/projects/app/')).toBe('app'); expect(teamLabel('C:\\work\\d')).toBe('d'); expect(teamLabel('\\\\server\\share\\site')).toBe('site');
    // A drive's letter and a share's name say where a project is, not what it is called.
    for (const root of ['D:\\', 'D:', 'd:/', 'D', '/', '', '\\\\server\\share', '\\\\server\\share\\', '//nas/media']) expect([root, teamLabel(root)]).toEqual([root, '']);
    for (const directory of ['C:\\a:b', '/x/y:z/']) expect(teamLabel(directory)).not.toMatch(/[\\/:]/);
  });
});

describe('a team’s line in the sidebar', () => {
  const at = (...states: BotView['state'][]) => ({ paused: false, bots: states.map((state, index) => ({ id: `b${index}`, name: ['Scout', 'Vera', 'Tess'][index], state })) });
  it('says who is working, a routine or a reply, else that it is paused, else how many there are', () => {
    expect(teamDoing(at('running', 'idle'))).toBe('Scout working'); expect(teamDoing(at('running', 'idle'), false, ['b1'])).toBe('Scout and Vera working'); expect(teamDoing(at('running', 'running', 'running'))).toBe('3 working');
    expect(teamDoing(at('idle', 'idle'))).toBe('2 bots'); expect(teamDoing(at('idle'))).toBe('1 bot'); expect(teamDoing({ ...at('paused'), paused: true })).toBe('Paused'); expect(teamDoing(at('paused'), true)).toBe('Paused');
  });
});

describe('a bot in a copy of its team’s project', () => {
  const at = (id: string, name: string, directory: string, teamDirectory?: string) => ({ ...bot(id, project(directory)), name, ...(teamDirectory ? { teamDirectory } : {}) });
  it('is grouped by the main checkout the host gave, on Windows too, and the team’s folder is never the copy’s', () => {
    const bots = [at('b', 'Bram', 'C:\\Work\\App-copy', 'C:\\Work\\App'), at('a', 'Scout', 'c:/work/app/')]; const teams = botTeams(bots);
    expect(teams.map((team) => [team.key, team.name, team.directory, team.bots.length])).toEqual([['project:c:/work/app', 'App', 'C:\\Work\\App', 2]]); expect(botTeamKey(bots[0])).toBe(teams[0].key);
  });
  it('answers to its name and folder only where it shares a name, by its id too when two folders end alike, and its shown name is changed nowhere else', () => {
    const names = teamNames([at('m1', 'Vera', '/w/app'), at('c1', 'vera ', '/w/app-copy', '/w/app'), at('c2', 'Tess', '/w/app-copy', '/w/app')]); expect([...names.values()]).toEqual(['Vera', 'vera (app-copy)', 'Tess']);
    expect([...teamNames([at('1111aaaa', 'Vera', '/one/copy', '/w/app'), at('2222bbbb', 'Vera', '/two/copy', '/w/app')]).values()]).toEqual(['Vera (copy 1111)', 'Vera (copy 2222)']);
    // Two of one name in the main checkout stay as they are, and a list with nothing to change is the same list.
    const same = [at('m1', 'Vera', '/w/app'), at('m2', 'Vera', '/w/app')]; expect([...teamNames(same).values()]).toEqual(['Vera', 'Vera']); expect(calledBots(same)).toBe(same);
    expect(copyNotes([{ copyNote: 'Why.' }, {}, { copyNote: 'Why.' }])).toEqual(['Why.']);
  });
});
