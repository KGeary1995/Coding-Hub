import { nextCron, parseCron, previousCron } from './cron';

/**
 * When a bot routine is owed a run (docs/bots.md, section 4.3), for Trace's clock and the background runner's alike (the
 * runner's kit copies this file and cron.ts, so it may import nothing else). The latest scheduled time since `checkedAt`
 * is owed once, however many passed and however late (the owner's decision of 2026-12-07, as Hermes does; until then a
 * run more than 12 hours late was recorded missed instead).
 */
export const ROUTINE_TICK_MS = 30_000;
const DAY_MS = 86_400_000;
/** How far back a late run is looked for: cron.ts's own limit, eight years (a Feb 29 routine). */
const LOOK_BACK_DAYS = 366 * 8 + 2;
/** A routine that hit a rate limit waits this long (Hermes pauses such a job; Trace tries again after an hour). */
export const RATE_LIMIT_PAUSE_MS = 60 * 60_000;

export interface ClockRoutine { cron: string; timezone: string; checkedAt: string; paused?: boolean; pausedUntil?: string }
/** The run owed at `now`, or null: none due, paused, waiting out a rate limit, or an unreadable cron. */
export function dueRun(routine: ClockRoutine, now: Date): { at: Date } | null {
  if (routine.paused || routine.pausedUntil && Date.parse(routine.pausedUntil) > now.getTime()) return null;
  const cron = parseCron(routine.cron); if (!cron) return null;
  // Back to checkedAt only (what came before was dealt with), so a long gap costs one walk, and an ordinary tick a day or two.
  const checked = Date.parse(routine.checkedAt); const days = Math.min(LOOK_BACK_DAYS, Math.max(2, Math.ceil((now.getTime() - checked) / DAY_MS) + 2));
  let at: Date | null; try { at = previousCron(cron, routine.timezone, now, days); } catch { return null; }
  if (!at || at.getTime() <= checked) return null;
  return { at };
}
/** The next scheduled time after `now`, or null (paused, or none). */
export function nextRunOf(routine: ClockRoutine, now: Date): Date | null {
  if (routine.paused) return null; const cron = parseCron(routine.cron); if (!cron) return null;
  const from = routine.pausedUntil && Date.parse(routine.pausedUntil) > now.getTime() ? new Date(routine.pausedUntil) : now;
  try { return nextCron(cron, routine.timezone, from); } catch { return null; }
}
/**
 * Whether a run's error text says the provider limited it (a 429, a usage or rate limit). Only the run's error or result
 * text is given here, never the person's or an event's words.
 */
export function rateLimited(text: string): boolean { return /\b429\b|rate[ _-]?limit|usage limit|too many requests/i.test(text); }
