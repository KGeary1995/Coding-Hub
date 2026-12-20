import { describe, expect, it } from 'vitest';
import { wrapFocus } from './sheets';
import { keyedPlan } from './keyed';
import { textScale } from './text-scale';

describe('Tab inside an open sheet (audit A1)', () => {
  it('wraps from the last control to the first and back, and enters the sheet from its title', () => {
    expect(wrapFocus(4, 5, false)).toBe(0); expect(wrapFocus(0, 5, true)).toBe(4);
    expect(wrapFocus(-1, 5, false)).toBe(0); expect(wrapFocus(-1, 5, true)).toBe(4);
  });
  it('leaves a move inside the sheet to the browser, and a sheet with nothing to focus', () => {
    expect(wrapFocus(1, 5, false)).toBeNull(); expect(wrapFocus(3, 5, true)).toBeNull(); expect(wrapFocus(-1, 0, false)).toBeNull();
  });
});

describe('the channel list redrawn in place (audit A2/A8)', () => {
  const drawn = [{ key: 'a', sig: '<li>A Ready</li>' }, { key: 'b', sig: '<li>B Ready</li>' }];
  it('changes nothing when every card looks as it did, in the same order', () => {
    expect(keyedPlan(drawn, [...drawn])).toEqual({ rebuild: new Set(), same: true });
  });
  it('draws again only the card that changed, and a new one', () => {
    const plan = keyedPlan(drawn, [{ key: 'a', sig: '<li>A Working</li>' }, drawn[1], { key: 'c', sig: '<li>C</li>' }]);
    expect([...plan.rebuild]).toEqual(['a', 'c']); expect(plan.same).toBe(false);
  });
  it('counts a new order or a removed card as a change, with nothing to draw again', () => {
    expect(keyedPlan(drawn, [drawn[1], drawn[0]])).toEqual({ rebuild: new Set(), same: false });
    expect(keyedPlan(drawn, [drawn[0]])).toEqual({ rebuild: new Set(), same: false });
  });
});

describe('the phone\'s text size as a scale (audit A5)', () => {
  it('is 1 at the default, grows with the unit, and stays 1 for a reading it cannot use', () => {
    expect(textScale(16)).toBe(1); expect(textScale(20)).toBe(1.25); expect(textScale(32)).toBe(2); expect(textScale(16.004)).toBe(1);
    expect(textScale(0)).toBe(1); expect(textScale(Number.NaN)).toBe(1);
  });
});
