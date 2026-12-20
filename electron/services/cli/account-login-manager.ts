import { PROFILE_PROVIDERS } from '../../../shared/accounts';
import { stopProcess, type StopDependencies } from './stop-process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { z } from 'zod';
import type { IPty, IPtyForkOptions } from 'node-pty';
import type { AccountEvent, AccountLogin, AccountResponse } from '../../../shared/accounts';
import type { CLIEngine } from '../../../shared/types';
import { LOGIN_ARGUMENTS, INSTALL_GUIDES, inspectAccount } from './account-connections';
import { freshHostEnvironment, type Executable } from './discovery';
import type { ClaudeProfiles } from './claude-profiles';
import { HubError } from './engine-adapter';
import { nodePty } from './native-pty';
import { ALL_ENGINES_ON, BUILT_IN_ENGINES, type EngineUse } from '../../../shared/engine-use';
const provider = z.enum(['claude', 'codex', 'gemini', 'github', 'hermes']); const cols = z.number().int().min(2).max(500); const rows = z.number().int().min(1).max(300);
const schema = z.discriminatedUnion('action', [z.object({ action: z.literal('status'), profileId: z.uuid().optional() }).strict(), z.object({ action: z.literal('profile-list') }).strict(), z.object({ action: z.literal('labels') }).strict(), z.object({ action: z.literal('profile-create'), provider: z.enum(PROFILE_PROVIDERS).optional(), name: z.string().trim().min(1).max(60) }).strict(), z.object({ action: z.literal('profile-rename'), profileId: z.uuid(), name: z.string().trim().min(1).max(60) }).strict(), z.object({ action: z.literal('login'), provider, profileId: z.uuid().optional(), cols, rows }).strict(), z.object({ action: z.literal('stop'), runId: z.uuid().optional() }).strict(), z.object({ action: z.literal('write'), runId: z.uuid(), data: z.string().max(16384) }).strict(), z.object({ action: z.literal('resize'), runId: z.uuid(), cols, rows }).strict(), z.object({ action: z.literal('install-guide'), provider }).strict()]);
interface Run { owner: number; login: AccountLogin; pty: IPty; exited: Promise<void>; resolve: () => void; finished: boolean }
export class AccountLoginManager {
  private run: Run | null = null;
  private pending: { owner: number; cancelled: boolean; profileId?: string } | null = null;
  private closing = false;
  get activeProfileId() { return this.run?.login.profileId ?? this.pending?.profileId; }
  get active() { return Boolean(this.run || this.pending); }
  constructor(private emit: (owner: number, event: AccountEvent) => void, private dependencies: { onEventError?: () => void; /** The built-in engines used on this computer (Settings → Agents). */ engines?: () => EngineUse; /** Throws while this engine's CLI is being updated (AgentUpdates.refuse): a sign-in would run the program being replaced. */ refuseUpdating?: (engine: CLIEngine) => void; /** The program of the Hermes Agent custom agent as the person confirmed it, or null when it is not added and turned on here (as plan limits run it). */ hermes?: (env: Record<string, string>) => Promise<Executable | null>; profiles?: ClaudeProfiles; profileInUse?: (id: string) => boolean; stopDependencies?: StopDependencies; inspect?: typeof inspectAccount; spawn?: (file: string, args: string[], options: IPtyForkOptions) => IPty; openGuide: (url: string) => Promise<void> }) {}
  /** Hermes' confirmed program, or null (not added, turned off, or its program cannot be found). */
  private async hermesProgram(env?: Record<string, string>): Promise<Executable | null> { try { return await this.dependencies.hermes?.(env ?? await freshHostEnvironment()) ?? null; } catch { return null; } }
  private send(owner: number, event: AccountEvent) { try { this.emit(owner, event); } catch { try { this.dependencies.onEventError?.(); } catch { /* Keep login cleanup reliable. */ } } }
  async execute(owner: number, input: unknown): Promise<AccountResponse> {
    const parsed = schema.safeParse(input); if (!parsed.success) throw new HubError('INVALID_ACCOUNT_REQUEST', 'Invalid account request.'); const request = parsed.data;
    const inspect = this.dependencies.inspect ?? inspectAccount;
    /** A fresh registry PATH, so a CLI installed a moment ago is found by the first Refresh. */
    const profileEnvironment = async (id?: string) => {
      if (id && !this.dependencies.profiles) throw new HubError('PROFILE_STORAGE', 'Account profile storage is unavailable.');
      const base = await freshHostEnvironment(); return (id ? this.dependencies.profiles!.owner(id) : this.dependencies.profiles)?.environment(base, id) ?? base;
    };
    if (request.action === 'profile-list' || request.action === 'labels' || request.action === 'profile-create' || request.action === 'profile-rename') {
      const profiles = this.dependencies.profiles;
      if (!profiles) throw new HubError('PROFILE_STORAGE', 'Account profile storage is unavailable.');
      if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
      if (request.action === 'profile-list') return profiles.all();
      if (request.action === 'labels') return profiles.labels();
      if (request.action === 'profile-create') return profiles.forProvider(request.provider ?? 'claude').create(request.name);
      return profiles.owner(request.profileId).rename(request.profileId, request.name);
    }
    // An engine switched off in Settings → Agents is not run or listed. Hermes is run only once its agent was added and
    // turned on here (the person confirmed its program), and listed only where it is installed.
    if (request.action === 'status') {
      let use = ALL_ENGINES_ON; try { use = this.dependencies.engines?.() ?? use; } catch { /* Unreadable preferences: every engine. */ }
      const hermes = await this.hermesProgram();
      const selected = request.profileId ? this.dependencies.profiles?.owner(request.profileId).provider : undefined;
      const providers = [...BUILT_IN_ENGINES.filter((engine) => use[engine]), 'github' as const, ...(hermes ? ['hermes' as const] : [])];
      return (await Promise.all(providers.map(async (provider) => {
        const result = await inspect(provider, await profileEnvironment(provider === selected ? request.profileId : undefined), provider === 'hermes' ? hermes ?? undefined : undefined);
        return { ...result.connection, ...(provider === selected && request.profileId ? { profileId: request.profileId } : {}) };
      }))).filter((connection) => connection.provider !== 'hermes' || connection.installed);
    }

    if (request.action === 'install-guide') { const guide = INSTALL_GUIDES[request.provider]; if (!guide) throw new HubError('NO_INSTALL_GUIDE', 'Trace has no installation page for this CLI. Install it from its maker, then refresh.'); await this.dependencies.openGuide(guide); return null; }
    if (request.action === 'stop') { await this.stopOwner(owner, request.runId); return null; }
    if (request.action === 'write' || request.action === 'resize') {
      const run = this.run;
      if (!run || run.owner !== owner || run.login.runId !== request.runId) throw new HubError('STALE_LOGIN', 'The login terminal has ended or belongs to another window.');
      if (request.action === 'write') run.pty.write(request.data); else run.pty.resize(request.cols, request.rows);
      return null;
    }
    if (request.profileId && request.provider !== this.dependencies.profiles?.owner(request.profileId).provider) throw new HubError('INVALID_ACCOUNT_REQUEST', 'Choose a profile for this provider.');
    if (request.profileId && this.dependencies.profileInUse?.(request.profileId)) throw new HubError('PROFILE_BUSY', 'Stop the channels using this account profile before reconnecting it. Other profiles can keep running.');
    if (this.closing) throw new HubError('HOST_CLOSING', 'The application is shutting down.');
    if (this.active) throw new HubError('LOGIN_BUSY', 'Finish or cancel the current login before connecting another account.');
    // Only the engines Trace updates: GitHub's and Hermes' programs are never replaced by it.
    const updated = BUILT_IN_ENGINES.find((engine) => engine === request.provider); if (updated) this.dependencies.refuseUpdating?.(updated);
    const reservation = { owner, cancelled: false, profileId: request.profileId }; this.pending = reservation;
    try {
      const env = await profileEnvironment(request.profileId);
      const hermes = request.provider === 'hermes' && this.dependencies.hermes ? await this.hermesProgram(env) : undefined;
      if (hermes === null) throw new HubError('LOGIN_UNAVAILABLE', 'Add Hermes Agent and turn it on in Settings → Agents first.');
      const discovered = await inspect(request.provider, env, hermes);
      if (!discovered.executable || !discovered.connection.canLogin) throw new HubError('LOGIN_UNAVAILABLE', discovered.connection.message);
      if (reservation.cancelled || this.closing) throw new HubError('LOGIN_CANCELLED', 'Login was cancelled.');
      const login: AccountLogin = { runId: randomUUID(), provider: request.provider, ...(request.profileId ? { profileId: request.profileId } : {}) };
      const spawn = this.dependencies.spawn ?? ((file, args, options) => nodePty().spawn(file, args, options));
      const registry = request.profileId ? this.dependencies.profiles!.owner(request.profileId) : this.dependencies.profiles;
      const launch = { ...env, ...discovered.executable.extraEnv };
      const pty = spawn(discovered.executable.file, [...discovered.executable.prefixArgs, ...(request.provider === 'gemini' && request.profileId ? ['login'] : LOGIN_ARGUMENTS[request.provider])], { cwd: homedir(), cols: request.cols, rows: request.rows, env: { ...(registry?.environment(launch, request.profileId) ?? launch), TERM: 'xterm-256color', COLORTERM: 'truecolor' } });
      let resolve!: () => void; const exited = new Promise<void>((done) => { resolve = done; }); const run: Run = { owner, login, pty, exited, resolve, finished: false }; this.run = run;
      pty.onData((data) => { if (run.finished) return; for (let offset = 0; offset < data.length; offset += 16384) this.send(owner, { type: 'data', ...login, data: data.slice(offset, offset + 16384) }); });
      pty.onExit(({ exitCode }) => this.finish(run, exitCode));
      this.send(owner, { type: 'started', ...login }); return login;
    } finally { if (this.pending === reservation) this.pending = null; }
  }
  async stopOwner(owner: number, id?: string) {
    if (this.pending?.owner === owner && !id) this.pending.cancelled = true;
    const run = this.run; if (!run) return;
    if (run.owner !== owner || (id && run.login.runId !== id)) throw new HubError('STALE_LOGIN', 'This login terminal belongs to another window or has ended.');
    if (await stopProcess(run.pty, run.exited, this.dependencies.stopDependencies)) this.finish(run, 130);
  }
  private finish(run: Run, exitCode: number) { if (run.finished) return; run.finished = true; if (this.run === run) this.run = null; this.send(run.owner, { type: 'exit', ...run.login, exitCode }); run.resolve(); }

  /** The sign-in process still running (for one window, or any), so closing and quitting can say it was left behind. */
  processIds(owner?: number): number[] { const run = this.run; return run && !run.finished && (owner === undefined || run.owner === owner) ? [run.pty.pid] : []; }
  /** Undoes close() when the person cancels quitting, so logins work again. */
  reopen() { this.closing = false; }
  async close() { this.closing = true; if (this.pending) this.pending.cancelled = true; if (this.run) await this.stopOwner(this.run.owner); }
}
