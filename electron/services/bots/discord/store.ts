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
 * the server it is locked to, its category and each bot's channel, the owners, the day's Gateway sessions and counts of
 * messages Trace did not act on). Neither is in backups (their list names neither), device sync (it syncs none of the
 * bots' files) or the phone's data; the token is never sent to the window, never logged, never written plain.
 */
export const STATE_FILE = 'discord.json'; export const SECRET_FILE = 'discord-secret.json';
const id = z.string().regex(SNOWFLAKE); const name = z.string().max(100);
const stateSchema = z.object({
  appId: id.nullable(), bot: z.object({ id, name }).strict().nullable(), guild: z.object({ id, name }).strict().nullable(), category: id.nullable(),
  /** Each bot's channel: its id, its name as last seen, and the bot name it was made or last renamed for (a rename in Discord is kept). */
  channels: z.record(z.uuid(), z.object({ id, name, slug: name }).strict()).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many channels.'),
  /** Why a bot's Post to Discord was turned off by Trace (its channel was deleted), until it is turned on again. */
  notes: z.record(z.uuid(), z.string().max(300)).refine((value) => Object.keys(value).length <= MAX_BOTS * 2, 'Too many notes.'),
  owners: z.array(z.object({ id, name }).strict()).max(MAX_OWNERS),
  identify: z.object({ day: z.string().max(10), count: z.number().int().min(0) }).strict(),
  ignored: z.number().int().min(0), ownerMessages: z.number().int().min(0),
}).strip();
export type DiscordState = z.infer<typeof stateSchema>;
const secretSchema = z.object({ token: z.string().min(1).max(16384) }).strict();
export const EMPTY_STATE = (): DiscordState => ({ appId: null, bot: null, guild: null, category: null, channels: {}, notes: {}, owners: [], identify: { day: '', count: 0 }, ignored: 0, ownerMessages: 0 });

export class DiscordStore {
  constructor(private root: string, private cipher?: SecretCipher) {}
  /** Throws (LOCAL_DATA) when the file cannot be read; it is then left as it is. */
  state(): DiscordState { return load(this.root, STATE_FILE, stateSchema, EMPTY_STATE()); }
  /** A change to the state, read fresh and written whole (a temp file renamed). */
  update(change: (state: DiscordState) => DiscordState): DiscordState { const next = stateSchema.parse(change(this.state())); save(this.root, STATE_FILE, next); return next; }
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
  /** Disconnect: both files go. */
  clear() { for (const file of [SECRET_FILE, STATE_FILE]) fs.rmSync(path.join(this.root, file), { force: true }); }
}
