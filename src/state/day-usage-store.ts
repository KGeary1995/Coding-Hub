import { create } from 'zustand';
import { elsewhereTotal, localDay, type DayUsage, type LogUsage } from '../../shared/hub';
import { workbench } from '../runtime/workbench';

/** Today's usage from the CLIs' own logs (see DayUsage on the host), for the status bar's Today total. */
export const useDayUsage = create<{ usage: DayUsage | null; days: LogUsage | null }>(() => ({ usage: null, days: null }));
let reading = false; let readingDays = false;
/**
 * The next read of a day not caught up yet. One at a time: the status bar also asks every 15 s, and each answer that is
 * not caught up used to start another chain, so reads came closer and closer together. Each read blocks the host for up
 * to about 0.1 s, so they are a second apart.
 */
let followUp: ReturnType<typeof setTimeout> | null = null;
export const FOLLOW_UP_MS = 1000;
/** Every day's usage from the CLIs' logs (the last 60 days), for the Usage screen; read again until caught up. */
export async function refreshUsageDays() {
  if (readingDays) return; readingDays = true;
  try { const days = await workbench<LogUsage>({ action: 'usage-days' }); useDayUsage.setState({ days }); if (!days.complete) setTimeout(() => void refreshUsageDays(), 300); }
  catch { /* The Usage screen falls back to Trace's own runs. */ }
  finally { readingDays = false; }
}
/**
 * How often the Usage screen reads every day's logs again as usage changes: each read blocks the host for up to about
 * 0.1 s, and usage changes as runs report, many times a minute while agents work (audit A10). Opening the screen and
 * Refresh read at once.
 */
export const DAYS_EVERY_MS = 15_000;
/** When the next read may start: now, or once `every` has passed since the last; null while one is already waiting. */
export function nextDaysRead(last: number, now: number, waiting: boolean, every = DAYS_EVERY_MS): number | null { return waiting ? null : Math.max(0, last + every - now); }
let lastDays = 0; let daysTimer: ReturnType<typeof setTimeout> | null = null;
/** Reads every day's logs again, at most every DAYS_EVERY_MS; `now`: at once (the screen opened, or Refresh). */
export function refreshUsageDaysSoon(now = false) {
  const read = () => { daysTimer = null; lastDays = Date.now(); void refreshUsageDays(); };
  if (now) { if (daysTimer) clearTimeout(daysTimer); read(); return; }
  const wait = nextDaysRead(lastDays, Date.now(), daysTimer !== null); if (wait === null) return;
  if (wait === 0) read(); else daysTimer = setTimeout(read, wait);
}
export async function refreshDayUsage() {
  if (reading) return; reading = true;
  // A long day's logs take more than one read: the next follows shortly, until they are caught up.
  try { const usage = await workbench<DayUsage>({ action: 'usage-today' }); if (JSON.stringify(usage) !== JSON.stringify(useDayUsage.getState().usage)) useDayUsage.setState({ usage }); if (!usage.complete) followUp ??= setTimeout(() => { followUp = null; void refreshDayUsage(); }, FOLLOW_UP_MS); }
  catch { /* Kept as it was; the status bar falls back to Trace's own runs. */ }
  finally { reading = false; }
}
/**
 * The day's total: this computer's from the CLIs' logs, which include use outside Trace, or Trace's own runs when those are
 * ahead (the logs are read every few seconds, and a long day's first read takes more than one pass), plus the other
 * computers' for the same day (`others`, from the sync folder). `here` is this computer's alone.
 */
export function dayTotal(logs: DayUsage | null, trace: { tokens: number; cost: number | null }, now = new Date()) {
  const current = logs && logs.day === localDay(now) ? logs : null;
  const fromLogs = current ? current.claude + current.codex + (current.gemini ?? 0) + (current.hermes ?? 0) : null;
  const here = fromLogs === null || fromLogs < trace.tokens ? { ...trace, logs: null } : { tokens: fromLogs, cost: current!.cost, logs: current };
  const others = current?.others ?? []; const elsewhere = elsewhereTotal(others);
  return { ...here, tokens: here.tokens + elsewhere.tokens, cost: here.cost === null ? elsewhere.cost : here.cost + (elsewhere.cost ?? 0), here: here.tokens, others };
}
