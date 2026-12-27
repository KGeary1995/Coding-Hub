import net from 'node:net';
import { encode, FrameReader, json, Kind, RUNNER_PROTOCOL, type Frame, type RunnerTerminal, type SpawnRequest } from './protocol';
import { decodeJournal, type JournalEntry } from './journal';
import type { FiredRun, RoutineStop, RunnerRoutine } from './routines';

type Listener<T> = (value: T) => void;
/** How long a request waits for the runner's answer: a runner that hangs must not hold a start, Stop or quit forever. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * A terminal the background runner holds, with the part of node-pty's IPty that Trace uses (pty-manager.ts,
 * stop-process.ts), so PtyManager treats it as any terminal.
 */
export class RunnerPty {
  cols: number; rows: number; private data: Listener<string>[] = []; private errors: Listener<string>[] = []; private redraws: Listener<string>[] = []; private exits: Listener<{ exitCode: number; signal?: number }>[] = []; ended = false;
  /** How it ended, told to a listener that comes later (PtyManager listens only once take has returned). */
  private exit: { exitCode: number; signal?: number } | null = null;
  /**
   * A chat being taken up (RunnerClient.adoptChat): its output is kept here, not passed on, until something listens.
   * What came before its journal is in the journal and is dropped as the journal comes (receive); what came after is
   * given to the first listener, so the replayed chat goes on from exactly where its journal ended.
   */
  held: string[] | null = null;
  constructor(private client: RunnerClient, readonly term: number, readonly pid: number, cols: number, rows: number) { this.cols = cols; this.rows = rows; }
  onData(listener: Listener<string>) { this.data.push(listener); const held = this.held; if (held) { this.held = null; for (const text of held) listener(text); } return { dispose: () => { this.data = this.data.filter((item) => item !== listener); } }; }
  onExit(listener: Listener<{ exitCode: number; signal?: number }>) {
    this.exits.push(listener); const exit = this.exit; if (exit) queueMicrotask(() => listener(exit));
    return { dispose: () => { this.exits = this.exits.filter((item) => item !== listener); } }; }
  /** The runner skipped output Trace fell behind on: `kept` is the terminal's whole kept output, to draw the screen again from. */
  onRedraw(listener: Listener<string>) { this.redraws.push(listener); }
  /** A pipe run's stderr (chat-process.ts's ChatProcess has the same). */
  onStderr(listener: Listener<string>) { this.errors.push(listener); }
  write(data: string) { this.client.send(Kind.input, this.term, Buffer.from(data, 'utf8')); }
  /** A note for a chat's journal (Kind.note): kept in order with what is written, never written to the program. */
  note(bytes: Buffer) { this.client.send(Kind.note, this.term, bytes); }
  /** The chat's state now, for its journal to start again from (Kind.checkpoint). False: this runner is from an earlier Trace and cannot. */
  checkpoint(bytes: Buffer) { if (!this.client.checkpoints) return false; this.client.send(Kind.checkpoint, this.term, bytes); return true; }
  resize(cols: number, rows: number) { if (this.ended) throw new Error('The terminal has ended.'); this.cols = cols; this.rows = rows; this.client.send(Kind.resize, this.term, { cols, rows }); }
  pause() { this.client.send(Kind.pause, this.term); }
  resume() { this.client.send(Kind.resume, this.term); }
  /** Closes the terminal. Trace's stopProcess ends the process tree by its id first, as for a terminal of its own. */
  kill() { if (!this.ended) this.client.send(Kind.signal, this.term, { signal: 'stop' }); }
  /** @internal */ emitData(text: string) { if (this.held) { if (!this.ended) this.held.push(text); return; } if (!this.ended) for (const listener of this.data) listener(text); }
  /** @internal */ emitRedraw(kept: string) { if (!this.ended) for (const listener of this.redraws) listener(kept); }
  /** @internal */ emitStderr(text: string) { if (!this.ended) for (const listener of this.errors) listener(text); }
  /** @internal */ emitExit(exitCode: number, signal?: number) { if (this.ended) return; this.ended = true; const exit = this.exit = { exitCode, ...(signal ? { signal } : {}) }; for (const listener of this.exits) listener(exit); }
}

/**
 * Trace's connection to the background runner (docs/background-runner.md). One at a time; requests that expect an
 * answer of a kind (list, a terminal's tail) are answered in the order sent.
 */
export class RunnerClient {
  private socket: net.Socket | null = null; private ptys = new Map<number, RunnerPty>();
  private spawns = new Map<string, { resolve: (pty: RunnerPty) => void; reject: (error: Error) => void; request: SpawnRequest }>();
  private lists: { resolve: (terminals: RunnerTerminal[]) => void; reject: (error: Error) => void }[] = []; private tails = new Map<number, ((bytes: Buffer) => void)[]>();
  private journals = new Map<number, ((journal: { overflowed: boolean; entries: JournalEntry[] } | null) => void)[]>();
  private decoders = new Map<number, TextDecoder>();
  /**
   * Terminals being drawn again after skipped output: their output is held from the skip until the tail comes. What came
   * before the tail frame is in it (the runner sends in order); what came after is newer and is drawn after it.
   */
  private redrawing = new Map<number, { waiting: number; kept: string | null; held: string[] }>();
  /** Terminals not (yet) this connection's that ended: one kept from before that ends before it is taken up gets its exit at adopt. */
  private endedEarly = new Map<number, { exitCode: number; signal?: number }>();
  /** The runner went away (it was stopped, or it failed): its terminals are reported ended. */
  onLost?: () => void;
  /** Whether the runner answering takes chats too (pipe runs, 1.47.0); an older one only takes terminals. */
  pipes = false;
  /** Whether it keeps Trace's notes in a chat's journal (Kind.note): only such a runner is given chats to keep. */
  notes = false;
  /** Whether a chat's journal there can start again from a checkpoint (Kind.checkpoint). */
  checkpoints = false;
  /** Whether it runs bot routines while Trace is away (Kind.routines, docs/bots.md section 4.4). */
  routines = false;
  /** Whether it posts a routine's Discord notice while Trace is away (notice.ts): the posting address goes to no other. */
  notices = false;
  /** Whether it stops one bot's routine runs on request (Kind.cancel, a pause); an older one stops them only all at once. */
  cancel = false;
  private fireds: ((runs: FiredRun[] | null) => void)[] = []; private cancels = new Map<number, (runs: FiredRun[] | null) => void>(); private cancelId = 0;
  /** Spawns given up on (not answered in time): the terminal is stopped if the runner starts it after all, and forgotten once it ends. */
  private abandoned = new Set<string>(); private abandonedTerms = new Set<number>();
  /** `requestMs`: how long a request waits for its answer (REQUEST_TIMEOUT_MS). */
  constructor(private address: string, private secret: string, private requestMs = REQUEST_TIMEOUT_MS) {}

  get connected() { return Boolean(this.socket && !this.socket.destroyed); }

  /** Connects and says hello; resolves with the runner's welcome. Rejects when nothing answers, or on another protocol. */
  connect(timeoutMs = 3000): Promise<{ version: number; pid: number; draining: boolean; home?: string; program?: string; pipes?: boolean; notes?: boolean; routines?: boolean; cancel?: boolean; checkpoints?: boolean; notices?: boolean }> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(this.address); const reader = new FrameReader(); let welcomed = false;
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('The background runner did not answer.')); }, timeoutMs);
      socket.on('error', (error) => { if (!welcomed) { clearTimeout(timer); reject(error); } });
      socket.on('close', () => { if (this.socket === socket) this.lost(); });
      socket.on('data', (chunk: Buffer) => {
        let frames: Frame[]; try { frames = reader.push(chunk); } catch { socket.destroy(); return; }
        for (const frame of frames) {
          if (!welcomed) {
            if (frame.kind !== Kind.welcome) { socket.destroy(); return; }
            welcomed = true; clearTimeout(timer); const welcome = json<{ version: number; pid: number; draining: boolean; home?: string; program?: string; pipes?: boolean; notes?: boolean; routines?: boolean; cancel?: boolean; checkpoints?: boolean; notices?: boolean }>(frame);
            if (welcome.version !== RUNNER_PROTOCOL || welcome.draining) { socket.destroy(); reject(Object.assign(new Error(`The background runner speaks protocol ${welcome.version}.`), { welcome })); return; }
            this.socket = socket; this.pipes = welcome.pipes === true; this.notes = welcome.notes === true; this.routines = welcome.routines === true; this.cancel = welcome.cancel === true; this.checkpoints = welcome.checkpoints === true; this.notices = welcome.notices === true; resolve(welcome); continue;
          }
          this.receive(frame);
        }
      });
      socket.once('connect', () => socket.write(encode(Kind.hello, 0, { version: RUNNER_PROTOCOL, secret: this.secret })));
    });
  }

  spawn(request: SpawnRequest): Promise<RunnerPty> {
    if (!this.connected) return Promise.reject(new Error('The background runner is not connected.'));
    return new Promise((resolve, reject) => {
      // Not answered in time: PtyManager starts the channel itself, so one the runner starts later is stopped (receive).
      const timer = this.late(() => { if (this.spawns.get(request.id)?.request !== request) return; this.spawns.delete(request.id); this.abandoned.add(request.id); reject(new Error('The background runner did not start the channel in time.')); });
      this.spawns.set(request.id, { resolve: (pty) => { clearTimeout(timer); resolve(pty); }, reject: (error) => { clearTimeout(timer); reject(error); }, request }); this.send(Kind.spawn, 0, request);
    });
  }
  /**
   * Rejects when the runner is not connected, does not answer in time, or goes away before answering: what it holds is
   * then unknown, not none. A request given up on keeps its place (answers come in order); its late answer is ignored.
   */
  list(): Promise<RunnerTerminal[]> {
    if (!this.connected) return Promise.reject(new Error('The background runner is not connected.'));
    return new Promise((resolve, reject) => { this.lists.push({ resolve, reject }); this.late(() => reject(new Error('The background runner did not answer.'))); this.send(Kind.list, 0); });
  }
  /** Empty when the runner has none, went away, or does not answer in time. */
  tail(term: number): Promise<Buffer> {
    if (!this.connected) return Promise.resolve(Buffer.alloc(0));
    return new Promise((resolve) => this.askTail(term, resolve));
  }
  /** `answer` is called once, as the tail frame is read (before the frames after it in the same chunk), or empty when it does not come. */
  private askTail(term: number, answer: (bytes: Buffer) => void) {
    let done = false; const once = (bytes: Buffer) => { if (!done) { done = true; answer(bytes); } };
    const waiting = this.tails.get(term) ?? []; waiting.push(once); this.tails.set(term, waiting); this.late(() => once(Buffer.alloc(0))); this.send(Kind.tail, term);
  }
  /** A chat run's journal (every chunk both ways, in order); null when the runner has none for it, went away, or does not answer in time. */
  journal(term: number): Promise<{ overflowed: boolean; entries: JournalEntry[] } | null> {
    if (!this.connected || !this.pipes) return Promise.resolve(null);
    return new Promise((resolve) => { const waiting = this.journals.get(term) ?? []; waiting.push(resolve); this.journals.set(term, waiting); this.late(() => resolve(null)); this.send(Kind.journal, term); });
  }
  /** The bot routines the runner may run while Trace is away (replaces the last table); false when it does not run them. */
  setRoutines(table: RunnerRoutine[], stop = false) { if (!this.connected || !this.routines) return false; this.send(Kind.routines, 0, { routines: this.notices ? table : table.map(({ notice: _notice, ...routine }) => routine), ...(stop ? { stop: true } : {}) }); return true; }
  /** The routine runs it made while Trace was away; null when it does not run them, went away or did not answer. */
  fired(): Promise<FiredRun[] | null> {
    if (!this.connected || !this.routines) return Promise.resolve(null);
    return new Promise((resolve) => { let done = false; const once = (runs: FiredRun[] | null) => { if (!done) { done = true; resolve(runs); } }; this.fireds.push(once); this.late(() => once(null)); this.send(Kind.fired, 0); });
  }
  /**
   * Stops these bots' routine runs going (a pause, docs/bots.md section 21.5): their records once they ended, the
   * acknowledgement. False: the runner answering is an earlier one, which cannot stop one bot's runs. Null: not
   * connected, it went away or did not answer. Each request has its id, echoed in its answer: answers come in the order
   * runs end (one with nothing going at once), and one given up on is dropped, so a late answer goes to nobody.
   */
  cancelRoutines(stops: RoutineStop[]): Promise<FiredRun[] | null | false> {
    if (!this.connected) return Promise.resolve(null); if (!this.cancel) return Promise.resolve(false);
    const id = ++this.cancelId;
    return new Promise((resolve) => { this.cancels.set(id, (runs) => { this.cancels.delete(id); resolve(runs); }); this.late(() => this.cancels.get(id)?.(null)); this.send(Kind.cancel, 0, { id, stops }); });
  }
  /** Trace saved these runs: the runner drops the ended ones. */
  forgetFired(ids: string[]) { if (ids.length) this.send(Kind.fired, 0, { forget: ids }); }
  /** A terminal the runner kept while Trace was closed, taken up again. */
  adopt(terminal: RunnerTerminal): RunnerPty {
    const pty = new RunnerPty(this, terminal.term, terminal.pid, terminal.cols, terminal.rows); const ended = this.endedEarly.get(terminal.term);
    if (ended) { this.endedEarly.delete(terminal.term); pty.emitExit(ended.exitCode, ended.signal); this.forget(terminal.term); } else this.ptys.set(terminal.term, pty);
    return pty;
  }
  /**
   * A chat the runner kept while Trace was closed, taken up again with its journal (null when it cannot be read). Its
   * output is held from now (RunnerPty.held): what arrives before the journal is in it, and what arrives after waits
   * for the replayed chat's listener.
   */
  async adoptChat(terminal: RunnerTerminal): Promise<{ pty: RunnerPty; journal: { overflowed: boolean; entries: JournalEntry[] } | null }> {
    const pty = this.adopt(terminal); if (pty.ended) return { pty, journal: null };
    pty.held = []; return { pty, journal: await this.journal(terminal.term) };
  }
  /** Lets go of a terminal taken up, still running: adopt can take it again. False when it already ended (or is not ours). */
  release(term: number) { const pty = this.ptys.get(term); if (!pty || pty.ended) return false; this.ptys.delete(term); this.decoders.delete(term); this.redrawing.delete(term); return true; }
  /** Whether this connection already has the terminal (one it started, or took up). */
  has(term: number) { return this.ptys.has(term); }
  forget(term: number) { this.send(Kind.forget, term); }
  /** Lets go without stopping anything: the runner keeps every terminal running. */
  close() { const socket = this.socket; this.socket = null; socket?.end(); }

  /** Runs `giveUp` once a request has waited requestMs; it never keeps Trace from quitting. */
  private late(giveUp: () => void) { const timer = setTimeout(giveUp, this.requestMs); timer.unref?.(); return timer; }

  /** @internal */ send(kind: number, term: number, payload?: Buffer | string | object) { if (this.connected) this.socket!.write(encode(kind as never, term, payload)); }

  private receive(frame: Frame) {
    if (frame.kind === Kind.output) { const pty = this.ptys.get(frame.term); if (pty) { const text = this.decode(frame.term, frame.payload); const redraw = this.redrawing.get(frame.term); if (redraw) redraw.held.push(text); else pty.emitData(text); } return; }
    if (frame.kind === Kind.spawned) {
      const { id, term, pid } = json<{ id: string; term: number; pid: number }>(frame); const waiting = this.spawns.get(id);
      if (!waiting) { if (this.abandoned.delete(id)) { this.abandonedTerms.add(term); this.send(Kind.signal, term, { signal: 'stop' }); } return; }
      this.spawns.delete(id); const pty = new RunnerPty(this, term, pid, waiting.request.cols, waiting.request.rows); this.ptys.set(term, pty); waiting.resolve(pty); return;
    }
    if (frame.kind === Kind.exited) {
      const { exitCode, signal } = json<{ exitCode: number; signal?: number }>(frame); const pty = this.ptys.get(frame.term);
      if (!pty) { if (this.abandonedTerms.delete(frame.term)) this.forget(frame.term); else this.endedEarly.set(frame.term, { exitCode, ...(signal ? { signal } : {}) }); return; }
      // Output held for a redraw that cannot come now (the tail is of an ended terminal) is drawn before the exit.
      const redraw = this.redrawing.get(frame.term); if (redraw) { this.redrawing.delete(frame.term); for (const text of redraw.held.splice(0)) pty.emitData(text); }
      this.ptys.delete(frame.term); this.decoders.delete(frame.term); pty.emitExit(exitCode, signal); this.forget(frame.term); return;
    }
    if (frame.kind === Kind.list) { this.lists.shift()?.resolve(json<RunnerTerminal[]>(frame)); return; }
    if (frame.kind === Kind.fired) { let runs: FiredRun[] | null = null; try { const value = json<unknown>(frame); runs = Array.isArray(value) ? value as FiredRun[] : null; } catch { /* Not a list: none. */ } this.fireds.shift()?.(runs); return; }
    if (frame.kind === Kind.cancel) { try { const value = json<{ id?: unknown; runs?: unknown }>(frame); if (typeof value?.id === 'number') this.cancels.get(value.id)?.(Array.isArray(value.runs) ? value.runs as FiredRun[] : null); } catch { /* Not an answer: its request gives up in time. */ } return; }
    if (frame.kind === Kind.tail) { const waiting = this.tails.get(frame.term); waiting?.shift()?.(frame.payload); if (waiting && !waiting.length) this.tails.delete(frame.term); return; }
    if (frame.kind === Kind.stderr) { const pty = this.ptys.get(frame.term); if (pty) pty.emitStderr(frame.payload.toString('utf8')); return; }
    // A chat being taken up: the output held so far came before its journal, so the journal has it.
    if (frame.kind === Kind.journal) { const held = this.ptys.get(frame.term); if (held?.held) held.held = []; const waiting = this.journals.get(frame.term); let journal: { overflowed: boolean; entries: JournalEntry[] } | null = null; try { journal = decodeJournal(frame.payload); } catch { /* Not one: none. */ } waiting?.shift()?.(journal); if (waiting && !waiting.length) this.journals.delete(frame.term); return; }
    // Output was dropped from here on: what is pending in the decoder belongs to the gap. The screen is drawn again from the tail.
    // The redraw happens as the tail frame is read, not a step later, so frames after it in the same chunk come after it.
    if (frame.kind === Kind.skipped) {
      const pty = this.ptys.get(frame.term); if (!pty || !this.connected) return; this.decoders.delete(frame.term);
      const term = frame.term; const redraw = this.redrawing.get(term) ?? { waiting: 0, kept: null, held: [] }; redraw.waiting++; this.redrawing.set(term, redraw);
      this.askTail(term, (bytes) => {
        // A tail holds everything sent before it; with none (not answered, or gone), what was held is all there is.
        if (bytes.length) { redraw.kept = bytes.toString('utf8'); redraw.held = []; }
        if (--redraw.waiting > 0) return; if (this.redrawing.get(term) === redraw) this.redrawing.delete(term); if (this.ptys.get(term) !== pty) return;
        if (redraw.kept !== null) pty.emitRedraw(redraw.kept); for (const text of redraw.held.splice(0)) pty.emitData(text);
      });
      return;
    }
    if (frame.kind === Kind.error) {
      const { id, message } = json<{ id?: string; message: string }>(frame); const waiting = id ? this.spawns.get(id) : undefined;
      if (waiting && id) { this.spawns.delete(id); waiting.reject(new Error(message)); }
      else if (id) this.abandoned.delete(id);
      // A journal asked of a terminal that is not a chat, or a request for one the runner no longer has (each request
      // for it then fails, in order): its journal waiter first, as only a journal fails on a terminal that is there.
      else if (frame.term) {
        const journals = this.journals.get(frame.term); const tails = this.tails.get(frame.term);
        if (journals?.length) { journals.shift()!(null); if (!journals.length) this.journals.delete(frame.term); }
        else if (tails?.length) { tails.shift()!(Buffer.alloc(0)); if (!tails.length) this.tails.delete(frame.term); }
      }
    }
  }

  /** Output is raw bytes: a character split between two frames is joined (node-pty decoded it in one piece before). */
  private decode(term: number, bytes: Buffer) { let decoder = this.decoders.get(term); if (!decoder) { decoder = new TextDecoder('utf-8'); this.decoders.set(term, decoder); } return decoder.decode(bytes, { stream: true }); }

  private lost() {
    this.socket = null;
    for (const waiting of this.spawns.values()) waiting.reject(new Error('The background runner went away.')); this.spawns.clear();
    for (const waiting of this.lists.splice(0)) waiting.reject(new Error('The background runner went away.')); for (const waiting of this.tails.values()) for (const resolve of waiting) resolve(Buffer.alloc(0)); this.tails.clear();
    for (const waiting of this.journals.values()) for (const resolve of waiting) resolve(null); this.journals.clear(); for (const resolve of this.fireds.splice(0)) resolve(null); for (const resolve of [...this.cancels.values()]) resolve(null);
    const ptys = [...this.ptys.values()]; this.ptys.clear(); this.decoders.clear(); this.redrawing.clear(); this.endedEarly.clear(); this.abandoned.clear(); this.abandonedTerms.clear();
    for (const pty of ptys) pty.emitExit(1);
    this.onLost?.();
  }
}
