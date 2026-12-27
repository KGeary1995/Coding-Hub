/**
 * The background runner's wire format (docs/background-runner.md, after herdr-core's holder_proto.rs): a 9-byte header
 * (kind, terminal, payload length) and the payload. Control messages carry JSON; terminal input and output carry raw
 * bytes, so a busy terminal costs no JSON encoding. Terminal 0 is the connection itself.
 */
export const RUNNER_PROTOCOL = 1;
/**
 * Raised when the runner itself learns something channels need (2: a chat's checkpoints, 1.98.0). A runner outlives
 * updates, so one from an earlier Trace would go on taking new channels without it until the computer restarted. Each
 * generation listens at its own address (kit.ts): new channels start in this Trace's, and an earlier one keeps only the
 * channels it has until they end (BackgroundRunner.earlier).
 */
export const RUNNER_GENERATION = 2;
export const HEADER_BYTES = 9;
/**
 * Larger than any tail (1 MB), message or chat journal (JOURNAL_BYTES, 32 MB, with its one-byte flag): a frame beyond it
 * means the stream is corrupt, and the connection is closed. 16 MB until 1.71.2, when the journal was 8 MB.
 */
export const MAX_FRAME_BYTES = 40 * 1024 * 1024;

export const Kind = {
  /** Trace → runner: `{ version, secret }`. The newest connection that says hello takes over; the older is closed. */
  hello: 1,
  /** Runner → Trace: `{ version, pid, draining, home?, pipes?, notes?, routines?, cancel?, checkpoints?, notices? }`, the answer to hello. `notices`: it posts a routine's Discord notice (notice.ts). `checkpoints`: a chat's journal can start again from Trace's checkpoint (Kind.checkpoint). `routines`: it runs bot routines while Trace is away (Kind.routines); `cancel`: it stops one bot's runs on request (Kind.cancel). `pipes`: it runs chats too (pipe runs,
   * 1.47.0). `notes`: it keeps Trace's notes in a chat's journal (Kind.note), so a chat can be taken up again (docs/background-runner.md, section 10). */
  welcome: 2,
  /** Trace → runner: `{ id, file, args, cwd, env, cols, rows }`. The runner answers spawned or failed. */
  spawn: 3,
  /** Runner → Trace: `{ id, term, pid }`; the terminal number is used by every later frame for it. */
  spawned: 4,
  input: 5,
  /** Trace → runner: `{ cols, rows }`. */
  resize: 6,
  /** Trace → runner: `{ signal: 'interrupt' | 'stop' }`. */
  signal: 7,
  /** Trace → runner (empty), answered with the terminal's kept output (its tail). */
  tail: 8,
  /** Trace → runner (empty), answered with `RunnerTerminal[]`: running terminals and ended ones not yet forgotten. */
  list: 9,
  output: 10,
  /** Runner → Trace: `{ exitCode, signal? }`. */
  exited: 11,
  /** Trace → runner: take no new terminals, and exit once the last one ends (an update with a new protocol). */
  drain: 12,
  /** Trace → runner: an ended terminal Trace has dealt with; it leaves the list. */
  forget: 13,
  /** Runner → Trace: output was not sent because Trace fell behind; read the tail to draw the screen again. */
  skipped: 14,
  /** Runner → Trace: `{ id?, message }`, a request that failed (a spawn names its id). */
  error: 15,
  /** Trace → runner: stop reading the program for now (Trace's window is behind; xterm.js flow control). The program
   * waits to write; nothing is lost. Every paused terminal is resumed when Trace disconnects. */
  pause: 16,
  resume: 17,
  /** Trace → runner (empty), answered with a pipe run's journal (journal.ts, binary). Added in 1.47.0 without a new
   * protocol: a runner that has them says `pipes` in its welcome, and Trace sends chats only to one that does. */
  journal: 18,
  /** Runner → Trace: what a pipe run wrote to stderr (raw bytes), kept apart from its stdout. */
  stderr: 19,
  /** Trace → runner: a note for a chat's journal, kept in order with what Trace writes to the program and never written
   * to it (Trace's own record of what its chat did, chat-tape.ts; the runner does not read it). Added without a new
   * protocol: a runner that has it says `notes` in its welcome. */
  note: 20,
  /** Trace → runner: `{ routines: RunnerRoutine[] }`, the bot routines it may run while no Trace is connected (routines.ts,
   * docs/bots.md section 4.4); replaces the last table. Added without a new protocol: a runner that has it says `routines`. */
  routines: 21,
  /** Trace → runner: empty, answered with `FiredRun[]` (the routine runs made while Trace was away); or `{ forget: ids }`
   * once Trace saved them. */
  fired: 22,
  /** Trace → runner: `{ id, stops: RoutineStop[] }`, stop these bots' routine runs going (a pause of the bot or its team, routines.ts
   * `stopBots`); answered `{ id, runs: FiredRun[] }` once they ended (answers may come out of order: matched by id). Added without a new protocol: a runner that has it says `cancel`. */
  cancel: 23,
  /** Trace → runner: a chat's state at a quiet moment (chat-tape.ts), which its journal starts again from (Journal.checkpoint).
   * The runner reads only its first 6 bytes. Added without a new protocol: a runner that has it says `checkpoints`. */
  checkpoint: 24,
} as const;
export type FrameKind = typeof Kind[keyof typeof Kind];

export interface Frame { kind: number; term: number; payload: Buffer }
/** `meta`: the channel's details from Trace, kept by the runner without reading them and given back in the list, so a
 * Trace that opens again knows which channel each terminal is. */
export interface RunnerTerminal { term: number; id: string; pid: number; cols: number; rows: number; exitCode?: number; meta?: unknown; pipe?: true }
/** `pipe`: a chat run, a child with plain pipes instead of a terminal; the runner keeps its journal, and its tail is the stderr. */
/** `stdin`: written to a pipe run once it starts, then closed (a bot routine's one-shot run, routines.ts). */
export interface SpawnRequest { id: string; file: string; args: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number; meta?: unknown; pipe?: boolean; stdin?: string }

export function encode(kind: FrameKind, term: number, payload: Buffer | string | object = Buffer.alloc(0)): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  const header = Buffer.alloc(HEADER_BYTES); header.writeUInt8(kind, 0); header.writeUInt32BE(term >>> 0, 1); header.writeUInt32BE(body.length, 5);
  return Buffer.concat([header, body]);
}

export function json<T>(frame: Frame): T { return JSON.parse(frame.payload.toString('utf8')) as T; }

/** Reads frames out of a byte stream that arrives in pieces of any size. */
export class FrameReader {
  private chunks: Buffer[] = []; private size = 0;
  /** The frames now complete. Throws on a frame larger than MAX_FRAME_BYTES; the caller closes the connection. */
  push(chunk: Buffer): Frame[] {
    this.chunks.push(chunk); this.size += chunk.length; const frames: Frame[] = [];
    while (this.size >= HEADER_BYTES) {
      const head = this.peek(HEADER_BYTES); const length = head.readUInt32BE(5);
      if (length > MAX_FRAME_BYTES) throw new Error(`A runner frame of ${length} bytes is larger than allowed.`);
      if (this.size < HEADER_BYTES + length) break;
      const all = this.take(HEADER_BYTES + length);
      frames.push({ kind: all.readUInt8(0), term: all.readUInt32BE(1), payload: all.subarray(HEADER_BYTES) });
    }
    return frames;
  }
  private peek(count: number) { if (this.chunks[0].length < count) this.chunks = [Buffer.concat(this.chunks)]; return this.chunks[0].subarray(0, count); }
  private take(count: number) {
    if (this.chunks[0].length < count) this.chunks = [Buffer.concat(this.chunks)];
    const first = this.chunks[0]; const taken = first.subarray(0, count);
    if (first.length === count) this.chunks.shift(); else this.chunks[0] = first.subarray(count);
    this.size -= count; return taken;
  }
}
