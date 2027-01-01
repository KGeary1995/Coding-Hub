import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { readyAgent } from '../../../shared/agent-catalog';
import { agentLook } from '../../../shared/agent-look';
import { STRATA_URL } from '../../../shared/strata';
import { AcpStream, type AcpAgent } from '../chat/acp-stream';
import { spawnChatProcess, type ChatProcess } from '../chat/chat-process';
import { GATE, KINDS, LEFT_OUT, READS, prepareStrata, replyRoom, strataAddress, strataConfig, strataModel, strataNode, type StrataModel } from './strata';

const folders: string[] = []; const servers: http.Server[] = [];
const folder = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-')); folders.push(made); return made; };
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }))); for (const made of folders.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
const serve = async (status: number, body: unknown) => { const server = http.createServer((_request, response) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(typeof body === 'string' ? body : JSON.stringify(body)); }); servers.push(server); await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)); return new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}`); };
const MODEL: StrataModel = { id: 'qwen4-35b-a3b', context: 32_768, images: false }; const URL_ = new URL(STRATA_URL);
const found = { file: 'node', prefixArgs: ['x'], extraEnv: {}, displayPath: 'x' };

describe('Strata as an agent (docs/strata.md)', () => {
  it('is ready-made as a chat only, with no model or level arguments of its own', () => {
    const { definition } = readyAgent('strata')!; expect(agentLook(definition)).toMatchObject({ chat: true, chatOnly: true }); expect(definition.permissions).toBeUndefined(); expect(definition.env).toEqual({ STRATA_URL });
  });
  it('takes only an address on this computer', () => {
    expect(strataAddress(undefined).origin).toBe(STRATA_URL); expect(strataAddress({ STRATA_URL: 'http://localhost:9000/' }).port).toBe('9000');
    for (const value of ['http://192.168.1.5:8080', 'https://127.0.0.1:8080', 'http://127.0.0.1.example.com', 'http://a:b@127.0.0.1:8080', 'strata']) expect(() => strataAddress({ STRATA_URL: value }), value).toThrow(/on this computer/);
  });
  it('reads the loaded model from Strata’s own list', async () => {
    const entry = { id: 'qwen4-35b-a3b', owned_by: 'strata', status: { value: 'loaded' }, context_length: 65_536 };
    expect(await strataModel(await serve(200, { data: [entry] }))).toEqual({ id: 'qwen4-35b-a3b', context: 65_536, images: false });
    expect((await strataModel(await serve(200, { data: [{ ...entry, context_length: undefined, architecture: { input_modalities: ['text', 'image'] } }] })))).toEqual({ id: 'qwen4-35b-a3b', context: 32_768, images: true });
  });
  it('says what to do when Strata is off, asks for a key, has nothing loaded, or is another program', async () => {
    const url = await serve(200, {}); const server = servers.pop()!; await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    await expect(strataModel(url)).rejects.toMatchObject({ code: 'STRATA_OFF', message: expect.stringContaining('load a model') });
    await expect(strataModel(await serve(401, {}))).rejects.toMatchObject({ code: 'STRATA_KEY' });
    for (const body of [{ data: [] }, { data: [{ id: 'llama', owned_by: 'someone' }] }, { data: [{ id: 'q', owned_by: 'strata', status: { value: 'unloaded' } }] }, 'not json']) await expect(strataModel(await serve(200, body))).rejects.toMatchObject({ code: 'STRATA_OTHER' });
  });
  it('gives the agent one route, to this computer, and leaves out everything that works online', () => {
    const rows = JSON.parse(strataConfig(MODEL, URL_, { plugin: '/p/gate.mjs', file: '/p/gate', word: 'w' })) as { id?: string; disabled?: boolean; config?: Record<string, unknown> }[];
    const row = (id: string) => rows.find((item) => item.id === id);
    expect(Object.values((row('llm-pi-ai')!.config as { providers: Record<string, { baseURL: string }> }).providers).map((provider) => provider.baseURL)).toEqual([`${STRATA_URL}/v1`]);
    for (const id of ['acp', 'agent-default-model']) expect(row(id)!.config).toEqual({ provider: 'strata-local', model: MODEL.id });
    for (const id of LEFT_OUT) expect(row(id), id).toEqual({ id, disabled: true });
    for (const id of ['llm-deepseek', 'tool-web', 'web-search-deepseek', 'session-telemetry-otel']) expect(LEFT_OUT).toContain(id);
    expect(row('permission')!.config).toMatchObject({ presets: { trace: { sandbox: 'workspace-write', approval: 'ask' } }, defaultPreset: 'trace' });
    // Room kept for the reply and for making room fits the window, small or large.
    for (const context of [8192, 32_768, 131_072, 524_288]) { const reply = replyRoom(context); expect(reply + Math.floor((context - reply) / 8)).toBeLessThan(context / 2); }
  });
  it('writes a start’s files privately, clears old ones, and sends nothing about the person online', () => {
    const root = folder(); const runs = path.join(root, 'strata', 'runs'); fs.mkdirSync(runs, { recursive: true }); const old = path.join(runs, 'old.yml'); fs.writeFileSync(old, ''); fs.utimesSync(old, 1, 1);
    const launch = prepareStrata({ root, runId: 'r1', entry: path.join(root, 'app', 'harness', 'lib', 'bin.js'), executable: found, model: MODEL, url: URL_ });
    expect(fs.existsSync(old)).toBe(false); expect(launch.args.slice(1, 4)).toEqual(['--profile', 'acp', '--patch']); expect(launch.env).toMatchObject({ DSH_HOME: path.join(root, 'strata'), DSH_TELEMETRY_DISABLED: '1' });
    if (process.platform !== 'win32') for (const name of fs.readdirSync(runs)) expect(fs.statSync(path.join(runs, name)).mode & 0o077).toBe(0);
    const { word, file } = (JSON.parse(fs.readFileSync(launch.args[4], 'utf8')) as { insert?: { config: { word: string; file: string } }[] }[]).find((row) => row.insert)!.insert![0].config;
    expect(launch.agent.strict!.ready()).toBe(false); fs.writeFileSync(file, 'another start'); expect(launch.agent.strict!.ready()).toBe(false); fs.writeFileSync(file, word); expect(launch.agent.strict!.ready()).toBe(true);
  });
  it('runs the agent with Strata’s own Node when it is there', () => {
    const root = folder(); const entry = path.join(root, 'harness', 'lib', 'bin.js'); expect(strataNode(entry, found)).toBe(found);
    for (const [platform, name] of [['darwin', 'node'], ['win32', 'node.exe']] as const) { const node = path.join(root, 'node', name); fs.mkdirSync(path.dirname(node), { recursive: true }); fs.writeFileSync(node, ''); expect(strataNode(entry, found, platform)).toMatchObject({ file: node, prefixArgs: [entry] }); }
  });
  it('the gate asks before everything but reading, and keeps a refusal from elsewhere', async () => {
    const root = folder(); const plugin = path.join(root, 'gate.mjs'); const file = path.join(root, 'gate'); fs.writeFileSync(plugin, GATE);
    type Hook = (exec: { name: string }, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>; let hook: Hook | undefined;
    const gate = await import(/* @vite-ignore */ plugin) as { apply(ctx: unknown, config: unknown): void }; gate.apply({ on: (_name: string, handler: Hook) => { hook = handler; } }, { file, word: 'w' });
    expect(fs.readFileSync(file, 'utf8')).toBe('w'); const ask = async (name: string, kind = 'allow') => (await hook!({ name }, async () => ({ kind }))).kind;
    for (const name of READS) expect(await ask(name), name).toBe('allow');
    for (const name of ['write', 'edit', 'bash', 'pwsh', 'run_code', 'a_new_tool', 'mcp__x__y']) expect(await ask(name), name).toBe('ask');
    expect(await ask('write', 'deny')).toBe('deny');
  });
});

/** A `strict` agent's messages, played by hand. */
function strict(permissions: 'ask' | 'edits' | 'full', ready = true, gate = true) {
  const events: ChatEvent[] = []; const written: Record<string, unknown>[] = [];
  const agent: AcpAgent = { name: 'Strata', prefix: 'acp', modes: {}, allowEdits: true, kinds: KINDS, model: 'qwen4-35b-a3b', ...(gate ? { strict: { reads: READS, ready: () => ready } } : {}) };
  const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p', permissions }, agent);
  const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); const update = (body: Record<string, unknown>) => push({ method: 'session/update', params: { sessionId: 's', update: body } });
  stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } }); push({ id: 2, result: { sessionId: 's', configOptions: [{ id: 'model', currentValue: '["strata-local","qwen4-35b-a3b"]', options: [] }] } }); stream.send('go', []);
  const tool = (id: string, title: string, rawInput: Record<string, unknown>, status = 'in_progress') => update({ sessionUpdate: 'tool_call', toolCallId: id, title, kind: 'other', status, rawInput });
  const asks = (id: string, request: number, more: Record<string, unknown> = {}) => { push({ id: request, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: id, ...more }, options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }] } }); return written.find((line) => line.id === request)?.result; };
  /** The turn ends, by a Stop or by itself; `next`: and another begins. */
  const over = (stopped = true) => { if (stopped) stream.interrupt(); push({ id: written.filter((line) => line.method === 'session/prompt').at(-1)!.id as number, result: { stopReason: stopped ? 'cancelled' : 'end_turn' } }); };
  return { events, written, tool, asks, over, next: (stopped = true) => { over(stopped); stream.send('go on', []); }, stopped: () => events.some((event) => event.type === 'notice' && event.text.includes('without asking')) || events.some((event) => event.type === 'done' && (event.error ?? '').includes('without asking')), done: (id: string, status = 'completed') => update({ sessionUpdate: 'tool_call_update', toolCallId: id, status }), notices: () => events.flatMap((event) => event.type === 'notice' ? [event.text] : []) };
}
const chose = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } });
describe('Strata’s requests in a chat', () => {
  it('at Ask refuses a file change, naming the file, and asks the person before a command', () => {
    const chat = strict('ask'); chat.tool('t1', 'write', { file_path: '/p/a.txt', content: 'x' }); expect(chat.asks('t1', 50)).toEqual(chose('reject-once')); expect(chat.notices().join()).toContain('/p/a.txt');
    chat.tool('t2', 'bash', { command: 'ls' }); expect(chat.asks('t2', 51)).toBeUndefined(); expect(chat.events.find((event) => event.type === 'permission')).toMatchObject({ toolName: 'Shell', input: { command: 'ls' }, toolUseId: 't2' });
    // Its request holds only the tool's ID: the folder is the one the tool began with.
    const asked = () => chat.events.filter((event) => event.type === 'permission').at(-1); expect(asked()).not.toHaveProperty('beyond'); chat.tool('t3', 'bash', { command: 'gh pr view 12', workdir: '/elsewhere' }); chat.asks('t3', 52); expect(asked()).toMatchObject({ toolUseId: 't3', beyond: true });
    // What only the request holds counts as well, though its card shows what was announced.
    for (const [n, rawInput] of [{ command: 'gh pr view 12', workdir: '/elsewhere' }, { command: 'git push' }].entries()) { chat.tool(`t${4 + n}`, 'bash', { command: 'gh pr view 12' }); chat.asks(`t${4 + n}`, 53 + n, { rawInput }); expect(asked()).toMatchObject({ toolUseId: `t${4 + n}`, beyond: true }); }
  });
  it('at Allow edits lets a file change through and still asks before a command; at Full access neither asks', () => {
    const edits = strict('edits'); edits.tool('t1', 'edit', { file_path: '/p/a.txt' }); expect(edits.asks('t1', 50)).toEqual(chose('allow-once')); edits.tool('t2', 'bash', { command: 'ls' }); expect(edits.asks('t2', 51)).toBeUndefined();
    const full = strict('full'); full.tool('t1', 'bash', { command: 'ls' }); expect(full.asks('t1', 50)).toEqual(chose('allow-once')); full.done('t1'); expect(full.notices()).toEqual([]);
  });
  it('names the model as Strata does, not by the agent’s own id for it', () => {
    expect(strict('edits').events.find((event) => event.type === 'ready')).toMatchObject({ model: 'qwen4-35b-a3b' });
  });
  it('sends no message to an agent whose gate does not run', () => {
    const chat = strict('edits', false); expect(chat.written.some((line) => line.method === 'session/prompt')).toBe(false); expect(chat.events.find((event) => event.type === 'done')).toMatchObject({ isError: true, error: expect.stringContaining('asks before each change') });
  });
  it('stops the chat when a tool ran without asking, and not for one that only reads', () => {
    const chat = strict('edits'); chat.tool('t1', 'read', { file_path: '/p/a' }); chat.done('t1'); expect(chat.notices()).toEqual([]);
    chat.tool('t2', 'write', { file_path: '/p/a' }); chat.done('t2'); expect(chat.written.at(-1)).toMatchObject({ method: 'session/cancel' }); expect(chat.notices().join()).toContain('ran write without asking');
  });
  type Chat = ReturnType<typeof strict>; const write = (chat: Chat) => chat.tool('t1', 'write', { file_path: '/p/a' });
  it.each<[string, (chat: Chat) => void]>([
    ['a turn that was stopped', (chat) => { write(chat); chat.asks('t1', 50); chat.next(); }],
    ['a turn that ended by itself', (chat) => { write(chat); chat.asks('t1', 50); chat.next(false); }],
    ['a call that ended, in the same turn', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1'); }],
    ['a call that failed, in the same turn', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1', 'failed'); }],
    ['a call that ended, in a later turn', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1'); chat.next(false); }],
    ['a call asked for only after its turn', (chat) => { write(chat); chat.over(); chat.asks('t1', 50); chat.next(); }],
  ])('stops the chat when a tool ran without asking under the ID of one that asked: %s', (_what, before) => {
    for (const level of ['edits', 'full'] as const) { const chat = strict(level); before(chat); expect(chat.stopped(), 'so far').toBe(false); write(chat); chat.done('t1'); expect(chat.stopped(), level).toBe(true); expect(chat.written.some((line) => line.method === 'session/cancel')).toBe(true); }
  });
  it.each<[string, (chat: Chat) => void]>([
    ['asked, then announced', (chat) => { chat.asks('t1', 50); write(chat); chat.done('t1'); }],
    ['announced twice, asked between', (chat) => { write(chat); chat.asks('t1', 50); write(chat); chat.done('t1'); }],
    ['said to end twice', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1'); chat.done('t1'); }],
    ['said to end again in the next turn', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1'); chat.next(false); chat.done('t1'); }],
    ['ends in the turn after the one it asked in', (chat) => { write(chat); chat.asks('t1', 50); chat.next(); chat.done('t1'); }],
    ['asked after its turn, ends in the next', (chat) => { write(chat); chat.over(); chat.asks('t1', 50); chat.next(); chat.done('t1'); }],
    ['asked in the next turn, ends there', (chat) => { write(chat); chat.next(); chat.asks('t1', 50); chat.done('t1'); }],
    ['its ID used again, asking each time', (chat) => { for (let n = 0; n < 3; n++) { write(chat); chat.asks('t1', 50 + n); chat.done('t1'); } chat.next(false); write(chat); chat.asks('t1', 60); chat.done('t1'); }],
    ['its ID used again, asked before announced each time', (chat) => { for (let n = 0; n < 3; n++) { chat.asks('t1', 50 + n); write(chat); chat.done('t1'); } chat.next(); chat.asks('t1', 60); write(chat); chat.done('t1'); }],
    ['its ID used again by a tool that only reads', (chat) => { write(chat); chat.asks('t1', 50); chat.done('t1'); chat.tool('t1', 'read', { file_path: '/p/a' }); chat.done('t1'); }],
  ])('goes on with a tool that asked: %s', (_what, run) => {
    for (const level of ['edits', 'full'] as const) { const chat = strict(level); run(chat); expect(chat.stopped(), level).toBe(false); chat.tool('t9', 'write', { file_path: '/p/b' }); chat.done('t9'); expect(chat.stopped(), 'it still looks').toBe(true); }
  });
  // ACP lets an agent announce a tool that has already ended in one message, with no update after it.
  const ended = (chat: Chat, title = 'write') => chat.tool('t1', title, { file_path: '/p/a' }, 'completed');
  it.each<[string, boolean, (chat: Chat) => void]>([
    ['never asked', true, (chat) => ended(chat)],
    ['asked for an earlier call with its ID, which ended', true, (chat) => { chat.asks('t1', 50); ended(chat); ended(chat); }],
    ['asked in an earlier turn', true, (chat) => { chat.asks('t1', 50); chat.next(); ended(chat); }],
    ['asked first', false, (chat) => { chat.asks('t1', 50); ended(chat); }],
    ['asked first, and said to end again', false, (chat) => { chat.asks('t1', 50); ended(chat); chat.done('t1'); }],
    ['announced, asked, then announced as ended', false, (chat) => { write(chat); chat.asks('t1', 50); ended(chat); }],
    ['only reads', false, (chat) => ended(chat, 'read')],
    ['never asked, and failed', false, (chat) => chat.tool('t1', 'write', { file_path: '/p/a' }, 'failed')],
  ])('looks at a tool announced as already completed: %s', (_what, stops, run) => {
    for (const level of ['edits', 'full'] as const) { const chat = strict(level); run(chat); expect(chat.stopped(), level).toBe(stops); expect(chat.written.some((line) => line.method === 'session/cancel'), level).toBe(stops); expect(chat.events.filter((event) => event.type === 'tool-result').length, 'its card ends').toBeGreaterThan(0); }
  });
  it('leaves an agent without the gate as it was: a tool announced as completed stops nothing and is only shown', () => {
    const chat = strict('edits', true, false); ended(chat); expect(chat.stopped()).toBe(false); expect(chat.written.some((line) => line.method === 'session/cancel')).toBe(false); expect(chat.events.filter((event) => event.type === 'assistant' || event.type === 'tool-result').map((event) => event.type)).toEqual(['assistant']);
  });
  it('accepts one limit: a request that comes a turn late counts for the next call with its ID, as it looks the same as one sent just before that call', () => {
    for (const level of ['edits', 'full'] as const) {
      const chat = strict(level); write(chat); chat.next(); chat.asks('t1', 50); write(chat); chat.done('t1'); expect(chat.stopped(), level).toBe(false);
      // For that one call only.
      write(chat); chat.done('t1'); expect(chat.stopped(), level).toBe(true);
    }
  });
});

/** Strata's real agent on Strata's scripted stand-in model, through Trace's own chat: `TRACE_STRATA_LIVE=1`, on a Mac with Strata. No model runs. */
const APP = '/Applications/Strata.app/Contents/Resources'; const live = process.env.TRACE_STRATA_LIVE === '1' && fs.existsSync(APP);
describe.skipIf(!live)('Strata’s real agent (TRACE_STRATA_LIVE=1)', () => {
  let server: ChildProcess; const url = new URL('http://127.0.0.1:18095'); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-live-')); const agents: ChatProcess[] = [];
  const call = (name: string, values: Record<string, string>) => `ok</think>\n\n<tool_call>\n<function=${name}>\n${Object.entries(values).map(([key, value]) => `<parameter=${key}>\n${value}\n</parameter>\n`).join('')}</function>\n</tool_call>`;
  beforeAll(async () => {
    const said = (text: string) => `ok</think>\n\n${text}`; const tokenizer = process.env.TRACE_STRATA_TOKENIZER;
    const scripts = [call('write', { file_path: 'made.txt', content: 'x' }), said('Write over.'), call('bash', { command: 'touch ran.txt', description: 'touch' }), said('Command over.')];
    server = spawn(`${APP}/control/python/bin/python3`, ['-m', 'serve.server', '--engine', 'mock', '--port', url.port, '--offline', '--script-cycle', ...(tokenizer ? ['--tokenizer', tokenizer] : []), ...scripts.flatMap((script) => ['--script', script])], { cwd: `${APP}/control`, env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONDONTWRITEBYTECODE: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 80; i++) { try { await strataModel(url); return; } catch { await new Promise((resolve) => setTimeout(resolve, 250)); } }
    throw new Error('The stand-in did not start.');
  }, 30_000);
  afterAll(async () => { await Promise.all(agents.map((agent) => new Promise<void>((resolve) => { agent.onExit(() => resolve()); agent.kill(); }))); server?.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  it.each([['ask', false, true], ['edits', true, true], ['full', true, false]] as const)('at %s', async (level, writes, asksCommand) => {
    const cwd = path.join(root, level); fs.mkdirSync(cwd); const model = await strataModel(url); const launch = prepareStrata({ root, runId: level, entry: `${APP}/harness/lib/bin.js`, executable: found, model, url });
    const child = spawnChatProcess(launch.file, launch.args, { cwd, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...launch.env } }); agents.push(child); const events: ChatEvent[] = [];
    const stream = new AcpStream((line) => child.write(line), (event) => events.push(event), { cwd, permissions: level }, { name: 'Strata', prefix: 'acp', modes: {}, allowEdits: true, ...launch.agent }); child.onData((data) => stream.push(data)); stream.start();
    const until = async (check: () => boolean) => { const end = Date.now() + 20_000; while (!check()) { if (Date.now() > end) throw new Error(`Timed out: ${JSON.stringify(events).slice(0, 2000)}`); await new Promise((resolve) => setTimeout(resolve, 25)); } };
    const dones = () => events.filter((event) => event.type === 'done').length;
    stream.send('write a file', []); await until(() => dones() === 1); expect(fs.existsSync(path.join(cwd, 'made.txt'))).toBe(writes);
    stream.send('run a command', []); await until(() => dones() === 2 || events.some((event) => event.type === 'permission'));
    const request = events.find((event) => event.type === 'permission'); expect(Boolean(request)).toBe(asksCommand); expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(!asksCommand);
    if (request?.type === 'permission') { stream.answer(request.requestId, true); await until(() => dones() === 2); } expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(true);
    // The conversation opens again in a new run.
    if (level === 'edits') { const id = events.find((event) => event.type === 'ready'); const next = prepareStrata({ root, runId: 'again', entry: `${APP}/harness/lib/bin.js`, executable: found, model, url }); await new Promise<void>((resolve) => { child.onExit(() => resolve()); child.kill(); }); agents.splice(agents.indexOf(child), 1);
      const again = spawnChatProcess(next.file, next.args, { cwd, env: { PATH: process.env.PATH!, HOME: process.env.HOME!, ...next.env } }); agents.push(again); const later: ChatEvent[] = [];
      const resumed = new AcpStream((line) => again.write(line), (event) => later.push(event), { cwd, permissions: level, resumeId: id?.type === 'ready' ? id.conversationId ?? undefined : undefined }, { name: 'Strata', prefix: 'acp', modes: {}, allowEdits: true, ...next.agent }); again.onData((data) => resumed.push(data)); resumed.start();
      const end = Date.now() + 15_000; while (!later.some((event) => event.type === 'ready' || event.type === 'notice')) { if (Date.now() > end) throw new Error('No second session.'); await new Promise((resolve) => setTimeout(resolve, 25)); }
      expect(later.find((event) => event.type === 'ready')).toMatchObject({ conversationId: id?.type === 'ready' ? id.conversationId : '' }); }
  }, 60_000);
});
