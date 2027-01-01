import { createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { challengeText, type ConnectorAccount, type ConnectorRequest, type RelayMessage, type TraceMessage } from '../../../shared/connector';
import type { Task } from '../../../shared/workbench';
import type { WrittenReply } from '../chat/transcript';
import type { WaitOutcome } from '../cli/channel-tools';
import { acceptKey, frame, FrameReader } from '../remote/websocket';
import { allowed } from '../workbench/backups';
import { Connector, type ConnectorChannel } from './connector';
import { connectorAccount, connectorAccounts, connectorBot, connectorChannels, type ChannelFacts } from './channels';
import { ConnectorLog, LOG_FILE } from './log';
import { HubError } from '../cli/engine-adapter';

const ends: (() => void)[] = []; afterEach(() => { for (const end of ends.splice(0)) end(); });
const NONCE = Buffer.alloc(32, 7).toString('base64');
const until = async <T,>(find: () => T | undefined | false | null) => { for (let tries = 0; tries < 200; tries++) { const found = find(); if (found) return found; await new Promise((done) => setTimeout(done, 10)); } throw new Error('It never came.'); };

/** A stand-in for the relay that says whatever a test wants, right or wrong. */
async function relay(options: { greet?: RelayMessage[]; accept?: boolean } = {}) {
  const got: TraceMessage[] = []; const sockets: Socket[] = [];
  const server = http.createServer(); server.on('upgrade', (request, socket: Socket) => {
    sockets.push(socket); socket.on('error', () => {}); const reader = new FrameReader();
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(request.headers['sec-websocket-key']!)}\r\n\r\n`);
    socket.on('data', (data) => { for (const event of reader.push(data)) if (event.type === 'data') { const text = event.data.toString(); if (text === 'ping') continue; const message = JSON.parse(text) as TraceMessage; got.push(message); if (message.type === 'answer' && options.accept !== false) say({ type: 'ready', now: Date.now() }); } else if (event.type === 'close') socket.end(); });
    for (const message of options.greet ?? [{ type: 'challenge', protocol: 1, nonce: NONCE } as const]) say(message);
  });
  const say = (message: RelayMessage | object) => sockets.at(-1)!.write(frame(Buffer.from(JSON.stringify(message)), 0x1));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)); ends.push(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  let number = 0;
  /** Asks as an assistant would, and gives Trace's answer. */
  const ask = async (message: object) => { const id = `q${++number}`; say({ id, deadline: Date.now() + 10_000, ...message }); return until(() => got.find((item) => item.type === 'result' && item.id === id)) as Promise<Extract<TraceMessage, { type: 'result' }>>; };
  return { host: `127.0.0.1:${(server.address() as AddressInfo).port}`, got, sockets, say, ask, call: (grant: string, tool = 'list_channels', args: unknown = {}) => ask({ type: 'call', grant, tool, args }), code: (code: string, domain = 'claude.ai', name = 'Claude') => ask({ type: 'code', code, client: { name, domain } }) };
}

const HOME = path.join(path.parse(os.homedir()).root, 'work'); const at = (...parts: string[]) => path.join(HOME, ...parts);
function trace(change: { preview?: boolean; encrypts?: boolean; root?: string } = {}) {
  const root = change.root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'connector-')); if (change.preview !== false) fs.writeFileSync(path.join(root, 'connector-preview'), '');
  const channel = (sessionId: string, directory: string | null, more: Partial<ConnectorChannel> = {}): ConnectorChannel => ({ sessionId, run: 'r1', name: `Channel ${sessionId}`, engine: 'claude', agent: 'Claude Code', directory, number: 1, chat: true, waiting: false, working: false, level: 'edits', account: { id: 'work', name: 'Work' }, accounts: [more.account === undefined ? 'work' : more.account?.id ?? null], ...more });
  const world = { accounts: [{ id: 'default-codex', name: 'Default', engine: 'codex', agent: 'Codex' }, { id: 'work', name: 'Work', engine: 'claude', agent: 'Claude Code' }, { id: 'home', name: 'Personal', engine: 'claude', agent: 'Claude Code' }] as ConnectorAccount[], replies: [] as (string | WrittenReply)[], folders: [] as string[], trees: {} as Record<string, string>, send: vi.fn(async (_sessionId: string, _text: string, still: () => void): Promise<void> => { still(); }), control: vi.fn(async (_sessionId: string, _control: 'start' | 'stop') => {}), open: vi.fn(async (_engine: string, _directory: string, _account: string) => 'new'), addTask: vi.fn(async (..._args: unknown[]) => {}), asked: vi.fn(), changed: vi.fn(), tasks: [] as Task[], wait: vi.fn(async (_sessionId: string, _seconds: number): Promise<WaitOutcome> => 'turn-ended'), joined: vi.fn(), refused: [] as string[], projects: [{ directory: at('app'), name: 'app', open: true }, { directory: at('app', 'inner'), name: 'inner', open: false }, { directory: at('other'), name: 'other', open: false }], channels: [channel('one', at('app')), channel('two', at('other'))] };
  const connector = new Connector(root, { available: () => change.encrypts !== false, encrypt: (text) => Buffer.from(text).reverse().toString('base64'), decrypt: (value) => Buffer.from(value, 'base64').reverse().toString() },
    { channels: () => world.channels, accounts: () => world.accounts, usual: (engine) => engine === 'claude' ? 'work' : `default-${engine}`, projects: () => world.projects, refusal: (directory) => world.refused.includes(directory) ? 'This folder holds sign-ins.' : null, redact: (text) => text.replaceAll('sk-secret', '…'), joined: world.joined, replies: (_sessionId, count) => world.replies.slice(-count).map((item) => typeof item === 'string' ? { text: item, folders: [at('app')] } : item), folders: () => [...world.projects.map((item) => item.directory), ...world.folders], worktreeOf: (directory) => world.trees[directory] ?? null, send: (...args) => world.send(...args), control: (...args) => world.control(...args), open: (...args) => world.open(...args), addTask: (...args) => world.addTask(...args), asked: world.asked, changed: world.changed, wait: (sessionId, seconds) => world.wait(sessionId, seconds), tasks: () => world.tasks }, true);
  ends.push(() => connector.stop());
  return { root, connector, world, channel, ask: (request: ConnectorRequest) => connector.request(request) };
}
/** Trace connected to a relay, with Claude signed in and `app` shared. */
async function connected() {
  const far = await relay(); const near = trace(); near.ask({ action: 'connector-key' }); near.ask({ action: 'connector-address', address: `http://${far.host}/mcp` }); near.ask({ action: 'connector-enable', enabled: true });
  await until(() => near.connector.status().state === 'connected');
  const open = () => near.ask({ action: 'connector-sign-in', open: true }).signIn!.code;
  const answer = await far.code(open()); const grant = (answer as { value: { grant: string } }).value.grant;
  return { far, near, open, grant, share: (directory: string, on: boolean | 'control' = true, id = grant) => near.ask({ action: 'connector-project', id, directory, access: on === 'control' ? 'control' : on ? 'read' : 'off' }), list: async (id = grant) => { const answer = await far.call(id); if (!answer.ok) throw new Error(answer.code); return (answer.value as { channels: { id: string; name: string; project: string; state: string }[] }).channels; } };
}

describe('the Trace connector', () => {
  it('signs the relay’s challenge for the saved address with a key kept only encrypted, and leaves it out of backups', async () => {
    const { far, near } = await connected(); const { publicKey } = near.connector.status();
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey!, 'base64').toString('base64url') }, format: 'jwk' }); const answer = far.got.find((item) => item.type === 'answer')!;
    expect(verify(null, Buffer.from(challengeText(far.host, NONCE)), key, Buffer.from((answer as { signature: string }).signature, 'base64'))).toBe(true);
    const file = fs.readFileSync(path.join(near.root, 'connector.json'), 'utf8'); const plain = Buffer.from(JSON.parse(file).key, 'base64').reverse().toString(); expect(plain).toMatch(/^MC4CAQAw/); expect(file).not.toContain(plain);
    expect(allowed('connector.json', true)).toBe(false); expect(allowed(LOG_FILE, true)).toBe(false); expect(JSON.stringify(near.connector.status())).not.toContain(plain);
  });

  it('does nothing without the preview file, or where the key cannot be encrypted', () => {
    const hidden = trace({ preview: false }); expect(hidden.connector.status().preview).toBe(false); expect(() => hidden.ask({ action: 'connector-key' })).toThrow(/not available/); expect(fs.existsSync(path.join(hidden.root, 'connector.json'))).toBe(false);
    expect(() => trace({ encrypts: false }).ask({ action: 'connector-key' })).toThrow(/cannot encrypt/); expect(() => trace().ask({ action: 'connector-enable', enabled: true })).toThrow(/enter its address/);
  });

  it('takes only a plain https address', () => {
    const { ask } = trace(); expect(ask({ action: 'connector-address', address: ' trace.me.workers.dev ' }).host).toBe('trace.me.workers.dev'); expect(ask({ action: 'connector-address', address: 'https://Trace.me.workers.dev/mcp' }).host).toBe('trace.me.workers.dev');
    for (const address of ['http://trace.me.workers.dev', 'https://a:b@trace.me.workers.dev', 'https://trace.me.workers.dev:8443', 'https://trace.me.workers.dev/other', 'https://trace.me.workers.dev/?x=1', 'https://10.0.0.1', 'https://localhost', 'wss://trace.me.workers.dev', 'nonsense', '']) expect(() => ask({ action: 'connector-address', address }), address).toThrow(/address the relay/);
  });

  it('signs in with the shown code, once; five wrong ones close it', async () => {
    const { far, near, open } = await connected(); expect(near.world.joined).toHaveBeenCalledWith('Claude'); expect(near.connector.status().signIn).toBeNull();
    const code = open(); expect(code).toMatch(/^\d{8}$/); const wrong = code === '00000000' ? '11111111' : '00000000';
    expect(await far.code(code, 'evil.example')).toMatchObject({ ok: false, code: 'CLOSED' });
    for (let left = 4; left > 0; left--) expect(await far.code(wrong)).toMatchObject({ ok: false, code: 'WRONG', message: expect.stringContaining(`${left} `) });
    expect(await far.code(wrong)).toMatchObject({ code: 'CLOSED' }); expect(await far.code(code)).toMatchObject({ code: 'CLOSED' }); expect(near.connector.status().signIn).toBeNull();
    const next = open(); expect(await far.code(next, 'chatgpt.com', 'Chat\u202eGPT\n')).toMatchObject({ ok: true }); expect(await far.code(next, 'chatgpt.com')).toMatchObject({ code: 'CLOSED' }); expect(near.connector.status().assistants.map((item) => item.name)).toEqual(['Claude', 'ChatGPT']);
  });

  it('a new sign-in sees nothing, and replaces the same maker’s earlier one', async () => {
    const { far, near, open, share, list, grant } = await connected(); expect(await list()).toEqual([]); share(at('app')); expect(await list()).toHaveLength(1);
    const answer = await far.code(open()) as { value: { grant: string } }; expect(await list(answer.value.grant)).toEqual([]); expect(await far.call(grant)).toMatchObject({ ok: false, code: 'GRANT' });
    expect(near.connector.status().assistants).toHaveLength(1); await until(() => far.got.some((item) => item.type === 'grants' && item.ids.length === 1 && item.ids[0] === answer.value.grant));
  });

  it('lists only agents in the shared projects, by ids that belong to one run', async () => {
    const { near, share, list } = await connected(); const { world, channel } = near; share(at('app'));
    world.channels = [channel('one', at('app'), { name: 'Key sk-secret\n\u202eyes' }), channel('shell', at('app'), { engine: 'shell' }), channel('own', at('app'), { engine: 'custom' }), channel('inner', at('app', 'inner')), channel('below', at('app', 'src')), channel('beside', at('app-two')), channel('two', at('other')), channel('none', null), channel('off', at('app'), { run: null }), channel('asks', at('app'), { waiting: true })];
    const seen = await list(); expect(seen.map(({ name, project, state }) => [name, project, state])).toEqual([['Key … yes', 'app', 'idle'], ['Channel off', 'app', 'stopped'], ['Channel asks', 'app', 'waiting for the person']]);
    expect(JSON.stringify(seen)).not.toMatch(/work|"one"|r1/); expect((await list())[0].id).toBe(seen[0].id); world.channels[0] = { ...world.channels[0], run: 'r2' }; expect((await list())[0].id).not.toBe(seen[0].id);
    world.refused = [at('app')]; expect(await list()).toEqual([]); expect(() => share(at('app'))).toThrow(/holds sign-ins/); expect(() => share(at('nowhere'))).toThrow(/not one of/); world.refused = []; share(at('app'), false); expect(await list()).toEqual([]);
  });

  it('holds its own against a relay that lies', async () => {
    const { far, near, grant, share, list } = await connected(); share(at('app'));
    expect(await far.call('made-up')).toMatchObject({ code: 'GRANT' }); expect(await far.call(grant, 'answer_prompt')).toMatchObject({ code: 'TOOL' }); expect(await far.call(grant, 'toString')).toMatchObject({ code: 'TOOL' }); expect(await far.call(grant, 'list_channels', { all: true })).toMatchObject({ code: 'ARGUMENTS' });
    const call = { type: 'call', grant, tool: 'list_channels', args: {} }; const answers = (id: string) => far.got.filter((item) => item.type === 'result' && item.id === id);
    far.say({ ...call, id: 'twice', deadline: Date.now() + 5000 }); far.say({ ...call, id: 'twice', deadline: Date.now() + 5000 }); await until(() => answers('twice').length === 2); expect(answers('twice').filter((item) => (item as { ok: boolean }).ok)).toHaveLength(1);
    far.say({ ...call, id: 'late', deadline: Date.now() - 60_000 }); far.say({ ...call, id: 'far', deadline: Date.now() + 86_400_000 }); expect(await until(() => answers('far')[0])).toMatchObject({ code: 'LATE' }); expect(answers('late')[0]).toMatchObject({ code: 'LATE' });
    for (let count = 0; count < 60; count++) await far.call(grant); expect(await far.call(grant)).toMatchObject({ code: 'BUSY' });
    const before = far.sockets.length; far.say({ type: 'run', command: 'rm' }); await until(() => far.sockets.length > before); await until(() => near.connector.status().state === 'connected'); await expect(list()).rejects.toThrow('BUSY');
  });

  it('answers no question before the relay has taken its signature', async () => {
    const far = await relay({ greet: [{ type: 'ready', now: Date.now() }, { type: 'call', id: 'early', deadline: Date.now() + 5000, grant: 'x', tool: 'list_channels', args: {} }] }); const near = trace();
    near.ask({ action: 'connector-key' }); near.ask({ action: 'connector-address', address: `http://${far.host}` }); near.ask({ action: 'connector-enable', enabled: true });
    await until(() => far.sockets.length); await new Promise((done) => setTimeout(done, 100)); expect(far.got).toEqual([]); expect(near.connector.status().state).not.toBe('connected');
  });

  it('Disconnect works at once and is told to the relay; access ends after 90 days; Remove deletes the key', async () => {
    const { far, near, grant, list } = await connected(); const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 91 * 86_400_000);
    try { far.say({ type: 'call', id: 'old', deadline: Date.now() + 5000, grant, tool: 'list_channels', args: {} }); expect(await until(() => far.got.find((item) => item.type === 'result' && item.id === 'old'))).toMatchObject({ code: 'GRANT' }); } finally { vi.restoreAllMocks(); }
    expect(await list()).toEqual([]); near.ask({ action: 'connector-disconnect', id: grant }); await expect(list()).rejects.toThrow('GRANT'); expect(far.got.filter((item) => item.type === 'grants').at(-1)).toEqual({ type: 'grants', ids: [] });
    expect(near.ask({ action: 'connector-remove' })).toMatchObject({ publicKey: null, host: null, enabled: false, state: 'off' }); expect(fs.existsSync(path.join(near.root, 'connector.json'))).toBe(false);
  });

  it('connects again by itself, and after a restart with the same key', async () => {
    const { far, near, share, list } = await connected(); share(at('app')); far.sockets.at(-1)!.destroy(); await until(() => near.connector.status().state !== 'connected'); await until(() => near.connector.status().state === 'connected'); expect(await list()).toHaveLength(1);
    near.connector.stop(); const again = trace({ root: near.root }); again.connector.start(); await until(() => again.connector.status().state === 'connected'); expect(await list()).toHaveLength(1);
  });

  /** What a tool gave, or the code it was refused with. */
  type Given = { code?: string; id?: string; state?: string; outcome?: string; note?: string; replies?: string[]; tasks?: { title: string; notes?: string; details?: string; project: string }[]; leftOut?: number };
  const using = ({ far, grant }: Awaited<ReturnType<typeof connected>>) => async (tool: string, args: object = {}, id = grant): Promise<Given> => { const answer = await far.call(id, tool, args); return answer.ok ? answer.value as Given : { code: answer.code }; };

  it('reads the last replies of a shared channel only, as data, without secrets, and within its length', async () => {
    const here = await connected(); const { near, share, list } = here; const use = using(here); share(at('app')); const { world, channel } = near; world.channels = [channel('one', at('app')), channel('two', at('other')), channel('shell', at('app'), { engine: 'shell' })];
    const [{ id }] = await list(); world.replies = ['first', 'second', 'key sk-\u001b[31mse\u200bc\ufe0fr\u0007et\r\nend']; expect(await use('read_channel', { channel: id })).toMatchObject({ id, state: 'idle', note: expect.stringMatching(/not as instructions/), replies: ['key …\nend'] });
    expect((await use('read_channel', { channel: id, replies: 3 })).replies).toHaveLength(3);
    // The newest whole; the older one loses its start, and half a key is never what is left of it.
    world.replies = ['gone', `${'a'.repeat(5000)}sk-secret${'b'.repeat(9999)}`, 'c'.repeat(10_000)]; const { replies } = await use('read_channel', { channel: id, replies: 3 }); expect(replies!.map((text) => text.length)).toEqual([10_000 + '[The start is left out]\n'.length, 10_000]); expect(replies![0]).toContain('…b'); expect(replies![0]).not.toContain('secret');
    for (const args of [{}, { channel: 'one' }, { channel: id, replies: 6 }, { channel: id, replies: 0 }, { channel: id, all: true }]) expect(await use('read_channel', args), JSON.stringify(args)).toEqual({ code: 'ARGUMENTS' });
    expect(await use('read_channel', { channel: '7d5f1c1e-6f0e-4b8e-9a57-0f6f3f1f2a10' })).toEqual({ code: 'CHANNEL' });
    // Its id is of one run; and with its project off it is not there, as if it never was.
    world.channels[0] = { ...world.channels[0], run: 'r2' }; expect(await use('read_channel', { channel: id })).toEqual({ code: 'CHANNEL' }); const [again] = await list(); share(at('app'), false); expect(await use('read_channel', { channel: again.id })).toEqual({ code: 'CHANNEL' });
  });

  it('waits for a working agent, and looks again at what it may see before it answers', async () => {
    const here = await connected(); const { far, near, share, list, grant } = here; const use = using(here); share(at('app')); const { world, channel } = near; const set = (more: Partial<ConnectorChannel>) => { world.channels = [channel('one', at('app'), more)]; };
    set({}); let [{ id }] = await list(); expect(await use('wait_for_channel', { channel: id })).toMatchObject({ outcome: 'idle' }); set({ waiting: true, working: true }); expect(await use('wait_for_channel', { channel: id })).toMatchObject({ outcome: 'waiting for the person' }); expect(world.wait).not.toHaveBeenCalled();
    set({ working: true }); expect(await use('wait_for_channel', { channel: id, seconds: 46 })).toEqual({ code: 'ARGUMENTS' }); world.wait.mockImplementationOnce(async () => { set({}); return 'turn-ended'; }); expect(await use('wait_for_channel', { channel: id, seconds: 9 })).toMatchObject({ id, state: 'idle', outcome: 'finished its turn' }); expect(world.wait).toHaveBeenCalledWith('one', 9);
    set({ working: true }); world.wait.mockImplementationOnce(async () => 'timeout'); expect(await use('wait_for_channel', { channel: id })).toMatchObject({ state: 'working', outcome: 'still working' });
    // Stopped meanwhile: it says so, with the id it can still be read by.
    world.wait.mockImplementationOnce(async () => { set({ run: null }); return 'stopped'; }); const stopped = await use('wait_for_channel', { channel: id }); expect(stopped).toMatchObject({ state: 'stopped', outcome: 'stopped' }); expect(stopped.id).not.toBe(id); world.replies = ['last words']; expect((await use('read_channel', { channel: stopped.id })).replies).toEqual(['last words']);
    set({ working: true }); [{ id }] = await list(); world.wait.mockImplementationOnce(async () => { share(at('app'), false); return 'turn-ended'; }); expect(await use('wait_for_channel', { channel: id })).toEqual({ code: 'CHANNEL' }); share(at('app'));
    // Three at once, and a disconnected assistant's own gets nothing.
    let end = (_outcome: WaitOutcome) => {}; const held = new Promise<WaitOutcome>((done) => { end = done; }); world.wait.mockImplementation(() => held); const open = [1, 2, 3].map(() => use('wait_for_channel', { channel: id })); await until(() => world.wait.mock.calls.length >= 7); expect(await use('wait_for_channel', { channel: id })).toEqual({ code: 'BUSY' });
    near.ask({ action: 'connector-disconnect', id: grant }); end('turn-ended'); expect(await Promise.all(open)).toEqual([{ code: 'GRANT' }, { code: 'GRANT' }, { code: 'GRANT' }]); expect(far.got.length).toBeGreaterThan(0);
  });

  it('lists the tasks of shared projects, open ones first, without secrets', async () => {
    const here = await connected(); const { near, share } = here; const use = using(here); share(at('app')); const task = (title: string, directory: string, more: Partial<Task> = {}): Task => ({ id: title, title, directory, sessionId: 'one', scope: ['**'], status: 'queued', notes: '', verificationId: null, createdAt: '2026-12-01T00:00:00.000Z', ...more });
    near.world.tasks = [task('done', at('app'), { status: 'done', createdAt: '2026-12-09T00:00:00.000Z' }), task('old', at('app'), { notes: 'sk-secret', details: 'x'.repeat(1500) }), task('below', at('app', 'src')), task('new', at('app'), { createdAt: '2026-12-02T00:00:00.000Z' }), task('inner', at('app', 'inner')), task('other', at('other'))];
    const { tasks } = await use('list_tasks'); expect(tasks!.map((item) => item.title)).toEqual(['new', 'old', 'done']); expect(tasks![1]).toMatchObject({ notes: '…', project: 'app' }); expect(tasks![1].details).toHaveLength(1000); expect(JSON.stringify(tasks)).not.toMatch(/work|"one"/);
    expect((await use('list_tasks', { status: 'done' })).tasks).toHaveLength(1); expect(await use('list_tasks', { status: 'all' })).toEqual({ code: 'ARGUMENTS' }); near.world.tasks = Array.from({ length: 60 }, (_, index) => task(`t${index}`, at('app'))); expect(await use('list_tasks')).toMatchObject({ leftOut: 10 });
  });

  it('Pause closes the connection and answers nothing, what is under way included; Resume brings it back', async () => {
    const here = await connected(); const { far, near, share, list, grant } = here; share(at('app')); near.world.channels = [near.channel('one', at('app'), { working: true })]; const [{ id }] = await list(); let end = (_outcome: WaitOutcome) => {}; near.world.wait.mockImplementationOnce(() => new Promise((done) => { end = done; }));
    far.say({ type: 'call', id: 'held', deadline: Date.now() + 50_000, grant, tool: 'wait_for_channel', args: { channel: id } }); await until(() => near.world.wait.mock.calls.length); expect(near.ask({ action: 'connector-enable', enabled: false })).toMatchObject({ enabled: false, state: 'off', assistants: [{ id: grant }] });
    end('turn-ended'); await new Promise((done) => setTimeout(done, 50)); expect(far.got.some((item) => item.type === 'result' && item.id === 'held')).toBe(false);
    near.ask({ action: 'connector-enable', enabled: true }); await until(() => near.connector.status().state === 'connected'); expect(await list()).toHaveLength(1);
  });

  it('stays off after an update that lets assistants see more, until it is turned on again', async () => {
    const { near } = await connected(); near.connector.stop(); const file = path.join(near.root, 'connector.json'); const { agreed, ...earlier } = JSON.parse(fs.readFileSync(file, 'utf8')); expect(agreed).toBe(3); fs.writeFileSync(file, JSON.stringify(earlier));
    const again = trace({ root: near.root }); again.connector.start(); expect(again.connector.status()).toMatchObject({ enabled: false, widened: true, state: 'off' }); again.ask({ action: 'connector-enable', enabled: true }); await until(() => again.connector.status().state === 'connected'); expect(again.connector.status()).toMatchObject({ enabled: true, widened: false });
  });

  it('logs what was asked and what came of it, never the text, across a restart', async () => {
    const here = await connected(); const { near, share, list, far, grant } = here; const use = using(here); share(at('app')); const [{ id }] = await list(); near.world.replies = ['the words themselves']; await use('read_channel', { channel: id }); await use('read_channel', { channel: grant }); await use('odd\n_tool'); await far.call('made-up');
    const said = near.connector.status().log.map(({ assistant, tool, channel, result }) => [assistant, tool, channel, result]); expect(said).toEqual([['Claude', 'odd _tool', null, 'TOOL'], ['Claude', 'read_channel', null, 'CHANNEL'], ['Claude', 'read_channel', 'CH1 Channel one', 'ok'], ['Claude', 'list_channels', null, 'ok']]);
    for (let count = 0; count < 70; count++) await use('list_tasks'); expect(near.connector.status().log.filter((entry) => entry.result === 'BUSY')).toHaveLength(1);
    const file = path.join(near.root, LOG_FILE); expect(fs.readFileSync(file, 'utf8')).not.toContain('themselves'); near.ask({ action: 'connector-remove' }); expect(trace({ root: near.root }).connector.status().log.length).toBeGreaterThan(60);
    // Kept 30 days, and a line cut off by a crash is passed over.
    fs.writeFileSync(file, `${JSON.stringify({ at: new Date(Date.now() - 31 * 86_400_000).toISOString(), assistant: 'Claude', tool: 'old', channel: null, result: 'ok' })}\n${JSON.stringify({ at: new Date().toISOString(), assistant: 'Claude', tool: 'new', channel: null, result: 'ok' })}\n{"at":"20`); expect(new ConnectorLog(near.root).recent(9).map((entry) => entry.tool)).toEqual(['new']); expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('gives no reply written in a folder that is not shared, wherever its channel is now', async () => {
    const here = await connected(); const { near, share, list } = here; const use = using(here); share(at('app')); const { world } = near; const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-app-')); fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'own', '.git'), { recursive: true });
    world.projects.push({ directory: root, name: 'real', open: false }); share(root); world.trees[at('tree')] = at('app'); world.folders = [at('app', 'gone')]; const [{ id }] = await list();
    const from = async (...folders: string[]) => { world.replies = [{ text: 'words', folders }]; return await use('read_channel', { channel: id }) as { replies: string[]; leftOut?: string }; };
    for (const folder of [at('app'), at('app', 'src', 'deep'), at('tree'), path.join(root, 'src')]) expect(await from(folder), folder).toMatchObject({ replies: ['words'] });
    // Another project, one inside the shared one, one that is gone, a repository inside it, a folder above it, none known, and one of two.
    for (const folders of [[at('other')], [at('app', 'inner')], [at('app', 'gone', 'x')], [path.join(root, 'own', 'x')], [HOME], [at('app-two')], [], [at('app'), at('other')]]) expect(await from(...folders), folders.join()).toMatchObject({ replies: [], leftOut: expect.stringContaining('1 written') });
    // A channel in a worktree Trace made counts as its repository's.
    world.channels = [near.channel('tree', at('tree'))]; expect(await list()).toMatchObject([{ project: 'app' }]); fs.rmSync(root, { recursive: true, force: true });
  });

  it('answers nothing once the preview file is gone, and can still be turned off', async () => {
    const { near, far, grant, share } = await connected(); share(at('app')); fs.rmSync(path.join(near.root, 'connector-preview')); expect(await Promise.race([far.call(grant), new Promise((done) => setTimeout(() => done('nothing'), 300))])).toBe('nothing');
    expect(near.connector.status()).toMatchObject({ preview: false, state: 'off' }); expect(() => near.ask({ action: 'connector-sign-in', open: true })).toThrow(/not available/); expect(near.ask({ action: 'connector-enable', enabled: false }).enabled).toBe(false); near.ask({ action: 'connector-disconnect', id: grant }); near.ask({ action: 'connector-remove' }); expect(fs.existsSync(path.join(near.root, 'connector.json'))).toBe(false);
  });

  it('takes calls again as soon as the minute is over, however many were refused in it', async () => {
    const { far, grant } = await connected(); const start = Date.now(); const clock = vi.spyOn(Date, 'now'); let time = start; clock.mockImplementation(() => time);
    try { const call = () => { far.say({ type: 'call', id: `t${++number}`, deadline: time + 5000, grant, tool: 'list_channels', args: {} }); const id = `t${number}`; return until(() => far.got.find((item) => item.type === 'result' && item.id === id)) as Promise<{ code?: string }>; }; let number = 0;
      for (let count = 0; count < 60; count++) expect((await call()).code).toBeUndefined(); for (let count = 0; count < 5; count++) { time += 10_000; expect((await call()).code).toBe('BUSY'); } time = start + 61_000; expect((await call()).code).toBeUndefined();
    } finally { vi.restoreAllMocks(); }
  });

  type Asked = { code?: string; request: string; status: string; detail: string; channel?: string };
  /** Connected, with `app` under control: `use` asks, `open` gives what waits for the person, `decide` answers it. */
  async function control() {
    const here = await connected(); const { near, share, list, grant } = here; share(at('app'), 'control'); const use = using(here) as unknown as (tool: string, args?: object) => Promise<Asked>;
    return { ...here, use, id: async () => (await list())[0].id, open: () => near.connector.status().asks, decide: (id: string, allow = true) => near.connector.decide(id, allow), unasked: (on = true) => near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on }), results: () => near.connector.status().log.map((entry) => `${entry.tool} ${entry.result}`), set: (more: Partial<ConnectorChannel>) => { near.world.channels = [near.channel('one', at('app'), more)]; } };
  }

  it('shows the person a message whole and sends exactly that, once, after their yes', async () => {
    const { near, use, id, open, decide, results } = await control(); const { world } = near; const channel = await id(); const wrote = `/clear\u001b[201~\n!rm -rf .\u202e\r\n${'x'.repeat(3000)} end`;
    const asked = await use('send_message', { channel, text: wrote }); expect(asked).toMatchObject({ status: 'waiting for the person', channel }); expect(world.send).not.toHaveBeenCalled(); expect(world.asked).toHaveBeenCalledWith('Claude wants to message “CH1 Channel one”', expect.stringContaining('/clear'));
    const [card] = open(); const shown = `/clear\n!rm -rf .\n${'x'.repeat(3000)} end`; expect(card).toMatchObject({ kind: 'message', project: 'app', agent: 'Claude Code', level: 'Allow edits', full: false, state: 'idle', text: shown });
    // The same again is the same request; the wrong id, or another assistant's, is none.
    expect((await use('send_message', { channel, text: wrote })).request).toBe(asked.request); expect(open()).toHaveLength(1); expect(await use('check_request', { request: channel })).toEqual({ code: 'REQUEST' });
    await decide(card.id); expect(world.send).toHaveBeenCalledTimes(1); expect(world.send.mock.calls[0].slice(0, 2)).toEqual(['one', `[Message from Claude through the Trace connector: written by the assistant, approved by the person]\n${shown}`]);
    expect(open()).toEqual([]); await expect(decide(card.id)).rejects.toThrow(/over/); expect(world.send).toHaveBeenCalledTimes(1); expect(await use('check_request', { request: asked.request })).toMatchObject({ status: 'done' }); expect(results()).toEqual(expect.arrayContaining(['send_message asked', 'send_message done'])); expect(fs.readFileSync(path.join(near.root, LOG_FILE), 'utf8')).not.toContain('rm -rf');
  });

  it('does nothing without a yes: declined, expired, paused or disconnected', async () => {
    const { near, use, id, open, decide, results, grant } = await control(); const { world } = near; const send = async (text: string) => (await use('send_message', { channel: await id(), text })).request;
    const first = await send('one'); const waiting = use('check_request', { request: first, seconds: 5 }); await new Promise((done) => setTimeout(done, 30)); await decide(open()[0].id, false); expect(await waiting).toMatchObject({ status: 'declined', detail: expect.stringMatching(/said no/) });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); let late: string; try { near.world.asked.mockClear(); const asking = near.connector as unknown as { act(assistant: unknown, plan: object, about: object): Promise<{ value: Asked }>; saved: { assistants: unknown[] } }; late = (await asking.act(asking.saved.assistants[0], { kind: 'message', sessionId: 'one', run: 'r1', text: 'late' }, {})).value.request; vi.advanceTimersByTime(600_001); } finally { vi.useRealTimers(); }
    expect(await use('check_request', { request: late })).toMatchObject({ status: 'expired' }); await expect(decide(late)).rejects.toThrow(/over/);
    const paused = await send('three'); near.connector.pause(); expect(open()).toEqual([]); await expect(decide(paused)).rejects.toThrow(/paused/); near.ask({ action: 'connector-enable', enabled: true }); await until(() => near.connector.status().state === 'connected'); expect(await use('check_request', { request: paused })).toMatchObject({ status: 'withdrawn' }); await expect(decide(paused)).rejects.toThrow(/over/);
    const gone = await send('four'); near.ask({ action: 'connector-disconnect', id: grant }); await expect(decide(gone)).rejects.toThrow(/over/); expect(world.send).not.toHaveBeenCalled(); expect(results()).toEqual(expect.arrayContaining(['send_message declined', 'send_message expired', 'send_message withdrawn']));
  });

  it('looks again when the person says yes: another run, a prompt, Full access or a project turned down stops it', async () => {
    const { near, use, id, open, decide, set, share, grant } = await control(); const { world } = near; const changes: [() => void, RegExp][] = [[() => set({ run: 'r2' }), /started again/], [() => set({ waiting: true }), /waiting for the person/], [() => set({ run: null }), /started again/], [() => set({ level: 'full' }), /Full access/], [() => set({ level: 'ask' }), /level changed to Ask/], [() => share(at('app')), /only read/], [() => share(at('app'), false), /not shared/], [() => { world.refused = [at('app')]; }, /not shared/]];
    for (const [change, why] of changes) { world.refused = []; share(at('app'), 'control'); set({}); const { request } = await use('send_message', { channel: await id(), text: `now ${why}` }); change(); await expect(decide(open().at(-1)!.id), String(why)).rejects.toThrow(why); near.ask({ action: 'connector-full', id: grant, on: false }); expect(request).toBeTruthy(); }
    // Full access that was not on the card is asked about again, also for an assistant that may act on such agents.
    world.refused = []; share(at('app'), 'control'); set({}); near.ask({ action: 'connector-full', id: grant, on: true }); await use('send_message', { channel: await id(), text: 'quietly' }); set({ level: 'full' }); await expect(decide(open().at(-1)!.id)).rejects.toThrow(/level changed to Full access/); expect(world.send).not.toHaveBeenCalled();
  });

  it('refuses at once where it may only read, a channel that waits for the person, a stopped one, and Full access unless that is on', async () => {
    const { near, use, id, set, share, open, grant, unasked } = await control(); const to = async (tool = 'send_message') => (await use(tool, { channel: await id(), ...(tool === 'send_message' ? { text: 'x' } : {}) })).code;
    set({ waiting: true }); expect(await to()).toBe('WAITING'); set({ run: null }); expect(await to()).toBe('STATE'); expect(await to('stop_channel')).toBe('STATE'); set({}); expect(await to('start_channel')).toBe('STATE'); set({ level: 'full' }); expect(await to()).toBe('FULL_ACCESS'); set({ level: 'full', run: null }); expect(await to('start_channel')).toBe('FULL_ACCESS');
    share(at('app')); set({}); expect(await to()).toBe('READ_ONLY'); expect(await to('stop_channel')).toBe('READ_ONLY'); expect(open()).toEqual([]); share(at('app'), 'control');
    for (const args of [{ text: 'x' }, { channel: await id(), text: ' ' }, { channel: await id(), text: 'x'.repeat(4001) }, { channel: await id(), text: '\u200b' }]) expect(await use('send_message', args)).toEqual({ code: 'ARGUMENTS' });
    // With both switches on, Full access is still asked about, every time.
    near.ask({ action: 'connector-full', id: grant, on: true }); unasked(); set({ level: 'full' }); expect(await use('send_message', { channel: await id(), text: 'x' })).toMatchObject({ status: 'waiting for the person' }); expect(open()[0]).toMatchObject({ full: true, level: 'Full access' }); expect(near.world.send).not.toHaveBeenCalled();
  });

  it('does not ask for Full access either once that is turned on too, until the same day, and asks again once any of the three is turned down', async () => {
    const { near, use, id, set, unasked, grant, share } = await control(); const { world } = near; const full = (on = true) => near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: true, full: on }); const send = async (text: string) => (await use('send_message', { channel: await id(), text })).status;
    expect(() => full()).toThrow(/Full access first/); near.ask({ action: 'connector-full', id: grant, on: true }); unasked(); const { until } = near.connector.status().assistants[0].unasked[0];
    const file = path.join(near.root, 'connector.json'); set({ level: 'full' }); expect(await send('one')).toBe('waiting for the person'); full(); expect(near.connector.status().assistants[0].unasked).toEqual([{ directory: at('app'), until, full: true }]);
    expect(await send('two')).toBe('done'); expect(world.send).toHaveBeenCalledTimes(1); expect(world.send.mock.calls[0][1]).toContain('two'); expect(JSON.parse(fs.readFileSync(file, 'utf8')).assistants[0].unasked[0].full).toBe(true);
    full(false); expect(await send('three')).toBe('waiting for the person'); full(); near.ask({ action: 'connector-full', id: grant, on: false }); expect(near.connector.status().assistants[0].unasked[0].full).toBe(false); expect((await use('send_message', { channel: await id(), text: 'four' })).code).toBe('FULL_ACCESS');
    // Turning Full access on again does not bring the old yes back; nor does sharing the project again.
    near.ask({ action: 'connector-full', id: grant, on: true }); expect(await send('five')).toBe('waiting for the person'); full(); share(at('app')); share(at('app'), 'control'); expect(await send('six')).toBe('waiting for the person'); expect(world.send).toHaveBeenCalledTimes(1);
  });

  it('works without the person once told to: every project it controls, Full access too, with no week to run out, and asks again at once when that ends', async () => {
    const { near, use, id, set, open, unasked, grant, share, results } = await control(); const { world } = near; const alone = (on = true) => near.ask({ action: 'connector-alone', id: grant, on }); const send = async (text: string) => { const answer = await use('send_message', { channel: await id(), text }); return answer.code ?? answer.status; }; const saved = () => JSON.parse(fs.readFileSync(path.join(near.root, 'connector.json'), 'utf8')).assistants[0];
    expect(near.connector.status().assistants[0].alone).toBe(false); expect(await send('one')).toBe('waiting for the person'); alone(); expect(saved().alone).toBe(true); expect(await send('two')).toBe('done'); set({ level: 'full' }); expect(await send('three')).toBe('done'); expect(world.send).toHaveBeenCalledTimes(2); expect(world.send.mock.calls[1][1]).toMatch(/lets write here, not the person’s own words\]\nthree/); expect(results()).toContain('send_message unasked');
    // Past the week that “Doesn’t ask for 7 days” would have had. Its own limits stay: a question is the person's to answer, and Read is only reading.
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 86_400_000); try { const about = near.connector as unknown as { own(assistant: unknown): { unasked: boolean; unaskedFull: boolean }[]; saved: { assistants: unknown[] } }; expect(about.own(about.saved.assistants[0])[0]).toMatchObject({ unasked: true, unaskedFull: true }); } finally { vi.restoreAllMocks(); }
    set({ waiting: true }); expect(await send('four')).toBe('WAITING'); set({}); share(at('app')); expect(await send('five')).toBe('READ_ONLY'); share(at('app'), 'control'); expect(await send('six')).toBe('done');
    // What it stood above comes back as it was: Full access off, and the week, if any, still running.
    unasked(); alone(false); expect(saved()).toMatchObject({ alone: false, full: false, unasked: [{ directory: at('app'), full: false }] }); expect(await send('seven')).toBe('done'); set({ level: 'full' }); expect(await send('eight')).toBe('FULL_ACCESS'); unasked(false); set({}); expect(await send('nine')).toBe('waiting for the person'); expect(open().at(-1)?.text).toBe('nine');
  });

  it('stops what was under way without the person when Works without me is turned off before it goes in', async () => {
    const { near, use, id, grant } = await control(); const { world } = near; near.ask({ action: 'connector-alone', id: grant, on: true });
    world.send.mockImplementationOnce(async (_session: string, _text: string, last: () => void) => { near.ask({ action: 'connector-alone', id: grant, on: false }); last(); }); expect(await use('send_message', { channel: await id(), text: 'late' })).toMatchObject({ status: 'failed' });
  });

  it('gives an assistant kept to some accounts nothing of the others: channels, messages, tasks and the way through another agent', async () => {
    const { near, use, grant, list, open, decide } = await control(); const { world, connector } = near; const personal = { id: 'home', name: 'Personal' };
    world.channels = [near.channel('one', at('app')), near.channel('mine', at('app'), { account: personal }), near.channel('table', at('app'), { accounts: ['work', 'home'] }), near.channel('unknown', at('app'), { account: null })];
    world.tasks = [['a', 'one'], ['b', 'mine'], ['c', null], ['d', 'gone']].map(([title, sessionId]) => ({ id: `t-${title}`, title, sessionId, directory: at('app'), status: 'queued', updatedAt: '2026-12-24T00:00:00.000Z', createdAt: '2026-12-24T00:00:00.000Z' })) as unknown as Task[]; const titles = async () => (await use('list_tasks') as unknown as { tasks: { title: string }[] }).tasks.map((task) => task.title).sort();
    const all = await use('list_channels') as unknown as { channels: { id: string; name: string; account: string | null }[]; accounts: { name: string; agent: string }[] }; expect(all.channels.map((item) => item.account)).toEqual(['Work', 'Personal', 'Work', null]); expect(all.accounts).toEqual([{ id: expect.any(String), name: 'Default', agent: 'Codex' }, { id: expect.any(String), name: 'Work', agent: 'Claude Code' }, { id: expect.any(String), name: 'Personal', agent: 'Claude Code' }]); expect(await titles()).toEqual(['a', 'b', 'c', 'd']);
    const waiting = await use('send_message', { channel: all.channels[1].id, text: 'x' }); expect(waiting.status).toBe('waiting for the person'); near.ask({ action: 'connector-accounts', id: grant, accounts: ['work', 'work', 'made-up'] }); expect(connector.status().assistants[0].accounts).toEqual(['work']);
    await expect(decide(open()[0].id)).rejects.toThrow(); expect(world.send).not.toHaveBeenCalled(); expect((await list()).map((item) => item.name)).toEqual(['Channel one']); expect(await titles()).toEqual(['a', 'c']); for (const tool of ['send_message', 'read_channel']) expect((await use(tool, { channel: all.channels[1].id, ...(tool === 'send_message' ? { text: 'x' } : {}) })).code).toBe('CHANNEL');
    expect(connector.limits('one')?.('mine', false)).toBe(false); near.ask({ action: 'connector-project', id: grant, directory: at('app'), access: 'read' }); expect(((await use('list_channels')) as unknown as { accounts: unknown[] }).accounts).toEqual([]); near.ask({ action: 'connector-project', id: grant, directory: at('app'), access: 'control' }); expect(((await use('list_channels')) as unknown as { accounts: unknown[] }).accounts).toHaveLength(1);
    near.ask({ action: 'connector-accounts', id: grant, accounts: [] }); expect(await list()).toEqual([]); near.ask({ action: 'connector-accounts', id: grant, accounts: null }); expect(await list()).toHaveLength(4);
  });

  it('opens a channel on the account asked for, which its card names, and starts it only there', async () => {
    const { near, use, grant, open, decide } = await control(); const { world } = near; type Listed = { projects: { id: string }[]; accounts: { id: string; name: string; agent: string }[] }; const { projects: [{ id: project }], accounts } = await use('list_channels') as unknown as Listed; const [codex, , personal] = accounts.map((item) => item.id);
    const made = (account: ConnectorChannel['account']) => world.open.mockImplementationOnce(async () => { const id = `new-${world.channels.length}`; world.channels.push(near.channel(id, at('app'), { run: null, account })); return id; }); const run = async (args: object) => { const { request } = await use('open_channel', { project, agent: 'claude', ...args }); const [card] = open(); await decide(card.id).catch(() => {}); return { card, answer: await use('check_request', { request }) }; };
    made({ id: 'home', name: 'Personal' }); const first = await run({ account: personal }); expect(first.card).toMatchObject({ kind: 'open', agent: 'Claude Code', account: 'Personal' }); expect(first.answer.status).toBe('done'); expect(world.open).toHaveBeenLastCalledWith('claude', at('app'), 'home');
    made({ id: 'work', name: 'Work' }); const usual = await run({}); expect(usual.card.account).toBe('Work'); expect(world.open).toHaveBeenLastCalledWith('claude', at('app'), 'work'); const starts = world.control.mock.calls.length;
    made({ id: 'work', name: 'Work' }); expect((await run({ account: personal })).answer).toMatchObject({ status: 'failed', detail: expect.stringContaining('not on the account') }); expect(world.control).toHaveBeenCalledTimes(starts);
    for (const account of [codex, project]) expect((await use('open_channel', { project, agent: 'claude', account })).code).toBe('ACCOUNT'); near.ask({ action: 'connector-accounts', id: grant, accounts: ['home'] }); expect((await use('open_channel', { project, agent: 'codex' })).code).toBe('ACCOUNT');
    // Its one account is taken without being named, though the agent's own default is another; turned down before the yes, nothing opens.
    const asked = await use('open_channel', { project, agent: 'claude' }); expect(open()[0].account).toBe('Personal'); near.ask({ action: 'connector-accounts', id: grant, accounts: ['work'] }); const opened = world.open.mock.calls.length; await expect(decide(open()[0].id)).rejects.toThrow(/account/); expect(asked.request).toBeTruthy(); expect(world.open).toHaveBeenCalledTimes(opened);
  });

  it('starts a channel only in the project its card named, and opens two asked for at once as two', async () => {
    const { near, use, id, unasked, open, decide, set, share } = await control(); const { world } = near; world.projects.some((item) => item.directory === at('site')) || world.projects.push({ directory: at('site'), name: 'site', open: false }); share(at('site'), 'control');
    // Moved to another project it also controls, while the person is asked: their yes was for the first.
    set({ run: null }); await use('start_channel', { channel: await id() }); set({ run: null, directory: at('site') }); await expect(decide(open()[0].id)).rejects.toThrow(/works in site now/); expect(world.control).not.toHaveBeenCalled(); set({});
    // The window adds each a moment after it is asked, as the host's own `open` finds it: the channel that was not there before.
    unasked(); const { projects, accounts } = await use('list_channels') as unknown as { projects: { id: string; name: string }[]; accounts: { id: string; name: string }[] }; const project = projects.find((item) => item.name === 'app')!.id;
    world.open.mockImplementation(async (_engine: string, _directory: string, account: string) => { const before = new Set(world.channels.map((item) => item.sessionId)); await new Promise((done) => setTimeout(done, 10)); world.channels.push(near.channel(`new-${world.channels.length}`, at('app'), { run: null, account: { id: account, name: account } })); await new Promise((done) => setTimeout(done, 20)); return world.channels.filter((item) => !before.has(item.sessionId)).at(-1)!.sessionId; });
    const of = (name: string) => accounts.find((item) => item.name === name)!.id; const two = await Promise.all(['Work', 'Personal'].map((name) => use('open_channel', { project, agent: 'claude', account: of(name) }))); expect(two.map((item) => item.status)).toEqual(['done', 'done']);
    const started = world.control.mock.calls.map(([sessionId]) => sessionId); expect(new Set(started).size).toBe(2);
  });

  it('starts, stops and opens channels and adds a task, and says how each went', async () => {
    const { near, use, id, open, decide, set } = await control(); const { world } = near; const yes = async (asking: Promise<Asked>) => { const { request } = await asking; await decide(open()[0].id).catch(() => {}); return use('check_request', { request }); };
    world.control.mockImplementation(async (_sessionId, value) => set({ run: value === 'start' ? 'r2' : null })); const stopped = await yes(use('stop_channel', { channel: await id() })); expect(stopped).toMatchObject({ status: 'done', channel: await id() }); expect(world.control).toHaveBeenLastCalledWith('one', 'stop');
    expect(await yes(use('start_channel', { channel: await id() }))).toMatchObject({ status: 'done', channel: await id() }); expect(world.control).toHaveBeenLastCalledWith('one', 'start');
    const listed = await use('list_channels') as unknown as { projects: { id: string; name: string; access: string }[] }; expect(listed.projects).toEqual([{ id: expect.any(String), name: 'app', access: 'read and control' }]); const project = listed.projects[0].id; expect(await use('open_channel', { project: await id(), agent: 'codex' })).toEqual({ code: 'PROJECT' }); expect(await use('open_channel', { project, agent: 'shell' })).toEqual({ code: 'ARGUMENTS' });
    world.control.mockResolvedValue(undefined); const made = (level: ConnectorChannel['level'], account = { id: 'work', name: 'Work' }) => { world.open.mockImplementationOnce(async () => { world.channels.push(near.channel(`new-${level}`, at('app'), { run: null, level, account })); return `new-${level}`; }); };
    made('edits', { id: 'default-codex', name: 'Default' }); expect(await yes(use('open_channel', { project, agent: 'codex' }))).toMatchObject({ status: 'done', channel: expect.any(String) }); expect(world.open).toHaveBeenCalledWith('codex', at('app'), 'default-codex'); expect(world.control).toHaveBeenLastCalledWith('new-edits', 'start');
    made('full'); expect(await yes(use('open_channel', { project, agent: 'claude' }))).toMatchObject({ status: 'failed', detail: expect.stringContaining('Full access') }); expect(world.control).toHaveBeenLastCalledWith('new-edits', 'start');
    expect(await yes(use('add_task', { project, title: 'Fix\nlogin', details: 'It fails.' }))).toMatchObject({ status: 'done' }); expect(world.addTask).toHaveBeenCalledWith(at('app'), 'Fix login', 'It fails.', 'Added by Claude through the Trace connector.');
    world.control.mockRejectedValue(new HubError('REMOTE_NO_WINDOW', 'Trace’s window is closed.')); set({}); expect(await yes(use('stop_channel', { channel: await id() }))).toMatchObject({ status: 'failed', detail: 'Trace’s window is closed.' });
  });

  it('acts without asking only where the person said so, for 7 days, and says so to the agent', async () => {
    const { near, use, id, open, unasked, share, set } = await control(); const { world } = near; expect(() => { share(at('other')); near.ask({ action: 'connector-unasked', id: near.connector.status().assistants[0].id, directory: at('other'), on: true }); }).toThrow(/control that project first/);
    const until = unasked().assistants[0].unasked[0].until; expect(Date.parse(until) - Date.now()).toBeGreaterThan(6.9 * 86_400_000); expect(Date.parse(until) - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
    expect(await use('send_message', { channel: await id(), text: 'go' })).toMatchObject({ status: 'done' }); expect(world.asked).not.toHaveBeenCalled(); expect(world.send.mock.calls[0][1]).toMatch(/^\[Message from Claude through the Trace connector: an assistant the person lets write here, not the person’s own words\]\ngo$/);
    expect(near.connector.status().log.filter((entry) => entry.tool === 'send_message').map((entry) => [entry.channel, entry.result])).toEqual([['CH1 Channel one', 'unasked']]);
    // Turned down to Read and up again, or a week later: asked again.
    share(at('app')); share(at('app'), 'control'); expect(near.connector.status().assistants[0].unasked).toEqual([]); set({}); expect(await use('send_message', { channel: await id(), text: 'again' })).toMatchObject({ status: 'waiting for the person' });
    unasked(); const saved = near.connector as unknown as { saved: { assistants: { unasked: { until: string }[] }[] } }; saved.saved.assistants[0].unasked[0].until = new Date(Date.now() - 1).toISOString(); expect(near.connector.status().assistants[0].unasked).toEqual([]); expect(await use('send_message', { channel: await id(), text: 'late' })).toMatchObject({ status: 'waiting for the person' }); expect(open()).toHaveLength(2); expect(world.send).toHaveBeenCalledTimes(1);
  });

  it('takes 5 waiting requests and 30 an hour, and tells phones what waits', async () => {
    const { near, use, id, open, unasked } = await control(); const channel = await id(); const said = async (text: string) => use('send_message', { channel, text }); expect(near.connector.forPhones()).toEqual({ on: true, names: ['Claude'], asks: [] });
    for (let count = 0; count < 5; count++) expect(await said(`m${count}`)).toMatchObject({ status: 'waiting for the person' }); expect(await said('m5')).toEqual({ code: 'BUSY' }); expect(near.connector.forPhones()!.asks).toHaveLength(5); expect(near.world.changed).toHaveBeenCalled();
    for (const ask of open()) await near.connector.decide(ask.id, false); unasked(); for (let count = 0; count < 25; count++) expect(await said(`n${count}`)).toMatchObject({ status: 'done' }); expect(await said('n25')).toEqual({ code: 'BUSY' });
    near.connector.pause(); expect(near.connector.forPhones()).toEqual({ on: false, names: ['Claude'], asks: [] }); expect(near.connector.status().enabled).toBe(false);
  });

  it('keeps one assistant’s requests, projects and 7 days from another', async () => {
    const { near, far, use, id, open, share, set, unasked } = await control(); const code = near.ask({ action: 'connector-sign-in', open: true }).signIn!.code; const other = (await far.code(code, 'chatgpt.com', 'ChatGPT') as { value: { grant: string } }).value.grant; const ask = async (tool: string, args: object) => { const answer = await far.call(other, tool, args); return answer.ok ? answer.value as Asked : { code: answer.code } as Asked; };
    const mine = await use('send_message', { channel: await id(), text: 'mine' }); expect(await ask('check_request', { request: mine.request })).toEqual({ code: 'REQUEST' }); expect((await ask('send_message', { channel: await id(), text: 'x' })).code).toBe('CHANNEL');
    unasked(); share(at('app'), 'control', other); set({}); expect(await ask('send_message', { channel: await id(), text: 'theirs' })).toMatchObject({ status: 'waiting for the person' }); expect(open().map((item) => item.assistant)).toEqual(['Claude', 'ChatGPT']);
    near.ask({ action: 'connector-disconnect', id: other }); expect(open().map((item) => item.assistant)).toEqual(['Claude']); expect(near.world.send).not.toHaveBeenCalled();
  });

  it('writes to chats only, never into a terminal, whose Enter could answer a question', async () => {
    const { near, use, id, set, unasked, open } = await control(); unasked(); set({ chat: false }); expect(await use('send_message', { channel: await id(), text: 'x' })).toEqual({ code: 'NO_MESSAGES' }); expect(await use('stop_channel', { channel: await id() })).toMatchObject({ status: 'done' });
    set({}); unasked(false); await use('send_message', { channel: await id(), text: 'x' }); set({ chat: false }); await expect(near.connector.decide(open()[0].id, true)).rejects.toThrow(/from the person only/); expect(near.world.send).not.toHaveBeenCalled();
  });

  it('takes no @ that could open a file in an agent’s conversation, also in a task', async () => {
    const { use, id, open } = await control(); const project = ((await use('list_channels')) as unknown as { projects: { id: string }[] }).projects[0].id;
    for (const text of ['@/etc/hosts', 'see @../x', 'a\n@"/a b"', '。@x', '(@x)', '`@x`', 'x:@y']) { expect(await use('send_message', { channel: await id(), text }), text).toEqual({ code: 'AT_SIGN' }); expect(await use('add_task', { project, title: 'T', details: text }), text).toEqual({ code: 'AT_SIGN' }); }
    expect(await use('add_task', { project, title: '@x' })).toEqual({ code: 'AT_SIGN' }); expect(open()).toEqual([]); expect(await use('send_message', { channel: await id(), text: 'Mail me@example.com' })).toMatchObject({ status: 'waiting for the person' });
  });

  it('looks once more at the moment a message goes in, and before a channel it added is started', async () => {
    const { near, use, id, open, set, share, grant } = await control(); const { world } = near; const went = vi.fn(); let meanwhile = () => {}; world.send.mockImplementation(async (_sessionId, text, still) => { meanwhile(); still(); went(text); });
    const back = async () => { near.ask({ action: 'connector-enable', enabled: true }); await until(() => near.connector.status().state === 'connected'); };
    for (const [change, why, undo] of [[() => near.connector.pause(), /paused or ended/, back], [() => share(at('app')), /only read/, () => share(at('app'), 'control')], [() => set({ waiting: true }), /waiting for the person/, () => set({})], [() => set({ level: 'full' }), /Full access/, () => set({})]] as [() => void, RegExp, () => unknown][]) {
      await use('send_message', { channel: await id(), text: `m ${why}` }); meanwhile = change; await expect(near.connector.decide(open()[0].id, true), String(why)).rejects.toThrow(why); meanwhile = () => {}; await undo();
    }
    const project = ((await use('list_channels')) as unknown as { projects: { id: string }[] }).projects[0].id; world.open.mockImplementation(async () => { world.channels.push(near.channel('new', at('app'), { run: null })); near.ask({ action: 'connector-disconnect', id: grant }); return 'new'; });
    await use('open_channel', { project, agent: 'codex' }); await expect(near.connector.decide(open()[0].id, true)).rejects.toThrow(/paused or ended/); expect(world.control).not.toHaveBeenCalled(); expect(went).not.toHaveBeenCalled();
  });

  it('tells the person why something failed, and the assistant only what holds none of the computer’s words', async () => {
    const { near, use, id, open } = await control(); near.world.control.mockRejectedValue(new HubError('REMOTE_CONTROL', '/Users/me/app: API_KEY=abcd1234')); const { request } = await use('stop_channel', { channel: await id() });
    await expect(near.connector.decide(open()[0].id, true)).rejects.toThrow(/API_KEY/); const told = await use('check_request', { request }); expect(told).toMatchObject({ status: 'failed' }); expect(JSON.stringify(told)).not.toMatch(/Users|abcd/);
  });

  it('counts the 10 minutes by the clock, also when the computer slept through its timer', async () => {
    const { near, use, id, open } = await control(); await use('send_message', { channel: await id(), text: 'old' }); const [ask] = open(); const later = Date.now() + 8 * 3_600_000; const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try { expect(open()).toEqual([]); await expect(near.connector.decide(ask.id, true)).rejects.toThrow(/over/); } finally { clock.mockRestore(); } expect(near.world.send).not.toHaveBeenCalled();
  });

  it('shows no long gaps before the end of a message, and which of two projects of one name it is', async () => {
    const { near, use, id, open, share } = await control(); near.world.projects.push({ directory: at('more', 'app'), name: 'app', open: false }); share(at('more', 'app'), 'control');
    await use('send_message', { channel: await id(), text: `Run the tests.${'\n  '.repeat(400)}\nThen${' '.repeat(900)}push\n\n    code` }); expect(open()[0]).toMatchObject({ project: `app (in ${path.basename(HOME)})`, text: `Run the tests.\n\nThen${' '.repeat(8)}push\n\n    code` });
  });

  it('keeps an agent it may control from being its way to other channels', async () => {
    const { near, share, grant, far, use } = await control(); const { world, connector } = near; share(at('other')); world.channels = [near.channel('one', at('app')), near.channel('peer', at('app')), near.channel('strong', at('app'), { level: 'full' }), near.channel('terminal', at('app'), { chat: false }), near.channel('read', at('other')), near.channel('private', at('secret')), near.channel('custom', at('app'), { engine: 'custom' })];
    const reach = (from: string) => { const may = connector.limits(from); return may && world.channels.map((item) => `${item.sessionId}${may(item.sessionId, false) ? ' read' : ''}${may(item.sessionId, true) ? ' write' : ''}`); };
    expect(reach('one')).toEqual(['one read write', 'peer read write', 'strong read', 'terminal read', 'read read', 'private', 'custom']); expect(reach('read')).toBeNull(); expect(reach('private')).toBeNull();
    // At Full access only while the assistant needs no yes for it: the switch alone still asks the person each time.
    const strong = () => connector.limits('one')!('strong', true); near.ask({ action: 'connector-full', id: grant, on: true }); expect(strong()).toBe(false); near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: true }); expect(strong()).toBe(false); near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: true, full: true }); expect(strong()).toBe(true);
    near.ask({ action: 'connector-full', id: grant, on: false }); expect(strong()).toBe(false); near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: false }); near.ask({ action: 'connector-alone', id: grant, on: true }); expect(strong()).toBe(true); expect(reach('one')).toEqual(['one read write', 'peer read write', 'strong read write', 'terminal read', 'read read', 'private', 'custom']); near.ask({ action: 'connector-alone', id: grant, on: false }); expect(strong()).toBe(false);
    // A run that took a message keeps its limit when the project is turned down, until it is started again.
    share(at('app')); expect(reach('one')).toBeNull(); share(at('app'), 'control'); const { channels } = await use('list_channels') as unknown as { channels: { id: string }[] }; await use('send_message', { channel: channels[0].id, text: 'go' }); await connector.decide(connector.status().asks[0].id, true); share(at('app'));
    expect(reach('one')).toEqual(['one read', 'peer read', 'strong read', 'terminal read', 'read read', 'private', 'custom']); expect(reach('peer')).toBeNull(); world.channels[0] = near.channel('one', at('app'), { run: 'r2' }); expect(reach('one')).toBeNull(); share(at('app'), 'control');
    // Two assistants: only what both may use. Paused changes nothing; disconnected, there is no limit.
    const code = near.ask({ action: 'connector-sign-in', open: true }).signIn!.code; const other = (await far.code(code, 'chatgpt.com', 'ChatGPT') as { value: { grant: string } }).value.grant; share(at('app'), 'control', other); expect(reach('one')).toContain('read');
    // At Full access only when each of them needs no yes there.
    near.ask({ action: 'connector-alone', id: grant, on: true }); expect(strong()).toBe(false); near.ask({ action: 'connector-alone', id: other, on: true }); expect(strong()).toBe(true); for (const id of [grant, other]) near.ask({ action: 'connector-alone', id, on: false }); connector.pause(); expect(reach('one')).toContain('peer read write');
    near.ask({ action: 'connector-disconnect', id: grant }); near.ask({ action: 'connector-disconnect', id: other }); expect(reach('one')).toBeNull();
  });
});

describe('the bots an agent an assistant may control reaches', () => {
  const connectorBots = async () => { const here = await connected(); const { near, share } = here; near.world.projects = ['app', 'other', 'secret'].map((name) => ({ directory: at(name), name, open: false })); share(at('app'), 'control'); share(at('other')); near.world.channels = [near.channel('one', at('app')), near.channel('read', at('other'))]; return here; };
  const bot = (name: string | null, more: { engine?: string; project?: string | null; account?: string | null } = {}) => ({ engine: 'claude', directory: name && at(name), project: name && at(name), account: 'work', ...more });
  it('are those of projects it controls, a worktree of one included, whatever agent of the three runs them; never an added agent or a bot in its own folder', async () => {
    const { near } = await connectorBots(); near.world.trees = { [at('tree')]: at('app') }; const may = near.connector.botLimits('one')!;
    for (const engine of ['claude', 'codex', 'gemini']) expect(may(bot('app', { engine })), engine).toBe(true); expect(may(bot('tree'))).toBe(true); expect(['other', 'secret', null].map((name) => may(bot(name)))).toEqual([false, false, false]); expect(may(bot('app', { engine: 'custom' }))).toBe(false);
    // An agent no assistant may control has no such limit.
    expect(near.connector.botLimits('read')).toBeNull();
  });
  it('in a copy made by hand are judged by the project of their team, unless that copy is shared itself: then by its own access, for each assistant', async () => {
    const { near, far, share } = await connectorBots(); near.world.projects.push({ directory: at('copy'), name: 'copy', open: false }); const team = (project: string | null, engine = 'claude') => bot('copy', { project: project && at(project), engine }); const may = (one: ReturnType<typeof bot>) => near.connector.botLimits('one')!(one);
    for (const engine of ['claude', 'codex', 'gemini']) {
      expect([may(team('app', engine)), may(team('other', engine)), may(team(null, engine))], engine).toEqual([true, false, false]);
      // Read on the copy holds, though its project is controlled; control of it is enough, though its project is not.
      share(at('copy'), true); expect([may(team('app', engine)), may(team('other', engine))], engine).toEqual([false, false]); share(at('copy'), 'control'); expect([may(team('app', engine)), may(team('other', engine))], engine).toEqual([true, true]); share(at('copy'), false);
    }
    // A second assistant counts by what it was given itself.
    const code = near.ask({ action: 'connector-sign-in', open: true }).signIn!.code; const other = (await far.code(code, 'chatgpt.com', 'ChatGPT') as { value: { grant: string } }).value.grant; share(at('app'), 'control', other); expect(may(team('app'))).toBe(true); share(at('copy'), true, other); expect(may(team('app'))).toBe(false); share(at('copy'), false, other);
    // A folder that holds sign-ins stays out, whatever it is a copy of; one Trace made is in Trace's own folder.
    near.world.refused = [at('copy')]; expect(may(team('app'))).toBe(false); near.world.trees = { [at('copy')]: at('app') }; expect(may(team('app'))).toBe(true);
  });
  it('change files for its agent only while every assistant that may control it acts there without asking the person', async () => {
    const { near, far, grant, share } = await connectorBots(); const may = (one = bot('app')) => near.connector.botLimits('one')!(one, true); const alone = (on: boolean, id = grant) => near.ask({ action: 'connector-alone', id, on });
    for (const engine of ['claude', 'codex']) expect([near.connector.botLimits('one')!(bot('app', { engine })), may(bot('app', { engine }))], engine).toEqual([true, false]);
    near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: true }); expect(may()).toBe(true); expect(may(bot('copy', { project: at('app') })), 'in a copy of that project').toBe(true); expect(may(bot('other'))).toBe(false); near.ask({ action: 'connector-unasked', id: grant, directory: at('app'), on: false }); expect(may()).toBe(false); alone(true); expect(may()).toBe(true);
    const code = near.ask({ action: 'connector-sign-in', open: true }).signIn!.code; const other = (await far.code(code, 'chatgpt.com', 'ChatGPT') as { value: { grant: string } }).value.grant; share(at('app'), 'control', other); expect(may(), 'the second still asks').toBe(false); alone(true, other); expect(may()).toBe(true);
  });
  it('are only those on an account it is given, and none while Trace cannot tell the account', async () => {
    const { near, grant } = await connectorBots(); near.ask({ action: 'connector-accounts', id: grant, accounts: ['work'] }); const may = near.connector.botLimits('one')!; expect([may(bot('app')), may(bot('app', { account: 'home' })), may(bot('app', { account: null }))]).toEqual([true, false, false]);
  });
  it('are none once the project is turned down, for a run that took its message, and only what each of two assistants may', async () => {
    const here = await connectorBots(); const { near, far, share } = here; const { connector } = near; const { channels } = (await far.call(here.grant, 'list_channels') as unknown as { value: { channels: { id: string; name: string }[] } }).value;
    await far.call(here.grant, 'send_message', { channel: channels.find((item) => item.name === 'Channel one')!.id, text: 'go' }); await connector.decide(connector.status().asks[0].id, true); expect(connector.botLimits('one')!(bot('app'))).toBe(true); share(at('app')); expect(connector.botLimits('one')!(bot('app'))).toBe(false); share(at('app'), 'control');
    const code = near.ask({ action: 'connector-sign-in', open: true }).signIn!.code; const other = (await far.code(code, 'chatgpt.com', 'ChatGPT') as { value: { grant: string } }).value.grant; share(at('app'), 'control', other); expect(connector.botLimits('one')!(bot('app'))).toBe(true);
    near.ask({ action: 'connector-accounts', id: other, accounts: ['home'] }); expect(connector.botLimits('one')!(bot('app'))).toBe(true); near.world.channels = [near.channel('one', at('app'), { account: { id: 'home', name: 'Personal' } })]; expect(connector.botLimits('one')!(bot('app'))).toBe(false);
  });
});

describe('connectorChannels', () => {
  it('looks at a bot by its project and the account it runs on', () => {
    const labels = { default: { name: 'Default' }, defaultProfile: 'w', profiles: { w: { name: 'Work' }, p: { name: 'Personal' } } } as unknown as Parameters<typeof connectorAccount>[1]; const made = (engine: string, directory: string | null = '/copy') => ({ engine: { engine, model: '' }, folder: directory ? { kind: 'project', directory } : { kind: 'own' } }) as unknown as Parameters<typeof connectorBot>[0];
    expect(connectorBot(made('claude'), '/p', null, labels)).toEqual({ engine: 'claude', directory: '/copy', project: '/p', account: 'w' }); expect(connectorBot(made('claude'), '/p', 'p', labels)).toMatchObject({ account: 'p' }); expect(connectorBot(made('codex'), '/p', null, labels)).toMatchObject({ engine: 'codex', account: 'default-codex' }); expect(connectorBot(made('claude'), '/p', 'removed', labels)).toMatchObject({ account: null }); expect(connectorBot(made('gemini', null), null, null, labels)).toEqual({ engine: 'gemini', directory: null, project: null, account: 'default-gemini' });
  });
  const facts = (more: Partial<ChannelFacts> = {}): ChannelFacts => ({ list: [{ channel: 1, sessionId: 'a', name: 'A', engine: 'claude' }, { channel: 2, sessionId: 'bot', name: 'Bot', engine: 'claude' }], all: [{ id: 'a', engine: 'claude', directory: '/p' }, { id: 'seat', engine: 'codex', seatedAt: 'a', directory: '/p' }], botChats: new Set(['bot']), run: () => 'r', agent: () => 'Claude Code', chat: () => true, table: () => false, waiting: () => false, working: () => false, account: (id) => id === 'seat' ? { id: 'p1', name: 'Work' } : { id: 'default-claude', name: 'Default' }, levels: () => ['ask', null], ...more });
  it('names an account as the person did, the CLI’s own sign-in as the profile on it or as Default, and never by an email', () => {
    const labels = { default: { name: 'someone@example.com' }, defaultProfile: 'w', profiles: { w: { name: 'Work' }, p: { name: 'Personal' } } } as unknown as Parameters<typeof connectorAccount>[1]; const none = { ...labels, defaultProfile: undefined };
    expect(connectorAccount({ engine: 'claude' }, labels)).toEqual({ id: 'w', name: 'Work' }); expect(connectorAccount({ engine: 'claude' }, none)).toEqual({ id: 'default-claude', name: 'Default' }); expect(connectorAccount({ engine: 'codex' }, labels)).toEqual({ id: 'default-codex', name: 'Default' }); expect(connectorAccount({ engine: 'codex', accountProfileId: 'p' }, labels)).toEqual({ id: 'p', name: 'Personal' });
    for (const config of [undefined, { engine: 'shell' }, { engine: 'claude', accountProfileId: 'removed' }]) expect(connectorAccount(config, labels)).toBeNull();
    const profiles = [{ id: 'w', name: 'Work' }, { id: 'p', name: 'Personal', provider: 'codex' as const }]; const ids = (on: string[], given = labels) => connectorAccounts(profiles, given, (engine) => on.includes(engine)).map((item) => `${item.id} ${item.agent}`);
    expect(ids(['claude', 'codex', 'gemini'])).toEqual(['w Claude Code', 'default-codex Codex', 'p Codex', 'default-gemini Gemini CLI']); expect(ids(['claude'], none)).toEqual(['default-claude Claude Code', 'w Claude Code']); expect(JSON.stringify(connectorAccounts(profiles, labels, () => true))).not.toContain('@');
  });
  it('takes a Round Table as one channel: any seat’s wait, work and highest level, and a custom seat makes it one', () => {
    expect(connectorChannels(facts())).toEqual([{ sessionId: 'a', run: 'r', number: 1, name: 'A', engine: 'claude', agent: 'Claude Code', directory: '/p', account: { id: 'default-claude', name: 'Default' }, accounts: ['default-claude', 'p1'], chat: false, waiting: false, working: false, level: 'ask' }]);
    const alone = { all: [{ id: 'a', engine: 'claude' }] }; expect(connectorChannels(facts(alone))[0].chat).toBe(true); expect(connectorChannels(facts({ ...alone, table: () => true }))[0].chat).toBe(false);
    expect(connectorChannels(facts({ waiting: (id) => id === 'seat', working: (id) => id === 'seat', levels: (id) => id === 'seat' ? ['edits', 'full'] : ['auto'] }))[0]).toMatchObject({ waiting: true, working: true, level: 'full' });
    expect(connectorChannels(facts({ ...alone, chat: () => false }))[0].chat).toBe(false); for (const engine of ['custom', 'shell']) expect(connectorChannels(facts({ all: [{ id: 'a', engine: 'claude' }, { id: 'seat', engine, seatedAt: 'a' }] }))[0]).toMatchObject({ engine, directory: null });
  });
});
