import { describe, expect, it } from 'vitest';
import { typedKeys } from './typing';

/** What the other computer ends up with, and how many Backspaces it took, when the field goes through these texts. */
function type(...fields: string[]) {
  let there = ''; let erased = 0; let before = '';
  for (const after of fields) {
    for (const key of typedKeys(before, after)) { if (!key.down || key.keysym === 0xffe1) continue; if (key.keysym === 0xff08) { there = [...new Intl.Segmenter().segment(there)].slice(0, -1).map((part) => part.segment).join(''); erased++; } else there += String.fromCodePoint(key.keysym > 0x01000000 ? key.keysym - 0x01000000 : key.keysym); }
    before = after;
  }
  return { there, erased };
}

describe('typing on the phone into the computer’s screen', () => {
  it('sends a word that the keyboard builds up once, not again at every letter', () => {
    expect(type('h', 'he', 'hel', 'hell', 'hello', 'hello ')).toEqual({ there: 'hello ', erased: 0 });
  });
  it('sends Backspace for what the keyboard takes away, though it names no key', () => {
    expect(type('hello', 'hell', 'hel', 'help')).toEqual({ there: 'help', erased: 2 });
    expect(type('hi', '')).toEqual({ there: '', erased: 2 });
  });
  it('swaps a word for the suggestion that was picked, keeping what they share', () => {
    expect(type('teh', 'the ')).toEqual({ there: 'the ', erased: 2 });
  });
  it('sends whole words, capitals, symbols and other alphabets, and nothing when nothing changed', () => {
    expect(type('Fix it! é 日本 👍')).toEqual({ there: 'Fix it! é 日本 👍', erased: 0 });
    expect(type('👍a', '👍')).toEqual({ there: '👍', erased: 1 });
    expect(type('a👍🏽', 'a')).toEqual({ there: 'a', erased: 1 }); expect(type('ok 🇺🇸', 'ok ')).toEqual({ there: 'ok ', erased: 1 });
    expect(type('👍', '👍🏽')).toEqual({ there: '👍🏽', erased: 1 });
    expect(typedKeys('same', 'same')).toEqual([]);
  });
});
