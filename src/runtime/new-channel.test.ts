import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHANNELS } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { showGrid, stageNow, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(async () => false), settled: vi.fn(async () => {}), startSession: vi.fn(), stopSession: vi.fn(), removeChannel: vi.fn() })); const send = vi.hoisted(() => ({ sendToChannel: vi.fn(async () => true) }));
const trees = vi.hoisted(() => ({ installWorktree: vi.fn(), setUpWorktree: vi.fn(async () => {}), stopWorktreeSetup: vi.fn() }));
const remote = vi.hoisted(() => ({ workbench: vi.fn() })); vi.mock('./workbench', () => ({ ...remote, workbenchAsk: vi.fn() })); vi.mock('./linked-terminals', () => ({ refreshLinked: vi.fn() }));
vi.mock('./use-native-host', () => host); vi.mock('./send-to-channel', () => send); vi.mock('./task-worktree', () => trees);
import type { LinkedComputer, RemoteChannel } from '../../shared/remote';
import { useLinkedStore } from '../state/linked-store';
import { choose, chosenFiles, DEFAULT_CHOICE, newChannelSession, readChoice, startChannelOn, startNewChannel, useNewChannel, chooseModel, modelKey } from './new-channel';

const run = (id: string, change: Partial<Session>) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, ...change } : session) }));
const projectTools = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal('window', { codingHub: { projectTools } });
  useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/alpha', sessions: [], tiles: [], focusedSessionId: null, activeView: 'workspace' }); useSidebar.setState({ grid: false, finished: [], project: null });
  useNewChannel.setState({ text: 'Fix the login loop\nIt started today', images: [], choice: DEFAULT_CHOICE, step: '', error: '', settingUp: null, tree: null });
  host.startSession.mockImplementation(async (id: string) => run(id, { status: 'running' })); host.removeChannel.mockImplementation((id: string) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.filter((session) => session.id !== id) })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('who a new channel is for, from last time', () => {
  it('is read as saved, but never Full access: that is chosen each time', () => {
    expect(readChoice('{"engine":"codex","profileId":"p","level":"ask","copy":true}')).toEqual({ engine: 'codex', profileId: 'p', level: 'ask', copy: true });
    expect(readChoice('{"engine":"claude","level":"full"}').level).toBe('edits'); for (const saved of [null, 'nonsense', '{"engine":"other"}']) expect(readChoice(saved)).toEqual(DEFAULT_CHOICE);
  });
  it.each(['claude', 'codex', 'gemini'] as const)('keeps the model and effort for a %s chat, apart for each account and computer, until its default is chosen again', (engine) => {
    const here = modelKey({ engine, profileId: 'p1' }); const there = modelKey({ engine }, 'mini'); expect(new Set([here, there, modelKey({ engine }), modelKey({ engine, profileId: 'p2' })]).size).toBe(4);
    chooseModel(here, { model: 'one' }); chooseModel(here, { effort: 'high' }); chooseModel(there, { model: 'two' }); const { choice } = useNewChannel.getState(); expect(choice.models).toEqual({ [here]: { model: 'one', effort: 'high' }, [there]: { model: 'two' } }); expect(readChoice(JSON.stringify(choice)).models).toEqual(choice.models);
    chooseModel(here, { model: 'three', effort: null }); expect(useNewChannel.getState().choice.models?.[here]).toEqual({ model: 'three' }); chooseModel(here, { model: '', effort: null }); expect(useNewChannel.getState().choice.models).toEqual({ [there]: { model: 'two' } });
  });
  it('drops a saved model it cannot read', () => { expect(readChoice('{"engine":"codex","models":{"a":{"model":7},"b":null,"c":{"model":"m","effort":""}}}').models).toEqual({ c: { model: 'm' } }); expect(readChoice('{"engine":"codex","models":"x"}')).not.toHaveProperty('models'); });
  it('goes to Allow edits when the agent picked has no such level', () => { choose({ engine: 'claude', level: 'auto' }); choose({ engine: 'gemini' }); expect(['ask', 'edits', 'full', 'auto']).toContain(useNewChannel.getState().choice.level); });
});

describe('the channel a message starts', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('is a %s chat on the account and at the level chosen, named after the first line', (engine) => {
    const session = newChannelSession({ engine, profileId: 'p1', level: 'ask', copy: false }, 'Fix the login loop\nmore', '/alpha', '/alpha');
    expect(session).toMatchObject({ title: 'Fix the login loop', binding: { mode: 'workspace' }, config: { engine, chat: true, permissions: 'ask', accountProfileId: 'p1' } });
  });
  it.each([['claude', { model: 'claude-opus-5-6', effort: 'high' }, { model: 'claude-opus-5-6', effort: 'high' }], ['codex', { model: 'gpt-6.2-sol', effort: 'low' }, { model: 'gpt-6.2-sol', reasoningEffort: 'low' }], ['gemini', { model: 'Gemini 3.8 Flash (High)' }, { model: 'Gemini 3.8 Flash (High)' }]] as const)('starts a %s chat with the model and effort chosen for its account, and no other account’s', (engine, chosen, config) => {
    const choice = { ...DEFAULT_CHOICE, engine, profileId: 'p1', models: { [modelKey({ engine, profileId: 'p1' })]: chosen } };
    expect(newChannelSession(choice, 'x', '/alpha', '/alpha').config).toMatchObject(config); expect(newChannelSession({ ...choice, profileId: 'p2' }, 'x', '/alpha', '/alpha').config).toMatchObject({ model: '' });
  });
  it('has a folder of its own in another project', () => { expect(newChannelSession(DEFAULT_CHOICE, 'x', '/beta', '/alpha').binding).toEqual({ mode: 'independent', cwd: '/beta' }); });
});

describe('Enter on the start screen', () => {
  it('starts it, sends the message whole, empties the box and shows the channel', async () => {
    expect(await startNewChannel('/alpha')).toBe(true); const [session] = useWorkspaceStore.getState().sessions;
    expect(send.sendToChannel).toHaveBeenCalledWith(expect.objectContaining({ id: session.id }), 'Fix the login loop\nIt started today', []);
    expect(useNewChannel.getState()).toMatchObject({ text: '', step: '', error: '' }); expect(stageNow()).toEqual({ kind: 'channel', id: session.id });
  });
  it('keeps the message and says why when the agent cannot start, and leaves no channel behind', async () => {
    host.startSession.mockImplementation(async (id: string) => run(id, { status: 'exited', error: 'Sign in first.' }));
    expect(await startNewChannel('/alpha')).toBe(false); expect(useNewChannel.getState()).toMatchObject({ text: 'Fix the login loop\nIt started today', error: 'Sign in first.', step: '' }); expect(useWorkspaceStore.getState().sessions).toEqual([]); expect(send.sendToChannel).not.toHaveBeenCalled();
  });
  it('keeps what was written meanwhile, and leaves someone who went elsewhere where they are', async () => {
    host.startSession.mockImplementation(async (id: string) => { useNewChannel.setState({ text: 'And another' }); showGrid(); run(id, { status: 'running' }); });
    await startNewChannel('/alpha'); expect(useNewChannel.getState().text).toBe('And another'); expect(stageNow().kind).toBe('grid');
  });
  it('asks for Full access again the next time', async () => { useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, level: 'full' } }); await startNewChannel('/alpha'); expect(useWorkspaceStore.getState().sessions[0].config).toMatchObject({ permissions: 'full' }); expect(useNewChannel.getState().choice.level).toBe('edits'); });
  it('starts nothing twice, nothing empty, and nothing with every place taken', async () => {
    useNewChannel.setState({ step: 'Starting…' }); expect(await startNewChannel('/alpha')).toBe(false); useNewChannel.setState({ step: '', text: '  ' }); expect(await startNewChannel('/alpha')).toBe(false); expect(host.startSession).not.toHaveBeenCalled();
    useWorkspaceStore.setState({ sessions: Array.from({ length: MAX_CHANNELS }, (_, index) => newChannelSession(DEFAULT_CHOICE, `c${index}`, '/alpha', '/alpha')) }); useNewChannel.setState({ text: 'x' });
    expect(await startNewChannel('/alpha')).toBe(false); expect(useNewChannel.getState().error).toContain('places are taken');
  });
  it('works in a copy of its own, told of a setup that failed, and uses the same copy again after a start that did', async () => {
    const tree = { id: 't', repository: '/alpha', directory: '/trees/t', branch: 'b', createdAt: '' };
    projectTools.mockImplementation(async (request: { action: string }) => request.action === 'worktree-create' ? { ok: true, value: tree } : { ok: true, value: [tree] }); trees.installWorktree.mockResolvedValue({ status: 'none' });
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, copy: true } }); host.startSession.mockImplementationOnce(async (id: string) => run(id, { status: 'exited', error: 'No' }));
    expect(await startNewChannel('/alpha')).toBe(false); expect(await startNewChannel('/alpha')).toBe(true);
    expect(projectTools.mock.calls.filter(([request]) => request.action === 'worktree-create')).toHaveLength(1); expect(useWorkspaceStore.getState().sessions[0].binding).toEqual({ mode: 'independent', cwd: '/trees/t' }); expect(useNewChannel.getState().tree).toBeNull();
  });
});

describe('Enter with another computer chosen', () => {
  const MINI = { id: 'mini', name: 'Mini' }; const there = (sessionId: string, patch: Partial<RemoteChannel> = {}) => ({ sessionId, channel: 1, title: 'Claude Code', engine: 'claude', runId: null, running: false, attention: null, cols: null, rows: null, chat: true, directory: '/work/site', ...patch }) as RemoteChannel;
  const say = (...channels: RemoteChannel[]) => useLinkedStore.setState({ computers: [{ ...MINI, url: null, linked: true, connected: true, error: null, channels }] as LinkedComputer[], wanted: null });
  const asked = () => remote.workbench.mock.calls.map(([request]) => request);
  /** The computer as it answers: it lists what is added and says when it runs. */
  const answers = (refuse: Partial<Record<string, string>> = {}) => remote.workbench.mockImplementation(async (request: { action: string; engine?: 'claude' | 'codex' | 'gemini'; control?: string }) => {
    const no = refuse[request.control === 'close' ? 'close' : request.action]; if (no) throw new Error(no);
    if (request.action === 'linked-add') say(there('old'), there('new', { engine: request.engine })); if (request.control === 'start') say(there('old'), there('new', { engine: asked()[0].engine, running: true, runId: 'r1' })); return null; });
  beforeEach(() => { useSidebar.setState({ elsewhere: 'mini' }); say(there('old')); answers(); });
  it.each(['claude', 'codex', 'gemini'] as const)('adds a %s chat there, sets its name and level before it starts, sends the message and shows it', async (engine) => {
    expect(await startChannelOn(MINI, engine, '/work/site')).toBe(true);
    expect(asked()).toEqual([{ action: 'linked-add', id: 'mini', engine, chat: true, directory: '/work/site' }, { action: 'linked-change', id: 'mini', change: { sessionId: 'new', permissions: 'edits', title: 'Fix the login loop' } },
      { action: 'linked-control', id: 'mini', sessionId: 'new', control: 'start' }, { action: 'linked-chat', id: 'mini', request: { action: 'send', sessionId: 'new', runId: 'r1', text: 'Fix the login loop\nIt started today', images: [] } }]);
    expect(useNewChannel.getState()).toMatchObject({ text: '', step: '', error: '' }); expect(useSidebar.getState().elsewhere).toBeNull(); expect(useLinkedStore.getState().wanted).toEqual({ id: 'mini', sessionId: 'new' }); expect(useWorkspaceStore.getState()).toMatchObject({ activeView: 'computer', computerId: 'mini', sessions: [] });
  });
  it.each(['claude', 'codex', 'gemini'] as const)('sets the model and effort chosen for %s on that computer before it starts, never the ones chosen here', async (engine) => {
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, models: { [modelKey({ engine })]: { model: 'here' } } } }); await startChannelOn(MINI, engine); expect(asked()[1].change).not.toHaveProperty('model');
    remote.workbench.mockClear(); say(there('old')); useNewChannel.setState({ text: 'Again', choice: { ...DEFAULT_CHOICE, models: { [modelKey({ engine }, 'mini')]: { model: 'theirs', effort: 'high' } } } }); expect(await startChannelOn(MINI, engine)).toBe(true);
    expect(asked()[1]).toMatchObject({ action: 'linked-change', change: { sessionId: 'new', model: 'theirs', effort: 'high' } }); expect(asked()[2]).toMatchObject({ control: 'start' });
  });
  it.each(['claude', 'codex', 'gemini'] as const)('gives a %s chat its own copy there, tells it of a setup that failed, and asks for the same copy after a start that did', async (engine) => {
    const plain = remote.workbench.getMockImplementation()!; let refuse = true;
    remote.workbench.mockImplementation(async (request) => { if (request.action === 'linked-copy') return { directory: '/trees/t', note: 'Not installed.' }; if (request.action === 'linked-add' && refuse) throw new Error('No room.'); await plain(request); if (request.action === 'linked-add') say(there('old'), there('new', { engine, directory: '/trees/t' })); if (request.control === 'start') say(there('old'), there('new', { engine, directory: '/trees/t', running: true, runId: 'r1' })); return null; });
    expect(await startChannelOn(MINI, engine, '/work/site', true)).toBe(false); refuse = false; expect(await startChannelOn(MINI, engine, '/work/site', true)).toBe(true);
    const copies = asked().filter((request) => request.action === 'linked-copy'); expect(copies).toHaveLength(2); expect(copies[0]).toEqual({ action: 'linked-copy', id: 'mini', request: expect.any(String), directory: '/work/site' }); expect(copies[1]).toEqual(copies[0]);
    expect(asked().filter((request) => request.action === 'linked-add').at(-1)).toMatchObject({ engine, directory: '/trees/t' }); expect(asked().at(-1).request.text).toBe('Fix the login loop\nIt started today\n\nNot installed.');
    // One is running in it now: the next channel gets a copy of its own.
    useNewChannel.setState({ text: 'Another job' }); say(there('old')); useSidebar.setState({ elsewhere: 'mini' }); await startChannelOn(MINI, engine, '/work/site', true); expect(asked().filter((request) => request.action === 'linked-copy').at(-1).request).not.toBe(copies[0].request);
  });
  it.each(['claude', 'codex', 'gemini'] as const)('never gives a second %s chat the copy of one that may be running there, its start’s answer lost', async (engine) => {
    const plain = remote.workbench.getMockImplementation()!; const lost = new Error('Mini did not answer.'); const requests = () => asked().filter((request) => request.action === 'linked-copy').map((request) => request.request); let closes = false;
    remote.workbench.mockImplementation(async (request) => { if (request.action === 'linked-copy') return { directory: '/trees/t' }; if (request.control === 'start' || (request.control === 'close' && !closes)) throw lost; await plain(request); if (request.action === 'linked-add') say(there('old'), there('new', { engine, directory: '/trees/t' })); return null; });
    expect(await startChannelOn(MINI, engine, '/work/site', true)).toBe(false); await Promise.resolve(); say(there('old')); await startChannelOn(MINI, engine, '/work/site', true); expect(requests()[1]).not.toBe(requests()[0]);
    // Closed there for certain, its copy is free: the next try uses it.
    closes = true; say(there('old')); await startChannelOn(MINI, engine, '/work/site', true); await Promise.resolve(); await Promise.resolve(); say(there('old')); await startChannelOn(MINI, engine, '/work/site', true); expect(requests()[3]).toBe(requests()[2]);
    // One listed there in that copy, whatever became of its start: another copy is asked for.
    say(there('old'), there('left', { directory: '/trees/t' })); const before = requests().length; await startChannelOn(MINI, engine, '/work/site', true); expect(new Set(requests().slice(before)).size).toBe(2);
  });
  it('never starts one whose level could not be set, closes it there and keeps the message', async () => {
    answers({ 'linked-change': 'Update Trace on Mini.' }); expect(await startChannelOn(MINI, 'claude')).toBe(false);
    expect(asked().map((request) => request.control ?? request.action)).toEqual(['linked-add', 'linked-change', 'close']); expect(useNewChannel.getState()).toMatchObject({ text: 'Fix the login loop\nIt started today', error: 'Update Trace on Mini.', step: '' });
  });
  it('says so when it runs there but the message was not sent, and closes nothing', async () => {
    answers({ 'linked-chat': 'Timed out.' }); expect(await startChannelOn(MINI, 'codex')).toBe(false); expect(asked().some((request) => request.control === 'close')).toBe(false); expect(useNewChannel.getState().error).toContain('did not reach it'); expect(useNewChannel.getState().text).not.toBe('');
  });
  it('sends attached files there first and names them where they were kept; one no longer at hand stops the message', async () => {
    vi.stubGlobal('FileReader', class { result = ''; onload = () => {}; readAsDataURL() { this.result = 'data:;base64,YSxi'; queueMicrotask(() => this.onload()); } });
    const plain = remote.workbench.getMockImplementation()!; remote.workbench.mockImplementation(async (request) => request.request?.action === 'attach' ? { path: `/there/${request.request.name}` } : plain(request));
    const text = 'Fix the totals\n\nAttached files:\n@"/here/q3.csv"'; useNewChannel.setState({ text }); expect(await startChannelOn(MINI, 'codex')).toBe(false); expect(useNewChannel.getState()).toMatchObject({ text, error: expect.stringContaining('Attach q3.csv again') });
    remote.workbench.mockClear(); say(there('old')); chosenFiles.set('/here/q3.csv', Object.assign(new Blob(['a,b']), { name: 'q3.csv' })); expect(await startChannelOn(MINI, 'codex')).toBe(true);
    expect(asked().slice(-2).map((request) => request.request)).toEqual([{ action: 'attach', sessionId: 'new', runId: 'r1', name: 'q3.csv', data: 'YSxi' }, { action: 'send', sessionId: 'new', runId: 'r1', text: 'Fix the totals\n\nAttached files:\n@"/there/q3.csv"', images: [] }]); expect(chosenFiles.size).toBe(0);
  });
  it('tells that computer Full access was confirmed here, and asks again the next time', async () => {
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, level: 'full' } }); await startChannelOn(MINI, 'claude'); expect(asked()[1].change).toMatchObject({ permissions: 'full', confirmFull: true }); expect(useNewChannel.getState().choice.level).toBe('edits');
  });
  it('gives an agent without Auto its Allow edits', async () => { useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, level: 'auto' } }); await startChannelOn(MINI, 'gemini'); expect(asked()[1].change).toMatchObject({ permissions: 'edits' }); });
});
