import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import { codexWindows, hermesNoEndpoint, hermesReadings, keptHermes, keptReading, keptUntil, parseClaudeUsage, parseGeminiUsage, parseHermesUsage, parseNousBilling, type HermesLast, type NousReading, type PlanLimits } from '../../../shared/plan-limits';
import { openGateway, type HermesGatewayDependencies } from '../chat/hermes-gateway';
import type { ClaudeAccountProfile } from '../../../shared/accounts';
import type { CLIEngine } from '../../../shared/types';
import { findExecutable, GEMINI_USAGE_ARGS, GEMINI_USAGE_COMMAND, closeInput, freshHostEnvironment, probeCLI, probeDirectory, type Executable } from '../cli/discovery';
import { ALL_ENGINES_ON, type EngineUse } from '../../../shared/engine-use';
import { atLeast } from '../cli/attention';

const text = (value: unknown) => typeof value === 'string' ? value : '';

/**
 * `/usage` needs no tools. Without `--strict-mcp-config` every check started the person's MCP servers, plugin ones
 * included (npx, uvx), and on Windows a uvx Python server opened a visible console every few minutes (2026-11-12).
 */
export const CLAUDE_USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config'];

/** Claude Code's own `/usage`, run without a model request, without saving a session and without MCP servers. */
export function readClaudeLimits(executable: Executable, env: Record<string, string>, account: string): Promise<PlanLimits> {
  const checkedAt = new Date().toISOString();
  return new Promise((resolve) => {
    const child = execFile(executable.file, [...executable.prefixArgs, ...CLAUDE_USAGE_ARGS], { cwd: os.tmpdir(), env: { ...env, ...executable.extraEnv }, timeout: 45000, maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout) => {
      let result = ''; try { result = text(JSON.parse(stdout).result); } catch { /* Below. */ }
      const windows = parseClaudeUsage(result); const billedByApi = !error && /api key|api usage|pay-as-you-go/i.test(result);
      // API billing is a fact about the account; anything else without windows is a check that failed.
      resolve({ engine: 'claude', account, windows, plan: /subscription/i.test(result) ? 'Subscription' : null, checkedAt, error: windows.length ? null : error ? 'Claude Code did not answer /usage.' : billedByApi ? 'This account is billed by API usage, which has no session or weekly limit.' : 'Claude Code did not report usage limits.', failed: !windows.length && !billedByApi });
    });
    // `claude -p` waits 3 seconds for input otherwise.
    closeInput(child);
  });
}

/**
 * Gemini CLI's `/usage`, which agy answers itself from 1.1.11 (no model turn, no conversation). An older agy would send
 * "/usage" to the model as a prompt, every five minutes, so its version is read first and an older one is left alone.
 */
export async function readGeminiLimits(executable: Executable, env: Record<string, string>, probe: typeof probeCLI = probeCLI): Promise<PlanLimits | null> {
  const checkedAt = new Date().toISOString();
  const version = await probe(executable, ['--version'], env);
  // Not answering for its version is a failed check (a busy computer), not an old agy.
  if (version.exitCode !== 0) return { engine: 'gemini', account: 'Default', windows: [], plan: null, checkedAt, error: version.timedOut ? 'Gemini did not answer in time.' : 'Gemini could not be started.', failed: true };
  if (!atLeast(version.stdout, ...GEMINI_USAGE_COMMAND) || (env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === 'true' && !atLeast(version.stdout, 1, 6, 1))) return null;
  const result = await probe(executable, GEMINI_USAGE_ARGS, env);
  const windows = result.exitCode === 0 ? parseGeminiUsage(result.stdout) : null;
  return { engine: 'gemini', account: 'Default', windows: windows ?? [], plan: null, checkedAt, error: windows?.length ? null : result.timedOut ? 'Gemini did not answer /usage in time.' : windows ? 'Gemini reported no usage limits.' : 'Gemini did not report usage limits. Check that it is signed in.', ...(windows ? {} : { failed: true }) };
}

/**
 * Hermes Agent's `hermes usage --json` (docs/hermes.md): the limits of the provider its model runs through, fetched from
 * that provider's own usage endpoint, no model request and no session. Hermes 0.23.6 has one for Codex, Anthropic (OAuth)
 * and OpenRouter (credits); Nous Portal, AWS Bedrock and `auto` have none, which it says on stderr with exit code 1, and
 * that is a fact about the account, not a failed check. Nous Portal's plan is read from Hermes' gateway (readNousLimits).
 */
export function readHermesLimits(executable: Executable, env: Record<string, string>): Promise<PlanLimits> {
  const checkedAt = new Date().toISOString();
  return new Promise((resolve) => {
    const child = execFile(executable.file, [...executable.prefixArgs, 'usage', '--json'], { cwd: probeDirectory(), env: { ...env, ...executable.extraEnv }, timeout: 45000, maxBuffer: 256 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const read = parseHermesUsage(stdout);
      if (read?.windows.length) return resolve({ engine: 'hermes', account: 'Default', windows: read.windows, plan: read.plan ?? (read.provider ? read.provider : null), checkedAt, error: null });
      // stderr is only matched, never shown: it may hold a traceback with paths, and this text goes to the window and the phone.
      const said = String(stderr); const none = /no usage endpoint/i.test(said); const provider = /provider '([a-z][a-z0-9_-]{0,39})'/i.exec(said)?.[1];
      resolve({ engine: 'hermes', account: 'Default', windows: [], plan: null, checkedAt, error: read ? read.reason ?? 'Hermes reported no usage limits for its provider.' : none ? hermesNoEndpoint(provider ?? null) : error?.killed ? 'Hermes did not answer hermes usage in time.' : 'Hermes did not report usage limits.', failed: !read && !none });
    });
    closeInput(child);
  });
}

/**
 * Nous Portal's plan and credit through Hermes' gateway (docs/hermes.md, Nous Portal): `billing.state` (no session needed;
 * `usage.bars` when that is refused) and, for the newest Hermes chat open here (`session`), `session.account_usage`, the
 * same account in numbers. No model request. Hermes' programmatic-integration.md (0.23.6) lists both as answered for an
 * attach ticket (it carries the full interactive grant); checked live 2026-12-07. Trace never starts a gateway for this:
 * with none running (no Hermes open), or none answering in time, `'unreached'` (keptHermes keeps the last reading then);
 * null when it answered with nothing to show (not signed in to Nous).
 */
export async function readNousLimits(executable: Executable, env: Record<string, string>, session: string | null, dependencies: HermesGatewayDependencies = {}): Promise<NousReading | null | 'unreached'> {
  let connection: { close(): void } | null = null; let timer: ReturnType<typeof setTimeout> | undefined; let over = false;
  const work = async () => {
    const opened = await openGateway(executable, env, dependencies); if (!opened || opened === 'absent') return 'unreached' as const;
    // Opened after the time ran out: nobody reads it, and the finally below has already run, so it is closed here.
    if (over) { opened.connection.close(); return 'unreached' as const; }
    connection = opened.connection;
    const billing = await opened.connection.rpc('billing.state', {}).catch(() => null);
    // An older gateway without `billing.state`: the credit bars alone (`usage.bars`, which says whether Nous is signed in by `available`).
    const bars = billing && billing.ok !== false ? null : await opened.connection.rpc('usage.bars', {}).catch(() => null);
    // Neither answered: the gateway was reached but could not be read, which is not an answer that Nous is signed out.
    if (!bars && !(billing && billing.ok !== false)) return 'unreached' as const;
    const state = bars ? { logged_in: bars.available === true, usage: bars } : billing;
    const account = session ? await opened.connection.rpc('session.account_usage', { session_id: session }).catch(() => null) : null;
    return parseNousBilling(state, account ?? undefined);
  };
  try { return await Promise.race([work().catch(() => 'unreached' as const), new Promise<'unreached'>((resolve) => { timer = setTimeout(() => resolve('unreached'), dependencies.timeoutMs ?? 30_000); })]); }
  finally { over = true; clearTimeout(timer); (connection as { close(): void } | null)?.close(); }
}

/** Codex's app server: `account/rateLimits/read` after the initialize handshake; no model request. */
export function readCodexLimits(executable: Executable, env: Record<string, string>): Promise<PlanLimits> {
  const checkedAt = new Date().toISOString();
  return new Promise((resolve) => {
    const child = spawn(executable.file, [...executable.prefixArgs, 'app-server'], { cwd: os.tmpdir(), env: { ...env, ...executable.extraEnv }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buffer = ''; let settled = false;
    const finish = (limits: Omit<PlanLimits, 'engine' | 'account' | 'checkedAt'>) => { if (settled) return; settled = true; clearTimeout(timer); child.kill(); resolve({ engine: 'codex', account: 'Default', checkedAt, ...limits }); };
    const timer = setTimeout(() => finish({ windows: [], plan: null, error: 'Codex did not report usage limits in time.', failed: true }), 30000);
    child.on('error', () => finish({ windows: [], plan: null, error: 'Codex could not be started.', failed: true }));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk; let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let message: { id?: number; result?: Record<string, unknown>; error?: { message?: string } }; try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) { child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n' + JSON.stringify({ id: 2, method: 'account/rateLimits/read', params: null }) + '\n'); continue; }
        if (message.id !== 2) continue;
        if (message.error) { finish({ windows: [], plan: null, error: text(message.error.message) || 'Codex did not report usage limits.', failed: true }); return; }
        const limits = (message.result?.rateLimits ?? {}) as { primary?: unknown; secondary?: unknown; planType?: unknown };
        const given = [limits.primary, limits.secondary].filter(Boolean); const windows = codexWindows(given);
        finish({ windows, plan: text(limits.planType) || null, error: windows.length ? null : given.length ? 'Codex reported its usage limits in a form Trace does not read. Update Trace.' : 'This Codex account has no usage limits to show.', failed: !windows.length && given.length > 0 });
      }
    });
    child.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'trace', title: 'Trace', version: '1' }, capabilities: null } }) + '\n');
  });
}

/** One account's or engine's check that could not run: shown as failed, without taking the other checks down with it. */
async function guarded(engine: PlanLimits['engine'], account: string, name: string, task: () => Promise<PlanLimits | null>): Promise<PlanLimits | null> {
  try { return await task(); } catch { return { engine, account, windows: [], plan: null, checkedAt: new Date().toISOString(), error: `Trace could not check ${name}'s usage limits.`, failed: true }; }
}

/**
 * Runs the tasks a few at a time, keeping their order. Each Claude account check starts a CLI, and up to eleven at once
 * (the default sign-in and ten profiles) slowed the computer and could make the checks time out.
 */
export async function inBatches<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length); let next = 0;
  const worker = async () => { while (next < tasks.length) { const index = next++; results[index] = await tasks[index](); } };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, worker));
  return results;
}

/** The first wait after a failed check, doubled by each further failure, up to the usual five minutes. */
export const RETRY_FIRST = 60_000; const USUAL = 5 * 60_000;
/**
 * One account of Claude Code, Codex or Gemini CLI between checks. `fresh`: what its last check said (the one in `latest`).
 * `good`: its last reading with limits, which stands in while checks fail (keptReading). `failures`: failed checks in a row,
 * and `due` when the next try is. `run`: its check.
 */
interface CheckedAccount { engine: CLIEngine; run: () => Promise<PlanLimits | null>; fresh: PlanLimits | null; good: PlanLimits | null; failures: number; due: number }

/**
 * Keeps the usage limits of the person's Claude accounts (the CLI's own login and each connected profile) and Codex
 * fresh: at most every five minutes (Check now reads at once). An account whose check failed shows its last good reading,
 * marked, and is tried again by itself: one account at a time, after RETRY_FIRST and then twice as long each time.
 */
export class PlanLimitsService {
  private latest: PlanLimits[] = []; private reading: Promise<PlanLimits[]> | null = null; private last = 0;
  /** Hermes' last readings with limits, by source (keptHermes). In memory only: the owner chose not to keep them across restarts (2026-12-10). */
  private hermesLast: HermesLast = { provider: null, nous: null };
  /** Every account checked, by agent and profile id (`Default` for the CLI's own login), the retry under way, and the timer of the next (arm). In memory only, as Hermes' are. */
  private accounts = new Map<string, CheckedAccount>(); private retrying: Promise<void> | null = null; private timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts full reads begun, and the last that finished (`written`): a Hermes-only read that a later full read answered writes nothing (refreshHermes). */
  private generation = 0; private written = 0; private hermesReading: Promise<PlanLimits[]> | null = null;
  /**
   * `environment`: Windows' PATH as it is now (freshHostEnvironment), so a CLI installed while Trace runs is checked
   * without a restart. `inUse`: the engines the person uses (Settings → Agents); one switched off is not run at all.
   */
  /** `hermes`: Hermes Agent's program when its ready-made agent is added and turned on here (null otherwise: never run). */
  /** `hermesSession`: the newest Hermes chat session open here, whose account usage Nous Portal's reading adds (readNousLimits). `nous`: that reading (tests replace it). */
  /** `hermesOn`: whether Hermes' agent is turned on here now, so its readings, kept ones included, leave the moment it is switched off. */
  /** `changed`: told the readings when they changed without being asked for (a retry, a kept window that has reset). */
  constructor(private profiles: () => ClaudeAccountProfile[], private profileEnvironment: (base: Record<string, string>, id?: string, provider?: ClaudeAccountProfile['provider']) => Record<string, string>, private environment: () => Record<string, string> | Promise<Record<string, string>> = freshHostEnvironment, private concurrency = 2, private defaultName: () => string | null = () => null, private inUse: () => EngineUse = () => ALL_ENGINES_ON, private hermes: (env: Record<string, string>) => Promise<Executable | null> = async () => null, private hermesSession: () => string | null = () => null, private nous: typeof readNousLimits = readNousLimits, private hermesOn: () => boolean = () => true, private changed: (limits: PlanLimits[]) => void = () => {}) {}
  /** The last readings (the status bar, Usage and the phone read these). Hermes switched off: its readings and kept ones are dropped then and there. */
  current() {
    let on = true; try { on = this.hermesOn(); } catch { on = false; }
    if (!on && (this.latest.some((item) => item.engine === 'hermes') || this.hermesLast.provider || this.hermesLast.nous)) { this.latest = this.latest.filter((item) => item.engine !== 'hermes'); this.hermesLast = { provider: null, nous: null }; }
    const now = Date.now(); const accounts = [...this.accounts.values()];
    return this.latest.map((item) => { const good = accounts.find((account) => account.fresh === item)?.good; return good ? keptReading(good, item, now).shown : item; });
  }
  /** Someone signed in to this account here (a profile's, or the CLI's own): what was read before may be another account's. */
  forget(engine: string, profileId = 'Default') { this.accounts.delete(`${engine}:${profileId}`); }
  /** Whether a failed account's next try is still to come. A time further off than any wait is a clock that was set back. */
  private waits(account: CheckedAccount) { const left = account.due - Date.now(); return account.failures > 0 && left > 0 && left <= USUAL; }
  /** An account's place in a full read: checked, unless it failed and its next try is still to come (`force`: checked anyway). A profile is known by its id, so a new one never gets an old one's readings by its name. */
  private check(engine: CLIEngine, id: string, force: boolean, run: CheckedAccount['run']) {
    const key = `${engine}:${id}`; const account = this.accounts.get(key) ?? { engine, run, fresh: null, good: null, failures: 0, due: 0 }; account.run = run; this.accounts.set(key, account);
    return !force && account.fresh && this.waits(account) ? Promise.resolve(account.fresh) : this.read(account);
  }
  private async read(account: CheckedAccount) {
    const before = account.fresh; const fresh = await account.run();
    account.fresh = fresh; account.good = fresh && keptReading(account.good, fresh).last;
    account.failures = fresh?.failed ? account.failures + 1 : 0; account.due = Date.now() + Math.min(USUAL, RETRY_FIRST * 2 ** Math.min(account.failures - 1, 10));
    if (before) this.latest = this.latest.flatMap((item) => item !== before ? [item] : fresh ? [fresh] : []);
    return fresh;
  }
  /** Sets the one timer for what comes first: a failed account's next try, or the reset of a window that is kept. */
  private arm() {
    clearTimeout(this.timer); const now = Date.now();
    const times = [...this.accounts.values()].filter((account) => account.failures).flatMap(({ due, good }) => [due, ...(good?.windows.map((window) => keptUntil(window, good.checkedAt)).filter((at) => at > now) ?? [])]);
    if (!times.length) return;
    this.timer = setTimeout(() => void this.retry(), Math.min(USUAL, Math.max(0, Math.min(...times) - now))); this.timer.unref();
  }
  /** Tries the failed accounts whose time has come, one after another. A full read asked for meanwhile takes over after the one under way. */
  private async retry() {
    if (this.reading || this.retrying) return;
    this.retrying = (async () => {
      for (const [key, account] of [...this.accounts]) {
        if (this.reading) return; if (!account.failures || this.waits(account) || this.accounts.get(key) !== account) continue;
        let use = ALL_ENGINES_ON; try { use = this.inUse(); } catch { /* Unreadable preferences: every engine, as before. */ }
        if (!use[account.engine]) this.accounts.delete(key); else await this.read(account);
      }
    })().finally(() => { this.retrying = null; if (!this.reading) this.arm(); });
    await this.retrying; this.changed(this.current());
  }
  refresh(force = false): Promise<PlanLimits[]> {
    if (this.reading) return this.reading;
    // Each check starts the CLIs, so only an explicit Check now reads more often than every five minutes.
    if (!force && Date.now() - this.last < USUAL) return Promise.resolve(this.current());
    // Stamped as the read starts: the window asks every five minutes exactly, and a read that ended later would refuse every second request.
    this.last = Date.now(); const generation = ++this.generation;
    this.reading = (async () => {
      await this.retrying; const seen = new Set<string>(); const check = (engine: CLIEngine, id: string, run: CheckedAccount['run']) => { seen.add(`${engine}:${id}`); return this.check(engine, id, force, run); };
      const env = await this.environment(); const accounts: (() => Promise<PlanLimits | null>)[] = [];
      let use = ALL_ENGINES_ON; try { use = this.inUse(); } catch { /* Unreadable preferences: every engine, as before. */ }
      const find = (engine: 'claude' | 'codex' | 'gemini') => use[engine] ? findExecutable(engine, env).catch(() => null) : Promise.resolve(null);
      const claude = await find('claude');
      if (claude) {
        // Who is signed in is said of a failed check too: the default login's last reading stands in only for the same login.
        accounts.push(() => check('claude', 'Default', async () => { let signedInAs: string | null = null; try { signedInAs = this.defaultName(); } catch { /* Unknown. */ } return { ...(await guarded('claude', 'Default', 'Claude Code', () => readClaudeLimits(claude, this.profileEnvironment(env), 'Default')))!, signedInAs }; }));
      }
      const [codex, gemini] = await Promise.all([find('codex'), find('gemini')]);
      let profiles: ClaudeAccountProfile[] = []; try { profiles = this.profiles(); } catch { /* Default accounts only. */ }
      const hermesProgram = profiles.some((p) => p.provider === 'hermes') && this.hermesOn() ? await this.hermes(env).catch(() => null) : null;
      for (const profile of profiles) {
        const engine = profile.provider ?? 'claude';
        const program = engine === 'claude' ? claude : engine === 'codex' ? codex : engine === 'gemini' ? gemini : hermesProgram;
        if (!program) continue;
        const run = () => guarded(engine, profile.name, engine, async () => {
          const signed = this.profileEnvironment(env, profile.id, engine);
          const reading = engine === 'claude' ? await readClaudeLimits(program, signed, profile.name) : engine === 'codex' ? await readCodexLimits(program, signed) : engine === 'hermes' ? await readHermesLimits(program, signed) : await readGeminiLimits(program, signed);
          return reading ? { ...reading, account: profile.name } : { engine, account: profile.name, windows: [], checkedAt: new Date().toISOString(), plan: null, error: 'Update agy to check this account.' };
        });
        // A named Hermes account is read as before; Hermes keeps its own last readings (keptHermes).
        accounts.push(engine === 'hermes' ? run : () => check(engine, profile.id, run));
      }
      const [read, codexLimits, geminiLimits, hermes] = await Promise.all([inBatches(accounts, this.concurrency), codex ? check('codex', 'Default', () => guarded('codex', 'Default', 'Codex', () => readCodexLimits(codex, env))) : null, gemini ? check('gemini', 'Default', () => guarded('gemini', 'Default', 'Gemini', () => readGeminiLimits(gemini, env))) : null, this.readHermes(env)]);
      // An account no longer checked (removed, or its agent switched off) keeps nothing.
      const namedLimits = read.filter((item) => item !== null); for (const key of this.accounts.keys()) if (!seen.has(key)) this.accounts.delete(key);
      this.hermesLast = hermes.last; this.written = generation;
      this.latest = [...namedLimits.filter((item) => item.engine === 'claude'), ...(codexLimits ? [codexLimits] : []), ...(geminiLimits ? [geminiLimits] : []), ...hermes.readings, ...namedLimits.filter((item) => item.engine !== 'claude')];
      return this.current();
    })().catch((error: unknown) => { this.last = 0; throw error; }).finally(() => { this.reading = null; this.arm(); });
    return this.reading;
  }
  /**
   * Hermes' readings alone, read again: a Hermes chat's gateway has just come up (main.ts watchHermes), so Nous Portal's
   * plan can be read now rather than at the next five minutes. After a full read under way (which may have missed the
   * gateway). A full read begun meanwhile reads Hermes too, and later: it is waited for, and its answer stands; only if
   * it failed is this one written. Never once Hermes is switched off.
   */
  refreshHermes(): Promise<PlanLimits[]> {
    this.hermesReading ??= (async () => {
      await this.reading?.catch(() => {});
      const generation = this.generation; const hermes = await this.readHermes(await this.environment());
      await this.reading?.catch(() => {});
      let on = true; try { on = this.hermesOn(); } catch { on = false; }
      if (this.written <= generation && on) { this.hermesLast = hermes.last; this.latest = [...this.latest.filter((item) => item.engine !== 'hermes'), ...hermes.readings, ...this.latest.filter((item) => item.engine === 'hermes' && item.account !== 'Default' && item.account !== 'Nous Portal')]; }
      return this.current();
    })().finally(() => { this.hermesReading = null; });
    return this.hermesReading;
  }
  /**
   * Hermes' provider check and Nous Portal's plan, with what the next check starts from. Nothing, kept readings included,
   * when its program is not found or its agent is switched off here. Each source keeps its last reading only when it could
   * not be read (keptHermes).
   */
  private async readHermes(env: Record<string, string>): Promise<{ readings: PlanLimits[]; last: HermesLast }> {
    const hermes = await this.hermes(env).catch(() => null); if (!hermes) return { readings: [], last: { provider: null, nous: null } };
    let session: string | null = null; try { session = this.hermesSession(); } catch { /* None. */ }
    const [fresh, read] = await Promise.all([guarded('hermes', 'Default', 'Hermes', () => readHermesLimits(hermes, env)), this.nous(hermes, env, session).catch(() => 'unreached' as const)]);
    const { provider, nous, last } = keptHermes(this.hermesLast, fresh, read);
    return { readings: hermesReadings(provider, nous), last };
  }
}
