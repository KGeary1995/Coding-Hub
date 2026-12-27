import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../shared/types';
import type { NeedsYouItem } from './needs-you';
import type { ProjectCard } from './project-list';
import { addIn, computerKey, firstSaid, movedProject, needRows, NO_PROJECT, openChannel, openChannels, quietWord, readSidebar, rememberAbout, rowTitle, rowWord, showAdded, showGrid, showNew, sidebarDrawn, sidebarGroups, stageNow, stageOf, startProject, titleOf, toggleSidebar, useSidebar, withOrder } from './sidebar';
import { useWorktrees } from './projects';
import { useWorkspaceStore } from './workspace-store';

const channel = (id: string, patch: Partial<Session> = {}): Session => ({ id, title: id, config: { engine: 'shell' }, binding: { mode: 'workspace' }, status: 'exited', pid: null, runId: null, error: null, attention: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);
const card = (key: string, channels: Session[], patch: Partial<ProjectCard> = {}) => ({ key, name: key, directory: `/${key}`, open: false, channels, ...patch }) as ProjectCard;
const need = (patch: Partial<NeedsYouItem>) => ({ key: 'k', kind: 'waiting', title: 't', detail: 'd', since: null, action: 'answer', ...patch }) as NeedsYouItem;

beforeEach(() => {
  useWorkspaceStore.setState({ rootDirectory: '/alpha', sessions: [channel('a'), channel('b')], focusedSessionId: null, activeView: 'workspace', persistenceReady: true });
  useSidebar.setState({ ...readSidebar(null), project: null, elsewhere: null, drawer: false, narrow: false, changes: false });
});

describe('what the sidebar remembers', () => {
  it('reads each part by itself, so one that does not read loses only itself', () => {
    expect(readSidebar('{"shown":false,"grid":true,"finished":["a",3],"about":{"a":"x","b":1},"order":"no"}')).toEqual({ shown: false, folded: [], tucked: [], order: [], finished: ['a'], grid: true, about: { a: 'x' }, named: {}, typed: [] });
    for (const saved of [null, 'nonsense', 'null', '3']) expect(readSidebar(saved)).toMatchObject({ shown: true, grid: false, finished: [] });
  });
  it('forgets a finished channel that starts again or is closed, but never before the saved workspace is in', () => {
    useSidebar.setState({ finished: ['a', 'b'], about: { a: 'one', gone: 'x' }, named: { a: 'one', gone: 'x' }, typed: ['a', 'gone'] });
    useWorkspaceStore.setState({ persistenceReady: false, sessions: [] }); expect(useSidebar.getState().finished).toEqual(['a', 'b']);
    useWorkspaceStore.setState({ persistenceReady: true, sessions: [channel('a'), channel('b', { status: 'running' })] });
    expect(useSidebar.getState()).toEqual(expect.objectContaining({ finished: ['a'], about: { a: 'one' }, named: { a: 'one' }, typed: ['a'] }));
  });
});

describe('what the workspace shows', () => {
  it('is the channel opened, else the grid when that was chosen, else the start of a new one', () => {
    const all = [channel('a')];
    expect(stageOf('a', all, true)).toEqual({ kind: 'channel', id: 'a' }); expect(stageOf('gone', all, true)).toEqual({ kind: 'grid' }); expect(stageOf(null, all, false)).toEqual({ kind: 'new' });
  });
  it('goes from any page to the channel, the grid or a new channel, and closes the drawer', () => {
    useWorkspaceStore.setState({ activeView: 'usage' }); useSidebar.setState({ drawer: true });
    openChannel('b'); expect(stageNow()).toEqual({ kind: 'channel', id: 'b' }); expect(useWorkspaceStore.getState().activeView).toBe('workspace'); expect(useSidebar.getState().drawer).toBe(false);
    showGrid(); expect(stageNow().kind).toBe('grid'); showNew('/beta'); expect(stageNow().kind).toBe('new'); expect(useSidebar.getState().project).toBe('/beta');
    openChannel('gone'); expect(stageNow().kind).toBe('new');
  });
  it('shows a channel asked for in a narrow window instead of the changes, which stand in its place there', () => {
    useSidebar.setState({ changes: true }); openChannel('a'); expect(useSidebar.getState().changes).toBe(true);
    useSidebar.setState({ narrow: true }); openChannel('b'); expect(useSidebar.getState().changes).toBe(false);
  });
  it('shows a channel just added large, or in the grid when that is what the person looks at', () => {
    const add = (id: string) => () => useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, channel(id)] }));
    expect(showAdded(add('c'))).toBe('c'); expect(stageNow()).toEqual({ kind: 'channel', id: 'c' });
    showGrid(); expect(showAdded(add('d'))).toBe('d'); expect(stageNow().kind).toBe('grid'); expect(showAdded(() => {})).toBeNull();
  });
  it('adds a channel in another project with that folder of its own; the open project’s follows it', () => {
    const bound = (directory: string | null, id: string) => { addIn(directory, () => useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, channel(id)] }))); return useWorkspaceStore.getState().sessions.find((session) => session.id === id)!.binding; };
    expect(bound('/alpha/', 'c')).toEqual({ mode: 'workspace' }); expect(bound('/beta', 'd')).toEqual({ mode: 'independent', cwd: '/beta' }); expect(bound(null, 'e')).toEqual({ mode: 'workspace' });
  });
  it('leaves the finished channels out of the grid', () => { expect(openChannels([channel('a'), channel('b')], ['a']).map((item) => item.id)).toEqual(['b']); });
  it('is a drawer in a narrow window, whose button never changes whether a wide one has it', () => {
    toggleSidebar(); expect(sidebarDrawn(useSidebar.getState())).toBe(false); toggleSidebar();
    useSidebar.setState({ narrow: true }); expect(sidebarDrawn(useSidebar.getState())).toBe(false); toggleSidebar(); expect(sidebarDrawn(useSidebar.getState())).toBe(true); expect(useSidebar.getState().shown).toBe(true);
  });
});

describe('the projects in the sidebar', () => {
  const a = channel('a'); const b = channel('b'); const c = channel('c');
  it('lists the open one and each with a channel, in the order they first came, with a channel that waits under Needs you instead', () => {
    const cards = [card('new', [c]), card('open', [], { open: true }), card('idle', []), card('old', [a, b])];
    const groups = sidebarGroups(cards, [a, b, c], ['b'], new Set(['a']), ['old', 'open']);
    expect(groups.map((group) => group.key)).toEqual(['old', 'open', 'new']);
    expect(groups[0]).toMatchObject({ live: [], finished: [b], waiting: 1 }); expect(groups[2].live).toEqual([c]);
  });
  it('puts channels with no folder under No project, last', () => { expect(sidebarGroups([card('p', [a])], [a, b], [], new Set(), []).at(-1)).toMatchObject({ key: NO_PROJECT, name: 'No project', directory: null, live: [b] }); });
  it('adds a new project at the end of the order, and keeps the same list when there is none', () => { const order = ['x']; expect(withOrder(order, ['y', 'x', ''])).toEqual(['x', 'y']); expect(withOrder(order, ['x'])).toBe(order); });
  it('puts a project before another, or last, and keeps the place of one not listed now', () => {
    const order = ['a', 'away', 'b', 'c']; const shown = ['a', 'b', 'c'];
    expect(movedProject(order, shown, 'c', 'a')).toEqual(['c', 'a', 'away', 'b']); expect(movedProject(order, shown, 'a', 'c')).toEqual(['away', 'b', 'a', 'c']); expect(movedProject(order, shown, 'a', null)).toEqual(['away', 'b', 'c', 'a']);
    // Where it is already, before itself, or not a listed one: nothing changes.
    for (const [key, before] of [['a', 'b'], ['a', 'a'], ['c', null], ['gone', 'a'], ['a', 'gone']] as const) expect(movedProject(order, shown, key, before)).toBe(order);
    // The order may not have a new project yet.
    expect(movedProject(['a'], ['a', 'new'], 'new', 'a')).toEqual(['new', 'a']);
  });
  it('offers a new channel for the project chosen, else the open channel’s own (a copy’s is the project it came from), else the open one', () => {
    const tree = { id: 'w', repository: '/beta', directory: '/trees/w', branch: 'w', createdAt: '' }; const inTree = channel('w', { binding: { mode: 'independent', cwd: '/trees/w' } });
    expect(startProject('/chosen', inTree, '/alpha', [tree])).toBe('/chosen'); expect(startProject(null, inTree, '/alpha', [tree])).toBe('/beta'); expect(startProject(null, null, '/alpha', [])).toBe('/alpha'); expect(startProject(null, null, null, [])).toBeNull();
  });
});

describe('what Needs you lists', () => {
  const sessions = [channel('a'), channel('b')];
  it('names a channel once, and leaves an unread reply, a near limit and a finished channel in their project', () => {
    const rows = needRows([need({ key: '1', sessionId: 'a' }), need({ key: '2', sessionId: 'a', kind: 'failed' }), need({ key: '3', sessionId: 'b', kind: 'done' }), need({ key: '4', sessionId: 'b', kind: 'limit' })], sessions, []);
    expect(rows.map((row) => row.item.key)).toEqual(['1']); expect(needRows([need({ sessionId: 'a' })], sessions, ['a'])).toEqual([]);
  });
  it('has a line of its own for a task, a bot and another computer’s channel, whose id may be one of ours', () => {
    const rows = needRows([need({ key: 'task', kind: 'task-review' as NeedsYouItem['kind'], sessionId: 'a' }), need({ key: 'bot', botId: 'x' }), need({ key: 'pc', computerId: 'pc', sessionId: 'a' })], sessions, []);
    expect(rows.map((row) => row.kind)).toEqual(['other', 'other', 'other']);
  });
});

describe('a channel’s line', () => {
  it('is the name it was given, else what it is about, else its agent', () => {
    const codex = { title: 'Codex', config: { engine: 'codex' } } as Session;
    expect(rowTitle({ ...codex, title: 'Fix the date filter' }, 'about', 'Codex')).toBe('Fix the date filter'); expect(rowTitle(codex, 'Compare the logs', 'Codex')).toBe('Compare the logs'); expect(rowTitle(codex, undefined, 'Codex')).toBe('Codex');
  });
  it('says Finished only of one the person marked; one that stopped says so', () => { expect(rowWord('finished', true, true)).toBe('Finished'); expect(rowWord('finished', false, true)).toBe('Stopped'); expect(rowWord('idle', false, true)).toBe('Stopped'); expect(rowWord('idle', false, false)).toBe('Not started'); });
  it('says a state only when it tells something: a channel that is ready shows its time instead', () => {
    expect(quietWord('ready', false, true)).toBeNull(); expect(quietWord('ready', true, true)).toBe('Finished'); expect(quietWord('working', false, false)).toBe('Working'); expect(quietWord('done', false, false)).toBe('Replied'); expect(quietWord('idle', false, false)).toBe('Not started');
  });
  it('is about the first message that says something', () => { expect(firstSaid(['Proceed', 'yes', 'Fix the footer', 'Next thing'])).toBe('Fix the footer'); expect(firstSaid(['ok'])).toBe(''); });
  it('titles a message by its first line, 52 characters at most, and remembers it once', () => {
    expect(titleOf('  Fix it\nplease')).toBe('Fix it'); expect(titleOf('x'.repeat(80)).length).toBeLessThanOrEqual(52);
    expect(titleOf('[Message from Claude through the Trace connector: written by the assistant, approved by the person]\nTidy the notes\nplease')).toBe('Tidy the notes'); expect(titleOf('[Message from CH1 (a [b]): an agent, not the person]\nReview it')).toBe('Review it'); expect(titleOf('[Message from nobody')).toBe('[Message from nobody');
    rememberAbout('a', 'Fix it\nplease'); const before = useSidebar.getState(); expect(before.about.a).toBe('Fix it'); rememberAbout('a', 'Fix it'); expect(useSidebar.getState()).toBe(before);
  });
});

describe('the sidebar while another computer’s screen has the window', () => {
  it('lies over the page when asked for, and is back beside it afterwards', () => {
    useSidebar.setState({ narrow: false, whole: true, drawer: false, shown: true }); expect(sidebarDrawn(useSidebar.getState())).toBe(false);
    toggleSidebar(); expect(sidebarDrawn(useSidebar.getState())).toBe(true); expect(useSidebar.getState()).toMatchObject({ drawer: true, shown: true });
    useSidebar.setState({ whole: false, drawer: false }); expect(sidebarDrawn(useSidebar.getState())).toBe(true);
  });
});

describe('a project’s bots and another computer in the sidebar', () => {
  it('lists a project that has only a bot team, in the order it came', () => {
    const cards = [card('alpha', [], { open: true }), card('beta', []), card('gamma', [])];
    expect(sidebarGroups(cards, [], [], new Set(), ['beta', 'alpha'], new Set(['beta'])).map((group) => group.key)).toEqual(['beta', 'alpha']);
  });
  it('starts a channel on this computer again when a project’s + is pressed', () => { useSidebar.setState({ elsewhere: 'mini' }); showNew(); expect(useSidebar.getState().elsewhere).toBe('mini'); showNew('/beta'); expect(useSidebar.getState()).toMatchObject({ elsewhere: null, project: '/beta' }); });
  it('starts New channel in the project of the channel in view, not in the last one opened or chosen', () => {
    const tree = { id: 'w', repository: '/beta', directory: '/trees/w', branch: 'w', createdAt: '' }; useWorktrees.setState({ list: [tree] });
    const configs: Session['config'][] = [{ engine: 'claude' }, { engine: 'codex' }, { engine: 'gemini' }, { engine: 'shell' }] as Session['config'][];
    for (const config of configs) {
      useWorkspaceStore.setState({ rootDirectory: '/alpha', sessions: [channel('a', { config }), channel('b', { config, binding: { mode: 'independent', cwd: '/beta' } }), channel('w', { config, binding: { mode: 'independent', cwd: '/trees/w' } })] });
      // The project's own folder, and a copy of it, whose project is the one it came from.
      for (const id of ['b', 'w']) { useSidebar.setState({ project: '/gamma', elsewhere: 'mini' }); openChannel(id); showNew(); expect(useSidebar.getState()).toMatchObject({ project: '/beta', elsewhere: null }); expect(stageNow().kind).toBe('new'); }
      // The open project stays unnamed, so the start screen follows it.
      useSidebar.setState({ project: '/gamma' }); openChannel('a'); showNew(); expect(useSidebar.getState().project).toBeNull();
    }
    // Pressed again on the start screen, the project chosen there stays; from a page like Usage, it is the channel behind it.
    useSidebar.setState({ project: '/gamma' }); showNew(); expect(useSidebar.getState().project).toBe('/gamma');
    openChannel('b'); useWorkspaceStore.setState({ activeView: 'usage' }); showNew(); expect(useSidebar.getState().project).toBe('/beta');
    // A linked computer's page shows none of this computer's channels.
    openChannel('b'); useSidebar.setState({ project: null }); useWorkspaceStore.setState({ activeView: 'computer' }); showNew(); expect(useSidebar.getState().project).toBeNull();
    useWorktrees.setState({ list: [] });
  });
  it('opens New channel on a chat each time, whichever kind was looked at last', () => {
    for (const kind of ['terminal', 'table'] as const) { useSidebar.setState({ kind }); showNew(); expect(useSidebar.getState().kind).toBe('chat'); useSidebar.setState({ kind }); showNew('/beta'); expect(useSidebar.getState().kind).toBe('chat'); }
  });
  it('remembers a computer’s list apart from its finished channels', () => { expect(computerKey('a')).not.toBe(computerKey('a', true)); });
});
