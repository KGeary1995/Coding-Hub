import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { codeOf, EXTRA, keyIdOf, keyOfCode, seal, sealedWith, unseal } from './sealed-notes';

const key = randomBytes(32); const mine = (id: string) => id === keyIdOf(key) ? key : null; const id = randomUUID(); const text = JSON.stringify({ title: 'Décision ✓', content: 'Body' });
describe('an encrypted note', () => {
  it('opens to the same text, holds none of it, and is the same few bytes longer whatever its length', () => {
    for (const value of [text, '', 'x'.repeat(100_000)]) { const file = seal(value, key, 'clinic', id); expect(file.length).toBe(Buffer.byteLength(value) + EXTRA); expect(unseal(file, mine, 'clinic', id)).toBe(value); }
    const file = seal(text, key, 'clinic', id); for (const word of ['content', 'Body', 'clinic', id]) expect(file.includes(word)).toBe(false); expect(sealedWith(file)).toBe(keyIdOf(key));
  });
  it('is never the same twice, so equal notes cannot be told on Drive', () => { expect(seal(text, key, 'clinic', id).equals(seal(text, key, 'clinic', id))).toBe(false); });
  it('does not open once any byte is changed, when cut short, with another key, or under another name or project', () => {
    const file = seal(text, key, 'clinic', id);
    for (let at = 0; at < file.length; at++) { const changed = Buffer.from(file); changed[at] ^= 1; expect(unseal(changed, () => key, 'clinic', id), `byte ${at}`).toBeNull(); }
    for (const length of [0, 4, EXTRA - 1, EXTRA, file.length - 1]) expect(unseal(file.subarray(0, length), mine, 'clinic', id)).toBeNull();
    expect(unseal(file, () => randomBytes(32), 'clinic', id)).toBeNull(); expect(unseal(file, () => null, 'clinic', id)).toBeNull();
    expect(unseal(file, mine, 'clinic', randomUUID())).toBeNull(); expect(unseal(file, mine, 'other', id)).toBeNull(); expect(unseal(Buffer.from(text), mine, 'clinic', id)).toBeNull();
  });
});
describe('a recovery code', () => {
  it('gives the key back, also typed in lower case, with spaces, or O for 0 and l for 1', () => {
    for (const each of [key, Buffer.alloc(32), Buffer.alloc(32, 255), randomBytes(32)]) { const code = codeOf(each); expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}$/); expect(keyOfCode(code)?.equals(each)).toBe(true); expect(keyOfCode(` ${code.toLowerCase().replaceAll('-', ' ')} `)?.equals(each)).toBe(true); expect(keyOfCode(code.replaceAll('0', 'O').replaceAll('1', 'l'))?.equals(each)).toBe(true); }
  });
  it('is refused with any one letter wrong, two swapped, or some missing', () => {
    const code = codeOf(key).replaceAll('-', '');
    for (let at = 0; at < code.length; at++) expect(keyOfCode(code.slice(0, at) + (code[at] === '7' ? '8' : '7') + code.slice(at + 1))).toBeNull();
    const at = [...code].findIndex((letter, index) => index > 0 && letter !== code[index - 1]); expect(keyOfCode(code.slice(0, at - 1) + code[at] + code[at - 1] + code.slice(at + 1))).toBeNull();
    for (const bad of ['', code.slice(1), code + '0', 'U'.repeat(56), 'not a code']) expect(keyOfCode(bad)).toBeNull();
  });
});
