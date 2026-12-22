import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { SETUP_COMMAND_LIMIT, SETUP_COPY_LIMIT, type ManagedWorktree, type WorktreeProjectSetup, type WorktreeSetupResult } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { hostEnvironment } from '../cli/discovery';
import { projectConfigRoot } from '../hub/auto-memory';
import { load, save } from '../workbench/local-store';
import { failureText } from '../workbench/failure-text';
import { findTool } from '../workbench/verification';
import { onChildEnd, stopTree } from './process-tree';
import { recordCopied } from './worktrees';

/** The install a lockfile names, with fixed arguments: never a command from the renderer or the repository's own text. */
export interface SetupCommand { lockfile: string; tool: 'npm' | 'pnpm' | 'yarn' | 'bun'; args: string[]; label: string }
/** In this order: a folder with more than one lockfile uses the first. Other ecosystems are not guessed. */
const LOCKFILES: SetupCommand[] = [
  { lockfile: 'package-lock.json', tool: 'npm', args: ['ci'], label: 'npm ci' },
  { lockfile: 'pnpm-lock.yaml', tool: 'pnpm', args: ['install', '--frozen-lockfile'], label: 'pnpm install --frozen-lockfile' },
  { lockfile: 'yarn.lock', tool: 'yarn', args: ['install', '--frozen-lockfile'], label: 'yarn install --frozen-lockfile' },
  { lockfile: 'bun.lockb', tool: 'bun', args: ['install'], label: 'bun install' },
  // Bun's text lockfile (Bun 1.2 and later), the same tool and command.
  { lockfile: 'bun.lock', tool: 'bun', args: ['install'], label: 'bun install' },
];
/** The install for a new worktree's own lockfile, at its top folder; null when it has none. */
export function detectSetup(folder: string): SetupCommand | null {
  return LOCKFILES.find((entry) => { try { return fs.lstatSync(path.join(folder, entry.lockfile)).isFile(); } catch { return false; } }) ?? null;
}
const SETUP_TIMEOUT_MS = 15 * 60_000;
/**
 * A path to copy from the main folder, as typed: relative, inside it, never Git's own folder (`.git`), never the whole
 * folder, no drive letter or stream name (`:`). Kept with forward slashes. Checked again on disk when it is copied.
 */
const parts = (value: string) => value.split(/[\\/]+/).filter(Boolean);
const relativePath = z.string().trim().min(1).max(260).refine((value) => !/[\0:]/.test(value) && !path.isAbsolute(value) && !path.win32.isAbsolute(value) && parts(value).length > 0
  && parts(value).every((part) => part !== '..' && part !== '.' && part.toLowerCase() !== '.git'), 'Give a file or folder inside the project, such as .env or config/local.json.').transform((value) => parts(value).join('/'));
/** The person's command: one line (cmd and sh would run only the first). */
const commandText = z.string().trim().min(1).max(SETUP_COMMAND_LIMIT).refine((value) => !/[\0\r\n]/.test(value), 'Give the command on one line.');
const folder = z.string().min(1).max(4096).refine((value) => path.isAbsolute(value) && !value.includes('\0'));
const projectSchema = z.object({ directory: folder, copy: z.array(relativePath).max(SETUP_COPY_LIMIT), command: commandText.nullable() }).strict();
const fileSchema = z.object({ projects: z.array(projectSchema).max(100) }).strict();
const SETUP_FILE = 'worktree-setup.json';
const request = z.discriminatedUnion('action', [z.object({ action: z.literal('worktree-setup'), id: z.uuid() }).strict(), z.object({ action: z.literal('worktree-setup-stop'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('worktree-project-setup'), directory: folder }).strict(), z.object({ action: z.literal('worktree-project-setup-save'), directory: folder, copy: z.array(relativePath).max(SETUP_COPY_LIMIT), command: commandText.nullable() }).strict()]);
/** A folder as one key: Windows paths are compared without case, as Windows does. */
const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
/** `target` is `root` or inside it (both real paths). */
const within = (root: string, target: string) => { const inside = path.relative(pathKey(root), pathKey(target)); return !inside.startsWith('..') && !path.isAbsolute(inside); };
/** The real path of the nearest folder above `target` (or itself) that exists. */
function nearestReal(target: string): string { for (let at = target; ; at = path.dirname(at)) { try { return fs.realpathSync(at); } catch { if (path.dirname(at) === at) throw new Error('No folder.'); } } }
/**
 * Copies one file or folder from the main folder into the worktree, at the same place; what went wrong, or null. Never
 * from outside the main folder or into somewhere outside the worktree (links on either side are followed and checked),
 * never a link itself, and never over something the worktree already has (named in `kept`). Asynchronous, a file at a
 * time, so a large folder (node_modules, a dataset) does not hold up the window; `halt` (Stop, the time limit) is asked
 * before each file, and says why it stopped. What a stopped or failed copy wrote is taken away: it was not there before.
 */
export async function copyFromMain(main: string, worktree: string, relative: string, kept: string[] = [], halt: () => string | null = () => null): Promise<string | null> {
  const from = path.resolve(main, relative); const to = path.resolve(worktree, relative);
  let real: string; try { real = fs.realpathSync(from); } catch { return `${relative} is not in the main folder (${main}).`; }
  const mainReal = fs.realpathSync(main); const treeReal = fs.realpathSync(worktree);
  if (fs.lstatSync(from).isSymbolicLink() || pathKey(real) === pathKey(mainReal) || !within(mainReal, real)) return `${relative} is a link or leads outside the main folder, so it was not copied.`;
  try { fs.lstatSync(to); kept.push(relative); return null; } catch { /* Not there yet: copied below. */ }
  if (!within(treeReal, nearestReal(path.dirname(to)))) return `${relative} would land outside the worktree, so it was not copied.`;
  let halted: string | null = null;
  try {
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    // Links inside a copied folder are left out, so nothing in the worktree points elsewhere.
    await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false, filter: async (source) => { halted = halt(); if (halted) throw new Error(halted); return !(await fs.promises.lstat(source)).isSymbolicLink(); } });
  } catch {
    await fs.promises.rm(to, { recursive: true, force: true }).catch(() => {});
    return halted ?? `${relative} could not be copied.`;
  }
  return null;
}
/** The person's command through the system's shell, as if typed in a terminal there: cmd on Windows, sh elsewhere. */
export function shellCommand(command: string, platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? { file: process.env.ComSpec || path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/s', '/c', `"${command}"`], verbatim: true } : { file: '/bin/sh', args: ['-c', command], verbatim: false };
}
type Job = { child: ChildProcess | null; stopped: boolean };
interface Deps {
  enabled(): boolean;
  /** The managed worktrees (WorktreeService.list): only their folders are set up. */
  worktrees(): ManagedWorktree[];
  /** This worktree is being removed (WorktreeService.removing): nothing is installed into a folder about to go. */
  removing?(id: string): boolean;
  /** Trace's storage folder, where each project's own setup is kept (worktree-setup.json); none: no project setups. */
  root?: string;
  /** Whether Trace knows this folder as a project (main.ts knownProject): only such a folder's setup is saved. */
  known?(directory: string): boolean;
  /** Asks the person, in a native dialog with the exact command, before a new or changed command is saved. */
  confirm?(setup: WorktreeProjectSetup): Promise<boolean>;
  /** Overridable for tests. */
  findTool?: typeof findTool;
  timeoutMs?: number;
}

/**
 * Setup for a new managed worktree, before its channel starts: a fresh checkout has no dependencies, so an
 * agent's first build or test there failed. Runs the install its lockfile names, as the person, without asking (the
 * owner's choice, as for automatic checks), with a time limit; Stop ends its whole process tree. Updates and backups
 * wait while it runs (`running`). The renderer names only the worktree; the folder and command come from here.
 * After the install comes the project's own setup, set once by the person (`worktree-project-setup-save`): files copied
 * from its main folder, then their command, run the same way. Saving a new command asks first, so the window alone cannot.
 */
export class WorktreeSetup {
  private jobs = new Map<string, Job>();
  constructor(private deps: Deps) {}
  get running() { return this.jobs.size > 0; }
  /** Whether this worktree is being set up now: it must not be removed meanwhile (WorktreeService). */
  settingUp(id: string) { return this.jobs.has(id); }
  async execute(input: unknown): Promise<WorktreeSetupResult | WorktreeProjectSetup | null> {
    const parsed = request.safeParse(input);
    // A setup the person typed says what to change; anything else is only refused.
    if (!parsed.success) throw new HubError('INVALID_WORKTREE_REQUEST', (input as { action?: unknown } | null)?.action === 'worktree-project-setup-save' ? parsed.error.issues.find((issue) => issue.code === 'custom')?.message ?? `Give at most ${SETUP_COPY_LIMIT} files or folders, and a command of at most ${SETUP_COMMAND_LIMIT} characters.` : 'Invalid worktree request.');
    const asked = parsed.data;
    if (asked.action === 'worktree-project-setup') return this.projectSetup(asked.directory);
    if (asked.action === 'worktree-project-setup-save') return this.saveProjectSetup(asked.directory, asked.copy, asked.command);
    const { action, id } = asked;
    if (action === 'worktree-setup-stop') { this.stop(id); return null; }
    const record = this.deps.worktrees().find((item) => item.id === id);
    if (!record || !fs.existsSync(record.directory)) throw new HubError('UNKNOWN_WORKTREE', 'This worktree is not managed by Trace, or its folder is gone.');
    if (this.jobs.has(id)) throw new HubError('WORKTREE_SETUP_BUSY', 'This worktree is already being set up.');
    if (this.deps.removing?.(id)) throw new HubError('WORKTREE_BUSY', 'This worktree is being removed, so its dependencies were not installed.');
    if (!this.deps.enabled()) return { state: 'skipped', command: null, summary: 'Setup for new worktrees is off in Settings, so dependencies were not installed.' };
    let own: WorktreeProjectSetup | null;
    try { own = this.ownSetup(record.repository); } catch { return { state: 'failed', command: null, project: true, summary: `${SETUP_FILE} in Trace's data folder could not be read, so this project's own setup did not run.` }; }
    const command = detectSetup(record.directory);
    if (!command && !own) return { state: 'skipped', command: null, summary: 'No package-lock.json, pnpm-lock.yaml, yarn.lock or bun lockfile here, so nothing was installed.' };
    const program = command ? (this.deps.findTool ?? findTool)(command.tool) : null;
    if (command && !program) return { state: 'failed', command: command.label, summary: `${command.lockfile} needs ${command.tool}, which is not installed on this computer, so dependencies were not installed.` };
    const job: Job = { child: null, stopped: false }; this.jobs.set(id, job);
    try {
      const installed = command && program ? await this.run(job, command.label, { file: program.file, args: [...program.args, ...command.args], env: program.env }, record.directory) : null;
      if (installed && (!own || installed.state === 'failed')) return installed;
      return await this.runOwn(job, own!, record.directory, installed);
    } finally { this.jobs.delete(id); }
  }
  /** The project's own setup, after the install (`installed`, null when there was none): it stops at the first step that fails. */
  private async runOwn(job: Job, own: WorktreeProjectSetup, folder: string, installed: WorktreeSetupResult | null): Promise<WorktreeSetupResult> {
    const ran = installed?.command ? [installed.command] : []; const before = installed ? `${installed.summary} ` : '';
    const failed = (summary: string, output?: string): WorktreeSetupResult => ({ state: 'failed', command: ran.join(', then '), project: true, summary: before + summary, ...(output ? { output } : {}) });
    const kept: string[] = [];
    if (own.copy.length) {
      ran.push(`copy ${own.copy.join(', ')}`);
      // Copying has the same time limit as each command, and Stop ends it between files.
      const timeout = this.deps.timeoutMs ?? SETUP_TIMEOUT_MS; const deadline = Date.now() + timeout;
      const halt = () => job.stopped ? 'Setup was stopped.' : Date.now() >= deadline ? `Copying took longer than ${timeout / 60_000} minutes and was stopped.` : null;
      for (const item of own.copy) {
        // The main folder gone or unreadable since the setup was saved: said like any other copy that failed.
        let problem: string | null; try { problem = await copyFromMain(own.directory, folder, item, kept, halt); } catch { problem = `${item} could not be copied from ${own.directory}.`; }
        if (problem) return failed(problem);
      }
      // Remembered with their contents, so automatic clean-up can tell them, unchanged, from work done in the worktree.
      try { await recordCopied(folder, own.directory, own.copy.filter((item) => !kept.includes(item)), () => halt() !== null); } catch { /* Then they keep the worktree, as before. */ }
    }
    if (own.command) {
      if (job.stopped) return failed('Setup was stopped.');
      ran.push(own.command);
      const shell = shellCommand(own.command); const result = await this.run(job, own.command, { file: shell.file, args: shell.args, env: hostEnvironment(), verbatim: shell.verbatim }, folder);
      if (result.state === 'failed') return failed(result.summary, result.output);
    }
    const left = !kept.length ? '' : kept.length === 1 ? ` ${kept[0]} was already in the worktree, so it was left as it was.` : ` ${kept.join(', ')} were already in the worktree, so they were left as they were.`;
    return { state: 'done', command: ran.join(', then '), project: true, summary: `${ran.join(', then ')} finished.${left}` };
  }
  private projects() { return this.deps.root ? load(this.deps.root, SETUP_FILE, fileSchema, { projects: [] }).projects : []; }
  /**
   * The project a folder belongs to: its Git top folder, or for a worktree Trace manages, the folder it was made from
   * (followed a few times, for a worktree made from another). Copies come from there.
   */
  private mainFolder(directory: string): string {
    let main = projectConfigRoot(fs.realpathSync(directory));
    for (let hops = 0; hops < 5; hops++) { const record = this.deps.worktrees().find((item) => pathKey(item.directory) === pathKey(main)); if (!record) break; main = projectConfigRoot(path.resolve(record.repository)); }
    return main;
  }
  /** The saved setup of the project a new worktree was made from; null when it has none, or its folder is gone. */
  private ownSetup(repository: string): WorktreeProjectSetup | null {
    const saved = this.projects(); if (!saved.length) return null;
    let main: string; try { main = this.mainFolder(repository); } catch { return null; }
    return saved.find((item) => pathKey(item.directory) === pathKey(main)) ?? null;
  }
  private projectSetup(directory: string): WorktreeProjectSetup {
    let main: string; try { main = this.mainFolder(directory); } catch { throw new HubError('PROJECT_PATH', 'This folder is not there any more.'); }
    return this.projects().find((item) => pathKey(item.directory) === pathKey(main)) ?? { directory: main, copy: [], command: null };
  }
  private async saveProjectSetup(directory: string, copy: string[], command: string | null): Promise<WorktreeProjectSetup> {
    if (!this.deps.root) throw new HubError('LOCAL_DATA', 'Trace cannot save a project setup here.');
    // The window names the folder: only one Trace lists as a project, so it cannot set a command to run for any other.
    let known = false; try { known = this.deps.known?.(directory) ?? false; } catch { /* Unknown. */ }
    if (!known) throw new HubError('PROJECT_UNKNOWN', 'Trace saves a setup only for the projects it lists. Open this folder as a project first.');
    const current = this.projectSetup(directory); const value: WorktreeProjectSetup = { directory: current.directory, copy: [...new Set(copy)], command };
    if (command && command !== current.command && !await this.deps.confirm?.(value)) throw new HubError('WORKTREE_SETUP_DECLINED', 'The setup was not saved.');
    // Read again after the question: another save may have come meanwhile.
    const others = this.projects().filter((item) => pathKey(item.directory) !== pathKey(value.directory));
    const empty = !value.copy.length && !value.command;
    if (!empty && others.length >= 100) throw new HubError('WORKTREE_SETUP_LIMIT', 'Up to 100 projects can have a setup. Clear one you no longer use first.');
    save(this.deps.root, SETUP_FILE, { projects: empty ? others : [...others, value] });
    return value;
  }
  private run(job: Job, label: string, program: { file: string; args: string[]; env: Record<string, string>; verbatim?: boolean }, folder: string): Promise<WorktreeSetupResult> {
    const timeout = this.deps.timeoutMs ?? SETUP_TIMEOUT_MS;
    return new Promise((resolve) => {
      // CI=true: no progress bars or prompts, as for automatic checks.
      const child = spawn(program.file, program.args, { cwd: folder, env: { ...program.env, CI: 'true' }, detached: process.platform !== 'win32', windowsHide: true, windowsVerbatimArguments: program.verbatim === true, stdio: ['ignore', 'pipe', 'pipe'] }); job.child = child;
      // Only the end is kept: an install's output can be long, and the end says why it failed.
      let output = ''; let timedOut = false;
      const append = (value: Buffer) => { output = (output + value.toString()).slice(-64_000); };
      child.stdout?.on('data', append); child.stderr?.on('data', append);
      const timer = setTimeout(() => { timedOut = true; stopTree(child.pid); }, timeout);
      const fail = (summary: string): WorktreeSetupResult => ({ state: 'failed', command: label, summary, output: failureText(output) });
      child.on('error', () => { clearTimeout(timer); resolve(fail(`${label} could not start.`)); });
      onChildEnd(child, (exitCode) => {
        clearTimeout(timer);
        if (job.stopped) resolve(fail(`${label} was stopped.`));
        else if (timedOut) resolve(fail(`${label} took longer than ${timeout / 60_000} minutes and was stopped.`));
        else if (exitCode !== 0) resolve(fail(`${label} failed${exitCode === null ? '' : ` (exit code ${exitCode})`}.`));
        else resolve({ state: 'done', command: label, summary: `${label} finished.` });
      });
    });
  }
  stop(id: string) { const job = this.jobs.get(id); if (!job) return; job.stopped = true; stopTree(job.child?.pid); }
  /** Every setup, when Trace quits. */
  stopAll() { for (const id of this.jobs.keys()) this.stop(id); }
}

