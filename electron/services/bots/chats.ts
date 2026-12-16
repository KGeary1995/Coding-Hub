import { z } from 'zod';
import { botMemoryKey, type Bot, type BotChatRequest, type BotLevel } from '../../../shared/bots';
import { BOT_CHAT_IDLE_MS, BOT_CHAT_LIMIT, BOT_CHAT_QUEUE, BOT_CHAT_WRITING_MS, botChatBase, botChatConfig, CONTINUE_REQUEST, type BotChatView } from '../../../shared/bot-chat';
import { teamKey } from '../../../shared/bot-teams';
import { validResumeId } from '../../../shared/agent-definition';
import type { ChatEnvelope, ChatImage } from '../../../shared/chat';
import type { SessionEvent } from '../../../shared/ipc';
import { chatImage } from '../../../shared/schemas';
import type { ChannelConfig } from '../../../shared/types';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';

/**
 * Bots' chats on the Bots page (docs/bots.md, section 22): the host runs each one itself (PtyManager's HOST_OWNER), with
 * no tile and nothing in the saved workspace. A chat starts when a message is for it (the person's, a routine's, a
 * hand-off's, a turn from Discord), resumes the conversation kept for its bot, and stops once it has had nothing to do for
 * BOT_CHAT_IDLE_MS. At most BOT_CHAT_LIMIT run at once, beside the channels: a fifth stops the one idle longest (never one
 * mid-reply, waiting for an approval, or being written in), and when all are busy the work waits and says so. A bot whose
 * chat is a channel in the workspace keeps it there: the window runs that one, as before.
 */
export interface BotChatsHost {
  bots(): Bot[];
  /** Why a message may not reach this bot's chat now (it, its team or every bot is paused; BotService.chatRefusal), or null. */
  refusal(bot: Bot): string | null;
  /** A bot removed with Undo still to come: its conversation is kept for it. */
  removed?(botId: string): boolean;
  folderOf(bot: Bot): string;
  profileOf(bot: Bot): string | null;
  /** Whether a session is a channel of the saved workspace (a bot chat open as a tile is the window's). */
  inWorkspace(sessionId: string): boolean;
  /**
   * The conversations of the chat channels saved in the workspace (their `resumeId`, and a Claude chat's account), so a bot
   * whose chat is still a channel there goes on with the same conversation on the Bots page once that channel is closed.
   */
  tiles?(): { sessionId: string; engine: string; conversation: string; profile: string | null }[];
  /** Whether a CLI still has that conversation (in that Claude account's folder), so a chat can resume it. */
  hasConversation(engine: 'claude' | 'codex', conversation: string, profile: string | null): boolean;
  start(sessionId: string, cwd: string, config: ChannelConfig): Promise<{ runId: string }>;
  stop(sessionId: string, runId: string): Promise<void>;
  /**
   * A message into a running chat, as a phone's is sent (PtyManager.chatRemote): the window shows it from the chat's own
   * `user` event. `shown`: the window that sent it shows it already (the person's own message from the page), so it is sent
   * as the window's own (PtyManager.chat) and not drawn twice.
   */
  send(reference: { sessionId: string; runId: string }, text: string, images: ChatImage[], shown?: boolean): void;
  state(sessionId: string): { runId: string; turnOpen: boolean; awaiting: boolean } | null;
  /** A routine's turn at no more than its level (PtyManager.capTurn), and the cap lifted when its message did not go. */
  cap(sessionId: string, level: BotLevel, marker: string, strict?: boolean): void; uncap(sessionId: string): void;
  /** The window that loaded again gets a running chat's conversation (PtyManager.replayChat). */
  replay?(sessionId: string): Promise<boolean>;
  /** The chats changed: the window and the phone are told. */
  changed(list: BotChatView[]): void;
  /** The chats the background runner kept running while Trace was closed (session ids). */
  kept?(): Promise<string[]>;
  /** Preferences → start channels again (on unless off): a chat cut off mid-reply by a quit is started again and asked to go on. */
  continueOn?(): boolean;
}
interface Queued { text: string; images: ChatImage[]; /** The window that sent it shows it already. */ shown: boolean }
interface Chat {
  botId: string; sessionId: string; status: BotChatView['status']; runId: string | null; config: ChannelConfig | null; cwd: string; resumed: boolean;
  /** When it last did anything (started, a message, a reply's end, an answer): the idle stop counts from here. */ activeAt: number;
  waiting: BotChatView['waiting']; error: string | null; queue: Queued[];
}
const conversationSchema = z.object({ conversation: z.string().min(1).max(200), engine: z.enum(['claude', 'codex', 'custom']), profile: z.uuid().nullable().optional() }).strict();
/** `bot-chats.json`: per computer, never synced or backed up. Each bot's conversation to resume, and the chats a quit cut off mid-reply. */
const fileSchema = z.object({ chats: z.record(z.uuid(), conversationSchema), quit: z.object({ interrupted: z.array(z.string().max(80)).max(50) }).strict().optional() }).strict();
type Saved = z.infer<typeof fileSchema>;
export const BOT_CHATS_FILE = 'bot-chats.json';
const text = z.string().max(200_000);
export const botChatRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bot-chat-list') }).strict(),
  // The person's message for a bot's chat that is not running (or from a phone): it starts, then gets it.
  z.object({ action: z.literal('bot-chat-say'), botId: z.uuid(), text, images: z.array(chatImage).max(10).default([]) }).strict(),
  // Whether a message is being written in a bot's chat on the page (the hold): counted for BOT_CHAT_WRITING_MS after each
  // report. `typed`: the person typed just now (a draft left in the box holds routines out, but not the chat's idle stop).
  z.object({ action: z.literal('bot-chat-writing'), sessionId: z.uuid(), writing: z.boolean(), typed: z.boolean().optional() }).strict(),
  // A window that loaded again asks for a running chat's conversation.
  z.object({ action: z.literal('bot-chat-resync'), sessionId: z.uuid() }).strict(),
  // /clear in a bot's chat: its chat stops and its next message starts a new conversation.
  z.object({ action: z.literal('bot-chat-new'), botId: z.uuid() }).strict(),
]);
const isUuid = (value: string) => z.uuid().safeParse(value).success;
const word = (error: unknown, fallback: string) => error instanceof HubError ? error.message : fallback;

export class BotChats {
  private chats = new Map<string, Chat>(); private starts = new Map<string, Promise<Chat>>(); private writingAt = new Map<string, number>(); private typedAt = new Map<string, number>();
  private saved: Saved; private unreadable = false; private timer: ReturnType<typeof setInterval> | null = null; private draining = false;
  readonly limit: number; readonly idleMs: number;
  constructor(private root: string, private host: BotChatsHost, options: { limit?: number; idleMs?: number; now?: () => number } = {}) {
    this.limit = options.limit ?? BOT_CHAT_LIMIT; this.idleMs = options.idleMs ?? BOT_CHAT_IDLE_MS; this.now = options.now ?? Date.now;
    try { this.saved = load(root, BOT_CHATS_FILE, fileSchema, { chats: {} }); } catch { this.saved = { chats: {} }; this.unreadable = true; }
  }
  private now: () => number;
  /** The idle stop and the queue, every 15 seconds (`unref`: it never holds Trace open). */
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick(), 15_000); this.timer.unref?.(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private keep() { if (this.unreadable) return; try { save(this.root, BOT_CHATS_FILE, this.saved); } catch { /* Kept in memory: the next start starts afresh. */ } }

  // ---- What the window and the phone see ----
  list(): BotChatView[] {
    let bots: Bot[] = []; try { bots = this.host.bots(); } catch { /* Shown without names. */ }
    return [...this.chats.values()].map((chat) => { const bot = bots.find((item) => item.id === chat.botId); const state = chat.status === 'running' ? this.host.state(chat.sessionId) : null;
      return { botId: chat.botId, name: bot?.name ?? '', sessionId: chat.sessionId, team: bot ? teamKey(bot.folder) : '', status: chat.status, runId: chat.runId, config: chat.status === 'stopped' ? null : chat.config, cwd: chat.cwd, resumed: chat.resumed,
        busy: Boolean(state?.turnOpen), waiting: chat.waiting, queued: chat.queue.length, error: chat.error, saved: Boolean(this.saved.chats[chat.botId]) }; });
  }
  /** Whether this session is a bot's chat the host runs (or ran): its events are routed here. */
  owns(sessionId: string) { return this.chats.has(sessionId); }
  /** Every bot's chat there can be (not a Gemini CLI bot's), running or not: a phone may read, follow and answer each as a channel's chat. */
  sessions(): string[] { try { return this.host.bots().filter((bot) => bot.engine.engine !== 'gemini').map((bot) => bot.chatSessionId); } catch { return []; } }
  /** The bot whose chat the host runs on this session, by name, for alerts. */
  nameOf(sessionId: string): { botId: string; name: string } | null { const chat = this.chats.get(sessionId); if (!chat) return null; let name = 'A bot'; try { name = this.host.bots().find((bot) => bot.id === chat.botId)?.name ?? name; } catch { /* Said without its name. */ } return { botId: chat.botId, name }; }
  private push() { try { this.host.changed(this.list()); } catch { /* The window reads the list when it opens. */ } }
  /** The conversation kept for a bot's chat that is not a channel, to read while it is stopped (main.ts transcriptSource). */
  transcript(sessionId: string): { engine: 'claude' | 'codex'; conversation: string; profile: string | null } | null {
    let bot: Bot | undefined; try { bot = this.host.bots().find((item) => item.chatSessionId === sessionId); } catch { return null; }
    const kept = bot && this.saved.chats[bot.id]; if (!bot || !kept || (kept.engine !== 'claude' && kept.engine !== 'codex')) return null;
    return { engine: kept.engine, conversation: kept.conversation, profile: kept.profile ?? null };
  }

  // ---- Events (main.ts passes every session and chat event here first) ----
  sessionEvent(event: SessionEvent): boolean {
    const chat = this.chats.get(event.sessionId); if (!chat) return false;
    if (event.type === 'started') {
      Object.assign(chat, { status: 'running', runId: event.runId, error: null, waiting: null, activeAt: this.now() });
      // The host may have started it on another account's conversation than asked (BotService.launchConfig).
      if (chat.config && 'imposed' in event && event.imposed) { chat.config = { ...chat.config, ...event.imposed } as ChannelConfig; chat.resumed = Boolean((chat.config as { resumeId?: string }).resumeId); }
    } else if (event.runId !== chat.runId) return true;
    else if (event.type === 'exit') Object.assign(chat, { status: 'stopped', runId: null, waiting: null, error: event.diagnostic ? event.diagnostic.split('\n')[0].slice(0, 300) : null });
    else if (event.type === 'attention') chat.waiting = { message: event.message, at: event.at, ...(event.kind ? { kind: event.kind } : {}) };
    else if (event.type === 'answered') { chat.waiting = null; chat.activeAt = this.now(); }
    else return true;
    this.push(); if (event.type === 'exit') void this.drain(); return true;
  }
  chatEvent(envelope: ChatEnvelope) {
    if (envelope.event.type === 'ready') this.remember(envelope.sessionId, envelope.event.conversationId);
    const chat = this.chats.get(envelope.sessionId); if (!chat || chat.runId !== envelope.runId) return;
    const type = envelope.event.type; if (type !== 'user' && type !== 'done' && type !== 'settled' && type !== 'permission' && type !== 'permission-done' && type !== 'assistant') return;
    chat.activeAt = this.now(); if (type === 'assistant') return;
    // A reply that ended (stopped, say) with its approval still open leaves nothing to answer, unless the agent says it still waits.
    if ((type === 'done' || type === 'settled') && chat.waiting && !this.host.state(chat.sessionId)?.awaiting) chat.waiting = null;
    this.push(); if (type === 'done' || type === 'settled') void this.drain();
  }
  /** A bot's chat named its conversation (`ready`): kept for the bot, a tile's too, so its next start resumes it wherever it runs. */
  private remember(sessionId: string, conversation: string) {
    let bot: Bot | undefined; try { bot = this.host.bots().find((item) => item.chatSessionId === sessionId); } catch { return; } if (!bot || bot.engine.engine === 'gemini') return;
    if (bot.engine.engine === 'custom' ? !validResumeId(conversation) : !isUuid(conversation)) return;
    if (this.keepConversation(bot, conversation, this.host.profileOf(bot))) { this.keep(); this.push(); }
  }
  /** Whether what is kept for the bot changed. */
  private keepConversation(bot: Bot, conversation: string, profile: string | null): boolean {
    const engine = bot.engine.engine; if (engine === 'gemini') return false; const was = this.saved.chats[bot.id];
    if (was?.conversation === conversation && was.engine === engine && (was.profile ?? null) === profile) return false;
    this.saved.chats[bot.id] = { conversation, engine, ...(profile ? { profile } : {}) }; return true;
  }
  /**
   * A bot whose chat is a channel in the workspace (opened before bots' chats were on their page): the conversation that
   * channel is saved with is kept for the bot, so the page goes on with it once the channel is closed. Nothing is moved or
   * copied: it is the same conversation of the same CLI, found by the same id.
   */
  private adoptTiles(bots: readonly Bot[]) {
    // The saved workspace is read only while there is a bot whose chat it could hold.
    if (!bots.some((bot) => bot.engine.engine !== 'gemini')) return;
    let tiles: ReturnType<NonNullable<BotChatsHost['tiles']>>; try { tiles = this.host.tiles?.() ?? []; } catch { return; } if (!tiles.length) return;
    let changed = false;
    for (const tile of tiles) {
      const bot = bots.find((item) => item.chatSessionId === tile.sessionId); if (!bot || bot.engine.engine !== tile.engine) continue;
      if (bot.engine.engine === 'custom' ? !validResumeId(tile.conversation) : !isUuid(tile.conversation)) continue;
      // A Claude chat's conversation belongs to the account it ran on: kept only while that is still the bot's.
      const profile = this.host.profileOf(bot); if (bot.engine.engine === 'claude' && (tile.profile ?? null) !== profile) continue;
      if (this.keepConversation(bot, tile.conversation, profile)) changed = true;
    }
    if (changed) { this.keep(); this.push(); }
  }

  // ---- Starting and stopping ----
  private running() { return [...this.chats.values()].filter((chat) => chat.status !== 'stopped').length; }
  private writing(sessionId: string) { return this.now() - (this.writingAt.get(sessionId) ?? -Infinity) < BOT_CHAT_WRITING_MS; }
  /** The person typed in it within the last minute (a draft only left in its box does not keep its chat running). */
  private typing(sessionId: string) { return this.now() - (this.typedAt.get(sessionId) ?? -Infinity) < BOT_CHAT_WRITING_MS; }
  /** The chat may be stopped to make room: it runs, has no reply under way, waits for nobody, nobody is typing in it, and no message of the person's waits for it. */
  private spare(chat: Chat) { if (chat.status !== 'running' || this.starts.has(chat.sessionId) || chat.queue.length || this.typing(chat.sessionId)) return false; const state = this.host.state(chat.sessionId); return Boolean(state && !state.turnOpen && !state.awaiting && !chat.waiting); }
  /** Room for one more, made by stopping the chat idle longest when all BOT_CHAT_LIMIT run; false when every one is busy. */
  private async room(): Promise<boolean> {
    if (this.running() < this.limit) return true;
    const idle = [...this.chats.values()].filter((chat) => this.spare(chat)).sort((a, b) => a.activeAt - b.activeAt)[0]; if (!idle?.runId) return false;
    await this.host.stop(idle.sessionId, idle.runId).catch(() => {});
    return this.running() < this.limit;
  }
  private configFor(bot: Bot): ChannelConfig {
    const profile = this.host.profileOf(bot);
    const config = botChatConfig({ engine: bot.engine, permissions: bot.permissions, ...(bot.folder.kind === 'own' ? { memoryKey: botMemoryKey(bot.id) } : {}), ...(profile ? { profile } : {}) }, botChatBase(bot.engine));
    // Its conversation, when it is this agent's and account's, and the CLI still has it; otherwise a new one.
    const kept = this.saved.chats[bot.id]; const engine = bot.engine.engine;
    if (!kept || engine === 'gemini' || kept.engine !== engine || (kept.profile ?? null) !== profile) return config;
    const resumable = engine === 'custom' ? validResumeId(kept.conversation) : this.host.hasConversation(engine, kept.conversation, profile);
    return resumable ? { ...config, resumeId: kept.conversation } as ChannelConfig : config;
  }
  /** The bot's chat, running: started (resuming its conversation) when it is not, or 'full' when all BOT_CHAT_LIMIT are busy. Throws why it may not run. */
  async open(bot: Bot): Promise<Chat | 'full'> {
    const going = this.starts.get(bot.chatSessionId); if (going) return going;
    const chat = this.chats.get(bot.chatSessionId); if (chat?.status === 'running' && this.host.state(bot.chatSessionId)) return chat;
    const why = this.host.refusal(bot); if (why) throw new HubError('BOT_PAUSED', why);
    if (bot.engine.engine === 'gemini') throw new HubError('BOT_NO_CHAT', `${bot.name} is a Gemini CLI bot: it works through its routines, each as a task in a new channel, and Trace runs no chat for it.`);
    if (this.host.inWorkspace(bot.chatSessionId)) throw new HubError('BOT_CHAT_CHANNEL', `${bot.name}’s chat is open as a channel in the workspace. Write to it there, or close that channel first.`);
    if (!await this.room()) return 'full';
    // Another start may have begun while room was made.
    const again = this.starts.get(bot.chatSessionId); if (again) return again;
    if (this.running() >= this.limit) return 'full';
    const begun = this.begin(bot).finally(() => this.starts.delete(bot.chatSessionId)); this.starts.set(bot.chatSessionId, begun); return begun;
  }
  private async begin(bot: Bot): Promise<Chat> {
    const config = this.configFor(bot); const cwd = this.host.folderOf(bot);
    const chat: Chat = this.chats.get(bot.chatSessionId) ?? { botId: bot.id, sessionId: bot.chatSessionId, status: 'stopped', runId: null, config: null, cwd, resumed: false, activeAt: this.now(), waiting: null, error: null, queue: [] };
    Object.assign(chat, { botId: bot.id, status: 'starting', runId: null, config, cwd, resumed: Boolean((config as { resumeId?: string }).resumeId), error: null, waiting: null, activeAt: this.now() }); this.chats.set(chat.sessionId, chat); this.push();
    try {
      const { runId } = await this.host.start(chat.sessionId, cwd, config);
      if (chat.status === 'starting' || chat.runId !== runId) Object.assign(chat, { status: 'running', runId }); chat.activeAt = this.now(); this.push(); return chat;
    } catch (error) { Object.assign(chat, { status: 'stopped', runId: null, error: word(error, `${bot.name}’s chat could not start.`) }); this.push(); throw error; }
  }
  /** Stops a bot's chat (its conversation stays, to resume). */
  async close(sessionId: string) { const chat = this.chats.get(sessionId); if (chat?.runId && chat.status === 'running') await this.host.stop(sessionId, chat.runId); }

  // ---- Messages ----
  /**
   * A routine's (or a hand-off's, or a turn from Discord's) message, delivered by the host with no window needed
   * (docs/bots.md, sections 4 and 22): 'held' while the person writes there, it replies or waits on an approval, or it is
   * starting; 'full' while all BOT_CHAT_LIMIT chats are busy; otherwise the chat is started if it must be, its turn capped
   * at the routine's level, and the message sent.
   */
  async deliver(request: BotChatRequest, turn: { level: BotLevel; marker: string; strict?: boolean }): Promise<'sent' | 'held' | 'full'> {
    const bot = this.host.bots().find((item) => item.id === request.botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    if (this.starts.has(bot.chatSessionId) || this.writing(bot.chatSessionId)) return 'held';
    const state = this.host.state(bot.chatSessionId); const known = this.chats.get(bot.chatSessionId);
    if (state && known?.status === 'running' && (state.turnOpen || state.awaiting || known.waiting)) return 'held';
    const chat = await this.open(bot); if (chat === 'full') return 'full';
    // Written in, or taken by another message, while it started: held, to go at the next try.
    const now = this.host.state(chat.sessionId); if (!now || now.turnOpen || now.awaiting || this.writing(chat.sessionId)) return 'held';
    this.host.cap(chat.sessionId, turn.level, turn.marker, turn.strict);
    try { this.host.send({ sessionId: chat.sessionId, runId: now.runId }, request.message, request.images ?? []); }
    catch (error) { this.host.uncap(chat.sessionId); throw error; }
    chat.activeAt = this.now(); return 'sent';
  }
  /**
   * The person's message from the page while its chat is stopped, or from a phone: refused while the bot is paused; the
   * chat is started (resuming its conversation) and the message sent; or, every chat busy, it waits (`queued`) and goes
   * once one is free.
   */
  async say(botId: string, message: string, images: ChatImage[] = [], shown = false): Promise<{ queued?: true }> {
    const bot = this.host.bots().find((item) => item.id === botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    if (!message.trim() && !images.length) throw new HubError('EMPTY_MESSAGE', 'Write a message or attach an image.');
    const why = this.host.refusal(bot); if (why) throw new HubError('BOT_PAUSED', why);
    const chat = await this.open(bot);
    if (chat === 'full') {
      const entry = this.chats.get(bot.chatSessionId) ?? { botId: bot.id, sessionId: bot.chatSessionId, status: 'stopped' as const, runId: null, config: null, cwd: this.host.folderOf(bot), resumed: false, activeAt: this.now(), waiting: null, error: null, queue: [] };
      if (entry.queue.length >= BOT_CHAT_QUEUE) throw new HubError('BOT_CHAT_QUEUE', `${bot.name} already has ${BOT_CHAT_QUEUE} messages waiting for a free chat. Wait for one of the other bots to finish.`);
      entry.queue.push({ text: message, images, shown }); this.chats.set(entry.sessionId, entry); this.push(); return { queued: true };
    }
    const state = this.host.state(chat.sessionId); if (!state) throw new HubError('BOT_CHAT_STOPPED', `${bot.name}’s chat stopped before it got the message. Send it again.`);
    this.host.send({ sessionId: chat.sessionId, runId: state.runId }, message, images, shown); chat.activeAt = this.now(); return {};
  }
  /** The person's messages that waited for a free chat, oldest first, once there is room; one each time, as a reply ends or a chat stops. */
  private async drain() {
    if (this.draining) return; this.draining = true;
    try {
      for (const chat of [...this.chats.values()].filter((item) => item.queue.length)) {
        const bot = this.host.bots().find((item) => item.id === chat.botId);
        const refused = !bot ? 'This bot is no longer here.' : this.host.refusal(bot);
        if (refused || !bot) { chat.queue = []; chat.error = `Not sent: ${refused}`; this.push(); continue; }
        let opened: Chat | 'full'; try { opened = await this.open(bot); } catch (error) { chat.queue = []; chat.error = `Not sent: ${word(error, 'its chat could not start.')}`; this.push(); continue; }
        if (opened === 'full') break;
        const state = this.host.state(opened.sessionId); if (!state || (state.turnOpen && bot.engine.engine === 'custom')) continue;
        const next = opened.queue.shift()!; try { this.host.send({ sessionId: opened.sessionId, runId: state.runId }, next.text, next.images, next.shown); opened.activeAt = this.now(); } catch (error) { opened.error = `Not sent: ${word(error, 'the message could not be delivered.')}`; }
        this.push();
      }
    } finally { this.draining = false; }
  }
  /** The window says whether the person is writing in a bot's chat (the hold). */
  setWriting(sessionId: string, writing: boolean, typed = false) {
    if (!writing) { this.writingAt.delete(sessionId); this.typedAt.delete(sessionId); return; }
    this.writingAt.set(sessionId, this.now()); if (typed) this.typedAt.set(sessionId, this.now());
  }
  /** /clear: its chat stops, and its next message starts a new conversation. Refused while it replies. */
  async newConversation(botId: string) {
    const bot = this.host.bots().find((item) => item.id === botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    const state = this.host.state(bot.chatSessionId); if (state?.turnOpen) throw new HubError('CHAT_BUSY', `${bot.name} is still answering. Stop its reply first, then start a new conversation.`);
    await this.close(bot.chatSessionId);
    if (this.saved.chats[bot.id]) { delete this.saved.chats[bot.id]; this.keep(); }
    const chat = this.chats.get(bot.chatSessionId); if (chat) { chat.resumed = false; chat.error = null; } this.push();
  }

  // ---- The clock, a quit and the next start ----
  /** Stops chats idle for idleMs (not one replying, waiting for an approval, written in or with messages waiting), lets go of removed bots' conversations, and sends what waits. */
  tick() {
    const now = this.now();
    for (const chat of this.chats.values()) if (chat.runId && this.spare(chat) && now - chat.activeAt >= this.idleMs) void this.host.stop(chat.sessionId, chat.runId).catch(() => {});
    let bots: Bot[] | null = null; try { bots = this.host.bots(); } catch { /* Kept as they are. */ }
    if (bots) {
      this.adoptTiles(bots);
      const gone = Object.keys(this.saved.chats).filter((id) => !bots!.some((bot) => bot.id === id) && !this.host.removed?.(id));
      if (gone.length) { for (const id of gone) delete this.saved.chats[id]; this.keep(); }
      for (const [sessionId, chat] of this.chats) if (chat.status === 'stopped' && !bots.some((bot) => bot.id === chat.botId) && !this.host.removed?.(chat.botId)) this.chats.delete(sessionId);
    }
    void this.drain();
  }
  /**
   * Trace is quitting (main.ts, before-quit): the chats it cut off mid-reply (PtyManager.interrupted) are noted, so the
   * next Trace starts them again and asks them to go on, as it does for channels; with Preferences → start channels again
   * off, none is (and they held the update back: PtyManager.blocksUpdate).
   */
  quitting(interrupted: readonly string[]) {
    const mine = this.host.continueOn?.() === false ? [] : interrupted.filter((id) => this.chats.has(id)).slice(0, 50);
    if (!mine.length && !this.saved.quit) return; this.saved = { ...this.saved, ...(mine.length ? { quit: { interrupted: mine } } : {}) }; if (!mine.length) delete this.saved.quit; this.keep();
  }
  /**
   * As Trace starts: the bots' chats the background runner kept running while it was closed are taken up (they run, unseen
   * otherwise), and those a quit cut off mid-reply are started again and asked to go on. A chat that is a channel in the
   * workspace is the window's to take up. Returns how many of each.
   */
  async takeUp(): Promise<{ kept: number; resumed: number }> {
    const quit = this.saved.quit?.interrupted ?? []; if (this.saved.quit) { delete this.saved.quit; this.keep(); }
    const kept = await this.host.kept?.().catch(() => [] as string[]) ?? []; let bots: Bot[]; try { bots = this.host.bots(); } catch { return { kept: 0, resumed: 0 }; }
    let taken = 0; let resumed = 0; this.adoptTiles(bots);
    for (const bot of bots) {
      if (bot.engine.engine === 'gemini' || this.host.inWorkspace(bot.chatSessionId)) continue;
      if (kept.includes(bot.chatSessionId)) {
        // It never stopped: taken up as it is, paused or not (a pause stops its work, not the chat), past any allowance.
        try { await this.begin(bot); taken++; } catch { /* Said on its chat (error). */ }
        continue;
      }
      if (!quit.includes(bot.chatSessionId) || this.host.refusal(bot)) continue;
      try { if (await this.say(bot.id, CONTINUE_REQUEST).then((result) => !result.queued)) resumed++; } catch { /* Said on its chat (error). */ }
    }
    return { kept: taken, resumed };
  }

  async execute(input: unknown): Promise<BotChatView[] | { queued?: true } | boolean | null> {
    const request = botChatRequestSchema.parse(input);
    if (request.action === 'bot-chat-list') return this.list();
    // The window's own message: it shows it at once, so it is not told it again.
    if (request.action === 'bot-chat-say') return this.say(request.botId, request.text, request.images as ChatImage[], true);
    if (request.action === 'bot-chat-writing') { this.setWriting(request.sessionId, request.writing, request.typed === true); return null; }
    if (request.action === 'bot-chat-resync') return this.chats.has(request.sessionId) ? Boolean(await this.host.replay?.(request.sessionId)) : false;
    await this.newConversation(request.botId); return null;
  }
}
