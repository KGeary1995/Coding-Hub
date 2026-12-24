/**
 * A chat run's journal, kept by the runner (runner step 4, docs/plans/runner-chat-channels.md): every chunk Trace wrote
 * to the program ('in') and the program wrote back ('out'), in order, so a Trace that opens again can replay it into a
 * new chat stream with its writes muted. Chunks are kept as they came, not cut into lines: the stream joins its own
 * lines, so a replay sees exactly what the first stream saw. A replay needs the whole conversation from its start, so
 * one that grows past its capacity is dropped and marked overflowed (Trace then stops the chat and resumes it instead).
 * A 'note' is Trace's own record, which the program never sees (Kind.note, chat-tape.ts): each one is an entry of its own.
 */
export type JournalDirection = 'in' | 'out' | 'note';
const CODE: Record<JournalDirection, number> = { in: 0, out: 1, note: 2 }; const DIRECTION: JournalDirection[] = ['in', 'out', 'note'];
export interface JournalEntry { dir: JournalDirection; data: Buffer }
/**
 * 32 MB a chat, as its `journal` frame carries it (each entry's 5-byte head counts): with Trace's twelve channels at most,
 * 384 MB in the runner (eight and 256 MB up to 1.94). 8 MB until 1.71.2 (the owner's figure then); a busy chat kept all day passed it, so after an
 * update it was started again on its conversation and its reply cut off. The owner chose 32 MB (2026-12-12).
 */
export const JOURNAL_BYTES = 32 * 1024 * 1024;
/** What an entry's direction and length add to the frame. */
const ENTRY_HEAD = 5;

export class Journal {
  private entries: JournalEntry[] = []; private size = 0; private cut = false;
  constructor(private capacity = JOURNAL_BYTES) {}
  add(dir: JournalDirection, data: Buffer) {
    if (this.cut || !data.length) return;
    const last = this.entries.at(-1); const joins = last?.dir === dir && dir !== 'note'; const adds = data.length + (joins ? 0 : ENTRY_HEAD);
    if (this.size + adds > this.capacity) { this.entries = []; this.size = 0; this.cut = true; return; }
    // Output arrives in many small pieces: one direction's run of them is one entry.
    if (joins) last!.data = Buffer.concat([last!.data, data]); else this.entries.push({ dir, data: Buffer.from(data) });
    this.size += adds;
  }
  get overflowed() { return this.cut; }
  get length() { return this.size; }
  /** As a `journal` frame carries it: a byte saying whether it overflowed, then each entry as its direction (0 in, 1 out, 2 note), its length (4 bytes) and its bytes. Binary, so the chat's own JSON is not escaped again. */
  encode(): Buffer {
    const parts: Buffer[] = [Buffer.from([this.cut ? 1 : 0])];
    for (const entry of this.entries) { const head = Buffer.alloc(5); head.writeUInt8(CODE[entry.dir], 0); head.writeUInt32BE(entry.data.length, 1); parts.push(head, entry.data); }
    return Buffer.concat(parts);
  }
}

/** A `journal` frame's payload, read back. Throws on bytes that are not one. */
export function decodeJournal(payload: Buffer): { overflowed: boolean; entries: JournalEntry[] } {
  if (!payload.length) throw new Error('An empty journal frame.');
  const entries: JournalEntry[] = []; let at = 1;
  while (at < payload.length) {
    if (at + 5 > payload.length) throw new Error('A journal entry was cut short.');
    const dir = payload.readUInt8(at); const length = payload.readUInt32BE(at + 1); at += 5;
    if (dir > 2 || at + length > payload.length) throw new Error('A journal entry was cut short.');
    entries.push({ dir: DIRECTION[dir], data: payload.subarray(at, at + length) }); at += length;
  }
  return { overflowed: payload.readUInt8(0) === 1, entries };
}
