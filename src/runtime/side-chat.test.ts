import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromSideQuestion, sideQuestion } from '../../shared/chat';
import type { SessionEvent } from '../../shared/ipc';
import { applyChatEvent, chatEnded, chatSent, chatStarted, forgetChatsExcept, useChatStore } from '../state/chat-store';
import { latestAnswer, sideOf, useSideChats } from '../state/side-chats';
import { useHubStore } from '../state/hub-store';
import { createSession, useWorkspaceStore } from '../state/workspace-store';
import { askAside, canAskAside, closeAside, remoteAside, remoteSides, sendAside, sideEvent, watchSideChats } from './side-chat';
import { dismissRulesNotice, dismissRulesPending, useRulesNotice, useRulesPending } from '../state/rules-notice';

const RUN = '11111111-1111-4111-8111-111111111111'; const CONVERSATION = '22222222-2222-4222-8222-222222222222';
afterEach(() => { vi.unstubAllGlobals(); useChatStore.setState({ threads: {} }); useSideChats.setState({ sides: {} }); useHubStore.setState({ usage: [] }); });

/** A running Claude chat on an account profile, whose usage names the conversation it is in. */
function chat() {
  const base = createSession('claude');
  const lead = { ...base, status: 'running' as const, runId: RUN, runningCwd: '/project', config: { engine: 'claude' as const, chat: true, accountProfileId: '33333333-3333-4333-8333-333333333333', permissions: 'full' as const, model: 'claude-opus-5-5', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } };
  useWorkspaceStore.setState({ sessions: [lead], engines: [] });
  useHubStore.setState({ usage: [{ runId: RUN, sessionId: lead.id, engine: 'claude', cwd: '/project', model: 'm', timestamp: new Date().toISOString(), input: 1, output: 1, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost: null, conversationId: CONVERSATION }] });
  return lead;
}
/** A desktop host whose side chat starts at once (its `started` before the call returns, as the real one sends it). */
function host() {
  const starts: { sessionId: string; cwd: string; config: Record<string, unknown> }[] = []; const stops: string[] = []; const chats: Record<string, unknown>[] = [];
  const codingHub = {
    startSession: vi.fn(async (request: { sessionId: string; cwd: string; config: Record<string, unknown> }) => {
      starts.push(request); const value = { sessionId: request.sessionId, runId: '44444444-4444-4444-8444-444444444444', pid: 7, cwd: request.cwd, engine: 'claude' as const };
      sideEvent({ type: 'started', ...value }); return { ok: true, value };
    }),
    stopSession: vi.fn(async ({ sessionId, runId }: { sessionId: string; runId: string }) => { stops.push(sessionId); sideEvent({ type: 'exit', sessionId, runId, exitCode: 0 } as SessionEvent); return { ok: true, value: null }; }),
    chat: vi.fn(async (request: Record<string, unknown>) => { chats.push(request); return { ok: true, value: null }; }),
  };
  vi.stubGlobal('window', { codingHub }); return { starts, stops, chats };
}

describe('a side question', () => {
  it('is typed as /btw and its question, and goes back to the chat as the person\'s message with the question it answers', () => {
    expect(sideQuestion('/btw what does this regex match?')).toBe('what does this regex match?');
    expect(sideQuestion('  /BTW\nwhy two lines?  ')).toBe('why two lines?'); expect(sideQuestion('/btw')).toBe('');
    expect(sideQuestion('/btwx no')).toBeNull(); expect(sideQuestion('please /btw')).toBeNull();
    expect(fromSideQuestion(' Why? ', 'Because.\n')).toBe('From a side question: Why?\n\nBecause.');
  });
  it('is offered for a running Claude or Codex chat, not at a Round Table, not on a copy, or on a Claude Code that cannot copy a conversation', () => {
    const lead = chat();
    expect(canAskAside(lead, false)).toBe(true); expect(canAskAside(lead, true)).toBe(false);
    expect(canAskAside({ ...lead, roundTable: { partner: 'x', driver: 'claude', rounds: 2 } } as never, false)).toBe(false);
    expect(canAskAside({ ...lead, config: { engine: 'codex', chat: true, model: '', reasoningEffort: null } }, false)).toBe(true);
    expect(canAskAside({ ...lead, config: { engine: 'codex', chat: true, forkOf: CONVERSATION, model: '', reasoningEffort: null } }, false)).toBe(false);
    expect(canAskAside({ ...lead, config: { engine: 'codex', model: '', reasoningEffort: null } }, false)).toBe(false);
    expect(canAskAside({ ...lead, config: { engine: 'gemini', chat: true, model: '' } }, false)).toBe(false);
    useWorkspaceStore.setState({ engines: [{ engine: 'claude', available: true, executable: 'claude', version: '2.1.0', supportsFork: false, supportsModel: true, supportsConfig: false, supportsNoDaemon: false, error: null }] });
    expect(canAskAside(lead, false)).toBe(false);
  });
  it('is opened and closed for a phone once the agent has replied, and phones are told of it by its chat', async () => {
    const lead = chat(); const { stops } = host(); const told = () => remoteSides(useWorkspaceStore.getState().sessions);
    // Nothing to ask about before the first reply.
    expect(told()).toEqual({ asides: [], sides: {} }); expect(await remoteAside(lead.id, true)).toMatch(/cannot be asked of this chat now/); expect(sideOf(lead.id)).toBeNull();
    chatStarted(lead.id, RUN, false); applyChatEvent({ sessionId: lead.id, runId: RUN, event: { type: 'assistant', messageId: 'm1', blocks: [{ type: 'text', text: 'Done.' }] } } as never);
    expect(told().asides).toEqual([lead.id]); expect(await remoteAside(lead.id, true)).toBeUndefined();
    await vi.waitFor(() => expect(sideOf(lead.id)?.status).toBe('running')); const side = sideOf(lead.id)!;
    expect(told().sides).toEqual({ [lead.id]: { id: side.id, engine: 'claude', agent: 'Claude', runId: side.runId, status: 'running', error: null } });
    // Opened again from another device, it is the same one.
    expect(await remoteAside(lead.id, true)).toBeUndefined(); expect(sideOf(lead.id)!.id).toBe(side.id);
    expect(await remoteAside(lead.id, false)).toBeUndefined(); expect(stops).toEqual([side.id]); expect(told().sides).toEqual({});
    expect(await remoteAside('nowhere', true)).toMatch(/cannot be asked/);
  });
  it('starts a copy of the chat\'s conversation on its account and model, asks there, and stops and lets go of it on Close', async () => {
    const lead = chat(); const { starts, stops, chats } = host();
    expect(await askAside(lead.id, 'what is this file for?')).toBeNull();
    const side = sideOf(lead.id)!; expect(side).toMatchObject({ status: 'running', leadRunId: RUN }); expect(side.id).toMatch(/^side-/);
    // Its own run, never a channel; the conversation it copies is the one the chat's usage names, asked about with Claude's own settings (plan mode on the host).
    expect(starts).toEqual([{ sessionId: side.id, cwd: '/project', cols: 80, rows: 24, config: { engine: 'claude', chat: true, forkOf: CONVERSATION, permissions: 'ask', model: 'claude-opus-5-5', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null }, accountProfileId: '33333333-3333-4333-8333-333333333333' } }]);
    expect(useWorkspaceStore.getState().sessions).toHaveLength(1);
    expect(chats).toEqual([{ action: 'send', sessionId: side.id, runId: side.runId, text: 'what is this file for?', images: [] }]);
    // Its thread outlives the channels' clean-up, until it closes.
    forgetChatsExcept([lead.id]); expect(useChatStore.getState().threads[side.id]?.items).toHaveLength(1);
    await closeAside(lead.id);
    expect(stops).toEqual([side.id]); expect(sideOf(lead.id)).toBeNull(); expect(useChatStore.getState().threads[side.id]).toBeUndefined();
  });
  it('copies a Hermes chat’s ACP session (session/fork), read-only on its model, once the chat has one (docs/hermes.md)', async () => {
    const base = chat(); const lead = { ...base, config: { engine: 'custom' as const, agentId: 'hermes', chat: true, permissions: 'full' as const, model: 'nous:openai/gpt-5.5', resumeId: 'local-abc' } };
    useWorkspaceStore.setState({ sessions: [lead] }); const { starts } = host();
    expect(canAskAside(lead, false)).toBe(true);
    // Another custom agent, a Hermes terminal or a Hermes copy is not offered one.
    expect(canAskAside({ ...lead, config: { ...lead.config, agentId: 'other' } }, false)).toBe(false); expect(canAskAside({ ...lead, config: { ...lead.config, chat: false } }, false)).toBe(false);
    expect(canAskAside({ ...lead, config: { ...lead.config, forkOf: 'local-abc' } }, false)).toBe(false);
    expect(await askAside(lead.id)).toBeNull();
    expect(starts[0].config).toEqual({ engine: 'custom', agentId: 'hermes', chat: true, forkOf: 'local-abc', permissions: 'ask', model: 'nous:openai/gpt-5.5' });
    expect(sideOf(lead.id)).toMatchObject({ engine: 'custom', status: 'running' });
    await closeAside(lead.id);
    // A chat whose session Trace does not know yet has nothing to copy.
    useWorkspaceStore.setState({ sessions: [{ ...lead, config: { ...lead.config, resumeId: undefined } }] }); expect(await askAside(lead.id)).toMatch(/once .* has replied/); expect(starts).toHaveLength(1);
  });
  it('waits for a Hermes chat’s reply to end before copying it, as Hermes copies only between turns, and asks nothing once closed meanwhile', async () => {
    const base = chat(); const lead = { ...base, config: { engine: 'custom' as const, agentId: 'hermes', chat: true, permissions: 'full' as const, model: '', resumeId: 'local-abc' } };
    useWorkspaceStore.setState({ sessions: [lead] }); const { starts, chats } = host();
    chatSent(lead.id, 'Audit the project', []);
    const asked = askAside(lead.id, 'Read only audit');
    await Promise.resolve(); expect(sideOf(lead.id)).toMatchObject({ status: 'starting', waiting: true }); expect(starts).toHaveLength(0);
    chatEnded(lead.id);
    expect(await asked).toBeNull(); expect(starts).toHaveLength(1); expect(sideOf(lead.id)).toMatchObject({ status: 'running', waiting: false });
    expect(chats.at(-1)).toMatchObject({ action: 'send', text: 'Read only audit' });
    await closeAside(lead.id);
    // Closed while it waited: nothing starts, and the question is kept (NOT_ASKED).
    chatSent(lead.id, 'Again', []); const again = askAside(lead.id, 'Another');
    await Promise.resolve(); await closeAside(lead.id);
    expect(await again).toMatch(/closed before the question was asked/); expect(starts).toHaveLength(1);
  });
  it("copies the thread a Codex chat's usage names, read-only on its model and reasoning", async () => {
    const base = chat(); const lead = { ...base, config: { engine: 'codex' as const, chat: true, permissions: 'full' as const, model: 'gpt-6.2-sol', reasoningEffort: 'low' as const } };
    useWorkspaceStore.setState({ sessions: [lead] }); const { starts } = host();
    expect(await askAside(lead.id)).toBeNull();
    const side = sideOf(lead.id)!; expect(side).toMatchObject({ engine: 'codex', status: 'running' });
    expect(starts[0].config).toEqual({ engine: 'codex', chat: true, forkOf: CONVERSATION, permissions: 'ask', model: 'gpt-6.2-sol', reasoningEffort: 'low' });
    expect(useChatStore.getState().threads[side.id]?.runId).toBe(side.runId);
    await closeAside(lead.id);
    // Its thread is named once its usage is read (after Codex's first reply): before that there is nothing to copy.
    useHubStore.setState({ usage: [] }); expect(await askAside(lead.id)).toMatch(/once Codex has replied/); expect(starts).toHaveLength(1);
  });
  it('says a question was not asked when its side chat closes while it starts, or before it is sent, so the box keeps it', async () => {
    const lead = chat(); const { chats } = host();
    const { codingHub } = window as unknown as { codingHub: { startSession: ReturnType<typeof vi.fn> } };
    codingHub.startSession.mockImplementationOnce(async (request: { sessionId: string; cwd: string }) => { void closeAside(lead.id); return { ok: true, value: { sessionId: request.sessionId, runId: '55555555-5555-4555-8555-555555555555', pid: 8, cwd: request.cwd, engine: 'claude' } }; });
    expect(await askAside(lead.id, 'why?')).toMatch(/not asked|before the question/);
    expect(chats).toEqual([]);
    // Opening the panel alone, closed meanwhile, has nothing to report.
    codingHub.startSession.mockImplementationOnce(async (request: { sessionId: string; cwd: string }) => { void closeAside(lead.id); return { ok: true, value: { sessionId: request.sessionId, runId: '66666666-6666-4666-8666-666666666666', pid: 9, cwd: request.cwd, engine: 'claude' } }; });
    expect(await askAside(lead.id)).toBeNull();
    expect(await sendAside(lead.id, 'and this?')).toMatch(/before the question/); expect(await sendAside(lead.id, '  ')).toBeNull();
  });
  it('closes when the chat\'s run stops or the channel goes', async () => {
    const lead = chat(); const { stops } = host(); const unsubscribe = watchSideChats();
    try {
      await askAside(lead.id); const first = sideOf(lead.id)!.id;
      useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => ({ ...session, status: 'exited' as const })) }));
      await vi.waitFor(() => expect(stops).toEqual([first])); expect(sideOf(lead.id)).toBeNull();
      useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => ({ ...session, status: 'running' as const })) }));
      await askAside(lead.id); const second = sideOf(lead.id)!.id;
      useWorkspaceStore.setState({ sessions: [] });
      await vi.waitFor(() => expect(stops).toEqual([first, second]));
    } finally { unsubscribe(); }
  });
  it('offers the latest answer, with the question it answers, once the reply has ended', () => {
    const id = 'side-x'; useChatStore.setState({ threads: { [id]: { runId: 'r', items: [], results: {}, busy: false, model: null } } });
    chatSent(id, 'first?', []); applyChatEvent({ sessionId: id, runId: 'r', event: { type: 'assistant', messageId: 'm1', blocks: [{ type: 'text', text: 'One.' }] } }); applyChatEvent({ sessionId: id, runId: 'r', event: { type: 'done', isError: false, error: null } });
    chatSent(id, 'second?', []); applyChatEvent({ sessionId: id, runId: 'r', event: { type: 'assistant', messageId: 'm2', blocks: [{ type: 'thinking', text: 'hm' }, { type: 'text', text: 'Two,' }] } });
    applyChatEvent({ sessionId: id, runId: 'r', event: { type: 'assistant', messageId: 'm3', blocks: [{ type: 'text', text: 'and more.' }] } });
    expect(latestAnswer(useChatStore.getState().threads[id])).toBeNull();
    applyChatEvent({ sessionId: id, runId: 'r', event: { type: 'done', isError: false, error: null } });
    expect(latestAnswer(useChatStore.getState().threads[id])).toEqual({ question: 'second?', answer: 'Two,\n\nand more.' });
  });
});
describe('a side chat\'s start and the shared rules', () => {
  it('says that Trace applied the rules to the folder, as a channel does, and keeps the field out of its run', async () => {
    dismissRulesNotice(); const lead = chat(); const { starts } = host();
    const start = window.codingHub!.startSession as unknown as ReturnType<typeof vi.fn>;
    start.mockImplementationOnce(async (request: { sessionId: string; cwd: string; config: Record<string, unknown> }) => { starts.push(request); return { ok: true, value: { sessionId: request.sessionId, runId: '55555555-5555-4555-8555-555555555555', pid: 8, cwd: request.cwd, engine: 'claude', rulesApplied: { directory: '/project' } } }; });
    expect(await askAside(lead.id, '')).toBeNull();
    expect(useRulesNotice.getState().applied).toEqual([{ directory: '/project' }]); expect(sideOf(lead.id)).toMatchObject({ status: 'running', runId: '55555555-5555-4555-8555-555555555555' });
    expect(sideOf(lead.id)).not.toHaveProperty('rulesApplied');
  });
  it('says so when it failed after the rules were applied, or because new rules wait for approval', async () => {
    dismissRulesNotice(); dismissRulesPending(); const lead = chat(); host();
    const start = window.codingHub!.startSession as unknown as ReturnType<typeof vi.fn>;
    start.mockImplementationOnce(async () => ({ ok: false, error: { code: 'NATIVE_SESSION', message: 'Claude has not saved this conversation yet.', rulesApplied: { directory: '/project' } } }));
    expect(await askAside(lead.id, '')).toBe('Claude has not saved this conversation yet.'); expect(useRulesNotice.getState().applied).toEqual([{ directory: '/project' }]);
    await closeAside(lead.id);
    start.mockImplementationOnce(async () => ({ ok: false, error: { code: 'RULES_PENDING', message: 'New shared rules arrived from Laptop and wait for you on this computer.' } }));
    await askAside(lead.id, ''); expect(useRulesPending.getState().message).toContain('Laptop');
  });
});
