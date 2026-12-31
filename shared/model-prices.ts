import type { PriceRate } from './hub';

/**
 * The providers' published prices (USD per million tokens), so cost estimates need nothing typed in. From
 * https://platform.claude.com/docs/en/about-claude/pricing, https://developers.openai.com/api/docs/pricing and (Gemini,
 * from 1.28) https://aistudio.google.com/docs/pricing, the prices of PRICES_AS_OF (read 2026-12-31, when Gemini's page had those of the next day too). Check provider rates again with each release. A rate the person enters in Settings for the same model
 * comes first (rateFor in electron/services/hub/telemetry.ts).
 *
 * What the estimates leave out: a prompt over a model's long-context threshold costs more (Claude Haiku 5.5 over 100K
 * tokens, OpenAI's models over 272K), and the logs Trace reads do not say which requests those were.
 */
export const PRICES_AS_OF = '2027-01-01';

/**
 * Claude: cache reads at the model's own rate. Cache writes at the 1-hour rate (2x input), which Claude Code uses in a
 * conversation; its subagents write for 5 minutes, and those are priced at SHORT_CACHE_WRITE of it (usageCost).
 */
const claude = (model: string, input: number, output: number, cacheRead: number): PriceRate => ({ model, input, output, cacheRead, cacheWrite: input * 2 });
/** What a 5-minute cache write costs of a 1-hour one, on every Claude model: 1.25x the input price against 2x. */
export const SHORT_CACHE_WRITE = 1.25 / 2;
/**
 * Gemini: the standard paid tier; output includes thinking, and caching is implicit (a read price, no write price).
 * Gemini CLI on a subscription is not billed by the token: these are what the same use would cost through the API.
 */
const gemini = (model: string, input: number, output: number, cacheRead: number): PriceRate => ({ model, input, output, cacheRead, cacheWrite: 0 });
/** Gemini 4: what is written to the cache costs 1.25x the input price from GEMINI_WRITES_BILLED (billedGemini). */
const gemini4 = (model: string, input: number, output: number, cacheRead: number): PriceRate => ({ ...gemini(model, input, output, cacheRead), cacheWrite: input * 1.25 });
/** OpenAI: cached input at its own rate (at the input rate where none is listed); Codex reports no cache writes. */
const openai = (model: string, input: number, cacheRead: number | null, output: number): PriceRate => ({ model, input, output, cacheRead: cacheRead ?? input, cacheWrite: 0 });

export const BUILT_IN_PRICES: readonly PriceRate[] = [
  claude('claude-fable-5-2', 8, 40, 0.2), claude('claude-mythos-5-2', 8, 40, 0.2),
  claude('claude-fable-5-1', 10, 50, 0.25), claude('claude-mythos-5-1', 10, 50, 0.25),
  claude('claude-fable-5', 10, 50, 1), claude('claude-mythos-5', 10, 50, 1),
  claude('claude-opus-5-6', 4, 20, 0.2), claude('claude-sonnet-5-6', 2, 10, 0.1),
  claude('claude-opus-5-5', 4, 20, 0.2), claude('claude-opus-5', 5, 25, 0.5), claude('claude-opus-4-8', 5, 25, 0.5), claude('claude-opus-4-7', 5, 25, 0.5),
  claude('claude-opus-4-6', 5, 25, 0.5), claude('claude-opus-4-5', 5, 25, 0.5), claude('claude-opus-4-1', 15, 75, 1.5), claude('claude-opus-4', 15, 75, 1.5),
  claude('claude-sonnet-5-5', 2, 10, 0.1), claude('claude-sonnet-5', 2, 10, 0.2), claude('claude-sonnet-4-6', 3, 15, 0.3), claude('claude-sonnet-4-5', 3, 15, 0.3), claude('claude-sonnet-4', 3, 15, 0.3),
  claude('claude-haiku-5-5', 0.1, 0.5, 0.01), claude('claude-haiku-4-5', 1, 5, 0.1),
  // https://developers.openai.com/api/docs/models/gpt-6.3-astra (standard text rates).
  openai('gpt-6.3-astra', 8, 0.4, 40),
  openai('gpt-6.2-astra', 8, 0.4, 40), openai('gpt-6.2-sol', 2, 0.1, 10), openai('gpt-6-astra', 10, 1, 50), openai('gpt-6.1-sol', 2, 0.1, 10), openai('gpt-6.1-terra', 1, 0.05, 5),
  openai('gpt-6-luna', 0.1, 0.01, 0.5), openai('gpt-6-sol', 2, 0.2, 10), openai('gpt-5.6-sol', 5, 0.5, 30), openai('gpt-5.6-terra', 2, 0.2, 12), openai('gpt-5.6-luna', 0.2, 0.02, 1.2),
  openai('gpt-5.5', 5, 0.5, 30), openai('gpt-5.5-pro', 30, null, 180), openai('gpt-5.4', 2.5, 0.25, 15), openai('gpt-5.4-pro', 30, null, 180), openai('gpt-5.4-mini', 0.75, 0.075, 4.5), openai('gpt-5.4-nano', 0.2, 0.02, 1.25),
  openai('gpt-5.3-codex', 1.75, 0.175, 14), openai('gpt-5.2', 1.75, 0.175, 14), openai('gpt-5.2-pro', 21, null, 168), openai('gpt-5.1', 1.25, 0.125, 10),
  openai('gpt-5', 1.25, 0.125, 10), openai('gpt-5-mini', 0.25, 0.025, 2), openai('gpt-5-nano', 0.05, 0.005, 0.4), openai('gpt-5-pro', 15, null, 120),
  gemini4('gemini-4-neon', 3, 15, 0.15), gemini4('gemini-4-hydrogen', 1.5, 7.5, 0.075), gemini4('gemini-helium', 1.5, 7.5, 0.075),
  // Argon and Carbon doubled on 2026-12-01, and Google runs a request for Argon on Carbon since 2026-12-15; the Flash models double on 2027-01-01 (as the price page announces; read again 2026-12-31): EARLIER has their price until then.
  gemini4('gemini-4-argon', 4, 20, 0.2), gemini4('gemini-4-carbon', 4, 20, 0.2),
  gemini('gemini-3.8-flash', 1.5, 7.5, 0.15), gemini('gemini-3.6-flash', 1.5, 7.5, 0.15),
  gemini('gemini-3.5-flash-lite', 0.3, 2.5, 0.03),
];
/**
 * What a model cost before a change its provider dated (`until`: the new price's first day, YYYY-MM-DD). Costs are worked
 * out again each time they are shown, so a day keeps the price it had: without this, a new price would change past days too.
 * One change a model.
 */
const EARLIER: readonly { until: string; rate: PriceRate }[] = [
  { until: '2026-12-01', rate: gemini4('gemini-4-argon', 2, 10, 0.1) }, { until: '2026-12-01', rate: gemini4('gemini-4-carbon', 2, 10, 0.1) }, { until: '2026-12-01', rate: openai('gpt-5.6-sol', 4, 0.4, 20) },
  { until: '2027-01-01', rate: gemini('gemini-3.8-flash', 0.75, 3.75, 0.075) }, { until: '2027-01-01', rate: gemini('gemini-3.6-flash', 0.75, 3.75, 0.075) },
];
const today = () => new Date().toISOString().slice(0, 10);
const sameRate = (a: PriceRate, b: PriceRate) => a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
/**
 * A rate as it was on a day. `readOn`: the day a downloaded list's prices were read. One read before a dated change speaks
 * for the days before it (a price put right there counts), and this list for those after; unless it has the new price already.
 */
function onDay(rate: PriceRate, day: string, readOn?: string): PriceRate {
  const change = EARLIER.find((item) => item.rate.model === rate.model); if (!change) return rate;
  const now = BUILT_IN_PRICES.find((item) => item.model === rate.model); const before = day < change.until;
  if (readOn && now && readOn < change.until && !sameRate(rate, now)) return before ? rate : now;
  return before ? change.rate : rate;
}
/** The built-in list as it stands on a day: what catalog.json holds (scripts/make-catalog.cjs) is the one of the day it was built. */
export const pricesOn = (day = today()): PriceRate[] => BUILT_IN_PRICES.map((rate) => onDay(rate, day));
/** What catalog.json holds when built on a day: never the prices of a day before the date it carries, which a copy would take for that date's. */
export const catalogPrices = (day = today()) => pricesOn(day < PRICES_AS_OF ? PRICES_AS_OF : day);

/**
 * A model name reduced to what identifies its price: case, spaces and dots for dashes, and a release date
 * (`-20261101`) do not matter, so "Claude Opus 5.5", `claude-opus-5-5` and `claude-opus-5-5-20260401` are one model. A
 * context-size variant such as `[1m]` stays in the name (`claude-opus-5-5-1m`).
 */
export const baseModel = (model: string) => model.trim().toLowerCase().replace(/-\d{8}(?=$|\[)/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const byModel = (rates: readonly PriceRate[]) => new Map(rates.map((rate) => [baseModel(rate.model), rate]));
const BUILT_IN = byModel(BUILT_IN_PRICES);
/** The list in use in this process: the built-in one, or a newer one from the downloads page (electron/services/hub/catalog.ts). */
let published = BUILT_IN; let publishedOn: string | undefined;
/** Takes a newer published list for this process's estimates; null goes back to the built-in one. */
export function setPublishedPrices(catalog: { asOf?: string; prices: readonly PriceRate[] } | null) { published = catalog ? byModel(catalog.prices) : BUILT_IN; publishedOn = catalog?.asOf; }
/** The published price of a model; the `[1m]` variant of one costs the same (the listed models include their full context). */
/**
 * Gemini CLI names a model with what it adds to it: an effort (`gemini-4-neon-high`), `-tiered` and, on a trial of a
 * model, `-trial` (`gemini-4-argon-trial`). The price list has the model itself, so those endings are taken off. A
 * trial is priced as its model: Google lists no price of its own for one.
 */
const geminiModel = (base: string) => base.startsWith('gemini-') ? base.replace(/-(low|medium|high|xhigh|max)$/, '').replace(/-tiered$/, '').replace(/-trial$/, '') : base;
/** The day (UTC) from which Google bills Gemini 4's cache writes (https://aistudio.google.com/docs/caching, read 2026-12-23); until then they cost what input does. */
export const GEMINI_WRITES_BILLED = '2027-01-12';
/** Google caches a prompt of at least this many tokens. */
const GEMINI_CACHED_FROM = 4096;
/** Gemini Helium's name has no 4, but Google's models page lists it under Gemini 4. */
const isGemini4 = (model: string) => /^gemini-(4-|helium)/.test(baseModel(model));
/**
 * One Gemini CLI request's new input as Google bills it: `cacheWrite` is what is billed as written to the cache. agy has
 * a count for it but has never filled it in (580 requests looked at on 2026-12-23), so for Gemini 4 it is worked out:
 * Google writes a prompt long enough to the cache unless a request turns that off, and in agy's conversations a request's
 * input is read from the cache by the next. An estimate, then: a request that turned it off reads up to a quarter high.
 */
export function billedGemini(request: { model: string; input: number; cached: number; cacheWrite?: number }, at: Date): { input: number; cacheWrite: number } {
  const { input, cached, cacheWrite: reported = 0 } = request;
  if (!baseModel(request.model).startsWith('gemini-')) return { input, cacheWrite: reported };
  if (!isGemini4(request.model) || at.toISOString().slice(0, 10) < GEMINI_WRITES_BILLED) return { input: input + reported, cacheWrite: 0 };
  if (reported) return { input, cacheWrite: reported };
  return input + cached >= GEMINI_CACHED_FROM ? { input: 0, cacheWrite: input } : { input, cacheWrite: 0 };
}
/**
 * A provider-qualified model ID reduced to the model itself. Hermes Agent (docs/hermes.md) names a model with the provider
 * that runs it and, for some, its maker or a region: `nous:openai/gpt-5.5`, `anthropic:claude-opus-5-5`,
 * `bedrock:us.anthropic.claude-opus-4-6-v1` are `gpt-5.5`, `claude-opus-5-5` and `claude-opus-4-6`. A routing suffix such
 * as `:free` or `:US` stays: such a variant is not priced as the model (Nous does not bill it so). Other IDs come back as they are.
 */
export function modelCore(model: string): string {
  const core = model.trim().replace(/^[a-z][a-z0-9-]*:(?=.)/i, ''); const name = core.slice(core.lastIndexOf('/') + 1);
  return name.replace(/^(?:us|eu|apac|global|jp|au)\./i, '').replace(/^(?:anthropic|openai|amazon|meta|deepseek|mistral|cohere|google|qwen)\./i, '').replace(/-v\d+(?::\d+)?$/i, '');
}
/**
 * Hermes Agent's provider that runs turns on a Claude Pro or Max subscription through the Claude Code CLI (plugin
 * `claude-subscription-directsdk`, its provider named `claude-subscription-directsdk-experimental` in Hermes' model IDs;
 * docs/hermes.md, Cost). Its turns are billed to that subscription, the same account as Trace's own Claude meter.
 */
export const CLAUDE_SUBSCRIPTION_PROVIDER = /^claude-subscription-directsdk[\w-]*:/i;
/**
 * A Hermes model ID whose use a subscription includes, so it is never priced at API rates: the Claude subscription
 * provider, OpenAI Codex (Hermes' own pricing counts its route as `subscription_included`, agent/usage_pricing.py), and a
 * usage row Hermes marked so itself (`billing_mode` `subscription_included` or `cost_status` `included`: the day's
 * totals name it with `#included`, hermes-usage.ts).
 */
export const hermesIncluded = (model: string) => CLAUDE_SUBSCRIPTION_PROVIDER.test(model.trim()) || /^openai-codex:/i.test(model.trim()) || model.endsWith('#included');
/** A Hermes model as a person reads it: the Claude subscription provider's turns as "Claude subscription via Hermes". */
export const hermesModelName = (model: string) => { const plain = model.replace(/#(included|actual)$/, ''); return CLAUDE_SUBSCRIPTION_PROVIDER.test(plain) ? `Claude subscription via Hermes · ${plain.replace(CLAUDE_SUBSCRIPTION_PROVIDER, '')}` : plain; };
const lookup = (base: string) => published.get(base) ?? published.get(base.replace(/-1m$/, '')) ?? published.get(geminiModel(base));
/** The published price of a model on a day (today's when none is given), also when it is named the way Hermes names it (modelCore). */
export function builtInRate(model: string, day = today()): PriceRate | undefined {
  const core = modelCore(model); const rate = lookup(baseModel(model)) ?? (core !== model.trim() ? lookup(baseModel(core)) : undefined);
  return rate && onDay(rate, day, publishedOn);
}
