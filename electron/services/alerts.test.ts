import { describe, expect, it } from 'vitest';
import type { PlanLimits } from '../../shared/plan-limits';
import { resetKey, usageAlerts } from './alerts';

const today = (tokens: number, cost: number | null = null) => ({ day: '2026-11-02', claude: tokens, codex: 0, cost, complete: true });
const claude = (usedPercent: number, resets = '2026-11-03T09:00:00.000Z'): PlanLimits => ({ engine: 'claude', account: 'Default', windows: [{ label: 'Week', usedPercent, resets }], plan: null, checkedAt: '', error: null });

describe('usage warnings', () => {
  it('counts every computer towards the daily budget, as the Today chip does', () => {
    const warned = new Set<string>(); const preferences = { dailyTokens: 500_000, dailyCost: 10, limitWarning: 80 };
    const here = { ...today(300_000, 4), others: [{ machine: 'Mac', tokens: 300_000, cost: 7, updatedAt: '2026-11-02T10:00:00.000Z' }] };
    const alerts = usageAlerts(here, [], preferences, warned); expect(alerts.map((alert) => alert.title)).toEqual(["Today's token budget is used up", "Today's cost budget is used up"]);
    // The total is every computer's, so the text must not say it was all used here.
    expect(alerts.map((alert) => alert.body)).toEqual(['600k tokens of 500k tokens today on all your computers.', '$11.00 of $10.00 today on all your computers.']);
    expect(usageAlerts(today(600_000), [], preferences, new Set())[0].body).toBe('600k tokens of 500k tokens today on this computer.');
  });
  it('warn once at the warning share of a daily budget and again when it is used up', () => {
    const warned = new Set<string>(); const preferences = { dailyTokens: 1000000, dailyCost: 10 };
    expect(usageAlerts(today(500000, 2), [], preferences, warned)).toEqual([]);
    const first = usageAlerts(today(850000, 2), [], preferences, warned); expect(first.map((alert) => alert.title)).toEqual(['85% of today\'s token budget used']); expect(first[0].target).toEqual({ view: 'usage' });
    expect(usageAlerts(today(900000, 2), [], preferences, warned)).toEqual([]);
    expect(usageAlerts(today(1200000, 10.5), [], preferences, warned).map((alert) => alert.title)).toEqual(['Today\'s token budget is used up', 'Today\'s cost budget is used up']);
    // A new day starts over.
    expect(usageAlerts({ ...today(850000), day: '2026-11-03' }, [], preferences, warned)).toHaveLength(1);
    // Hermes Agent's tokens count toward the budget too (docs/hermes.md).
    expect(usageAlerts({ ...today(0), day: '2026-11-04', hermes: 1000000 }, [], preferences, warned).map((alert) => alert.title)).toEqual(['Today\'s token budget is used up']);
  });
  it('warn about a plan limit once per window, at the share chosen in Settings, and stay quiet with no budgets set', () => {
    const warned = new Set<string>();
    expect(usageAlerts(today(5e9), [claude(60)], { limitWarning: 70 }, warned)).toEqual([]);
    expect(usageAlerts(today(0), [claude(75)], { limitWarning: 70 }, warned).map((alert) => alert.title)).toEqual(['75% of the Claude week limit used']);
    expect(usageAlerts(today(0), [claude(80)], { limitWarning: 70 }, warned)).toEqual([]);
    expect(usageAlerts(today(0), [claude(100)], { limitWarning: 70 }, warned).map((alert) => alert.title)).toEqual(['Claude week limit reached']);
    // The window reset and filled up again.
    expect(usageAlerts(today(0), [claude(90, '2026-11-10T09:00:00.000Z')], {}, warned)).toHaveLength(1);
  });
  it('warn once for one Claude window however Claude Code words its reset time, and still for a later window without one', () => {
    const warned = new Set<string>();
    expect(usageAlerts(today(0), [claude(85, 'Nov 4, 10:59am')], {}, warned)).toHaveLength(1);
    expect(usageAlerts(today(0), [claude(86, 'Nov 4, 11am')], {}, warned)).toEqual([]); expect(usageAlerts(today(0), [claude(87, 'Nov 4 at 11:00am')], {}, warned)).toEqual([]);
    expect(usageAlerts(today(0), [claude(85, 'Nov 11, 11am')], {}, warned)).toHaveLength(1);
    expect(resetKey('Oct 31 at 7:59pm', '2026-10-30')).toBe('oct 31 20h'); expect(resetKey('12:30am', '2026-10-30')).toBe('2026-10-30 1h');
    // Over midnight: the drifted minute and the round hour are one window, also at the end of a month or a year.
    expect(resetKey('Nov 4, 11:59pm', '2026-11-04')).toBe(resetKey('Nov 5, 12am', '2026-11-04')); expect(resetKey('11:59pm', '2026-11-04')).toBe(resetKey('12am', '2026-11-04'));
    expect(resetKey('Nov 30, 11:45pm', '2026-11-30')).toBe('dec 1 0h'); expect(resetKey('Dec 31 at 11:50pm (Europe/London)', '2026-12-31')).toBe('jan 1 0h (europe/london)');
    expect(usageAlerts(today(0), [claude(90, null as unknown as string)], {}, warned)).toHaveLength(1);
    expect(usageAlerts({ ...today(0), day: '2026-11-09' }, [claude(90, null as unknown as string)], {}, warned)).toHaveLength(1);
  });
  // Before, the default sign-in and a profile on the same account each warned.
  it('warns once for an account read twice: the default sign-in and a profile signed in to the same account', () => {
    const profile = (name: string, usedPercent = 90): PlanLimits => ({ ...claude(usedPercent), account: name });
    // Known to be the same account (the default is signed in as the Work profile's account): the profile's warning stands.
    expect(usageAlerts(today(0), [{ ...claude(90), signedInAs: 'Work' }, profile('Work')], {}, new Set()).map((alert) => alert.title)).toEqual(['90% of the Claude (Work) week limit used']);
    // The profile's own check failed (an expired sign-in): the default's reading of that account still warns.
    expect(usageAlerts(today(0), [{ ...claude(95), signedInAs: 'Work' }, { ...profile('Work'), windows: [], error: 'Signed out' }], {}, new Set()).map((alert) => alert.title)).toEqual(['95% of the Claude week limit used']);
    // Not known: the same shares and reset times in one check are taken for the same account.
    expect(usageAlerts(today(0), [claude(90), profile('Work')], {}, new Set())).toHaveLength(1);
    // Other accounts still warn each.
    expect(usageAlerts(today(0), [{ ...claude(90), signedInAs: 'me@example.com' }, profile('Work', 95)], {}, new Set())).toHaveLength(2);
    expect(usageAlerts(today(0), [claude(90), { ...claude(90), engine: 'codex' }], {}, new Set())).toHaveLength(2);
  });
  it.each(['claude', 'codex', 'gemini'] as const)('never warns from an earlier %s reading kept while its check fails, and warns from the next real one', (engine) => {
    const warned = new Set<string>(); const old = { ...claude(95), engine, kept: 'It did not answer.' };
    expect(usageAlerts(today(0), [old], {}, warned)).toEqual([]); expect(warned.size).toBe(0);
    expect(usageAlerts(today(0), [{ ...old, kept: null }], {}, warned)).toHaveLength(1);
    // Kept on the profile, it does not hide the same login's reading of now.
    expect(usageAlerts(today(0), [{ ...claude(95), engine, signedInAs: 'Work' }, { ...old, account: 'Work' }], {}, new Set())).toHaveLength(1);
  });
  it('warns about a window that resets at the same hour on a later day (a reset with no date)', () => {
    const warned = new Set<string>();
    expect(usageAlerts(today(0), [claude(85, '11pm')], {}, warned)).toHaveLength(1); expect(usageAlerts(today(0), [claude(86, '10:59pm')], {}, warned)).toEqual([]);
    expect(usageAlerts({ ...today(0), day: '2026-11-03' }, [claude(85, '11pm')], {}, warned)).toHaveLength(1);
  });
});
