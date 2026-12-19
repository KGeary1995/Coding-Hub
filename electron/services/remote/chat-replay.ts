import { KEPT_THUMBNAIL_DATA, KEPT_THUMBNAIL_MESSAGES, SUBAGENT_REPLAY_STEPS, thumbnailsOf, type ChatEnvelope, type ChatEvent, type ChatHistoryMessage } from '../../../shared/chat';
import type { ChatReplay } from '../../../shared/remote';

/** Per chat channel: its current run's last events, at most this many and this much JSON. */
export const CHAT_REPLAY_EVENTS = 300; export const CHAT_REPLAY_BYTES = 2 * 1024 * 1024;
/** A resumed chat's `history` event is trimmed from its oldest messages to this, so it cannot push out the live run. */
const HISTORY_BYTES = 1024 * 1024;
const CHANNELS = 32;
/** The most subagent steps a channel's replay keeps, of all its subagents together. */
const SUBAGENT_REPLAY_ALL = CHAT_REPLAY_EVENTS / 3;
/** `size`: its JSON's length without thumbnails, which have their own budget (fitThumbnails). */
interface Kept { event: ChatEvent; size: number }
/** An event's JSON length without the thumbnails of the person's images. */
const plainSize = (value: unknown) => JSON.stringify(value, (key, item) => key === 'thumbnails' ? undefined : item).length;

/**
 * Recent chat events per channel, so a phone or another computer opening a chat sees its thread without re-reading the
 * CLI's transcript. Chat events carry no full images (a table's go through forFollowers first): only the thumbnails of the
 * person's images, kept for the newest KEPT_THUMBNAIL_MESSAGES messages with images and KEPT_THUMBNAIL_DATA in all, outside
 * the byte budget (so a few images do not push the conversation out); older messages keep how many images they had.
 * Streamed text is folded: consecutive pieces of one message join, and the finished message replaces them.
 */
export class ChatReplayBuffer {
  private sessions = new Map<string, { runId: string; events: Kept[]; bytes: number }>();

  record({ sessionId, runId, event }: ChatEnvelope) {
    let entry = this.sessions.get(sessionId);
    // A new run starts a new thread: a restarted chat sends its `history` again.
    if (!entry || entry.runId !== runId) {
      this.sessions.delete(sessionId); entry = { runId, events: [], bytes: 0 }; this.sessions.set(sessionId, entry);
      while (this.sessions.size > CHANNELS) this.sessions.delete(this.sessions.keys().next().value!);
    }
    const last = entry.events.at(-1);
    if (event.type === 'delta' && last?.event.type === 'delta' && last.event.messageId === event.messageId) {
      // Its size grows by the piece's (JSON escapes characters one by one), so a long reply is not serialized whole per piece.
      const joined: ChatEvent = { ...last.event, text: last.event.text + event.text }; const size = last.size + JSON.stringify(event.text).length - 2;
      entry.bytes += size - last.size; entry.events[entry.events.length - 1] = { event: joined, size }; this.trim(entry); return;
    }
    if (event.type === 'assistant') this.remove(entry, (kept) => kept.event.type === 'delta' && kept.event.messageId === event.messageId);
    // Only the latest Round Table state matters to a viewer that joins later.
    if (event.type === 'table') this.remove(entry, (kept) => kept.event.type === 'table');
    // The same for the command list, which can be tens of kilobytes: each one replaces the last.
    if (event.type === 'commands') this.remove(entry, (kept) => kept.event.type === 'commands');
    // A subagent's last steps only, and a third of the replay for all of them: hundreds would push the conversation itself out.
    if (event.type === 'subagent') {
      const steps = entry.events.filter((kept) => kept.event.type === 'subagent'); const own = steps.filter((kept) => kept.event.type === 'subagent' && kept.event.parentId === event.parentId);
      const oldest = new Set([...own.slice(0, Math.max(0, own.length - SUBAGENT_REPLAY_STEPS + 1)), ...steps.slice(0, Math.max(0, steps.length - SUBAGENT_REPLAY_ALL + 1))]);
      if (oldest.size) this.remove(entry, (kept) => oldest.has(kept));
    }
    const kept = event.type === 'history' ? fitHistory(event) : event;
    const size = plainSize(kept); entry.events.push({ event: kept, size }); entry.bytes += size; this.trim(entry);
    if ((event.type === 'user' && event.thumbnails !== undefined) || event.type === 'history') fitThumbnails(entry.events);
  }
  take(sessionId: string): ChatReplay {
    const entry = this.sessions.get(sessionId);
    return { sessionId, runId: entry?.runId ?? null, events: entry ? entry.events.map((kept) => kept.event) : [] };
  }
  sessionIds() { return [...this.sessions.keys()]; }
  forget(sessionId: string) { this.sessions.delete(sessionId); }
  clear() { this.sessions.clear(); }

  private remove(entry: { events: Kept[]; bytes: number }, match: (kept: Kept) => boolean) {
    entry.events = entry.events.filter((kept) => { if (!match(kept)) return true; entry.bytes -= kept.size; return false; });
  }
  /** Oldest first out, always keeping the newest event. */
  private trim(entry: { events: Kept[]; bytes: number }) {
    while (entry.events.length > 1 && (entry.events.length > CHAT_REPLAY_EVENTS || entry.bytes > CHAT_REPLAY_BYTES)) entry.bytes -= entry.events.shift()!.size;
  }
}

/**
 * A chat event as phones and linked computers get it: a Round Table's images (the task's, up to 6 MB of base64, and a
 * waiting message's) go as a count only. No follower shows them, and every table state would carry them: stringified for
 * each follower on the main process, and enough to push the rest of the thread out of the replay (CHAT_REPLAY_BYTES).
 * The seats' catch-up notes (up to 160 KB a seat) are left out for the same reason: only the owning window saves them.
 */
export function forFollowers(envelope: ChatEnvelope): ChatEnvelope {
  const { event } = envelope; if (event.type !== 'table' || !event.table) return envelope;
  const { waitingImages, chain, missed, ...table } = event.table; if (!waitingImages?.length && !chain?.images?.length && !missed) return envelope;
  const kept = chain ? (({ images: _images, ...rest }) => rest)(chain) : undefined;
  return { ...envelope, event: { ...event, table: { ...table, ...(kept ? { chain: kept } : {}), ...(waitingImages?.length ? { waitingImageCount: waitingImages.length } : {}) } } };
}

/** Drops a resumed chat's oldest earlier messages until its history fits HISTORY_BYTES (thumbnails aside: fitThumbnails). */
function fitHistory(event: Extract<ChatEvent, { type: 'history' }>): ChatEvent {
  if (plainSize(event) <= HISTORY_BYTES) return event;
  const messages = [...event.messages]; let size = plainSize(event);
  while (messages.length && size > HISTORY_BYTES) size -= plainSize(messages.shift()) + 1;
  // Tool results for messages no longer kept go too.
  const ids = new Set(messages.flatMap((message) => message.role === 'assistant' ? message.blocks.flatMap((block) => block.type === 'tool' ? [block.id] : []) : []));
  const results = Object.fromEntries(Object.entries(event.results).filter(([id]) => ids.has(id)));
  return { type: 'history', messages, results, ...(event.working ? { working: true as const } : {}) };
}

/**
 * Keeps the thumbnails of the newest KEPT_THUMBNAIL_MESSAGES messages with images, in `user` events and a resumed
 * chat's history, up to KEPT_THUMBNAIL_DATA characters in all; older ones lose theirs and keep their count. Thumbnails
 * that are not the host's (a linked computer on another version) are dropped. Events are replaced, never changed.
 */
function fitThumbnails(events: Kept[]) {
  let messages = 0; let data = 0;
  /** The thumbnails to keep of the next message, newest first; undefined for none. */
  const fit = (value: unknown): string[] | undefined => {
    const valid = thumbnailsOf(value); const size = valid.reduce((sum, url) => sum + url.length, 0);
    if (!valid.length || messages >= KEPT_THUMBNAIL_MESSAGES || data + size > KEPT_THUMBNAIL_DATA) { if (valid.length) messages = KEPT_THUMBNAIL_MESSAGES; return undefined; }
    messages++; data += size; return valid;
  };
  /** Whether `next` (a subset of `value` from fit) differs from what the message has. */
  const changed = (value: unknown, next: string[] | undefined) => next ? !Array.isArray(value) || value.length !== next.length : value !== undefined;
  for (let index = events.length - 1; index >= 0; index--) {
    const kept = events[index]; const event = kept.event;
    if (event.type === 'user' && event.thumbnails !== undefined) {
      const next = fit(event.thumbnails); if (!changed(event.thumbnails, next)) continue;
      const { thumbnails: _dropped, ...rest } = event; events[index] = { ...kept, event: next ? { ...rest, thumbnails: next } : rest };
    } else if (event.type === 'history' && Array.isArray(event.messages)) {
      let messagesChanged = false; const list: ChatHistoryMessage[] = [...event.messages];
      for (let at = list.length - 1; at >= 0; at--) {
        const message = list[at]; if (message?.role !== 'user' || message.thumbnails === undefined) continue;
        const next = fit(message.thumbnails); if (!changed(message.thumbnails, next)) continue;
        const { thumbnails: _dropped, ...rest } = message; list[at] = next ? { ...rest, thumbnails: next } : rest; messagesChanged = true;
      }
      if (messagesChanged) events[index] = { ...kept, event: { ...event, messages: list } };
    }
  }
}

/**
 * A chat event as the owning window gets it: a message it sent itself (not `remote`) without thumbnails, as the window
 * shows that message with its own images and never reads them.
 */
export function forWindow(envelope: ChatEnvelope): ChatEnvelope {
  const { event } = envelope; if (event.type !== 'user' || event.remote || event.thumbnails === undefined) return envelope;
  const { thumbnails: _dropped, ...rest } = event; return { ...envelope, event: rest };
}
