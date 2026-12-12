import { describe, expect, it } from 'vitest';
import type { ConfigInventory } from '../../shared/hub';
import { splitCommand, suggestName, toolRows } from './ToolsPanel';

const server = (id: string, name: string, engine: 'claude' | 'codex', scope: 'user' | 'project' = 'user', enabled = true) => ({ id, name, engine, enabled, transport: { type: 'stdio' as const, command: 'npx', args: ['-y', `@x/${name}`], envVariableNames: [] }, source: { path: scope === 'user' ? '~/.claude.json' : '.mcp.json', scope, format: 'json' as const } });
const extension = (id: string, name: string, kind: 'skill' | 'plugin', parent?: string) => ({ id, engine: 'claude' as const, scope: 'user' as const, kind, name, path: `/s/${name}`, preview: '', enabled: true, ...(parent ? { parent } : {}) });

describe('the Tools grid', () => {
  it('puts each agent’s copy of a server in one row, and a second copy for the same agent in a row of its own', () => {
    const inventory = { servers: [server('a', 'playwright', 'claude'), server('b', 'playwright', 'codex', 'user', false), server('c', 'playwright', 'claude', 'project')], extensions: [], warnings: [] } as unknown as ConfigInventory;
    const rows = toolRows(inventory);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: 'mcp', name: 'playwright', meta: 'npx -y @x/playwright' }); expect(rows[0].cells.claude?.id).toBe('a'); expect(rows[0].cells.codex).toMatchObject({ id: 'b', enabled: false, origin: 'codex-computer' });
    expect(rows[1].cells.claude).toMatchObject({ id: 'c', origin: 'claude-project' });
  });
  it('lists a plugin as one row with its skills under it', () => {
    const inventory = { servers: [], extensions: [extension('p', 'figma', 'plugin'), extension('s1', 'design', 'skill', 'p'), extension('s2', 'code', 'skill', 'p'), extension('k', 'impeccable', 'skill')], warnings: [] } as unknown as ConfigInventory;
    const rows = toolRows(inventory);
    expect(rows.map((r) => r.name)).toEqual(['figma', 'impeccable']); expect(rows[0].meta).toBe('2 skills'); expect(rows[0].children.map((c) => c.name)).toEqual(['design', 'code']);
  });
});

describe('Add', () => {
  it('splits a pasted command as a shell would for words and quotes', () => {
    expect(splitCommand('npx -y @playwright/mcp')).toEqual(['npx', '-y', '@playwright/mcp']);
    expect(splitCommand(`node "C:\\My Tools\\srv.js" --name 'a b' ""`)).toEqual(['node', 'C:\\My Tools\\srv.js', '--name', 'a b', '']);
  });
  it('suggests a name from the package or the address', () => {
    expect(suggestName('npx -y @playwright/mcp')).toBe('playwright');
    expect(suggestName('npx -y @upstash/context7-mcp')).toBe('context7');
    expect(suggestName('npx -y mcp-server-sqlite --db x.db')).toBe('sqlite');
    expect(suggestName('/usr/local/bin/my-tool --stdio')).toBe('my-tool');
    expect(suggestName('https://api.githubcopilot.com/mcp/')).toBe('githubcopilot');
    expect(suggestName('')).toBe('');
  });
});

describe('Add: what can be pasted', () => {
  it('reads a command, an address, a claude mcp add line and JSON, keeping names and never values', async () => {
    const { readPasted } = await import('./ToolsPanel');
    expect(readPasted('npx -y @playwright/mcp')).toEqual({ command: 'npx', args: ['-y', '@playwright/mcp'], envNames: [], dropped: 0 });
    expect(readPasted('https://mcp.sentry.dev/mcp')).toMatchObject({ url: 'https://mcp.sentry.dev/mcp', command: '' });
    expect(readPasted('claude mcp add -s user -e API_KEY=s3cret context7 -- npx -y @upstash/context7-mcp')).toEqual({ command: 'npx', args: ['-y', '@upstash/context7-mcp'], name: 'context7', envNames: ['API_KEY'], dropped: 1 });
    expect(readPasted('claude mcp add --transport http sentry https://mcp.sentry.dev/mcp')).toMatchObject({ url: 'https://mcp.sentry.dev/mcp', name: 'sentry' });
    const json = readPasted('{"mcpServers":{"github":{"command":"docker","args":["run","-i","ghcr.io/github/github-mcp-server"],"env":{"GITHUB_TOKEN":"ghp_secret"}}}}');
    expect(json).toEqual({ command: 'docker', args: ['run', '-i', 'ghcr.io/github/github-mcp-server'], name: 'github', envNames: ['GITHUB_TOKEN'], dropped: 1 }); expect(JSON.stringify(json)).not.toContain('ghp_secret');
    expect(readPasted('{"serverUrl":"https://example.com/mcp","headers":{"Authorization":"Bearer x"}}')).toEqual({ command: '', args: [], url: 'https://example.com/mcp', envNames: [], dropped: 1 });
    expect(readPasted('{"a":{"command":"x"},"b":{"command":"y"}}')).toEqual({ error: 'Paste one server at a time.' });
    expect(readPasted('{oops')).toMatchObject({ error: expect.stringContaining('could not be read') });
  });
});
