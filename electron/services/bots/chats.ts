import { z } from 'zod';
import { botMemoryKey, LEVEL_ORDER, type Bot, type BotChatRequest, type BotLevel } from '../../../shared/bots';
import { BOT_CHAT_IDLE_MS, BOT_CHAT_LIMIT, BOT_CHAT_QUEUE, BOT_CHAT_SILENT_MS, BOT_CHAT_WRITING_MS, botChatBase, botChatConfig, CONTINUE_REQUEST, exitReason, type BotChatView } from '../../../shared/bot-chat';
import { sameFolder } from '../../../shared/channel-name';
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
 * BOT_CHAT_IDLE_MS. At most BOT_CHAT_LIMIT run at once, beside the channels: another stops the one idle longest (never one
 * mid-reply, waiting for an approval, or being written in), and when all are busy the work waits and says so. A bot whose
 * chat is a channel in the workspace keeps it there: the window runs that one, as before.
 */
export interface BotChatsHost {
  /** Shared capacity with fresh objective workers and their reviewer. */
  reserved?(): number;
  bots(): Bot[];
  /** Why a message may not reach this bot's chat now (it, its team or every bot is paused; BotService.chatRefusal), or null. */
  refusal(bot: Bot): string | null;
  /** Milliseconds the computer slept since a time (SleepWatch): a reply is not silent while it sleeps. */
  slept?(since: number): number;
  /** A bot removed with Undo still to come: its conversation is kept for it. */
  removed?(botId: string): boolean;
  folderOf(bot: Bot): string;
  /** The project folder of its team (BotTeams.teamFolder: the main checkout for a bot in a copy); null for a bot in no project. */
  teamFolder(bot: Bot): string | null;
  profileOf(bot: Bot): string | null;
  /** Whether its running chat was set up otherwise than it would be now (BotService.launchStamp): it leads its team since, or no longer. */
  restamped?(bot: Bot): boolean;
  /** Whether a session is a channel of the saved workspace (a bot chat open as a tile is the window's). */
  inWorkspace(sessionId: string): boolean;
  /**
   * The conversations of the chat channels saved in the workspace (their `resumeId`, and a Claude chat's account), so a bot
   * whose chat is still a channel there goes on with the same conversation on the Bots page once that channel is closed.
   */
  tiles?(): { sessionId: string; engine: string; conversation: string; profile: string | null; /** The folder the channel runs in. */ cwd?: string | null }[];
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
  /** `restarted`: a chat the runner kept that could not be taken up, so it was stopped and started again. */
  state(sessionId: string): { runId: string; turnOpen: boolean; awaiting: boolean; restarted?: true } | null;
  /** A routine's turn at no more than its level (PtyManager.capTurn), and the cap lifted when its message did not go. */
  cap(sessionId: string, level: BotLevel, marker: string, strict?: boolean, alone?: readonly string[]): void; uncap(sessionId: string): void;
  /** The window that loaded again gets a running chat's conversation (PtyManager.replayChat). */
  replay?(sessionId: string): Promise<boolean>;
  /** A line from Trace in a running chat's thread (a conversation that could not be continued, a reply stopped for silence). */
  notice?(sessionId: string, text: string): void;
  /** Stops the reply under way in a chat, as its Stop does, said as Trace's ("Stopped."): a turn with no sign of work for too long. */
  interrupt?(sessionId: string): void;
  /** A running chat's level, set as its permissions control would (a bot's level lowered in its settings applies at once). */
  setLevel?(reference: { sessionId: string; runId: string }, level: BotLevel): void;
  /**
   * A chat's run ended (it crashed, or was stopped whole) and is not being started again on a new conversation: a routine's
   * or a Team room request's turn that was under way there will get no reply's end, so its run is ended now (BotService.chatLost).
   * `why`: the CLI's last line and exit code, or null when it was stopped.
   */
  lost?(sessionId: string, why: string | null): void;
  /** bot-chats.json could not be read (said once, and kept in the health record): conversations are not kept across restarts until it is put right. */
  unreadable?(): void;
  /** The chats changed: the window and the phone are told. */
  changed(list: BotChatView[]): void;
  /** The chats the background runner kept running while Trace was closed (session ids). */
  kept?(): Promise<string[]>;
  /** Preferences → start channels again (on unless off): a chat cut off mid-reply by a quit is started again and asked to go on. */
  continueOn?(): boolean;
  /**
   * A chat the runner kept through a quit that was cut off then in a routine's, a hand-off's or a Team room request's turn,
   * and whose reply had ended when Trace took it up: what Trace quit during is not run a second time (BotService.keptEnded).
   */
  keptEnded?(sessionId: string): void;
}
/** `discord`: a turn from Discord (BotService.discordTurn), which is no run BotService records: a quit's recovery of it is this one's. */
interface Turn { level: BotLevel; marker: string; strict?: boolean; alone?: readonly string[]; discord?: true }
/** What a message the person let an agent send as them (Send as me) has to pass as it goes out: `check` throws why it may not any more, `dropped` is told why it was let go of while it waited. */
export interface Bound { check(): void; dropped(why: string): void }
interface Queued { text: string; images: ChatImage[]; /** The window that sent it shows it already. */ shown: boolean; /** A routine's (or a hand-off's, or Discord's) message: its turn's cap. */ turn?: Turn;
  /** The folder it was for: never sent to a run in another (its bot moved to another project meanwhile). */ cwd?: string; bound?: Bound }
type RunConfig = { engine: string; model?: string; effort?: string; reasoningEffort?: string | null; permissions?: BotLevel; agentId?: string };
interface Chat {
  botId: string; sessionId: string; status: BotChatView['status']; runId: string | null; config: ChannelConfig | null; cwd: string; resumed: boolean;
  /** When it last did anything (started, a message, any sign of its reply, an answer): the idle stop and the silent turn's limit count from here. */ activeAt: number;
  waiting: BotChatView['waiting']; error: string | null; /** Why messages that waited were not sent, while its thread could not say so: said there once it runs (its page draws `error` only while it is stopped). */ unsent: string[]; queue: Queued[];
  /** The approvals and questions still open in this run, by request, each with what Needs you says of it. */ asked: Map<string, BotChatView['waiting']>;
  /** This run named its conversation (`ready`); until then, what was sent to a run that resumed one, sent again should it not resume after all. */ readied: boolean; first: Queued[];
  /** This start is the new conversation tried once after the kept one could not be continued; that fresh start, under way. */ retried: boolean; again: Promise<Chat> | null; /** The run that failed ended while its start was still under way: that start makes the new one once it has settled. */ renew: boolean;
  /** Whose turn is under way: a routine's is given the bot's minutes a run of silence, the person's the silent limit. When Trace stopped it for silence. */ turn: 'routine' | 'person' | null; silencedAt: number | null;
  /** Its bot's level, agent, model or folder changed while it replied: it stops once the reply ends, to start on the new ones. The lower level set on it meanwhile. */ stale: boolean; lowered: BotLevel | null;
  /** A capped turn (a routine's, a hand-off's, a Team room request's, Discord's) sent since its reply last ended: a quit that cuts the reply off cuts that turn off, never the person's. */ capped: Turn | null;
}
// Unknown fields are dropped, not refused: a field a later Trace adds must not make this one treat the file as unreadable.
const conversationSchema = z.object({ conversation: z.string().min(1).max(200), engine: z.enum(['claude', 'codex', 'custom']), profile: z.uuid().nullable().optional(),
  /** The folder the conversation was made in: an agent resumes one only from there (Claude Code keeps conversations by folder). */ cwd: z.string().min(1).max(4096).optional() });
/**
 * Whose turn a quit cut off (`by`): the person's, a run BotService records (a routine's, a hand-off's, a Team room request's)
 * or a turn from Discord, with that turn's cap. `by` is read as text, so a kind a later Trace adds is no reason to refuse the file.
 */
const quitTurn = z.object({ sessionId: z.string().max(80), by: z.string().max(20), level: z.enum(['ask', 'edits', 'full']).optional(), marker: z.string().max(500).optional() });
type QuitTurn = z.infer<typeof quitTurn>;
/**
 * `bot-chats.json`: per computer, never synced or backed up. Each bot's conversation to resume, and the chats a quit cut off
 * mid-reply: `interrupted` the person's own turns only (all an earlier Trace reads), `turns` whose each was. A note with no
 * `turns` (an earlier Trace wrote it) does not say whose, so none of it is asked to go on; one that cannot be read is taken so too.
 */
const fileSchema = z.object({ chats: z.record(z.uuid(), conversationSchema), quit: z.object({ interrupted: z.array(z.string().max(80)).max(50), turns: z.array(quitTurn).max(50).optional().catch(undefined) }).optional() });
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
  // The window closed channels: a bot's chat among them is the host's from now, before the workspace is saved without it.
  z.object({ action: z.literal('bot-chat-untiled'), sessionIds: z.array(z.string().min(1).max(100)).max(64) }).strict(),
]);
/** Refusals of a start that pass by themselves (an update, a backup, a delivery, a sign-in, a stop under way): a routine waits them out, and is not recorded failed. */
const PASSING = new Set(['HOST_CLOSING', 'UPDATE_RUNNING', 'BACKUP_BUSY', 'DELIVERY_BUSY', 'WORKTREE_BUSY', 'PROFILE_BUSY', 'BOT_CHAT_STOPPING']);
/** How long a message waits for a chat that is being stopped from elsewhere before it is held, or said to be tried again. */
const STOP_WAIT_MS = 15_000;
export { exitReason };
const isUuid = (value: string) => z.uuid().safeParse(value).success;
const word = (error: unknown, fallback: string) => error instanceof HubError ? error.message : fallback;
/** Work for a folder its bot has left (it moved to another project meanwhile) is never delivered there (docs/bots.md, sections 22.2 and 22.3). */
const moved = (name: string) => new HubError('BOT_MOVED', `${name} moved to another folder after this was asked, so Trace did not send it there. Ask again if it still needs doing.`);
/** A cut-off turn that was the person's own (`quit.turns` `by`): the only one asked to go on as theirs; a run's or Discord's has its own recovery. */
const PERSON = 'person';
/** The most a turn from Discord may run at, whatever the bot's own level (BotService.discordTurn; docs/bots.md, section 19.1). */
const DISCORD_CEILING: BotLevel = 'edits';

export class BotChats {
  private chats = new Map<string, Chat>(); private starts = new Map<string, Promise<Chat>>(); private writingAt = new Map<string, number>(); private typedAt = new Map<string, number>();
  /** Stops under way (the idle stop, room made for another, /clear, changed settings), and who waits for a chat's run to end. */
  private stops = new Map<string, Promise<void>>(); private exits = new Map<string, (() => void)[]>();
  /** Channels the window closed that the saved workspace may still list (it is saved a moment later). */
  private untiled = new Set<string>();
  /** Chats the runner kept that could not be taken up yet (an update, a backup, a busy account): tried again at each tick. */
  private untaken = new Set<string>();
  /** Kept chats a quit cut off in a capped turn, settled once each is taken up (settleKept). */
  private cuts = new Map<string, QuitTurn>();
  private saved: Saved; private unreadable = false; private timer: ReturnType<typeof setInterval> | null = null; private draining = false;
  readonly limit: number; readonly idleMs: number; readonly silentMs: number; readonly stopWaitMs: number;
  constructor(private root: string, private host: BotChatsHost, options: { limit?: number; idleMs?: number; silentMs?: number; stopWaitMs?: number; now?: () => number } = {}) {
    this.limit = options.limit ?? BOT_CHAT_LIMIT; this.idleMs = options.idleMs ?? BOT_CHAT_IDLE_MS; this.silentMs = options.silentMs ?? BOT_CHAT_SILENT_MS; this.stopWaitMs = options.stopWaitMs ?? STOP_WAIT_MS; this.now = options.now ?? Date.now;
    try { this.saved = load(root, BOT_CHATS_FILE, fileSchema, { chats: {} }); } catch { this.saved = { chats: {} }; this.unreadable = true; try { host.unreadable?.(); } catch { /* Said in the health record only, or not at all. */ } }
    // Known from the start, so a routine's message waits for its chat to be settled (deliver) even before takeUp runs.
    for (const cut of this.saved.quit?.turns ?? []) if (cut.by !== PERSON) this.cuts.set(cut.sessionId, cut);
  }
  private blank(bot: Bot, cwd: string): Chat { return { botId: bot.id, sessionId: bot.chatSessionId, status: 'stopped', runId: null, config: null, cwd, resumed: false, activeAt: this.now(), waiting: null, error: null, unsent: [], queue: [], asked: new Map(), readied: false, first: [], retried: false, again: null, renew: false, turn: null, silencedAt: null, stale: false, lowered: null, capped: null }; }
  /** Whether a bot's chat is a channel of the workspace: saved there, and not one the window has since closed. */
  tiled(sessionId: string): boolean { return !this.untiled.has(sessionId) && this.host.inWorkspace(sessionId); }
  private now: () => number;
  /** The idle stop and the queue, every 15 seconds (`unref`: it never holds Trace open). */
  start() { if (!this.timer) { this.timer = setInterval(() => this.tick(), 15_000); this.timer.unref?.(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private keep() { if (this.unreadable) return; try { save(this.root, BOT_CHATS_FILE, this.saved); } catch { /* Kept in memory: the next start starts afresh. */ } }

  // ---- What the window and the phone see ----
  pendingAt(session: string, run: string, at: string) {
    const chat = this.chats.get(session);
    if (!chat || chat.runId !== run) return;
    return [...chat.asked].find(([, permission]) => permission?.at === at)?.[0];
  }
  list(): BotChatView[] {
    let bots: Bot[] = []; try { bots = this.host.bots(); } catch { /* Shown without names. */ }
    return [...this.chats.values()].map((chat) => { const bot = bots.find((item) => item.id === chat.botId); const state = chat.status === 'running' ? this.host.state(chat.sessionId) : null;
      return { botId: chat.botId, name: bot?.name ?? '', sessionId: chat.sessionId, team: bot ? teamKey(this.host.teamFolder(bot)) : '', status: chat.status, runId: chat.runId, config: chat.status === 'stopped' ? null : chat.config, cwd: chat.cwd, resumed: chat.resumed,
        busy: Boolean(state?.turnOpen), waiting: chat.waiting, queued: chat.queue.length, error: chat.error, saved: Boolean(this.saved.chats[chat.botId]) }; });
  }
  /** How many messages wait for a bot's chat to be free (`say`), for its team's list. */
  queuedFor(sessionId: string): number { return this.chats.get(sessionId)?.queue.length ?? 0; }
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
    else if (event.type === 'exit') {
      // A run that resumed a conversation and failed before it named it (a transcript that is damaged, or made in another folder): a new conversation, once.
      const again = event.exitCode !== 0 && Boolean(event.diagnostic) && chat.resumed && !chat.readied && !chat.retried;
      // A routine's (or a room request's) turn was under way: one whose reply ended a moment ago has said so already (`done`).
      const open = chat.turn === 'routine';
      Object.assign(chat, { status: 'stopped', runId: null, waiting: null, turn: null, capped: null, silencedAt: null, stale: false, error: event.diagnostic ? exitReason(event.diagnostic) : null }); chat.asked.clear();
      for (const told of this.exits.get(chat.sessionId) ?? []) told(); this.exits.delete(chat.sessionId);
      // While its start is still under way (begin), that start makes the new one once the host's start has settled; else it is made now.
      const lost = () => { try { this.host.lost?.(chat.sessionId, chat.error); } catch { /* Its run ends at its minutes a run. */ } };
      // No reply's end will come from a run that is gone: what was sent there is ended now, unless a new conversation takes it up (afresh sends it again).
      if (!again) { this.told(chat.first.splice(0), 'its chat stopped before it took the message.'); if (open) lost(); } else if (this.starts.has(chat.sessionId)) chat.renew = true; else { chat.again = this.afresh(chat); void chat.again.catch(lost); }
    }
    else if (event.type === 'attention') chat.waiting = { message: event.message, at: event.at, ...(event.kind ? { kind: event.kind } : {}) };
    // One answered while another is still open: the chat still waits for the person (settled by its `permission-done`, in chatEvent).
    else if (event.type === 'answered') { if (!this.host.state(chat.sessionId)?.awaiting) { chat.waiting = null; chat.asked.clear(); } chat.activeAt = this.now(); }
    else return true;
    this.push(); if (event.type === 'exit') void this.drain(); return true;
  }
  chatEvent(envelope: ChatEnvelope) {
    if (envelope.event.type === 'ready') this.remember(envelope.sessionId, envelope.event.conversationId);
    const chat = this.chats.get(envelope.sessionId); if (!chat || chat.runId !== envelope.runId) return;
    const event = envelope.event; const type = event.type;
    // It took the conversation (or made one): what was sent before it said so has arrived.
    if (type === 'ready') { chat.readied = true; chat.first = []; return; }
    // Any sign of its reply (text, a tool's result, a subagent's step) is work: a silent turn's limit counts from the last one.
    if (type !== 'commands' && type !== 'suggestion' && type !== 'context-window' && type !== 'notice' && type !== 'history') chat.activeAt = this.now();
    if (type !== 'user' && type !== 'done' && type !== 'settled' && type !== 'permission' && type !== 'permission-done') return;
    // Each open request keeps what Needs you says of it (its `attention` came just before): one answered leaves the others waiting.
    if (type === 'permission') chat.asked.set(event.requestId, chat.waiting);
    else if (type === 'permission-done') { chat.asked.delete(event.requestId); chat.waiting = [...chat.asked.values()].at(-1) ?? (this.host.state(chat.sessionId)?.awaiting ? chat.waiting : null); }
    else if (type === 'done' || type === 'settled') {
      // A reply that ended (stopped, say) with its approval still open leaves nothing to answer, unless the agent says it still waits.
      const open = new Set(type === 'done' ? event.open ?? [] : []); for (const id of [...chat.asked.keys()]) if (!open.has(id)) chat.asked.delete(id);
      if (!this.host.state(chat.sessionId)?.awaiting) { chat.waiting = null; chat.asked.clear(); } else if (chat.asked.size) chat.waiting = [...chat.asked.values()].at(-1) ?? chat.waiting;
      chat.turn = null; chat.capped = null; chat.silencedAt = null;
    }
    this.push();
    if (type === 'done' || type === 'settled') { if (chat.stale) this.refresh(); void this.drain(); }
  }
  /** A bot's chat named its conversation (`ready`): kept for the bot, a tile's too, so its next start resumes it wherever it runs. */
  private remember(sessionId: string, conversation: string) {
    let bot: Bot | undefined; try { bot = this.host.bots().find((item) => item.chatSessionId === sessionId); } catch { return; } if (!bot || bot.engine.engine === 'gemini') return;
    if (bot.engine.engine === 'custom' ? !validResumeId(conversation) : !isUuid(conversation)) return;
    // The folder it runs in now: its run's when the host runs it, else the bot's (a channel's chat runs there too).
    const running = this.chats.get(sessionId); let cwd: string | null = running && running.status !== 'stopped' ? running.cwd : null; if (!cwd) try { cwd = this.host.folderOf(bot); } catch { cwd = null; }
    if (this.keepConversation(bot, conversation, this.host.profileOf(bot), cwd)) { this.keep(); this.push(); }
  }
  /** Whether what is kept for the bot changed. `cwd`: the folder the conversation was made in, when known. */
  private keepConversation(bot: Bot, conversation: string, profile: string | null, cwd: string | null): boolean {
    const engine = bot.engine.engine; if (engine === 'gemini') return false; const was = this.saved.chats[bot.id];
    if (was?.conversation === conversation && was.engine === engine && (was.profile ?? null) === profile && (!cwd || (was.cwd !== undefined && sameFolder(was.cwd, cwd)))) return false;
    // The same conversation named again without its folder keeps the folder known for it.
    const folder = cwd ?? (was?.conversation === conversation ? was.cwd : undefined);
    this.saved.chats[bot.id] = { conversation, engine, ...(profile ? { profile } : {}), ...(folder ? { cwd: folder } : {}) }; return true;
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
      const profile = this.host.profileOf(bot); if ((tile.profile ?? null) !== profile) continue;
      if (this.keepConversation(bot, tile.conversation, profile, tile.cwd ?? null)) changed = true;
    }
    if (changed) { this.keep(); this.push(); }
  }

  // ---- Starting and stopping ----
  private running() { return (this.host.reserved?.() ?? 0) + [...this.chats.values()].filter((chat) => chat.status !== 'stopped').length; }
  private writing(sessionId: string) { return this.now() - (this.writingAt.get(sessionId) ?? -Infinity) < BOT_CHAT_WRITING_MS; }
  /** The person typed in it within the last minute (a draft only left in its box does not keep its chat running). */
  private typing(sessionId: string) { return this.now() - (this.typedAt.get(sessionId) ?? -Infinity) < BOT_CHAT_WRITING_MS; }
  /** The chat may be stopped to make room: it runs, has no reply under way, waits for nobody, nobody is typing in it, and no message of the person's waits for it. */
  private spare(chat: Chat) { if (chat.status !== 'running' || this.starts.has(chat.sessionId) || chat.queue.length || this.typing(chat.sessionId)) return false; const state = this.host.state(chat.sessionId); return Boolean(state && !state.turnOpen && !state.awaiting && !chat.waiting); }
  /** Room for one more, made by stopping the chat idle longest when all BOT_CHAT_LIMIT run; false when every one is busy. */
  private async room(): Promise<boolean> {
    if (this.running() < this.limit) return true;
    const idle = [...this.chats.values()].filter((chat) => this.spare(chat)).sort((a, b) => a.activeAt - b.activeAt)[0]; if (!idle?.runId) return false;
    await this.end(idle);
    return this.running() < this.limit;
  }
  /** Stops a chat's run, once: whoever needs the chat meanwhile waits for this (open), instead of starting it over a run still stopping. */
  private end(chat: Chat): Promise<void> {
    const going = this.stops.get(chat.sessionId); if (going) return going; if (!chat.runId) return Promise.resolve();
    const stop: Promise<void> = this.host.stop(chat.sessionId, chat.runId).catch(() => {}).finally(() => { if (this.stops.get(chat.sessionId) === stop) this.stops.delete(chat.sessionId); });
    this.stops.set(chat.sessionId, stop); return stop;
  }
  /**
   * A chat this still counts as running whose run no longer answers (a stop under way that was not started here: the
   * bot's account changed, the bot was removed): waited for until its exit, at most stopWaitMs. Whether it has ended.
   */
  private async ended(chat: Chat): Promise<boolean> {
    const stopped = () => (chat.status as BotChatView['status']) === 'stopped';
    if (chat.status !== 'running' || this.host.state(chat.sessionId)) return stopped();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => { const list = this.exits.get(chat.sessionId) ?? []; list.push(resolve); this.exits.set(chat.sessionId, list); timer = setTimeout(resolve, this.stopWaitMs); timer.unref?.(); });
    if (timer) clearTimeout(timer);
    return stopped();
  }
  private configFor(bot: Bot): ChannelConfig {
    const profile = this.host.profileOf(bot);
    const config = botChatConfig({ engine: bot.engine, permissions: bot.permissions, ...(bot.folder.kind === 'own' ? { memoryKey: botMemoryKey(bot.id) } : {}), ...(profile ? { profile } : {}) }, botChatBase(bot.engine));
    // Its conversation, when it is this agent's and account's, and the CLI still has it; otherwise a new one.
    const kept = this.saved.chats[bot.id]; const engine = bot.engine.engine;
    if (!kept || engine === 'gemini' || kept.engine !== engine || (kept.profile ?? null) !== profile) return config;
    // Made in another folder (the bot's folder was changed): an agent resumes a conversation only from where it was made, so a new one.
    if (kept.cwd !== undefined) { let cwd: string | null = null; try { cwd = this.host.folderOf(bot); } catch { /* Tried as it is. */ } if (cwd && !sameFolder(kept.cwd, cwd)) return config; }
    const resumable = engine === 'custom' ? validResumeId(kept.conversation) : this.host.hasConversation(engine, kept.conversation, profile);
    return resumable ? { ...config, resumeId: kept.conversation } as ChannelConfig : config;
  }
  /** The bot's chat, running: started (resuming its conversation) when it is not, or 'full' when all BOT_CHAT_LIMIT are busy. Throws why it may not run. */
  async open(bot: Bot): Promise<Chat | 'full'> {
    const id = bot.chatSessionId;
    const going = this.starts.get(id); if (going) return going;
    // Being stopped (its idle stop, room made for another, /clear, changed settings): waited for, so the next start does not
    // meet a run still stopping ("already starting or running") and its exit is not taken for the new run's.
    const stopping = this.stops.get(id); if (stopping) { await stopping; const begun = this.starts.get(id); if (begun) return begun; }
    const chat = this.chats.get(id); if (chat?.status === 'running' && this.host.state(id)) return chat;
    if (chat?.again) return chat.again;
    if (chat && chat.status === 'running' && !await this.ended(chat)) throw new HubError('BOT_CHAT_STOPPING', `${bot.name}’s chat is still stopping. Send this again in a moment.`);
    const meanwhile = this.starts.get(id); if (meanwhile) return meanwhile;
    const why = this.host.refusal(bot); if (why) throw new HubError('BOT_PAUSED', why);
    if (bot.engine.engine === 'gemini') throw new HubError('BOT_NO_CHAT', `${bot.name} is a Gemini CLI bot: it works through its routines, each as a task in a new channel, and Trace runs no chat for it.`);
    if (this.tiled(id)) throw new HubError('BOT_CHAT_CHANNEL', `${bot.name}’s chat is open as a channel in the workspace. Write to it there, or close that channel first.`);
    if (!await this.room()) return 'full';
    // Another start may have begun while room was made.
    const again = this.starts.get(id); if (again) return again;
    if (this.running() >= this.limit) return 'full';
    return this.launch(bot);
  }
  /** Starts the bot's chat as the one start there is for it (`starts`): everything that needs the chat meanwhile gets this start, never a second. */
  private launch(bot: Bot, retry = false): Promise<Chat> {
    const id = bot.chatSessionId;
    const begun: Promise<Chat> = this.begin(bot, retry).finally(() => { if (this.starts.get(id) === begun) this.starts.delete(id); });
    this.starts.set(id, begun); return begun;
  }
  private async begin(bot: Bot, retry = false): Promise<Chat> {
    const config = this.configFor(bot); const cwd = this.host.folderOf(bot);
    const chat: Chat = this.chats.get(bot.chatSessionId) ?? this.blank(bot, cwd);
    Object.assign(chat, { botId: bot.id, status: 'starting', runId: null, config, cwd, resumed: Boolean((config as { resumeId?: string }).resumeId), error: null, waiting: null, activeAt: this.now(), readied: false, retried: retry, renew: false, turn: null, capped: null, silencedAt: null, stale: false, lowered: null });
    chat.asked.clear(); if (!retry) chat.first = []; this.chats.set(chat.sessionId, chat); this.push();
    let runId: string;
    try { ({ runId } = await this.host.start(chat.sessionId, cwd, config)); }
    catch (error) { Object.assign(chat, { status: 'stopped', runId: null, error: word(error, `${bot.name}’s chat could not start.`) }); this.push(); throw error; }
    // Running only while the host still has that run: one that ended while it started (a resume that failed, /clear, a
    // stop for changed settings) already said so (`exit`), and must not be marked running after it.
    if (this.host.state(chat.sessionId)?.runId === runId) { Object.assign(chat, { status: 'running', runId }); chat.activeAt = this.now(); this.push(); this.sayUnsent(chat); return chat; }
    // Its kept conversation could not be continued: the new conversation started for it instead (afresh) is this start's answer.
    if (chat.renew && !retry) { chat.renew = false; chat.again = this.afresh(chat); return chat.again; }
    if (chat.runId === runId || chat.status === 'starting') Object.assign(chat, { status: 'stopped', runId: null }); this.push();
    throw new HubError('BOT_CHAT_STOPPED', chat.error ? `${bot.name}’s chat stopped as it started: ${chat.error}` : `${bot.name}’s chat stopped as it started. Send the message again.`);
  }
  /**
   * The kept conversation could not be continued (its run ended with an error before it named it): the kept id is let go
   * of and a new conversation started, once, saying so in the thread; what had been sent to the run that failed is sent again.
   */
  private async afresh(chat: Chat): Promise<Chat> {
    let lost: Queued[] = [];
    try {
      const why = chat.error; lost = chat.first.splice(0);
      const bot = this.host.bots().find((item) => item.id === chat.botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
      if (this.saved.chats[bot.id]) { delete this.saved.chats[bot.id]; this.keep(); }
      // A start still waiting on the run that failed (begin) takes this one as its answer; otherwise this is the start there is.
      const fresh = this.starts.has(chat.sessionId) ? await this.begin(bot, true) : await this.launch(bot, true);
      try { this.host.notice?.(chat.sessionId, `${bot.name}’s earlier conversation could not be continued, so this is a new one.${why ? ` (${why})` : ''}`); } catch { /* Said by its error only. */ }
      while (lost.length) {
        const state = this.host.state(chat.sessionId); if (!state) break; const item = lost.shift()!;
        // The new run is in another folder (its bot moved meanwhile): not sent there, and a run's turn ends now.
        if (item.cwd !== undefined && !sameFolder(item.cwd, fresh.cwd)) { this.letGo(fresh, [item], moved(bot.name).message); if (item.turn) { try { this.host.lost?.(chat.sessionId, null); } catch { /* Its run ends at its minutes a run. */ } } continue; }
        try { this.fits(fresh, item.bound); } catch (error) { this.letGo(fresh, [item], word(error, 'its bot changed meanwhile.')); continue; }
        if (item.turn) fresh.capped = item.turn;
        if (item.turn) this.host.cap(chat.sessionId, item.turn.level, item.turn.marker, item.turn.strict, item.turn.alone);
        try { this.host.send({ sessionId: chat.sessionId, runId: state.runId }, item.text, item.images, item.shown); fresh.turn = item.turn ? 'routine' : 'person'; fresh.activeAt = this.now(); this.track(fresh, item); }
        catch (error) { if (item.turn) this.host.uncap(chat.sessionId); this.letGo(fresh, [item], word(error, 'the message could not be delivered.')); }
      }
      this.push(); return fresh;
    } finally { chat.again = null; this.told(lost, 'its chat could not start again.'); }
  }
  /** A message into the chat's run. */
  private post(chat: Chat, runId: string, message: Queued) {
    this.host.send({ sessionId: chat.sessionId, runId }, message.text, message.images, message.shown);
    chat.activeAt = this.now(); chat.turn = message.turn ? 'routine' : 'person'; chat.silencedAt = null; if (message.turn) chat.capped = message.turn;
    this.track(chat, message);
  }
  /**
   * What was sent to a run that has not named its conversation yet is kept: to send again should the one it resumed not
   * resume after all, and, for a Send as me, to say so when that run ends without having taken it.
   */
  private track(chat: Chat, message: Queued) { if ((chat.resumed || message.bound) && !chat.readied && (message.bound || chat.first.length < BOT_CHAT_QUEUE)) chat.first.push({ ...message, cwd: chat.cwd }); }
  /** Stops a bot's chat (its conversation stays, to resume): a start under way is waited for first, so it is that run that stops. */
  async close(sessionId: string) {
    await this.starts.get(sessionId)?.catch(() => {});
    const chat = this.chats.get(sessionId); if (chat?.again) await chat.again.catch(() => {});
    if (chat?.runId && chat.status === 'running') await this.end(chat); else await this.stops.get(sessionId);
  }

  // ---- Messages ----
  /**
   * A routine's (or a hand-off's, or a turn from Discord's) message, delivered by the host with no window needed
   * (docs/bots.md, sections 4 and 22): 'held' while the person writes there, it replies or waits on an approval, or it is
   * starting; 'full' while all BOT_CHAT_LIMIT chats are busy; otherwise the chat is started if it must be, its turn capped
   * at the routine's level, and the message sent.
   */
  async deliver(request: BotChatRequest, turn: Turn): Promise<'sent' | 'held' | 'full'> {
    const bot = this.host.bots().find((item) => item.id === request.botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    // Asked of it in the folder it had then (`directory`): it moved to another project since, so it is not sent there.
    if (this.movedFrom(bot.id, request.directory)) throw moved(bot.name);
    // A quit cut it off in a capped turn and it is not settled yet (takeUp): held, so that turn is never taken for this one.
    if (this.cuts.has(bot.chatSessionId) || this.starts.has(bot.chatSessionId) || this.writing(bot.chatSessionId)) return 'held';
    const state = this.host.state(bot.chatSessionId); const known = this.chats.get(bot.chatSessionId);
    if (state && known?.status === 'running' && (state.turnOpen || state.awaiting || known.waiting)) return 'held';
    // Being stopped, or its settings changed and it is about to be: held, to go to its next run.
    if (this.stops.has(bot.chatSessionId) || known?.stale) return 'held';
    let chat: Chat | 'full';
    // What passes by itself (an update, a backup, a Git delivery, a sign-in, a stop still under way) holds the routine; it is not a failed run.
    try { chat = await this.open(bot); } catch (error) { if (error instanceof HubError && PASSING.has(error.code)) return 'held'; throw error; }
    if (chat === 'full') return 'full';
    // Moved while its chat started: not sent there. A run still in the folder it had (it stops to start in the new one): held for the next.
    if (this.movedFrom(bot.id, request.directory)) throw moved(bot.name);
    if (!sameFolder(chat.cwd, request.directory)) return 'held';
    // Written in, or taken by another message, while it started: held, to go at the next try.
    const now = this.host.state(chat.sessionId); if (!now || now.turnOpen || now.awaiting || this.writing(chat.sessionId)) return 'held';
    this.host.cap(chat.sessionId, turn.level, turn.marker, turn.strict, turn.alone);
    try { this.post(chat, now.runId, { text: request.message, images: request.images ?? [], shown: false, turn }); }
    // Codex is in a turn it began by itself, which a message from Discord may not join (PtyManager.capSend): held, as while it replies.
    catch (error) { this.host.uncap(chat.sessionId); if (error instanceof HubError && error.code === 'STRICT_BUSY') return 'held'; throw error; }
    return 'sent';
  }
  /**
   * The person's message from the page while its chat is stopped, or from a phone: refused while the bot is paused; the
   * chat is started (resuming its conversation) and the message sent; or, every chat busy, it waits (`queued`) and goes
   * once one is free.
   */
  async say(botId: string, message: string, images: ChatImage[] = [], shown = false, bound?: Bound): Promise<{ queued?: true }> {
    const bot = this.host.bots().find((item) => item.id === botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    if (!message.trim() && !images.length) throw new HubError('EMPTY_MESSAGE', 'Write a message or attach an image.');
    const why = this.host.refusal(bot); if (why) throw new HubError('BOT_PAUSED', why);
    // The folder the bot works in as the person writes: what they wrote is for it there (and waits bound to it).
    const cwd = this.host.folderOf(bot);
    const chat = await this.open(bot);
    if (chat === 'full') {
      const entry = this.chats.get(bot.chatSessionId) ?? this.blank(bot, cwd);
      if (entry.queue.length >= BOT_CHAT_QUEUE) throw new HubError('BOT_CHAT_QUEUE', `${bot.name} already has ${BOT_CHAT_QUEUE} messages waiting for a free chat. Wait for one of the other bots to finish.`);
      entry.queue.push({ text: message, images, shown, cwd, ...(bound ? { bound } : {}) }); this.chats.set(entry.sessionId, entry); this.push(); return { queued: true };
    }
    // It moved to another folder while its chat started, or its chat still runs in the folder it had (it stops at its reply's end): not sent to a run elsewhere.
    if (this.movedFrom(bot.id, cwd)) throw new HubError('BOT_MOVED', `${bot.name} moved to another folder while its chat started, so your message was not sent. Send it again if it still applies.`);
    if (!sameFolder(chat.cwd, cwd)) throw new HubError('BOT_MOVED', `${bot.name}’s chat is still finishing a reply in the folder it had before it moved, so your message was not sent. Send it again once that reply ends.`);
    // A kept chat a quit cut off in a capped turn is settled before the person's message goes in, so that settling never stops their turn.
    this.settleKept(bot);
    const state = this.host.state(chat.sessionId); if (!state) throw new HubError('BOT_CHAT_STOPPED', `${bot.name}’s chat stopped before it got the message. Send it again.`);
    // Its chat may have taken a while to start.
    this.fits(chat, bound); this.post(chat, state.runId, { text: message, images, shown, ...(bound ? { bound } : {}) }); return {};
  }
  /** The person's messages that waited for a free chat, oldest first, once there is room; one each time, as a reply ends or a chat stops. */
  private async drain() {
    if (this.draining) return; this.draining = true;
    try {
      for (const chat of [...this.chats.values()].filter((item) => item.queue.length)) {
        // Let go of while another bot's chat started.
        if (!chat.queue.length) continue;
        const bot = this.host.bots().find((item) => item.id === chat.botId);
        const refused = !bot ? 'This bot is no longer here.' : this.host.refusal(bot);
        if (refused || !bot) { this.letGo(chat, chat.queue, refused!); this.push(); continue; }
        // Before its chat is started, and again once it has (it may have moved meanwhile): nothing waits on into another folder.
        this.dropMoved(chat, bot, [this.folderNow(bot.id)]); this.dropChanged(chat); if (!chat.queue.length) continue;
        let opened: Chat | 'full'; try { opened = await this.open(bot); } catch (error) { this.letGo(chat, chat.queue, word(error, 'its chat could not start.')); this.push(); continue; }
        if (opened === 'full') break;
        this.dropMoved(opened, bot, [opened.cwd, this.folderNow(bot.id)]); this.dropChanged(opened); if (!opened.queue.length) continue;
        this.settleKept(bot);
        const state = this.host.state(opened.sessionId); if (!state || (state.turnOpen && bot.engine.engine === 'custom')) continue;
        // A Send as me waits on for the run its card spoke of: this one, mid-reply, is still on what its bot had before.
        if (opened.queue[0].bound && this.outdated(opened, this.host.bots().find((item) => item.id === bot.id) ?? bot)) { this.refresh(); continue; }
        const next = opened.queue.shift()!; try { this.post(opened, state.runId, next); } catch (error) { this.letGo(opened, [next], word(error, 'the message could not be delivered.')); }
        this.push();
      }
    } finally { this.draining = false; }
  }
  /** Throws why a Send as me may not go into this run: its bot, or the run itself (still on its bot's earlier agent or level), is not what the card said. */
  private fits(chat: Chat, bound: Bound | undefined) {
    if (!bound) return; bound.check(); const bot = this.host.bots().find((item) => item.id === chat.botId);
    if (bot && this.outdated(chat, bot)) throw new HubError('BOT_CHAT_OUTDATED', `${bot.name}’s chat still runs on the settings it had before they changed, so nothing was sent. Send it again once it has restarted.`);
  }
  /** Messages that waited and are not sent: the chat says why, and so does whoever a Send as me came from. */
  private letGo(chat: Chat, items: Queued[], why: string) {
    chat.queue = chat.queue.filter((item) => !items.includes(item)); chat.error = `Not sent: ${why}`; if (!chat.unsent.includes(chat.error)) chat.unsent.push(chat.error);
    if (chat.status === 'running') this.sayUnsent(chat); this.told(items, why);
  }
  private sayUnsent(chat: Chat) { for (const text of chat.unsent.splice(0)) try { this.host.notice?.(chat.sessionId, text); } catch { /* Said while it is stopped only. */ } }
  /** Tells whoever a Send as me among these came from that it did not arrive. Every way a message is let go of ends here. */
  private told(items: Queued[], why: string) { for (const item of items) try { item.bound?.dropped(why); } catch { /* Said in the chat. */ } }
  /** Lets go of each waiting Send as me whose bot is no longer what the person was shown as they sent it. */
  private dropChanged(chat: Chat) {
    for (const item of chat.queue.filter((entry) => entry.bound)) try { item.bound!.check(); } catch (error) { this.letGo(chat, [item], word(error, 'its bot changed meanwhile.')); this.push(); }
  }
  /** The folder a bot works in now, read afresh (after any wait); null when it is gone or cannot be said. */
  private folderNow(botId: string): string | null { try { const bot = this.host.bots().find((item) => item.id === botId); return bot ? this.host.folderOf(bot) : null; } catch { return null; } }
  /** Whether the bot works in another folder now than `cwd`, the one something was asked of it in (it moved to another project). */
  private movedFrom(botId: string, cwd: string): boolean { const now = this.folderNow(botId); return now !== null && !sameFolder(cwd, now); }
  /**
   * The person's messages that waited for a folder their bot has left (`folders`: where it is now, where its run is): not
   * sent to a run elsewhere, pictures and all, and the chat says so.
   */
  private dropMoved(chat: Chat, bot: Bot, folders: (string | null)[]) {
    const gone = chat.queue.filter((item) => item.cwd !== undefined && folders.some((folder) => folder !== null && !sameFolder(item.cwd!, folder))); if (!gone.length) return;
    this.letGo(chat, gone, `${bot.name} moved to another folder while ${gone.length === 1 ? 'your message' : `${gone.length} of your messages`} waited, so Trace did not send ${gone.length === 1 ? 'it' : 'them'} there. Send ${gone.length === 1 ? 'it' : 'them'} again if ${gone.length === 1 ? 'it still applies' : 'they still apply'}.`);
    this.push();
  }
  /** The window says whether the person is writing in a bot's chat (the hold). */
  setWriting(sessionId: string, writing: boolean, typed = false) {
    if (!writing) { this.writingAt.delete(sessionId); this.typedAt.delete(sessionId); return; }
    this.writingAt.set(sessionId, this.now()); if (typed) this.typedAt.set(sessionId, this.now());
  }
  /** /clear: its chat stops, and its next message starts a new conversation. Refused while it replies. */
  async newConversation(botId: string) {
    const bot = this.host.bots().find((item) => item.id === botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    // A start under way is waited for: stopped only afterwards, it would go on with the old conversation and write it back.
    await this.starts.get(bot.chatSessionId)?.catch(() => {});
    const state = this.host.state(bot.chatSessionId); if (state?.turnOpen) throw new HubError('CHAT_BUSY', `${bot.name} is still answering. Stop its reply first, then start a new conversation.`);
    await this.close(bot.chatSessionId);
    if (this.saved.chats[bot.id]) { delete this.saved.chats[bot.id]; this.keep(); }
    const chat = this.chats.get(bot.chatSessionId); if (chat) { chat.resumed = false; chat.error = null; chat.unsent = []; chat.first = []; } this.push();
  }

  // ---- The clock, a quit and the next start ----
  /** Stops chats idle for idleMs (not one replying, waiting for an approval, written in or with messages waiting), lets go of removed bots' conversations, and sends what waits. */
  tick() {
    const now = this.now();
    for (const chat of this.chats.values()) if (chat.runId && this.spare(chat) && now - chat.activeAt >= this.idleMs) void this.end(chat);
    let bots: Bot[] | null = null; try { bots = this.host.bots(); } catch { /* Kept as they are. */ }
    // A channel the window closed is the workspace's no longer once it is saved without it.
    for (const id of [...this.untiled]) { let saved = true; try { saved = this.host.inWorkspace(id); } catch { /* Kept. */ } if (!saved) this.untiled.delete(id); }
    if (bots) {
      this.silent(bots, now); this.refresh(bots); void this.retake(bots);
      this.adoptTiles(bots);
      const gone = Object.keys(this.saved.chats).filter((id) => !bots!.some((bot) => bot.id === id) && !this.host.removed?.(id));
      if (gone.length) { for (const id of gone) delete this.saved.chats[id]; this.keep(); }
      for (const [sessionId, chat] of this.chats) if (chat.status === 'stopped' && !bots.some((bot) => bot.id === chat.botId) && !this.host.removed?.(chat.botId)) { this.told(chat.queue.splice(0), 'This bot is no longer here.'); this.chats.delete(sessionId); }
    }
    void this.drain();
  }
  /**
   * Trace is quitting (main.ts, before-quit): the chats it cut off mid-reply (PtyManager.interrupted) are noted, so the
   * next Trace starts them again and asks them to go on, as it does for channels; with Preferences → start channels again
   * off, none is (and they held the update back: PtyManager.blocksUpdate).
   */
  /**
   * A turn with no sign of work for too long (a routine's: its bot's minutes a run; the person's own: silentMs) is given
   * an honest end: its reply is stopped as Stop stops it and the thread says why, so the chat can stop when idle, its
   * place is free again and a backup is not held for good. One that does not end within a minute of that is stopped
   * whole. Never one waiting for the person's answer. Time the computer slept is not counted.
   */
  private slept(since: number) { return this.host.slept?.(since) ?? 0; }
  private silent(bots: readonly Bot[], now: number) {
    for (const chat of this.chats.values()) {
      if (chat.status !== 'running' || !chat.runId) continue; const state = this.host.state(chat.sessionId); if (!state?.turnOpen || state.awaiting) continue;
      if (chat.silencedAt !== null) { if (now - chat.silencedAt - this.slept(chat.silencedAt) >= 60_000) void this.end(chat); continue; }
      const bot = bots.find((item) => item.id === chat.botId); const limit = chat.turn === 'routine' && bot ? bot.budgets.minutesPerRun * 60_000 : this.silentMs;
      if (now - chat.activeAt - this.slept(chat.activeAt) < limit) continue;
      chat.silencedAt = now; const minutes = Math.round(limit / 60_000);
      try { this.host.interrupt?.(chat.sessionId); } catch { /* Stopped whole in a minute. */ }
      try { this.host.notice?.(chat.sessionId, `Trace stopped this reply: there was no sign of work for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Send a message to go on.`); } catch { /* Its thread says Stopped. */ }
    }
  }
  /**
   * A bot's level, agent, model or folder changed in its settings while its chat runs (BotService says when bots change,
   * and each tick checks): at rest it is stopped, so its next message starts it on the new ones; mid-reply it stops when
   * the reply ends. A lowered level reaches a running chat at once either way: it is never ignored for the person's own messages.
   */
  refresh(given?: readonly Bot[]) {
    // The bots are read only while a chat runs: this is asked whenever bots change, which is often.
    if (![...this.chats.values()].some((chat) => chat.status === 'running')) return;
    let bots = given; if (!bots) try { bots = this.host.bots(); } catch { return; }
    for (const chat of this.chats.values()) {
      if (chat.status !== 'running' || !chat.runId || !chat.config || this.stops.has(chat.sessionId)) continue;
      const bot = bots.find((item) => item.id === chat.botId); if (!bot) continue; const config = chat.config as RunConfig; const level = config.permissions ?? 'ask';
      if (!this.outdated(chat, bot)) { chat.stale = false; continue; }
      const state = this.host.state(chat.sessionId); if (!state) continue;
      if (!state.turnOpen && !state.awaiting) { void this.end(chat); continue; }
      // Mid-reply: it stops when the reply ends. A lowered level is set on the running chat now, so what the reply does next, and a message sent meanwhile, is at the lower one.
      if (LEVEL_ORDER[bot.permissions] < LEVEL_ORDER[level] && config.engine === bot.engine.engine && chat.lowered !== bot.permissions) { try { this.host.setLevel?.({ sessionId: chat.sessionId, runId: state.runId }, bot.permissions); chat.lowered = bot.permissions; } catch { /* It stops at the reply's end. */ } }
      chat.stale = true;
    }
  }
  /** Whether the chat's run was started on another agent, model, level or folder than its bot has now, or set up otherwise (`restamped`). */
  private outdated(chat: Chat, bot: Bot): boolean {
    if (!chat.config) return false; if (this.host.restamped?.(bot)) return true; const config = chat.config as RunConfig; const level = config.permissions ?? 'ask';
    let cwd = chat.cwd; try { cwd = this.host.folderOf(bot); } catch { /* As it runs. */ }
    return config.engine !== bot.engine.engine || (config.model ?? '') !== bot.engine.model || (config.effort ?? config.reasoningEffort ?? undefined) !== bot.engine.effort || level !== bot.permissions || (bot.engine.engine === 'custom' && config.agentId !== bot.engine.agent) || !sameFolder(chat.cwd, cwd);
  }
  /** Chats the runner kept that could not be taken up as Trace started: tried again, so none runs on unseen with no idle stop. */
  private async retake(bots: readonly Bot[]) {
    for (const id of [...this.untaken]) {
      if (this.starts.has(id)) continue;
      const bot = bots.find((item) => item.chatSessionId === id); const chat = this.chats.get(id);
      // Being started by something else (a message): its cut is kept, and settled at a later tick once it runs.
      if (bot && chat?.status === 'starting' && !this.tiled(id)) continue;
      // Started meanwhile (it was taken up by that start): settled now; gone, or a channel: nothing to settle.
      if (!bot || this.tiled(id) || (chat && chat.status !== 'stopped')) { this.untaken.delete(id); if (bot && chat?.status === 'running') this.settleKept(bot); else this.cuts.delete(id); continue; }
      try { await this.launch(bot); this.untaken.delete(id); this.settleKept(bot); } catch { /* Tried again at the next tick. */ }
    }
  }
  /**
   * A kept chat a quit cut off in a capped turn, just taken up (docs/bots.md, section 22.4). A reply still under way is
   * stopped: no cap outlives a restart (`adoptChat`), and Trace no longer follows that turn, so it would go on past its
   * limits and unseen. A run's turn is then run once more by BotService (reconcile), at its own limits; one whose reply had
   * already ended in the runner is not run again (`keptEnded`). Discord's is not answered there.
   */
  private settleKept(bot: Bot) {
    const cut = this.cuts.get(bot.chatSessionId); if (!cut) return; this.cuts.delete(bot.chatSessionId);
    // Not taken up but started again: that reply did not end, so a run's turn is run again, as after any quit.
    if (this.host.state(bot.chatSessionId)?.restarted) return;
    if (!this.host.state(bot.chatSessionId)?.turnOpen) { if (cut.by !== 'discord') { try { this.host.keptEnded?.(bot.chatSessionId); } catch { /* Run again, as after any quit. */ } } return; }
    try { this.host.interrupt?.(bot.chatSessionId); } catch { /* Stopped at its silent limit. */ }
    const said = cut.by === 'discord' ? 'answered a message from Discord here, so Trace stopped that reply: its limits cannot be kept after a restart. Send the message again from Discord if it still needs doing.'
      : 'worked on a routine, a job from another bot or a team room request here, so Trace stopped that reply. Its run on the Bots page says what happens next.';
    try { this.host.notice?.(bot.chatSessionId, `Trace closed while ${bot.name} ${said}`); } catch { /* Said by its run. */ }
  }
  /** A quit was called off (Keep Trace open): nothing was cut off, so nothing is asked to go on after a later crash. */
  quitCalledOff() { if (this.saved.quit) { delete this.saved.quit; this.keep(); } }
  /** The window closed these channels: a bot's chat among them is the host's from now, though the workspace is saved without it only a moment later. */
  untile(sessionIds: readonly string[]) { const mine = new Set(this.sessions()); for (const id of sessionIds) if (mine.has(id)) this.untiled.add(id); }
  /**
   * Whose turn each cut-off chat was in is noted with it (`turns`): only the person's own is asked to go on. A capped one
   * (a routine's, a hand-off's, a Team room request's, Discord's) is noted whatever that preference, so a chat the runner
   * keeps is settled as it is taken up (settleKept); `interrupted` keeps the person's alone, which is all an earlier Trace reads.
   */
  quitting(interrupted: readonly string[]) {
    const person = this.host.continueOn?.() !== false;
    const turns = interrupted.flatMap((id): QuitTurn[] => { const chat = this.chats.get(id); if (!chat) return []; const cap = chat.capped;
      return !cap ? (person ? [{ sessionId: id, by: PERSON }] : []) : cap.discord ? [{ sessionId: id, by: 'discord', level: cap.level, marker: cap.marker.slice(0, 500) }] : [{ sessionId: id, by: 'run' }]; }).slice(0, 50);
    if (!turns.length && !this.saved.quit) return;
    if (turns.length) this.saved = { ...this.saved, quit: { interrupted: turns.filter((item) => item.by === PERSON).map((item) => item.sessionId), turns } }; else delete this.saved.quit; this.keep();
  }
  /**
   * As Trace starts: the bots' chats the background runner kept running while it was closed are taken up (they run, unseen
   * otherwise), and those a quit cut off mid-reply in the person's own turn are started again and asked to go on. A turn of a
   * run BotService records is its to run once more (reconcile), at its limits; Discord's goes on at its own cap. A chat that
   * is a channel in the workspace is the window's to take up. Returns how many of each.
   */
  async takeUp(): Promise<{ kept: number; resumed: number }> {
    // A note with no `turns` (an earlier Trace's) does not say whose turn each was, so none is asked to go on: it may have been a routine's.
    const quit = new Map((this.saved.quit?.turns ?? []).map((item) => [item.sessionId, item])); if (this.saved.quit) { delete this.saved.quit; this.keep(); }
    const kept = await this.host.kept?.().catch(() => [] as string[]) ?? []; let bots: Bot[]; try { bots = this.host.bots(); } catch { this.cuts.clear(); return { kept: 0, resumed: 0 }; }
    let taken = 0; let resumed = 0; this.adoptTiles(bots);
    for (const bot of bots) {
      if (bot.engine.engine === 'gemini' || this.tiled(bot.chatSessionId)) continue;
      if (kept.includes(bot.chatSessionId)) {
        // It never stopped: taken up as it is, paused or not (a pause stops its work, not the chat), past any allowance. As the
        // one start there is for it (`starts`): a message for it meanwhile waits for this, and does not start it a second time.
        // Not taken (an update's restart, a backup, a busy account): it still runs in the runner, so it is tried again at each tick.
        // One a message started meanwhile was taken up by that start.
        try { const chat = this.chats.get(bot.chatSessionId); if (!(chat?.status === 'running' && this.host.state(bot.chatSessionId))) await (this.starts.get(bot.chatSessionId) ?? this.launch(bot)); } catch { this.untaken.add(bot.chatSessionId); continue; }
        this.settleKept(bot);
        // One that could not be taken up was started again: a reply it was cut off in goes on as after any quit (below).
        if (!this.host.state(bot.chatSessionId)?.restarted) { taken++; continue; }
      }
      this.cuts.delete(bot.chatSessionId);
      const cut = quit.get(bot.chatSessionId); if (!cut || this.host.refusal(bot)) continue;
      try {
        if (cut.by === PERSON) { if (await this.say(bot.id, CONTINUE_REQUEST).then((result) => !result.queued)) resumed++; }
        // A turn from Discord goes on at its own cap, in a strict Ask, with its first line (so the cap is that turn's), while start channels again is on.
        else if (cut.by === 'discord' && cut.level && cut.marker && this.host.continueOn?.() !== false) {
          const asked = { botId: bot.id, sessionId: bot.chatSessionId, title: bot.name, engine: bot.engine, directory: this.host.folderOf(bot), permissions: bot.permissions, message: `${cut.marker}\n\n${CONTINUE_REQUEST}` };
          // The note's level is never trusted alone: at most Allow edits (Discord's ceiling, as BotService.discordTurn) and the bot's own level.
          const level = [cut.level, DISCORD_CEILING, bot.permissions].reduce((low, item) => LEVEL_ORDER[item] < LEVEL_ORDER[low] ? item : low);
          if (await this.deliver(asked, { level, marker: cut.marker, strict: true, discord: true }) === 'sent') resumed++;
        }
      } catch { /* Said on its chat (error). */ }
    }
    // Only a kept chat not taken up yet still waits to be settled (retake); any other cut is done with.
    for (const id of [...this.cuts.keys()]) if (!this.untaken.has(id)) this.cuts.delete(id);
    return { kept: taken, resumed };
  }

  async execute(input: unknown): Promise<BotChatView[] | { queued?: true } | boolean | null> {
    const request = botChatRequestSchema.parse(input);
    if (request.action === 'bot-chat-list') return this.list();
    // The window's own message: it shows it at once, so it is not told it again.
    if (request.action === 'bot-chat-say') return this.say(request.botId, request.text, request.images as ChatImage[], true);
    if (request.action === 'bot-chat-writing') { this.setWriting(request.sessionId, request.writing, request.typed === true); return null; }
    if (request.action === 'bot-chat-resync') return this.chats.has(request.sessionId) ? Boolean(await this.host.replay?.(request.sessionId)) : false;
    if (request.action === 'bot-chat-untiled') { this.untile(request.sessionIds); return null; }
    await this.newConversation(request.botId); return null;
  }
}
