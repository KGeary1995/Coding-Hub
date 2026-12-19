import { useEffect, useState } from 'react';
import { Minimize2 } from 'lucide-react';
import type { UsageRecord } from '../../../shared/hub';
import { compact as short } from '../shell/compact';
import { chatFailed, chatSent } from '../../state/chat-store';

/**
 * T3 Code's idle compaction ("When you return", its default): a long Claude conversation left idle is offered a compact
 * before the next message, which would otherwise send all of it again. Its figures: more than 200,000 tokens, and an
 * hour without a reply (it gives an hour as Claude's prompt cache on a subscription; Trace has not measured that).
 */
export const IDLE_COMPACT_TOKENS = 200_000;
export const IDLE_COMPACT_MS = 60 * 60 * 1000;

/**
 * Whether to offer it: a Claude chat at rest whose last reply is over an hour old and over the size. `lastReply`, not
 * `timestamp`: that is when the run started, so a long chat open an hour was offered it after every reply (2026-12-04).
 */
export function idleCompactDue(usage: Pick<UsageRecord, 'lastReply' | 'context'> | undefined, now: number) {
  const used = usage?.context?.used ?? 0; const at = usage?.lastReply ? Date.parse(usage.lastReply) : NaN;
  return used > IDLE_COMPACT_TOKENS && Number.isFinite(at) && now - at >= IDLE_COMPACT_MS;
}

/** Keep, by channel: outside the component, so maximising the tile or opening another page (a new ChatView) keeps it, like chatDrafts. */
export const idleCompactKept = new Map<string, string>();

/**
 * Above the message box: Compact (Claude's /compact, as one turn) or Keep (until the conversation moves on).
 * `onCompact`: how a phone or another computer's tab compacts, through its computer (the thread shows the host's `/compact` line);
 * the desktop's own sends the request itself. `usage`: from the run's usage record, or on a phone what the computer reported (RunContext).
 */
export function IdleCompact({ sessionId, runId, usage, onCompact }: { sessionId: string; runId: string; usage: Pick<UsageRecord, 'lastReply' | 'context'> | undefined; onCompact?: () => Promise<unknown> }) {
  const [now, setNow] = useState(() => Date.now()); const [, setKept] = useState(0);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  // Keep holds for this reply only: a new reply may be offered again an hour later.
  if (!idleCompactDue(usage, now) || idleCompactKept.get(sessionId) === `${runId}:${usage!.lastReply}`) return null;
  const compact = async () => {
    if (onCompact) { await onCompact(); return; }
    if (!window.codingHub) return;
    chatSent(sessionId, '/compact', []);
    const result = await window.codingHub.chat({ action: 'compact', sessionId, runId }).catch(() => null);
    if (!result?.ok) chatFailed(sessionId, result && !result.ok ? result.error.message : 'The conversation could not be compacted.');
  };
  return <div className="ui-banner info chat-idle-compact" role="status">
    <Minimize2 size={14} aria-hidden="true" />
    <p>This conversation is long ({short(usage!.context!.used)} tokens) and has been idle for over an hour. Compacting it first makes your next message smaller.</p>
    <div className="ui-actions"><button className="button secondary small" onClick={() => void compact()}>Compact</button><button className="button secondary small" onClick={() => { idleCompactKept.set(sessionId, `${runId}:${usage!.lastReply}`); setKept((count) => count + 1); }}>Keep</button></div>
  </div>;
}
