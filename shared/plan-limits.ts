/**
 * How much of a subscription's usage limits is used: Claude's 5-hour session and weekly limits, Codex's limits (a
 * weekly one, and a 5-hour one on plans that have it), Gemini CLI's per model group. Read from each CLI without a model
 * request.
 */
export interface LimitWindow {
  /** "Session" (the rolling 5-hour window), "Week", or a named weekly limit such as "Week (Fable)". */
  label: string;
  usedPercent: number;
  /** When it resets, as an ISO time when the CLI gives one, else as the CLI words it ("Oct 31 at 7:59am"). */
  resets: string | null;
}
export interface PlanLimits {
  /** `hermes`: Hermes Agent's provider account (`hermes usage --json`; docs/hermes.md), only while its agent is turned on here. */
  engine: 'claude' | 'codex' | 'gemini' | 'hermes';
  /** "Default" for the CLI's own login, or a Claude account profile's name. */
  account: string;
  /** Who the default login is (its email, or the profile signed in to the same account), so the wrong account shows. */
  signedInAs?: string | null;
  windows: LimitWindow[];
  /** The plan the CLI reports, when it does (Codex). */
  plan: string | null;
  checkedAt: string;
  /** Why there are no windows: a failed check ("Codex could not be started.") or a plain fact about the account. */
  error: string | null;
  /** True when `error` is a failed check rather than a fact, so it can read as a failure. Older readings lack it: a fact. */
  failed?: boolean;
  /**
   * Credit left to spend, as dollars ("$12.34"): Nous Portal's balance (docs/hermes.md). Never a meter: a top-up balance
   * has no cap to measure it against (AGENTS.md rule 7: meters only with a real limit). Older readers ignore it.
   */
  credit?: string | null;
  /** A fact beside the windows, such as that Hermes' model runs through a provider whose own limits Trace cannot read. */
  note?: string | null;
  /** An earlier reading standing in for a check that could not read it (keptReading, keptHermes): what that check said. `checkedAt` stays when it was read. */
  kept?: string | null;
}

/** Parses Claude Code's `/usage` text ("Current session: 5% used · resets Oct 25 at 11:59pm (America/Los_Angeles)"). */
export function parseClaudeUsage(text: string): LimitWindow[] {
  const windows: LimitWindow[] = [];
  // An indented line, and a share under one percent ("<1% used", read as 1), are read too. Other "·" parts are skipped:
  // a later Claude Code (seen 2026-12-13) prints "· day 2 of 7 ·" before the reset, and that line was dropped whole, so the
  // bar showed the Fable week instead of the week for all models.
  for (const match of text.matchAll(/^[ \t]*Current (session|week)( \(([^)]+)\))?:\s*<?\s*(\d+(?:\.\d+)?)% used([^\n]*)$/gm)) {
    const scope = match[3]; const label = match[1] === 'session' ? 'Session' : !scope || /^all models$/i.test(scope) ? 'Week' : `Week (${scope})`;
    const resets = /·\s*resets ([^·\n(]+?)(?:\s*\([^)]*\))?\s*(?:·|$)/.exec(match[5])?.[1]?.trim() || null;
    windows.push({ label, usedPercent: Number(match[4]), resets });
  }
  return windows;
}

/**
 * A Codex rate-limit window, named by its length. The app server's reply is checked, not trusted: null when it is not the
 * shape Trace knows (a newer Codex), rather than a window with no share or a time that cannot be read.
 */
export function codexWindow(window: unknown): LimitWindow | null {
  const value = (window && typeof window === 'object' ? window : {}) as Record<string, unknown>; const number = (field: unknown) => typeof field === 'number' && Number.isFinite(field) ? field : null;
  const used = number(value.usedPercent); if (used === null || used < 0 || used > 1000) return null;
  const minutes = Math.max(0, number(value.windowDurationMins) ?? 0); const seconds = number(value.resetsAt);
  const at = seconds !== null && seconds > 0 && seconds < 1e11 ? seconds * 1000 : typeof value.resetsAt === 'string' ? Date.parse(value.resetsAt) : NaN;
  const label = minutes > 0 && minutes <= 360 ? 'Session' : minutes >= 10000 && minutes <= 10200 ? 'Week' : minutes ? `${Math.round(minutes / 60)} h` : 'Limit';
  return { label, usedPercent: used, resets: Number.isFinite(at) ? new Date(at).toISOString() : null };
}
/** The windows of one Codex reply, the session first; two with one name are told apart by their length. */
export function codexWindows(windows: unknown[]): LimitWindow[] {
  const read = windows.flatMap((window) => { const parsed = codexWindow(window); return parsed ? [{ parsed, minutes: Number((window as { windowDurationMins?: unknown }).windowDurationMins) || 0 }] : []; });
  const named = read.map(({ parsed, minutes }) => read.filter((other) => other.parsed.label === parsed.label).length > 1 && minutes ? { ...parsed, label: `${parsed.label} (${minutes % 60 ? `${minutes} min` : `${minutes / 60} h`})` } : parsed);
  return named.sort((a, b) => (a.label.startsWith('Session') ? -1 : 0) - (b.label.startsWith('Session') ? -1 : 0));
}

/**
 * How close a level is to its limit, for colour: under 75%, nearing it, or nearly out. The plan limits' numbers and every
 * level meter (src/components/LevelMeter.tsx, on the desktop and the phone) turn by it.
 */
export const limitLevel = (percent: number) => percent >= 90 ? 'critical' : percent >= 75 ? 'warning' : 'ok';
/** Each engine's name on a plan's limits (status bar, Usage, alerts, the phone). */
export const PLAN_NAME: Record<PlanLimits['engine'], string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', hermes: 'Hermes' };

/** Whether two readings are one login: the default sign-in signed in to a profile's account (`signedInAs` names that profile, by the email both keep). */
export const sameLogin = (a: PlanLimits, b: PlanLimits) => a !== b && a.engine === b.engine && Boolean(a.account === 'Default' && a.signedInAs && a.signedInAs === b.account || b.account === 'Default' && b.signedInAs && b.signedInAs === a.account);
/**
 * One reading per account: the default sign-in and a Claude profile signed in to the same account report the same limits,
 * which warned twice. The default is left out when it is signed in to a profile's account (sameLogin) and that profile has
 * its own reading: a profile whose check failed (no windows, an expired sign-in) leaves the default's reading to warn. Of the
 * two, a reading of now goes before a kept one (keptReading).
 * Where that is unknown (no email beside a sign-in), a reading whose windows match an earlier one of the same engine
 * exactly (each share and reset time, read in the same check) is taken for the same account. Used by the desktop alerts
 * and the status bar's Claude cell, so both count an account once.
 */
export function distinctAccounts(limits: PlanLimits[]): PlanLimits[] {
  const same = (a: PlanLimits, b: PlanLimits) => JSON.stringify(a.windows.map(({ label, usedPercent, resets }) => [label, usedPercent, resets])) === JSON.stringify(b.windows.map(({ label, usedPercent, resets }) => [label, usedPercent, resets]));
  const kept: PlanLimits[] = [];
  for (const plan of limits) {
    if (limits.some((other) => sameLogin(plan, other) && other.windows.length > 0 && (plan.windows.length && Boolean(plan.kept) !== Boolean(other.kept) ? plan.kept : plan.account === 'Default'))) continue;
    if (plan.windows.length && kept.some((other) => other.engine === plan.engine && other.account !== plan.account && Boolean(other.kept) === Boolean(plan.kept) && same(other, plan))) continue;
    kept.push(plan);
  }
  return kept;
}

/**
 * `hermes usage --json` (Hermes Agent 0.23.6; its keys are documented as stable): the account limits of the provider Hermes
 * uses, `{ provider, plan, windows: [{ label, used_percent, resets_at, detail }], unavailable_reason }`. Checked, not
 * trusted: a window without a share is left out. Null when it is not that document.
 */
export function parseHermesUsage(text: string): { provider: string; plan: string | null; windows: LimitWindow[]; reason: string | null } | null {
  let value: Record<string, unknown>; try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== 'object' || !Array.isArray(value.windows)) return null;
  const words = (field: unknown, limit = 80) => typeof field === 'string' && field.trim() ? field.trim().slice(0, limit) : null;
  const windows = value.windows.flatMap((item: unknown) => {
    const window = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>; const used = window.used_percent;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 1000) return [];
    const at = typeof window.resets_at === 'string' ? Date.parse(window.resets_at) : NaN;
    return [{ label: words(window.label, 40) ?? 'Limit', usedPercent: used, resets: Number.isFinite(at) ? new Date(at).toISOString() : null }];
  });
  return { provider: words(value.provider, 40) ?? '', plan: words(value.plan), windows, reason: words(value.unavailable_reason, 200) };
}

/** Nous Portal's plan, credits and usage windows as Trace shows them (docs/hermes.md, Nous Portal). */
export interface NousReading { plan: string | null; windows: LimitWindow[]; credit: string | null; reason: string | null }
const WINDOW_NAMES: Record<string, string> = { day: 'Day', week: 'Week', month: 'Month' };
/** Dollars as Trace shows them: "$12.34". Null for anything that is not a finite amount of zero or more. */
const usd = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? `$${value.toFixed(2)}` : typeof value === 'string' && /^\d{1,9}(\.\d{1,6})?$/.test(value.trim()) ? `$${Number(value).toFixed(2)}` : null;
/**
 * Nous Portal's plan from Hermes' gateway (Hermes Agent 0.23.6, no model request): `billing.state`
 * (tui_gateway/billing_view.py: `logged_in`, `free_tier_account`, `balance_usd`, `usage` and `plan_usage`), and, when a
 * Hermes chat is open, `session.account_usage`'s `nous_usage` (tui_gateway/contracts/canonical.py NousUsageDollars: the
 * same plan in numbers). Checked, not trusted.
 * - A usage-window plan (`plan_usage.kind: usage_window`, such as Hermes Plus): each gauge is a window whose share used is
 *   what it has not left (`left_fraction`), resetting at `resets_at_ms`: Day, Week, Month, or the gauge's own title.
 * - A credit plan (`usage` or `nous_usage` with a plan bar): its monthly credits are a window ("Credits") with a real
 *   total; the credit left to spend is `credit`, never a meter (a top-up has no cap).
 * - A top-up balance alone (`balance_usd`) is `credit` too.
 * Null when Nous Portal is not signed in on Hermes (nothing to show), or the answer is not that document.
 */
export function parseNousBilling(billing: unknown, account?: unknown): NousReading | null {
  const value = (item: unknown) => (item && typeof item === 'object' && !Array.isArray(item) ? item : {}) as Record<string, unknown>;
  const state = value(billing); const nous = value(value(account).nous_usage);
  const words = (field: unknown, limit = 60) => typeof field === 'string' && field.trim() ? field.trim().slice(0, limit) : null;
  if (state.free_tier_account === true) return { plan: 'Free', windows: [], credit: null, reason: "Hermes uses Nous Portal's free tier: free models only, with no credits or usage windows to show." };
  if (state.logged_in !== true && nous.available !== true) return null;
  const windows: LimitWindow[] = [];
  const usage = value(state.plan_usage);
  if (usage.kind === 'usage_window' && Array.isArray(usage.gauges)) for (const item of usage.gauges.slice(0, 10)) {
    const gauge = value(item); const left = gauge.left_fraction; if (typeof left !== 'number' || !Number.isFinite(left) || left < 0 || left > 1) continue;
    const name = WINDOW_NAMES[String(gauge.label)] ?? words(gauge.title, 40) ?? 'Limit'; const scope = words(gauge.scope, 30);
    const at = typeof gauge.resets_at_ms === 'number' && Number.isFinite(gauge.resets_at_ms) && gauge.resets_at_ms > 0 ? new Date(gauge.resets_at_ms).toISOString() : null;
    windows.push({ label: scope && scope !== 'all' ? `${name} (${scope})` : name, usedPercent: Math.round((1 - left) * 1000) / 10, resets: at });
  }
  // A credit plan's monthly credits, in numbers (an open chat's account usage) or as the gateway's share used.
  const bars = value(state.usage); const numbers = value(nous.plan_bar); const shown = value(bars.plan_bar);
  const total = typeof numbers.total_usd === 'number' && numbers.total_usd > 0 && typeof numbers.spent_usd === 'number' && numbers.spent_usd >= 0 ? Math.min(100, numbers.spent_usd / numbers.total_usd * 100) : typeof shown.pct_used === 'number' && Number.isFinite(shown.pct_used) && shown.pct_used >= 0 ? Math.min(100, shown.pct_used) : null;
  const renews = words(nous.renews_at) ?? words(bars.renews_at); const renewsAt = renews && /^\d{4}-/.test(renews) && Number.isFinite(Date.parse(renews)) ? new Date(Date.parse(renews)).toISOString() : null;
  if (total !== null) windows.push({ label: 'Credits', usedPercent: Math.round(total * 10) / 10, resets: renewsAt });
  const spendable = usd(nous.total_spendable_usd) ?? (typeof bars.total_spendable_display === 'string' ? usd(bars.total_spendable_display.replace(/[$,\s]/g, '')) : null);
  const balance = usd(state.balance_usd); const credit = spendable ?? (balance && balance !== '$0.00' ? balance : null);
  const plan = words(usage.plan) ?? words(nous.plan_name) ?? words(bars.plan_name);
  const paused = words(usage.paused_reason, 200);
  return { plan, windows, credit, reason: paused ? `Nous Portal paused this plan (${paused}).` : windows.length || credit ? null : 'Nous Portal reported no plan limits or credit for this account.' };
}
/** What Hermes' provider check says when its provider has no usage endpoint of its own (readHermesLimits). */
export const hermesNoEndpoint = (provider: string | null) => `Hermes' provider${provider ? ` (${provider})` : ''} has no usage endpoint, so Trace cannot show its limits.`;
/**
 * Hermes' readings, as Usage and the status bar show them. `provider`: `hermes usage --json`, the limits of the provider
 * Hermes' model runs through (Codex, Anthropic, OpenRouter). `nous`: Nous Portal's plan (parseNousBilling), read through
 * Hermes' gateway while one runs. With provider windows the provider stays the default reading and Nous Portal is an
 * account beside it. Without, Nous Portal's plan is the default reading (the status bar's), and what the provider check
 * found is its note, unless that provider is Nous itself.
 */
export function hermesReadings(provider: PlanLimits | null, nous: (NousReading & { checkedAt?: string; kept?: string }) | null, checkedAt = new Date().toISOString()): PlanLimits[] {
  if (!nous) return provider ? [provider.error && /\(nous\)/.test(provider.error) ? { ...provider, error: `${provider.error} Nous Portal's plan shows here while Hermes' gateway runs (with a Hermes chat open).` } : provider] : [];
  // A kept reading (keptHermes) keeps when it was read, and says why it stands in.
  const reading: PlanLimits = { engine: 'hermes', account: 'Nous Portal', windows: nous.windows, plan: nous.plan, credit: nous.credit, checkedAt: nous.checkedAt ?? checkedAt, ...(nous.kept ? { kept: nous.kept } : {}), error: nous.windows.length ? null : nous.reason ?? (nous.credit ? null : 'Nous Portal reported no plan limits.') };
  if (provider?.windows.length) return [provider, reading];
  const note = provider?.error && !/\(nous\)/.test(provider.error) ? provider.error : null;
  return [{ ...reading, account: 'Default', plan: nous.plan ? `Nous Portal · ${nous.plan}` : 'Nous Portal', ...(note ? { note } : {}) }];
}

/** How long an earlier reading may stand in (keptReading, keptHermes): a day, Nous Portal's shortest window, so older numbers say little. */
export const KEPT_FOR = 24 * 60 * 60 * 1000;
/** What a kept Nous Portal reading says: why the check could not read it. */
export const NOUS_UNREACHED = "Hermes' gateway is not running (it runs while a Hermes chat is open), so this is the last reading.";
/** The last Hermes readings with limits, by where they came from: the provider check's, and Nous Portal's with when it was read. */
export interface HermesLast { provider: PlanLimits | null; nous: (NousReading & { checkedAt: string }) | null }
/** The months as Claude Code writes them in a reset ("Nov 4 at 11am"), here and for the alerts' keys (alerts.ts). */
export const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/**
 * When a reset is, in milliseconds: an ISO time, or Claude Code's own words on this computer's clock, read from when the
 * check ran: "11pm" is the next 11pm after it, "Jan 2 at 7am" the nearest such day (its year is not always given), a day alone its
 * start. NaN when it cannot be told.
 */
export function resetTime(resets: string, checkedAt: string): number {
  if (/^\d{4}-/.test(resets)) return Date.parse(resets);
  const read = new Date(checkedAt); const time = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(resets); const date = new RegExp(String.raw`\b(${MONTHS.join('|')})[a-z]*\.? (\d{1,2})\b`, 'i').exec(resets);
  if (!time && !date) return NaN;
  const hour = time ? Number(time[1]) % 12 + (time[3].toLowerCase() === 'pm' ? 12 : 0) : 0; const minute = Number(time?.[2] ?? 0);
  if (!date) { const at = new Date(read.getFullYear(), read.getMonth(), read.getDate(), hour, minute); if (at <= read) at.setDate(at.getDate() + 1); return at.getTime(); }
  const inYear = (year: number) => new Date(year, MONTHS.indexOf(date[1].toLowerCase()), Number(date[2]), hour, minute).getTime();
  return [-1, 0, 1].map((step) => inYear(read.getFullYear() + step)).sort((a, b) => Math.abs(a - read.getTime()) - Math.abs(b - read.getTime()))[0];
}
/**
 * Until when a kept window may be shown: its reset (its share is unknown after it), and at most KEPT_FOR. A session has
 * reset five hours on at the latest, whatever its words say: "10:59am" read in that very minute is taken for tomorrow's. NaN, so never shown, when its reset is given in words Trace cannot read.
 */
export function keptUntil(window: LimitWindow, checkedAt: string): number {
  const read = Date.parse(checkedAt);
  return Math.min(read + (window.label.startsWith('Session') ? 5 * 60 * 60 * 1000 : KEPT_FOR), window.resets ? resetTime(window.resets, checkedAt) : Infinity);
}
/** A reading's windows still worth showing (keptUntil). */
const stillShown = (windows: LimitWindow[], checkedAt: string, now: number) => windows.filter((window) => keptUntil(window, checkedAt) > now);
/**
 * One account's reading after a check, for every agent: a failed check (`failed`) is stood in for by the account's `last`
 * reading with limits, marked `kept` with what the check said and keeping when it was read. An answer without limits (API
 * billing, no limits) is a fact and forgets it, and so does a login that is now someone else's (`signedInAs`). `last` is
 * what the next check starts from.
 */
export function keptReading(last: PlanLimits | null, fresh: PlanLimits, now = Date.now()): { shown: PlanLimits; last: PlanLimits | null } {
  if (fresh.windows.length) return { shown: fresh, last: fresh };
  if (!last || fresh.failed !== true || (fresh.signedInAs && fresh.signedInAs !== last.signedInAs)) return { shown: fresh, last: null };
  const windows = stillShown(last.windows, last.checkedAt, now); if (!windows.length) return { shown: fresh, last: null };
  return { shown: { ...last, account: fresh.account, windows, kept: fresh.error ?? 'The last check failed.' }, last };
}
/**
 * Hermes' two sources after a check whose Hermes program was found (the caller never asks otherwise: an agent switched off
 * or no longer installed shows nothing), each decided on its own, so the status bar's Hermes cell does not come and go
 * with Hermes' chats. The provider check's last reading with limits stands in only when that check failed (`failed`):
 * an answer, such as "no usage endpoint", is a fact and forgets it. Nous Portal's only when Hermes' gateway could not be
 * reached (`'unreached'`): an answer without limits (signed out, the free tier) forgets it. A kept one is marked `kept`
 * with why, keeps when it was read, and lasts as stillShown says. `last` is what the next check starts from.
 */
export function keptHermes(last: HermesLast, provider: PlanLimits | null, nous: NousReading | null | 'unreached', now = Date.now()): { provider: PlanLimits | null; nous: (NousReading & { checkedAt?: string; kept?: string }) | null; last: HermesLast } {
  const own = provider && keptReading(last.provider, provider, now);
  const next: HermesLast = { provider: own?.last ?? null, nous: nous === 'unreached' ? last.nous : nous?.windows.length ? { ...nous, checkedAt: new Date(now).toISOString() } : null };
  // A fresh reading is shown as it is kept, with the same time: shown with a time of its own (hermesReadings' clock, a
  // moment later), a kept copy of it later said it was read at another time than the one shown.
  let shownNous: (NousReading & { checkedAt?: string; kept?: string }) | null = nous === 'unreached' ? null : next.nous ?? nous;
  if (nous === 'unreached' && next.nous) {
    const windows = stillShown(next.nous.windows, next.nous.checkedAt, now);
    if (windows.length) shownNous = { ...next.nous, windows, kept: NOUS_UNREACHED }; else next.nous = null;
  }
  return { provider: own?.shown ?? null, nous: shownNous, last: next };
}
/** When a reading was taken, as "3:12 PM" today or "Dec 9, 3:12 PM" before: a kept one can be from yesterday. */
export function readingTime(checkedAt: string, now = new Date()) {
  const at = new Date(checkedAt);
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * Gemini CLI's `/usage` (agy -p "/usage" --output-format json, seen with agy 1.5.12): model groups, each with a weekly
 * and a 5-hour bucket giving the share remaining and when it refills. The first group (Gemini's own models) is the
 * plan's Session and Week; the others are named after their group ("Week (Gemini 4 Argon)"). Null when the reply is not
 * that shape (signed out, or another agy).
 */
export function parseGeminiUsage(stdout: string): LimitWindow[] | null {
  let groups: unknown;
  try { const value = JSON.parse(stdout) as { command?: { name?: unknown; data?: { groups?: unknown } } }; if (value.command?.name !== 'usage') return null; groups = value.command.data?.groups; } catch { return null; }
  if (!Array.isArray(groups)) return null;
  const windows: LimitWindow[] = [];
  groups.slice(0, 20).forEach((group, index) => {
    const { name, buckets } = (group && typeof group === 'object' ? group : {}) as { name?: unknown; buckets?: unknown };
    for (const bucket of Array.isArray(buckets) ? buckets.slice(0, 10) : []) {
      const { window, remaining_fraction: left, reset_time: reset } = (bucket && typeof bucket === 'object' ? bucket : {}) as Record<string, unknown>;
      if (typeof left !== 'number' || !Number.isFinite(left) || left < 0 || left > 1 || (window !== '5h' && window !== 'weekly')) continue;
      const base = window === '5h' ? 'Session' : 'Week'; const group = typeof name === 'string' ? name.trim().slice(0, 60) : '';
      const at = typeof reset === 'string' ? Date.parse(reset) : NaN;
      windows.push({ label: index === 0 || !group ? base : `${base} (${group})`, usedPercent: Math.round((1 - left) * 1000) / 10, resets: Number.isFinite(at) ? new Date(at).toISOString() : null });
    }
  });
  return windows.sort((a, b) => (a.label === 'Session' ? -1 : 0) - (b.label === 'Session' ? -1 : 0));
}
