import { nextCron, parseCron, previousCron } from './cron';

/**
 * When a bot routine is owed a run (docs/bots.md, section 4.3), for Trace's clock and the background runner's alike (the
 * runner's kit copies this file and cron.ts, so it may import nothing else). The rule is scheduled jobs' (1.39.0): the
 * latest scheduled time since `checkedAt` is owed once, however many passed; more than 12 hours ago it is missed, not run.
 */
export const CATCH_UP_MS = 12 * 60 * 60_000;
export const ROUTINE_TICK_MS = 30_000;
/** A routine that hit a rate limit waits this long (Hermes pauses such a job; Trace tries again after an hour). */
export const RATE_LIMIT_PAUSE_MS = 60 * 60_000;

export interface ClockRoutine { cron: string; timezone: string; checkedAt: string; paused?: boolean; pausedUntil?: string }
/** The run owed at `now`, or null: none due, paused, waiting out a rate limit, or an unreadable cron. */
export function dueRun(routine: ClockRoutine, now: Date): { at: Date; missed: boolean } | null {
  if (routine.paused || routine.pausedUntil && Date.parse(routine.pausedUntil) > now.getTime()) return null;
  const cron = parseCron(routine.cron); if (!cron) return null;
  let at: Date | null; try { at = previousCron(cron, routine.timezone, now, 400); } catch { return null; }
  if (!at || at.getTime() <= Date.parse(routine.checkedAt)) return null;
  return { at, missed: now.getTime() - at.getTime() > CATCH_UP_MS };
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
