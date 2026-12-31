import { randomUUID } from 'node:crypto';
import { dueRun, RATE_LIMIT_PAUSE_MS, rateLimited, ROUTINE_TICK_MS } from '../../../shared/routine-clock';
import { AwakeTimer, SleepWatch } from '../../../shared/awake-time';
import { postNotice, type NoticeOptions, type NoticeResult, type RunnerNotice } from './notice';
import type { SpawnRequest } from './protocol';
import type { RunnerPty } from './runner';

/**
 * Bot routines while Trace is closed (docs/bots.md, section 4.4). Trace owns the clock while it is connected; it gives
 * the runner a table of routines it may run while Trace is away, each with a sealed spawn Trace prepared (the one-shot
 * run's program, arguments, environment and folder). The runner builds no launch: it only finds what is due with the
 * rule Trace uses (routine-clock.ts), runs it as a pipe run, keeps its output, and gives Trace the records when it
 * connects again. Copied into the runner kit with notice.ts, routine-clock.ts, quiet-hours.ts, cron.ts and awake-time.ts, so it imports nothing else of Trace.
 */
export interface RunnerRoutine {
  id: string; botId: string; cron: string; timezone: string; checkedAt: string; paused?: boolean; pausedUntil?: string;
  /** Runs this bot may still make today, as Trace counted them when it sent the table. */
  runsLeft: number; minutesPerRun: number; spawn: SpawnRequest;
  /**
   * The bot's runs a day, and the day `runsLeft` was counted for (this computer's, as `Date.toDateString` says it, as
   * Trace counts it): on a later day the runner starts again from `runsPerDay`. A table from a Trace before them has
   * neither, and its count is kept as it was.
   */
  runsPerDay?: number; day?: string;
  /** The Discord notice of its runs while Trace is away (notice.ts); none: Discord hears of them when Trace collects them. */
  notice?: RunnerNotice;
}
/** A run the runner started while Trace was away. `checkedAt`: the routine's, for Trace's records. `missed`: from a runner before runs always caught up. */
export interface FiredRun {
  id: string; routineId: string; botId: string; at: string; checkedAt: string; missed?: true; startedAt?: string; endedAt?: string;
  exitCode?: number; output?: string; error?: string; timedOut?: true; limited?: true; pausedUntil?: string;
  /** Stopped because Trace paused its bot or team (`stopBots`): the note its record ends with. Nothing is read from its output. */
  stopped?: string;
  /** How its Discord notice went. `unsure` from the moment Discord is asked, so a record read meanwhile never says less than may be so. */
  notice?: NoticeResult;
}
/** A bot whose runs Trace asks the runner to stop (a pause, docs/bots.md section 21.5), with the note its run ends with. */
export interface RoutineStop { botId: string; note: string }
/** How long `stopBots` waits for a stopped run to end before it answers with the run still going. */
export const STOP_WAIT_MS = 5000;
export const OUTPUT_BYTES = 256 * 1024; const ERROR_BYTES = 16 * 1024;
/**
 * At most this much JSON in one `fired` answer (at least one record): far below a frame's limit (40 MB; 16 MB when all
 * records in one answer passed it, so the connection was cut and nothing was collected). A record is at most 256 KB of output and 16 KB of
 * error (in characters; escaped, under 2 MB). Trace forgets what it saved and asks again at its next tick.
 */
export const FIRED_PAGE_BYTES = 4 * 1024 * 1024;
/** `ended`: a routine run ended (the runner may now be idle). */
export interface RoutineDependencies { spawn(request: SpawnRequest): RunnerPty; stop(pty: RunnerPty, exited: Promise<void>): Promise<unknown>; now?: () => Date; ended?: () => void; notice?: NoticeOptions; /** Whether the computer is awake for good (a test's; else its own watch). */ settled?: () => boolean }

const keep = (text: string, add: string, limit: number) => { const all = text + add; return all.length > limit ? all.slice(all.length - limit) : all; };

export class RunnerRoutines {
  private table = new Map<string, RunnerRoutine>(); private records = new Map<string, FiredRun>();
  /** Bots with a run going, and the due runs waiting for it (one run per bot at a time). */
  /** What waits is kept by routine id: when it starts, the routine is read from the table as it is then (its spawn, its pauses). */
  private running = new Map<string, { pty: RunnerPty; exited: Promise<void>; record: FiredRun }>(); private queue: { id: string; at: Date }[] = [];
  /** Notices on their way to Discord: the runner stays until they are done. */
  private posting = 0;
  /** How often a Trace took over: a notice begun before one did is never sent after it, though that Trace has left again. */
  private takeovers = 0;
  private timer: ReturnType<typeof setInterval> | null = null; private connected: () => boolean = () => false; private sleep = new SleepWatch();
  constructor(private deps: RoutineDependencies) {}
  private now() { return this.deps.now?.() ?? new Date(); }
  private settled() { return this.deps.settled?.() ?? this.sleep.settled(); }

  /** Replaces the table. A routine the runner already advanced keeps the later checkedAt, so a run is never made twice. */
  set(routines: RunnerRoutine[]) {
    const previous = this.table; this.table = new Map();
    for (const routine of routines) {
      const before = previous.get(routine.id);
      this.table.set(routine.id, before && Date.parse(before.checkedAt) > Date.parse(routine.checkedAt) ? { ...routine, checkedAt: before.checkedAt, ...(before.pausedUntil ? { pausedUntil: before.pausedUntil } : {}) } : routine);
    }
    this.queue = this.queue.filter((item) => this.table.has(item.id));
  }
  /** Something to run later or now: the runner stays while this is so, even with no Trace and no terminal. */
  armed() { return this.running.size > 0 || this.posting > 0 || this.queue.length > 0 || [...this.table.values()].some((routine) => !routine.paused); }
  start(connected: () => boolean) { this.connected = connected; if (!this.timer) { this.timer = setInterval(() => { if (!connected()) this.tick(); }, ROUTINE_TICK_MS); this.timer.unref?.(); this.sleep.start(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.sleep.stop(); }

  /** One look at the table (only while no Trace is connected; the caller checks). Not in a brief wake: what is due then runs once the computer stays awake. */
  tick() {
    if (!this.settled()) return;
    const now = this.now();
    for (const routine of this.table.values()) {
      const due = dueRun(routine, now); if (!due) continue;
      routine.checkedAt = now.toISOString();
      // However late, it runs once (routine-clock.ts); a routine already waiting is owed once.
      if (!this.queue.some((item) => item.id === routine.id)) this.queue.push({ id: routine.id, at: due.at });
    }
    this.pump();
  }
  /**
   * A Trace connected: what waits here is dropped, never started beside Trace's runs. No record of it reached Trace, so
   * its store's checkedAt is still before that time, and Trace's own clock runs it (once: one run per bot, one clock).
   */
  handOver() { this.queue = []; this.takeovers++; }

  /** Starts what waits, one run per bot, only while no Trace is connected and not in a brief wake (a run that ends there starts no other); a routine paused or removed since it was queued does not run. */
  private pump() {
    if (this.connected() || !this.settled()) return;
    for (const item of [...this.queue]) {
      const routine = this.table.get(item.id); if (!routine) { this.queue.splice(this.queue.indexOf(item), 1); continue; }
      if (this.running.has(routine.botId)) continue;
      this.queue.splice(this.queue.indexOf(item), 1);
      if (routine.paused || (routine.pausedUntil && Date.parse(routine.pausedUntil) > this.now().getTime())) { const id = randomUUID(); this.records.set(id, { id, routineId: routine.id, botId: routine.botId, at: item.at.toISOString(), checkedAt: routine.checkedAt, endedAt: this.now().toISOString(), error: 'Skipped: the routine was paused while it waited.' }); continue; }
      this.run(routine, item.at);
    }
  }

  private run(routine: RunnerRoutine, at: Date) {
    const id = randomUUID(); const record: FiredRun = { id, routineId: routine.id, botId: routine.botId, at: at.toISOString(), checkedAt: routine.checkedAt, startedAt: this.now().toISOString() };
    this.records.set(id, record);
    // The bot's budget for the day, as Trace counted it; the runner's own runs come off it, and a new day starts it again.
    this.newDay(routine.botId);
    // Skipped, not caught up later: its time was dealt with, as Trace records a run past the budget (docs/bots.md, section 2).
    if (routine.runsLeft <= 0) { delete record.startedAt; record.endedAt = this.now().toISOString(); record.error = 'Skipped: the bot had used its runs for the day.'; return; }
    for (const other of this.table.values()) if (other.botId === routine.botId) other.runsLeft--;
    let pty: RunnerPty;
    try { pty = this.deps.spawn({ ...routine.spawn, id, pipe: true }); } catch (error) { record.endedAt = this.now().toISOString(); record.error = `Did not start: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500); return; }
    // A pipe run (chat-process.ts) closes its stdin with end(), so a CLI that reads its prompt from there starts.
    if (routine.spawn.stdin !== undefined) { try { pty.write(routine.spawn.stdin); (pty as RunnerPty & { end?: () => void }).end?.(); } catch { /* It ended at once: its exit says so. */ } }
    let ended!: () => void; const exited = new Promise<void>((resolve) => { ended = resolve; });
    this.running.set(routine.botId, { pty, exited, record }); let output = ''; let error = '';
    pty.onData((data) => { output = keep(output, data, OUTPUT_BYTES); });
    pty.onStderr?.((data) => { error = keep(error, data, ERROR_BYTES); });
    const limit = new AwakeTimer(routine.minutesPerRun * 60_000, () => { record.timedOut = true; void this.deps.stop(pty, exited).catch(() => {}); });
    pty.onExit(({ exitCode }) => {
      limit.clear(); ended(); this.running.delete(routine.botId);
      Object.assign(record, { endedAt: this.now().toISOString(), exitCode, output, ...(error ? { error: error.slice(-4000) } : {}) });
      // Rate limited: the routine waits an hour before its schedule is looked at again (Trace's rule).
      if (exitCode !== 0 && rateLimited(`${error}\n${output.slice(-4000)}`)) {
        const until = new Date(this.now().getTime() + RATE_LIMIT_PAUSE_MS).toISOString(); record.limited = true; record.pausedUntil = until;
        const current = this.table.get(routine.id); if (current) current.pausedUntil = until;
      }
      this.tell(routine.id, record, exitCode === 0 && !record.timedOut); this.pump(); this.deps.ended?.();
    });
  }
  /**
   * Discord hears that a run ended while no Trace is there to say so. The routine is read from the table as it is now: one
   * stopped, removed or no longer posting since the run began says nothing, and a connected Trace tells the run itself.
   */
  private tell(id: string, record: FiredRun, ok: boolean) {
    const notice = this.table.get(id)?.notice; if (!notice || record.stopped || this.connected() || ok && !notice.done) return;
    this.posting++; record.notice = 'unsure'; const { takeovers } = this;
    void postNotice(notice, ok, this.now(), { now: () => this.now(), ...this.deps.notice, stop: () => this.connected() || this.takeovers !== takeovers }).then((result) => { if (result) record.notice = result; else delete record.notice; }, () => {}).finally(() => { this.posting--; this.deps.ended?.(); });
  }

  /** On a day after the one Trace counted for, each of the bot's routines starts again from the bot's runs a day. */
  private newDay(botId: string) {
    const day = this.now().toDateString();
    for (const routine of this.table.values()) if (routine.botId === botId && routine.runsPerDay !== undefined && routine.day !== undefined && routine.day !== day) { routine.runsLeft = routine.runsPerDay; routine.day = day; }
  }

  /** The runs made while Trace was away, oldest first, up to `max` bytes of JSON; running ones are listed too, and again until they end and are forgotten. */
  fired(max = FIRED_PAGE_BYTES): FiredRun[] {
    const page: FiredRun[] = []; let bytes = 2;
    for (const record of this.records.values()) { const size = Buffer.byteLength(JSON.stringify(record)) + 1; if (page.length && bytes + size > max) break; page.push(record); bytes += size; }
    return page;
  }
  /** Trace saved these: ended ones leave the list. */
  forget(ids: string[]) { for (const id of ids) { const record = this.records.get(id); if (record && (record.missed || record.endedAt)) this.records.delete(id); } }
  /**
   * The tray's Stop all channels and quit: the table and what waits are dropped, and the runs going are stopped. Their
   * records stay for Trace (it marked them stopped already); the clock keeps ticking over an empty table until Trace
   * sends one again.
   */
  async stopAll() { this.table.clear(); this.queue = []; await Promise.all([...this.running.values()].map(({ pty, exited }) => this.deps.stop(pty, exited).catch(() => {}))); }
  /**
   * A pause of these bots or their team (docs/bots.md, section 21.5): their runs going are marked `stopped` and stopped, and
   * their records are the answer once each has ended (or after STOP_WAIT_MS, still going, for Trace to ask again). Only
   * these bots' runs: every other bot's go on. What waits needs nothing: Trace's table already has them paused.
   */
  async stopBots(stops: RoutineStop[]): Promise<FiredRun[]> {
    const notes = new Map(stops.map((stop) => [stop.botId, stop.note])); const going = [...this.running].filter(([botId]) => notes.has(botId)).map(([botId, run]) => ({ ...run, note: notes.get(botId)! }));
    for (const run of going) run.record.stopped = run.note;
    await Promise.all(going.map(({ pty, exited }) => { let timer: ReturnType<typeof setTimeout> | undefined; return Promise.race([this.deps.stop(pty, exited).catch(() => {}).then(() => exited), new Promise<void>((resolve) => { timer = setTimeout(resolve, STOP_WAIT_MS); timer.unref?.(); })]).finally(() => clearTimeout(timer)); }));
    return going.map(({ record }) => record);
  }
}
