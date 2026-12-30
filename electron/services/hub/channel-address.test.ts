import { describe, expect, it } from 'vitest';
import { channelToolsAddress, codexChannelToolsArgs } from './channel-address';

const address = `http://127.0.0.1:4321/channels/0b0e7c1e-5a52-4c1c-9d0b-2f6a7a1f3c11/${'ab'.repeat(32)}`;
describe('the address the channel-tools server uses', () => {
  it('comes from the environment, else from the private file the environment names', () => {
    expect(channelToolsAddress({ CODING_HUB_CHANNEL_TOOLS_URL: address }, () => { throw new Error('not read'); })).toBe(address);
    expect(channelToolsAddress({ CODING_HUB_CHANNEL_TOOLS_FILE: '/private/run.address' }, (file) => file === '/private/run.address' ? address + '\n' : '')).toBe(address);
  });
  it('is empty with neither (agy started outside Trace), and not an address when the file is gone or empty', () => {
    expect(channelToolsAddress({})).toBe('');
    expect(channelToolsAddress({ CODING_HUB_CHANNEL_TOOLS_FILE: '/gone' }, () => { throw new Error('ENOENT'); })).toBe('unreadable');
    expect(channelToolsAddress({ CODING_HUB_CHANNEL_TOOLS_FILE: '/empty' }, () => '')).toBe('unreadable');
  });
});
describe('Codex\'s arguments for the channel-tools server', () => {
  it('name the file that holds the address, never the address itself (a command line is readable by other accounts)', () => {
    const args = codexChannelToolsArgs('C:\\Program Files\\Trace\\Trace.exe', ['C:\\app\\channel-server.js'], 'C:\\Users\\me\\.coding-hub\\channel-tools\\run.address');
    expect(args.join(' ')).not.toContain('CODING_HUB_CHANNEL_TOOLS_URL'); expect(args.join(' ')).not.toMatch(/[0-9a-f]{64}|127\.0\.0\.1/);
    expect(args).toEqual(['--config', 'mcp_servers.trace-channels.tool_timeout_sec=1900', '--config', 'mcp_servers.trace-channels.command="C:\\\\Program Files\\\\Trace\\\\Trace.exe"', '--config', 'mcp_servers.trace-channels.args=["C:\\\\app\\\\channel-server.js"]',
      '--config', 'mcp_servers.trace-channels.env={ELECTRON_RUN_AS_NODE="1",CODING_HUB_CHANNEL_TOOLS_FILE="C:\\\\Users\\\\me\\\\.coding-hub\\\\channel-tools\\\\run.address"}']);
  });
});
