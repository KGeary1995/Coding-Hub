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
  it('sends nothing to a chat that did not start again', async () => {
    const cut = channel('claude');
    (window as unknown as { codingHub: { startSession: unknown } }).codingHub.startSession = vi.fn(async () => ({ ok: false, error: { code: 'X', message: 'No such program.' } }));
    useWorkspaceStore.setState({ sessions: [cut], persistenceReady: true, rootDirectory: '/project', loadNotice: null } as never);
    await resumeChannels([cut.id], [], [cut.id]);
    expect(chat).not.toHaveBeenCalled();
  });
});
