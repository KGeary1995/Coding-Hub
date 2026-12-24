import { describe, expect, it } from 'vitest';
import { KeepAwake, type AwakeFacts } from './awake';

function set(facts: AwakeFacts) {
  const held = new Set<number>(); let next = 0; const calls: string[] = []; let broken = false;
  const awake = new KeepAwake({ start: (type) => { calls.push(type); held.add(next); return next++; }, stop: (id) => { held.delete(id); } }, () => { if (broken) throw new Error('unreadable'); return facts; });
  return { awake, held, calls, breakIt: () => { broken = true; } };
}

describe('keeping the computer awake', () => {
  it('holds off sleep only while it is wanted, plugged in, and something can reach this computer', () => {
    for (const wanted of [true, false]) for (const onBattery of [true, false]) for (const reached of [true, false]) {
      const { awake, held } = set({ wanted, onBattery, reached }); awake.apply();
      expect(held.size, JSON.stringify({ wanted, onBattery, reached })).toBe(wanted && !onBattery && reached ? 1 : 0); expect(awake.holding).toBe(held.size === 1);
    }
  });
  it('asks once, and never for the screen; lets go on battery and holds again once plugged in', () => {
    const facts = { wanted: true, onBattery: false, reached: true }; const { awake, held, calls } = set(facts);
    // The first hold's number is 0, which still counts as one.
    awake.apply(); awake.apply(); expect(calls).toEqual(['prevent-app-suspension']); expect([...held]).toEqual([0]);
    facts.onBattery = true; awake.apply(); awake.apply(); expect(held.size).toBe(0);
    facts.onBattery = false; awake.apply(); expect([...held]).toEqual([1]);
  });
  it('lets go when the facts cannot be read', () => {
    const { awake, held, breakIt } = set({ wanted: true, onBattery: false, reached: true }); awake.apply(); breakIt(); awake.apply(); expect(held.size).toBe(0); expect(awake.holding).toBe(false);
  });
});
