import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { CLIEngine } from '../../../shared/types';
import { BUILT_IN_ENGINES, ENGINE_TITLE } from '../../../shared/engine-use';
import { shortVersion, type AgentUpdateLine, type AgentUpdateStatus } from '../../../shared/agent-updates';
import { spawnChatProcess, type ChatProcess } from '../chat/chat-process';
import { load, save } from '../workbench/local-store';
import { npmCLI } from '../repository/project-checks';
import { nodeScriptCommand, probeDirectory, PROBE_ENVIRONMENT, type DiscoveredEngine, type Executable } from './discovery';
import { HubError } from './engine-adapter';
import { stopProcess } from './stop-process';

/** The first check, a few minutes after Trace starts (channels resumed at start are already running by then). */
export const FIRST_CHECK_MS = 3 * 60_000;
export const EVERY_MS = 6 * 60 * 60_000;
/** Sooner when an agent was left because it was running: its channels may well be done by then. */
export const RETRY_MS = 30 * 60_000;
/** The longest an update may take before it is stopped (a slow npm install takes a few minutes). */
export const UPDATE_LIMIT_MS = 10 * 60_000;
const FILE = 'cli-updates.json';
const NPM_PACKAGE: Partial<Record<CLIEngine, string>> = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' };

/**
 * How an agent's CLI was installed, which says how to update it. `self`: the CLI updates itself (Claude Code's native
 * install: `claude update`; agy: `agy update`). `skip`: Trace does not update it, and `reason` says why. Never guessed:
 * a CLI found anywhere Trace does not recognise is skipped.
 */
export type InstallKind = { kind: 'self' } | { kind: 'npm'; packageName: string; prefix: string } | { kind: 'brew'; brew: string; name: string; cask: boolean } | { kind: 'skip'; reason: string };
export interface InstallFacts { platform: NodeJS.Platform; home: string; localAppData: string | null; realpath: (file: string) => string; exists: (file: string) => boolean }
const defaultFacts = (): InstallFacts => ({ platform: process.platform, home: os.homedir(), localAppData: process.env.LOCALAPPDATA ?? null, realpath: (file) => { try { return fs.realpathSync(file); } catch { return file; } }, exists: (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } } });

export function installKind(engine: CLIEngine, executable: Executable, facts: InstallFacts): InstallKind {
  const windows = facts.platform === 'win32'; const sep = windows ? '\\' : '/'; const p = windows ? path.win32 : path.posix; const join = p.join;
  const key = (file: string) => { const normal = (windows ? file.replace(/\//g, '\\') : file).replace(/[\\/]+$/, ''); return windows ? normal.toLowerCase() : normal; };
  const inside = (file: string, folder: string) => key(file).startsWith(key(folder) + sep);
  // The program that really runs: an npm shim's JavaScript entry (run with node) rather than node itself.
  const entry = executable.prefixArgs.find((arg) => /\.(?:c|m)?js$/i.test(arg) && p.isAbsolute(arg)) ?? executable.file;
  const real = facts.realpath(entry);
  const packageName = NPM_PACKAGE[engine];
  // A global npm install: <prefix>\node_modules\<package> on Windows, <prefix>/lib/node_modules/<package> elsewhere.
  const managed = executable.extraEnv.CODEX_MANAGED_PACKAGE_ROOT;
  const npmRoot = managed ?? (packageName ? new RegExp(`^(.*[\\\\/]node_modules[\\\\/]${packageName.replace('/', '[\\\\/]')})(?=[\\\\/])`, windows ? 'i' : '').exec(real)?.[1] : undefined);
  if (npmRoot && packageName) {
    const modules = p.dirname(p.dirname(npmRoot)); const parent = p.dirname(modules);
    if (windows) return { kind: 'npm', packageName, prefix: parent };
    if (p.basename(parent) === 'lib') return { kind: 'npm', packageName, prefix: p.dirname(parent) };
    return { kind: 'skip', reason: 'installed by npm in a project folder' };
  }
  if (/[\\/]node_modules[\\/]/.test(real)) return { kind: 'skip', reason: 'installed by npm in a way Trace can’t update' };
  const brew = /^(.*)\/(Caskroom|Cellar)\/([^/]+)\//.exec(windows ? '' : real);
  if (brew) {
    const program = `${brew[1]}/bin/brew`;
    if (engine === 'codex' && facts.exists(program)) return { kind: 'brew', brew: program, name: brew[3], cask: brew[2] === 'Caskroom' };
    return { kind: 'skip', reason: 'installed by Homebrew' };
  }
  if (engine === 'claude') {
    // The native installer: ~/.local/bin/claude, which on a Mac links into ~/.local/share/claude/versions.
    const native = [join(facts.home, '.local', 'bin', windows ? 'claude.exe' : 'claude')];
    if (native.some((file) => key(file) === key(executable.file)) || inside(real, join(facts.home, '.local', 'share', 'claude'))) return { kind: 'self' };
    return { kind: 'skip', reason: 'Trace can’t tell how it was installed' };
  }
  if (engine === 'gemini') {
    // Google installs agy only with its own installer script: on Windows into %LOCALAPPDATA%\agy; elsewhere under your home folder.
    if (windows ? Boolean(facts.localAppData) && inside(real, join(facts.localAppData!, 'agy')) : inside(real, facts.home)) return { kind: 'self' };
    return { kind: 'skip', reason: 'Trace can’t tell how it was installed' };
  }
  return { kind: 'skip', reason: windows ? 'not installed by npm' : 'not installed by npm or Homebrew' };
}

/** Whether `latest` is newer than `installed`, comparing their numbers; null when either is not a version. */
export function newerVersion(latest: string | null, installed: string | null): boolean | null {
  const parts = (value: string | null) => /^(\d+)\.(\d+)\.(\d+)/.exec(value ?? '')?.slice(1).map(Number) ?? null;
  const a = parts(latest); const b = parts(installed); if (!a || !b) return null;
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

/** Why an update failed, in plain words, from its output (which is never kept or logged). */
export function failureReason(result: RunResult): string {
  if (!result.started) return 'it could not be started';
  if (result.timedOut) return 'it took longer than 10 minutes, so it was stopped';
  const text = result.output;
  if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|getaddrinfo|network|offline|could not resolve|unable to connect/i.test(text)) return 'there was no network connection';
  if (/EBUSY|resource busy|being used by another process|text file busy/i.test(text)) return 'one of its files was in use';
  if (/EPERM|EACCES|access is denied|permission denied|operation not permitted/i.test(text)) return 'Trace wasn’t allowed to change its files';
  return result.exitCode === null ? 'it stopped unexpectedly' : `it stopped with code ${result.exitCode}`;
}

export interface RunResult { started: boolean; exitCode: number | null; output: string; timedOut: boolean }
export type RunCommand = (file: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<RunResult>;
/**
 * Runs an update with no window: plain pipes and `windowsHide` (spawnChatProcess), stdin closed, the last 64 KiB of
 * output kept only to read a version or a reason, and the whole process tree stopped (stop-process.ts) at the time limit.
 */
export function runHidden(file: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }, spawn: (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChatProcess = spawnChatProcess, stop: typeof stopProcess = stopProcess): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChatProcess; try { child = spawn(file, args, { cwd: options.cwd, env: options.env }); } catch { resolve({ started: false, exitCode: null, output: '', timedOut: false }); return; }
    let output = ''; let timedOut = false; let exited!: () => void; const exit = new Promise<void>((done) => { exited = done; });
    const keep = (data: string) => { output = (output + data).slice(-64 * 1024); };
    child.onData(keep); child.onStderr(keep);
    const timer = setTimeout(() => { timedOut = true; void stop(child, exit).catch(() => {}); }, options.timeoutMs); timer.unref?.();
    child.onExit(({ exitCode }) => { clearTimeout(timer); exited(); resolve({ started: true, exitCode: timedOut ? null : exitCode, output, timedOut }); });
    child.end?.();
  });
}

export interface AgentUpdateHost {
  /** Automatic checks (the setting, on unless false). Update now runs whatever it says. */
  automatic(): boolean;
  /** The engine is used on this computer (Settings → Agents): one switched off is never run in the background. */
  engineOn(engine: CLIEngine): boolean;
  /** A channel or bot run of this engine runs or is starting. Read in the same turn the update is marked, so none starts in between. */
  busy(engine: CLIEngine): boolean;
  /** Engines of terminals the background runner kept from before Trace opened (they become channels only while Trace runs). */
  kept?(): Promise<string[]>;
  /** The engine as discovery finds it on PATH: never a path the window sent. */
  find(engine: CLIEngine): Promise<DiscoveredEngine>;
  environment(): Promise<Record<string, string>>;
  record?(event: string): void;
}
export interface AgentUpdateOptions { run?: RunCommand; npm?: () => string; facts?: InstallFacts; now?: () => Date; /** A test's Trace: nothing is ever checked or updated. */ disabled?: boolean }

/** The window's two requests: read the lines, and Update now. Neither takes anything else, so no program or path can be named. */
export const agentUpdatesRequestSchema = z.discriminatedUnion('action', [z.object({ action: z.literal('cli-updates') }).strict(), z.object({ action: z.literal('cli-updates-run') }).strict()]);
const lineSchema = z.object({ engine: z.enum(['claude', 'codex', 'gemini']), state: z.enum(['never', 'checking', 'updated', 'current', 'failed', 'skipped', 'waiting', 'missing', 'off']), version: z.string().max(80).nullable(), at: z.string().max(40).nullable(), to: z.string().max(80).optional(), reason: z.string().max(200).optional() }).strip();
const fileSchema = z.object({ agents: z.array(lineSchema).max(3) }).strip();

/**
 * Keeps Claude Code, Codex and Gemini CLI up to date (Settings → Agents): a check a few minutes after start and then every
 * 6 hours, one engine at a time, each only while none of its channels or bot runs is running. While an engine updates, a
 * new channel or bot run of it is refused (refuse) rather than kept waiting. Its lines are kept in cli-updates.json.
 */
export class AgentUpdates {
  private lines = new Map<CLIEngine, AgentUpdateLine>(); private updating = new Set<CLIEngine>();
  private checking: Promise<void> | null = null; private timer: ReturnType<typeof setTimeout> | null = null; private waited = false;
  private run: RunCommand; private npm: () => string; private facts: InstallFacts; private now: () => Date;
  constructor(private root: string, private host: AgentUpdateHost, private options: AgentUpdateOptions = {}) {
    this.run = options.run ?? runHidden; this.npm = options.npm ?? npmCLI; this.facts = options.facts ?? defaultFacts(); this.now = options.now ?? (() => new Date());
    let saved: AgentUpdateLine[] = []; try { saved = load(root, FILE, fileSchema, { agents: [] }).agents; } catch { /* Unreadable: checked again. */ }
    for (const line of saved) if (line.state !== 'checking') this.lines.set(line.engine, line);
  }
  /** An update runs now: Trace's own update and backups wait for it (AGENTS.md rule 9). */
  get running() { return this.updating.size > 0; }
  start() { if (!this.options.disabled && !this.timer) this.schedule(FIRST_CHECK_MS); }
  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  private schedule(milliseconds: number) {
    this.timer = setTimeout(() => { void (this.host.automatic() ? this.check() : Promise.resolve()).finally(() => { if (this.timer) this.schedule(this.waited ? RETRY_MS : EVERY_MS); }); }, milliseconds); this.timer.unref?.();
  }
  /** Refuses a channel or bot run of an engine that is updating now. */
  refuse(engine: string) { if (this.updating.has(engine as CLIEngine)) throw new HubError('ENGINE_UPDATING', `${ENGINE_TITLE[engine as CLIEngine]} is updating. Start it again in a minute.`); }
  status(): AgentUpdateStatus {
    let automatic = true; try { automatic = this.host.automatic(); } catch { /* Shown as on, the default. */ }
    return { automatic, checking: Boolean(this.checking), test: Boolean(this.options.disabled), agents: BUILT_IN_ENGINES.map((engine) => this.lines.get(engine) ?? { engine, state: 'never', version: null, at: null }) };
  }
  execute(payload: unknown): AgentUpdateStatus {
    const request = agentUpdatesRequestSchema.parse(payload);
    if (request.action === 'cli-updates-run') { if (this.options.disabled) throw new HubError('CLI_UPDATES_TEST', 'Trace is running a test, so it updates no agents.'); void this.check(); }
    return this.status();
  }
  /** Checks every engine once; a check already running is shared. */
  check(): Promise<void> {
    if (this.options.disabled) return Promise.resolve();
    this.checking ??= this.checkAll().finally(() => { this.checking = null; });
    return this.checking;
  }
  private async checkAll() {
    this.waited = false;
    for (const engine of BUILT_IN_ENGINES) {
      try { await this.checkOne(engine); }
      catch { this.set(engine, { state: 'failed', reason: 'something went wrong while checking' }); }
    }
  }
  private set(engine: CLIEngine, change: Partial<AgentUpdateLine>) {
    const before = this.lines.get(engine); const line: AgentUpdateLine = { engine, version: before?.version ?? null, at: this.now().toISOString(), state: 'never', ...change };
    // What an earlier check updated to stays with its version; a reason only with its failure or skip.
    if (line.state !== 'updated') delete line.to; if (line.state !== 'failed' && line.state !== 'skipped') delete line.reason;
    this.lines.set(engine, line); if (line.state === 'waiting') this.waited = true;
    if (line.state === 'checking') return;
    try { save(this.root, FILE, { agents: [...this.lines.values()].filter((item) => item.state !== 'checking') }); } catch { /* Shown until Trace quits. */ }
    if (line.state === 'updated' || line.state === 'failed') this.host.record?.(`agent-update-${line.state}`);
  }
  private async checkOne(engine: CLIEngine) {
    if (!this.host.engineOn(engine)) return this.set(engine, { state: 'off' });
    const before = this.lines.get(engine); this.lines.set(engine, { engine, state: 'checking', version: before?.version ?? null, at: before?.at ?? null });
    const found = await this.host.find(engine); const version = shortVersion(found.info.version);
    // Found, but its version or help check failed or timed out (discovery.ts gives no executable then either): it is installed.
    // Its npm launcher is on PATH but the package behind it could not be read (discovery throws before it has a path to give).
    if (!found.executable && found.code === 'UNSUPPORTED_WINDOWS_SHIM') return this.set(engine, { state: 'failed', reason: 'its npm launcher could not be read' });
    if (!found.executable && found.info.executable) return this.set(engine, { state: 'failed', reason: 'it did not answer a version check' });
    if (!found.executable) return this.set(engine, { state: 'missing', version: null });
    const kind = installKind(engine, found.executable, this.facts);
    if (kind.kind === 'skip') return this.set(engine, { state: 'skipped', version, reason: kind.reason });
    const env = await this.host.environment();
    // npm says the latest version cheaply; the others' own update commands check for themselves.
    if (kind.kind === 'npm') {
      const npm = this.npmCommand(env, ['view', kind.packageName, 'version']);
      const result = npm ? await this.run(npm.file, npm.args, { cwd: probeDirectory(), env: npm.env, timeoutMs: 60_000 }) : null;
      if (!npm || !result || result.exitCode !== 0) return this.set(engine, { state: 'failed', version, reason: !npm ? 'npm was not found' : result!.timedOut ? 'the version check took longer than a minute' : failureReason(result!) });
      const latest = [...result.output.matchAll(/^\s*(\d+\.\d+\.\d+\S*)\s*$/gm)].at(-1)?.[1] ?? null;
      if (newerVersion(latest, version) === false) return this.set(engine, { state: 'current', version });
    }
    let kept: string[]; try { kept = await this.host.kept?.() ?? []; } catch { kept = [engine]; }
    if (kept.includes(engine) || this.host.busy(engine)) return this.set(engine, { state: 'waiting', version });
    const command = this.updateCommand(engine, kind, found.executable, env);
    if (!command) return this.set(engine, { state: 'failed', version, reason: 'npm was not found' });
    this.updating.add(engine);
    try {
      // A start that read the engine as free just before it was marked has reserved its run by the next turn of the event loop.
      await new Promise((resolve) => setImmediate(resolve));
      if (this.host.busy(engine)) return this.set(engine, { state: 'waiting', version });
      const result = await this.run(command.file, command.args, { cwd: probeDirectory(), env: command.env, timeoutMs: UPDATE_LIMIT_MS });
      if (!result.started || result.timedOut || result.exitCode !== 0) return this.set(engine, { state: 'failed', version, reason: failureReason(result) });
    } finally { this.updating.delete(engine); }
    const after = shortVersion((await this.host.find(engine)).info.version) ?? version;
    return after && version && after !== version ? this.set(engine, { state: 'updated', version: after, to: after }) : this.set(engine, { state: 'current', version: after });
  }
  private npmCommand(env: Record<string, string>, args: string[]) {
    let entry: string; try { entry = this.npm(); } catch { return null; }
    const command = nodeScriptCommand(entry, env, this.facts.platform);
    return { file: command.file, args: [...command.args, ...args], env: { ...command.env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' } };
  }
  private updateCommand(engine: CLIEngine, kind: Exclude<InstallKind, { kind: 'skip' }>, executable: Executable, env: Record<string, string>): { file: string; args: string[]; env: Record<string, string> } | null {
    // The prefix it was installed in, so npm updates that copy and never adds a second one elsewhere.
    if (kind.kind === 'npm') return this.npmCommand(env, ['install', '--global', '--prefix', kind.prefix, `${kind.packageName}@latest`]);
    if (kind.kind === 'brew') return { file: kind.brew, args: ['upgrade', ...(kind.cask ? ['--cask'] : []), kind.name], env: { ...env, HOMEBREW_NO_ENV_HINTS: '1' } };
    // agy's own background updater stays off (PROBE_ENVIRONMENT): its detached child opens a console window on Windows.
    return { file: executable.file, args: [...executable.prefixArgs, 'update'], env: { ...env, ...executable.extraEnv, ...(engine === 'gemini' ? PROBE_ENVIRONMENT : {}) } };
  }
}
