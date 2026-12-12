import { describe, expect, it } from 'vitest';
import { parseClaudeList, parseCodexList } from './tool-check';

describe('Check: reading what the CLIs say about their servers', () => {
  it('reads claude mcp list, keeping the state and reason and never the command', () => {
    const out = ['Checking MCP server health…', '', 'good: node /x/memory-server.js --token=s3cret - ✔ Connected', 'bad: /usr/bin/false  - ✘ Failed to connect — CONNECTION_CLOSED: Connection closed',
      'web: https://example.com/mcp (HTTP) - ✘ Failed to connect — HTTP 405: Error POSTing to endpoint: <!doctype html><html><body><h1>Example Domain</h1></body></html>',
      'team: npx -y srv - ⏸ Pending approval', 'linear: https://mcp.linear.app/mcp (HTTP) - ! Needs authentication', 'my-a - b: run - x - ✔ Connected'].join('\n');
    const read = parseClaudeList(out);
    expect(read.good).toEqual({ state: 'ok', text: 'Connected' }); expect(JSON.stringify(read)).not.toContain('s3cret');
    expect(read.bad).toEqual({ state: 'failed', text: 'Failed to connect: CONNECTION_CLOSED: Connection closed' });
    expect(read.web.state).toBe('failed'); expect(read.web.text).not.toContain('<'); expect(read.web.text.length).toBeLessThanOrEqual(160);
    expect(read.team.state).toBe('pending'); expect(read.linear.state).toBe('signin'); expect(read['my-a - b'].state).toBe('ok');
  });
  it('reads codex mcp list --json: configured, off, or needing a sign-in', () => {
    const read = parseCodexList(JSON.stringify([{ name: 'a', enabled: true, auth_status: 'unsupported' }, { name: 'b', enabled: true, auth_status: 'not_logged_in' }, { name: 'c', enabled: false, auth_status: 'unsupported' }, { nope: 1 }]));
    expect(read).toEqual({ a: { state: 'configured', text: expect.any(String) }, b: { state: 'signin', text: expect.stringContaining('codex mcp login') }, c: { state: 'off', text: 'Off' } });
    expect(parseCodexList('not json')).toEqual({});
  });
});
