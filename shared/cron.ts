/**
 * Five-field cron in an IANA time zone, for bot routines (docs/bots.md, section 5.1). Pure and dependency-free: Trace,
 * its window and the background runner (copied into its kit) all use it.
 *
 * Fields: minute hour day-of-month month day-of-week; numbers, `*`, lists, ranges and steps; 0 or 7 is Sunday; when both
 * day fields are restricted either may match (Vixie cron). Times are found by walking the zone's local calendar, so a
 * local time that does not exist on a daylight-saving day runs at the same time plus the gap (as `new Date(y, m, d, h,
 * min)` resolves it, and as scheduled jobs behave), and one that happens twice runs once, the first time.
 */
export interface Cron { minutes: number[]; hours: number[]; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean }

const FIELDS: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const MINUTE = 60_000; const DAY = 86_400_000;

function field(text: string, [low, high]: [number, number]): number[] | null {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = part.match(/^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/); if (!match) return null;
    const step = match[4] === undefined ? 1 : Number(match[4]); if (step < 1) return null;
    const from = match[1] === '*' ? low : Number(match[2]); const to = match[1] === '*' ? high : match[3] !== undefined ? Number(match[3]) : match[4] !== undefined ? high : from;
    if (from < low || to > high || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/** The cron, or null when it is not five valid fields. */
export function parseCron(text: string): Cron | null {
  const parts = text.trim().split(/\s+/); if (parts.length !== 5 || text.length > 120) return null;
  const parsed = parts.map((part, index) => field(part, FIELDS[index])); if (parsed.some((value) => !value)) return null;
  const [minutes, hours, days, months, weekdays] = parsed as number[][];
  return { minutes, hours, days: new Set(days), months: new Set(months), weekdays: new Set(weekdays.map((day) => day % 7)), anyDay: parts[2] === '*', anyWeekday: parts[4] === '*' };
}

/** Whether the zone is one this computer's Intl knows (an IANA name). */
export function validZone(zone: string): boolean { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return zone.length > 0 && zone.length <= 64; } catch { return false; } }
/** This computer's IANA time zone, or UTC when Intl does not say. */
export const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
/** A zone's offset from UTC at that time, in minutes (0 when Intl cannot say). */
const offsetMinutes = (zone: string, at: Date) => { try { return Math.round(zoneOffset(at.getTime(), zone) / 60_000); } catch { return 0; } };
/** A zone's place as a person reads it: `America/Los_Angeles` is Los Angeles, `UTC` stays UTC. */
export const zoneCity = (zone: string) => zone.split('/').pop()!.replace(/_/g, ' ');
/** A zone with its offset now, for a list: "Los Angeles (UTC−08:00)", "London (UTC)", and UTC alone. */
export function zoneLabel(zone: string, at = new Date()): string {
  if (zone === 'UTC' || zone === 'Etc/UTC') return 'UTC';
  const minutes = offsetMinutes(zone, at); const sign = minutes < 0 ? '−' : '+'; const whole = Math.abs(minutes);
  return `${zoneCity(zone)} (UTC${minutes ? `${sign}${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}` : ''})`;
}
/**
 * The time zones to choose from by name (the routine editor, docs/bots.md section 6): this computer's first, as "Your
 * time zone", then every zone Intl knows by its offset now and name. A saved zone Intl does not list is kept, so it shows.
 */
export function zoneChoices(zones: readonly string[], local: string, current: string, at = new Date()): { value: string; label: string }[] {
  const others = [...new Set([...zones, ...(current && current !== local ? [current] : [])])].filter((zone) => zone !== local)
    .map((zone) => ({ value: zone, label: zoneLabel(zone, at), offset: offsetMinutes(zone, at) })).sort((a, b) => a.offset - b.offset || a.label.localeCompare(b.label));
  return [{ value: local, label: `Your time zone: ${zoneLabel(local, at)}` }, ...others.map(({ value, label }) => ({ value, label }))];
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** The zone's offset from UTC at an instant, in milliseconds (local wall clock minus UTC). */
export function zoneOffset(instant: number, zone: string): number {
  let format = formats.get(zone);
  if (!format) { format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); formats.set(zone, format); }
  const parts: Record<string, number> = {}; for (const part of format.formatToParts(new Date(instant))) if (part.type !== 'literal') parts[part.type] = Number(part.value);
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute);
  return wall - Math.floor(instant / MINUTE) * MINUTE;
}

/** Offsets run from -12 to +14 hours: the instants a wall time can be lie within this of it, on either side. */
const OFFSET_REACH = 15 * 3_600_000;
/**
 * The instant a local wall time (given as if it were UTC) happens in the zone: the first of two in an autumn overlap;
 * in a spring gap, the wall time plus the gap. The candidate offsets are the zone's at both ends of every instant the
 * wall time could be (15 hours either side), so a zone at +12 or more (Auckland's summer, Chatham, Kiritimati) is
 * sampled across its own change; sampling 12 hours either side missed it there.
 */
export function wallToInstant(wall: number, zone: string): number {
  const before = zoneOffset(wall - OFFSET_REACH, zone); const after = zoneOffset(wall + OFFSET_REACH, zone);
  const valid = [...new Set([before, after])].map((offset) => wall - offset).filter((instant) => zoneOffset(instant, zone) === wall - instant).sort((a, b) => a - b);
  // A gap only opens when the offset grows: the instant at the earlier (smaller) offset reads as the wall time plus the gap.
  return valid.length ? valid[0] : wall - Math.min(before, after);
}

function dayMatches(cron: Cron, year: number, month: number, day: number) {
  if (!cron.months.has(month + 1)) return false;
  const inMonth = cron.days.has(day); const weekday = cron.weekdays.has(new Date(Date.UTC(year, month, day)).getUTCDay());
  if (cron.anyDay && cron.anyWeekday) return true;
  if (cron.anyDay) return weekday; if (cron.anyWeekday) return inMonth;
  return inMonth || weekday;
}
/** The day's run instants in order, for the local date at `wallDay` (midnight, as if UTC). */
function timesOn(cron: Cron, zone: string, wallDay: number): number[] {
  const date = new Date(wallDay); if (!dayMatches(cron, date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())) return [];
  const instants = new Set<number>();
  for (const hour of cron.hours) for (const minute of cron.minutes) instants.add(wallToInstant(wallDay + hour * 3_600_000 + minute * MINUTE, zone));
  return [...instants].sort((a, b) => a - b);
}
const localDay = (instant: number, zone: string) => { const wall = instant + zoneOffset(instant, zone); return wall - (((wall % DAY) + DAY) % DAY); };
/** How far the walks look: Feb 29 needs up to eight years. */
const SEARCH_DAYS = 366 * 8 + 2;

/** The first run strictly after `after`, or null when there is none in eight years. */
export function nextCron(cron: Cron, zone: string, after: Date): Date | null {
  const start = localDay(after.getTime(), zone);
  for (let step = -1; step <= SEARCH_DAYS; step++) { const found = timesOn(cron, zone, start + step * DAY).find((instant) => instant > after.getTime()); if (found !== undefined) return new Date(found); }
  return null;
}
/** The latest run at or before `at`, looking back at most `days` days; null when none. */
export function previousCron(cron: Cron, zone: string, at: Date, days = SEARCH_DAYS): Date | null {
  const start = localDay(at.getTime(), zone);
  for (let step = -1; step <= days; step++) { const found = timesOn(cron, zone, start - step * DAY).filter((instant) => instant <= at.getTime()).at(-1); if (found !== undefined) return new Date(found); }
  return null;
}

/** A routine's schedule in plain words, for the picker (docs/bots.md, section 5.1). */
export type CronPick =
  | { kind: 'minutes'; every: 5 | 10 | 15 | 30 }
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'days'; time: string; days: number[] }
  | { kind: 'monthly'; day: number; time: string };
const clock = (time: string) => { const [hour, minute] = time.split(':').map(Number); return { hour, minute }; };
export function cronOf(pick: CronPick): string {
  if (pick.kind === 'minutes') return `*/${pick.every} * * * *`;
  if (pick.kind === 'hourly') return `${pick.minute} * * * *`;
  const { hour, minute } = clock(pick.time);
  if (pick.kind === 'daily') return `${minute} ${hour} * * *`;
  if (pick.kind === 'weekdays') return `${minute} ${hour} * * 1-5`;
  if (pick.kind === 'days') return `${minute} ${hour} * * ${[...new Set(pick.days)].sort((a, b) => a - b).join(',')}`;
  return `${minute} ${hour} ${pick.day} * *`;
}
const two = (value: number) => String(value).padStart(2, '0');
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The picker's choice a cron came from, or null when it is not one of them (the editor then shows the cron itself). */
export function pickOf(text: string): CronPick | null {
  const parts = text.trim().split(/\s+/); if (parts.length !== 5 || !parseCron(text)) return null;
  const [m, h, dom, mon, dow] = parts; const simple = (value: string) => /^\d{1,2}$/.test(value);
  const every = m.match(/^\*\/(5|10|15|30)$/);
  if (every && h === '*' && dom === '*' && mon === '*' && dow === '*') return { kind: 'minutes', every: Number(every[1]) as 5 | 10 | 15 | 30 };
  if (simple(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return { kind: 'hourly', minute: Number(m) };
  if (!simple(m) || !simple(h) || mon !== '*') return null;
  const time = `${two(Number(h))}:${two(Number(m))}`;
  if (dom === '*' && dow === '*') return { kind: 'daily', time };
  if (dom === '*' && dow === '1-5') return { kind: 'weekdays', time };
  if (dom === '*' && /^\d(,\d)*$/.test(dow)) return { kind: 'days', time, days: [...new Set(dow.split(',').map((day) => Number(day) % 7))].sort((a, b) => a - b) };
  if (simple(dom) && dow === '*') return { kind: 'monthly', day: Number(dom), time };
  return null;
}
/** A cron in words where the picker made it ("Weekdays at 08:00"), else the cron itself. */
export function describeCron(text: string): string {
  const pick = pickOf(text); if (!pick) return `Cron ${text.trim()}`;
  if (pick.kind === 'minutes') return `Every ${pick.every} minutes`;
  if (pick.kind === 'hourly') return `Every hour at :${two(pick.minute)}`;
  if (pick.kind === 'daily') return `Every day at ${pick.time}`;
  if (pick.kind === 'weekdays') return `Weekdays at ${pick.time}`;
  if (pick.kind === 'days') return `${pick.days.length === 7 ? 'Every day' : pick.days.map((day) => DAY_NAMES[day]).join(', ')} at ${pick.time}`;
  return `On day ${pick.day} of each month at ${pick.time}`;
}
