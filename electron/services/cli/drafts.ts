import { isPersonInput, withoutTerminalReplies } from '../../../shared/terminal-input';
import { HubError } from './engine-adapter';
import type { MessageDelivery } from '../../../shared/ipc';

/**
 * Hold while typing (idea from herdr-core, Apache-2.0; no code taken): a message an agent, a plugin or Trace's checks send
 * to a terminal channel is typed in as keys, so if the person has half-written a line there, the message would be mixed
 * into it and their Enter would send both. While the person has a draft, such messages wait here, in order, and go in once
 * the draft is sent or cleared, or 60 s after the person's last key. A channel that stops drops them, and each sender is told.
 * Trace's own requests from the window (a task, a bot task routine's, the handoff request, review comments) wait here too
 * (main.ts submitSession); the person's own keys, and so their answers to prompts, never do.
 *
 * A draft is printable text typed (or pasted) since the last Enter, or Ctrl+C where it clears the line (Claude Code and
 * Codex do; Gemini CLI keeps the line and only offers to exit, seen 2026-12-05 with agy 1.5.22, so elsewhere a draft
 * stays until Enter or the 60 s pass). Backspace and Delete take one character
 * back, so backspacing everything also ends it. Keys that change the line without typing (arrows, history, Tab
 * completion, an image paste key) are not counted: a line recalled from history is not seen as a draft, and one emptied
 * another way stays a draft until the 60 s pass.
 */
export const DRAFT_EXPIRY_MS = 60_000;
export type { MessageDelivery };
/** Why a message is held: the person's draft, an approval the channel waits on, or earlier messages still waiting there. */
export type HoldReason = 'typing' | 'approval' | 'queue';
/** What a sender is told about a message held for `channel` ("CH3"), by why it waits. */
export function heldNote(reason: HoldReason, channel: string) {
  if (reason === 'approval') return `${channel} is waiting for the person to answer an approval. The message goes in, in order, once that is answered or closed.`;
  if (reason === 'queue') return `Earlier messages to ${channel} are going in first. The message goes in after them, in order.`;
  return `The person is typing in ${channel}. The message goes in, in order, once they send or clear what they are typing, or 60 seconds after their last key.`;
}
export interface Draft { length: number; pasting: boolean }
interface Held { text: string; dropped?: (reason: string) => void; bracketed?: boolean }
export interface DraftsHost {
  /** Types a message into a running channel (main.ts typeIntoChannel); `bracketed`: the window's terminal says its program asked for bracketed paste. */
  deliver(sessionId: string, text: string, bracketed?: boolean): Promise<void>;
  /** False while the channel waits for the person to answer an approval: its Enter would answer it, so held messages wait on. */
  ready(sessionId: string): boolean;
  /** Whether Ctrl+C empties the channel's input line (its CLI's own behaviour; false when unknown). */
  interruptClears?(sessionId: string): boolean;
}

const PASTE_START = '\x1b[200~'; const PASTE_END = '\x1b[201~'; const DELETE = '\x1b[3~';
/** A key's escape sequence (CSI or SS3), or Alt with one key: moves or edits without typing text. */
const ESCAPE = /^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|O.|[\s\S])?/;

/** The draft after a piece of the person's input. A bracketed paste can arrive split over pieces, so `pasting` carries over. */
export function afterInput(draft: Draft, data: string, interruptClears = false): Draft {
  let { length, pasting } = draft;
  const text = withoutTerminalReplies(data).replace(/\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[mM]|\x1b\[M[\s\S]{3}/g, '');
  for (let index = 0; index < text.length; index++) {
    if (text.startsWith(PASTE_START, index)) { pasting = true; index += PASTE_START.length - 1; continue; }
    if (text.startsWith(PASTE_END, index)) { pasting = false; index += PASTE_END.length - 1; continue; }
    const char = text[index];
    // A pasted line break is part of the draft, not its Enter.
    if (pasting) { length++; continue; }
    if (char === '\r' || (char === '\x03' && interruptClears)) { length = 0; continue; }
    if (char === '\x7f' || char === '\b') { length = Math.max(0, length - 1); continue; }
    if (text.startsWith(DELETE, index)) { length = Math.max(0, length - 1); index += DELETE.length - 1; continue; }
    if (char === '\x1b') { index += (ESCAPE.exec(text.slice(index))?.[0].length ?? 1) - 1; continue; }
    if (char < ' ') continue;
    length++;
  }
  return { length, pasting };
}

export class Drafts {
  private drafts = new Map<string, Draft & { timer: ReturnType<typeof setTimeout> | null }>();
  private queues = new Map<string, Held[]>();
  private flushing = new Set<string>();
  /** Each channel's last delivery, settled: the next waits for it (deliver). */
  private delivering = new Map<string, Promise<void>>();
  constructor(private host: DraftsHost, private expiryMs = DRAFT_EXPIRY_MS) {}

  /** Whether the person has an unsent draft in this channel. */
  typing(sessionId: string) { return (this.drafts.get(sessionId)?.length ?? 0) > 0; }
  /** Messages waiting for this channel. */
  held(sessionId: string) { return this.queues.get(sessionId)?.length ?? 0; }
  /** Why messages for this channel wait now (heldNote): its draft first, then an approval, else the messages before. */
  reason(sessionId: string): HoldReason { return this.typing(sessionId) ? 'typing' : !this.host.ready(sessionId) ? 'approval' : 'queue'; }

  /** The person typed in a channel (the window or a phone; never Trace's own typing). */
  input(sessionId: string, data: string) {
    if (!isPersonInput(data)) return;
    const old = this.drafts.get(sessionId); if (old?.timer) clearTimeout(old.timer);
    const next = afterInput(old ?? { length: 0, pasting: false }, data, this.host.interruptClears?.(sessionId) ?? false);
    if (next.length > 0 || next.pasting) this.drafts.set(sessionId, { ...next, timer: setTimeout(() => this.expire(sessionId), this.expiryMs) });
    else { this.drafts.delete(sessionId); void this.flush(sessionId); }
  }

  /**
   * Sends at once, or holds the message while the person has a draft there, earlier messages still wait, or the channel
   * waits for an approval: its Enter would answer that (usually Yes), so it goes in once the approval is answered (retry).
   */
  async send(sessionId: string, text: string, dropped?: (reason: string) => void, bracketed?: boolean): Promise<MessageDelivery> {
    if (this.typing(sessionId) || this.queues.has(sessionId) || this.flushing.has(sessionId) || !this.host.ready(sessionId)) {
      const queue = this.queues.get(sessionId) ?? []; queue.push({ text, ...(dropped ? { dropped } : {}), ...(bracketed === undefined ? {} : { bracketed }) }); this.queues.set(sessionId, queue);
      return 'held';
    }
    await this.deliver(sessionId, text, bracketed); return 'sent';
  }

  /** The channel's approval was answered: messages held behind it can go. */
  retry(sessionId: string) { void this.flush(sessionId); }

  /** The channel stopped: its draft is gone and its held messages are dropped, each sender told. */
  ended(sessionId: string) {
    const draft = this.drafts.get(sessionId); if (draft?.timer) clearTimeout(draft.timer); this.drafts.delete(sessionId);
    const queue = this.queues.get(sessionId) ?? []; this.queues.delete(sessionId);
    for (const item of queue) item.dropped?.('The channel stopped before the message could go in.');
  }

  close() { for (const sessionId of [...this.drafts.keys(), ...this.queues.keys()]) this.ended(sessionId); }

  /**
   * Types a message once the channel's previous one is in: typing waits up to 2 s between a text and its Enter
   * (submitRemote), so two sends at once would otherwise merge into one line.
   */
  private deliver(sessionId: string, text: string, bracketed?: boolean): Promise<void> {
    const mine = (this.delivering.get(sessionId) ?? Promise.resolve()).then(() => this.host.deliver(sessionId, text, bracketed));
    const settled = mine.catch(() => {}); this.delivering.set(sessionId, settled);
    void settled.then(() => { if (this.delivering.get(sessionId) === settled) this.delivering.delete(sessionId); });
    return mine;
  }

  private expire(sessionId: string) { this.drafts.delete(sessionId); void this.flush(sessionId); }

  /** Types the held messages in order while there is no draft; one that cannot be typed in is dropped and its sender told. */
  private async flush(sessionId: string) {
    if (this.flushing.has(sessionId)) return; this.flushing.add(sessionId);
    try {
      for (let queue = this.queues.get(sessionId); queue?.length && !this.typing(sessionId) && this.host.ready(sessionId); queue = this.queues.get(sessionId)) {
        const next = queue.shift()!; if (!queue.length) this.queues.delete(sessionId);
        try { await this.deliver(sessionId, next.text, next.bracketed); }
        catch (error) { next.dropped?.(error instanceof HubError ? error.message : 'It could not be typed in.'); }
      }
    } finally { this.flushing.delete(sessionId); }
  }
}
