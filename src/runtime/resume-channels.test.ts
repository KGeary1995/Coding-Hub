import { beforeEach, describe, expect, it, vi } from 'vitest';

// No terminal is drawn here: starting a channel only routes its event and sizes it.
vi.mock('./terminals', async (original) => ({ ...(await original<typeof import('./terminals')>()), focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 80, rows: 24 }) }));

const { CONTINUE_REQUEST, resumeChannels } = await import('./use-native-host');
const { createSession, useWorkspaceStore } = await import('../state/workspace-store');

const CONVERSATION = '11111111-2222-4333-8444-555555555555';
const chat = vi.fn(async (_request: Record<string, unknown>) => ({ ok: true as const, value: null }));
const started: string[] = [];

function channel(engine: 'claude' | 'codex') { const session = createSession(engine); return { ...session, config: { ...session.config, chat: true, resumeId: CONVERSATION } }; }

describe('channels started again when Trace opens', () => {
  beforeEach(() => {
    chat.mockClear(); started.length = 0;
    (globalThis as { window?: unknown }).window = { codingHub: {
      chat,
      startSession: vi.fn(async (request: { sessionId: string; cwd: string }) => { started.push(request.sessionId); return { ok: true, value: { sessionId: request.sessionId, runId: `run-${request.sessionId}`, engine: 'claude', pid: 1, cwd: request.cwd } }; }),
    } };
  });
  it('asks a chat cut off mid-reply to go on, once it runs again, and leaves the others be', async () => {
    const cut = channel('claude'); const quiet = channel('codex');
    useWorkspaceStore.setState({ sessions: [cut, quiet], persistenceReady: true, rootDirectory: '/project', loadNotice: null } as never);
    await resumeChannels([cut.id, quiet.id], [], [cut.id]);
    expect(started).toEqual([cut.id, quiet.id]);
    expect(chat.mock.calls.map(([request]) => request)).toEqual([{ action: 'send', sessionId: cut.id, runId: `run-${cut.id}`, text: CONTINUE_REQUEST, images: [] }]);
    expect(useWorkspaceStore.getState().loadNotice).toContain('A chat stopped in the middle of a reply was asked to go on.');
  });
  it('asks a kept chat to go on only when it could not be taken up and was started again', async () => {
    const lost = channel('claude'); const codex = channel('codex'); const kept = channel('claude'); const resting = channel('claude'); const again = [lost.id, codex.id, resting.id];
    (window as unknown as { codingHub: { startSession: unknown } }).codingHub.startSession = vi.fn(async (request: { sessionId: string; cwd: string }) => ({ ok: true, value: { sessionId: request.sessionId, runId: `run-${request.sessionId}`, engine: 'claude', pid: 1, cwd: request.cwd, ...(again.includes(request.sessionId) ? { restarted: true } : {}) } }));
    useWorkspaceStore.setState({ sessions: [lost, codex, kept, resting], persistenceReady: true, rootDirectory: '/project', loadNotice: null } as never);
    await resumeChannels([], [lost.id, codex.id, kept.id, resting.id], [lost.id, codex.id, kept.id]);
    expect(chat.mock.calls.map(([request]) => [request.sessionId, request.text])).toEqual([[lost.id, CONTINUE_REQUEST], [codex.id, CONTINUE_REQUEST]]);
    const notice = useWorkspaceStore.getState().loadNotice!; expect(notice).toContain('A channel kept running while Trace was closed.'); expect(notice).toContain('3 channels running when Trace closed were started again'); expect(notice).toContain('2 chats stopped in the middle of a reply were asked to go on.');
  });
  it('sends nothing to a chat that did not start again', async () => {
    const cut = channel('claude');
    (window as unknown as { codingHub: { startSession: unknown } }).codingHub.startSession = vi.fn(async () => ({ ok: false, error: { code: 'X', message: 'No such program.' } }));
    useWorkspaceStore.setState({ sessions: [cut], persistenceReady: true, rootDirectory: '/project', loadNotice: null } as never);
    await resumeChannels([cut.id], [], [cut.id]);
    expect(chat).not.toHaveBeenCalled();
  });
});
