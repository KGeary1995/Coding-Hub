import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { IPty, IPtyForkOptions } from 'node-pty';
import type { HeldMeta, HeldRun, HeldTerminals, NotedChat } from '../cli/pty-manager';
import { RunnerClient } from './client';
import { ensureKit, ensureServers, removeOldKits, RUNNER_EXECUTABLE, runnerPlace, runnerSecret, startRunner, type KitServers, type RunnerPlace } from './kit';
import { RUNNER_GENERATION, type RunnerTerminal, type SpawnRequest } from './protocol';
import type { FiredRun, RoutineStop, RunnerRoutine } from './routines';

/**
 * Trace's side of the background runner (docs/background-runner.md): PtyManager's terminal runs start in it, and the
 * terminals it kept while Trace was closed are handed back to their channels. The runner is started from its kit the
 * first time it is needed, and again if it went away.
 */
export class BackgroundRunner implements HeldTerminals {
  private place: RunnerPlace; private client: RunnerClient | null = null; private connecting: Promise<RunnerClient> | null = null;
  /** Terminals still running from before this Trace opened, by channel, until each channel takes its own. */
  private left = new Map<string, RunnerTerminal>(); private listed: Promise<void> | null = null;
  /** Those taken up, until given back (a start cancelled after take: giveBack). */
  private taken = new Map<string, RunnerTerminal>();
  private running = 0;
  /** The runner's own process while one answers, for System health. */
  get pid(): number | null { return this.client ? this.running : null; }
  /** Extra details kept with each terminal (hook tokens), and given back when it is taken up. */
  meta?: (meta: HeldMeta) => Record<string, unknown>;
  onProblem?: (message: string) => void;
  /** Before old kits are removed: whatever lasting file still names one (Gemini's plugin) is pointed at `serverProgram` and `serverScripts`. */
  onKits?: (kits: string) => void;
  /**
   * The runner of the generation before, when an earlier Trace left one running (RUNNER_GENERATION): asked for the
   * channels it kept, never started and never given a new one, so it leaves once those have ended.
   */
  private earlier: BackgroundRunner | null;
  /** Kits this Trace made (for its runner, or for its MCP servers), and the answering runner's: never removed while in use. */
  private made = new Set<string>(); private home: string | null = null;
  /**
   * The answering runner's program as it said in its welcome; from an earlier runner that does not say, on a Mac, its
   * command line as `ps` shows it (read once it answers). Null until known: Trace's own program is checked then.
   */
  program: string | null = null;

  /** Whether this is the runner new channels start in, not one an earlier Trace left. */
  private newest: boolean;

  constructor(storageRoot: string, private appPath: string, private execPath: string, generation = RUNNER_GENERATION) {
    this.newest = generation === RUNNER_GENERATION;
    this.place = runnerPlace(storageRoot, process.platform, generation); this.earlier = generation > 1 ? new BackgroundRunner(storageRoot, appPath, execPath, generation - 1) : null;
    if (this.earlier) this.earlier.onProblem = (message) => this.onProblem?.(message);
  }
  /** The kits of the runners answering. */
  private get homes(): string[] { return [...(this.home ? [this.home] : []), ...(this.earlier?.homes ?? [])]; }
  /** The programs of the runners answering: an update must leave each one running (kit.ts runnerOutlivesUpdate). */
  get programs(): (string | null)[] { return [this.program, ...(this.earlier?.programs ?? [])]; }

  async spawn(file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta): Promise<IPty> {
    const client = await this.connect();
    return await client.spawn(this.request(file, args, options, meta)) as unknown as IPty;
  }

  /** A chat run (pipes, its journal and Trace's notes kept with it): only on a runner that keeps notes. */
  async spawnChat(file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta): Promise<NotedChat> {
    const client = await this.connect();
    if (!client.pipes || !client.notes) throw new Error('The background runner running now does not keep chats (it is from an earlier Trace).');
    return await client.spawn({ ...this.request(file, args, options, meta), pipe: true }) as unknown as NotedChat;
  }

  private request(file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta): SpawnRequest {
    return { id: meta.session.runId, file, args, cwd: options.cwd ?? process.cwd(), env: (options.env ?? {}) as Record<string, string>, cols: options.cols ?? 80, rows: options.rows ?? 24, meta: { ...meta, ...this.meta?.(meta) } };
  }

  async take(sessionId: string): Promise<HeldRun | null> {
    await this.leftOver();
    const terminal = this.left.get(sessionId); if (!terminal || !this.client) return await this.earlier?.take(sessionId) ?? null;
    this.left.delete(sessionId); this.taken.set(sessionId, terminal);
    // A chat comes with its journal, replayed by PtyManager, instead of a tail to draw.
    if (terminal.pipe) { const { pty, journal } = await this.client.adoptChat(terminal); return { pty: pty as unknown as IPty, meta: terminal.meta as HeldMeta, tail: '', journal }; }
    const pty = this.client.adopt(terminal); const tail = (await this.client.tail(terminal.term)).toString('utf8');
    return { pty: pty as unknown as IPty, meta: terminal.meta as HeldMeta, tail };
  }

  giveBack(sessionId: string) {
    const terminal = this.taken.get(sessionId); if (!terminal) { this.earlier?.giveBack(sessionId); return; } this.taken.delete(sessionId);
    if (this.client?.release(terminal.term)) this.left.set(sessionId, terminal);
  }

  /** The channels whose terminals kept running while Trace was closed. Only asks a runner that is already running. */
  async kept(): Promise<string[]> { await this.leftOver(); return [...this.left.keys(), ...await this.earlier?.kept() ?? []]; }
  /**
   * Their runs. Called before any is taken up (auto-memory's start), so none has left `left` yet. Rejects when a runner
   * may be there but could not be listed (auto-memory then removes none of the runs' files); none running kept none.
   */
  async keptRuns(): Promise<string[]> { await this.leftOver(); return [...this.left.values()].flatMap((terminal) => { const runId = (terminal.meta as HeldMeta | undefined)?.session?.runId; return typeof runId === 'string' ? [runId] : []; }).concat(await this.earlier?.keptRuns() ?? []); }
  /** Their engines: an agent update waits while one of them runs (cli/agent-updates.ts). */
  async keptEngines(): Promise<string[]> { await this.leftOver(); const here = [...this.left.values()].flatMap((terminal) => { const engine = (terminal.meta as HeldMeta | undefined)?.session?.engine; return typeof engine === 'string' ? [engine as string] : []; }); return [...here, ...await this.earlier?.keptEngines() ?? []]; }

  /**
   * What Trace's MCP servers (shared memory, channel tools) run with on Windows: the kit's copy of Electron, never
   * Trace.exe in the install folder, which Trace's installer stops when it updates. An agent the runner kept running
   * through an update starts its servers only once, so it lost shared memory until its session was ended and resumed.
   * The answering runner's kit first (already there); else this Trace's, copied once. Null elsewhere (a Mac's update
   * stops nothing) or when no kit can be had.
   */
  serverProgram(platform: NodeJS.Platform = process.platform): string | null {
    if (platform !== 'win32') return null;
    if (this.home) { const program = path.join(this.home, RUNNER_EXECUTABLE); if (fs.existsSync(program)) return program; }
    try { const kit = ensureKit(this.place, this.appPath, this.execPath, platform); this.made.add(kit.folder); return kit.program; } catch { return null; }
  }
  /** The servers' copies already found or made, by kit; null for a kit they could not be copied into (not tried at every launch). */
  private served = new Map<string, KitServers | null>();
  /**
   * The scripts of Trace's MCP servers as a launch names them on Windows: this Trace's own, copied into the kit of
   * `serverProgram` (kit.ts `ensureServers`), never those in the install folder, which the installer removes and writes
   * again while it updates. Null without that program (elsewhere, or no kit) or when they cannot be copied: the launch
   * then names the install folder's, as before.
   */
  serverScripts(platform: NodeJS.Platform = process.platform): KitServers | null {
    const program = this.serverProgram(platform); if (!program) return null;
    const kit = path.dirname(program); const known = this.served.get(kit);
    if (known === null || known && fs.existsSync(known.memory) && fs.existsSync(known.channels)) return known;
    try { const servers = ensureServers(kit, this.appPath); this.served.set(kit, servers); return servers; } catch { this.served.set(kit, null); return null; }
  }

  /**
   * Bot routines (docs/bots.md, section 4.4): gives the runner the table it may run while Trace is away, starting it when
   * `start` (a table with something to run). False when the runner does not run routines (an earlier one) or is not there.
   */
  async setRoutines(table: RunnerRoutine[], start: boolean, stop = false): Promise<boolean> {
    // An earlier runner's table goes: two would each run every routine.
    await this.earlier?.setRoutines([], false, stop);
    let client: RunnerClient; try { client = await this.connect(start); } catch { return false; }
    return client.setRoutines(table, stop);
  }
  /** The routine runs the runner made while Trace was away, from a runner already running; [] when none. */
  async firedRoutines(): Promise<{ runs: FiredRun[]; forget: (ids: string[]) => void }> {
    const before = await this.earlier?.firedRoutines() ?? { runs: [], forget: () => {} };
    let client: RunnerClient; try { client = await this.connect(false); } catch { return before; }
    return { runs: [...before.runs, ...await client.fired() ?? []], forget: (ids) => { before.forget(ids); client.forgetFired(ids); } };
  }
  /** Stops these bots' routine runs in a runner already running (a pause): their records once ended; false from an earlier runner that cannot; null when it cannot say. */
  async cancelRoutines(stops: RoutineStop[]): Promise<FiredRun[] | null | false> {
    const before = this.earlier?.client?.connected ? await this.earlier.cancelRoutines(stops) : undefined;
    let client: RunnerClient; try { client = await this.connect(false); } catch { return before ?? null; }
    const now = await client.cancelRoutines(stops);
    // Either one that could not say, or cannot, is the answer for both.
    return before === undefined ? now : Array.isArray(before) && Array.isArray(now) ? [...before, ...now] : Array.isArray(before) ? now : before;
  }
  /** Lets go of the runner, which keeps every terminal running. */
  close() { this.client?.close(); this.client = null; this.earlier?.close(); }

  private leftOver(): Promise<void> {
    if (this.listed) return this.listed;
    const listing = this.listed = (async () => {
      // Nothing listening at the runner's address: no runner, so it kept nothing. One that is there but did not answer
      // (or answered draining) may hold terminals: that is unknown, and fails.
      let client: RunnerClient; try { client = await this.connect(false); } catch (error) { if (noRunner(error)) return; throw error; }
      for (const terminal of await client.list()) {
        const sessionId = (terminal.meta as HeldMeta | undefined)?.session?.sessionId;
        // Listed again after a failure, the runner also has the terminals this Trace started since: those are not kept ones.
        if (client.has(terminal.term)) continue;
        // One that ended while Trace was closed is forgotten: its channel shows stopped, as after any quit.
        if (terminal.exitCode !== undefined || !sessionId) { client.forget(terminal.term); continue; }
        this.left.set(sessionId, terminal);
      }
    })();
    // A failure is not kept: the next ask lists again.
    listing.catch(() => { if (this.listed === listing) this.listed = null; });
    return listing;
  }

  /** Connects to the runner, starting it from its kit when none answers (unless `start` is false). */
  private connect(start = true): Promise<RunnerClient> {
    if (this.client?.connected) return Promise.resolve(this.client);
    this.connecting ??= this.open(start).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async open(start: boolean): Promise<RunnerClient> {
    // The earlier runner first, so its kit is known and stays. One that is there but did not answer: no kit goes this time.
    let unknown = false; if (this.earlier) try { await this.earlier.connect(false); } catch (error) { unknown = !noRunner(error); }
    const secret = runnerSecret(this.place);
    const attempt = async () => { const client = new RunnerClient(this.place.address, secret); const welcome = await client.connect(); return { client, welcome }; };
    // Each protocol has its own address (kit.ts), so what answers here speaks this one.
    let failure: unknown; let found = await attempt().catch((error: unknown) => { failure = error; return null; });
    if (!found) {
      // Why none answered: leftOver tells no runner from one that did not answer.
      if (!start) throw failure ?? new Error('No background runner is running.');
      const kit = ensureKit(this.place, this.appPath, this.execPath); this.made.add(kit.folder); startRunner(kit, this.place);
      const until = Date.now() + 15000;
      while (!found) { await new Promise((resolve) => setTimeout(resolve, 200)); found = await attempt().catch(() => null); if (!found && Date.now() > until) throw new Error('The background runner did not start.'); }
    }
    const { client, welcome } = found;
    // Its terminals ended with it: none is left to take up (a runner started later numbers its own from 1 again).
    client.onLost = () => { if (this.client === client) { this.client = null; this.left.clear(); this.taken.clear(); this.onProblem?.('The background runner stopped, and the channels it held ended with it.'); } };
    this.client = client; this.running = welcome.pid; if (welcome.home) this.home = welcome.home;
    this.program = welcome.program ?? null; if (!welcome.program && process.platform === 'darwin') void commandLine(welcome.pid).then((line) => { if (this.client === client && line) this.program = line; });
    // The servers' copies are made now, in the answering runner's kit, not at the first channel's start: they are read
    // from the app's folder, which an update under way may already be removing by then.
    this.serverScripts();
    if (this.newest && !unknown) try { this.onKits?.(this.place.kits); removeOldKits(this.place, [...this.made, ...this.homes]); } catch { /* Tried again next time. */ }
    return client;
  }
}

/** A process's command line as `ps` shows it (a Mac), or null. */
export function commandLine(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((resolve) => execFile('/bin/ps', ['-o', 'command=', '-p', String(pid)], { timeout: 5000 }, (error, stdout) => resolve(error ? null : stdout.trim() || null)));
}

/** A connection refused because nothing listens at the runner's address (no pipe, or a socket file left by none). */
export function noRunner(error: unknown) { const code = (error as NodeJS.ErrnoException | null)?.code; return code === 'ENOENT' || code === 'ECONNREFUSED'; }
