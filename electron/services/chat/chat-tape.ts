import type { ChatImage, ModelChange, StopBy } from '../../../shared/chat';
import type { PermissionLevel } from '../../../shared/types';
import { JOURNAL_BYTES, type JournalEntry } from '../runner/journal';
import type { ChatStream, StreamState } from './claude-stream';

/**
 * A chat kept in the background runner, taken up again by a Trace that opens later (docs/background-runner.md,
 * section 10). The runner keeps the chat's journal: what Trace wrote to the program, what it wrote back, and notes
 * Trace adds. A new Trace builds the chat's stream again and replays the journal into it with its writes muted, which
 * rebuilds what lives only in Trace (Claude's open approvals and owed replies, a Codex thread and turn, request ids).
 *
 * The runner's order of what came in and what went out is not the order Trace saw them in (a message Trace sent as a
 * reply ended can reach the runner after that reply's end), and a stream's state depends on that order. So each thing
 * Trace does to the stream is a note saying how much of the program's output the stream had been given at that moment
 * (`at`, in bytes); the replay gives the stream exactly that much before doing it again. Output is given to the stream
 * a line at a time, so a note made while the stream read a line falls right after that line.
 *
 * What the replay writes must be exactly what the journal says Trace wrote; otherwise the chat is not taken up (Trace
 * stops it and starts its conversation again), so a change to a stream that a replay cannot follow is caught, not guessed.
 *
 * A chat used all day would outgrow the journal (JOURNAL_BYTES), so once CHECKPOINT_BYTES have gone by, the next moment
 * with nothing under way is a checkpoint: the stream's state as plain values, which the runner puts in place of everything
 * before it. A replay then starts from that state.
 *
 * The runner cannot say whether it took a checkpoint. One of a record it has dropped is refused while there is output Trace
 * had not read when it was made (Claude Code's last line, right after a reply's end, often is). So near the cap and past it,
 * a checkpoint is made at every quiet line, and counts only once nothing has come after it for CHECKPOINT_SETTLES_MS.
 */

/** What Trace did to a chat's stream, as a note says it. `back`: nothing done to the stream, but the person's own level while Trace holds the chat lower for a turn, null once it is back (an earlier Trace passes over it). `timer`: a timer the stream set went off (its number, from 1). `table`: the chat sat at a Round Table, whose state a replay cannot rebuild. */
export type ChatAction =
  | { do: 'start' } | { do: 'send'; text: string; images: ChatImage[] } | { do: 'compact' } | { do: 'interrupt'; by?: StopBy }
  | { do: 'answer'; requestId: string; allow: boolean; allowEdits?: boolean; answers?: Record<string, string>; reason?: string; by?: 'trace' }
  | { do: 'checkpoint'; state: ChatCheckpoint }
  | { do: 'permissions'; level: PermissionLevel } | { do: 'back'; level: PermissionLevel | null } | { do: 'read-only'; value: boolean } | { do: 'strict'; value: boolean } | { do: 'asks'; value: boolean } | { do: 'title'; id: string; context: string } | ({ do: 'model' } & ModelChange) | { do: 'timer'; n: number } | { do: 'table' };

/** How much a chat's journal grows before its next quiet moment is a checkpoint: an eighth of JOURNAL_BYTES, so a short chat is replayed whole and a long reply still has room. */
export const CHECKPOINT_BYTES = 4 * 1024 * 1024;
/** How long after a checkpoint near the cap, or past it, no output may come for it to count as taken: output the runner had read by then arrives well within it. */
export const CHECKPOINT_SETTLES_MS = 1000;
/** Raised when a saved field of a stream changes its meaning: a checkpoint of another version is not taken up. */
export const CHECKPOINT_VERSION = 1;
/** A chat at a quiet moment. `ids`, `timers`, `watches`: how many its seed and its tape had made. `shown`: what the window needs again, PtyManager's own. */
export interface ChatCheckpoint { v: number; stream: StreamState; ids: number; timers: number; watches: number; shown: Record<string, unknown> }

/**
 * The timers a stream sets (Claude's wait for a held reply's end): a replay sets them where the first run did and fires
 * them where it fired them. `series`: a kind of timer added later (Claude's watch, after 1.70.0), numbered apart (-1, -2, …), so
 * a journal written before it, taken up after an update, still finds each of its timers by its number.
 */
export interface ChatTimers { set(run: () => void, ms: number, series?: 'watch'): unknown; clear(handle: unknown): void }
export const realTimers: ChatTimers = { set: (run, ms) => { const timer = setTimeout(run, ms); timer.unref?.(); return timer; }, clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

/** A UUID, version 4: the shape of a seed. */
export const SEED = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * The ids a stream gives its requests and messages, made from a seed kept with the run, so a replay makes the same ones
 * in the same order. Each is a UUID: the seed's first 74 random bits (with its version and variant) and a count.
 */
export interface SeededIds { (): string; count: number }
export function seededIds(seed: string): SeededIds { const head = seed.slice(0, 24); const next: SeededIds = Object.assign(() => `${head}${(++next.count).toString(16).padStart(12, '0')}`, { count: 0 }); return next; }

/** Why a kept chat could not be taken up, as its notice says. */
export type ReplayFailure = 'table' | 'drift';
interface Timer { n: number; run: () => void; ms: number; timer?: ReturnType<typeof setTimeout> }

export class ChatTape {
  /** Bytes of the program's output given to the stream so far: where a note says it was made. */
  private seen = 0; private timerCount = 0; private watchCount = 0;
  /** While a journal is replayed: what the stream wrote, and the timers it set that have not gone off. */
  private replaying: { written: string[]; timers: Map<number, Timer> } | null = null;
  /** Timers set and not gone off, and what the journal has grown by since its start or last checkpoint. */
  private armed = new Set<Timer>(); private grown = 0; private table = false;
  /** A checkpoint not yet known to be taken: what the journal had grown by when it was made. */
  private trying: { grown: number } | null = null;
  /**
   * `checkpoint`: sends one to the runner (false: that runner has none, and the journal is kept whole as before), with the
   * chat's own `ids`, and what `shown` gives for the window, null while the chat is not at rest for Trace.
   */
  constructor(private note: (bytes: Buffer) => void, private saving?: { checkpoint: (bytes: Buffer) => boolean; ids: SeededIds; shown: () => Record<string, unknown> | null }) {}

  /** Whether the journal has passed what the runner keeps of a chat, with no checkpoint since: such a chat cannot be taken up. */
  get lost() { return this.grown > JOURNAL_BYTES; }
  /** The stream's state in place of the journal so far, if it is time and nothing is under way. Only right after a whole line. */
  private save(stream: ChatStream) {
    if (!this.saving || this.replaying || this.table || this.grown < CHECKPOINT_BYTES || this.armed.size) return;
    const state = stream.save?.(); const shown = state ? this.saving.shown() : null; if (!state || !shown) return;
    const action: ChatAction = { do: 'checkpoint', state: { v: CHECKPOINT_VERSION, stream: state, ids: this.saving.ids.count, timers: this.timerCount, watches: this.watchCount, shown } };
    const bytes = this.bytes(action);
    try { if (!this.saving.checkpoint(bytes)) { this.saving = undefined; return; } } catch { return; /* The runner went away: the run ends with it. */ }
    // Well below the cap the runner still has the record, even with output Trace has not read, so it takes the checkpoint.
    if (this.grown <= JOURNAL_BYTES - CHECKPOINT_BYTES) { this.grown = bytes.length; return; }
    const trying = this.trying = { grown: this.grown };
    // After a stall the timer goes off before output that was waiting is read, so it is looked at once that has been.
    setTimeout(() => setImmediate(() => { if (this.trying !== trying) return; this.trying = null; this.grown += bytes.length - trying.grown; }), CHECKPOINT_SETTLES_MS).unref?.();
  }
  private bytes(action: ChatAction) { const at = Buffer.alloc(6); at.writeUIntBE(Math.min(this.seen, 2 ** 48 - 1), 0, 6); return Buffer.concat([at, Buffer.from(JSON.stringify(action), 'utf8')]); }

  /** A note at this point of the chat. Not while replaying: the journal has it already. */
  record(action: ChatAction) {
    if (this.replaying) return;
    const bytes = this.bytes(action); this.grown += bytes.length; if (action.do === 'table') this.table = true;
    try { this.note(bytes); } catch { /* The runner went away: the run ends with it. */ }
  }
  /** A line the stream writes: kept to compare while replaying (true), else to be written. */
  captured(line: string) { if (!this.replaying) { this.grown += Buffer.byteLength(line, 'utf8'); return false; } this.replaying.written.push(line); return true; }

  /** Timers whose going off is noted, so a replay fires each at the same point; numbered in the order they are set. */
  readonly timers: ChatTimers = {
    set: (run, ms, series) => {
      const handle: Timer = { n: series ? -++this.watchCount : ++this.timerCount, run, ms }; this.armed.add(handle);
      if (this.replaying) this.replaying.timers.set(handle.n, handle); else this.arm(handle);
      return handle;
    },
    clear: (handle) => { const timer = handle as Timer | null; if (!timer) return; this.armed.delete(timer); if (timer.timer) clearTimeout(timer.timer); this.replaying?.timers.delete(timer.n); },
  };
  private arm(handle: Timer) { handle.timer = setTimeout(() => { this.armed.delete(handle); this.record({ do: 'timer', n: handle.n }); handle.run(); }, handle.ms); handle.timer.unref?.(); }

  /** The program's output for the stream, a line at a time, counted. */
  push(stream: ChatStream, data: string) {
    let start = 0;
    while (start < data.length) {
      const end = data.indexOf('\n', start); const piece = end < 0 ? data.slice(start) : data.slice(start, end + 1);
      const size = Buffer.byteLength(piece, 'utf8'); start += piece.length; this.seen += size; this.grown += size; this.trying = null; stream.push(piece); if (end >= 0) this.save(stream);
    }
  }

  /** The stream as Trace uses it: each thing Trace does to it is noted first. */
  wrap(stream: ChatStream): ChatStream {
    const wrapped: ChatStream = {
      start: () => { this.record({ do: 'start' }); stream.start(); },
      send: (text, images) => { this.record({ do: 'send', text, images }); stream.send(text, images); },
      answer: (requestId, allow, allowEdits, answers, reason, by) => { this.record({ do: 'answer', requestId, allow, ...(allowEdits !== undefined ? { allowEdits } : {}), ...(answers ? { answers } : {}), ...(reason !== undefined ? { reason } : {}), ...(by ? { by } : {}) }); return stream.answer(requestId, allow, allowEdits, answers, reason, by); },
      interrupt: (by) => { this.record({ do: 'interrupt', ...(by && by !== 'you' ? { by } : {}) }); stream.interrupt(by); },
      setPermissions: (level) => { this.record({ do: 'permissions', level }); stream.setPermissions(level); },
      setReadOnly: (value) => { this.record({ do: 'read-only', value }); stream.setReadOnly(value); },
      permissions: () => stream.permissions(),
      pendingFile: (id) => stream.pendingFile?.(id),
      close: () => stream.close(),
      push: (data) => this.push(stream, data),
      ...(stream.restore ? { restore: (state: StreamState) => stream.restore!(state) } : {}),
      ...(stream.atWork ? { atWork: () => stream.atWork!() } : {}),
      ...(stream.awaiting ? { awaiting: () => stream.awaiting!() } : {}),
      ...(stream.setModel ? { setModel: (change: ModelChange) => { this.record({ do: 'model', ...change }); stream.setModel!(change); } } : {}),
      ...(stream.compact ? { compact: () => { this.record({ do: 'compact' }); return stream.compact!(); } } : {}),
      ...(stream.strictAsk ? { strictAsk: (value: boolean) => { this.record({ do: 'strict', value }); stream.strictAsk!(value); } } : {}),
      ...(stream.realAsk ? { realAsk: (value: boolean) => { this.record({ do: 'asks', value }); stream.realAsk!(value); } } : {}),
      ...(stream.title ? { title: (id: string, context: string) => { this.record({ do: 'title', id, context }); stream.title!(id, context); } } : {}),
    };
    return wrapped;
  }

  /**
   * Replays a kept chat's journal into its wrapped stream (built again as it first was: the same seed, level and
   * options). `act` does what a note says, as PtyManager did it (with its own state); Trace's writes are kept, not sent.
   * Then the stream is live, and the timers still waiting are set for real. Returns why it could not, or null.
   * A journal that starts at a checkpoint is replayed from that state, its output counted from there.
   */
  replay(entries: JournalEntry[], stream: ChatStream, act: (action: ChatAction) => void): ReplayFailure | null {
    const output = Buffer.concat(entries.filter((entry) => entry.dir === 'out').map((entry) => entry.data));
    const sent = Buffer.concat(entries.filter((entry) => entry.dir === 'in').map((entry) => entry.data)).toString('utf8');
    const decoder = new TextDecoder('utf-8'); let from = 0; let fed = 0;
    const replaying = this.replaying = { written: [] as string[], timers: new Map<number, Timer>() };
    const feed = (to: number) => { if (to < fed || to > from + output.length) throw new Error('A note is out of place.'); if (to > fed) { const text = decoder.decode(output.subarray(fed - from, to - from), { stream: true }); fed = to; stream.push(text); } };
    try {
      for (const entry of entries) {
        if (entry.dir !== 'note') continue;
        if (entry.data.length < 6) return 'drift';
        const action = JSON.parse(entry.data.subarray(6).toString('utf8')) as ChatAction;
        if (action.do === 'table') return 'table';
        if (action.do === 'checkpoint') {
          if (entry !== entries[0] || action.state.v !== CHECKPOINT_VERSION || !stream.restore || !this.saving) return 'drift';
          from = fed = entry.data.readUIntBE(0, 6); stream.restore(action.state.stream); this.saving.ids.count = action.state.ids; this.timerCount = action.state.timers; this.watchCount = action.state.watches; act(action); continue;
        }
        feed(entry.data.readUIntBE(0, 6));
        if (action.do === 'timer') { const timer = replaying.timers.get(action.n); if (!timer) return 'drift'; replaying.timers.delete(action.n); this.armed.delete(timer); timer.run(); }
        else act(action);
      }
      feed(from + output.length);
      if (replaying.written.join('') !== sent) return 'drift';
    } catch { return 'drift'; }
    finally { this.replaying = null; }
    this.seen = fed; this.grown = entries.reduce((sum, entry) => sum + entry.data.length, 0);
    for (const timer of replaying.timers.values()) this.arm(timer);
    return null;
  }
}
