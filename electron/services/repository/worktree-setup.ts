import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { z } from 'zod';
import type { ManagedWorktree, WorktreeSetupResult } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { failureText } from '../workbench/auto-checks';
import { findTool } from '../workbench/verification';
import { onChildEnd, stopTree } from './process-tree';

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
const request = z.discriminatedUnion('action', [z.object({ action: z.literal('worktree-setup'), id: z.uuid() }).strict(), z.object({ action: z.literal('worktree-setup-stop'), id: z.uuid() }).strict()]);
interface Deps {
  enabled(): boolean;
  /** The managed worktrees (WorktreeService.list): only their folders are set up. */
  worktrees(): ManagedWorktree[];
  /** This worktree is being removed (WorktreeService.removing): nothing is installed into a folder about to go. */
  removing?(id: string): boolean;
  /** Overridable for tests. */
  findTool?: typeof findTool;
  timeoutMs?: number;
}

/**
 * Setup for a new managed worktree, before its channel starts: a fresh checkout has no dependencies, so an
 * agent's first build or test there failed. Runs the install its lockfile names, as the person, without asking (the
 * owner's choice, as for automatic checks), with a time limit; Stop ends its whole process tree. Updates and backups
 * wait while it runs (`running`). The renderer names only the worktree; the folder and command come from here.
 */
export class WorktreeSetup {
  private jobs = new Map<string, { child: ChildProcess | null; stopped: boolean }>();
  constructor(private deps: Deps) {}
  get running() { return this.jobs.size > 0; }
  /** Whether this worktree is being set up now: it must not be removed meanwhile (WorktreeService). */
  settingUp(id: string) { return this.jobs.has(id); }
  async execute(input: unknown): Promise<WorktreeSetupResult | null> {
    const parsed = request.safeParse(input); if (!parsed.success) throw new HubError('INVALID_WORKTREE_REQUEST', 'Invalid worktree request.');
    const { action, id } = parsed.data;
    if (action === 'worktree-setup-stop') { this.stop(id); return null; }
    const record = this.deps.worktrees().find((item) => item.id === id);
    if (!record || !fs.existsSync(record.directory)) throw new HubError('UNKNOWN_WORKTREE', 'This worktree is not managed by Trace, or its folder is gone.');
    if (this.jobs.has(id)) throw new HubError('WORKTREE_SETUP_BUSY', 'This worktree is already being set up.');
    if (this.deps.removing?.(id)) throw new HubError('WORKTREE_BUSY', 'This worktree is being removed, so its dependencies were not installed.');
    if (!this.deps.enabled()) return { state: 'skipped', command: null, summary: 'Setup for new worktrees is off in Settings, so dependencies were not installed.' };
    const command = detectSetup(record.directory);
    if (!command) return { state: 'skipped', command: null, summary: 'No package-lock.json, pnpm-lock.yaml, yarn.lock or bun lockfile here, so nothing was installed.' };
    const program = (this.deps.findTool ?? findTool)(command.tool);
    if (!program) return { state: 'failed', command: command.label, summary: `${command.lockfile} needs ${command.tool}, which is not installed on this computer, so dependencies were not installed.` };
    const job = { child: null as ChildProcess | null, stopped: false }; this.jobs.set(id, job);
    try { return await this.run(job, command, program, record.directory); } finally { this.jobs.delete(id); }
  }
  private run(job: { child: ChildProcess | null; stopped: boolean }, command: SetupCommand, program: { file: string; args: string[]; env: Record<string, string> }, folder: string): Promise<WorktreeSetupResult> {
    const timeout = this.deps.timeoutMs ?? SETUP_TIMEOUT_MS;
    return new Promise((resolve) => {
      // CI=true: no progress bars or prompts, as for automatic checks.
      const child = spawn(program.file, [...program.args, ...command.args], { cwd: folder, env: { ...program.env, CI: 'true' }, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); job.child = child;
      // Only the end is kept: an install's output can be long, and the end says why it failed.
      let output = ''; let timedOut = false;
      const append = (value: Buffer) => { output = (output + value.toString()).slice(-64_000); };
      child.stdout?.on('data', append); child.stderr?.on('data', append);
      const timer = setTimeout(() => { timedOut = true; stopTree(child.pid); }, timeout);
      const fail = (summary: string): WorktreeSetupResult => ({ state: 'failed', command: command.label, summary, output: failureText(output) });
      child.on('error', () => { clearTimeout(timer); resolve(fail(`${command.label} could not start.`)); });
      onChildEnd(child, (exitCode) => {
        clearTimeout(timer);
        if (job.stopped) resolve(fail(`${command.label} was stopped.`));
        else if (timedOut) resolve(fail(`${command.label} took longer than ${timeout / 60_000} minutes and was stopped.`));
        else if (exitCode !== 0) resolve(fail(`${command.label} failed${exitCode === null ? '' : ` (exit code ${exitCode})`}.`));
        else resolve({ state: 'done', command: command.label, summary: `${command.label} finished.` });
      });
    });
  }
  stop(id: string) { const job = this.jobs.get(id); if (!job) return; job.stopped = true; stopTree(job.child?.pid); }
  /** Every setup, when Trace quits. */
  stopAll() { for (const id of this.jobs.keys()) this.stop(id); }
}

