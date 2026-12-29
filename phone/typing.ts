import { textKeys, type KeyStroke } from '../src/runtime/screen-channel';

const BACKSPACE: KeyStroke[] = [{ keysym: 0xff08, code: 'Backspace', down: true }, { keysym: 0xff08, code: 'Backspace', down: false }];
/** What a person sees as one character: an emoji with its skin tone, or a flag, goes with one Backspace. */
const characters = (text: string) => [...new Intl.Segmenter().segment(text)].map((part) => part.segment);
/**
 * The keys that turn what the Screen's typing field held into what it holds now: Backspace over what went, then what
 * came. A phone's keyboard does not press keys: it puts in a word as it grows (h, he, hel…), swaps it for a suggestion,
 * or takes letters away, often naming no key, so only the text says what was typed.
 */
export function typedKeys(before: string, after: string): KeyStroke[] {
  const from = characters(before); const to = characters(after); let same = 0;
  while (same < from.length && same < to.length && from[same] === to[same]) same++;
  return [...from.slice(same).flatMap(() => BACKSPACE), ...textKeys(to.slice(same).join(''))];
}
