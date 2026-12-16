import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Bot } from '../../../shared/bots';
import { CONTINUE_REQUEST, type BotChatView } from '../../../shared/bot-chat';
import type { ChannelConfig } from '../../../shared/types';
import { HubError } from '../cli/engine-adapter';
import { BOT_CHATS_FILE, BotChats, type BotChatsHost } from './chats';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const makeBot = (name: string, change: Partial<Bot> = {}): Bot => ({ id: randomUUID(), name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: 'opus' }, folder: { kind: 'project', directory: '/work/app' }, instructions: '', facts: [], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: randomUUID(), paused: false, routines: [], createdAt: '2026-12-15T10:00:00Z', ...change });

/** A stand-in for Trace around the bots' chats: runs that start and stop at once, and what was sent to them. */
function setup(count = 1) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chats-')); roots.push(root);
  const clock = { now: 1_000_000 }; const bots = Array.from({ length: count }, (_, index) => makeBot(['Scout', 'Vera', 'Tess', 'Quill', 'Rhea', 'Bram'][index] ?? `Bot ${index}`));
  const runs = new Map<string, { runId: string; turnOpen: boolean; awaiting: boolean }>();
  const started: { sessionId: string; config: ChannelConfig }[] = []; const stopped: string[] = []; const sent: { sessionId: string; text: string }[] = []; const caps: string[] = []; const uncaps: string[] = []; const lists: BotChatView[][] = [];
  const state = { conversations: new Set<string>(), workspace: new Set<string>(), paused: new Map<string, string>(), kept: [] as string[], continueOn: true, failSend: false };
  let chats!: BotChats;
  const host: BotChatsHost = {
    bots: () => bots, refusal: (bot) => state.paused.get(bot.id) ?? null, folderOf: () => root, profileOf: () => null, inWorkspace: (id) => state.workspace.has(id),
    hasConversation: (_engine, id) => state.conversations.has(id),
    start: async (sessionId, _cwd, config) => { started.push({ sessionId, config }); const runId = randomUUID(); runs.set(sessionId, { runId, turnOpen: false, awaiting: false }); chats.sessionEvent({ type: 'started', sessionId, runId, engine: 'claude', pid: 4242, cwd: root }); return { runId }; },
    stop: async (sessionId, runId) => { stopped.push(sessionId); runs.delete(sessionId); chats.sessionEvent({ type: 'exit', sessionId, runId, exitCode: 0 }); },
    send: (reference, text) => { if (state.failSend) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.'); sent.push({ sessionId: reference.sessionId, text }); runs.get(reference.sessionId)!.turnOpen = true; },
    state: (id) => runs.get(id) ?? null,
    cap: (id) => { caps.push(id); }, uncap: (id) => { uncaps.push(id); },
    changed: (list) => { lists.push(list); }, kept: async () => state.kept, continueOn: () => state.continueOn,
  };
  chats = new BotChats(root, host, { now: () => clock.now, idleMs: 5 * 60_000 });
  /** A reply ends (its `done`), as the run's stream says it. */
  const replied = (bot: Bot) => { const run = runs.get(bot.chatSessionId)!; run.turnOpen = false; chats.chatEvent({ sessionId: bot.chatSessionId, runId: run.runId, event: { type: 'done', isError: false, error: null } }); };
  const view = (bot: Bot) => chats.list().find((chat) => chat.botId === bot.id);
  return { root, clock, bots, runs, started, stopped, sent, caps, uncaps, lists, state, chats, host, replied, view };
}
const request = (bot: Bot, message = '[Routine "Check" · schedule]\n\nCheck.') => ({ botId: bot.id, sessionId: bot.chatSessionId, title: bot.name, engine: bot.engine, directory: '/work/app', permissions: bot.permissions, message });
const turn = { level: 'ask' as const, marker: '[Routine "Check" · schedule]' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('BotChats: a bot’s chat the host runs (docs/bots.md, section 22)', () => {
  it('starts a bot’s chat when the person writes to it, on the bot’s settings, with no window, and sends the message', async () => {
    const { bots: [scout], chats, started, sent, view } = setup();
    expect(chats.list()).toEqual([]);
    expect(await chats.say(scout.id, 'What needs me today?')).toEqual({});
    expect(started).toHaveLength(1); expect(started[0].sessionId).toBe(scout.chatSessionId);
    expect(started[0].config).toMatchObject({ engine: 'claude', chat: true, permissions: 'edits', model: 'opus' }); expect(started[0].config).not.toHaveProperty('resumeId');
    expect(sent).toEqual([{ sessionId: scout.chatSessionId, text: 'What needs me today?' }]);
    expect(view(scout)).toMatchObject({ name: 'Scout', status: 'running', busy: true, resumed: false, waiting: null, queued: 0, error: null });
    expect(chats.owns(scout.chatSessionId)).toBe(true); expect(chats.nameOf(scout.chatSessionId)).toEqual({ botId: scout.id, name: 'Scout' });
  });

  it('keeps the conversation it named for its bot (a tile’s too), resumes it on the next start, and reads it while stopped', async () => {
    const { bots: [scout], chats, started, state, root, view, replied } = setup();
    await chats.say(scout.id, 'hello'); const runId = view(scout)!.runId!;
    const conversation = '11111111-2222-4333-8444-555555555555';
    chats.chatEvent({ sessionId: scout.chatSessionId, runId, event: { type: 'ready', conversationId: conversation, model: 'fixture' } });
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats[scout.id]).toEqual({ conversation, engine: 'claude' });
    expect(view(scout)?.saved).toBe(true); expect(chats.transcript(scout.chatSessionId)).toEqual({ engine: 'claude', conversation, profile: null });
    await chats.close(scout.chatSessionId); expect(view(scout)?.status).toBe('stopped');
    // The CLI no longer has it: a new conversation. It has it: resumed.
    await chats.say(scout.id, 'again'); expect(started[1].config).not.toHaveProperty('resumeId'); await chats.close(scout.chatSessionId);
    state.conversations.add(conversation); await chats.say(scout.id, 'and again'); expect(started[2].config).toMatchObject({ resumeId: conversation }); expect(view(scout)?.resumed).toBe(true);
    // Kept per computer, across a restart of Trace.
    const again = new BotChats(root, { ...setup().host, bots: () => [scout] }); expect(again.transcript(scout.chatSessionId)?.conversation).toBe(conversation);
    // /clear: refused while it replies; then its chat stops and the next message starts a new conversation.
    await expect(chats.newConversation(scout.id)).rejects.toThrow(/still answering/); replied(scout);
    await chats.newConversation(scout.id); expect(view(scout)?.status).toBe('stopped'); expect(chats.transcript(scout.chatSessionId)).toBeNull();
  });

  it('stops a chat left idle, but never one replying, waiting for an approval, written in, or with a message waiting', async () => {
    const { bots: [scout], chats, clock, stopped, replied, runs, view } = setup();
    await chats.say(scout.id, 'hello');
    clock.now += 10 * 60_000; chats.tick(); expect(stopped).toEqual([]); // replying
    replied(scout); clock.now += 4 * 60_000; chats.tick(); expect(stopped).toEqual([]); // not idle long enough (the reply's end counts)
    runs.get(scout.chatSessionId)!.awaiting = true; clock.now += 2 * 60_000; chats.tick(); expect(stopped).toEqual([]); // waits for an approval
    runs.get(scout.chatSessionId)!.awaiting = false; chats.setWriting(scout.chatSessionId, true); chats.tick(); expect(stopped).toEqual([]); // being written in
    clock.now += 61_000; chats.tick(); await flush(); expect(stopped).toEqual([scout.chatSessionId]); // the writing report lapsed
    expect(view(scout)?.status).toBe('stopped');
  });

  it('runs at most four at once beside the channels: a fifth stops the one idle longest, and when all are busy the work waits and says so', async () => {
    const { bots, chats, clock, stopped, sent, replied, view } = setup(6);
    for (const bot of bots.slice(0, 4)) { await chats.say(bot.id, `hi ${bot.name}`); clock.now += 1000; }
    // Scout and Vera are idle (Vera longest: her reply ended first); Tess and Quill still reply.
    replied(bots[1]); clock.now += 1000; replied(bots[0]);
    clock.now += 1000; replied(bots[0]);
    expect(await chats.say(bots[4].id, 'hi Rhea')).toEqual({}); expect(stopped).toEqual([bots[1].chatSessionId]); expect(view(bots[4])?.status).toBe('running');
    await chats.say(bots[0].id, 'one more thing');
    // All four busy now: a routine's message is 'full' (the routine waits), the person's is queued.
    expect(await chats.deliver(request(bots[5]), turn)).toBe('full');
    expect(await chats.say(bots[5].id, 'hi Bram')).toEqual({ queued: true }); expect(view(bots[5])).toMatchObject({ status: 'stopped', queued: 1 });
    expect(sent.some((item) => item.text === 'hi Bram')).toBe(false);
    // A reply ends: that chat is idle, so the queued message gets its place.
    replied(bots[2]); await flush(); await flush();
    expect(sent.at(-1)).toEqual({ sessionId: bots[5].chatSessionId, text: 'hi Bram' }); expect(view(bots[5])).toMatchObject({ status: 'running', queued: 0 });
    expect(stopped).toEqual([bots[1].chatSessionId, bots[2].chatSessionId]);
  });

  it('delivers a routine’s message with no window: held while written in, replying or waiting, capped at the routine’s level, the cap lifted when it does not go', async () => {
    const { bots: [scout], chats, sent, caps, uncaps, runs, replied, state } = setup();
    expect(await chats.deliver(request(scout), turn)).toBe('sent'); expect(caps).toEqual([scout.chatSessionId]); expect(sent.at(-1)?.text).toContain('[Routine "Check"');
    expect(await chats.deliver(request(scout), turn)).toBe('held'); // replying
    replied(scout); runs.get(scout.chatSessionId)!.awaiting = true; expect(await chats.deliver(request(scout), turn)).toBe('held');
    runs.get(scout.chatSessionId)!.awaiting = false; chats.setWriting(scout.chatSessionId, true); expect(await chats.deliver(request(scout), turn)).toBe('held');
    chats.setWriting(scout.chatSessionId, false); state.failSend = true;
    await expect(chats.deliver(request(scout), turn)).rejects.toThrow(/stale/); expect(uncaps).toEqual([scout.chatSessionId]);
  });

  it('refuses a paused bot’s chat, a Gemini CLI bot and a bot whose chat is a channel in the workspace, saying why', async () => {
    const { bots: [scout], chats, state } = setup();
    state.paused.set(scout.id, 'Scout is paused, so this was not sent. Resume it on the Bots page, then send it again.');
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/Scout is paused/); await expect(chats.deliver(request(scout), turn)).rejects.toThrow(/Scout is paused/);
    state.paused.clear(); state.workspace.add(scout.chatSessionId);
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/open as a channel in the workspace/);
    const gemini = makeBot('Quill', { engine: { engine: 'gemini', model: '' } }); const { chats: other, bots, started } = setup(); bots.push(gemini);
    await expect(other.say(gemini.id, 'hello')).rejects.toThrow(/Gemini CLI bot/); expect(started).toEqual([]);
  });

  it('notes the chats a quit cut off mid-reply, then starts them again and asks them to go on; takes up those the runner kept; none with restarting off', async () => {
    const { bots: [scout, vera, tess], chats, root, state, host } = setup(3);
    await chats.say(scout.id, 'long job'); await chats.say(tess.id, 'other');
    chats.quitting([scout.chatSessionId, 'not-a-bot-chat']);
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toEqual({ interrupted: [scout.chatSessionId] });
    const started: string[] = []; const sent: string[] = [];
    const next = new BotChats(root, { ...host, start: async (sessionId, cwd, config) => { started.push(sessionId); return host.start(sessionId, cwd, config); }, send: (reference, text) => { sent.push(text); host.send(reference, text, []); } });
    state.kept = [vera.chatSessionId];
    expect(await next.takeUp()).toEqual({ kept: 1, resumed: 1 });
    expect(started).toEqual([scout.chatSessionId, vera.chatSessionId]);
    expect(sent).toEqual([CONTINUE_REQUEST]);
    // Taken once: the note is gone.
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toBeUndefined();
    state.continueOn = false; chats.quitting([scout.chatSessionId]); expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toBeUndefined();
  });

  it('answers the window’s requests through its own checked schema', async () => {
    const { bots: [scout], chats, sent } = setup();
    expect(await chats.execute({ action: 'bot-chat-say', botId: scout.id, text: 'hi' })).toEqual({});
    expect(sent).toHaveLength(1);
    expect(await chats.execute({ action: 'bot-chat-list' })).toHaveLength(1);
    expect(await chats.execute({ action: 'bot-chat-writing', sessionId: scout.chatSessionId, writing: true })).toBeNull();
    expect(await chats.execute({ action: 'bot-chat-resync', sessionId: randomUUID() })).toBe(false);
    await expect(chats.execute({ action: 'bot-chat-say', botId: 'not-a-bot', text: 'hi' })).rejects.toThrow();
    await expect(chats.execute({ action: 'bot-chat-run', botId: scout.id })).rejects.toThrow();
  });
});
