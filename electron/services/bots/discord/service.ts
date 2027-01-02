import { randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { APP_FLAGS, DISCORD_API, laterId, takenType, CATEGORY_NAME, channelForms, channelNames, CHANNEL_TYPES, codesIn, DEVELOPER_PORTAL, DISCORD_INTENTS, discordMessages, gatewayAllowed, inviteUrl, MAX_OWNERS, MEMBER_ALLOW, MESSAGE_FLAGS, PAIRING_MS, PAIRING_TRIES, PERMISSIONS, SNOWFLAKE, TOKEN_SHAPE, type DiscordView } from '../../../../shared/bot-discord';
import { HubError } from '../../cli/engine-adapter';
import type { SecretCipher } from '../../remote/screen-sharing';
import { DiscordGateway, type GatewayOptions } from './gateway';
import { DiscordError, DiscordRest } from './rest';
import { DiscordStore, EMPTY_STATE, type DiscordPost, type DiscordState } from './store';
import { DiscordTalk, teamed, type Attachment, type LiveMessage, type TalkBot, type TalkHost } from './talk';
import { OWN_TEAM } from '../../../../shared/bot-teams';
import type { ChatEvent } from '../../../../shared/chat';

/**
 * Discord for bots, one way (docs/bots.md, section 18): the token (checked, then kept encrypted), the Gateway connection,
 * the one server it is locked to (any other is left), pairing owners with a code typed in that server, a private "Trace"
 * category with one channel per bot whose Post to Discord is on (only the bot and the owners see them), and posting bots'
 * news there. Owners' messages in a bot's channel go to that bot, and its approvals come back as buttons (talk.ts, section
 * 19); other messages are read only to pair, and counted.
 */
export interface DiscordHost {
  version: string; cipher?: SecretCipher;
  /** Every bot, with its Discord choices (null: Post to Discord is off), and what talking to it needs (its agent, level, chat, routines). */
  bots(): TalkBot[];
  /** Turns a bot's Post to Discord off (its channel was deleted in Discord). */
  switchOff(botId: string): void;
  /** A desktop notification (Settings → Desktop notifications). */
  notify(title: string, body: string): void;
  /** Discord's state changed: the window reads it again. */
  changed(): void;
  /** Opens a web page in the browser. */
  open(url: string): Promise<void> | void;
  /** Tests and screenshots: a stand-in Discord (its Gateway at ws://127.0.0.1 is then allowed too). */
  api?: string; fetch?: typeof fetch; gateway?: GatewayOptions; now?: () => Date;
  /** Tests: how often counted messages are written, and owners checked. */
  flushMs?: number; ownersMs?: number;
  /** Talking to bots from Discord (talk.ts): the bots and their chats. None: owners' messages are only counted. */
  talk?: TalkHost;
}
export const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('discord-status') }).strict(),
  z.object({ action: z.literal('discord-connect'), token: z.string().max(400) }).strict(),
  z.object({ action: z.literal('discord-invite') }).strict(), z.object({ action: z.literal('discord-portal') }).strict(),
  z.object({ action: z.literal('discord-pair') }).strict(), z.object({ action: z.literal('discord-pair-cancel') }).strict(),
  z.object({ action: z.literal('discord-owner-remove'), id: z.string().regex(SNOWFLAKE) }).strict(),
  z.object({ action: z.literal('discord-test'), botId: z.uuid() }).strict(),
  z.object({ action: z.literal('discord-retry') }).strict(), z.object({ action: z.literal('discord-disconnect') }).strict(), z.object({ action: z.literal('discord-talk-notice') }).strict(),
]);
/** A day's Gateway sessions Trace starts at most: Discord allows 1,000 IDENTIFY calls a day, and going past them resets the token. */
export const IDENTIFY_PER_DAY = 100;
/** Messages to one bot's channel in a clock hour, at most; past them one note, then nothing until the hour rolls. */
export const POSTS_PER_HOUR = 30; export const TEST_GAP_MS = 5000;
/** A webhook's token as Discord makes them (it goes into an address), and how long Trace waits for one to be deleted. */
const HOOK_NAME = 'Trace'; type Hook = { id?: string; type?: number; name?: string | null; token?: string; user?: { id: string } };
const POST_TOKEN = /^[\w-]{20,200}$/; const DROP_MS = 5000;
/** Counted messages are written at most this often; owners are checked (still in the server, their names) this often. */
export const FLUSH_MS = 30_000; export const OWNERS_MS = 60 * 60_000;
type Guild = { id: string; name: string; joined_at?: string; unavailable?: boolean };
type Author = { id: string; username?: string; global_name?: string | null; bot?: boolean };
type Message = { id: string; channel_id: string; guild_id?: string; webhook_id?: string; content?: string; author?: Author; attachments?: Attachment[]; type?: number; timestamp?: string };
type Channel = { id: string; name: string; type: number; parent_id?: string | null };
type Overwrite = { id: string; type: 0 | 1; allow: string; deny: string };
/** Markdown's marks in a name, so a routine called *x* is not bold. */
const plain = (text: string) => text.replace(/[\\*_~`|>]/g, '\\$&');
const today = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const nameOf = (author: Author, nick?: string | null) => (nick || author.global_name || author.username || 'Owner').slice(0, 100);
const forbidden = (error: unknown) => error instanceof DiscordError && error.status === 403;
/** A post that failed part of the way: how many of its messages went first. */
class PostError extends Error { constructor(readonly cause: unknown, readonly sent: number, readonly total: number) { super(cause instanceof Error ? cause.message : 'Discord did not take it.'); } }

export class DiscordService {
  readonly store: DiscordStore; private rest: DiscordRest; private gateway: DiscordGateway | null = null;
  /** The token while one is kept: in memory only, decrypted when Trace starts or it is saved. */
  private token: string | null = null; private gatewayUrl: string | null = null;
  private phase: 'off' | 'connecting' | 'ready' | 'away' | 'stopped' = 'off'; private problem: string | null = null; private warning: string | null = null;
  /** The warning a 403 set (a missing permission): Try again takes it away with the routes Discord refused. */
  private refusal: string | null = null;
  /** Each connect's number: one begun before another (Try again, a new token, Disconnect) writes nothing when it ends. */
  private generation = 0; private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** discord.json could not be read: nothing is written over it, and Settings says so. */
  private unreadable = false;
  private pairing: { code: string; expiresAt: number; tries: number; heard: boolean } | null = null;
  /**
   * While no server is locked: the servers READY listed (until each has come in) and the ones the bot is in. One alone is
   * locked; with several, none is chosen by itself: the server the owner types the pairing code in is.
   */
  private expected: Set<string> | null = null; private candidates: Guild[] = []; private leaving = new Set<string>();
  private syncing: Promise<void> | null = null; private syncAgain = false;
  /** Posting addresses, read (and decrypted) once; null until then. */
  private kept: Record<string, DiscordPost | null> | null = null;
  private lanes = new Map<string, Promise<unknown>>(); private hour = { start: -1, counts: new Map<string, number>(), over: new Set<string>() }; private tests = new Map<string, number>();
  /** Messages counted since the last write (written on a timer, not at each message). */
  private counted = { ignored: 0, owner: 0 }; private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private ownersTimer: ReturnType<typeof setInterval> | null = null;
  /** What was already told on the desktop (a channel Trace cannot post in, a post cut short), so each is told once. */
  private told = new Set<string>();
  private now: () => Date;
  /** Owners' messages to bots, commands and approval buttons (section 19), when Trace gives the bots' side. */
  readonly talk: DiscordTalk | null;
  constructor(root: string, private host: DiscordHost) {
    this.now = host.now ?? (() => new Date()); this.store = new DiscordStore(root, host.cipher);
    this.rest = new DiscordRest(() => this.token, { base: host.api, fetch: host.fetch, version: host.version });
    this.talk = host.talk ? new DiscordTalk({ rest: this.rest, bots: () => this.host.bots(), now: () => this.now(), channel: (botId) => this.state().channels[botId]?.id ?? null, guild: () => this.state().guild?.id ?? null, owners: () => this.state().owners,
      reply: (botId, text, into) => this.post(botId, text, false, false, into), live: () => this.state().live, setLive: (change) => { if (this.token) this.set((now) => ({ ...now, live: change(now.live).slice(-50) })); }, seen: (channelId) => this.state().seen[channelId] ?? null,
      setSeen: (channelId, id) => this.set((now) => laterId(id, now.seen[channelId]) ? { ...now, seen: { ...now.seen, [channelId]: id } } : now),
      turnsToday: (botId) => this.today().turns[botId] ?? 0, count: (kind, botId) => this.countToday(kind, botId),
      pending: () => this.state().pending, setPending: (change) => this.set((now) => ({ ...now, pending: change(now.pending) })) }, host.talk) : null;
    // Those who used Discord before talking came (channels made, no notice noted yet) are told once that it is on.
    try { if (this.store.hasToken()) { const state = this.store.state(); if (state.talkNotice === undefined) this.store.update((now) => ({ ...now, talkNotice: Object.keys(now.channels).length ? 'due' : 'seen' })); } } catch { /* Unreadable: nothing to tell. */ }
  }
  /** Today's turns and approvals from Discord (a new day of this computer's clock starts at none). */
  private today() { const day = today(this.now()); const saved = this.state().today; return saved.day === day ? saved : { day, turns: {} as Record<string, number>, approvals: 0 }; }
  private countToday(kind: 'turn' | 'approval', botId?: string) {
    const was = this.today(); const next = kind === 'turn' && botId ? { ...was, turns: { ...was.turns, [botId]: (was.turns[botId] ?? 0) + 1 } } : kind === 'approval' ? { ...was, approvals: was.approvals + 1 } : was;
    this.set((now) => ({ ...now, today: next })); this.host.changed();
  }
  /** A bot chat's event (main.ts): turns from Discord end with their reply, and approvals go to and from Discord. */
  chatEvent(sessionId: string, runId: string, event: ChatEvent) { if (this.token && this.phase !== 'stopped') this.talk?.chatEvent(sessionId, runId, event); }
  /** How many owners' messages wait for a bot here, for its team's list (BotService.looks). */
  waiting(botId: string): number { return this.talk?.waitingFor(botId) ?? 0; }
  private state(): DiscordState { try { const state = this.store.state(); this.unreadable = false; return state; } catch { this.unreadable = true; return EMPTY_STATE(); } }
  private set(change: (state: DiscordState) => DiscordState) { try { this.store.update(change); } catch { this.unreadable = true; } }
  private local() { return Boolean(this.host.api); }

  /** At Trace's start: connects with the saved token, if there is one. */
  start() {
    const saved = this.store.token(); if (!saved) return;
    if ('lost' in saved) { this.stopWith('The saved Discord bot token can’t be read on this computer (its keychain changed). Replace the token.'); return; }
    this.token = saved.token; void this.connect().catch(() => {});
  }
  /** The connection ends; counted messages are written; a connect under way is let go (its generation passes). */
  close() {
    this.generation++; if (this.retryTimer) clearTimeout(this.retryTimer); this.retryTimer = null; this.gateway?.stop(); this.gateway = null;
    if (this.ownersTimer) clearInterval(this.ownersTimer); this.ownersTimer = null; this.flush(); this.talk?.close();
  }
  private stopWith(problem: string) { this.phase = 'stopped'; this.problem = problem; this.gateway?.stop(); this.host.changed(); }
  /** Once per key (until `untell`): a desktop notification. */
  private tell(key: string, title: string, body: string) { if (this.told.has(key)) return; this.told.add(key); this.host.notify(title, body); }

  /** Checks the app (Public Bot off), finds the Gateway, and connects; a refusal stops with what to do. */
  private async connect() {
    const generation = ++this.generation; if (this.retryTimer) clearTimeout(this.retryTimer); this.retryTimer = null;
    this.phase = 'connecting'; this.problem = null; this.host.changed();
    try {
      const [user, app] = await Promise.all([this.rest.request<{ id: string; username: string }>('GET', '/users/@me'), this.rest.request<{ id: string; bot_public?: boolean; flags?: number }>('GET', '/applications/@me')]);
      if (generation !== this.generation) return;
      if (app.bot_public) { this.stopWith('Public Bot is on, so anyone with the link could add this bot to their server. In the Developer Portal, open your Trace app → Bot, turn Public Bot off, save, then choose Try again.'); return; }
      this.warning = this.contentWarning(app.flags);
      this.set((state) => ({ ...state, appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) } }));
      const found = await this.rest.request<{ url: string; session_start_limit?: { remaining: number; reset_after: number } }>('GET', '/gateway/bot');
      if (generation !== this.generation) return;
      if (found.session_start_limit && found.session_start_limit.remaining < 5) { this.stopWith(`Discord allows few new connections now. Choose Try again after ${new Date(this.now().getTime() + found.session_start_limit.reset_after).toLocaleTimeString()}.`); return; }
      if (!gatewayAllowed(found.url, this.local())) { this.stopWith('Discord gave a Gateway address that is not on discord.gg, so Trace did not connect. Choose Try again later.'); return; }
      this.gatewayUrl = found.url;
      this.gateway?.stop(); this.gateway = new DiscordGateway({ token: () => this.token, intents: DISCORD_INTENTS, url: () => this.gatewayUrl ?? 'wss://gateway.discord.gg', allowed: (url) => gatewayAllowed(url, this.local()),
        dispatch: (event, data) => this.dispatch(event, data), state: (state, detail) => this.gatewayState(state, detail), fatal: (_code, message) => { this.stopWith(message); this.host.notify('Discord stopped', message); }, identify: () => this.identify() }, this.host.gateway);
      this.gateway.start();
      if (!this.ownersTimer) { this.ownersTimer = setInterval(() => void this.checkOwners().catch(() => {}), this.host.ownersMs ?? OWNERS_MS); this.ownersTimer.unref?.(); }
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof DiscordError && (error.status === 401 || error.status === 403)) { this.stopWith(error.status === 401 ? error.message : 'Discord refused Trace’s bot. Replace the token in Settings → Discord.'); return; }
      this.phase = 'away'; this.problem = error instanceof Error ? error.message : 'Trace could not reach Discord.'; this.host.changed();
      // Not reached (offline): tried again in a minute, once; Try again or a new token replaces this wait.
      this.retryTimer = setTimeout(() => { this.retryTimer = null; if (generation === this.generation && this.token && this.phase === 'away') void this.connect().catch(() => {}); }, 60_000); this.retryTimer.unref?.();
    }
  }
  private contentWarning(flags = 0) { return flags & (APP_FLAGS.GATEWAY_MESSAGE_CONTENT | APP_FLAGS.GATEWAY_MESSAGE_CONTENT_LIMITED) ? null : 'Message Content Intent looks off. Turn it on in the Developer Portal (your Trace app → Bot), or Discord refuses the connection.'; }
  private gatewayState(state: 'connecting' | 'ready' | 'away', detail?: string) { if (this.phase === 'stopped') return; this.phase = state === 'ready' ? 'ready' : state === 'away' ? 'away' : this.phase === 'ready' || this.phase === 'away' ? 'away' : 'connecting'; this.problem = state === 'away' ? detail ?? null : null; this.host.changed(); }
  /** The day's sessions, in discord-identify.json, kept across restarts and Disconnect: refused past 100, well under Discord's 1,000. */
  private identify(): string | null {
    const day = today(this.now()); const saved = this.store.identify();
    if (!saved) return 'Trace could not read discord-identify.json, so it cannot count today’s Discord connections. Check that Trace’s storage folder can be read.';
    const count = saved.day === day ? saved.count : 0;
    if (count >= IDENTIFY_PER_DAY) return `Trace connected to Discord ${IDENTIFY_PER_DAY} times today, so it waits until tomorrow (Discord resets a bot’s token past 1,000 a day). Choose Try again tomorrow.`;
    try { this.store.setIdentify({ day, count: count + 1 }); } catch { return 'Trace could not write discord-identify.json, so it cannot count today’s Discord connections. Check that Trace’s storage folder can be written.'; }
    return null;
  }

  // ---- Gateway events ----
  private dispatch(event: string, data: unknown) {
    try {
      if (event === 'READY') this.ready(data as { user?: { id: string; username: string }; guilds?: { id: string }[] });
      else if (event === 'GUILD_CREATE') this.guildCreate(data as Guild);
      else if (event === 'GUILD_DELETE') this.guildDelete(data as Guild);
      else if (event === 'CHANNEL_DELETE') this.channelDelete(data as Channel & { guild_id?: string });
      else if (event === 'CHANNEL_UPDATE') this.channelUpdate(data as Channel);
      else if (event === 'MESSAGE_CREATE') void this.message(data as Message).catch(() => {});
      else if (event === 'INTERACTION_CREATE') void this.talk?.interaction(data).catch(() => {});
    } catch { /* One event never stops the connection. */ }
  }
  private ready(data: { user?: { id: string; username: string }; guilds?: { id: string }[] }) {
    if (data.user) this.set((state) => ({ ...state, bot: { id: data.user!.id, name: data.user!.username.slice(0, 100) } }));
    const ids = (data.guilds ?? []).map((guild) => guild.id); const locked = this.state().guild;
    if (locked && !ids.includes(locked.id)) this.lost(`Trace’s Discord bot is no longer in ${locked.name}. Invite it again from Settings → Discord.`);
    this.expected = new Set(ids); this.candidates = [];
    this.host.changed(); this.sync(); void this.checkOwners().catch(() => {});
    // A new session (not a resume, which Discord replays): owners' messages sent to bots while Trace was away are read now.
    if (locked && ids.includes(locked.id)) void this.talk?.catchUp((message) => { const author = message.author; if (message.webhook_id || !author || author.bot || author.id === this.state().bot?.id || !takenType(message.type)) return null; return this.state().owners.find((item) => item.id === author.id) ?? null; }).catch(() => {});
  }
  /** The server it was locked to is gone (the bot was removed): the lock, its channels and owners are forgotten. */
  private lost(message: string) {
    this.pairing = null; this.set((state) => ({ ...state, guild: null, category: null, channels: {}, owners: [], access: {} })); this.host.notify('Discord', message); this.warning = message;
  }
  private guildCreate(guild: Guild) {
    if (guild.unavailable) return; const locked = this.state().guild;
    if (locked) { if (guild.id === locked.id) { if (guild.name !== locked.name) this.set((state) => ({ ...state, guild: { id: guild.id, name: guild.name.slice(0, 100) } })); this.host.changed(); this.sync(); } else void this.leave(guild); return; }
    this.candidates = [...this.candidates.filter((item) => item.id !== guild.id), { id: guild.id, name: guild.name.slice(0, 100) }];
    // While READY's servers still come in, wait for all of them.
    if (this.expected && [...this.expected].some((id) => !this.candidates.some((item) => item.id === id))) { this.host.changed(); return; }
    this.expected = null; this.decide();
  }
  /** One server and none locked: it is the one. Several: none is chosen by itself; a pairing code waits, and the server it is typed in is chosen. */
  private decide() {
    if (this.state().guild || !this.candidates.length) return;
    if (this.candidates.length === 1) { this.lock(this.candidates[0]); return; }
    if (!this.livePairing() && this.state().owners.length < MAX_OWNERS) this.newPairing();
    this.host.changed();
  }
  private lock(guild: Guild) {
    this.set((state) => ({ ...state, guild: { id: guild.id, name: guild.name.slice(0, 100) } })); if (!this.unreadable) this.warning = null;
    for (const other of this.candidates) if (other.id !== guild.id) void this.leave(other);
    this.candidates = []; if (!this.state().owners.length && !this.livePairing()) this.newPairing();
    this.host.changed(); this.sync();
  }
  /** Trace's bot stays in one server: any other is left at once, and the person told. */
  private async leave(guild: Guild) {
    if (this.leaving.has(guild.id)) return; this.leaving.add(guild.id);
    try { await this.rest.request('DELETE', `/users/@me/guilds/${guild.id}`); const home = this.state().guild?.name ?? 'your server'; this.host.notify('Trace’s Discord bot left a server', `It was added to ${guild.name || 'another server'}, and left it: it posts only in ${home}, the server you set it up in.`); }
    catch { /* Tried again when it is seen next. */ } finally { this.leaving.delete(guild.id); }
  }
  private guildDelete(guild: Guild) {
    this.candidates = this.candidates.filter((item) => item.id !== guild.id);
    const locked = this.state().guild; if (guild.unavailable || !locked || guild.id !== locked.id) { this.host.changed(); return; }
    this.lost(`Trace’s Discord bot was removed from ${locked.name}. Invite it again from Settings → Discord.`); this.host.changed();
  }
  private channelDelete(channel: Channel & { guild_id?: string }) {
    const state = this.state(); if (channel.id === state.category) { this.set((now) => { const access = { ...now.access }; delete access[channel.id]; return { ...now, category: null, access }; }); return; }
    const botId = Object.keys(state.channels).find((key) => state.channels[key].id === channel.id); if (botId) this.channelGone(botId, state.channels[botId].name);
  }
  private channelUpdate(channel: Channel) { const state = this.state(); const botId = Object.keys(state.channels).find((key) => state.channels[key].id === channel.id); if (botId && channel.name && channel.name !== state.channels[botId].name) { this.set((now) => ({ ...now, channels: { ...now.channels, [botId]: { ...now.channels[botId], name: channel.name.slice(0, 100) } } })); this.host.changed(); } }
  /** A bot's channel is gone in Discord: its Post to Discord turns off, with a note, rather than Trace making it again against the person's delete. */
  private channelGone(botId: string, name: string) {
    const bot = this.host.bots().find((item) => item.id === botId); const note = `Its channel #${name} was deleted in Discord, so Post to Discord was turned off. Turn it on again for a new channel.`;
    this.set((state) => { const channels = { ...state.channels }; const access = { ...state.access }; const seen = { ...state.seen }; delete access[state.channels[botId]?.id ?? '']; delete seen[state.channels[botId]?.id ?? '']; delete channels[botId]; return { ...state, channels, access, seen, notes: { ...state.notes, [botId]: note } }; });
    try { this.host.switchOff(botId); } catch { /* Its note still says it. */ }
    if (bot) this.host.notify(`${bot.name} stopped posting to Discord`, note); this.host.changed();
  }

  // ---- Pairing and owners ----
  private livePairing() { if (this.pairing && this.pairing.expiresAt <= this.now().getTime()) this.pairing = null; return this.pairing; }
  private newPairing() { this.pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expiresAt: this.now().getTime() + PAIRING_MS, tries: PAIRING_TRIES, heard: false }; }
  /**
   * A message in the locked server (or, while none is chosen, in one the bot is in). While a code waits, a message holding
   * exactly one six-digit number (codesIn: typed together or as shown) that is the code makes its author an owner (the code is used up, the message deleted
   * where Trace may, and that server chosen); any other message with six-digit numbers, one or several, is one wrong try,
   * so packing many guesses into one message gains nothing; the fifth cancels the code. Webhooks' and bots' messages are
   * never acted on. An owner's message in a bot's channel goes to that bot (talk.ts) before any code is looked for; an
   * owner's message anywhere else is counted, anyone else's as ignored.
   */
  private async message(message: Message) {
    const author = message.author; if (message.webhook_id || !author || author.bot) return; const state = this.state(); if (author.id === state.bot?.id) return;
    // Only an ordinary message or a reply: joins, pins, thread notices and the rest are not someone writing.
    if (!takenType(message.type)) return;
    if (!message.guild_id) { this.count('ignored'); return; }
    const locked = state.guild; const here = locked ? message.guild_id === locked.id : this.candidates.some((item) => item.id === message.guild_id); if (!here) return;
    // An owner's message in a bot's channel goes to that bot, or is a command (section 19), before any pairing code is looked for.
    const owner = locked ? state.owners.find((item) => item.id === author.id) : undefined; const botId = locked ? Object.keys(state.channels).find((key) => state.channels[key].id === message.channel_id) : undefined;
    if (owner && botId && this.talk) { await this.talk.inbound(botId, message, owner); return; }
    const pairing = this.livePairing(); const codes = codesIn(message.content ?? '');
    if (pairing && codes.length) {
      if (codes.length === 1 && same(codes[0], pairing.code)) { await this.pair(message, author, locked ? null : this.candidates.find((item) => item.id === message.guild_id)!); return; }
      pairing.tries--; if (pairing.tries <= 0) { this.pairing = null; this.warning = `Pairing was cancelled after ${PAIRING_TRIES} wrong codes. Make a new code in Settings → Discord.`; }
      this.host.changed(); return;
    }
    // No code in it: no try is lost, and Settings says that Trace read one, so the person knows that it reads the channel.
    if (pairing && !pairing.heard) { pairing.heard = true; this.host.changed(); }
    if (!locked) return;
    this.count(state.owners.some((item) => item.id === author.id) ? 'owner' : 'ignored');
  }
  private async pair(message: Message, author: Author, choose: Guild | null) {
    // The owner first, so choosing the server makes no new code.
    this.pairing = null; const name = nameOf(author);
    if (!this.state().owners.some((item) => item.id === author.id)) this.set((now) => ({ ...now, owners: [...now.owners, { id: author.id, name }].slice(0, MAX_OWNERS) }));
    if (choose) this.lock(choose); const server = this.state().guild?.name ?? 'your server';
    if (!this.unreadable) this.warning = null; this.host.changed(); this.host.notify('Discord paired', `${name} can now get bots’ news from Trace in ${server}.`);
    await this.rest.request('DELETE', `/channels/${message.channel_id}/messages/${message.id}`).catch(() => {});
    await this.rest.request('POST', `/channels/${message.channel_id}/messages`, { content: `Paired with Trace: ${plain(name)} is an owner. Bots post their news in the private ${CATEGORY_NAME} channels, which only the owners see.`, allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS }).catch(() => {});
    this.sync();
  }
  /** Counted in memory, written within 30 seconds (not at each message). */
  private count(kind: 'ignored' | 'owner') {
    this.counted[kind]++; if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(); }, this.host.flushMs ?? FLUSH_MS); this.flushTimer.unref?.();
  }
  /** Writes what was counted, and tells the window once. */
  flush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; } const { ignored, owner } = this.counted; if (!ignored && !owner) return;
    this.counted = { ignored: 0, owner: 0 }; this.set((now) => ({ ...now, ignored: now.ignored + ignored, ownerMessages: now.ownerMessages + owner })); this.host.changed();
  }
  /**
   * An owner leaves (removed in Settings, or no longer in the server): their access to the private channels goes at the next
   * sync. The last one gone: Trace posts nothing until an owner is paired again, and says so.
   */
  private removeOwner(id: string, why?: string) {
    const owner = this.state().owners.find((item) => item.id === id); if (!owner) return;
    this.set((state) => ({ ...state, owners: state.owners.filter((item) => item.id !== id) }));
    if (why) this.host.notify('Discord', why);
    if (!this.state().owners.length) this.warning = 'No owner is paired now, so Trace posts nothing to Discord. Choose Make a pairing code to add one.';
    this.host.changed(); this.sync();
  }
  /** Each owner still in the server, with their name as it is now (server nickname, else display name); one who left is removed. */
  private async checkOwners() {
    const state = this.state(); const guild = state.guild; if (!this.token || !guild || this.rest.halted) return;
    for (const owner of state.owners) {
      try {
        const member = await this.rest.request<{ nick?: string | null; user?: Author }>('GET', `/guilds/${guild.id}/members/${owner.id}`);
        const name = member.user ? nameOf(member.user, member.nick) : owner.name;
        if (name !== owner.name) { this.set((now) => ({ ...now, owners: now.owners.map((item) => item.id === owner.id ? { ...item, name } : item) })); this.host.changed(); }
      } catch (error) {
        if (error instanceof DiscordError && error.status === 404 && error.code === 10007) this.removeOwner(owner.id, `${owner.name} is no longer in ${guild.name}, so they are no longer an owner, and the bots’ channels are closed to them.`);
      }
    }
  }

  // ---- Channels ----
  /** Bots changed (saved, renamed, switched, deleted): their channels follow. */
  botsChanged() {
    const bots = this.host.bots(); const state = this.state();
    // A bot deleted: its channel is forgotten (left in Discord with its history). A switch turned on again: its note goes.
    const gone = Object.keys(state.channels).filter((key) => !bots.some((bot) => bot.id === key)); const cleared = Object.keys(state.notes).filter((key) => bots.find((bot) => bot.id === key)?.discord || !bots.some((bot) => bot.id === key));
    if (gone.length || cleared.length) this.set((now) => { const channels = { ...now.channels }; const notes = { ...now.notes }; const access = { ...now.access }; const seen = { ...now.seen }; for (const key of gone) { delete access[channels[key]?.id ?? '']; delete seen[channels[key]?.id ?? '']; delete channels[key]; } for (const key of cleared) delete notes[key]; return { ...now, channels, notes, access, seen }; });
    this.sync();
  }
  /** One sync at a time; one asked for meanwhile runs after it. */
  private sync() {
    if (this.syncing) { this.syncAgain = true; return; }
    this.syncing = this.syncChannels().catch(() => {}).then(() => this.syncPosts()).catch(() => {}).finally(() => { this.syncing = null; if (this.syncAgain) { this.syncAgain = false; this.sync(); } });
  }
  /** Waits for the channels to be in step (tests). */
  async settled() { while (this.syncing) await this.syncing; }
  /** A private channel's overwrites: @everyone may not see it; the bot and each owner may see, write and read its history. */
  private overwrites(guildId: string, owners: string[]): Overwrite[] {
    const bot = this.state().bot?.id; return [{ id: guildId, type: 0, allow: '0', deny: String(PERMISSIONS.VIEW_CHANNEL) }, ...[bot, ...owners].filter((id): id is string => Boolean(id)).map((id) => ({ id, type: 1 as const, allow: MEMBER_ALLOW, deny: '0' }))];
  }
  /**
   * The Trace category and one text channel per bot that posts: made when missing, private (made with their overwrites,
   * which Manage Channels allows), one of the same name under the category taken up so a reconnect does not make doubles,
   * renamed when the bot is (not when the person renamed it in Discord), and a bot whose channel was deleted while Trace was
   * closed turned off with a note. Then each private channel's owners follow the owners now (Edit and Delete Channel
   * Permission, which need Manage Roles). A 403 says which permission to check, once.
   */
  private async syncChannels() {
    const state = this.state(); const guild = state.guild; if (!this.token || !guild || this.rest.halted || this.unreadable) return;
    // No owner now: no channel is made, but those there are closed to the owners who left.
    if (!state.owners.length) { await this.syncAccess(guild); this.host.changed(); return; }
    const wanted = this.host.bots().filter((bot) => bot.discord); if (!wanted.length && !Object.keys(state.channels).length) return;
    let list: Channel[]; try { list = await this.rest.request<Channel[]>('GET', `/guilds/${guild.id}/channels`); } catch (error) { this.refused(error); this.cannot(error, guild.name); return; }
    // Deleted while Trace was away: turned off, and not made again in this pass (`wanted` was read before).
    const deleted = new Set<string>();
    for (const [botId, entry] of Object.entries(state.channels)) if (!list.some((channel) => channel.id === entry.id) && wanted.some((bot) => bot.id === botId)) { deleted.add(botId); this.channelGone(botId, entry.name); }
    const owners = state.owners.map((owner) => owner.id);
    let category = state.category && list.some((channel) => channel.id === state.category) ? state.category : list.find((channel) => channel.type === CHANNEL_TYPES.GUILD_CATEGORY && channel.name.toLowerCase() === CATEGORY_NAME.toLowerCase())?.id ?? null;
    // A bot with no channel on record whose channel is there all the same (it was removed and brought back with Undo, which
    // forgets the record; or discord.json was started again): a channel under Trace that no bot has, named one of the names
    // true of this bot, is taken up before any name is chosen, so it is neither left behind nor doubled, and gets no second welcome.
    if (category) for (const bot of wanted) {
      if (deleted.has(bot.id) || this.state().channels[bot.id]) continue;
      const taken = Object.values(this.state().channels).map((item) => item.id); const forms = channelForms({ name: bot.name, team: bot.team?.name ?? '' });
      const found = [forms.full, forms.bare, forms.old].map((name) => list.find((channel) => channel.type === CHANNEL_TYPES.GUILD_TEXT && channel.parent_id === category && channel.name === name && !taken.includes(channel.id))).find(Boolean);
      if (found) { if (category !== this.state().category) { const id = category; this.set((now) => ({ ...now, category: id })); } this.set((now) => ({ ...now, channels: { ...now.channels, [bot.id]: { id: found.id, name: found.name.slice(0, 100), slug: found.name.slice(0, 100) } } })); }
    }
    // Each channel's name (shared/bot-discord.ts channelNames): its team said once the server holds more than one, and one that exists kept while it is still true and tells its bot apart, so no rename is spent that is not needed.
    const names = channelNames(wanted.map((bot) => ({ id: bot.id, name: bot.name, teamKey: bot.team?.key ?? OWN_TEAM, team: bot.team?.name ?? '', ...(this.state().channels[bot.id] && !deleted.has(bot.id) ? { current: this.state().channels[bot.id].slug } : {}) })));
    for (const bot of wanted) {
      if (deleted.has(bot.id)) continue;
      const entry = this.state().channels[bot.id]; const slug = names.get(bot.id)!; const who = teamed(bot);
      try {
        if (entry) { if (entry.slug !== slug) { const renamed = await this.rest.request<Channel>('PATCH', `/channels/${entry.id}`, { name: slug }); this.set((now) => ({ ...now, channels: { ...now.channels, [bot.id]: { id: entry.id, name: renamed.name.slice(0, 100), slug } } })); } continue; }
        if (!category) { const made = await this.rest.request<Channel>('POST', `/guilds/${guild.id}/channels`, { name: CATEGORY_NAME, type: CHANNEL_TYPES.GUILD_CATEGORY, permission_overwrites: this.overwrites(guild.id, owners) }); category = made.id; list.push(made); const id = made.id; this.set((now) => ({ ...now, access: { ...now.access, [id]: owners } })); }
        if (category !== this.state().category) { const id = category; this.set((now) => ({ ...now, category: id })); }
        const taken = Object.values(this.state().channels).map((item) => item.id); const kept = list.find((channel) => channel.type === CHANNEL_TYPES.GUILD_TEXT && channel.parent_id === category && channel.name === slug && !taken.includes(channel.id));
        const channel = kept ?? await this.rest.request<Channel>('POST', `/guilds/${guild.id}/channels`, { name: slug, type: CHANNEL_TYPES.GUILD_TEXT, parent_id: category, topic: `${bot.team ? `${bot.name} (${bot.team.name})` : bot.name}: its alerts and results from Trace. Only the owners see this channel. Write here to talk to it; send help for commands.`, permission_overwrites: this.overwrites(guild.id, owners) });
        if (!kept) list.push(channel);
        this.set((now) => ({ ...now, channels: { ...now.channels, [bot.id]: { id: channel.id, name: channel.name.slice(0, 100), slug } }, ...(kept ? {} : { access: { ...now.access, [channel.id]: owners } }) }));
        if (!kept) await this.send(channel.id, `**${who}** posts here: its alerts, and its results if you choose so in its settings in Trace. Only the owners see this channel. Write here to talk to it, or send help for its commands.`, false).catch(() => {});
      } catch (error) { this.refused(error); if (this.cannot(error, guild.name)) break; }
    }
    await this.syncAccess(guild);
    this.host.changed();
  }
  /** Each private channel's overwrites as the owners are now: a channel not private yet (taken up, or made before) is made private. */
  private async syncAccess(guild: { id: string; name: string }) {
    const state = this.state(); const owners = state.owners.map((owner) => owner.id);
    const managed = [state.category, ...Object.values(state.channels).map((entry) => entry.id)].filter((id): id is string => Boolean(id));
    for (const channelId of managed) {
      const had = this.state().access[channelId];
      try {
        const add = had ? owners.filter((id) => !had.includes(id)) : null; const drop = had ? had.filter((id) => !owners.includes(id)) : [];
        if (!had) for (const overwrite of this.overwrites(guild.id, owners)) await this.rest.request('PUT', `/channels/${channelId}/permissions/${overwrite.id}`, { type: overwrite.type, allow: overwrite.allow, deny: overwrite.deny });
        for (const id of add ?? []) await this.rest.request('PUT', `/channels/${channelId}/permissions/${id}`, { type: 1, allow: MEMBER_ALLOW, deny: '0' });
        for (const id of drop) await this.rest.request('DELETE', `/channels/${channelId}/permissions/${id}`).catch((error: unknown) => { if (!(error instanceof DiscordError && error.status === 404)) throw error; });
        if (!had || add?.length || drop.length) this.set((now) => ({ ...now, access: { ...now.access, [channelId]: owners } }));
      } catch (error) { this.refused(error); if (this.cannot(error, guild.name, 'Manage Roles, to keep the bots’ channels private as owners change')) return; }
    }
  }
  /** A 403: the warning says which permission to check, and the desktop says it once. Whether it was one. */
  private cannot(error: unknown, server: string, what = 'Manage Channels') {
    if (!forbidden(error)) return false;
    this.warning = this.refusal = `Trace can’t make or change the bots’ channels in ${server}: check the bot’s permissions there (it needs ${what}). Invite it again with the link in Settings → Discord, then choose Try again.`;
    this.tell(`sync:${what}`, 'Trace can’t change its Discord channels', this.warning); return true;
  }

  // ---- Notices while Trace is closed (docs/bots.md, section 18.13) ----
  private posts(): Record<string, DiscordPost | null> { if (!this.kept) this.kept = this.store.posts(); return this.kept; }
  private setPost(botId: string, post: DiscordPost | null) { this.store.setPost(botId, post); this.kept = null; }
  private postUrl(post: DiscordPost) { return `${this.host.api ?? DISCORD_API}/webhooks/${post.id}/${post.token}`; }
  /**
   * One webhook in the channel of each bot with a routine that may run while Trace is closed: the background runner posts
   * its notices there, and never gets the bot token. One no longer needed is deleted in Discord, then forgotten.
   */
  private async syncPosts() {
    const state = this.state(); if (this.unreadable) return; const bots = this.host.bots(); const generation = this.generation;
    const needs = new Map(state.guild && state.owners.length ? bots.filter((bot) => bot.discord && bot.away && state.channels[bot.id]).map((bot) => [bot.id, state.channels[bot.id].id]) : []);
    for (const [botId, post] of Object.entries(this.posts())) if (!post) this.setPost(botId, null); else if (needs.get(botId) !== post.channel && await this.dropPost(post)) { if (generation !== this.generation) return; this.setPost(botId, null); }
    if (!this.token || this.rest.halted || !this.store.canEncrypt) return;
    for (const [botId, channel] of needs) {
      if (this.posts()[botId]) continue;
      try {
        const post = await this.makePost(channel);
        if (post) {
          // Disconnected (or connected anew) while Discord answered: nothing is kept for it. One that cannot be kept is not left behind either.
          if (generation !== this.generation) { await this.dropPost(post); return; }
          try { this.setPost(botId, post); } catch { await this.dropPost(post); return; }
        }
      } catch (error) { this.refused(error); if (this.cannot(error, state.guild!.name, 'Manage Webhooks, to say that a run ended while Trace was closed')) return; }
    }
  }
  /**
   * A channel's webhook: one Trace's bot already has there (its creation was not heard of, or a disconnect could not delete
   * it) is taken up and any others of its own are deleted; else one is made. Asked for once: when no clear answer came it
   * may be there all the same, so the channel is looked at again before another is made.
   */
  private async makePost(channel: string): Promise<DiscordPost | null> {
    const usable = (hook: Hook) => hook.id && SNOWFLAKE.test(hook.id) && hook.token && POST_TOKEN.test(hook.token) ? { channel, id: hook.id, token: hook.token } : null;
    for (let again = false; ; again = true) {
      const bot = this.state().bot?.id; const own = (await this.rest.request<Hook[]>('GET', `/channels/${channel}/webhooks`)).filter((hook) => hook.type === 1 && hook.name === HOOK_NAME && bot && hook.user?.id === bot);
      const kept = own.map(usable).find(Boolean) ?? null;
      for (const hook of own) if (hook.id && hook.id !== kept?.id) await this.rest.request('DELETE', `/webhooks/${hook.id}`).catch((error: unknown) => { if (!(error instanceof DiscordError && error.status === 404)) throw error; });
      if (kept) return kept;
      try { return usable(await this.rest.request<Hook>('POST', `/channels/${channel}/webhooks`, { name: HOOK_NAME }, true)); }
      catch (error) { if (again || !(error instanceof DiscordError) || error.status > 0 && error.status < 500) throw error; }
    }
  }
  /** Deletes a webhook in Discord with its own token, so also after the bot token was replaced or refused. Whether it is gone. */
  private async dropPost(post: DiscordPost): Promise<boolean> {
    try { const { status } = await (this.host.fetch ?? fetch)(this.postUrl(post), { method: 'DELETE', redirect: 'manual', signal: AbortSignal.timeout(DROP_MS) }); return status < 300 || status === 401 || status === 404; } catch { return false; }
  }
  /**
   * What the background runner may post of a routine's runs while Trace is closed, or null: Post to Discord off, no owner
   * paired, no address yet. Fixed words, never the answer. A run that ended well is told only when Trace will post its
   * answer (`every`: the routine's Tell me is Every run; or the bot posts whole answers).
   */
  away(botId: string, routine: string, every: boolean): { url: string; done?: string; failed: string } | null {
    const bot = this.host.bots().find((item) => item.id === botId); const state = this.state(); if (!this.token || !bot?.discord || !state.owners.length) return null;
    let post: DiscordPost | null | undefined; try { post = this.posts()[botId]; } catch { return null; } if (!post || post.channel !== state.channels[botId]?.id) return null;
    const what = `**${plain(routine)}**`; const who = plain(bot.name);
    return { url: this.postUrl(post), ...(every || bot.discord.full ? { done: `${who} finished ${what}. Its answer comes when Trace opens.` } : {}), failed: `${who} did not finish ${what}. Trace says why when it opens.` };
  }
  /** The runner was told a bot's posting address no longer works (its webhook was deleted in Discord): another is made. */
  awayGone(botId: string) { try { this.setPost(botId, null); } catch { return; } this.sync(); }

  // ---- Posting ----
  /**
   * One post to a channel: its messages in order (split at 2,000 characters; past three parts, a file), pinging no one, with
   * no link previews. `into`: the message that showed this reply while it was written becomes its first part; when that
   * fails, or something came below it (`anew`), all of it is posted and that message deleted, only once the reply is there.
   */
  private async send(channelId: string, text: string, silent: boolean, into?: LiveMessage) {
    const { messages, file } = discordMessages(text); const flags = MESSAGE_FLAGS.SUPPRESS_EMBEDS | (silent ? MESSAGE_FLAGS.SUPPRESS_NOTIFICATIONS : 0); let left = into;
    for (const [index, content] of messages.entries()) {
      const body = { content, allowed_mentions: { parse: [] }, flags };
      if (!index && left && !left.anew && await this.rest.request('PATCH', `/channels/${channelId}/messages/${left.message}`, body).then(() => true, () => false)) { left.done(); left = undefined; continue; }
      try {
        if (file && index === messages.length - 1) { const form = new FormData(); form.set('payload_json', JSON.stringify({ ...body, attachments: [{ id: 0, filename: 'result.md' }] })); form.set('files[0]', new Blob([file], { type: 'text/markdown' }), 'result.md'); await this.rest.request('POST', `/channels/${channelId}/messages`, form); }
        else await this.rest.request('POST', `/channels/${channelId}/messages`, body);
      } catch (error) { throw new PostError(error, index, messages.length); }
    }
    await left?.remove();
  }
  /**
   * Posts to a bot's channel when its Post to Discord is on, its channel is made and an owner is paired; quiet hours make it
   * silent (no push or sound) rather than held. One post at a time per bot, so a long one's parts stay together; at most 30
   * an hour per bot. Whether it was posted. Never throws.
   */
  private post(botId: string, text: string, silent: boolean, capped = true, into?: LiveMessage): Promise<boolean> {
    const lane = this.lanes.get(botId) ?? Promise.resolve(); const next = lane.then(() => this.postNow(botId, text, silent, capped, into), () => this.postNow(botId, text, silent, capped, into)); this.lanes.set(botId, next.catch(() => false)); return next;
  }
  /** `capped`: counts toward the 30 posts an hour (an answer to an owner's message does not: those are 60 a day at most). */
  private async postNow(botId: string, text: string, silent: boolean, capped = true, into?: LiveMessage): Promise<boolean> {
    if (!this.token || this.rest.halted || !text.trim()) return false; const state = this.state(); const entry = state.channels[botId]; if (!entry || !state.owners.length) return false;
    const hour = Math.floor(this.now().getTime() / 3_600_000); if (hour !== this.hour.start) this.hour = { start: hour, counts: new Map(), over: new Set() };
    const count = this.hour.counts.get(botId) ?? 0;
    if (capped && count >= POSTS_PER_HOUR) { if (!this.hour.over.has(botId)) { this.hour.over.add(botId); await this.send(entry.id, 'More this hour is on the Bots page in Trace.', true).catch(() => {}); } return false; }
    if (capped) this.hour.counts.set(botId, count + 1);
    try { await this.send(entry.id, text, silent, into); this.told.delete(`post:${botId}`); this.told.delete(`forbidden:${entry.id}`); return true; }
    catch (error) {
      const cause = error instanceof PostError ? error.cause : error; const sent = error instanceof PostError ? error.sent : 0; const total = error instanceof PostError ? error.total : 1;
      if (cause instanceof DiscordError && cause.status === 404 && cause.code === 10003) { this.channelGone(botId, entry.name); return false; }
      this.refused(cause); if (cause instanceof DiscordError && cause.status === 401) return false;
      const bot = this.host.bots().find((item) => item.id === botId)?.name ?? 'A bot';
      // Recorded where Settings shows it, and told once until a post to that channel goes through again.
      this.warning = forbidden(cause) ? this.refusal = `Trace can’t post in #${entry.name}: check the bot’s permissions there (View Channel and Send Messages), then choose Try again.`
        : `${bot}’s post to #${entry.name} ${sent ? `was cut short: ${sent} of its ${total} messages went` : 'did not go'} (${cause instanceof Error ? cause.message.replace(/\.$/, '') : 'Discord did not take it'}).`;
      this.tell(forbidden(cause) ? `forbidden:${entry.id}` : `post:${botId}`, forbidden(cause) ? `Trace can’t post in #${entry.name}` : `${bot}: a Discord post did not go`, this.warning); this.host.changed();
      return false;
    }
  }
  /** A 401 on any request: the token was revoked or reset; Trace stops and says to replace it. */
  private refused(error: unknown) { if (error instanceof DiscordError && error.status === 401 && this.phase !== 'stopped') { this.stopWith(error.message); this.host.notify('Discord stopped', error.message); } }
  private settingsOf(botId: string) { return this.host.bots().find((bot) => bot.id === botId)?.discord ?? null; }
  /** A run's alert (what Tell me told): skipped when it is only the run's summary and the bot posts whole answers anyway. */
  alert(botId: string, routine: string, text: string, silent: boolean, summary: boolean): Promise<boolean> {
    const settings = this.settingsOf(botId); if (!settings || summary && settings.full) return Promise.resolve(false);
    return this.post(botId, `**${plain(routine)}** · ${text}`, silent);
  }
  /** A finished run's whole answer, when the bot posts whole answers. */
  result(botId: string, routine: string, text: string, silent: boolean): Promise<boolean> {
    if (!this.settingsOf(botId)?.full) return Promise.resolve(false); return this.post(botId, `**${plain(routine)}**\n${text}`, silent);
  }
  /** "↪ from <bot>": a job another bot handed this one, when it says so. */
  handoff(botId: string, from: string, job: string, silent: boolean): Promise<boolean> {
    if (!this.settingsOf(botId)?.handoffs) return Promise.resolve(false); return this.post(botId, `↪ from **${plain(from)}**: ${job}`, silent);
  }
  /** A bot's channel as the Bots page and the phone show it, or why it has none. */
  channelOf(botId: string): { channel: string | null; note: string | null } { const state = this.state(); return { channel: state.channels[botId]?.name ?? null, note: state.notes[botId] ?? null }; }
  summary(): { state: DiscordView['state']; server: string | null } { const view = this.view(); return { state: view.state, server: view.server?.name ?? null }; }

  // ---- The window ----
  view(): DiscordView {
    const state = this.state(); const hasToken = Boolean(this.token) || this.store.hasToken(); const pairing = this.livePairing();
    const several = !state.guild && this.candidates.length > 1;
    const shown = !hasToken ? 'off' : this.phase === 'stopped' ? 'stopped' : this.phase === 'off' || this.phase === 'connecting' ? 'connecting' : this.phase === 'away' ? 'away' : !state.guild ? several ? 'pairing' : 'invite' : !state.owners.length ? 'pairing' : 'connected';
    const warning = !hasToken ? null : this.unreadable ? 'Trace can’t read discord.json, so it uses nothing from it and writes nothing over it: the server, owners and channels are not known. Disconnect, then connect again, to start afresh.'
      : several ? `The bot is in ${this.candidates.length} servers (${this.candidates.map((item) => item.name).join(', ')}). Type the code in the one Trace should use; Trace then leaves the others.` : this.warning;
    const bots = this.host.bots();
    return { state: shown, problem: this.phase === 'stopped' || this.phase === 'away' ? this.problem : null, warning, retry: hasToken && this.phase === 'ready' && this.rest.refusing, encryption: this.store.canEncrypt,
      bot: hasToken ? state.bot : null, invite: hasToken && state.appId ? inviteUrl(state.appId) : null, server: hasToken ? state.guild : null, servers: hasToken && several ? this.candidates.map((item) => ({ id: item.id, name: item.name })) : [], owners: hasToken ? state.owners : [],
      pairing: pairing ? { code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString(), triesLeft: pairing.tries, heard: pairing.heard } : null,
      channels: bots.filter((bot) => bot.discord || state.notes[bot.id]).map((bot) => ({ botId: bot.id, bot: bot.name, channel: bot.discord ? state.channels[bot.id]?.name ?? null : null, note: state.notes[bot.id] ?? null })),
      ignored: state.ignored + this.counted.ignored, ownerMessages: state.ownerMessages + this.counted.owner,
      turnsToday: Object.values(this.today().turns).reduce((sum, value) => sum + value, 0), approvalsToday: this.today().approvals, talkNotice: hasToken && state.talkNotice === 'due' };
  }
  async execute(input: unknown): Promise<DiscordView & { test?: { ok: boolean; text: string } }> {
    const request = requestSchema.parse(input);
    if (request.action === 'discord-status') return this.view();
    if (request.action === 'discord-portal') { await this.host.open(DEVELOPER_PORTAL); return this.view(); }
    if (request.action === 'discord-connect') { await this.saveToken(request.token); return this.view(); }
    if (request.action === 'discord-talk-notice') { this.set((now) => ({ ...now, talkNotice: 'seen' })); this.host.changed(); return this.view(); }
    if (!this.token && request.action !== 'discord-disconnect') throw new HubError('DISCORD_OFF', 'Connect Discord first.');
    if (request.action === 'discord-invite') { const invite = this.view().invite; if (!invite) throw new HubError('DISCORD_OFF', 'Connect Discord first.'); await this.host.open(invite); return this.view(); }
    if (request.action === 'discord-pair') {
      // A code is read only from the Gateway: while it is stopped, no message could pair.
      if (this.phase === 'stopped') throw new HubError('DISCORD_STOPPED', `Discord is stopped${this.problem ? `: ${this.problem}` : '.'} Choose Try again first.`);
      const state = this.state(); if (!state.guild && !this.candidates.length) throw new HubError('DISCORD_SERVER', 'Add the bot to your server first, with the invite link.');
      if (state.owners.length >= MAX_OWNERS) throw new HubError('DISCORD_OWNERS', `A server has at most ${MAX_OWNERS} owners. Remove one first.`);
      this.newPairing(); if (!this.unreadable) this.warning = null; this.host.changed(); return this.view();
    }
    if (request.action === 'discord-pair-cancel') { this.pairing = null; this.host.changed(); return this.view(); }
    if (request.action === 'discord-owner-remove') { this.removeOwner(request.id); return this.view(); }
    if (request.action === 'discord-test') {
      const bot = this.host.bots().find((item) => item.id === request.botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
      const entry = this.state().channels[bot.id]; if (!bot.discord || !entry) return { ...this.view(), test: { ok: false, text: `Not sent: ${bot.name} has no channel yet. Turn on Post to Discord in its settings, and wait until its channel is made.` } };
      if (!this.state().owners.length) return { ...this.view(), test: { ok: false, text: 'Not sent: no owner is paired, so Trace posts nothing. Make a pairing code first.' } };
      const last = this.tests.get(bot.id) ?? 0; if (this.now().getTime() - last < TEST_GAP_MS) return { ...this.view(), test: { ok: false, text: 'Not sent: wait a few seconds before the next test.' } }; this.tests.set(bot.id, this.now().getTime());
      const sent = await this.post(bot.id, `A test from Trace: **${plain(bot.name)}**’s alerts and results come to this channel.`, false);
      return { ...this.view(), test: sent ? { ok: true, text: `Sent to #${entry.name}.` } : { ok: false, text: `Not sent: ${this.rest.halted ?? this.warning ?? 'Discord did not take it. Check Settings → Discord.'}` } };
    }
    // Connected, and only a permission was refused: Discord is asked again on the connection there is. A new one would let go
    // the turns and approvals under way, and count toward the day's connections.
    if (request.action === 'discord-retry' && this.phase === 'ready' && this.rest.refusing) { this.rest.reset(); if (this.warning === this.refusal) this.warning = null; this.refusal = null; this.told.clear(); this.host.changed(); this.sync(); return this.view(); }
    if (request.action === 'discord-retry') { this.close(); this.rest.reset(); this.warning = null; this.told.clear(); void this.connect().catch(() => {}); return this.view(); }
    // Disconnect: the connection ends, and the token and everything else Trace kept of Discord go (the day's count of
    // connections stays: Discord's own does). The bot stays in the server until it is removed there; connecting again takes
    // up the same server and its channels.
    let posts: (DiscordPost | null)[] = []; try { posts = Object.values(this.posts()); } catch { /* Unreadable: its webhooks stay in Discord. */ }
    this.close(); this.kept = null; this.counted = { ignored: 0, owner: 0 }; this.token = null; this.pairing = null; this.phase = 'off'; this.problem = null; this.warning = null; this.gatewayUrl = null; this.candidates = []; this.expected = null; this.told.clear(); this.rest.reset();
    this.store.clear(); this.unreadable = false; this.host.changed();
    // Its webhooks are deleted last, by their own tokens: nothing more is made or kept meanwhile. Not waited for longer than DROP_MS.
    await Promise.all(posts.map((post) => post && this.dropPost(post))); return this.view();
  }
  /**
   * A new token: its shape, then Discord's answer (GET /users/@me, a bot; GET /applications/@me, Public Bot off). Only then
   * is it kept, encrypted; refused where the system cannot encrypt. Another app's token starts afresh (no server, owners or
   * channels carried over).
   */
  private async saveToken(input: string) {
    if (!this.store.canEncrypt) throw new HubError('DISCORD_SECRET', 'This computer cannot encrypt secrets (its keychain or credential store is not available), so Trace cannot keep a Discord bot token here.');
    const token = input.trim(); if (!TOKEN_SHAPE.test(token)) throw new HubError('DISCORD_TOKEN', 'That isn’t a bot token. In the Developer Portal, open your app → Bot, choose Reset Token, then Copy, and paste it here.');
    const check = new DiscordRest(() => token, { base: this.host.api, fetch: this.host.fetch, version: this.host.version });
    let user: { id: string; username: string; bot?: boolean }; let app: { id: string; bot_public?: boolean; flags?: number };
    try { user = await check.request('GET', '/users/@me'); app = await check.request('GET', '/applications/@me'); }
    catch (error) { throw new HubError('DISCORD_TOKEN', error instanceof DiscordError && error.status === 401 ? 'Discord did not accept this token. Reset it again in the Developer Portal, Copy, and paste the new one.' : 'Trace could not reach Discord to check the token. Check the connection and try again.'); }
    if (!user.bot) throw new HubError('DISCORD_TOKEN', 'That token is not a bot’s. Copy it from your app’s Bot page (Reset Token, then Copy).');
    if (app.bot_public) throw new HubError('DISCORD_PUBLIC', 'Public Bot is on, so anyone with the link could add this bot to their own server. In the Developer Portal, open your Trace app → Bot, turn Public Bot off and save, then choose Check and save again.');
    const before = this.state(); this.store.setToken(token);
    // Connected with talking already there: no notice that it came on.
    this.set((state) => before.appId && before.appId !== app.id ? { ...EMPTY_STATE(), appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) }, talkNotice: 'seen' } : { ...state, appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) }, talkNotice: state.talkNotice ?? 'seen' });
    this.close(); this.token = token; this.rest.reset(); this.pairing = null; this.candidates = []; this.told.clear(); this.warning = this.contentWarning(app.flags);
    void this.connect().catch(() => {});
  }
}
