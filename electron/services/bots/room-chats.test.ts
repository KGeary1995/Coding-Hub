import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Bot, BotData, BotInput, BotLevel, BotSaved } from '../../../shared/bots';
import { BOT_CHAT_LIMIT } from '../../../shared/bot-chat';
import type { BotRoomView, RoomWork } from '../../../shared/bot-room';
import type { StopBy } from '../../../shared/chat';
import type { EngineInfo } from '../../../shared/ipc';
import type { Task } from '../../../shared/workbench';
import type { ChannelConfig } from '../../../shared/types';
import { BotChats, type BotChatsHost } from './chats';
import { BotService, type BotHost } from './service';

/**
 * The Team room joined to the chats the host runs (docs/bots.md, sections 22 and 23): a room turn is delivered by
 * BotService through BotChats, as main.ts wires them (`BotHost.deliver` → `BotChats.deliver`), with no window. The chat is
 * started when it is stopped, inside the allowance of 4; every chat busy, the request waits and says so; and the host
 * half's rules hold on this path: levels, the queue's note, Stop (also while the chat is starting), pause, a Round Table.
 */
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const info = { engine: 'claude', available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true } as EngineInfo;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-room-chats-'))); roots.push(root);
  const app = path.join(root, 'projects', 'App'); fs.mkdirSync(app, { recursive: true }); const storage = path.join(root, 'storage');
  const clock = { now: new Date('2026-12-15T12:00:00Z') };
  /** The chats as PtyManager would hold them: a run for each that started, and whether its turn is open. */
  const runs = new Map<string, { runId: string; turnOpen: boolean; awaiting: boolean }>();
  const started: { sessionId: string; config: ChannelConfig }[] = []; const stopped: string[] = []; const sent: { sessionId: string; text: string }[] = [];
  const caps: { sessionId: string; level: BotLevel; marker: string }[] = []; const interrupted: { sessionId: string; by: StopBy | undefined }[] = []; const tables = new Set<string>();
  /** A start that waits to be let go, so something can happen while a chat is starting. */
  const gate: { wait: Promise<void> | null } = { wait: null };
  let service!: BotService; let chats!: BotChats;
  const host: BotHost = {
    ready: () => true, held: () => null,
    // As main.ts: a bot's chat that is no channel of the workspace is the host's own.
    deliver: (request, turn) => chats.deliver(request, turn),
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args(info), cwd: '/bots/home', env: {}, stdin }),
    run: () => ({ done: new Promise(() => {}), stop: () => {} }),
    runner: () => null, memoryTitles: () => [], writeMemory: () => randomUUID(), notify: () => {}, botAlert: () => true, notice: () => {}, changed: () => {},
    // PtyManager.interruptTurn: only an open turn is stopped, and its reply then ends as stopped.
    interruptChat: (sessionId, by) => { interrupted.push({ sessionId, by }); const run = runs.get(sessionId); if (!run?.turnOpen) return false; run.turnOpen = false; chats.chatEvent({ sessionId, runId: run.runId, event: { type: 'done', isError: true, error: 'STOPPED', ...(by ? { stopped: by } : {}) } }); service.chatEvent(sessionId, 'done', true); return true; },
    atTable: (sessionId) => tables.has(sessionId), stopChat: () => {}, knownProject: (directory) => directory === app,
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, add: async (fields) => ({ id: randomUUID(), ...fields, scope: ['**'], status: 'queued', verificationId: null, createdAt: clock.now.toISOString() }) as Task, note: () => {}, open: async () => {}, changed: () => {} },
  };
  service = new BotService(storage, host, () => clock.now);
  const chatsHost: BotChatsHost = {
    bots: () => service.store.bots(), refusal: (bot) => service.chatRefusal(bot.chatSessionId), folderOf: (bot) => service.store.folderOf(bot), profileOf: () => null, inWorkspace: () => false, hasConversation: () => false,
    start: async (sessionId, _cwd, config) => { if (gate.wait) await gate.wait; started.push({ sessionId, config }); const runId = randomUUID(); runs.set(sessionId, { runId, turnOpen: false, awaiting: false }); chats.sessionEvent({ type: 'started', sessionId, runId, engine: 'claude', pid: 4242, cwd: root }); return { runId }; },
    stop: async (sessionId, runId) => { stopped.push(sessionId); runs.delete(sessionId); chats.sessionEvent({ type: 'exit', sessionId, runId, exitCode: 0 }); },
    // PtyManager.chatRemote: the turn opens as the message goes in, and the chat says so (`user`), which main.ts passes to both.
    send: (reference, text) => { sent.push({ sessionId: reference.sessionId, text }); runs.get(reference.sessionId)!.turnOpen = true; chats.chatEvent({ sessionId: reference.sessionId, runId: reference.runId, event: { type: 'user', text, images: 0 } }); service.chatEvent(reference.sessionId, 'user', false, text); },
    state: (sessionId) => runs.get(sessionId) ?? null,
    cap: (sessionId, level, marker) => { caps.push({ sessionId, level, marker }); }, uncap: () => {}, changed: () => {},
  };
  chats = new BotChats(storage, chatsHost, { now: () => clock.now.getTime() });
  const ask = async (request: Record<string, unknown>) => await service.execute(request) as BotData & Partial<BotSaved>;
  const send = async (text: string) => { const view = await service.execute({ action: 'bot-room-send', directory: app, text }) as BotRoomView; await flush(); return view; };
  const read = async () => await service.execute({ action: 'bot-room', directory: app }) as BotRoomView;
  const works = async () => (await read()).messages.filter((message): message is RoomWork => message.kind === 'work');
  const notes = async () => (await read()).messages.flatMap((message) => message.kind === 'note' ? [message.text] : []);
  /** A team: Scout leads it, with these mates by role. */
  const team = async (mates: [string, string][] = [['Vera', 'reviewer'], ['Tess', 'tester']]): Promise<Record<string, Bot>> => {
    await ask({ action: 'bot-team-add', directory: app, start: 'lead', engine: 'claude' });
    for (const [name, role] of mates) await ask({ action: 'bot-add', directory: app, name, role, engine: 'claude' });
    return Object.fromEntries(service.store.bots().map((bot) => [bot.name, bot]));
  };
  const set = async (id: string, change: Partial<BotInput>) => { const { id: _id, routines: _r, createdAt: _c, chatSessionId: _s, paused: _p, ...input } = service.store.bot(id); await ask({ action: 'bot-save', bot: { ...input, ...change, id } }); };
  /** The chat's reply ends, as its stream says it. */
  const reply = async (bot: Bot, text: string) => { const run = runs.get(bot.chatSessionId)!; run.turnOpen = false; service.chatEvent(bot.chatSessionId, 'assistant', false, text); chats.chatEvent({ sessionId: bot.chatSessionId, runId: run.runId, event: { type: 'done', isError: false, error: null } }); service.chatEvent(bot.chatSessionId, 'done', false); await flush(); };
  const to = (bot: Bot) => sent.filter((item) => item.sessionId === bot.chatSessionId);
  return { root, app, clock, service, chats, runs, started, stopped, sent, caps, interrupted, tables, gate, ask, send, read, works, notes, team, set, reply, to };
}

describe('a Team room turn in a chat the host runs', () => {
  it('starts the named bot’s stopped chat with no window, caps the turn at the bot’s own level by its marker, and ends in the room with the reply', async () => {
    const env = setup(); const { Scout, Vera } = await env.team(); await env.set(Vera.id, { permissions: 'edits', routineLevel: 'ask' });
    expect(env.chats.list()).toEqual([]);
    await env.send('@Vera review the latest change');
    expect(env.started.map((item) => item.sessionId)).toEqual([Vera.chatSessionId]); expect(env.started[0].config).toMatchObject({ engine: 'claude', chat: true, permissions: 'edits' });
    const message = env.to(Vera)[0].text; const head = message.split('\n')[0]; expect(head).toMatch(/^\[Team room · request [0-9a-f]{8}\]$/);
    expect(env.caps).toEqual([{ sessionId: Vera.chatSessionId, level: 'edits', marker: head }]);
    expect(env.to(Scout)).toEqual([]);
    const [work] = await env.works(); expect(work).toMatchObject({ botId: Vera.id, state: 'working', sessionId: Vera.chatSessionId, marker: head });
    expect((await env.read()).working).toEqual([{ botId: Vera.id, runId: work.runId, work: work.id, state: 'working' }]);
    await env.reply(Vera, 'It reads well.\nLesson: check the tests first');
    expect((await env.works())[0]).toMatchObject({ state: 'done', text: 'It reads well.' }); expect((await env.read()).working).toEqual([]);
  });

  it('starts the chat again for the next request after it stopped, and sends a second request to a running chat without another start', async () => {
    const env = setup(); const { Vera } = await env.team();
    await env.send('@Vera first'); await env.reply(Vera, 'Done one.');
    await env.send('@Vera second'); expect(env.started).toHaveLength(1); expect(env.to(Vera)).toHaveLength(2); await env.reply(Vera, 'Done two.');
    // Idle for five minutes: its chat stops by itself; the next room request starts it again.
    env.clock.now = new Date(env.clock.now.getTime() + 6 * 60_000); env.chats.tick(); await flush(); expect(env.stopped).toEqual([Vera.chatSessionId]);
    await env.send('@Vera third'); expect(env.started).toHaveLength(2); expect(env.to(Vera)).toHaveLength(3);
    expect((await env.works()).map((work) => work.state)).toEqual(['done', 'done', 'working']);
  });

  it('the lead’s turn and the teammate it hands the request to each run in their own chat, the handed-on one at the lowest level', async () => {
    const env = setup(); const { Scout, Vera } = await env.team(); await env.set(Vera.id, { permissions: 'full', routineLevel: 'edits' }); await env.set(Scout.id, { permissions: 'ask' });
    await env.send('Review the latest change');
    expect(env.started.map((item) => item.sessionId)).toEqual([Scout.chatSessionId]); expect(env.caps[0]).toMatchObject({ sessionId: Scout.chatSessionId, level: 'ask' });
    await env.reply(Scout, 'Vera reviews changes.\nHandoff: Vera: review the latest change');
    expect(env.started.map((item) => item.sessionId)).toEqual([Scout.chatSessionId, Vera.chatSessionId]);
    // Vera at Full access, her routines at Allow edits, the lead at Ask: the handed-on request runs at Ask.
    expect(env.caps[1]).toMatchObject({ sessionId: Vera.chatSessionId, level: 'ask' });
    expect((await env.read()).messages.map((message) => message.kind)).toEqual(['person', 'work', 'handoff', 'work']);
    expect(env.to(Vera)[0].text).toContain('Scout, the team lead, handed you this request.');
    await env.reply(Vera, 'Two things to fix.'); expect((await env.works()).map((work) => [work.name, work.state])).toEqual([['Scout', 'done'], ['Vera', 'done']]);
  });

  it('keeps the queue: a request to a bot that is busy waits with the room’s note, and goes to the same chat when the first ends', async () => {
    const env = setup(); const { Vera } = await env.team();
    await env.send('@Vera first job'); await env.send('@Vera second job');
    expect(await env.notes()).toEqual(['Vera is in the middle of “first job”. It will do this as soon as that is done.']);
    expect((await env.works()).map((work) => work.state)).toEqual(['working', 'waiting']); expect(env.to(Vera)).toHaveLength(1);
    await env.reply(Vera, 'First done.');
    expect(env.to(Vera)).toHaveLength(2); expect(env.started).toHaveLength(1); expect((await env.works()).map((work) => work.state)).toEqual(['done', 'working']);
  });
});

describe('the allowance of 4 bots’ chats', () => {
  it('holds a room request while all 4 chats are busy, saying so in its work message, and sends it once one is free (the idle one stopped to make room)', async () => {
    const env = setup(); const bots = await env.team([['Vera', 'reviewer'], ['Tess', 'tester'], ['Quill', 'writer'], ['Rhea', 'researcher']]);
    expect(BOT_CHAT_LIMIT).toBe(4);
    await env.send('@Scout @Vera @Tess @Quill long job'); expect(env.started).toHaveLength(4);
    await env.send('@Rhea look this up');
    expect(env.started).toHaveLength(4); expect(env.to(bots.Rhea)).toEqual([]);
    const waiting = (await env.works()).find((work) => work.botId === bots.Rhea.id)!;
    expect(waiting).toMatchObject({ state: 'waiting', text: 'Waiting: all 4 bots’ chats are busy. It goes as soon as one is free.' });
    expect((await env.read()).working.find((item) => item.botId === bots.Rhea.id)).toMatchObject({ state: 'waiting' });
    // Vera's reply ends: her chat is idle, so it is the one stopped, and Rhea's chat starts with the request.
    await env.reply(bots.Vera, 'Done.'); await env.service.tick(); await flush();
    expect(env.stopped).toEqual([bots.Vera.chatSessionId]); expect(env.started.at(-1)!.sessionId).toBe(bots.Rhea.chatSessionId); expect(env.to(bots.Rhea)).toHaveLength(1);
    const now = (await env.works()).find((work) => work.botId === bots.Rhea.id)!; expect(now.state).toBe('working'); expect(now.text).toBeUndefined();
    expect(env.runs.size).toBe(4);
  });

  it('gives a request up after 30 minutes of every chat busy, and the room says why', async () => {
    const env = setup(); const bots = await env.team([['Vera', 'reviewer'], ['Tess', 'tester'], ['Quill', 'writer'], ['Rhea', 'researcher']]);
    await env.send('@Scout @Vera @Tess @Quill long job'); await env.send('@Rhea look this up');
    env.clock.now = new Date(env.clock.now.getTime() + 31 * 60_000); await env.service.tick(); await flush();
    expect((await env.works()).find((work) => work.botId === bots.Rhea.id)).toMatchObject({ state: 'failed', text: 'Not sent: for 30 minutes all 4 bots’ chats were busy.' });
    expect(env.to(bots.Rhea)).toEqual([]);
  });
});

describe('the hold, Stop, pause and a Round Table on this path', () => {
  it('holds a room request while the person writes in that bot’s chat, and sends it when they have stopped', async () => {
    const env = setup(); const { Vera } = await env.team();
    env.chats.setWriting(Vera.chatSessionId, true, true);
    await env.send('@Vera check it'); expect(env.started).toEqual([]);
    expect((await env.works())[0]).toMatchObject({ state: 'waiting', text: 'Waiting: you are writing in the bot’s chat, or it is busy.' });
    env.chats.setWriting(Vera.chatSessionId, false); await env.service.tick(); await flush();
    expect(env.to(Vera)).toHaveLength(1); expect((await env.works())[0].state).toBe('working');
  });

  it('Stop stops the turn under way as the person’s, and nothing is read from the half answer', async () => {
    const env = setup(); const { Vera } = await env.team();
    await env.send('@Vera long job');
    const view = await env.service.execute({ action: 'bot-room-stop', directory: env.app, botId: Vera.id }) as BotRoomView; await flush();
    expect(env.interrupted).toEqual([{ sessionId: Vera.chatSessionId, by: 'you' }]); expect(env.runs.get(Vera.chatSessionId)!.turnOpen).toBe(false);
    expect(view.working).toEqual([]); expect((await env.works())[0]).toMatchObject({ state: 'stopped', text: 'Stopped by you.' });
    expect(env.service.running).toBe(false);
  });

  it('Stop while the chat is still starting stops the turn the moment its message goes in', async () => {
    const env = setup(); const { Vera } = await env.team();
    let release!: () => void; env.gate.wait = new Promise((resolve) => { release = resolve; });
    await env.send('@Vera long job'); expect(env.to(Vera)).toEqual([]); expect((await env.works())[0].state).toBe('waiting');
    await env.service.execute({ action: 'bot-room-stop', directory: env.app, botId: Vera.id }); await flush();
    expect((await env.works())[0]).toMatchObject({ state: 'stopped', text: 'Stopped by you.' });
    env.gate.wait = null; release(); await flush();
    // Its message went in all the same (the start was under way), and its turn was stopped at once.
    expect(env.to(Vera)).toHaveLength(1); expect(env.interrupted.at(-1)).toEqual({ sessionId: Vera.chatSessionId, by: 'you' }); expect(env.runs.get(Vera.chatSessionId)!.turnOpen).toBe(false);
    expect((await env.works())[0]).toMatchObject({ state: 'stopped', text: 'Stopped by you.' }); expect((await env.read()).working).toEqual([]);
  });

  it('a paused bot is told nothing and its chat is not started; pausing a bot at work stops its room turn', async () => {
    const env = setup(); const { Vera, Tess } = await env.team();
    await env.ask({ action: 'bot-pause', id: Tess.id, paused: true });
    await env.send('@Tess @Vera check it');
    expect(env.started.map((item) => item.sessionId)).toEqual([Vera.chatSessionId]); expect(await env.notes()).toEqual(['Tess is paused and did not see this.']);
    await env.ask({ action: 'bot-pause', id: Vera.id, paused: true }); await flush();
    expect(env.interrupted.at(-1)).toEqual({ sessionId: Vera.chatSessionId, by: 'trace' });
    expect((await env.works())[0]).toMatchObject({ state: 'stopped', text: 'Stopped: the bot was paused.' });
    // And a request left waiting for a paused bot's chat never starts it.
    expect(env.started).toHaveLength(1);
  });

  it('sends no room request to a chat at a Round Table, and refuses a lead that sits at one', async () => {
    const env = setup(); const { Scout, Vera } = await env.team(); env.tables.add(Vera.chatSessionId);
    await env.send('@Vera check it'); expect(env.started).toEqual([]);
    expect(await env.notes()).toEqual(['Vera is at a Round Table, so this was not sent to it. Ask again when its table is closed.']);
    env.tables.add(Scout.chatSessionId);
    await expect(env.service.execute({ action: 'bot-room-send', directory: env.app, text: 'Anything new?' })).rejects.toMatchObject({ code: 'ROOM_NO_LEAD' });
    expect(env.started).toEqual([]);
  });
});
