import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../shared/types';
import { localDay, type UsageRecord } from '../../shared/hub';
import { CHANNEL_STATES, channelAlerts, channelBusy, channelState, chatTurnOf, channelToday, channelTokensToday, remoteTurns, todayTotals } from './channel-state';
import { useChatStore, type ChatThread } from './chat-store';
import { betweenTurns, remoteChannelState } from '../../shared/channel-state';
import { ACTIVITY_WINDOW, activitySamples, forgetActivity, isPersonInput, recordActivity, tickActivity, useActivityStore } from './activity-store';
import { withoutTerminalReplies } from '../../shared/terminal-input';
import { arrangeTiles, createSession, savedWorkspace, useWorkspaceStore } from './workspace-store';

const session = (patch: Partial<Session> = {}): Session => ({ ...createSession('codex'), runId: 'run-1', status: 'running', ...patch });
const usage = (patch: Partial<UsageRecord> = {}): UsageRecord => ({ runId: 'run-1', sessionId: 's', engine: 'codex', model: 'm', cwd: '/p', timestamp: new Date().toISOString(), input: 100, output: 20, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost: null, ...patch });

describe('channel state', () => {
  it('maps every session lifecycle to one of the eight states', () => {
    expect(channelState(session({ status: 'idle', runId: null }))).toBe('idle');
    expect(channelState(session({ status: 'starting' }))).toBe('starting');
    expect(channelState(session())).toBe('ready'); expect(channelState(session({ turnOpen: true }))).toBe('working');
    expect(channelState(session({ attention: { message: 'Approve edit?', at: '' } }))).toBe('waiting');
    expect(channelState(session({ status: 'exited', exitCode: 0 }))).toBe('finished');
    expect(channelState(session({ status: 'exited', exitCode: 1, error: 'CLI exited with code 1.' }))).toBe('failed');
    expect(channelState(session({ status: 'error', error: 'PTY failed' }))).toBe('failed');
    expect(channelState(session(), usage({ context: { used: 160, limit: 200 } }))).toBe('limit');
    // A turn that ended unseen shows Done (1.32.1), and a waiting approval still comes first.
    expect(channelState(session({ unseen: true }))).toBe('done'); expect(channelState(session({ unseen: true, attention: { message: 'Approve?', at: '' } }))).toBe('waiting');
    expect(Object.keys(CHANNEL_STATES)).toHaveLength(9);
  });
  it('is Working only while a turn is under way, and Ready while it waits for the person', () => {
    // A terminal agent: the person's request opens the turn, its end closes it (workspace-store), and Done comes first while unseen.
    expect(channelState(session({ turnOpen: false }))).toBe('ready'); expect(channelState(session({ turnOpen: true, unseen: true }))).toBe('done');
    // A Terminal channel has no turns: Ready while its shell runs, whatever was typed.
    expect(channelState({ ...session({ turnOpen: true }), config: createSession('shell').config })).toBe('ready');
    // A chat: its thread says (chatTurnOf); a hierarchy plan at review waits for the person.
    expect(channelState(session(), undefined, 'working')).toBe('working'); expect(channelState(session({ turnOpen: true }), undefined, 'ready')).toBe('ready');
    expect(channelState(session(), undefined, 'review')).toBe('waiting');
    expect(CHANNEL_STATES.ready.glyph).not.toBe(CHANNEL_STATES.idle.glyph); expect(CHANNEL_STATES.ready.glyph).not.toBe(CHANNEL_STATES.working.glyph);
  });
  it('reads a chat turn from its thread and its Round Table', () => {
    const chat = { ...session(), config: { ...createSession('claude').config, chat: true } } as Session;
    const thread = (patch: object = {}) => ({ runId: 'run-1', items: [], results: {}, busy: false, model: null, ...patch });
    expect(chatTurnOf(session(), [], {})).toBeNull();
    expect(chatTurnOf(chat, [chat], {})).toBe('ready');
    expect(chatTurnOf(chat, [chat], { [chat.id]: thread({ busy: true }) })).toBe('working');
    expect(chatTurnOf(chat, [chat], { [chat.id]: thread({ table: { kind: 'discussion', phase: 'idle' } }) })).toBe('ready');
    expect(chatTurnOf(chat, [chat], { [chat.id]: thread({ table: { kind: 'discussion', phase: 'discussing' } }) })).toBe('working');
    expect(chatTurnOf(chat, [chat], { [chat.id]: thread({ table: { kind: 'hierarchy', phase: 'idle', chain: { step: 'plan-review' } } }) })).toBe('review');
  });
  it('tells phones and linked computers its tiles’ own Ready and plan at review, so they show what each tile shows (1.72)', () => {
    const chat = (id: string) => ({ ...session(), id, config: { ...createSession('claude').config, chat: true } } as Session);
    const thread = (patch: object) => ({ runId: 'run-1', items: [], results: {}, busy: false, model: null, ...patch }) as unknown as ChatThread;
    const sessions = [session({ id: 'idle-cli' }), session({ id: 'busy-cli', turnOpen: true }), session({ id: 'replied', unseen: true }), chat('your-turn'), chat('plan'), session({ id: 'asks', attention: { message: 'Approve?', at: '' } })];
    useWorkspaceStore.setState({ sessions }); useChatStore.setState({ threads: { 'your-turn': thread({ table: { kind: 'discussion', phase: 'idle' } }), plan: thread({ table: { kind: 'hierarchy', phase: 'idle', chain: { step: 'plan-review' } } }) } });
    try {
      const turns = remoteTurns(sessions);
      // A discussion Round Table at "Your turn" is Ready; a hierarchy plan at review is Needs you, with no approval.
      expect(turns).toEqual({ ready: ['idle-cli', 'replied', 'your-turn'], review: ['plan'] });
      const remote = (item: Session) => remoteChannelState({ running: true, attention: item.attention?.message ?? null, ...(item.unseen ? { done: true as const } : {}), ...(turns.ready.includes(item.id) ? { ready: true as const } : {}), ...(turns.review.includes(item.id) ? { review: true as const } : {}) });
      for (const item of sessions) expect(remote(item)).toBe(channelState(item));
    } finally { useWorkspaceStore.setState({ sessions: [] }); useChatStore.setState({ threads: {} }); }
  });
  it('never takes a channel at work for one that can be restarted, though its last reply is unread', () => {
    const again = session({ id: 'again', unseen: true, turnOpen: true }); const read = session({ id: 'read', unseen: true });
    expect(channelState(again)).toBe('done'); expect(channelBusy(again)).toBe(true); expect(channelBusy(read)).toBe(false); expect(channelBusy(session({ attention: { message: 'Approve?', at: '' } }))).toBe(true);
    // What a phone is told says the same: Ready beside an unread reply only between turns.
    expect(remoteTurns([again, read]).ready).toEqual(['read']);
    expect(betweenTurns({ running: true, attention: null, done: true })).toBe(false); expect(betweenTurns({ running: true, attention: null, done: true, ready: true })).toBe(true); expect(betweenTurns({ running: false, attention: null, ready: true })).toBe(false);
  });
  it('names each state in plain words, in sentence case', () => {
    expect(Object.values(CHANNEL_STATES).map((state) => state.word)).toEqual(['Idle', 'Starting', 'Working', 'Ready', 'Needs you', 'Replied', 'Finished', 'Failed', 'Near limit']);
  });
  it('treats a stopped run as finished, and waits over a near limit', () => {
    expect(channelState(session({ status: 'exited', exitCode: 143, error: null }))).toBe('finished');
    expect(channelState(session({ attention: { message: '', at: '' } }), usage({ context: { used: 190, limit: 200 } }))).toBe('waiting');
  });
  it('uses 80% of the context window or the session budget as the limit threshold', () => {
    expect(channelState(session({ turnOpen: true }), usage({ context: { used: 159, limit: 200 } }))).toBe('working');
    expect(channelState(session({ budget: { tokens: 1000, costUSD: null, contextPercent: 100 } }), usage({ input: 700, output: 100 }))).toBe('limit');
    expect(channelState(session({ budget: { tokens: 1000, costUSD: null, contextPercent: 100 } }), usage({ input: 600, output: 100 }))).toBe('ready');
    expect(channelState(session({ budget: { tokens: null, costUSD: 1, contextPercent: 100 } }), usage({ cost: 0.85 }))).toBe('limit');
    expect(channelState(session({ budget: { tokens: null, costUSD: null, contextPercent: 50 } }), usage({ context: { used: 82, limit: 200 } }))).toBe('limit');
  });
});

describe('alerts and totals', () => {
  it('orders alerts waiting, failed, limit and numbers channels by tile order', () => {
    const sessions = [session({ id: 'a', runId: 'ra', status: 'exited', exitCode: 2, error: 'boom' }), session({ id: 'b', runId: 'rb' }), session({ id: 'c', runId: 'rc', attention: { message: 'x', at: '' } }), session({ id: 'd', runId: 'rd' })];
    const records = [usage({ runId: 'rb', context: { used: 184, limit: 200 } }), usage({ runId: 'rd' })];
    expect(channelAlerts(sessions, records).map((alert) => alert.text)).toEqual(['CH3 needs approval', 'CH1 failed', 'CH2 ctx 92%']);
  });
  it("sums today's input and output tokens, excluding cache, and leaves cost null when nothing is priced", () => {
    const now = new Date(2026, 9, 24, 15); const yesterday = new Date(2026, 9, 23, 23);
    // Claude reports cache reads apart from input; Codex counts them inside input, so they are taken out.
    expect(todayTotals([usage({ engine: 'claude', timestamp: now.toISOString(), cached: 9999 }), usage({ timestamp: yesterday.toISOString() })], now)).toEqual({ tokens: 120, cost: null });
    expect(todayTotals([usage({ timestamp: now.toISOString(), input: 100, cached: 40, output: 20 })], now)).toEqual({ tokens: 80, cost: null });
    expect(todayTotals([usage({ timestamp: now.toISOString(), cost: 0.25 }), usage({ timestamp: now.toISOString(), cost: 0.5 })], now)).toEqual({ tokens: 240, cost: 0.75 });
    // A run that started yesterday counts only what it used today; a run with nothing today adds nothing.
    expect(todayTotals([usage({ timestamp: yesterday.toISOString(), days: { [localDay(yesterday)]: { tokens: 500, cost: 1 }, [localDay(now)]: { tokens: 70, cost: 0.1 } } }), usage({ timestamp: now.toISOString(), days: { [localDay(yesterday)]: { tokens: 9, cost: null } } })], now)).toEqual({ tokens: 70, cost: 0.1 });
  });
});

describe('terminal activity', () => {
  afterEach(() => { forgetActivity('t'); useActivityStore.setState({ samples: {} }); });
  it('keeps a 120 s window of output per second, oldest first, and drops quiet channels', () => {
    recordActivity('t', 10); recordActivity('t', 5); tickActivity();
    expect(activitySamples('t')).toHaveLength(ACTIVITY_WINDOW); expect(activitySamples('t').at(-1)).toBe(15);
    recordActivity('t', 7); tickActivity(); expect(activitySamples('t').slice(-2)).toEqual([15, 7]);
    for (let second = 0; second < ACTIVITY_WINDOW; second++) tickActivity();
    expect(useActivityStore.getState().samples).not.toHaveProperty('t'); expect(activitySamples('t').every((value) => value === 0)).toBe(true);
  });
  it('moves by the seconds that passed when a timer fires late (a hidden window)', () => {
    const start = Date.now() + 1000000;
    recordActivity('t', 4); tickActivity(start); recordActivity('t', 9); tickActivity(start + 60000);
    expect(activitySamples('t').slice(-61)).toEqual([4, ...Array(59).fill(0), 9]);
    tickActivity(start + 60000 + 10 * 60000); expect(useActivityStore.getState().samples).not.toHaveProperty('t');
  });
  it('ignores focus and mouse reports as answers', () => {
    expect(isPersonInput('\x1b[I')).toBe(false); expect(isPersonInput('\x1b[O\x1b[<0;10;5M\x1b[<0;10;5m')).toBe(false);
    expect(isPersonInput('y')).toBe(true); expect(isPersonInput('\r')).toBe(true); expect(isPersonInput('\x1b[I1')).toBe(true);
    // Replies to the CLI's own queries (cursor position, device attributes, OSC colours) are not the person either.
    expect(isPersonInput('\x1b[12;40R')).toBe(false); expect(isPersonInput('\x1b[?1;2c\x1b[>0;276;0c')).toBe(false); expect(isPersonInput('\x1b]11;rgb:0b0b/1010/1010\x1b\\')).toBe(false);
    expect(withoutTerminalReplies('\x1b[12;40Ry\x1b[A')).toBe('y\x1b[A'); expect(withoutTerminalReplies('\x1b[B\r')).toBe('\x1b[B\r');
  });
});

describe('attention in the workspace store', () => {
  beforeEach(() => { const sessions = [createSession('claude'), createSession('codex')]; useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, 'columns') }); });
  it('marks the running run as waiting, clears it on input or exit, and never saves it', () => {
    const state = useWorkspaceStore.getState(); const id = state.sessions[0].id; const snapshot = savedWorkspace();
    state.markStarting(id); state.applyEvent({ type: 'started', sessionId: id, runId: 'r1', engine: 'claude', pid: 1, cwd: '/p' });
    state.applyEvent({ type: 'attention', sessionId: id, runId: 'other-run', message: 'stale', at: new Date().toISOString() });
    expect(useWorkspaceStore.getState().sessions[0].attention).toBeNull();
    state.applyEvent({ type: 'attention', sessionId: id, runId: 'r1', message: 'Claude needs your permission to use Bash', at: new Date().toISOString() });
    expect(useWorkspaceStore.getState().sessions[0].attention?.message).toBe('Claude needs your permission to use Bash');
    expect(savedWorkspace()).toEqual(snapshot);
    state.clearAttention(id, '2000-01-01T00:00:00.000Z'); expect(useWorkspaceStore.getState().sessions[0].attention?.message).toBe('Claude needs your permission to use Bash');
    state.clearAttention(id, new Date(Date.now() + 1000).toISOString()); expect(useWorkspaceStore.getState().sessions[0].attention).toBeNull();
    state.applyEvent({ type: 'attention', sessionId: id, runId: 'r1', message: 'again', at: new Date().toISOString() });
    state.applyEvent({ type: 'exit', sessionId: id, runId: 'r1', exitCode: 0 });
    expect(useWorkspaceStore.getState().sessions[0].attention).toBeNull();
  });
  it('saves the conversation a Claude terminal moved to, so a restart resumes it; never for another run or a chat', () => {
    const state = useWorkspaceStore.getState(); const id = state.sessions[0].id; const moved = '11111111-2222-4333-8444-555555555555';
    state.markStarting(id); state.applyEvent({ type: 'started', sessionId: id, runId: 'r1', engine: 'claude', pid: 1, cwd: '/p' });
    state.applyEvent({ type: 'conversation', sessionId: id, runId: 'other-run', conversationId: moved });
    expect((useWorkspaceStore.getState().sessions[0].config as { resumeId?: string }).resumeId).toBeUndefined();
    state.applyEvent({ type: 'conversation', sessionId: id, runId: 'r1', conversationId: moved });
    expect(savedWorkspace().sessions[0].config).toMatchObject({ engine: 'claude', resumeId: moved });
    useWorkspaceStore.setState((current) => ({ sessions: current.sessions.map((session, index) => index === 0 && session.config.engine === 'claude' ? { ...session, config: { ...session.config, chat: true, resumeId: 'chat-id' } } : session) }));
    state.applyEvent({ type: 'conversation', sessionId: id, runId: 'r1', conversationId: moved });
    expect(useWorkspaceStore.getState().sessions[0].config).toMatchObject({ resumeId: 'chat-id' });
  });
  it('does not show a stopped channel as failed because of an input error from while it ran', () => {
    const state = useWorkspaceStore.getState(); const id = state.sessions[0].id;
    state.markStarting(id); state.applyEvent({ type: 'started', sessionId: id, runId: 'r1', engine: 'claude', pid: 1, cwd: '/p' });
    state.setSessionError(id, 'The native terminal connection was lost.');
    // Stop exits with 130 and no diagnostic.
    state.applyEvent({ type: 'exit', sessionId: id, runId: 'r1', exitCode: 130 });
    expect(channelState(useWorkspaceStore.getState().sessions[0])).toBe('finished');
    // A run that fails with a diagnostic is still shown as failed.
    state.markStarting(id); state.applyEvent({ type: 'started', sessionId: id, runId: 'r2', engine: 'claude', pid: 1, cwd: '/p' });
    state.applyEvent({ type: 'exit', sessionId: id, runId: 'r2', exitCode: 1, diagnostic: 'Claude Code exited: invalid model' });
    expect(channelState(useWorkspaceStore.getState().sessions[0])).toBe('failed');
  });
  it('orders a phone answer against the time the host saw the prompt, not when the window processed it', () => {
    const state = useWorkspaceStore.getState(); const id = state.sessions[0].id;
    state.markStarting(id); state.applyEvent({ type: 'started', sessionId: id, runId: 'r1', engine: 'claude', pid: 1, cwd: '/p' });
    // Both events were queued while the window was busy: the prompt at 10:00:00, the answer from the phone at 10:00:05.
    state.applyEvent({ type: 'attention', sessionId: id, runId: 'r1', message: 'Approve?', at: '2026-10-24T10:00:00.000Z' });
    state.applyEvent({ type: 'answered', sessionId: id, runId: 'r1', at: '2026-10-24T10:00:05.000Z' });
    expect(useWorkspaceStore.getState().sessions[0].attention).toBeNull();
    // An answer from before a newer prompt leaves that prompt in place.
    state.applyEvent({ type: 'attention', sessionId: id, runId: 'r1', message: 'Again?', at: '2026-10-24T10:01:00.000Z' });
    state.applyEvent({ type: 'answered', sessionId: id, runId: 'r1', at: '2026-10-24T10:00:30.000Z' });
    expect(useWorkspaceStore.getState().sessions[0].attention?.message).toBe('Again?');
  });
});

describe('a Round Table channel’s tokens today', () => {
  it('count every agent at a hierarchy table: the builder, the reviewer and the planner', () => {
    const lead = { ...session({ id: 'lead' }), roundTable: { partner: 'rev', planner: 'plan', kind: 'hierarchy' as const, driver: 'claude' as const, rounds: 2 } };
    const sessions = [lead, session({ id: 'rev' }), session({ id: 'plan' })];
    const records = [usage({ sessionId: 'lead' }), usage({ sessionId: 'rev', runId: 'r2' }), usage({ sessionId: 'plan', runId: 'r3' })];
    const one = channelToday('lead', records).tokens;
    expect(channelTokensToday(sessions, 'lead', records)).toBe(one * 3);
  });
});
