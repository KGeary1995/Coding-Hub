import { describe, expect, it } from 'vitest';
import { dueRun, nextRunOf, rateLimited } from './routine-clock';

const routine = { cron: '0 8 * * *', timezone: 'America/New_York', checkedAt: '2026-12-06T00:00:00.000Z' };

describe('routine clock', () => {
  it('owes the latest scheduled time since it was checked, once', () => {
    // 08:00 in New York is 13:00Z in December.
    expect(dueRun(routine, new Date('2026-12-06T12:59:00Z'))).toBeNull();
    expect(dueRun(routine, new Date('2026-12-06T13:00:30Z'))).toEqual({ at: new Date('2026-12-06T13:00:00Z') });
    expect(dueRun({ ...routine, checkedAt: '2026-12-06T13:00:30.000Z' }, new Date('2026-12-06T14:00:00Z'))).toBeNull();
  });

  it('catches up once after Trace or the computer was off, however late', () => {
    // Off from Saturday morning to Monday 10:00 New York: only Monday 08:00 is owed, once, for the three times passed.
    expect(dueRun({ ...routine, checkedAt: '2026-12-05T12:00:00.000Z' }, new Date('2026-12-07T15:00:00Z'))).toEqual({ at: new Date('2026-12-07T13:00:00Z') });
    // Back on Monday 22:00 New York (03:00Z Tuesday): Monday's 08:00 is 14 hours old, and still runs (until the owner's
    // decision of 2026-12-07 it was recorded missed).
    expect(dueRun({ ...routine, checkedAt: '2026-12-05T12:00:00.000Z' }, new Date('2026-12-08T03:00:00Z'))).toEqual({ at: new Date('2026-12-07T13:00:00Z') });
    // Off for over a year, and a yearly routine (Feb 29) four years later: still owed once.
    expect(dueRun({ ...routine, checkedAt: '2025-06-01T00:00:00.000Z' }, new Date('2026-12-08T03:00:00Z'))).toEqual({ at: new Date('2026-12-07T13:00:00Z') });
    expect(dueRun({ cron: '0 9 29 2 *', timezone: 'UTC', checkedAt: '2024-02-29T09:00:05.000Z' }, new Date('2028-03-01T00:00:00Z'))).toEqual({ at: new Date('2028-02-29T09:00:00Z') });
    expect(dueRun({ cron: '0 9 29 2 *', timezone: 'UTC', checkedAt: '2024-02-29T09:00:05.000Z' }, new Date('2027-03-01T00:00:00Z'))).toBeNull();
  });

  it('owes nothing while paused or waiting out a rate limit', () => {
    const now = new Date('2026-12-06T13:00:30Z');
    expect(dueRun({ ...routine, paused: true }, now)).toBeNull();
    expect(dueRun({ ...routine, pausedUntil: '2026-12-06T14:00:00.000Z' }, now)).toBeNull();
    expect(dueRun({ ...routine, pausedUntil: '2026-12-06T13:00:00.000Z' }, now)).not.toBeNull();
    expect(nextRunOf({ ...routine, pausedUntil: '2026-12-07T14:00:00.000Z' }, now)?.toISOString()).toBe('2026-12-08T13:00:00.000Z');
    expect(dueRun({ ...routine, cron: 'nonsense' }, now)).toBeNull();
  });

  it('tells a rate limit from other errors', () => {
    for (const text of ['API Error: 429 Too Many Requests', 'Claude AI usage limit reached|1765000000', 'rate_limit_error', 'You hit the rate limit']) expect(rateLimited(text)).toBe(true);
    for (const text of ['Permission denied', 'exit code 1', 'error 4290 in line']) expect(rateLimited(text)).toBe(false);
  });
});
