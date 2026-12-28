import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { CLAUDE_USAGE_ARGS, inBatches, PlanLimitsService, readClaudeLimits, readCodexLimits, readGeminiLimits, readHermesLimits, readNousLimits } from './plan-limits';
import { ACCOUNT_USAGE, ATTACH, BILLING_WINDOWS, DESCRIBE } from '../chat/fixtures/hermes-gateway-0.23.6';
/** Each read starts real processes standing in for the CLIs: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

/** Node itself stands in for a CLI: `--` keeps the CLI's arguments (`-p /usage`, `app-server`) away from Node. */
const fake = (script: string) => ({ file: process.execPath, prefixArgs: ['-e', script, '--'], extraEnv: {}, displayPath: 'node' });
const missing = { file: path.join(os.tmpdir(), 'trace-no-such-cli', 'cli.exe'), prefixArgs: [], extraEnv: {}, displayPath: 'cli' };
const env = process.env as Record<string, string>;
/** Answers Codex's handshake, then reports the given rate limits. */
const codexServer = (rateLimits: unknown) => fake(`require('readline').createInterface({ input: process.stdin }).on('line', (line) => { const { id } = JSON.parse(line); if (id === 1) console.log(JSON.stringify({ id: 1, result: {} })); if (id === 2) console.log(${JSON.stringify(JSON.stringify({ id: 2, result: { rateLimits } }))}); });`);

/** A folder whose only program is a `claude`: the checks search only the PATH they are given, so no real CLI runs. */
const claudeOnPath = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-limits-')); fs.writeFileSync(path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude'), 'MZ', { mode: 0o755 }); return dir; };

describe('a reading without limits says whether the check failed or the account has none', () => {
  it('marks a Claude Code that does not start, or that reports no limits, as a failed check', async () => {
    expect(await readClaudeLimits(missing, env, 'Default')).toMatchObject({ windows: [], error: 'Claude Code did not answer /usage.', failed: true });
    expect(await readClaudeLimits(fake(`console.log(JSON.stringify({ result: 'Something else' }))`), env, 'Default')).toMatchObject({ windows: [], error: 'Claude Code did not report usage limits.', failed: true });
  });
  it('marks an account billed by API usage as a fact, not a failure', async () => {
    expect(await readClaudeLimits(fake(`console.log(JSON.stringify({ result: 'You are using an API key; usage is billed by API usage.' }))`), env, 'Work')).toMatchObject({ account: 'Work', windows: [], error: 'This account is billed by API usage, which has no session or weekly limit.', failed: false });
  });
  it('marks a reading with limits as neither', async () => {
    expect(await readClaudeLimits(fake(`console.log(JSON.stringify({ result: 'Current session: 5% used' }))`), env, 'Default')).toMatchObject({ windows: [{ label: 'Session', usedPercent: 5 }], error: null, failed: false });
  });
  it('marks a Codex that does not start, or answers with an error or a form Trace does not read, as a failed check', async () => {
    expect(await readCodexLimits(missing, env)).toMatchObject({ windows: [], error: 'Codex could not be started.', failed: true });
    expect(await readCodexLimits(codexServer({ primary: { usedPercent: 'many' } }), env)).toMatchObject({ windows: [], error: 'Codex reported its usage limits in a form Trace does not read. Update Trace.', failed: true });
  });
  it('marks a Codex account without limits as a fact', async () => {
    expect(await readCodexLimits(codexServer({}), env)).toMatchObject({ windows: [], error: 'This Codex account has no usage limits to show.', failed: false });
  });
});

describe('usage limit checks', () => {
  it('reads Claude usage without starting MCP servers, so no server opens a console window', () => {
    expect(CLAUDE_USAGE_ARGS).toEqual(expect.arrayContaining(['-p', '/usage', '--no-session-persistence', '--strict-mcp-config']));
    expect(CLAUDE_USAGE_ARGS).not.toContain('--mcp-config');
  });

  it('runs at most the given number of checks at once and keeps their order', async () => {
    let running = 0; let most = 0;
    const tasks = Array.from({ length: 11 }, (_, index) => async () => {
      running++; most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5 + (index % 3) * 5));
      running--; return index;
    });
    expect(await inBatches(tasks, 2)).toEqual(Array.from({ length: 11 }, (_, index) => index));
    expect(most).toBe(2);
    expect(await inBatches([], 2)).toEqual([]);
  });
});

describe('Gemini CLI plan limits', () => {
  const agy = { file: '/agy', prefixArgs: [], extraEnv: {}, displayPath: '/agy' };
  const usage = JSON.stringify({ command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.9 }] }] } } });
  const probe = (version: string, out = usage, exitCode = 0) => { const runs: string[][] = []; return { runs, probe: async (_executable: unknown, args: string[]) => { runs.push(args); return args[0] === '--version' ? { stdout: version, stderr: '', exitCode: 0, timedOut: false } : { stdout: out, stderr: '', exitCode, timedOut: false }; } }; };
  it('asks agy for /usage only from 1.1.11, which answers it without sending it to the model', async () => {
    const old = probe('1.1.10'); expect(await readGeminiLimits(agy, {}, old.probe as never)).toBeNull(); expect(old.runs).toEqual([['--version']]);
    const current = probe('1.5.12'); const limits = await readGeminiLimits(agy, {}, current.probe as never);
    expect(current.runs).toEqual([['--version'], ['-p', '/usage', '--output-format', 'json']]);
    expect(limits).toMatchObject({ engine: 'gemini', account: 'Default', windows: [{ label: 'Session', usedPercent: 10 }], error: null });
  });
  it('says the check failed when agy does not report its limits', async () => {
    expect(await readGeminiLimits(agy, {}, probe('1.5.12', 'Please sign in', 1).probe as never)).toMatchObject({ windows: [], failed: true, error: 'Gemini did not report usage limits. Check that it is signed in.' });
  });
  it('says a version check that did not answer failed (it was taken for an old agy), and an answer without limits is a fact', async () => {
    const busy = async () => ({ stdout: '', stderr: '', exitCode: null, timedOut: true });
    expect(await readGeminiLimits(agy, {}, busy as never)).toMatchObject({ windows: [], failed: true, error: 'Gemini did not answer in time.' });
    const none = await readGeminiLimits(agy, {}, probe('1.5.12', JSON.stringify({ command: { name: 'usage', data: { groups: [] } } })).probe as never);
    expect(none).toMatchObject({ windows: [], error: 'Gemini reported no usage limits.' }); expect(none?.failed).toBeUndefined();
  });
});

describe('the plan limits service', () => {
  const profile = (id: string, name: string) => ({ id, name, createdAt: '2026-11-21T00:00:00.000Z' });
  afterEach(() => { vi.useRealTimers(); });
  it('reads again five minutes after the last read began, not after it ended', async () => {
    const dir = claudeOnPath(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1_000_000); let reads = 0;
    const service = new PlanLimitsService(() => [], (base) => { reads++; vi.setSystemTime(1_020_000); return base; }, () => ({ PATH: dir }));
    await service.refresh(); expect(reads).toBe(1);
    // Asked exactly five minutes after the start, as the window does.
    vi.setSystemTime(1_000_000 + 5 * 60_000); await service.refresh(); expect(reads).toBe(2);
    vi.setSystemTime(1_000_000 + 5 * 60_000 + 1000); await service.refresh(); expect(reads).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('shows an account whose check cannot run as failed, and still reports the others', async () => {
    const dir = claudeOnPath();
    const service = new PlanLimitsService(() => [profile('p1', 'Work')], (base, id) => { if (!id) throw new Error('no profile'); return base; }, () => ({ PATH: dir }), 1);
    const limits = await service.refresh(true);
    expect(limits.map((item) => [item.account, item.failed])).toEqual([['Default', true], ['Work', true]]);
    expect(limits.find((item) => item.account === 'Default')).toMatchObject({ error: 'Trace could not check Claude Code\'s usage limits.' });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('runs no check for an engine switched off in Settings, and takes its PATH as Windows has it now (an async environment)', async () => {
    const dir = claudeOnPath(); let profileReads = 0;
    const off = new PlanLimitsService(() => [], (base) => { profileReads++; return base; }, async () => ({ PATH: dir }), 1, () => null, () => ({ claude: false, codex: true, gemini: true }));
    expect(await off.refresh(true)).toEqual([]); expect(profileReads).toBe(0);
    const on = new PlanLimitsService(() => [], (base) => { profileReads++; return base; }, async () => ({ PATH: dir }), 1, () => null, () => { throw new Error('unreadable'); });
    expect((await on.refresh(true)).map((item) => item.engine)).toEqual(['claude']); expect(profileReads).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('does not wait for the input Claude Code would otherwise wait 3 seconds for', async () => {
    const waiting = fake(`process.stdin.on('end', () => console.log(JSON.stringify({ result: 'Current session: 5% used' }))); process.stdin.resume();`);
    expect(await readClaudeLimits(waiting, env, 'Default')).toMatchObject({ windows: [{ label: 'Session', usedPercent: 5 }], failed: false });
  });
});

describe('Hermes Agent’s plan limits (docs/hermes.md)', () => {
  it('reads its provider’s windows, says a provider without a usage endpoint is a fact, and a broken run a failure', async () => {
    const windows = JSON.stringify({ provider: 'anthropic', plan: 'Max', windows: [{ label: 'Current week', used_percent: 38, resets_at: '2026-12-12T14:59:59Z' }], unavailable_reason: null });
    expect(await readHermesLimits(fake(`process.argv.slice(-2).join(' ') === 'usage --json' && console.log(${JSON.stringify(windows)})`), {})).toMatchObject({ engine: 'hermes', windows: [{ label: 'Current week', usedPercent: 38 }], plan: 'Max', error: null });
    const none = await readHermesLimits(fake(`console.error("No account usage available for provider 'nous': the provider has no usage endpoint."); process.exit(1)`), {});
    expect(none).toMatchObject({ windows: [], failed: false, error: "Hermes' provider (nous) has no usage endpoint, so Trace cannot show its limits." });
    expect(await readHermesLimits(fake(`process.exit(3)`), {})).toMatchObject({ windows: [], failed: true, error: 'Hermes did not report usage limits.' });
    // Whatever else Hermes prints on stderr (a traceback, a path, a token in an error) never reaches the window or the phone.
    expect(await readHermesLimits(fake(`console.error('Traceback: C:\\\\Users\\\\someone\\\\.hermes\\\\auth.json token=abc'); process.exit(1)`), {})).toMatchObject({ windows: [], failed: true, error: 'Hermes did not report usage limits.' });
  });
  it('is checked only when its agent is turned on here', async () => {
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, () => ({ claude: false, codex: false, gemini: false }), async () => null);
    expect(await service.refresh(true)).toEqual([]);
    const on = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, () => ({ claude: false, codex: false, gemini: false }), async () => fake(`console.log(${JSON.stringify(JSON.stringify({ provider: 'openrouter', windows: [{ label: 'Credits', used_percent: 12 }] }))})`), () => null, async () => null);
    expect(await on.refresh(true)).toEqual([expect.objectContaining({ engine: 'hermes', windows: [{ label: 'Credits', usedPercent: 12, resets: null }] })]);
  });
  it('adds Nous Portal’s plan from the gateway, asking about the newest Hermes chat open here', async () => {
    const asked: [string | null][] = [];
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, () => ({ claude: false, codex: false, gemini: false }), async () => fake(`console.error("No account usage available for provider 'nous': the provider has no usage endpoint."); process.exit(1)`), () => 'local-chat', async (_program, _env, session) => { asked.push([session]); return { plan: 'Hermes Plus', windows: [{ label: 'Day', usedPercent: 8, resets: null }], credit: '$7.50', reason: null }; });
    expect(await service.refresh(true)).toEqual([expect.objectContaining({ engine: 'hermes', account: 'Default', plan: 'Nous Portal · Hermes Plus', windows: [{ label: 'Day', usedPercent: 8, resets: null }], credit: '$7.50', error: null })]);
    expect(asked).toEqual([['local-chat']]);
  });
  /** Hermes standing in, its provider Nous (no usage endpoint of its own), and its gateway's answers given by each test. */
  const noEndpoint = fake(`console.error("No account usage available for provider 'nous': the provider has no usage endpoint."); process.exit(1)`);
  const plus = { plan: 'Hermes Plus', windows: [{ label: 'Day', usedPercent: 8, resets: null }], credit: null, reason: null };
  type Nous = typeof plus | null | 'unreached';
  it('keeps the last good Nous Portal reading while no gateway runs, and drops it at once when Hermes is switched off', async () => {
    let gateway: Nous = plus; let on = true; let reads = 0;
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, () => ({ claude: false, codex: false, gemini: false }), async () => { reads++; return noEndpoint; }, () => null, async () => gateway, () => on);
    const first = await service.refresh(true); expect(first[0]).toMatchObject({ windows: plus.windows, error: null }); expect(first[0].kept).toBeUndefined();
    // The chat closed, and its gateway with it: the reading stays, marked as the last one, with when it was read.
    gateway = 'unreached';
    expect(await service.refresh(true)).toEqual([expect.objectContaining({ account: 'Default', windows: plus.windows, checkedAt: first[0].checkedAt, kept: expect.stringContaining('gateway is not running') })]);
    // Switched off in Settings → Agents: gone from what the window and the phone read, without a check, and not back when on again.
    on = false; const before = reads; expect(service.current()).toEqual([]); expect(await service.refresh()).toEqual([]); expect(reads).toBe(before);
    on = true; expect(service.current()).toEqual([]); expect((await service.refresh(true))[0].windows).toEqual([]);
  });
  it('drops the kept reading at the next check when Hermes is no longer found', async () => {
    let gateway: Nous = plus; let program: () => Promise<ReturnType<typeof fake> | null> = async () => noEndpoint;
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, () => ({ claude: false, codex: false, gemini: false }), () => program(), () => null, async () => gateway);
    await service.refresh(true); gateway = 'unreached'; expect((await service.refresh(true))[0].kept).toBeTruthy();
    program = async () => { throw new Error('hermes was not found'); }; expect(await service.refresh(true)).toEqual([]);
    // Found again with still no gateway: nothing was kept from before.
    program = async () => noEndpoint; expect((await service.refresh(true))[0]).toMatchObject({ windows: [] });
  });
  it('reads Hermes alone again when a chat’s gateway comes up, leaving the other engines’ readings as they were', async () => {
    const dir = claudeOnPath(); let gateway: Nous = 'unreached'; let claudeReads = 0; let hermesReads = 0;
    const service = new PlanLimitsService(() => [], (base) => { claudeReads++; return base; }, () => ({ PATH: dir }), 2, () => null, () => ({ claude: true, codex: false, gemini: false }), async () => { hermesReads++; return noEndpoint; }, () => 'local-chat', async () => gateway);
    const first = await service.refresh(true); expect(first.map((item) => [item.engine, item.windows.length])).toEqual([['claude', 0], ['hermes', 0]]);
    gateway = { plan: 'Hermes Plus', windows: [{ label: 'Week', usedPercent: 3, resets: null }], credit: null, reason: null };
    const [one, two] = [service.refreshHermes(), service.refreshHermes()]; expect(one).toBe(two);
    const after = await one;
    expect(after[0]).toBe(first[0]); expect(after[1]).toMatchObject({ engine: 'hermes', windows: gateway.windows }); expect(service.current()).toEqual(after);
    expect(claudeReads).toBe(1); expect(hermesReads).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** Gateway answers the test gives when it likes: `release(value, call)` answers that call (0 the first); `arrived(n)` waits for the n-th call. */
  const held = () => {
    const waiting: ((value: Nous) => void)[] = []; const wanted: [number, () => void][] = [];
    const nous = () => new Promise<Nous>((resolve) => { waiting.push(resolve); for (const [n, done] of wanted) if (waiting.length >= n) done(); });
    return { nous, release: (value: Nous, call: number) => waiting[call](value), arrived: (n: number) => new Promise<void>((done) => { if (waiting.length >= n) done(); else wanted.push([n, done]); }) };
  };
  const quiet = () => ({ claude: false, codex: false, gemini: false });
  it('waits for a full read under way before reading Hermes alone', async () => {
    const gate = held(); let fullDone = false; const order: boolean[] = [];
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, quiet, async () => noEndpoint, () => null, () => { order.push(fullDone); return gate.nous(); });
    const full = service.refresh(true).then((limits) => { fullDone = true; return limits; }); await gate.arrived(1);
    const alone = service.refreshHermes();
    gate.release('unreached', 0); await full; await gate.arrived(2); gate.release(plus, 1);
    expect((await alone)[0].windows).toEqual(plus.windows);
    // The Hermes-only read asked the gateway only once the full read had finished.
    expect(order).toEqual([false, true]);
  });
  it('lets a full read begun after a Hermes-only read answer for Hermes, and writes nothing once Hermes is switched off', async () => {
    const gate = held(); let on = true;
    const service = new PlanLimitsService(() => [], (base) => base, () => ({}), 2, () => null, quiet, async () => noEndpoint, () => null, gate.nous, () => on);
    const alone = service.refreshHermes(); await gate.arrived(1);
    const full = service.refresh(true); await gate.arrived(2);
    // The Hermes-only read answers first, then the newer full read: the full read's answer stands.
    gate.release(plus, 0); gate.release('unreached', 1);
    expect((await full)[0].windows).toEqual([]); expect((await alone)[0].windows).toEqual([]); expect(service.current()[0].windows).toEqual([]);
    // Switched off while a Hermes-only read is out: nothing written, and nothing of Hermes shown.
    const late = service.refreshHermes(); await gate.arrived(3); on = false; gate.release(plus, 2);
    expect(await late).toEqual([]); on = true; expect(service.current()).toEqual([]);
  });
  it('keeps a Hermes-only reading when the full read begun after it fails', async () => {
    const gate = held(); let broken = false;
    const service = new PlanLimitsService(() => [], (base) => base, () => { if (broken) throw new Error('PATH unreadable'); return {}; }, 2, () => null, quiet, async () => noEndpoint, () => null, gate.nous);
    const alone = service.refreshHermes(); await gate.arrived(1);
    broken = true; await expect(service.refresh(true)).rejects.toThrow('PATH unreadable');
    gate.release(plus, 0); expect((await alone)[0].windows).toEqual(plus.windows); expect(service.current()[0].windows).toEqual(plus.windows);
  });
  it('reads billing.state and the open chat’s account usage over an attach ticket, and never starts a gateway', async () => {
    const calls: string[] = []; let closed = false; let attached = 0;
    const open = async () => ({ rpc: async (method: string) => { calls.push(method); return method === 'runtime.describe' ? DESCRIBE : method === 'billing.state' ? BILLING_WINDOWS : method === 'session.account_usage' ? ACCOUNT_USAGE : {}; }, close: () => { closed = true; } });
    const reading = await readNousLimits(fake(''), {}, 'local-chat', { attach: async () => { attached++; return JSON.stringify(ATTACH); }, open });
    expect(reading).toMatchObject({ plan: 'Hermes Plus', credit: '$26.00' }); expect(reading !== 'unreached' && reading?.windows.map((window) => window.label)).toEqual(['Day', 'Week', 'Month', 'Credits']);
    expect(calls).toEqual(['runtime.describe', 'billing.state', 'session.account_usage']); expect(closed).toBe(true); expect(attached).toBe(1);
    // No gateway runs: nothing, and nothing dialled.
    expect(await readNousLimits(fake(''), {}, null, { attach: async () => JSON.stringify({ state: 'absent' }), open: async () => { throw new Error('dialled'); } })).toBe('unreached');
    // Reached, but neither billing.state nor usage.bars answered: that is no answer that Nous is signed out.
    expect(await readNousLimits(fake(''), {}, null, { attach: async () => JSON.stringify(ATTACH), open: async () => ({ rpc: async (method: string) => { if (method === 'runtime.describe') return DESCRIBE; throw new Error('refused'); }, close: () => {} }) })).toBe('unreached');
    // An older gateway without billing.state: the credit bars.
    const older = await readNousLimits(fake(''), {}, null, { attach: async () => JSON.stringify(ATTACH), open: async () => ({ rpc: async (method: string) => { if (method === 'billing.state') throw new Error('Method not found'); return method === 'usage.bars' ? { ok: true, available: false } : DESCRIBE; }, close: () => {} }) });
    expect(older).toBeNull();
  });
  it('closes a gateway socket that opens after the time ran out', async () => {
    let closed = 0; let opened!: () => void; const late = new Promise<void>((resolve) => { opened = resolve; });
    const open = async () => { await late; return { rpc: async (method: string) => method === 'runtime.describe' ? DESCRIBE : {}, close: () => { closed++; } }; };
    expect(await readNousLimits(fake(''), {}, null, { attach: async () => JSON.stringify(ATTACH), open, timeoutMs: 10 })).toBe('unreached');
    opened(); await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(1);
  });
});
