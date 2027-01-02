import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotData, BotSaved } from '../../../shared/bots';
import type { EngineInfo } from '../../../shared/ipc';
import type { RemoteBots, RemoteRoom } from '../../../shared/remote';
import type { Task } from '../../../shared/workbench';
import { BotService, type BotChatRequest, type BotHost } from '../bots/service';
import { LinkedComputers } from './linked-computers';
import { remoteBots, remoteRoom, runBotRoom } from './phone-data';
import { RemoteServer, type RemoteHost } from './remote-server';

/** A team's Team room for a phone and a linked computer (docs/bots.md, section 23.9), through to the real BotService over HTTP. */
const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const item of cleanup.splice(0).reverse()) await item(); });
beforeEach(() => { LinkedComputers.loopback = true; });
const info = { engine: 'claude', available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true } as EngineInfo;
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const temporary = () => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-room-remote-'))); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true })); return root; };

/** The computer as main.ts wires it: a real BotService, /api/bots from its data, /api/bot-room through runBotRoom. */
async function served() {
  const root = temporary(); const app = path.join(root, 'projects', 'App'); fs.mkdirSync(app, { recursive: true }); const now = new Date('2026-12-15T12:00:00Z');
  const delivered: BotChatRequest[] = []; const interrupted: string[] = [];
  const host: BotHost = {
    ready: () => true, held: () => null, deliver: async (request) => { delivered.push(request); return 'sent'; },
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args(info), cwd: '/bots/home', env: {}, stdin }), run: () => ({ done: new Promise(() => {}), stop: () => {} }),
    runner: () => null, memoryTitles: () => [], writeMemory: () => randomUUID(), notify: () => {}, notice: () => {}, changed: () => {}, usage: () => null,
    interruptChat: (sessionId) => { interrupted.push(sessionId); return true; }, stopChat: () => {}, knownProject: (directory) => directory === app,
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, list: () => [], add: async (fields) => ({ id: randomUUID(), ...fields, scope: ['**'], status: 'queued', verificationId: null, createdAt: now.toISOString() }) as Task, note: () => {}, open: async () => {}, changed: () => {} },
  };
  const service = new BotService(path.join(root, 'storage'), host, () => now);
  const ask = async (request: Record<string, unknown>) => await service.execute(request) as BotData & Partial<BotSaved>;
  await ask({ action: 'bot-team-add', directory: app, start: 'lead', engine: 'claude' });
  const scout = service.store.bots()[0];
  const own = (await ask({ action: 'bot-save', bot: { name: 'Loner', title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: 'Work alone.', facts: [], skills: [], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } } })).bots.find((bot) => bot.name === 'Loner')!;
  const hostRemote: RemoteHost = { sessions: () => [], running: () => [], write: () => {}, bots: () => remoteBots(service.data(), (id) => id), botRoom: (request) => runBotRoom(service, request) };
  const server = new RemoteServer(path.join(root, 'remote'), hostRemote, 0, '', async () => 'sent'); cleanup.push(() => server.stop()); await server.setEnabled(true);
  const base = `http://127.0.0.1:${server.address}`;
  const device = async (kind: 'phone' | 'computer') => {
    const code = server.pair(kind).pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: kind, ...(kind === 'computer' ? { machineId: randomUUID() } : {}) }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const answer = async (response: Response) => ({ status: response.status, body: await response.json().catch(() => ({})) as RemoteRoom & { error?: string } });
    return { token, read: async (team: string) => answer(await fetch(`${base}/api/bot-room?team=${encodeURIComponent(team)}`, { headers })), post: async (route: 'send' | 'stop', body: unknown) => answer(await fetch(`${base}/api/bot-room-${route}`, { method: 'POST', headers, body: JSON.stringify(body) })), bots: async () => await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots };
  };
  return { root, app, service, scout, own, server, base, delivered, interrupted, device, ask };
}

describe('a team’s room on the phone: GET /api/bot-room, POST /api/bot-room-send and -stop', () => {
  it('lets every paired phone read a room, but only one that may start agents write to it or stop a bot; the computer refuses (403) a watch-only phone before the request is read', async () => {
    const { service, scout, server, device, delivered, interrupted, app } = await served(); const phone = await device('phone'); const key = (await phone.bots()).teams!.find((team) => team.name === 'App')!.key;
    // Reading: a watch-only phone sees the room (empty), by the team's key, with no folder in it.
    expect(await phone.read(key)).toMatchObject({ status: 200, body: { team: { key, name: 'App', paused: false, lead: scout.id }, messages: [], working: [] } });
    // Writing and stopping, watch-only: 403 for a well-formed request and for one that is none, and nothing happened.
    for (const [route, body] of [['send', { team: key, text: 'What needs me today?' }], ['send', { nonsense: true }], ['stop', { team: key, botId: scout.id }], ['stop', 'nothing']] as const) expect([route, (await phone.post(route, body)).status]).toEqual([route, 403]);
    expect(delivered).toEqual([]); expect(interrupted).toEqual([]); expect((await phone.read(key)).body.messages).toEqual([]);
    // Allowed: the message is the room's own (a team of one answers it itself); the room shows the person's message and Scout's work.
    server.setCanRun(server.status().devices[0].id, true);
    const sent = await phone.post('send', { team: key, text: 'What needs me today?' }); expect(sent.status).toBe(200);
    expect(sent.body.messages.map((message) => message.kind)).toEqual(['person', 'work']); expect(sent.body.working).toEqual([expect.objectContaining({ botId: scout.id })]);
    expect(delivered).toHaveLength(1); expect(delivered[0].sessionId).toBe(scout.chatSessionId);
    // The bot answers: its card shows the state and the result. Nothing of the turn's run, session, marker or the computer's folders is sent.
    service.chatEvent(scout.chatSessionId, 'assistant', false, 'Two things need you.'); service.chatEvent(scout.chatSessionId, 'done', false); await flush();
    const read = await phone.read(key); const work = read.body.messages.find((message) => message.kind === 'work')!;
    expect(work).toMatchObject({ kind: 'work', name: 'Scout', botId: scout.id, state: 'done', text: expect.stringContaining('Two things need you.') });
    const text = JSON.stringify(read.body); for (const secret of [app, path.dirname(app), 'runId', 'sessionId', 'marker', scout.chatSessionId]) expect(text).not.toContain(secret);
    expect(Object.keys(work).sort()).toEqual(['at', 'botId', 'id', 'kind', 'name', 'request', 'state', 'text']);
    // Stop: a second request, then Stop on its card; refused again to a watch-only phone made watch-only meanwhile.
    await phone.post('send', { team: key, text: 'And the day after?' }); const card = (await phone.read(key)).body.working[0];
    server.setCanRun(server.status().devices[0].id, false); expect((await phone.post('stop', { team: key, botId: scout.id, work: card.work })).status).toBe(403); expect(interrupted).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    const stopped = await phone.post('stop', { team: key, botId: scout.id, work: card.work }); expect(stopped).toMatchObject({ status: 200, body: { stopped: { running: true, waiting: 0 } } }); expect(interrupted).toEqual([scout.chatSessionId]);
    expect(service.data().bots).toHaveLength(2);
  });

  it('knows a team only by the key /api/bots gave it: a folder, a made-up key or a team that is gone is refused, and the bots with their own folder have no room', async () => {
    const { server, device, app, own } = await served(); const phone = await device('phone'); server.setCanRun(server.status().devices[0].id, true);
    const seen = await phone.bots(); const key = seen.teams!.find((team) => team.name === 'App')!.key; const loose = seen.teams!.find((team) => team.own)!.key; expect(own.name).toBe('Loner');
    // Not a key: a path, the team's own key, an empty one. 400, and nothing is read from the folder.
    for (const bad of [app, `project:${app}`, '', 'own', 't123']) { expect([bad, (await phone.read(bad)).status]).toEqual([bad, 400]); expect([bad, (await phone.post('send', { team: bad, text: 'hi' })).status]).toEqual([bad, 400]); }
    expect((await phone.post('send', { team: key, text: 'hi', directory: app })).status).toBe(400); expect((await phone.post('stop', { team: key, botId: 'nope' })).status).toBe(400);
    // A key that is well formed but is no team's here (a key from before Trace started again): said in words.
    const gone = await phone.read('t00000000000000000000'); expect(gone).toMatchObject({ status: 409, body: { error: 'This team is no longer on the computer. Refresh the list.' } });
    expect((await phone.post('send', { team: 't00000000000000000000', text: 'hi' })).status).toBe(409);
    // The own-folder group is named `own`, which no route takes: 400. Asked of the helper, it is refused in words.
    expect(loose).toBe('own'); expect((await phone.read(loose)).status).toBe(400);
  });

  it('says why a message was refused in the computer’s own words (too long, a team that is paused, an unknown @name) and keeps nothing', async () => {
    const { server, device, service, app } = await served(); const phone = await device('phone'); server.setCanRun(server.status().devices[0].id, true);
    const key = (await phone.bots()).teams!.find((team) => team.name === 'App')!.key;
    const long = await phone.post('send', { team: key, text: 'x'.repeat(4001) }); expect(long.status).toBe(409); expect(long.body.error).toContain('characters over the 4,000');
    expect((await phone.post('send', { team: key, text: 'x'.repeat(9000) })).status).toBe(400);
    const unknown = await phone.post('send', { team: key, text: '@Nobody hello' }); expect(unknown).toMatchObject({ status: 409, body: { error: expect.stringContaining('No bot in this team is called Nobody') } });
    await service.execute({ action: 'bot-team-pause', directory: app, paused: true }); const paused = await phone.post('send', { team: key, text: 'hello' }); expect(paused.status).toBe(409); expect(paused.body.error).toContain('is paused');
    expect((await phone.read(key)).body).toMatchObject({ messages: [], team: { paused: true } });
  });

  it('answers a linked computer as a phone that may start and stop agents, and a host with no room says so', async () => {
    const { device } = await served(); const computer = await device('computer'); const key = (await computer.bots()).teams!.find((team) => team.name === 'App')!.key;
    expect((await computer.post('send', { team: key, text: 'Status?' })).status).toBe(200); expect((await computer.read(key)).body.messages.map((message) => message.kind)).toEqual(['person', 'work']);
    const root = temporary(); const bare = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} }, 0, '', async () => 'sent'); cleanup.push(() => bare.stop()); await bare.setEnabled(true);
    const code = bare.pair('phone').pairing!.code; const { token } = await (await fetch(`http://127.0.0.1:${bare.address}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'p' }) })).json() as { token: string };
    expect((await fetch(`http://127.0.0.1:${bare.address}/api/bot-room?team=${key}`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(409);
  });
});

describe('remoteRoom and runBotRoom', () => {
  it('shapes a room without the turn’s run, session or marker, a panel’s evidence or the folder, and refuses what is not a team here', async () => {
    const { service, scout, app } = await served();
    const view = await service.execute({ action: 'bot-room-send', directory: app, text: 'Hello team' }) as import('../../../shared/bot-room').BotRoomView; expect(view.team.directory).toBe(app); expect(JSON.stringify(view)).toContain('sessionId');
    const shaped = remoteRoom(view, { key: 'tabcdefabcdefabcdefab', name: 'App', paused: false }); const text = JSON.stringify(shaped);
    expect(shaped.team).toEqual({ key: 'tabcdefabcdefabcdefab', name: 'App', paused: false, lead: scout.id }); for (const secret of [app, 'sessionId', 'runId', 'marker', 'directory']) expect(text).not.toContain(secret);
    await expect(runBotRoom(service, { action: 'read', team: 't00000000000000000000' })).rejects.toMatchObject({ code: 'TEAM_MISSING' });
  });
});

describe('a linked computer reads and writes another computer’s team room', () => {
  /** Two Traces on this one computer: the "other" one is served above; this one links to it. */
  async function linked() {
    const made = await served(); const MAC = '22222222-2222-4222-8222-222222222222'; const PC = '11111111-1111-4111-8111-111111111111';
    made.server.identity = { id: PC, name: 'Obsidian-Halo' };
    const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: `${made.base}/` }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
    cleanup.push(() => mac.stop()); await mac.link(PC, made.server.pair('computer').pairing!.code);
    return { ...made, mac, PC };
  }
  it('reads its bots by team (names and what each is doing, no folder, no picture) and each room by the team’s key', async () => {
    const { mac, PC, app, scout } = await linked(); const teams = await mac.botTeams(PC);
    expect(teams.teams.map((team) => [team.name, team.own === true, team.bots.map((bot) => bot.name)])).toEqual([['App', false, ['Scout']], ['Not in a project', true, ['Loner']]]);
    expect(JSON.stringify(teams)).not.toContain(app); expect(JSON.stringify(teams)).not.toContain('avatar');
    const key = teams.teams[0].key; expect(teams.teams[0].lead).toBe(scout.id);
    const room = await mac.botRoom(PC, { action: 'read', team: key }); expect(room).toMatchObject({ team: { key, name: 'App', lead: scout.id }, messages: [], working: [] });
    const sent = await mac.botRoom(PC, { action: 'send', team: key, text: 'Review the latest change' }); expect(sent.messages.map((message) => message.kind)).toEqual(['person', 'work']);
    const card = sent.working[0]; const stopped = await mac.botRoom(PC, { action: 'stop', team: key, botId: card.botId, work: card.work }); expect(stopped.stopped).toEqual({ running: true, waiting: 0 });
    // What the computer there refuses reaches the tab as its own sentence.
    await expect(mac.botRoom(PC, { action: 'read', team: 't00000000000000000000' })).rejects.toMatchObject({ message: 'This team is no longer on the computer. Refresh the list.' });
  });
  it('drops a message of a kind it does not know without losing the room, cuts long text, and refuses an answer that is no room', async () => {
    const { mac, PC, server } = await linked(); const host = (server as unknown as { host: RemoteHost }).host; const base = { team: { key: 'tabcdefabcdefabcdefab', name: 'App', paused: false, lead: null }, working: [] };
    host.botRoom = async () => ({ ...base, messages: [{ kind: 'person', id: 'a', at: '2026-12-15T12:00:00Z', text: 'x'.repeat(30000), ask: 'x' }, { kind: 'hologram', id: 'b' }, { kind: 'note', id: 'c', at: 'now', text: 'Hi' }] }) as unknown as RemoteRoom;
    const room = await mac.botRoom(PC, { action: 'read', team: 'tabcdefabcdefabcdefab' }); expect(room.messages.map((message) => message.kind)).toEqual(['person', 'note']); expect((room.messages[0] as { text: string }).text.length).toBeLessThanOrEqual(20000);
    host.botRoom = async () => ({ nope: true }) as unknown as RemoteRoom; await expect(mac.botRoom(PC, { action: 'read', team: 'tabcdefabcdefabcdefab' })).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent a team room Trace could not read.' });
  });
  it('tells the person to update Trace there when it has no teams or no room routes (an older Trace answers 404)', async () => {
    const { mac, PC, server } = await linked(); const host = (server as unknown as { host: RemoteHost }).host;
    host.bots = () => ({ pausedAll: false, bots: [] }); await expect(mac.botTeams(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to see its bot teams from here.' });
    host.bots = () => ({ nope: true }) as never; await expect(mac.botTeams(PC)).rejects.toMatchObject({ code: 'LINK_FAILED' });
    (mac as unknown as { fetcher: unknown }).fetcher = async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
    await expect(mac.botTeams(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to see its bots from here.' });
    for (const request of [{ action: 'read', team: 'tabcdefabcdefabcdefab' }, { action: 'send', team: 'tabcdefabcdefabcdefab', text: 'x' }, { action: 'stop', team: 'tabcdefabcdefabcdefab', botId: randomUUID() }] as const)
      await expect(mac.botRoom(PC, request)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to use its team rooms from here.' });
  });
});
