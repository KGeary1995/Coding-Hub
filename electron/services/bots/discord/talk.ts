import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { askedQuestions, STOP_SAID, toolRequest, type ChatEvent, type ChatImage } from '../../../../shared/chat';
import { approvalMinutes, APPROVAL_TEXT, BUTTON_STYLE, CATCH_UP_MAX, COMPONENT, DISCORD_MAX, discordCommand, discordLevel, discordLevelWords, discordMarker, DISCORD_TURNS_PER_DAY, imageHostAllowed, imageType, INTERACTION, INTERACTION_TOKEN, keptName, LATE_COMMAND_MS, laterId, MAX_BUTTONS, MAX_IMAGE_BYTES, MAX_IMAGES, MAX_LABEL, MESSAGE_FLAGS, refusedFile, sentAt, takesDiscord, talksFromDiscord, wholeWords, withDiscordFiles, writingMessage, type DiscordBotSettings, type DiscordCommand, type DiscordLevel } from '../../../../shared/bot-discord';
import { FILE_LIMIT, MAX_FILES, nameable } from '../../../../shared/attached-files';
import { pausedWorkWords } from '../../../../shared/bot-teams';
import { AwakeTimer } from '../../../../shared/awake-time';
import type { BotView } from '../../../../shared/bots';
import { HubError } from '../../cli/engine-adapter';
import { STRICT_REFUSED } from '../../chat/claude-stream';
import { redactSecrets } from '../threats';
import { DiscordError, type DiscordRest } from './rest';

/**
 * Talking to bots from Discord (docs/bots.md, section 19; the owner's decisions of 2026-12-09). An owner's message in a bot's
 * channel becomes a turn in that bot's chat, capped at its Discord level (Ask or Allow edits, never Full access, never above
 * the bot's own), its reply posted back when the turn ends; a few words are commands Trace answers itself (run, pause,
 * resume, stop, status, help); and the approvals that turn, or a routine in that chat, asks for are posted with Yes and No
 * buttons that answer them. An approval nobody answers counts as No after the bot's wait (15 minutes unless set).
 */
/** A bot by its name and, in brackets, its team's: "Vera (Coding-Hub)". Its name alone when it has a folder of its own. */
export const teamed = (bot: Pick<TalkBot, 'name' | 'team'>) => bot.team?.name ? `${plain(bot.name)} (${plain(bot.team.name)})` : plain(bot.name);
export interface TalkBot { id: string; name: string; /** A routine of its may run in the background runner while Trace is closed, and is told of (section 18.13). */ away?: boolean; /** Its team (docs/bots.md, section 24): a key, and only the LAST part of its project folder, which its channel's name and what Trace says of it may carry. None for a bot with a folder of its own. */ team?: { key: string; name: string }; discord: DiscordBotSettings | null; engine?: 'claude' | 'codex' | 'gemini' | 'custom'; permissions?: 'ask' | 'edits' | 'full'; chatSessionId?: string; routines?: string[]; minutesPerRun?: number }
/** What talking needs of the bots (BotService) and the chats (PtyManager); main.ts gives it. */
export interface TalkHost {
  /**
   * An owner's message as a turn in the bot's chat, at no more than `level`, `marker` its first line: 'busy' while one of its
   * routines runs or Trace holds runs, 'held' while the person writes there, it replies or it waits on an approval. Throws HubError why not.
   */
  turn(botId: string, text: string, images: ChatImage[], level: DiscordLevel, marker: string): Promise<'sent' | 'held' | 'busy'>;
  /** A routine now, at its own level; refused (HubError) when that is Full access, which Discord never gets. */
  run(botId: string, routine: string): Promise<void>;
  /** `pause`: the bot as it is once paused (its runner run stopped, stopping or finishing first: docs/bots.md, section 21.5). */
  pause(botId: string, paused: boolean): Promise<Pick<BotView, 'stopping' | 'finishing'> | void | undefined> | Pick<BotView, 'stopping' | 'finishing'> | void | undefined; resumeAll(): Promise<void> | void;
  /** Pause all, and every bot's work under way stopped (its chat's turn, a run on its own), with a notice naming who stopped it. */
  stop(by: string): void;
  /** Whether the bot is paused, its team is, or every bot is; null when none is (docs/bots.md, section 21). */
  paused(botId: string): 'bot' | 'team' | 'all' | null;
  /** The bot in a few plain lines: its state, last and next run. */
  status(botId: string): string;
  /** Its team's bots, a line each: what each does, what waits for it, and how its last run ended. */
  team(botId: string): string;
  /** Whether a routine (or a job from another bot) runs in this chat now, so its approvals go to Discord too. */
  routineIn(sessionId: string): boolean;
  /** Answers an approval (PtyManager.chatRemote); throws HubError when it was answered already or the chat ended. */
  answer(reference: { sessionId: string; runId: string }, requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>): void;
  /** Stops the reply under way in that chat, as its Stop does (a message Discord's stop came too late to hold back). */
  interrupt(sessionId: string): void;
  /** Milliseconds the computer slept since a time (SleepWatch), which a message's wait leaves out; none: never slept. */
  slept?(since: number): number;
  /** A desktop notice in Trace. */
  notify(title: string, body: string): void;
  /** Keeps a file that came with a message where files sent for a chat are kept (chat/attachments.ts), and says where. */
  keep?(name: string, bytes: Uint8Array): Promise<string>;
  /** Tests: a picture's or file's download, and shorter waits (a busy bot's retry; an approval's minutes as milliseconds). */
  download?: (url: string, max: number, ms: number) => Promise<Uint8Array>; timing?: { retryMs?: number; failedMs?: number; liveMs?: number; approvalMs?: (minutes: number) => number };
}
/** An approval message posted in Discord, kept in discord.json so a restart can say it is no longer answered there. */
export interface PendingApproval { channel: string; message: string; content: string }
/**
 * The message that showed a reply while it was written, for that reply: it becomes its first part (`done`), or, when something
 * came below it since (`anew`) or it cannot be edited, the reply is posted and it is taken away (`remove`).
 */
export interface LiveMessage { message: string; anew: boolean; done(): void; remove(): Promise<void> }
/** What talking needs of Discord itself (DiscordService). */
export interface TalkPort {
  rest: DiscordRest; bots(): TalkBot[]; now(): Date;
  /** The bot's channel's id, the locked server's id, the owners now. */
  channel(botId: string): string | null; guild(): string | null; owners(): { id: string; name: string }[];
  /** A message in the bot's channel (split as posts are, after its other posts), in place of the one that showed it so far; whether it went. */
  reply(botId: string, text: string, into?: LiveMessage): Promise<boolean>;
  /** Messages that show a reply still being written (discord.json), and changing that list. */
  live(): { channel: string; message: string }[]; setLive(change: (list: { channel: string; message: string }[]) => { channel: string; message: string }[]): void;
  /** The newest owner message taken in a channel, and setting it (kept in discord.json). */
  seen(channelId: string): string | null; setSeen(channelId: string, id: string): void;
  /** Today's turns from Discord of a bot, and counting a turn or an approval answered. */
  turnsToday(botId: string): number; count(kind: 'turn' | 'approval', botId?: string): void;
  /** Approval messages posted and not yet settled (discord.json), and changing that list. */
  pending(): PendingApproval[]; setPending(change: (list: PendingApproval[]) => PendingApproval[]): void;
}
export type Attachment = { id: string; filename?: string; size?: number; url?: string; content_type?: string };
export type InboundMessage = { id: string; channel_id: string; content?: string; attachments?: Attachment[]; type?: number; timestamp?: string };
/** An owner's message waiting for its bot's chat; `late`: sent while Trace was away (read at a reconnect). */
interface Waiting { text: string; images: ChatImage[]; author: string; late: boolean; since: number; told: boolean }
/**
 * A turn from Discord under way: `seen` once the chat said it took the message (its first line), so the next `done` is its end;
 * `stopped`: Discord's stop came before the chat took it, so it is stopped when it does and nothing is posted. Its timers start once it is sent.
 */
interface Turn { botId: string; sessionId: string; marker: string; late: boolean; seen: boolean; stopped?: boolean; /** An error ended a reply before the chat took this message: how it is said if the chat never does (arm). */ failed?: string; reply: string; problem?: string; typing: ReturnType<typeof setInterval> | null; limit: AwakeTimer | null; live: Live }
/**
 * A turn's reply as it is shown while it is written: the text so far of its newest part (`part`: whose deltas these are; `whole`
 * once that part is complete), the message showing it, and the request under way. `moved`: something was posted below it,
 * so it is shown anew there. `off`: shown no more in this turn (Discord refused it, or the message was deleted there).
 */
interface Live { text: string; part: string | null; whole: boolean; channel: string; message: string | null; shown: string; since: number | null; timer: ReturnType<typeof setTimeout> | null; work: Promise<void> | null; moved: boolean; off: boolean; /** Text came since it was last shown, or that did not go. */ more: boolean }
/** An approval posted in Discord: what answers it, the message that shows it, who may answer, and when it counts as No. */
interface Approval { botId: string; bot: string; sessionId: string; runId: string; requestId: string; channelId: string; messageId: string | null; content: string; what: string; minutes: number; options: string[] | null; question: string | null; timer: AwakeTimer | null; settled: boolean; /** Whether "Yes, and allow edits for this chat" was offered: a press of `e` counts only then. */ edits: boolean }
/** How long a message waits while its bot is busy, how often it is tried again, and how often the typing indicator is sent (Discord's lasts 10 s). */
export const WAIT_LIMIT_MS = 30 * 60_000; export const RETRY_MS = 30_000; export const FAILED_MS = 30_000; export const TYPING_MS = 8_000;
/** How often a reply being written is shown at most: first this long after it began, so a short one is posted once; then this long after the last time. */
export const LIVE_MS = 2_000;
/** How long one picture may take to download, and all the other files of a message together. */
const PICTURE_MS = 15_000; const FILES_MS = 120_000;
/** Messages that may wait for one bot at a time; pages a catch-up reads per channel at most. */
export const MAX_WAITING = 5; const CATCH_UP_PAGES = 20;
const CUSTOM_ID = /^ap:([0-9a-f]{32}):(y|n|e|[0-4])$/;
const AWAY = '(sent while Trace was away)';
const CUT_OFF = 'This reply was cut off here: Trace restarted or reconnected to Discord. Read it in Trace.';
/** Markdown's marks in a name. */
const plain = (text: string) => text.replace(/[\\*_~`|>]/g, '\\$&');
/** A code block that its text cannot close. */
const block = (text: string) => `\`\`\`\n${text.replace(/```/g, '`​``')}\n\`\`\``;
const clock = (at: Date) => `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
/** Only Trace's own sentences (HubError) are posted; anything else could carry a path or a program's words. */
const why = (error: unknown) => error instanceof HubError ? error.message : 'something went wrong in Trace.';
const newest = (ids: string[]) => ids.reduce<string | null>((best, id) => laterId(id, best) ? id : best, null);

export class DiscordTalk {
  private waiting = new Map<string, Waiting[]>(); private turns = new Map<string, Turn>(); private sending = new Set<string>(); private retries = new Map<string, ReturnType<typeof setTimeout>>();
  private approvals = new Map<string, Approval>(); private byRequest = new Map<string, string>();
  /** Each channel's messages are taken one at a time, in order, so a reconnect's catch-up and new messages never cross. */
  private lanes = new Map<string, Promise<unknown>>();
  /** A stop done at once, outside its channel's lane: its lane only notes it as taken. */
  private handled = new Set<string>();
  /** Messages not sent because a bot's queue was full: the first is answered, the rest summed up once it drains. */
  private rejected = new Map<string, { count: number; day: string }>();
  /** Approval messages an earlier Trace posted: said to be answered in Trace at the first connection. */
  private stale: PendingApproval[];
  /** Approval messages let go by close() (Try again, Replace token): their buttons no longer answer, said at the next connection. */
  private dropped: PendingApproval[] = [];
  /** Turns that ended and whose reply is on its way: their message is not one a restart left behind. */
  private ending = new Set<Turn>();
  constructor(private port: TalkPort, private host: TalkHost) { try { this.stale = port.pending(); } catch { this.stale = []; } }
  private bot(botId: string) { return this.port.bots().find((item) => item.id === botId) ?? null; }

  /** Trace is closing, or Discord disconnected: timers stop; approvals waiting in Discord are left to Trace (their chats still ask there). */
  close() {
    for (const turn of this.turns.values()) this.quiet(turn); for (const timer of this.retries.values()) clearTimeout(timer);
    for (const approval of this.approvals.values()) { approval.timer?.clear(); if (approval.messageId) this.dropped.push({ channel: approval.channelId, message: approval.messageId, content: approval.content }); }
    this.turns.clear(); this.retries.clear(); this.waiting.clear(); this.approvals.clear(); this.byRequest.clear(); this.sending.clear(); this.rejected.clear();
  }
  private quiet(turn: Turn) { if (turn.typing) clearInterval(turn.typing); if (turn.limit) turn.limit.clear(); turn.typing = turn.limit = null; if (turn.live.timer) clearTimeout(turn.live.timer); turn.live.timer = null; turn.live.off = true; }
  /** A turn let go with nothing posted: it was not sent, or it was stopped from Discord. */
  private drop(turn: Turn) { if (this.turns.get(turn.botId) === turn) this.turns.delete(turn.botId); this.quiet(turn); }

  /**
   * An owner's message in a bot's channel, in that channel's order; `late`: read at a reconnect. A live `stop` is done at once,
   * not after the messages before it (a turn waiting for its chat can take minutes); its place in the lane only notes it.
   */
  inbound(botId: string, message: InboundMessage, author: { id: string; name: string }, late = false): Promise<void> {
    const bot = this.bot(botId); this.below(botId);
    if (!late && bot && discordCommand(message.content ?? '', bot.routines ?? [])?.kind === 'stop' && laterId(message.id, this.port.seen(message.channel_id)) && !this.handled.has(message.id)) {
      this.handled.add(message.id); void this.port.reply(botId, this.stop(author.name)).catch(() => false);
    }
    const lane = this.lanes.get(message.channel_id) ?? Promise.resolve(); const next = lane.then(() => this.take(botId, message, author, late), () => this.take(botId, message, author, late));
    this.lanes.set(message.channel_id, next.catch(() => {})); return next.catch(() => {});
  }
  private async take(botId: string, message: InboundMessage, author: { id: string; name: string }, late: boolean) {
    // Taken once: a message at or before the newest taken (a catch-up and a live event both bring it) is passed over.
    if (!laterId(message.id, this.port.seen(message.channel_id))) return; this.port.setSeen(message.channel_id, message.id);
    if (this.handled.delete(message.id)) return;
    const bot = this.bot(botId); if (!bot) return; const text = (message.content ?? '').trim();
    const command = discordCommand(text, bot.routines ?? []);
    if (command) {
      // A run or a stop sent long ago is not done now: the moment it was meant for has passed.
      if (late && (command.kind === 'run' || command.kind === 'stop') && this.port.now().getTime() - sentAt(message) > LATE_COMMAND_MS) { await this.port.reply(botId, `${AWAY} ${command.kind === 'run' ? 'That run' : 'That stop'} was not done: it was sent more than 10 minutes before Trace read it. Send it again if you still want it.`); return; }
      await this.port.reply(botId, await this.command(bot, command, late, author.name)); return;
    }
    if (!talksFromDiscord(bot.discord)) { await this.port.reply(botId, `Talking to ${plain(bot.name)} from Discord is off, so this was not sent to it. Turn on Talk to this bot from Discord in its settings in Trace. Commands still work: send help.`); return; }
    const refused = this.refusal(bot); if (refused) { await this.port.reply(botId, refused); return; }
    const paused = this.host.paused(botId);
    if (paused) { await this.port.reply(botId, paused === 'all' ? 'Bots are paused; send resume all.' : paused === 'team' ? `${teamed(bot)} is paused with its team, so this was not sent to it. Resume the team on the Bots page in Trace, or on the phone.` : `${plain(bot.name)} is paused; send resume.`); return; }
    // The queue and the day's limit before any picture is downloaded: a message that cannot go costs nothing.
    const list = this.waiting.get(botId) ?? [];
    if (list.length >= MAX_WAITING || this.port.turnsToday(botId) + list.length >= DISCORD_TURNS_PER_DAY) { await this.reject(bot, list.length >= MAX_WAITING); return; }
    const { images, files, notes } = await this.attached(message.attachments ?? []);
    if (notes.length) await this.port.reply(botId, notes.join(' '));
    if (!text && !images.length && !files.length) return;
    list.push({ text: withDiscordFiles(text || (files.length ? files.length === 1 ? 'See the attached file.' : 'See the attached files.' : 'See the picture.'), files), images, author: author.name, late, since: Date.now(), told: false }); this.waiting.set(botId, list);
    await this.pump(botId);
  }
  /** A message not sent: the first says why; later ones while it lasts are counted and summed up once in a reply. */
  private async reject(bot: TalkBot, full: boolean) {
    // Counted per day of this computer's clock: a new day's first one is said again.
    const day = this.port.now().toDateString(); const was = this.rejected.get(bot.id); const count = was?.day === day ? was.count : 0; this.rejected.set(bot.id, { count: count + 1, day }); if (count) return;
    await this.port.reply(bot.id, full ? `${plain(bot.name)} already has ${MAX_WAITING} messages waiting, so this one was not sent. Send it again once it has answered.` : `${plain(bot.name)} has had its ${DISCORD_TURNS_PER_DAY} messages from Discord today, so this one was not sent. Write to it in Trace, or here again tomorrow.`);
  }
  /**
   * Why a bot cannot take a message from Discord, or null. Only Claude Code, Codex and Gemini CLI, which Trace can make ask
   * before every command that changes anything (strictAsk: Claude's default or accept-edits mode; Codex read-only and
   * `untrusted`, whatever its own settings; Gemini's plan mode, so at Ask only). A custom agent's levels are its own modes, or
   * none, so it may not keep the owner's rule (edit at most, ask before commands): refused, saying so; commands still work.
   */
  private refusal(bot: TalkBot): string | null {
    const name = plain(bot.name);
    if (bot.engine && !takesDiscord(bot.engine)) return `${name} isn’t a Claude Code, Codex or Gemini CLI bot. An added agent’s permission levels are its own, so Trace cannot be sure that it asks before running commands, and sends it no messages from Discord. Talk to ${name} in Trace; commands work here: send help.`;
    if (!bot.engine || !bot.chatSessionId) return `${name} can’t take messages from Discord.`;
    return null;
  }
  /**
   * What came with an owner's message, only from Discord's own file hosts. Pictures: at most 4 of at most 5 MB each, kept only when
   * their first bytes are a PNG, JPEG, GIF or WebP (whatever their name or type say). Other files: as many and as large as a
   * message from Trace may have (attached-files.ts), no archive or program, kept under a name of Trace's own, and all of them
   * within FILES_MS, as the channel's next message waits for this one. `notes` says what was left out.
   */
  private async attached(attachments: Attachment[]): Promise<{ images: ChatImage[]; files: { path: string; name: string }[]; notes: string[] }> {
    const images: ChatImage[] = []; const files: { path: string; name: string }[] = []; const notes: string[] = [];
    const isPicture = (item: Attachment) => /^image\/(?:png|jpe?g|gif|webp)\b/i.test(item.content_type ?? '') || /\.(png|jpe?g|gif|webp)$/i.test(item.filename ?? '');
    const pictures = attachments.filter(isPicture); const others = attachments.filter((item) => !isPicture(item));
    if (pictures.length > MAX_IMAGES) notes.push(`Only the first ${MAX_IMAGES} pictures were sent.`);
    let unread = 0;
    for (const picture of pictures.slice(0, MAX_IMAGES)) {
      if (!picture.url || !imageHostAllowed(picture.url) || (picture.size ?? 0) > MAX_IMAGE_BYTES) { unread++; continue; }
      try { const bytes = await (this.host.download ?? download)(picture.url, MAX_IMAGE_BYTES, PICTURE_MS); const type = bytes.length <= MAX_IMAGE_BYTES ? imageType(bytes) : null; if (!type) { unread++; continue; } images.push({ mediaType: type, data: Buffer.from(bytes).toString('base64') }); }
      catch { unread++; }
    }
    if (unread) notes.push(`${unread === 1 ? 'A picture' : `${unread} pictures`} could not be used (over 5 MB, not a PNG, JPEG, GIF or WebP, or not from Discord), so ${unread === 1 ? 'it was' : 'they were'} left out.`);
    if (others.length > MAX_FILES) notes.push(`Only the first ${MAX_FILES} other files were sent.`);
    let refused = 0; let lost = 0; const until = Date.now() + FILES_MS;
    for (const item of others.slice(0, MAX_FILES)) {
      const name = item.filename ?? ''; if (refusedFile(name)) { refused++; continue; } const left = until - Date.now();
      if (!item.url || !imageHostAllowed(item.url) || (item.size ?? 0) > FILE_LIMIT || left <= 0 || !this.host.keep) { lost++; continue; }
      try {
        const bytes = await (this.host.download ?? download)(item.url, FILE_LIMIT, left); if (bytes.length > FILE_LIMIT) { lost++; continue; } if (refusedFile(name, bytes)) { refused++; continue; }
        const kept = await this.host.keep(keptName(name, files.length + 1), bytes); if (nameable(kept)) files.push({ path: kept, name }); else lost++;
      } catch { lost++; }
    }
    if (refused) notes.push(`${refused === 1 ? 'A file was' : `${refused} files were`} left out: archives and programs are not given to a bot from Discord.`);
    if (lost) notes.push(`${lost === 1 ? 'A file' : `${lost} files`} could not be used (over ${FILE_LIMIT / 1024 / 1024} MB, too slow to download, not from Discord, or not kept on the computer), so ${lost === 1 ? 'it was' : 'they were'} left out.`);
    return { images, files, notes };
  }

  /** The bot's next waiting message, when its chat is free: sent as a turn, or tried again in 30 seconds (at most 30 minutes). */
  private async pump(botId: string): Promise<void> {
    if (this.turns.has(botId) || this.sending.has(botId)) return; const list = this.waiting.get(botId); const next = list?.[0];
    if (!next) {
      this.waiting.delete(botId);
      // Drained: messages turned away meanwhile are summed up once.
      const turned = (this.rejected.get(botId)?.count ?? 0) - 1; this.rejected.delete(botId); const bot = this.bot(botId);
      if (turned > 0 && bot) await this.port.reply(botId, `${turned} more ${turned === 1 ? 'message was' : 'messages were'} not sent to ${plain(bot.name)} while it was busy. Send again what still matters.`);
      return;
    }
    const bot = this.bot(botId); if (!bot || !talksFromDiscord(bot.discord) || this.refusal(bot)) { this.waiting.delete(botId); return; }
    if (this.port.turnsToday(botId) >= DISCORD_TURNS_PER_DAY) { list!.shift(); await this.port.reply(botId, `${plain(bot.name)} has had its ${DISCORD_TURNS_PER_DAY} messages from Discord today, so this one was not sent. Write to it in Trace, or here again tomorrow.`); return this.pump(botId); }
    const marker = discordMarker(next.author); const level = discordLevel(bot.discord, bot.permissions ?? 'ask', bot.engine);
    const text = `${marker}${next.late ? ` ${AWAY}` : ''}\n${next.text}`;
    // The turn is known before it is sent: a chat that is running says it took the message (its 'user' event) before turn() answers.
    const turn: Turn = { botId, sessionId: bot.chatSessionId!, marker, late: next.late, seen: false, reply: '', typing: null, limit: null, live: { text: '', part: null, whole: false, channel: '', message: null, shown: '', since: null, timer: null, work: null, moved: false, off: false, more: false } };
    this.sending.add(botId); this.turns.set(botId, turn); let answer: 'sent' | 'held' | 'busy';
    try { answer = await this.host.turn(botId, text, next.images, level, marker); }
    catch (error) { list!.shift(); this.sending.delete(botId); this.drop(turn); if (!turn.stopped) await this.port.reply(botId, `This was not sent to ${plain(bot.name)}: ${why(error)}`); return this.pump(botId); }
    this.sending.delete(botId);
    if (answer !== 'sent') {
      // Stopped from Discord meanwhile: its stop already said so, and what waited was dropped; what came after the stop (resume all, a new message) goes now.
      this.drop(turn); if (turn.stopped) return this.pump(botId);
      if (Date.now() - next.since - (this.host.slept?.(next.since) ?? 0) > WAIT_LIMIT_MS) { list!.shift(); await this.port.reply(botId, `Not sent: ${plain(bot.name)} stayed busy for 30 minutes. Send it again.`); return this.pump(botId); }
      if (!next.told) { next.told = true; await this.port.reply(botId, answer === 'busy' ? 'Busy with a routine; I’ll answer after.' : 'Busy in Trace right now; I’ll answer after.'); }
      if (!this.retries.has(botId)) { const timer = setTimeout(() => { this.retries.delete(botId); void this.pump(botId).catch(() => {}); }, this.host.timing?.retryMs ?? RETRY_MS); timer.unref?.(); this.retries.set(botId, timer); }
      return;
    }
    list!.shift(); this.port.count('turn', botId);
    // Ended already (its reply came while it was being sent), or let go (close): the next waiting message.
    if (this.turns.get(botId) !== turn) return this.pump(botId);
    const channel = this.port.channel(botId); const type = () => { if (channel) void this.port.rest.request('POST', `/channels/${channel}/typing`).catch(() => {}); };
    if (!turn.stopped) { type(); turn.typing = setInterval(type, TYPING_MS); turn.typing.unref?.(); }
    this.arm(turn);
  }
  /**
   * How long a sent turn may take: the bot's minutes a run (as a routine's chat run), then it is let go, saying so. One
   * whose chat failed before it took the message (`failed`) will most likely never answer: it waits only a moment, as the
   * error may have been another reply's and the message still on its way.
   */
  private arm(turn: Turn) {
    turn.limit?.clear(); const minutes = this.bot(turn.botId)?.minutesPerRun ?? 30; const failed = turn.seen ? undefined : turn.failed;
    turn.limit = new AwakeTimer(failed ? this.host.timing?.failedMs ?? FAILED_MS : minutes * 60_000, () => { if (turn.stopped) { this.drop(turn); void this.pump(turn.botId).catch(() => {}); } else void this.finish(turn, failed ?? `No reply within ${minutes} minutes. It may still answer in Trace.`).catch(() => {}); });
  }
  /** A turn's end: its reply (keys and passwords masked) posted in the channel, then the next waiting message. */
  private async finish(turn: Turn, problem?: string) {
    if (this.turns.get(turn.botId) !== turn) return; this.drop(turn);
    const said = redactSecrets(turn.reply).text.trim(); const note = turn.problem ?? problem;
    const parts = [turn.late ? AWAY : '', said || (note ? '' : '(It ended without an answer.)'), note ?? ''].filter(Boolean);
    // What showed it so far becomes the reply, once any edit of it under way is over.
    const { live } = turn; this.ending.add(turn);
    try { await live.work; await this.port.reply(turn.botId, parts.join('\n\n'), live.message ? { message: live.message, anew: live.moved, done: () => this.unlisted(live.message!), remove: () => this.takeAway(live.channel, live.message!) } : undefined).catch(() => false); } finally { this.ending.delete(turn); }
    await this.pump(turn.botId);
  }

  // ---- A reply shown while it is written ----
  /** More of a reply under way: a piece of a part, or (`part` null) a part now whole. Shown at most every LIVE_MS. */
  private write(turn: Turn, part: string | null, text: string) {
    const { live } = turn; if (live.off) return; live.text = part !== null && part === live.part ? live.text + text : text; live.part = part; live.whole = part === null; live.more = true; this.soon(turn);
  }
  private soon(turn: Turn) {
    const { live } = turn; if (live.off || live.timer || live.work) return; live.since ??= Date.now();
    live.timer = setTimeout(() => { live.timer = null; live.more = false; live.work = this.show(turn).catch(() => {}).finally(() => { live.work = null; live.since = Date.now(); if (live.more) this.soon(turn); }); }, Math.max(0, live.since + (this.host.timing?.liveMs ?? LIVE_MS) - Date.now())); live.timer.unref?.();
  }
  /** What is shown of a reply now: keys masked, and while a part is being written only up to its last whole word, as the rest may be half a key. */
  private writing({ live, late }: Turn) { const text = redactSecrets(live.whole ? live.text : wholeWords(live.text)).text.trim(); return text ? writingMessage(text, late ? AWAY : '') : live.shown; }
  /** Posts or edits the message that shows a reply so far. Tried once each time: what comes next says more, and the reply waits for this. */
  private async show(turn: Turn) {
    const { live } = turn; const bot = this.bot(turn.botId); const content = this.writing(turn); const channel = this.port.channel(turn.botId);
    if (content === live.shown || !channel || !this.port.owners().length || !talksFromDiscord(bot?.discord) || bot!.discord!.live === false) return;
    const body = { content, allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS };
    if (live.message && !live.moved) {
      try { await this.port.rest.request('PATCH', `/channels/${live.channel}/messages/${live.message}`, body, true); live.shown = content; }
      catch (error) { const status = error instanceof DiscordError ? error.status : 0; if (status >= 400 && status < 500 && status !== 429) live.off = true; else live.more = true; if (status === 404) { this.unlisted(live.message); live.message = null; } }
      return;
    }
    const before = live.message; live.moved = false;
    try {
      const made = await this.port.rest.request<{ id: string }>('POST', `/channels/${channel}/messages`, body, true);
      live.message = made.id; live.channel = channel; live.shown = content; try { this.port.setLive((list) => [...list, { channel, message: made.id }]); } catch { /* Not kept: a restart leaves it, saying it is being written. */ }
    } catch { live.off = true; live.moved = Boolean(before); return; }
    if (before) await this.takeAway(channel, before);
    // Let go (close) while it was being posted: nothing would ever finish it.
    if (this.turns.get(turn.botId) !== turn && !this.ending.has(turn)) await this.takeAway(channel, live.message);
  }
  /** Something is posted below the message that shows a bot's reply: the reply goes on below that. */
  private below(botId: string) { const live = this.turns.get(botId)?.live; if (live && (live.message || live.work)) live.moved = true; }
  private unlisted(message: string) { try { this.port.setLive((list) => list.filter((item) => item.message !== message)); } catch { /* Said at the next start instead. */ } }
  private async takeAway(channel: string, message: string) {
    try { await this.port.rest.request('DELETE', `/channels/${channel}/messages/${message}`); } catch (error) { if (!(error instanceof DiscordError && error.status === 404)) return; }
    this.unlisted(message);
  }
  /** At a connection: messages an earlier Trace, or the connection before, left showing half a reply are said to be cut off. */
  private async cutOff() {
    const used = new Set([...this.turns.values(), ...this.ending].map((turn) => turn.live.message));
    for (const { channel, message } of this.port.live()) {
      if (used.has(message)) continue;
      try { await this.port.rest.request('PATCH', `/channels/${channel}/messages/${message}`, { content: CUT_OFF, allowed_mentions: { parse: [] } }); } catch (error) { if (!(error instanceof DiscordError && error.status === 404)) continue; }
      this.unlisted(message);
    }
  }

  /** A chat's event (main.ts onChat): a turn from Discord taken, its text, its end; approvals asked and answered; Claude refusing to ask. */
  chatEvent(sessionId: string, runId: string, event: ChatEvent) {
    const turn = [...this.turns.values()].find((item) => item.sessionId === sessionId);
    if (event.type === 'user') {
      if (!turn || turn.seen || !event.text.includes(turn.marker)) return;
      // Stopped from Discord before the chat took it (the chat was starting, or the message was on its way): stopped now, and nothing is posted.
      if (turn.stopped) { this.drop(turn); try { this.host.interrupt(sessionId); } catch { /* Ended already. */ } void this.pump(turn.botId).catch(() => {}); return; }
      turn.seen = true; if (turn.failed && turn.limit) this.arm(turn); return;
    }
    if (event.type === 'delta') { if (turn?.seen) this.write(turn, event.messageId, event.text); return; }
    if (event.type === 'assistant') { if (turn?.seen) { const text = event.blocks.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n\n'); if (text.trim()) { turn.reply = text; this.write(turn, null, text); } } return; }
    // Claude refused a lowering for this turn (Ask's default mode, or accept edits), and the chat stopped it (claude-stream): said with its reply.
    if (event.type === 'notice') { if (turn?.seen && event.text === STRICT_REFUSED) turn.problem = 'Claude refused to lower its permissions for this turn (to ask before edits and commands, or to edit files only), so Trace stopped it. Talk to it in Trace, or check its permission settings.'; return; }
    if (event.type === 'done') {
      const problem = event.stopped ? STOP_SAID[event.stopped] : event.isError ? `The reply ended with an error${event.error ? `: ${redactSecrets(event.error.slice(0, 300)).text}` : '.'}` : undefined;
      if (turn?.seen) void this.finish(turn, problem).catch(() => {});
      // Not taken yet: while it is being sent this is only noted (it may not go at all); once sent, its wait is shortened.
      else if (turn && problem && event.isError) { turn.failed = problem; if (turn.limit) this.arm(turn); }
      return;
    }
    if (event.type === 'permission') { void this.ask(sessionId, runId, event, Boolean(turn?.seen)).catch(() => {}); return; }
    if (event.type === 'permission-done') this.settled(sessionId, event.requestId);
  }

  // ---- Approvals ----
  /**
   * An approval asked in a bot's chat whose bot talks from Discord (Post to Discord on, Talk not off), during a turn from
   * Discord or a routine's run there (never the person's own turns): the command itself (toolRequest: a Bash request's whole
   * command, which its description may not say) with the description second, and Yes, No and, for a bot whose chat may edit,
   * "Yes, and allow edits for this chat". One too long to show whole is left to Trace: nobody approves what they cannot read.
   * A question with one choice of up to 5 options gets one button each; any other says to answer in Trace.
   */
  private async ask(sessionId: string, runId: string, event: Extract<ChatEvent, { type: 'permission' }>, discordTurn: boolean) {
    // Posted already (the same request told again): one message, one timer.
    if (this.byRequest.has(`${sessionId}:${event.requestId}`)) return;
    const bot = this.port.bots().find((item) => item.chatSessionId === sessionId); if (!bot || !talksFromDiscord(bot.discord)) return;
    if (!discordTurn && !this.host.routineIn(sessionId)) return;
    const channelId = this.port.channel(bot.id); if (!channelId || !this.port.owners().length) return; this.below(bot.id);
    const questions = askedQuestions(event.toolName, event.input);
    const question = questions?.length === 1 && !questions[0].multiSelect && questions[0].options.length >= 1 && questions[0].options.length <= MAX_BUTTONS && questions[0].options.every((option) => option.label.trim()) ? questions[0] : null;
    const name = plain(bot.name);
    if (questions && !question) { const asked = redactSecrets(questions[0].question).text; await this.post(channelId, `**${name}** asks:\n${block(asked.length > APPROVAL_TEXT ? `${asked.slice(0, APPROVAL_TEXT)}…` : asked)}\nAnswer in Trace: this question’s choices can’t be shown as buttons.`, []).catch(() => null); return; }
    const tool = event.tool ?? event.toolName;
    // All it was given (toolRequest): a summary could leave out the very part that matters. agy's tools of a server are its `call_mcp_tool`, with the server, the tool and its arguments.
    const whole = question ? '' : toolRequest(bot.engine === 'claude' ? tool : event.toolName, event.input, bot.engine === 'claude');
    // What the message could not show whole: any agent's request for more than it names (an added agent's too, in a routine), Codex's edit whose files it did not name, or Gemini's that names nothing.
    const unsaid = question ? null : event.beyond ? 'asks for more than one command or edit in its folder (another folder, the network or other access)' : !(bot.engine === 'codex' || bot.engine === 'gemini') ? null : event.toolName === 'File changes' && !whole ? 'wants to edit files, but did not say which files' : bot.engine === 'gemini' && !whole ? `wants to use **${plain(event.toolName)}**, but did not say what for` : null;
    if (unsaid) { await this.post(channelId, `**${name}** ${unsaid}. Answer in Trace.`, []).catch(() => null); return; }
    const summary = redactSecrets(question ? question.question : whole || event.description).text; const described = question ? '' : redactSecrets(event.description).text.trim();
    const tooLong = async () => { await this.post(channelId, `**${name}** wants to use **${plain(event.toolName)}**, with ${summary.length.toLocaleString('en')} characters that are too long to show here. Answer in Trace.`, []).catch(() => null); };
    if (summary.length > APPROVAL_TEXT) return tooLong();
    // By its name alone, as Discord is told no path; one outside the bot's own is `beyond`, above.
    const where = question || !event.folders?.length ? '' : `\nIn the folder ${event.folders.map((folder) => `\`${path.basename(folder).replaceAll('`', '')}\``).join(', ')}, inside its own.`;
    const only = question ? '' : event.toolName === 'File changes' ? '\nOnly the files are named here, not what changes in them.' : bot.engine === 'claude' && ['Edit', 'Write', 'MultiEdit'].includes(tool) ? '\nOnly the file is named here; Trace shows the change.' : '';
    const content = question ? `**${name}** asks:\n${block(summary)}` : `**${name}** wants to use **${plain(event.toolName)}**:\n${block(summary)}${described && described !== summary ? `\n${described.slice(0, 300)}` : ''}${where}${only}`;
    // With its reason and folder, and the line that later says how it went: a message Discord refuses would leave the owner untold.
    if (content.length > DISCORD_MAX - 150) return tooLong();
    const nonce = randomBytes(16).toString('hex'); const id = (choice: string) => `ap:${nonce}:${choice}`;
    // Claude's alone: Codex's would be "this command, for the session", so it would run unasked in later turns from here; Gemini stays at Ask.
    const edits = event.canAllowEdits && bot.engine !== 'codex' && bot.engine !== 'gemini' && bot.permissions !== undefined && bot.permissions !== 'ask';
    const buttons = question ? question.options.map((option, index) => ({ type: COMPONENT.BUTTON, style: BUTTON_STYLE.PRIMARY, label: option.label.slice(0, MAX_LABEL), custom_id: id(String(index)) }))
      : [{ type: COMPONENT.BUTTON, style: BUTTON_STYLE.SUCCESS, label: 'Yes', custom_id: id('y') }, { type: COMPONENT.BUTTON, style: BUTTON_STYLE.DANGER, label: 'No', custom_id: id('n') }, ...(edits ? [{ type: COMPONENT.BUTTON, style: BUTTON_STYLE.SECONDARY, label: 'Yes, and allow edits for this chat', custom_id: id('e') }] : [])];
    const minutes = approvalMinutes(bot.discord);
    const approval: Approval = { botId: bot.id, bot: bot.name, sessionId, runId, requestId: event.requestId, channelId, messageId: null, content: `${content}\nAnswer within ${minutes} minutes, or it counts as No.`, what: `${event.toolName}: ${summary}`.slice(0, 120), minutes, options: question ? question.options.map((option) => option.label) : null, question: question?.question ?? null, timer: null, settled: false, edits: !question && edits };
    this.approvals.set(nonce, approval); this.byRequest.set(`${sessionId}:${event.requestId}`, nonce);
    // Time awake only: a computer that slept on the question asks on for what was left of it, as nobody could press a button meanwhile.
    approval.timer = new AwakeTimer(this.host.timing?.approvalMs?.(minutes) ?? minutes * 60_000, () => void this.expire(nonce).catch(() => {}));
    const posted = await this.post(channelId, approval.content, [{ type: COMPONENT.ACTION_ROW, components: buttons }]).catch(() => null);
    if (!posted) { this.forget(nonce); return; }
    approval.messageId = posted;
    // Kept, so a Trace that restarts says it can no longer be answered here.
    if (!approval.settled) { try { this.port.setPending((list) => [...list, { channel: channelId, message: posted, content: approval.content }].slice(-50)); } catch { /* Not kept: a restart leaves its buttons. */ } }
    // Answered in Trace while it was being posted: said so at once.
    else await this.edit(approval, 'Answered in Trace.');
  }
  private async post(channelId: string, content: string, components: unknown[]): Promise<string | null> {
    const made = await this.port.rest.request<{ id: string }>('POST', `/channels/${channelId}/messages`, { content, components, allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS });
    return made?.id ?? null;
  }
  /** The approval's message with its buttons taken off and how it ended. */
  private edit(approval: Approval, outcome: string) {
    if (!approval.messageId) return Promise.resolve(); return this.port.rest.request('PATCH', `/channels/${approval.channelId}/messages/${approval.messageId}`, { content: `${approval.content}\n\n${outcome}`, components: [], allowed_mentions: { parse: [] } }).then(() => {}, () => {});
  }
  private forget(nonce: string) {
    const approval = this.approvals.get(nonce); if (!approval) return null; approval.timer?.clear(); this.approvals.delete(nonce); this.byRequest.delete(`${approval.sessionId}:${approval.requestId}`);
    if (approval.messageId) { const message = approval.messageId; try { this.port.setPending((list) => list.filter((item) => item.message !== message)); } catch { /* Said at the next start instead. */ } }
    return approval;
  }
  /** Answered in Trace (or the chat ended): the message says so and its buttons go. */
  private settled(sessionId: string, requestId: string) {
    const nonce = this.byRequest.get(`${sessionId}:${requestId}`); if (!nonce) return; const approval = this.forget(nonce); if (!approval) return;
    approval.settled = true; void this.edit(approval, 'Answered in Trace.');
  }
  /** Nobody answered in time: No, as the owner decided. */
  private async expire(nonce: string) {
    const approval = this.forget(nonce); if (!approval) return;
    try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, false); } catch { await this.edit(approval, 'Answered in Trace.'); return; }
    await this.edit(approval, `No answer in ${approval.minutes} min, so I said no.`);
    this.host.notify('Declined: no answer from Discord', `${approval.bot}: ${approval.what}`);
  }
  /**
   * A button pressed (INTERACTION_CREATE, a message component): only an owner's press in the approval's channel answers it,
   * once, with a choice its message offered. The answer is given first, then the message is updated within Discord's 3
   * seconds (type 7, buttons removed) to say how it went; anyone else is told, only to them (ephemeral), that only the owner can answer.
   */
  async interaction(data: unknown) {
    const item = (data ?? {}) as { id?: string; token?: string; type?: number; guild_id?: string; channel_id?: string; member?: { user?: { id: string } }; user?: { id: string }; data?: { custom_id?: string } };
    if (item.type !== INTERACTION.MESSAGE_COMPONENT || !item.id || !item.token || !/^\d{15,21}$/.test(item.id) || !INTERACTION_TOKEN.test(item.token)) return;
    const respond = (body: unknown) => this.port.rest.request('POST', `/interactions/${item.id}/${item.token}/callback`, body).catch(() => {});
    const only = (content: string) => respond({ type: INTERACTION.CHANNEL_MESSAGE, data: { content, flags: INTERACTION.EPHEMERAL, allowed_mentions: { parse: [] } } });
    const user = item.member?.user ?? item.user; const owner = user ? this.port.owners().find((entry) => entry.id === user.id) : undefined;
    const match = CUSTOM_ID.exec(item.data?.custom_id ?? ''); const approval = match ? this.approvals.get(match[1]) : undefined;
    if (!owner || item.guild_id !== this.port.guild()) { await only('Only the owner can answer.'); return; }
    // Only a choice its message offered: Yes, No or Allow edits on an approval, an option's number on a question.
    const choice = match?.[2]; const offered = approval && choice !== undefined && (approval.options ? /^\d$/.test(choice) && Number(choice) < approval.options.length : /^[yn]$/.test(choice) || choice === 'e' && approval.edits);
    if (!match || !approval || !offered || item.channel_id !== approval.channelId) { await only('This was answered already, or it waited too long.'); return; }
    this.forget(match[1]);
    const option = approval.options ? approval.options[Number(choice)] : undefined;
    const allow = choice !== 'n'; const answers = option !== undefined && approval.question ? { [approval.question]: option } : undefined;
    let outcome: string; let answered = false;
    // A question Codex did not wait on (codex-stream followUps): its answer is a message, which would start a turn at the
    // person's level. So the question is closed, and the choice goes as a turn from Discord, capped as any.
    const message = option !== undefined && approval.requestId.startsWith('codex-async-');
    try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, message ? false : allow, choice === 'e' || undefined, message ? undefined : answers); if (message) this.waiting.set(approval.botId, [...this.waiting.get(approval.botId) ?? [], { text: `My answer: ${option}`, images: [], author: owner.name, late: false, since: Date.now(), told: false }]); outcome = `${option !== undefined ? `Answered “${plain(option)}”` : choice === 'e' ? 'Approved, and edits allowed for this chat,' : allow ? 'Approved' : 'Declined'} by ${plain(owner.name)}, ${clock(this.port.now())}.`; answered = true; this.port.count('approval'); }
    catch (error) { outcome = error instanceof HubError && error.code === 'ANSWERED' ? 'Answered in Trace.' : `Not answered: ${why(error)}`; }
    await respond({ type: INTERACTION.UPDATE_MESSAGE, data: { content: `${approval.content}\n\n${outcome}`, components: [], allowed_mentions: { parse: [] } } });
    if (answered && message) void this.pump(approval.botId).catch(() => {});
    if (answered) this.host.notify(`${allow ? option !== undefined ? 'Answered' : 'Approved' : 'Declined'} from Discord`, `${approval.bot}: ${approval.what}${option !== undefined ? ` → ${option}` : ''}`);
  }

  /** How many owners' messages wait for this bot (its chat is busy, say), for its team's list. */
  waitingFor(botId: string) { return this.waiting.get(botId)?.length ?? 0; }

  // ---- Commands ----
  private async command(bot: TalkBot, command: DiscordCommand, late: boolean, by: string): Promise<string> {
    const name = plain(bot.name); const before = late ? `${AWAY} ` : '';
    try {
      if (command.kind === 'help') return this.help(bot);
      if (command.kind === 'status') return `${before}${this.host.status(bot.id)}\nMessages from Discord today: ${this.port.turnsToday(bot.id)} of ${DISCORD_TURNS_PER_DAY}.`;
      if (command.kind === 'team') return `${before}${this.host.team(bot.id)}`;
      if (command.kind === 'pause') { const after = await this.host.pause(bot.id, true); return `${before}${name} is paused: ${pausedWorkWords(after || undefined)}, and it runs nothing and takes no messages until you send resume.`; }
      if (command.kind === 'resume') { await this.host.pause(bot.id, false); return this.host.paused(bot.id) === 'team' ? `${before}${name} is resumed, but ${bot.team ? `its team, ${plain(bot.team.name)},` : 'its team'} is still paused. Resume the team on the Bots page in Trace, or on the phone.` : `${before}${name} is on again.`; }
      if (command.kind === 'resume-all') { await this.host.resumeAll(); return `${before}Every bot is on again.`; }
      if (command.kind === 'stop') return `${before}${this.stop(by)}`;
      if (command.kind !== 'run') return '';
      if (!command.routine) return (bot.routines ?? []).length ? `Run which? ${name}’s routines: ${bot.routines!.map(plain).join(', ')}. Send run and its name.` : `${name} has no routines.`;
      await this.host.run(bot.id, command.routine); return `${before}Running ${plain(command.routine)} now, at its own level. Its results come here as its Tell me says.`;
    } catch (error) { return `${before}Not done: ${why(error)}`; }
  }
  private help(bot: TalkBot) {
    const name = plain(bot.name); const talks = talksFromDiscord(bot.discord) && !this.refusal(bot);
    return [talks ? `Write to ${name} here and it answers here. It works at ${discordLevelWords(bot.engine, discordLevel(bot.discord, bot.permissions ?? 'ask', bot.engine))}.${bot.engine === 'claude' ? ' Trace’s safe commands (npm test, build and the like) are not allowed unasked while you can talk to it here.' : ''} An approval nobody answers counts as No after ${approvalMinutes(bot.discord)} minutes.` : `Messages here don’t go to ${name}${this.refusal(bot) ? '' : ' (Talk to this bot from Discord is off in its settings)'}.`,
      'Commands: **run** <routine> · **pause** · **resume** · **resume all** · **stop** (pauses every bot and stops what they are doing) · **status** · **team** (what each bot of its team is doing) · **help**',
      (bot.routines ?? []).length ? `Routines: ${bot.routines!.map(plain).join(', ')}.` : ''].filter(Boolean).join('\n');
  }
  /**
   * Stop: what waits for the bots is dropped, every approval posted here is answered No, then Pause all and the bots' work
   * stopped. A message on its way to a chat (the chat is starting, or has not said it took it) is stopped when it gets there.
   */
  private stop(by: string): string {
    for (const timer of this.retries.values()) clearTimeout(timer); this.retries.clear(); this.waiting.clear();
    for (const nonce of [...this.approvals.keys()]) { const approval = this.forget(nonce); if (!approval) continue; try { this.host.answer({ sessionId: approval.sessionId, runId: approval.runId }, approval.requestId, false); } catch { /* Answered or ended. */ } void this.edit(approval, 'Stopped from Discord, so I said no.'); }
    try { this.host.stop(by); } catch (error) { return `Not done: ${why(error)}`; }
    for (const turn of this.turns.values()) if (!turn.seen) turn.stopped = true;
    return `Stopped: every bot is paused and what they were doing was stopped. Send resume all to turn them back on.`;
  }

  /**
   * After a new session (READY, also after sleep or a lost connection): approval messages an earlier Trace left are said to be
   * answered in Trace; then each talking bot's channel is read for owner messages after the newest one taken, page by page
   * (100 a page), and the newest 20 are answered, oldest first, through the same checks as a live message, each marked as sent
   * while Trace was away; how many older ones were skipped is said. The newest message read becomes the one taken, so nothing
   * is read twice. A channel with none taken yet only notes its newest message, so history from before is never answered.
   */
  async catchUp(owner: (message: InboundMessage & { author?: { id: string; bot?: boolean }; webhook_id?: string }) => { id: string; name: string } | null) {
    const stale = [...this.stale.splice(0).map((item) => ({ item, said: 'Trace restarted' })), ...this.dropped.splice(0).map((item) => ({ item, said: 'Trace reconnected to Discord' }))];
    for (const { item, said } of stale) await this.port.rest.request('PATCH', `/channels/${item.channel}/messages/${item.message}`, { content: `${item.content}\n\n${said}: answer in Trace.`, components: [], allowed_mentions: { parse: [] } }).catch(() => {});
    if (stale.length) { const gone = new Set(stale.map(({ item }) => item.message)); try { this.port.setPending((list) => list.filter((item) => !gone.has(item.message))); } catch { /* Edited already; said again at the next start. */ } }
    await this.cutOff();
    for (const bot of this.port.bots()) {
      if (!talksFromDiscord(bot.discord)) continue; const channelId = this.port.channel(bot.id); if (!channelId) continue;
      // In the channel's lane, so a live message that comes meanwhile is taken after these (and one among them only once).
      const work = async () => {
        const after = this.port.seen(channelId);
        if (!after) { const latest = await this.port.rest.request<{ id: string }[]>('GET', `/channels/${channelId}/messages?limit=1`).catch(() => []); if (latest?.[0]?.id) this.port.setSeen(channelId, latest[0].id); return; }
        const read: (InboundMessage & { author?: { id: string; bot?: boolean }; webhook_id?: string })[] = []; let cursor = after;
        for (let page = 0; page < CATCH_UP_PAGES; page++) {
          const list = await this.port.rest.request<typeof read>('GET', `/channels/${channelId}/messages?after=${cursor}&limit=100`).catch(() => null); if (!list?.length) break;
          read.push(...list); cursor = newest(list.map((message) => message.id)) ?? cursor; if (list.length < 100) break;
        }
        const mine = read.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).flatMap((message) => { const author = owner(message); return author ? [{ message: { ...message, channel_id: channelId }, author }] : []; });
        const answered = mine.slice(-CATCH_UP_MAX); const skipped = mine.length - answered.length;
        if (skipped) await this.port.reply(bot.id, `${AWAY} ${skipped} older ${skipped === 1 ? 'message was' : 'messages were'} not answered; only the newest ${CATCH_UP_MAX} were. Send again what still matters.`);
        for (const { message, author } of answered) await this.take(bot.id, message, author, true);
        // Everything read counts as taken, an older owner's message skipped or someone else's included.
        const last = newest(read.map((message) => message.id)); if (last) this.port.setSeen(channelId, last);
      };
      const lane = this.lanes.get(channelId) ?? Promise.resolve(); const next = lane.then(work, work); this.lanes.set(channelId, next.catch(() => {})); await next.catch(() => {});
    }
  }
}

/** A picture or file from Discord's file hosts: no Trace credential sent, no redirect followed, at most `max` bytes read in `ms`. */
export async function download(url: string, max: number, ms: number): Promise<Uint8Array> {
  if (!imageHostAllowed(url)) throw new Error('Not a Discord file address.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(ms) }); if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get('content-length') ?? 0) > max) throw new Error('Too large.');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > max) { await reader.cancel().catch(() => {}); throw new Error('Too large.'); } chunks.push(value); }
  return Buffer.concat(chunks);
}
