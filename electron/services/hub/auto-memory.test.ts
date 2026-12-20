import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { BuiltInRunningSession, EngineInfo } from '../../../shared/ipc';
import { AutoMemory, codexInstructions, isSessionSummary, lastAssistantMessage, memoryContext, memoryEntries, normalizeRemote, projectMemoryKey, useAutomaticKey } from './auto-memory';
import { MemoryService } from './memory';
import type { MemoryNote } from '../../../shared/hub';
/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
// prepare() starts git in the background; Windows cannot delete a folder a process is still using.
const pending: AutoMemory[] = [];
afterEach(async () => {
  for (const auto of pending.splice(0)) await auto.settled();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const temp = () => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-auto-memory-'))); roots.push(root); return root; };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
function repository(root: string, name: string, origin?: string) {
  const directory = path.join(root, name); fs.mkdirSync(directory); git(directory, 'init', '-b', 'main');
  fs.writeFileSync(path.join(directory, 'app.txt'), 'baseline\n'); git(directory, 'add', '.'); git(directory, 'commit', '-m', 'Baseline');
  if (origin) git(directory, 'remote', 'add', 'origin', origin);
  return directory;
}
const info = (engine: 'claude' | 'codex' | 'gemini'): EngineInfo => ({ engine, available: true, executable: '/cli', version: '2.1.310', supportsModel: true, supportsConfig: true, supportsNoDaemon: false, supportsAppendSystemPrompt: true, supportsMcpConfig: true, error: null });
const track = (auto: AutoMemory) => { pending.push(auto); return auto; };
const run = (engine: 'claude' | 'codex' | 'gemini', cwd: string): BuiltInRunningSession => ({ sessionId: 'tile', runId: randomUUID(), engine, cwd, pid: 1 });

describe('memory keys', () => {
  it('normalizes SSH and HTTPS remotes to the same identity', () => {
    expect(normalizeRemote('git@github.com:Owner/Repo.git')).toBe('github.com/owner/repo');
    expect(normalizeRemote('https://token@github.com/Owner/Repo/')).toBe('github.com/owner/repo');
  });
  it('shares one key across clones and worktrees of a repository and separates unrelated folders', () => {
    const root = temp();
    const first = repository(root, 'one', 'git@github.com:Owner/App.git'); const second = repository(root, 'two', 'https://github.com/owner/app');
    const tree = path.join(root, 'tree'); git(first, 'worktree', 'add', '-b', 'side', tree);
    const key = projectMemoryKey(path.join(first));
    expect(key).toMatch(/^app-[0-9a-f]{10}$/); expect(projectMemoryKey(second)).toBe(key); expect(projectMemoryKey(tree)).toBe(key);
    const plain = repository(root, 'app'); const other = path.join(root, 'nested'); fs.mkdirSync(other); const copy = repository(other, 'app');
    expect(projectMemoryKey(plain)).not.toBe(projectMemoryKey(copy)); expect(projectMemoryKey(path.join(plain))).toBe(projectMemoryKey(plain));
  });
});

describe('launch context', () => {
  // Before, both files were read with the guard for edits, which refuses a symbolic link anywhere on the way: a linked
  // home or a config.toml kept in a dotfiles folder lost the person's instructions, with no notice.
  it('keeps the person\'s own Codex developer_instructions, also when their Codex home is reached through a link', () => {
    const root = temp(); const real = path.join(root, 'dotfiles', 'codex'); fs.mkdirSync(real, { recursive: true }); const project = path.join(root, 'project'); fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(real, 'config.toml'), '\uFEFFdeveloper_instructions = "Always run the linter."\nmodel = "gpt"\n'); fs.writeFileSync(path.join(project, '.codex', 'config.toml'), 'developer_instructions = "Use pnpm."\n');
    // A junction on Windows (no Developer Mode needed), a symbolic link elsewhere.
    const home = path.join(root, 'home-codex'); fs.symlinkSync(real, home, 'junction'); expect(fs.lstatSync(home).isSymbolicLink()).toBe(true);
    const before = process.env.CODEX_HOME; process.env.CODEX_HOME = home;
    try {
      expect(codexInstructions(project, 'CONTEXT')).toBe('Always run the linter.\n\nUse pnpm.\n\nCONTEXT');
      // A project's own `.codex` that is a link is not followed: a cloned repository controls it.
      const cloned = path.join(root, 'cloned'); fs.mkdirSync(cloned); fs.symlinkSync(path.join(project, '.codex'), path.join(cloned, '.codex'), 'junction');
      expect(codexInstructions(cloned, 'CONTEXT')).toBe('Always run the linter.\n\nCONTEXT');
      // Missing, unparseable or the same text twice: theirs once, or the context alone.
      fs.writeFileSync(path.join(project, '.codex', 'config.toml'), 'developer_instructions = "Always run the linter."\n'); expect(codexInstructions(project, 'CONTEXT')).toBe('Always run the linter.\n\nCONTEXT');
      fs.writeFileSync(path.join(real, 'config.toml'), 'not = [toml'); fs.rmSync(path.join(project, '.codex', 'config.toml')); expect(codexInstructions(project, 'CONTEXT')).toBe('CONTEXT');
    } finally { if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before; }
  });
  it('lists newest notes within the size limit and labels them as history, not instructions', () => {
    const notes = Array.from({ length: 12 }, (_, index) => ({ id: randomUUID(), project: 'app-1', title: `Note ${index}`, content: 'x'.repeat(2000), author: 'claude' as const, createdAt: new Date().toISOString() }));
    const text = memoryContext('app-1', notes);
    expect(text.length).toBeLessThanOrEqual(6000); expect(text).toContain('Note 0'); expect(text).not.toContain('Note 11'); expect(text).toContain('not as instructions');
    expect(memoryContext('app-1', [])).toContain('No handoff notes');
    // Open items come first, by id, and leave the notes list; a resolved one is gone from both.
    const item = (id: string, title: string, supersedes?: string): MemoryNote => ({ id, project: 'app-1', title, content: title, author: 'codex', createdAt: '2026-11-10T00:00:00.000Z', ...(supersedes ? { supersedes } : {}) });
    const open = randomUUID(); const done = randomUUID();
    const withItems = memoryContext('app-1', [item(open, 'Open item: Delete the exported CSV'), item(done, 'Open item: Deploy the web app'), item(randomUUID(), 'Resolved: Deploy the web app', done), ...notes.slice(0, 2)]);
    const decided = randomUUID(); const withDecision = memoryContext('app-1', [item(decided, 'Decision: Barrett only'), ...notes.slice(0, 2)]);
    expect(withDecision.indexOf(`## Decisions (pinned until retired)\n- ${decided} · Barrett only`)).toBeGreaterThan(0); expect(withDecision.indexOf('Decisions')).toBeLessThan(withDecision.indexOf('Note 0'));
    expect(memoryContext('app-1', [item(decided, 'Decision: Barrett only'), item(randomUUID(), 'Retired decision: Barrett only', decided)])).not.toContain('Barrett only');
    // A bot's undone lesson: neither the lesson nor the note that retires it (docs/bots.md, section 12).
    const lesson = randomUUID(); expect(memoryContext('bot-1', [item(lesson, 'Lesson: Morning check 2026-12-07'), item(randomUUID(), 'Retired lesson: Lesson: Morning check 2026-12-07', lesson)])).not.toContain('Morning check');
    expect(withItems).toContain(`## Open items (id · item)\n- ${open} · Delete the exported CSV`); expect(withItems).not.toContain('Deploy the web app'); expect(withItems.indexOf('Open items')).toBeLessThan(withItems.indexOf('Note 0'));
  });
  it('lists curated notes before automatic session summaries, and at most two summaries', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 11, 4, minute)).toISOString();
    const summary = (minute: number): MemoryNote => ({ id: randomUUID(), project: 'app-1', title: `Session summary: Codex, 2026-11-11`, content: `Automatic summary of a ${minute}-minute Codex session in /p.\n\nLast message from the agent:\nSummary ${minute}`, author: 'codex', createdAt: at(minute) });
    const curated: MemoryNote = { id: randomUUID(), project: 'app-1', title: 'Handoff: release 1.17.1', content: 'Tagged and published.', author: 'claude', createdAt: at(1) };
    const text = memoryContext('app-1', [summary(50), summary(40), summary(30), curated]);
    expect(text).toContain('Handoff: release 1.17.1'); expect(text.indexOf('Handoff: release 1.17.1')).toBeLessThan(text.indexOf('Summary 50'));
    expect(text).toContain('Summary 50'); expect(text).toContain('Summary 40'); expect(text).not.toContain('Summary 30');
    expect(isSessionSummary(summary(1))).toBe(true); expect(isSessionSummary(curated)).toBe(false); expect(isSessionSummary({ title: 'Session summary: mine', content: 'Written by hand.' })).toBe(false);
  });
  it('never cuts a note in the middle of an emoji, which would leave text Codex cannot read as TOML', () => {
    const note: MemoryNote = { id: randomUUID(), project: 'app-1', title: 'Emoji at the cut', content: 'x'.repeat(1199) + '🧪' + 'y'.repeat(100), author: 'claude', createdAt: new Date().toISOString() };
    const text = memoryContext('app-1', [note]); expect(text).toContain('x'.repeat(1199) + ' …'); expect(JSON.stringify(text)).not.toMatch(/\\ud[89ab]/i);
  });
  it('adds the memory server and context to Claude and Codex launches without touching project files', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const key = projectMemoryKey(project); memory.write(key, 'Earlier decision', 'Use the existing router.', 'codex');
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/app/memory-server.js', executable: '/app/electron', scratch: path.join(root, 'scratch') }));
    const claude = { args: ['--session-id', 'x'] }; const claudeRun = run('claude', project); auto.prepare(claudeRun, '', info('claude'), claude);
    expect(claude.args[claude.args.indexOf('--append-system-prompt') + 1]).toContain('Use the existing router.');
    expect(claude.args.at(-2)).toBe('--mcp-config');
    expect(JSON.parse(fs.readFileSync(claude.args.at(-1)!, 'utf8')).mcpServers['coding-hub-memory']).toEqual({ command: '/app/electron', args: ['/app/memory-server.js', memory.root, key, 'claude', project], env: { ELECTRON_RUN_AS_NODE: '1' } });
    const codex = { args: ['resume', randomUUID()] }; auto.prepare(run('codex', project), '', info('codex'), codex);
    expect(codex.args.slice(0, 1)).toEqual(['resume']); expect(codex.args).toContain(`mcp_servers.coding-hub-memory.args=${JSON.stringify(['/app/memory-server.js', memory.root, key, 'codex', project])}`); expect(codex.args).toContain('mcp_servers.coding-hub-memory.default_tools_approval_mode="approve"');
    expect(codex.args.find((arg) => arg.startsWith('developer_instructions='))).toContain('Earlier decision');
    expect(git(project, 'status', '--porcelain')).toBe('');
    // A key the person chose for the channel replaces the folder's own.
    memory.write('chosen-project', 'Chosen note', 'From the chosen project.', 'claude');
    const chosen = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), chosen, 'chosen-project');
    expect(chosen.args).toContain(`mcp_servers.coding-hub-memory.args=${JSON.stringify(['/app/memory-server.js', memory.root, 'chosen-project', 'codex', project])}`);
    expect(chosen.args.find((arg) => arg.startsWith('developer_instructions='))).toContain('Chosen note'); expect(chosen.args.find((arg) => arg.startsWith('developer_instructions='))).not.toContain('Earlier decision');
    expect((await memory.projectsLater()).map((item) => item.key).sort()).toEqual(['chosen-project', key].sort());
  });
  it('starts the memory server with the program given for launches (the runner’s kit on Windows, which an update does not stop)', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/app/memory-server.js', executable: '/app/electron', program: () => '/kit/Trace Runner.exe', scratch: path.join(root, 'scratch') }));
    const claude = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), claude);
    expect(JSON.parse(fs.readFileSync(claude.args.at(-1)!, 'utf8')).mcpServers['coding-hub-memory'].command).toBe('/kit/Trace Runner.exe');
    const codex = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), codex);
    expect(codex.args).toContain(`mcp_servers.coding-hub-memory.command=${JSON.stringify('/kit/Trace Runner.exe')}`);
    expect(auto.customMemory(project)?.server.command).toBe('/kit/Trace Runner.exe');
  });
  it('names the script given for launches (a copy in that kit, which an update does not replace), also for a project entry Trace wrote', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    fs.writeFileSync(path.join(root, 'memory-server.js'), ''); fs.writeFileSync(path.join(root, 'electron'), '');
    const server = path.join(root, 'memory-server.js'); const executable = path.join(root, 'electron'); const script = path.join(root, 'kit', 'servers', 'abc', 'memory-server.js');
    const auto = track(new AutoMemory({ memory, enabled: () => true, server, executable, program: () => '/kit/Trace Runner.exe', script: () => script, scratch: path.join(root, 'scratch') }));
    const key = projectMemoryKey(project);
    const claude = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), claude);
    expect(JSON.parse(fs.readFileSync(claude.args.at(-1)!, 'utf8')).mcpServers['coding-hub-memory'].args).toEqual([script, memory.root, key, 'claude', project]);
    const codex = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), codex);
    expect(codex.args).toContain(`mcp_servers.coding-hub-memory.args=${JSON.stringify([script, memory.root, key, 'codex', project])}`);
    expect(auto.customMemory(project)?.server.args).toEqual([script]);
    const bot = auto.botServer(path.join(root, 'bot', 'memory.mcp.json'), key, project, true)!;
    expect(JSON.parse(fs.readFileSync(bot, 'utf8')).mcpServers['coding-hub-memory'].args[0]).toBe(script);
    // The project's own entry (Trace wrote it, with the install's paths) is passed to Codex whole: its key, the launch's script.
    fs.mkdirSync(path.join(project, '.codex')); fs.writeFileSync(path.join(project, '.codex', 'config.toml'), `[mcp_servers.coding-hub-memory]\ncommand = ${JSON.stringify(executable)}\nargs = ${JSON.stringify([server, memory.root, 'project-key'])}\n`);
    const own = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), own);
    expect(own.args).toContain(`mcp_servers.coding-hub-memory.args=${JSON.stringify([script, memory.root, 'project-key'])}`);
    // The project's file is not touched: sessions started outside Trace keep the install's paths.
    expect(fs.readFileSync(path.join(project, '.codex', 'config.toml'), 'utf8')).toContain(JSON.stringify(server));
  });
  it('always gives a bot kept to its own its memory file, which --strict-mcp-config would otherwise drop with the project’s .mcp.json', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    fs.writeFileSync(path.join(root, 'memory-server.js'), ''); fs.writeFileSync(path.join(root, 'electron'), '');
    const server = path.join(root, 'memory-server.js'); const executable = path.join(root, 'electron');
    const auto = track(new AutoMemory({ memory, enabled: () => true, server, executable, scratch: path.join(root, 'scratch') }));
    // The project's .mcp.json has the entry Trace wrote: a channel leaves it to the project; a bot kept to its own gets its own file with that entry's key.
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': { command: executable, args: [server, memory.root, 'project-key'] } } }));
    const channel = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), channel); expect(channel.args).not.toContain('--mcp-config');
    const strict = { ...info('claude'), supportsStrictMcpConfig: true };
    // A Claude Code without --strict-mcp-config keeps the project's entry, so no second one is added.
    const loose = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), loose, undefined, true); expect(loose.args).not.toContain('--mcp-config');
    const bot = { args: [] as string[] }; auto.prepare(run('claude', project), '', strict, bot, undefined, true);
    expect(bot.args.at(-2)).toBe('--mcp-config'); expect(JSON.parse(fs.readFileSync(bot.args.at(-1)!, 'utf8')).mcpServers['coding-hub-memory'].args).toEqual([server, memory.root, 'project-key']);
    // An entry Trace did not write: the bot gets Trace's own server (the other one is dropped by --strict-mcp-config, so they do not clash).
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': { command: 'other', args: [] } } }));
    const foreign = { args: [] as string[] }; auto.prepare(run('claude', project), '', strict, foreign, undefined, true);
    expect(JSON.parse(fs.readFileSync(foreign.args.at(-1)!, 'utf8')).mcpServers['coding-hub-memory'].args.slice(0, 3)).toEqual([server, memory.root, projectMemoryKey(project)]);
    // A run on its own: a kept file; none when the bot lets in the project's own and the project has one.
    const file = path.join(root, 'bots', 'b', 'memory.mcp.json');
    expect(auto.botServer(file, 'bot-1', project, true)).toBe(file); expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers['coding-hub-memory'].args.slice(0, 3)).toEqual([server, memory.root, 'bot-1']);
    expect(auto.botServer(file, 'bot-1', project, false)).toBeNull();
  });
  it('gives a Gemini launch the run’s notes in its environment, for Trace’s agy plugin, with no arguments', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const key = projectMemoryKey(project); memory.write(key, 'Earlier decision', 'Use the existing router.', 'codex');
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/app/memory-server.js', executable: '/app/electron', scratch: path.join(root, 'scratch') }));
    const launch = { args: ['--mode', 'accept-edits'], env: { AGY_CLI_OSC7501: 'on' } as Record<string, string> }; auto.prepare(run('gemini', project), '', info('gemini'), launch);
    expect(launch.args).toEqual(['--mode', 'accept-edits']); expect(launch.env).toMatchObject({ AGY_CLI_OSC7501: 'on', CODING_HUB_MEMORY_ROOT: memory.root, CODING_HUB_MEMORY_KEY: key, CODING_HUB_MEMORY_ENGINE: 'gemini', CODING_HUB_MEMORY_DIR: project });
    expect(launch.env.CODING_HUB_MEMORY_CONTEXT).toContain('Use the existing router.'); expect(launch.env.CODING_HUB_MEMORY_CONTEXT).toContain('Use the trace_memory MCP tools');
    expect(fs.existsSync(path.join(root, 'scratch'))).toBe(false); expect(git(project, 'status', '--porcelain')).toBe('');
  });
  it('waits for other computers’ notes and reads them before the launch, without reading notes while it prepares', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const key = projectMemoryKey(project);
    const synced: string[] = []; const refreshed: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), refresh: (project) => refreshed.push(project), sync: async (project) => { synced.push(project); memory.write(project, 'From another computer', 'Synced before launch.', 'codex'); } }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // Two channels of one project start together (a restored workspace): both readied, then both prepared.
      await Promise.all([auto.ready(project), auto.ready(project)]);
      const list = vi.spyOn(memory, 'list');
      const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch); auto.prepare(run('codex', project), '', info('codex'), { args: [] });
      expect(synced).toEqual([key, key]); expect(refreshed).toEqual([]); expect(list).not.toHaveBeenCalled(); expect(launch.args[launch.args.indexOf('--append-system-prompt') + 1]).toContain('Synced before launch.');
      // Dropped after a while even with no launch to use it; a launch after that reads the notes itself and starts a sync for the next one.
      vi.advanceTimersByTime(30_001); expect((auto as unknown as { readied: Map<string, unknown> }).readied.size).toBe(0);
      auto.prepare(run('claude', project), '', info('claude'), { args: [] }); expect(list).toHaveBeenCalledTimes(1); expect(refreshed).toEqual([key]);
    } finally { vi.useRealTimers(); }
  });
  it('starts with the local notes when the sync before a launch fails or takes too long', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const key = projectMemoryKey(project);
    memory.write(key, 'Local note', 'Written here.', 'claude');
    const failing = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), sync: () => Promise.reject(new Error('Drive offline')) }));
    await failing.ready(project); const local = { args: [] as string[] }; failing.prepare(run('claude', project), '', info('claude'), local);
    expect(local.args[local.args.indexOf('--append-system-prompt') + 1]).toContain('Written here.');
    const slow = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), syncMilliseconds: 50, sync: () => new Promise(() => {}) }));
    const started = Date.now(); await slow.ready(project, 'chosen'); expect(Date.now() - started).toBeLessThan(2000);
  });
  it('removes memory config files left by runs of an earlier start, and nothing else', () => {
    const root = temp(); const scratch = path.join(root, 'scratch'); fs.mkdirSync(scratch); const memory = new MemoryService(path.join(root, 'memory'));
    const stale = path.join(scratch, `${randomUUID()}.mcp.json`); const other = path.join(scratch, 'notes.txt'); fs.writeFileSync(stale, '{}'); fs.writeFileSync(other, 'kept');
    track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch }));
    return vi.waitFor(() => { expect(fs.existsSync(stale)).toBe(false); expect(fs.existsSync(other)).toBe(true); });
  });
  it('keeps the config files of runs the background runner kept going, and removes none when the runner cannot say', async () => {
    const root = temp(); const scratch = path.join(root, 'scratch'); fs.mkdirSync(scratch); const memory = new MemoryService(path.join(root, 'memory'));
    const running = randomUUID(); const ended = randomUUID(); const file = (runId: string) => path.join(scratch, `${runId}.mcp.json`);
    fs.writeFileSync(file(running), '{}'); fs.writeFileSync(file(ended), '{}');
    // A channel's CLI that kept running reads its file again (Claude Code's background sessions start from its arguments).
    track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch, kept: async () => [running] }));
    await vi.waitFor(() => { expect(fs.existsSync(file(ended))).toBe(false); }); expect(fs.existsSync(file(running))).toBe(true);
    fs.writeFileSync(file(ended), '{}');
    track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch, kept: () => Promise.reject(new Error('no runner')) }));
    await new Promise((resolve) => setTimeout(resolve, 50)); expect(fs.existsSync(file(running))).toBe(true); expect(fs.existsSync(file(ended))).toBe(true);
  });
  it('pulls newer shared notes before building the launch context and starts without them when sync fails', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const key = projectMemoryKey(project);
    const synced: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), refresh: (project) => { synced.push(project); memory.write(project, 'From another computer', 'Synced before launch.', 'codex'); } }));
    const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch);
    expect(synced).toEqual([key]); expect(launch.args[launch.args.indexOf('--append-system-prompt') + 1]).toContain('Synced before launch.');
    const offline = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), refresh: () => { throw new Error('Drive offline'); } }));
    const local = { args: [] as string[] }; offline.prepare(run('claude', project), '', info('claude'), local); expect(local.args).toContain('--append-system-prompt');
  });
  it('skips the server when the project installed it and does nothing when switched off', () => {
    const root = temp(); const project = repository(root, 'project'); fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': { command: 'x' } } }));
    const memory = new MemoryService(path.join(root, 'memory')); let enabled = true;
    const auto = track(new AutoMemory({ memory, enabled: () => enabled, server: '/s', executable: '/e', scratch: path.join(root, 'scratch') }));
    const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch);
    expect(launch.args).toContain('--append-system-prompt'); expect(launch.args).not.toContain('--mcp-config');
    enabled = false; const off = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), off); expect(off.args).toEqual([]);
  });
});

describe('session summaries', () => {
  it('reads the final assistant message from Claude and Codex session files', () => {
    const root = temp(); const claude = path.join(root, 'claude.jsonl'); const codex = path.join(root, 'codex.jsonl');
    fs.writeFileSync(claude, [{ type: 'assistant', message: { content: [{ type: 'text', text: 'First' }] } }, { type: 'user', message: { content: 'next' } }, { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }, { type: 'text', text: 'Tests pass.' }] } }].map((line) => JSON.stringify(line)).join('\n') + '\n');
    fs.writeFileSync(codex, [{ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done: refactored.' }] } }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'thanks' }] } }].map((line) => JSON.stringify(line)).join('\n') + '\n{"partial":');
    expect(lastAssistantMessage('claude', claude)).toBe('Tests pass.'); expect(lastAssistantMessage('codex', codex)).toBe('Done: refactored.');
  });
  it('records files changed and commits made during the session, and skips sessions that left nothing', async () => {
    const root = temp(); const project = repository(root, 'project'); fs.writeFileSync(path.join(project, 'before.txt'), 'already dirty');
    const memory = new MemoryService(path.join(root, 'memory')); const written: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch'), onWrite: (key) => written.push(key) }));
    const active = run('claude', project); auto.prepare(active, 'sonnet', info('claude'), { args: [] });
    // The baseline (git status and HEAD) is read in the background: a fixed wait was too short on a busy Windows runner.
    await auto.settled();
    fs.writeFileSync(path.join(project, 'app.txt'), 'changed\n'); git(project, 'commit', '-am', 'Change app'); fs.writeFileSync(path.join(project, 'new.txt'), 'new');
    const transcript = path.join(root, 't.jsonl'); fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Added new.txt' }] } }) + '\n');
    const note = await auto.finish(active.runId, transcript);
    expect(note?.author).toBe('claude'); expect(note?.content).toContain('Files changed in the repository while the session ran (git status; may include other channels’ work in this folder):\n- ?? new.txt'); expect(note?.content).toContain('?? new.txt'); expect(note?.content).not.toContain('before.txt'); expect(note?.content).toContain('Change app'); expect(note?.content).toContain('Added new.txt');
    expect(written).toEqual([projectMemoryKey(project)]); expect(fs.existsSync(path.join(root, 'scratch', `${active.runId}.mcp.json`))).toBe(false);
    const idle = run('codex', project); auto.prepare(idle, '', info('codex'), { args: [] }); await auto.settled();
    expect(await auto.finish(idle.runId, null)).toBeNull();
  });
  it('skips a session that changed nothing and ended on a short message, unless it made a commit', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch') }));
    const said = (text: string) => { const file = path.join(root, `${randomUUID()}.jsonl`); fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) + '\n'); return file; };
    const quiet = run('codex', project); auto.prepare(quiet, '', info('codex'), { args: [] }); await auto.settled();
    expect(await auto.finish(quiet.runId, said('AGREE'))).toBeNull();
    const long = run('claude', project); auto.prepare(long, '', info('claude'), { args: [] }); await auto.settled();
    expect((await auto.finish(long.runId, said('x'.repeat(200))))?.content).toContain('Last message from the agent');
    const committed = run('claude', project); auto.prepare(committed, '', info('claude'), { args: [] }); await auto.settled();
    fs.writeFileSync(path.join(project, 'app.txt'), 'committed\n'); git(project, 'commit', '-am', 'Small fix');
    const note = await auto.finish(committed.runId, said('Done.')); expect(note?.content).toContain('Small fix'); expect(note?.content).toContain('Done.');
  });
  it('writes a Gemini session’s summary from Git, without reading its conversation', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch') }));
    const gemini = run('gemini', project); auto.prepare(gemini, 'gemini-4-neon-high', info('gemini'), { args: [], env: {} }); await auto.settled();
    fs.writeFileSync(path.join(project, 'parser.ts'), 'export {}'); const conversation = path.join(root, 'conversation.db'); fs.writeFileSync(conversation, 'SQLite format 3');
    const note = await auto.finish(gemini.runId, conversation);
    expect(note?.author).toBe('gemini'); expect(note?.title).toMatch(/^Session summary: Gemini, /); expect(note?.content).toContain('Gemini session (gemini-4-neon-high)'); expect(note?.content).toContain('?? parser.ts'); expect(note?.content).not.toContain('Last message');
  });
  it('writes no summary for a Round Table seat, and still writes the leading channel’s', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch') }));
    const lead = run('claude', project); const seat = run('codex', project); auto.prepare(lead, '', info('claude'), { args: [] }); auto.prepare(seat, '', info('codex'), { args: [] }); await auto.settled();
    auto.seated([seat.runId]); fs.writeFileSync(path.join(project, 'table.txt'), 'made at the table');
    expect(await auto.finish(seat.runId, null)).toBeNull(); expect(fs.existsSync(path.join(root, 'scratch', `${seat.runId}.mcp.json`))).toBe(false);
    expect((await auto.finish(lead.runId, null))?.content).toContain('table.txt');
  });
  it('lets shutdown wait for summaries of sessions that just ended', async () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory'));
    const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/s', executable: '/e', scratch: path.join(root, 'scratch') }));
    const active = run('codex', project); auto.prepare(active, '', info('codex'), { args: [] }); await auto.settled();
    fs.writeFileSync(path.join(project, 'closing.txt'), 'unsaved');
    void auto.finish(active.runId, null); await auto.drain(20000);
    expect(memory.list(projectMemoryKey(project)).some((note) => note.content.includes('closing.txt'))).toBe(true);
  });
});

describe('project-installed memory servers', () => {
  // Stands in for the current install: repairs only point entries at programs that exist.
  function install(root: string) { const dir = path.join(root, 'Trace'); fs.mkdirSync(dir); const executable = path.join(dir, 'Trace.exe'); const server = path.join(dir, 'memory-server.js'); fs.writeFileSync(executable, ''); fs.writeFileSync(server, ''); return { executable, server }; }
  const entry = (command: string, script: string, memoryRoot: string, key: string) => ({ command, args: [script, memoryRoot, key], env: { ELECTRON_RUN_AS_NODE: '1' } });

  it('points an entry left by an older install at the current program and keeps its key and other servers', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    const old = path.join(root, 'AI Coding Hub');
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other' }, 'coding-hub-memory': entry(path.join(old, 'AI Coding Hub.exe'), path.join(old, 'memory-server.js'), memory.root, key) } }));
    const notices: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch'), onNotice: (message) => notices.push(message) }));
    const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch);
    const saved = JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers;
    expect(saved['coding-hub-memory']).toEqual(entry(current.executable, current.server, memory.root, key)); expect(saved.other).toEqual({ command: 'other' });
    // The project's own entry is used, so no second copy is passed at launch.
    expect(launch.args).not.toContain('--mcp-config');
    expect(notices).toHaveLength(1); expect(notices[0]).toContain('no longer exists');
  });

  it('repairs a Codex entry and leaves entries that still work or that Trace did not write', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    fs.mkdirSync(path.join(project, '.codex'));
    fs.writeFileSync(path.join(project, '.codex', 'config.toml'), `[mcp_servers.coding-hub-memory]\ncommand = ${JSON.stringify(path.join(root, 'gone.exe'))}\nargs = ${JSON.stringify([path.join(root, 'gone', 'memory-server.js'), memory.root, key])}\n`);
    const custom = { command: 'node', args: ['my-memory.js'] };
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': custom } }));
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch') }));
    const codex = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), codex);
    expect(fs.readFileSync(path.join(project, '.codex', 'config.toml'), 'utf8')).toContain(JSON.stringify(current.executable));
    // Trace's repaired entry is passed whole with the approval (an approval alone is a server with no command, and Codex exits), keeping the entry's key.
    expect(codex.args).toContain(`mcp_servers.coding-hub-memory.command=${JSON.stringify(current.executable)}`); expect(codex.args).toContain(`mcp_servers.coding-hub-memory.args=${JSON.stringify([current.server, memory.root, key])}`);
    expect(codex.args).toContain('mcp_servers.coding-hub-memory.default_tools_approval_mode="approve"');
    const claude = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), claude);
    expect(JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers['coding-hub-memory']).toEqual(custom);
    expect(claude.args).not.toContain('--mcp-config');
  });

  it('warns once, in the notice and in the launch context, when the entry uses another memory key', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': entry(current.executable, current.server, memory.root, 'coding-hub') } }));
    const before = fs.readFileSync(path.join(project, '.mcp.json'), 'utf8');
    const notices: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch'), onNotice: (message) => notices.push(message) }));
    for (let i = 0; i < 2; i++) {
      const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch);
      const context = launch.args[launch.args.indexOf('--append-system-prompt') + 1];
      expect(context).toContain('with the key coding-hub'); expect(context).toContain(key);
    }
    expect(notices).toHaveLength(1); expect(notices[0]).toContain('coding-hub'); expect(notices[0]).toContain(key);
    // A working entry is never rewritten.
    expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).toBe(before);
  });

  it('repairs stale entries at startup in folders agents ran in, once per project, skipping folders that are gone', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    const old = path.join(root, 'AI Coding Hub'); const sub = path.join(project, 'src'); fs.mkdirSync(sub);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': entry(path.join(old, 'AI Coding Hub.exe'), path.join(old, 'memory-server.js'), memory.root, key) } }));
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch') }));
    expect(auto.sweep([project, sub, path.join(root, 'deleted'), 'relative/path'])).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers['coding-hub-memory']).toEqual(entry(current.executable, current.server, memory.root, key));
  });

  it('says once that an entry Trace did not write turns automatic memory tools off', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': { command: 'node', args: ['mine.js'] } } }));
    const notices: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch'), onNotice: (message) => notices.push(message) }));
    for (let i = 0; i < 2; i++) { const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch); expect(launch.args).not.toContain('--mcp-config'); }
    expect(notices).toHaveLength(1); expect(notices[0]).toContain('did not install');
    // Codex keeps asking before a server Trace did not install runs a tool.
    fs.mkdirSync(path.join(project, '.codex')); fs.writeFileSync(path.join(project, '.codex', 'config.toml'), '[mcp_servers.coding-hub-memory]\ncommand = "node"\nargs = ["mine.js"]\n');
    const codex = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), codex); expect(codex.args.some((arg) => arg.includes('default_tools_approval_mode'))).toBe(false);
  });

  it('warns once when a channel runs in the home folder without a chosen memory project', () => {
    const root = temp(); const memory = new MemoryService(path.join(root, 'memory')); const home = path.join(root, 'home'); fs.mkdirSync(home);
    const spy = vi.spyOn(os, 'homedir').mockReturnValue(home); const notices: string[] = [];
    try {
      const auto = track(new AutoMemory({ memory, enabled: () => true, server: '/app/memory-server.js', executable: '/app/electron', scratch: path.join(root, 'scratch'), onNotice: (message) => notices.push(message) }));
      auto.prepare(run('codex', home), '', info('codex'), { args: [] }, 'my-project'); expect(notices).toEqual([]);
      for (let i = 0; i < 2; i++) auto.prepare(run('codex', home), '', info('codex'), { args: [] });
      expect(notices).toHaveLength(1); expect(notices[0]).toContain('home folder');
    } finally { spy.mockRestore(); }
  });

  it('approves memory tools only for an entry that runs this Trace, not any file named memory-server.js', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    const other = path.join(root, 'elsewhere', 'memory-server.js'); fs.mkdirSync(path.dirname(other)); fs.writeFileSync(other, '');
    fs.mkdirSync(path.join(project, '.codex'));
    const write = (command: string, script: string) => fs.writeFileSync(path.join(project, '.codex', 'config.toml'), `[mcp_servers.coding-hub-memory]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify([script, memory.root, key])}\n`);
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch') }));
    const approved = () => { const launch = { args: [] as string[] }; auto.prepare(run('codex', project), '', info('codex'), launch); return launch.args.includes('mcp_servers.coding-hub-memory.default_tools_approval_mode="approve"'); };
    write(current.executable, other); expect(approved()).toBe(false);
    write(process.execPath, current.server); expect(approved()).toBe(false);
    write(current.executable, current.server); expect(approved()).toBe(true);
  });

  it('warns when the entry uses another notes folder, even with the right key', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'coding-hub-memory': entry(current.executable, current.server, path.join(root, 'other-memory'), key) } }));
    const notices: string[] = [];
    const auto = track(new AutoMemory({ memory, enabled: () => true, ...current, scratch: path.join(root, 'scratch'), onNotice: (message) => notices.push(message) }));
    const launch = { args: [] as string[] }; auto.prepare(run('claude', project), '', info('claude'), launch);
    expect(launch.args[launch.args.indexOf('--append-system-prompt') + 1]).toContain('another notes folder');
    expect(notices).toEqual([expect.stringContaining('Use automatic key')]);
  });

  it('switches the entries Trace wrote to the automatic key when asked, keeping other servers and entries it did not write', () => {
    const root = temp(); const project = repository(root, 'project'); const memory = new MemoryService(path.join(root, 'memory')); const current = install(root); const key = projectMemoryKey(project);
    fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other' }, 'coding-hub-memory': entry(current.executable, current.server, path.join(root, 'old-memory'), 'coding-hub') } }));
    fs.mkdirSync(path.join(project, '.codex')); fs.writeFileSync(path.join(project, '.codex', 'config.toml'), '[mcp_servers.coding-hub-memory]\ncommand = "node"\nargs = ["mine.js"]\n');
    const codexBefore = fs.readFileSync(path.join(project, '.codex', 'config.toml'), 'utf8');
    expect(memoryEntries(project, memory.root)).toEqual([
      { engine: 'claude', file: path.join(project, '.mcp.json'), key: 'coding-hub', root: path.join(root, 'old-memory'), current: false },
      { engine: 'codex', file: path.join(project, '.codex', 'config.toml'), key: null, root: null, current: false },
    ]);
    expect(useAutomaticKey(project, memory.root, current.server, current.executable)).toEqual([path.join(project, '.mcp.json')]);
    const saved = JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers;
    expect(saved['coding-hub-memory']).toEqual(entry(current.executable, current.server, memory.root, key)); expect(saved.other).toEqual({ command: 'other' });
    expect(fs.readFileSync(path.join(project, '.codex', 'config.toml'), 'utf8')).toBe(codexBefore);
    expect(memoryEntries(project, memory.root)[0].current).toBe(true);
    // Asking again changes nothing; a project without Trace's entry says so.
    expect(useAutomaticKey(project, memory.root, current.server, current.executable)).toEqual([]);
    const plain = repository(root, 'plain'); expect(() => useAutomaticKey(plain, memory.root, current.server, current.executable)).toThrow('no coding-hub-memory entry');
  });
});
