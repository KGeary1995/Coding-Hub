import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunReference, RunningSession } from '../../../shared/ipc';
import type { ChannelControl, LinkedComputerEvent } from '../../../shared/remote';
import type { AgentLook } from '../../../shared/agent-look';
import type { RemoteBotChat } from '../../../shared/bot-chat';
import { channelChangeSchema, RemoteServer, type RemoteHost } from './remote-server';
import { INPUT_TIMEOUT, LINK_LIMIT, LinkFailed, LinkedComputers, connectionError, isOldTrace, linkableAddress, siblingOrigin, tailnetOf } from './linked-computers';
import { HubError } from '../cli/engine-adapter';
import { ChatReplayBuffer } from './chat-replay';
import { save } from '../workbench/local-store';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
// The computers here are Traces on this one computer, reached on loopback; Trace itself never takes such an address from Drive.
beforeEach(() => { LinkedComputers.loopback = true; });
const until = async (check: () => boolean, what: string) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); if (!check()) throw new Error('Timed out waiting for ' + what); };
const temporary = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true })); return root; };

/** A computer's remote with one running Claude channel, standing in for Trace on the other computer. */
async function computer(id: string, name: string, sessionId: string, idle?: { seconds: number }, screen?: { locked: boolean | null }, agents?: RemoteHost['agents'], agent?: AgentLook) {
  const running: RunningSession[] = [{ sessionId, runId: 'run-' + sessionId, pid: 1, cwd: '/p', engine: 'claude' }];
  const writes: { reference: RunReference; data: string }[] = []; const controls: { sessionId: string; control: ChannelControl }[] = []; const adds: string[] = [];
  const size = { cols: 100, rows: 30 }; const sizes: string[] = []; const images: { reference: RunReference; image: Buffer }[] = [];
  const host: RemoteHost = {
    sessions: () => [agent ? { id: sessionId, title: agent.name, engine: 'custom', agent } : { id: sessionId, title: 'Claude Code', engine: 'claude', account: { name: 'Work', tone: 1 } }],
    running: () => running.map((run) => ({ ...run, ...size })),
    resize: (_reference, cols, rows) => { Object.assign(size, { cols, rows }); sizes.push(`${cols}x${rows}`); },
    write: (reference, data) => { writes.push({ reference, data }); },
    control: async (target, control) => { controls.push({ sessionId: target, control }); },
    add: async (engine, chat, like, agent) => { adds.push(`${chat && agent ? 'chat ' : ''}${agent ? `${engine}:${agent}` : engine}${like ? `@${like}` : ''}`); },
    runContext: (runId) => runId === 'run-' + sessionId ? { used: 300000, lastReply: '2026-12-19T07:00:00.000Z' } : null,
    pasteImage: async (reference, image) => { images.push({ reference, image }); },
    ...(idle ? { idleSeconds: () => idle.seconds } : {}),
    ...(screen ? { screenLocked: () => screen.locked } : {}),
    ...(agents ? { agents } : {}),
  };
  const server = new RemoteServer(temporary(), host, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
  server.identity = { id, name }; await server.setEnabled(true);
  return { server, writes, controls, adds, sizes, images, url: `http://127.0.0.1:${server.address}/` };
}
async function phoneToken(server: RemoteServer) {
  const code = server.pair('phone').pairing!.code;
  return (await (await fetch(`http://127.0.0.1:${server.address}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string }).token;
}
/** A phone that may start and stop agents, so it may type and chat (a watch-only phone may not). */
async function runningPhone(server: RemoteServer) { const token = await phoneToken(server); server.setCanRun(server.status().devices.filter((device) => device.kind === 'phone').at(-1)!.id, true); return token; }

const PC = '11111111-1111-4111-8111-111111111111'; const MAC = '22222222-2222-4222-8222-222222222222';

describe('linked computers', () => {
  it('reads which of another computer’s bots wait for the person with one small read of its own, and has none from a Trace that cannot say', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host;
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    host.botAsks = () => [{ botId: 'b1', name: 'Vera', team: 'Coding-Hub', asks: 'Wants to keep a lesson'.padEnd(500, '.') }, { botId: 'b2', name: 'Gem', asks: 'A routine needs a new secret' }];
    const asks = await mac.botAsks(PC); expect(asks.map((item) => [item.name, item.team, item.asks.length])).toEqual([['Vera', 'Coding-Hub', 300], ['Gem', undefined, 28]]);
    host.botAsks = () => [{ nope: true }] as never; await expect(mac.botAsks(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    delete host.botAsks; await expect(mac.botAsks(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }); expect(await mac.botAsks(PC)).toEqual([]);
  });
  it('asks a linked computer for the key of the encrypted notes, and says plainly when it has none or its Trace is too old', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host; const key = Buffer.alloc(32, 9); const id = '0123456789abcdef';
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    await expect(mac.memoryKey(PC, id)).rejects.toThrow('Obsidian-Halo does not have that key.');
    host.memoryKey = async (wanted) => wanted === id ? key : null; expect((await mac.memoryKey(PC, id)).equals(key)).toBe(true);
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(mac.memoryKey(PC, id)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to get the key from it.' });
  });
  it('reads another computer’s running bot chats for its tab with one small read: names and a team’s name only, a chat that is a channel left out (docs/bots.md, section 24)', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host;
    const chat = (botId: string, name: string | undefined, more: Partial<RemoteBotChat>): RemoteBotChat => ({ botId, sessionId: `chat-${botId}`, running: true, runId: 'r', busy: false, waiting: null, workspace: false, queued: 0, engine: 'claude', ...(name ? { name } : {}), ...more });
    // Its whole list of bots (their pictures, a read of each one's lessons) is never asked for.
    let lists = 0; host.bots = () => { lists++; return { pausedAll: false, bots: [] }; };
    host.botChatList = () => [chat('b1', 'Vera', { team: 'Coding-Hub', waiting: 'x'.repeat(500) }), chat('b2', 'Scout', { team: 'Coding-Hub', busy: true }), chat('b3', 'Solo', {}), chat('b4', 'Tile', { workspace: true }), chat('b5', 'Idle', { running: false, runId: null })];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const paths: string[] = []; const real = (mac as unknown as { fetcher: typeof fetch }).fetcher; (mac as unknown as { fetcher: typeof fetch }).fetcher = async (input, init) => { paths.push(new URL(String(input)).pathname); return real(input, init); };
    // Running and hosted there only: one still a channel is among its channels already, and a stopped one is left out.
    expect(await mac.botChats(PC)).toEqual({ bots: 5, running: [{ botId: 'b1', name: 'Vera', team: 'Coding-Hub', busy: false, waiting: 'x'.repeat(300) }, { botId: 'b2', name: 'Scout', team: 'Coding-Hub', busy: true, waiting: null }, { botId: 'b3', name: 'Solo', busy: false, waiting: null }] });
    expect(paths).toEqual(['/api/bot-chats']); expect(lists).toBe(0);
    // Nothing is added to its channels: the tab's tiles, and what this computer passes on to its phones, are as before.
    expect(mac.channels().map((item) => item.sessionId)).toEqual(['pc-1']);
    // An earlier Trace there names no chat's bot: nothing is said of them, rather than chats with no names. One that sends something else is refused in words.
    host.botChatList = () => [chat('b1', undefined, {})]; expect(await mac.botChats(PC)).toEqual({ bots: 0, running: [] });
    host.botChatList = () => [{ nope: true }] as never; await expect(mac.botChats(PC)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent a list of bots’ chats Trace could not read.' });
    // A computer that cannot show its bots' chats answers so; one before bots' chats says to update it.
    delete host.botChatList; await expect(mac.botChats(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }); await expect(mac.botChats(PC)).rejects.toMatchObject({ code: 'LINK_OLD' });
  });

  it('offers the custom agents turned on there, and adds a channel for one (docs/custom-agents.md)', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1', undefined, undefined, () => [{ id: 'aider', name: 'Aider', color: '#7c9cff', initials: 'AI' }]);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.agents(PC)).toEqual([{ id: 'aider', name: 'Aider', color: '#7c9cff', initials: 'AI' }]);
    await mac.add(PC, 'custom', false, 'aider'); expect(pc.adds).toEqual(['custom:aider']);
    // One not turned on there is refused by that computer.
    await expect(mac.add(PC, 'custom', false, 'goose')).rejects.toMatchObject({ message: expect.stringContaining('not turned on') });
  });
  it('adds a chat there for an agent that is a chat only (Strata)', async () => {
    const strata = { id: 'strata', name: 'Strata', color: '#5fb3a1', initials: 'ST', chat: true as const, chatOnly: true as const };
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1', undefined, undefined, () => [strata]);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.agents(PC)).toEqual([strata]);
    await mac.add(PC, 'custom', true, 'strata'); expect(pc.adds).toEqual(['chat custom:strata']);
  });
  it('shows a custom agent’s channel there, with how its agent looks', async () => {
    const aider = { id: 'aider', name: 'Aider', color: '#7c9cff', initials: 'AI' };
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1', undefined, undefined, undefined, aider);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code);
    await until(() => mac.status()[0].connected && mac.status()[0].channels.length === 1, 'the custom channel');
    expect(mac.status()[0].channels[0]).toMatchObject({ sessionId: 'pc-1', engine: 'custom', agent: aider });
  });
  it('offers no custom agents from a computer that has none to offer', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code); expect(await mac.agents(PC)).toEqual([]);
  });
  it("lists that computer's conversations and resumes one there, refusing a list it cannot read", async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const resumed: string[] = [];
    const host = (pc.server as unknown as { host: RemoteHost }).host;
    host.history = async () => [{ key: 'claude:abc', id: 'abc', engine: 'claude', directory: 'C:\\Users\\k\\Coding-Hub', title: 'x'.repeat(400), modifiedAt: '2026-11-24T20:00:00.000Z' },
      { key: 'codex:def', id: 'def', engine: 'codex', directory: null, title: 'Fix sync', label: 'Named here', modifiedAt: '2026-11-23T20:00:00.000Z' }];
    host.resume = async (key) => { if (key !== 'claude:abc' && key !== 'codex:def') throw new Error('unknown'); resumed.push(key); };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const items = await mac.history(PC);
    expect(items.map((item) => [item.key, item.engine, item.folder, item.title.length])).toEqual([['claude:abc', 'claude', 'Coding-Hub', 300], ['codex:def', 'codex', '', 10]]);
    expect(items[1].title).toBe('Named here');
    await mac.resumeHistory(PC, 'codex:def'); expect(resumed).toEqual(['codex:def']);
    // A list that is not one (a newer or broken Trace there) is refused, not shown.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify([{ key: '', engine: 'aider' }]), { status: 200 });
    await expect(mac.history(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // A Trace there without these routes says to update it.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(mac.history(PC)).rejects.toMatchObject({ code: 'LINK_OLD' }); await expect(mac.resumeHistory(PC, 'codex:def')).rejects.toMatchObject({ code: 'LINK_OLD' });
    // Only the status says so: a 404 with any words is an old Trace; "not found" in another answer's words is that answer, said as it is.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Gone.' }), { status: 404 });
    await expect(mac.history(PC)).rejects.toMatchObject({ code: 'LINK_OLD' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Conversation not found.' }), { status: 400 });
    await expect(mac.resumeHistory(PC, 'codex:def')).rejects.toMatchObject({ code: 'LINK_FAILED', status: 400, message: 'Conversation not found.' });
  });
  it("reads and changes a channel's settings there, as its phones that may start agents do, refusing what it cannot read", async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const changes: unknown[] = [];
    const host = (pc.server as unknown as { host: RemoteHost }).host;
    let now = { sessionId: 'pc-1', title: 'Claude Code', engine: 'claude' as const, chat: false, running: false, permissions: 'edits' as const, model: 'claude-opus-5-5', models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-fable-5-2', name: 'Fable 5.2' }] };
    host.channelSettings = async (sessionId) => sessionId === 'pc-1' ? now : null;
    host.changeChannel = async (change) => { changes.push(change); now = { ...now, ...change } as typeof now; };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.settings(PC, 'pc-1')).toMatchObject({ title: 'Claude Code', permissions: 'edits', model: 'claude-opus-5-5' });
    // A linked computer's key may change them: it may always start and stop channels there.
    expect(await mac.changeSettings(PC, { sessionId: 'pc-1', title: 'Review', permissions: 'ask', model: 'claude-fable-5-2' })).toMatchObject({ title: 'Review', permissions: 'ask', model: 'claude-fable-5-2' });
    expect(changes).toEqual([{ sessionId: 'pc-1', title: 'Review', permissions: 'ask', model: 'claude-fable-5-2' }]);
    // That computer refuses one of another computer's channels, or one it does not have.
    await expect(mac.settings(PC, 'not-here')).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // Settings that are not settings (a broken or newer Trace there) are refused, not shown.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ sessionId: 'pc-1', title: 'x', engine: 'aider' }), { status: 200 });
    await expect(mac.settings(PC, 'pc-1')).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // A Trace there before 1.27 says to update it.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(mac.settings(PC, 'pc-1')).rejects.toMatchObject({ code: 'LINK_OLD', message: expect.stringContaining('Obsidian-Halo') });
    await expect(mac.changeSettings(PC, { sessionId: 'pc-1', title: 'x' })).rejects.toMatchObject({ code: 'LINK_OLD' });
  });
  it('changes an added agent’s channel there to a model with @ and +, from this window and from a phone of this computer, and no other agent’s', async () => {
    const pc = await computer(PC, 'Studio-PC', 'own'); const host = (pc.server as unknown as { host: RemoteHost }).host; const changes: unknown[] = []; const model = 'vendor/big+fast@1';
    const engines = ['custom', 'claude', 'codex', 'gemini'] as const; host.sessions = () => engines.map((engine) => ({ id: engine, title: engine, engine })); host.running = () => [];
    host.channelSettings = async (sessionId) => ({ sessionId, title: sessionId, engine: sessionId as typeof engines[number], chat: true, running: false, model, models: [] }); host.changeChannel = async (change) => { changes.push(change); };
    const here = new RemoteServer(temporary(), { sessions: () => [], running: () => [], write: () => {}, channelSettings: async () => null, changeChannel: async () => {} }, 0, '', async () => 'sent'); cleanup.push(() => here.stop()); await here.setEnabled(true);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Studio-PC', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => here.relayChanged() }); cleanup.push(() => mac.stop()); here.setRelay(mac); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    await until(() => here.channels('phone').some((channel) => channel.sessionId === 'custom'), 'the linked channels');
    // This window's request, as main.ts reads it (`linked-change`), then sent on.
    const change = channelChangeSchema.parse({ sessionId: 'custom', model }); expect(await mac.changeSettings(PC, change)).toMatchObject({ model }); expect(changes.splice(0)).toEqual([change]);
    const token = await runningPhone(here); const ask = async (sessionId: string, name = model) => (await fetch(`http://127.0.0.1:${here.address}/api/channel-settings`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, model: name }) })).status;
    expect(await ask('custom')).toBe(200); expect(changes.splice(0)).toEqual([change]); expect(await ask('custom', '--bad')).toBe(400);
    for (const sessionId of ['claude', 'codex', 'gemini']) { await expect(mac.changeSettings(PC, { sessionId, model }), sessionId).rejects.toMatchObject({ code: 'LINK_FAILED', status: 400 }); expect(await ask(sessionId), sessionId).toBe(400); }
    for (const bad of ['--bad', 'two words', 'a@1 ']) expect(channelChangeSchema.safeParse({ sessionId: 'custom', model: bad }).success, bad).toBe(false); expect(changes).toEqual([]);
  });
  it.each(['claude', 'codex', 'gemini'] as const)('lists the models a new %s chat there can start with, and says to update a Trace that cannot', async (engine) => {
    const pc = await computer(PC, 'Studio-PC', 'pc-1'); const asked: unknown[] = []; const host = (pc.server as unknown as { host: RemoteHost }).host; const list = { models: [{ id: 'one', name: 'One', efforts: ['low', 'high'] }], defaults: { model: 'one' } };
    host.projects = () => [{ directory: '/pc/app', name: 'app', open: true }]; host.startModels = async (request) => { asked.push(request); return list; };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Studio-PC', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }); cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.startModels(PC, engine)).toEqual(list); expect(await mac.startModels(PC, engine, '/pc/app')).toEqual(list); expect(asked).toEqual([{ engine }, { engine, directory: '/pc/app' }]);
    const answers = (body: unknown, status = 200) => { (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify(body), { status }); };
    answers({ models: [], unlisted: true }); expect(await mac.startModels(PC, engine)).toEqual({ models: [], unlisted: true });
    answers({ models: 'none' }); await expect(mac.startModels(PC, engine)).rejects.toMatchObject({ code: 'LINK_FAILED' }); answers({ error: 'Not found.' }, 404); await expect(mac.startModels(PC, engine)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Studio-PC to choose the model before a chat starts there.' });
  });
  it('opens Trace on a computer where it is closed, through its screen service, and says why when it cannot', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const asked: { url: string; auth: string | null }[] = [];
    const answer = (status: number, body: unknown) => { (mac as unknown as { fetcher: unknown }).fetcher = async (input: string | URL, init?: RequestInit) => { asked.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') }); return new Response(JSON.stringify(body), { status }); }; };
    answer(200, { ok: true }); await mac.openTrace(PC);
    expect(asked[0].url).toBe(new URL('api/screen/open-trace', pc.url).toString()); expect(asked[0].auth).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/);
    // Nothing answers there (a Mac, sharing off, asleep), an older Trace, a refusal with its reason, a removed link.
    answer(502, {}); await expect(mac.openTrace(PC)).rejects.toMatchObject({ code: 'OPEN_UNAVAILABLE', message: expect.stringContaining('Let my other computers start Trace here') });
    answer(404, { error: 'Not found.' }); await expect(mac.openTrace(PC)).rejects.toMatchObject({ code: 'LINK_OLD' });
    answer(403, { error: 'Share this screen is off on Obsidian-Halo, so Trace can\'t be opened from here.' }); await expect(mac.openTrace(PC)).rejects.toMatchObject({ code: 'OPEN_REFUSED', message: expect.stringContaining('Share this screen is off') });
    answer(401, {}); await expect(mac.openTrace(PC)).rejects.toMatchObject({ code: 'LINK_REVOKED' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => { throw new TypeError('fetch failed'); }; await expect(mac.openTrace(PC)).rejects.toMatchObject({ code: 'LINK_UNREACHABLE' });
  });
  it('restarts and updates Trace there, checks what comes back, and falls back to the older Update', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const asked: { path: string; body?: string }[] = []; const routes: Record<string, { status: number; body: unknown }> = {};
    (mac as unknown as { fetcher: unknown }).fetcher = async (input: string | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname; asked.push({ path, ...(init?.body ? { body: String(init.body) } : {}) });
      const route = routes[path] ?? { status: 404, body: { error: 'Not found.' } }; return new Response(JSON.stringify(route.body), { status: route.status });
    };
    const status = { version: '1.61.0', platform: 'darwin', running: 1, kept: 1, update: { phase: 'idle', availableVersion: null, progress: null, message: 'Ready.', canUpdate: true, note: null } };
    routes['/api/trace-status'] = { status: 200, body: { ...status, extra: 'dropped' } }; expect(await mac.traceStatus(PC)).toEqual(status);
    // Whether an update there stops its kept channels: kept when said, absent from an earlier Trace.
    routes['/api/trace-status'] = { status: 200, body: { ...status, keptStop: false } }; expect(await mac.traceStatus(PC)).toEqual({ ...status, keptStop: false });
    routes['/api/trace-status'] = { status: 200, body: { ...status, running: -1 } }; await expect(mac.traceStatus(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    routes['/api/trace-restart'] = { status: 200, body: { message: 'Restarting Trace there.' } }; expect(await mac.restart(PC)).toEqual({ message: 'Restarting Trace there.' });
    routes['/api/trace-update'] = { status: 200, body: { state: 'refused', reason: 'kept', version: '1.62.0', message: 'Kept.' } }; expect(await mac.traceUpdate(PC)).toMatchObject({ state: 'refused', reason: 'kept' });
    await mac.traceUpdate(PC, true); expect(asked.filter((item) => item.path === '/api/trace-update').map((item) => item.body)).toEqual(['{}', '{"stopKept":true}']);
    routes['/api/trace-update'] = { status: 200, body: { state: 'rebooting', version: null, message: 'x' } }; await expect(mac.traceUpdate(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // A Trace there from 1.63.1 or before: no status (null), no restart, and the older Update, which answers once it has downloaded.
    for (const path of ['/api/trace-status', '/api/trace-restart', '/api/trace-update']) delete routes[path];
    expect(await mac.traceStatus(PC)).toBeNull(); await expect(mac.restart(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to restart it from here.' });
    routes['/api/update'] = { status: 200, body: { message: 'Installing Trace 1.61.0 there.' } }; expect(await mac.traceUpdate(PC)).toEqual({ state: 'installing', version: null, message: 'Installing Trace 1.61.0 there.' });
    routes['/api/trace-restart'] = { status: 409, body: { error: 'Something is running there.' } }; await expect(mac.restart(PC)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Something is running there.' });
  });
  it('connects again at once when this computer wakes from sleep (1.35.1)', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }, { id: MAC, name: 'MacBook', url: null }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await mac.link(PC, pc.server.pair('computer').pairing!.code); await until(() => mac.status()[0].connected, 'the first stream');
    const streams = () => (pc.server as unknown as { streams: Set<unknown> }).streams; const first = [...streams()];
    // Woken: the old stream is dropped and a new one opened well inside the 2 s retry delay.
    const woke = Date.now(); mac.resumed();
    await until(() => mac.status()[0].connected && [...streams()].some((stream) => !first.includes(stream)), 'a new stream after waking');
    expect(Date.now() - woke).toBeLessThan(1500);
  });
  it('links with a computer code, follows every channel, types, and starts and stops channels there', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const events: LinkedComputerEvent[] = []; const relayed: string[] = [];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }, { id: MAC, name: 'MacBook', url: null }], (event) => events.push(event),
      { output: (_s, _r, data) => relayed.push(data), resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    // This computer is not offered as something to link to.
    expect(mac.status().map((item) => item.id)).toEqual([PC]);

    // A phone's code is refused: it would give a key that cannot start or stop anything.
    await expect(mac.link(PC, pc.server.pair('phone').pairing!.code)).rejects.toMatchObject({ code: 'LINK_PHONE_CODE' });
    await expect(mac.link(PC, 'WRONGCODE1')).rejects.toMatchObject({ code: 'LINK_REFUSED' });
    const status = await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(status[0]).toMatchObject({ id: PC, linked: true });
    expect(pc.server.status().devices).toEqual([expect.objectContaining({ name: 'MacBook', kind: 'computer' })]);
    await until(() => mac.status()[0].connected && mac.status()[0].channels.length === 1, 'the stream');
    // With whose account it runs on there, so its tile here can say personal or work.
    expect(mac.status()[0].channels[0]).toMatchObject({ sessionId: 'pc-1', running: true, computer: { id: PC, name: 'Obsidian-Halo' }, account: { name: 'Work', tone: 1 } });

    // With the computer's tab closed, its output still reaches phones but not the desktop window.
    pc.server.onSessionEvent({ type: 'data', sessionId: 'pc-1', runId: 'run-pc-1', data: 'before the tab opened' });
    await until(() => relayed.includes('before the tab opened'), 'relayed output');
    expect(events.some((event) => event.type === 'output')).toBe(false);
    mac.watch(PC);
    pc.server.onSessionEvent({ type: 'data', sessionId: 'pc-1', runId: 'run-pc-1', data: 'hello from the PC' });
    await until(() => events.some((event) => event.type === 'output' && event.data === 'hello from the PC'), 'output');
    expect(relayed).toEqual(['before the tab opened', 'hello from the PC']);

    await mac.input(PC, 'pc-1', 'run-pc-1', 'y\r');
    expect(pc.writes).toEqual([{ reference: { sessionId: 'pc-1', runId: 'run-pc-1' }, data: 'y\r' }]);
    await mac.control(PC, 'pc-1', 'restart');
    expect(pc.controls).toEqual([{ sessionId: 'pc-1', control: 'restart' }]);
    // + Channel on the PC's tab adds the channel on the PC, in its own workspace.
    await mac.add(PC, 'codex'); expect(pc.adds).toEqual(['codex']);
    // A Round Table's other agent opens in the same folder as the chat it joins (`like`), and a chat's context size is read from there.
    await mac.add(PC, 'codex', true, undefined, undefined, 'pc-1'); expect(pc.adds).toEqual(['codex', 'codex@pc-1']);
    expect(await mac.runContext(PC, 'pc-1')).toEqual({ used: 300000, lastReply: '2026-12-19T07:00:00.000Z' }); await expect(mac.runContext(PC, 'not-a-channel')).rejects.toMatchObject({ code: 'LINK_FAILED' });
    await expect(mac.control(PC, 'not-a-channel', 'stop')).rejects.toMatchObject({ code: 'LINK_FAILED' });

    // The desktop opening the tab gets the screen as it is now.
    events.length = 0; mac.watch(PC);
    await until(() => events.some((event) => event.type === 'replay'), 'the replay');
    expect(events.find((event) => event.type === 'replay')).toMatchObject({ sessionId: 'pc-1', runId: 'run-pc-1', cols: 100, rows: 30 });

    // Unlinking removes the key on both computers.
    await mac.unlink(PC);
    expect(mac.status()[0]).toMatchObject({ linked: false, connected: false });
    expect(pc.server.status().devices).toEqual([]);
  });

  it('lets a phone paired with one computer see and type into the other computer’s channels, and never relays back', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1');
    const link = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {},
      { output: (sessionId, runId, data) => mac.server.relayOutput(sessionId, runId, data), resize: (sessionId, runId, cols, rows) => mac.server.relayResize(sessionId, runId, cols, rows), changed: () => mac.server.relayChanged() });
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code);
    await until(() => link.channels().length === 1, 'the PC channels');

    const phone = await runningPhone(mac.server);
    const channels = await (await fetch(`${mac.url}api/channels`, { headers: { Authorization: `Bearer ${phone}` } })).json() as { sessionId: string; computer?: { name: string } }[];
    expect(channels.map((channel) => [channel.sessionId, channel.computer?.name ?? null])).toEqual([['mac-1', 'MacBook'], ['pc-1', 'Obsidian-Halo']]);
    // Typing on the phone into the PC's channel goes through the Mac to the PC.
    const typed = await fetch(`${mac.url}api/input`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'pc-1', runId: 'run-pc-1', data: 'n' }) });
    expect(typed.status).toBe(200); expect(pc.writes.map((write) => write.data)).toEqual(['n']); expect(mac.writes).toEqual([]);
    // A watch-only phone of the Mac types into neither computer's channels: the Mac refuses it before relaying.
    mac.server.setCanRun(mac.server.status().devices.find((device) => device.kind === 'phone')!.id, false);
    const watching = await fetch(`${mac.url}api/input`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'pc-1', runId: 'run-pc-1', data: 'y' }) });
    expect(watching.status).toBe(403); expect(pc.writes.map((write) => write.data)).toEqual(['n']);
    // Nor can a phone without that permission start or stop channels, or follow every channel at once.
    expect((await fetch(`${mac.url}api/control`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'mac-1', control: 'stop' }) })).status).toBe(403);
    expect((await fetch(`${mac.url}api/stream?all=1`, { headers: { Authorization: `Bearer ${phone}` } })).status).toBe(403);
    // What the Mac gives a linked computer holds only its own channels, so nothing loops back to the PC.
    expect(mac.server.channels('computer').map((channel) => channel.sessionId)).toEqual(['mac-1']);
  });

  it('shares Done: the other computer’s tab and phones see it, and looking at it here or on a phone clears it there; an older Trace there is left as it is', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1'); const cleared: string[] = []; pc.server.onSeen = (sessionId) => cleared.push(sessionId);
    const link = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => mac.server.relayChanged() });
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    pc.server.setDone(['pc-1']); await until(() => link.status()[0].channels[0]?.done === true, 'Done on the tab');
    // The tab here: looking at the tile clears it on the PC (its window is told, and every device).
    await link.seen(PC, 'pc-1'); expect(cleared).toEqual(['pc-1']); await until(() => link.status()[0].channels[0]?.done === undefined, 'Done cleared on the tab');
    // A phone of the Mac looking at the PC's channel: through the Mac to the PC.
    pc.server.setDone(['pc-1']); await until(() => link.channels()[0]?.done === true, 'Done again');
    const phone = await phoneToken(mac.server);
    const answer = await fetch(`${mac.url}api/seen`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'pc-1' }) });
    expect(answer.status).toBe(200); expect(cleared).toEqual(['pc-1', 'pc-1']);
    // A Trace there before seen state answers 404: nothing to clear, and no error for the person.
    (link as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(link.seen(PC, 'pc-1')).resolves.toBeUndefined();
  });

  it('gives a phone on one computer its own key to the other, so it can reach that one directly when the first is off', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1');
    const link = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => mac.server.relayChanged() });
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    const phone = await phoneToken(mac.server); const auth = { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' };
    expect(await (await fetch(`${mac.url}api/computers`, { headers: auth })).json()).toMatchObject({ self: { id: MAC, name: 'MacBook' }, others: [{ id: PC, name: 'Obsidian-Halo' }] });
    const first = await (await fetch(`${mac.url}api/computer-key`, { method: 'POST', headers: auth, body: JSON.stringify({ id: PC }) })).json() as { id: string; url: string; token: string };
    expect(first).toMatchObject({ id: PC, name: 'Obsidian-Halo', url: pc.url });
    // Straight to the PC with that key: a phone there, which sees the PC's channels and cannot control them.
    const direct = { Authorization: `Bearer ${first.token}`, 'Content-Type': 'application/json' };
    expect((await (await fetch(`${pc.url}api/channels`, { headers: direct })).json() as { sessionId: string }[]).map((channel) => channel.sessionId)).toEqual(['pc-1']);
    expect((await fetch(`${pc.url}api/control`, { method: 'POST', headers: direct, body: JSON.stringify({ sessionId: 'pc-1', control: 'stop' }) })).status).toBe(403);
    expect(pc.server.status().devices.find((device) => device.kind === 'phone')?.name).toBe('Phone (through MacBook)');
    // Asking again replaces that key rather than piling up keys on the PC.
    const second = await (await fetch(`${mac.url}api/computer-key`, { method: 'POST', headers: auth, body: JSON.stringify({ id: PC }) })).json() as { token: string };
    expect((await fetch(`${pc.url}api/channels`, { headers: direct })).status).toBe(401);
    expect((await fetch(`${pc.url}api/channels`, { headers: { Authorization: `Bearer ${second.token}` } })).status).toBe(200);
    expect(pc.server.status().devices.filter((device) => device.kind === 'phone')).toHaveLength(1);
    // A linked computer cannot use the phone route, and a phone cannot use the computer route.
    expect((await fetch(`${mac.url}api/phone-key`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'x', relayKey: 'y' }) })).status).toBe(403);
    expect((await fetch(`${mac.url}api/phone-key/revoke`, { method: 'POST', headers: auth, body: JSON.stringify({ relayKey: 'y' }) })).status).toBe(403);
  });

  it('withdraws the keys a phone got on linked computers when it is removed, or its computer is unlinked', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1');
    const link = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => mac.server.relayChanged() });
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    const keyOnPc = async () => { const phone = await phoneToken(mac.server); const auth = { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }; return (await (await fetch(`${mac.url}api/computer-key`, { method: 'POST', headers: auth, body: JSON.stringify({ id: PC }) })).json() as { token: string }).token; };
    const works = async (token: string) => (await fetch(`${pc.url}api/channels`, { headers: { Authorization: `Bearer ${token}` } })).status === 200;
    // Removing the phone on the Mac (lost, replaced) also stops the key the PC gave it.
    const lost = await keyOnPc(); expect(await works(lost)).toBe(true);
    const phoneId = mac.server.status().devices.find((device) => device.kind === 'phone')!.id; mac.server.revoke(phoneId);
    for (let i = 0; i < 100 && await works(lost); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await works(lost)).toBe(false);
    // Unlinking the Mac from the PC (from either side) takes every key the PC gave the Mac's phones with it.
    const kept = await keyOnPc(); expect(await works(kept)).toBe(true);
    const macOnPc = pc.server.status().devices.find((device) => device.kind === 'computer')!.id; pc.server.revoke(macOnPc);
    expect(await works(kept)).toBe(false); expect(pc.server.status().devices).toEqual([]);
  });

  it('hands the key back when the address answers as a different computer', async () => {
    const pc = await computer('33333333-3333-4333-8333-333333333333', 'Other', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop());
    await expect(mac.link(PC, pc.server.pair('computer').pairing!.code)).rejects.toMatchObject({ code: 'LINK_MISMATCH' });
    expect(pc.server.status().devices).toEqual([]); expect(mac.status()[0]).toMatchObject({ linked: false });
  });

  it("passes a phone's force through to the other computer and returns whether it was held", async () => {
    const idle = { seconds: 5 }; const pc = await computer(PC, 'Obsidian-Halo', 'pc-1', idle);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code); await until(() => mac.channels().length === 1, 'the PC channels');
    expect(await mac.size('pc-1', 'run-pc-1', { cols: 44, rows: 30 })).toEqual({ held: false }); expect(pc.sizes).toEqual([]);
    expect(await mac.size('pc-1', 'run-pc-1', { cols: 44, rows: 30 }, true)).toEqual({ held: true }); expect(pc.sizes).toEqual(['44x30']);
  });

  it("sends a removed phone's revocation to a linked computer that was off, when it connects again", async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1'); const root = temporary(); let off = true;
    const fetcher = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => off && String(input).includes('phone-key/revoke') ? Promise.reject(new TypeError('off')) : fetch(input, init)) as typeof fetch;
    const make = () => new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }, fetcher);
    const link = make(); cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    const phone = await phoneToken(mac.server); const key = (await (await fetch(`${mac.url}api/computer-key`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: PC }) })).json() as { token: string }).token;
    const works = async () => (await fetch(`${pc.url}api/channels`, { headers: { Authorization: `Bearer ${key}` } })).status === 200;
    const phoneId = mac.server.status().devices.find((device) => device.kind === 'phone')!.id; mac.server.revoke(phoneId);
    const owed = () => fs.existsSync(path.join(root, 'linked-revocations.json')) ? fs.readFileSync(path.join(root, 'linked-revocations.json'), 'utf8') : '';
    await until(() => owed().includes(phoneId), 'the revocation to be kept'); expect(await works()).toBe(true); expect(owed()).not.toContain(key);
    // The computer is back: Trace on this one restarts (or reconnects), and the key is withdrawn and the entry cleared.
    link.stop(); off = false; const again = make(); cleanup.push(() => again.stop()); again.start();
    await until(() => !owed().includes(phoneId), 'the revocation to be sent'); expect(await works()).toBe(false);
  });

  it('takes a computer that is not linked off the list, across restarts, until it is put back or linked again', async () => {
    const pc = await computer(PC, 'Old-Laptop', 'pc-1'); const root = temporary();
    const trace = () => { const made = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Old-Laptop', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }); cleanup.push(() => made.stop()); return made; };
    const mac = trace(); expect(mac.status()).toMatchObject([{ id: PC, linked: false }]); expect(mac.status()[0].hidden).toBeUndefined();
    // Its address is still in Drive and it still answers on the tailnet: neither brings it back.
    expect(mac.hide(PC, true)).toMatchObject([{ id: PC, hidden: true }]); await mac.discover(); expect(mac.status()[0].hidden).toBe(true); expect(trace().status()[0].hidden).toBe(true);
    expect(mac.hide(PC, false)[0].hidden).toBeUndefined();
    // Linking says it is wanted again, so unlinking it later leaves it listed; a linked one is not hidden.
    mac.hide(PC, true); await mac.link(PC, pc.server.pair('computer').pairing!.code); expect(mac.status()[0]).toMatchObject({ linked: true }); expect(mac.status()[0].hidden).toBeUndefined();
    expect(() => mac.hide(PC, true)).toThrow(/Unlink it first/); await mac.unlink(PC); expect(mac.status()[0]).toMatchObject({ linked: false }); expect(mac.status()[0].hidden).toBeUndefined();
    // A damaged list hides nothing, and stops nothing.
    fs.writeFileSync(path.join(root, 'linked-hidden.json'), '{'); expect(mac.status()[0].hidden).toBeUndefined();
  });
  it('tells a computer unlinked while it was off once it answers, keeping what it is owed until then', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1'); const root = temporary(); let off = false;
    const fetcher = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => off ? Promise.reject(new TypeError('off')) : fetch(input, init)) as typeof fetch;
    const link = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }, fetcher);
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code);
    const phone = await phoneToken(mac.server); const key = (await (await fetch(`${mac.url}api/computer-key`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: PC }) })).json() as { token: string }).token;
    const works = async () => (await fetch(`${pc.url}api/channels`, { headers: { Authorization: `Bearer ${key}` } })).status === 200;
    const file = (name: string) => fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), 'utf8') : '';
    // The PC is off: the phone is removed here, then the PC unlinked. Neither reaches it, and both are kept.
    off = true; const phoneId = mac.server.status().devices.find((device) => device.kind === 'phone')!.id; mac.server.revoke(phoneId);
    await until(() => file('linked-revocations.json').includes(phoneId), 'the revocation to be kept');
    await link.unlink(PC); expect(link.status()[0]).toMatchObject({ id: PC, linked: false });
    expect(file('linked-revocations.json')).toContain(phoneId); expect(file('linked-unlinking.json')).toContain(PC); expect(await works()).toBe(true);
    // Back on: the next look for computers tells it, and it forgets this computer and the phone's key.
    off = false; await link.discover();
    await until(() => !file('linked-unlinking.json').includes(PC), 'the unlink to be delivered');
    expect(await works()).toBe(false); expect(pc.server.status().devices).toEqual([]); expect(file('linked-revocations.json')).not.toContain(phoneId);
  });

  it('gives a phone removed here no new key through its own computer, until it is paired again there', async () => {
    const HOME = '55555555-5555-4555-8555-555555555555';
    const home = await computer(HOME, 'Home', 'home-1'); const mac = await computer(MAC, 'MacBook', 'mac-1');
    const fromHome = new LinkedComputers(temporary(), () => ({ id: HOME, name: 'Home' }), () => [{ id: MAC, name: 'MacBook', url: mac.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }); cleanup.push(() => fromHome.stop()); home.server.setRelay(fromHome);
    await fromHome.link(MAC, mac.server.pair('computer').pairing!.code);
    const ask = (token: string) => fetch(`${home.url}api/computer-key`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: MAC }) });
    const phone = await phoneToken(home.server); expect((await ask(phone)).status).toBe(200);
    const passedOn = () => mac.server.status().devices.filter((device) => device.kind === 'phone');
    mac.server.revoke(passedOn()[0].id); expect(passedOn()).toEqual([]);
    // The phone app asks its own computer again by itself: refused there, and said why.
    const refused = await ask(phone); expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'This phone was removed on MacBook. To reach MacBook from it again, pair it again on its own computer.' });
    expect(passedOn()).toEqual([]);
    // Home linked again with a code (a new key, the same computer): still refused.
    await fromHome.link(MAC, mac.server.pair('computer').pairing!.code); expect((await ask(phone)).status).toBe(409);
    // Paired again on its own computer, it is a new phone there, and is passed on.
    const again = await phoneToken(home.server); expect((await ask(again)).status).toBe(200); expect(passedOn()).toHaveLength(1);
  });

  it('removing a phone, or replacing its key, reaches every key derived from it, however many computers it passed through', async () => {
    const HOME = '55555555-5555-4555-8555-555555555555'; const sink = { output: () => {}, resize: () => {}, changed: () => {} };
    const home = await computer(HOME, 'Home', 'home-1'); const mac = await computer(MAC, 'MacBook', 'mac-1'); const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const fromHome = new LinkedComputers(temporary(), () => ({ id: HOME, name: 'Home' }), () => [{ id: MAC, name: 'MacBook', url: mac.url }], () => {}, sink); cleanup.push(() => fromHome.stop()); home.server.setRelay(fromHome);
    const fromMac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, sink); cleanup.push(() => fromMac.stop()); mac.server.setRelay(fromMac);
    await fromHome.link(MAC, mac.server.pair('computer').pairing!.code); await fromMac.link(PC, pc.server.pair('computer').pairing!.code);
    const keyFor = async (url: string, token: string, id: string) => (await (await fetch(`${url}api/computer-key`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })).json() as { token: string }).token;
    const works = async (url: string, token: string) => (await fetch(`${url}api/channels`, { headers: { Authorization: `Bearer ${token}` } })).status === 200;
    const gone = async (url: string, token: string) => { for (let i = 0; i < 200; i++) { if (!await works(url, token)) return true; await new Promise((resolve) => setTimeout(resolve, 10)); } return false; };
    // A phone paired at home gets a key to the Mac through home, and with it one to the PC through the Mac.
    const phone = await phoneToken(home.server); const atMac = await keyFor(home.url, phone, MAC); const atPc = await keyFor(mac.url, atMac, PC);
    expect(await works(mac.url, atMac)).toBe(true); expect(await works(pc.url, atPc)).toBe(true);
    // Its key at the Mac replaced (asked for again): the PC key it got with the old one stops working too.
    const again = await keyFor(home.url, phone, MAC); expect(await gone(pc.url, atPc)).toBe(true); expect(await works(mac.url, again)).toBe(true);
    const atPcAgain = await keyFor(mac.url, again, PC); expect(await works(pc.url, atPcAgain)).toBe(true);
    // Removed at home: its key at the Mac goes, and so does the one the Mac gave on for it at the PC.
    home.server.revoke(home.server.status().devices.find((device) => device.kind === 'phone')!.id);
    expect(await gone(mac.url, again)).toBe(true); expect(await gone(pc.url, atPcAgain)).toBe(true);
    // The home computer removed at the Mac: the phones it passed on go with it, and so do their keys at the PC.
    const second = await phoneToken(home.server); const viaMac = await keyFor(home.url, second, MAC); const viaPc = await keyFor(mac.url, viaMac, PC);
    expect(await works(pc.url, viaPc)).toBe(true);
    mac.server.revoke(mac.server.status().devices.find((device) => device.kind === 'computer')!.id);
    expect(await works(mac.url, viaMac)).toBe(false); expect(await gone(pc.url, viaPc)).toBe(true);
  });

  it('drops a link the other computer removed, offers a code instead, and does not link it again by itself', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const root = temporary();
    const make = () => new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    const link = make(); cleanup.push(() => link.stop());
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    pc.server.revoke(pc.server.status().devices.find((device) => device.kind === 'computer')!.id);
    for (let i = 0; i < 400 && link.status()[0].linked; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(link.status()).toEqual([expect.objectContaining({ id: PC, linked: false, connected: false, error: 'Removed on Obsidian-Halo. Enter a code from Obsidian-Halo to link again.' })]);
    // After a restart the dead key is gone, not retried: the computer is just not linked.
    const restarted = make(); cleanup.push(() => restarted.stop()); restarted.start();
    expect(restarted.status()).toEqual([expect.objectContaining({ id: PC, linked: false })]);
    // A new code links it again straight from that row.
    await restarted.link(PC, pc.server.pair('computer').pairing!.code);
    expect(restarted.status()).toEqual([expect.objectContaining({ id: PC, linked: true, error: null })]);
  });

  it('lets the phone app from the other computer call this one directly, and no other site', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const token = await phoneToken(pc.server);
    pc.server.allowedOrigins = () => ['https://macbook.tail1234.ts.net'];
    const preflight = await fetch(`${pc.url}api/channels`, { method: 'OPTIONS', headers: { Origin: 'https://macbook.tail1234.ts.net', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
    expect(preflight.status).toBe(204); expect(preflight.headers.get('access-control-allow-origin')).toBe('https://macbook.tail1234.ts.net');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');
    const allowed = await fetch(`${pc.url}api/channels`, { headers: { Origin: 'https://macbook.tail1234.ts.net', Authorization: `Bearer ${token}` } });
    expect(allowed.status).toBe(200); expect(allowed.headers.get('access-control-allow-origin')).toBe('https://macbook.tail1234.ts.net');
    expect((await fetch(`${pc.url}api/channels`, { headers: { Origin: 'https://evil.example.com', Authorization: `Bearer ${token}` } })).status).toBe(403);
    // Without a key the other computer's app gets nothing, origin or not.
    expect((await fetch(`${pc.url}api/channels`, { headers: { Origin: 'https://macbook.tail1234.ts.net' } })).status).toBe(401);
  });

  it('draws a channel at the phone’s size while the phone shows it, and gives it back to the desktop', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = await computer(MAC, 'MacBook', 'mac-1');
    const link = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => mac.server.relayChanged() });
    cleanup.push(() => link.stop()); mac.server.setRelay(link);
    await link.link(PC, pc.server.pair('computer').pairing!.code); await until(() => link.channels().length === 1, 'the PC channels');
    const phone = await runningPhone(mac.server); const auth = { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' };
    // The phone app asks only when it is used there, always with force.
    const size = (sessionId: string, cols: number, rows: number) => fetch(`${mac.url}api/size`, { method: 'POST', headers: auth, body: JSON.stringify({ sessionId, runId: 'run-' + sessionId, cols, rows, force: true }) });
    const release = (sessionId: string) => fetch(`${mac.url}api/size`, { method: 'DELETE', headers: auth, body: JSON.stringify({ sessionId }) });

    // The phone's size, then a new one (keyboard opened), then back to the desktop's own 100x30.
    expect((await size('mac-1', 44, 30)).status).toBe(200); expect((await size('mac-1', 44, 18)).status).toBe(200);
    expect((await release('mac-1')).status).toBe(200);
    expect(mac.sizes).toEqual(['44x30', '44x18', '100x30']);
    // Typing at the desktop gives the channel back too.
    await size('mac-1', 50, 20); mac.server.personInput('mac-1', 'a');
    expect(mac.sizes.slice(-2)).toEqual(['50x20', '100x30']);
    // While the phone shows it, a desktop resize (a tile selected, the window moved) does not change it under the
    // phone; the desktop's new size is the one put back when the phone lets go.
    await size('mac-1', 50, 20); expect(mac.server.desktopResize('mac-1', 'run-mac-1', 120, 40)).toBe(true);
    expect(mac.sizes.slice(-1)).toEqual(['50x20']);
    await release('mac-1'); expect(mac.sizes.slice(-1)).toEqual(['120x40']);
    // Without a phone holding it, the desktop resizes normally.
    expect(mac.server.desktopResize('mac-1', 'run-mac-1', 100, 30)).toBe(false);

    // The other computer's channel is resized there, through this one.
    expect((await size('pc-1', 40, 22)).status).toBe(200); expect((await release('pc-1')).status).toBe(200);
    expect(pc.sizes).toEqual(['40x22', '100x30']); expect(mac.sizes.slice(-1)).toEqual(['120x40']);
    // The PC sees every phone of this computer as this computer: a second phone leaving the PC's channel (or never
    // having sized it) keeps the size the first phone asked for, and only that phone leaving gives it back.
    const other = { ...auth, Authorization: `Bearer ${await phoneToken(mac.server)}` };
    await size('pc-1', 40, 22); expect((await fetch(`${mac.url}api/size`, { method: 'DELETE', headers: other, body: JSON.stringify({ sessionId: 'pc-1' }) })).status).toBe(200);
    const left = new AbortController(); await fetch(`${mac.url}api/stream?sessionId=pc-1`, { headers: other, signal: left.signal }); left.abort();
    await new Promise((resolve) => setTimeout(resolve, 50)); expect(pc.sizes.slice(-1)).toEqual(['40x22']);
    await release('pc-1'); expect(pc.sizes.slice(-1)).toEqual(['100x30']);
    // Out-of-range sizes are refused.
    expect((await size('mac-1', 5, 2)).status).toBe(400);
  });

  it('draws a channel at the size of whoever last used it: a phone that touched it, or the desktop when its tile is used (1.35.2)', async () => {
    const mac = await computer(MAC, 'MacBook', 'mac-1');
    const phone = await runningPhone(mac.server); const auth = { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' };
    const size = async (cols: number, rows: number, force?: boolean) => (await (await fetch(`${mac.url}api/size`, { method: 'POST', headers: auth, body: JSON.stringify({ sessionId: 'mac-1', runId: 'run-mac-1', cols, rows, ...(force ? { force } : {}) }) })).json());
    // Asked without being used there (no force): only watched, so nothing changes, however long the computer is idle.
    expect(await size(44, 30)).toEqual({ ok: true, held: false }); expect(mac.sizes).toEqual([]);
    // Used there: the phone leads, and keeps the size until the desktop uses that channel.
    expect(await size(44, 30, true)).toEqual({ ok: true, held: true }); expect(mac.sizes).toEqual(['44x30']);
    mac.server.desktopFocus('mac-1'); expect(mac.sizes).toEqual(['44x30', '100x30']);
    expect(await size(44, 30, true)).toEqual({ ok: true, held: true }); mac.server.personInput('mac-1', 'a'); expect(mac.sizes.slice(-1)).toEqual(['100x30']);
    // A linked computer saying it is in use no longer moves sizes (still answered, for older ones), and only it may say so.
    expect((await fetch(`${mac.url}api/active`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(403);
  });

  it('draws a channel at the size of its tile on a linked computer once the person types into that tile, not while it only shows it', async () => {
    const mac = await computer(MAC, 'MacBook', 'mac-1');
    const pc = new LinkedComputers(temporary(), () => ({ id: PC, name: 'Obsidian-Halo' }), () => [{ id: MAC, name: 'MacBook', url: mac.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }, fetch, () => 1);
    cleanup.push(() => pc.stop());
    await pc.link(MAC, mac.server.pair('computer').pairing!.code); await until(() => pc.status()[0].connected, 'the stream');
    // The Mac's tab is open on the PC: its tile's size is only recorded, and the Mac's channel keeps its own.
    pc.watch(MAC); await pc.fit(MAC, 'mac-1', 'run-mac-1', { cols: 150, rows: 40 }); pc.reportActive(); await new Promise((resolve) => setTimeout(resolve, 50)); expect(mac.sizes).toEqual([]);
    // The person types into that tile: it leads, at its size.
    await pc.input(MAC, 'mac-1', 'run-mac-1', 'ls'); await until(() => mac.sizes.length === 1, 'the tile size'); expect(mac.sizes).toEqual(['150x40']);
    // The Mac's own tile focused there: the Mac leads again.
    mac.server.desktopFocus('mac-1'); expect(mac.sizes.slice(-1)).toEqual(['100x30']);
    // A phone of the PC's using that channel leads, and leaving it gives the size back.
    await pc.size('mac-1', 'run-mac-1', { cols: 44, rows: 30 }, true); expect(mac.sizes.slice(-1)).toEqual(['44x30']);
    await pc.size('mac-1', 'run-mac-1', null); expect(mac.sizes.slice(-1)).toEqual(['100x30']);
  });

  it('pastes an image into a channel there, from linked computers only', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200 * 1024, 7)]);
    await mac.pasteImage(PC, 'pc-1', 'run-pc-1', png.toString('base64'));
    expect(pc.images).toHaveLength(1); expect(pc.images[0].reference).toEqual({ sessionId: 'pc-1', runId: 'run-pc-1' }); expect(pc.images[0].image.equals(png)).toBe(true);
    await expect(mac.pasteImage(PC, 'pc-1', 'run-pc-1', Buffer.from('not an image at all').toString('base64'))).rejects.toThrow(/Only PNG and JPEG/);
    // A phone's key cannot.
    const phone = await phoneToken(pc.server);
    const refused = await fetch(`${pc.url}api/paste-image`, { method: 'POST', headers: { Authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'pc-1', runId: 'run-pc-1', image: png.toString('base64') }) });
    expect(refused.status).toBe(403); expect(pc.images).toHaveLength(1);
  });

  it('brings text copied on the other computer (a Mac) while its screen shows here, and nothing copied before', async () => {
    const pc = await computer(PC, 'MacBook-Air', 'pc-1'); let copied = 'copied before';
    (pc.server as unknown as { host: { screenClipboard?: () => string } }).host.screenClipboard = () => copied;
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'Obsidian-Halo' }), () => [{ id: PC, name: 'MacBook-Air', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.screenClipboard(PC)).toBeNull();
    copied = 'a line copied on the Mac'; expect(await mac.screenClipboard(PC)).toBe('a line copied on the Mac');
    expect(await mac.screenClipboard(PC)).toBeNull();
    // A Trace there older than this (or closed) is not an error: nothing is copied.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    expect(await mac.screenClipboard(PC)).toBeNull();
  });
  it('asks whether the other computer is locked, from linked computers and phones that may open its screen', async () => {
    const screen = { locked: true as boolean | null };
    const pc = await computer(PC, 'MacBook-Air', 'pc-1', undefined, screen);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'Obsidian-Halo' }), () => [{ id: PC, name: 'MacBook-Air', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.screenState(PC)).toEqual({ locked: true });
    screen.locked = false; expect(await mac.screenState(PC)).toEqual({ locked: false });
    screen.locked = null; expect(await mac.screenState(PC)).toEqual({ locked: null });
    // A phone that may only watch cannot ask; one that may open the screen can (its Screen said nothing of a lock before).
    const phone = await phoneToken(pc.server); const ask = () => fetch(`${pc.url}api/screen-state`, { headers: { Authorization: `Bearer ${phone}` } });
    expect((await ask()).status).toBe(403);
    pc.server.setCanRun(pc.server.status().devices.find((device) => device.kind === 'phone')!.id, true); screen.locked = true;
    expect(await (await ask()).json()).toEqual({ locked: true });
    // A Trace there that cannot say (older, or closed) is not an error: the screen just shows as it is.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    expect(await mac.screenState(PC)).toEqual({ locked: null });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => { throw new TypeError('fetch failed'); };
    expect(await mac.screenState(PC)).toEqual({ locked: null });
    // A link that gives no answer in time is one: not "cannot say", on which the viewer's Unlock would type the password.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('Too slow', 'TimeoutError')));
    try { (mac as unknown as { fetcher: unknown }).fetcher = async (_url: URL, init: RequestInit) => { throw init.signal!.reason; }; await expect(mac.screenState(PC)).rejects.toMatchObject({ code: 'LINK_SLOW' }); } finally { timeout.mockRestore(); }
  });

  it('says to update the other computer when its Trace cannot add channels yet', async () => {
    const old = async (input: string | URL | Request, init?: RequestInit) => String(input).endsWith('api/channel-add') ? new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }) : fetch(input, init);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: 'http://127.0.0.1:1/' }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }, old as typeof fetch);
    cleanup.push(() => mac.stop());
    (mac as unknown as { linked: () => unknown }).linked = () => ({ id: PC, name: 'Obsidian-Halo', url: 'http://127.0.0.1:1/', token: 't' });
    await expect(mac.add(PC, 'claude')).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to add channels there from here.' });
    const older = async (input: string | URL | Request, init?: RequestInit) => String(input).endsWith('api/paste-image') ? new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }) : fetch(input, init);
    (mac as unknown as { fetcher: unknown }).fetcher = older;
    await expect(mac.pasteImage(PC, 'pc-1', 'run', 'iVBORw0KGgo=')).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to paste images there from here.' });
  });

  it('lists the other computer’s projects and starts a channel in one of them, and says so when that Trace takes no folder', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host;
    const app = path.resolve(os.tmpdir(), 'trace-app'); const projects = [{ directory: app, name: 'trace-app', open: true }, { directory: path.resolve(os.tmpdir(), 'site'), name: 'site', open: false }];
    const started: unknown[] = []; host.projects = () => projects; host.add = async (engine, chat, _like, _agent, directory) => { started.push({ engine, chat, directory }); };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect(await mac.projects(PC)).toEqual(projects);
    await mac.add(PC, 'claude', false, undefined, projects[1].directory); await mac.add(PC, 'shell');
    expect(started).toEqual([{ engine: 'claude', chat: false, directory: projects[1].directory }, { engine: 'shell', chat: false, directory: undefined }]);
    // A folder that computer does not list is refused there, with its reason.
    await expect(mac.add(PC, 'claude', false, undefined, path.resolve(os.tmpdir(), 'elsewhere'))).rejects.toMatchObject({ message: expect.stringMatching(/not one of this computer’s projects/) });
    // A Trace before the list: no projects, and a folder sent to it is told to update.
    (mac as unknown as { fetcher: unknown }).fetcher = async (input: string | URL | Request, init?: RequestInit) => String(input).endsWith('api/projects') ? new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }) : String(input).endsWith('api/channel-add') && String(init?.body).includes('directory') ? new Response(JSON.stringify({ error: 'Invalid channel.' }), { status: 400 }) : fetch(input, init);
    expect(await mac.projects(PC)).toEqual([]);
    await expect(mac.add(PC, 'claude', false, undefined, app)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to choose its folder from here.' });
    // A list that is not a list of folders is no list.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ projects: [{ directory: 5 }] }), { status: 200 });
    expect(await mac.projects(PC)).toEqual([]);
  });
  it('waits for a copy the other computer makes of its project, asking with the same id, and says so when that Trace makes none', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host; const request = '55555555-5555-4555-8555-555555555555';
    const app = path.resolve(os.tmpdir(), 'trace-app'); const asked: unknown[] = []; host.projects = () => [{ directory: app, name: 'trace-app', open: true, copy: true }];
    host.copy = async (_device, id, directory) => { asked.push([id, directory]); return asked.length < 2 ? null : { directory: path.join(app, 'tree'), note: 'Not installed.' }; };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code); expect(await mac.projects(PC)).toEqual(host.projects());
    expect(await mac.copy(PC, request, app)).toEqual({ directory: path.join(app, 'tree'), note: 'Not installed.' }); expect(asked).toEqual([[request, app], [request, app]]);
    host.copy = async () => { throw new HubError('WORKTREE_GIT_FAILED', 'This repository has no commit yet.'); }; await expect(mac.copy(PC, request)).rejects.toMatchObject({ message: 'This repository has no commit yet.' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }); await expect(mac.copy(PC, request)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to give a channel its own copy there from here.' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ directory: 5 }), { status: 200 }); await expect(mac.copy(PC, request)).rejects.toMatchObject({ code: 'LINK_FAILED' });
  });
  it('passes a repository, checks or backups request to the other computer as it is, and says to update a Trace that has none of the routes', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host; const seen: unknown[] = [];
    host.work = async (family, who, body) => { seen.push({ family, who: who.canRun, body }); if ((body as { action: string }).action === 'refused') throw new HubError('FOLDER_REFUSED', 'That folder is not one of this computer’s projects.'); if (family === 'backups') return { backups: [], restartRequired: false }; if (family === 'checks') return { profiles: [], results: [], running: false, fresh: {}, failure: null }; return { token: 'a'.repeat(64), title: 'Review Git delivery', detail: 'Push main', confirm: 'Push', expiresAt: '2026-12-19T10:00:00.000Z' }; };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const ask = { action: 'ship-ask', directory: '/p', step: 'push', remote: 'origin' };
    expect(await mac.work(PC, 'repository', ask)).toMatchObject({ title: 'Review Git delivery', confirm: 'Push' });
    await mac.work(PC, 'checks', { action: 'list' }); await mac.work(PC, 'backups', { action: 'list' });
    // A linked computer's key may start agents there, so it is let through; the computer there still checks the folder and the request.
    expect(seen).toEqual([{ family: 'repository', who: true, body: ask }, { family: 'checks', who: true, body: { action: 'list' } }, { family: 'backups', who: true, body: { action: 'list' } }]);
    await expect(mac.work(PC, 'repository', { action: 'refused' })).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'That folder is not one of this computer’s projects.' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(mac.work(PC, 'repository', ask)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to use its repository from here.' });
    await expect(mac.work(PC, 'checks', { action: 'list' })).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to use its project checks from here.' });
    await expect(mac.work(PC, 'backups', { action: 'list' })).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to use its backups from here.' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response('"text"', { status: 200 });
    await expect(mac.work(PC, 'repository', ask)).rejects.toMatchObject({ code: 'LINK_FAILED' });
  });
  it('does not trust what the other computer answers to a repository, checks or backups request: the wrong shape, a list or text far past its limit, or a body of any size', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const answers = (body: string | object) => { (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 }); };
    // A status that is another action's answer, or has a field of another type, is not drawn.
    answers({ backups: [], restartRequired: false }); await expect(mac.work(PC, 'repository', { action: 'status', directory: '/p' })).rejects.toMatchObject({ code: 'LINK_FAILED' });
    answers({ root: '/p', branch: 5, head: null, changes: [], limited: false }); await expect(mac.work(PC, 'repository', { action: 'status', directory: '/p' })).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // A list of a million changes, or a diff of 100 MB, is more than a screen shows.
    answers({ root: '/p', branch: 'main', head: null, changes: Array.from({ length: 20_000 }, () => ({ path: 'a', originalPath: null, indexStatus: ' ', worktreeStatus: 'M', untracked: false, conflicted: false, submodule: false })), limited: false });
    await expect(mac.work(PC, 'repository', { action: 'status', directory: '/p' })).rejects.toMatchObject({ code: 'LINK_FAILED' });
    answers(JSON.stringify({ path: 'a', area: 'working', patch: 'x'.repeat(7 * 1024 * 1024), binary: false, truncated: false, conflicted: false })); await expect(mac.work(PC, 'repository', { action: 'diff', directory: '/p', path: 'a', area: 'working' })).rejects.toMatchObject({ code: 'LINK_FAILED' });
    answers({ profiles: [], results: [], running: false, fresh: { a: 'sure' }, failure: null }); await expect(mac.work(PC, 'checks', { action: 'list' })).rejects.toMatchObject({ code: 'LINK_FAILED' });
    // A body past the cap is refused as it arrives, whatever it says.
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('"' + 'x'.repeat(1024 * 1024))); for (let i = 0; i < 20; i++) controller.enqueue(new Uint8Array(1024 * 1024).fill(120)); controller.close(); } }), { status: 200 });
    await expect(mac.work(PC, 'repository', { action: 'status', directory: '/p' })).rejects.toMatchObject({ code: 'LINK_TOO_LARGE' });
    await expect(mac.usage(PC)).rejects.toMatchObject({ code: 'LINK_TOO_LARGE' });
    // A well-formed answer, with a field it was not asked for dropped, is still taken.
    answers({ backups: [{ id: 'b', createdAt: '2026-12-19T07:00:00.000Z', appVersion: '1.86.0', files: 3, bytes: 9, includesLogs: false, extra: 'x' }], restartRequired: false, extra: 1 });
    expect(await mac.work(PC, 'backups', { action: 'list' })).toEqual({ backups: [{ id: 'b', createdAt: '2026-12-19T07:00:00.000Z', appVersion: '1.86.0', files: 3, bytes: 9, includesLogs: false }], restartRequired: false });
  });
  it('takes a chat’s last reply only as a timestamp, and a quiet-hours time only as a clock time', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    const answers = (body: unknown) => { (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify(body), { status: 200 }); };
    answers({ context: { used: 5, lastReply: 'x'.repeat(100_000) } }); expect(await mac.runContext(PC, 'pc-1')).toBeNull();
    answers({ context: { used: 5, lastReply: 'not a time' } }); expect(await mac.runContext(PC, 'pc-1')).toBeNull();
    const prefs = { useClaude: true, useCodex: true, useGemini: true, updateAgents: true, safeActions: false, suggestReplies: false, suggestRepliesOthers: false, taskTools: false, channelTools: false, automaticMemory: false, autoApplyRules: false, taskPullRequests: false, watchPullRequests: false, autoCleanup: false, autoChecks: false, alerts: false, dailyTokens: null, dailyCost: null, limitWarning: null };
    answers({ ...prefs, quietHours: { from: '22:00', to: '07:30' } }); expect((await mac.prefs(PC)).quietHours).toEqual({ from: '22:00', to: '07:30' });
    answers({ ...prefs, quietHours: { from: '25:99', to: '07:30' } }); expect((await mac.prefs(PC)).quietHours).toBeUndefined();
  });
  it('shows a channel’s folder there and changes it through its settings', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1'); const host = (pc.server as unknown as { host: RemoteHost }).host; const folder = path.resolve(os.tmpdir(), 'trace-app'); const changes: unknown[] = [];
    host.projects = () => [{ directory: folder, name: 'trace-app', open: true }]; host.channelSettings = async (sessionId) => ({ sessionId, title: 'Claude Code', engine: 'claude', chat: false, running: false, directory: folder, models: [] }); host.changeChannel = async (change) => { changes.push(change); };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: pc.url }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, pc.server.pair('computer').pairing!.code);
    expect((await mac.settings(PC, 'pc-1')).directory).toBe(folder);
    expect((await mac.changeSettings(PC, { sessionId: 'pc-1', directory: folder })).directory).toBe(folder); expect(changes).toEqual([{ sessionId: 'pc-1', directory: folder }]);
  });

  it('only sends codes and keys to tailnet HTTPS addresses (or loopback in tests)', () => {
    expect(linkableAddress('https://desk.tail1234.ts.net/')).toBe('https://desk.tail1234.ts.net/');
    expect(linkableAddress('https://desk.tail1234.ts.net/some/path')).toBe('https://desk.tail1234.ts.net/');
    expect(linkableAddress('http://desk.tail1234.ts.net/')).toBeNull();
    expect(linkableAddress('https://evil.example.com/')).toBeNull();
    expect(linkableAddress('https://user:pass@desk.tail1234.ts.net/')).toBeNull();
    expect(linkableAddress('http://127.0.0.1:47821/')).toBe('http://127.0.0.1:47821/');
    expect(linkableAddress(null)).toBeNull();
  });

  it('lets in, as another computer’s phone app, only a tailnet HTTPS name from a record, never loopback', () => {
    expect(siblingOrigin('https://Desk.tail1234.ts.net/')).toBe('https://desk.tail1234.ts.net');
    for (const value of ['http://localhost:5173/', 'http://127.0.0.1:47821/', 'http://desk.tail1234.ts.net/', 'https://evil.example.com/', null]) expect(siblingOrigin(value), String(value)).toBeNull();
  });

  it('finds the person\'s computers on the tailnet to link with a code, and never links one without it', async () => {
    const pc = await computer(PC, 'Obsidian-Halo', 'pc-1');
    pc.server.tailscale = { ...pc.server.tailscale, host: 'pc.example.ts.net', serving: true, login: 'person@example.com' };
    // Tailscale Serve writes who is connecting; here the requests come from the same login.
    let login = 'someone@else.com'; const asked: string[] = [];
    const serve: typeof fetch = (input, init) => { asked.push(String(input)); return fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'Tailscale-User-Login': login } }); };
    // Not in Drive at all (the Drive folders differ): found only through Tailscale.
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, { output: () => {}, resize: () => {}, changed: () => {} }, serve);
    mac.peers = async () => [pc.url]; cleanup.push(() => mac.stop());

    // Another person's login gets nothing, not even the computer's name.
    await mac.discover(); expect(mac.status()).toEqual([]); expect(pc.server.status().devices).toEqual([]);
    // The same login: listed, to link with a code, but not linked, and no key is asked for.
    login = 'person@example.com'; await mac.discover();
    expect(mac.status()).toEqual([expect.objectContaining({ id: PC, name: 'Obsidian-Halo', linked: false })]);
    expect(pc.server.status().devices).toEqual([]); expect(asked.some((url) => url.endsWith('api/auto-link'))).toBe(false);
    // A code made there links it.
    await mac.link(PC, pc.server.pair('computer').pairing!.code); expect(mac.status()[0].linked).toBe(true);
    expect(pc.server.status().devices).toEqual([expect.objectContaining({ name: 'MacBook', kind: 'computer' })]);
    await until(() => mac.status()[0].connected && mac.status()[0].channels.length === 1, 'the stream');
  });

  it('passes a linked computer’s chat channels to this window’s tab and this computer’s phones, and their requests back', async () => {
    const RUN = '33333333-3333-4333-8333-333333333333'; const chats: unknown[] = [];
    // pc-chat leads a Round Table with Codex seated at it (pc-seat).
    const host: RemoteHost = { sessions: () => [{ id: 'pc-chat', title: 'Claude Code', engine: 'claude', chat: true }, { id: 'pc-seat', title: 'Codex', engine: 'codex', chat: true, seatedAt: 'pc-chat' }], running: () => [{ sessionId: 'pc-chat', runId: RUN, pid: 1, cwd: '/p', engine: 'claude' }], write: () => {}, chat: async (request) => { chats.push(request); if (request.action === 'attach' && request.name !== 'lost.txt') return { path: `/there/${request.name}` }; } };
    const pc = new RemoteServer(temporary(), host, 0, '', async () => 'sent'); cleanup.push(() => pc.stop()); pc.identity = { id: PC, name: 'Obsidian-Halo' }; await pc.setEnabled(true);
    pc.onChat({ sessionId: 'pc-chat', runId: RUN, event: { type: 'user', text: 'before the link', images: 0 } });
    // This computer's own remote, which its phones use; it passes on the linked computer's chats.
    const here = new RemoteServer(temporary(), { sessions: () => [], running: () => [], write: () => {} }, 0, '', async () => 'sent'); cleanup.push(() => here.stop()); await here.setEnabled(true);
    const tab: import('../../../shared/remote').LinkedChatEvent[] = [];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: `http://127.0.0.1:${pc.address}/` }], () => {},
      { output: () => {}, resize: () => {}, changed: () => here.relayChanged(), chat: (envelope) => here.relayChat(envelope) });
    mac.chatEvents = (event) => tab.push(event); cleanup.push(() => mac.stop()); here.setRelay(mac);
    await mac.link(PC, pc.pair('computer').pairing!.code);
    // The thread so far arrives with the connection.
    await until(() => mac.relayChatReplay('pc-chat')?.events.length === 1, 'the chat replay');
    mac.watch(PC); expect(tab).toEqual([{ type: 'chat-replay', id: PC, replay: { sessionId: 'pc-chat', runId: RUN, events: [{ type: 'user', text: 'before the link', images: 0 }] } }]);
    pc.onChat({ sessionId: 'pc-chat', runId: RUN, event: { type: 'delta', messageId: 'm1', text: 'Hello' } });
    await until(() => tab.length === 2, 'the live chat event');
    expect(tab[1]).toEqual({ type: 'chat', id: PC, envelope: { sessionId: 'pc-chat', runId: RUN, event: { type: 'delta', messageId: 'm1', text: 'Hello' } } });
    expect(mac.chatHistory(PC, 'pc-chat').events).toHaveLength(2);
    // Its Round Table reaches this computer's phones as one, not as a plain chat.
    await until(() => here.channels('phone').some((channel) => channel.sessionId === 'pc-chat'), 'the linked channel');
    expect(here.channels('phone').find((channel) => channel.sessionId === 'pc-chat')).toMatchObject({ chat: true, table: 'codex' });

    // A phone of this computer reads the thread, and its messages reach the run there; it cannot seat a partner there.
    const token = await runningPhone(here); const call = (pathname: string, body?: unknown) => fetch(`http://127.0.0.1:${here.address}${pathname}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect((here as unknown as { chatReplay(sessionId: string, kind: 'phone'): unknown }).chatReplay('pc-chat', 'phone')).toMatchObject({ sessionId: 'pc-chat', runId: RUN, events: [{ type: 'user' }, { type: 'delta', text: 'Hello' }] });
    const send = { action: 'send', sessionId: 'pc-chat', runId: RUN, text: 'from the phone', images: [] };
    expect((await call('/api/chat', send)).status).toBe(200); expect(chats).toEqual([send]);
    here.setCanRun(here.status().devices[0].id, true);
    expect((await call('/api/chat', { action: 'table-open', sessionId: 'pc-chat', runId: RUN, partner: { sessionId: 'pc-chat', runId: RUN }, driver: 'claude', rounds: 1 })).status).toBe(403);
    // A file goes to the computer that runs the chat, from the phone through this one and from this window's tab, and where it was kept comes back.
    const file = { action: 'attach' as const, sessionId: 'pc-chat', runId: RUN, name: 'q3.csv', data: 'YSxi' };
    expect(await (await call('/api/chat', file)).json()).toEqual({ ok: true, path: '/there/q3.csv' }); expect(await mac.chat(PC, file)).toEqual({ path: '/there/q3.csv' });
    await expect(mac.chat(PC, { ...file, name: 'lost.txt' })).rejects.toThrow('Obsidian-Halo did not say where it kept the file.');
    // This window's tab answers there too.
    await mac.chat(PC, { action: 'interrupt', sessionId: 'pc-chat', runId: RUN }); expect(chats.at(-1)).toEqual({ action: 'interrupt', sessionId: 'pc-chat', runId: RUN });
  });

  it('lets this computer’s phone start, stop, change, duplicate and undo a linked computer’s channel, which checks each itself', async () => {
    const TURN = 'a'.repeat(64); const SIDE_RUN = '66666666-6666-4666-8666-666666666666'; const asked: unknown[] = []; let stale = true; let on = false;
    const TABLES = { tables: [{ id: 'mine', name: 'Mine', kind: 'discussion' as const, rounds: 1, seats: [{ engine: 'claude' as const, model: '' }, { engine: 'gemini' as const, model: '' }] }], agents: [{ engine: 'gemini' as const, name: 'Gemini', models: [] }] };
    const settings = { sessionId: 'pc-1', title: 'Backend', engine: 'claude' as const, chat: true, running: false, directory: '/pc/app', models: [] };
    const host: RemoteHost = { sessions: () => [{ id: 'pc-1', title: 'Backend', engine: 'claude', chat: true }], running: () => on ? [{ sessionId: 'pc-1', runId: SIDE_RUN, pid: 1, cwd: '/pc/app', engine: 'claude' }] : [], write: () => {}, projects: () => [{ directory: '/pc/app', name: 'app', open: true }],
      control: async (sessionId, control) => { asked.push([sessionId, control]); }, channelSettings: async () => settings, changeChannel: async (change) => { asked.push(change); }, add: async (...args) => { asked.push(args); }, aside: async (...args) => { asked.push(['aside', ...args]); }, chat: async (request) => { asked.push(request); }, tables: async () => TABLES, openTable: async (open) => { asked.push(open); },
      undo: async (request) => { asked.push(request); if (request.action === 'undo-status') return { sessionId: 'pc-1', available: true, canUndo: true, canRedo: false }; if (request.action === 'undo-preview') return { files: 2, others: [], token: TURN }; if (stale) { stale = false; throw new HubError('UNDO_STALE', 'The files changed.'); } return { files: 2, status: { sessionId: 'pc-1', available: true, canUndo: false, canRedo: true } }; } };
    const pc = new RemoteServer(temporary(), host, 0, '', async () => 'sent'); cleanup.push(() => pc.stop()); pc.identity = { id: PC, name: 'Obsidian-Halo' }; await pc.setEnabled(true);
    const here = new RemoteServer(temporary(), { sessions: () => [], running: () => [], write: () => {}, projects: () => [{ directory: '/mac/site', name: 'site', open: true }], channelSettings: async () => null, changeChannel: async () => {}, undo: async () => { throw new Error('unused'); } }, 0, '', async () => 'sent'); cleanup.push(() => here.stop()); await here.setEnabled(true);
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: `http://127.0.0.1:${pc.address}/` }], () => {}, { output: () => {}, resize: () => {}, changed: () => here.relayChanged() });
    cleanup.push(() => mac.stop()); here.setRelay(mac); await mac.link(PC, pc.pair('computer').pairing!.code);
    await until(() => here.channels('phone').some((channel) => channel.sessionId === 'pc-1'), 'the linked channel');
    const token = await runningPhone(here); const call = async (pathname: string, body?: unknown) => { const response = await fetch(`http://127.0.0.1:${here.address}${pathname}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, body: await response.json() as Record<string, unknown> }; };
    expect((await call('/api/me')).body.manages).toBe(true);
    expect((await call('/api/control', { sessionId: 'pc-1', control: 'start' })).status).toBe(200); expect(asked.splice(0)).toEqual([['pc-1', 'start']]);
    expect((await call('/api/channel-settings?sessionId=pc-1')).body).toMatchObject({ title: 'Backend', directory: '/pc/app' });
    // Its folder is chosen from that computer's projects, and refused there when it is not one of them.
    expect((await call('/api/projects?sessionId=pc-1')).body).toEqual({ projects: [{ directory: '/pc/app', name: 'app', open: true }] }); expect((await call('/api/projects')).body).toEqual({ projects: [{ directory: '/mac/site', name: 'site', open: true }] });
    expect((await call('/api/channel-settings', { sessionId: 'pc-1', title: 'API' })).status).toBe(200); expect((await call('/api/channel-settings', { sessionId: 'pc-1', directory: '/mac/site' })).status).toBe(409);
    // Full access has to be confirmed on the phone, and that computer sees that it was.
    expect((await call('/api/channel-settings', { sessionId: 'pc-1', permissions: 'full' })).status).toBe(400); expect((await call('/api/channel-settings', { sessionId: 'pc-1', permissions: 'full', confirmFull: true })).status).toBe(200);
    expect(asked.splice(0)).toEqual([{ sessionId: 'pc-1', title: 'API' }, { sessionId: 'pc-1', permissions: 'full' }]);
    expect((await call('/api/channel-add', { engine: 'claude', chat: true, like: 'pc-1' })).status).toBe(200); expect(asked.splice(0)).toEqual([['claude', true, 'pc-1', undefined, undefined]]);
    // A Round Table there: that computer's own tables, opened on it as chosen here.
    expect((await call('/api/tables?sessionId=pc-1')).body).toEqual(TABLES); const table = { sessionId: 'pc-1', table: 'mine', rounds: 1, driver: 0, seats: [{ from: 0, engine: 'claude', model: '' }, { from: 1, engine: 'gemini', model: '' }] };
    expect((await call('/api/table-open', table)).status).toBe(200); expect(asked.splice(0)).toEqual([table]);
    // Undo: what would change, then only that; files changed since are asked about again (the code reaches the phone).
    expect((await call('/api/undo', { action: 'undo-status', sessionId: 'pc-1' })).body).toMatchObject({ canUndo: true }); expect((await call('/api/undo', { action: 'undo-preview', sessionId: 'pc-1' })).body).toEqual({ files: 2, others: [], token: TURN });
    expect(await call('/api/undo', { action: 'undo-turn', sessionId: 'pc-1', token: TURN })).toEqual({ status: 409, body: { error: 'The files changed.', code: 'UNDO_STALE' } });
    expect((await call('/api/undo', { action: 'undo-turn', sessionId: 'pc-1', token: TURN })).body).toMatchObject({ files: 2, status: { canRedo: true } });
    expect((await call('/api/undo', { action: 'undo-turn', sessionId: 'pc-1' })).status).toBe(400); expect((await call('/api/undo', { action: 'undo-status', sessionId: 'nowhere' })).status).toBe(400); asked.length = 0;
    // A side question on its chat: opened there, then read and written by the side chat's own id, through this computer.
    on = true; pc.setSides(['pc-1'], { 'pc-1': { id: 'side-1', engine: 'claude', agent: 'Claude', runId: SIDE_RUN, status: 'running', error: null } });
    pc.onChat({ sessionId: 'side-1', runId: SIDE_RUN, event: { type: 'user', text: 'why?', images: 0 } });
    await until(() => mac.relayChatReplay('side-1')?.events.length === 1, 'the side question'); expect(here.channels('phone')[0]).toMatchObject({ aside: true, side: { id: 'side-1', runId: SIDE_RUN } });
    // The link lost and back: the other computer sends the open side question's thread again, with its chats'.
    const streams = () => [...(pc as unknown as { streams: Set<unknown> }).streams]; const first = streams(); mac.resumed();
    await until(() => mac.status()[0].connected && streams().some((stream) => !first.includes(stream)) && mac.relayChatReplay('side-1')?.events.length === 1, 'the side question after the link came back');
    expect((await call('/api/aside', { sessionId: 'pc-1', open: true })).status).toBe(200); const question = { action: 'send', sessionId: 'side-1', runId: SIDE_RUN, text: 'and this?', images: [] };
    expect((await call('/api/chat', question)).status).toBe(200); expect(asked.splice(0)).toEqual([['aside', 'pc-1', true], question]);
    expect((await call('/api/chat', { action: 'permissions', sessionId: 'side-1', runId: SIDE_RUN, level: 'full' })).status).toBe(409);
    pc.setSides(['pc-1'], {}); await until(() => mac.relayChatReplay('side-1') === null, 'the closed side question');
    // A phone that may only watch changes nothing there.
    here.setCanRun(here.status().devices[0].id, false);
    for (const [pathname, body] of [['/api/control', { sessionId: 'pc-1', control: 'stop' }], ['/api/channel-settings', { sessionId: 'pc-1', title: 'X' }], ['/api/channel-add', { engine: 'claude', like: 'pc-1' }], ['/api/undo', { action: 'undo-status', sessionId: 'pc-1' }], ['/api/table-open', table]] as const) expect((await call(pathname, body)).status, pathname).toBe(403);
    expect(asked).toEqual([]);
  });

  const TOKEN = 'a'.repeat(43); const quiet = { output: () => {}, resize: () => {}, changed: () => {} };
  const keep = (root: string, url: string) => save(root, 'linked-computers.json', [{ id: PC, name: 'Obsidian-Halo', url, token: TOKEN, linkedAt: new Date().toISOString() }]);

  it('sends a linked computer’s key only to the address saved with it, and offers Drive addresses only on this tailnet', async () => {
    const SPARE = '44444444-4444-4444-8444-444444444444'; const root = temporary(); keep(root, 'https://pc.tail1234.ts.net/');
    // Someone who can write the Drive folder points the PC's record at their own Funnel name, on another tailnet.
    const advertised = [{ id: PC, name: 'Obsidian-Halo', url: 'https://evil.tail9999.ts.net/' }, { id: SPARE, name: 'Spare', url: 'https://spare.tail9999.ts.net/' }];
    const asked: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input); asked.push(url);
      if (url === 'https://pc2.tail1234.ts.net/api/hello') return new Response(JSON.stringify({ computer: { id: PC, name: 'Obsidian-Halo' } }));
      return new Response('{}', { status: 503 });
    }) as typeof fetch;
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => advertised, () => {}, quiet, fetcher); cleanup.push(() => mac.stop());
    expect(tailnetOf('https://pc.tail1234.ts.net/')).toBe('tail1234.ts.net'); expect(tailnetOf('http://127.0.0.1:1/')).toBeNull();
    expect(mac.access(PC)).toEqual({ name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: TOKEN });
    expect(mac.status().find((item) => item.id === PC)?.url).toBe('https://pc.tail1234.ts.net/');
    // Before this computer's tailnet is known, an unlinked computer is offered where Drive says.
    expect(mac.status().find((item) => item.id === SPARE)?.url).toBe('https://spare.tail9999.ts.net/');
    // Tailscale lists the PC under a new name: its key moves there; the other tailnet's names are no longer offered or asked.
    mac.peers = async () => ['https://pc2.tail1234.ts.net/']; await mac.discover();
    expect(mac.status().find((item) => item.id === SPARE)?.url).toBeNull();
    expect(asked.some((url) => url.includes('tail9999'))).toBe(false);
    expect(mac.access(PC)?.url).toBe('https://pc2.tail1234.ts.net/');
  });

  it('starts from a saved list with bad entries, keeping the good ones, and from one it cannot read at all', () => {
    const root = temporary(); const at = new Date().toISOString();
    save(root, 'linked-computers.json', [{ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at }, { id: MAC, name: 'Short key', url: 'https://mac.tail1234.ts.net/', token: 'short', linkedAt: at }, 'not a link', null]);
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet, (async () => new Response('{}', { status: 503 })) as typeof fetch); cleanup.push(() => mac.stop());
    expect(() => mac.start()).not.toThrow();
    expect(mac.status().map((item) => [item.id, item.linked])).toEqual([[PC, true]]); expect(mac.access(PC)?.token).toBe(TOKEN);
    fs.writeFileSync(path.join(root, 'linked-computers.json'), '{ not json');
    const broken = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet); cleanup.push(() => broken.stop());
    expect(() => broken.start()).not.toThrow(); expect(broken.status()).toEqual([]);
  });

  it('refuses to save a key in the wrong format, or a link past the limit, and leaves the saved list as it was', () => {
    const root = temporary(); const at = new Date().toISOString(); const id = (index: number) => `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
    const full = Array.from({ length: LINK_LIMIT }, (_, index) => ({ id: id(index), name: `PC ${index}`, url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at }));
    save(root, 'linked-computers.json', full); const before = fs.readFileSync(path.join(root, 'linked-computers.json'), 'utf8');
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet); cleanup.push(() => mac.stop());
    const keep = (link: object) => (mac as unknown as { keep(link: object): void }).keep(link);
    expect(() => keep({ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: 'x'.repeat(42), linkedAt: at })).toThrow(expect.objectContaining({ code: 'LINK_KEY' }));
    expect(() => keep({ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at })).toThrow(expect.objectContaining({ code: 'LINK_LIMIT' }));
    expect(fs.readFileSync(path.join(root, 'linked-computers.json'), 'utf8')).toBe(before);
  });

  it('sets a saved list it cannot read aside before saving over it, and saves nothing when it cannot', () => {
    const root = temporary(); const file = path.join(root, 'linked-computers.json'); const at = new Date().toISOString(); fs.writeFileSync(file, '{ not json');
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet, (async () => new Response('{}', { status: 503 })) as typeof fetch); cleanup.push(() => mac.stop());
    const keep = (link: object) => (mac as unknown as { keep(link: object): void }).keep(link);
    const copy = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    expect(() => keep({ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at })).toThrow(expect.objectContaining({ code: 'LOCAL_DATA' }));
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json'); copy.mockRestore();
    keep({ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at });
    expect(fs.readFileSync(file + '.unreadable', 'utf8')).toBe('{ not json'); expect(mac.access(PC)?.token).toBe(TOKEN);
  });

  it('asks no computer for a key past the limit, and hands back a key it refuses', async () => {
    const root = temporary(); const at = new Date().toISOString(); const id = (index: number) => `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
    save(root, 'linked-computers.json', Array.from({ length: LINK_LIMIT }, (_, index) => ({ id: id(index), name: `PC ${index}`, url: 'https://pc.tail1234.ts.net/', token: TOKEN, linkedAt: at })));
    const asked: string[] = []; const token = 'short';
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input); asked.push(`${url} ${new Headers(init?.headers).get('Authorization') ?? ''}`.trim());
      if (url.endsWith('api/hello')) return new Response(JSON.stringify({ computer: { id: PC, name: 'Obsidian-Halo' } }));
      if (url.endsWith('api/pair')) return new Response(JSON.stringify({ token, device: { kind: 'computer' }, computer: { id: PC } }));
      return new Response('{}');
    }) as typeof fetch;
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/' }], () => {}, quiet, fetcher); cleanup.push(() => mac.stop());
    await expect(mac.link(PC, 'CODE123456')).rejects.toMatchObject({ code: 'LINK_LIMIT' });
    mac.peers = async () => ['https://pc.tail1234.ts.net/']; await mac.discover();
    expect(asked).toEqual(['https://pc.tail1234.ts.net/api/hello']);
    // With room again, a key in a format this Trace cannot use is given back to the computer that made it.
    await mac.unlink(id(0)); asked.length = 0;
    await expect(mac.link(PC, 'CODE123456')).rejects.toMatchObject({ code: 'LINK_KEY' });
    expect(asked).toEqual(['https://pc.tail1234.ts.net/api/pair', 'https://pc.tail1234.ts.net/api/unpair Bearer short']);
    expect(mac.access(PC)).toBeNull();
  });

  it('ignores sizes no terminal can have from a linked computer, rather than allocating them', () => {
    const events: LinkedComputerEvent[] = [];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [], (event) => events.push(event), quiet); cleanup.push(() => mac.stop()); mac.watch(PC);
    const connection = { link: { id: PC, name: 'Obsidian-Halo', url: 'http://127.0.0.1:1/', token: TOKEN, linkedAt: '' }, channels: [] as { cols: number | null }[], mirrors: new Map(), chats: new ChatReplayBuffer(), fits: new Map() };
    const event = (type: string, data: unknown) => (mac as unknown as { event(connection: unknown, type: string, data: unknown): void }).event(connection, type, data);
    event('replay', { sessionId: 's', runId: 'r', data: 'x', cols: 200000, rows: 2000 }); event('replay', { sessionId: 's', runId: 'r', data: 'x', cols: -5, rows: 24 });
    expect(connection.mirrors.size).toBe(0); expect(events).toEqual([]);
    event('replay', { sessionId: 's', runId: 'r', data: 'x', cols: 100, rows: 30 }); expect(connection.mirrors.size).toBe(1);
    event('resize', { sessionId: 's', runId: 'r', cols: 2000000, rows: 400 }); expect(events.map((item) => item.type)).toEqual(['replay']);
    // A channel listed with an impossible size is still listed, without that size.
    event('channels', [{ sessionId: 's', channel: 1, title: 'Claude Code', engine: 'claude', runId: 'r', running: true, attention: null, cols: 999999, rows: 24 }]);
    expect(connection.channels).toEqual([expect.objectContaining({ sessionId: 's', cols: null, rows: 24 })]);
    for (const mirror of connection.mirrors.values()) mirror.dispose();
  });

  it('knows its own tailnet from its Tailscale name, with no other computer online', async () => {
    const SPARE = '44444444-4444-4444-8444-444444444444'; const asked: string[] = [];
    const advertised = [{ id: SPARE, name: 'Spare', url: 'https://spare.tail9999.ts.net/' }, { id: PC, name: 'Obsidian-Halo', url: 'https://pc.tail1234.ts.net/' }];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => advertised, () => {}, quiet, (async (input: string | URL | Request) => { asked.push(String(input)); return new Response('{}', { status: 503 }); }) as typeof fetch);
    cleanup.push(() => mac.stop()); mac.tailnet = () => 'tail1234.ts.net';
    expect(mac.status().find((item) => item.id === SPARE)?.url).toBeNull(); expect(mac.status().find((item) => item.id === PC)?.url).toBe('https://pc.tail1234.ts.net/');
    await mac.discover(); await expect(mac.link(SPARE, '123456')).rejects.toMatchObject({ code: 'LINK_ADDRESS' });
    expect(asked.some((url) => url.includes('tail9999'))).toBe(false); expect(asked).toContain('https://pc.tail1234.ts.net/api/hello');
  });

  // Before, a Drive record naming http://localhost:<port> was asked who it is, and sent a typed link code, as siblingOrigin already refused it.
  it('never asks, or sends a link code to, a loopback address from the Drive folder', async () => {
    LinkedComputers.loopback = false; const asked: string[] = [];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: 'http://localhost:5173/' }, { id: '44444444-4444-4444-8444-444444444444', name: 'Spare', url: 'http://127.0.0.1:8080/' }], () => {}, quiet, (async (input: string | URL | Request) => { asked.push(String(input)); return new Response(JSON.stringify({ computer: { id: PC, name: 'Obsidian-Halo' } })); }) as typeof fetch);
    cleanup.push(() => mac.stop());
    await mac.discover(); expect(asked).toEqual([]); expect(mac.status().map((item) => item.url)).toEqual([null, null]);
    await expect(mac.link(PC, 'CODE123456')).rejects.toMatchObject({ code: 'LINK_ADDRESS' }); expect(asked).toEqual([]);
  });

  it('gives a phone’s typing to a linked computer a time limit, but not the window’s, which queues keys behind each other', async () => {
    const root = temporary(); keep(root, 'http://127.0.0.1:1/'); const signals: (AbortSignal | null | undefined)[] = [];
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet, (async (_input: string | URL | Request, init?: RequestInit) => { signals.push(init?.signal); return new Response('{}'); }) as typeof fetch);
    cleanup.push(() => mac.stop());
    await mac.input(PC, 's', 'r', 'y'); expect(signals).toEqual([undefined]);
    const link = { id: PC, name: 'Obsidian-Halo', url: 'http://127.0.0.1:1/', token: TOKEN, linkedAt: '' };
    (mac as unknown as { connections: Map<string, unknown> }).connections.set(PC, { link, channels: [{ sessionId: 's' }] });
    await mac.write('s', 'r', 'y'); expect(signals[1]).toBeInstanceOf(AbortSignal); expect(INPUT_TIMEOUT).toBe(8000);
    (mac as unknown as { connections: Map<string, unknown> }).connections.clear();
  });

  it('drops and closes a stream whose event never ends', async () => {
    const root = temporary(); keep(root, 'http://127.0.0.1:1/'); let signal: AbortSignal | null | undefined;
    const piece = new TextEncoder().encode('x'.repeat(8 * 1024 * 1024));
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes('api/stream')) return new Response('{}');
      signal ??= init?.signal; let sent = 0;
      return new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ === 0) controller.enqueue(new TextEncoder().encode('event: output\ndata: ')); else if (sent < 8) controller.enqueue(piece); } }));
    }) as typeof fetch;
    const mac = new LinkedComputers(root, () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet, fetcher); cleanup.push(() => mac.stop()); mac.start();
    await until(() => Boolean(mac.status()[0]?.error), 'the dropped stream');
    expect(mac.status()[0].error).toBe('Obsidian-Halo sent more in one piece than Trace takes, so the connection was dropped.');
    // The oversized stream itself is closed, not left open behind the next connection.
    expect(signal?.aborted).toBe(true);
  });

  it('stops telling linked computers this one is in use once the window that watched them is gone', async () => {
    const posts: string[] = [];
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [], () => {}, quiet, (async (input: string | URL | Request) => { posts.push(String(input)); return new Response('{}'); }) as typeof fetch, () => 0);
    cleanup.push(() => mac.stop());
    mac.watch(PC); expect((mac as unknown as { activeTimer: unknown }).activeTimer).not.toBeNull();
    mac.unwatchAll(); expect((mac as unknown as { activeTimer: unknown }).activeTimer).toBeNull();
    expect((mac as unknown as { watching: Set<string> }).watching.size).toBe(0);
  });
});

describe('a linked computer that answers not found (audit F11)', () => {
  it('says to update Trace there instead of showing its words', () => {
    for (const message of ['Not found.', 'Test-Mac did not accept the request (404).', 'Gone.']) {
      expect(isOldTrace(new LinkFailed(message, 404))).toBe(true);
      expect(connectionError(new LinkFailed(message, 404), 'Test-Mac')).toBe('Update Trace on Test-Mac: it answered, but is too old to show its channels here.');
    }
  });
  it('keeps other answers and failures as they were, whatever their words say (the status decides, never the message)', () => {
    expect(isOldTrace(new LinkFailed('Test-Mac did not accept the request (500).', 500))).toBe(false);
    for (const message of ['Not found.', 'Channel not found.', 'Test-Mac did not accept the request (404).']) { expect(isOldTrace(new LinkFailed(message, 400))).toBe(false); expect(isOldTrace(new HubError('LINK_FAILED', message))).toBe(false); }
    expect(connectionError(new LinkFailed('Channel not found.', 409), 'Test-Mac')).toBe('Channel not found.');
    expect(connectionError(new HubError('LINK_REVOKED', 'Test-Mac no longer accepts this computer.'), 'Test-Mac')).toBe('Test-Mac no longer accepts this computer.');
    expect(connectionError(new Error('socket'), 'Test-Mac')).toBe('Test-Mac could not be reached.');
  });
});
