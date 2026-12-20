import { describe, expect, it } from 'vitest';
import { cronOf, describeCron, type CronPick, nextCron, parseCron, pickOf, previousCron, validZone, wallToInstant, zoneChoices, zoneCity, zoneLabel, zoneOffset } from './cron';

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

  it.each([
    // [zone, cron, after, spring-forward run (the wall time plus the gap), autumn after, autumn run (the first of the two)]
    // Auckland 2026-09-27 02:00 NZST → 03:00 NZDT (14:00Z); 2026-04-05 03:00 NZDT → 02:00 NZST (14:00Z).
    ['Pacific/Auckland', '30 2 * * *', '2026-09-26T12:00:00Z', '2026-09-26T14:30:00.000Z', '2026-04-04T12:00:00Z', '2026-04-04T13:30:00.000Z'],
    // Chatham (+12:45 / +13:45) 02:45 → 03:45, and back: 03:00 runs at 04:00 CHADT, then at the first 03:00.
    ['Pacific/Chatham', '0 3 * * *', '2026-09-26T12:00:00Z', '2026-09-26T14:15:00.000Z', '2026-04-04T12:00:00Z', '2026-04-04T13:15:00.000Z'],
    // Lord Howe's half-hour: 02:00 → 02:30 (15:30Z) and 02:00 → 01:30 (15:00Z).
    ['Australia/Lord_Howe', '15 2 * * *', '2026-10-03T12:00:00Z', '2026-10-03T15:45:00.000Z', '2026-04-04T12:00:00Z', null],
    ['Australia/Lord_Howe', '45 1 * * *', '2026-10-03T12:00:00Z', '2026-10-03T15:15:00.000Z', '2026-04-04T12:00:00Z', '2026-04-04T14:45:00.000Z'],
    // New York and London as above, through the same table.
    ['America/New_York', '30 2 * * *', '2026-03-07T12:00:00Z', '2026-03-08T07:30:00.000Z', '2026-10-31T12:00:00Z', '2026-11-01T07:30:00.000Z'],
    ['Europe/London', '30 1 * * *', '2026-03-28T12:00:00Z', '2026-03-29T01:30:00.000Z', '2026-10-24T12:00:00Z', '2026-10-25T00:30:00.000Z'],
  ])('finds daylight-saving nights in %s (%s), whatever the offset', (zone, cron, springAfter, springRun, autumnAfter, autumnRun) => {
    expect(next(cron, zone, springAfter)).toBe(springRun);
    if (autumnRun) { expect(next(cron, zone, autumnAfter)).toBe(autumnRun); expect(previous(cron, zone, autumnRun)).toBe(autumnRun); }
  });

  it('gives every wall time of a year the earliest instant that reads so (Auckland, Chatham, Lord Howe, New York)', () => {
    for (const zone of ['Pacific/Auckland', 'Pacific/Chatham', 'Australia/Lord_Howe', 'America/New_York']) {
      for (let instant = Date.UTC(2026, 0, 1); instant < Date.UTC(2027, 0, 1); instant += 15 * 60_000) {
        const wall = instant + zoneOffset(instant, zone); const found = wallToInstant(wall, zone);
        // The instant found reads as that wall time, and none earlier does (it is this one, or the first of an overlap).
        expect(found + zoneOffset(found, zone)).toBe(wall); expect(found).toBeLessThanOrEqual(instant);
        if (found < instant) expect(instant - found).toBeLessThanOrEqual(60 * 60_000);
      }
    }
    // About 140,000 conversions: 3 s alone, over the 5 s default beside the full suite on a busy computer.
  }, 60_000);

  it('finds times in a zone fourteen hours ahead (Kiritimati, no daylight saving)', () => {
    expect(next('0 0 * * *', 'Pacific/Kiritimati', '2026-06-01T00:00:00Z')).toBe('2026-06-01T10:00:00.000Z');
    expect(next('30 23 * * *', 'Pacific/Kiritimati', '2026-06-01T10:00:00Z')).toBe('2026-06-02T09:30:00.000Z');
    expect(previous('0 0 * * *', 'Pacific/Kiritimati', '2026-06-01T09:59:00Z')).toBe('2026-05-31T10:00:00.000Z');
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

describe('time zones by name (the routine editor)', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  it('names a zone by its place and its offset at that time', () => {
    expect(zoneLabel('America/Los_Angeles', winter)).toBe('Los Angeles (UTC−08:00)'); expect(zoneLabel('Asia/Kolkata', winter)).toBe('Kolkata (UTC+05:30)');
    expect(zoneLabel('Europe/London', winter)).toBe('London (UTC)'); expect(zoneLabel('UTC', winter)).toBe('UTC'); expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
  });
  it('lists this computer’s zone first, the rest by offset, and keeps a saved zone Intl does not list', () => {
    const choices = zoneChoices(['Asia/Tokyo', 'America/New_York', 'Europe/London'], 'Europe/London', 'Etc/GMT+3', winter);
    expect(choices[0]).toEqual({ value: 'Europe/London', label: 'Your time zone: London (UTC)' });
    expect(choices.map((zone) => zone.value)).toEqual(['Europe/London', 'America/New_York', 'Etc/GMT+3', 'Asia/Tokyo']);
  });
});
