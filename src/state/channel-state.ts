import { isChatRun, type Session } from '../../shared/types';
import { freshInput, localDay, newTokens, type UsageRecord } from '../../shared/hub';
import { seatNames } from '../../shared/table-seats';
import { channelsOf, hiddenSeats, leadOf, seatsOf, useWorkspaceStore } from './workspace-store';
import { chatWorking, useChatStore, type ChatThread } from './chat-store';
import { STATE_WORDS, type ChannelState } from '../../shared/channel-state';
export type { ChannelState };

/**
 * Each state has a plain word and a colour (the tile's badge), and a glyph for places with no room for the word (the
 * status bar, the command menu, notices), so colour is never the only signal.
 */
export const CHANNEL_STATES: Record<ChannelState, { glyph: string; word: string; color: string }> = {
  idle: { glyph: '○', word: STATE_WORDS.idle, color: 'var(--tr-st-idle)' },
  starting: { glyph: '◌', word: STATE_WORDS.starting, color: 'var(--tr-st-starting)' },
  /** A turn is under way: the person's request went in and the agent has not ended its turn. */
  working: { glyph: '●', word: STATE_WORDS.working, color: 'engine' },
  /** Running and waiting for the person's next request: its turn ended and was seen, or nothing was asked yet (a Terminal channel always). */
  ready: { glyph: '›', word: STATE_WORDS.ready, color: 'var(--tr-st-ready)' },
  waiting: { glyph: '◆', word: STATE_WORDS.waiting, color: 'var(--tr-st-waiting)' },
  /** The agent finished its turn while the person looked elsewhere (1.32.1): still running, its reply not seen yet ("Replied"). */
  done: { glyph: '◇', word: STATE_WORDS.done, color: 'var(--tr-st-done)' },
  finished: { glyph: '✓', word: STATE_WORDS.finished, color: 'var(--tr-st-finished)' },
  failed: { glyph: '✕', word: STATE_WORDS.failed, color: 'var(--tr-st-failed)' },
  limit: { glyph: '▲', word: STATE_WORDS.limit, color: 'var(--tr-st-limit)' },
};

/** Share of the context window or the channel's budget in use (0–1+). Claude does not report its window size. */
export function limitRatio(session: Session, usage: UsageRecord | undefined) {
  if (!usage) return 0;
  const context = usage.context && usage.context.limit > 0 ? usage.context.used / usage.context.limit : 0;
  const budget = session.budget;
  if (!budget) return context;
  const tokens = newTokens(usage);
  return Math.max(
    context,
    budget.tokens ? tokens / budget.tokens : 0,
    budget.costUSD && usage.cost !== null ? usage.cost / budget.costUSD : 0,
    budget.contextPercent ? context * 100 / budget.contextPercent : 0,
  );
}

/** At this share of the context window or budget a working channel shows as near its limit. */
export const LIMIT_THRESHOLD = 0.8;

/**
 * Where a chat channel's turn stands, from its thread (and, for a Round Table it leads, its seats' threads): `review` is a
 * hierarchy table's plan waiting for the person's approval, `working` a reply (or a table's round) under way, `ready`
 * the person's turn ("Your turn" at a discussion table). Null for a channel that is not a chat.
 */
export type ChatTurn = 'working' | 'ready' | 'review';
export function chatTurnOf(session: Session, sessions: Session[], threads: Record<string, ChatThread | undefined>): ChatTurn | null {
  if (!isChatRun(session.config)) return null;
  const lead = threads[session.id]; if (!lead) return 'ready';
  if (lead.table?.kind === 'hierarchy' && lead.table.chain?.step === 'plan-review') return 'review';
  const seats = hiddenSeats(sessions, session.id).flatMap((seat) => threads[seat.id] ? [threads[seat.id]!] : []);
  return chatWorking(lead, seats) ? 'working' : 'ready';
}

/**
 * `chat`: a chat channel's turn (chatTurnOf); read from the chat store when not given. A terminal channel's turn is
 * `session.turnOpen`, the host's own midTurn check (a `turn` event), the same one phones are given as `ready`. A Terminal
 * channel (a plain shell) has no turns, so it is Ready while it runs.
 */
export function channelState(session: Session, usage?: UsageRecord, chat?: ChatTurn | null): ChannelState {
  if (session.status === 'error') return 'failed';
  // A stopped run exits without a diagnostic; only a failed one carries an error.
  if (session.status === 'exited') return session.exitCode !== 0 && session.error ? 'failed' : 'finished';
  if (session.status === 'idle') return 'idle';
  if (session.status === 'starting') return 'starting';
  if (session.attention) return 'waiting';
  const turn = chat !== undefined ? chat : chatTurnOf(session, useWorkspaceStore.getState().sessions, useChatStore.getState().threads);
  if (turn === 'review') return 'waiting';
  if (session.unseen) return 'done';
  if (limitRatio(session, usage) >= LIMIT_THRESHOLD) return 'limit';
  const working = turn ? turn === 'working' : session.config.engine !== 'shell' && session.turnOpen === true;
  return working ? 'working' : 'ready';
}

/**
 * What phones and linked computers are told of each channel's turn (RemoteChannel `ready` and `review`), read from
 * channelState itself so they show what its tile shows: Ready, and a hierarchy plan waiting at review (Needs you with no
 * approval). Read without usage, so near a limit stays the tile's own: such a channel between turns is Ready there.
 */
export function remoteTurns(sessions: Session[]) {
  const ready: string[] = []; const review: string[] = [];
  for (const session of channelsOf(sessions)) { const state = channelState(session); if (state === 'ready') ready.push(session.id); else if (state === 'waiting' && !session.attention) review.push(session.id); }
  return { ready, review };
}

/** The run's own usage record, so an earlier run in the same tile never colours this one. */
export function usageFor(session: Session, records: UsageRecord[]) {
  return session.runId ? records.find((record) => record.runId === session.runId) : undefined;
}

/** What a hidden seat is called in an alert: the name the person gave it, what it does at a hierarchy table, else its agent. */
function seatLabel(sessions: Session[], lead: Session, seat: Session) {
  const kind = lead.roundTable?.kind ?? 'discussion'; const seats = seatsOf(sessions, lead.id); const index = seats.findIndex((item) => item.seat.session === seat.id);
  const names = seatNames(seats.map((item) => ({ ...item.seat, engine: item.session?.config.engine === 'codex' ? 'codex' as const : 'claude' as const })), kind);
  return index >= 0 && (seats[index].seat.name?.trim() || kind === 'hierarchy') ? names[index] : seat.config.engine === 'codex' ? 'Codex' : 'Claude';
}
export interface ChannelAlert { sessionId: string; channel: number; state: 'waiting' | 'failed' | 'limit'; text: string }

/**
 * Channels that need the person: waiting first, then failed, then near a limit. Channel numbers follow tile order. A
 * Round Table's hidden seat is reported under its lead's number and named, and `sessionId` stays the seat's (its
 * approval is answered in the lead's tile, which jumpToChannel opens; Retry starts the seat).
 */
export function channelAlerts(sessions: Session[], records: UsageRecord[]): ChannelAlert[] {
  const order = { waiting: 0, failed: 1, limit: 2 } as const;
  const alerts: ChannelAlert[] = []; const tiles = channelsOf(sessions);
  sessions.forEach((session) => {
    const usage = usageFor(session, records); const state = channelState(session, usage);
    if (state !== 'waiting' && state !== 'failed' && state !== 'limit') return;
    // A hierarchy plan at review waits too, and Needs you lists it as a plan (needs-you.ts): no approval alert for it here.
    if (state === 'waiting' && !session.attention) return;
    const lead = leadOf(sessions, session.id); const index = tiles.indexOf(lead ?? session); if (index < 0) return;
    const channel = index + 1; const label = lead ? `CH${channel} ${seatLabel(sessions, lead, session)}` : `CH${channel}`;
    const text = state === 'waiting' ? `${label} needs approval` : state === 'failed' ? `${label} failed` : `${label} ${usage?.context && usage.context.limit > 0 ? `ctx ${Math.round(usage.context.used / usage.context.limit * 100)}%` : 'near budget'}`;
    alerts.push({ sessionId: session.id, channel, state, text });
  });
  return alerts.sort((a, b) => order[a.state] - order[b.state] || a.channel - b.channel);
}

/**
 * Input that was not read from cache. Codex counts cached input inside its input total; Claude reports cache reads
 * separately. Same normalisation as the cost estimate (electron/services/hub/telemetry.ts, usageCost).
 */
export { freshInput };

/** This computer's reported input + output tokens today (cache excluded) and cost, by local date. Cost is null when nothing is priced. */
export function todayTotals(records: UsageRecord[], now = new Date()) {
  const today = localDay(now); let tokens = 0; let cost: number | null = null;
  for (const record of records) {
    if (record.machine) continue;
    // Usage by day, where the run reports it; older records count on the day the run started.
    const started = new Date(record.timestamp);
    const day = record.days ? record.days[today] : !Number.isNaN(started.getTime()) && localDay(started) === today ? { tokens: newTokens(record), cost: record.cost } : undefined;
    if (!day) continue;
    tokens += day.tokens;
    if (day.cost !== null) cost = (cost ?? 0) + day.cost;
  }
  return { tokens, cost };
}
/**
 * One channel's tokens today on this computer, over all its runs: a channel that restarts (or Trace that restarts)
 * starts a new run, often resuming the same conversation, and the day's count carries on.
 */
export const channelToday = (sessionId: string, records: UsageRecord[], now = new Date()) => todayTotals(records.filter((record) => record.sessionId === sessionId), now);
/** New tokens today in a channel as the person sees it: its own, and every hidden seat's at the Round Table it leads. */
export const channelTokensToday = (sessions: Session[], sessionId: string, records: UsageRecord[], now = new Date()) =>
  [sessionId, ...hiddenSeats(sessions, sessionId).map((seat) => seat.id)].reduce((sum, id) => sum + channelToday(id, records, now).tokens, 0);
