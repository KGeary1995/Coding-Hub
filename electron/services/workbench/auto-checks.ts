import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { detectSetup } from '../repository/worktree-setup';
import { othersText } from '../../../shared/at-file';
import type { AutoCheckStatus } from '../../../shared/auto-checks';
import { hostEnvironment, nodeScriptCommand } from '../cli/discovery';
import { npmCLI } from '../repository/project-checks';
import { execFileTree, type TreeError } from '../repository/process-tree';
import { repositoryState } from './repository-state';
import { failureText } from './failure-text';
import type { DueCheck } from './due-checks';
export { failureText } from './failure-text';

/** One command a project's own setup names: the label shown, the program and its arguments. */
export interface AutoCheck { label: string; program: 'npm' | 'cargo' | 'go'; args: string[] }
/** npm's own placeholder test script, which only fails. */
const NO_TESTS = /no test specified/i;

/**
 * The checks a project defines for itself, in the order they run (quickest first): package.json's `typecheck` (or
 * `type-check`) and `test` scripts, else `cargo test` for a Cargo project or `go test ./...` for a Go module. None when
 * the project names none: nothing is guessed.
 */
export function detectChecks(folder: string): AutoCheck[] {
  const file = (name: string) => { try { const target = path.join(folder, name); return fs.lstatSync(target).isFile() ? target : null; } catch { return null; } };
  const pkg = file('package.json');
  if (pkg) {
    try {
      if (fs.statSync(pkg).size > 1024 * 1024) return [];
      const scripts = (JSON.parse(fs.readFileSync(pkg, 'utf8')) as { scripts?: Record<string, unknown> }).scripts ?? {};
      const named = (name: string) => typeof scripts[name] === 'string' && !NO_TESTS.test(scripts[name] as string);
      const typecheck = ['typecheck', 'type-check'].find(named);
      return [...(typecheck ? [{ label: `npm run ${typecheck}`, program: 'npm' as const, args: ['run', typecheck] }] : []), ...(named('test') ? [{ label: 'npm test', program: 'npm' as const, args: ['test'] }] : [])];
    } catch { return []; }
  }
  if (file('Cargo.toml')) return [{ label: 'cargo test', program: 'cargo', args: ['test'] }];
  if (file('go.mod')) return [{ label: 'go test ./...', program: 'go', args: ['test', './...'] }];
  return [];
}

/** Compare setup inputs, excluding version-only package changes. Never evaluate a project script to inspect it. */
function setupStamp(folder: string) {
  try {
    const manifest = path.join(folder, 'package.json');
    const stat = fs.lstatSync(manifest);
    if (!stat.isFile() || stat.size > 1024 * 1024) return;
    const { dependencies, devDependencies, optionalDependencies, engines, packageManager, scripts } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const setup = detectSetup(folder);
    const inputs = [dependencies, devDependencies, optionalDependencies, engines, packageManager, scripts?.preinstall, scripts?.install, scripts?.postinstall, scripts?.prepare];
    const key = createHash('sha256').update(JSON.stringify(inputs));
    for (const name of [setup?.lockfile, '.nvmrc', '.node-version', '.tool-versions']) {
      if (!name) continue;
      const file = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
      if (file?.isFile()) key.update(name + ':' + file.size + ':' + file.mtimeMs);
    }
    return { stamp: key.digest('hex'), setup, dependencies: !!Object.keys({ ...dependencies, ...devDependencies }).length };
  } catch { return; }
}

function setupAdvice(folder: string, before?: string) {
  const now = setupStamp(folder);
  if (!now) return '';
  const missing = now.dependencies && now.setup?.tool === 'npm' && !fs.existsSync(path.join(folder, 'node_modules'));
  if (!missing && (!before || before === now.stamp)) return '';
  return (missing ? 'The npm dependency folder is missing.' : 'Project setup changed since the channel started.') +
    ' Check dependencies, runtime and install scripts before editing source.' +
    (now.setup ? ' Review ' + now.setup.label + ' first. It can run project code.' : '');
}

/** A failure is sent back to the agent at most this many times in a row; then it is the person's to look at. */
export const MAX_FIXES = 3;
/** Turns that end close together (a Round Table, a quick follow-up) start one run, after this quiet time. */
const SETTLE_MS = 5000; const CHECK_TIMEOUT_MS = 10 * 60_000;

interface Deps {
  enabled(): boolean;
  /** Whether that channel is running and not waiting for the person (an approval): a failure can be sent to it. */
  canMessage(sessionId: string): boolean;
  send(sessionId: string, text: string): Promise<void>;
  publish(status: AutoCheckStatus): void;
  /** Whether that channel's turns that ended at `since` or later changed the folder's files (TurnSnapshots.turnChanged); null when that cannot be told. `landed`: Trace is closing, so a turn's end still being read is waited for. */
  turnChanged?(sessionId: string, folder: string, since: number, landed?: boolean): Promise<boolean | null>;
  /** Overridable for tests. */
  run?(check: AutoCheck, folder: string, signal: AbortSignal): Promise<{ passed: boolean; output: string }>;
  /** Trace is closing (pause): the checks the next start runs. Called again when they change, and with none when Trace stays open after all. */
  save?(due: DueCheck[]): void;
}
/** A run pause stopped: no result, so nothing is shown or sent. */
class Stopped extends Error {}
/** The run going on in a folder, which pause can stop; `ended` resolves once its processes have ended. */
interface Job { stop: AbortController; ended: Promise<void>; end(): void }
function newJob(): Job { let end = () => {}; const ended = new Promise<void>((resolve) => { end = resolve; }); return { stop: new AbortController(), ended, end }; }
/** How long pause waits for a run to end: it is part of a quit, which waits as long for other work (main.ts before-quit). */
const PAUSE_MS = 10_000;
/** After a restart, channels start again first, so a failure finds its channel running. */
const RESTORE_MS = 30_000;
/** How long a task's pull request waits for a run that is due or running (settled). */
const SETTLED_WAIT_MS = 30 * 60_000;
/**
 * The last run's result here, and the files it ran on (repositoryState), so a task's pull request knows whether it still
 * holds. `unsettled`: the files changed during both passes (runAll), so no version was seen to pass: not passed.
 */
export interface CheckResult { passed: boolean; summary: string; tested: string | null; unsettled?: true }
/**
 * The turns a check is for. `ended`: the channels whose turns ended here since the last run began (`since`), the last one
 * last. `restored`: whom a failure was to go to when Trace closed (null: no agent), for turns that ended before it
 * restarted. `fresh`: those of `ended` with a turn that ended in this Trace.
 */
interface Turns { ended: string[]; since: number; restored: { to: string | null } | null; fresh: string[] }
/** Whom a failure goes to (AutoChecks.ownerOf): null when no agent's turn changed the files, undefined when that is not known. */
type Owner = string | null | undefined;
interface Asked { over: boolean; done: Promise<void> }
/**
 * `turn`: what a turn's run under way took of the turns here, until its result is known, the channel it shows on and its
 * `owner`. `held`: it waits for the window to be opened (release). `owner`: what pause found out for the next start, and
 * `asked` its question, `over` once answered or too late: kept until a turn ends or Trace stays open, as the quit stops the
 * channels and a question after that could get a wrong answer. `settling`: the task pull requests waiting for the checks here.
 */
interface FolderState extends Turns { setup?: string; baseline: string | null | undefined; timer: ReturnType<typeof setTimeout> | null; running: boolean; again: string | null; fixes: number; last: CheckResult | null; held: boolean; turn: Turns & { shown: string; owner?: Owner } | null; owner?: Owner; asked?: Asked; job: Job | null; settling: number }

/**
 * Automatic project checks (1.38.0): after an agent's turn ends with files changed since the last check, Trace runs the
 * checks the project defines for itself (detectChecks), shows the result on the agent's channel, and sends a failure
 * back to that agent to fix (at most MAX_FIXES times in a row). One run at a time per folder; on unless turned off.
 * Where channels share a folder, only the one whose turn changed the files is sent the failure, when that can be told (changedBy).
 */
export class AutoChecks {
  private folders = new Map<string, FolderState>();
  /** Trace is closing or installing an update: no run starts, and what is due is saved. */
  private paused = false;
  constructor(private deps: Deps) {}
  get running() { return [...this.folders.values()].some((state) => state.running); }
  /** A task's pull request waits for the checks: that holds an update. A run after a turn does not (pause). */
  get holding() { return [...this.folders.values()].some((state) => state.settling > 0); }
  private state(folder: string) { let state = this.folders.get(folder); if (!state) { state = { baseline: undefined, timer: null, running: false, again: null, fixes: 0, last: null, ended: [], since: 0, restored: null, fresh: [], held: false, turn: null, job: null, settling: 0 }; this.folders.set(folder, state); } return state; }
  /**
   * Trace is about to quit or to install an update: every run is stopped with its process tree and waited for (PAUSE_MS
   * at most), none shown as failed or sent to an agent. What was due is saved before the wait, so a Trace ended by force
   * meanwhile loses nothing. A pull request's run is not saved: its task waits, and ends with Trace, as before.
   * Whose change it was is asked beside that wait and saved when it comes in time, as the turns' snapshots go with Trace.
   * Asked before the first await: the quit stops the channels next, and the answer needs to know which were at work.
   */
  async pause(): Promise<void> {
    this.paused = true; const jobs: Job[] = []; const unknown: [string, FolderState, Turns][] = [];
    for (const [folder, state] of this.folders) {
      if (state.timer) { clearTimeout(state.timer); state.timer = null; } if (state.job) jobs.push(state.job);
      // What the run being stopped had found out holds, unless another turn ended since.
      if (state.owner === undefined && state.turn && !state.ended.length) state.owner = state.turn.owner;
      const turns = this.dueTurns(state); if (turns.ended.length && state.owner === undefined && this.askable(turns).length) unknown.push([folder, state, turns]);
    }
    this.keep(); const asks = this.deps.enabled() ? unknown.map(([folder, state, turns]) => state.asked ?? this.ask(state, turns, folder)).filter((asked) => !asked.over) : [];
    if (!jobs.length && !asks.length) return;
    for (const job of jobs) job.stop.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([...jobs.map((job) => job.ended), ...asks.map((ask) => ask.done)]), new Promise((resolve) => { timer = setTimeout(resolve, PAUSE_MS); })]); clearTimeout(timer);
    // Too late now: the first save stands.
    for (const asked of asks) asked.over = true;
  }
  /** Saves whose change it was, unless it is too late, Trace stayed open or a turn ended there meanwhile (`asked` is then another, or none). */
  private ask(state: FolderState, turns: Turns, folder: string): Asked {
    const asked: Asked = state.asked = { over: false, done: this.ownerOf(turns, folder, true).catch(() => undefined).then((owner) => {
      if (asked.over || state.asked !== asked) return; asked.over = true; if (owner === undefined) return;
      state.owner = owner; this.keep();
    }) };
    return asked;
  }
  /** Trace stays open after all: what pause stopped runs again here, and only what waits for the window is left for the next start. */
  resume() {
    if (!this.paused) return; this.paused = false; for (const state of this.folders.values()) state.owner = state.asked = undefined; this.keep(true);
    // One still ending (past PAUSE_MS) starts again by itself (check).
    for (const [folder, state] of this.folders) if (!state.held && !state.running && state.ended.length) this.due(state.ended[state.ended.length - 1], folder);
  }
  /**
   * What the last Trace saved as it closed runs once, a little after this start (RESTORE_MS), or with the next turn that
   * ends there. `held`: after a start nobody saw, only once the window is opened (release); until then the list stays saved.
   */
  restore(saved: DueCheck[], held = false) {
    for (const { folder, sessions, baseline, fixes, owner } of saved) {
      if (!this.deps.enabled() || !detectChecks(folder).length) continue; const last = sessions[sessions.length - 1];
      Object.assign(this.state(folder), { baseline, fixes, ended: [...sessions], restored: { to: owner === undefined ? last : owner }, held }); if (!held) this.due(last, folder, RESTORE_MS);
    }
    if (held) this.keep(true);
  }
  /** The window is opened: what waited for it runs, once its channels have had time to start. While Trace closes, resume runs it. */
  release() {
    const waiting = [...this.folders].filter(([, state]) => state.held); if (!waiting.length) return;
    for (const [, state] of waiting) state.held = false;
    if (this.paused) return; this.keep(true);
    for (const [folder, state] of waiting) if (state.ended.length) this.due(state.ended[state.ended.length - 1], folder, RESTORE_MS);
  }
  /** Saves what is due for the next start; `held`: only what waits for the window, as the rest runs here. */
  private keep(held = false) {
    this.deps.save?.(!this.deps.enabled() ? [] : [...this.folders].flatMap(([folder, state]) => {
      const turns = this.dueTurns(state); const sessions = turns.ended; if ((held && !state.held) || !sessions.length) return [];
      const owner = state.owner === undefined && !this.askable(turns).length ? turns.restored?.to : state.owner;
      return [{ folder, sessions, baseline: state.baseline ?? null, fixes: state.fixes, ...(owner === undefined || owner === sessions[sessions.length - 1] ? {} : { owner }) }];
    }));
  }
  /** The turns that still need a check: a stopped run's, as if it had not begun, and those since. */
  private dueTurns(state: FolderState): Turns {
    const { turn } = state; if (!turn) return { ended: state.ended, since: state.since, restored: state.restored, fresh: state.fresh };
    return { ended: this.pending(state), since: turn.since, restored: turn.restored, fresh: [...new Set([...turn.fresh, ...state.fresh])] };
  }
  /** The channels whose turns still need a check: a stopped run's, the one it was shown on last, then those ended since. */
  private pending(state: FolderState) {
    const all = [...(state.turn ? [...state.turn.ended.filter((id) => id !== state.turn!.shown), state.turn.shown] : []), ...state.ended];
    return all.filter((id, index) => all.lastIndexOf(id) === index);
  }
  /** An agent channel started in this folder: what its files are now is what a turn's changes are measured from. */
  async started(folder: string) { const state = this.state(folder); state.setup ??= setupStamp(folder)?.stamp; if (state.baseline === undefined && !state.running) state.baseline = await repositoryState(folder).catch(() => null); }
  /** An agent's turn ended: checks run once turns have settled, if the files changed. */
  turnEnded(sessionId: string, folder: string) {
    if (!this.deps.enabled() || !detectChecks(folder).length) return;
    const state = this.state(folder); state.fresh = [...state.fresh.filter((id) => id !== sessionId), sessionId]; state.owner = state.asked = undefined;
    // What waited for the window runs with this turn's.
    if (state.held) { state.held = false; if (!this.paused) this.keep(true); }
    this.due(sessionId, folder);
  }
  private due(sessionId: string, folder: string, wait = SETTLE_MS) {
    if (!this.deps.enabled() || !detectChecks(folder).length) return;
    const state = this.state(folder); if (state.timer) clearTimeout(state.timer); state.timer = null;
    state.ended = [...state.ended.filter((id) => id !== sessionId), sessionId];
    if (this.paused) { this.keep(); return; }
    state.timer = setTimeout(() => { state.timer = null; void this.check(sessionId, folder).catch(() => {}); }, wait);
  }
  private async check(sessionId: string, folder: string) {
    const state = this.state(folder);
    if (state.running) { state.again = sessionId; return; }
    // Busy before the first await, so a second run here (another turn, a task's pull request) waits instead of overlapping.
    state.running = true; const ended = state.ended.splice(0); const since = state.since; state.since = Date.now(); const job = state.job = newJob(); const { signal } = job.stop;
    const turn: NonNullable<FolderState['turn']> = state.turn = { ended: ended.length ? ended : [sessionId], since, restored: state.restored, fresh: state.fresh.splice(0), shown: sessionId }; state.restored = null;
    try {
      const now = await repositoryState(folder).catch(() => null); if (signal.aborted) throw new Stopped();
      // A Git folder whose files are as they were at the last check: nothing to check (the agent only answered).
      if (now !== null && now === state.baseline) return;
      const checks = detectChecks(folder); if (!checks.length) return;
      // Shown on the channel a failure goes to; with none, on the one whose turn ended last. When it cannot be told, it
      // goes, as before, to the channel whose turn ended last.
      turn.owner = await this.ownerOf(turn, folder); const to = turn.owner === undefined ? this.askable(turn).at(-1) ?? sessionId : turn.owner; const shown = turn.shown = to ?? sessionId; if (signal.aborted) throw new Stopped();
      const failed = await this.runAll(state, checks, folder, shown, now, signal);
      // Its result is known: pause has nothing more to stop, wait for or save here.
      state.turn = null; state.job = null; job.end();
      if (failed) {
        const advice = failed.check.program === 'npm' ? setupAdvice(folder, state.setup) : '';
        const output = (advice ? advice + '\n\n' : '') + failureText(failed.output);
        const handOver = !to || state.fixes >= MAX_FIXES || !this.deps.canMessage(to);
        this.deps.publish({ folder, sessionId: shown, state: 'failed', command: failed.check.label, summary: !to ? `${failed.check.label} failed, and no agent's turn here changed the files: over to you.` : handOver ? `${failed.check.label} failed${state.fixes >= MAX_FIXES ? ` after ${MAX_FIXES} fixes by the agent` : ''}: over to you.` : `${failed.check.label} failed: sent to the agent to fix.`, output, at: new Date().toISOString() });
        if (to && !handOver) { state.fixes++; await this.deps.send(to, `[Trace checks] \`${failed.check.label}\` failed after your changes. Fix the cause, then end your turn (Trace checks again).\n\n${othersText(output)}`).catch(() => {}); }
        return;
      }
      // Not a failure to send the agent (none of its checks failed), nor a pass: the person looks at what keeps writing.
      if (state.last!.unsettled) { this.deps.publish({ folder, sessionId: shown, state: 'failed', command: null, summary: state.last!.summary, at: new Date().toISOString() }); return; }
      state.setup = setupStamp(folder)?.stamp;
      state.fixes = 0;
      this.deps.publish({ folder, sessionId: shown, state: 'passed', command: null, summary: state.last!.summary, at: new Date().toISOString() });
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      // Its turns are due again, as if it had not begun; one that outlasted pause while Trace stayed open starts again now.
      Object.assign(state, this.dueTurns(state)); if (!this.paused) state.again ??= state.ended[state.ended.length - 1];
    } finally {
      state.running = false; state.turn = null; state.job = null; job.end();
      if (state.again) { const next = state.again; state.again = null; this.due(next, folder); }
    }
  }
  /** The channels that can be asked: turns from before a restart are not in this Trace's snapshots. */
  private askable({ ended, restored, fresh }: Turns) { return restored ? ended.filter((id) => fresh.includes(id)) : ended; }
  /**
   * Whom a failure of these turns goes to, for a run (check) and for the next start (pause, `landed`): what changedBy says
   * of the channels that can be asked; when none of them changed the files, whom it was saved for before a restart.
   */
  private async ownerOf(turns: Turns, folder: string, landed = false): Promise<Owner> {
    const asked = this.askable(turns); const by = asked.length ? await this.changedBy(asked, folder, turns.since, landed) : null;
    return by === null && turns.restored ? turns.restored.to : by;
  }
  /**
   * Which channel changed the files, of those whose turns ended since the last run (`ended`, the last one last): the one
   * whose turns since then (every one, not only its last) did, when every one of them can say (turnChanged); the last when
   * several did; none when none of them did (the person or another program did); undefined when it cannot be told.
   */
  private async changedBy(ended: string[], folder: string, since: number, landed: boolean): Promise<Owner> {
    if (!this.deps.turnChanged) return undefined;
    const changed = await Promise.all(ended.map((id) => this.deps.turnChanged!(id, folder, since, landed).catch(() => null)));
    if (changed.includes(null)) return undefined;
    const by = ended.filter((_id, index) => changed[index]);
    return by.length === 1 ? by[0] : by.length ? ended[ended.length - 1] : null;
  }
  /**
   * Runs the checks in order, each shown on the channel as it starts, and records the result (last); the first that failed, or null.
   * `tested` is what the files were before the checks started: the result holds for those files only. Files that changed
   * while they ran (an agent's edit, or what the checks write themselves) are checked once more as they are then; checks
   * that write the same each time settle on that second pass. Files that changed during that pass too were never seen to
   * pass as they are: the result is unsettled, not passed, so no pull request sends a version the checks replaced.
   */
  private async runAll(state: FolderState, checks: AutoCheck[], folder: string, sessionId: string, tested: string | null, signal: AbortSignal) {
    let failed: { check: AutoCheck; output: string } | null = null; let after = tested;
    for (let pass = 0; pass < 2; pass++) {
      failed = null;
      for (const check of checks) {
        this.deps.publish({ folder, sessionId, state: 'running', command: check.label, summary: `Checking: ${check.label}`, at: new Date().toISOString() });
        const result = await (this.deps.run ?? runCheck)(check, folder, signal); if (signal.aborted) throw new Stopped();
        if (!result.passed) { failed = { check, output: result.output }; break; }
      }
      after = tested === null ? null : await repositoryState(folder).catch(() => null); if (signal.aborted) throw new Stopped();
      if (after === null || after === tested || pass === 1) break;
      tested = after;
    }
    state.baseline = tested; const unsettled = !failed && after !== null && after !== tested;
    state.last = { passed: !failed && !unsettled, summary: failed ? `${failed.check.label} failed.` : unsettled ? `The files kept changing while the checks ran (${checks.map((check) => check.label).join(', ')}), so Trace cannot tell whether they pass. A check or another program may be writing files Git does not ignore: stop it, or add those files to .gitignore.` : `Checks passed: ${checks.map((check) => check.label).join(', ')}`, tested, ...(unsettled ? { unsettled: true as const } : {}) };
    return failed;
  }
  /**
   * For a task's pull request (task-pr.ts, 1.39.0): waits out a run that is due or running here, then whether the project's
   * checks pass on its files as they are now. Checks that have not run on these files run now; a failure is shown on the
   * channel but not sent to the agent. Null when the project defines no checks or automatic checks are off. A run Trace
   * stops as it closes (pause) gives no answer; it runs again if Trace stays open.
   */
  async settled(folder: string, sessionId: string): Promise<CheckResult | null> {
    const checks = detectChecks(folder); if (!this.deps.enabled() || !checks.length) return null;
    const state = this.state(folder); state.settling++;
    try { for (;;) { try { return await this.settle(state, checks, folder, sessionId); } catch (error) { if (!(error instanceof Stopped)) throw error; } } }
    finally { state.settling--; }
  }
  private async settle(state: FolderState, checks: AutoCheck[], folder: string, sessionId: string): Promise<CheckResult> {
    const busy = () => this.paused || state.timer || state.running;
    for (const started = Date.now(); busy() && Date.now() - started < SETTLED_WAIT_MS;) await new Promise((resolve) => setTimeout(resolve, 1000));
    if (busy()) return { passed: false, summary: `The checks were still running after ${SETTLED_WAIT_MS / 60_000} minutes.`, tested: null };
    state.running = true; const job = state.job = newJob(); const { signal } = job.stop;
    try {
      const now = await repositoryState(folder).catch(() => null); if (signal.aborted) throw new Stopped();
      if (state.last && now !== null && state.last.tested === now) return state.last;
      const failed = await this.runAll(state, checks, folder, sessionId, now, signal);
      this.deps.publish({ folder, sessionId, state: state.last!.passed ? 'passed' : 'failed', command: failed?.check.label ?? null, summary: failed ? `${failed.check.label} failed: over to you.` : state.last!.summary, ...(failed ? { output: failureText(failed.output) } : {}), at: new Date().toISOString() });
      return state.last!;
    } finally {
      state.running = false; state.job = null; job.end();
      if (state.again) { const next = state.again; state.again = null; this.due(next, folder); }
    }
  }
}

/** Runs one check in the folder, its whole process tree stopped at the time limit or by `signal`. CI=true keeps test runners from watching. */
async function runCheck(check: AutoCheck, folder: string, signal: AbortSignal): Promise<{ passed: boolean; output: string }> {
  const env = { ...hostEnvironment(), CI: 'true' };
  let file: string; let args: string[];
  try {
    if (check.program === 'npm') { const program = nodeScriptCommand(npmCLI(), env); file = program.file; args = [...program.args, ...check.args]; Object.assign(env, program.env); }
    else { file = check.program + (process.platform === 'win32' ? '.exe' : ''); args = check.args; }
  } catch (error) { return { passed: false, output: (error as Error).message }; }
  try { const output = await execFileTree(file, args, { cwd: folder, env, signal, timeout: CHECK_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }); return { passed: true, output: output.stdout.toString() + output.stderr.toString() }; }
  catch (error) {
    const failure = error as TreeError; const output = `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
    return { passed: false, output: failure.code === 'ENOENT' ? `${check.program} was not found on this computer.` : failure.killed ? `${output}\n${check.label} took longer than ${CHECK_TIMEOUT_MS / 60_000} minutes and was stopped.` : output };
  }
}
