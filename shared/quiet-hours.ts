import { validZone, zoneOffset } from './cron';

/** Quiet hours (docs/bots.md, section 14), for Trace and the background runner alike (its kit copies this file and cron.ts, so it may import nothing else). */
/** One quiet time a day, in a time zone (`HH:MM`; `from` after `to` runs past midnight; equal times mean none). */
export interface QuietHours { from: string; to: string; timezone: string }
export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/**
 * Whether `at` falls in quiet hours, on the wall clock of their time zone (zoneOffset, shared/cron.ts), so a
 * daylight-saving change moves them with the clock. Past midnight when `from` is after `to`; none when they are equal.
 */
export function inQuietHours(quiet: QuietHours | null | undefined, at: Date): boolean {
  if (!quiet || !CLOCK_TIME.test(quiet.from) || !CLOCK_TIME.test(quiet.to) || !validZone(quiet.timezone)) return false;
  const wall = new Date(at.getTime() + zoneOffset(at.getTime(), quiet.timezone)); const now = wall.getUTCHours() * 60 + wall.getUTCMinutes();
  const from = minutes(quiet.from); const to = minutes(quiet.to);
  return from === to ? false : from < to ? now >= from && now < to : now >= from || now < to;
}
