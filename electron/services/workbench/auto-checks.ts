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
  /** Whether that channel's turns that ended at `since` or later changed the folder's files (TurnSnapshots.turnChanged); null when that cannot be told. */
  turnChanged?(sessionId: string, folder: string, since: number): Promise<boolean | null>;
  /** Overridable for tests. */
  run?(check: AutoCheck, folder: string): Promise<{ passed: boolean; output: string }>;
}
/** How long a task's pull request waits for a run that is due or running (settled). */
const SETTLED_WAIT_MS = 30 * 60_000;
/**
 * The last run's result here, and the files it ran on (repositoryState), so a task's pull request knows whether it still
 * holds. `unsettled`: the files changed during both passes (runAll), so no version was seen to pass: not passed.
 */
export interface CheckResult { passed: boolean; summary: string; tested: string | null; unsettled?: true }
/** `ended`: the channels whose turns ended here since the last run began (`since`), the last one last. */
interface FolderState { setup?: string; baseline: string | null | undefined; timer: ReturnType<typeof setTimeout> | null; running: boolean; again: string | null; fixes: number; last: CheckResult | null; ended: string[]; since: number }

/**
 * Automatic project checks (1.38.0): after an agent's turn ends with files changed since the last check, Trace runs the
 * checks the project defines for itself (detectChecks), shows the result on the agent's channel, and sends a failure
 * back to that agent to fix (at most MAX_FIXES times in a row). One run at a time per folder; on unless turned off.
 * Where channels share a folder, only the one whose turn changed the files is sent the failure, when that can be told (changedBy).
 */
export class AutoChecks {
  private folders = new Map<string, FolderState>();
  constructor(private deps: Deps) {}
  get running() { return [...this.folders.values()].some((state) => state.running); }
  private state(folder: string) { let state = this.folders.get(folder); if (!state) { state = { baseline: undefined, timer: null, running: false, again: null, fixes: 0, last: null, ended: [], since: 0 }; this.folders.set(folder, state); } return state; }
  /** An agent channel started in this folder: what its files are now is what a turn's changes are measured from. */
  async started(folder: string) { const state = this.state(folder); state.setup ??= setupStamp(folder)?.stamp; if (state.baseline === undefined && !state.running) state.baseline = await repositoryState(folder).catch(() => null); }
  /** An agent's turn ended: checks run once turns have settled, if the files changed. */
  turnEnded(sessionId: string, folder: string) {
    if (!this.deps.enabled() || !detectChecks(folder).length) return;
    const state = this.state(folder); if (state.timer) clearTimeout(state.timer);
    state.ended = [...state.ended.filter((id) => id !== sessionId), sessionId];
    state.timer = setTimeout(() => { state.timer = null; void this.check(sessionId, folder).catch(() => {}); }, SETTLE_MS);
  }
  private async check(sessionId: string, folder: string) {
    const state = this.state(folder);
    if (state.running) { state.again = sessionId; return; }
    // Busy before the first await, so a second run here (another turn, a task's pull request) waits instead of overlapping.
    state.running = true; const ended = state.ended.splice(0); const since = state.since; state.since = Date.now();
    try {
      const now = await repositoryState(folder).catch(() => null);
      // A Git folder whose files are as they were at the last check: nothing to check (the agent only answered).
      if (now !== null && now === state.baseline) return;
      // Shown on the channel a failure goes to; with none, on the one whose turn ended last.
      const to = await this.changedBy(ended.length ? ended : [sessionId], folder, since); const shown = to ?? sessionId;
      const failed = await this.runAll(state, detectChecks(folder), folder, shown, now);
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
    } finally {
      state.running = false;
      if (state.again) { const next = state.again; state.again = null; this.turnEnded(next, folder); }
    }
  }
  /**
   * Which channel a failure goes to, of those whose turns ended since the last run (`ended`, the last one last): the one
   * whose turns since then (every one, not only its last) changed the files, when every one of them can say (turnChanged);
   * none when none of them did (the person or another program did); otherwise, as before, the channel whose turn ended last.
   */
  private async changedBy(ended: string[], folder: string, since: number): Promise<string | null> {
    const last = ended[ended.length - 1]; if (!this.deps.turnChanged) return last;
    const changed = await Promise.all(ended.map((id) => this.deps.turnChanged!(id, folder, since).catch(() => null)));
    if (changed.includes(null)) return last;
    const by = ended.filter((_id, index) => changed[index]);
    return by.length === 1 ? by[0] : by.length ? last : null;
  }
  /**
   * Runs the checks in order, each shown on the channel as it starts, and records the result (last); the first that failed, or null.
   * `tested` is what the files were before the checks started: the result holds for those files only. Files that changed
   * while they ran (an agent's edit, or what the checks write themselves) are checked once more as they are then; checks
   * that write the same each time settle on that second pass. Files that changed during that pass too were never seen to
   * pass as they are: the result is unsettled, not passed, so no pull request sends a version the checks replaced.
   */
  private async runAll(state: FolderState, checks: AutoCheck[], folder: string, sessionId: string, tested: string | null) {
    let failed: { check: AutoCheck; output: string } | null = null; let after = tested;
    for (let pass = 0; pass < 2; pass++) {
      failed = null;
      for (const check of checks) {
        this.deps.publish({ folder, sessionId, state: 'running', command: check.label, summary: `Checking: ${check.label}`, at: new Date().toISOString() });
        const result = await (this.deps.run ?? runCheck)(check, folder);
        if (!result.passed) { failed = { check, output: result.output }; break; }
      }
      after = tested === null ? null : await repositoryState(folder).catch(() => null);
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
   * channel but not sent to the agent. Null when the project defines no checks or automatic checks are off.
   */
  async settled(folder: string, sessionId: string): Promise<CheckResult | null> {
    const checks = detectChecks(folder); if (!this.deps.enabled() || !checks.length) return null;
    const state = this.state(folder);
    for (const started = Date.now(); (state.timer || state.running) && Date.now() - started < SETTLED_WAIT_MS;) await new Promise((resolve) => setTimeout(resolve, 1000));
    if (state.timer || state.running) return { passed: false, summary: `The checks were still running after ${SETTLED_WAIT_MS / 60_000} minutes.`, tested: null };
    state.running = true;
    try {
      const now = await repositoryState(folder).catch(() => null);
      if (state.last && now !== null && state.last.tested === now) return state.last;
      const failed = await this.runAll(state, checks, folder, sessionId, now);
      this.deps.publish({ folder, sessionId, state: state.last!.passed ? 'passed' : 'failed', command: failed?.check.label ?? null, summary: failed ? `${failed.check.label} failed: over to you.` : state.last!.summary, ...(failed ? { output: failureText(failed.output) } : {}), at: new Date().toISOString() });
      return state.last!;
    } finally {
      state.running = false;
      if (state.again) { const next = state.again; state.again = null; this.turnEnded(next, folder); }
    }
  }
}

/** Runs one check in the folder, its whole process tree stopped at the time limit. CI=true keeps test runners from watching. */
async function runCheck(check: AutoCheck, folder: string): Promise<{ passed: boolean; output: string }> {
  const env = { ...hostEnvironment(), CI: 'true' };
  let file: string; let args: string[];
  try {
    if (check.program === 'npm') { const program = nodeScriptCommand(npmCLI(), env); file = program.file; args = [...program.args, ...check.args]; Object.assign(env, program.env); }
    else { file = check.program + (process.platform === 'win32' ? '.exe' : ''); args = check.args; }
  } catch (error) { return { passed: false, output: (error as Error).message }; }
  try { const output = await execFileTree(file, args, { cwd: folder, env, timeout: CHECK_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }); return { passed: true, output: output.stdout.toString() + output.stderr.toString() }; }
  catch (error) {
    const failure = error as TreeError; const output = `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
    return { passed: false, output: failure.code === 'ENOENT' ? `${check.program} was not found on this computer.` : failure.killed ? `${output}\n${check.label} took longer than ${CHECK_TIMEOUT_MS / 60_000} minutes and was stopped.` : output };
  }
}
