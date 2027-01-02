import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import type { SessionEvent } from '../../../shared/ipc';
import type { ChatEnvelope, ChatEvent } from '../../../shared/chat';
import { SUBMIT_DELAY_MS, submitDelay, type ChannelConfig, type CLIEngine } from '../../../shared/types';
import { spawnChatProcess } from '../chat/chat-process';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { BOT_CHAT_LIMIT, withInstructions } from '../../../shared/bot-chat';
import { roomDirectMessage, roomHandedMessage, roomHead } from '../../../shared/bot-room';
import { HERMES_STEER } from '../../../shared/hermes';
import { exitTail, HIGH_WATER, HOST_OWNER, isWithinDirectory, LOW_WATER, PtyManager, shellProgram, sideDeclined, suspendsAgent, type HeldMeta, type HeldRun, type HeldTerminals, type NotedChat } from './pty-manager';
import type { IPtyForkOptions } from 'node-pty';
import type { ChatProcess } from '../chat/chat-process';
import { decodeJournal, Journal, JOURNAL_BYTES } from '../runner/journal';
import { SEED } from '../chat/chat-tape';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILD_RULES, PRINT_RULE } from '../../../shared/bot-channel';
import { joinFiles } from '../../../shared/attached-files';
import type { DiscoveredEngine } from './discovery';
import { AUTH_TIMED_OUT } from './auth-status';
import { canSymlink } from '../hub/symlink.fixture';
import { Drafts } from './drafts';
import { ChannelTools } from './channel-tools';
import { execFileSync } from 'node:child_process';
import { TableCopies } from '../repository/table-copies';
import { WorktreeService } from '../repository/worktrees';

class FakePty {
  pid = 99999999;
  data: (value: string) => void = () => {};
  exit: (value: { exitCode: number; signal?: number }) => void = () => {};
  write = vi.fn();
  resize = vi.fn();
  kill = vi.fn(() => { queueMicrotask(() => this.exit({ exitCode: 0 })); });
  pause = vi.fn(); resume = vi.fn();
  onData = (listener: typeof this.data) => { this.data = listener; return { dispose() {} }; };
  onExit = (listener: typeof this.exit) => { this.exit = listener; return { dispose() {} }; };
}

const engines = (engine: CLIEngine): DiscoveredEngine => ({ info: { engine, available: true, executable: '/fixture', version: '2.1.296', supportsModel: true, supportsConfig: true, supportsNoDaemon: false, error: null }, executable: { file: '/fixture', prefixArgs: [], extraEnv: {}, displayPath: '/fixture' } });
const request = (sessionId = 'session-one') => ({ sessionId, cwd: process.cwd(), config: { engine: 'codex' as const, model: '', reasoningEffort: null }, cols: 80, rows: 24 });
const managers: PtyManager[] = [];
afterEach(async () => { await Promise.all(managers.splice(0).map((manager) => manager.dispose())); });
function fixture(discover = async (engine: CLIEngine) => engines(engine)) {
  const processes: FakePty[] = [];
  const events: SessionEvent[] = [];
  const spawn = vi.fn(() => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; });
  const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover, environment: () => ({ PATH: '/bin', HUB_FIXTURE: 'inherited' }) });
  managers.push(manager);
  return { manager, processes, events, spawn };
}

describe('PTY lifecycle and IPC ownership', () => {
  it('never runs one conversation in two tiles at once, also while the first is still starting', async () => {
    const { manager } = fixture(async (engine) => { const found = engines(engine); found.info.supportsResume = true; return found; }); const resumeId = '44444444-4444-4444-8444-444444444444';
    const resumed = (sessionId: string) => ({ ...request(sessionId), config: { ...request(sessionId).config, resumeId } });
    const first = manager.start(1, resumed('tile-a'));
    // Still starting: the second tile is refused at once.
    await expect(manager.start(1, resumed('tile-b'))).rejects.toMatchObject({ code: 'RESUME_BUSY' });
    const started = await first.then(() => true, () => false);
    // Running: still refused.
    if (started) await expect(manager.start(1, resumed('tile-c'))).rejects.toMatchObject({ code: 'RESUME_BUSY' });
    expect(started).toBe(true);
  });
  it('binds concurrent Claude sessions to their selected profile environments before discovery and spawning', async () => {
    const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => new FakePty() as unknown as IPty);
    const discover = vi.fn(async (engine: CLIEngine, _env?: Record<string, string>) => { const result = engines(engine); result.info.authentication = { state: 'authenticated', checkedAt: new Date().toISOString(), message: 'Profile authenticated.' }; return result; });
    const profileEnvironment = vi.fn((base: Record<string, string>, id?: string) => id ? { PATH: base.PATH, CLAUDE_CONFIG_DIR: '/profiles/' + id } : base);
    const manager = new PtyManager(() => {}, { spawn, discover, profileEnvironment, environment: () => ({ PATH: '/bin', ANTHROPIC_API_KEY: 'inherited' }), stopDependencies: { platform: 'linux', signalGroup: () => {} } });
    managers.push(manager);
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    await Promise.all(ids.map((id, index) => manager.start(7, { ...request('profile-' + index), config: { engine: 'claude', accountProfileId: id, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } })));
    expect(manager.usesProfile(ids[0])).toBe(true); expect(manager.usesProfile(ids[1])).toBe(true);
    expect(discover.mock.calls.map((call) => call[1]?.CLAUDE_CONFIG_DIR).sort()).toEqual(ids.map((id) => '/profiles/' + id).sort());
    expect(spawn.mock.calls.map((call) => (call[2] as { env: Record<string, string> }).env.CLAUDE_CONFIG_DIR).sort()).toEqual(ids.map((id) => '/profiles/' + id).sort());
    for (const call of spawn.mock.calls) expect((call[2] as { env: Record<string, string> }).env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });
  it('requires a verified profile login before starting so sign-in output cannot enter coding history', async () => {
    const spawn = vi.fn();
    const manager = new PtyManager(() => {}, { spawn, discover: async (engine) => engines(engine), profileEnvironment: (base) => base });
    managers.push(manager);
    await expect(manager.start(7, { ...request(), config: { engine: 'claude', accountProfileId: '11111111-1111-4111-8111-111111111111', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } })).rejects.toMatchObject({ code: 'PROFILE_LOGIN_REQUIRED' });
    expect(spawn).not.toHaveBeenCalled();
  });
  it('asks for the sign-in probes only for a named profile, and says so when they timed out', async () => {
    const options: unknown[] = [];
    const discover = vi.fn(async (engine: CLIEngine, _env?: Record<string, string>, option?: { authentication?: boolean }) => { options.push(option); const result = engines(engine); result.info.authentication = { state: 'unknown', checkedAt: new Date().toISOString(), message: AUTH_TIMED_OUT }; return result; });
    const manager = new PtyManager(() => {}, { spawn: () => new FakePty() as unknown as IPty, discover, profileEnvironment: (base) => base, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} } }); managers.push(manager);
    await manager.start(7, request());
    await expect(manager.start(7, { ...request('profiled'), config: { engine: 'claude', accountProfileId: '11111111-1111-4111-8111-111111111111', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } })).rejects.toMatchObject({ code: 'PROFILE_LOGIN_REQUIRED', message: expect.stringContaining('in time') });
    expect(options).toEqual([{ authentication: false }, { authentication: true }]);
  });
  it('refuses a channel of an engine that is updating, and counts its starting and running runs as using it', async () => {
    let updating: string | null = 'codex'; let release!: () => void; const environment = () => new Promise<Record<string, string>>((resolve) => { release = () => resolve({ PATH: '/bin' }); });
    const manager = new PtyManager(() => {}, { spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment, refuseStart: (engine) => { if (engine === updating) throw Object.assign(new Error('Codex is updating.'), { code: 'ENGINE_UPDATING' }); }, stopDependencies: { platform: 'linux', signalGroup: () => {} } }); managers.push(manager);
    await expect(manager.start(7, request())).rejects.toMatchObject({ code: 'ENGINE_UPDATING' }); expect(manager.usesEngine('codex')).toBe(false);
    updating = null; const started = manager.start(7, request());
    expect(manager.usesEngine('codex')).toBe(true); expect(manager.usesEngine('claude')).toBe(false);
    await vi.waitFor(() => expect(release).toBeTypeOf('function')); release(); await started; expect(manager.usesEngine('codex')).toBe(true);
  });
  it('waits for beforeLaunch before preparing an agent launch, but never fails or hangs a start for it', async () => {
    const order: string[] = []; let finish!: () => void;
    const prepareLaunch = vi.fn(() => { order.push('prepare'); });
    const make = (beforeLaunch: (cwd: string) => Promise<unknown>, beforeLaunchMilliseconds?: number) => { const manager = new PtyManager(() => {}, { spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, prepareLaunch, beforeLaunch, beforeLaunchMilliseconds }); managers.push(manager); return manager; };
    const waiting = make(async (cwd) => { order.push('before ' + (cwd === fs.realpathSync(process.cwd()))); await new Promise<void>((resolve) => { finish = resolve; }); order.push('synced'); });
    const started = waiting.start(1, request('waits'));
    await vi.waitFor(() => expect(order).toHaveLength(1), 5000); await new Promise((resolve) => setTimeout(resolve, 20)); expect(order).toEqual(['before true']);
    finish(); await started; expect(order).toEqual(['before true', 'synced', 'prepare']);
    await expect(make(async () => { throw new Error('Drive offline'); }).start(1, request('fails'))).resolves.toMatchObject({ sessionId: 'fails' });
    await expect(make(() => new Promise(() => {}), 10).start(1, request('hangs'))).resolves.toMatchObject({ sessionId: 'hangs' });
  });
  it('reads Windows\' sudo setting without blocking, for Terminal channels only, and only where sudo.exe exists', async () => {
    const withSudo = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-sudo-')); const withoutSudo = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-nosudo-'));
    fs.mkdirSync(path.join(withSudo, 'System32')); fs.writeFileSync(path.join(withSudo, 'System32', 'sudo.exe'), '');
    try {
      let systemRoot = withSudo; const sudoMode = vi.fn(async () => 3); const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => new FakePty() as unknown as IPty);
      const manager = new PtyManager(() => {}, { spawn, sudoMode, discover: async (engine) => engines(engine), environment: async () => ({ PATH: '/bin', SystemRoot: systemRoot }), stopDependencies: { platform: 'linux', signalGroup: () => {} } }); managers.push(manager);
      await manager.start(1, request('agent')); expect(sudoMode).not.toHaveBeenCalled();
      await manager.start(1, { sessionId: 'shell', cwd: process.cwd(), config: { engine: 'shell' }, cols: 80, rows: 24 });
      expect(sudoMode).toHaveBeenCalledTimes(process.platform === 'win32' ? 1 : 0);
      if (process.platform === 'win32') expect(spawn.mock.calls.at(-1)?.[0]).toBe(path.win32.join(withSudo, 'System32', 'sudo.exe'));
      // Windows 10 and older Windows 11 have no sudo.exe: no reg.exe run for a setting that cannot apply.
      systemRoot = withoutSudo; sudoMode.mockClear();
      await manager.start(1, { sessionId: 'shell-two', cwd: process.cwd(), config: { engine: 'shell' }, cols: 80, rows: 24 });
      expect(sudoMode).not.toHaveBeenCalled();
    } finally { fs.rmSync(withSudo, { recursive: true, force: true }); fs.rmSync(withoutSudo, { recursive: true, force: true }); }
  });
  it('rejects named profiles when host profile storage is unavailable instead of using the default account', async () => {
    const { manager, spawn } = fixture();
    await expect(manager.start(7, { ...request(), config: { engine: 'claude', accountProfileId: '11111111-1111-4111-8111-111111111111', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } })).rejects.toMatchObject({ code: 'PROFILE_STORAGE' });
    expect(spawn).not.toHaveBeenCalled();
  });
  it('tells the owner a Claude terminal run moved to another conversation, and nothing for Codex, unknown or ended runs', async () => {
    const { manager, processes, events } = fixture();
    const claude = await manager.start(7, { ...request('claude-one'), config: { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } });
    const codex = await manager.start(7, request('codex-one')); const id = 'c4ea72c5-0000-4000-8000-000000000000';
    manager.notifyConversation(claude.runId, id); manager.notifyConversation(codex.runId, id); manager.notifyConversation('missing', id);
    expect(events.filter((event) => event.type === 'conversation')).toEqual([{ type: 'conversation', sessionId: 'claude-one', runId: claude.runId, conversationId: id }]);
    processes[0].exit({ exitCode: 0 });
    manager.notifyConversation(claude.runId, id); expect(events.filter((event) => event.type === 'conversation')).toHaveLength(1);
  });
  it('starts a cut exit diagnostic at a whole line', () => {
    // Short output is kept whole.
    expect(exitTail('SIZE:85x30\r\nError: invalid model\r\n')).toBe('SIZE:85x30\r\nError: invalid model');
    // What Codex sends as it exits, before its error: nothing of it is left in front of the error.
    expect(exitTail('\x1b[<1u\x1b[<1u\x1b[<u\x1b[>4;0m\x1b[0 qError: account/read failed (code -32603)\r\n\x1b[0 q')).toBe('Error: account/read failed (code -32603)');
    // The raw tail (8,192 characters) was cut inside "SIZE:85x30": the fragment before the first line break goes.
    const raw = '5x30\r\n' + '\x1b[0m'.repeat(2038) + 'SIZE:85x13\r\nError: invalid model\r\n';
    expect(raw).toHaveLength(8192); expect(exitTail(raw)).toBe('SIZE:85x13\r\nError: invalid model');
    // The 2,000-character cut falls inside a line: the text starts at the next one and stays within the limit.
    const long = exitTail('a line of output 123\n'.repeat(150) + 'Error: invalid model');
    expect(long.length).toBeLessThanOrEqual(2000); expect(long.startsWith('a line of output 123\n')).toBe(true); expect(long.endsWith('Error: invalid model')).toBe(true);
    // One long line without a break is kept: there is no whole line to start at.
    expect(exitTail('x'.repeat(9000))).toHaveLength(2000);
  });
  it('retains a bounded ANSI-free failure diagnostic even when the CLI clears its alternate screen', async () => {
    const { manager, processes, events } = fixture(); const run = await manager.start(7, request());
    processes[0].data('\x1b[?1049hError: invalid model\x1b[?1049l'); processes[0].exit({ exitCode: 1 });
    expect(events.find((event) => event.type === 'exit')).toMatchObject({ runId: run.runId, exitCode: 1, diagnostic: 'CLI exited with code 1.\nError: invalid model' });
  });
  it('names the account of a sign-in error, on the last line of what a CLI printed before it quit', async () => {
    const processes: FakePty[] = []; const events: SessionEvent[] = []; const asked: unknown[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: () => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; }, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }),
      nameAccount: (error, run) => { asked.push(run.engine); return `${error} [Work]`; } });
    managers.push(manager);
    await manager.start(7, request()); processes[0].data('Error\nNot logged in'); processes[0].exit({ exitCode: 1 });
    expect(events.find((event) => event.type === 'exit')).toMatchObject({ diagnostic: 'CLI exited with code 1.\nError\nNot logged in [Work]' }); expect(asked).toEqual(['codex']);
  });
  it('keeps Ctrl+Z from an agent on a Mac or Linux, which would stop it with no shell to bring it back', async () => {
    for (const engine of ['claude', 'codex', 'gemini', 'custom'] as const) for (const platform of ['darwin', 'linux'] as const) { expect(suspendsAgent(engine, '', platform)).toBe(true); expect(suspendsAgent(engine, '', platform)).toBe(true); }
    // A Terminal channel has its shell; Windows has no such stop; a paste or other typing that holds the byte goes as it is.
    expect(suspendsAgent('shell', '', 'darwin')).toBe(false); expect(suspendsAgent('claude', '', 'win32')).toBe(false);
    expect(suspendsAgent('claude', 'a', 'darwin')).toBe(false); expect(suspendsAgent('claude', '', 'darwin')).toBe(false);
    const { manager, processes } = fixture(); const run = await manager.start(7, request());
    manager.write(7, { ...runReference(run), data: '' }); manager.writeRemote(runReference(run), ''); manager.write(7, { ...runReference(run), data: 'x' });
    expect(processes[0].write.mock.calls.map(([data]) => data)).toEqual(process.platform === 'win32' ? ['', '', 'x'] : ['x']);
  });
  it('counts only an Enter typed on a phone as answering a prompt: an arrow or Tab there only moves the choice', async () => {
    const { manager, events } = fixture(); const run = await manager.start(7, request()); const answered = () => events.filter((event) => event.type === 'answered').length;
    for (const key of ['\x1b[B', '\t', '\x1b[A']) manager.writeRemote(runReference(run), key);
    expect(answered()).toBe(0);
    manager.writeRemote(runReference(run), '\r'); expect(answered()).toBe(1);
  });
  it('lets a request held behind an approval go once the screen shows it declined (Esc), and not on an arrow key', async () => {
    // Wired as main.ts wires them: the drafts gate is open while channel tools see no waiting, and an `answered` retries it.
    const { manager, processes, events } = fixture(); const run = await manager.start(7, request()); const typed: string[] = [];
    const tools = new ChannelTools({ enabled: () => false, channels: () => [], sessionOf: () => null, replies: () => [], send: async () => undefined });
    const drafts = new Drafts({ deliver: async (_sessionId, text) => { typed.push(text); }, ready: (sessionId) => !tools.waitingOf(sessionId) });
    let seen = 0; const pump = () => { for (const event of events.slice(seen)) { tools.onSessionEvent(event); if (event.type === 'answered' || event.type === 'started') drafts.retry(event.sessionId); } seen = events.length; };
    const draw = (lines: string[]) => processes[0].data(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
    const form = ['› run the tests', 'Allow command?', '  1. Yes', '  2. No', 'Press enter to confirm or esc to cancel'];
    draw(form); await vi.waitFor(() => { pump(); expect(tools.waitingOf(run.sessionId)).not.toBeNull(); }, { timeout: 4000, interval: 100 });
    // A task send (submitSession) while it asks is held: its Enter would answer the approval.
    expect(await drafts.send(run.sessionId, 'next task')).toBe('held');
    // An arrow key only moves the choice: the form is still there, nothing goes in.
    manager.write(7, { ...runReference(run), data: '\x1b[B' }); draw(form); await new Promise((resolve) => setTimeout(resolve, 1600)); pump();
    expect(typed).toEqual([]); expect(drafts.held(run.sessionId)).toBe(1);
    // Declined with Esc: no hook reports it, but the idle input box is back.
    manager.write(7, { ...runReference(run), data: '\x1b' }); draw(['─'.repeat(80), '› Ask Codex to do anything', '─'.repeat(80), '  ? for shortcuts']);
    await vi.waitFor(() => { pump(); expect(typed).toEqual(['next task']); }, { timeout: 4000, interval: 100 });
    expect(tools.waitingOf(run.sessionId)).toBeNull();
  }, 12_000);
  it('ends the turn once a declined approval leaves the run quiet, so the next Enter starts a turn (Undo)', async () => {
    const { manager, processes, events } = fixture(); const run = await manager.start(7, request());
    const draw = (title: string, lines: string[]) => processes[0].data(`\x1b]0;${title}\x07\x1b[2J\x1b[H${lines.join('\r\n')}`);
    const keep = async (title: string, lines: string[], ms: number) => { for (let at = 0; at < ms; at += 300) { draw(title, lines); await new Promise((resolve) => setTimeout(resolve, 300)); } };
    await keep('⠋ codex', ['› run the tests', '• Working'], 1800); expect(manager.midTurn(run.sessionId)).toBe(true);
    await keep('codex', ['› run the tests', 'Allow command?', '  1. Yes', '  2. No', 'Press enter to confirm or esc to cancel'], 1800);
    await keep('codex', ['─'.repeat(80), '› Ask Codex to do anything', '─'.repeat(80), '  ? for shortcuts'], 1800);
    expect(events.some((event) => event.type === 'answered')).toBe(true); expect(manager.midTurn(run.sessionId)).toBe(true);
    await vi.waitFor(() => expect(events.some((event) => event.type === 'answered' && event.finished)).toBe(true), { timeout: 12_000, interval: 200 });
    expect(manager.midTurn(run.sessionId)).toBe(false);
  }, 25_000);
  it('still ends the turn when the screen goes on being drawn for a while after the form closed, and not while it asks again', async () => {
    const { manager, processes, events } = fixture(); const run = await manager.start(7, request());
    const draw = (title: string, lines: string[]) => processes[0].data(`\x1b]0;${title}\x07\x1b[2J\x1b[H${lines.join('\r\n')}`);
    const keep = async (title: string, lines: string[], ms: number) => { for (let at = 0; at < ms; at += 300) { draw(title, lines); await new Promise((resolve) => setTimeout(resolve, 300)); } };
    const form = ['› run the tests', 'Allow command?', '  1. Yes', '  2. No', 'Press enter to confirm or esc to cancel']; const idle = ['─'.repeat(80), '› Ask Codex to do anything', '─'.repeat(80), '  ? for shortcuts'];
    const ended = () => events.some((event) => event.type === 'answered' && event.finished); const asks = () => events.filter((event) => event.type === 'attention').length;
    await keep('⠋ codex', ['› run the tests', '• Working'], 1800); await keep('codex', form, 1800); await vi.waitFor(() => expect(asks()).toBe(1), { timeout: 4000 });
    // Drawn for longer than the half second the quiet may lack, then a second question: a turn that asks has not ended.
    await keep('codex', idle, 3000); await keep('codex', form, 1800); await vi.waitFor(() => expect(asks()).toBe(2), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 9500)); expect(ended()).toBe(false); expect(manager.midTurn(run.sessionId)).toBe(true);
    await keep('codex', idle, 3000); await vi.waitFor(() => expect(ended()).toBe(true), { timeout: 15_000, interval: 200 });
    expect(manager.midTurn(run.sessionId)).toBe(false);
  }, 45_000);
  it('types a request from the window as a bracketed paste when its terminal saw one asked for, and only into that window\'s own terminal', async () => {
    const { manager, processes } = fixture();
    const shell = await manager.start(7, { sessionId: 'shell-submit', cwd: process.cwd(), config: { engine: 'shell' }, cols: 80, rows: 24 });
    expect(() => manager.ownTerminal(7, runReference(shell))).not.toThrow();
    expect(() => manager.ownTerminal(8, runReference(shell))).toThrow(/stale/);
    // No screen of its own (not Claude Code or Codex): the window's terminal says how to type it.
    // A paste end inside the text cannot end the paste early and type the rest as keys: it loses its ESC, as does one
    // split around another (taking the inner mark out whole would join the outer one) and one after several ESCs.
    await manager.submitRemote(runReference(shell), 'one\ntwo \x1b[201~ echo \x1b[20\x1b[201~1~typed\x1b\x1b[200~', true);
    expect(processes[0].write.mock.calls.map(([data]) => data)).toEqual(['\x1b[200~one\ntwo [201~ echo \x1b[20[201~1~typed[200~\x1b[201~', '\r']);
    // Typed as keys, a long request waits longer for its Enter (a 4,000-character one stayed in Codex's prompt after 200 ms).
    expect(submitDelay('x'.repeat(4000), false)).toBeGreaterThanOrEqual(1100); expect(submitDelay('x'.repeat(4000), true)).toBe(SUBMIT_DELAY_MS);
    // Codex keeps its own screen, which has not seen bracketed paste asked for: it is believed over the window.
    const codex = await manager.start(7, request()); await manager.submitRemote(runReference(codex), 'fix it', true);
    expect(processes[1].write.mock.calls.map(([data]) => data)).toEqual(['fix it', '\r']);
    // A long request goes in pieces of 16 KB at most, in order, then Enter.
    processes[1].write.mockClear(); const long = 'y'.repeat(40 * 1024); await manager.submitRemote(runReference(codex), long);
    const written = processes[1].write.mock.calls.map(([data]) => data as string);
    expect(written.slice(0, -1).map((piece) => piece.length)).toEqual([16384, 16384, 8192]); expect(written.slice(0, -1).join('')).toBe(long); expect(written.at(-1)).toBe('\r');
  });
  it('routes input/resize and flushes the last output before exit', async () => {
    const { manager, processes, events, spawn } = fixture();
    const run = await manager.start(7, request());
    expect(spawn.mock.calls[0]).toBeDefined();
    manager.write(7, { ...runReference(run), data: 'hello\r' });
    manager.resize(7, { ...runReference(run), cols: 120, rows: 40 });
    expect(processes[0].write).toHaveBeenCalledWith('hello\r');
    expect(processes[0].resize).toHaveBeenCalledWith(120, 40);
    processes[0].data('last-output');
    await manager.stop(7, runReference(run));
    expect(events.map((event) => event.type)).toEqual(['started', 'data', 'exit']);
    expect(events[1]).toMatchObject({ data: 'last-output', runId: run.runId });
  });
  it('sends output drawn at the old size before resizing, so every follower sees it first', async () => {
    const { manager, processes, events } = fixture();
    const run = await manager.start(7, request());
    processes[0].data('drawn-at-80');
    expect(events.map((event) => event.type)).toEqual(['started']);
    manager.resize(7, { ...runReference(run), cols: 120, rows: 40 });
    expect(events.at(-1)).toMatchObject({ type: 'data', data: 'drawn-at-80' });
  });

  it('treats a resize in the moment between a CLI ending and node-pty reporting it as harmless', async () => {
    const { manager, processes } = fixture(); const run = await manager.start(7, request());
    processes[0].resize.mockImplementation(() => { throw new Error('Cannot resize a pty that has already exited'); });
    expect(() => manager.resize(7, { ...runReference(run), cols: 100, rows: 30 })).toThrow('could not be resized');
    Object.assign(processes[0], { _agent: { exitCode: 0 } });
    expect(() => manager.resize(7, { ...runReference(run), cols: 100, rows: 30 })).not.toThrow();
    expect(() => manager.resizeRemote(runReference(run), 50, 20)).not.toThrow();
  });
  it('counts a folder as in use only for launches starting in it', async () => {
    let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
    const { manager } = fixture(async (engine) => { await gate; return engines(engine); });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pending-')); const inside = path.join(root, 'project'); fs.mkdirSync(inside);
    try {
      const start = manager.start(7, { ...request(), cwd: inside });
      expect(manager.usesDirectory(root)).toBe(true); expect(manager.usesDirectory(path.join(os.tmpdir(), 'hub-elsewhere'))).toBe(false);
      release(); await start;
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('rejects input from another owner and stale references after restart', async () => {
    const { manager } = fixture();
    const first = await manager.start(7, request());
    expect(() => manager.write(8, { ...runReference(first), data: 'bad' })).toThrow('stale');
    await manager.stop(7, runReference(first));
    const second = await manager.start(7, request());
    expect(second.runId).not.toBe(first.runId);
    expect(() => manager.write(7, { ...runReference(first), data: 'bad' })).toThrow('stale');
    await expect(manager.stop(7, runReference(first))).rejects.toThrow('stale');
  });
  it('reserves pending launches and enforces the process limit under concurrency', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { manager } = fixture(async (engine) => { await gate; return engines(engine); });
    const starts = Array.from({ length: MAX_CHANNELS }, (_, index) => manager.start(7, request(`session-${index}`)));
    await expect(manager.start(7, request('one-more'))).rejects.toThrow(`At most ${MAX_CHANNELS}`);
    await expect(manager.start(7, request('session-0'))).rejects.toThrow('already');
    release();
    await Promise.all(starts);
  });
  it('gives bots’ chats the host runs (HOST_OWNER) an allowance of their own beside the channels, and a reload of a window never stops them', async () => {
    const { manager } = fixture();
    const bots = await Promise.all(Array.from({ length: BOT_CHAT_LIMIT }, (_, index) => manager.start(HOST_OWNER, request(`bot-${index}`))));
    await expect(manager.start(HOST_OWNER, request('bot-more'))).rejects.toMatchObject({ code: 'BOT_CHAT_LIMIT' });
    // The channels still have all of theirs.
    await Promise.all(Array.from({ length: MAX_CHANNELS }, (_, index) => manager.start(7, request(`channel-${index}`))));
    await expect(manager.start(7, request('channel-more'))).rejects.toMatchObject({ code: 'SESSION_LIMIT' });
    // The window may stop the host's run (the Bots page draws it); its own reload stops only its own runs.
    await manager.stopOwner(7); expect(manager.running().filter((run) => run.sessionId.startsWith('bot-'))).toHaveLength(BOT_CHAT_LIMIT);
    await manager.stop(7, { sessionId: bots[0].sessionId, runId: bots[0].runId }); expect(manager.running().some((run) => run.sessionId === 'bot-0')).toBe(false);
    await manager.start(HOST_OWNER, request('bot-more'));
  });
  it('cancels a pending launch when its renderer closes, before spawning anything', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { manager, spawn } = fixture(async (engine) => { await gate; return engines(engine); });
    const start = manager.start(7, request());
    const rejected = expect(start).rejects.toThrow('cancelled');
    await manager.stopOwner(7);
    release();
    await rejected;
    expect(spawn).not.toHaveBeenCalled();
  });
  it('does not spawn for bad directories or invalid input payloads', async () => {
    const { manager, spawn } = fixture();
    await expect(manager.start(7, { ...request(), cwd: 'relative' })).rejects.toThrow('absolute');
    await expect(manager.start(7, { ...request(), cwd: process.cwd() + '/does-not-exist' })).rejects.toThrow('accessible');
    expect(spawn).not.toHaveBeenCalled();
    const run = await manager.start(7, request());
    expect(() => manager.write(7, { ...runReference(run), data: 'x'.repeat(65537) })).toThrow('Invalid');
  });
});
function runReference(run: { sessionId: string; runId: string }) { return { sessionId: run.sessionId, runId: run.runId }; }

it('keeps Claude lifecycle owned and resolves exit even if native event delivery throws', async () => {
 const pty=new FakePty(); const failures=vi.fn();
 const manager=new PtyManager(()=>{throw new Error('Destroyed renderer fixture');},{spawn:()=>pty as unknown as IPty,discover:async engine=>engines(engine),onEventError:failures,stopDependencies:{platform:'linux',signalGroup:()=>{}}});managers.push(manager);
 const config={engine:'claude' as const,model:'',thinking:{budget_tokens:null},tokenLimits:{maxOutputTokens:null,maxSessionTokens:null}};
 await expect(manager.start(7,{...request(),config})).resolves.toMatchObject({engine:'claude'});
 expect(()=>{pty.data('last output');pty.exit({exitCode:0});}).not.toThrow();expect(manager.hasSessions).toBe(false);expect(failures).toHaveBeenCalled();await manager.dispose();
});

describe('worktree in-use detection', () => {
  it('treats sessions in subfolders as inside the directory, and its parent or a sibling as outside', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-within-')); const tree = path.join(root, 'tree');
    try {
      fs.mkdirSync(path.join(tree, 'packages', 'web'), { recursive: true });
      expect(isWithinDirectory(tree, tree)).toBe(true); expect(isWithinDirectory(tree, path.join(tree, 'packages', 'web'))).toBe(true);
      expect(isWithinDirectory(tree, root)).toBe(false); expect(isWithinDirectory(tree, tree + '-sibling')).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  // Creating the link needs Developer Mode (or an elevated session) on Windows.
  it.skipIf(!canSymlink)('treats sessions reached through a symbolic link as inside the directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-within-')); const tree = path.join(root, 'tree');
    try {
      fs.mkdirSync(path.join(tree, 'packages'), { recursive: true }); fs.symlinkSync(tree, path.join(root, 'link'));
      expect(isWithinDirectory(tree, path.join(root, 'link', 'packages'))).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('signalled exits', () => {
  it('reports a CLI killed by a signal as a failure', async () => {
    const { manager, processes, events } = fixture(); const run = await manager.start(1, request());
    processes[0].exit({ exitCode: 0, signal: 9 });
    expect(events.find((event) => event.type === 'exit')).toMatchObject({ runId: run.runId, exitCode: 137, signal: 9 });
    expect((events.find((event) => event.type === 'exit') as { diagnostic?: string }).diagnostic).toContain('code 137');
  });
});

describe('launches that fail to start', () => {
  it('release what was prepared for them, and nothing for a run that started', async () => {
    const abandonLaunch = vi.fn(); const prepareLaunch = vi.fn();
    const spawn = vi.fn(() => { throw new Error('spawn failed'); });
    const manager = new PtyManager(() => {}, { spawn: spawn as never, discover: async (engine) => engines(engine), prepareLaunch, abandonLaunch, environment: () => ({ PATH: '/bin' }) }); managers.push(manager);
    await expect(manager.start(1, request())).rejects.toMatchObject({ code: 'PTY_START_FAILED' });
    expect(abandonLaunch).toHaveBeenCalledTimes(1); expect(abandonLaunch.mock.calls[0][0]).toBe(prepareLaunch.mock.calls[0][0]);
    const working = fixture(); const release = vi.fn(); (working.manager as unknown as { dependencies: { abandonLaunch: () => void } }).dependencies.abandonLaunch = release;
    await working.manager.start(1, request('session-two')); expect(release).not.toHaveBeenCalled();
  });
});

describe('Terminal channels', () => {
  it('run the login shell in the channel folder without agent discovery, usage, rules or memory', async () => {
    const discover = vi.fn(async (engine: CLIEngine) => engines(engine));
    const prepareLaunch = vi.fn(); const onStarted = vi.fn();
    const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => new FakePty() as unknown as IPty);
    const events: SessionEvent[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { spawn, discover, prepareLaunch, onStarted, environment: () => ({ PATH: '/bin', SHELL: process.execPath }), stopDependencies: { platform: 'linux', signalGroup: () => {} } });
    managers.push(manager);
    const session = await manager.start(1, { sessionId: 'shell-one', cwd: process.cwd(), config: { engine: 'shell' }, cols: 80, rows: 24 });
    expect(session).toMatchObject({ engine: 'shell', cwd: fs.realpathSync(process.cwd()) });
    expect(discover).not.toHaveBeenCalled(); expect(prepareLaunch).not.toHaveBeenCalled(); expect(onStarted).not.toHaveBeenCalled();
    const [file, args, options] = spawn.mock.calls[0];
    if (process.platform !== 'win32') { expect(file).toBe(process.execPath); expect(args).toEqual(['-l']); }
    expect(options).toMatchObject({ cwd: fs.realpathSync(process.cwd()), env: { PATH: '/bin', TERM: 'xterm-256color' } });
    expect(events[0]).toMatchObject({ type: 'started', engine: 'shell' });
  });
  it('reject settings, so nothing but the shell can be launched', async () => {
    const { manager, spawn } = fixture();
    await expect(manager.start(1, { sessionId: 'shell-two', cwd: process.cwd(), config: { engine: 'shell', model: 'x' }, cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(spawn).not.toHaveBeenCalled();
  });
  it('pick PowerShell on Windows (as administrator when sudo runs inline) and the login shell elsewhere, with safe fallbacks', () => {
    const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    expect(shellProgram({ SystemRoot: 'C:\\Windows' }, 'win32', () => true, () => 3)).toEqual({ file: 'C:\\Windows\\System32\\sudo.exe', args: ['--inline', powershell, '-NoLogo'], name: 'PowerShell (administrator)' });
    // Sudo off, or set to a new window or no input: a normal PowerShell that says how to turn sudo on.
    for (const mode of [0, 1, 2]) { const program = shellProgram({ SystemRoot: 'C:\\Windows' }, 'win32', () => true, () => mode); expect(program.file).toBe(powershell); expect(program.args.slice(0, 3)).toEqual(['-NoLogo', '-NoExit', '-Command']); expect(program.args[3]).toContain('set it to Inline'); }
    expect(shellProgram({ SystemRoot: 'C:\\Windows' }, 'win32', (file) => !file.endsWith('sudo.exe'), () => 3).file).toBe(powershell);
    expect(shellProgram({}, 'win32', () => false, () => 0).file).toBe('powershell.exe');
    expect(shellProgram({ SHELL: '/opt/homebrew/bin/fish' }, 'darwin', () => true)).toEqual({ file: '/opt/homebrew/bin/fish', args: ['-l'], name: 'fish' });
    expect(shellProgram({ SHELL: 'zsh' }, 'darwin', () => true).file).toBe('/bin/zsh');
    expect(shellProgram({ SHELL: '/missing/zsh' }, 'linux', () => false).file).toBe('/bin/bash');
  });
});

describe('Stopping that fails', () => {
  it('reports the process still running after a window or quit stop, and starts again once quitting is cancelled', async () => {
    const stubborn: FakePty[] = [];
    const spawn = vi.fn(() => { const pty = new FakePty(); pty.kill = vi.fn(); stubborn.push(pty); return pty as unknown as IPty; });
    const events: SessionEvent[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { spawn, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {}, isAlive: () => true, waitMilliseconds: 5 } });
    managers.push(manager);
    const session = await manager.start(7, request());
    await manager.stopOwner(7);
    expect(manager.ownedProcessIds(7)).toEqual([session.pid]);
    expect(events.at(-1)).toMatchObject({ type: 'error', sessionId: session.sessionId });
    await manager.dispose();
    expect(manager.processIds()).toEqual([session.pid]);
    await expect(manager.start(7, request('session-two'))).rejects.toMatchObject({ code: 'HOST_CLOSING' });
    manager.reopen();
    await expect(manager.start(7, request('session-two'))).resolves.toMatchObject({ sessionId: 'session-two' });
    // Let the fixture's cleanup finish: the processes "exit" once asked again.
    for (const pty of stubborn) pty.exit({ exitCode: 0 });
  });
});

describe('Output flow control', () => {
  it('pauses a CLI whose output the window has not drawn, and resumes once the window catches up', async () => {
    const { manager, processes } = fixture();
    const session = await manager.start(1, request()); const pty = processes[0];
    const ack = (bytes: number) => manager.ack(1, { sessionId: session.sessionId, runId: session.runId, bytes });
    const chunk = 'x'.repeat(64 * 1024);
    for (let sent = 0; sent <= HIGH_WATER; sent += chunk.length) pty.data(chunk);
    expect(pty.pause).toHaveBeenCalledTimes(1);
    // Still too much waiting: stays paused. Under the low-water mark: resumes.
    ack(HIGH_WATER - LOW_WATER); expect(pty.resume).not.toHaveBeenCalled();
    ack(HIGH_WATER); expect(pty.resume).toHaveBeenCalledTimes(1);
    // Acknowledgements for another run, another window or nonsense are ignored or refused.
    manager.ack(1, { sessionId: session.sessionId, runId: crypto.randomUUID(), bytes: 1 }); manager.ack(2, { sessionId: session.sessionId, runId: session.runId, bytes: 1 });
    expect(() => manager.ack(1, { sessionId: session.sessionId, runId: session.runId, bytes: -1 })).toThrow();
  });
  it('never leaves a channel frozen when the window stops acknowledging', async () => {
    const processes: FakePty[] = []; let stalls = 0;
    const manager = new PtyManager(() => {}, { spawn: () => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; }, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, stallMilliseconds: 20, onStall: () => { stalls++; } });
    managers.push(manager);
    await manager.start(1, request());
    processes[0].data('y'.repeat(HIGH_WATER + 1));
    expect(processes[0].pause).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(processes[0].resume).toHaveBeenCalledTimes(1); expect(stalls).toBe(1);
  });
});

describe('Chat channels', () => {
  const fixtureScript = path.join(__dirname, '../../../scripts/fixtures/claude-stream-fixture.cjs');
  const chatEngine = (): DiscoveredEngine => { const engine = engines('claude'); engine.executable = { file: process.execPath, prefixArgs: [fixtureScript], extraEnv: {}, displayPath: 'claude' }; return engine; };
  const chatRequest = (sessionId = 'chat-one') => ({ sessionId, cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
  it('shows a resumed chat its earlier messages as it starts', async () => {
    const chats: ChatEnvelope[] = []; const asked: unknown[] = [];
    const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'earlier', images: 0 }], results: {} };
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsResume = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), chatHistory: (config) => { asked.push(config); return history; } });
    managers.push(manager);
    const request = chatRequest('chat-resumed'); const session = await manager.start(1, { ...request, config: { ...request.config, resumeId: '11111111-2222-4333-8444-555555555555' } });
    expect(asked).toEqual([expect.objectContaining({ resumeId: '11111111-2222-4333-8444-555555555555' })]);
    expect(chats[0]).toEqual({ sessionId: 'chat-resumed', runId: session.runId, event: history });
  });
  it('lets Gemini show a resumed conversation itself, and reads its file for a window that loaded again', async () => {
    const chats: ChatEnvelope[] = []; const replays: ChatEnvelope[] = []; const asked: unknown[] = []; const resumeId = '70253404-1a63-473e-8348-dd2f445bd93c'; const pty = Object.assign(new FakePty(), { onStderr: () => {} });
    const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'from its file', images: 0 }], results: {} };
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('gemini'); found.info.supportsResume = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => pty as unknown as IPty, geminiKnown: () => [],
      onChat: (_owner, envelope) => chats.push(envelope), onReplay: (_owner, envelope) => replays.push(envelope), chatHistory: (config) => { asked.push(config); return history; } });
    managers.push(manager);
    await manager.start(HOST_OWNER, { sessionId: 'gem-chat', cwd: process.cwd(), config: { engine: 'gemini', chat: true, model: '', permissions: 'ask', resumeId }, cols: 80, rows: 24 });
    // agy replays the conversation as it opens it: read from its file too, it would be told to phones twice.
    expect(asked).toEqual([]);
    const written = () => pty.write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id: number; method: string }); const reply = (method: string, result: unknown) => pty.data(JSON.stringify({ jsonrpc: '2.0', id: written().find((item) => item.method === method)!.id, result }) + '\n');
    reply('initialize', {}); reply('session/load', { sessionId: resumeId, configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'mode', currentValue: 'plan' }] });
    expect(chats.map((chat) => chat.event.type)).toEqual(['ready']);
    expect(await manager.replayChat('gem-chat')).toBe(true); expect(asked).toEqual([expect.objectContaining({ engine: 'gemini', resumeId })]); expect(replays.map((chat) => chat.event)).toEqual([history, expect.objectContaining({ type: 'ready', conversationId: resumeId })]);
  });
  it('gives a Gemini bot’s chat the instructions its launch was prepared with, and shows the person’s message without them', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => engines('gemini'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => pty as unknown as IPty, geminiKnown: () => [], onChat: (_owner, envelope) => chats.push(envelope),
      prepareLaunch: (_run, _config, _info, launch) => { launch.instructions = 'You are Gem.'; } });
    managers.push(manager); const { runId, sessionId } = await manager.start(HOST_OWNER, { sessionId: 'gem-bot', cwd: process.cwd(), config: { engine: 'gemini', chat: true, model: '', permissions: 'ask' }, cols: 80, rows: 24 });
    const lines = () => pty.write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id: number; method?: string; params?: { prompt?: { text: string }[] } }); const reply = (method: string, result: object) => pty.data(JSON.stringify({ jsonrpc: '2.0', id: lines().find((line) => line.method === method)!.id, result }) + '\n');
    reply('initialize', {}); reply('session/new', { sessionId: 'G1', configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'mode', currentValue: 'plan' }] });
    manager.chatRemote({ action: 'send', sessionId, runId, text: 'Hello', images: [] });
    expect(lines().find((line) => line.method === 'session/prompt')!.params!.prompt).toEqual([{ type: 'text', text: withInstructions('You are Gem.', 'Hello') }]);
    expect(JSON.stringify(chats)).toContain('Hello'); expect(JSON.stringify(chats)).not.toContain('You are Gem.');
  });
  it('holds a Gemini chat to Ask for an agent’s message and for a panel, and reads the command agy asks for', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => engines('gemini'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => pty as unknown as IPty, geminiKnown: () => [], onChat: (_owner, envelope) => chats.push(envelope) });
    managers.push(manager); const { runId, sessionId } = await manager.start(HOST_OWNER, { sessionId: 'gem-held', cwd: process.cwd(), config: { engine: 'gemini', chat: true, model: '', permissions: 'edits' }, cols: 80, rows: 24 });
    const lines = () => pty.write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id: number | string; method?: string; params?: { modeId?: string }; result?: { outcome?: { optionId?: string } } }); const push = (message: object) => pty.data(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const reply = (method: string, result: object) => push({ id: lines().filter((line) => line.method === method).at(-1)!.id, result }); const prompts = () => lines().filter((line) => line.method === 'session/prompt').length;
    const switched = () => { const mode = lines().filter((line) => line.method === 'session/set_mode').at(-1)!.params!.modeId!; reply('session/set_mode', {}); push({ method: 'session/update', params: { sessionId: 'G1', update: { sessionUpdate: 'current_mode_update', currentModeId: mode } } }); return mode; };
    const ended = () => reply('session/prompt', { stopReason: 'end_turn' }); const send = (text: string) => manager.chatRemote({ action: 'send', sessionId, runId, text, images: [] });
    // As agy 1.5.6 sends it (scripts/fixtures/agy-acp-1.5.6.jsonl).
    let n = 0; const ask = (CommandLine: string, more: object = {}) => { const id = `g${++n}`; push({ id, method: 'session/request_permission', params: { sessionId: 'G1', toolCall: { toolCallId: id, name: 'run_command', kind: 'execute', title: CommandLine, rawInput: { CommandLine, WaitMsBeforeAsync: 5000, toolSummary: 'Look', ...more } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } }); return lines().find((line) => line.id === id && line.result)?.result?.outcome?.optionId ?? 'asked'; };
    reply('initialize', {}); reply('session/new', { sessionId: 'G1', configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'mode', currentValue: 'default' }] }); expect(switched()).toBe('accept-edits');
    const head = '[Message from CH1 (Fix) · 0011aabb]'; manager.capTurn(sessionId, 'ask', head, undefined, false, ['Bash(gh pr view:*)', PRINT_RULE]); send(`${head}\n\nCheck it.`); expect(prompts()).toBe(0); expect(switched()).toBe('plan'); expect(prompts()).toBe(1);
    expect([ask('gh pr view 12'), ask('sed -n 5p package.json'), ask('gh pr merge 12'), ask('sed -n 5p ../other.ts'), ask('gh pr view 12', { Cwd: os.tmpdir() }), ask('gh pr view 12', { Env: 'X=1' })]).toEqual(['allow', 'allow', 'deny', 'deny', 'deny', 'deny']); expect(chats.some((chat) => chat.event.type === 'permission')).toBe(false); ended();
    send('Mine.'); expect(switched()).toBe('accept-edits'); expect(ask('gh pr view 12')).toBe('asked'); expect(ask('git status')).toBe('allow'); ended();
    // From Discord: plan mode, and Trace's safe commands ask there too.
    manager.capTurn(sessionId, 'ask', '[Discord · Kim]', undefined, true); send('[Discord · Kim]\nCheck.'); expect(switched()).toBe('plan'); expect(ask('git status')).toBe('asked'); ended(); expect(switched()).toBe('accept-edits');
    // A panel's turn must ask before every edit and command: plan mode does.
    manager.capTurn(sessionId, 'ask', '[Team room]', undefined, true); send('[Team room]\nReview.'); expect(switched()).toBe('plan'); expect(ask('gh pr view 12')).toBe('asked'); ended(); expect(switched()).toBe('accept-edits');
  });
  it('ties a one-time bot file decision to the live run, level, engine, folder and pending request', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} });
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; },
      environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => pty as unknown as IPty });
    managers.push(manager);
    const base = chatRequest(); const { sessionId, runId } = await manager.start(1, { ...base, config: { ...base.config, permissions: 'edits' } });
    manager.chat(1, { action: 'send', sessionId, runId, text: 'Check a file', images: [] });
    pty.data(JSON.stringify({ type: 'control_request', request_id: 'read', request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: 'page.ts' } } }) + '\n');
    const pending = (run = runId, folder = base.cwd, engine = 'claude') => manager.pendingBotFile(sessionId, run, 'read', folder, engine);
    expect(pending()).toMatchObject({ action: 'read' }); expect(pending('old')).toBeUndefined();
    expect(pending(runId, '/elsewhere')).toBeUndefined(); expect(pending(runId, base.cwd, 'codex')).toBeUndefined();
    manager.chatRemote({ action: 'answer', sessionId, runId, requestId: 'read', allow: true });
    expect(pending()).toBeUndefined();
    expect(pty.write.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('control_response'))).toHaveLength(1);
  });

  it('runs Claude in structured mode: messages with images, streamed replies, approvals in the window, and the waiting state', async () => {
    const chats: ChatEnvelope[] = []; const events: SessionEvent[] = []; let launched: string[] = []; let paused: string | null = null; let undone = false; const askedOf: string[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async () => chatEngine(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      nameAccount: (error, run) => `${error} [${run.engine}]`,
      undoNotes: { with: (_id, message) => undone ? 'fail please' : message, told: () => { undone = false; } }, refuseSend: (sessionId) => { askedOf.push(sessionId); if (paused) throw Object.assign(new Error(paused), { code: 'BOT_PAUSED' }); },
      prepareLaunch: (_session, _config, _info, launch) => { launch.args.push('--session-id', 'fixture'); },
      saveAttachment: async (name) => { if (name === 'full disk') throw new Error('ENOSPC'); return `/kept/${name}`; },
      spawnChat: (file, args, options) => { launched = args; return spawnChatProcess(file, args, options); } });
    managers.push(manager);
    const session = await manager.start(1, chatRequest());
    expect(launched).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--session-id', 'fixture']));
    // Raw terminal input (a Ctrl+C byte) never reaches the chat's JSON stdin.
    expect(() => manager.write(1, { sessionId: session.sessionId, runId: session.runId, data: '\x03' })).toThrow(/chat channel/);
    const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const kinds = () => chats.map((chat) => chat.event.type);

    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'look at this', images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] });
    // A Round Table opened meanwhile sees the run as in a turn until that turn's `done` (review-chain: stale seats).
    const tableRun = () => (manager as unknown as { tableHost(): { run(runId: string): { busy?: boolean } | null } }).tableHost().run(session.runId);
    expect(tableRun()?.busy).toBe(true);
    await until(() => kinds().includes('done'));
    expect(tableRun()?.busy).toBe(false);
    // The message is recorded for the run's history as it is sent, then Claude's conversation starts.
    expect(chats[0].event).toEqual({ type: 'user', text: 'look at this', images: 1 });
    // The commands Claude answers initialize with come first (shared/chat-commands.ts).
    expect(chats[1].event).toMatchObject({ type: 'commands', commands: expect.arrayContaining([{ name: 'context', description: 'Show current context usage', source: 'claude' }]) });
    expect(chats[2].event).toEqual({ type: 'ready', conversationId: '11111111-2222-4333-8444-555555555555', model: 'fixture-model' });
    expect(chats.filter((chat) => chat.event.type === 'delta').map((chat) => (chat.event as { text: string }).text).join('')).toBe('I see 1 image. look at this');
    expect(chats.find((chat) => chat.event.type === 'assistant')?.event).toMatchObject({ messageId: 'msg-1', blocks: [{ type: 'text', text: 'I see 1 image. look at this' }] });

    chats.length = 0;
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    await until(() => kinds().includes('permission'));
    const permission = chats.find((chat) => chat.event.type === 'permission')!.event as { requestId: string; toolName: string; canAllowEdits: boolean };
    expect(permission).toMatchObject({ toolName: 'Write', canAllowEdits: true });
    // Thinking and the tool call arrive as separate messages with the same id.
    expect(chats.filter((chat) => chat.event.type === 'assistant').map((chat) => (chat.event as { blocks: { type: string }[] }).blocks[0].type)).toEqual(['thinking', 'tool']);
    expect(events.at(-1)).toMatchObject({ type: 'attention', message: 'Approve Write: notes.txt' });
    manager.chat(1, { action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: true });
    await until(() => kinds().includes('done'));
    expect(kinds()).toContain('permission-done'); expect(events.some((event) => event.type === 'answered')).toBe(true);
    expect(chats.find((chat) => chat.event.type === 'tool-result')?.event).toMatchObject({ text: 'File written.', isError: false });
    expect(() => manager.chat(1, { action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: true })).toThrow(/already answered/);

    chats.length = 0;
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'fail please', images: [] });
    await until(() => kinds().includes('done'));
    expect(chats.at(-1)?.event).toEqual({ type: 'done', isError: true, error: 'Fixture failure. [claude]' });
    // After Undo last turn the agent is told with the next message, from a phone as from the window; the thread shows what was written.
    chats.length = 0; undone = true;
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'and now?', images: [] });
    await until(() => kinds().includes('done')); expect(chats.at(-1)?.event).toMatchObject({ type: 'done', isError: true }); expect(undone).toBe(false);
    expect(chats.find((chat) => chat.event.type === 'user')?.event).toMatchObject({ text: 'and now?' });
    // A phone cannot type raw keys into a chat; another window cannot use it; an empty message is refused.
    expect(() => manager.writeRemote({ sessionId: session.sessionId, runId: session.runId }, 'y')).toThrow(/chat channel/);
    expect(() => manager.chat(2, { action: 'interrupt', sessionId: session.sessionId, runId: session.runId })).toThrow();
    expect(() => manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: '  ', images: [] })).toThrow(/Write a message/);
    // /clear (/new, /reset) is Trace's, from the chat's own box: sent from anywhere else (a phone, another agent) it is refused, words or pictures and all.
    const said = chats.filter((chat) => chat.event.type === 'user').length;
    for (const text of ['/clear', '/new now', ' /RESET']) expect(() => manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text, images: [] })).toThrow(/starts a new conversation only from this chat on the computer/);
    expect(() => manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: '/clear', images: [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }] })).toThrow(/It was not sent/);
    expect(chats.filter((chat) => chat.event.type === 'user')).toHaveLength(said);
    // A file from a phone, a linked computer or a paste is kept by the host, which answers with where it is; what is wrong with it is said, and nothing is sent.
    const file = { action: 'attach', sessionId: session.sessionId, runId: session.runId, name: 'q3.csv', data: 'YSxi' };
    expect(await manager.chatRemote(file)).toEqual({ path: '/kept/q3.csv' }); expect(await manager.chat(1, file)).toEqual({ path: '/kept/q3.csv' });
    await expect(manager.chatRemote({ ...file, name: 'full disk' })).rejects.toThrow(/could not be saved on the computer/); expect(() => manager.chatRemote({ ...file, data: 'not base64!' })).toThrow(/Invalid chat request/); expect(() => manager.chat(2, file)).toThrow();
    expect(chats.filter((chat) => chat.event.type === 'user')).toHaveLength(said);
    // A paused bot's chat takes no message (docs/bots.md, section 21), from the window, a phone or a table: it is refused with the reason, before anything is sent. Stop still reaches it.
    expect(askedOf.every((id) => id === session.sessionId)).toBe(true); expect(askedOf.length).toBeGreaterThan(0); paused = 'Ops is paused, so this was not sent. Resume it on the Bots page, then send it again.';
    expect(() => manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'are you there?', images: [] })).toThrow(/Ops is paused, so this was not sent/);
    expect(() => manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'from the phone', images: [] })).toThrow(/Ops is paused/);
    expect(chats.filter((chat) => chat.event.type === 'user')).toHaveLength(said); expect(() => manager.chat(1, { action: 'interrupt', sessionId: session.sessionId, runId: session.runId })).not.toThrow();
    paused = null;
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
    expect(events.at(-1)).toMatchObject({ type: 'exit' });
  });
  it('lets the window write to and answer a bot’s chat the host runs, says where its turn is, and gives a window that loaded again its conversation and open approval', async () => {
    const live: { owner: number; envelope: ChatEnvelope }[] = []; const replays: { owner: number; envelope: ChatEnvelope }[] = []; let chats = live; const asked: unknown[] = [];
    const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'earlier', images: 0 }], results: {} };
    const manager = new PtyManager(() => {}, { discover: async () => chatEngine(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (owner, envelope) => live.push({ owner, envelope }), onReplay: (owner, envelope) => replays.push({ owner, envelope }), chatHistory: (config) => { asked.push(config); return history; } });
    managers.push(manager);
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const session = await manager.start(HOST_OWNER, chatRequest('bot-chat'));
    expect(manager.chatState('bot-chat')).toEqual({ runId: session.runId, turnOpen: false, awaiting: false });
    // The window (owner 1) writes to it as to its own chat; its events say the host's owner.
    // At rest it would not be cut off by a quit; with channels started again after one, a chat never holds an update back.
    expect(manager.interrupted()).toEqual([]); expect(manager.blocksUpdate(false, true)).toBe(false);
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    // With when that turn began and its first line, which says whose it is (docs/bots.md, section 21.4).
    expect(manager.chatState('bot-chat')).toMatchObject({ turnOpen: true, turn: { at: expect.stringMatching(/^\d{4}-.*Z$/), head: 'please write a file' } });
    // Mid-reply: a quit now would cut it off, so the next start asks it to go on (BotChats.quitting); with starting again
    // turned off nothing would, so it holds the update back instead of being cut off silently.
    expect(manager.interrupted()).toEqual(['bot-chat']); expect(manager.blocksUpdate(false, true)).toBe(false); expect(manager.blocksUpdate(false, false)).toBe(true);
    await until(() => chats.some((chat) => chat.envelope.event.type === 'permission'));
    expect(chats.every((chat) => chat.owner === HOST_OWNER)).toBe(true); expect(manager.chatState('bot-chat')?.awaiting).toBe(true);
    const permission = chats.find((chat) => chat.envelope.event.type === 'permission')!.envelope.event as { requestId: string };
    // A window that loaded again: the conversation from the CLI's transcript, the reply under way, the model and the approval still open.
    // For that window alone (onReplay): the chat's other listeners (the saved log, phones, Discord's approvals) are told nothing twice.
    live.length = 0; chats = replays; expect(await manager.replayChat('bot-chat')).toBe(true); expect(live).toEqual([]);
    expect(asked).toEqual([expect.objectContaining({ resumeId: '11111111-2222-4333-8444-555555555555' })]);
    expect(chats.map((chat) => chat.envelope.event.type)).toEqual(['history', 'ready', 'permission']);
    expect(chats[0].envelope.event).toMatchObject({ type: 'history', working: true, messages: history.messages });
    expect((chats[2].envelope.event as { requestId: string }).requestId).toBe(permission.requestId);
    manager.chat(1, { action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: true });
    await until(() => manager.chatState('bot-chat')?.turnOpen === false); expect(manager.chatState('bot-chat')).not.toHaveProperty('turn');
    replays.length = 0; await manager.replayChat('bot-chat'); expect(chats.map((chat) => chat.envelope.event.type)).toEqual(['history', 'ready']);
    expect(await manager.replayChat('no-such-chat')).toBe(false);
  });
  it('declines an approval with what the person wrote instead, and records that as their message', async () => {
    const chats: { owner: number; envelope: ChatEnvelope }[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => chatEngine(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (owner, envelope) => chats.push({ owner, envelope }) });
    managers.push(manager);
    const session = await manager.start(1, chatRequest('chat-decline'));
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    await until(() => chats.some((chat) => chat.envelope.event.type === 'permission'));
    const permission = chats.find((chat) => chat.envelope.event.type === 'permission')!.envelope.event as { requestId: string };
    chats.length = 0;
    manager.chatRemote({ action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: false, reason: 'Not that file.' });
    // The card closes, then what was written shows as the person's message (the phone draws it from this).
    expect(chats.slice(0, 2).map((chat) => chat.envelope.event)).toEqual([{ type: 'permission-done', requestId: permission.requestId }, { type: 'user', text: 'Not that file.', images: 0, remote: true }]);
    await until(() => chats.some((chat) => chat.envelope.event.type === 'done'));
    expect(chats.find((chat) => chat.envelope.event.type === 'tool-result')?.envelope.event).toMatchObject({ text: 'Denied.', isError: true });
    // A blank reason is refused.
    expect(() => manager.chat(1, { action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: 'gone', allow: false, reason: '  ' })).toThrow(/Invalid chat request/);
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('runs a bot routine’s turn at the routine level at most, and puts the chat back at its own level when that turn ends', async () => {
    const chats: ChatEnvelope[] = []; const written: string[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const base = chatRequest('chat-routine'); const session = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } });
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const modes = () => written.flatMap((line) => line.split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { type: string; request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : line.type === 'user' ? ['message'] : []);
    const before = modes().length;
    // A webhook's routine: the chat is at Full access, its routines may Ask.
    manager.capTurn(session.sessionId, 'ask', '[Routine "Check" · webhook]');
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: '[Routine "Check" · webhook]\n\nCheck the build.', images: [] });
    expect(modes().slice(before)).toEqual(['default', 'message']);
    expect(chats.some((chat) => chat.event.type === 'notice' && /runs at Ask.*goes back to Full access/.test(chat.event.text))).toBe(true);
    await until(() => chats.some((chat) => chat.event.type === 'done'));
    expect(modes().slice(before)).toEqual(['default', 'message', 'bypassPermissions']);
    // The person's own next message runs at their level, untouched.
    chats.length = 0; manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'thanks', images: [] });
    expect(modes().slice(before)).toEqual(['default', 'message', 'bypassPermissions', 'message']);
    await until(() => chats.some((chat) => chat.event.type === 'done'));
    // A routine held (the person was writing): nothing changes.
    manager.capTurn(session.sessionId, 'ask', '[Routine "Check" · webhook]'); manager.uncapTurn(session.sessionId);
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'more', images: [] });
    expect(modes().slice(before).filter((mode) => mode !== 'message')).toEqual(['default', 'bypassPermissions']);
    await until(() => chats.some((chat) => chat.event.type === 'done'));
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('asks nobody while a bot works on a channel’s message: its own read-only commands go through, the rest is declined with a line, until the person writes in the chat (Claude Code and Codex)', async () => {
    for (const engine of ['claude', 'codex'] as const) {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = []; const events: SessionEvent[] = [];
      const manager = new PtyManager((_owner, event) => events.push(event), { discover: async (name) => { const found = engines(name as 'claude' | 'codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
      managers.push(manager); const base = chatRequest(`chat-alone-${engine}`);
      const { sessionId, runId } = await manager.start(1, engine === 'claude' ? { ...base, config: { ...base.config, permissions: 'edits' as const } } : { ...base, config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'edits' as const } });
      const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; result?: { decision?: string }; response?: { request_id?: string; response?: { behavior?: string; message?: string } } });
      if (engine === 'codex') { pty.data(JSON.stringify({ id: 1, result: {} }) + '\n'); pty.data(JSON.stringify({ id: 2, result: { thread: { id: '01a24cce-b49a-7a41-8dd7-67d166eb3e4f' }, model: 'm' } }) + '\n'); }
      const ask = (id: string, command: string | null) => pty.data(JSON.stringify(engine === 'claude'
        ? { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: command === null ? 'Write' : 'Bash', input: command === null ? { file_path: 'a.txt', content: 'x' } : { command } } }
        : command === null ? { id, method: 'item/fileChange/requestApproval', params: { fileChanges: { 'a.txt': {} } } } : { id, method: 'item/commandExecution/requestApproval', params: { command: `/bin/zsh -lc '${command}'` } }) + '\n');
      const answer = (id: string) => { const line = lines().find((item) => engine === 'claude' ? item.response?.request_id === id : item.id === id && item.result); return engine === 'claude' ? line?.response?.response?.behavior : { accept: 'allow', decline: 'deny' }[line?.result?.decision ?? '']; };
      const shown = (type: string) => chats.filter((chat) => chat.event.type === type).length; const alerts = () => events.filter((event) => event.type === 'attention').length;
      const head = '[Message from CH1 (Fix) · 0011aabb]'; manager.capTurn(sessionId, 'ask', head, undefined, false, ['Bash(gh pr view:*)']);
      manager.chat(1, { action: 'send', sessionId, runId, text: `${head}\n\nCheck it.`, images: [] }); chats.length = 0;
      ask('r1', 'gh pr view 12'); expect(answer('r1'), engine).toBe('allow'); expect(shown('notice'), 'one allowed says nothing').toBe(0);
      ask('r2', 'git push'); ask('r3', null); expect([answer('r2'), answer('r3')], engine).toEqual(['deny', 'deny']); expect([shown('permission'), shown('notice'), alerts()], engine).toEqual([0, 2, 0]);
      expect(chats.filter((chat) => chat.event.type === 'notice').map((chat) => (chat.event as { text: string }).text)).toEqual([expect.stringMatching(/^Declined .*nobody is asked while the bot works on a channel’s message/), expect.stringMatching(/^Declined /)]);
      // Claude is told who declined it: not the person.
      if (engine === 'claude') { const why = lines().find((item) => item.response?.request_id === 'r2')!.response!.response!.message; expect(why).toMatch(/^Trace declined this\. Nobody is asked/); expect(why).not.toContain('person declined'); }
      // Codex in another folder, though the command is one it may run.
      if (engine === 'codex') { pty.data(JSON.stringify({ id: 'r5', method: 'item/commandExecution/requestApproval', params: { command: "/bin/zsh -lc 'gh pr view 12'", cwd: '/elsewhere' } }) + '\n'); expect(answer('r5')).toBe('deny'); }
      // A question to the person is declined too, and the agent hears so.
      pty.data(JSON.stringify(engine === 'claude' ? { type: 'control_request', request_id: 'r6', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', header: 'Which', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] } } } : { id: 'r6', method: 'item/tool/requestUserInput', params: { threadId: '01a24cce-b49a-7a41-8dd7-67d166eb3e4f', questions: [{ id: 'q', question: 'Which?', options: [{ label: 'A', description: 'a' }], isOther: false }] } }) + '\n');
      const told = lines().find((item) => engine === 'claude' ? item.response?.request_id === 'r6' : item.id === 'r6' && item.result); expect(told, engine).toBeDefined(); if (engine === 'claude') expect(answer('r6')).toBe('deny'); else expect(JSON.stringify(told)).not.toContain('"A"'); expect([shown('permission'), alerts()], engine).toEqual([0, 0]);
      // The person writes into that reply: they are there, so it asks them.
      manager.chat(1, { action: 'send', sessionId, runId, text: 'You may write it.', images: [] }); ask('r4', null); expect(answer('r4'), engine).toBeUndefined(); expect([shown('permission'), alerts()], engine).toEqual([1, 1]);
    }
  });
  it('still asks nobody in a turn Claude begins by itself after such a message’s, at its level, until the next message: then the chat is at the person’s level again', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const base = chatRequest('chat-alone-after'); const { sessionId, runId } = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } }); const head = '[Message from CH1 (Fix) · 0011aabb]'; const check = '[Routine "Check" · webhook]';
    const modes = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : []);
    const ask = (id: string) => { pty.data(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' } } }) + '\n'); return chats.some((chat) => chat.event.type === 'permission' && chat.event.requestId === id); };
    const end = () => pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n'); const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] });
    const message = () => { manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); end(); };
    message(); expect(modes().at(-1)).toBe('default'); expect(ask('own-1')).toBe(false); end(); expect(modes().at(-1), 'not back at Full access by itself').toBe('default'); expect(ask('own-2')).toBe(false);
    // A routine held back meanwhile changes nothing of it, and one that goes runs at its own level.
    manager.capTurn(sessionId, 'edits', check); expect(ask('own-3')).toBe(false); manager.uncapTurn(sessionId); expect(ask('own-4')).toBe(false); expect(modes().at(-1)).toBe('default');
    end(); manager.capTurn(sessionId, 'edits', check); send(`${check}\n\nCheck.`); expect(modes().at(-1)).toBe('acceptEdits'); expect(ask('routine')).toBe(true); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'routine', allow: true }); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    message(); expect(modes().at(-1)).toBe('default'); send('Mine.'); expect(modes().at(-1)).toBe('bypassPermissions'); expect(ask('mine')).toBe(true); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'mine', allow: true }); end();
    // Written while such a turn runs: the person is asked from then on, and the level is theirs again only once that turn ends.
    message(); expect(ask('own-5')).toBe(false); send('And this.'); expect(modes().at(-1)).toBe('default'); expect(ask('joined')).toBe(true); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'joined', allow: false }); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // Claude says itself that such a turn was its own: over, the next message is at the person's level at once.
    message(); expect(ask('own-7')).toBe(false); pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', origin: { kind: 'task-notification' } }) + '\n'); expect(chats.at(-1)?.event.type).toBe('settled'); expect(modes().at(-1)).toBe('default'); send('Right away.'); expect(modes().at(-1)).toBe('bypassPermissions'); end();
    // From its first line on, before anything of it is shown.
    for (const first of [{ type: 'system', subtype: 'init', session_id: 'conv', model: 'm' }, { type: 'command_lifecycle', state: 'started', command_uuid: 'u' }, { type: 'stream_event', event: { type: 'message_start', message: { id: 'm0' } } }, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'So' } } }]) {
      message(); pty.data(JSON.stringify(first) + '\n'); send('And this.'); expect(modes().at(-1), JSON.stringify(first)).toBe('default'); end(); expect(modes().at(-1)).toBe('bypassPermissions'); send('Mine.'); expect(modes().at(-1)).toBe('bypassPermissions'); end();
    }
    for (const [sign, line] of Object.entries({ delta: { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'So' } } }, assistant: { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'So' }] } }, 'tool-result': { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } } })) {
      message(); chats.length = 0; pty.data(JSON.stringify(line) + '\n'); expect(chats.map((chat) => chat.event.type), sign).toContain(sign); send('And this.'); expect(modes().at(-1), sign).toBe('default'); end(); expect(modes().at(-1), sign).toBe('bypassPermissions');
    }
    // While a subagent of its still works in the background, though the turn itself is over.
    const agents = (count: number) => pty.data(JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', tasks: Array.from({ length: count }, (_, n) => ({ task_id: `t${n}`, task_type: 'local_agent' })) }) + '\n');
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); agents(1); pty.data(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true }) + '\n'); expect(chats.at(-1)?.event.type).toBe('done'); send('Mine.'); expect(modes().at(-1), 'a subagent still works').toBe('default'); agents(0); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // A routine's message goes while such a turn runs: the rest of that turn gets no higher level, and the person's own comes back after the routine's reply.
    message(); expect(ask('own-10')).toBe(false); manager.capTurn(sessionId, 'edits', check); send(`${check}\n\nCheck.`); expect(modes().at(-1), 'a routine in such a turn').toBe('default'); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // Its turn ends as Claude's own, and the person's message is answered in the next one: at that level still, until that reply ends.
    message(); expect(ask('own-9')).toBe(false); send('And this.'); pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', origin: { kind: 'task-notification' } }) + '\n'); expect(modes().at(-1)).toBe('default'); expect(ask('joined-2')).toBe(true); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'joined-2', allow: false }); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // Written while a routine waits above it: the person is asked all the same, and the routine, queued over that turn, runs at no higher level.
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); manager.capTurn(sessionId, 'edits', check); expect(ask('own-11')).toBe(false); send('And this.'); expect(ask('joined-3'), 'under a waiting routine').toBe(true); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'joined-3', allow: false }); end(); send(`${check}\n\nCheck.`); expect(modes().at(-1)).toBe('default'); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // A routine's message that goes while another waits above it is not the person's: nobody is asked still.
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); manager.capTurn(sessionId, 'edits', check); manager.capTurn(sessionId, 'edits', '[Routine "Later" · webhook]'); send(`${check}\n\nCheck.`); expect(ask('own-12'), 'another routine’s message').toBe(false); manager.uncapTurn(sessionId); manager.uncapTurn(sessionId); end(); send('Mine.'); end(); expect(modes().at(-1)).toBe('bypassPermissions');
    // It ends while a routine waits above it, which is then held back: the next message is the person's own, at their level.
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); manager.capTurn(sessionId, 'edits', check); end(); manager.uncapTurn(sessionId); expect(ask('own-8')).toBe(false); end(); send('Mine after it.'); expect(modes().at(-1)).toBe('bypassPermissions'); end();
    manager.capTurn(sessionId, 'ask', check); send(`${check}\n\nCheck.`); manager.capTurn(sessionId, 'edits', '[Routine "Later" · webhook]'); end(); manager.uncapTurn(sessionId); expect(modes().at(-1), 'a routine’s own too').toBe('bypassPermissions');
    // Two routines waiting above it: what it is asked meanwhile is declined still, and one going ends it.
    message(); manager.capTurn(sessionId, 'edits', check); manager.capTurn(sessionId, 'edits', '[Routine "Later" · webhook]'); expect(ask('own-6')).toBe(false); end(); send('Mine again.'); expect(modes().at(-1)).toBe('acceptEdits'); expect(ask('mine-2')).toBe(true);
  });
  it('a bot that may build for agents runs the checks and commits in its own folder, and nothing beyond it (Claude Code and Codex)', async () => {
    for (const engine of ['claude', 'codex'] as const) {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
      const manager = new PtyManager(() => {}, { discover: async (name) => { const found = engines(name as 'claude' | 'codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
      managers.push(manager); const base = chatRequest(`chat-build-${engine}`); const { sessionId, runId, cwd } = await manager.start(1, engine === 'claude' ? { ...base, config: { ...base.config, permissions: 'edits' as const } } : { ...base, config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'edits' as const } });
      if (engine === 'codex') { pty.data(JSON.stringify({ id: 1, result: {} }) + '\n'); pty.data(JSON.stringify({ id: 2, result: { thread: { id: '01a24cce-b49a-7a41-8dd7-67d166eb3e4f' }, model: 'm' } }) + '\n'); }
      const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; result?: { decision?: string }; response?: { request_id?: string; response?: { behavior?: string } } }); let asked = 0;
      const ask = (command: string | null) => { const id = `b${++asked}`; pty.data(JSON.stringify(engine === 'claude'
        ? { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: command === null ? 'Write' : 'Bash', input: command === null ? { file_path: '/elsewhere/a.txt', content: 'x' } : { command } } }
        : command === null ? { id, method: 'item/fileChange/requestApproval', params: { grantRoot: '/elsewhere' } } : { id, method: 'item/commandExecution/requestApproval', params: { command: `/bin/zsh -lc '${command}'`, cwd } }) + '\n');
        const line = lines().find((item) => engine === 'claude' ? item.response?.request_id === id : item.id === id && item.result); return engine === 'claude' ? line?.response?.response?.behavior : { accept: 'allow', decline: 'deny' }[line?.result?.decision ?? '']; };
      const head = '[Message from CH1 (Fix) · 0011aabb]'; manager.capTurn(sessionId, 'edits', head, undefined, false, [...BUILD_RULES, PRINT_RULE]); manager.chat(1, { action: 'send', sessionId, runId, text: `${head}\n\nFix it.`, images: [] });
      for (const [command, said] of [['sed -n -e 1,40p -e 60,80p package.json', 'allow'], ['sed -n 5p ../main/a.ts', 'deny'], ['sed -n -i 5p package.json', 'deny']]) expect(ask(command), `${engine}: ${command}`).toBe(said);
      // With slashes, as a shell reads them: a plain backslash is none of a path's there.
      for (const command of [`git add ${cwd.replace(/\\/g, '/')}/a.ts`, 'git commit -m x', 'npm test']) expect(ask(command), `${engine}: ${command}`).toBe('allow');
      for (const command of ['git add ../main/a.ts', 'git push', 'git commit -m x --no-verify', null]) expect(ask(command), `${engine}: ${command}`).toBe('deny');
      expect(chats.some((chat) => chat.event.type === 'permission')).toBe(false);
    }
  });
  it.each(['claude', 'codex'] as const)('keeps what a channel’s message was allowed once the person writes into that turn, shows them the rest, and only in that turn (%s)', async (engine) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-joined-')); const app = path.join(root, 'app'); fs.mkdirSync(path.join(app, 'sub'), { recursive: true }); for (const file of ['secret.txt', 'app/a.ts']) fs.writeFileSync(path.join(root, file), 'x\n'); if (canSymlink) fs.symlinkSync(path.join(root, 'secret.txt'), path.join(app, 'away.ts'));
    try {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = []; const events: SessionEvent[] = []; const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f';
      const manager = new PtyManager((_owner, event) => events.push(event), { discover: async (name) => { const found = engines(name as 'claude' | 'codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
      managers.push(manager); const base = { ...chatRequest(`chat-joined-${engine}`), cwd: app }; const { sessionId, runId, cwd } = await manager.start(1, engine === 'claude' ? { ...base, config: { ...base.config, permissions: 'edits' as const } } : { ...base, config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'edits' as const } });
      const push = (line: object) => pty.data(JSON.stringify(line) + '\n'); if (engine === 'codex') { push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } }); }
      const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; type?: string; uuid?: string; method?: string; params?: { clientUserMessageId?: string }; result?: { decision?: string }; response?: { request_id?: string; response?: { behavior?: string } } });
      const last = (method: string) => lines().filter((line) => line.method === method).at(-1)!; const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] }); let turn = 0; let asked = 0;
      /** The turn of the message sent last begins, with that message taken in. */
      const begins = () => { if (engine === 'claude') { push({ type: 'system', subtype: 'init', session_id: 'conv', model: 'm' }); takes(); } else push({ id: last('turn/start').id, result: { turn: { id: `t${++turn}` } } }); };
      /** The message sent last is taken into the turn under way, or (Codex) refused there. Claude Code says nothing of one still waiting. */
      const takes = () => { if (engine === 'claude') push({ type: 'user', isReplay: true, uuid: lines().filter((line) => line.type === 'user').at(-1)!.uuid, message: { role: 'user', content: 'x' } }); else { const steer = last('turn/steer'); push({ id: steer.id, result: { turnId: `t${turn}` } }); push({ method: 'item/completed', params: { threadId: thread, turnId: `t${turn}`, item: { type: 'userMessage', id: `u${turn}`, clientId: steer.params!.clientUserMessageId } } }); } };
      const waits = () => { if (engine === 'codex') push({ id: last('turn/steer').id, error: { code: -32600, message: 'No.' } }); };
      const ends = () => push(engine === 'claude' ? { type: 'result', subtype: 'success', is_error: false, result: 'ok' } : { method: 'turn/completed', params: { threadId: thread, turn: { id: `t${turn}`, status: 'completed' } } });
      /** `trace`: accepted with no card, line or alert. `shown`: a card and an alert, nothing answered (then answered No, as the person). Else what was wrong. */
      const ask = (command: string | null, folder = cwd) => { const id = `j${++asked}`; const alerts = events.filter((event) => event.type === 'attention').length; chats.length = 0;
        push(engine === 'claude' ? { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: command === null ? 'Write' : 'Bash', input: command === null ? { file_path: 'a.ts', content: 'x' } : { command } } }
          : command === null ? { id, method: 'item/fileChange/requestApproval', params: { fileChanges: { 'a.ts': {} } } } : { id, method: 'item/commandExecution/requestApproval', params: { command: `/bin/zsh -lc '${command}'`, cwd: folder } });
        const line = lines().find((item) => engine === 'claude' ? item.response?.request_id === id : item.id === id && item.result); const answer = line?.response?.response?.behavior ?? line?.result?.decision; const card = chats.find((chat) => chat.event.type === 'permission')?.event as { requestId: string } | undefined; const notices = chats.filter((chat) => chat.event.type === 'notice').length; const alerted = events.filter((event) => event.type === 'attention').length - alerts;
        if (card) manager.chat(1, { action: 'answer', sessionId, runId, requestId: card.requestId, allow: false });
        return card && !answer && !notices && alerted === 1 ? 'shown' : !card && !notices && !alerted && (answer === 'allow' || answer === 'accept') ? 'trace' : `${answer}, ${card ? 'card' : 'no card'}, ${notices} lines, ${alerted} alerts`; };
      const head = '[Message from CH1 (Fix) · 0011aabb]'; const message = () => { manager.capTurn(sessionId, 'edits', head, undefined, false, [...BUILD_RULES, PRINT_RULE, 'Bash(gh pr view:*)']); send(`${head}\n\nFix it.`); begins(); };
      const own = ['git add a.ts', 'git commit -m x', 'git switch -c fix/it', 'npm test', 'sed -n 5p a.ts', 'gh pr view 12'];
      message(); for (const command of own) expect(ask(command), command).toBe('trace'); expect(ask('git push')).toMatch(/^(deny|decline), no card, 1 lines, 0 alerts$/);
      // Still waiting to be taken in, and then taken in: the turn is the channel's message's all the same.
      send('Also the docs.'); for (const command of own) expect(ask(command), `joined: ${command}`).toBe('trace'); takes(); for (const command of own) expect(ask(command), `taken in: ${command}`).toBe('trace');
      for (const command of ['git push', 'git merge main', 'npx cowsay hi', 'git commit -m x --no-verify', 'git add ../main/a.ts', 'sed -n 5p ../secret.txt', 'rm a.ts', ...(canSymlink ? ['sed -n 5p away.ts'] : []), null]) expect(ask(command), `joined: ${command}`).toBe('shown');
      if (engine === 'codex') { expect(ask('git add a.ts', root), 'in another folder').toBe('shown'); expect(ask('gh pr view 12', path.join(cwd, 'sub')), 'gh in a folder inside').toBe('shown'); }
      // A second message of theirs changes nothing; the next one after that turn is their own, and asks.
      send('And the tests.'); takes(); expect(ask('git add a.ts')).toBe('trace'); ends(); expect(chats.at(-1)?.event.type).toBe('done'); send('Mine.'); begins(); expect(ask('git add a.ts'), 'their own next message').toBe('shown'); ends();
      // Not taken in, it is answered in the next turn, with no end between: that turn is the person's own.
      message(); send('Later.'); waits(); expect(ask('git add a.ts'), 'still in the channel’s turn').toBe('trace'); ends(); expect(chats.some((chat) => chat.event.type === 'done'), 'the reply goes on').toBe(false); begins(); expect(ask('git add a.ts'), 'the turn after it').toBe('shown'); ends();
      // So too in one the agent began by itself after the message's: asked everything, as before.
      message(); ends(); push(engine === 'claude' ? { type: 'system', subtype: 'init', session_id: 'conv', model: 'm' } : { method: 'turn/started', params: { threadId: thread, turn: { id: `t${++turn}` } } }); expect(ask('git add a.ts'), 'the agent’s own turn').toBe('trace'); send('And this.'); expect(ask('git add a.ts'), 'joined, the agent’s own turn').toBe('shown'); takes(); ends();
      if (engine === 'codex') return;
      // Stopped, it may never say that its turn ended: what the person writes after that is theirs.
      message(); manager.chat(1, { action: 'interrupt', sessionId, runId }); send('Instead, this.'); expect(ask('git add a.ts'), 'written after Stop').toBe('shown'); ends(); begins(); ends();
      // Claude's turn is over while its reply waits for a subagent: what the person writes then starts a turn of its own.
      message(); push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 's', task_type: 'local_agent' }] }); ends(); expect(manager.chatState(sessionId)?.turnOpen, 'the reply is held').toBe(true); expect(ask('git add a.ts')).toBe('trace'); send('Meanwhile.'); begins(); expect(ask('git add a.ts'), 'written while the reply was held').toBe('shown');
    } finally { await Promise.all(managers.splice(0).map((manager) => manager.dispose())); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('prints on a channel’s message only ordinary files that are really in the run’s folder (Claude Code, Codex and an added agent)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-print-')); const app = path.join(root, 'app'); const sub = path.join(app, 'sub'); fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(path.join(root, 'other'));
    fs.mkdirSync(path.join(sub, 'in')); const piped = process.platform !== 'win32'; if (piped) execFileSync('mkfifo', [path.join(app, 'pipe')]);
    for (const file of ['secret.txt', 'other/c.ts', 'app/a.ts', 'app/same.ts', 'app/sub/b.ts', 'app/both.ts', 'app/sub/both.ts', 'app/sub/turned.ts']) fs.writeFileSync(path.join(root, file), 'x\n');
    if (canSymlink) for (const [to, link] of [[path.join(root, 'secret.txt'), 'app/away.ts'], [path.join(root, 'secret.txt'), 'app/sub/same.ts'], [path.join(root, 'secret.txt'), 'app/turned.ts'], [path.join(root, 'other'), 'app/others'], [path.join(app, 'a.ts'), 'app/inside.ts'], [path.join(root, 'nothing'), 'app/broken.ts'], [path.join(sub, 'in'), 'app/deep'], [app, 'link']]) fs.symlinkSync(to, path.join(root, link));
    const slashed = (folder: string) => folder.replace(/\\/g, '/');
    try {
      for (const engine of ['claude', 'codex', 'custom'] as const) for (const cwd of [app, ...(canSymlink ? [path.join(root, 'link')] : [])]) {
        const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const manager = new PtyManager(() => {}, { discover: async (name) => { const found = engines(name as 'claude' | 'codex'); found.info.supportsPermissions = true; return found; }, customLaunch: async () => ({ file: '/bin/fake-acp', args: ['acp'], env: { PATH: '/bin' }, status: undefined, name: 'Fake ACP', chat: { name: 'Fake ACP', prefix: 'acp', modes: { ask: 'read-only' }, allowEdits: true, mcpServers: [] }, level: 'ask' as const }), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: () => {}, spawnChat: () => pty as unknown as IPty });
        managers.push(manager); const base = { ...chatRequest(`chat-print-${engine}`), cwd }; const codex = { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'ask' as const };
        // A run starts in its folder's real path, and a file's full path is read by that one.
        const { sessionId, runId, cwd: own } = await manager.start(1, engine === 'claude' ? { ...base, config: { ...base.config, permissions: 'ask' as const } } : { ...base, config: engine === 'codex' ? codex : { engine: 'custom' as const, agentId: 'fake-acp', model: '', chat: true, permissions: 'ask' as const } });
        const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; method?: string; result?: { decision?: string; outcome?: { optionId?: string } }; response?: { request_id?: string; response?: { behavior?: string } } });
        const settle = (method: string, result: object) => pty.data(JSON.stringify({ jsonrpc: '2.0', id: lines().filter((line) => line.method === method).at(-1)!.id, result }) + '\n');
        if (engine === 'codex') { pty.data(JSON.stringify({ id: 1, result: {} }) + '\n'); pty.data(JSON.stringify({ id: 2, result: { thread: { id: '01a24cce-b49a-7a41-8dd7-67d166eb3e4f' }, model: 'm' } }) + '\n'); }
        if (engine === 'custom') { settle('initialize', { protocolVersion: 1, agentCapabilities: {} }); settle('session/new', { sessionId: 'S1', modes: { currentModeId: 'default', availableModes: [] } }); settle('session/set_mode', {}); }
        const head = '[Message from CH1 (Fix) · 0011aabb]'; manager.capTurn(sessionId, 'ask', head, undefined, false, ['Bash(gh pr view:*)', PRINT_RULE]); manager.chat(1, { action: 'send', sessionId, runId, text: `${head}\n\nCheck it.`, images: [] }); let asked = 700;
        const at = (place?: string) => place ? { locations: [{ path: place }] } : {};
        const tell = (id: number, command: string, folder?: string, place?: string) => pty.data(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S1', update: { sessionUpdate: 'tool_call', toolCallId: `t${id}`, kind: 'execute', title: 'Shell', rawInput: { command, ...(folder ? { cwd: folder } : {}) }, ...at(place) } } }) + '\n');
        const may = (files: string, folder?: string, told?: string, command = `sed -n 5p ${files}`, place?: string, toldPlace?: string) => { const id = ++asked; if (told || toldPlace) tell(id, command, told, toldPlace);
          pty.data(JSON.stringify(engine === 'claude' ? { type: 'control_request', request_id: String(id), request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command } } }
            : engine === 'codex' ? { id, method: 'item/commandExecution/requestApproval', params: { command: `/bin/zsh -lc '${command}'`, ...(folder ? { cwd: folder } : {}) } }
              : { jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 'S1', toolCall: { toolCallId: `t${id}`, kind: 'execute', title: command, rawInput: { command, ...(folder ? { cwd: folder } : {}) }, ...at(place) }, options: [{ optionId: 'accept', kind: 'allow_once' }, { optionId: 'decline', kind: 'reject_once' }] } }) + '\n');
          const line = lines().find((item) => engine === 'claude' ? item.response?.request_id === String(id) : item.id === id && item.result); const said = engine === 'claude' ? line?.response?.response?.behavior : engine === 'codex' ? line?.result?.decision : line?.result?.outcome?.optionId; expect(said, `${engine}: ${files} is answered`).toBeDefined(); return said === 'allow' || said === 'accept'; };
        const all = (given: string[], ...folder: [string?, string?]) => given.filter((files) => may(files, ...folder)); const where = `${engine} in ${cwd}`;
        expect(all(['a.ts', './sub/b.ts', 'a.ts sub/b.ts', `${slashed(own)}/a.ts`]), where).toHaveLength(4);
        expect(all(['gone.ts', 'sub', '.', 'a.ts gone.ts', 'a.ts/b.ts', slashed(own)]), where).toEqual([]);
        if (canSymlink) { expect(all(['inside.ts', 'same.ts']), where).toHaveLength(2); expect(all(['away.ts', 'a.ts away.ts', 'away.ts a.ts', 'sub/same.ts', 'others/c.ts', 'broken.ts', `${slashed(own)}/away.ts`]), where).toEqual([]); }
        if (piped) expect(all(['pipe', 'a.ts pipe']), `${where}: a pipe, which could wait for ever`).toEqual([]);
        const gh = (folder?: string, told?: string) => may('', folder, told, 'gh pr view 12'); expect(gh(), where).toBe(true);
        if (engine === 'claude') continue;
        // gh reads the repository of the folder it runs in: another checkout may lie inside this one.
        expect(gh(own), where).toBe(true); for (const folder of [[path.join(cwd, 'sub')], ...(engine === 'custom' ? [['sub'], [undefined, 'sub']] : [])] as [string?, string?][]) expect(gh(...folder), `${where}, ${folder}`).toBe(false);
        // A folder that climbs out of a link is not where its text says: it is in none Trace can name.
        if (canSymlink) for (const folder of [`${own}/others/..`, `${own}/deep/..`, ...(engine === 'custom' ? ['others/..', 'deep/..'] : [])]) { expect(may('a.ts', folder), `${where}, ${folder}`).toBe(false); expect(gh(folder), `${where}, ${folder}`).toBe(false); if (engine === 'custom') expect(may('a.ts', undefined, folder), `${where}, told ${folder}`).toBe(false); }
        // Where its request says it runs in a folder inside, its names count from there; an added agent may say so before it asks.
        const inner = path.join(cwd, 'sub'); for (const folder of [[inner], ...(engine === 'custom' ? [['sub'], [undefined, 'sub']] : [])] as [string?, string?][]) { expect(all(['b.ts', `${slashed(own)}/a.ts`], ...folder), `${where}, ${folder}`).toHaveLength(2); expect(all(['a.ts', 'sub/b.ts', 'same.ts'].slice(0, canSymlink ? 3 : 2), ...folder), `${where}, ${folder}`).toEqual([]); }
        // Two places said for one command: it must be one it may print in both.
        if (engine === 'custom') expect(all(['b.ts', 'a.ts'], cwd, 'sub'), where).toEqual([]);
        // A folder as the call's place may be only what it works on: with none named to run in, the chat's own counts too. Said in the request, or before it.
        if (engine === 'custom') for (const place of ['sub', inner]) for (const places of [[place], [undefined, place]] as [string?, string?][]) {
          const placed = (files: string, folder?: string, told?: string, command?: string) => may(files, folder, told, command, ...places); const said = `${where}, place ${places}`;
          expect(placed('both.ts'), said).toBe(true); expect(['b.ts', 'a.ts', 'both.ts b.ts', ...(canSymlink ? ['turned.ts', 'same.ts'] : [])].filter((file) => placed(file)), said).toEqual([]); expect(placed('', undefined, undefined, 'gh pr view 12'), said).toBe(false);
          for (const named of [['sub'], [undefined, 'sub']] as [string?, string?][]) { expect(['b.ts', 'turned.ts', 'both.ts'].filter((file) => placed(file, ...named)), `${said}, run in ${named}`).toHaveLength(3); expect(placed('a.ts', ...named), said).toBe(false); expect(placed('', ...named, 'gh pr view 12'), said).toBe(false); }
        }
      }
    } finally { await Promise.all(managers.splice(0).map((manager) => manager.dispose())); fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('tells a channel that runs in another folder than the one meant, links followed', async () => {
    const manager = new PtyManager(() => {}, { discover: async () => engines('claude'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => Object.assign(new FakePty(), { onStderr: () => {} }) as unknown as IPty });
    managers.push(manager); await manager.start(1, chatRequest('chat-folder')); expect(manager.runsElsewhere('chat-folder', process.cwd())).toBe(false); expect(manager.runsElsewhere('chat-folder', path.join(process.cwd(), 'src'))).toBe(true); expect(manager.runsElsewhere('not-running', '/elsewhere')).toBe(false);
    if (canSymlink) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-elsewhere-')); try { fs.symlinkSync(process.cwd(), path.join(root, 'link')); expect(manager.runsElsewhere('chat-folder', path.join(root, 'link'))).toBe(false); } finally { fs.rmSync(root, { recursive: true, force: true }); } }
  });
  it('holds the second of two messages from channels as the first, each with nobody asked, until the person writes', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const base = chatRequest('chat-alone-two'); const { sessionId, runId } = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } });
    const modes = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : []);
    const end = () => pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n'); const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] }); let asked = 0;
    const message = (head: string) => { manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); expect(modes().at(-1), head).toBe('default'); const id = `two-${++asked}`; pty.data(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' } } }) + '\n'); expect(chats.some((chat) => chat.event.type === 'permission'), head).toBe(false); };
    message('[Message from CH1 (Fix) · 0011aabb]'); end(); message('[Message from CH2 (Docs) · 2233ccdd]'); end();
    // The next one during a turn Claude began itself.
    pty.data(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm0' } } }) + '\n'); message('[Message from CH3 (Tests) · 4455eeff]'); end(); expect(modes().at(-1)).toBe('default'); send('Mine.'); expect(modes().at(-1)).toBe('bypassPermissions');
  });
  it('gives a Codex chat its own level back with the person’s next message after a channel’s', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f';
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: () => {}, spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const { sessionId, runId } = await manager.start(1, { ...chatRequest('chat-alone-codex'), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'full' as const } }); const head = '[Message from CH1 (Fix) · 0011aabb]';
    pty.data(JSON.stringify({ id: 1, result: {} }) + '\n'); pty.data(JSON.stringify({ id: 2, result: { thread: { id: thread }, model: 'm' } }) + '\n');
    const turns = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number; method?: string; params?: { sandboxPolicy?: { type?: string } } }).filter((line) => line.method === 'turn/start');
    const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] }); const end = (turn: string) => { pty.data(JSON.stringify({ id: turns().at(-1)!.id, result: { turn: { id: turn } } }) + '\n'); pty.data(JSON.stringify({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed' } } }) + '\n'); };
    for (const level of ['ask', 'edits'] as const) {
      const n = turns().length; manager.capTurn(sessionId, level, head, undefined, false, []); send(`${head}\n\nCheck it.`); expect(turns()).toHaveLength(n + 1); expect(turns().at(-1)!.params!.sandboxPolicy, level).not.toEqual({ type: 'dangerFullAccess' }); end(`a-${level}`);
      send('Mine.'); expect(turns()).toHaveLength(n + 2); expect(turns().at(-1)!.params!.sandboxPolicy, level).toEqual({ type: 'dangerFullAccess' }); end(`b-${level}`);
    }
  });
  it('runs a Codex chat’s turn from Discord read-only and asking, never in a turn already under way, and gives the chat its own policy back after', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f'; const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const { sessionId, runId } = await manager.start(1, { ...chatRequest('chat-discord-codex'), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'full' as const } }); const head = '[Discord · Kim]';
    const push = (line: object) => pty.data(JSON.stringify(line) + '\n'); push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } });
    const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: { decision?: string } });
    const sent = (method: string) => lines().filter((line) => line.method === method); const send = (text: string) => manager.chatRemote({ action: 'send', sessionId, runId, text, images: [] });
    const began = (turn: string) => push({ id: sent('turn/start').at(-1)!.id, result: { turn: { id: turn } } }); const ended = (turn: string) => push({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed' } } });
    const allowed = (id: string) => { push({ id, method: 'item/commandExecution/requestApproval', params: { command: 'npm test' } }); return lines().some((line) => line.id === id && line.result?.decision === 'accept'); };
    const strict = { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly' } }; const own = { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
    for (const level of ['ask', 'edits'] as const) {
      // One Codex began by itself, at the chat's own Full access: the message does not join it, and that turn goes on as it was.
      push({ method: 'turn/started', params: { threadId: thread, turn: { id: `own-${level}` } } }); manager.capTurn(sessionId, level, head, undefined, true);
      expect(() => send(`${head}\nTidy up.`), level).toThrow(expect.objectContaining({ code: 'STRICT_BUSY' })); manager.uncapTurn(sessionId);
      expect(sent('turn/steer')).toEqual([]); expect(manager.midTurn(sessionId)).toBe(false); expect(allowed(`mine-${level}`)).toBe(true); ended(`own-${level}`);
      const before = sent('turn/start').length; manager.capTurn(sessionId, level, head, undefined, true); send(`${head}\nTidy up.`);
      expect(sent('turn/start')).toHaveLength(before + 1); expect(sent('turn/start').at(-1)!.params).toMatchObject(strict); began(`d-${level}`); expect(allowed(`theirs-${level}`)).toBe(false); ended(`d-${level}`);
      send('Mine.'); expect(sent('turn/start')).toHaveLength(before + 2); expect(sent('turn/start').at(-1)!.params).toMatchObject(own); began(`m-${level}`); ended(`m-${level}`);
    }
    // Refused by Codex: the turn ends, saying why, and the chat is its own again.
    manager.capTurn(sessionId, 'ask', head, undefined, true); send(`${head}\nTidy up.`); push({ id: sent('turn/start').at(-1)!.id, error: { code: -32600, message: 'approval policy is not allowed' } });
    expect(chats.filter((chat) => chat.event.type === 'done').at(-1)!.event).toMatchObject({ isError: true, error: expect.stringContaining('approval policy is not allowed') }); send('Mine.'); expect(sent('turn/start').at(-1)!.params).toMatchObject(own);
  });
  it('lets a Codex turn from Discord read plain source files and look around in its folder unasked, and asks for anything else', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-reads-'))); const app = path.join(root, 'app'); fs.mkdirSync(path.join(app, 'sub'), { recursive: true });
    for (const file of ['away.ts', 'app/note.txt', 'app/sub/b.ts', 'app/.env', 'app/.env.ts', 'app/id_rsa', 'app/key.pem', 'app/secrets.ts', 'app/config.json', 'app/linked.ts']) fs.writeFileSync(path.join(root, file), 'x\n');
    fs.linkSync(path.join(root, 'away.ts'), path.join(app, 'hard.ts')); if (canSymlink) { fs.symlinkSync(path.join(root, 'away.ts'), path.join(app, 'soft.ts')); fs.symlinkSync(root, path.join(app, 'out')); }
    try {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f'; const chats: ChatEnvelope[] = [];
      const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
      managers.push(manager); const { sessionId, runId } = await manager.start(1, { ...chatRequest('chat-discord-reads'), cwd: app, config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'edits' as const } });
      const push = (line: object) => pty.data(JSON.stringify(line) + '\n'); push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } });
      const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; method?: string; result?: { decision?: string } }); let n = 0;
      const ask = (command: string, extra: object = {}) => { const id = `r${++n}`; const cards = chats.filter((chat) => chat.event.type === 'permission').length; push({ id, method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId: 'u', itemId: id, command: `/bin/zsh -lc '${command}'`, cwd: app, ...extra } });
        const said = lines().find((line) => line.id === id && line.result)?.result?.decision; const carded = chats.filter((chat) => chat.event.type === 'permission').length > cards; expect(carded, `${command}: a card or an answer`).toBe(said === undefined); return said ?? 'asked'; };
      const turn = (text: string) => { manager.chatRemote({ action: 'send', sessionId, runId, text, images: [] }); push({ id: lines().filter((line) => line.method === 'turn/start').at(-1)!.id, result: { turn: { id: 'u' } } }); }; const ended = () => push({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'u', status: 'completed' } } });
      manager.capTurn(sessionId, 'edits', '[Discord · Kim]', undefined, true); turn('[Discord · Kim]\nRead it.');
      for (const command of ['cat note.txt', 'cat sub/b.ts', 'sed -n 5p note.txt', 'ls', 'pwd', 'git status']) expect(ask(command), command).toBe('accept');
      // A folder inside may be a link out of the chat's own, or another checkout: only its files, each looked at on the disk.
      expect(ask('cat b.ts', { cwd: path.join(app, 'sub') })).toBe('accept'); for (const command of ['git status', 'ls', 'pwd', 'cat ../note.txt']) expect(ask(command, { cwd: path.join(app, 'sub') }), command).toBe('asked');
      if (canSymlink) for (const command of ['ls', 'cat away.ts']) expect(ask(command, { cwd: path.join(app, 'out') }), command).toBe('asked');
      for (const command of ['cat .env', 'cat .env.ts', 'cat id_rsa', 'cat key.pem', 'cat secrets.ts', 'cat config.json', 'cat gone.ts', 'cat sub', 'cat hard.ts', ...(canSymlink ? ['cat soft.ts', 'cat out/away.ts'] : []), 'cat ../away.ts', 'cat note.txt .env', 'cat note.txt | sh', 'cat note.txt; touch a', 'touch a', 'npm test', 'git show HEAD']) expect(ask(command), command).toBe('asked');
      for (const extra of [{ cwd: root }, { networkApprovalContext: { host: 'x.example' } }, { additionalPermissions: {} }, { kind: 'other' }, { environmentId: 'cloud' }]) expect(ask('cat note.txt', extra), JSON.stringify(extra)).toBe('asked');
      ended();
      // The person's own turn, and a strict one that is not Discord's (a daily review's), ask as before.
      turn('Mine.'); expect(ask('cat note.txt')).toBe('asked'); ended();
      manager.capTurn(sessionId, 'ask', '[Team room]', undefined, true); turn('[Team room]\nReview.'); expect(ask('cat note.txt')).toBe('asked'); ended();
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('lets a Codex turn from Discord read the files that came with its message unasked, and no other file Trace keeps', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace files '))); const app = path.join(root, 'app'); const keep = path.join(root, 'kept files'); const file = (folder: string, name: string) => { fs.mkdirSync(path.join(keep, folder), { recursive: true }); const made = path.join(keep, folder, name); fs.writeFileSync(made, 'x\n'); return made; }; fs.mkdirSync(app);
    const sent = file('a', 'file-1.csv'); const other = file('b', 'file-1.csv'); const outside = path.join(root, 'outside.txt'); fs.writeFileSync(outside, 'x\n'); const link = path.join(keep, 'a', 'file-2.txt'); if (canSymlink) fs.symlinkSync(outside, link);
    try {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f';
      const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, attachmentRoot: keep, onChat: () => {}, spawnChat: () => pty as unknown as IPty });
      managers.push(manager); const { sessionId, runId } = await manager.start(1, { ...chatRequest('chat-discord-files'), cwd: app, config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'edits' as const } });
      const push = (line: object) => pty.data(JSON.stringify(line) + '\n'); push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } }); const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; method?: string; result?: { decision?: string } }); let n = 0;
      // A Windows path holds backslashes, which a Mac's shell would act on in these quotes, so there the command comes bare. (In PowerShell's own wrapper a quoted path is not read, and asks: docs/bots.md, 19.1.)
      const ask = (command: string) => { const id = `r${++n}`; push({ id, method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId: 'u', itemId: id, command: process.platform === 'win32' ? command : `/bin/zsh -lc "${command}"`, cwd: app } }); return lines().find((line) => line.id === id && line.result)?.result?.decision ?? 'asked'; };
      const turn = (files: string[]) => { const head = '[Discord · Kim]'; manager.capTurn(sessionId, 'ask', head, undefined, true); manager.chatRemote({ action: 'send', sessionId, runId, text: joinFiles(`${head}\nRead it.`, files), images: [] }); push({ id: lines().filter((line) => line.method === 'turn/start').at(-1)!.id, result: { turn: { id: 'u' } } }); };
      turn([sent, outside, link]); for (const command of [`cat '${sent}'`, `sed -n 5p '${sent}'`]) expect(ask(command), command).toBe('accept');
      for (const command of [`cat '${other}'`, `cat '${outside}'`, ...(canSymlink ? [`cat '${link}'`] : []), `cat '${sent}' '${other}'`, `cat '${keep}/a/../b/file-1.csv'`, `cat '${sent}' | sh`, `sh '${sent}'`, `unzip '${sent}'`, `ls '${keep}'`]) expect(ask(command), command).toBe('asked');
      push({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'u', status: 'completed' } } });
      turn([]); expect(ask(`cat '${sent}'`), 'came with an earlier message').toBe('asked');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('says while a Codex chat works, so that a message from Discord waits also where the window would send it', async () => {
    for (const engine of ['codex', 'claude'] as const) {
      const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f';
      const manager = new PtyManager(() => {}, { discover: async () => { const found = engines(engine); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: () => {}, spawnChat: () => pty as unknown as IPty });
      const base = chatRequest(`chat-busy-${engine}`); managers.push(manager); expect(manager.strictBusy(base.sessionId), 'not running').toBe(false);
      const { sessionId } = await manager.start(1, engine === 'codex' ? { ...base, config: { engine, chat: true, model: '', reasoningEffort: null, permissions: 'full' as const } } : base); const push = (line: object) => pty.data(JSON.stringify(line) + '\n');
      if (engine === 'claude') { push({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm0' } } }); expect(manager.strictBusy(sessionId), 'Claude takes its mode mid-turn').toBe(false); continue; }
      push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } }); expect(manager.strictBusy(sessionId)).toBe(false);
      push({ method: 'turn/started', params: { threadId: thread, turn: { id: 'own' } } }); expect(manager.strictBusy(sessionId)).toBe(true);
      push({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'own', status: 'completed' } } }); expect(manager.strictBusy(sessionId)).toBe(false);
    }
  });
  it.each(['taken in', 'refused'] as const)('keeps a Codex chat at a channel’s level through a turn Codex begins by itself after it, though the person writes into that turn (the steer %s), until their reply ends', async (steer) => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const thread = '01a24cce-b49a-7a41-8dd7-67d166eb3e4f'; const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('codex'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const { sessionId, runId } = await manager.start(1, { ...chatRequest('chat-alone-codex-own'), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'full' as const } }); const head = '[Message from CH1 (Fix) · 0011aabb]';
    const push = (line: object) => pty.data(JSON.stringify(line) + '\n'); push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: thread }, model: 'm' } });
    const lines = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { id?: number | string; method?: string; params?: { sandboxPolicy?: { type?: string }; expectedTurnId?: string; clientUserMessageId?: string }; result?: { decision?: string } });
    const sent = (method: string) => lines().filter((line) => line.method === method); const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] });
    const began = (turn: string) => push({ id: sent('turn/start').at(-1)!.id, result: { turn: { id: turn } } }); const ended = (turn: string) => push({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed' } } });
    /** What Codex hears when it asks: declined (nobody is asked), allowed (Full access), or nothing yet, as the person is asked. */
    const ask = (id: string) => { push({ id, method: 'item/fileChange/requestApproval', params: { fileChanges: { 'a.txt': {} } } }); return lines().find((line) => line.id === id && line.result)?.result?.decision ?? (chats.some((chat) => chat.event.type === 'permission') ? 'asked' : 'lost'); };
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); expect(sent('turn/start')[0].params!.sandboxPolicy).not.toEqual({ type: 'dangerFullAccess' }); began('theirs'); ended('theirs');
    push({ method: 'turn/started', params: { threadId: thread, turn: { id: 'own' } } }); expect(ask('own-1')).toBe('decline');
    // It joins that turn, which stays as low as it was: the person is asked now, and nothing is allowed by Full access.
    send('And this.'); expect(sent('turn/start')).toHaveLength(1); const [steered] = sent('turn/steer'); expect(steered.params!.expectedTurnId).toBe('own'); expect(ask('own-2')).toBe('asked');
    if (steer === 'taken in') { push({ id: steered.id, result: { turnId: 'own' } }); push({ method: 'item/completed', params: { threadId: thread, turnId: 'own', item: { type: 'userMessage', id: 'u1', clientId: steered.params!.clientUserMessageId } } }); ended('own'); }
    else {
      // Not taken in: it is the next turn's, which is no higher either.
      push({ id: steered.id, error: { code: -32600, message: 'no active turn to steer' } }); ended('own'); expect(sent('turn/start')).toHaveLength(2); expect(sent('turn/start')[1].params!.sandboxPolicy).not.toEqual({ type: 'dangerFullAccess' });
      began('next'); chats.length = 0; expect(ask('next-1')).toBe('asked'); ended('next');
    }
    const turns = sent('turn/start').length; send('Mine.'); expect(sent('turn/start')).toHaveLength(turns + 1); expect(sent('turn/start').at(-1)!.params!.sandboxPolicy).toEqual({ type: 'dangerFullAccess' }); began('mine'); expect(ask('mine-1')).toBe('accept');
  });
  it('after Stop on a channel’s message that Claude never says ended, stays at its level for one more reply', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const base = chatRequest('chat-alone-stop'); const { sessionId, runId } = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } }); const head = '[Message from CH1 (Fix) · 0011aabb]';
    const modes = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : []);
    const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] });
    vi.useFakeTimers();
    try {
      manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); pty.data(JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'So' }] } }) + '\n');
      manager.chat(1, { action: 'interrupt', sessionId, runId }); vi.advanceTimersByTime(15_000); expect(chats.at(-1)?.event).toMatchObject({ type: 'done', stopped: 'you' });
      // Nothing says the stopped turn is really over: what is left of it must not get the person's level.
      send('Mine.'); expect(modes().at(-1)).toBe('default'); pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n'); expect(modes().at(-1)).toBe('bypassPermissions');
    } finally { vi.useRealTimers(); }
  });
  it('a higher level chosen while a channel’s message holds a chat at Ask waits for the person’s next message', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} });
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: () => {}, spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const base = chatRequest('chat-alone-raise'); const { sessionId, runId } = await manager.start(1, { ...base, config: { ...base.config, permissions: 'ask' as const } }); const head = '[Message from CH1 (Fix) · 0011aabb]';
    const modes = () => pty.write.mock.calls.flatMap(([data]) => String(data).split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : []);
    const end = () => pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n'); const send = (text: string) => manager.chat(1, { action: 'send', sessionId, runId, text, images: [] });
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); manager.chat(1, { action: 'permissions', sessionId, runId, level: 'edits' }); expect(modes()).not.toContain('acceptEdits');
    end(); manager.chat(1, { action: 'permissions', sessionId, runId, level: 'full' }); expect(modes()).not.toContain('bypassPermissions'); send('Mine.'); expect(modes().at(-1)).toBe('bypassPermissions'); end();
    // So too with a routine waiting above it.
    manager.chat(1, { action: 'permissions', sessionId, runId, level: 'ask' }); manager.capTurn(sessionId, 'ask', head, undefined, false, []); send(`${head}\n\nCheck it.`); manager.capTurn(sessionId, 'edits', '[Routine "Check" · webhook]');
    manager.chat(1, { action: 'permissions', sessionId, runId, level: 'full' }); expect(modes().at(-1)).toBe('default'); end(); expect(modes().at(-1)).toBe('default'); manager.uncapTurn(sessionId); send('Mine too.'); expect(modes().at(-1)).toBe('bypassPermissions');
  });
  it('asks nobody for a channel’s message that arrives after its delivery was given up, and asks again in the next turn', async () => {
    const pty = Object.assign(new FakePty(), { onStderr: () => {} }); const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('claude'); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), spawnChat: () => pty as unknown as IPty });
    managers.push(manager); const { sessionId, runId } = await manager.start(1, chatRequest('chat-alone-late')); const head = '[Message from CH1 (Fix) · 0011aabb]';
    const ask = (id: string) => { pty.data(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' } } }) + '\n'); return chats.some((chat) => chat.event.type === 'permission' && chat.event.requestId === id); };
    manager.capTurn(sessionId, 'ask', head, undefined, false, []); manager.uncapTurn(sessionId, true); manager.chat(1, { action: 'send', sessionId, runId, text: `${head}\n\nCheck it.`, images: [] }); expect(ask('late')).toBe(false);
    pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    manager.chat(1, { action: 'send', sessionId, runId, text: 'Now write it.', images: [] }); expect(ask('mine')).toBe(true);
    // A routine's own turn asks as before: only a channel's message is worked on alone.
    pty.data(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'x' } }) + '\n'); manager.chat(1, { action: 'answer', sessionId, runId, requestId: 'mine', allow: true }); pty.data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    manager.capTurn(sessionId, 'ask', '[Routine "Check" · webhook]'); manager.chat(1, { action: 'send', sessionId, runId, text: '[Routine "Check" · webhook]\n\nCheck.', images: [] }); expect(ask('routine')).toBe(true);
  });
  it('runs a routine’s message that arrives after its delivery was given up, or its cap lapsed, at the routine level still', async () => {
    const chats: ChatEnvelope[] = []; const written: string[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const base = chatRequest('chat-late'); const session = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } });
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const modes = () => written.flatMap((line) => line.split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { type: string; request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : line.type === 'user' ? ['message'] : []);
    const turn = async (text: string) => { const before = modes().length; chats.length = 0; manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text, images: [] }); await until(() => chats.some((chat) => chat.event.type === 'done')); return modes().slice(before); };
    const capped = ['default', 'message', 'bypassPermissions']; const check = '[Routine "Check" · webhook]'; const later = '[Routine "Later" · schedule]';
    // The window did not answer in time, so the host gave the delivery up; the window sends the message all the same.
    manager.capTurn(session.sessionId, 'ask', check); manager.uncapTurn(session.sessionId, true);
    expect(await turn('mine')).toEqual(['message']);
    expect(await turn(`${check}\n\nCheck the build.`)).toEqual(capped);
    // Two runs of a routine have the same first line: a second late one is no freer than the first.
    expect(await turn(`${check}\n\nCheck the build again.`)).toEqual(capped);
    expect(await turn('mine again')).toEqual(['message']);
    // A cap that lapsed unsent (a message offered on the tile, sent long after), with the person's own message in between or not.
    manager.capTurn(session.sessionId, 'ask', later, -1); expect(await turn(`${later}\n\nTidy up.`)).toEqual(capped);
    const third = '[Routine "Third" · webhook]'; manager.capTurn(session.sessionId, 'ask', third, -1);
    expect(await turn('mine')).toEqual(['message']); expect(await turn(`${third}\n\nTidy up.`)).toEqual(capped);
    // A late message does not use up the cap of a routine still waiting for its own.
    const fourth = '[Routine "Fourth" · webhook]'; manager.capTurn(session.sessionId, 'ask', fourth);
    expect(await turn(`${check}\n\nCheck the build.`)).toContain('default'); expect(await turn(`${fourth}\n\nTidy up.`)).toContain('default');
    expect(await turn('mine')).toEqual(['message']);
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('holds a Team room turn at its level by its room head and puts the chat back at its own level when that turn ends: a request a lead handed on lower, one the person sent the bot at the chat’s own', async () => {
    const chats: ChatEnvelope[] = []; const written: string[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const base = chatRequest('chat-room'); const session = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } });
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const modes = () => written.flatMap((line) => line.split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { type: string; request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : line.type === 'user' ? ['message'] : []);
    const turn = async (level: 'ask' | 'edits' | 'full', message: (head: string) => string, run: string) => { const before = modes().length; chats.length = 0; const head = roomHead(run); manager.capTurn(session.sessionId, level, head); manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: message(head), images: [] }); await until(() => chats.some((chat) => chat.event.type === 'done')); return modes().slice(before); };
    // Handed on by a lead at Ask to a bot whose chat is at Full access (BotService.roomLevel): Ask for that turn, then Full access again.
    expect(await turn('ask', (head) => roomHandedMessage(head, 'review the change', 'Scout', 'look at the footer'), 'aaaaaaaa-0000-4000-8000-000000000000')).toEqual(['default', 'message', 'bypassPermissions']);
    // Sent to the bot by the person (an @name): at the bot's own level, which is the chat's, so nothing is lowered and nothing needs putting back.
    expect(await turn('full', (head) => roomDirectMessage(head, 'check the docs'), 'bbbbbbbb-0000-4000-8000-000000000000')).toEqual(['message']);
    // A named bot whose level was lowered to Allow edits since its chat started at Full access: held there for the turn, and back after it.
    expect(await turn('edits', (head) => roomDirectMessage(head, 'check the docs again'), 'cccccccc-0000-4000-8000-000000000000')).toEqual(['acceptEdits', 'message', 'bypassPermissions']);
    // The person's own next message is at the chat's level, untouched.
    const before = modes().length; chats.length = 0; manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'thanks', images: [] }); await until(() => chats.some((chat) => chat.event.type === 'done'));
    expect(modes().slice(before)).toEqual(['message']);
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('a turn from Discord (a strict cap) makes Ask Claude’s default mode until that turn ends, and caps the chat at its level', async () => {
    const chats: ChatEnvelope[] = []; const written: string[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const base = chatRequest('chat-discord'); const session = await manager.start(1, { ...base, config: { ...base.config, permissions: 'full' as const } });
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const chat = (manager as unknown as { runs: Map<string, { chat: { strictAsk?: (on: boolean) => void } }> }).runs.get(session.sessionId)!.chat; const strict: boolean[] = []; const real = chat.strictAsk!.bind(chat); chat.strictAsk = (on) => { strict.push(on); real(on); };
    manager.capTurn(session.sessionId, 'ask', '[Discord · Kim]', undefined, true);
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: '[Discord · Kim]\nTidy the readme.', images: [] });
    expect(strict).toEqual([true]);
    await until(() => chats.some((item) => item.event.type === 'done')); expect(strict).toEqual([true, false]);
    // The person's own next message: no strict mode.
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'thanks', images: [] }); expect(strict).toEqual([true, false]);
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('Ask really asks in a routine’s turn, and always in a bot’s own chat or task', async () => {
    const run = async (id: string, permissions: 'ask' | 'full', bot: boolean) => {
      const chats: ChatEnvelope[] = [];
      const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope), asks: (sessionId) => bot && sessionId === id, botLevel: () => null });
      managers.push(manager); const base = chatRequest(id); const session = await manager.start(1, { ...base, config: { ...base.config, permissions } });
      const chat = (manager as unknown as { runs: Map<string, { chat: { realAsk?: (on: boolean) => void } }> }).runs.get(id)!.chat; const asks: boolean[] = []; const real = chat.realAsk!.bind(chat); chat.realAsk = (on) => { asks.push(on); real(on); };
      const turn = async (text: string) => { chats.length = 0; manager.chat(1, { action: 'send', sessionId: id, runId: session.runId, text, images: [] }); for (let i = 0; i < 300 && !chats.some((item) => item.event.type === 'done'); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(chats.some((item) => item.event.type === 'done')).toBe(true); return [...asks]; };
      return { manager, turn, stop: () => manager.stop(1, { sessionId: id, runId: session.runId }) };
    };
    const head = '[Routine "Check" · webhook]';
    // A channel that is no bot's: only while the routine's turn is held at Ask.
    const plain = await run('chat-asks-plain', 'full', false); expect(await plain.turn('mine')).toEqual([]);
    plain.manager.capTurn('chat-asks-plain', 'ask', head); expect(await plain.turn(`${head}\n\nCheck.`)).toEqual([true, false]);
    plain.manager.capTurn('chat-asks-plain', 'edits', head); expect(await plain.turn(`${head}\n\nCheck.`)).toEqual([true, false]); await plain.stop();
    // A bot's: from its first message, the person's own too, and a routine's turn does not end it.
    const own = await run('chat-asks-bot', 'ask', true); expect(await own.turn('mine')).toEqual([true]);
    own.manager.capTurn('chat-asks-bot', 'ask', head); expect(await own.turn(`${head}\n\nCheck.`)).toEqual([true]); expect(await own.turn('mine again')).toEqual([true]); await own.stop();
  });
  it('ends a bot routine’s cap with its run: a chat stopped mid-routine starts again at the person’s level', async () => {
    const chats: ChatEnvelope[] = []; const written: string[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => { const engine = chatEngine(); engine.info.supportsPermissions = true; return engine; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const base = chatRequest('chat-routine-stopped'); const full = { ...base, config: { ...base.config, permissions: 'full' as const } };
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const modes = () => written.flatMap((line) => line.split('\n')).filter(Boolean).map((line) => JSON.parse(line) as { type: string; request?: { subtype?: string; mode?: string } }).flatMap((line) => line.request?.subtype === 'set_permission_mode' ? [line.request.mode] : line.type === 'user' ? ['message'] : []);
    const first = await manager.start(1, full);
    // The routine's turn waits on an approval when the chat is stopped: it never ends with a done.
    manager.capTurn(first.sessionId, 'ask', '[Routine "Check" · webhook]');
    manager.chat(1, { action: 'send', sessionId: first.sessionId, runId: first.runId, text: '[Routine "Check" · webhook]\n\nwrite the report', images: [] });
    await until(() => chats.some((chat) => chat.event.type === 'permission'));
    await manager.stop(1, { sessionId: first.sessionId, runId: first.runId });
    written.length = 0; chats.length = 0;
    const second = await manager.start(1, full);
    manager.chat(1, { action: 'send', sessionId: second.sessionId, runId: second.runId, text: 'thanks', images: [] });
    expect(modes()).toEqual(['message']); expect(chats.some((chat) => chat.event.type === 'notice' && /bot routine/.test(chat.event.text))).toBe(false);
    await until(() => chats.some((chat) => chat.event.type === 'done'));
    await manager.stop(1, { sessionId: second.sessionId, runId: second.runId });
  });
  it('starts a side chat on a copy of the conversation, in plan mode, declining edits, and never lists it to go on after a restart', async () => {
    const chats: ChatEnvelope[] = []; let launched: string[] = []; const written: string[] = [];
    const forking = () => { const engine = chatEngine(); engine.info = { ...engine.info, supportsResume: true, supportsFork: true, supportsSessionId: true }; return engine; };
    const manager = new PtyManager(() => {}, { discover: async () => forking(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args, options) => { launched = args; const child = spawnChatProcess(file, args, options); const write = child.write.bind(child); child.write = (data: string) => { written.push(data); write(data); }; return child; } });
    managers.push(manager);
    const parent = '11111111-2222-4333-8444-555555555555'; const base = chatRequest('side-0d9f');
    const session = await manager.start(1, { ...base, config: { ...base.config, forkOf: parent } });
    expect(launched.join(' ')).toContain(`--resume ${parent} --fork-session`);
    expect(written.some((line) => line.includes('"set_permission_mode"') && line.includes('"plan"'))).toBe(true);
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    expect(manager.interrupted()).toEqual([]);
    await until(() => chats.some((chat) => chat.event.type === 'done'));
    // No card: the edit was declined at once, with a line saying why.
    expect(chats.some((chat) => chat.event.type === 'permission')).toBe(false);
    expect(chats.find((chat) => chat.event.type === 'notice')?.event).toMatchObject({ text: expect.stringContaining('Trace declined Write') });
    expect(chats.find((chat) => chat.event.type === 'tool-result')?.event).toMatchObject({ text: 'Denied.', isError: true });
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
    // A copy needs the CLI to say it can make one.
    await expect(new PtyManager(() => {}, { discover: async () => chatEngine(), environment: () => ({}) }).start(1, { ...base, config: { ...base.config, forkOf: parent } })).rejects.toMatchObject({ code: 'FORK_UNAVAILABLE' });
  });
  it('lists chats cut off mid-reply for the next start, never one waiting for the person or one they stopped, and lets an update go past chats', async () => {
    const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async () => chatEngine(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope) });
    managers.push(manager);
    const session = await manager.start(1, chatRequest('chat-cut'));
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const done = () => chats.filter((chat) => chat.event.type === 'done').length;
    // Idle: nothing to go on with. A chat never holds an update back while restarting channels is on.
    expect(manager.interrupted()).toEqual([]); expect(manager.blocksUpdate(false, true)).toBe(false); expect(manager.blocksUpdate(false, false)).toBe(true);
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'slow-fixture-reply', images: [] });
    expect(manager.interrupted()).toEqual(['chat-cut']); expect(manager.blocksUpdate(false, true)).toBe(false);
    // Stopped by the person: not continued, even before Claude's turn has ended.
    manager.chat(1, { action: 'interrupt', sessionId: session.sessionId, runId: session.runId });
    expect(manager.interrupted()).toEqual([]);
    await until(() => done() === 1);
    // The person's Stop says so (B1).
    expect(chats.filter((chat) => chat.event.type === 'done').at(-1)!.event).toMatchObject({ isError: true, error: 'Stopped.', stopped: 'you' });
    // Waiting for an approval: the person decides, so it is not continued by itself.
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    await until(() => chats.some((chat) => chat.event.type === 'permission'));
    expect(manager.interrupted()).toEqual([]);
    const permission = chats.find((chat) => chat.event.type === 'permission')!.event as { requestId: string };
    manager.chat(1, { action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: true });
    await until(() => done() === 2);
    expect(manager.interrupted()).toEqual([]);
    // Discord's stop (interruptTurn) says it came from Discord, not "Stopped by you." (B1).
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'slow-fixture-reply', images: [] });
    expect(manager.interruptTurn(session.sessionId)).toBe(true); await until(() => done() === 3);
    expect(chats.filter((chat) => chat.event.type === 'done').at(-1)!.event).toMatchObject({ isError: true, error: 'Stopped.', stopped: 'discord' });
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  });
  it('takes messages, answers and interruptions from a phone or linked computer, as if the owning window sent them', async () => {
    const chats: { owner: number; envelope: ChatEnvelope }[] = []; const events: SessionEvent[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async () => chatEngine(), environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (owner, envelope) => chats.push({ owner, envelope }) });
    managers.push(manager);
    const session = await manager.start(3, chatRequest('chat-remote'));
    const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    const kinds = () => chats.map((chat) => chat.envelope.event.type);
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'please write a file', images: [] });
    await until(() => kinds().includes('permission'));
    // What the phone caused goes to the window that owns the run.
    expect(chats[0]).toEqual({ owner: 3, envelope: { sessionId: 'chat-remote', runId: session.runId, event: { type: 'user', text: 'please write a file', images: 0, remote: true } } });
    expect(chats.every((chat) => chat.owner === 3)).toBe(true);
    const permission = chats.find((chat) => chat.envelope.event.type === 'permission')!.envelope.event as { requestId: string };
    manager.chatRemote({ action: 'answer', sessionId: session.sessionId, runId: session.runId, requestId: permission.requestId, allow: true });
    await until(() => kinds().includes('done'));
    expect(kinds()).toContain('permission-done'); expect(events.some((event) => event.type === 'answered')).toBe(true);
    expect(() => manager.chatRemote({ action: 'interrupt', sessionId: session.sessionId, runId: session.runId })).not.toThrow();
    // A stale run, a terminal-style or malformed request, and an unknown channel are refused.
    expect(() => manager.chatRemote({ action: 'interrupt', sessionId: session.sessionId, runId: '00000000-0000-4000-8000-000000000000' })).toThrow(/stale/);
    expect(() => manager.chatRemote({ action: 'interrupt', sessionId: 'nope', runId: session.runId })).toThrow(/stale/);
    expect(() => manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'x', images: [], extra: true })).toThrow(/Invalid chat request/);
    // Permissions change only on the computer itself: a phone must not be able to give an agent full access.
    expect(() => manager.chatRemote({ action: 'permissions', sessionId: session.sessionId, runId: session.runId, level: 'full' })).toThrow(/computer it runs on/);
    expect(() => manager.chat(3, { action: 'permissions', sessionId: session.sessionId, runId: session.runId, level: 'edits' })).not.toThrow();
    // The model too: a phone changes it through the channel's settings, which need the permission to start and stop agents.
    expect(() => manager.chatRemote({ action: 'model', sessionId: session.sessionId, runId: session.runId, model: 'claude-haiku-5-5' })).toThrow(/channel settings/);
    expect(manager.takesModel(session.sessionId)).toBe(true); expect(manager.takesModel('nope')).toBe(false);
    expect(() => manager.chat(3, { action: 'model', sessionId: session.sessionId, runId: session.runId, effort: 'ultra' })).toThrow(/effort level/);
    expect(() => manager.chat(3, { action: 'model', sessionId: session.sessionId, runId: session.runId, model: '--flag' })).toThrow(/Invalid chat request/);
    expect(() => manager.chat(3, { action: 'model', sessionId: session.sessionId, runId: session.runId, model: 'claude-haiku-5-5', effort: 'low' })).not.toThrow();
  });
  it('gives the person’s message its images’ thumbnails, from any device, and only their count when none could be made', async () => {
    const chats: ChatEnvelope[] = []; const made: number[] = [];
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      spawnChat: () => Object.assign(new FakePty(), { onStderr: () => {} }) as unknown as IPty, onChat: (_owner, envelope) => chats.push(envelope),
      thumbnails: async (images) => { made.push(images.length); const fails = made.length === 3; for (const _ of images) await new Promise((resolve) => setImmediate(resolve)); if (fails) throw new Error('no decoder'); return images.map((_, index) => `data:image/jpeg;base64,T${index}`); } });
    managers.push(manager);
    const session = await manager.start(1, { sessionId: 'pictures', cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
    const images = [{ mediaType: 'image/png' as const, data: 'AAAA' }, { mediaType: 'image/jpeg' as const, data: 'BBBB' }];
    const users = () => chats.filter((envelope) => envelope.event.type === 'user').map((envelope) => envelope.event);
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'from the phone', images });
    // The window that sent a message has its images; a phone, a linked computer and the replay have these.
    manager.chat(1, { action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'from here', images: images.slice(0, 1) });
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'unreadable', images });
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'no pictures', images: [] });
    // Drawn one image per turn of the event loop, in the order sent (a message without images waits its turn).
    await vi.waitFor(() => expect(users()).toHaveLength(4));
    expect(users()).toEqual([
      { type: 'user', text: 'from the phone', images: 2, thumbnails: ['data:image/jpeg;base64,T0', 'data:image/jpeg;base64,T1'], remote: true },
      { type: 'user', text: 'from here', images: 1, thumbnails: ['data:image/jpeg;base64,T0'] },
      { type: 'user', text: 'unreadable', images: 2, remote: true },
      { type: 'user', text: 'no pictures', images: 0, remote: true },
    ]);
    // Nothing is drawn for a message without images.
    expect(made).toEqual([2, 1, 2]);
  });
  it('keeps the agent’s reply after the message it answers while that message’s thumbnails are drawn', async () => {
    const chats: ChatEnvelope[] = []; const processes: FakePty[] = []; let release!: () => void;
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; }, onChat: (_owner, envelope) => chats.push(envelope),
      thumbnails: () => new Promise<string[]>((resolve) => { release = () => resolve(['data:image/jpeg;base64,T0']); }) });
    managers.push(manager);
    const session = await manager.start(1, { sessionId: 'ordered', cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
    manager.chatRemote({ action: 'send', sessionId: session.sessionId, runId: session.runId, text: 'look', images: [{ mediaType: 'image/png' as const, data: 'AAAA' }] });
    processes[0].data(JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'I see it.' }] } }) + '\n');
    expect(chats.some((envelope) => envelope.event.type === 'assistant')).toBe(false);
    await vi.waitFor(() => expect(release).toBeTypeOf('function')); release(); await vi.waitFor(() => expect(chats.some((envelope) => envelope.event.type === 'assistant')).toBe(true));
    const kinds = chats.map((envelope) => envelope.event.type).filter((type) => type === 'user' || type === 'assistant'); expect(kinds).toEqual(['user', 'assistant']);
  });
  it('cuts a chat approval’s alert text to one short line, however long the command it asks about', async () => {
    const processes: FakePty[] = []; const events: SessionEvent[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    await manager.start(1, { sessionId: 'long-command', cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
    processes[0].data(JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', description: 'echo start\n' + 'x'.repeat(5000), input: { command: 'x' } } }) + '\n');
    const attention = events.find((event) => event.type === 'attention') as { message: string } | undefined;
    expect(attention?.message.startsWith('Approve Bash: echo start x')).toBe(true); expect(attention!.message.length).toBeLessThanOrEqual(200); expect(attention!.message).not.toContain('\n');
  });
  it('leaves a chat run not busy when its message fails at once (a Codex thread that never started)', async () => {
    const processes: FakePty[] = [];
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const codex = await manager.start(1, { sessionId: 'failing', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null }, cols: 80, rows: 24 });
    const written = () => processes[0].write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id?: number; method?: string });
    const answer = (method: string, reply: Record<string, unknown>) => { const request = written().find((line) => line.method === method)!; processes[0].data(JSON.stringify({ id: request.id, ...reply }) + '\n'); };
    answer('initialize', { result: {} }); answer('thread/start', { error: { message: 'not signed in' } });
    const tableRun = () => (manager as unknown as { tableHost(): { run(runId: string): { busy?: boolean } | null } }).tableHost().run(codex.runId);
    // The stream answers `done` (an error) inside send(); the run must not be left in a turn.
    manager.chat(1, { action: 'send', sessionId: codex.sessionId, runId: codex.runId, text: 'hello', images: [] });
    expect(tableRun()?.busy).toBe(false);
    (manager as unknown as { tableHost(): { send(runId: string, text: string, images: never[]): void } }).tableHost().send(codex.runId, 'again', []);
    expect(tableRun()?.busy).toBe(false);
  });
  it('runs a Round Table from a phone or linked computer: open, send, driver, rounds, stop and close', async () => {
    const processes: (FakePty & { onStderr: () => void })[] = []; const chats: { owner: number; envelope: ChatEnvelope }[] = []; const seated: string[][] = []; let refusal: string | null = null;
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (owner, envelope) => chats.push({ owner, envelope }), onSeated: (runIds) => seated.push(runIds),
      refuseSend: (sessionId) => { if (refusal && sessionId === 'lead') throw Object.assign(new Error(refusal), { code: 'BOT_PAUSED' }); },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const claude = await manager.start(1, chatRequest('lead'));
    const codex = await manager.start(1, { sessionId: 'partner', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null }, cols: 80, rows: 24 });
    const other = await manager.start(2, { sessionId: 'elsewhere', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null }, cols: 80, rows: 24 });
    const lead = { sessionId: claude.sessionId, runId: claude.runId };
    const table = () => chats.filter((chat) => chat.envelope.event.type === 'table').at(-1)!;
    // A partner in another window cannot be seated from outside either.
    expect(() => manager.chatRemote({ action: 'table-open', ...lead, partner: { sessionId: other.sessionId, runId: other.runId }, driver: 'claude', rounds: 1 })).toThrow(/same window/);
    manager.chatRemote({ action: 'table-open', ...lead, partner: { sessionId: codex.sessionId, runId: codex.runId }, driver: 'claude', rounds: 1 });
    // The hidden partner is reported as seated (it writes no session summary of its own); the refused one was not.
    expect(seated).toEqual([[codex.runId]]);
    expect(table()).toMatchObject({ owner: 1, envelope: { sessionId: 'lead', event: { table: { driver: 'claude', rounds: 1, partner: { sessionId: 'partner' } } } } });
    const written = processes[0].write.mock.calls.length;
    expect(() => manager.chatRemote({ action: 'table-send', ...lead, text: '/clear', images: [] })).toThrow(/not sent at a Round Table/);
    manager.chatRemote({ action: 'table-send', ...lead, text: 'How should phones start channels?', images: [] });
    expect(processes[0].write.mock.calls.length).toBeGreaterThan(written); expect(String(processes[0].write.mock.calls.at(-1)![0])).toContain('How should phones start channels?');
    expect(chats.some((chat) => chat.envelope.event.type === 'user' && chat.owner === 1)).toBe(true);
    manager.chatRemote({ action: 'table-driver', ...lead, driver: 'codex' }); expect(table().envelope.event).toMatchObject({ table: { driver: 'codex' } });
    manager.chatRemote({ action: 'table-rounds', ...lead, rounds: 3 }); expect(table().envelope.event).toMatchObject({ table: { rounds: 3 } });
    manager.chatRemote({ action: 'table-stop', ...lead }); expect(table().envelope.event).toMatchObject({ table: { round: 3 } });
    // A paused bot's chat that leads the table: the table is stopped with it (stopTableOf), and no message is taken for the table; a chat that leads none has none to stop.
    manager.chatRemote({ action: 'table-send', ...lead, text: 'Go on.', images: [] }); const stops = chats.filter((chat) => chat.envelope.event.type === 'table').length;
    expect(manager.stopTableOf('lead')).toBe(true); expect(chats.filter((chat) => chat.envelope.event.type === 'table').length).toBeGreaterThan(stops); expect(manager.stopTableOf('partner')).toBe(false); expect(manager.stopTableOf('nowhere')).toBe(false);
    refusal = 'Ops is paused, so this was not sent.'; const sent = processes[0].write.mock.calls.length;
    for (const request of [{ action: 'table-send', text: 'Still there?', images: [] }, { action: 'table-continue' }, { action: 'table-review-again' }, { action: 'table-plan', approve: true, note: '' }, { action: 'table-waiting', send: true }]) expect(() => manager.chatRemote({ ...request, ...lead }), request.action).toThrow(/Ops is paused/);
    expect(processes[0].write.mock.calls.length).toBe(sent); refusal = null;
    // Stop, a plan sent back and a waiting message dropped are not work: they still reach the table.
    expect(() => manager.chatRemote({ action: 'table-stop', ...lead })).not.toThrow();
    // Closed by the person (here from a phone), so the window also stops the hidden partner.
    manager.chatRemote({ action: 'table-close', ...lead }); expect(table().envelope.event).toEqual({ type: 'table', table: null, closed: true });
  });
  it('briefs a Round Table’s newcomer with what the person wrote in the chat before the table opened', async () => {
    const processes: (FakePty & { onStderr: () => void })[] = [];
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const lead = await manager.start(1, chatRequest('lead')); const seat = await manager.start(1, chatRequest('seat'));
    const reference = { sessionId: lead.sessionId, runId: lead.runId };
    const sent = (index: number) => processes[index].write.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"type":"user"'));
    const say = (index: number, text: string) => { processes[index].data(JSON.stringify({ type: 'assistant', message: { id: `m-${text}`, content: [{ type: 'text', text }] } }) + '\n'); processes[index].data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }) + '\n'); };
    const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    manager.chat(1, { action: 'send', ...reference, text: 'Build the phone chat view', images: [] }); say(0, 'Built it.');
    manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: seat.sessionId, runId: seat.runId }, driver: 'claude', rounds: 1 });
    // The lead sums the conversation up; the newcomer gets that and the latest messages word for word, the person's once.
    await until(() => sent(0).length === 2); say(0, 'The phone chat view is built.'); await until(() => sent(1).length === 1);
    const brief = (JSON.parse(sent(1)[0]) as { message: { content: { text?: string }[] } }).message.content.map((part) => part.text ?? '').join('');
    expect(brief).toContain('The latest messages:'); expect(brief.split('The person: Build the phone chat view')).toHaveLength(2); expect(brief).toContain('Built it.');
  });
  it('gives a discussion seat its handoff and compaction as turns of its own (1.47), and only at a table its channel leads', async () => {
    const processes: (FakePty & { onStderr: () => void })[] = []; const chats: ChatEnvelope[] = [];
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const lead = await manager.start(1, chatRequest('lead')); const seat = await manager.start(1, chatRequest('seat'));
    const reference = { sessionId: lead.sessionId, runId: lead.runId }; const other = { sessionId: seat.sessionId, runId: seat.runId };
    manager.chat(1, { action: 'table-open', ...reference, partner: other, driver: 'claude', rounds: 1 });
    const sent = (index: number) => processes[index].write.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"type":"user"'));
    manager.chat(1, { action: 'table-handoff', ...reference, seat: other, percent: 86 });
    expect(sent(1)).toHaveLength(1); expect(sent(1)[0]).toContain('used 86% of its context window'); expect(sent(1)[0]).toContain('(coding-hub-memory)'); expect(sent(1)[0]).toContain('change nothing');
    expect(sent(0)).toHaveLength(0);
    // While it runs, another is refused and the person's message waits.
    expect(() => manager.chat(1, { action: 'table-compact', ...reference, seat: other })).toThrow(/at work/);
    manager.chat(1, { action: 'table-send', ...reference, text: 'Next', images: [] }); expect(sent(0)).toHaveLength(0);
    processes[1].data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Saved.' }) + '\n');
    // Its end sends the person's message to both; the seat's reply went to nobody.
    expect(sent(0)).toHaveLength(1); expect(sent(0)[0]).toContain('Next'); expect(sent(0)[0]).not.toContain('Saved.'); expect(sent(1)).toHaveLength(2);
    // Only through the channel that leads a discussion table (a hierarchy's is refused the same way).
    expect(() => manager.chat(1, { action: 'table-handoff', ...other, seat: reference, percent: 90 })).toThrow(/discussion Round Table/);
    // An invalid share is refused before anything is sent.
    expect(() => manager.chat(1, { action: 'table-handoff', ...reference, seat: other, percent: 140 })).toThrow(/Invalid chat request/);
  });
  /** Chats at Full access whose turns the test ends (`say`); `level`: a run's level now. */
  async function routineTables(tableCopies?: TableCopies) {
    const processes: (FakePty & { onStderr: () => void })[] = []; const chats: ChatEnvelope[] = [];
    const permitting = (engine: CLIEngine) => { const found = engines(engine); found.info.supportsPermissions = true; return found; };
    const manager = new PtyManager(() => {}, { discover: async (engine) => permitting(engine as 'claude'), environment: () => ({ PATH: '/bin' }), tableCopies, stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const start = (sessionId: string, cwd = process.cwd()) => { const base = chatRequest(sessionId); return manager.start(1, { ...base, cwd, config: { ...base.config, permissions: 'full' as const } }); };
    const level = (runId: string) => (manager as unknown as { tableHost(): { run(runId: string): { permissions?: string } | null } }).tableHost().run(runId)?.permissions;
    const say = (index: number, text: string) => { processes[index].data(JSON.stringify({ type: 'assistant', message: { id: `m-${Math.random()}`, content: [{ type: 'text', text }] } }) + '\n'); processes[index].data(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }) + '\n'); };
    const sentTo = (index: number) => processes[index].write.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"type":"user"'));
    const table = () => (chats.filter((chat) => chat.event.type === 'table').at(-1)?.event as Extract<ChatEvent, { type: 'table' }> | undefined)?.table;
    const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };
    return { manager, start, level, say, sentTo, table, until };
  }
  it('lets everyone at a discussion table do their part in real Git copies, and the lead combine them', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-table-'))); const project = path.join(root, 'project'); fs.mkdirSync(project);
    try {
      const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd }).toString().trim();
      const put = (folder: string, name: string, text: string) => fs.writeFileSync(path.join(folder, name), text);
      git(project, 'init'); git(project, 'config', 'core.autocrlf', 'false'); put(project, 'a.txt', 'one\n'); git(project, 'add', '.'); git(project, 'commit', '-m', 'first');
      const copies = new TableCopies(new WorktreeService(path.join(root, 'storage'), () => false), () => false); const copy = await copies.create(project);
      const { manager, start, say, sentTo, table, until } = await routineTables(copies);
      const lead = await start('lead', project); const seat = await start('seat', copy.folder); const stray = await start('stray', project); const reference = { sessionId: lead.sessionId, runId: lead.runId };
      const open = (run: { sessionId: string; runId: string }) => manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: run.sessionId, runId: run.runId }, driver: 'claude', rounds: 1, work: 'everyone' });
      // A seat that runs in the project folder itself could overwrite the others: no such table.
      expect(() => open(stray)).toThrow(/its own copy/); open(seat); expect(table()?.work).toBe('everyone');
      // The project changed since the copy was made: the seat gets it as it is when the message goes.
      put(project, 'a.txt', 'edited\n'); manager.chat(1, { action: 'table-send', ...reference, text: 'Split the audit.', images: [] });
      await until(() => sentTo(0).length === 1 && sentTo(1).length === 1); expect(fs.readFileSync(path.join(copy.folder, 'a.txt'), 'utf8')).toBe('edited\n');
      say(1, 'I take the report.'); say(0, 'I take a.txt.'); await until(() => sentTo(0).length === 2 && sentTo(1).length === 2); say(1, 'AGREE'); say(0, 'AGREE');
      // Both work at once, each in its own folder.
      await until(() => sentTo(0).length === 3 && sentTo(1).length === 3); expect(table()).toMatchObject({ phase: 'acting', stage: 'parts' });
      put(copy.folder, 'report.md', 'found\n'); say(0, 'a.txt done.'); expect(sentTo(0)).toHaveLength(3); say(1, 'Report written.');
      await until(() => sentTo(0).length === 4); expect(table()).toMatchObject({ stage: 'combining' }); expect(sentTo(1)).toHaveLength(3);
      const brief = sentTo(0)[3]; expect(brief).toContain('Report written.'); expect(brief).toContain('report.md');
      // The commit the lead is given can be read from the project folder, which nobody else wrote to.
      const commit = /commit ([0-9a-f]{12})/.exec(brief)![1]; expect(git(project, 'show', `${commit}:report.md`)).toBe('found'); expect(fs.existsSync(path.join(project, 'report.md'))).toBe(false);
      put(project, 'report.md', 'found\n'); say(0, 'Combined.'); await until(() => table()?.phase === 'idle');
      // The next message starts every seat from the combined project.
      manager.chat(1, { action: 'table-send', ...reference, text: 'Now check it.', images: [] }); await until(() => sentTo(1).length === 4);
      expect(git(copy.folder, 'status', '--porcelain')).toBe(git(project, 'status', '--porcelain'));
    } finally { await Promise.all(managers.splice(0).map((manager) => manager.dispose())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }, 60_000);
  const ROUTINE = '[Routine "Check" · webhook]';
  it('runs every turn a discussion table takes over a bot routine’s message at the routine level, the carry-out too, until the table is at rest', async () => {
    const { manager, start, level, say, sentTo, table, until } = await routineTables();
    const lead = await start('lead'); const seat = await start('seat'); const reference = { sessionId: lead.sessionId, runId: lead.runId };
    manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: seat.sessionId, runId: seat.runId }, driver: 'claude', rounds: 1 });
    manager.capTurn(lead.sessionId, 'ask', ROUTINE);
    manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nCheck the build.`, images: [] });
    expect(sentTo(1).some((line) => line.includes('Check the build.'))).toBe(true); expect([level(lead.runId), level(seat.runId)]).toEqual(['ask', 'ask']);
    // Each seat's first turn ends: the table goes on with a round of discussion, still at the routine level.
    say(1, 'Seat first.'); expect(level(seat.runId)).toBe('ask'); say(0, 'Lead first.');
    await until(() => table()?.phase === 'discussing'); expect([level(lead.runId), level(seat.runId)]).toEqual(['ask', 'ask']);
    say(1, 'AGREE'); say(0, 'AGREE');
    // The driver's carry-out turn too.
    await until(() => table()?.phase === 'acting'); expect(level(lead.runId)).toBe('ask'); expect(level(seat.runId)).toBe('ask');
    say(0, 'Done.');
    await until(() => table()?.phase === 'idle'); expect([level(lead.runId), level(seat.runId)]).toEqual(['full', 'full']);
    // The person's next message, after the table is at rest, runs at their own level.
    manager.chat(1, { action: 'table-send', ...reference, text: 'thanks', images: [] }); expect([level(lead.runId), level(seat.runId)]).toEqual(['full', 'full']);
  });
  it('runs a hierarchy’s every step of a bot routine’s task at the routine level, a late review and the builder’s fix too, until it is done', async () => {
    const { manager, start, level, say, table, until } = await routineTables();
    const builder = await start('builder'); const planner = await start('planner'); const reviewer = await start('reviewer');
    const reference = { sessionId: builder.sessionId, runId: builder.runId }; const seat = (run: { sessionId: string; runId: string }) => ({ sessionId: run.sessionId, runId: run.runId });
    manager.chat(1, { action: 'table-open', kind: 'hierarchy', ...reference, partner: seat(reviewer), seats: [{ ...seat(builder), duties: ['build'] }, { ...seat(planner), duties: ['plan', 'final'] }, { ...seat(reviewer), duties: ['review'] }], driver: 'claude', rounds: 2 });
    // A cap that would have lapsed by the clock (1 ms) before the reviewer's first step. The clock stands still until the
    // routine's message is sent, so a slow machine cannot lapse the cap before the message goes (it then never holds).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try { manager.capTurn(builder.sessionId, 'ask', ROUTINE, 1); manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nAdd a footer.`, images: [] }); }
    finally { clock.mockRestore(); }
    expect(level(planner.runId)).toBe('ask');
    say(1, '1. Edit page.html\nPLAN READY'); await until(() => table()?.chain?.step === 'plan-review');
    await new Promise((resolve) => setTimeout(resolve, 20));
    manager.chat(1, { action: 'table-plan', ...reference, approve: true, note: '' }); expect(level(builder.runId)).toBe('ask');
    say(0, 'Changed page.html.'); await until(() => table()?.chain?.step === 'reviewing'); expect(level(reviewer.runId)).toBe('ask');
    say(2, 'FINDING medium page.html:3 — footer not closed'); await until(() => table()?.chain?.step === 'fixing'); expect(level(builder.runId)).toBe('ask');
    say(0, 'FIXED F1: closed the tag'); await until(() => table()?.chain?.reviewRound === 2); expect(level(reviewer.runId)).toBe('ask');
    say(2, 'VERIFIED F1\nNO FINDINGS'); await until(() => table()?.chain?.step === 'final'); expect(level(planner.runId)).toBe('ask');
    say(1, 'All good.\nAPPROVED'); await until(() => table()?.chain?.step === 'done');
    expect([level(builder.runId), level(planner.runId), level(reviewer.runId)]).toEqual(['full', 'full', 'full']);
    // The person's next task runs at their level.
    manager.chat(1, { action: 'table-send', ...reference, text: 'Now a header.', images: [] }); expect(level(planner.runId)).toBe('full');
  });
  it('keeps a hierarchy’s routine hold when an agent stops the table by itself, through the person’s Continue, until the task is done', async () => {
    const { manager, start, level, say, table, until } = await routineTables();
    const builder = await start('builder'); const planner = await start('planner'); const reviewer = await start('reviewer');
    const reference = { sessionId: builder.sessionId, runId: builder.runId }; const seat = (run: { sessionId: string; runId: string }) => ({ sessionId: run.sessionId, runId: run.runId });
    manager.chat(1, { action: 'table-open', kind: 'hierarchy', ...reference, partner: seat(reviewer), seats: [{ ...seat(builder), duties: ['build'] }, { ...seat(planner), duties: ['plan', 'final'] }, { ...seat(reviewer), duties: ['review'] }], driver: 'claude', rounds: 2 });
    manager.capTurn(builder.sessionId, 'ask', ROUTINE);
    manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nAdd a footer.`, images: [] });
    say(1, '1. Edit page.html\nPLAN READY'); await until(() => table()?.chain?.step === 'plan-review');
    manager.chat(1, { action: 'table-plan', ...reference, approve: true, note: '' }); say(0, 'Changed page.html.'); await until(() => table()?.chain?.step === 'reviewing');
    // The reviewer ends without findings or NO FINDINGS: the table stops by itself, and the hold stays.
    say(2, 'Looks fine to me.'); await until(() => table()?.chain?.step === 'stopped');
    expect([level(builder.runId), level(planner.runId), level(reviewer.runId)]).toEqual(['ask', 'ask', 'ask']);
    manager.chat(1, { action: 'table-continue', ...reference }); expect(level(reviewer.runId)).toBe('ask');
    say(2, 'NO FINDINGS'); await until(() => table()?.chain?.step === 'final'); say(1, 'APPROVED'); await until(() => table()?.chain?.step === 'done');
    expect([level(builder.runId), level(planner.runId), level(reviewer.runId)]).toEqual(['full', 'full', 'full']);
  });
  it('keeps a table’s routine hold when a later routine’s message is held or refused meanwhile', async () => {
    const { manager, start, level, say, table, until } = await routineTables();
    const lead = await start('lead'); const seat = await start('seat'); const reference = { sessionId: lead.sessionId, runId: lead.runId };
    manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: seat.sessionId, runId: seat.runId }, driver: 'claude', rounds: 2 });
    manager.capTurn(lead.sessionId, 'ask', ROUTINE);
    manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nCheck the build.`, images: [] });
    // The bot's next routine comes while the table works: the window holds it (the person is typing), so it is not sent.
    manager.capTurn(lead.sessionId, 'ask', '[Routine "Later" · schedule]'); manager.uncapTurn(lead.sessionId);
    say(1, 'Seat first.'); say(0, 'Lead first.'); await until(() => table()?.phase === 'discussing');
    expect([level(lead.runId), level(seat.runId)]).toEqual(['ask', 'ask']);
    // Another is refused by the table (the messages waiting would be too long): main.ts lifts its cap, the hold stays.
    manager.chat(1, { action: 'table-send', ...reference, text: 'x'.repeat(150_000), images: [] });
    manager.capTurn(lead.sessionId, 'ask', '[Routine "Third" · webhook]');
    expect(() => manager.chat(1, { action: 'table-send', ...reference, text: `[Routine "Third" · webhook]\n\n${'y'.repeat(60_000)}`, images: [] })).toThrow(/longer than/);
    manager.uncapTurn(lead.sessionId);
    // The waiting message goes next, still within the first routine's hold.
    say(1, 'Seat again.'); say(0, 'Lead again.'); await until(() => table()?.round === 0 && table()?.phase === 'answering');
    expect([level(lead.runId), level(seat.runId)]).toEqual(['ask', 'ask']);
  });
  it('keeps a later routine’s cap when the table comes to rest before that routine’s message is sent', async () => {
    const { manager, start, level, say, table, until } = await routineTables();
    const lead = await start('lead'); const seat = await start('seat'); const reference = { sessionId: lead.sessionId, runId: lead.runId };
    manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: seat.sessionId, runId: seat.runId }, driver: 'claude', rounds: 0 });
    manager.capTurn(lead.sessionId, 'ask', ROUTINE);
    manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nCheck the build.`, images: [] });
    // The next routine is on its way to the window while the table finishes the first.
    manager.capTurn(lead.sessionId, 'ask', '[Routine "Later" · schedule]');
    say(1, 'Seat.'); say(0, 'Lead.'); await until(() => table()?.phase === 'idle'); expect(level(seat.runId)).toBe('full');
    manager.chat(1, { action: 'table-send', ...reference, text: '[Routine "Later" · schedule]\n\nCheck again.', images: [] });
    expect([level(lead.runId), level(seat.runId)]).toEqual(['ask', 'ask']);
    // One nobody is asked in stays that.
    const caps = (manager as unknown as { caps: Map<string, { marker: string; strict?: boolean; alone?: readonly string[] }> }).caps; manager.capTurn(lead.sessionId, 'ask', '[Message from CH1 (Fix) · 0011aabb]', undefined, false, ['Bash(gh pr view:*)']); say(1, 'Seat again.'); say(0, 'Lead again.'); await until(() => table()?.phase === 'idle'); expect(caps.get(lead.sessionId)?.alone).toEqual(['Bash(gh pr view:*)']);
    // Nor does one from Discord become less strict.
    manager.uncapTurn(lead.sessionId); manager.capTurn(lead.sessionId, 'ask', ROUTINE); manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\nCheck the build.`, images: [] }); manager.capTurn(lead.sessionId, 'ask', '[Discord · Kim]', undefined, true); say(1, 'Seat once more.'); say(0, 'Lead once more.'); await until(() => table()?.phase === 'idle'); expect(caps.get(lead.sessionId)).toMatchObject({ marker: '[Discord · Kim]', strict: true });
  });
  it('lifts every seat’s routine cap when the table refuses the routine’s message', async () => {
    const { manager, start, level, say, sentTo, until } = await routineTables();
    const lead = await start('lead'); const seat = await start('seat'); const reference = { sessionId: lead.sessionId, runId: lead.runId };
    manager.chat(1, { action: 'table-open', ...reference, partner: { sessionId: seat.sessionId, runId: seat.runId }, driver: 'claude', rounds: 0 });
    // The agents are at work on the person's message, and another long one waits.
    manager.chat(1, { action: 'table-send', ...reference, text: 'first', images: [] }); manager.chat(1, { action: 'table-send', ...reference, text: 'x'.repeat(150_000), images: [] });
    manager.capTurn(lead.sessionId, 'ask', ROUTINE);
    expect(() => manager.chat(1, { action: 'table-send', ...reference, text: `${ROUTINE}\n\n${'y'.repeat(60_000)}`, images: [] })).toThrow(/longer than/);
    // The person's waiting message goes once they finish: at their level, on every seat.
    say(1, 'Seat.'); say(0, 'Lead.'); await until(() => sentTo(1).length === 2);
    expect([level(lead.runId), level(seat.runId)]).toEqual(['full', 'full']);
  });
  it('runs a read-only seat’s command at Full access without an approval card or alert, and asks at other levels', async () => {
    const processes: (FakePty & { onStderr: () => void })[] = []; const chats: ChatEnvelope[] = []; const events: SessionEvent[] = [];
    const permitting = (engine: CLIEngine) => { const found = engines(engine); found.info.supportsPermissions = true; return found; };
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async (engine) => permitting(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const claude = (sessionId: string) => ({ sessionId, cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', permissions: 'full' as const, thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
    const builder = await manager.start(1, claude('builder'));
    const reviewer = await manager.start(1, { sessionId: 'reviewer', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions: 'full' as const }, cols: 80, rows: 24 });
    const planner = await manager.start(1, claude('planner'));
    manager.chat(1, { action: 'table-open', kind: 'hierarchy', sessionId: builder.sessionId, runId: builder.runId, partner: { sessionId: reviewer.sessionId, runId: reviewer.runId }, planner: { sessionId: planner.sessionId, runId: planner.runId }, driver: 'claude', rounds: 2 });
    const plannerPty = processes[2];
    const ask = (id: string, tool: string) => plannerPty.data(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool, display_name: tool, input: { command: 'git status' }, description: 'git status', permission_suggestions: [] } }) + '\n');
    const written = () => plannerPty.write.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('control_response')).map((line) => JSON.parse(line).response as { request_id: string; response: { behavior: string } });
    ask('cmd-1', 'Bash');
    expect(written()).toEqual([expect.objectContaining({ request_id: 'cmd-1', response: expect.objectContaining({ behavior: 'allow' }) })]);
    expect(chats.some((chat) => chat.event.type === 'permission' || chat.event.type === 'notice')).toBe(false); expect(events.some((event) => event.type === 'attention')).toBe(false);
    ask('edit-1', 'Write');
    expect(written().at(-1)).toMatchObject({ request_id: 'edit-1', response: { behavior: 'deny' } }); expect(chats.some((chat) => chat.event.type === 'notice')).toBe(true);
    // At Ask, the person decides: an approval card and an alert.
    manager.chat(1, { action: 'permissions', sessionId: planner.sessionId, runId: planner.runId, level: 'ask' });
    ask('cmd-2', 'Bash');
    expect(written().map((item) => item.request_id)).not.toContain('cmd-2');
    expect(chats.some((chat) => chat.event.type === 'permission' && chat.event.requestId === 'cmd-2')).toBe(true); expect(events.some((event) => event.type === 'attention')).toBe(true);
  });
  it('starts a Codex side chat on a read-only copy of the thread (thread/fork), declining every request it makes, and never lists it to go on', async () => {
    const processes: FakePty[] = []; const chats: ChatEnvelope[] = []; const events: SessionEvent[] = [];
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async (engine) => engines(engine as 'claude' | 'codex'), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const parent = '01a24cce-9f24-7043-a370-0d71d1970c78';
    const side = await manager.start(1, { sessionId: 'side-c0de', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, forkOf: parent, model: '', reasoningEffort: null, permissions: 'ask' as const }, cols: 80, rows: 24 });
    const pty = processes[0]; const written = () => pty.write.mock.calls.map((call) => JSON.parse(String(call[0])) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown });
    pty.data(JSON.stringify({ id: 1, result: {} }) + '\n');
    expect(written().find((line) => line.method === 'thread/fork')).toMatchObject({ id: 2, params: { threadId: parent, sandbox: 'read-only', approvalPolicy: 'untrusted' } });
    pty.data(JSON.stringify({ id: 2, result: { thread: { id: '01a24cce-b49a-7a41-8dd7-67d166eb3e4f' }, model: 'm' } }) + '\n');
    manager.chat(1, { action: 'send', sessionId: side.sessionId, runId: side.runId, text: 'what is this?', images: [] });
    expect(written().at(-1)).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly' } } });
    expect(manager.interrupted()).toEqual([]);
    // A command Codex does not count as safe, and file changes: both declined at once, with a line each, and no card or alert.
    pty.data(JSON.stringify({ id: 'r1', method: 'item/commandExecution/requestApproval', params: { command: 'echo hi > probe.txt', threadId: 'x', turnId: 'u', itemId: 'i' } }) + '\n');
    pty.data(JSON.stringify({ id: 'r2', method: 'item/fileChange/requestApproval', params: { fileChanges: { 'a.txt': {} } } }) + '\n');
    expect(written().filter((line) => line.id === 'r1' || line.id === 'r2')).toEqual([{ id: 'r1', result: { decision: 'decline' } }, { id: 'r2', result: { decision: 'decline' } }]);
    expect(chats.some((chat) => chat.event.type === 'permission')).toBe(false); expect(events.some((event) => event.type === 'attention')).toBe(false);
    expect(chats.filter((chat) => chat.event.type === 'notice').map((chat) => (chat.event as { text: string }).text)).toEqual([
      'Trace declined Shell: a side question reads the project but does not change it, so it runs only what Codex counts as safe.',
      'Trace declined File changes: a side question reads the project but does not change it.']);
  });
});

describe('what a side question says when Trace declines a request', () => {
  it('names the agent: Codex runs only what it counts as safe; Hermes still runs the commands it does not find dangerous', () => {
    expect(sideDeclined('codex', undefined, 'Shell', false)).toBe('Trace declined Shell: a side question reads the project but does not change it, so it runs only what Codex counts as safe.');
    expect(sideDeclined('claude', undefined, 'File changes', true)).toBe('Trace declined File changes: a side question reads the project but does not change it.');
    expect(sideDeclined('custom', 'Hermes Agent', 'Shell', false)).toBe('Trace declined Shell: Trace declines everything a side question asks to do. Hermes Agent still runs, without asking, the shell commands it does not find dangerous, so this copy can change the project through them.');
    expect(sideDeclined('custom', 'Hermes Agent', 'File changes', true)).toMatch(/^Trace declined File changes: Trace declines everything/);
  });
});


describe('OSC 7501 from agents other than Gemini (1.43.0)', () => {
  const ESC = String.fromCharCode(27); const BEL = String.fromCharCode(7);
  const status = (body: string) => `${ESC}]7501;${body}${BEL}`; const notify = (text: string) => `${ESC}]9;${text}${BEL}`;
  function codexFixture() {
    const processes: FakePty[] = []; const events: SessionEvent[] = [];
    const spawn = vi.fn(() => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; });
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }) });
    managers.push(manager);
    return { manager, processes, events, start: () => manager.start(1, { sessionId: 'cdx', cwd: process.cwd(), config: { engine: 'codex' as const, model: '', reasoningEffort: null }, cols: 80, rows: 24 }) };
  }
  it('says the run is mid-turn from working until the turn ends, asking for an approval too', async () => {
    const { manager, processes, start } = codexFixture(); await start(); const pty = processes[0];
    expect(manager.midTurn('cdx')).toBe(false);
    pty.data(status('state=working')); expect(manager.midTurn('cdx')).toBe(true);
    pty.data(status(`state=blocked:kind=permission:msg=${Buffer.from('Approve?').toString('base64')}`)); expect(manager.midTurn('cdx')).toBe(true);
    pty.data(status('state=done')); expect(manager.midTurn('cdx')).toBe(false); expect(manager.midTurn('nobody')).toBe(false);
  });
  it('tells the window each time midTurn changes, once, so its tile is Working or Ready as a phone shows it (1.72)', async () => {
    const { processes, events, start } = codexFixture(); await start(); const pty = processes[0];
    const turns = () => events.flatMap((event) => event.type === 'turn' ? [event.open] : []);
    pty.data('plain output'); expect(turns()).toEqual([]);
    pty.data(status('state=working')); pty.data('more output'); expect(turns()).toEqual([true]);
    pty.data(status('state=done')); expect(turns()).toEqual([true, false]);
  });
  const told = (events: SessionEvent[]) => events.filter((event) => ['attention', 'answered'].includes(event.type)).map((event) => event.type === 'attention' ? ['attention', event.message] : ['answered', 'finished' in event ? event.finished : false]);
  it('reads a question, its answer and the turn’s end from any CLI that sends it', async () => {
    const { processes, events, start } = codexFixture(); await start(); const pty = processes[0];
    pty.data(status('state=working')); pty.data(status(`state=blocked:kind=permission:msg=${Buffer.from('Approve Bash: npm test').toString('base64')}`));
    pty.data(status('state=working')); pty.data(status('state=done'));
    expect(told(events)).toEqual([['attention', 'Approve Bash: npm test'], ['answered', false], ['answered', true]]);
  });
  it('tells a turn’s end once when the CLI’s own notification and OSC 7501 both say so', async () => {
    const { processes, events, start } = codexFixture(); await start(); const pty = processes[0];
    pty.data(status('state=working')); pty.data(notify('agent-turn-complete: done')); pty.data(status('state=idle'));
    expect(told(events)).toEqual([['answered', true]]);
  });
});

describe('Gemini CLI terminal runs', () => {
  const ESC = String.fromCharCode(27); const BEL = String.fromCharCode(7);
  const status = (body: string) => `${ESC}]7501;${body}${BEL}`;
  const id = 'caf3f572-52a4-467c-8bc0-c7621834d34a';
  function geminiFixture(lookup: (cwd: string, since: number) => string | null = () => null, known: string[] = []) {
    const processes: FakePty[] = []; const events: SessionEvent[] = []; const looked: [string, number][] = [];
    const spawn = vi.fn(() => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; });
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), geminiConversation: (cwd, since) => { looked.push([cwd, since]); return lookup(cwd, since); }, geminiKnown: () => known });
    managers.push(manager);
    return { manager, processes, events, looked, spawn, start: () => manager.start(1, { sessionId: 'gem', cwd: process.cwd(), config: { engine: 'gemini', model: '' }, cols: 80, rows: 24 }) };
  }
  it('says when it waits for the person (with agy’s question), when that was answered, and when the turn ended', async () => {
    const { processes, events, start } = geminiFixture(); await start(); const pty = processes[0];
    // agy says idle as it opens: that ends nothing.
    pty.data(status('state=idle:app=antigravity'));
    pty.data(status('state=working:app=antigravity'));
    pty.data(status(`state=blocked:kind=permission:app=antigravity:msg=${Buffer.from('Approve Bash: npm test').toString('base64')}`));
    pty.data(status('state=working:app=antigravity')); pty.data(status('state=idle:app=antigravity'));
    expect(events.filter((event) => ['attention', 'answered'].includes(event.type)).map((event) => event.type === 'attention' ? ['attention', event.message] : ['answered', 'finished' in event ? event.finished : false]))
      .toEqual([['attention', 'Approve Bash: npm test'], ['answered', false], ['answered', true]]);
  });
  it('gives one notice for a question agy repeats while it waits, and a new one for another question', async () => {
    const { processes, events, start } = geminiFixture(); await start(); const pty = processes[0];
    const blocked = (text: string) => status(`state=blocked:kind=permission:msg=${Buffer.from(text).toString('base64')}`);
    pty.data(status('state=working')); pty.data(blocked('Approve Bash: npm test')); pty.data(blocked('Approve Bash: npm test')); pty.data(blocked('Approve Bash: rm a.txt'));
    expect(events.filter((event) => event.type === 'attention').map((event) => (event as { message: string }).message)).toEqual(['Approve Bash: npm test', 'Approve Bash: rm a.txt']);
  });
  it('finds the conversation of a terminal taken up again from the runner, though agy already had it then', async () => {
    const events: SessionEvent[] = []; const pty = new FakePty(); const looked: [number, string[]][] = []; let meta: HeldMeta | undefined;
    const held = { spawn: async (_file: string, _args: string[], _options: unknown, given: HeldMeta) => { meta = given; return pty as unknown as IPty; }, take: async () => null };
    const first = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held, geminiKnown: () => [] }); managers.push(first);
    await first.start(1, { sessionId: 'gem', cwd: process.cwd(), config: { engine: 'gemini', model: '' }, cols: 80, rows: 24 });
    expect(typeof meta?.geminiSince).toBe('number');
    // The next Trace: agy's list now has this run's conversation.
    const taken = { spawn: held.spawn, take: async () => ({ pty: pty as unknown as IPty, meta: meta!, tail: '' }) };
    const next = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held: taken, geminiKnown: () => [id], geminiConversation: (_cwd, since, known) => { looked.push([since, [...known]]); return id; } }); managers.push(next);
    await next.start(1, { sessionId: 'gem', cwd: process.cwd(), config: { engine: 'gemini', model: '' }, cols: 80, rows: 24 });
    pty.exit({ exitCode: 0 });
    expect(looked).toEqual([[meta!.geminiSince, []]]);
    expect(events.find((event) => event.type === 'conversation')).toMatchObject({ sessionId: 'gem', conversationId: id });
  });
  it('starts a kept run again, rather than take it up, when how it was set up changed (a bot’s switch or account), and starts with the config the host imposes', async () => {
    const old = new FakePty(); const fresh = new FakePty(); let meta: HeldMeta | undefined; const spawned: HeldMeta[] = []; let stamp = 'own|default';
    const held = { spawn: async (_file: string, _args: string[], _options: unknown, given: HeldMeta) => { spawned.push(given); meta ??= given; return (spawned.length === 1 ? old : fresh) as unknown as IPty; }, take: async () => meta ? { pty: old as unknown as IPty, meta, tail: '' } : null };
    const dependencies = { stopDependencies: { platform: 'linux' as const, signalGroup: () => {} }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine: CLIEngine) => engines(engine), environment: () => ({ PATH: '/bin' }), held, geminiKnown: () => [], launchStamp: () => stamp, launchConfig: (_id: string, config: ChannelConfig) => ({ ...config, model: 'imposed' }) as ChannelConfig };
    const first = new PtyManager(() => {}, dependencies); managers.push(first);
    await first.start(1, { sessionId: 'gem', cwd: process.cwd(), config: { engine: 'gemini', model: '' }, cols: 80, rows: 24 });
    expect(meta).toMatchObject({ launchStamp: 'own|default', config: { model: 'imposed' } });
    stamp = 'outside|work'; const next = new PtyManager(() => {}, dependencies); managers.push(next);
    await next.start(1, { sessionId: 'gem', cwd: process.cwd(), config: { engine: 'gemini', model: '' }, cols: 80, rows: 24 });
    expect(old.kill).toHaveBeenCalled(); expect(spawned).toHaveLength(2); expect(spawned[1].launchStamp).toBe('outside|work');
  });
  it('takes the conversation agy prints as it quits, before the exit, without looking it up', async () => {
    const { processes, events, looked, start } = geminiFixture(); await start();
    processes[0].data(`Resume with -c (or command below):\r\nagy --conversation=${id.toUpperCase()}\r\n`); processes[0].exit({ exitCode: 0 });
    const types = events.map((event) => event.type);
    expect(events.find((event) => event.type === 'conversation')).toMatchObject({ sessionId: 'gem', conversationId: id });
    expect(types.indexOf('conversation')).toBeLessThan(types.indexOf('exit')); expect(looked).toEqual([]);
  });
  it('looks the conversation up when agy printed none (stopped by Trace), and sends none when it is not found', async () => {
    const found = geminiFixture(() => id); await found.start(); found.processes[0].exit({ exitCode: 130 });
    expect(found.events.find((event) => event.type === 'conversation')).toMatchObject({ conversationId: id }); expect(found.looked[0][0]).toBe(process.cwd());
    const none = geminiFixture(() => null); await none.start(); none.processes[0].exit({ exitCode: 0 });
    expect(none.events.some((event) => event.type === 'conversation')).toBe(false);
  });
  it('does not take a conversation agy already had when the run started, which another agy changed meanwhile', async () => {
    const mine = geminiFixture(() => id, [id.toUpperCase()]); await mine.start(); mine.processes[0].exit({ exitCode: 130 });
    expect(mine.looked).toHaveLength(1); expect(mine.events.some((event) => event.type === 'conversation')).toBe(false);
  });
  it('starts agy with its status reports on', async () => {
    const { spawn, start } = geminiFixture(); await start();
    expect((spawn.mock.calls[0] as unknown[])[2]).toMatchObject({ env: expect.objectContaining({ AGY_CLI_OSC7501: 'on' }) });
  });
});

describe('the background runner', () => {
  function heldFixture(kept: { sessionId: string; tail: string } | null = null) {
    const processes: FakePty[] = []; const events: SessionEvent[] = []; const metas: unknown[] = []; const adopted: unknown[] = [];
    const local = vi.fn(() => new FakePty() as unknown as IPty);
    const held = {
      spawn: vi.fn(async (_file: string, _args: string[], _options: unknown, meta: unknown) => { metas.push(meta); const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; }),
      take: vi.fn(async (sessionId: string) => {
        if (!kept || kept.sessionId !== sessionId) return null;
        const pty = new FakePty(); pty.pid = 4321; processes.push(pty); const found = kept; kept = null;
        return { pty: pty as unknown as IPty, tail: found.tail, meta: { session: { sessionId, runId: '55555555-5555-4555-8555-555555555555', engine: 'shell' as const, pid: 0, cwd: process.cwd() }, config: { engine: 'shell' as const } } };
      }),
    };
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: local, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held, onAdopted: (session, meta) => adopted.push({ session, meta }) });
    managers.push(manager);
    return { manager, processes, events, metas, adopted, local, held };
  }

  it('starts a terminal run there, with the channel it belongs to', async () => {
    const { manager, metas, local, events, processes } = heldFixture();
    const session = await manager.start(1, request('tile-a'));
    expect(local).not.toHaveBeenCalled();
    expect(metas[0]).toMatchObject({ session: { sessionId: 'tile-a', runId: session.runId, engine: 'codex' }, config: { engine: 'codex' } });
    processes[0].data('hello'); await new Promise((resolve) => setTimeout(resolve, 30));
    expect(events.filter((event) => event.type === 'data').map((event) => (event as { data: string }).data).join('')).toBe('hello');
  });

  it('takes up the terminal a channel left running when Trace closed, and draws what it wrote meanwhile', async () => {
    const { manager, events, adopted, local, held, processes } = heldFixture({ sessionId: 'tile-a', tail: 'before\r\nwhile closed\r\n' });
    const session = await manager.start(1, { ...request('tile-a'), config: { engine: 'shell' as const } });
    expect(session).toMatchObject({ sessionId: 'tile-a', runId: '55555555-5555-4555-8555-555555555555', pid: 4321 });
    expect(local).not.toHaveBeenCalled(); expect(held.spawn).not.toHaveBeenCalled(); expect(adopted).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'started', runId: '55555555-5555-4555-8555-555555555555' });
    expect(events.slice(1)).toEqual([{ type: 'data', sessionId: 'tile-a', runId: '55555555-5555-4555-8555-555555555555', data: 'before\r\nwhile closed\r\n', replay: true }]);
    // It is a run like any other from here: typing reaches it, and its exit ends the channel.
    manager.write(1, { sessionId: 'tile-a', runId: '55555555-5555-4555-8555-555555555555', data: 'ls\r' }); expect(processes[0].write).toHaveBeenCalledWith('ls\r');
    processes[0].exit({ exitCode: 0 }); expect(events.at(-1)).toMatchObject({ type: 'exit', runId: '55555555-5555-4555-8555-555555555555', exitCode: 0 });
  });

  it('tells the window where a terminal taken up is in its turn after its start, and again when a window loads', async () => {
    const working = `${String.fromCharCode(27)}]7501;state=working${String.fromCharCode(7)}`;
    const { manager, held, events } = heldFixture(); const pty = new FakePty();
    held.take.mockImplementation(async (sessionId: string) => ({ pty: pty as unknown as IPty, tail: 'before', meta: { session: { sessionId, runId: '66666666-6666-4666-8666-666666666666', engine: 'codex' as const, pid: 0, cwd: process.cwd() }, config: { engine: 'codex' as const, model: '', reasoningEffort: null } } }) as never);
    await manager.start(1, request('tile-b'));
    // Told after `started`, which resets the tile's turn: a turn told before it would be lost.
    const started = events.findIndex((event) => event.type === 'started'); const told = events.findIndex((event) => event.type === 'turn');
    expect(told).toBeGreaterThan(started); expect(events[told]).toMatchObject({ type: 'turn', open: false });
    pty.data(working); events.length = 0;
    manager.resendTurns(1); manager.resendTurns(2);
    expect(events.filter((event) => event.type === 'turn')).toEqual([{ type: 'turn', sessionId: 'tile-b', runId: '66666666-6666-4666-8666-666666666666', open: true }]);
  });

  it('gives a kept terminal back, still running, when its start is cancelled after it was taken', async () => {
    const { manager, held, processes, events } = heldFixture({ sessionId: 'tile-a', tail: 'kept' });
    const giveBack = vi.fn(); Object.assign(held, { giveBack });
    let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
    const take = held.take.getMockImplementation()!; held.take.mockImplementation(async (sessionId: string) => { await gate; return take(sessionId); });
    const starting = manager.start(1, { ...request('tile-a'), config: { engine: 'shell' as const } });
    await new Promise((resolve) => setTimeout(resolve, 10)); const stopping = manager.stopOwner(1); release();
    await expect(starting).rejects.toMatchObject({ code: 'START_CANCELLED' }); await stopping;
    expect(giveBack).toHaveBeenCalledWith('tile-a'); expect(processes[0].kill).not.toHaveBeenCalled(); expect(events.some((event) => event.type === 'started')).toBe(false);
  });

  it('resets and draws a held tile again, as a replay, when the runner skipped output', async () => {
    const { manager, events, held } = heldFixture(); let redraw!: (kept: string) => void;
    const pty = Object.assign(new FakePty(), { onRedraw: (listener: (kept: string) => void) => { redraw = listener; } });
    held.spawn.mockImplementationOnce(async () => pty as unknown as IPty);
    const session = await manager.start(1, request('tile-a'));
    pty.data('before '); redraw('all it kept');
    expect(events.filter((event) => event.type === 'data')).toEqual([
      { type: 'data', sessionId: 'tile-a', runId: session.runId, data: 'before ' },
      { type: 'data', sessionId: 'tile-a', runId: session.runId, data: '\x1bcall it kept', replay: true },
    ]);
  });

  it('stops a held terminal whose holder gave no process id through its holder, signalling no id', async () => {
    const { manager, held, events } = heldFixture(); const pty = new FakePty(); pty.pid = 0;
    held.spawn.mockImplementationOnce(async () => pty as unknown as IPty);
    const session = await manager.start(1, request('tile-a'));
    await manager.stop(1, { sessionId: 'tile-a', runId: session.runId });
    expect(pty.kill).toHaveBeenCalledWith(); expect(events.at(-1)).toMatchObject({ type: 'exit', runId: session.runId });
  });

  it('starts a terminal here when the runner cannot', async () => {
    const { manager, local, held } = heldFixture(); held.spawn.mockRejectedValueOnce(new Error('The background runner is not connected.'));
    await manager.start(1, request('tile-a')); expect(local).toHaveBeenCalledTimes(1);
  });
});

describe('Windows job objects for runs started here', () => {
  function jobsFixture(held?: HeldTerminals) {
    const calls: string[] = []; const processes: FakePty[] = [];
    const jobs = { add: vi.fn((pid: number) => { calls.push(`add ${pid}`); return Promise.resolve(true); }), kill: vi.fn(async (pid: number) => { calls.push(`kill ${pid}`); return true; }), drop: vi.fn((pid: number) => { calls.push(`drop ${pid}`); return Promise.resolve(true); }) };
    const spawn = () => { const pty = new FakePty(); pty.pid = 1000 + processes.length; pty.kill.mockImplementation(() => { calls.push(`close ${pty.pid}`); queueMicrotask(() => pty.exit({ exitCode: 0 })); }); processes.push(pty); return pty as unknown as IPty; };
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'win32', killTree: async (pid) => { calls.push(`tree ${pid}`); }, isAlive: () => false }, spawn, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), jobs, ...(held ? { held } : {}) });
    managers.push(manager);
    return { manager, calls, processes, jobs };
  }

  it('puts the run in a job, ends the job between the tree and the terminal on Stop, and lets go of it after', async () => {
    const { manager, calls } = jobsFixture();
    const session = await manager.start(1, request('tile-job'));
    expect(calls).toEqual(['add 1000']);
    await manager.stop(1, { sessionId: 'tile-job', runId: session.runId });
    expect(calls).toEqual(['add 1000', 'tree 1000', 'kill 1000', 'close 1000', 'drop 1000']);
  });

  it('lets go of the job when the run ends by itself', async () => {
    const { manager, calls, processes } = jobsFixture();
    await manager.start(1, request('tile-job'));
    processes[0].exit({ exitCode: 0 });
    expect(calls).toEqual(['add 1000', 'drop 1000']);
  });

  it('leaves a run the background runner holds to the runner\'s own jobs', async () => {
    const heldPty = new FakePty(); heldPty.pid = 2000;
    const { manager, jobs } = jobsFixture({ spawn: async () => heldPty as unknown as IPty, take: async () => null });
    const session = await manager.start(1, request('tile-held'));
    await manager.stop(1, { sessionId: 'tile-held', runId: session.runId });
    expect(jobs.add).not.toHaveBeenCalled(); expect(jobs.kill).not.toHaveBeenCalled(); expect(jobs.drop).not.toHaveBeenCalled();
  });
});

describe('quitting with the background runner', () => {
  it('lets go of runs the runner holds, still running', async () => {
    const events: SessionEvent[] = []; const heldPty = new FakePty();
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held: { spawn: async () => heldPty as unknown as IPty, take: async () => null } });
    managers.push(manager);
    await manager.start(1, request('tile-held'));
    await manager.dispose(false);
    expect(heldPty.kill).not.toHaveBeenCalled(); expect(manager.processIds()).toEqual([]); expect(manager.hasSessions).toBe(false);
    expect(events.some((event) => event.type === 'exit')).toBe(false);
  });
  it('gives the held runs back, still running, when the person keeps Trace open after a quit that could not stop everything', async () => {
    const events: SessionEvent[] = []; const heldPty = new FakePty(); heldPty.pid = 4321;
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {}, isAlive: () => false, waitMilliseconds: 5 }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held: { spawn: async () => heldPty as unknown as IPty, take: async () => null } });
    managers.push(manager);
    const session = await manager.start(1, request('tile-held'));
    // A window going away while the quit asks must not stop a channel the quit leaves running.
    await manager.dispose(false); await manager.stopOwner(1); expect(heldPty.kill).not.toHaveBeenCalled();
    manager.reopen();
    expect(manager.processIds()).toEqual([4321]); expect(manager.running().map((run) => run.sessionId)).toEqual(['tile-held']);
    manager.write(1, { sessionId: 'tile-held', runId: session.runId, data: 'ls\r' }); expect(heldPty.write).toHaveBeenCalledWith('ls\r');
    heldPty.data('still here'); await new Promise((resolve) => setTimeout(resolve, 30));
    expect(events.some((event) => event.type === 'data' && event.data === 'still here')).toBe(true);
    await manager.stop(1, { sessionId: 'tile-held', runId: session.runId }); expect(heldPty.kill).toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'exit', runId: session.runId });
  });
});

describe('updates with the background runner', () => {
  it('counts only runs an update would stop', async () => {
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: () => new FakePty() as unknown as IPty, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), held: { spawn: async () => new FakePty() as unknown as IPty, take: async () => null } });
    managers.push(manager);
    await manager.start(1, request('tile-held'));
    expect(manager.hasSessions).toBe(true); expect(manager.blocksUpdate(true, false)).toBe(false); expect(manager.blocksUpdate(false, false)).toBe(true);
    expect(manager.updateBlockers(true, false)).toEqual([]); expect(manager.updateBlockers(false, false)).toEqual([{ sessionId: 'tile-held', starting: false }]);
    // One still starting may become any of them, so it holds the update too, and is said to be starting.
    const start = manager.start(1, request('tile-soon')); expect(manager.updateBlockers(true, false)).toEqual([{ sessionId: 'tile-soon', starting: true }]); expect(manager.blocksUpdate(true, false)).toBe(true); await start; expect(manager.updateBlockers(true, false)).toEqual([]);
  });
});

describe('plugin tiles', () => {
  it('run the program Trace finds for the plugin and tile the channel names', async () => {
    const spawn = vi.fn((_file: string, _args: string[], _options: unknown) => new FakePty() as unknown as IPty);
    const pluginTile = vi.fn(() => ({ file: '/node', args: ['/plugins/sample/sample.js', 'tile'], env: { PATH: '/bin', TRACE_PLUGIN_ID: 'fixture.sample' } }));
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), pluginTile });
    managers.push(manager);
    await manager.start(1, { ...request('tile-board'), config: { engine: 'shell' as const, plugin: { id: 'fixture.sample', tile: 'board' } } });
    expect(pluginTile).toHaveBeenCalledWith({ id: 'fixture.sample', tile: 'board' });
    expect(spawn.mock.calls[0][0]).toBe('/node'); expect(spawn.mock.calls[0][1]).toEqual(['/plugins/sample/sample.js', 'tile']);
    expect((spawn.mock.calls[0][2] as { env: Record<string, string> }).env.TRACE_PLUGIN_ID).toBe('fixture.sample');
    await expect(manager.start(1, { ...request('tile-bad'), config: { engine: 'shell' as const, plugin: { id: '../x', tile: 'board' } } })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('custom agent runs (docs/custom-agents.md)', () => {
  it('starts the program the host built, reads its screen for Needs you and Done, and refuses without the custom launch', async () => {
    const processes: FakePty[] = []; const events: SessionEvent[] = []; const started: string[] = [];
    const spawn = vi.fn(() => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; });
    const discover = vi.fn(async (engine: CLIEngine) => engines(engine));
    const customLaunch = vi.fn(async () => ({ file: '/bin/agent', args: ['--yes'], env: { PATH: '/bin', AGENT: '1' }, status: { waiting: ['Allow\?'], turnEnd: ['^> $'] }, name: 'Aider' }));
    const manager = new PtyManager((_owner, event) => events.push(event), { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover, customLaunch, onStarted: (session) => started.push(session.engine), environment: () => ({ PATH: '/bin' }) }); managers.push(manager);
    const config = { engine: 'custom' as const, agentId: 'aider', model: '' };
    const session = await manager.start(1, { sessionId: 'c1', cwd: process.cwd(), config, cols: 80, rows: 24 });
    expect(session.engine).toBe('custom'); expect(discover).not.toHaveBeenCalled(); expect(started).toEqual(['custom']);
    expect(spawn).toHaveBeenCalledWith('/bin/agent', ['--yes'], expect.objectContaining({ env: expect.objectContaining({ AGENT: '1', TERM: 'xterm-256color' }) }));
    processes[0].data('Allow? (y/n)'); await new Promise((resolve) => setTimeout(resolve, 450));
    expect(events.find((event) => event.type === 'attention')).toMatchObject({ message: 'Allow? (y/n)' });
    manager.write(1, { sessionId: 'c1', runId: session.runId, data: 'y\r' }); processes[0].data('\x1b[2J\x1b[H');
    await new Promise((resolve) => setTimeout(resolve, 300)); processes[0].data('Done.\r\n> '); await new Promise((resolve) => setTimeout(resolve, 450));
    expect(events.filter((event) => event.type === 'answered').map((event) => (event as { finished?: true }).finished ?? false)).toEqual([false, true]);
    const bare = new PtyManager(() => {}, { spawn, discover, environment: () => ({ PATH: '/bin' }) }); managers.push(bare);
    await expect(bare.start(1, { sessionId: 'c2', cwd: process.cwd(), config, cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'CUSTOM_AGENTS', message: 'Custom agents are unavailable: Trace’s storage could not be opened.' });
  });
  it('says a run started with its first request as arguments is mid-turn until that turn ends', async () => {
    const processes: FakePty[] = []; const spawn = vi.fn(() => { const pty = new FakePty(); processes.push(pty); return pty as unknown as IPty; });
    const customLaunch = vi.fn(async () => ({ file: '/bin/agent', args: ['--message', 'Fix it'], env: { PATH: '/bin' }, status: { turnEnd: ['^> $'] }, name: 'Aider', prompted: true }));
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn, discover: async (engine) => engines(engine), customLaunch, environment: () => ({ PATH: '/bin' }) }); managers.push(manager);
    await manager.start(1, { sessionId: 'c3', cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'aider', model: '' }, cols: 80, rows: 24, firstRequest: 'Fix it' });
    expect(manager.midTurn('c3')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300)); processes[0].data('Done.\r\n> '); await new Promise((resolve) => setTimeout(resolve, 450));
    expect(manager.midTurn('c3')).toBe(false);
  });
  it('runs a custom agent’s chat over ACP (phase 2): its acp launch, the channel’s level, its name for a Round Table, no screen reading', async () => {
    const processes: FakePty[] = []; const chats: ChatEnvelope[] = []; const terminal = vi.fn();
    const agent = { name: 'Fake ACP', prefix: 'acp', modes: { ask: 'read-only', full: 'yolo' }, allowEdits: true, mcpServers: [] };
    const customLaunch = vi.fn(async () => ({ file: '/bin/fake-acp', args: ['acp'], env: { PATH: '/bin' }, status: undefined, name: 'Fake ACP', chat: agent, level: 'full' as const }));
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawn: terminal, discover: async (engine) => engines(engine), customLaunch, environment: () => ({ PATH: '/bin' }), onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: (file, args) => { expect([file, args]).toEqual(['/bin/fake-acp', ['acp']]); const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const session = await manager.start(1, { sessionId: 'acp1', cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'fake-acp', model: '', chat: true, permissions: 'full' }, cols: 80, rows: 24 });
    expect(terminal).not.toHaveBeenCalled();
    const written = () => processes[0].write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id?: number; method?: string; params?: Record<string, unknown> });
    const answer = (method: string, result: Record<string, unknown>) => { const request = written().filter((line) => line.method === method).at(-1)!; processes[0].data(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n'); };
    answer('initialize', { protocolVersion: 1, agentCapabilities: {} });
    answer('session/new', { sessionId: 'S1', modes: { currentModeId: 'default', availableModes: [] } });
    // Full access asks for the definition's full mode; the answer confirms it, and the chat is ready.
    expect(written().at(-1)).toMatchObject({ method: 'session/set_mode', params: { sessionId: 'S1', modeId: 'yolo' } });
    answer('session/set_mode', {});
    expect(chats.map((envelope) => envelope.event)).toContainEqual({ type: 'ready', conversationId: 'S1', model: null });
    const host = (manager as unknown as { tableHost(): { run(runId: string): { engine: string; agentName?: string; permissions?: string } | null } }).tableHost();
    expect(host.run(session.runId)).toMatchObject({ engine: 'custom', agentName: 'Fake ACP', permissions: 'full' });
    // A channel's message: nobody is asked, as with Claude Code and Codex.
    const head = '[Message from CH1 (Fix) · 0011aabb]'; manager.capTurn('acp1', 'ask', head, undefined, false, ['Bash(gh pr view:*)', PRINT_RULE]); manager.chat(1, { action: 'send', sessionId: 'acp1', runId: session.runId, text: `${head}\n\nCheck it.`, images: [] }); answer('session/set_mode', {});
    const ask = (id: number, command: string, more: Record<string, unknown> = {}, call: Record<string, unknown> = {}) => { processes[0].data(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 'S1', toolCall: { toolCallId: `t${id}`, kind: 'execute', title: command, rawInput: { command, ...more }, ...call }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } }) + '\n'); return (written().find((line) => line.id === id && !line.method) as { result?: { outcome?: { optionId?: string } } } | undefined)?.result?.outcome?.optionId; };
    expect([ask(901, 'gh pr view 12'), ask(902, 'git push')]).toEqual(['yes', 'no']);
    // Only in the chat's own folder, and with nothing Trace does not know.
    expect([ask(903, 'gh pr view 12', { cwd: process.cwd(), timeout: 1000, description: 'Look' }), ask(904, 'gh pr view 12', { workdir: '.' }), ask(905, 'gh pr view 12', { cwd: os.tmpdir() }), ask(906, 'gh pr view 12', { workdir: '..' }), ask(907, 'gh pr view 12', { env: { GH_REPO: 'x/y' } }), ask(908, 'gh pr view 12', {}, { locations: [{ path: os.tmpdir() }] })]).toEqual(['yes', 'yes', 'no', 'no', 'no', 'no']);
    // By whatever title its tool has: on Windows PowerShell may run it, which makes several words of one with a comma.
    for (const [at, call] of [{}, { kind: 'other', title: 'Bash' }, { kind: undefined, title: 'Bash' }].entries()) expect([ask(950 + at * 2, 'gh pr view 12', {}, call), ask(951 + at * 2, 'gh pr view 12,-R,other/private', {}, call)], JSON.stringify(call)).toEqual(['yes', process.platform === 'win32' ? 'no' : 'yes']);
    expect([ask(940, "sed -n -e '1,40p' -e '60,80p' package.json"), ask(941, 'sed -n 5p ../a.ts'), ask(942, 'sed -i 5p package.json'), ask(943, 'sed -n 5p package.json', { cwd: os.tmpdir() })], 'printing lines').toEqual(['yes', 'no', 'no', 'no']);
    // Whatever kind it gives a command: Trace goes by the tool's name.
    for (const [n, title] of ['Shell', 'Bash'].entries()) expect([ask(910 + n * 3, 'gh pr view 12', {}, { kind: 'other', title }), ask(911 + n * 3, 'gh pr view 12', { cwd: os.tmpdir() }, { kind: 'other', title }), ask(912 + n * 3, 'gh pr view 12', { cwd: os.tmpdir() }, { kind: undefined, title })], title).toEqual(['yes', 'no', 'no']);
    
    // A folder in the chat's own named as its place counts as where it runs, as gh reads the checkout there; a file does not. Nor is it known which of two commands runs.
    const inner = { locations: [{ path: 'electron' }] }; expect([ask(960, 'gh pr view 12', {}, inner), ask(961, 'sed -n 5p package.json', {}, inner), ask(962, 'gh pr view 12', {}, { locations: [{ path: process.cwd() }, { path: 'package.json' }] }), ask(963, 'gh pr view 12', { CommandLine: 'git push' }), ask(964, 'gh pr view 12', { CommandLine: 'gh pr view 12' })]).toEqual(['no', 'no', 'yes', 'no', 'yes']);
    // What it said of the command before it asked counts too: another folder, or another command, in either.
    const told = (id: number, rawInput: Record<string, unknown>, more: Record<string, unknown> = {}) => processes[0].data(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S1', update: { sessionUpdate: 'tool_call', toolCallId: `t${id}`, kind: 'execute', title: 'Shell', rawInput, ...more } } }) + '\n'); const view = 'gh pr view 12'; const away = { command: view, cwd: os.tmpdir() };
    told(920, { command: view }); expect(ask(920, view), 'the same').toBe('yes'); told(921, away); expect(ask(921, view), 'only when told').toBe('no'); told(922, { command: view }); expect(ask(922, view, { cwd: os.tmpdir() }), 'only when asked').toBe('no'); told(923, { command: view }, { locations: [{ path: os.tmpdir() }] }); expect(ask(923, view), 'its place').toBe('no');
    told(924, {}); told(924, away, { sessionUpdate: 'tool_call_update' }); expect(ask(924, view), 'in an update').toBe('no'); told(925, { command: 'git push' }); expect(ask(925, view), 'another command').toBe('no'); told(926, {}); expect(ask(926, view), 'nothing told').toBe('yes'); told(927, away); told(927, { command: view }); expect(ask(927, view), 'announced twice').toBe('no');
    told(928, away); told(928, {}, { sessionUpdate: 'tool_call_update', status: 'completed' }); told(928, { command: view }); expect(ask(928, view), 'its ID used again for another').toBe('yes');
    told(929, { CommandLine: 'git push' }); expect(ask(929, view), 'another command, by its other name').toBe('no'); told(930, {}); told(930, {}, { sessionUpdate: 'tool_call_update', locations: [{ path: os.tmpdir() }] }); expect(ask(930, view), 'a place in an update').toBe('no'); told(965, { command: view }, inner); expect(ask(965, view), 'a folder inside, when told').toBe('no'); told(966, { command: view, CommandLine: 'git push' }); expect(ask(966, view), 'two commands, when told').toBe('no');
    // A stopped turn's call never ends, and the next turn may use its ID for another. One only asked for late is still the earlier call.
    told(931, away); told(932, away); manager.chat(1, { action: 'interrupt', sessionId: 'acp1', runId: session.runId }); answer('session/prompt', { stopReason: 'cancelled' });
    manager.capTurn('acp1', 'ask', head, undefined, false, ['Bash(gh pr view:*)']); manager.chat(1, { action: 'send', sessionId: 'acp1', runId: session.runId, text: `${head}\n\nAgain.`, images: [] });
    // Back to its own level after the stop, then to Ask again: the message goes once both are confirmed.
    answer('session/set_mode', {}); answer('session/set_mode', {}); expect(JSON.stringify(written().at(-1))).toContain('Again.');
    told(931, { command: view }); expect(ask(931, view), 'its ID used again after a stop').toBe('yes'); expect(ask(932, view), 'asked for after its turn').toBe('no'); told(931, away); expect(ask(933, view, {}, { toolCallId: 't931' }), 'told again in this turn').toBe('no');
    expect(chats.some((chat) => chat.event.type === 'permission')).toBe(false); answer('session/prompt', { stopReason: 'end_turn' }); manager.chat(1, { action: 'send', sessionId: 'acp1', runId: session.runId, text: 'mine', images: [] }); answer('session/set_mode', {}); answer('session/prompt', { stopReason: 'end_turn' }); processes[0].write.mockClear();
    // It answers one message at a time: a second while it replies (from Tasks, say) is refused, and goes once it is done.
    const send = (text: string) => manager.chat(1, { action: 'send', sessionId: 'acp1', runId: session.runId, text, images: [] });
    send('first'); expect(() => send('second')).toThrow(expect.objectContaining({ code: 'CHAT_BUSY', message: 'Fake ACP answers one message at a time. Send this once its reply has finished.' }));
    expect(written().filter((line) => line.method === 'session/prompt')).toHaveLength(1);
    answer('session/prompt', { stopReason: 'end_turn' }); send('second'); expect(written().filter((line) => line.method === 'session/prompt')).toHaveLength(2);
    // Stopped mid-turn, the turn is cancelled before the program is: Hermes runs turns in its gateway, which outlives `hermes acp` (docs/hermes.md).
    const stopping = manager.stop(1, { sessionId: 'acp1', runId: session.runId }); await new Promise((resolve) => setTimeout(resolve, 50));
    expect(written().at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 'S1' } }); processes[0].exit({ exitCode: 0 }); await stopping;
    // A side question on it opens a copy of its session (session/fork), not a new session without its conversation.
    await manager.start(1, { sessionId: 'acp-side', cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'fake-acp', model: '', chat: true, forkOf: 'S1' }, cols: 80, rows: 24 });
    const side = () => processes[1].write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id?: number; method?: string; params?: Record<string, unknown> });
    processes[1].data(JSON.stringify({ jsonrpc: '2.0', id: side()[0].id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {} } } } }) + '\n');
    expect(side().map((line) => line.method)).toEqual(['initialize', 'session/fork']); expect(side()[1].params).toMatchObject({ sessionId: 'S1' });
    // A terminal-only definition can't be a chat.
    const plain = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, discover: async (engine) => engines(engine), customLaunch: async () => ({ file: '/bin/agent', args: [], env: {}, status: undefined, name: 'Aider' }), environment: () => ({ PATH: '/bin' }) }); managers.push(plain);
    await expect(plain.start(1, { sessionId: 'acp2', cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'aider', model: '', chat: true }, cols: 80, rows: 24 })).rejects.toMatchObject({ code: 'AGENT_NO_CHAT' });
  });
  it('takes a message during a Hermes chat’s reply, which its stream adds to the turn (docs/hermes.md)', async () => {
    const processes: FakePty[] = []; const chats: ChatEnvelope[] = [];
    const agent = { name: 'Hermes Agent', prefix: 'acp', modes: {}, allowEdits: true, mcpServers: [], steer: HERMES_STEER };
    const customLaunch = vi.fn(async () => ({ file: '/bin/hermes', args: ['acp'], env: { PATH: '/bin' }, status: undefined, name: 'Hermes Agent', chat: agent, level: 'ask' as const }));
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, discover: async (engine) => engines(engine), customLaunch, environment: () => ({ PATH: '/bin' }), onChat: (_owner, envelope) => chats.push(envelope),
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const session = await manager.start(1, { sessionId: 'h1', cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'hermes', model: '', chat: true }, cols: 80, rows: 24 });
    const written = () => processes[0].write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id?: number; method?: string; params?: { prompt?: { text?: string }[] } });
    const reply = (method: string, result: Record<string, unknown>) => processes[0].data(JSON.stringify({ jsonrpc: '2.0', id: written().filter((line) => line.method === method).at(-1)!.id, result }) + '\n');
    const update = (value: Record<string, unknown>) => processes[0].data(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S1', update: value } }) + '\n');
    reply('initialize', { protocolVersion: 1, agentCapabilities: {} }); reply('session/new', { sessionId: 'S1', modes: { currentModeId: 'default', availableModes: [] } });
    update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'steer', description: 'steer' }] });
    const send = (text: string) => manager.chat(1, { action: 'send', sessionId: 'h1', runId: session.runId, text, images: [] });
    send('first'); update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } });
    expect(() => send('second')).not.toThrow();
    expect(written().filter((line) => line.method === 'session/prompt').map((line) => line.params?.prompt?.[0]?.text)).toEqual(['first', '/steer second']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chats.map((envelope) => envelope.event).filter((event) => event.type === 'user').map((event) => (event as { text: string }).text)).toEqual(['first', 'second']);
  });
});

describe('chats kept in the background runner', () => {
  const fixtureScript = path.join(__dirname, '../../../scripts/fixtures/claude-stream-fixture.cjs');
  const chatEngine = (): DiscoveredEngine => { const engine = engines('claude'); engine.executable = { file: process.execPath, prefixArgs: [fixtureScript], extraEnv: {}, displayPath: 'claude' }; return engine; };
  const chatRequest = (sessionId: string) => ({ sessionId, cwd: process.cwd(), config: { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cols: 80, rows: 24 });
  const until = async (check: () => boolean) => { for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(check()).toBe(true); };

  /**
   * A stand-in for the runner holding one chat: the fixture CLI with real pipes, its journal kept as the runner keeps it
   * (journal.ts), and a connection that a quitting Trace lets go of, while the CLI goes on. take() is what a Trace that
   * opens again gets: the journal, and output after it held for the replayed chat (RunnerPty.held).
   */
  class Holder {
    journal = new Journal(); child!: ChatProcess; meta!: HeldMeta; exited = false; private connection = 0; private held: string[] | null = null;
    private listeners: { connection: number; data: (data: string) => void }[] = [];
    spawn = async (file: string, args: string[], options: IPtyForkOptions, meta: HeldMeta) => {
      this.meta = meta; this.child = spawnChatProcess(file, args, options); this.child.onExit(() => { this.exited = true; });
      this.child.onData((data) => { this.journal.add('out', Buffer.from(data)); if (this.held) this.held.push(data); else for (const listener of this.listeners) if (listener.connection === this.connection) listener.data(data); });
      return this.facade();
    };
    private facade(): NotedChat {
      const connection = this.connection; const child = this.child;
      return { pid: child.pid, cols: 80, rows: 24, process: 'claude', handleFlowControl: false,
        onData: (data: (text: string) => void) => { this.listeners.push({ connection, data }); const held = this.held; if (held) { this.held = null; for (const text of held) data(text); } return { dispose() {} }; },
        onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => child.onExit((event) => { if (connection === this.connection) listener(event); }),
        onStderr: () => {}, write: (data: string) => { this.journal.add('in', Buffer.from(data)); child.write(data); }, note: (bytes: Buffer) => { this.journal.add('note', bytes); },
        kill: (signal?: string) => child.kill(signal), resize: () => {}, pause: () => {}, resume: () => {}, clear: () => {} } as unknown as NotedChat;
    }
    /** Trace quit: it hears nothing more of the chat, which goes on. */
    quit() { this.connection++; }
    /** `later`: output the CLI wrote after the journal was read, held for the listener (as one socket chunk can bring it). */
    take(overflowed = false, later: string[] = []): HeldRun { const journal = decodeJournal(this.journal.encode()); this.held = [...later]; return { pty: this.facade() as unknown as IPty, meta: this.meta, tail: '', journal: overflowed ? { overflowed: true, entries: [] } : journal }; }
  }
  function trace(holder: Holder, options: { kept?: () => HeldRun | null; chatsHeld?: boolean; levels?: boolean; defaultEffort?: () => Promise<string> } = {}) {
    const chats: ChatEnvelope[] = []; const replays: ChatEnvelope[] = []; const events: SessionEvent[] = []; const adopted: string[] = []; const windows: [string, number][] = [];
    const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'from the transcript', images: 0 }], results: {} };
    const manager = new PtyManager((_owner, event) => events.push(event), { discover: async () => { const found = chatEngine(); if (options.levels) found.info.supportsPermissions = true; return found; }, environment: () => ({ ...process.env } as Record<string, string>), stopDependencies: { platform: 'linux', signalGroup: () => {} },
      ...(options.defaultEffort && { defaultEffort: options.defaultEffort }), onReplay: (_, envelope) => replays.push(envelope),
      onChat: (_owner, envelope) => chats.push(envelope), chatHistory: (config) => config.resumeId === '11111111-2222-4333-8444-555555555555' ? history : null, onAdopted: (session) => adopted.push(session.runId), onContextWindow: (runId, size) => windows.push([runId, size]),
      held: { spawn: async () => { throw new Error('Terminals are not held here.'); }, spawnChat: holder.spawn, take: async () => options.kept?.() ?? null }, chatsHeld: () => options.chatsHeld ?? true });
    managers.push(manager);
    return { manager, chats, replays, events, adopted, windows, said: (type: string) => chats.filter((chat) => chat.event.type === type).map((chat) => chat.event) };
  }

  it('starts a chat there only when the person turned that on', async () => {
    const holder = new Holder(); const off = trace(holder, { chatsHeld: false });
    await off.manager.start(1, chatRequest('not-kept')); expect(holder.meta).toBeUndefined();
  });

  it('keeps a chat running through a restart, and takes it up with its approval still open and its reply still going', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('kept'));
      expect(holder.meta).toMatchObject({ session: { sessionId: 'kept', runId: session.runId }, chat: { level: 'ask' } }); expect(holder.meta.chat!.seed).toMatch(SEED);
      first.manager.chat(1, { action: 'send', sessionId: 'kept', runId: session.runId, text: 'please write a file', images: [] });
      await until(() => first.said('permission').length === 1);
      // Trace quits, leaving the chat running (its approval waits for the person), and opens again.
      await first.manager.dispose(false); holder.quit(); expect(holder.exited).toBe(false);
      const second = trace(holder, { kept: () => holder.take(), defaultEffort: async () => 'Medium' });
      const taken = await second.manager.start(1, chatRequest('kept'));
      await until(() => second.replays.some(({ event }) => event.type === 'ready' && event.effort === 'Medium (default)'));
      expect(second.said('ready')[0]).not.toHaveProperty('effort', 'Medium (default)');
      expect(taken).toMatchObject({ sessionId: 'kept', runId: session.runId, pid: holder.child.pid }); expect(second.adopted).toEqual([session.runId]);
      expect(taken).not.toHaveProperty('restarted'); expect(second.manager.chatState('kept')).not.toHaveProperty('restarted');
      expect(second.events.map((event) => event.type)).toEqual(['started', 'attention']);
      // The conversation from the CLI's transcript, still working; its model; and the approval, answerable.
      // The command list too, kept from the journal (Replayed.commands).
      expect(second.chats.map((chat) => chat.event.type)).toEqual(['history', 'ready', 'commands', 'permission']);
      expect(second.said('history')[0]).toMatchObject({ messages: [{ text: 'from the transcript' }], working: true });
      const permission = second.said('permission')[0] as { requestId: string }; expect(permission.requestId).toBe((first.said('permission')[0] as { requestId: string }).requestId);
      expect(second.manager.midTurn('kept')).toBe(true);
      second.manager.chat(1, { action: 'answer', sessionId: 'kept', runId: session.runId, requestId: permission.requestId, allow: true });
      await until(() => second.said('done').length === 1);
      expect(second.said('tool-result')[0]).toMatchObject({ text: 'File written.' }); expect(second.manager.midTurn('kept')).toBe(false);
      // It goes on as any chat, its actions noted for the next restart.
      second.manager.chat(1, { action: 'send', sessionId: 'kept', runId: session.runId, text: 'hello', images: [] });
      await until(() => second.said('done').length === 2);
      expect(JSON.stringify(second.said('assistant'))).toContain('You said: hello');
      const notes = decodeJournal(holder.journal.encode()).entries.filter((entry) => entry.dir === 'note').map((entry) => (JSON.parse(entry.data.subarray(6).toString()) as { do: string }).do);
      expect(notes).toEqual(['start', 'send', 'answer', 'send']);
      // And a second restart takes it up again, the whole journal replayed.
      await second.manager.dispose(false); holder.quit();
      const third = trace(holder, { kept: () => holder.take() }); await third.manager.start(1, chatRequest('kept'));
      expect(third.chats.map((chat) => chat.event.type)).toEqual(['history', 'ready', 'commands']); expect(third.said('history')[0]).not.toHaveProperty('working');
    } finally { holder.child?.kill(); }
  });

  it('a kept chat whose journal ends in a Discord turn’s strict Ask has it cleared when taken up (no cap outlives a restart)', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('strict-kept'));
      first.manager.capTurn('strict-kept', 'ask', '[Discord · Kim]', undefined, true);
      first.manager.chat(1, { action: 'send', sessionId: 'strict-kept', runId: session.runId, text: '[Discord · Kim]\nslow-fixture-reply', images: [] });
      await first.manager.dispose(false); holder.quit();
      const second = trace(holder, { kept: () => holder.take() }); await second.manager.start(1, chatRequest('strict-kept'));
      const strict = decodeJournal(holder.journal.encode()).entries.filter((entry) => entry.dir === 'note').map((entry) => JSON.parse(entry.data.subarray(6).toString()) as { do: string; value?: boolean }).filter((note) => note.do === 'strict').map((note) => note.value);
      expect(strict).toEqual([true, false]);
      expect(second.manager.stampOf('strict-kept')).toBeNull(); expect(second.manager.stampOf('nothing-here')).toBeUndefined(); expect(second.manager.seatedAtTable('strict-kept')).toBe(false);
    } finally { holder.child?.kill(); }
  });

  it('a chat held at a channel’s message’s level is not kept over a quit, so it starts again at its own level; after the person’s next message it is', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('alone-kept')); const head = '[Message from CH1 (Fix) · 0011aabb]';
      const send = async (text: string) => { const ended = first.said('done').length; first.manager.chat(1, { action: 'send', sessionId: 'alone-kept', runId: session.runId, text, images: [] }); await until(() => first.said('done').length > ended); };
      expect(first.manager.heldCount).toBe(1); first.manager.capTurn('alone-kept', 'ask', head, undefined, false, []); expect(first.manager.heldCount, 'not sent yet').toBe(1);
      await send(`${head}\n\nhello`); expect(first.manager.heldCount).toBe(0); expect(first.manager.updateImpact(true, true)[0].update).toBe('Stops and resumes conversation'); expect(first.manager.blocksUpdate(true, true)).toBe(false);
      // Joined by the person mid-turn, it is at the lower level still.
      first.manager.capTurn('alone-kept', 'ask', head, undefined, false, []); first.manager.chat(1, { action: 'send', sessionId: 'alone-kept', runId: session.runId, text: `${head}\nslow-fixture-reply`, images: [] }); first.manager.chat(1, { action: 'send', sessionId: 'alone-kept', runId: session.runId, text: 'mine too', images: [] }); expect(first.manager.heldCount).toBe(0); const replied = () => JSON.stringify(first.said('assistant')).includes('mine too'); await until(() => replied() && !first.manager.midTurn('alone-kept'));
      await send('mine'); expect(first.manager.heldCount).toBe(1);
      // A routine waiting above an ended one changes nothing of it.
      first.manager.capTurn('alone-kept', 'ask', head, undefined, false, []); await send(`${head}\n\nhello`); first.manager.capTurn('alone-kept', 'edits', '[Routine "Check" · webhook]'); expect(first.manager.heldCount).toBe(0); first.manager.uncapTurn('alone-kept'); await send('mine'); expect(first.manager.heldCount).toBe(1);
      first.manager.capTurn('alone-kept', 'ask', head, undefined, false, []); await send(`${head}\n\nhello again`); await first.manager.dispose(false); await until(() => holder.exited);
    } finally { holder.child?.kill(); }
  });

  it('takes up a chat in which Trace declined something while nobody was asked', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('declined-kept')); const head = '[Message from CH1 (Fix) · 0011aabb]';
      const send = async (text: string) => { const ended = first.said('done').length; first.manager.chat(1, { action: 'send', sessionId: 'declined-kept', runId: session.runId, text, images: [] }); await until(() => first.said('done').length > ended); };
      first.manager.capTurn('declined-kept', 'ask', head, undefined, false, []); await send(`${head}\n\nplease write a file`); expect(first.said('permission')).toEqual([]); await send('mine'); expect(first.manager.heldCount).toBe(1);
      const notes = decodeJournal(holder.journal.encode()).entries.filter((entry) => entry.dir === 'note').map((entry) => JSON.parse(entry.data.subarray(6).toString()) as { do: string; allow?: boolean; by?: string }); expect(notes.filter((note) => note.do === 'answer')).toEqual([expect.objectContaining({ allow: false, by: 'trace' })]);
      await first.manager.dispose(false); holder.quit(); const second = trace(holder, { kept: () => holder.take() }); const taken = await second.manager.start(1, chatRequest('declined-kept'));
      expect(taken).toMatchObject({ runId: session.runId, pid: holder.child.pid }); expect(taken).not.toHaveProperty('restarted'); expect(second.said('permission')).toEqual([]); expect(second.manager.midTurn('declined-kept')).toBe(false);
    } finally { holder.child?.kill(); }
  });
  it('starts a chat at Allow edits again at that level after a quit in the middle of an agent’s message', async () => {
    const holder = new Holder(); const again = new Holder(); const request = { ...chatRequest('edits-again'), config: { ...chatRequest('edits-again').config, permissions: 'edits' as const } }; const head = '[Message from CH1 (Fix) · 0011aabb]';
    const level = (manager: PtyManager, runId: string) => (manager as unknown as { tableHost(): { run(runId: string): { permissions?: string } | null } }).tableHost().run(runId)?.permissions;
    try {
      const first = trace(holder, { levels: true }); const session = await first.manager.start(1, request); expect(level(first.manager, session.runId)).toBe('edits'); first.manager.capTurn('edits-again', 'ask', head, undefined, false, []);
      first.manager.chat(1, { action: 'send', sessionId: 'edits-again', runId: session.runId, text: `${head}\nslow-fixture-reply`, images: [] }); expect(level(first.manager, session.runId)).toBe('ask');
      // The window, which keeps the chat's level for the next start, is told of no other.
      await first.manager.dispose(false); await until(() => holder.exited); expect(first.said('permissions')).toEqual([]); expect(first.events.find((event) => event.type === 'started')).not.toMatchObject({ session: { config: { permissions: 'ask' } } });
      const second = trace(again, { levels: true }); const fresh = await second.manager.start(1, request); expect(fresh.runId).not.toBe(session.runId); expect(level(second.manager, fresh.runId)).toBe('edits');
      second.manager.chat(1, { action: 'send', sessionId: 'edits-again', runId: fresh.runId, text: 'mine', images: [] }); await until(() => second.said('done').length === 1); expect(level(second.manager, fresh.runId)).toBe('edits');
    } finally { holder.child?.kill(); again.child?.kill(); }
  });

  it('hears output that came after the journal only once the window has the run, so an approval and a done in it are not lost', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('late'));
      first.manager.chat(1, { action: 'send', sessionId: 'late', runId: session.runId, text: 'slow-fixture-reply', images: [] });
      await until(() => first.said('ready').length === 1);
      await first.manager.dispose(false); holder.quit();
      // Written after the runner read the journal: an approval, and the turn's end, held for Trace's listener.
      const line = (message: unknown) => JSON.stringify(message) + '\n';
      const later = [line({ type: 'control_request', request_id: 'perm-late', request: { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'ls' }, description: 'List files', tool_use_id: 'toolu_late' } }) + line({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } })];
      const second = trace(holder, { kept: () => holder.take(false, later) });
      await second.manager.start(1, chatRequest('late'));
      expect(second.events.map((event) => event.type)).toEqual(['started', 'attention']);
      expect(second.chats.map((chat) => chat.event.type)).toEqual(['history', 'ready', 'commands', 'permission', 'done']);
      expect(second.chats.every((chat) => chat.runId === session.runId)).toBe(true);
      expect(second.manager.midTurn('late')).toBe(false);
    } finally { holder.child?.kill(); }
  });

  it('shows a suggested reply live, but not one in the journal it replays when it takes the chat up', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('suggested'));
      first.manager.chat(1, { action: 'send', sessionId: 'suggested', runId: session.runId, text: 'suggest-fixture', images: [] });
      await until(() => first.said('suggestion').length === 1); expect(first.said('suggestion')).toEqual([{ type: 'suggestion', text: 'Now add a test for it.' }]);
      await first.manager.dispose(false); holder.quit();
      // The replay goes through the same result and prompt_suggestion: muted, so the window gets the conversation only.
      const second = trace(holder, { kept: () => holder.take() }); await second.manager.start(1, chatRequest('suggested'));
      expect(second.chats.map((chat) => chat.event.type)).toEqual(['history', 'ready', 'commands']);
    } finally { holder.child?.kill(); }
  });

  it('does not say an update keeps a chat running once the runner has dropped its record', async () => {
    const holder = new Holder();
    try {
      const { manager } = trace(holder); await manager.start(1, chatRequest('long')); expect(manager.updateImpact(true, true)).toMatchObject([{ sessionId: 'long', update: 'Keeps running' }]);
      const run = (manager as unknown as { runs: Map<string, { tape: { grown: number } }> }).runs.get('long')!; run.tape.grown = JOURNAL_BYTES + 1;
      expect(manager.updateImpact(true, true)).toMatchObject([{ update: 'Stops and resumes conversation' }]); expect(manager.blocksUpdate(true, true)).toBe(false); expect(manager.blocksUpdate(true, false)).toBe(true);
    } finally { holder.child?.kill(); }
  });

  it('stops a kept chat it cannot take up, starts its conversation again, and says why in the thread', async () => {
    const holder = new Holder();
    try {
      const first = trace(holder); const session = await first.manager.start(1, chatRequest('lost'));
      first.manager.chat(1, { action: 'send', sessionId: 'lost', runId: session.runId, text: 'hi', images: [] }); await until(() => first.said('done').length === 1);
      await first.manager.dispose(false); holder.quit();
      const second = trace(holder, { kept: () => holder.take(true), chatsHeld: false });
      const started = await second.manager.start(1, chatRequest('lost'));
      await until(() => holder.exited); expect(started.runId).not.toBe(session.runId);
      // Said with the start, so a reply Trace quit in the middle of is asked to go on (resumeChannels, BotChats.takeUp).
      expect(started.restarted).toBe(true); expect(second.manager.chatState('lost')).toMatchObject({ restarted: true });
      expect(second.said('notice')).toEqual([{ type: 'notice', text: expect.stringContaining('passed the 32 MB') }]);
    } finally { holder.child?.kill(); }
  });
});

describe('a Gemini CLI bot’s chat kept in the background runner', () => {
  /** A stand-in runner and agy: the journal as the runner keeps it, and what agy says, heard only by a Trace that is there. */
  function keptGemini() {
    const journal = new Journal(); const wrote: { id?: number | string; method?: string; params?: { modeId?: string; prompt?: { text: string }[] }; result?: { outcome?: { optionId?: string } } }[] = []; let meta: HeldMeta | undefined; let heard: ((data: string) => void) | null = null;
    const facade = () => ({ pid: 99999999, cols: 80, rows: 24, process: 'agy', handleFlowControl: false, onData: (data: (text: string) => void) => { heard = data; return { dispose() {} }; }, onExit: () => ({ dispose() {} }), onStderr: () => {},
      write: (data: string) => { journal.add('in', Buffer.from(data)); wrote.push(JSON.parse(data)); }, note: (bytes: Buffer) => { journal.add('note', bytes); }, kill: () => {}, resize: () => {}, pause: () => {}, resume: () => {}, clear: () => {} }) as unknown as NotedChat;
    const says = (message: object) => { const line = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'; journal.add('out', Buffer.from(line)); heard?.(line); };
    const reply = (method: string, result: object) => says({ id: wrote.filter((line) => line.method === method).at(-1)!.id, result });
    const switched = () => { const mode = wrote.filter((line) => line.method === 'session/set_mode').at(-1)!.params!.modeId!; reply('session/set_mode', {}); says({ method: 'session/update', params: { sessionId: 'G1', update: { sessionUpdate: 'current_mode_update', currentModeId: mode } } }); return mode; };
    const asks = (id: string, CommandLine: string) => says({ id, method: 'session/request_permission', params: { sessionId: 'G1', toolCall: { toolCallId: id, name: 'run_command', kind: 'execute', title: CommandLine, rawInput: { CommandLine } }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
    const answered = (id: string) => wrote.find((line) => line.id === id && line.result)?.result?.outcome?.optionId;
    const opens = () => { reply('initialize', {}); reply('session/new', { sessionId: 'G1', configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'mode', currentValue: 'default' }] }); return switched(); };
    return { wrote, says, reply, switched, asks, answered, opens, meta: () => meta, spawnChat: async (_file: string, _args: string[], _options: IPtyForkOptions, given: HeldMeta) => { meta = given; return facade(); },
      take: (): HeldRun => ({ pty: facade() as unknown as IPty, meta: JSON.parse(JSON.stringify(meta)) as HeldMeta, tail: '', journal: decodeJournal(journal.encode()) }), quit: () => { heard = null; } };
  }
  const own = Object.assign(new FakePty(), { onStderr: () => {} }); const ACCOUNT = '22222222-3333-4444-8555-666666666666';
  async function open(agy: ReturnType<typeof keptGemini>, options: { again?: boolean; bot?: boolean; safe?: boolean } = {}) {
    const chats: ChatEnvelope[] = []; const asked: { engine: string; env: Record<string, string> }[] = []; const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'from its file', images: 0 }], results: {} };
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines('gemini'); found.info.authentication = { state: 'authenticated', checkedAt: '', message: '' }; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, spawnChat: () => own as unknown as IPty, geminiKnown: () => [], onChat: (_owner, envelope) => chats.push(envelope), asks: () => true, botLevel: () => 'edits', safeActions: () => options.safe !== false, chatHistory: () => history,
      profileEnvironment: (base, id) => ({ ...base, ...(id ? { ACCOUNT: id } : {}) }), suggestions: () => ({ claude: true, others: true }), suggest: (engine, _executable, env) => { asked.push({ engine, env }); return { cancel() {} }; },
      prepareLaunch: (_run, _config, _info, launch) => { if (options.bot !== false) launch.instructions = 'You are Gem.'; },
      held: { spawn: async () => { throw new Error('No terminal here.'); }, spawnChat: agy.spawnChat, take: async () => options.again ? agy.take() : null }, chatsHeld: () => true });
    managers.push(manager); const run = await manager.start(HOST_OWNER, { sessionId: 'gem-kept', cwd: process.cwd(), config: { engine: 'gemini', chat: true, model: '', permissions: 'edits', accountProfileId: ACCOUNT }, cols: 80, rows: 24 }); const reference = { sessionId: run.sessionId, runId: run.runId };
    return { manager, run, asked, events: () => chats.map((chat) => chat.event), send: (text: string) => manager.chatRemote({ action: 'send', ...reference, text, images: [] }), answer: (requestId: string) => manager.chatRemote({ action: 'answer', ...reference, requestId, allow: true }), quit: async () => { await manager.dispose(false); agy.quit(); } };
  }
  it('goes on through a quit: its reply, its approval and its instructions, whatever the safe commands setting is now', async () => {
    const agy = keptGemini(); const first = await open(agy); expect(agy.opens()).toBe('accept-edits'); first.send('look'); expect(agy.wrote.at(-1)!.params!.prompt![0].text).toContain('You are Gem.');
    agy.asks('a1', 'git status'); expect(agy.answered('a1')).toBe('allow'); await first.quit(); agy.asks('a2', 'touch a.txt');
    const second = await open(agy, { again: true, safe: false }); expect(second.run.runId).toBe(first.run.runId); expect(second.run).not.toHaveProperty('restarted');
    expect(second.events().map((event) => event.type)).toEqual(['history', 'ready', 'permission']); expect(second.events()[0]).toMatchObject({ working: true, messages: [{ text: 'from its file' }] }); expect(second.manager.chatState('gem-kept')).toMatchObject({ turnOpen: true, awaiting: true });
    second.answer('gemini-a2'); expect(agy.answered('a2')).toBe('allow'); agy.reply('session/prompt', { stopReason: 'end_turn' }); expect(second.events().at(-1)).toEqual({ type: 'done', isError: false, error: null });
    second.send('and now'); expect(agy.wrote.at(-1)!.params!.prompt).toEqual([{ type: 'text', text: 'and now' }]);
    // Its CLI is found again for suggested replies, on the bot's own account.
    agy.says({ method: 'session/update', params: { sessionId: 'G1', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'All good.' } } } }); await new Promise((resolve) => setTimeout(resolve, 0)); agy.reply('session/prompt', { stopReason: 'end_turn' }); expect(second.asked).toEqual([{ engine: 'gemini', env: { PATH: '/bin', ACCOUNT } }]);
  });
  it('goes back to its own level once a routine’s turn a quit cut off has ended', async () => {
    const agy = keptGemini(); const first = await open(agy); agy.opens(); const head = '[Routine "Check" · schedule]'; first.manager.capTurn('gem-kept', 'ask', head); first.send(`${head}\ncheck it`); expect(agy.switched()).toBe('plan'); await first.quit();
    const second = await open(agy, { again: true }); agy.asks('a1', 'git status'); expect(agy.answered('a1')).toBeUndefined(); agy.reply('session/prompt', { stopReason: 'end_turn' }); expect(agy.switched()).toBe('accept-edits'); second.send('mine'); expect(agy.wrote.at(-1)!.params!.prompt![0].text).toBe('mine');
  });
  it('is a bot’s only: a Gemini channel and a Round Table’s seat still run in Trace', async () => {
    const agy = keptGemini(); await open(agy, { bot: false }); expect(agy.meta()).toBeUndefined();
  });
});

describe.each(['claude', 'codex'] as const)('the level a kept bot chat (%s) goes back to once the turn a quit cut off has ended', (engine) => {
  const HEAD = '[Routine "Check" · schedule]'; const CONVERSATION = '11111111-2222-4333-8444-555555555555';
  /** A stand-in runner and program: the journal as the runner keeps it, and what the program says, heard only by a Trace that is there. */
  function keptChat() {
    const journal = new Journal(); const wrote: Record<string, any>[] = []; let meta: HeldMeta; let heard: ((data: string) => void) | null = null; const exits: ((event: { exitCode: number }) => void)[] = [];
    const facade = () => ({ pid: 99999999, cols: 80, rows: 24, process: engine, handleFlowControl: false, onData: (data: (text: string) => void) => { heard = data; return { dispose() {} }; }, onExit: (listener: (event: { exitCode: number }) => void) => { exits.push(listener); return { dispose() {} }; }, onStderr: () => {},
      write: (data: string) => { journal.add('in', Buffer.from(data)); wrote.push(JSON.parse(data)); }, note: (bytes: Buffer) => { journal.add('note', bytes); }, kill: () => { queueMicrotask(() => exits.forEach((exit) => exit({ exitCode: 0 }))); }, resize: () => {}, pause: () => {}, resume: () => {}, clear: () => {} }) as unknown as NotedChat;
    const says = (...messages: unknown[]) => { for (const message of messages) { const line = JSON.stringify(message) + '\n'; journal.add('out', Buffer.from(line)); heard?.(line); } };
    let turn = 0;
    const program = engine === 'claude' ? {
      opens: () => says({ type: 'control_response', response: { subtype: 'success', request_id: wrote[0].request_id, response: { commands: [] } } }),
      begins: () => says({ type: 'system', subtype: 'init', session_id: CONVERSATION, model: 'm' }, { type: 'assistant', message: { id: `m${++turn}`, content: [{ type: 'text', text: 'Looking.' }] } }),
      ends: () => says({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }),
    } : {
      opens: () => says({ id: 1, result: {} }, { id: 2, result: { thread: { id: CONVERSATION }, model: 'm' } }),
      begins: () => { const start = wrote.filter((line) => line.method === 'turn/start').at(-1)!; says({ id: start.id, result: { turn: { id: `t${++turn}` } } }, { method: 'turn/started', params: { turn: { id: `t${turn}` } } }); },
      ends: () => says({ method: 'turn/completed', params: { turn: { id: `t${turn}`, status: 'completed' } } }),
    };
    /** A turn the program began with no message of Trace's. */
    const beginsItself = engine === 'claude' ? program.begins : () => says({ method: 'turn/started', params: { turn: { id: `t${++turn}` } } });
    const spawnChat = async (_file: string, _args: string[], _options: IPtyForkOptions, given: HeldMeta) => { meta = given; return facade(); };
    /** `older`: as a Trace that did not note the person's level wrote it. */
    const take = (older = false): HeldRun => { const { entries, ...rest } = decodeJournal(journal.encode()); return { pty: facade() as unknown as IPty, meta, tail: '', journal: { ...rest, entries: older ? entries.filter((entry) => entry.dir !== 'note' || JSON.parse(entry.data.subarray(6).toString()).do !== 'back') : entries } }; };
    /** Codex takes no message into the turn under way: it waits for the next. Claude Code says nothing of it. */
    const refuses = () => { const steer = wrote.at(-1)!; if (steer.method === 'turn/steer') says({ id: steer.id, error: { code: -32600, message: 'No.' } }); };
    return { wrote, says, ...program, beginsItself, refuses, spawnChat, take, quit: () => { heard = null; } };
  }
  const config = (permissions: 'ask' | 'edits' | 'full') => engine === 'claude' ? { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null }, permissions } : { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null, permissions };
  async function open(chat: ReturnType<typeof keptChat>, options: { again?: boolean; older?: boolean; owner?: number; level?: 'ask' | 'edits' | 'full'; bot?: () => 'ask' | 'edits' | 'full' | null } = {}) {
    const owner = options.owner ?? HOST_OWNER;
    const manager = new PtyManager(() => {}, { discover: async () => { const found = engines(engine); found.info.supportsPermissions = true; return found; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, asks: () => true, botLevel: options.bot ?? (() => 'full'),
      held: { spawn: async () => { throw new Error('No terminal here.'); }, spawnChat: chat.spawnChat, take: async () => options.again ? chat.take(options.older) : null }, chatsHeld: () => true });
    managers.push(manager); const run = await manager.start(owner, { sessionId: 'bot-chat', cwd: process.cwd(), config: config(options.level ?? 'full'), cols: 80, rows: 24 }); expect(run).not.toHaveProperty('restarted'); const reference = { sessionId: run.sessionId, runId: run.runId };
    if (!options.again) chat.opens();
    return { manager, send: (text: string) => manager.chat(owner, { action: 'send', ...reference, text, images: [] }), pick: (level: 'ask' | 'edits' | 'full') => manager.chat(owner, { action: 'permissions', ...reference, level }),
      level: () => (manager as unknown as { runs: Map<string, { chat: { permissions(): string } }> }).runs.get('bot-chat')!.chat.permissions(), quit: async () => { await manager.dispose(false); chat.quit(); } };
  }
  /** A chat the person set to Full access, in the middle of a routine's turn at Ask. */
  async function midRoutine(owner?: number) { const chat = keptChat(); const first = await open(chat, { owner }); first.manager.capTurn('bot-chat', 'ask', HEAD); first.send(`${HEAD}\ncheck it`); chat.begins(); expect(first.level()).toBe('ask'); return { chat, first }; }

  it('is the person’s, as soon as that turn ends, and not before', async () => {
    for (const owner of [HOST_OWNER, 1]) {
      const { chat, first } = await midRoutine(owner); await first.quit(); const second = await open(chat, { again: true, owner });
      expect(second.manager.midTurn('bot-chat')).toBe(true); expect(second.level()).toBe('ask'); chat.ends(); expect(second.level()).toBe('full');
      // The program itself was told, not only Trace.
      second.send('mine'); if (engine === 'claude') expect(chat.wrote.filter((line) => line.request?.subtype === 'set_permission_mode').at(-1)!.request.mode).toBe('bypassPermissions'); else expect(chat.wrote.at(-1)).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'never' } });
    }
  });
  it('is the person’s after a turn from Discord too, and the next one from Discord asks again', async () => {
    const message = '[Discord · Kim]'; const chat = keptChat(); const first = await open(chat); const discord = (trace: typeof first) => { trace.manager.capTurn('bot-chat', 'edits', message, undefined, true); trace.send(`${message}\ntidy up`); };
    /** The mode or policy the program was last given. */
    const given = () => engine === 'claude' ? chat.wrote.filter((line) => line.request?.subtype === 'set_permission_mode').at(-1)!.request.mode : chat.wrote.filter((line) => line.method === 'turn/start').at(-1)!.params.approvalPolicy;
    const [low, own] = engine === 'claude' ? ['acceptEdits', 'bypassPermissions'] : ['untrusted', 'never'];
    discord(first); chat.begins(); expect(given()).toBe(low); await first.quit();
    const second = await open(chat, { again: true }); expect(second.level()).toBe('edits'); chat.ends(); expect(second.level()).toBe('full');
    second.send('mine'); chat.begins(); expect(given()).toBe(own); chat.ends(); discord(second); chat.begins(); expect(given()).toBe(low); chat.ends(); second.send('mine again'); expect(given()).toBe(own);
  });
  it('is the person’s at once when that turn ended while Trace was closed', async () => {
    const { chat, first } = await midRoutine(); await first.quit(); chat.ends(); expect((await open(chat, { again: true })).level()).toBe('full');
  });
  it('waits for a turn that began by itself after it, also when the person writes meanwhile', async () => {
    for (const writes of [false, true]) {
      const { chat, first } = await midRoutine(); await first.quit(); chat.ends(); chat.beginsItself(); const second = await open(chat, { again: true }); expect(second.manager.midTurn('bot-chat')).toBe(false); expect(second.level()).toBe('ask');
      if (writes) { second.send('mine'); expect(second.level()).toBe('ask'); chat.refuses(); }
      chat.ends(); if (writes && second.manager.midTurn('bot-chat')) { expect(second.level()).toBe('ask'); chat.begins(); chat.ends(); } expect(second.level()).toBe('full');
    }
  });
  it('is what the person picked during that turn, before the quit or after it', async () => {
    for (const after of [false, true]) {
      const { chat, first } = await midRoutine(); if (!after) first.pick('edits'); expect(first.level()).toBe('ask'); await first.quit();
      const second = await open(chat, { again: true }); if (after) second.pick('edits'); expect(second.level()).toBe('ask'); chat.ends(); expect(second.level()).toBe('edits');
    }
  });
  it('is never more than the bot’s own level then, and stays low when that is not known, until the person sets it', async () => {
    for (const [bot, level] of [['edits', 'edits'], ['ask', 'ask'], [null, 'ask']] as const) {
      const { chat, first } = await midRoutine(); await first.quit(); const second = await open(chat, { again: true, bot: () => bot }); chat.ends(); expect(second.level(), String(bot)).toBe(level);
      second.pick('full'); expect(second.level(), `${bot}, set by the person`).toBe('full');
    }
    const { chat, first } = await midRoutine(); await first.quit(); const second = await open(chat, { again: true, bot: () => { throw new Error('bots.json cannot be read'); } }); chat.ends(); expect(second.level()).toBe('ask');
  });
  it.each([true, false])('waits for a routine’s message that was still behind the person’s own turn at the quit (%s)', async (again) => {
    const chat = keptChat(); const first = await open(chat); /** Claude Code says back each message as it takes it in, which is how one still waiting is known. */
    const takes = (words: string) => { if (engine === 'claude') chat.says({ type: 'user', isReplay: true, uuid: chat.wrote.find((line) => JSON.stringify(line).includes(words))!.uuid, message: { role: 'user', content: words } }); };
    first.send('mine'); chat.begins(); takes('mine'); first.manager.capTurn('bot-chat', 'ask', HEAD); first.send(`${HEAD}\ncheck it`); expect(first.level()).toBe('ask'); chat.refuses();
    let now = first; if (again) { await first.quit(); now = await open(chat, { again: true }); } const seen = [now.level()]; chat.ends(); seen.push(now.level()); chat.begins(); takes('check it'); seen.push(now.level()); chat.ends(); seen.push(now.level());
    expect(seen).toEqual(['ask', 'ask', 'ask', 'full']);
  });
  it('stays low in a chat whose record does not say it, as an older Trace left it', async () => {
    const { chat, first } = await midRoutine(); await first.quit(); const second = await open(chat, { again: true, older: true }); chat.ends(); expect(second.level()).toBe('ask'); second.pick('full'); expect(second.level()).toBe('full');
  });
  it('stays low after a crash in the middle of an agent’s message, which the program may go on with by itself, whatever the person picked meanwhile', async () => {
    for (const how of ['alone', 'picked', 'over a routine’s', 'and the next routine’s is the person’s again'] as const) {
      const chat = keptChat(); const first = await open(chat); const message = '[Message from CH1 (Fix) · 0011aabb]'; const routine = how === 'over a routine’s';
      if (routine) { first.manager.capTurn('bot-chat', 'edits', HEAD); first.send(`${HEAD}\ncheck it`); chat.begins(); }
      first.manager.capTurn('bot-chat', 'ask', message, undefined, false, []); first.send(`${message}\nlook`); if (!routine) chat.begins(); expect(first.level()).toBe('ask'); if (how === 'picked') first.pick('edits');
      if (how === 'and the next routine’s is the person’s again') { chat.ends(); first.manager.capTurn('bot-chat', 'ask', HEAD); first.send(`${HEAD}\ncheck it`); chat.begins(); }
      // A crash: nothing is stopped, and the runner goes on holding the chat.
      chat.quit(); const second = await open(chat, { again: true }); expect(second.level(), how).toBe('ask'); if (routine) chat.refuses(); chat.ends(); if (second.manager.midTurn('bot-chat')) { chat.begins(); chat.ends(); }
      expect(second.manager.midTurn('bot-chat'), how).toBe(false); expect(second.level(), how).toBe(how === 'and the next routine’s is the person’s again' ? 'full' : 'ask');
    }
  });
  it('is known after a second restart too, and not taken for a later one once it is back', async () => {
    const { chat, first } = await midRoutine(); await first.quit(); await (await open(chat, { again: true })).quit(); const third = await open(chat, { again: true }); expect(third.level()).toBe('ask'); chat.ends(); expect(third.level()).toBe('full');
    // Back at it, the person lowers the chat: that holds after the next restart.
    third.pick('ask'); await third.quit(); expect((await open(chat, { again: true })).level()).toBe('ask');
  });
  it('waits for a later routine’s message that is about to go, and comes back if it does not', async () => {
    const { chat, first } = await midRoutine(); await first.quit(); const second = await open(chat, { again: true }); second.manager.capTurn('bot-chat', 'ask', '[Routine "Later" · webhook]'); chat.ends(); expect(second.level()).toBe('ask'); second.manager.uncapTurn('bot-chat'); expect(second.level()).toBe('full');
  });
  it('stays low after a Stop the program never confirmed, until it says that turn is over', async () => {
    const { chat, first } = await midRoutine(); await first.quit(); const second = await open(chat, { again: true }); vi.useFakeTimers();
    try { second.manager.interruptTurn('bot-chat', 'trace'); vi.advanceTimersByTime(10 * 60_000); expect(second.level()).toBe('ask'); chat.ends(); expect(second.level()).toBe('full'); } finally { vi.useRealTimers(); }
  });
});

describe('suggested replies (1.60)', () => {
  type Used = { model: string; input: number; output: number; cached: number; reasoning: number | null };
  /** A Codex chat run whose app server has answered its start; `finish` ends a turn whose reply said `reply`. */
  async function codexChat(on: { claude: boolean; others: boolean; engines?: Partial<Record<string, boolean>> }) {
    const processes: (FakePty & { onStderr: () => void })[] = []; const chats: ChatEnvelope[] = []; const usage: unknown[] = [];
    const asked: { engine: string; prompt: string; done: (result: { text: string | null; usage: Used | null } | null) => void; cancel: ReturnType<typeof vi.fn> }[] = [];
    const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => chats.push(envelope),
      suggestions: () => on, onSuggestionUsage: (...args) => { usage.push(args); },
      suggest: (engine, _executable, _env, prompt, done) => { const cancel = vi.fn(); asked.push({ engine, prompt, done, cancel }); return { cancel }; },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const run = await manager.start(1, { sessionId: 'codex-chat', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null }, cols: 80, rows: 24 });
    const push = (message: unknown) => processes[0].data(JSON.stringify(message) + '\n');
    push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt-6.1-sol' } });
    const send = (text: string) => manager.chat(1, { action: 'send', sessionId: run.sessionId, runId: run.runId, text, images: [] });
    const finish = (reply: string) => { if (reply) push({ method: 'item/completed', params: { item: { type: 'agentMessage', id: `m-${reply.length}`, text: reply } } }); push({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } }); };
    const suggestions = () => chats.filter((chat) => chat.event.type === 'suggestion').map((chat) => chat.event);
    return { run, send, finish, asked, usage, suggestions };
  }
  const used: Used = { model: 'gpt-6-luna', input: 24107, output: 12, cached: 11776, reasoning: 0 };

  it('asks for one once a Codex reply ends, from that message and reply only, shows it, and counts its tokens with the run', async () => {
    const chat = await codexChat({ claude: true, others: true });
    chat.send('Add a --verbose flag to the build script.'); chat.finish('Done. I added --verbose to scripts/build.cjs.');
    expect(chat.asked).toHaveLength(1); expect(chat.asked[0].engine).toBe('codex');
    expect(chat.asked[0].prompt).toContain('Add a --verbose flag'); expect(chat.asked[0].prompt).toContain('I added --verbose');
    chat.asked[0].done({ text: 'Now add a test for it.', usage: used });
    expect(chat.suggestions()).toEqual([{ type: 'suggestion', text: 'Now add a test for it.', by: { model: 'gpt-6-luna', tokens: 24119 } }]);
    expect(chat.usage).toEqual([[chat.run.runId, expect.any(String), used, 'codex', null]]);
  });
  it('drops one that comes after the next message was sent (its run is stopped), and still counts the tokens it used', async () => {
    const chat = await codexChat({ claude: true, others: true });
    chat.send('First.'); chat.finish('One.');
    chat.send('Second.'); expect(chat.asked[0].cancel).toHaveBeenCalled();
    chat.asked[0].done({ text: 'Late.', usage: used });
    expect(chat.suggestions()).toEqual([]); expect(chat.usage).toHaveLength(1);
  });
  it('asks for none with the Codex and Gemini setting off, or after a reply with no text', async () => {
    const off = await codexChat({ claude: true, others: false });
    off.send('Hi.'); off.finish('Hello.'); expect(off.asked).toEqual([]);
    const on = await codexChat({ claude: true, others: true });
    on.send('Hi.'); on.finish(''); expect(on.asked).toEqual([]);
  });
  it('asks for none in an open Codex chat once Codex is switched off in Settings → Agents (the chat itself goes on)', async () => {
    const chat = await codexChat({ claude: true, others: true, engines: { claude: true, codex: false, gemini: true } });
    chat.send('Hi.'); chat.finish('Hello.'); expect(chat.asked).toEqual([]);
  });
  it('asks for them in a Codex chat taken up from the background runner, its CLI and environment found again', async () => {
    // A stand-in runner holding one Codex app server: what Trace writes and the server's answers go to its journal.
    const journal = new Journal(); let listener: ((data: string) => void) | null = null; let held: string[] | null = null; let meta: HeldMeta | undefined; const exits: ((event: { exitCode: number }) => void)[] = [];
    const facade = () => ({ pid: 4321, cols: 80, rows: 24, process: 'codex', handleFlowControl: false,
      onData: (data: (text: string) => void) => { listener = data; const waiting = held; if (waiting) { held = null; for (const text of waiting) data(text); } return { dispose() {} }; },
      onExit: (listener: (event: { exitCode: number }) => void) => { exits.push(listener); return { dispose() {} }; }, onStderr: () => {}, write: (data: string) => { journal.add('in', Buffer.from(data)); }, note: (bytes: Buffer) => { journal.add('note', bytes); },
      kill: () => {}, resize: () => {}, pause: () => {}, resume: () => {}, clear: () => {} }) as unknown as NotedChat;
    const push = (message: unknown) => { const line = JSON.stringify(message) + '\n'; journal.add('out', Buffer.from(line)); if (held) held.push(line); else listener?.(line); };
    const asked: { engine: string; executable: unknown; env: Record<string, string> }[] = [];
    const trace = (kept: () => HeldRun | null) => { const manager = new PtyManager(() => {}, { discover: async (engine) => engines(engine), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: () => {},
      suggestions: () => ({ claude: true, others: true }), suggest: (engine, executable, env) => { asked.push({ engine, executable, env }); return { cancel() {} }; },
      held: { spawn: async () => { throw new Error('Terminals are not held here.'); }, spawnChat: async (_file, _args, _options, given) => { meta = given; return facade(); }, take: async () => kept() }, chatsHeld: () => true }); managers.push(manager); return manager; };
    const request = { sessionId: 'codex-kept', cwd: process.cwd(), config: { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null }, cols: 80, rows: 24 };
    const first = trace(() => null); const run = await first.start(1, request);
    push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt-6.1-sol' } });
    await first.dispose(false); listener = null;
    const second = trace(() => { held = []; return { pty: facade() as unknown as IPty, meta: meta!, tail: '', journal: decodeJournal(journal.encode()) }; });
    expect(await second.start(1, request)).toMatchObject({ runId: run.runId });
    await new Promise((resolve) => setTimeout(resolve, 0));
    second.chat(1, { action: 'send', sessionId: 'codex-kept', runId: run.runId, text: 'Add a --verbose flag.', images: [] });
    push({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm-1', text: 'Added --verbose.' } } }); push({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } });
    expect(asked).toEqual([{ engine: 'codex', executable: engines('codex').executable, env: { PATH: '/bin' } }]);
    for (const exit of exits) exit({ exitCode: 0 });
  });
});

describe('what a chat is about, for its channel’s name', () => {
  async function chat(engine: 'codex' | 'claude', on = { claude: true, others: true }, owner = 1) {
    const processes: (FakePty & { onStderr: () => void })[] = []; const topics: string[] = []; const events: string[] = []; const prompts: { prompt: string; done: (result: { text: string | null; usage: null } | null) => void }[] = [];
    const manager = new PtyManager(() => {}, { discover: async (name) => engines(name), environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} }, onChat: (_owner, envelope) => events.push(envelope.event.type), suggestions: () => on,
      onTopic: (_owner, envelope) => { if (envelope.event.type === 'title') topics.push(envelope.event.text); }, channelTitle: () => 'Proceed',
      suggest: (_engine, _executable, _env, prompt, done) => { if (prompt.startsWith('Name what')) prompts.push({ prompt, done }); return { cancel() {} }; },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; } });
    managers.push(manager);
    const config = engine === 'codex' ? { engine: 'codex' as const, chat: true, model: '', reasoningEffort: null } : { engine: 'claude' as const, chat: true, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } };
    const run = await manager.start(owner, { sessionId: 'topic-chat', cwd: process.cwd(), config, cols: 80, rows: 24 });
    const push = (message: unknown) => processes[0].data(JSON.stringify(message) + '\n');
    if (engine === 'codex') { push({ id: 1, result: {} }); push({ id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt-6.1-sol' } }); }
    else push({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-6' });
    let count = 0;
    const turn = (text: string, reply: string) => {
      manager.chat(owner, { action: 'send', sessionId: run.sessionId, runId: run.runId, text, images: [] }); count++;
      if (engine === 'codex') { push({ method: 'item/completed', params: { item: { type: 'agentMessage', id: `m-${count}`, text: reply } } }); push({ method: 'turn/completed', params: { turn: { id: `turn-${count}`, status: 'completed' } } }); }
      else { push({ type: 'assistant', message: { id: `m-${count}`, content: [{ type: 'text', text: reply }] } }); push({ type: 'result', subtype: 'success', is_error: false }); }
    };
    const requests = () => processes[0].write.mock.calls.flatMap(([line]) => String(line).split('\n').filter(Boolean)).map((line) => JSON.parse(line) as { request_id?: string; request?: { subtype?: string; description?: string } }).filter((line) => line.request?.subtype === 'generate_session_title');
    return { manager, run, push, turn, requests, topics, events, prompts };
  }
  it('asks Claude Code on the chat’s own connection after the first reply, then every five messages, and tells only the window', async () => {
    const claude = await chat('claude'); claude.turn('Proceed', 'The picture upload now retries.');
    expect(claude.requests()).toHaveLength(1); expect(claude.requests()[0].request!.description).toContain('The picture upload now retries.'); expect(claude.requests()[0].request!.description).not.toContain('Current title');
    claude.push({ type: 'control_response', response: { subtype: 'success', request_id: claude.requests()[0].request_id, response: { title: 'Picture upload retries' } } });
    expect(claude.topics).toEqual(['Picture upload retries']); expect(claude.events).not.toContain('title'); expect(claude.manager.running()[0].title).toBe('Picture upload retries');
    for (let n = 0; n < 4; n++) claude.turn('more', 'ok'); expect(claude.requests()).toHaveLength(1);
    claude.turn('more', 'ok'); expect(claude.requests()).toHaveLength(2); expect(claude.requests()[1].request!.description).toContain('Current title: Picture upload retries');
    claude.push({ type: 'control_response', response: { subtype: 'error', request_id: claude.requests()[1].request_id, error: 'Unknown request' } }); expect(claude.topics).toHaveLength(1);
  });
  it('asks a one-shot run for Codex, only with its setting on', async () => {
    const codex = await chat('codex'); codex.turn('Proceed', 'The footer links work.'); expect(codex.prompts).toHaveLength(1); expect(codex.prompts[0].prompt).toContain('The footer links work.');
    codex.prompts[0].done({ text: '"Footer links."', usage: null }); expect(codex.topics).toEqual(['Footer links']);
    const off = await chat('codex', { claude: true, others: false }); off.turn('Proceed', 'Done.'); expect(off.prompts).toEqual([]);
  });
  it('asks nothing for a bot’s chat, which its bot names', async () => { const bot = await chat('claude', undefined, HOST_OWNER); bot.turn('Hi', 'Hello.'); expect(bot.requests()).toEqual([]); });
});

describe('stopping Hermes Agent, whose turns run in its gateway (docs/hermes.md)', () => {
  function hermes(turnEndMilliseconds = 5000, extra: ConstructorParameters<typeof PtyManager>[1] = {}) {
    const processes: FakePty[] = []; const terminals: FakePty[] = []; const turns: [string, boolean][] = []; const cancelled: string[][] = [];
    const agent = { name: 'Hermes Agent', prefix: 'acp', modes: { ask: 'default' }, mcpServers: [] };
    const customLaunch = vi.fn(async (_agent: unknown, config: { chat?: boolean }) => ({ file: '/bin/hermes', args: config.chat ? ['acp'] : ['chat', '--cli'], env: { PATH: '/bin' }, status: { osc: true }, name: 'Hermes Agent', ...(config.chat ? { chat: agent } : {}), level: 'ask' as const }));
    const manager = new PtyManager(() => {}, { stopDependencies: { platform: 'linux', signalGroup: () => {} }, discover: async (engine) => engines(engine), customLaunch, environment: () => ({ PATH: '/bin' }), turnEndMilliseconds,
      hermesTurn: (id, running) => turns.push([id, running]), cancelHermes: (ids) => cancelled.push(ids),
      spawn: () => { const pty = new FakePty(); terminals.push(pty); return pty as unknown as IPty; },
      spawnChat: () => { const pty = Object.assign(new FakePty(), { onStderr: () => {} }); processes.push(pty); return pty as unknown as IPty; }, ...extra });
    managers.push(manager);
    const chat = async (sessionId: string) => {
      const session = await manager.start(1, { sessionId, cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'hermes', model: '', chat: true }, cols: 80, rows: 24 });
      const pty = processes.at(-1)!; const written = () => pty.write.mock.calls.map(([line]) => JSON.parse(String(line)) as { id?: number; method?: string });
      const answer = (method: string, result: Record<string, unknown>) => { const asked = written().filter((line) => line.method === method).at(-1)!; pty.data(JSON.stringify({ jsonrpc: '2.0', id: asked.id, result }) + '\n'); };
      answer('initialize', { protocolVersion: 1, agentCapabilities: {} }); answer('session/new', { sessionId: 'local-abc', modes: { currentModeId: 'default', availableModes: [] } });
      manager.chat(1, { action: 'send', sessionId, runId: session.runId, text: 'count', images: [] });
      return { session, pty, written, answer };
    };
    return { manager, turns, cancelled, chat, terminals };
  }
  it('waits for the cancelled turn’s answer, past the 300 ms Trace used to wait, before ending hermes acp', async () => {
    const { manager, turns, cancelled, chat } = hermes(); const { session, pty, written, answer } = await chat('h1');
    expect(turns).toEqual([['local-abc', true]]);
    const stopping = manager.stop(1, { sessionId: 'h1', runId: session.runId }); await new Promise((resolve) => setTimeout(resolve, 900));
    expect(written().at(-1)).toMatchObject({ method: 'session/cancel' }); expect(pty.kill).not.toHaveBeenCalled();
    answer('session/prompt', { stopReason: 'cancelled' }); await stopping;
    expect(pty.kill).toHaveBeenCalled(); expect(turns.at(-1)).toEqual(['local-abc', false]); expect(cancelled).toEqual([]);
  });
  it('asks the gateway to stop a turn that did not end in time, and one whose hermes acp died mid-turn', async () => {
    const { manager, cancelled, chat } = hermes(50); const first = await chat('h2');
    await manager.stop(1, { sessionId: 'h2', runId: first.session.runId }); expect(cancelled).toEqual([['local-abc']]); expect(first.pty.kill).toHaveBeenCalled();
    const second = await chat('h3'); second.pty.exit({ exitCode: 1 }); expect(cancelled).toEqual([['local-abc'], ['local-abc']]);
  });
  it('watches a Hermes chat’s session in the gateway once it is open, counts a turn as the model that answered, and stops watching when it ends', async () => {
    const watched: string[] = []; const closed: string[] = []; let listener: ((type: string, payload: Record<string, unknown>) => void) | undefined; const usage: unknown[] = [];
    const { chat } = hermes(5000, { watchHermes: (id, given) => { watched.push(id); listener = given; return { close: () => closed.push(id) }; }, onAgentUsage: (_runId, event) => usage.push(event) });
    const { pty, answer } = await chat('h4'); expect(watched).toEqual(['local-abc']);
    listener!('session.usage', { model: 'openai/gpt-5.5', provider: 'nous', fallback_model: null }); await new Promise((resolve) => setTimeout(resolve, 0));
    answer('session/prompt', { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } }); await new Promise((resolve) => setTimeout(resolve, 0));
    expect(usage).toEqual([expect.objectContaining({ type: 'agent-usage', model: 'nous:openai/gpt-5.5' })]);
    pty.exit({ exitCode: 0 }); expect(closed).toEqual(['local-abc']);
  });
  it('sends a Hermes terminal mid-turn Ctrl+C before ending it, and one at rest nothing', async () => {
    const { manager, terminals } = hermes(50); const ESC = String.fromCharCode(27); const BEL = String.fromCharCode(7);
    const start = (sessionId: string) => manager.start(1, { sessionId, cwd: process.cwd(), config: { engine: 'custom' as const, agentId: 'hermes', model: '' }, cols: 80, rows: 24 });
    const busy = await start('t1'); terminals[0].data(`${ESC}]7501;state=working:app=hermes${BEL}`);
    await manager.stop(1, { sessionId: 't1', runId: busy.runId }); expect(terminals[0].write).toHaveBeenCalledWith('\x03'); expect(terminals[0].kill).toHaveBeenCalled();
    const idle = await start('t2'); terminals[1].data(`${ESC}]7501;state=idle:app=hermes${BEL}`);
    await manager.stop(1, { sessionId: 't2', runId: idle.runId }); expect(terminals[1].write).not.toHaveBeenCalledWith('\x03');
  });
});

describe('cloud terminal launch boundary', () => {
  it('requires a desktop confirmation, uses provider arguments only and keeps the next ordinary launch local', async () => {
    const spawn = vi.fn((_file: string, _args: string[]) => new FakePty() as unknown as IPty);
    const prepareLaunch = vi.fn(); const beforeLaunch = vi.fn(async () => {}); const confirmCloud = vi.fn(async () => true);
    const manager = new PtyManager(() => {}, { spawn, prepareLaunch, beforeLaunch, confirmCloud,
      discover: async engine => { const result = engines(engine); result.info.supportsCloud = true; return result; },
      environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} } });
    managers.push(manager);
    const launch = { ...request(), cloud: { engine: 'codex' } };
    for (const payload of [{ ...launch, cloud: { engine: 'gemini' } }, { ...launch, config: { ...launch.config, chat: true } }, { ...launch, firstRequest: 'task' }]) {
      await expect(manager.start(1, payload)).rejects.toMatchObject({ code: 'CLOUD_CHANNEL' });
    }
    await expect(manager.start(HOST_OWNER, launch)).rejects.toMatchObject({ code: 'CLOUD_CHANNEL' });
    expect(confirmCloud).not.toHaveBeenCalled();
    confirmCloud.mockResolvedValueOnce(false);
    await expect(manager.start(1, launch)).rejects.toMatchObject({ code: 'START_CANCELLED' });
    expect(spawn).not.toHaveBeenCalled();
    const session = await manager.start(1, launch);
    expect(session.cloud).toBe(true); expect(spawn.mock.calls[0][1]).toEqual(['--cloud']);
    expect(prepareLaunch).not.toHaveBeenCalled(); expect(beforeLaunch).not.toHaveBeenCalled();
    await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
    expect((await manager.start(1, request())).cloud).toBeUndefined();
    expect(spawn.mock.calls[1][1]).not.toContain('--cloud'); expect(prepareLaunch).toHaveBeenCalledOnce();
  });
});

describe('a chat that goes on from a cloud session', () => {
  it('is a new Claude Code chat with the session named first and --mcp-config still last, and says so to what prepares it', async () => {
    const spawn = vi.fn((_file: string, _args: string[]) => Object.assign(new FakePty(), { onStderr: () => {} }) as unknown as IPty); const prepared: unknown[] = [];
    const manager = new PtyManager(() => {}, { spawn, spawnChat: spawn as never, prepareLaunch: (run, _config, _info, launch) => { prepared.push(run.teleport); launch.args.push('--mcp-config', '/x.json'); }, discover: async engine => { const result = engines(engine); result.info.supportsCloud = true; return result; }, environment: () => ({ PATH: '/bin' }), stopDependencies: { platform: 'linux', signalGroup: () => {} } }); managers.push(manager);
    const claude = { ...request(), config: { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null }, chat: true }, teleport: 'session_0123456789' };
    for (const payload of [{ ...claude, config: { ...claude.config, chat: undefined } }, { ...claude, config: { ...claude.config, resumeId: '11111111-1111-4111-8111-111111111111' } }, { ...request(), teleport: claude.teleport }]) await expect(manager.start(1, payload)).rejects.toMatchObject({ code: 'CLOUD_CHANNEL' });
    await expect(manager.start(HOST_OWNER, claude)).rejects.toMatchObject({ code: 'CLOUD_CHANNEL' }); await expect(manager.start(1, { ...claude, teleport: '--help' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' }); expect(spawn).not.toHaveBeenCalled();
    const session = await manager.start(1, claude); const args = spawn.mock.calls[0][1]; expect(session.teleport).toBe(true); expect(prepared).toEqual([true]);
    expect(args.slice(args.indexOf('--teleport'), args.indexOf('--teleport') + 2)).toEqual(['--teleport', 'session_0123456789']); expect(args.at(-2)).toBe('--mcp-config');
  });
});

it('confines Docker to an explicit desktop terminal and removes the sandbox on stop or spawn failure', async () => {
  const spawn = vi.fn((_file: string, _args: string[]) => new FakePty() as unknown as IPty);
  const dispose = vi.fn(async () => {}); const discover = vi.fn(); const prepareLaunch = vi.fn();
  const sandbox = vi.fn(async () => ({ file: 'docker', args: ['exec', '-it', 'fixture', 'codex'], cwd: process.cwd(), env: {}, dispose }));
  const manager = new PtyManager(() => {}, { spawn, sandbox, discover, prepareLaunch, environment: () => ({}),
    stopDependencies: { platform: 'linux', signalGroup: () => {} } });
  managers.push(manager);
  const launch = { ...request(), docker: 'offline' };
  await expect(manager.start(HOST_OWNER, launch)).rejects.toMatchObject({ code: 'SANDBOX_CHANNEL' });
  for (const payload of [{ cloud: { engine: 'codex' } }, { config: { ...launch.config, chat: true } }, { firstRequest: 'task' }])
    await expect(manager.start(1, { ...launch, ...payload })).rejects.toMatchObject({ code: 'SANDBOX_CHANNEL' });
  expect(sandbox).not.toHaveBeenCalled();
  const session = await manager.start(1, launch);
  expect(session.docker).toBe(true); expect(spawn.mock.calls[0][0]).toBe('docker');
  await manager.stop(1, { sessionId: session.sessionId, runId: session.runId });
  expect(dispose).toHaveBeenCalledOnce();
  spawn.mockImplementationOnce(() => { throw new Error('cannot start'); });
  await expect(manager.start(1, launch)).rejects.toMatchObject({ code: 'PTY_START_FAILED' });
  expect(dispose).toHaveBeenCalledTimes(2); expect(discover).not.toHaveBeenCalled(); expect(prepareLaunch).not.toHaveBeenCalled();
});
