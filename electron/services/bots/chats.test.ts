import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Bot } from '../../../shared/bots';
import { BOT_CHAT_LIMIT, CONTINUE_REQUEST, type BotChatView } from '../../../shared/bot-chat';
import { channelConfigSchema } from '../../../shared/schemas';
import type { ChannelConfig } from '../../../shared/types';
import { HubError } from '../cli/engine-adapter';
import { BOT_CHATS_FILE, BotChats, exitReason, type BotChatsHost } from './chats';
import { SendAsMe } from './send-as-me';
import { sleptBetween } from '../../../shared/asleep.fixture';
import { SleepWatch, sleepTold } from '../../../shared/awake-time';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const makeBot = (name: string, change: Partial<Bot> = {}): Bot => ({ id: randomUUID(), name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: 'opus' }, folder: { kind: 'project', directory: '/work/app' }, instructions: '', facts: [], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: randomUUID(), paused: false, routines: [], createdAt: '2026-12-15T10:00:00Z', ...change });

/**
 * A stand-in for Trace around the bots' chats, and what was sent to them. Runs start and stop at once unless `hold.start`
 * or `hold.stop` is set: then the host's start (after its run is there and said `started`, as PtyManager's does) or stop
 * (its run no longer answering meanwhile, as a stopping run does not) waits for `release`. `exit` ends a run by itself.
 */
function setup(count = 1, options: { stopWaitMs?: number } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chats-')); roots.push(root);
  const clock = { now: 1_000_000 }; const bots = Array.from({ length: count }, (_, index) => makeBot(['Scout', 'Vera', 'Tess', 'Quill', 'Rhea', 'Bram'][index] ?? `Bot ${index}`));
  const runs = new Map<string, { runId: string; turnOpen: boolean; awaiting: boolean; stopping?: boolean }>();
  const hold = { start: false, stop: false }; const gates = { start: [] as (() => void)[], stop: [] as (() => void)[] };
  const waitFor = (kind: 'start' | 'stop') => hold[kind] ? new Promise<void>((resolve) => { gates[kind].push(resolve); }) : Promise.resolve();
  /** Lets the oldest held start or stop go on. */
  const release = (kind: 'start' | 'stop') => { gates[kind].shift()?.(); };
  const notices: { sessionId: string; text: string }[] = []; const interrupted: string[] = []; const levels: { sessionId: string; level: string }[] = [];
  const started: { sessionId: string; config: ChannelConfig }[] = []; const stopped: string[] = []; const sent: { sessionId: string; text: string; shown?: true }[] = []; const caps: string[] = []; const uncaps: string[] = []; const capped: { level: string; marker: string; strict: boolean; alone?: readonly string[] }[] = []; const pictures: number[] = []; const lists: BotChatView[][] = [];
  const state = { conversations: new Set<string>(), workspace: new Set<string>(), paused: new Map<string, string>(), kept: [] as string[], continueOn: true, failSend: false, tiles: [] as { sessionId: string; engine: string; conversation: string; profile: string | null }[], folder: '/work/app', failStart: null as HubError | null };
  let chats!: BotChats; let target!: BotChats;
  /** The BotChats the stand-in's runs tell their events to (another one built on the same host, as after a restart). */
  const use = (instance: BotChats) => { target = instance; };
  const host: BotChatsHost = {
    bots: () => bots, refusal: (bot) => state.paused.get(bot.id) ?? null, folderOf: () => state.folder, teamFolder: () => state.folder, profileOf: () => null, inWorkspace: (id) => state.workspace.has(id),
    hasConversation: (_engine, id) => state.conversations.has(id),
    start: async (sessionId, _cwd, config) => {
      if (state.failStart) throw state.failStart; if (runs.has(sessionId)) throw new HubError('ALREADY_RUNNING', 'This channel is already starting or running.');
      started.push({ sessionId, config }); const runId = randomUUID(); runs.set(sessionId, { runId, turnOpen: false, awaiting: false }); target.sessionEvent({ type: 'started', sessionId, runId, engine: 'claude', pid: 4242, cwd: root });
      await waitFor('start'); return { runId };
    },
    stop: async (sessionId, runId) => { stopped.push(sessionId); const run = runs.get(sessionId); if (run) run.stopping = true; await waitFor('stop'); if (runs.get(sessionId)?.runId === runId) { runs.delete(sessionId); target.sessionEvent({ type: 'exit', sessionId, runId, exitCode: 0 }); } },
    notice: (sessionId, text) => { notices.push({ sessionId, text }); }, interrupt: (sessionId) => { interrupted.push(sessionId); }, setLevel: (reference, level) => { levels.push({ sessionId: reference.sessionId, level }); },
    send: (reference, text, _images, shown) => { if (state.failSend) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.'); sent.push({ sessionId: reference.sessionId, text, ...(shown ? { shown: true } : {}) }); pictures.push(_images.length); runs.get(reference.sessionId)!.turnOpen = true; },
    tiles: () => state.tiles,
    state: (id) => { const run = runs.get(id); return run && !run.stopping ? run : null; },
    cap: (id, level, marker, strict, alone) => { caps.push(id); capped.push({ level, marker, strict: Boolean(strict), ...(alone ? { alone } : {}) }); }, uncap: (id) => { uncaps.push(id); },
    changed: (list) => { lists.push(list); }, kept: async () => state.kept, continueOn: () => state.continueOn,
  };
  chats = new BotChats(root, host, { now: () => clock.now, idleMs: 5 * 60_000, ...options }); target = chats;
  /** A run ends by itself: cleanly, or (`code`, `diagnostic`) with an error. */
  const exit = (bot: Bot, code = 0, diagnostic?: string) => { const run = runs.get(bot.chatSessionId)!; runs.delete(bot.chatSessionId); target.sessionEvent({ type: 'exit', sessionId: bot.chatSessionId, runId: run.runId, exitCode: code, ...(diagnostic ? { diagnostic } : {}) }); };
  /** A reply ends (its `done`), as the run's stream says it. */
  const replied = (bot: Bot) => { const run = runs.get(bot.chatSessionId)!; run.turnOpen = false; chats.chatEvent({ sessionId: bot.chatSessionId, runId: run.runId, event: { type: 'done', isError: false, error: null } }); };
  const view = (bot: Bot) => chats.list().find((chat) => chat.botId === bot.id);
  return { root, clock, bots, runs, started, stopped, sent, caps, uncaps, capped, pictures, lists, state, chats, host, replied, view, hold, release, exit, use, notices, interrupted, levels };
}
const request = (bot: Bot, message = '[Routine "Check" · schedule]\n\nCheck.') => ({ botId: bot.id, sessionId: bot.chatSessionId, title: bot.name, engine: bot.engine, directory: '/work/app', permissions: bot.permissions, message });
const turn = { level: 'ask' as const, marker: '[Routine "Check" · schedule]' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('BotChats: a bot’s chat the host runs (docs/bots.md, section 22)', () => {
  it('holds a channel’s message as one nobody is asked about, whether its chat runs already or starts for it', async () => {
    const { bots: [scout], chats, capped, replied } = setup(); const head = '[Message from CH1 (Fix) · 0011aabb]'; const alone = ['Bash(gh pr view:*)'];
    for (let n = 0; n < 2; n++) { expect(await chats.deliver(request(scout, `${head}\n\nCheck it.`), { level: 'ask', marker: head, alone })).toBe('sent'); replied(scout); }
    expect(capped).toEqual([{ level: 'ask', marker: head, strict: false, alone }, { level: 'ask', marker: head, strict: false, alone }]);
  });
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
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats[scout.id]).toEqual({ conversation, engine: 'claude', cwd: '/work/app' });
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
    runs.get(scout.chatSessionId)!.awaiting = false; chats.setWriting(scout.chatSessionId, true, true); chats.tick(); expect(stopped).toEqual([]); // being typed in
    // A draft only left in its box (told again by the window, not typed) does not keep it running.
    clock.now += 61_000; chats.setWriting(scout.chatSessionId, true); chats.tick(); await flush(); expect(stopped).toEqual([scout.chatSessionId]);
    expect(view(scout)?.status).toBe('stopped');
  });

  it('runs at most eight at once beside the channels: a ninth stops the one idle longest, and when all are busy the work waits and says so', async () => {
    const { bots, chats, clock, stopped, sent, replied, view } = setup(BOT_CHAT_LIMIT + 2);
    const [next, queued] = bots.slice(BOT_CHAT_LIMIT);
    for (const bot of bots.slice(0, BOT_CHAT_LIMIT)) { await chats.say(bot.id, `hi ${bot.name}`); clock.now += 1000; }
    // Scout and Vera are idle (Vera longest: her reply ended first); the others still reply.
    replied(bots[1]); clock.now += 1000; replied(bots[0]);
    clock.now += 1000; replied(bots[0]);
    expect(await chats.say(next.id, 'next job')).toEqual({}); expect(stopped).toEqual([bots[1].chatSessionId]); expect(view(next)?.status).toBe('running');
    await chats.say(bots[0].id, 'one more thing');
    // All eight busy now: a routine's message is 'full' (the routine waits), the person's is queued.
    expect(await chats.deliver(request(queued), turn)).toBe('full');
    expect(await chats.say(queued.id, 'queued job')).toEqual({ queued: true }); expect(view(queued)).toMatchObject({ status: 'stopped', queued: 1 });
    expect(sent.some((item) => item.text === 'queued job')).toBe(false);
    // A reply ends: that chat is idle, so the queued message gets its place.
    replied(bots[2]); await flush(); await flush();
    expect(sent.at(-1)).toEqual({ sessionId: queued.chatSessionId, text: 'queued job' }); expect(view(queued)).toMatchObject({ status: 'running', queued: 0 });
    expect(stopped).toEqual([bots[1].chatSessionId, bots[2].chatSessionId]);
  });

  it('delivers a routine’s message with no window: held while written in, replying or waiting, capped at the routine’s level, the cap lifted when it does not go', async () => {
    const { bots: [scout], chats, sent, caps, uncaps, runs, replied, state, clock } = setup();
    expect(await chats.deliver(request(scout), turn)).toBe('sent'); expect(caps).toEqual([scout.chatSessionId]); expect(sent.at(-1)?.text).toContain('[Routine "Check"');
    expect(await chats.deliver(request(scout), turn)).toBe('held'); // replying
    replied(scout); runs.get(scout.chatSessionId)!.awaiting = true; expect(await chats.deliver(request(scout), turn)).toBe('held');
    runs.get(scout.chatSessionId)!.awaiting = false; chats.setWriting(scout.chatSessionId, true); expect(await chats.deliver(request(scout), turn)).toBe('held');
    // A report the window does not repeat lapses after a minute: a window that crashed cannot hold a chat for good.
    const sentBefore = sent.length; clock.now += 61_000; expect(await chats.deliver(request(scout), turn)).toBe('sent'); expect(sent).toHaveLength(sentBefore + 1); replied(scout);
    chats.setWriting(scout.chatSessionId, true); chats.setWriting(scout.chatSessionId, false); state.failSend = true;
    await expect(chats.deliver(request(scout), turn)).rejects.toThrow(/stale/); expect(uncaps).toEqual([scout.chatSessionId]);
  });

  it('holds a turn from Discord while Codex works in a turn it began by itself, which that message may not join', async () => {
    const { bots: [scout], chats, host, sent, uncaps } = setup(); const send = host.send; host.send = () => { throw new HubError('STRICT_BUSY', 'Codex is working.'); };
    const discord = { level: 'ask' as const, marker: '[Discord · Kim]', strict: true }; expect(await chats.deliver(request(scout, '[Discord · Kim]\nhi'), discord)).toBe('held'); expect(uncaps).toEqual([scout.chatSessionId]);
    host.send = send; expect(await chats.deliver(request(scout, '[Discord · Kim]\nhi'), discord)).toBe('sent'); expect(sent).toHaveLength(1);
  });

  it('delivers a hand-off from another bot and a turn from Discord the same way, with no window: each starts the chat if it must, capped, Discord’s at a strict Ask with its pictures', async () => {
    const { bots: [scout, vera], chats, sent, capped, pictures, started, lists, replied } = setup(2);
    // A hand-off (docs/bots.md, section 16): Vera's chat is not running, so the host starts it for the job.
    const handoff = '[Handoff from "Scout" · chain 0a1b2c3d · step 1/4]\n\nReview the change.';
    expect(await chats.deliver(request(vera, handoff), { level: 'ask', marker: '[Handoff from "Scout" · chain 0a1b2c3d · step 1/4]' })).toBe('sent');
    expect(started.map((item) => item.sessionId)).toEqual([vera.chatSessionId]); expect(sent.at(-1)).toEqual({ sessionId: vera.chatSessionId, text: handoff });
    // A turn from Discord (section 19): the owner's message and picture, at Claude's default mode whatever the chat's level.
    const picture = { mediaType: 'image/png' as const, data: 'aGk=' };
    expect(await chats.deliver({ ...request(scout, '[Discord · kevin]\n\nWhat failed?'), images: [picture] }, { level: 'ask', marker: '[Discord · kevin]', strict: true })).toBe('sent');
    expect(capped).toEqual([{ level: 'ask', marker: '[Handoff from "Scout" · chain 0a1b2c3d · step 1/4]', strict: false }, { level: 'ask', marker: '[Discord · kevin]', strict: true }]); expect(pictures).toEqual([0, 1]);
    // Neither is the window's own message: both are marked for it to add, and the window is told the chats changed.
    expect(sent.every((item) => !item.shown)).toBe(true); expect(lists.at(-1)!.map((chat) => chat.status)).toEqual(['running', 'running']);
    // The next Discord turn waits while the bot still replies to the first (BotService tries again in 30 seconds).
    expect(await chats.deliver(request(scout, '[Discord · kevin]\n\nAnd now?'), { level: 'ask', marker: '[Discord · kevin]', strict: true })).toBe('held');
    replied(scout); expect(await chats.deliver(request(scout, '[Discord · kevin]\n\nAnd now?'), { level: 'ask', marker: '[Discord · kevin]', strict: true })).toBe('sent');
  });

  it('runs a Gemini CLI bot’s chat as any bot’s: on its settings, its conversation kept, resumed and read, its waiting messages one at a time', async () => {
    const { bots: [scout], chats, started, state, root, view, replied, sent, runs, stopped } = setup(); scout.engine = { engine: 'gemini', model: 'gemini-4-argon-high' }; scout.folder = { kind: 'own' };
    await chats.say(scout.id, 'hello'); const conversation = '70253404-1a63-473e-8348-dd2f445bd93c';
    // What a Gemini channel's settings take, and nothing else: its model names its effort, and it has no memory key of its own.
    expect(started[0].config).toEqual({ engine: 'gemini', chat: true, permissions: 'edits', model: 'gemini-4-argon-high' }); expect(channelConfigSchema.safeParse(started[0].config).success).toBe(true);
    chats.chatEvent({ sessionId: scout.chatSessionId, runId: view(scout)!.runId!, event: { type: 'ready', conversationId: conversation, model: 'gemini-4-argon-high' } });
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats[scout.id]).toEqual({ conversation, engine: 'gemini', cwd: '/work/app' });
    expect(chats.transcript(scout.chatSessionId)).toEqual({ engine: 'gemini', conversation, profile: null }); expect(chats.sessions()).toEqual([scout.chatSessionId]);
    // It answers one message at a time: one that waited stays until the reply ends, then goes alone.
    const waiting = (text: string) => ({ text, images: [], shown: false }); (chats as unknown as { chats: Map<string, { queue: unknown[] }> }).chats.get(scout.chatSessionId)!.queue.push(waiting('second'), waiting('third'));
    chats.tick(); await flush(); expect(sent.map((item) => item.text)).toEqual(['hello']);
    replied(scout); await flush(); expect(sent.map((item) => item.text)).toEqual(['hello', 'second']); replied(scout); await flush(); expect(sent.map((item) => item.text)).toEqual(['hello', 'second', 'third']);
    replied(scout); expect(runs.size).toBe(1); await chats.close(scout.chatSessionId); state.conversations.add(conversation);
    await chats.say(scout.id, 'again'); expect(started[1].config).toMatchObject({ engine: 'gemini', resumeId: conversation });
    // An effort saved for it says nothing of its run (the model names it), so the chat is not stopped for it; another model is.
    replied(scout); const before = stopped.length; scout.engine = { ...scout.engine, effort: 'high' }; chats.refresh(); await flush(); expect(stopped).toHaveLength(before);
    scout.engine = { engine: 'gemini', model: 'gemini-4-neon-high' }; chats.refresh(); await flush(); expect(stopped).toHaveLength(before + 1);
    // A later Trace reads what this one kept.
    const again = new BotChats(root, { ...setup().host, bots: () => [scout] }); expect(again.transcript(scout.chatSessionId)?.conversation).toBe(conversation);
  });

  it('refuses a paused bot’s chat and a bot whose chat is a channel in the workspace, saying why', async () => {
    const { bots: [scout], chats, state } = setup();
    state.paused.set(scout.id, 'Scout is paused, so this was not sent. Resume it on the Bots page, then send it again.');
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/Scout is paused/); await expect(chats.deliver(request(scout), turn)).rejects.toThrow(/Scout is paused/);
    state.paused.clear(); state.workspace.add(scout.chatSessionId);
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/open as a channel in the workspace/);
  });

  it('notes the chats a quit cut off mid-reply, then starts them again and asks them to go on; takes up those the runner kept; none with restarting off', async () => {
    const { bots: [scout, vera, tess], chats, root, state, host, runs } = setup(3);
    await chats.say(scout.id, 'long job'); await chats.say(tess.id, 'other');
    chats.quitting([scout.chatSessionId, 'not-a-bot-chat']);
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toEqual({ interrupted: [scout.chatSessionId], turns: [{ sessionId: scout.chatSessionId, by: 'person' }] });
    const started: string[] = []; const sent: string[] = [];
    const next = new BotChats(root, { ...host, start: async (sessionId, cwd, config) => { started.push(sessionId); return host.start(sessionId, cwd, config); }, send: (reference, text) => { sent.push(text); host.send(reference, text, []); } });
    // Trace quit: its runs ended with it. The next one's runs tell it their events.
    runs.clear(); state.kept = [vera.chatSessionId];
    expect(await next.takeUp()).toEqual({ kept: 1, resumed: 1 });
    expect(started).toEqual([scout.chatSessionId, vera.chatSessionId]);
    expect(sent).toEqual([CONTINUE_REQUEST]);
    // Taken once: the note is gone.
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toBeUndefined();
    state.continueOn = false; chats.quitting([scout.chatSessionId]); expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toBeUndefined();
  });

  it('goes on with the conversation of a chat that was a channel in the workspace, once that channel is closed: the same id, nothing moved', async () => {
    const { bots: [scout, vera], chats, state, started, root } = setup(2);
    const conversation = '22222222-3333-4444-8555-666666666666'; state.conversations.add(conversation);
    // Its chat is a channel (opened before bots' chats were on their page), saved with its conversation: the host runs none for it.
    state.workspace.add(scout.chatSessionId); state.tiles = [{ sessionId: scout.chatSessionId, engine: 'claude', conversation, profile: null }, { sessionId: vera.chatSessionId, engine: 'codex', conversation, profile: null }, { sessionId: 'a-channel', engine: 'claude', conversation: '33333333-3333-4444-8555-666666666666', profile: null }];
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/open as a channel in the workspace/);
    chats.tick();
    // Kept for the bot whose chat it is, on the same agent: not another agent's conversation, and not a channel that is no bot's.
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats).toEqual({ [scout.id]: { conversation, engine: 'claude' } });
    // The channel is closed: the page's chat resumes that conversation, and reads it while stopped.
    state.workspace.clear(); state.tiles = [];
    expect(chats.transcript(scout.chatSessionId)).toEqual({ engine: 'claude', conversation, profile: null });
    await chats.say(scout.id, 'hello again'); expect(started[0]).toMatchObject({ sessionId: scout.chatSessionId, config: { resumeId: conversation } });
  });

  it('lists every bot’s chat a phone may read, a Gemini CLI bot’s too, clears what waited when its reply ends, and holds the person’s queued message as theirs', async () => {
    const { bots, chats, runs, view, replied, sent } = setup(BOT_CHAT_LIMIT + 1); bots.push(makeBot('Quill', { engine: { engine: 'gemini', model: '' } }));
    expect(chats.sessions()).toEqual(bots.map((bot) => bot.chatSessionId));
    await chats.say(bots[0].id, 'write it'); const run = runs.get(bots[0].chatSessionId)!;
    chats.sessionEvent({ type: 'attention', sessionId: bots[0].chatSessionId, runId: run.runId, message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00Z' });
    expect(view(bots[0])?.waiting?.message).toBe('Approve Write: notes.txt');
    // Stopped with its approval still open: nothing is left to answer, so it no longer needs the person.
    replied(bots[0]); expect(view(bots[0])?.waiting).toBeNull();
    // All eight busy: the person's message from the page waits, and goes as theirs (the window shows it already).
    for (const bot of bots.slice(0, BOT_CHAT_LIMIT)) await chats.say(bot.id, 'busy');
    expect(await chats.execute({ action: 'bot-chat-say', botId: bots[BOT_CHAT_LIMIT].id, text: 'queued job' })).toEqual({ queued: true });
    replied(bots[1]); await flush(); await flush();
    expect(sent.at(-1)).toEqual({ sessionId: bots[BOT_CHAT_LIMIT].chatSessionId, text: 'queued job', shown: true });
  });

  it('answers the window’s requests through its own checked schema', async () => {
    const { bots: [scout], chats, sent } = setup();
    // The window's own message: sent as the window's, which shows it already.
    expect(await chats.execute({ action: 'bot-chat-say', botId: scout.id, text: 'hi' })).toEqual({});
    expect(sent).toEqual([{ sessionId: scout.chatSessionId, text: 'hi', shown: true }]);
    expect(await chats.execute({ action: 'bot-chat-list' })).toHaveLength(1);
    expect(await chats.execute({ action: 'bot-chat-writing', sessionId: scout.chatSessionId, writing: true })).toBeNull();
    expect(await chats.execute({ action: 'bot-chat-resync', sessionId: randomUUID() })).toBe(false);
    await expect(chats.execute({ action: 'bot-chat-say', botId: 'not-a-bot', text: 'hi' })).rejects.toThrow();
    await expect(chats.execute({ action: 'bot-chat-run', botId: scout.id })).rejects.toThrow();
  });
});

describe('BotChats: starts and stops that take time, and what the review found (docs/bots.md, section 22)', () => {
  it('never marks a chat running whose run ended while it was starting; its next message starts it again', async () => {
    const { bots: [scout], chats, hold, release, exit, view, started, sent } = setup();
    hold.start = true; const said = chats.say(scout.id, 'hello'); await flush();
    expect(view(scout)?.status).toBe('running'); // its `started` came; the host's start has not answered yet
    exit(scout); expect(view(scout)).toMatchObject({ status: 'stopped', runId: null });
    release('start'); await expect(said).rejects.toThrow(/stopped as it started/);
    expect(view(scout)).toMatchObject({ status: 'stopped', runId: null }); expect(sent).toEqual([]);
    // The place is not lost, and nothing goes to the dead run: the next message starts a run of its own.
    hold.start = false; expect(await chats.say(scout.id, 'hello again')).toEqual({}); expect(started).toHaveLength(2); expect(view(scout)?.status).toBe('running');
    expect(sent).toEqual([{ sessionId: scout.chatSessionId, text: 'hello again' }]);
  });

  it('waits for a chat that is being stopped before starting it again: a message that arrives then is not refused, and a routine is held, not failed', async () => {
    const { bots: [scout], chats, hold, release, clock, replied, view, started, stopped, sent } = setup();
    await chats.say(scout.id, 'hello'); replied(scout);
    hold.stop = true; clock.now += 6 * 60_000; chats.tick(); await flush(); expect(stopped).toEqual([scout.chatSessionId]);
    // The idle stop is under way: a routine waits for the chat's next run, and the person's message waits for the stop.
    expect(await chats.deliver(request(scout), turn)).toBe('held');
    let answer: unknown = null; const said = chats.say(scout.id, 'one more').then((value) => { answer = value; }); await flush(); await flush();
    expect(answer).toBeNull(); expect(started).toHaveLength(1);
    hold.stop = false; release('stop'); await said;
    expect(answer).toEqual({}); expect(started).toHaveLength(2); expect(view(scout)).toMatchObject({ status: 'running', error: null }); expect(sent.at(-1)?.text).toBe('one more');
  });

  it('waits for a stop that was not its own (the bot’s account changed, say), and says to try again only when it never ends', async () => {
    const { bots: [scout], chats, runs, exit, started, view } = setup(1, { stopWaitMs: 30 });
    await chats.say(scout.id, 'hello'); chats.chatEvent({ sessionId: scout.chatSessionId, runId: view(scout)!.runId!, event: { type: 'done', isError: false, error: null } }); runs.get(scout.chatSessionId)!.turnOpen = false;
    // Its run is stopping somewhere else: it no longer answers, and its exit has not come.
    runs.get(scout.chatSessionId)!.stopping = true;
    const said = chats.say(scout.id, 'again'); await flush(); exit(scout); expect(await said).toEqual({}); expect(started).toHaveLength(2);
    runs.get(scout.chatSessionId)!.turnOpen = false; runs.get(scout.chatSessionId)!.stopping = true;
    await expect(chats.say(scout.id, 'and again')).rejects.toThrow(/still stopping/); expect(await chats.deliver(request(scout), turn)).toBe('held');
    expect(started).toHaveLength(2);
  });

  it('keeps the folder a conversation was made in and resumes it only from there', async () => {
    const { bots: [scout], chats, state, started, root, view } = setup();
    const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation);
    await chats.say(scout.id, 'hello'); chats.chatEvent({ sessionId: scout.chatSessionId, runId: view(scout)!.runId!, event: { type: 'ready', conversationId: conversation, model: 'fixture' } });
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats[scout.id]).toEqual({ conversation, engine: 'claude', cwd: '/work/app' });
    await chats.close(scout.chatSessionId); await chats.say(scout.id, 'again'); expect(started[1].config).toMatchObject({ resumeId: conversation }); await chats.close(scout.chatSessionId);
    // The bot's folder was changed in All settings: Claude Code would not find the conversation from there, so a new one.
    state.folder = path.join(root, 'elsewhere'); await chats.say(scout.id, 'from another folder'); expect(started[2].config).not.toHaveProperty('resumeId');
  });

  it('starts a new conversation, once, when the kept one cannot be continued, says so in the thread with the CLI’s own words, and sends the message again', async () => {
    const { bots: [scout], state, started, sent, notices, exit, root, caps, host, use } = setup();
    const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation);
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } }));
    const again = new BotChats(root, host, { now: () => 1 }); use(again);
    // The routine's message goes to the run that resumed; that run then ends with an error before it named its conversation.
    expect(await again.deliver(request(scout), turn)).toBe('sent'); expect(started[0].config).toMatchObject({ resumeId: conversation });
    exit(scout, 1, 'CLI exited with code 1.\nError: No conversation found with session ID 11111111'); await flush(); await flush();
    expect(started).toHaveLength(2); expect(started[1].config).not.toHaveProperty('resumeId');
    expect(notices).toEqual([{ sessionId: scout.chatSessionId, text: 'Scout’s earlier conversation could not be continued, so this is a new one. (Error: No conversation found with session ID 11111111 (CLI exited with code 1.))' }]);
    expect(sent.map((item) => item.text)).toEqual([request(scout).message, request(scout).message]); expect(caps).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats).toEqual({});
    expect(again.list()[0]).toMatchObject({ status: 'running', resumed: false, error: null });
    // Once: the new conversation failing too is said as it is, with no third start.
    exit(scout, 1, 'CLI exited with code 1.\nNot signed in'); await flush(); await flush();
    expect(started).toHaveLength(2); expect(again.list()[0]).toMatchObject({ status: 'stopped', error: 'Not signed in (CLI exited with code 1.)' });
    expect(exitReason('CLI exited with code 3. No terminal error was reported.')).toBe('CLI exited with code 3. No terminal error was reported.');
  });

  it('answers the start that was waiting with the new conversation when the resumed run fails while it starts', async () => {
    const { bots: [scout], state, started, sent, exit, hold, release, root, host, use } = setup();
    const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation);
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } }));
    const again = new BotChats(root, host, { now: () => 1 }); use(again);
    hold.start = true; const said = again.say(scout.id, 'hello'); await flush();
    exit(scout, 1, 'CLI exited with code 1.\nNo conversation found'); hold.start = false; release('start');
    expect(await said).toEqual({}); expect(started).toHaveLength(2); expect(started[1].config).not.toHaveProperty('resumeId');
    expect(sent).toEqual([{ sessionId: scout.chatSessionId, text: 'hello' }]); expect(again.list()[0]).toMatchObject({ status: 'running', resumed: false });
  });

  it('holds a routine while a start is refused for something that passes (a Git delivery, a backup, an update), and tells the person why', async () => {
    const { bots: [scout], chats, state, view } = setup();
    for (const code of ['DELIVERY_BUSY', 'WORKTREE_BUSY', 'BACKUP_BUSY', 'HOST_CLOSING', 'UPDATE_RUNNING', 'PROFILE_BUSY']) {
      state.failStart = new HubError(code, `Refused: ${code}.`);
      expect(await chats.deliver(request(scout), turn), code).toBe('held');
      await expect(chats.say(scout.id, 'hello')).rejects.toThrow(`Refused: ${code}.`); expect(view(scout)).toMatchObject({ status: 'stopped', error: `Refused: ${code}.` });
    }
    // Anything else is a failed start, as before.
    state.failStart = new HubError('ENGINE_UNAVAILABLE', 'The CLI executable is unavailable.'); await expect(chats.deliver(request(scout), turn)).rejects.toThrow(/unavailable/);
  });

  it('takes a kept chat up as the one start there is for it, and tries again one it could not take up', async () => {
    const { bots: [scout, vera], chats, state, hold, release, started, sent, view } = setup(2);
    state.kept = [scout.chatSessionId, vera.chatSessionId]; hold.start = true;
    const taking = chats.takeUp(); await flush(); await flush();
    // While Scout's is being taken up: a routine waits, and the person's message waits for that same start.
    expect(await chats.deliver(request(scout), turn)).toBe('held'); const said = chats.say(scout.id, 'hello'); await flush();
    expect(started.map((item) => item.sessionId)).toEqual([scout.chatSessionId]);
    // Vera's cannot be taken up yet (a backup runs): it stays in the runner, so it is tried again at each tick.
    state.failStart = new HubError('BACKUP_BUSY', 'A backup or restore is running.'); release('start');
    expect(await taking).toEqual({ kept: 1, resumed: 0 }); await said; expect(sent).toEqual([{ sessionId: scout.chatSessionId, text: 'hello' }]);
    expect(started.filter((item) => item.sessionId === scout.chatSessionId)).toHaveLength(1); expect(view(vera)?.status).toBe('stopped');
    hold.start = false; chats.tick(); await flush(); expect(view(vera)?.status).toBe('stopped');
    state.failStart = null; chats.tick(); await flush(); await flush(); expect(view(vera)?.status).toBe('running');
    const count = started.length; chats.tick(); await flush(); expect(started).toHaveLength(count);
  });

  it('/clear during a start waits for it, then stops that run: the old conversation is not written back', async () => {
    const { bots: [scout], chats, state, hold, release, started, stopped, root, view } = setup();
    const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation);
    await chats.say(scout.id, 'hello'); const first = view(scout)!.runId!; chats.chatEvent({ sessionId: scout.chatSessionId, runId: first, event: { type: 'ready', conversationId: conversation, model: 'fixture' } });
    chats.chatEvent({ sessionId: scout.chatSessionId, runId: first, event: { type: 'done', isError: false, error: null } }); await chats.close(scout.chatSessionId);
    hold.start = true; const opening = chats.open(scout); await flush(); const clearing = chats.newConversation(scout.id); await flush();
    expect(stopped).toHaveLength(1); // not stopped yet: the start is still under way
    hold.start = false; release('start'); await opening; await clearing;
    expect(stopped).toHaveLength(2); expect(view(scout)).toMatchObject({ status: 'stopped', saved: false }); expect(chats.transcript(scout.chatSessionId)).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).chats).toEqual({});
    await chats.say(scout.id, 'afresh'); expect(started.at(-1)!.config).not.toHaveProperty('resumeId');
  });

  it('keeps Needs you while another approval is still open after one is answered', async () => {
    const { bots: [scout], chats, runs, view } = setup();
    await chats.say(scout.id, 'two writes'); const run = runs.get(scout.chatSessionId)!; const at = '2026-12-15T10:00:00Z';
    const ask = (requestId: string, file: string) => { run.awaiting = true; chats.sessionEvent({ type: 'attention', sessionId: scout.chatSessionId, runId: run.runId, message: `Approve Write: ${file}`, at }); chats.chatEvent({ sessionId: scout.chatSessionId, runId: run.runId, event: { type: 'permission', requestId, toolName: 'Write', description: file, input: {}, canAllowEdits: true } }); };
    ask('p1', 'a.txt'); ask('p2', 'b.txt'); expect(view(scout)?.waiting?.message).toBe('Approve Write: b.txt');
    // The second is answered (its `answered`, then its `permission-done`): the first still waits, and says which.
    chats.sessionEvent({ type: 'answered', sessionId: scout.chatSessionId, runId: run.runId, at }); expect(view(scout)?.waiting).not.toBeNull();
    chats.chatEvent({ sessionId: scout.chatSessionId, runId: run.runId, event: { type: 'permission-done', requestId: 'p2' } }); expect(view(scout)?.waiting?.message).toBe('Approve Write: a.txt');
    run.awaiting = false; chats.sessionEvent({ type: 'answered', sessionId: scout.chatSessionId, runId: run.runId, at }); chats.chatEvent({ sessionId: scout.chatSessionId, runId: run.runId, event: { type: 'permission-done', requestId: 'p1' } });
    expect(view(scout)?.waiting).toBeNull();
  });

  it('takes a channel the window reported closed as closed, before the workspace is saved without it', async () => {
    const { bots: [scout], chats, state, started } = setup();
    state.workspace.add(scout.chatSessionId); expect(chats.tiled(scout.chatSessionId)).toBe(true);
    await expect(chats.say(scout.id, 'hello')).rejects.toThrow(/open as a channel/);
    // Closed in the window, not saved yet: the host's from now (a routine is not sent to the window, which would make the tile again).
    await chats.execute({ action: 'bot-chat-untiled', sessionIds: [scout.chatSessionId, 'a-channel-that-is-no-bots'] });
    expect(chats.tiled(scout.chatSessionId)).toBe(false); expect(await chats.say(scout.id, 'hello')).toEqual({}); expect(started).toHaveLength(1);
    // Saved without it: nothing more to remember. Should it be a channel again later, it is the window's again.
    state.workspace.clear(); chats.tick(); state.workspace.add(scout.chatSessionId); expect(chats.tiled(scout.chatSessionId)).toBe(true);
  });

  it('reads a bot-chats.json a later Trace wrote more into, and says so once when the file cannot be read', () => {
    const { bots: [scout], root, host } = setup(); const conversation = '11111111-2222-4333-8444-555555555555';
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ version: 2, chats: { [scout.id]: { conversation, engine: 'claude', pinned: true, cwd: '/work/app' } }, quit: { interrupted: [], at: 'later' }, more: {} }));
    let unread = 0; const later = new BotChats(root, { ...host, unreadable: () => { unread++; } });
    expect(later.transcript(scout.chatSessionId)).toEqual({ engine: 'claude', conversation, profile: null }); expect(unread).toBe(0);
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), '{ not json');
    const broken = new BotChats(root, { ...host, unreadable: () => { unread++; } }); expect(unread).toBe(1); expect(broken.transcript(scout.chatSessionId)).toBeNull();
    // Left as it is: never written over.
    broken.quitting([]); expect(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).toBe('{ not json');
  });

  it('does not take a computer’s sleep for a reply with no sign of work', async () => {
    const { bots: [scout, vera], chats, clock, host, interrupted, stopped } = setup(2); vera.budgets = { runsPerDay: 24, minutesPerRun: 10 }; let slept = 0; host.slept = () => slept;
    await chats.say(scout.id, 'a long job'); await chats.deliver(request(vera), turn); clock.now += 600 * 60_000; slept = 595 * 60_000; chats.tick(); expect(interrupted).toEqual([]);
    clock.now += 6 * 60_000; chats.tick(); expect(interrupted).toEqual([vera.chatSessionId]);
    // Nor for one that does not end within a minute of being stopped.
    slept = 60 * 60_000; clock.now += 60 * 60_000 + 30_000; chats.tick(); await flush(); expect(stopped).toEqual([]); slept = 0; chats.tick(); await flush(); expect(stopped).toContain(vera.chatSessionId);
  });

  it('goes by the app’s own watch for a reply with no sign of work', async () => {
    const { bots: [scout], chats, clock, host, interrupted } = setup(1); scout.budgets = { runsPerDay: 24, minutesPerRun: 10 }; const watch = new SleepWatch(() => clock.now); Object.assign(host, sleepTold(watch));
    /** The watch looks at the clock all the while. */ const awake = (ms: number) => { for (let passed = 0; passed < ms; passed += 20_000) { clock.now += 20_000; host.slept!(0); } };
    try {
      await chats.deliver(request(scout), turn); awake(5 * 60_000); clock.now += 600 * 60_000; chats.tick(); expect(interrupted).toEqual([]); awake(4 * 60_000); chats.tick(); expect(interrupted).toEqual([]);
      awake(2 * 60_000); chats.tick(); expect(interrupted).toEqual([scout.chatSessionId]);
    } finally { watch.stop(); }
  });

  it('ends a silent reply, and one that does not stop, on time after a long sleep before it', async () => {
    const { bots: [scout], chats, clock, host, interrupted, stopped } = setup(1); scout.budgets = { runsPerDay: 24, minutesPerRun: 10 }; host.slept = sleptBetween(clock.now - 600 * 60_000, clock.now);
    await chats.deliver(request(scout), turn); clock.now += 9 * 60_000; chats.tick(); expect(interrupted).toEqual([]); clock.now += 61_000; chats.tick(); expect(interrupted).toEqual([scout.chatSessionId]); clock.now += 61_000; chats.tick(); await flush(); expect(stopped).toContain(scout.chatSessionId);
  });

  it('gives a turn with no sign of work an honest end: stopped, said in the thread, and its place freed; never one waiting for an answer', async () => {
    const { bots: [scout, vera], chats, clock, runs, interrupted, notices, stopped, view } = setup(2);
    vera.budgets = { runsPerDay: 24, minutesPerRun: 10 };
    await chats.say(scout.id, 'a long job'); expect(await chats.deliver(request(vera), turn)).toBe('sent');
    // A routine's turn is given its bot's minutes a run; the person's own, 30 minutes.
    clock.now += 11 * 60_000; chats.tick(); expect(interrupted).toEqual([vera.chatSessionId]);
    expect(notices.at(-1)).toEqual({ sessionId: vera.chatSessionId, text: 'Trace stopped this reply: there was no sign of work for 10 minutes. Send a message to go on.' });
    // Any sign of work counts (a tool's result), and so the limit starts again from it.
    clock.now += 15 * 60_000; chats.chatEvent({ sessionId: scout.chatSessionId, runId: view(scout)!.runId!, event: { type: 'tool-result', toolUseId: 't1', text: 'ok', isError: false, image: false } });
    clock.now += 20 * 60_000; chats.tick(); expect(interrupted).toEqual([vera.chatSessionId]);
    clock.now += 11 * 60_000; chats.tick(); expect(interrupted).toEqual([vera.chatSessionId, scout.chatSessionId]);
    expect(notices.at(-1)?.text).toBe('Trace stopped this reply: there was no sign of work for 30 minutes. Send a message to go on.');
    // Its reply ends as stopped: at rest, it idle-stops like any other. One that does not end is stopped whole a minute later.
    runs.get(scout.chatSessionId)!.turnOpen = false; chats.chatEvent({ sessionId: scout.chatSessionId, runId: view(scout)!.runId!, event: { type: 'done', isError: true, error: 'Stopped.', stopped: 'trace' } });
    await flush(); expect(stopped).toContain(vera.chatSessionId); expect(view(vera)?.status).toBe('stopped');
    // Waiting for the person's answer is not silence.
    await chats.say(vera.id, 'write it'); runs.get(vera.chatSessionId)!.awaiting = true; clock.now += 3 * 60 * 60_000; chats.tick(); expect(interrupted).toHaveLength(2);
  });

  it('stops a chat at rest when its bot’s level, model or folder changes, at the reply’s end when it is mid-reply, and lowers a level at once', async () => {
    const { bots: [scout, vera], chats, levels, stopped, replied, started, view } = setup(2);
    await chats.say(scout.id, 'hello'); replied(scout); await chats.say(vera.id, 'a long job');
    // At rest: stopped now, so its next message starts it on the new level.
    scout.permissions = 'ask'; chats.refresh(); await flush(); expect(stopped).toEqual([scout.chatSessionId]); expect(levels).toEqual([]);
    await chats.say(scout.id, 'again'); expect(started.at(-1)!.config).toMatchObject({ permissions: 'ask' });
    // Mid-reply, lowered: the running chat is set to the lower level at once (never ignored for the person's own messages), and stops when the reply ends.
    vera.permissions = 'ask'; chats.refresh(); expect(levels).toEqual([{ sessionId: vera.chatSessionId, level: 'ask' }]); expect(stopped).toEqual([scout.chatSessionId]);
    expect(await chats.deliver(request(vera), turn)).toBe('held');
    replied(vera); await flush(); expect(stopped).toEqual([scout.chatSessionId, vera.chatSessionId]); expect(view(vera)?.status).toBe('stopped');
    // Mid-reply, another model: nothing to apply at once; it stops at the reply's end. Unchanged bots' chats are left alone.
    replied(scout); await chats.say(scout.id, 'more'); scout.engine = { engine: 'claude', model: 'sonnet' }; chats.refresh(); expect(levels).toHaveLength(1); expect(view(scout)?.status).toBe('running');
    replied(scout); await flush(); expect(view(scout)?.status).toBe('stopped');
    await chats.say(scout.id, 'on the new model'); expect(started.at(-1)!.config).toMatchObject({ model: 'sonnet' }); const count = stopped.length; chats.refresh(); await flush(); expect(stopped).toHaveLength(count);
  });

  it('starts a chat again when what its bot gets at a start changed (it leads its team now, or no longer): at rest now, mid-reply once the reply ends', async () => {
    const { bots: [scout, vera], chats, host, stopped, replied } = setup(2); const changed = new Set<string>(); host.restamped = (bot) => changed.has(bot.id);
    await chats.say(scout.id, 'hello'); replied(scout); await chats.say(vera.id, 'a long job'); chats.refresh(); await flush(); expect(stopped).toEqual([]);
    changed.add(scout.id); changed.add(vera.id); chats.refresh(); await flush(); expect(stopped).toEqual([scout.chatSessionId]); replied(vera); await flush(); expect(stopped).toEqual([scout.chatSessionId, vera.chatSessionId]);
  });
  it('counts the messages that wait for a bot’s chat', async () => {
    const { bots, chats } = setup(BOT_CHAT_LIMIT + 1); for (const bot of bots.slice(0, BOT_CHAT_LIMIT)) await chats.say(bot.id, 'work');
    const last = bots[BOT_CHAT_LIMIT]; expect(chats.queuedFor(last.chatSessionId)).toBe(0); await chats.say(last.id, 'one'); await chats.say(last.id, 'two'); expect(chats.queuedFor(last.chatSessionId)).toBe(2); expect(chats.queuedFor(bots[0].chatSessionId)).toBe(0);
  });

  it('forgets the chats to ask to go on when the quit is called off', async () => {
    const { bots: [scout], chats, root } = setup();
    await chats.say(scout.id, 'long job'); chats.quitting([scout.chatSessionId]);
    expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toEqual({ interrupted: [scout.chatSessionId], turns: [{ sessionId: scout.chatSessionId, by: 'person' }] });
    chats.quitCalledOff(); expect(JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit).toBeUndefined();
  });
});

describe('BotChats: a quit that cuts off a turn that was not the person’s (audit 1.79.0, finding 4)', () => {
  const discord = { level: 'ask' as const, marker: '[Discord · kevin]', strict: true, discord: true as const };
  const quitNote = (root: string) => JSON.parse(fs.readFileSync(path.join(root, BOT_CHATS_FILE), 'utf8')).quit;
  /** Four chats cut off mid-reply: Scout in the person's turn, Vera in a routine's, Tess in Discord's, Quill in a routine's the person also wrote into. */
  const cutOff = async () => {
    const env = setup(4); const [scout, vera, tess, quill] = env.bots;
    await env.chats.say(scout.id, 'long job'); expect(await env.chats.deliver(request(vera), turn)).toBe('sent');
    expect(await env.chats.deliver(request(tess, '[Discord · kevin]\n\nFix it.'), discord)).toBe('sent');
    expect(await env.chats.deliver(request(quill), turn)).toBe('sent'); await env.chats.say(quill.id, 'and this too');
    env.chats.quitting(env.bots.map((bot) => bot.chatSessionId)); env.runs.clear();
    return env;
  };

  it('notes whose turn each was, and with no runner asks only the person’s to go on; Discord’s goes on at its own cap, a routine’s is left to its run', async () => {
    const { bots: [scout, vera, tess, quill], root, host, use, sent, capped, started } = await cutOff();
    // `interrupted` keeps the person's alone (all an earlier Trace reads); `turns` says whose each was.
    expect(quitNote(root)).toEqual({ interrupted: [scout.chatSessionId], turns: [{ sessionId: scout.chatSessionId, by: 'person' }, { sessionId: vera.chatSessionId, by: 'run' }, { sessionId: tess.chatSessionId, by: 'discord', level: 'ask', marker: '[Discord · kevin]' }, { sessionId: quill.chatSessionId, by: 'run' }] });
    const next = new BotChats(root, host); use(next); const before = { sent: sent.length, capped: capped.length, started: started.length };
    expect(await next.takeUp()).toEqual({ kept: 0, resumed: 2 });
    // The person's turn goes on as theirs, uncapped; Discord's at its own level, strict, its first line the cap's marker. Neither routine's chat is started.
    expect(sent.slice(before.sent)).toEqual([{ sessionId: scout.chatSessionId, text: CONTINUE_REQUEST }, { sessionId: tess.chatSessionId, text: `[Discord · kevin]\n\n${CONTINUE_REQUEST}` }]);
    expect(capped.slice(before.capped)).toEqual([{ level: 'ask', marker: '[Discord · kevin]', strict: true }]);
    expect(started.slice(before.started).map((item) => item.sessionId)).toEqual([scout.chatSessionId, tess.chatSessionId]);
    expect(quitNote(root)).toBeUndefined();
  });

  it('with start channels again off, notes only the capped turns, and asks nothing to go on; a note an earlier Trace wrote (whose turn not said) asks nothing either', async () => {
    const { bots: [scout, vera], chats, root, host, use, state, sent } = setup(2);
    await chats.say(scout.id, 'long job'); expect(await chats.deliver(request(vera), turn)).toBe('sent');
    state.continueOn = false; chats.quitting([scout.chatSessionId, vera.chatSessionId]);
    expect(quitNote(root)).toEqual({ interrupted: [], turns: [{ sessionId: vera.chatSessionId, by: 'run' }] });
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: {}, quit: { interrupted: [scout.chatSessionId, vera.chatSessionId] } }));
    const next = new BotChats(root, host); use(next); state.continueOn = true; const count = sent.length;
    expect(await next.takeUp()).toEqual({ kept: 0, resumed: 0 }); expect(sent).toHaveLength(count);
    // A capped turn's note does not hold the chat once it is settled: a routine's message goes as usual.
    await chats.close(vera.chatSessionId); expect(await next.deliver(request(vera), turn)).toBe('sent');
  });

  it('with the runner keeping chats: stops a routine’s or Discord’s reply still under way as it is taken up, and says so; a routine’s that ended is told to BotService; the person’s is left alone', async () => {
    const { bots: [scout, vera, tess, quill], root, host, use, runs, state, interrupted, notices, sent } = await cutOff();
    // Kept by the runner: Scout's, Vera's and Tess's replies are still under way as Trace takes them up; Quill's ended while Trace was closed.
    state.kept = [scout, vera, tess, quill].map((bot) => bot.chatSessionId); const open = new Set([scout, vera, tess].map((bot) => bot.chatSessionId)); const ended: string[] = [];
    const next = new BotChats(root, { ...host, keptEnded: (sessionId) => { ended.push(sessionId); }, start: async (sessionId, cwd, config) => { const started = await host.start(sessionId, cwd, config); runs.get(sessionId)!.turnOpen = open.has(sessionId); return started; } }); use(next);
    // Until each is settled, a routine's message for it waits: it is never taken for the turn that was cut off.
    expect(await next.deliver(request(vera), turn)).toBe('held');
    const count = sent.length; expect(await next.takeUp()).toEqual({ kept: 4, resumed: 0 });
    expect(interrupted).toEqual([vera.chatSessionId, tess.chatSessionId]); expect(ended).toEqual([quill.chatSessionId]); expect(sent).toHaveLength(count);
    expect(notices).toEqual([
      { sessionId: vera.chatSessionId, text: 'Trace closed while Vera worked on a routine, a job from another bot or a team room request here, so Trace stopped that reply. Its run on the Bots page says what happens next.' },
      { sessionId: tess.chatSessionId, text: 'Trace closed while Tess answered a message from Discord here, so Trace stopped that reply: its limits cannot be kept after a restart. Send the message again from Discord if it still needs doing.' },
    ]);
  });

  it('a kept chat that could not be taken up was started again: the person’s and Discord’s replies go on, and a run is not taken for ended', async () => {
    const { bots: [scout, vera, tess, quill], root, host, use, state, notices, interrupted, sent } = await cutOff();
    state.kept = [scout, vera, tess, quill].map((bot) => bot.chatSessionId); const ended: string[] = []; const again = new Set([scout, vera, tess].map((bot) => bot.chatSessionId));
    const next = new BotChats(root, { ...host, keptEnded: (sessionId) => { ended.push(sessionId); }, state: (sessionId) => { const now = host.state(sessionId); return now && again.has(sessionId) ? { ...now, restarted: true } : now; } }); use(next);
    const count = sent.length; expect(await next.takeUp()).toEqual({ kept: 1, resumed: 2 });
    expect(sent.slice(count).map((item) => item.sessionId)).toEqual([scout.chatSessionId, tess.chatSessionId]); expect(sent.slice(count).every((item) => item.text.endsWith(CONTINUE_REQUEST))).toBe(true);
    // Vera's run is run again by BotService; only Quill's, taken up at rest, had ended.
    expect(ended).toEqual([quill.chatSessionId]); expect(interrupted).toEqual([]); expect(notices).toEqual([]);
  });

  it('a kept chat not taken up at first, then started by the person’s message: the cut is kept while it starts (routines held), and settled before their message goes in', async () => {
    const { bots: [, vera], chats, root, host, use, runs, state, hold, release } = setup(2);
    expect(await chats.deliver(request(vera), turn)).toBe('sent'); chats.quitting([vera.chatSessionId]); runs.clear();
    state.kept = [vera.chatSessionId]; const order: string[] = []; const ended: string[] = []; let adopting = true;
    const next = new BotChats(root, { ...host, keptEnded: (sessionId) => { ended.push(sessionId); },
      // The runner's chat is taken up with its routine's reply still under way.
      start: async (sessionId, cwd, config) => { const started = await host.start(sessionId, cwd, config); if (adopting) runs.get(sessionId)!.turnOpen = true; adopting = false; return started; },
      interrupt: (sessionId) => { order.push(`interrupt ${sessionId}`); runs.get(sessionId)!.turnOpen = false; }, send: (reference, text, images, shown) => { order.push(`send ${text}`); host.send(reference, text, images, shown); } });
    use(next);
    // Not taken up as Trace starts (a backup runs): it stays in the runner, its cut pending.
    state.failStart = new HubError('BACKUP_BUSY', 'A backup or restore is running.'); expect(await next.takeUp()).toEqual({ kept: 0, resumed: 0 }); state.failStart = null;
    // The person writes to it while its start is under way; a tick meanwhile keeps the cut, so a routine is still held.
    hold.start = true; const said = next.say(vera.id, 'what happened?'); await flush(); next.tick(); await flush();
    expect(await next.deliver(request(vera), turn)).toBe('held');
    hold.start = false; release('start'); expect(await said).toEqual({});
    // Settled first: the routine's reply is stopped, then the person's message goes in, and a later tick stops nothing more.
    expect(order).toEqual([`interrupt ${vera.chatSessionId}`, 'send what happened?']); next.tick(); await flush(); expect(order).toHaveLength(2); expect(ended).toEqual([]);
  });

  it('goes on with a cut-off Discord turn at no more than Allow edits and the bot’s own level, whatever the note says', async () => {
    const { bots: [scout, vera], root, host, use, capped } = setup(2); vera.permissions = 'ask';
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: {}, quit: { interrupted: [], turns: [{ sessionId: scout.chatSessionId, by: 'discord', level: 'full', marker: '[Discord · kevin]' }, { sessionId: vera.chatSessionId, by: 'discord', level: 'edits', marker: '[Discord · kevin]' }] } }));
    scout.permissions = 'full'; const next = new BotChats(root, host); use(next);
    expect(await next.takeUp()).toEqual({ kept: 0, resumed: 2 });
    expect(capped).toEqual([{ level: 'edits', marker: '[Discord · kevin]', strict: true }, { level: 'ask', marker: '[Discord · kevin]', strict: true }]);
  });

  it('goes on with a Gemini CLI bot’s cut-off Discord turn at Ask, whatever the note and its own level say', async () => {
    const { bots: [scout], root, host, use, capped } = setup(); scout.engine = { engine: 'gemini', model: '' }; scout.permissions = 'full';
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: {}, quit: { interrupted: [], turns: [{ sessionId: scout.chatSessionId, by: 'discord', level: 'edits', marker: '[Discord · kevin]' }] } }));
    const next = new BotChats(root, host); use(next); expect(await next.takeUp()).toEqual({ kept: 0, resumed: 1 }); expect(capped).toEqual([{ level: 'ask', marker: '[Discord · kevin]', strict: true }]);
  });

  it('with the runner keeping a chat whose Discord reply ended while Trace was closed: nothing is stopped, told or sent again', async () => {
    const { bots: [scout], chats, root, host, use, runs, state, interrupted, notices, sent } = setup();
    expect(await chats.deliver(request(scout, '[Discord · kevin]\n\nFix it.'), discord)).toBe('sent'); chats.quitting([scout.chatSessionId]); runs.clear();
    state.kept = [scout.chatSessionId]; const ended: string[] = []; const next = new BotChats(root, { ...host, keptEnded: (sessionId) => { ended.push(sessionId); } }); use(next); const count = sent.length;
    expect(await next.takeUp()).toEqual({ kept: 1, resumed: 0 });
    expect(interrupted).toEqual([]); expect(notices).toEqual([]); expect(ended).toEqual([]); expect(sent).toHaveLength(count);
  });
});

describe('BotChats: a message the person let an agent send as them (Send as me)', () => {
  /** What a Send as me carries: refused from the moment `why` is set. */
  const made = () => { const state = { why: '', looks: 0 }; const dropped: string[] = []; return { state, dropped, bound: { check: () => { state.looks++; if (state.why) throw new HubError('BOT_TOOLS_REFUSED', state.why); }, dropped: (why: string) => { dropped.push(why); } } }; };
  const FULL = 'Rhea is at Full access now, so nothing was sent.';
  const waiting = async () => { const env = setup(BOT_CHAT_LIMIT + 1); const rhea = env.bots[4]; for (const bot of env.bots) if (bot !== rhea) await env.chats.say(bot.id, 'busy'); return { ...env, rhea }; };

  it('that waited is looked at again: its bot changed meanwhile, it is not sent, no chat is started for it, and both are told; what the person wrote there goes', async () => {
    const { bots, chats, sent, started, replied, rhea, view } = await waiting(); const mine = made();
    expect(await chats.say(rhea.id, 'as me', [], false, mine.bound)).toEqual({ queued: true }); mine.state.why = FULL; const count = started.length;
    replied(bots[1]); await flush(); await flush(); expect(started).toHaveLength(count); expect(mine.dropped).toEqual([FULL]); expect(view(rhea)).toMatchObject({ queued: 0, error: `Not sent: ${FULL}` });
    const both = await waiting(); const other = made(); await both.chats.say(both.rhea.id, 'as me', [], false, other.bound); await both.chats.say(both.rhea.id, 'typed'); other.state.why = FULL;
    both.replied(both.bots[1]); await flush(); await flush(); expect(both.sent.at(-1)).toEqual({ sessionId: both.rhea.chatSessionId, text: 'typed' }); expect([...sent, ...both.sent].some((item) => item.text === 'as me')).toBe(false); expect(other.dropped).toEqual([FULL]);
    // Its chat has started since for the other message, and its page draws no error while it runs: its thread says it, once.
    const note = [{ sessionId: both.rhea.chatSessionId, text: `Not sent: ${FULL}` }]; expect(both.view(both.rhea)?.status).toBe('running'); expect(both.notices).toEqual(note);
    both.replied(both.rhea); await both.chats.close(both.rhea.chatSessionId); await both.chats.say(both.rhea.id, 'typed again'); expect(both.notices).toEqual(note);
  });
  it('that waited goes once when nothing changed', async () => {
    const { bots, chats, sent, replied, rhea } = await waiting(); const mine = made(); await chats.say(rhea.id, 'as me', [], false, mine.bound);
    replied(bots[1]); await flush(); await flush(); expect(sent.filter((item) => item.text === 'as me')).toHaveLength(1); expect(mine.dropped).toEqual([]);
  });
  it('is looked at again after its chat started too, whether it waited or not', async () => {
    const { bots, chats, sent, replied, rhea, hold, release, notices } = await waiting(); const mine = made(); await chats.say(rhea.id, 'as me', [], false, mine.bound);
    hold.start = true; replied(bots[1]); await flush(); await flush(); expect(mine.dropped).toEqual([]); mine.state.why = FULL; hold.start = false; release('start'); await flush(); await flush();
    expect(mine.dropped).toEqual([FULL]); expect(sent.some((item) => item.text === 'as me')).toBe(false); expect(notices).toEqual([{ sessionId: rhea.chatSessionId, text: `Not sent: ${FULL}` }]);
    // With a chat free it never waited: refused to whoever pressed Send as me, who tells the channel.
    const one = setup(); const now = made(); one.hold.start = true; const said = one.chats.say(one.bots[0].id, 'as me', [], false, now.bound); await flush(); now.state.why = FULL; one.hold.start = false; one.release('start');
    await expect(said).rejects.toThrow(FULL); expect(one.sent).toEqual([]); expect(now.dropped).toEqual([]);
  });
  it('is looked at again when the conversation it went to could not be continued and it is sent to a new one', async () => {
    for (const why of ['', FULL]) {
      const { bots: [scout], state, started, sent, exit, root, host, use } = setup(); const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation); const mine = made();
      fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } })); const again = new BotChats(root, host, { now: () => 1 }); use(again);
      await again.say(scout.id, 'as me', [], false, mine.bound); expect(started[0].config).toMatchObject({ resumeId: conversation }); mine.state.why = why;
      exit(scout, 1, 'CLI exited with code 1.\nError: No conversation found'); await flush(); await flush(); expect(started).toHaveLength(2);
      expect(sent.map((item) => item.text)).toEqual(why ? ['as me'] : ['as me', 'as me']); expect(mine.dropped).toEqual(why ? [FULL] : []);
    }
  });
  it('is not sent to a new conversation that started on settings its bot no longer has, and says so once', async () => {
    for (const change of [{ engine: { engine: 'claude', model: 'sonnet' } }, { engine: { engine: 'codex', model: '' } }, { permissions: 'ask' }] as Partial<Bot>[]) {
      const { bots: [scout], state, started, sent, exit, root, host, use, hold, release } = setup(); const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation); const mine = made();
      fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } })); const again = new BotChats(root, host, { now: () => 1 }); use(again);
      await again.say(scout.id, 'as me', [], false, mine.bound); hold.start = true; exit(scout, 1, 'CLI exited with code 1.\nError: No conversation found'); await flush(); await flush(); expect(started).toHaveLength(2);
      // Its card would still allow it: what changed is only what the new run was started on.
      Object.assign(scout, change); hold.start = false; release('start'); for (let n = 0; n < 6; n++) await flush(); again.tick(); await flush();
      expect(sent.filter((item) => item.text === 'as me')).toHaveLength(1); expect(mine.dropped).toEqual([expect.stringContaining('still runs on the settings it had before they changed')]);
    }
  });
  it('tells whoever sent it when its bot was removed and every chat stayed busy', async () => {
    const env = await waiting(); const mine = made(); await env.chats.say(env.rhea.id, 'as me', [], false, mine.bound); env.bots.splice(env.bots.indexOf(env.rhea), 1);
    env.chats.tick(); await flush(); expect(mine.dropped).toEqual(['This bot is no longer here.']); env.chats.tick(); await flush(); expect(mine.dropped).toHaveLength(1);
  });
  it('tells whoever sent it when its chat stopped before it took it, and no new one could start or none is made', async () => {
    for (const how of ['no start', 'gone at once', 'no error'] as const) {
      const { bots: [scout], state, runs, sent, exit, root, host, use } = setup(); const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation); const mine = made(); let starts = 0;
      fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } }));
      // `gone at once`: the new run has ended by the time the message would go to it.
      const again = new BotChats(root, { ...host, start: async (...args) => { starts++; return host.start(...args); }, notice: () => { if (how === 'gone at once') runs.clear(); } }, { now: () => 1 }); use(again);
      await again.say(scout.id, 'as me', [], false, mine.bound); expect(mine.dropped).toEqual([]); if (how === 'no start') state.failStart = new HubError('NO_CLI', 'Claude Code is not installed.');
      if (how === 'no error') exit(scout); else exit(scout, 1, 'CLI exited with code 1.\nError: No conversation found'); await flush(); await flush();
      expect(starts, how).toBe(how === 'no error' ? 1 : 2); expect(mine.dropped, how).toHaveLength(1); expect(sent, how).toHaveLength(1);
    }
  });
  it('tells whoever sent it, once, when a new conversation ends before it took it, delivery fails, or its bot is gone as its resumed chat fails', async () => {
    const fresh = setup(); const one = made(); await fresh.chats.say(fresh.bots[0].id, 'as me', [], false, one.bound); fresh.exit(fresh.bots[0], 1, 'Not signed in'); await flush(); expect(one.dropped).toEqual(['its chat stopped before it took the message.']);
    const env = await waiting(); const two = made(); await env.chats.say(env.rhea.id, 'as me', [], false, two.bound); env.state.failSend = true; env.replied(env.bots[1]); await flush(); await flush(); expect(two.dropped).toEqual([expect.stringContaining('This process has ended')]); expect(env.notices.at(-1)?.text).toMatch(/^Not sent: This process has ended/);
    for (const how of ['removed', 'resend fails', 'new one ends too'] as const) {
      const { bots, state, exit, root, host, use, started } = setup(); const [scout] = bots; const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation); const mine = made();
      fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } })); const again = new BotChats(root, host, { now: () => 1 }); use(again);
      await again.say(scout.id, 'as me', [], false, mine.bound); if (how === 'removed') bots.splice(0); if (how === 'resend fails') state.failSend = true;
      exit(scout, 1, 'CLI exited with code 1.\nError: No conversation found'); await flush(); await flush(); if (how === 'new one ends too') { expect(mine.dropped).toEqual([]); exit(scout, 1, 'Not signed in'); await flush(); }
      again.tick(); await flush(); expect(mine.dropped, how).toHaveLength(1); expect(started, how).toHaveLength(how === 'removed' ? 1 : 2);
    }
  });
  it('tells it once when its bot is removed while another’s chat starts', async () => {
    const env = setup(BOT_CHAT_LIMIT + 2); const [tenth, last] = env.bots.slice(BOT_CHAT_LIMIT); for (const bot of env.bots.slice(0, BOT_CHAT_LIMIT)) await env.chats.say(bot.id, 'busy'); const mine = made();
    await env.chats.say(tenth.id, 'typed'); await env.chats.say(last.id, 'as me', [], false, mine.bound); env.hold.start = true; env.replied(env.bots[0]); await flush(); await flush();
    env.bots.splice(env.bots.indexOf(last), 1); env.chats.tick(); env.hold.start = false; env.release('start'); await flush(); await flush(); expect(env.sent.at(-1)?.text).toBe('typed'); expect(mine.dropped).toEqual(['This bot is no longer here.']);
  });
  it('never goes into a reply still on its bot’s earlier agent or level, whatever the card says of the new one', async () => {
    for (const change of [{ engine: { engine: 'codex', model: '' } }, { engine: { engine: 'codex', model: '' }, permissions: 'edits' }, { engine: { engine: 'claude', model: 'sonnet' } }, { permissions: 'ask' }, { engine: { engine: 'claude', model: 'opus', effort: 'low' } },
      { from: { engine: 'custom', agent: 'a1', model: '' }, engine: { engine: 'custom', agent: 'a2', model: '' } }, { from: { engine: 'codex', model: 'gpt-5.5', effort: 'high' }, engine: { engine: 'codex', model: 'gpt-5.5', effort: 'low' } }] as (Partial<Bot> & { from?: Bot['engine'] })[]) {
      const { from, ...next } = change; const { bots: [scout], chats, started, sent, replied } = setup(); scout.permissions = 'full'; if (from) scout.engine = from; await chats.say(scout.id, 'long job'); expect(started[0].config).toMatchObject({ engine: scout.engine.engine, permissions: 'full' });
      Object.assign(scout, next); chats.refresh(); const mine = made(); await expect(chats.say(scout.id, 'as me', [], false, mine.bound)).rejects.toMatchObject({ code: 'BOT_CHAT_OUTDATED' }); expect(sent).toHaveLength(1);
      // The person's own typing there still joins the reply they see.
      await chats.say(scout.id, 'typed'); expect(sent.at(-1)?.text).toBe('typed');
      replied(scout); await flush(); expect(await chats.say(scout.id, 'as me', [], false, mine.bound)).toEqual({}); expect(started).toHaveLength(2); expect(started[1].config).toMatchObject({ engine: scout.engine.engine, permissions: scout.permissions }); expect(sent.at(-1)?.text).toBe('as me');
    }
  });
  it('that waits goes to the run on the new settings, not the one still replying on the old', async () => {
    const env = await waiting(); const { rhea } = env; rhea.permissions = 'full'; await env.chats.say(rhea.id, 'typed'); const mine = made(); await env.chats.say(rhea.id, 'as me', [], false, mine.bound);
    // Her chat starts for the first one; she is given another agent while it does, and the card had said that one.
    env.hold.start = true; env.replied(env.bots[1]); await flush(); await flush(); Object.assign(rhea, { engine: { engine: 'codex', model: '' }, permissions: 'edits' }); env.hold.start = false; env.release('start'); await flush(); await flush();
    expect(env.sent.at(-1)?.text).toBe('typed'); env.chats.refresh(); env.replied(env.bots[2]); await flush(); await flush(); expect(env.sent.some((item) => item.text === 'as me')).toBe(false);
    env.replied(rhea); for (let n = 0; n < 6; n++) await flush(); env.chats.tick(); for (let n = 0; n < 6; n++) await flush();
    expect(env.sent.filter((item) => item.text === 'as me')).toHaveLength(1); expect(env.started.at(-1)?.config).toMatchObject({ engine: 'codex', permissions: 'edits' }); expect(mine.dropped).toEqual([]);
  });
  it('tells every channel that waited on the bot, once each, and its thread once; /clear takes what was not said yet', async () => {
    const env = await waiting(); const [one, two] = [made(), made()]; await env.chats.say(env.rhea.id, 'one', [], false, one.bound); await env.chats.say(env.rhea.id, 'two', [], false, two.bound); one.state.why = two.state.why = FULL;
    env.replied(env.bots[1]); await flush(); await flush(); expect([one.dropped, two.dropped]).toEqual([[FULL], [FULL]]); await env.chats.say(env.rhea.id, 'typed'); expect(env.notices.map((item) => item.text)).toEqual([`Not sent: ${FULL}`]);
    const next = await waiting(); const mine = made(); await next.chats.say(next.rhea.id, 'as me', [], false, mine.bound); mine.state.why = FULL; next.replied(next.bots[1]); await flush(); await flush(); await next.chats.newConversation(next.rhea.id); await next.chats.say(next.rhea.id, 'typed'); expect(next.notices).toEqual([]);
  });
  it('tells of every one a run ended without taking, however many', async () => {
    const { bots: [scout], chats, exit } = setup(); const all = Array.from({ length: 7 }, made); for (const one of all) await chats.say(scout.id, 'as me', [], false, one.bound); exit(scout, 1, 'Not signed in'); await flush(); expect(all.map((one) => one.dropped.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
  it('is handed its check by the app itself', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', '..', 'main.ts'), 'utf8'); expect(main).toContain('say: (botId, text, bound) => sayToBot(botId, text, [], bound)'); expect(main).toContain('return botChats.say(botId, text, images, false, bound ?? undefined);');
  });
  it('says nothing of one that arrived', async () => {
    const { bots: [scout], state, exit, root, host, use } = setup(); const conversation = '11111111-2222-4333-8444-555555555555'; state.conversations.add(conversation); const mine = made();
    fs.writeFileSync(path.join(root, BOT_CHATS_FILE), JSON.stringify({ chats: { [scout.id]: { conversation, engine: 'claude' } } })); const again = new BotChats(root, host, { now: () => 1 }); use(again);
    await again.say(scout.id, 'as me', [], false, mine.bound); again.chatEvent({ sessionId: scout.chatSessionId, runId: again.list()[0].runId!, event: { type: 'ready', conversationId: conversation, model: 'fixture' } }); exit(scout, 1, 'CLI exited with code 1.\nCrashed'); await flush(); expect(mine.dropped).toEqual([]);
  });
  it('is the whole way: asked, sent with the person’s click, waiting, and not sent once the bot may do more than the card said', async () => {
    const env = await waiting(); const told: string[] = []; const { rhea } = env; rhea.permissions = 'edits';
    const asks = new SendAsMe({ bot: () => ({ bot: rhea, name: 'Rhea', takes: true }), open: () => false, say: (botId, text, bound) => env.chats.say(botId, text, [], false, bound), tell: (_id, text) => { told.push(text); }, asked: () => {}, changed: () => {} });
    expect(asks.ask({ sessionId: 'me', label: 'CH1' }, { bot: rhea, name: 'Rhea', takes: true }, '/work/app', 'Go ahead.')).toBe('asked'); await asks.decide(asks.open()[0].id, true); expect(env.view(rhea)?.queued).toBe(1); expect(told).toHaveLength(1);
    rhea.permissions = 'full'; env.replied(env.bots[1]); await flush(); await flush();
    expect(env.sent.some((item) => item.text === 'Go ahead.')).toBe(false); expect(told[1]).toContain('did not reach it after all: Rhea is at Full access now, not Allow edits'); expect(env.view(rhea)?.error).toMatch(/^Not sent: Rhea is at Full access now/);
  });
  it('tells whoever sent it also when its bot was paused, moved or could not start', async () => {
    for (const [change, why] of [[(env) => { env.state.paused.set(env.rhea.id, 'Rhea is paused.'); }, 'Rhea is paused.'], [(env) => { env.state.folder = '/work/academy'; }, 'Rhea moved to another folder'], [(env) => { env.state.failStart = new HubError('NO_CLI', 'Claude Code is not installed.'); }, 'Claude Code is not installed.']] as [(env: Awaited<ReturnType<typeof waiting>>) => void, string][]) {
      const env = await waiting(); const mine = made(); await env.chats.say(env.rhea.id, 'as me', [], false, mine.bound); change(env); env.replied(env.bots[1]); await flush(); await flush();
      expect(mine.dropped, why).toEqual([expect.stringContaining(why)]); expect(env.sent.some((item) => item.text === 'as me')).toBe(false);
    }
  });
});

describe('BotChats: work bound to the folder it was for (audit 1.79.0, finding 5)', () => {
  it('does not send the person’s waiting messages, pictures and all, after their bot moved to another folder, and says so', async () => {
    const { bots, chats, state, sent, pictures, replied, view } = setup(BOT_CHAT_LIMIT + 1); const rhea = bots[4];
    for (const bot of bots) if (bot !== rhea) await chats.say(bot.id, 'busy');
    const picture = { mediaType: 'image/png' as const, data: 'aGk=' };
    expect(await chats.say(rhea.id, 'look at this', [picture])).toEqual({ queued: true }); expect(await chats.say(rhea.id, 'and this')).toEqual({ queued: true });
    // Rhea is moved to another project while both wait; a chat then comes free.
    state.folder = '/work/academy'; const count = sent.length;
    replied(bots[1]); await flush(); await flush();
    expect(sent).toHaveLength(count); expect(pictures.at(-1)).toBe(0);
    expect(view(rhea)).toMatchObject({ queued: 0, error: 'Not sent: Rhea moved to another folder while 2 of your messages waited, so Trace did not send them there. Send them again if they still apply.' });
    // Asked afresh, in the folder it has now: sent there.
    expect(await chats.say(rhea.id, 'hello from the new project')).toEqual({}); expect(sent.at(-1)).toEqual({ sessionId: rhea.chatSessionId, text: 'hello from the new project' });
  });

  it('drops a waiting message when its bot moves while the chat starts for it, and refuses the person’s own message then', async () => {
    const { bots, chats, state, sent, replied, hold, release, view } = setup(BOT_CHAT_LIMIT + 1); const rhea = bots[4];
    for (const bot of bots) if (bot !== rhea) await chats.say(bot.id, 'busy');
    expect(await chats.say(rhea.id, 'look at this')).toEqual({ queued: true });
    // A chat comes free and Rhea's starts in the folder she has; she is moved before it has started.
    hold.start = true; const count = sent.length; replied(bots[1]); await flush(); await flush();
    state.folder = '/work/academy'; hold.start = false; release('start'); await flush(); await flush();
    expect(sent).toHaveLength(count); expect(view(rhea)?.error).toMatch(/^Not sent: Rhea moved to another folder while your message waited/);
    // The person's own message, while her chat starts again after a move: refused with why, never sent to a run elsewhere.
    await chats.close(rhea.chatSessionId); state.folder = '/work/app'; hold.start = true; const said = chats.say(rhea.id, 'hi'); await flush();
    state.folder = '/work/academy'; hold.start = false; release('start');
    await expect(said).rejects.toThrow('Rhea moved to another folder while its chat started, so your message was not sent. Send it again if it still applies.'); expect(sent).toHaveLength(count);
  });

  it('refuses a routine’s, a room request’s or Discord’s message asked of the folder its bot has left, also when the bot moves while its chat starts', async () => {
    const { bots: [scout], chats, state, sent, hold, release, uncaps } = setup();
    state.folder = '/work/academy';
    await expect(chats.deliver(request(scout), turn)).rejects.toMatchObject({ code: 'BOT_MOVED', message: 'Scout moved to another folder after this was asked, so Trace did not send it there. Ask again if it still needs doing.' });
    state.folder = '/work/app'; hold.start = true; const delivering = chats.deliver(request(scout), turn); await flush();
    state.folder = '/work/academy'; hold.start = false; release('start');
    await expect(delivering).rejects.toMatchObject({ code: 'BOT_MOVED' }); expect(sent).toEqual([]); expect(uncaps).toEqual([]);
  });
});
