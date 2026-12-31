import { afterEach, describe, expect, it, vi } from 'vitest';
import { AWAKE_STEP_MS, AwakeTimer, SETTLED_MS, SLEPT_MS, SleepWatch } from './awake-time';
import { sleepFor } from './asleep.fixture';

afterEach(() => { vi.useRealTimers(); });
const minutes = (count: number) => count * 60_000;

describe('time awake', () => {
  it('ends after its time awake, however long the computer slept meanwhile', async () => {
    vi.useFakeTimers(); let ended = 0; new AwakeTimer(minutes(10), () => { ended++; });
    // As on 2026-12-31: 2 seconds awake, then 16 minutes asleep.
    await vi.advanceTimersByTimeAsync(2000); sleepFor(minutes(16)); expect(ended).toBe(0);
    await vi.advanceTimersByTimeAsync(minutes(9)); expect(ended).toBe(0); sleepFor(minutes(600)); expect(ended).toBe(0);
    await vi.advanceTimersByTimeAsync(minutes(1)); expect(ended).toBe(1); await vi.advanceTimersByTimeAsync(minutes(60)); expect(ended).toBe(1);
    // What it replaces, for comparison: an ordinary timer is over as the computer wakes.
    let plain = 0; setTimeout(() => { plain++; }, minutes(10)); await vi.advanceTimersByTimeAsync(2000); sleepFor(minutes(16)); expect(plain).toBe(1);
  });
  it('ends at its time when the computer never slept, also with a clock that stands still or goes back', async () => {
    vi.useFakeTimers(); let ended = 0; new AwakeTimer(12_345, () => { ended++; }); await vi.advanceTimersByTimeAsync(12_344); expect(ended).toBe(0); await vi.advanceTimersByTimeAsync(1); expect(ended).toBe(1);
    vi.useRealTimers(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); new AwakeTimer(minutes(5), () => { ended++; }); await vi.advanceTimersByTimeAsync(minutes(5) - 1); expect(ended).toBe(1); await vi.advanceTimersByTimeAsync(1); expect(ended).toBe(2);
    vi.useRealTimers(); vi.useFakeTimers(); new AwakeTimer(minutes(1), () => { ended++; }); await vi.advanceTimersByTimeAsync(1000); vi.setSystemTime(Date.now() - minutes(60)); await vi.advanceTimersByTimeAsync(minutes(1)); expect(ended).toBe(3);
  });
  it('counts a late look as time awake while it is short of sleep', async () => {
    vi.useFakeTimers(); let ended = 0; new AwakeTimer(minutes(1), () => { ended++; }); vi.setSystemTime(Date.now() + 20_000); await vi.advanceTimersByTimeAsync(39_999); expect(ended).toBe(0); await vi.advanceTimersByTimeAsync(1); expect(ended).toBe(1);
  });
  it('starts again from the whole time when refreshed, and does nothing once cleared or over', async () => {
    vi.useFakeTimers(); let ended = 0; const idle = new AwakeTimer(7000, () => { ended++; });
    for (let n = 0; n < 5; n++) { await vi.advanceTimersByTimeAsync(6999); idle.refresh(); } expect(ended).toBe(0); await vi.advanceTimersByTimeAsync(7000); expect(ended).toBe(1);
    idle.refresh(); await vi.advanceTimersByTimeAsync(minutes(1)); expect(ended).toBe(1);
    const stopped = new AwakeTimer(7000, () => { ended++; }); stopped.clear(); stopped.refresh(); await vi.advanceTimersByTimeAsync(minutes(1)); expect(ended).toBe(1); expect(vi.getTimerCount()).toBe(0);
  });
  it('takes a computer that stood still for a moment for no sleep: only a look over 30 seconds late', async () => {
    vi.useFakeTimers(); for (const [late, slept] of [[20_000, false], [SLEPT_MS + AWAKE_STEP_MS, false], [SLEPT_MS + AWAKE_STEP_MS + 1, true]] as const) { const watch = new SleepWatch().start(); const start = Date.now(); vi.setSystemTime(start + late); expect(watch.settled(), String(late)).toBe(!slept); expect(watch.slept(start)).toBe(slept ? late : 0); watch.stop(); }
  });
  it('is awake for good a minute after a clock that ran ahead is set right, and keeps a sleep whose clock is set back a little on waking', async () => {
    vi.useFakeTimers(); const day = minutes(24 * 60); const watch = new SleepWatch().start(); vi.setSystemTime(Date.now() + day); expect(watch.settled()).toBe(false); vi.setSystemTime(Date.now() - day); const right = Date.now(); expect(watch.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLED_MS); expect(watch.settled()).toBe(true); expect(watch.slept(right)).toBe(0); watch.stop();
    const next = new SleepWatch().start(); const start = Date.now(); vi.setSystemTime(start + minutes(16)); expect(next.settled()).toBe(false); vi.setSystemTime(Date.now() - 1000); expect(next.settled()).toBe(false); expect(next.slept(start)).toBe(minutes(16) - 1000);
    await vi.advanceTimersByTimeAsync(SETTLED_MS - 1); expect(next.settled()).toBe(false); await vi.advanceTimersByTimeAsync(1); expect(next.settled()).toBe(true); next.stop();
  });
  it('forgets no sleep of a time that began before them, however many there were', async () => {
    vi.useFakeTimers(); const watch = new SleepWatch().start(); const start = Date.now(); let slept = minutes(8 * 60);
    await vi.advanceTimersByTimeAsync(AWAKE_STEP_MS); vi.setSystemTime(Date.now() + slept); expect(watch.slept(start)).toBe(slept);
    // Begun between two of them, with hours awake on either side.
    for (let n = 0; n < 720; n++) await vi.advanceTimersByTimeAsync(AWAKE_STEP_MS); const between = Date.now(); for (let n = 0; n < 720; n++) await vi.advanceTimersByTimeAsync(AWAKE_STEP_MS); const before = slept;
    for (let n = 0; n < 700; n++) { await vi.advanceTimersByTimeAsync(AWAKE_STEP_MS); vi.setSystemTime(Date.now() + minutes(16)); slept += minutes(16); expect(watch.slept(start)).toBe(slept); expect(watch.slept(between)).toBe(slept - before); }
    // What began since is still told apart.
    const late = Date.now(); await vi.advanceTimersByTimeAsync(AWAKE_STEP_MS); vi.setSystemTime(Date.now() + minutes(3)); expect(watch.slept(late)).toBe(minutes(3)); watch.stop();
  });
  it('says how much of a time since was sleep, and that a brief wake is not yet a wake', async () => {
    vi.useFakeTimers(); const watch = new SleepWatch().start(); const start = Date.now(); expect(watch.settled()).toBe(true); await vi.advanceTimersByTimeAsync(minutes(2)); expect(watch.slept(start)).toBe(0); expect(watch.settled()).toBe(true);
    // Asked before the watch's own next look: it looks first.
    vi.setSystemTime(Date.now() + minutes(16)); expect(watch.settled()).toBe(false); const woke = Date.now(); expect(watch.slept(start)).toBeGreaterThanOrEqual(minutes(16)); expect(watch.slept(start)).toBeLessThanOrEqual(minutes(16) + AWAKE_STEP_MS); expect(watch.slept(woke)).toBe(0); expect(watch.slept(woke - minutes(4))).toBe(minutes(4));
    await vi.advanceTimersByTimeAsync(SETTLED_MS - 1); expect(watch.settled()).toBe(false); await vi.advanceTimersByTimeAsync(1); expect(watch.settled()).toBe(true);
    // A second sleep: both are counted, and the minute starts again.
    vi.setSystemTime(Date.now() + minutes(30)); expect(watch.settled()).toBe(false); expect(watch.slept(start)).toBeGreaterThanOrEqual(minutes(46)); watch.stop(); expect(vi.getTimerCount()).toBe(0);
  });
});
