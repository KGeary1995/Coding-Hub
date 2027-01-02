import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { MAX_BOTS } from '../../../../shared/bots';
import { MAX_OWNERS, SNOWFLAKE } from '../../../../shared/bot-discord';
import { HubError } from '../../cli/engine-adapter';
import type { SecretCipher } from '../../remote/screen-sharing';
import { load, save } from '../../workbench/local-store';

/**
 * What Trace keeps of Discord (docs/bots.md, section 18), in two files beside bots.json: `discord-secret.json`, the bot
 * token only as the system encrypts it (safeStorage: DPAPI, the Keychain), and `discord.json`, the rest (the app and bot,
 * the server it is locked to, its category and each bot's channel, which owners each private channel lets in, the owners,
 * and counts of messages Trace did not act on), and `discord-identify.json`, the day's Gateway sessions, which Disconnect
 * keeps (Discord counts a token's IDENTIFY calls per day, whatever Trace forgets), and `discord-posts.json`, the posting
 * address of each channel the background runner may post a notice to (section 18.13), its key encrypted as the token is. None is in backups (their list names
 * none), device sync (it syncs none of the bots' files) or the phone's data; the token is never sent to the window, never
 * logged, never written plain.
 */
export const STATE_FILE = 'discord.json'; export const SECRET_FILE = 'discord-secret.json'; export const IDENTIFY_FILE = 'discord-identify.json'; export const POSTS_FILE = 'discord-posts.json';
const id = z.string().regex(SNOWFLAKE); const name = z.string().max(100);
/** Nested objects drop keys a later Trace adds, as the file itself does, rather than making it unreadable. */
const stateSchema = z.object({
  appId: id.nullable(), bot: z.object({ id, name }).strip().nullable(), guild: z.object({ id, name }).strip().nullable(), category: id.nullable(),
  /** Each bot's channel: its id, its name as last seen, and the bot name it was made or last renamed for (a rename in Discord is kept). */
  channels: z.record(z.uuid(), z.object({ id, name, slug: name }).strip()).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many channels.'),
  /** Why a bot's Post to Discord was turned off by Trace (its channel was deleted), until it is turned on again. */
  notes: z.record(z.uuid(), z.string().max(300)).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many notes.'),
  owners: z.array(z.object({ id, name }).strip()).max(MAX_OWNERS),
  /** Each private channel Trace made (the category and the bots' channels): the owners it lets in now. A channel not listed is not private yet. */
  access: z.record(id, z.array(id).max(MAX_OWNERS)).refine((value) => Object.keys(value).length <= MAX_BOTS * 2 + 1, 'Too many channels.').default({}),
  ignored: z.number().int().min(0), ownerMessages: z.number().int().min(0),
  /** Each bot channel's newest owner message Trace has taken (docs/bots.md, section 19): a reconnect reads what came after it. */
  seen: z.record(id, id).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many channels.').default({}),
  /** This computer's day, and that day's turns from Discord per bot (at most 60 each) and approvals answered there. */
  today: z.object({ day: z.string().max(10), turns: z.record(z.uuid(), z.number().int().min(0)).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many bots.'), approvals: z.number().int().min(0) }).strip().default({ day: '', turns: {}, approvals: 0 }),
  /** Approval messages posted with buttons and not yet settled: a restart says each is to be answered in Trace now. */
  pending: z.array(z.object({ channel: id, message: id, content: z.string().max(4000) }).strip()).max(50).default([]),
  /** Messages that show a reply still being written: one a restart left behind is said to be cut off. */
  live: z.array(z.object({ channel: id, message: id }).strip()).max(50).default([]),
  /** The one-time notice that talking to bots came on (for those who used Discord before it): due, or seen. */
  talkNotice: z.enum(['due', 'seen']).optional(),
}).strip();
export type DiscordState = z.infer<typeof stateSchema>;
const secretSchema = z.object({ token: z.string().min(1).max(16384) }).strict();
const identifySchema = z.object({ day: z.string().max(10), count: z.number().int().min(0) }).strip();
/** Each bot's webhook: the channel it posts to, its id, and its token only as the system encrypts it. */
const postsSchema = z.object({ hooks: z.record(z.uuid(), z.object({ channel: id, id, token: z.string().min(1).max(16384) }).strip()).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many addresses.') }).strip();
export type DiscordPost = { channel: string; id: string; token: string };
export const EMPTY_STATE = (): DiscordState => ({ appId: null, bot: null, guild: null, category: null, channels: {}, notes: {}, owners: [], access: {}, ignored: 0, ownerMessages: 0, seen: {}, today: { day: '', turns: {}, approvals: 0 }, pending: [], live: [] });

export class DiscordStore {
  constructor(private root: string, private cipher?: SecretCipher) {}
  /** Throws (LOCAL_DATA) when the file cannot be read; it is then left as it is. */
  state(): DiscordState { return load(this.root, STATE_FILE, stateSchema, EMPTY_STATE()); }
  /** A change to the state, read fresh and written whole (a temp file renamed). */
  update(change: (state: DiscordState) => DiscordState): DiscordState { const next = stateSchema.parse(change(this.state())); save(this.root, STATE_FILE, next); return next; }
  /** The day's Gateway sessions; an unreadable file counts as the limit reached (Discord's own count cannot be read either). */
  identify(): { day: string; count: number } | null { try { return load(this.root, IDENTIFY_FILE, identifySchema, { day: '', count: 0 }); } catch { return null; } }
  setIdentify(value: { day: string; count: number }) { save(this.root, IDENTIFY_FILE, value); }
  get canEncrypt() { return Boolean(this.cipher?.available()); }
  hasToken(): boolean { try { return Boolean(load(this.root, SECRET_FILE, secretSchema.nullable(), null)); } catch { return true; } }
  /** The token, decrypted, or null: none saved, or it cannot be decrypted here (`lost`). */
  token(): { token: string } | { lost: true } | null {
    let sealed: string; try { const file = load(this.root, SECRET_FILE, secretSchema.nullable(), null); if (!file) return null; sealed = file.token; } catch { return { lost: true }; }
    try { if (!this.cipher?.available()) return { lost: true }; return { token: this.cipher.decrypt(sealed) }; } catch { return { lost: true }; }
  }
  /** Kept only encrypted: refused where the system cannot encrypt (no keychain or credential store). */
  setToken(token: string) {
    if (!this.cipher?.available()) throw new HubError('DISCORD_SECRET', 'This computer cannot encrypt secrets (its keychain or credential store is not available), so Trace cannot keep a Discord bot token here.');
    save(this.root, SECRET_FILE, { token: this.cipher.encrypt(token) });
  }
  /** The posting addresses, tokens decrypted (`null`: one that cannot be read here); throws when the file cannot be read. */
  posts(): Record<string, DiscordPost | null> {
    const { hooks } = load(this.root, POSTS_FILE, postsSchema, { hooks: {} });
    return Object.fromEntries(Object.entries(hooks).map(([botId, hook]) => { try { return [botId, this.cipher?.available() ? { ...hook, token: this.cipher.decrypt(hook.token) } : null]; } catch { return [botId, null]; } }));
  }
  /** Keeps a bot's posting address (encrypted), or with null forgets it. */
  setPost(botId: string, post: DiscordPost | null) {
    const { hooks } = load(this.root, POSTS_FILE, postsSchema, { hooks: {} }); const next = { ...hooks }; delete next[botId];
    if (post) { if (!this.cipher?.available()) return; next[botId] = { ...post, token: this.cipher.encrypt(post.token) }; }
    save(this.root, POSTS_FILE, postsSchema.parse({ hooks: next }));
  }
  /** Disconnect: the token, the posting addresses and the state go; the day's Gateway count stays. */
  clear() { for (const file of [SECRET_FILE, POSTS_FILE, STATE_FILE]) fs.rmSync(path.join(this.root, file), { force: true }); }
}
