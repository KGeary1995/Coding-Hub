import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { SecretCipher } from '../remote/screen-sharing';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';
import { projectSchema } from './memory';
import { KEY_BYTES, KEY_ID, keyIdOf } from './sealed-notes';

/** Whether this computer encrypts the notes on Drive, and its keys, each only as the system encrypts it (safeStorage). Never in a backup or on Drive. */
export const KEY_FILE = 'memory-key.json';
const schema = z.object({ version: z.literal(1), on: z.boolean(), /** The key in use, also one this computer still lacks. */ current: z.string().regex(KEY_ID).nullable(),
  keys: z.array(z.object({ id: z.string().regex(KEY_ID), key: z.string().max(4000) }).strict()).max(20),
  /** Projects on Drive when it was turned on, whose notes that only Drive has are still to be brought here. */ pending: z.array(projectSchema).max(20000) }).strict();
type Saved = z.infer<typeof schema>;
export interface KeyState { /** `new`: nothing was ever chosen here. `damaged`: the file cannot be read, which counts as on, so nothing goes out as plain text. */ choice: 'new' | 'on' | 'off' | 'damaged'; current: string | null; pending: string[] }

export class MemoryKeys {
  private opened = new Map<string, Buffer>();
  constructor(private root: string, private cipher: SecretCipher | null) {}
  /** Whether this computer can keep a key safely (the Keychain on a Mac, DPAPI on Windows). */
  available(): boolean { try { return this.cipher?.available() ?? false; } catch { return false; } }
  private read(): Saved | null { return load<Saved | null>(this.root, KEY_FILE, schema, null); }
  state(): KeyState {
    try { const saved = this.read(); return saved ? { choice: saved.on ? 'on' : 'off', current: saved.current, pending: saved.pending } : { choice: 'new', current: null, pending: [] }; }
    catch { return { choice: 'damaged', current: null, pending: [] }; }
  }
  private change(change: Partial<Saved>) {
    let saved: Saved | null = null;
    try { saved = this.read(); } catch { fs.copyFileSync(path.join(this.root, KEY_FILE), path.join(this.root, KEY_FILE + '.unreadable')); }
    save(this.root, KEY_FILE, { version: 1, on: false, current: null, keys: [], pending: [], ...saved, ...change } satisfies Saved);
  }
  /** How many keys are kept here: a second one means some notes on Drive may still be encrypted with the earlier one. */
  count(): number { try { return this.read()?.keys.length ?? 0; } catch { return 0; } }
  /** A key kept here, or null: not kept, or the system could not open it (another user account, a reset Keychain). */
  key(id: string): Buffer | null {
    const known = this.opened.get(id); if (known) return known;
    try { const kept = this.read()?.keys.find((item) => item.id === id); if (!kept || !this.cipher) return null; const key = Buffer.from(this.cipher.decrypt(kept.key), 'base64'); if (keyIdOf(key) !== id) return null; this.opened.set(id, key); return key; } catch { return null; }
  }
  currentKey(): Buffer | null { const { current } = this.state(); return current ? this.key(current) : null; }
  /** Keeps a key, encrypted, and returns its id. */
  private keep(key: Buffer): { id: string; keys: Saved['keys'] } {
    if (!this.available()) throw new HubError('MEMORY_CIPHER', 'This computer cannot keep the key safely, so notes cannot be encrypted from here.');
    const id = keyIdOf(key); let keys: Saved['keys'] = []; try { keys = this.read()?.keys ?? []; } catch { /* Copied aside by change(). */ }
    const next = [...keys.filter((item) => item.id !== id), { id, key: this.cipher!.encrypt(key.toString('base64')) }].slice(-20); return { id, keys: next };
  }
  /** Turned on with a new key. */
  create(pending: string[]): string { const { id, keys } = this.keep(randomBytes(KEY_BYTES)); this.change({ on: true, current: id, keys, pending }); return id; }
  /** Turned on with a key from another computer or a recovery code. */
  adopt(key: Buffer): string { const { id, keys } = this.keep(key); this.change({ on: true, current: id, keys, pending: [] }); this.opened.delete(id); return id; }
  /** Turned on with a key kept here, or, with `current` a key this computer lacks, waiting for it: another computer encrypts the notes. */
  use(current: string | null, pending?: string[]) { this.change({ on: true, current, ...(pending ? { pending } : {}) }); }
  off() { this.change({ on: false, pending: [] }); }
  /** A project's Drive-only notes are here. */
  brought(project: string) { const { pending } = this.state(); if (pending.includes(project)) this.change({ pending: pending.filter((item) => item !== project) }); }
}
