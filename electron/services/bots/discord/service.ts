import { randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { APP_FLAGS, CATEGORY_NAME, channelSlug, CHANNEL_TYPES, codesIn, DEVELOPER_PORTAL, DISCORD_INTENTS, discordMessages, inviteUrl, MAX_OWNERS, MESSAGE_FLAGS, PAIRING_MS, PAIRING_TRIES, SNOWFLAKE, TOKEN_SHAPE, type DiscordBotSettings, type DiscordView } from '../../../../shared/bot-discord';
import { HubError } from '../../cli/engine-adapter';
import type { SecretCipher } from '../../remote/screen-sharing';
import { DiscordGateway, type GatewayOptions } from './gateway';
import { DiscordError, DiscordRest } from './rest';
import { DiscordStore, EMPTY_STATE, type DiscordState } from './store';

/**
 * Discord for bots, one way (docs/bots.md, section 18): the token (checked, then kept encrypted), the Gateway connection,
 * the one server it is locked to (any other is left), pairing owners with a code typed in that server, a "Trace" category
 * with one channel per bot whose Post to Discord is on, and posting bots' news there. Messages are read only to pair; the
 * rest are counted (two-way chat is a later release).
 */
export interface DiscordHost {
  version: string; cipher?: SecretCipher;
  /** Every bot, with its Discord choices (null: Post to Discord is off). */
  bots(): { id: string; name: string; discord: DiscordBotSettings | null }[];
  /** Turns a bot's Post to Discord off (its channel was deleted in Discord). */
  switchOff(botId: string): void;
  /** A desktop notification (Settings → Desktop notifications). */
  notify(title: string, body: string): void;
  /** Discord's state changed: the window reads it again. */
  changed(): void;
  /** Opens a web page in the browser. */
  open(url: string): Promise<void> | void;
  /** Tests and screenshots: a stand-in Discord. */
  api?: string; fetch?: typeof fetch; gateway?: GatewayOptions; now?: () => Date;
}
export const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('discord-status') }).strict(),
  z.object({ action: z.literal('discord-connect'), token: z.string().max(400) }).strict(),
  z.object({ action: z.literal('discord-invite') }).strict(), z.object({ action: z.literal('discord-portal') }).strict(),
  z.object({ action: z.literal('discord-pair') }).strict(), z.object({ action: z.literal('discord-pair-cancel') }).strict(),
  z.object({ action: z.literal('discord-owner-remove'), id: z.string().regex(SNOWFLAKE) }).strict(),
  z.object({ action: z.literal('discord-test'), botId: z.uuid() }).strict(),
  z.object({ action: z.literal('discord-retry') }).strict(), z.object({ action: z.literal('discord-disconnect') }).strict(),
]);
/** A day's Gateway sessions Trace starts at most: Discord allows 1,000 IDENTIFY calls a day, and going past them resets the token. */
export const IDENTIFY_PER_DAY = 100;
/** Messages to one bot's channel in a clock hour, at most; past them one note, then nothing until the hour rolls. */
export const POSTS_PER_HOUR = 30; export const TEST_GAP_MS = 5000;
type Guild = { id: string; name: string; joined_at?: string; unavailable?: boolean };
type Message = { id: string; channel_id: string; guild_id?: string; content?: string; author?: { id: string; username?: string; global_name?: string | null; bot?: boolean } };
type Channel = { id: string; name: string; type: number; parent_id?: string | null };
/** Markdown's marks in a name, so a routine called *x* is not bold. */
const plain = (text: string) => text.replace(/[\\*_~`|>]/g, '\\$&');
const today = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class DiscordService {
  readonly store: DiscordStore; private rest: DiscordRest; private gateway: DiscordGateway | null = null;
  /** The token while one is kept: in memory only, decrypted when Trace starts or it is saved. */
  private token: string | null = null; private gatewayUrl: string | null = null;
  private phase: 'off' | 'connecting' | 'ready' | 'away' | 'stopped' = 'off'; private problem: string | null = null; private warning: string | null = null;
  private pairing: { code: string; expiresAt: number; tries: number } | null = null;
  /** The servers READY listed, while their GUILD_CREATEs come in; with none locked yet, the earliest joined is chosen. */
  private expected: Set<string> | null = null; private arrived: Guild[] = []; private settleTimer: ReturnType<typeof setTimeout> | null = null; private leaving = new Set<string>();
  private syncing: Promise<void> | null = null; private syncAgain = false;
  private lanes = new Map<string, Promise<unknown>>(); private hour = { start: -1, counts: new Map<string, number>(), over: new Set<string>() }; private tests = new Map<string, number>();
  private now: () => Date;
  constructor(root: string, private host: DiscordHost) {
    this.now = host.now ?? (() => new Date()); this.store = new DiscordStore(root, host.cipher);
    this.rest = new DiscordRest(() => this.token, { base: host.api, fetch: host.fetch, version: host.version });
  }
  private state(): DiscordState { try { return this.store.state(); } catch { return EMPTY_STATE(); } }
  private set(change: (state: DiscordState) => DiscordState) { try { this.store.update(change); } catch { /* Kept in memory until the next write. */ } }

  /** At Trace's start: connects with the saved token, if there is one. */
  start() {
    const saved = this.store.token(); if (!saved) return;
    if ('lost' in saved) { this.stopWith('The saved Discord bot token can’t be read on this computer (its keychain changed). Replace the token.'); return; }
    this.token = saved.token; void this.connect().catch(() => {});
  }
  close() { this.gateway?.stop(); this.gateway = null; if (this.settleTimer) clearTimeout(this.settleTimer); }
  private stopWith(problem: string) { this.phase = 'stopped'; this.problem = problem; this.gateway?.stop(); this.host.changed(); }

  /** Checks the app (Public Bot off), finds the Gateway, and connects; a refusal stops with what to do. */
  private async connect() {
    this.phase = 'connecting'; this.problem = null; this.host.changed();
    try {
      const [user, app] = await Promise.all([this.rest.request<{ id: string; username: string }>('GET', '/users/@me'), this.rest.request<{ id: string; bot_public?: boolean; flags?: number }>('GET', '/applications/@me')]);
      if (app.bot_public) { this.stopWith('Public Bot is on, so anyone with the link could add this bot to their server. In the Developer Portal, open your Trace app → Bot, turn Public Bot off, save, then choose Try again.'); return; }
      this.warning = this.contentWarning(app.flags);
      this.set((state) => ({ ...state, appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) } }));
      const found = await this.rest.request<{ url: string; session_start_limit?: { remaining: number; reset_after: number } }>('GET', '/gateway/bot');
      if (found.session_start_limit && found.session_start_limit.remaining < 5) { this.stopWith(`Discord allows few new connections now. Choose Try again after ${new Date(this.now().getTime() + found.session_start_limit.reset_after).toLocaleTimeString()}.`); return; }
      this.gatewayUrl = found.url;
      this.gateway?.stop(); this.gateway = new DiscordGateway({ token: () => this.token, intents: DISCORD_INTENTS, url: () => this.gatewayUrl ?? 'wss://gateway.discord.gg', dispatch: (event, data) => this.dispatch(event, data), state: (state, detail) => this.gatewayState(state, detail), fatal: (_code, message) => { this.stopWith(message); this.host.notify('Discord stopped', message); }, identify: () => this.identify() }, this.host.gateway);
      this.gateway.start();
    } catch (error) {
      if (error instanceof DiscordError && (error.status === 401 || error.status === 403)) { this.stopWith(error.status === 401 ? error.message : 'Discord refused Trace’s bot. Replace the token in Settings → Discord.'); return; }
      this.phase = 'away'; this.problem = error instanceof Error ? error.message : 'Trace could not reach Discord.'; this.host.changed();
      // Not reached (offline): tried again in a minute.
      const retry = setTimeout(() => { if (this.token && this.phase === 'away' && !this.gateway?.running) void this.connect().catch(() => {}); }, 60_000); retry.unref?.();
    }
  }
  private contentWarning(flags = 0) { return flags & (APP_FLAGS.GATEWAY_MESSAGE_CONTENT | APP_FLAGS.GATEWAY_MESSAGE_CONTENT_LIMITED) ? null : 'Message Content Intent looks off. Turn it on in the Developer Portal (your Trace app → Bot), or Discord refuses the connection.'; }
  private gatewayState(state: 'connecting' | 'ready' | 'away', detail?: string) { if (this.phase === 'stopped') return; this.phase = state === 'ready' ? 'ready' : state === 'away' ? 'away' : this.phase === 'ready' || this.phase === 'away' ? 'away' : 'connecting'; this.problem = state === 'away' ? detail ?? null : null; this.host.changed(); }
  /** The day's sessions, kept across restarts: refused past 100, well under Discord's 1,000. */
  private identify(): string | null {
    const day = today(this.now()); const state = this.state(); const count = state.identify.day === day ? state.identify.count : 0;
    if (count >= IDENTIFY_PER_DAY) return `Trace connected to Discord ${IDENTIFY_PER_DAY} times today, so it waits until tomorrow (Discord resets a bot’s token past 1,000 a day). Choose Try again tomorrow.`;
    try { this.store.update((now) => ({ ...now, identify: { day, count: count + 1 } })); } catch { return 'Trace could not write discord.json, so it cannot count today’s Discord connections. Check that Trace’s storage folder can be written.'; }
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
    } catch { /* One event never stops the connection. */ }
  }
  private ready(data: { user?: { id: string; username: string }; guilds?: { id: string }[] }) {
    if (data.user) this.set((state) => ({ ...state, bot: { id: data.user!.id, name: data.user!.username.slice(0, 100) } }));
    const ids = (data.guilds ?? []).map((guild) => guild.id); const locked = this.state().guild;
    if (locked && !ids.includes(locked.id)) this.lost(`Trace’s Discord bot is no longer in ${locked.name}. Invite it again from Settings → Discord.`);
    this.expected = new Set(ids); this.arrived = [];
    if (this.settleTimer) clearTimeout(this.settleTimer); this.settleTimer = setTimeout(() => this.settle(), 5000); this.settleTimer.unref?.();
    this.host.changed(); this.sync();
  }
  /** The server it was locked to is gone (the bot was removed): the lock, its channels and owners are forgotten. */
  private lost(message: string) {
    this.pairing = null; this.set((state) => ({ ...state, guild: null, category: null, channels: {}, owners: [] })); this.host.notify('Discord', message); this.warning = message;
  }
  private guildCreate(guild: Guild) {
    if (guild.unavailable) return; const locked = this.state().guild;
    if (locked) { if (guild.id === locked.id) { if (guild.name !== locked.name) this.set((state) => ({ ...state, guild: { id: guild.id, name: guild.name.slice(0, 100) } })); this.host.changed(); this.sync(); } else void this.leave(guild); return; }
    this.arrived.push(guild);
    // With no server locked: the first one joined. While READY's servers still arrive, the earliest joined of them.
    if (this.expected && this.expected.size > 1 && [...this.expected].some((id) => !this.arrived.some((item) => item.id === id))) return;
    this.settle();
  }
  private settle() {
    if (this.settleTimer) clearTimeout(this.settleTimer); this.settleTimer = null; this.expected = null;
    if (this.state().guild || !this.arrived.length) return;
    const first = [...this.arrived].sort((a, b) => (a.joined_at ?? '9').localeCompare(b.joined_at ?? '9'))[0];
    this.set((state) => ({ ...state, guild: { id: first.id, name: first.name.slice(0, 100) } })); this.warning = null;
    for (const other of this.arrived) if (other.id !== first.id) void this.leave(other);
    this.arrived = []; if (this.state().owners.length < MAX_OWNERS && !this.state().owners.length) this.newPairing();
    this.host.changed(); this.sync();
  }
  /** Trace's bot stays in one server: any other is left at once, and the person told. */
  private async leave(guild: Guild) {
    if (this.leaving.has(guild.id)) return; this.leaving.add(guild.id);
    try { await this.rest.request('DELETE', `/users/@me/guilds/${guild.id}`); const home = this.state().guild?.name ?? 'your server'; this.host.notify('Trace’s Discord bot left a server', `It was added to ${guild.name || 'another server'}, and left it: it posts only in ${home}, the server you set it up in.`); }
    catch { /* Tried again when it is seen next. */ } finally { this.leaving.delete(guild.id); }
  }
  private guildDelete(guild: Guild) { const locked = this.state().guild; if (guild.unavailable || !locked || guild.id !== locked.id) return; this.lost(`Trace’s Discord bot was removed from ${locked.name}. Invite it again from Settings → Discord.`); this.host.changed(); }
  private channelDelete(channel: Channel & { guild_id?: string }) {
    const state = this.state(); if (channel.id === state.category) { this.set((now) => ({ ...now, category: null })); return; }
    const botId = Object.keys(state.channels).find((key) => state.channels[key].id === channel.id); if (botId) this.channelGone(botId, state.channels[botId].name);
  }
  private channelUpdate(channel: Channel) { const state = this.state(); const botId = Object.keys(state.channels).find((key) => state.channels[key].id === channel.id); if (botId && channel.name && channel.name !== state.channels[botId].name) { this.set((now) => ({ ...now, channels: { ...now.channels, [botId]: { ...now.channels[botId], name: channel.name.slice(0, 100) } } })); this.host.changed(); } }
  /** A bot's channel is gone in Discord: its Post to Discord turns off, with a note, rather than Trace making it again against the person's delete. */
  private channelGone(botId: string, name: string) {
    const bot = this.host.bots().find((item) => item.id === botId); const note = `Its channel #${name} was deleted in Discord, so Post to Discord was turned off. Turn it on again for a new channel.`;
    this.set((state) => { const channels = { ...state.channels }; delete channels[botId]; return { ...state, channels, notes: { ...state.notes, [botId]: note } }; });
    try { this.host.switchOff(botId); } catch { /* Its note still says it. */ }
    if (bot) this.host.notify(`${bot.name} stopped posting to Discord`, note); this.host.changed();
  }

  // ---- Pairing ----
  private livePairing() { if (this.pairing && this.pairing.expiresAt <= this.now().getTime()) this.pairing = null; return this.pairing; }
  private newPairing() { this.pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expiresAt: this.now().getTime() + PAIRING_MS, tries: PAIRING_TRIES }; }
  /**
   * A message in the locked server. While a code waits: one that holds it makes its author an owner (the code is then
   * used up, and the message deleted where Trace may); one with another six-digit number is a wrong try, and the fifth
   * cancels the code. Otherwise nothing is done with it: an owner's is counted (two-way chat comes later), anyone
   * else's too, as ignored. Direct messages are ignored.
   */
  private async message(message: Message) {
    const state = this.state(); const author = message.author; if (!author || author.bot || author.id === state.bot?.id) return;
    if (!message.guild_id) { this.set((now) => ({ ...now, ignored: now.ignored + 1 })); this.host.changed(); return; }
    if (!state.guild || message.guild_id !== state.guild.id) return;
    const owner = state.owners.some((item) => item.id === author.id); const pairing = this.livePairing(); const codes = codesIn(message.content ?? '');
    if (pairing && codes.length) {
      if (codes.some((code) => same(code, pairing.code))) {
        this.pairing = null; const name = (author.global_name || author.username || 'Owner').slice(0, 100);
        if (!owner) this.set((now) => ({ ...now, owners: [...now.owners, { id: author.id, name }].slice(0, MAX_OWNERS) }));
        this.warning = null; this.host.changed(); this.host.notify('Discord paired', `${name} can now get bots’ news from Trace in ${state.guild.name}.`);
        await this.rest.request('DELETE', `/channels/${message.channel_id}/messages/${message.id}`).catch(() => {});
        await this.rest.request('POST', `/channels/${message.channel_id}/messages`, { content: `Paired with Trace: ${plain(name)} is an owner. Bots post their news in the ${CATEGORY_NAME} channels.`, allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS }).catch(() => {});
        this.sync(); return;
      }
      pairing.tries--; if (pairing.tries <= 0) { this.pairing = null; this.warning = `Pairing was cancelled after ${PAIRING_TRIES} wrong codes. Make a new code in Settings → Discord.`; }
      this.host.changed(); return;
    }
    this.set((now) => owner ? { ...now, ownerMessages: now.ownerMessages + 1 } : { ...now, ignored: now.ignored + 1 }); this.host.changed();
  }

  // ---- Channels ----
  /** Bots changed (saved, renamed, switched, deleted): their channels follow. */
  botsChanged() {
    const bots = this.host.bots(); const state = this.state();
    // A bot deleted: its channel is forgotten (left in Discord with its history). A switch turned on again: its note goes.
    const gone = Object.keys(state.channels).filter((key) => !bots.some((bot) => bot.id === key)); const cleared = Object.keys(state.notes).filter((key) => bots.find((bot) => bot.id === key)?.discord || !bots.some((bot) => bot.id === key));
    if (gone.length || cleared.length) this.set((now) => { const channels = { ...now.channels }; const notes = { ...now.notes }; for (const key of gone) delete channels[key]; for (const key of cleared) delete notes[key]; return { ...now, channels, notes }; });
    this.sync();
  }
  /** One sync at a time; one asked for meanwhile runs after it. */
  private sync() {
    if (this.syncing) { this.syncAgain = true; return; }
    this.syncing = this.syncChannels().catch(() => {}).finally(() => { this.syncing = null; if (this.syncAgain) { this.syncAgain = false; this.sync(); } });
  }
  /** Waits for the channels to be in step (tests). */
  async settled() { while (this.syncing) await this.syncing; }
  /**
   * The Trace category and one text channel per bot that posts: made when missing (one of the same name under the
   * category is taken up, so a reconnect does not make doubles), renamed when the bot is (not when the person renamed it in
   * Discord), and a bot whose channel was deleted while Trace was closed is turned off with a note.
   */
  private async syncChannels() {
    const state = this.state(); const guild = state.guild; if (!this.token || !guild || !state.owners.length || this.rest.halted) return;
    const wanted = this.host.bots().filter((bot) => bot.discord); if (!wanted.length && !Object.keys(state.channels).length) return;
    let list: Channel[]; try { list = await this.rest.request<Channel[]>('GET', `/guilds/${guild.id}/channels`); } catch (error) { this.refused(error); return; }
    for (const [botId, entry] of Object.entries(state.channels)) if (!list.some((channel) => channel.id === entry.id) && wanted.some((bot) => bot.id === botId)) this.channelGone(botId, entry.name);
    let category = state.category && list.some((channel) => channel.id === state.category) ? state.category : list.find((channel) => channel.type === CHANNEL_TYPES.GUILD_CATEGORY && channel.name.toLowerCase() === CATEGORY_NAME.toLowerCase())?.id ?? null;
    for (const bot of wanted) {
      const entry = this.state().channels[bot.id]; const slug = channelSlug(bot.name);
      try {
        if (entry) { if (entry.slug !== slug) { const renamed = await this.rest.request<Channel>('PATCH', `/channels/${entry.id}`, { name: slug }); this.set((now) => ({ ...now, channels: { ...now.channels, [bot.id]: { id: entry.id, name: renamed.name.slice(0, 100), slug } } })); } continue; }
        if (!category) { const made = await this.rest.request<Channel>('POST', `/guilds/${guild.id}/channels`, { name: CATEGORY_NAME, type: CHANNEL_TYPES.GUILD_CATEGORY }); category = made.id; list.push(made); }
        if (category !== this.state().category) { const id = category; this.set((now) => ({ ...now, category: id })); }
        const taken = Object.values(this.state().channels).map((item) => item.id); const kept = list.find((channel) => channel.type === CHANNEL_TYPES.GUILD_TEXT && channel.parent_id === category && channel.name === slug && !taken.includes(channel.id));
        const channel = kept ?? await this.rest.request<Channel>('POST', `/guilds/${guild.id}/channels`, { name: slug, type: CHANNEL_TYPES.GUILD_TEXT, parent_id: category, topic: `${bot.name}: its alerts and results from Trace. Trace posts here; it does not read replies yet.` });
        if (!kept) list.push(channel);
        this.set((now) => ({ ...now, channels: { ...now.channels, [bot.id]: { id: channel.id, name: channel.name.slice(0, 100), slug } } }));
        if (!kept) await this.send(channel.id, `**${plain(bot.name)}** posts here: its alerts, and its results if you choose so in its settings in Trace. Trace does not read replies yet.`, false).catch(() => {});
      } catch (error) {
        this.refused(error); if (error instanceof DiscordError && error.status === 403) { this.warning = `Trace’s bot may not make or rename channels in ${guild.name}. Invite it again with the link in Settings → Discord (it asks for Manage Channels), then choose Try again.`; break; }
      }
    }
    this.host.changed();
  }

  // ---- Posting ----
  /** One post to a channel: its messages in order (split at 2,000 characters; past three parts, a file), pinging no one, with no link previews. */
  private async send(channelId: string, text: string, silent: boolean) {
    const { messages, file } = discordMessages(text); const flags = MESSAGE_FLAGS.SUPPRESS_EMBEDS | (silent ? MESSAGE_FLAGS.SUPPRESS_NOTIFICATIONS : 0);
    for (const [index, content] of messages.entries()) {
      const body = { content, allowed_mentions: { parse: [] }, flags };
      if (file && index === messages.length - 1) { const form = new FormData(); form.set('payload_json', JSON.stringify({ ...body, attachments: [{ id: 0, filename: 'result.md' }] })); form.set('files[0]', new Blob([file], { type: 'text/markdown' }), 'result.md'); await this.rest.request('POST', `/channels/${channelId}/messages`, form); }
      else await this.rest.request('POST', `/channels/${channelId}/messages`, body);
    }
  }
  /**
   * Posts to a bot's channel when its Post to Discord is on and its channel is made; quiet hours make it silent (no push
   * or sound) rather than held. One post at a time per bot, so a long one's parts stay together; at most 30 an hour per
   * bot. Whether it was posted. Never throws.
   */
  private post(botId: string, text: string, silent: boolean): Promise<boolean> {
    const lane = this.lanes.get(botId) ?? Promise.resolve(); const next = lane.then(() => this.postNow(botId, text, silent), () => this.postNow(botId, text, silent)); this.lanes.set(botId, next.catch(() => false)); return next;
  }
  private async postNow(botId: string, text: string, silent: boolean): Promise<boolean> {
    if (!this.token || this.rest.halted || !text.trim()) return false; const entry = this.state().channels[botId]; if (!entry) return false;
    const hour = Math.floor(this.now().getTime() / 3_600_000); if (hour !== this.hour.start) this.hour = { start: hour, counts: new Map(), over: new Set() };
    const count = this.hour.counts.get(botId) ?? 0;
    if (count >= POSTS_PER_HOUR) { if (!this.hour.over.has(botId)) { this.hour.over.add(botId); await this.send(entry.id, 'More this hour is on the Bots page in Trace.', true).catch(() => {}); } return false; }
    this.hour.counts.set(botId, count + 1);
    try { await this.send(entry.id, text, silent); return true; }
    catch (error) { if (error instanceof DiscordError && error.status === 404 && error.code === 10003) this.channelGone(botId, entry.name); else this.refused(error); return false; }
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
    const shown = !hasToken ? 'off' : this.phase === 'stopped' ? 'stopped' : this.phase === 'off' || this.phase === 'connecting' ? 'connecting' : this.phase === 'away' ? 'away' : !state.guild ? 'invite' : !state.owners.length ? 'pairing' : 'connected';
    const bots = this.host.bots();
    return { state: shown, problem: this.phase === 'stopped' || this.phase === 'away' ? this.problem : null, warning: hasToken ? this.warning : null, encryption: this.store.canEncrypt,
      bot: hasToken ? state.bot : null, invite: hasToken && state.appId ? inviteUrl(state.appId) : null, server: hasToken ? state.guild : null, owners: hasToken ? state.owners : [],
      pairing: pairing ? { code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString(), triesLeft: pairing.tries } : null,
      channels: bots.filter((bot) => bot.discord || state.notes[bot.id]).map((bot) => ({ botId: bot.id, bot: bot.name, channel: bot.discord ? state.channels[bot.id]?.name ?? null : null, note: state.notes[bot.id] ?? null })),
      ignored: state.ignored, ownerMessages: state.ownerMessages };
  }
  async execute(input: unknown): Promise<DiscordView & { test?: { ok: boolean; text: string } }> {
    const request = requestSchema.parse(input);
    if (request.action === 'discord-status') return this.view();
    if (request.action === 'discord-portal') { await this.host.open(DEVELOPER_PORTAL); return this.view(); }
    if (request.action === 'discord-connect') { await this.saveToken(request.token); return this.view(); }
    if (!this.token && request.action !== 'discord-disconnect') throw new HubError('DISCORD_OFF', 'Connect Discord first.');
    if (request.action === 'discord-invite') { const invite = this.view().invite; if (!invite) throw new HubError('DISCORD_OFF', 'Connect Discord first.'); await this.host.open(invite); return this.view(); }
    if (request.action === 'discord-pair') {
      const state = this.state(); if (!state.guild) throw new HubError('DISCORD_SERVER', 'Add the bot to your server first, with the invite link.');
      if (state.owners.length >= MAX_OWNERS) throw new HubError('DISCORD_OWNERS', `A server has at most ${MAX_OWNERS} owners. Remove one first.`);
      this.newPairing(); this.warning = null; this.host.changed(); return this.view();
    }
    if (request.action === 'discord-pair-cancel') { this.pairing = null; this.host.changed(); return this.view(); }
    if (request.action === 'discord-owner-remove') { this.store.update((state) => ({ ...state, owners: state.owners.filter((owner) => owner.id !== request.id) })); this.host.changed(); return this.view(); }
    if (request.action === 'discord-test') {
      const bot = this.host.bots().find((item) => item.id === request.botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
      const entry = this.state().channels[bot.id]; if (!bot.discord || !entry) return { ...this.view(), test: { ok: false, text: `Not sent: ${bot.name} has no channel yet. Turn on Post to Discord in its settings, and wait until its channel is made.` } };
      const last = this.tests.get(bot.id) ?? 0; if (this.now().getTime() - last < TEST_GAP_MS) return { ...this.view(), test: { ok: false, text: 'Not sent: wait a few seconds before the next test.' } }; this.tests.set(bot.id, this.now().getTime());
      const sent = await this.post(bot.id, `A test from Trace: **${plain(bot.name)}**’s alerts and results come to this channel.`, false);
      return { ...this.view(), test: sent ? { ok: true, text: `Sent to #${entry.name}.` } : { ok: false, text: `Not sent: ${this.rest.halted ?? 'Discord did not take it. Check Settings → Discord.'}` } };
    }
    if (request.action === 'discord-retry') { this.rest.reset(); this.warning = null; this.gateway?.stop(); void this.connect().catch(() => {}); return this.view(); }
    // Disconnect: the connection ends, and the token and everything else Trace kept of Discord go. The bot stays in the
    // server until it is removed there; connecting again takes up the same server and its channels.
    this.close(); this.token = null; this.pairing = null; this.phase = 'off'; this.problem = null; this.warning = null; this.gatewayUrl = null; this.rest.reset();
    this.store.clear(); this.host.changed(); return this.view();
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
    this.set((state) => before.appId && before.appId !== app.id ? { ...EMPTY_STATE(), identify: state.identify, appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) } } : { ...state, appId: app.id, bot: { id: user.id, name: user.username.slice(0, 100) } });
    this.close(); this.token = token; this.rest.reset(); this.pairing = null; this.warning = this.contentWarning(app.flags);
    void this.connect().catch(() => {});
  }
}
