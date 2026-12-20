import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AttentionServer, codexApproval, GeminiStatusReader, OscNotifications, OscSequences, atLeast, claudeAttentionSettings, cleanMessage, ownStatusLine, supportsHttpHooks, supportsSessionHook, systemCurl, withLoopbackNoProxy } from './attention';

describe('OSC 9 notifications', () => {
  it('tells Codex\'s approval requests from the end of its turn', () => {
    for (const asking of ['Approval requested: npm test', 'Approval requested by github', 'Codex wants to edit src/app.ts', 'Codex wants to edit 3 files']) expect(codexApproval(asking)).toBe(true);
    for (const ended of ['Agent turn complete', 'The tests pass now and the build is green.', 'Approval of the plan: done', 'Requested approval was given']) expect(codexApproval(ended)).toBe(false);
  });
  it('reads notifications ended by BEL or ST and ignores progress reports', () => {
    const osc = new OscNotifications();
    expect(osc.push('output \x1b]9;Approval requested: npm test\x07 more \x1b]9;4;1;50\x07 \x1b]9;Second\x1b\\')).toEqual(['Approval requested: npm test', 'Second']);
  });
  it('joins a sequence split across chunks, including inside its opening bytes', () => {
    const osc = new OscNotifications();
    expect(osc.push('text \x1b')).toEqual([]); expect(osc.push(']9;Run rm')).toEqual([]); expect(osc.push(' -rf build?\x07after')).toEqual(['Run rm -rf build?']);
    expect(osc.push('plain output with no sequence')).toEqual([]);
  });
  it('strips control characters and bounds message length', () => {
    expect(cleanMessage('a\x1b[31mb\nc' + 'x'.repeat(400)).length).toBe(200);
    expect(cleanMessage('  Approve\tedit\r\n ')).toBe('Approve edit');
  });
});

describe('Claude attention endpoint', () => {
  const servers: AttentionServer[] = [];
  afterEach(() => { for (const server of servers.splice(0)) server.close(); });
  async function setup() {
    const seen: [string, string][] = [];
    const server = new AttentionServer((runId, message) => seen.push([runId, message])); servers.push(server); await server.start();
    return { server, seen };
  }
  const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

  it('keeps handling server errors after it started, so a second one is not thrown in the main process', async () => {
    const { server } = await setup(); const http = (server as unknown as { server: import('node:http').Server }).server;
    expect(() => { http.emit('error', new Error('first')); http.emit('error', new Error('second')); }).not.toThrow();
  });
  it('reports permission prompts for a registered run and ignores idle notices', async () => {
    const { server, seen } = await setup(); const runId = randomUUID(); const url = server.register(runId)!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/hook\/[0-9a-f-]{36}\/[0-9a-f]{64}$/);
    expect((await post(url, { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })).status).toBe(200);
    expect((await post(url, { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' })).status).toBe(200);
    expect(seen).toEqual([[runId, 'Claude needs your permission to use Bash']]);
  });
  it('says which kind of wait each notification is: a permission, a plan, or a question', async () => {
    const kinds: [string, string][] = [];
    const server = new AttentionServer((_runId, message, kind) => kinds.push([kind, message])); servers.push(server); await server.start();
    const url = server.register(randomUUID())!;
    await post(url, { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    await post(url, { notification_type: 'permission_prompt', message: 'Claude Code needs your approval for the plan' });
    await post(url, { notification_type: 'elicitation_dialog', message: 'Pick one' });
    expect(kinds).toEqual([['permission', 'Claude needs your permission to use Bash'], ['plan', 'Claude Code needs your approval for the plan'], ['question', 'Pick one']]);
  });
  it('takes the context window from a terminal’s status line and answers with the model and how full the context is', async () => {
    const windows: [string, number][] = [];
    const server = new AttentionServer(() => {}, () => {}, () => {}, (runId, size) => windows.push([runId, size])); servers.push(server); await server.start();
    const runId = randomUUID(); const url = server.register(runId)!;
    const reply = await post(`${url}/status`, { model: { id: 'claude-haiku-5-5' }, context_window: { context_window_size: 1000000, used_percentage: 6 } });
    expect(reply.status).toBe(200); expect(await reply.text()).toBe('Context 6% of 1M');
    // Before the first reply Claude passes no share; the model's name loses any control character.
    expect(await (await post(`${url}/status`, { model: { display_name: 'Haiku\u001b[2J 5.5' }, context_window: { context_window_size: 200000, used_percentage: null } })).text()).toBe('Haiku[2J 5.5 | Context 200k');
    expect(await (await post(`${url}/status`, { model: { display_name: 'Opus 5.5' }, context_window: { context_window_size: 1500000, used_percentage: 56.4 } })).text()).toBe('Opus 5.5 | Context 56% of 1.5M');
    // The session's effort level, when the model has one; an unexpected value is left out.
    expect(await (await post(`${url}/status`, { model: { display_name: 'Opus 5.5' }, effort: { level: 'xhigh' }, context_window: { context_window_size: 1000000, used_percentage: 63 } })).text()).toBe('Opus 5.5 | Extra High | Context 63% of 1M');
    expect(await (await post(`${url}/status`, { model: { display_name: 'Opus 5.5' }, effort: { level: 'High\u001b[2J' }, context_window: { context_window_size: 1000000, used_percentage: 63 } })).text()).toBe('Opus 5.5 | Context 63% of 1M');
    await post(`${url}/status`, { context_window: { context_window_size: 'big' } }); expect(await (await post(`${url}/status`, 'not json')).text()).toBe('');
    expect(windows).toEqual([[runId, 1000000], [runId, 200000], [runId, 1500000], [runId, 1000000], [runId, 1000000]]);
    const settings = JSON.parse(claudeAttentionSettings(url, 'C:\\Windows\\System32\\curl.exe', true));
    expect(settings.statusLine).toEqual({ type: 'command', command: `"C:/Windows/System32/curl.exe" -s -m 2 -X POST --data-binary @- ${url}/status` });
    expect(JSON.parse(claudeAttentionSettings(url, 'C:\\Windows\\System32\\curl.exe')).statusLine).toBeUndefined();
  });
  it('leaves the person’s own status line alone, and stays out when a settings file cannot be read', () => {
    const files: Record<string, string> = {}; const read = (file: string) => { if (file in files) return files[file]; throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
    expect(ownStatusLine('/home/.claude', '/p', read)).toBe(false);
    files[path.join('/p', '.claude', 'settings.local.json')] = '{"statusLine":{"type":"command","command":"x"}}';
    expect(ownStatusLine('/home/.claude', '/p', read)).toBe(true);
    expect(ownStatusLine('/home/.claude', '/q', (file) => { if (file.endsWith(path.join('.claude', 'settings.json')) && file.startsWith(path.join('/home'))) return '{ broken'; return read(file); })).toBe(true);
  });
  it('rejects unknown runs, wrong tokens, other methods and oversized bodies', async () => {
    const { server, seen } = await setup(); const runId = randomUUID(); const url = server.register(runId)!;
    expect((await post(url.replace(/[0-9a-f]{64}$/, '0'.repeat(64)), { notification_type: 'permission_prompt' })).status).toBe(404);
    expect((await post(url.replace(runId, randomUUID()), { notification_type: 'permission_prompt' })).status).toBe(404);
    expect((await fetch(url)).status).toBe(404);
    expect((await post(url, JSON.stringify({ notification_type: 'permission_prompt', message: 'x'.repeat(70 * 1024) }))).status).toBe(200);
    server.unregister(runId); expect((await post(url, { notification_type: 'permission_prompt' })).status).toBe(404);
    expect(seen).toEqual([]);
  });
  it('builds Claude settings with an HTTP Notification hook', () => {
    const resolved = [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hook/x/y/resolved', timeout: 5 }] }];
    expect(JSON.parse(claudeAttentionSettings('http://127.0.0.1:1/hook/x/y'))).toEqual({ hooks: { Notification: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hook/x/y', timeout: 5 }] }], PostToolUse: resolved, Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hook/x/y/finished', timeout: 5 }] }] } });
  });
  it('reports the conversation SessionStart names, only for a valid token and a well-formed id, with an empty reply', async () => {
    const sessions: [string, string][] = []; const resolved: string[] = [];
    const server = new AttentionServer(() => {}, (runId) => resolved.push(runId), (runId, id) => sessions.push([runId, id])); servers.push(server); await server.start();
    const runId = randomUUID(); const url = server.register(runId)!; const id = randomUUID();
    // The payload Claude Code 2.1.319 sent (other fields vary by source and are not relied on).
    const reply = await post(url + '/session', { session_id: id.toUpperCase(), transcript_path: 'C:\\Users\\me\\.claude\\projects\\-p\\' + id + '.jsonl', cwd: 'C:\\p', hook_event_name: 'SessionStart', source: 'clear' });
    expect(reply.status).toBe(204); expect(await reply.text()).toBe('');
    expect((await post(url.replace(/[0-9a-f]{64}$/, '0'.repeat(64)) + '/session', { session_id: randomUUID() })).status).toBe(404);
    for (const body of [{ session_id: '../../etc/passwd' }, { session_id: 42 }, { source: 'startup' }, 'not json', JSON.stringify({ session_id: randomUUID(), padding: 'x'.repeat(70 * 1024) })]) expect((await post(url + '/session', body)).status).toBe(204);
    expect(sessions).toEqual([[runId, id]]); expect(resolved).toEqual([]);
  });
  it('adds a SessionStart command hook in exec form only when a curl is given', () => {
    const url = 'http://127.0.0.1:1/hook/x/y';
    expect(JSON.parse(claudeAttentionSettings(url)).hooks.SessionStart).toBeUndefined();
    expect(JSON.parse(claudeAttentionSettings(url, 'C:\\Windows\\System32\\curl.exe')).hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'C:\\Windows\\System32\\curl.exe', args: ['-s', '-m', '4', '-X', 'POST', '-H', 'Content-Type: application/json', '--data-binary', '@-', `${url}/session`], timeout: 5 }] }]);
  });
  it('uses the system curl by absolute path, or none', () => {
    expect(systemCurl('win32', { SystemRoot: 'D:\\Win' }, (file) => file === 'D:\\Win\\System32\\curl.exe')).toBe('D:\\Win\\System32\\curl.exe');
    expect(systemCurl('darwin', {}, (file) => file === '/usr/bin/curl')).toBe('/usr/bin/curl');
    expect(systemCurl('linux', {}, () => false)).toBeNull();
  });
  it('reports the end of a turn as finished', async () => {
    const resolved: [string, boolean][] = []; const server = new AttentionServer(() => {}, (runId, finished) => resolved.push([runId, finished])); servers.push(server); await server.start();
    const runId = randomUUID(); const url = server.register(runId)!;
    await post(url + '/finished', '{}'); await post(url + '/resolved', '{}'); expect(resolved).toEqual([[runId, true], [runId, false]]);
  });
  it('reports a finished tool or turn as resolved without reading its body, only for a valid token', async () => {
    const resolved: string[] = []; const seen: [string, string][] = [];
    const server = new AttentionServer((runId, message) => seen.push([runId, message]), (runId) => resolved.push(runId)); servers.push(server); await server.start();
    const runId = randomUUID(); const url = server.register(runId)!;
    expect((await post(url + '/resolved', JSON.stringify({ hook_event_name: 'PostToolUse', tool_response: 'x'.repeat(200 * 1024) }))).status).toBe(200);
    expect((await post(url.replace(/[0-9a-f]{64}$/, '0'.repeat(64)) + '/resolved', {})).status).toBe(404);
    expect(resolved).toEqual([runId]); expect(seen).toEqual([]);
  });
});

describe('launch helpers', () => {
  it('enables Claude HTTP hooks only from 2.1.63', () => {
    expect(supportsHttpHooks('2.1.310 (Claude Code)')).toBe(true); expect(supportsHttpHooks('2.1.63')).toBe(true); expect(supportsHttpHooks('3.0.0')).toBe(true);
    expect(supportsHttpHooks('2.1.62')).toBe(false); expect(supportsHttpHooks('2.0.99')).toBe(false); expect(supportsHttpHooks(null)).toBe(false);
  });
  it('adds the SessionStart hook only from the Claude Code version it was checked on', () => {
    expect(supportsSessionHook('2.1.319 (Claude Code)')).toBe(true); expect(supportsSessionHook('2.2.0')).toBe(true); expect(supportsSessionHook('3.0.0')).toBe(true);
    expect(supportsSessionHook('2.1.318')).toBe(false); expect(supportsSessionHook('1.9.999')).toBe(false); expect(supportsSessionHook(null)).toBe(false);
  });
  it('adds loopback to NO_PROXY without dropping existing entries', () => {
    expect(withLoopbackNoProxy({ NO_PROXY: 'corp.example, localhost' })).toEqual({ NO_PROXY: 'corp.example,localhost,127.0.0.1', no_proxy: 'corp.example,localhost,127.0.0.1' });
    expect(withLoopbackNoProxy({}).NO_PROXY).toBe('127.0.0.1,localhost');
  });
});

describe('Gemini CLI status (OSC 7501)', () => {
  // As agy 1.5.12 sent them, through a real terminal.
  const status = (body: string) => `\x1b]7501;${body}\x07`;
  const ask = (text: string) => `state=blocked:kind=permission:app=antigravity:msg=${Buffer.from(text).toString('base64')}`;
  it('reads working, idle, done and failed, and a blocked one with its question', () => {
    const reader = new GeminiStatusReader();
    expect(reader.push(`a${status(ask('Trust this folder?'))}b${status('state=idle:app=antigravity')}`)).toEqual([{ state: 'blocked', message: 'Trust this folder?', kind: 'permission' }, { state: 'idle' }]);
    expect(reader.push(status('state=working:app=antigravity') + status('state=done') + status('state=failed') + status('state=sleeping'))).toEqual([{ state: 'working' }, { state: 'done' }, { state: 'failed' }]);
  });
  it('joins a status split across chunks, also inside its opening bytes, and ends at ST too', () => {
    const reader = new GeminiStatusReader(); const whole = status(ask('Approve Bash: git rm --cached hello.txt'));
    // The first chunk ends inside the opening (ESC ] 7 5); the rest of it starts the next.
    expect(reader.push('x\x1b]75')).toEqual([]); expect(reader.push(whole.slice(4, 20))).toEqual([]);
    expect(reader.push(whole.slice(20))).toEqual([{ state: 'blocked', message: 'Approve Bash: git rm --cached hello.txt', kind: 'permission' }]);
    expect(new GeminiStatusReader().push('\x1b]7501;state=idle\x1b\x5c')).toEqual([{ state: 'idle' }]);
  });
  it('says what it waits for when the question is missing or unreadable, and cleans what it shows', () => {
    const reader = new GeminiStatusReader();
    expect(reader.push(status('state=blocked:kind=question'))).toEqual([{ state: 'blocked', message: 'Gemini has a question for you.', kind: 'question' }]);
    expect(reader.push(status('state=blocked:kind=permission:msg='))).toEqual([{ state: 'blocked', message: 'Gemini is waiting for your approval.', kind: 'permission' }]);
    expect(reader.push(status(ask('Run\x1b[31m rm\nnow')))).toEqual([{ state: 'blocked', message: 'Run [31m rm now', kind: 'permission' }]);
  });
  it('keeps a long question split across chunks (a long command to approve)', () => {
    const reader = new GeminiStatusReader(); const command = 'Approve Bash: ' + 'x'.repeat(4000); const whole = status(ask(command));
    expect(reader.push(whole.slice(0, 3000))).toEqual([]); expect(reader.push(whole.slice(3000))).toEqual([{ state: 'blocked', message: command.slice(0, 200), kind: 'permission' }]);
  });
  it('leaves other codes alone, and OSC 9 notifications still read as before', () => {
    expect(new OscSequences('7501').push('\x1b]9;hello\x07\x1b]75010;x\x07')).toEqual([]);
    expect(new OscNotifications().push('\x1b]7501;state=idle\x07\x1b]9;Approve?\x07')).toEqual(['Approve?']);
  });
  it('compares versions by their numbers', () => {
    expect(atLeast('agy 1.4.0', 1, 4, 0)).toBe(true); expect(atLeast('1.3.99', 1, 4, 0)).toBe(false); expect(atLeast('1.10.0', 1, 4, 0)).toBe(true); expect(atLeast(null, 1, 0, 0)).toBe(false);
  });
});
