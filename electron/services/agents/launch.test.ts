import { describe, expect, it } from 'vitest';
import { buildAcpLaunch, buildCustomLaunch, customLevel, firstRequestFits, serversInArguments, takesTools } from './launch';
import type { AgentDefinition } from '../../../shared/agent-definition';
import { readyAgent } from '../../../shared/agent-catalog';
import type { CustomChannelConfig } from '../../../shared/types';

const aider: AgentDefinition = { schema: 1, id: 'aider', name: 'Aider', program: { command: 'aider', args: ['--no-auto-commits'] }, models: { arg: ['--model', '{model}'] }, permissions: { ask: [], edits: ['--yes-always'], full: ['--yes-always', '--no-git'] }, resume: { args: ['--chat', '{id}'] }, mcp: { format: 'claude-json', args: ['--mcp-config', '{file}'] }, instructions: { args: ['--append', '{text}'] }, env: { AIDER_CHECK_UPDATE: 'false' } };
const config = (change: Partial<CustomChannelConfig> = {}): CustomChannelConfig => ({ engine: 'custom', agentId: 'aider', model: '', ...change });
const memory = { command: 'C:\\Trace\\Trace.exe', args: ['C:\\Trace\\memory-server.js'], env: { ELECTRON_RUN_AS_NODE: '1', CODING_HUB_MEMORY_KEY: 'proj-1' } };

describe('custom agent launch', () => {
  it('builds the arguments in order: program, permission level, model, resume, instructions, MCP file', () => {
    const launch = buildCustomLaunch({ definition: aider, config: config({ model: 'sonnet', permissions: 'full', resumeId: 'chat-7' }), servers: { 'coding-hub-memory': memory }, instructions: 'Notes: a "quoted" thing && more', mcpFile: '/s/run.mcp.json' });
    expect(launch.args).toEqual(['--no-auto-commits', '--yes-always', '--no-git', '--model', 'sonnet', '--chat', 'chat-7', '--append', 'Notes: a "quoted" thing && more', '--mcp-config', '/s/run.mcp.json']);
    expect(JSON.parse(launch.mcpConfig!)).toEqual({ mcpServers: { 'coding-hub-memory': memory } });
    expect(launch.env).toEqual({ AIDER_CHECK_UPDATE: 'false' });
  });
  it('uses the default level (Allow edits) only when the definition maps levels', () => {
    expect(buildCustomLaunch({ definition: aider, config: config(), servers: {}, instructions: null, mcpFile: 'f' }).args).toEqual(['--no-auto-commits', '--yes-always']);
    const plain = { ...aider, permissions: undefined }; expect(customLevel(plain, config({ permissions: 'full' }))).toBe('ask');
    expect(buildCustomLaunch({ definition: plain, config: config({ permissions: 'full' }), servers: {}, instructions: null, mcpFile: 'f' }).args).toEqual(['--no-auto-commits']);
  });
  it('gives a codex-toml terminal the file that holds the channel tools\' address, never the address (a command line is readable by other accounts)', () => {
    const codexLike = { ...aider, mcp: { format: 'codex-toml' as const } };
    expect(serversInArguments(codexLike, false)).toBe(true);
    // A chat takes its servers over ACP and a claude-json terminal in a private file: neither is a command line.
    expect(serversInArguments(codexLike, true)).toBe(false); expect(serversInArguments(aider, false)).toBe(false); expect(serversInArguments({ ...aider, mcp: undefined }, false)).toBe(false);
    const tools = { command: 'C:\\Trace\\Trace.exe', args: ['C:\\Trace\\channel-server.js'], env: { ELECTRON_RUN_AS_NODE: '1', CODING_HUB_CHANNEL_TOOLS_FILE: '/s/channel-tools/run.address' } };
    const args = buildCustomLaunch({ definition: codexLike, config: config({ permissions: 'ask' }), servers: { 'trace-channels': tools }, instructions: null, mcpFile: 'f' }).args.join(' ');
    expect(args).toContain('mcp_servers.trace-channels.env={ELECTRON_RUN_AS_NODE="1",CODING_HUB_CHANNEL_TOOLS_FILE="/s/channel-tools/run.address"}');
    expect(args).not.toContain('CODING_HUB_CHANNEL_TOOLS_URL'); expect(args).not.toMatch(/[0-9a-f]{64}|127\.0\.0\.1/);
  });
  it('passes no MCP file without servers, and Codex-style arguments for codex-toml', () => {
    expect(buildCustomLaunch({ definition: aider, config: config(), servers: {}, instructions: null, mcpFile: 'f' }).mcpConfig).toBeNull();
    const codexLike = { ...aider, mcp: { format: 'codex-toml' as const }, instructions: { env: 'AGENT_SYSTEM' } };
    const launch = buildCustomLaunch({ definition: codexLike, config: config({ permissions: 'ask' }), servers: { 'coding-hub-memory': memory }, instructions: 'remember', mcpFile: 'f' });
    expect(launch.args).toEqual(['--no-auto-commits', '--config', 'mcp_servers.coding-hub-memory.command="C:\\\\Trace\\\\Trace.exe"', '--config', 'mcp_servers.coding-hub-memory.args=["C:\\\\Trace\\\\memory-server.js"]', '--config', 'mcp_servers.coding-hub-memory.env={ELECTRON_RUN_AS_NODE="1",CODING_HUB_MEMORY_KEY="proj-1"}']);
    expect(launch.env.AGENT_SYSTEM).toBe('remember');
    expect(takesTools(codexLike)).toBe(true); expect(takesTools({ ...aider, mcp: { format: 'none' } })).toBe(false); expect(takesTools({ ...aider, mcp: undefined })).toBe(false);
  });
  it('starts a chat (phase 2) with acp.args only, its modes and Trace’s MCP servers in the protocol, and refuses one without acp', () => {
    const acp = { ...aider, instructions: { env: 'AGENT_SYSTEM' }, acp: { args: ['--acp'], modes: { ask: 'plan', full: 'auto' } } };
    const launch = buildAcpLaunch({ definition: acp, config: config({ chat: true, model: 'sonnet', permissions: 'full', resumeId: 'chat-7' }), servers: { 'coding-hub-memory': memory }, instructions: 'remember' });
    expect(launch.args).toEqual(['--acp']); expect(launch.env).toEqual({ AIDER_CHECK_UPDATE: 'false', AGENT_SYSTEM: 'remember' });
    expect(launch.agent).toEqual({ name: 'Aider', prefix: 'acp', modes: { ask: 'plan', full: 'auto' }, allowEdits: true, mcpServers: [{ name: 'coding-hub-memory', command: memory.command, args: memory.args, env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, { name: 'CODING_HUB_MEMORY_KEY', value: 'proj-1' }] }] });
    expect(() => buildAcpLaunch({ definition: aider, config: config({ chat: true }), servers: {}, instructions: null })).toThrow(/no acp arguments/);
    expect(() => buildAcpLaunch({ definition: acp, config: config({ chat: true, model: '-x' }), servers: {}, instructions: null })).toThrow(/can’t be used/);
  });
  it('gives a first request as one argument before the MCP file, only when the definition takes one and it fits', () => {
    const asks = { ...aider, firstRequest: { args: ['--message', '{prompt}'] } };
    const prompt = 'Fix the "login" form; then && run the tests\nand say TASK COMPLETE';
    const launch = buildCustomLaunch({ definition: asks, config: config(), servers: { 'coding-hub-memory': memory }, instructions: null, mcpFile: '/s/run.mcp.json', prompt });
    expect(launch.prompted).toBe(true); expect(launch.args).toEqual(['--no-auto-commits', '--yes-always', '--message', prompt, '--mcp-config', '/s/run.mcp.json']);
    // Without firstRequest, too long, or empty: not given, so the window types it once the agent is ready.
    for (const [definition, text] of [[aider, 'hello'], [asks, 'x'.repeat(4001)], [asks, '   ']] as const) {
      const plain = buildCustomLaunch({ definition, config: config(), servers: {}, instructions: null, mcpFile: 'f', prompt: text });
      expect(plain.prompted).toBe(false); expect(plain.args).toEqual(['--no-auto-commits', '--yes-always']);
    }
    // A prompt that is an argument of its own and starts with - could be read as a flag; inside another argument it can't.
    expect(firstRequestFits({ ...aider, firstRequest: { args: ['{prompt}'] } }, '--yes do it')).toBe(false);
    expect(firstRequestFits({ ...aider, firstRequest: { args: ['--message={prompt}'] } }, '--yes do it')).toBe(true);
    expect(firstRequestFits({ ...aider, firstRequest: { args: ['{prompt}'] } }, 'x'.repeat(4000))).toBe(true);
  });
  it('refuses a model or conversation the definition can’t take, or one that could read as a flag', () => {
    const bare = { ...aider, models: undefined, resume: undefined };
    expect(() => buildCustomLaunch({ definition: bare, config: config({ model: 'x' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/takes no model/);
    // Models for its chat only (no arg): its terminal takes none.
    expect(() => buildCustomLaunch({ definition: { ...bare, models: { listArgs: ['models'] }, acp: { args: ['acp'] } }, config: config({ model: 'x' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/takes no model setting in its terminal/);
    expect(() => buildCustomLaunch({ definition: bare, config: config({ resumeId: 'c' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/can’t continue/);
    expect(() => buildCustomLaunch({ definition: aider, config: config({ model: '--yes' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/can’t be used/);
  });
  it('starts a Hermes terminal on the chosen ACP id with -m, from the catalog or a copy saved without models.arg', () => {
    const saved = { ...readyAgent('hermes')!.definition, models: {} }; const hermes = (change: Partial<CustomChannelConfig>) => config({ agentId: 'hermes', ...change });
    for (const definition of [readyAgent('hermes')!.definition, saved]) {
      expect(buildCustomLaunch({ definition, config: hermes({ model: 'nous:openai/gpt-5.5', permissions: 'full', resumeId: 's-1' }), servers: {}, instructions: null, mcpFile: 'f' }).args).toEqual(['chat', '--cli', '--yolo', '-m', 'nous:openai/gpt-5.5', '--resume', 's-1']);
      expect(buildCustomLaunch({ definition, config: hermes({}), servers: {}, instructions: null, mcpFile: 'f' }).args).toEqual(['chat', '--cli']);
      expect(() => buildCustomLaunch({ definition, config: hermes({ model: '-z' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/can’t be used/);
    }
    // Another agent's copy with the same shape but another id gets no model argument.
    expect(() => buildCustomLaunch({ definition: { ...saved, id: 'hermes-2' }, config: hermes({ model: 'nous:openai/gpt-5.5' }), servers: {}, instructions: null, mcpFile: 'f' })).toThrow(/takes no model/);
  });
});
