import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GEMINI_RULE, GEMINI_TOOL_RULES, geminiConfigRoot, geminiPluginOff, installGeminiPlugin, repointGeminiPlugins } from './gemini-plugin';
import { canSymlink } from './symlink.fixture';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const temp = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-gemini-plugin-')); roots.push(root); return root; };
const programs = { executable: '/app/Trace.exe', memoryServer: '/app/memory-server.js', channelServer: '/app/channel-server.js' };
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('Trace’s plugin for Gemini (agy)', () => {
  it('never points at the real ~/.gemini under tests', () => {
    expect(geminiConfigRoot()).toBe(path.join(process.env.CODING_HUB_GEMINI_HOME!, 'config')); expect(geminiConfigRoot()).not.toBe(path.join(os.homedir(), '.gemini', 'config'));
  });
  it('writes the plugin once, with both servers, its rule, and nothing in the person’s own mcp_config.json', () => {
    const root = temp(); fs.writeFileSync(path.join(root, 'mcp_config.json'), '{"mcpServers":{"mine":{"command":"x"}}}');
    expect(installGeminiPlugin(programs, root)).toBe(true);
    const folder = path.join(root, 'plugins', 'trace');
    expect(read(path.join(folder, 'plugin.json'))).toEqual({ name: 'trace' });
    expect(read(path.join(folder, 'mcp_config.json'))).toEqual({ mcpServers: {
      memory: { command: '/app/Trace.exe', args: ['/app/memory-server.js'], env: { ELECTRON_RUN_AS_NODE: '1' } },
      channels: { command: '/app/Trace.exe', args: ['/app/channel-server.js'], timeoutSeconds: 1900, env: { ELECTRON_RUN_AS_NODE: '1' } } } });
    expect(fs.readFileSync(path.join(folder, 'rules', 'AGENTS.md'), 'utf8')).toBe(GEMINI_RULE); expect(GEMINI_RULE).toMatch(/^---\ntrigger: always_on\n---\n/);
    expect(fs.readFileSync(path.join(root, 'mcp_config.json'), 'utf8')).toBe('{"mcpServers":{"mine":{"command":"x"}}}');
    // Already current: nothing is written again.
    const before = fs.statSync(path.join(folder, 'mcp_config.json')).mtimeMs; expect(installGeminiPlugin(programs, root)).toBe(false); expect(fs.statSync(path.join(folder, 'mcp_config.json')).mtimeMs).toBe(before);
  });
  it('points the servers at this Trace after a move, keeping whatever else the files hold', () => {
    const root = temp(); const folder = path.join(root, 'plugins', 'trace'); fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify({ name: 'trace', author: 'Trace' }));
    fs.writeFileSync(path.join(folder, 'mcp_config.json'), JSON.stringify({ mcpServers: { memory: { command: '/old/Trace.exe', args: ['/old/memory-server.js'], env: { ELECTRON_RUN_AS_NODE: '1', EXTRA: 'kept' } }, added: { command: 'y' } }, other: true }));
    expect(installGeminiPlugin(programs, root)).toBe(true);
    const config = read(path.join(folder, 'mcp_config.json'));
    expect(config.mcpServers.memory).toEqual({ command: '/app/Trace.exe', args: ['/app/memory-server.js'], env: { ELECTRON_RUN_AS_NODE: '1', EXTRA: 'kept' } });
    expect(config.mcpServers.channels.args).toEqual(['/app/channel-server.js']); expect(config.mcpServers.added).toEqual({ command: 'y' }); expect(config.other).toBe(true);
    expect(read(path.join(folder, 'plugin.json'))).toEqual({ name: 'trace', author: 'Trace' });
  });
  it('gives the channel tools of a plugin from before their time limit, and keeps one the person set', () => {
    const root = temp(); installGeminiPlugin(programs, root); const file = path.join(root, 'plugins', 'trace', 'mcp_config.json'); const set = (value?: number) => { const config = read(file); if (value === undefined) delete config.mcpServers.channels.timeoutSeconds; else config.mcpServers.channels.timeoutSeconds = value; fs.writeFileSync(file, JSON.stringify(config)); };
    set(); expect(installGeminiPlugin(programs, root)).toBe(true); expect(read(file).mcpServers.channels.timeoutSeconds).toBe(1900); expect(read(file).mcpServers.memory).not.toHaveProperty('timeoutSeconds');
    set(-1); expect(installGeminiPlugin(programs, root)).toBe(false); installGeminiPlugin({ ...programs, executable: '/new/Trace.exe' }, root); expect(read(file).mcpServers.channels).toMatchObject({ command: '/new/Trace.exe', timeoutSeconds: -1 });
  });
  it('refuses a file it cannot read, saying which, and leaves it as it was', () => {
    const root = temp(); const folder = path.join(root, 'plugins', 'trace'); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'mcp_config.json'), '{ broken');
    expect(() => installGeminiPlugin(programs, root)).toThrow(/Cannot parse .*mcp_config\.json/); expect(fs.readFileSync(path.join(folder, 'mcp_config.json'), 'utf8')).toBe('{ broken');
  });
  it('is pointed away from a kit of the background runner before that kit goes, and only then', () => {
    const base = temp(); const kits = path.join(base, 'runner', 'kits'); const kit = path.join(kits, 'kit-old'); const at = (root: string) => read(path.join(root, 'plugins', 'trace', 'mcp_config.json')).mcpServers.memory.command;
    const [own, account, elsewhere, broken, none] = ['own', 'account', 'elsewhere', 'broken', 'none'].map((name) => path.join(base, name));
    const inKit = { executable: path.join(kit, 'Trace Runner.exe'), memoryServer: path.join(kit, 'servers', 'a', 'memory-server.js'), channelServer: path.join(kit, 'servers', 'a', 'channel-server.js') };
    for (const root of [own, account]) installGeminiPlugin(inKit, root); installGeminiPlugin({ ...programs, executable: '/other/Trace.exe' }, elsewhere);
    fs.mkdirSync(path.join(broken, 'plugins', 'trace'), { recursive: true }); fs.writeFileSync(path.join(broken, 'plugins', 'trace', 'mcp_config.json'), '{ broken');
    // One it cannot read keeps none of the others from it, and one that is not there is not made.
    expect(repointGeminiPlugins(programs, [broken, none, own, account, elsewhere], kits)).toBe(2);
    expect([own, account, elsewhere].map(at)).toEqual(['/app/Trace.exe', '/app/Trace.exe', '/other/Trace.exe']); expect(fs.existsSync(none)).toBe(false); expect(repointGeminiPlugins(programs, [own, account], kits)).toBe(0);
    // Only the scripts in a kit (its program gone back to Trace's own) count too.
    installGeminiPlugin({ ...inKit, executable: '/app/Trace.exe' }, own); expect(repointGeminiPlugins(programs, [own], kits)).toBe(1); expect(read(path.join(own, 'plugins', 'trace', 'mcp_config.json')).mcpServers.channels.args).toEqual(['/app/channel-server.js']);
  });
  it.skipIf(!canSymlink)('knows a kit by its real path too, as the runner says it', () => {
    const base = temp(); const real = path.join(base, 'real', 'kits'); fs.mkdirSync(real, { recursive: true }); fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link')); const root = path.join(base, 'agy');
    installGeminiPlugin({ ...programs, executable: path.join(fs.realpathSync(real), 'kit-old', 'Trace Runner.exe') }, root); expect(repointGeminiPlugins(programs, [root], path.join(base, 'link', 'kits'))).toBe(1);
  });
  it('knows when the person turned it off in agy', () => {
    const root = temp(); expect(geminiPluginOff(root)).toBe(false);
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ plugins: { swarm: { enabled: true }, trace: { enabled: true } } })); expect(geminiPluginOff(root)).toBe(false);
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ plugins: { trace: { enabled: false } } })); expect(geminiPluginOff(root)).toBe(true);
  });
  it('allows Trace’s memory tools and the channel tools that only look, by agy’s server names', () => {
    expect(GEMINI_TOOL_RULES).toContain('mcp(trace_memory/memory_context)'); expect(GEMINI_TOOL_RULES).toContain('mcp(trace_memory/write_handoff)'); expect(GEMINI_TOOL_RULES).toContain('mcp(trace_channels/read_channel)');
    expect(GEMINI_TOOL_RULES.some((rule) => /send_to_channel|message_bot|add_task|update_task|\*/.test(rule))).toBe(false);
  });
});
