/**
 * The computer sleeps for `ms`, for tests on fake timers that fake Date too: the clock goes on, and each timer that came
 * due meanwhile fires once as it wakes, as real ones do (fake-timers' `jump`, which Vitest does not give a name of its own).
 */
export function sleepFor(ms: number) { (setTimeout as unknown as { clock: { jump(ms: number): number } }).clock.jump(ms); }
/** What a SleepWatch that saw one sleep, between these times, says of a time since. */
export const sleptBetween = (from: number, to: number) => (since: number) => Math.max(0, to - Math.max(from, since));
