import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../shared/types';
import type { ChainStep, RoundTableState } from '../../shared/chat';
import { channelConfigSchema } from '../../shared/schemas';

const spy = vi.hoisted(() => ({ tasks: [] as string[], handoffs: [] as string[] }));
vi.mock('../state/task-store', async (original) => ({ ...(await original<typeof import('../state/task-store')>()), taskTurnDone: async (id: string) => { spy.tasks.push(id); } }));
vi.mock('./auto-handoff', async (original) => ({ ...(await original<typeof import('./auto-handoff')>()), askForHandoff: async (id: string) => { spy.handoffs.push(id); } }));
const { createSession, useWorkspaceStore } = await import('../state/workspace-store');
const { modelTaken } = await import('./chat-model');
const { chainTurnDone, hookTurnDone, remoteAdd, remoteResume, remoteSettings, removeChannel } = await import('./use-native-host');

const running = (session: Session, chat = false): Session => ({ ...session, status: 'running', runId: 'r1', config: chat ? { ...session.config, chat: true } as Session['config'] : session.config });
const unseen = () => useWorkspaceStore.getState().sessions.map((session) => Boolean(session.unseen));

beforeEach(() => { spy.tasks = []; spy.handoffs = []; vi.stubGlobal('document', { hasFocus: () => false, activeElement: null }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('Claude Code’s Stop hook', () => {
  it('ends a terminal channel’s turn: Replied, its task read, the handoff asked for', () => {
    const terminal = running(createSession('claude')); useWorkspaceStore.setState({ sessions: [terminal], activeView: 'workspace' });
    hookTurnDone(terminal.id);
    expect(unseen()).toEqual([true]); expect(spy.tasks).toEqual([terminal.id]); expect(spy.handoffs).toEqual([terminal.id]);
  });
  it('does nothing for a chat, whose turn end is its own done event (a Round Table’s lead was marked unconfirmed mid-review)', () => {
    const lead = running(createSession('claude'), true); useWorkspaceStore.setState({ sessions: [lead], activeView: 'workspace' });
    hookTurnDone(lead.id);
    expect(unseen()).toEqual([false]); expect(spy.tasks).toEqual([]); expect(spy.handoffs).toEqual([]);
  });
});

describe('closing a channel', () => {
  it('asks the computer to delete its Undo copies in its folder, only when the channel really went', async () => {
    const asked: unknown[] = []; vi.stubGlobal('window', { codingHub: { workbench: async (request: unknown) => { asked.push(request); return { ok: true, value: null }; } } });
    const first = createSession('claude'); const second = { ...createSession('codex'), binding: { mode: 'independent', cwd: 'C:/work/app' } } as Session; const live = running(createSession('claude'));
    useWorkspaceStore.setState({ sessions: [first, second, live], rootDirectory: 'C:/work/root' });
    removeChannel(live.id); await Promise.resolve(); await Promise.resolve(); expect(asked).toEqual([]);
    removeChannel(second.id); removeChannel(first.id); await Promise.resolve(); await Promise.resolve();
    expect(asked).toEqual([{ action: 'undo-forget', sessionId: second.id, directory: 'C:/work/app' }, { action: 'undo-forget', sessionId: first.id, directory: 'C:/work/root' }]);
    // The last channel stays (a computer keeps one), so its copies stay too.
    useWorkspaceStore.setState({ sessions: [first] }); asked.length = 0; removeChannel(first.id); await Promise.resolve(); await Promise.resolve(); expect(asked).toEqual([]);
  });
});

describe('a hierarchy Round Table’s lead', () => {
  const table = (step: ChainStep, more: Partial<RoundTableState> = {}, nextTasks?: string[]) => ({ kind: 'hierarchy', chain: { step, ...(nextTasks ? { nextTasks } : {}) }, ...more }) as RoundTableState;
  const lead = () => { const session = running(createSession('claude'), true); useWorkspaceStore.setState({ sessions: [session], activeView: 'workspace' }); return session.id; };
  it('shows Replied when its work reaches the person: approved, needing them, or stopped part way', () => {
    for (const [before, step] of [['final', 'done'], ['reviewing', 'needs-you'], ['implementing', 'stopped']] as [ChainStep, ChainStep][]) { const id = lead(); hookTurnDone(id); expect(unseen()).toEqual([false]); chainTurnDone(id, before, table(step)); expect(unseen()).toEqual([true]); }
  });
  it('is not marked mid-chain, by a table published again or opened after a restart, or by a discussion table', () => {
    const id = lead();
    chainTurnDone(id, 'implementing', table('reviewing')); chainTurnDone(id, 'planning', table('plan-review')); chainTurnDone(id, 'done', table('done')); chainTurnDone(id, 'needs-you', table('stopped')); chainTurnDone(id, undefined, table('stopped'));
    chainTurnDone(id, 'final', { ...table('done'), kind: undefined });
    expect(unseen()).toEqual([false]);
  });
  it('is not marked by an approval that starts what waits, but is when the waiting message was kept for the person to send', () => {
    const id = lead();
    chainTurnDone(id, 'final', table('done', {}, ['Task t-1: next'])); chainTurnDone(id, 'final', table('done', { waiting: 'and then this' })); expect(unseen()).toEqual([false]);
    chainTurnDone(id, 'final', table('done', { waiting: 'and then this', waitingKept: true })); expect(unseen()).toEqual([true]);
  });
});

describe('a phone’s or linked computer’s request for a channel', () => {
  const resume = { requestId: 'q1', engine: 'claude' as const, id: '55555555-5555-4555-8555-555555555555', directory: '/repos/app', title: 'Fix the build' };
  it('is refused while the saved workspace is still loading, since loading it would drop the channel', () => {
    const first = createSession('shell'); useWorkspaceStore.setState({ sessions: [first], persistenceReady: false });
    expect(remoteAdd('claude')).toBe('Trace was still opening its workspace.'); expect(remoteResume(resume)).toBe('Trace was still opening its workspace.');
    expect(useWorkspaceStore.getState().sessions).toEqual([first]);
  });
  it('adds the channel once the workspace has loaded', () => {
    const first = createSession('shell'); useWorkspaceStore.setState({ sessions: [first], persistenceReady: true, rootDirectory: '/project' });
    expect(remoteAdd('claude')).toBeUndefined(); expect(remoteResume(resume)).toBeUndefined();
    expect(useWorkspaceStore.getState().sessions.map((session) => session.config.engine)).toEqual(['shell', 'claude', 'claude']);
    expect(useWorkspaceStore.getState().sessions[2]).toMatchObject({ title: 'Fix the build', config: { resumeId: resume.id } });
  });
});
describe('a channel’s folder chosen from another computer or a phone', () => {
  const folder = '/repos/app'; const bound = () => useWorkspaceStore.getState().sessions.map((session) => session.binding);
  it('starts the new channel in the folder the host listed, and in the workspace as before when none is named', () => {
    useWorkspaceStore.setState({ sessions: [createSession('shell')], persistenceReady: true, rootDirectory: '/project' });
    expect(remoteAdd('claude', true, undefined, undefined, folder)).toBeUndefined(); expect(remoteAdd('codex')).toBeUndefined();
    expect(bound().slice(1)).toEqual([{ mode: 'independent', cwd: folder }, { mode: 'workspace' }]);
  });
  it('puts the new channel on the account the connector named, or on the CLI’s own sign-in, and leaves the others alone', () => {
    const own = createSession('claude'); const work = { ...own, config: { ...own.config, accountProfileId: 'work' } } as typeof own; useWorkspaceStore.setState({ sessions: [work], persistenceReady: true, rootDirectory: '/project' });
    expect(remoteAdd('claude', true, undefined, undefined, folder, 'home')).toBeUndefined(); expect(remoteAdd('codex', true, undefined, undefined, folder, null)).toBeUndefined();
    const { sessions } = useWorkspaceStore.getState(); expect(sessions.map((session) => (session.config as { accountProfileId?: string }).accountProfileId)).toEqual(['work', 'home', undefined]); expect(sessions[1].binding).toEqual({ mode: 'independent', cwd: folder });
  });
  it('changes the model of a running chat through its agent, of a stopped one in its settings, and of a running terminal not at all', async () => {
    const chatOf = (session: Session) => ({ ...session, config: { ...session.config, chat: true } } as Session); const live = { ...running(chatOf(createSession('claude'))), runId: '11111111-1111-4111-8111-111111111111' }; const stopped = createSession('codex'); const terminal = running(createSession('claude'));
    useWorkspaceStore.setState({ sessions: [live, stopped, terminal], persistenceReady: true, rootDirectory: '/project' }); const models = () => useWorkspaceStore.getState().sessions.map((session) => session.config.engine === 'shell' ? '' : session.config.model);
    const chat = vi.fn(async (_request: Record<string, unknown>) => ({ ok: true })); vi.stubGlobal('window', { codingHub: { chat } });
    try {
      expect(await remoteSettings({ sessionId: live.id, model: 'claude-haiku-5-5', effort: 'low' })).toBeUndefined();
      expect(chat).toHaveBeenCalledWith({ action: 'model', sessionId: live.id, runId: live.runId, model: 'claude-haiku-5-5', effort: 'low' });
      // Kept only once the agent took it, and only from the run that said so.
      expect(models()[0]).toBe(''); modelTaken(live.id, 'another-run', { model: 'claude-haiku-5-5' }); expect(models()[0]).toBe('');
      modelTaken(live.id, live.runId, { model: 'claude-haiku-5-5' }); expect(models()[0]).toBe('claude-haiku-5-5');
      expect(await remoteSettings({ sessionId: live.id, model: '' })).toMatch(/by its name/);
      // The effort alone changes for a chat on its agent's own model.
      modelTaken(live.id, live.runId, { model: '' }); chat.mockClear(); expect(await remoteSettings({ sessionId: live.id, effort: 'high' })).toBeUndefined(); expect(chat).toHaveBeenLastCalledWith({ action: 'model', sessionId: live.id, runId: live.runId, effort: 'high' });
      expect(await remoteSettings({ sessionId: stopped.id, model: 'gpt-6.2-sol' })).toBeUndefined(); expect(models()[1]).toBe('gpt-6.2-sol');
      expect(await remoteSettings({ sessionId: terminal.id, model: 'claude-haiku-5-5' })).toMatch(/only while the channel is stopped/); expect(chat).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it('keeps an added agent’s model with @ and + in its stopped channel, as its saved workspace takes it', async () => {
    const stopped = createSession('custom', undefined, { id: 'fake-acp', name: 'Fake' }); useWorkspaceStore.setState({ sessions: [stopped], persistenceReady: true, rootDirectory: '/project' });
    expect(await remoteSettings({ sessionId: stopped.id, model: 'vendor/big+fast@1' })).toBeUndefined(); const { config } = useWorkspaceStore.getState().sessions[0];
    expect(config).toMatchObject({ engine: 'custom', model: 'vendor/big+fast@1' }); expect(channelConfigSchema.safeParse(config).success).toBe(true);
  });
  it('moves a stopped channel to the folder, and keeps a running one where it is', async () => {
    const stopped = createSession('claude'); const busy = running(createSession('claude'));
    useWorkspaceStore.setState({ sessions: [stopped, busy], persistenceReady: true, rootDirectory: '/project' });
    expect(await remoteSettings({ sessionId: stopped.id, directory: folder })).toBeUndefined(); expect(bound()[0]).toEqual({ mode: 'independent', cwd: folder });
    expect(await remoteSettings({ sessionId: busy.id, directory: folder })).toMatch(/only while the channel is stopped/); expect(bound()[1]).toEqual({ mode: 'workspace' });
  });
});
