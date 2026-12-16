import type { ReactNode } from 'react';
import { Users } from 'lucide-react';
import { roomTurnHead } from '../../../shared/bot-room';
import type { ThreadEntry } from '../chat/ChatParts';

/**
 * A Team room turn in the bot's own chat (docs/bots.md, section 23): the room's request reaches the bot there, so its
 * chat would fill with room traffic. Each such turn (Trace's message, by its room head, and what the bot did until the
 * next message) is folded into one line, "Worked on a team room request", which opens to show all of it. An approval or
 * a question still waiting for the person in that turn stays outside the fold, where it can be answered.
 */
export type TurnPart = { room: false; key: string; entries: ThreadEntry[] }
  | { room: true; key: string; /** The room's message and what the bot did, without what still waits for the person. */ entries: ThreadEntry[]; waiting: ThreadEntry[]; /** Its reply is still under way. */ live: boolean };
/** The thread as parts: runs of ordinary messages, and each room turn on its own. */
export function roomTurnParts(entries: readonly ThreadEntry[]): TurnPart[] {
  const parts: TurnPart[] = []; let open: Extract<TurnPart, { room: true }> | null = null;
  for (const entry of entries) {
    const { item } = entry;
    if (item.kind === 'user') { open = roomTurnHead(item.text) ? { room: true, key: item.id, entries: [entry], waiting: [], live: false } : null; if (open) { parts.push(open); continue; } }
    if (open) { if (item.kind === 'permission' && !item.answer) open.waiting.push(entry); else open.entries.push(entry); continue; }
    const last = parts.at(-1); if (last && !last.room) last.entries.push(entry); else parts.push({ room: false, key: item.id, entries: [entry] });
  }
  const last = parts.at(-1); if (last?.room) last.live = Boolean(entries.at(-1)?.thread.busy);
  return parts;
}
/** ChatView's `fold` for a bot's chat: ordinary messages as they are, each room turn folded. `draw` draws entries as the thread does. */
export function foldRoomTurns(entries: ThreadEntry[], draw: (entries: ThreadEntry[]) => ReactNode): ReactNode {
  const parts = roomTurnParts(entries); if (!parts.some((part) => part.room)) return draw(entries);
  return parts.map((part) => !part.room ? <div key={part.key} className="bot-turn-plain">{draw(part.entries)}</div>
    : <div key={part.key} className="bot-turn-plain"><details className="bot-room-turn" data-chat-item={part.key}>
      <summary><Users aria-hidden="true" /><span>{part.live ? 'Working on a team room request' : 'Worked on a team room request'}</span><small>Its result is in the team room</small></summary>
      <div className="bot-room-turn-body">{draw(part.entries)}</div></details>{part.waiting.length > 0 && draw(part.waiting)}</div>);
}
