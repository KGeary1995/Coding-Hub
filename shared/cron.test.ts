import { describe, expect, it } from 'vitest';
import { cronOf, describeCron, type CronPick, nextCron, parseCron, pickOf, previousCron, validZone, wallToInstant } from './cron';

const next = (text: string, zone: string, after: string) => nextCron(parseCron(text)!, zone, new Date(after))?.toISOString();
const previous = (text: string, zone: string, at: string) => previousCron(parseCron(text)!, zone, new Date(at))?.toISOString();

describe('cron', () => {
  it('reads five fields with lists, ranges and steps, and refuses anything else', () => {
    expect(parseCron('*/15 8-18 * * 1-5')).toMatchObject({ minutes: [0, 15, 30, 45], hours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18] });
    expect([...parseCron('0 0 * * 7')!.weekdays]).toEqual([0]);
    expect(parseCron('5/20 * * * *')!.minutes).toEqual([5, 25, 45]);
    for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'MON * * * *', '* * * * * *']) expect(parseCron(bad)).toBeNull();
  });

  it('finds the next and previous run in a zone', () => {
    expect(next('0 8 * * 1-5', 'Europe/London', '2026-12-04T09:00:00Z')).toBe('2026-12-07T08:00:00.000Z');
    expect(next('0 8 * * *', 'America/New_York', '2026-12-06T12:00:00Z')).toBe('2026-12-06T13:00:00.000Z');
    expect(next('0 8 * * *', 'Asia/Tokyo', '2026-12-06T12:00:00Z')).toBe('2026-12-06T23:00:00.000Z');
    expect(previous('0 8 * * *', 'UTC', '2026-12-06T07:00:00Z')).toBe('2026-12-05T08:00:00.000Z');
    expect(previous('0 8 * * *', 'UTC', '2026-12-06T08:00:00Z')).toBe('2026-12-06T08:00:00.000Z');
    expect(next('0 0 29 2 *', 'UTC', '2026-03-01T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z');
  });

  it('matches either day field when both are restricted, as Vixie cron does', () => {
    // Friday 2026-11-13 is both; Friday 2026-11-20 only a Friday; 2026-12-13 (a Sunday) only the 13th.
    expect(next('0 0 13 * 5', 'UTC', '2026-11-14T00:00:00Z')).toBe('2026-11-20T00:00:00.000Z');
    expect(next('0 0 13 * 5', 'UTC', '2026-12-12T00:00:00Z')).toBe('2026-12-13T00:00:00.000Z');
  });

  it('runs a time a spring-forward night skips at that time plus the gap, and an autumn time once', () => {
    // New York, 2026-03-08: 02:00 EST becomes 03:00 EDT, so 02:30 runs at 03:30 EDT (07:30Z).
    expect(next('30 2 * * *', 'America/New_York', '2026-03-07T12:00:00Z')).toBe('2026-03-08T07:30:00.000Z');
    expect(next('30 2 * * *', 'America/New_York', '2026-03-08T07:30:00Z')).toBe('2026-03-09T06:30:00.000Z');
    // 2026-11-01: 01:30 happens twice (EDT, then EST); it runs at the first (05:30Z), and next day at 06:30Z.
    expect(next('30 1 * * *', 'America/New_York', '2026-10-31T12:00:00Z')).toBe('2026-11-01T05:30:00.000Z');
    expect(next('30 1 * * *', 'America/New_York', '2026-11-01T05:30:00Z')).toBe('2026-11-02T06:30:00.000Z');
    // London, 2026-03-29: 01:00 GMT becomes 02:00 BST.
    expect(wallToInstant(Date.UTC(2026, 2, 29, 1, 30), 'Europe/London')).toBe(Date.UTC(2026, 2, 29, 1, 30));
    expect(next('30 1 * * *', 'Europe/London', '2026-03-28T12:00:00Z')).toBe('2026-03-29T01:30:00.000Z');
    // Every 30 minutes across the gap: no time is run twice, none is lost from the clock's point of view.
    const cron = parseCron('*/30 * * * *')!; const seen: string[] = []; let at = new Date('2026-03-08T06:00:00Z');
    for (let i = 0; i < 4; i++) { at = nextCron(cron, 'America/New_York', at)!; seen.push(at.toISOString()); }
    expect(seen).toEqual(['2026-03-08T06:30:00.000Z', '2026-03-08T07:00:00.000Z', '2026-03-08T07:30:00.000Z', '2026-03-08T08:00:00.000Z']);
  });

  it('knows IANA zones', () => { expect(validZone('America/New_York')).toBe(true); expect(validZone('Mars/Base')).toBe(false); expect(validZone('')).toBe(false); });

  it('turns the plain-words picker into cron and back', () => {
    const picks = [{ kind: 'minutes', every: 15 }, { kind: 'hourly', minute: 5 }, { kind: 'daily', time: '08:30' }, { kind: 'weekdays', time: '09:00' }, { kind: 'days', time: '18:00', days: [1, 3, 5] }, { kind: 'monthly', day: 1, time: '07:00' }] satisfies CronPick[];
    for (const pick of picks) expect(pickOf(cronOf(pick))).toEqual(pick);
    expect(cronOf({ kind: 'weekdays', time: '08:00' })).toBe('0 8 * * 1-5');
    expect(describeCron('0 8 * * 1-5')).toBe('Weekdays at 08:00');
    expect(describeCron('0 18 * * 1,3,5')).toBe('Mon, Wed, Fri at 18:00');
    expect(describeCron('0 9-17 * * *')).toBe('Cron 0 9-17 * * *');
  });
});
