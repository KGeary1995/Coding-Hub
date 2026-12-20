import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CLIEngine } from '../../../shared/types';
import type { EngineInfo } from '../../../shared/ipc';
import { updateWords, type AgentUpdateLine } from '../../../shared/agent-updates';

/** A spawned child that never runs anything: only what it was started with is looked at. */
const spawned = vi.hoisted(() => [] as { file: string; args: string[]; options: Record<string, unknown> }[]);
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn((file: string, args: string[], options: Record<string, unknown>) => {
    spawned.push({ file, args, options });
    const stream = () => Object.assign(new EventEmitter(), { setEncoding: () => {}, write: () => true, end: () => {}, writable: true, pause: () => {}, resume: () => {}, off: EventEmitter.prototype.off });
    const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: stream(), stderr: stream(), stdin: stream(), kill: vi.fn() });
    setTimeout(() => { child.stdout.emit('data', 'You are already on the latest version.'); child.emit('exit', 0, null); child.emit('close', 0, null); }, 0);
    return child;
  }) };
});
import { AgentUpdates, EVERY_MS, failureReason, FIRST_CHECK_MS, installKind, newerVersion, RETRY_MS, runHidden, UPDATE_LIMIT_MS, type InstallFacts, type RunCommand, type RunResult } from './agent-updates';
import type { DiscoveredEngine, Executable } from './discovery';

const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); spawned.length = 0; for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const storage = () => { const root = mkdtempSync(path.join(os.tmpdir(), 'trace-agent-updates-')); roots.push(root); return root; };

const exe = (file: string, more: Partial<Executable> = {}): Executable => ({ file, prefixArgs: [], extraEnv: {}, displayPath: file, ...more });
const windowsFacts = (links: Record<string, string> = {}): InstallFacts => ({ platform: 'win32', home: 'C:\\Users\\owner', localAppData: 'C:\\Users\\owner\\AppData\\Local', realpath: (file) => links[file] ?? file, exists: () => true });
const macFacts = (links: Record<string, string> = {}, existing: string[] = ['/opt/homebrew/bin/brew']): InstallFacts => ({ platform: 'darwin', home: '/Users/owner', localAppData: null, realpath: (file) => links[file] ?? file, exists: (file) => existing.includes(file) });

describe('how an agent was installed', () => {
  it('knows the Windows installs on the owner’s PC: Claude Code native, Codex from npm, agy from its installer', () => {
    expect(installKind('claude', exe('C:\\Users\\owner\\.local\\bin\\claude.exe'), windowsFacts())).toEqual({ kind: 'self' });
    const codexRoot = 'C:\\Users\\owner\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex';
    expect(installKind('codex', exe(`${codexRoot}\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe`, { extraEnv: { CODEX_MANAGED_BY_NPM: '1', CODEX_MANAGED_PACKAGE_ROOT: codexRoot } }), windowsFacts()))
      .toEqual({ kind: 'npm', packageName: '@openai/codex', prefix: 'C:\\Users\\owner\\AppData\\Roaming\\npm' });
    expect(installKind('gemini', exe('C:\\Users\\owner\\AppData\\Local\\agy\\bin\\agy.exe'), windowsFacts())).toEqual({ kind: 'self' });
  });
  it('reads an npm shim’s entry, not the node that runs it', () => {
    const entry = 'C:\\Users\\owner\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js';
    expect(installKind('claude', exe('C:\\Program Files\\nodejs\\node.exe', { prefixArgs: [entry] }), windowsFacts())).toEqual({ kind: 'npm', packageName: '@anthropic-ai/claude-code', prefix: 'C:\\Users\\owner\\AppData\\Roaming\\npm' });
  });
  it('knows a Mac’s native Claude Code, npm installs and Homebrew’s Codex', () => {
    expect(installKind('claude', exe('/Users/owner/.local/bin/claude'), macFacts({ '/Users/owner/.local/bin/claude': '/Users/owner/.local/share/claude/versions/2.1.339' }))).toEqual({ kind: 'self' });
    expect(installKind('claude', exe('/usr/local/bin/claude'), macFacts({ '/usr/local/bin/claude': '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js' }))).toEqual({ kind: 'npm', packageName: '@anthropic-ai/claude-code', prefix: '/usr/local' });
    expect(installKind('codex', exe('/opt/homebrew/bin/codex'), macFacts({ '/opt/homebrew/bin/codex': '/opt/homebrew/Caskroom/codex/0.177.4/codex-aarch64-apple-darwin' }))).toEqual({ kind: 'brew', brew: '/opt/homebrew/bin/brew', name: 'codex', cask: true });
    expect(installKind('codex', exe('/usr/local/bin/codex'), macFacts({ '/usr/local/bin/codex': '/usr/local/Cellar/codex/0.177.4/bin/codex' }, ['/usr/local/bin/brew']))).toEqual({ kind: 'brew', brew: '/usr/local/bin/brew', name: 'codex', cask: false });
  });
  it('never guesses: anything else is skipped with a reason', () => {
    expect(installKind('codex', exe('/opt/homebrew/bin/codex'), macFacts({ '/opt/homebrew/bin/codex': '/opt/homebrew/Caskroom/codex/1/codex' }, []))).toEqual({ kind: 'skip', reason: 'installed by Homebrew' });
    expect(installKind('claude', exe('/opt/homebrew/bin/claude'), macFacts({ '/opt/homebrew/bin/claude': '/opt/homebrew/Caskroom/claude-code/2.1/claude' }))).toEqual({ kind: 'skip', reason: 'installed by Homebrew' });
    expect(installKind('claude', exe('C:\\Tools\\claude.exe'), windowsFacts())).toEqual({ kind: 'skip', reason: 'Trace can’t tell how it was installed' });
    expect(installKind('gemini', exe('C:\\Tools\\agy.exe'), windowsFacts())).toMatchObject({ kind: 'skip' });
    expect(installKind('codex', exe('C:\\Tools\\codex.exe'), windowsFacts())).toEqual({ kind: 'skip', reason: 'not installed by npm' });
    expect(installKind('codex', exe('/work/app/node_modules/.bin/codex'), macFacts({ '/work/app/node_modules/.bin/codex': '/work/app/node_modules/@openai/codex/bin/codex.js' }))).toEqual({ kind: 'skip', reason: 'installed by npm in a project folder' });
  });
});

it('compares versions by their numbers', () => {
  expect(newerVersion('2.1.346', '2.1.339')).toBe(true); expect(newerVersion('0.177.4', '0.177.4')).toBe(false); expect(newerVersion('0.99.0', '0.177.4')).toBe(false); expect(newerVersion('latest', '1.0.0')).toBeNull();
});

const info = (engine: CLIEngine, version: string | null): EngineInfo => ({ engine, available: version !== null, executable: null, version, supportsModel: false, supportsConfig: false, supportsNoDaemon: false, error: null, checkedAt: '' });
const ok = (output = ''): RunResult => ({ started: true, exitCode: 0, output, timedOut: false });
/** One engine on (the others off), found at `file` with these versions in turn, its runs answered by `answers`. */
function setup(options: { engine?: CLIEngine; file?: string; executable?: Executable; versions?: string[]; busy?: () => boolean; kept?: string[]; answers?: (file: string, args: string[]) => RunResult | Promise<RunResult>; automatic?: boolean } = {}) {
  const engine = options.engine ?? 'claude'; const versions = [...(options.versions ?? ['2.1.339 (Claude Code)'])];
  const executable = options.executable ?? exe(options.file ?? 'C:\\Users\\owner\\.local\\bin\\claude.exe');
  const runs: { file: string; args: string[]; env: Record<string, string>; timeoutMs: number }[] = [];
  const run: RunCommand = async (file, args, settings) => { runs.push({ file, args, env: settings.env, timeoutMs: settings.timeoutMs }); return (options.answers ?? (() => ok()))(file, args); };
  const host = { automatic: vi.fn(() => options.automatic ?? true), engineOn: vi.fn((name: CLIEngine) => name === engine), busy: vi.fn(options.busy ?? (() => false)), kept: async () => options.kept ?? [],
    find: vi.fn(async (name: CLIEngine): Promise<DiscoveredEngine> => ({ info: info(name, versions.length > 1 ? versions.shift()! : versions[0]), executable })), environment: async () => ({ PATH: '' }) };
  const updates = new AgentUpdates(storage(), host, { run, npm: () => 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', facts: windowsFacts(), now: () => new Date('2026-12-13T14:05:00Z') });
  return { updates, host, runs, line: () => updates.status().agents.find((item) => item.engine === engine)! };
}

describe('updating', () => {
  it('runs the CLI’s own update, found by discovery, and says what it updated to', async () => {
    const { updates, runs, line } = setup({ versions: ['2.1.339 (Claude Code)', '2.1.346 (Claude Code)'] });
    await updates.check();
    expect(runs).toEqual([expect.objectContaining({ file: 'C:\\Users\\owner\\.local\\bin\\claude.exe', args: ['update'], timeoutMs: UPDATE_LIMIT_MS })]);
    expect(line()).toMatchObject({ state: 'updated', version: '2.1.346', to: '2.1.346' });
    expect(updateWords(line(), () => 'at 14:05')).toBe('Updated to 2.1.346 at 14:05');
  });
  it('asks npm for the latest version first and installs into the same prefix only when it is newer', async () => {
    const codexRoot = 'C:\\Users\\owner\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex';
    const executable = exe(`${codexRoot}\\vendor\\codex.exe`, { extraEnv: { CODEX_MANAGED_PACKAGE_ROOT: codexRoot } });
    const current = setup({ engine: 'codex', executable, versions: ['codex-cli 0.177.4'], answers: () => ok('0.177.4\n') });
    await current.updates.check();
    expect(current.runs.map((item) => item.args.slice(-3))).toEqual([['view', '@openai/codex', 'version']]); expect(current.line().state).toBe('current');
    const behind = setup({ engine: 'codex', executable, versions: ['codex-cli 0.177.4', 'codex-cli 0.178.0'], answers: (_file, args) => ok(args.includes('view') ? 'npm warn something\n0.178.0\n' : '') });
    await behind.updates.check();
    expect(behind.runs[1].args.slice(-5)).toEqual(['install', '--global', '--prefix', 'C:\\Users\\owner\\AppData\\Roaming\\npm', '@openai/codex@latest']);
    expect(behind.line()).toMatchObject({ state: 'updated', to: '0.178.0' });
  });
  it('keeps agy’s own background updater off while it updates (its child opens a console window)', async () => {
    const { updates, runs } = setup({ engine: 'gemini', file: 'C:\\Users\\owner\\AppData\\Local\\agy\\bin\\agy.exe', versions: ['1.5.14'] });
    await updates.check(); expect(runs[0]).toMatchObject({ args: ['update'] }); expect(runs[0].env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
  });
  it('says so when it is already up to date', async () => {
    const { updates, line } = setup(); await updates.check();
    expect(updateWords(line(), () => 'at 14:05')).toBe('Up to date, checked at 14:05');
  });
  it('skips an install it can’t tell, running nothing', async () => {
    const { updates, runs, line } = setup({ file: 'C:\\Tools\\claude.exe' }); await updates.check();
    expect(runs).toEqual([]); expect(updateWords(line(), String)).toBe('Not updated automatically: Trace can’t tell how it was installed.');
  });
});

describe('waiting for running channels and bots', () => {
  it('leaves an engine that runs in a channel or bot for the next check', async () => {
    const { updates, runs, line } = setup({ busy: () => true }); await updates.check();
    expect(runs).toEqual([]); expect(line().state).toBe('waiting');
  });
  it('leaves an engine the background runner kept running', async () => {
    const { updates, runs, line } = setup({ kept: ['claude'] }); await updates.check(); expect(runs).toEqual([]); expect(line().state).toBe('waiting');
  });
  it('waits for a start that slipped in just before the update was marked', async () => {
    let calls = 0; const { updates, runs, line } = setup({ busy: () => ++calls > 1 }); await updates.check();
    expect(runs).toEqual([]); expect(line().state).toBe('waiting');
  });
  it('refuses a new channel of the engine while it updates, and allows it again after', async () => {
    let finish!: (result: RunResult) => void; const { updates } = setup({ answers: () => new Promise((resolve) => { finish = resolve; }) });
    const checking = updates.check(); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(() => updates.refuse('claude')).toThrow(expect.objectContaining({ code: 'ENGINE_UPDATING' })); expect(() => updates.refuse('codex')).not.toThrow(); expect(updates.running).toBe(true);
    finish(ok()); await checking; expect(() => updates.refuse('claude')).not.toThrow(); expect(updates.running).toBe(false);
  });
});

describe('when it checks', () => {
  it('checks a few minutes after start and then every 6 hours, sooner after waiting, and not while the setting is off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const quiet = setup(); quiet.host.engineOn.mockReturnValue(false); quiet.updates.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1); expect(quiet.host.engineOn).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1); expect(quiet.host.engineOn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(EVERY_MS - 1); expect(quiet.host.engineOn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); expect(quiet.host.engineOn).toHaveBeenCalledTimes(6);
    quiet.updates.stop();
    const busy = setup({ busy: () => true }); busy.updates.start(); await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS); expect(busy.line().state).toBe('waiting');
    busy.host.find.mockClear(); await vi.advanceTimersByTimeAsync(RETRY_MS); expect(busy.host.find).toHaveBeenCalled(); busy.updates.stop();
    const off = setup({ automatic: false }); off.updates.start(); await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + EVERY_MS); expect(off.host.find).not.toHaveBeenCalled(); off.updates.stop();
  });
  it('never checks in a test’s Trace, also when asked to', async () => {
    const run = vi.fn(); const host = setup().host;
    const updates = new AgentUpdates(storage(), host, { run, disabled: true }); updates.start(); await updates.check();
    expect(host.find).not.toHaveBeenCalled(); expect(() => updates.execute({ action: 'cli-updates-run' })).toThrow(expect.objectContaining({ code: 'CLI_UPDATES_TEST' })); expect(updates.status().test).toBe(true);
  });
});

describe('failures', () => {
  it('records a busy file in plain words and tries again at the next check', async () => {
    let first = true; const { updates, runs, line } = setup({ answers: () => { if (first) { first = false; return { started: true, exitCode: 1, output: 'Error: EBUSY: resource busy or locked', timedOut: false }; } return ok(); } });
    await updates.check(); expect(line()).toMatchObject({ state: 'failed', reason: 'one of its files was in use' });
    expect(updateWords(line(), String)).toBe('Couldn\'t update: one of its files was in use. Trace tries again at the next check.');
    await updates.check(); expect(runs).toHaveLength(2); expect(line().state).toBe('current');
  });
  it('never throws out of a check, whatever goes wrong', async () => {
    const { updates, host, line } = setup(); host.find.mockRejectedValue(new Error('boom'));
    await expect(updates.check()).resolves.toBeUndefined(); expect(line()).toMatchObject({ state: 'failed', reason: 'something went wrong while checking' });
  });
  it('a version lookup that times out after a minute is not described with the update’s 10 minutes', async () => {
    const codexRoot = 'C:\\Users\\owner\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex';
    const { updates, runs, line } = setup({ engine: 'codex', executable: exe(`${codexRoot}\\vendor\\codex.exe`, { extraEnv: { CODEX_MANAGED_PACKAGE_ROOT: codexRoot } }), versions: ['codex-cli 0.177.4'], answers: () => ({ started: true, exitCode: null, output: '', timedOut: true }) });
    await updates.check(); expect(runs).toHaveLength(1); expect(runs[0].timeoutMs).toBe(60_000);
    expect(line()).toMatchObject({ state: 'failed', reason: 'the version check took longer than a minute' });
  });
  it('an installed CLI whose version check failed is not called missing', async () => {
    const { updates, host, runs, line } = setup(); await updates.check(); expect(line()).toMatchObject({ state: 'current', version: '2.1.339' });
    // As discovery answers when --version exits non-zero or times out: the program's path, and no executable.
    host.find.mockImplementation(async (name: CLIEngine) => ({ info: { ...info(name, null), executable: 'C:\\Users\\owner\\.local\\bin\\claude.exe', error: 'CLI version/help check failed or timed out.' }, executable: null }));
    await updates.check(); expect(runs).toHaveLength(1);
    expect(line()).toMatchObject({ state: 'failed', version: '2.1.339', reason: 'it did not answer a version check' });
    // As discovery answers for an npm shim on PATH whose package cannot be read: no path at all, and its error code.
    host.find.mockImplementation(async (name: CLIEngine) => ({ info: { ...info(name, null), error: 'Cannot resolve claude\'s npm launcher.' }, executable: null, code: 'UNSUPPORTED_WINDOWS_SHIM' }));
    await updates.check(); expect(runs).toHaveLength(1);
    expect(line()).toMatchObject({ state: 'failed', version: '2.1.339', reason: 'its npm launcher could not be read' });
    // Not found at all is still missing.
    host.find.mockImplementation(async (name: CLIEngine) => ({ info: info(name, null), executable: null }));
    await updates.check(); expect(updateWords(line(), String)).toBe('Not installed on this computer.');
  });
  it('says why in plain words', () => {
    expect(failureReason({ started: true, exitCode: 1, output: 'npm error code ENOTFOUND', timedOut: false })).toBe('there was no network connection');
    expect(failureReason({ started: true, exitCode: 1, output: 'EPERM: operation not permitted, rename', timedOut: false })).toBe('Trace wasn’t allowed to change its files');
    expect(failureReason({ started: true, exitCode: null, output: '', timedOut: true })).toBe('it took longer than 10 minutes, so it was stopped');
    expect(failureReason({ started: false, exitCode: null, output: '', timedOut: false })).toBe('it could not be started');
  });
  it('keeps the lines for the next start', async () => {
    const root = storage(); const first = setup(); const saved = new AgentUpdates(root, first.host, { run: async () => ok(), facts: windowsFacts() }); await saved.check();
    expect(new AgentUpdates(root, first.host).status().agents.find((item: AgentUpdateLine) => item.engine === 'claude')?.state).toBe('current');
  });
});

describe('running an update', () => {
  it('starts it hidden, with no shell, and closes its input', async () => {
    const result = await runHidden('C:\\Users\\owner\\.local\\bin\\claude.exe', ['update'], { cwd: os.tmpdir(), env: { PATH: '' }, timeoutMs: 1000 });
    expect(spawned).toEqual([expect.objectContaining({ file: 'C:\\Users\\owner\\.local\\bin\\claude.exe', args: ['update'], options: expect.objectContaining({ windowsHide: true }) })]);
    expect(spawned[0].options.shell).toBeUndefined(); expect(result).toMatchObject({ started: true, exitCode: 0, timedOut: false });
  });
  it('stops the whole process tree at the time limit', async () => {
    let exit!: (event: { exitCode: number }) => void; const child = { onData: vi.fn(), onStderr: vi.fn(), onExit: (listener: typeof exit) => { exit = listener; }, end: vi.fn() };
    const stop = vi.fn(async () => { exit({ exitCode: 1 }); return false; });
    const result = await runHidden('codex', [], { cwd: os.tmpdir(), env: {}, timeoutMs: 5 }, () => child as never, stop as never);
    expect(stop).toHaveBeenCalledTimes(1); expect(child.end).toHaveBeenCalled(); expect(result).toMatchObject({ timedOut: true, exitCode: null });
  });
});

describe('the window’s requests', () => {
  it('takes no program, path or arguments: Update now runs only what discovery found', async () => {
    const { updates, runs } = setup();
    for (const payload of [{ action: 'cli-updates-run', file: 'C:\\Windows\\System32\\calc.exe' }, { action: 'cli-updates-run', args: ['--evil'] }, { action: 'cli-updates', engine: 'claude' }, { action: 'cli-updates-other' }])
      expect(() => updates.execute(payload)).toThrow();
    expect(runs).toEqual([]);
    expect(updates.execute({ action: 'cli-updates-run' }).checking).toBe(true);
    await vi.waitFor(() => expect(runs).toHaveLength(1)); expect(runs[0]).toMatchObject({ file: 'C:\\Users\\owner\\.local\\bin\\claude.exe', args: ['update'] });
  });
});
