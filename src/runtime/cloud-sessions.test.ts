import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudSession } from '../../shared/cloud-sessions';
import type { Session } from '../../shared/types';

const host = vi.hoisted(() => ({ startSession: vi.fn(), removeChannel: vi.fn(), closeChannel: vi.fn(async () => false), stopSession: vi.fn(), settled: vi.fn(async () => {}) })); const bench = vi.hoisted(() => ({ workbenchAsk: vi.fn(), workbench: vi.fn() }));
const trees = vi.hoisted(() => ({ installWorktree: vi.fn(async () => ({ state: 'none', command: null, summary: '' })), setUpWorktree: vi.fn(async () => {}), stopWorktreeSetup: vi.fn() }));
vi.mock('./use-native-host', () => host); vi.mock('./workbench', () => bench); vi.mock('./task-worktree', () => trees); vi.mock('./linked-terminals', () => ({ refreshLinked: vi.fn() })); vi.mock('./send-to-channel', () => ({ sendToChannel: vi.fn() }));
import { chatDrafts } from '../state/chat-store';
import { CLOUD_DEFAULT, useCloudChoice, useCloudStore } from '../state/cloud-store';
import { openChannel, openCloud, showGrid, showNew, stageNow, useSidebar } from '../state/sidebar';
import { createSession, useWorkspaceStore } from '../state/workspace-store';
import { addCloud, applyCloud, changeCloud, checkCloud, continueHere, follow, FOLLOW, removeCloud, sendCloud, startInCloud } from './cloud-sessions';
import { DEFAULT_CHOICE, useNewChannel, modelKey } from './new-channel';

const one = (change: Partial<CloudSession> = {}): CloudSession => ({ id: 'c1', engine: 'claude', remote: 'session_0123456789', url: 'https://claude.ai/code/session_0123456789', directory: '/alpha', title: 'Failing tests', createdAt: '2026-12-28T00:00:00Z', state: 'done', checkedAt: null, unread: false, items: [], ...change });
const answers = (...cloud: CloudSession[]) => ({ ok: true, value: { cloud, id: cloud[0]?.id } }); const requests = () => bench.workbenchAsk.mock.calls.map(([request]) => request as Record<string, unknown>);
const run = (id: string, change: Partial<Session>) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, ...change } : session) }));
const projectTools = vi.fn(async (request: { action: string }) => ({ ok: true, value: request.action === 'worktree-create' ? { id: 't1', directory: '/copies/t1', repository: '/alpha' } : [] }));
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.stubGlobal('window', { codingHub: { projectTools } }); chatDrafts.clear();
  useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/alpha', sessions: [], tiles: [], focusedSessionId: null, activeView: 'workspace' }); useSidebar.setState({ grid: false, finished: [], project: null, cloud: null });
  useNewChannel.setState({ text: 'Look at the tests', images: [], choice: DEFAULT_CHOICE, step: '', error: '', settingUp: null, tree: null, bare: null, cloud: true }); useCloudChoice.setState(CLOUD_DEFAULT);
  useCloudStore.setState({ here: [], sessions: [one()], loaded: true, busy: {}, errors: {}, said: {}, drafts: {}, notes: {} }); bench.workbenchAsk.mockResolvedValue(answers(one()));
  host.startSession.mockImplementation(async (id: string) => run(id, { status: 'running' })); host.removeChannel.mockImplementation((id: string) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.filter((session) => session.id !== id) })));
});
afterEach(async () => { await removeCloud('c1'); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('starting in the cloud', () => {
  it('starts a Claude Code session with the model, effort and access chosen, and shows it', async () => {
    useCloudChoice.setState({ level: 'plan', models: { claude: { model: 'opus', effort: 'high' } } }); useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, profileId: 'p1' } });
    expect(await startInCloud('/alpha')).toBe(true); expect(requests()[0]).toEqual({ action: 'cloud-start', engine: 'claude', task: 'Look at the tests', level: 'plan', model: 'opus', effort: 'high', directory: '/alpha', profileId: 'p1' });
    expect(stageNow()).toEqual({ kind: 'cloud', id: 'c1' }); expect(useNewChannel.getState()).toMatchObject({ text: '', cloud: false, step: '' });
  });
  it('starts a Codex task in the project’s environment, and asks for one that is missing', async () => {
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, engine: 'codex' } }); expect(await startInCloud('/alpha')).toBe(false); expect(useNewChannel.getState().error).toContain('environment'); expect(requests()).toEqual([]);
    useCloudChoice.setState({ environments: { '/alpha': 'website' } }); expect(await startInCloud('/alpha')).toBe(true); expect(requests()[0]).toEqual({ action: 'cloud-start-codex', task: 'Look at the tests', environment: 'website', directory: '/alpha' });
  });
  it('starts Gemini’s in a terminal channel with its model and access, never a chat', async () => {
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, engine: 'gemini' } }); useCloudChoice.setState({ level: 'auto', models: { gemini: { model: 'gemini-4-neon-high' } } });
    expect(await startInCloud('/alpha')).toBe(true); const [session] = useWorkspaceStore.getState().sessions;
    expect(host.startSession).toHaveBeenCalledWith(session.id, { cloud: { engine: 'gemini', model: 'gemini-4-neon-high', level: 'edits', prompt: 'Look at the tests' } }); expect('chat' in session.config && session.config.chat).toBeFalsy(); expect(stageNow()).toEqual({ kind: 'channel', id: session.id });
  });
  it('gives a Gemini session on its default no model chosen for a chat on this computer', async () => {
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, engine: 'gemini', models: { [modelKey({ engine: 'gemini' })]: { model: 'chosen-here' } } } }); useCloudChoice.setState({ models: {} }); expect(await startInCloud('/alpha')).toBe(true);
    expect(useWorkspaceStore.getState().sessions[0].config).toMatchObject({ engine: 'gemini', model: '' }); expect(host.startSession.mock.calls[0][1].cloud).not.toHaveProperty('model');
  });
  it('keeps the message and says why when it does not start', async () => {
    bench.workbenchAsk.mockResolvedValue({ ok: false, error: { code: 'CLOUD_TRUST', message: 'Answer it there.' } }); expect(await startInCloud('/alpha')).toBe(false); expect(useNewChannel.getState()).toMatchObject({ text: 'Look at the tests', error: 'Answer it there.', step: '', cloud: true });
    useNewChannel.setState({ choice: { ...DEFAULT_CHOICE, engine: 'gemini' } }); host.startSession.mockImplementation(async (id: string) => run(id, { status: 'exited', error: 'The cloud terminal was cancelled.' })); expect(await startInCloud('/alpha')).toBe(false); expect(useWorkspaceStore.getState().sessions).toEqual([]);
  });
  it('lists one started elsewhere by its link', async () => { expect(await addCloud('https://claude.ai/code/session_0123456789', '/alpha')).toBe(true); expect(stageNow().kind).toBe('cloud'); });
});

describe('a session in the cloud', () => {
  it('shows a message sent until a read brings it back, and is read again until it has answered', async () => {
    useCloudStore.setState({ drafts: { c1: 'Go on' } }); bench.workbenchAsk.mockResolvedValue(answers(one({ state: 'working' }))); expect(await sendCloud('c1', 'Go on')).toBe(true);
    expect(useCloudStore.getState()).toMatchObject({ said: { c1: ['Go on'] }, drafts: { c1: '' } }); expect(requests()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(FOLLOW[0] * 1000); expect(requests().at(-1)).toEqual({ action: 'cloud-check', id: 'c1' }); expect(useCloudStore.getState().said.c1).toEqual(['Go on']);
    bench.workbenchAsk.mockResolvedValue(answers(one({ items: [{ kind: 'user', text: 'Go on', at: null }, { kind: 'assistant', text: 'Done', at: null }] }))); await vi.advanceTimersByTimeAsync(FOLLOW[1] * 1000); expect(useCloudStore.getState().said.c1).toBeUndefined();
    const reads = requests().length; await vi.advanceTimersByTimeAsync(3_600_000); expect(requests()).toHaveLength(reads);
  });
  it('knows a long message again of which only the start is read back, and no other', async () => {
    const long = `Do this:\n\n${'step '.repeat(900).trim()}`; const check = async (text: string) => { bench.workbenchAsk.mockResolvedValue(answers(one({ items: [{ kind: 'user', text, at: null }] }))); await checkCloud('c1'); return useCloudStore.getState().said.c1; };
    useCloudStore.setState({ said: { c1: [long] } }); for (const other of ['Do that: step\n… The rest is on claude.ai.', 'Do this:', '… The rest is on claude.ai.']) expect(await check(other), other).toEqual([long]);
    expect(await check(`Do this:\n\n${'step '.repeat(300)}\n… The rest is on claude.ai.`)).toBeUndefined();
  });
  it('is not read forever: a session that never answers is left after the last of them', async () => { bench.workbenchAsk.mockResolvedValue(answers(one({ state: 'working' }))); follow('c1'); await vi.advanceTimersByTimeAsync(3_600_000); expect(requests()).toHaveLength(FOLLOW.length); });
  it('lets what the person asks for wait for a read under way, and never drops it', async () => {
    const waits: ((answer: unknown) => void)[] = []; bench.workbenchAsk.mockImplementation(() => new Promise((resolve) => waits.push(resolve))); const read = checkCloud('c1', true); await vi.advanceTimersByTimeAsync(0); const applied = applyCloud('c1'); await vi.advanceTimersByTimeAsync(0);
    expect(requests().map((request) => request.action)).toEqual(['cloud-check']); expect(useCloudStore.getState().busy.c1).toBe('applying'); expect(await checkCloud('c1', true)).toBeNull();
    waits[0]({ ok: false, error: { code: 'CLOUD_READ', message: 'Not read.' } }); await read; await vi.advanceTimersByTimeAsync(0); expect(requests().map((request) => request.action)).toEqual(['cloud-check', 'cloud-apply']); expect(useCloudStore.getState()).toMatchObject({ busy: { c1: 'applying' }, errors: { c1: '' } });
    waits[1]({ ok: true, value: { cloud: [one()], said: 'Applied' } }); await applied; expect(useCloudStore.getState()).toMatchObject({ notes: { c1: 'Applied' } }); expect(useCloudStore.getState().busy.c1).toBeUndefined(); bench.workbenchAsk.mockResolvedValue(answers(one()));
  });
  it('keeps the message when it did not arrive, with why', async () => {
    useCloudStore.setState({ drafts: { c1: 'Go on' } }); bench.workbenchAsk.mockResolvedValue({ ok: false, error: { code: 'CLOUD_SEND', message: 'It is archived.' } }); expect(await sendCloud('c1', 'Go on')).toBe(false); expect(useCloudStore.getState()).toMatchObject({ drafts: { c1: 'Go on' }, errors: { c1: 'It is archived.' }, said: {} });
  });
  it('is asked for another model or effort, and never for the model’s own effort', async () => { await changeCloud('c1', { model: 'opus', effort: null }); expect(requests()[0]).toEqual({ action: 'cloud-model', id: 'c1', model: 'opus' }); await changeCloud('c1', { effort: null }); expect(requests()).toHaveLength(1); });
  it('does one thing at a time', async () => { let done!: (value: unknown) => void; bench.workbenchAsk.mockReturnValueOnce(new Promise((resolve) => { done = resolve; })); const first = checkCloud('c1'); expect(await checkCloud('c1')).toBeNull(); expect(requests()).toHaveLength(1); done(answers(one())); await first; });
});

describe('Continue on this computer', () => {
  it('opens a chat in its own copy, with the session’s model, effort and access, without the shared rules first', async () => {
    expect(await continueHere(one({ model: 'opus', effort: 'high', level: 'plan', profileId: undefined }))).toBe(true); const [session] = useWorkspaceStore.getState().sessions;
    expect(host.startSession).toHaveBeenCalledWith(session.id, { teleport: 'session_0123456789' }); expect(useCloudStore.getState().here).toEqual([session.id]); expect(session).toMatchObject({ title: 'Failing tests', binding: { mode: 'independent', cwd: '/copies/t1' }, config: { engine: 'claude', chat: true, model: 'opus', effort: 'high', permissions: 'ask' } });
    expect(trees.setUpWorktree).not.toHaveBeenCalled(); expect(stageNow()).toEqual({ kind: 'channel', id: session.id }); expect(useNewChannel.getState()).toMatchObject({ step: '', bare: null, text: 'Look at the tests' });
  });
  it('never takes the copy a failed start left with the shared rules in it, and leaves that one for the next start', async () => {
    const ruled = { id: 't0', directory: '/copies/t0', repository: '/alpha' } as never; useNewChannel.setState({ tree: ruled });
    expect(await continueHere(one())).toBe(true); expect(useWorkspaceStore.getState().sessions[0].binding).toEqual({ mode: 'independent', cwd: '/copies/t1' }); expect(useNewChannel.getState()).toMatchObject({ tree: ruled, bare: null });
  });
  it('says why it could not, and keeps the copy for the next try', async () => {
    host.startSession.mockImplementation(async (id: string) => run(id, { status: 'exited', error: 'Sign in first.' })); expect(await continueHere(one())).toBe(false); expect(useCloudStore.getState().errors.c1).toBe('Sign in first.'); expect(useWorkspaceStore.getState().sessions).toEqual([]); expect(useNewChannel.getState()).toMatchObject({ step: '', bare: { id: 't1' } });
  });
});

describe('the page', () => {
  it('leaves the session for a channel, the grid and a new channel, which starts in its project', () => {
    const channel = createSession('claude'); useWorkspaceStore.setState({ sessions: [channel] }); openCloud('c1'); expect(stageNow().kind).toBe('cloud'); openChannel(channel.id); expect(stageNow().kind).toBe('channel'); expect(useSidebar.getState().cloud).toBeNull();
    openCloud('c1'); showGrid(); expect(stageNow().kind).toBe('grid'); useCloudStore.setState({ sessions: [one({ directory: '/beta' })] }); openCloud('c1'); showNew(); expect(stageNow().kind).toBe('new'); expect(useSidebar.getState().project).toBe('/beta');
  });
});
