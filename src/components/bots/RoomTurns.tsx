import { useState, type ReactNode } from 'react';
import { Users } from 'lucide-react';
import { roomTurnHead } from '../../../shared/bot-room';
import type { ChatItem } from '../../state/chat-store';
import type { ThreadEntry } from '../chat/ChatParts';

/**
 * A Team room turn in the bot's own chat (docs/bots.md, section 23): the room's request reaches the bot there, so its
 * chat would fill with room traffic. Each such turn (Trace's message, by its room head, and what the bot did until the
 * next message) is folded into one line, "Worked on a team room request", which opens to show all of it. An approval or
 * a question still waiting for the person in that turn stays outside the fold, where it can be answered, and so does
 * every line that is not the turn's own (`turnSplit`): why a message of the person's was not sent, a pause, a routine
 * that ran on its own.
 */
export type TurnPart = { room: false; key: string; entries: ThreadEntry[] }
  | { room: true; key: string; /** The room's message and what the bot did, without what still waits for the person. */ entries: ThreadEntry[]; waiting: ThreadEntry[]; /** Trace's lines that are not the turn's, shown after the fold. */ after: ThreadEntry[]; /** Its reply is still under way. */ live: boolean };
/**
 * What came after a room turn's message, up to the next message, as the turn's own (`inside`) and not (`outside`). The
 * thread does not say where a reply ended, so: an error line is never folded away (the reason a message was refused, or
 * the turn's own failure, must be seen), and neither is a line of Trace's after the last thing the bot did, once the turn
 * is over (`live` false): "Stopped by you.", a pause, "ran on its own". A line of Trace's with more of the turn after it
 * (a window that loaded again mid-turn) stays with the turn.
 */
export function turnSplit<T>(rest: readonly T[], itemOf: (entry: T) => ChatItem, live: boolean): { inside: T[]; outside: T[] } {
  let last = -1; rest.forEach((entry, index) => { if (itemOf(entry).kind !== 'notice') last = index; });
  const inside: T[] = []; const outside: T[] = [];
  rest.forEach((entry, index) => { const item = itemOf(entry); (item.kind === 'notice' && (item.error || (index > last && !live)) ? outside : inside).push(entry); });
  return { inside, outside };
}
const entryItem = (entry: ThreadEntry) => entry.item;
/** The thread as parts: runs of ordinary messages, and each room turn on its own. */
export function roomTurnParts(entries: readonly ThreadEntry[]): TurnPart[] {
  const parts: TurnPart[] = []; const rests = new Map<TurnPart, ThreadEntry[]>(); let open: Extract<TurnPart, { room: true }> | null = null;
  for (const entry of entries) {
    const { item } = entry;
    if (item.kind === 'user') { open = roomTurnHead(item.text) ? { room: true, key: item.id, entries: [entry], waiting: [], after: [], live: false } : null; if (open) { parts.push(open); rests.set(open, []); continue; } }
    if (open) { rests.get(open)!.push(entry); continue; }
    const last = parts.at(-1); if (last && !last.room) last.entries.push(entry); else parts.push({ room: false, key: item.id, entries: [entry] });
  }
  const last = parts.at(-1);
  for (const part of parts) {
    if (!part.room) continue; part.live = part === last && Boolean(entries.at(-1)?.thread.busy);
    const { inside, outside } = turnSplit(rests.get(part)!, entryItem, part.live); part.after = outside;
    for (const entry of inside) { if (entry.item.kind === 'permission' && !entry.item.answer) part.waiting.push(entry); else part.entries.push(entry); }
  }
  return parts;
}
/** Keep the summary and its focus target mounted. Drawing every hidden tool result can cost more than the visible chat. */
export function RoomDetails({ className, item, summary, children }: { className: string; item?: string; summary: ReactNode; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className={className} data-chat-item={item} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>{open && children()}
  </details>;
}

/**
 * ChatView's `fold` for a bot's chat: ordinary messages as they are, each room turn folded. `draw` draws entries as the
 * thread does. Every part is drawn in a box of its own, keyed by its first message, whether or not the chat has a room
 * turn yet: a chat's first room turn then leaves what was drawn before it where it is (nothing is made again).
 */
export function foldRoomTurns(entries: ThreadEntry[], draw: (entries: ThreadEntry[]) => ReactNode): ReactNode {
  return roomTurnParts(entries).map((part) => !part.room ? <div key={part.key} className="bot-turn-plain">{draw(part.entries)}</div>
    : <div key={part.key} className="bot-turn-plain"><RoomDetails className="bot-room-turn" item={part.key}
      summary={<><Users aria-hidden="true" /><span>{part.live ? 'Working on a team room request' : 'Worked on a team room request'}</span><small>Its result is in the team room</small></>}>
      {() => <div className="bot-room-turn-body">{draw(part.entries)}</div>}</RoomDetails>{part.waiting.length > 0 && draw(part.waiting)}{part.after.length > 0 && draw(part.after)}</div>);
}
