import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { withBotApps, withBotPrompt } from './launch';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const keep = (text: string) => `theirs\n\n${text}`;

describe('a bot chat’s launch', () => {
  it('puts the bot’s prompt in front of Claude Code’s one appended system prompt, or adds one before --mcp-config', () => {
    expect(withBotPrompt('claude', ['--session-id', 'x', '--append-system-prompt', 'memory notes', '--mcp-config', 'a.json'], 'You are Ops.', keep)).toEqual(['--session-id', 'x', '--append-system-prompt', 'You are Ops.\n\nmemory notes', '--mcp-config', 'a.json']);
    expect(withBotPrompt('claude', ['--session-id', 'x', '--mcp-config', 'a.json', 'b.json'], 'You are Ops.', keep)).toEqual(['--session-id', 'x', '--append-system-prompt', 'You are Ops.', '--mcp-config', 'a.json', 'b.json']);
    expect(withBotPrompt('claude', ['--model', 'm'], 'You are Ops.', keep)).toEqual(['--model', 'm', '--append-system-prompt', 'You are Ops.']);
  });

  it('joins Codex’s developer_instructions, or adds them keeping the person’s own', () => {
    const memory = ['--config', `developer_instructions=${JSON.stringify('theirs\n\nmemory "notes"')}`, '--config', 'x=1'];
    const joined = withBotPrompt('codex', memory, 'You are Ops.', keep);
    expect(JSON.parse(joined[1].slice('developer_instructions='.length))).toBe('You are Ops.\n\ntheirs\n\nmemory "notes"'); expect(joined.slice(2)).toEqual(['--config', 'x=1']);
    expect(withBotPrompt('codex', ['--no-daemon'], 'You are Ops.', keep)).toEqual(['--no-daemon', '--config', `developer_instructions=${JSON.stringify('theirs\n\nYou are Ops.')}`]);
  });

  it('adds a Claude Code bot’s apps as one more file in the --mcp-config list', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-apps-')); roots.push(folder);
    expect(withBotApps(['--x'], [], folder)).toEqual(['--x']);
    const args = withBotApps(['--mcp-config', 'memory.json'], [{ name: 'Linear', url: 'https://mcp.linear.app/mcp' }, { name: 'coding-hub-memory', url: 'https://example.com/mcp' }, { name: 'Linear', url: 'https://other.example/mcp' }], folder);
    expect(args).toEqual(['--mcp-config', 'memory.json', path.join(folder, 'apps.mcp.json')]);
    expect(JSON.parse(fs.readFileSync(args[2], 'utf8'))).toEqual({ mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app/mcp' }, 'bot-coding-hub-memory': { type: 'http', url: 'https://example.com/mcp' }, 'linear-2': { type: 'http', url: 'https://other.example/mcp' } } });
    expect(withBotApps(['--x'], [{ name: 'A', url: 'https://a.example/mcp' }], folder)).toEqual(['--x', '--mcp-config', path.join(folder, 'apps.mcp.json')]);
  });
});
