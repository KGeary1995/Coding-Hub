import { describe, expect, it } from 'vitest';
import { onScreenReader, screenReaderOn, setScreenReaderChoice, setScreenReaderSystem } from './screen-reader';

describe('screen reader support in terminals', () => {
  it('is on when the person chose it or the OS reports a screen reader, and tells listeners only when that changes', () => {
    const heard: boolean[] = []; const stop = onScreenReader((on) => heard.push(on));
    expect(screenReaderOn()).toBe(false);
    setScreenReaderSystem(true); expect(screenReaderOn()).toBe(true);
    setScreenReaderChoice(true); setScreenReaderSystem(false); expect(screenReaderOn()).toBe(true);
    setScreenReaderChoice(false); expect(screenReaderOn()).toBe(false);
    setScreenReaderChoice(false);
    expect(heard).toEqual([true, true, true, false]);
    stop(); setScreenReaderChoice(true); expect(heard).toHaveLength(4); setScreenReaderChoice(false);
  });
});
