/**
 * Time the computer was awake (docs/bots.md, section 4.3). A timer goes on through sleep: a run that began in one of a Mac's
 * brief wakes (2 seconds, then 16 minutes asleep) was over its 10 minutes as the Mac woke, having done nothing (2026-12-31).
 * Sleep is seen as a gap between two looks at the clock, which holds on Windows and macOS and in the background runner,
 * where Electron's powerMonitor is not. Copied into the runner kit (kit.ts), so it imports nothing.
 */
/** How often the clock is looked at, and how much later than planned a look must be for the computer to have slept. */
export const AWAKE_STEP_MS = 5_000; export const SLEPT_MS = 30_000;
/** How long after sleep the computer counts as really awake: of 88 brief wakes on a Mac, 86 were over within 45 seconds (2026-12-31). */
export const SETTLED_MS = 60_000;

/** As `setTimeout`, counting only time awake. `refresh` starts it again from the whole time; neither it nor `clear` does anything once it is over. */
export class AwakeTimer {
  private left: number; private last = Date.now(); private step = 0; private over = false; private timer!: ReturnType<typeof setTimeout>;
  constructor(private ms: number, private done: () => void) { this.left = ms; this.next(); }
  private next() {
    this.step = Math.min(this.left, AWAKE_STEP_MS); this.last = Date.now();
    this.timer = setTimeout(() => {
      // Asleep since the last look: only the step planned is counted. Never less than it, whatever the clock was set to.
      const passed = Date.now() - this.last; this.left -= passed > this.step + SLEPT_MS ? this.step : Math.max(passed, this.step);
      if (this.left > 0) this.next(); else { this.over = true; this.done(); }
    }, this.step); this.timer.unref?.();
  }
  refresh() { if (this.over) return; clearTimeout(this.timer); this.left = this.ms; this.next(); }
  clear() { this.over = true; clearTimeout(this.timer); }
}

/** Notes when the computer slept, from when it starts: how much of a time since was sleep, and whether it is awake for good now. */
export class SleepWatch {
  private last: number; /** Every sleep since it started: two numbers each, about 90 a day at most seen, and a team objective of days needs the first ones. */ private gaps: { from: number; to: number }[] = []; private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private now: () => number = Date.now) { this.last = now(); }
  start() { if (!this.timer) { this.last = this.now(); this.timer = setInterval(() => this.look(), AWAKE_STEP_MS); this.timer.unref?.(); } return this; }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private look() {
    const now = this.now();
    // The clock was set back: no sleep ended later than now, or nothing scheduled would start until the clock is there again.
    if (now < this.last) for (const gap of this.gaps) { gap.to = Math.min(gap.to, now); gap.from = Math.min(gap.from, gap.to); }
    if (this.timer && now - this.last > AWAKE_STEP_MS + SLEPT_MS) { this.gaps.push({ from: this.last, to: now }); }
    this.last = now;
  }
  /** Milliseconds asleep since a time (as Date.now gives it). */
  slept(since: number): number { this.look(); return this.gaps.reduce((sum, gap) => sum + Math.max(0, gap.to - Math.max(gap.from, since)), 0); }
  /** Whether work nobody asked for just now may start: not in the first minute after sleep, which may be a brief wake. */
  settled(): boolean { this.look(); const gap = this.gaps.at(-1); return !gap || this.now() - gap.to >= SETTLED_MS; }
}
/** Starts the app's watch, and gives what bots, their chats and Discord's messages ask of it: main.ts hands all three the same. */
export function sleepTold(watch: SleepWatch) { watch.start(); return { slept: (since: number) => watch.slept(since), settled: () => watch.settled() }; }
export type SleepTold = ReturnType<typeof sleepTold>;
