import { describe, expect, it } from 'vitest';
import { codexWindow, codexWindows, distinctAccounts, KEPT_FOR, keptReading, keptUntil, resetTime, hermesNoEndpoint, hermesReadings, keptHermes, NOUS_UNREACHED, parseClaudeUsage, parseGeminiUsage, parseHermesUsage, parseNousBilling, PLAN_NAME, type PlanLimits } from './plan-limits';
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
  it('reads the week for all models when Claude Code adds other parts to its line (seen 2026-12-13)', () => {
    const text = `You are currently using your subscription to power your Claude Code usage

Current week (all models): 23% used · day 2 of 7 · resets Dec 19, 7am (America/Los_Angeles)
Current week (Fable): 8% used · resets Dec 19, 7am (America/Los_Angeles)`;
    expect(parseClaudeUsage(text)).toEqual([
      { label: 'Week', usedPercent: 23, resets: 'Dec 19, 7am' },
      { label: 'Week (Fable)', usedPercent: 8, resets: 'Dec 19, 7am' },
    ]);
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

describe('an earlier Hermes reading kept while its source cannot be read (keptHermes)', () => {
  const at = '2026-12-10T12:00:00.000Z'; const now = Date.parse(at) + 60 * 60_000; const later = '2026-12-10T13:00:00.000Z';
  const day = { label: 'Day', usedPercent: 8, resets: '2026-12-11T00:00:00.000Z' }; const week = { label: 'Week', usedPercent: 2, resets: '2026-12-14T00:00:00.000Z' };
  const plus = { plan: 'Hermes Plus', windows: [day, week], credit: '$7.50', reason: null };
  const onNous: PlanLimits = { engine: 'hermes', account: 'Default', windows: [], plan: null, checkedAt: later, error: hermesNoEndpoint('nous'), failed: false };
  const anthropic: PlanLimits = { engine: 'hermes', account: 'Default', windows: [{ label: 'Week', usedPercent: 38, resets: null }], plan: 'Max', checkedAt: at, error: null };
  const failed: PlanLimits = { engine: 'hermes', account: 'Default', windows: [], plan: null, checkedAt: later, error: 'Hermes did not report usage limits.', failed: true };
  const none = { provider: null, nous: null };
  /** One check after another, as the service makes them: what it shows, and what the next starts from. */
  const check = (last: Parameters<typeof keptHermes>[0], provider: PlanLimits, nous: Parameters<typeof keptHermes>[2], when = now) => { const kept = keptHermes(last, provider, nous, when); return { shown: hermesReadings(kept.provider, kept.nous, later), last: kept.last }; };
  it('shows a fresh Nous Portal reading with the time it is kept with, so a kept copy later says the same time', () => {
    // hermesReadings' own clock (`later`) runs after keptHermes' (`at`): a fresh reading took the later one (CI, 2026-12-12).
    const first = check(none, onNous, plus, Date.parse(at));
    expect(first.shown[0].checkedAt).toBe(at); expect(check(first.last, onNous, 'unreached').shown[0].checkedAt).toBe(first.shown[0].checkedAt);
  });
  it('keeps the last Nous Portal reading, marked and with when it was read, while the gateway cannot be reached', () => {
    const first = check(none, onNous, plus, Date.parse(at));
    const gone = check(first.last, onNous, 'unreached');
    expect(gone.shown).toEqual([expect.objectContaining({ account: 'Default', plan: 'Nous Portal · Hermes Plus', windows: [day, week], checkedAt: at, kept: NOUS_UNREACHED })]);
    // Still kept at the next check, from the same reading; a reading with limits replaces it.
    expect(check(gone.last, onNous, 'unreached').shown[0]).toMatchObject({ checkedAt: at, kept: NOUS_UNREACHED });
    expect(check(gone.last, onNous, { ...plus, windows: [week] }).shown[0]).toMatchObject({ windows: [week], checkedAt: later }); expect(check(gone.last, onNous, plus).shown[0].kept).toBeUndefined();
  });
  it('keeps nothing of Nous Portal once the gateway answered without limits: signed out, or the free tier', () => {
    const first = check(none, onNous, plus, Date.parse(at));
    const signedOut = check(first.last, onNous, null);
    expect(signedOut.shown[0].windows).toEqual([]); expect(signedOut.shown[0].kept).toBeUndefined(); expect(signedOut.last.nous).toBeNull();
    // And it stays forgotten when the gateway then goes.
    expect(check(signedOut.last, onNous, 'unreached').shown[0].windows).toEqual([]);
    const free = { plan: 'Free', windows: [], credit: null, reason: 'free tier' };
    const onFree = check(first.last, onNous, free); expect(onFree.shown[0]).toMatchObject({ windows: [], error: 'free tier' }); expect(onFree.last.nous).toBeNull();
  });
  it('clears the old plan at once when it is cancelled: signed in, but no plan left (even with a balance), or moved to the free tier', () => {
    const first = check(none, onNous, plus, Date.parse(at));
    for (const answer of [{ ok: true, logged_in: true, balance_usd: 0 }, { ok: true, logged_in: true, balance_usd: 4.2 }, { ok: true, logged_in: true, free_tier_account: true }, { ok: true, logged_in: false }]) {
      const cancelled = check(first.last, onNous, parseNousBilling(answer));
      expect(cancelled.shown[0].windows).toEqual([]); expect(cancelled.shown[0].kept).toBeUndefined(); expect(cancelled.last.nous).toBeNull();
      // Nor does it come back when the gateway is gone afterwards.
      expect(check(cancelled.last, onNous, 'unreached').shown[0].windows).toEqual([]);
    }
  });
  it('keeps the provider’s reading only when its check failed, never over its answer (no usage endpoint)', () => {
    const first = check(none, anthropic, 'unreached', Date.parse(at));
    // Non-Nous users never have a gateway answer: their provider's answer stands, and the old windows are forgotten.
    const answered = check(first.last, { ...onNous, error: hermesNoEndpoint('openrouter') }, 'unreached');
    expect(answered.shown).toEqual([expect.objectContaining({ windows: [], error: hermesNoEndpoint('openrouter') })]); expect(answered.last.provider).toBeNull();
    const broke = check(first.last, failed, 'unreached');
    expect(broke.shown).toEqual([{ ...anthropic, kept: 'Hermes did not report usage limits.' }]);
  });
  it('decides each source on its own: a failed provider beside a fresh Nous Portal reading keeps both, once each', () => {
    const first = check(none, anthropic, plus, Date.parse(at));
    expect(first.shown.map((item) => item.account)).toEqual(['Default', 'Nous Portal']);
    const shown = check(first.last, failed, plus).shown;
    expect(shown.map((item) => [item.account, item.kept ?? null, item.checkedAt])).toEqual([['Default', 'Hermes did not report usage limits.', at], ['Nous Portal', null, later]]);
    // Both unreadable: both kept, the provider still the default reading.
    expect(check(first.last, failed, 'unreached').shown.map((item) => [item.account, item.kept])).toEqual([['Default', 'Hermes did not report usage limits.'], ['Nous Portal', NOUS_UNREACHED]]);
  });
  it('drops a reading a day old, and the windows that have reset since it was read', () => {
    const first = check(none, onNous, plus, Date.parse(at));
    expect(check(first.last, onNous, 'unreached', Date.parse(at) + KEPT_FOR + 1).shown[0].windows).toEqual([]);
    expect(check(first.last, onNous, 'unreached', Date.parse('2026-12-11T01:00:00.000Z')).shown[0]).toMatchObject({ windows: [week], kept: NOUS_UNREACHED });
    const dayOnly = check(none, onNous, { ...plus, windows: [day] }, Date.parse(at));
    const after = check(dayOnly.last, onNous, 'unreached', Date.parse('2026-12-11T01:00:00.000Z')); expect(after.shown[0].windows).toEqual([]); expect(after.last.nous).toBeNull();
  });
  it('drops a failed provider’s kept reading a day after it was read, and its windows that have reset', () => {
    const resets = { label: 'Session', usedPercent: 60, resets: '2026-12-10T15:00:00.000Z' }; const weekly = { label: 'Week', usedPercent: 38, resets: '2026-12-14T00:00:00.000Z' };
    const first = check(none, { ...anthropic, windows: [resets, weekly] }, 'unreached', Date.parse(at));
    expect(check(first.last, failed, 'unreached').shown[0]).toMatchObject({ windows: [resets, weekly], kept: failed.error });
    const reset = check(first.last, failed, 'unreached', Date.parse('2026-12-10T16:00:00.000Z')); expect(reset.shown[0]).toMatchObject({ windows: [weekly], kept: failed.error });
    // A day on: the failed check's own reading, and nothing left to keep.
    const old = check(first.last, failed, 'unreached', Date.parse(at) + KEPT_FOR + 1); expect(old.shown).toEqual([failed]); expect(old.last.provider).toBeNull();
  });
});

describe('one account’s earlier reading kept while its check fails (keptReading)', () => {
  // On this computer's clock, as Claude Code words its resets.
  const read = new Date(2026, 11, 28, 10, 30); const at = read.toISOString(); const local = (...parts: [number, number, number, number, number?]) => new Date(...parts).getTime();
  it('reads a reset in Claude Code’s words, from when the check ran', () => {
    expect(resetTime('11pm', at)).toBe(local(2026, 11, 28, 23)); expect(resetTime('9:15am', at)).toBe(local(2026, 11, 29, 9, 15)); expect(resetTime('12am', at)).toBe(local(2026, 11, 29, 0));
    expect(resetTime('Dec 30 at 7:59am', at)).toBe(local(2026, 11, 30, 7, 59)); expect(resetTime('Dec 28, 10am', at)).toBe(local(2026, 11, 28, 10));
    // As Claude Code worded it on 2026-12-28, with the year; without one, over New Year's Eve, it is the nearest.
    expect(resetTime('Jan 2, 2027 at 7am', at)).toBe(local(2027, 0, 2, 7));
    expect(resetTime('Jan 2, 7am', at)).toBe(local(2027, 0, 2, 7)); expect(resetTime('Dec 31, 11pm', new Date(2027, 0, 1, 1).toISOString())).toBe(local(2026, 11, 31, 23));
    expect(resetTime('soon', at)).toBeNaN();
  });
  it('keeps no session longer than five hours, also when its reset was read in its own last minute and so taken for tomorrow’s', () => {
    const late = new Date(2026, 11, 28, 10, 59, 30); const until = (label: string) => keptUntil({ label, usedPercent: 90, resets: '10:59am' }, late.toISOString());
    expect(until('Session')).toBe(late.getTime() + 5 * 60 * 60_000); expect(until('Session (Claude and GPT models)')).toBe(late.getTime() + 5 * 60 * 60_000);
  });
  it('shows a window until its reset, a session without one five hours, and never one whose reset cannot be read', () => {
    const window = (label: string, resets: string | null) => keptUntil({ label, usedPercent: 1, resets }, at);
    expect(window('Session', '11am')).toBe(local(2026, 11, 28, 11)); expect(window('Session', null)).toBe(local(2026, 11, 28, 15, 30));
    expect(window('Week', 'Jan 2, 7am')).toBe(read.getTime() + KEPT_FOR); expect(window('Week', null)).toBe(read.getTime() + KEPT_FOR); expect(window('Week', 'soon')).toBeNaN();
  });
  const good: PlanLimits = { engine: 'claude', account: 'Default', signedInAs: 'me@example.com', windows: [{ label: 'Week', usedPercent: 40, resets: null }], plan: null, checkedAt: at, error: null, failed: false };
  const failed: PlanLimits = { ...good, windows: [], checkedAt: new Date(read.getTime() + 60_000).toISOString(), error: 'No answer.', failed: true };
  it('stands in only for a failed check of the same login', () => {
    const now = read.getTime() + 60_000;
    expect(keptReading(good, failed, now)).toEqual({ shown: { ...good, kept: 'No answer.' }, last: good });
    expect(keptReading(good, { ...failed, signedInAs: null }, now).shown.kept).toBe('No answer.');
    expect(keptReading(good, { ...failed, signedInAs: 'other@example.com' }, now)).toEqual({ shown: { ...failed, signedInAs: 'other@example.com' }, last: null });
    const fact = { ...failed, error: 'Billed by API usage.', failed: false }; expect(keptReading(good, fact, now)).toEqual({ shown: fact, last: null });
  });
  it('shows of one login read twice the reading of now, not the kept one', () => {
    const kept = { ...good, kept: 'No answer.' }; const now = { ...good, windows: [{ label: 'Week', usedPercent: 44, resets: null }] };
    const work = (item: PlanLimits): PlanLimits => ({ ...item, account: 'Work', signedInAs: undefined }); const own = (item: PlanLimits) => ({ ...item, signedInAs: 'Work' });
    expect(distinctAccounts([own(now), work(kept)])).toEqual([own(now)]); expect(distinctAccounts([own(kept), work(now)])).toEqual([work(now)]);
    expect(distinctAccounts([own(kept), work(kept)])).toEqual([work(kept)]); expect(distinctAccounts([own(now), work(now)])).toEqual([work(now)]);
  });
});
