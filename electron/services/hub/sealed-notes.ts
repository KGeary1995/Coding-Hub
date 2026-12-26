import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { SEALED, type NoteFormat } from './memory';

/**
 * A note encrypted for Google Drive (`<id>.sealed`), AES-256-GCM: "TRNS", version, key id, a random nonce, the note's
 * text encrypted, and the tag. The tag also covers the header, the project and the note's id, so a file that was
 * changed, renamed, or moved to another project does not open. Every file has the same bytes beyond its text (EXTRA), so
 * a note's size still tells whether the two sides hold the same one.
 */
const MAGIC = Buffer.from('TRNS\x01', 'latin1'); const ID_BYTES = 8; const NONCE = 12; const TAG = 16; const HEAD = MAGIC.length + ID_BYTES + NONCE;
export const EXTRA = HEAD + TAG; export const KEY_BYTES = 32;
export const KEY_ID = /^[0-9a-f]{16}$/;
/** A key's public name: made from the key, so a key typed or sent by another computer is known to be the right one. Tells nothing of the key itself. */
export const keyIdOf = (key: Buffer) => createHash('sha256').update('trace-memory-key-id\0').update(key).digest().subarray(0, ID_BYTES).toString('hex');
const bound = (head: Buffer, project: string, id: string) => Buffer.concat([head, Buffer.from(`\0${project}\0${id}`, 'utf8')]);

export function seal(text: string, key: Buffer, project: string, id: string): Buffer {
  const head = Buffer.concat([MAGIC, Buffer.from(keyIdOf(key), 'hex'), randomBytes(NONCE)]);
  const cipher = createCipheriv('aes-256-gcm', key, head.subarray(HEAD - NONCE), { authTagLength: TAG }); cipher.setAAD(bound(head, project, id));
  return Buffer.concat([head, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
}
/** The id of the key a file was encrypted with, or null when it is not such a file. */
export const sealedWith = (data: Buffer) => data.length >= EXTRA && data.subarray(0, MAGIC.length).equals(MAGIC) ? data.subarray(MAGIC.length, MAGIC.length + ID_BYTES).toString('hex') : null;
/** The note's text, or null: another key, another place, changed or cut short. */
export function unseal(data: Buffer, keyFor: (id: string) => Buffer | null, project: string, id: string): string | null {
  const named = sealedWith(data); const key = named && keyFor(named); if (!key) return null; const head = data.subarray(0, HEAD);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(HEAD - NONCE), { authTagLength: TAG }); decipher.setAAD(bound(head, project, id)); decipher.setAuthTag(data.subarray(data.length - TAG));
    return Buffer.concat([decipher.update(data.subarray(HEAD, data.length - TAG)), decipher.final()]).toString('utf8');
  } catch { return null; }
}
/** Encrypted notes for a MemoryService: written with `current()`'s key (null: refused), read with whichever key the file names. */
export function sealedFormat(current: () => Buffer | null, keyFor: (id: string) => Buffer | null): NoteFormat {
  return { extension: SEALED, extra: EXTRA, read: (data, project, id) => unseal(data, keyFor, project, id),
    write: (text, project, id) => { const key = current(); if (!key) throw new Error('No key for the notes on Drive.'); return seal(text, key, project, id); } };
}

/** Crockford's base 32: no I, L, O or U, so a code read aloud or copied by hand is not mistaken. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; const CHECK = 3;
const check = (key: Buffer) => createHash('sha256').update('trace-memory-code\0').update(key).digest().subarray(0, CHECK);
/** The key as a person keeps it: 56 letters and digits in groups of four, the last of them a checksum. */
export function codeOf(key: Buffer): string {
  let bits = ''; for (const byte of Buffer.concat([key, check(key)])) bits += byte.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g)!.map((five) => LETTERS[parseInt(five, 2)]).join('').match(/.{4}/g)!.join('-');
}
/** The key in a typed code, or null when it is not one (a letter wrong, some missing). Case, spaces and dashes do not matter; O is 0, I and L are 1. */
export function keyOfCode(code: string): Buffer | null {
  const text = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); if (text.length !== (KEY_BYTES + CHECK) * 8 / 5 || [...text].some((letter) => !LETTERS.includes(letter))) return null;
  const bits = [...text].map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map((eight) => parseInt(eight, 2))); const key = bytes.subarray(0, KEY_BYTES);
  return check(key).equals(bytes.subarray(KEY_BYTES)) ? Buffer.from(key) : null;
}
