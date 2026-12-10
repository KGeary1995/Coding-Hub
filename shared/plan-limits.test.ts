import { describe, expect, it } from 'vitest';
import { codexWindow, codexWindows, HERMES_KEPT_FOR, hermesNoEndpoint, hermesReadings, keptHermes, parseClaudeUsage, parseGeminiUsage, parseHermesUsage, parseNousBilling, PLAN_NAME, type PlanLimits } from './plan-limits';
import { ACCOUNT_USAGE, BARS_CREDITS, BILLING_WINDOWS } from '../electron/services/chat/fixtures/hermes-gateway-0.23.6';

describe('plan limits', () => {
  it('reads Claude Code’s /usage text', () => {
    // As printed by Claude Code 2.1.310.
    const text = `You are currently using your subscription to power your Claude Code usage

Current session: 5% used · resets Oct 25 at 11:59pm (America/Los_Angeles)
Current week (all models): 11% used · resets Oct 31 at 7:59am (America/Los_Angeles)
Current week (Fable): 0% used · resets Oct 31 at 8am (America/Los_Angeles)

What's contributing to your limits usage?`;
    expect(parseClaudeUsage(text)).toEqual([
      { label: 'Session', usedPercent: 5, resets: 'Oct 25 at 11:59pm' },
      { label: 'Week', usedPercent: 11, resets: 'Oct 31 at 7:59am' },
      { label: 'Week (Fable)', usedPercent: 0, resets: 'Oct 31 at 8am' },
    ]);
    expect(parseClaudeUsage('Current session: 100% used')).toEqual([{ label: 'Session', usedPercent: 100, resets: null }]);
    expect(parseClaudeUsage('You are using an API key.')).toEqual([]);
    expect(parseClaudeUsage('  Current session: <1% used · resets 11pm (Europe/London)')).toEqual([{ label: 'Session', usedPercent: 1, resets: '11pm' }]);
  });
  it('names Codex windows by their length', () => {
    expect(codexWindow({ usedPercent: 3, windowDurationMins: 10080, resetsAt: 1793536297 })).toEqual({ label: 'Week', usedPercent: 3, resets: new Date(1793536297000).toISOString() });
    expect(codexWindow({ usedPercent: 40, windowDurationMins: 300, resetsAt: null })).toEqual({ label: 'Session', usedPercent: 40, resets: null });
  });
  it('checks what Codex reports instead of trusting it, and tells two windows of one name apart', () => {
    // Before, a reset time that is not seconds threw inside the reader, and a missing share showed as NaN%.
    expect(codexWindow({ usedPercent: 3, windowDurationMins: 10080, resetsAt: '2026-11-18T18:26:48Z' })).toEqual({ label: 'Week', usedPercent: 3, resets: '2026-11-18T18:26:48.000Z' });
    expect(codexWindow({ usedPercent: 3, windowDurationMins: 10080, resetsAt: 'soon' })).toEqual({ label: 'Week', usedPercent: 3, resets: null });
    expect(codexWindow({ windowDurationMins: 300, resetsAt: null })).toBeNull(); expect(codexWindow({ usedPercent: '40' })).toBeNull(); expect(codexWindow(null)).toBeNull();
    expect(codexWindows([{ usedPercent: 10, windowDurationMins: 60, resetsAt: null }, { usedPercent: 20, windowDurationMins: 300, resetsAt: null }, { used: 1 }]).map((window) => window.label)).toEqual(['Session (1 h)', 'Session (5 h)']);
    expect(codexWindows([{ usedPercent: 3, windowDurationMins: 10080, resetsAt: null }, { usedPercent: 40, windowDurationMins: 300, resetsAt: null }]).map((window) => window.label)).toEqual(['Session', 'Week']);
  });
});

describe('Gemini CLI plan limits', () => {
  // agy 1.5.12's reply to -p "/usage" --output-format json, cut to its fields.
  const reply = (groups: unknown) => JSON.stringify({ conversation_id: '', status: 'SUCCESS', command: { name: 'usage', data: { groups } } });
  const groups = [
    { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9848442077636719, reset_time: '2026-11-26T04:49:19Z' }, { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9719548225402832, reset_time: '2026-11-19T09:49:19Z' }] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 1, reset_time: '2026-11-26T04:53:50Z' }] },
    { name: 'Gemini 4 Argon', buckets: [{ window: 'weekly', remaining_fraction: 0.5 }] },
  ];
  it('reads each group’s share used: Gemini’s own models as Session and Week, the others by name', () => {
    expect(parseGeminiUsage(reply(groups))).toEqual([
      { label: 'Session', usedPercent: 2.8, resets: '2026-11-19T09:49:19.000Z' }, { label: 'Week', usedPercent: 1.5, resets: '2026-11-26T04:49:19.000Z' },
      { label: 'Week (Claude and GPT models)', usedPercent: 0, resets: '2026-11-26T04:53:50.000Z' }, { label: 'Week (Gemini 4 Argon)', usedPercent: 50, resets: null },
    ]);
  });
  it('is null for another reply, and skips a bucket it cannot read', () => {
    expect(parseGeminiUsage('not json')).toBeNull(); expect(parseGeminiUsage(JSON.stringify({ command: { name: 'model' } }))).toBeNull();
    expect(parseGeminiUsage(reply([{ name: 'X', buckets: [{ window: 'weekly', remaining_fraction: 2 }, { window: 'daily', remaining_fraction: 0.5 }, { window: '5h', remaining_fraction: 0.25 }] }]))).toEqual([{ label: 'Session', usedPercent: 75, resets: null }]);
  });
  it('names each engine’s plan', () => { expect(PLAN_NAME).toEqual({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini', hermes: 'Hermes' }); });
  it('reads hermes usage --json (Hermes Agent 0.23.6, an Anthropic account, 2026-12-06)', () => {
    const seen = JSON.stringify({ provider: 'anthropic', source: 'oauth_usage_api', title: 'Account limits', plan: null, fetched_at: '2026-12-07T00:07:15.390567+00:00', windows: [{ label: 'Current week', used_percent: 38.0, resets_at: '2026-12-12T14:59:59.867550+00:00', detail: null }, { label: 'Odd', used_percent: 'x' }], details: [], unavailable_reason: null });
    expect(parseHermesUsage(seen)).toEqual({ provider: 'anthropic', plan: null, windows: [{ label: 'Current week', usedPercent: 38, resets: '2026-12-12T14:59:59.867Z' }], reason: null });
    expect(parseHermesUsage('No account usage available')).toBeNull(); expect(parseHermesUsage('{}')).toBeNull();
  });
});

describe('Nous Portal through Hermes’ gateway (docs/hermes.md)', () => {
  it('reads a usage-window plan’s gauges as windows, and its balance as credit left, never a meter', () => {
    expect(parseNousBilling(BILLING_WINDOWS)).toEqual({ plan: 'Hermes Plus', credit: '$7.50', reason: null, windows: [
      { label: 'Day', usedPercent: 7.9, resets: new Date(1796686028458).toISOString() },
      { label: 'Week', usedPercent: 2.2, resets: new Date(1797204428458).toISOString() },
      { label: 'Month', usedPercent: 0.7, resets: new Date(1799277394000).toISOString() },
    ] });
    // A gauge of a narrower scope keeps it in its name; one out of range is left out.
    const scoped = { ...BILLING_WINDOWS, balance_usd: '0', plan_usage: { ...BILLING_WINDOWS.plan_usage, gauges: [{ label: 'week', left_fraction: 0.5, resets_at_ms: null, scope: 'large', title: 'This week' }, { label: 'day', left_fraction: 7 }] } };
    expect(parseNousBilling(scoped)).toMatchObject({ windows: [{ label: 'Week (large)', usedPercent: 50, resets: null }], credit: null });
  });
  it('reads a credit plan’s monthly credits as a window with a real total, from the numbers when a chat is open', () => {
    expect(parseNousBilling({ logged_in: true, usage: BARS_CREDITS })).toEqual({ plan: 'Plus', credit: '$26.00', reason: null, windows: [{ label: 'Credits', usedPercent: 30, resets: '2026-07-01T00:00:00.000Z' }] });
    expect(parseNousBilling({ logged_in: true, usage: { ok: true, available: false } }, ACCOUNT_USAGE)).toEqual({ plan: 'Plus', credit: '$26.00', reason: null, windows: [{ label: 'Credits', usedPercent: 30, resets: '2026-07-01T00:00:00.000Z' }] });
  });
  it('shows nothing for an account not signed in to Nous, and says what the free tier is', () => {
    expect(parseNousBilling({ ok: true, logged_in: false, free_tier_account: false })).toBeNull();
    expect(parseNousBilling(null)).toBeNull();
    expect(parseNousBilling({ ok: true, logged_in: false, free_tier_account: true })).toMatchObject({ windows: [], credit: null, reason: expect.stringContaining('free tier') });
    // Display strings that are not amounts are never shown.
    expect(parseNousBilling({ logged_in: true, balance_usd: 'lots', usage: { ...BARS_CREDITS, total_spendable_display: '<b>' } })?.credit).toBeNull();
  });
  it('keeps the provider’s limits first, and puts Nous Portal’s plan in the bar when the provider has none', () => {
    const at = '2026-12-07T00:00:00.000Z'; const nous = parseNousBilling(BILLING_WINDOWS)!;
    const anthropic: PlanLimits = { engine: 'hermes', account: 'Default', windows: [{ label: 'Week', usedPercent: 38, resets: null }], plan: 'Max', checkedAt: at, error: null };
    expect(hermesReadings(anthropic, nous, at).map((item) => [item.account, item.plan])).toEqual([['Default', 'Max'], ['Nous Portal', 'Hermes Plus']]);
    const onNous: PlanLimits = { engine: 'hermes', account: 'Default', windows: [], plan: null, checkedAt: at, error: hermesNoEndpoint('nous'), failed: false };
    expect(hermesReadings(onNous, nous, at)).toEqual([{ engine: 'hermes', account: 'Default', plan: 'Nous Portal · Hermes Plus', windows: nous.windows, credit: '$7.50', checkedAt: at, error: null }]);
    // Bedrock has no limits Trace can read, and that is said beside Nous Portal's.
    const onBedrock = { ...onNous, error: hermesNoEndpoint('bedrock') };
    expect(hermesReadings(onBedrock, nous, at)[0]).toMatchObject({ account: 'Default', note: hermesNoEndpoint('bedrock') });
    // No gateway running: the provider's reading alone, saying when Nous Portal's plan shows.
    expect(hermesReadings(onNous, null, at)[0].error).toBe(`${hermesNoEndpoint('nous')} Nous Portal's plan shows here while Hermes' gateway runs (with a Hermes chat open).`);
    expect(hermesReadings(null, null, at)).toEqual([]);
  });
});

describe('an earlier Hermes reading kept while the check cannot read it (keptHermes)', () => {
  const at = '2026-12-10T12:00:00.000Z'; const now = Date.parse(at) + 60 * 60_000;
  const day = { label: 'Day', usedPercent: 8, resets: '2026-12-11T00:00:00.000Z' }; const week = { label: 'Week', usedPercent: 2, resets: '2026-12-14T00:00:00.000Z' };
  const nous: PlanLimits = { engine: 'hermes', account: 'Default', plan: 'Nous Portal · Hermes Plus', windows: [day, week], credit: '$7.50', checkedAt: at, error: null };
  const gone = hermesReadings({ engine: 'hermes', account: 'Default', windows: [], plan: null, checkedAt: '2026-12-10T13:00:00.000Z', error: hermesNoEndpoint('nous'), failed: false }, null);
  it('keeps the last good reading, marked with what the check said, when the gateway is not running', () => {
    expect(keptHermes([nous], gone, true, now)).toEqual([{ ...nous, kept: gone[0].error }]);
    // Kept again at the next check, with the first reason; a reading with limits again replaces it.
    expect(keptHermes(keptHermes([nous], gone, true, now), gone, true, now)[0].kept).toBe(gone[0].error);
    const fresh = { ...nous, windows: [{ ...day, usedPercent: 20 }], checkedAt: '2026-12-10T13:00:00.000Z' };
    expect(keptHermes([{ ...nous, kept: 'x' }], [fresh], true, now)).toEqual([fresh]);
  });
  it('keeps nothing when the check read the account (a fact such as the free tier), or nothing was read before', () => {
    const free: PlanLimits = { ...nous, plan: 'Nous Portal · Free', windows: [], credit: null, error: 'free tier' };
    expect(keptHermes([nous], [free], false, now)).toEqual([free]);
    expect(keptHermes([], gone, true, now)).toEqual(gone);
    expect(keptHermes([{ ...nous, engine: 'codex' }], gone, true, now)).toEqual(gone);
  });
  it('drops a reading a day old, and the windows that have reset since it was read', () => {
    expect(keptHermes([nous], gone, true, Date.parse(at) + HERMES_KEPT_FOR + 1)).toEqual(gone);
    expect(keptHermes([nous], gone, true, Date.parse('2026-12-11T01:00:00.000Z'))[0]).toMatchObject({ windows: [week], kept: gone[0].error });
    expect(keptHermes([{ ...nous, windows: [day] }], gone, true, Date.parse('2026-12-11T01:00:00.000Z'))).toEqual(gone);
  });
  it('keeps Nous Portal beside a provider that still reports its own limits', () => {
    const provider: PlanLimits = { engine: 'hermes', account: 'Default', windows: [{ label: 'Week', usedPercent: 38, resets: null }], plan: 'Max', checkedAt: at, error: null };
    const portal = { ...nous, account: 'Nous Portal', plan: 'Hermes Plus' };
    expect(keptHermes([provider, portal], [provider], true, now)).toEqual([provider, { ...portal, kept: 'The latest check could not read it.' }]);
  });
});
