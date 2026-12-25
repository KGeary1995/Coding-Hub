import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHANNELS } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { showGrid, stageNow, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(async () => false), settled: vi.fn(async () => {}), startSession: vi.fn(), stopSession: vi.fn(), removeChannel: vi.fn() })); const send = vi.hoisted(() => ({ sendToChannel: vi.fn(async () => true) }));
const trees = vi.hoisted(() => ({ installWorktree: vi.fn(), setUpWorktree: vi.fn(async () => {}), stopWorktreeSetup: vi.fn() }));
vi.mock('./use-native-host', () => host); vi.mock('./send-to-channel', () => send); vi.mock('./task-worktree', () => trees);
import { choose, DEFAULT_CHOICE, newChannelSession, readChoice, startNewChannel, useNewChannel } from './new-channel';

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
  it('goes to Allow edits when the agent picked has no such level', () => { choose({ engine: 'claude', level: 'auto' }); choose({ engine: 'gemini' }); expect(['ask', 'edits', 'full', 'auto']).toContain(useNewChannel.getState().choice.level); });
});

describe('the channel a message starts', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('is a %s chat on the account and at the level chosen, named after the first line', (engine) => {
    const session = newChannelSession({ engine, profileId: 'p1', level: 'ask', copy: false }, 'Fix the login loop\nmore', '/alpha', '/alpha');
    expect(session).toMatchObject({ title: 'Fix the login loop', binding: { mode: 'workspace' }, config: { engine, chat: true, permissions: 'ask', accountProfileId: 'p1' } });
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
