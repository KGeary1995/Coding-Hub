import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mayGoOn, type CloudSession } from '../../shared/cloud-sessions';
import type { Session } from '../../shared/types';

const host = vi.hoisted(() => ({ startSession: vi.fn(), removeChannel: vi.fn(), closeChannel: vi.fn(async () => false), stopSession: vi.fn(), settled: vi.fn(async () => {}) })); const bench = vi.hoisted(() => ({ workbenchAsk: vi.fn(), workbench: vi.fn() }));
const trees = vi.hoisted(() => ({ installWorktree: vi.fn(async () => ({ state: 'none', command: null, summary: '' })), setUpWorktree: vi.fn(async () => {}), stopWorktreeSetup: vi.fn() }));
vi.mock('./use-native-host', () => host); vi.mock('./workbench', () => bench); vi.mock('./task-worktree', () => trees); vi.mock('./linked-terminals', () => ({ refreshLinked: vi.fn() })); vi.mock('./send-to-channel', () => ({ sendToChannel: vi.fn() }));
import { chatDrafts } from '../state/chat-store';
import { CLOUD_DEFAULT, useCloudChoice, useCloudStore } from '../state/cloud-store';
import { openChannel, openCloud, showGrid, showNew, stageNow, useSidebar } from '../state/sidebar';
import { createSession, useWorkspaceStore } from '../state/workspace-store';
import { addCloud, applyCloud, changeCloud, checkCloud, continueHere, follow, FOLLOW, removeCloud, sendCloud, startInCloud, WATCH, watchCloud } from './cloud-sessions';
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

describe('a session on the screen', () => {
  const working = one({ state: 'working' }); const failure = { ok: false, error: { code: 'CLOUD_READ', message: 'Not read.' } }; const checks = () => requests().filter((request) => request.action === 'cloud-check').length;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms); let leave: (() => void) | undefined; let shown: (on: boolean) => void; let heard: number;
  const open = (session = working) => { useCloudStore.setState({ sessions: [{ ...session, checkedAt: session.checkedAt ?? new Date().toISOString() }] }); leave = watchCloud('c1'); };
  beforeEach(() => {
    heard = 0; bench.workbenchAsk.mockResolvedValue(answers(working));
    vi.stubGlobal('window', { codingHub: { projectTools, onWindowShown: (listener: (on: boolean) => void) => { heard++; shown = listener; listener(true); return () => { heard--; }; } } });
  });
  afterEach(() => { leave?.(); leave = undefined; });

  it('is read 15 seconds after the last read ended, never two at once', async () => {
    open(); await pass(WATCH - 1); expect(checks()).toBe(0); let done!: (value: unknown) => void; bench.workbenchAsk.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    await pass(1); expect(checks()).toBe(1); await pass(60_000); expect(checks()).toBe(1); done(answers(working)); await pass(WATCH - 1); expect(checks()).toBe(1); await pass(1); expect(checks()).toBe(2);
  });
  it('is read for as long as it works, a Codex task too, and no longer', async () => {
    const task = one({ engine: 'codex', state: 'working' }); bench.workbenchAsk.mockResolvedValue(answers(task)); open(task); await pass(3_600_000); expect(checks()).toBe(240);
    bench.workbenchAsk.mockResolvedValue(answers(one({ engine: 'codex', state: 'failed' }))); await pass(WATCH); expect(checks()).toBe(241); await pass(3_600_000); leave!(); await pass(3_600_000); expect(checks()).toBe(241);
  });
  it('is read while a change is asked for and not yet answered, and not when it does nothing', async () => {
    open(one()); await pass(600_000); expect(checks()).toBe(0); leave!(); bench.workbenchAsk.mockResolvedValue(answers(one({ asked: { model: 'opus' } }))); open(one({ asked: { model: 'opus' } })); await pass(WATCH); expect(checks()).toBe(1);
    bench.workbenchAsk.mockResolvedValue(answers(one({ model: 'opus' }))); await pass(600_000); expect(checks()).toBe(2);
  });
  it('is read on, less and less often and for an hour, when its turn ended with something of it still in the background', async () => {
    const at = new Date().toISOString(); const waits = (more: Partial<CloudSession['items'][number]> = {}, rest: Partial<CloudSession> = {}) => one({ state: 'done', items: [{ kind: 'user', text: 'Test it', at }, { kind: 'tool', name: 'Bash', input: '{"command":"npm test","run_in_background":true}', output: 'Command running in background with ID: b1.', at, ...more } as CloudSession['items'][number], { kind: 'assistant', text: 'I wait for it.', at }], ...rest });
    bench.workbenchAsk.mockResolvedValue(answers(waits())); open(waits()); await pass(44_999); expect(checks()).toBe(0); await pass(1); expect(checks()).toBe(1); await pass(600_000); const early = checks(); expect(early).toBeGreaterThan(5); expect(early).toBeLessThan(13); await pass(3_600_000); let all = checks(); expect(all).toBeLessThan(30); await pass(3_600_000); expect(checks()).toBe(all); leave!(); await pass(3_600_000); expect(checks()).toBe(all);
    // Left while it waits: a few more reads off the screen, as for one at work.
    const soon = new Date().toISOString(); const left = waits({ at: soon }); left.items[2].at = soon; bench.workbenchAsk.mockResolvedValue(answers(left)); open(left); await pass(0); const before = checks(); leave!(); await pass(3_600_000); expect(checks() - before).toBe(FOLLOW.length - 1); all += FOLLOW.length - 1 + before - all;
    // It went on by itself: read at once, as the last read is long ago, and followed closely again.
    const now = new Date().toISOString(); const again = waits({ at: now }); again.items[2].at = now; bench.workbenchAsk.mockResolvedValue(answers({ ...again, state: 'working' })); open(again); await pass(0); expect(checks()).toBe(all + 1); await pass(WATCH * 4); expect(checks()).toBe(all + 5);
    const fresh = Date.now(); const on = (session: CloudSession) => mayGoOn(session, fresh); const timed = (session: CloudSession) => { for (const item of session.items) item.at = new Date(fresh - 60_000).toISOString(); return session; };
    expect(on(timed(waits()))).toBe(60_000); expect(on(timed(waits({ input: '{"command":"a long one' })))).toBe(60_000); expect(on(timed(waits({ input: '{}', output: 'ok' })))).toBeNull(); expect(on(timed(waits({}, { state: 'failed' })))).toBeNull(); expect(on(timed(waits({}, { engine: 'codex' })))).toBeNull();
    // Known by its ID, it is done with its own notice; without one, with the turn that came by itself.
    const named = timed(waits()); named.items[2].last = true; named.items.push({ kind: 'assistant', text: 'Something else.', at: named.items[0].at, last: true }); expect(on(named), 'its notice has not come').toBe(60_000); named.items.push({ kind: 'note', text: 'It finished', at: named.items[0].at, told: true, task: 'b1' }); expect(on(named), 'its notice came').toBeNull();
    const back = timed(waits({ output: 'Command running in background.' })); back.items[2].last = true; expect(on(back), 'its turn ended').toBe(60_000); back.items.push({ kind: 'assistant', text: 'It passed.', at: back.items[0].at, last: true }); expect(on(back), 'it came back and is done').toBeNull();
    const later = timed(waits()); later.items.push({ kind: 'user', text: 'Stop that', at: later.items[0].at }, { kind: 'assistant', text: 'Stopped.', at: null }); expect(on(later), 'written to since').toBeNull();
  });
  it('is not read while the window is hidden, and at once when it is back after longer than that', async () => {
    open(); await pass(5_000); shown(false); await pass(5_000); shown(true); await pass(4_999); expect(checks()).toBe(0); await pass(1); expect(checks()).toBe(1);
    shown(false); await pass(3_600_000); expect(checks()).toBe(1); shown(true); await pass(0); expect(checks()).toBe(2);
  });
  it('stops after two failed reads in a row, with why, until Check now, a message or opening it again', async () => {
    bench.workbenchAsk.mockResolvedValueOnce(failure).mockResolvedValueOnce(answers(working)).mockResolvedValue(failure); open(); await pass(WATCH * 3); expect(checks()).toBe(3); await pass(3_600_000); expect(checks()).toBe(4); expect(useCloudStore.getState().errors.c1).toBe('Not read.');
    shown(false); shown(true); await pass(WATCH); expect(checks()).toBe(4); await checkCloud('c1'); await pass(3_600_000); expect(checks()).toBe(6);
    bench.workbenchAsk.mockResolvedValueOnce(answers(working)); await sendCloud('c1', 'Go on'); await pass(3_600_000); expect(checks()).toBe(8);
    leave!(); await pass(3_600_000); expect(checks()).toBe(8); open(); await pass(3_600_000); expect(checks()).toBe(10);
  });
  it('takes a read the host was too busy for as none', async () => { bench.workbenchAsk.mockResolvedValue({ ok: false, error: { code: 'CLOUD_BUSY', message: 'Busy.' } }); open(); await pass(WATCH * 4); expect(checks()).toBe(4); expect(useCloudStore.getState().errors.c1 ?? '').toBe(''); });
  it('leaves why a message did not arrive where it is, and takes away only why a read failed', async () => {
    open(); bench.workbenchAsk.mockResolvedValueOnce({ ok: false, error: { code: 'CLOUD_SEND', message: 'It is archived.' } }); await sendCloud('c1', 'Go on'); await pass(WATCH); expect(checks()).toBe(1); expect(useCloudStore.getState().errors.c1).toBe('It is archived.');
    bench.workbenchAsk.mockResolvedValueOnce(failure); await pass(WATCH); expect(useCloudStore.getState().errors.c1).toBe('Not read.'); await pass(WATCH); expect(useCloudStore.getState().errors.c1).toBe('');
  });
  it('counts from a message sent during a read, which waits for that read', async () => {
    const waits: ((answer: unknown) => void)[] = []; open(); bench.workbenchAsk.mockImplementation(() => new Promise((resolve) => waits.push(resolve))); await pass(WATCH); const sending = sendCloud('c1', 'Go on'); await pass(30_000); expect(requests().map((request) => request.action)).toEqual(['cloud-check']);
    waits[0](answers(working)); await pass(30_000); expect(requests().map((request) => request.action)).toEqual(['cloud-check', 'cloud-send']); waits[1](answers(working)); await sending; await pass(WATCH - 1); expect(checks()).toBe(1); await pass(1); expect(checks()).toBe(2); waits[2](answers(working)); await pass(0); bench.workbenchAsk.mockResolvedValue(answers(working));
  });
  it('takes over from the reads after a start, and hands them back when it is left', async () => {
    useCloudStore.setState({ sessions: [one({ state: 'working', checkedAt: new Date().toISOString() })] }); follow('c1'); leave = watchCloud('c1'); await pass(FOLLOW[0] * 1000); expect(checks()).toBe(0); await pass(WATCH - FOLLOW[0] * 1000); expect(checks()).toBe(1); expect(heard).toBe(1);
    leave(); expect(heard).toBe(0); await pass(FOLLOW[1] * 1000 - 1); expect(checks()).toBe(1); await pass(1); expect(checks()).toBe(2); await pass(3_600_000); expect(checks()).toBe(FOLLOW.length);
  });
  it('is not read twice when it is opened or left during a read', async () => {
    let done!: (value: unknown) => void; const slow = () => bench.workbenchAsk.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    useCloudStore.setState({ sessions: [working] }); follow('c1'); slow(); await pass(FOLLOW[0] * 1000); open(); await pass(1_000); done(answers(working)); await pass(WATCH - 1); expect(checks()).toBe(1); slow(); await pass(1); expect(checks()).toBe(2);
    leave!(); done(answers(one())); await pass(3_600_000); expect(checks()).toBe(2);
  });
  it('is read again within that time after the clock was set back', async () => { open(one({ state: 'working', checkedAt: new Date(Date.now() + 86_400_000).toISOString() })); await pass(WATCH); expect(checks()).toBe(1); });
  it('is not read once it is removed', async () => { open(); bench.workbenchAsk.mockResolvedValue(answers()); await removeCloud('c1'); await pass(3_600_000); leave!(); await pass(3_600_000); expect(checks()).toBe(0); });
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
