/**
 * Bots post to Discord (docs/bots.md, section 18): one Discord app the person makes ("Trace"), their own private server,
 * one text channel per bot. One way in this release: Trace posts, and reads messages only to pair an owner. Pure: the
 * host's side is electron/services/bots/discord/. Every value below is Discord's, checked against its developer
 * documentation (docs.discord.com, 2026-12-09; section 18 lists the pages).
 */
export const DISCORD_API = 'https://discord.com/api/v10';
export const GATEWAY_VERSION = 10;
export const DEVELOPER_PORTAL = 'https://discord.com/developers/applications';
/**
 * Gateway intents (Gateway → List of Intents): MESSAGE_CONTENT is privileged, so the app's Message Content Intent must be
 * on. No DIRECT_MESSAGES: Trace acts on nothing sent to the bot directly, so it does not ask for them.
 */
export const INTENTS = { GUILDS: 1 << 0, GUILD_MESSAGES: 1 << 9, MESSAGE_CONTENT: 1 << 15 } as const;
/** GUILDS | GUILD_MESSAGES | MESSAGE_CONTENT = 33281. */
export const DISCORD_INTENTS = INTENTS.GUILDS | INTENTS.GUILD_MESSAGES | INTENTS.MESSAGE_CONTENT;
/**
 * The permissions the invite asks for (Permissions → Bitwise Permission Flags); every one is below 2^31, so plain numbers add
 * up exactly. Manage Roles because the channels are private: Manage Channels lets Trace make a channel with its permission
 * overwrites, but changing them afterwards (an owner added or removed: Edit and Delete Channel Permission) needs Manage Roles.
 */
export const PERMISSIONS = { MANAGE_CHANNELS: 1 << 4, VIEW_CHANNEL: 1 << 10, SEND_MESSAGES: 1 << 11, MANAGE_MESSAGES: 1 << 13, EMBED_LINKS: 1 << 14, ATTACH_FILES: 1 << 15, READ_MESSAGE_HISTORY: 1 << 16, MANAGE_ROLES: 1 << 28, MANAGE_WEBHOOKS: 1 << 29 } as const;
/** What the bot and each owner are allowed in a private channel; @everyone is denied View Channel. */
export const MEMBER_ALLOW = String(PERMISSIONS.VIEW_CHANNEL + PERMISSIONS.SEND_MESSAGES + PERMISSIONS.READ_MESSAGE_HISTORY);
/** 805432336: what the invite link asks for, as Discord serialises permissions (a string). */
export const DISCORD_PERMISSIONS = String(Object.values(PERMISSIONS).reduce((sum, bit) => sum + bit, 0));
/** Message flags a new message may carry (Message → Message Flags). */
export const MESSAGE_FLAGS = { SUPPRESS_EMBEDS: 1 << 2, SUPPRESS_NOTIFICATIONS: 1 << 12 } as const;
/** The application's flags that say its Message Content Intent is on (Application → Application Flags): in 100 servers or more, and under 100. */
export const APP_FLAGS = { GATEWAY_MESSAGE_CONTENT: 1 << 18, GATEWAY_MESSAGE_CONTENT_LIMITED: 1 << 19 } as const;
/** Channel types (Channel → Channel Types). */
export const CHANNEL_TYPES = { GUILD_TEXT: 0, GUILD_CATEGORY: 4 } as const;
/** Discord takes at most 2,000 characters in a message's content. */
export const DISCORD_MAX = 2000;
/** More parts than this: the first two go as messages, and the whole text as an attached file. */
export const MAX_PARTS = 3;
/** A snowflake: Discord's ids, always strings in its HTTP API. */
export const SNOWFLAKE = /^\d{15,21}$/;
/** A bot token as Discord shows it after Reset Token: three base64url parts joined by dots. Checked for shape only; Discord says whether it is good. */
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}$/;
/** How long a pairing code lasts, how many wrong codes cancel it, and how many owners a server may have. */
export const PAIRING_MS = 10 * 60_000; export const PAIRING_TRIES = 5; export const MAX_OWNERS = 3;
/** The category Trace makes for its channels. */
export const CATEGORY_NAME = 'Trace';

/**
 * A Gateway address Trace connects to: wss on discord.gg or a subdomain (gateway.discord.gg, and the resume addresses READY
 * gives, such as gateway-us-east1-b.discord.gg). `local`: a stand-in Discord at ws://127.0.0.1 too (tests, screenshots).
 */
export function gatewayAllowed(value: string, local = false): boolean {
  let url: URL; try { url = new URL(value); } catch { return false; }
  if (local && url.protocol === 'ws:' && url.hostname === '127.0.0.1') return true;
  return url.protocol === 'wss:' && (url.hostname === 'discord.gg' || url.hostname.endsWith('.discord.gg')) && !url.username && !url.password;
}
/** The link that adds the bot to a server with the permissions above (OAuth2 → Bot Authorization Flow). */
export function inviteUrl(appId: string): string {
  const url = new URL('https://discord.com/oauth2/authorize'); url.searchParams.set('client_id', appId); url.searchParams.set('scope', 'bot'); url.searchParams.set('permissions', DISCORD_PERMISSIONS);
  return url.href;
}
/** A bot's channel name: its name in lower case, letters and digits with dashes between (as Discord shows a text channel's). */
export function channelSlug(name: string): string {
  const slug = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90).replace(/-+$/, '');
  return slug || 'bot';
}

const FENCE = /^\s*(`{3,}|~{3,})/;
/** A cut that never parts a surrogate pair (an emoji is two UTF-16 units). */
const safeCut = (text: string, at: number) => at > 0 && at < text.length && /[\uDC00-\uDFFF]/.test(text[at]) ? at - 1 : at;
/** Where a too-long line is cut: the last space in its second half if there is one, else at the limit. */
function cutAt(line: string, room: number): number {
  // The space is kept on the piece, so it may stand at room - 1 at most (one at room itself made a piece of room + 1).
  const space = line.lastIndexOf(' ', room - 1); return safeCut(line, space > room / 2 ? space + 1 : room);
}
/**
 * Text cut into Discord messages of at most `max` characters: at line ends where it can, a line longer than a message at a
 * space (never inside a surrogate pair), and a code fence open at a cut closed at the end of one part and opened again, with
 * its language, at the start of the next, so each part reads as Markdown on its own.
 */
export function splitMessage(text: string, max = DISCORD_MAX): string[] {
  const queue = text.replace(/\r\n?/g, '\n').split('\n'); const parts: string[] = [];
  let current: string | null = null; let fence: string | null = null; let marker = '';
  /** The opening line a part starts with when a fence is open: kept short, so it never fills a part by itself. */
  const reopen = () => fence && fence.length <= max / 4 ? fence : marker;
  const flush = () => { if (current !== null && current.trim() && current !== reopen()) parts.push(fence ? `${current}\n${marker}` : current); current = fence ? reopen() : null; };
  while (queue.length) {
    const line = queue.shift()!; const opens = FENCE.exec(line); const toggles: boolean = Boolean(opens) && (!fence || line.trim().startsWith(marker));
    const nextFence: string | null = toggles ? fence ? null : line.trimEnd() : fence; const nextMarker = toggles && !fence ? opens![1] : marker;
    const reserve = nextFence ? nextMarker.length + 1 : 0; const joined: string = current === null ? line : `${current}\n${line}`;
    if (joined.length + reserve <= max) { current = joined; fence = nextFence; marker = nextFence ? nextMarker : ''; continue; }
    // It does not fit: the part so far goes first, then the line is tried again in a part of its own.
    if (current !== null && current !== reopen()) { flush(); queue.unshift(line); continue; }
    // A line longer than a part by itself: cut, its first piece ends this part, the rest is tried again.
    const room = max - (current === null ? 0 : current.length + 1) - (fence ? marker.length + 1 : 0);
    const at = Math.max(1, cutAt(line, Math.max(1, room))); current = current === null ? line.slice(0, at) : `${current}\n${line.slice(0, at)}`; flush(); queue.unshift(line.slice(at));
  }
  if (current !== null && current.trim() && current !== reopen()) parts.push(fence ? `${current}\n${marker}` : current);
  return parts.length ? parts : [];
}
/** What one post becomes: up to three messages; past that the first two, and the whole text as a file with a third. */
export function discordMessages(text: string, max = DISCORD_MAX): { messages: string[]; file?: string } {
  const parts = splitMessage(text, max);
  return parts.length <= MAX_PARTS ? { messages: parts } : { messages: [parts[0], parts[1], 'The rest is too long for a message, so the whole text is in the attached file.'], file: text };
}
/** Six digits on their own (not inside a longer number): what a pairing code may be. */
export const codesIn = (text: string) => [...text.matchAll(/(?<!\d)\d{6}(?!\d)/g)].map((match) => match[0]);

/** A bot's Discord choices (bots-extra.json `bots.<id>.discord`): an entry means Post to Discord is on. */
export interface DiscordBotSettings { /** Each finished run's whole answer, not only its alerts. */ full?: boolean; /** "↪ from <bot>" when another bot hands it a job. */ handoffs?: boolean }
/**
 * Where Discord stands, as Settings and the Bots page show it: `off` (no token), `invite` (the bot is in no server yet),
 * `pairing` (in the server, no owner yet), `connected`, `connecting`, `away` (Trace cannot reach Discord now, and tries
 * again), `stopped` (Discord refused something Trace will not retry by itself: `problem` says what to do).
 */
export type DiscordState = 'off' | 'connecting' | 'invite' | 'pairing' | 'connected' | 'away' | 'stopped';
export interface DiscordView {
  state: DiscordState; problem: string | null; warning: string | null;
  /** Whether this computer can encrypt the token (none: it cannot be saved here). */
  encryption: boolean;
  bot: { id: string; name: string } | null; invite: string | null; server: { id: string; name: string } | null;
  /** The servers the bot is in while none is chosen and there are several: the owner's pairing code chooses one. */
  servers: { id: string; name: string }[];
  owners: { id: string; name: string }[];
  /** A pairing code waiting to be typed in the server, until it expires, is used, or 5 wrong codes cancel it. */
  pairing: { code: string; expiresAt: string; triesLeft: number } | null;
  /** Each bot that posts: its channel's name once made, or why not. */
  channels: { botId: string; bot: string; channel: string | null; note: string | null }[];
  /** Messages Trace did not act on: from people who are not owners (and direct messages), and owners' (two-way chat comes later). */
  ignored: number; ownerMessages: number;
}
export type DiscordRequest =
  | { action: 'discord-status' }
  /** Checks the token with Discord, then keeps it encrypted (never shown again). */
  | { action: 'discord-connect'; token: string }
  | { action: 'discord-invite' } | { action: 'discord-portal' } | { action: 'discord-pair' } | { action: 'discord-pair-cancel' }
  | { action: 'discord-owner-remove'; id: string } | { action: 'discord-test'; botId: string } | { action: 'discord-retry' } | { action: 'discord-disconnect' };
