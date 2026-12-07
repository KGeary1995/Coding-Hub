import type { ChannelConfig } from './types';
import { baseModel, modelCore } from './model-prices';

/**
 * Hermes Agent (Nous Research) in Trace (docs/hermes.md). It runs as the ready-made custom agent `hermes`
 * (shared/agent-catalog.ts): every custom-agent feature works for it as for any other, and the places below go further
 * for this one agent, because its files and protocol were checked (Hermes Agent 0.23.6, 2026-12-06): its usage counts in
 * the totals (engine `hermes` in usage records, read from its own `state.db` for the day's totals), its chats get side
 * questions, suggested replies, compaction and the handoff near the limit, and `@Hermes-<model>` seats it on a model.
 * The id is the catalog's: a definition saved under another id is an ordinary custom agent.
 */
export const HERMES_ID = 'hermes';
export const HERMES_NAME = 'Hermes';
/** A channel of Hermes Agent: a custom agent channel whose agent is the ready-made `hermes`. */
export const isHermesConfig = (config: ChannelConfig | null | undefined): boolean => config?.engine === 'custom' && config.agentId === HERMES_ID;
export const isHermesChat = (config: ChannelConfig | null | undefined): boolean => isHermesConfig(config) && config?.engine === 'custom' && config.chat === true;
/** Its ACP command that compacts the conversation (listed in `available_commands_update`; answered by Hermes itself, with a model request of its own). */
export const HERMES_COMPACT = 'compress';
/**
 * The model Trace asks for a suggested reply (chat/suggest.ts): free on Nous Portal (`:free`), so a suggestion costs no
 * credits. A sign-in that does not offer it gets no suggestion; Trace never picks a paid model by itself.
 */
export const HERMES_SUGGEST_MODEL = 'nous:upstage/solar-mini-4-5:free';

/** A model ID's provider as Hermes names it (`nous` of `nous:openai/gpt-5.5`), or '' when it has none. */
export const modelProvider = (id: string) => /^([a-z][a-z0-9-]*):/i.exec(id.trim())?.[1].toLowerCase() ?? '';
/** The words of a name, for matching: case, punctuation and dots for dashes do not matter ("Opus-5.5" → opus, 5, 5). */
const words = (value: string) => baseModel(value).split('-').filter(Boolean);
/** Whether `wanted` appears in `words` in order, each a whole word. */
const inOrder = (wanted: string[], have: string[]) => { let at = 0; for (const word of have) if (word === wanted[at]) at++; return at === wanted.length; };
const contains = (have: string[], wanted: string[]) => `-${have.join('-')}-`.includes(`-${wanted.join('-')}-`);

export type ModelMatch = { model: string } | { ambiguous: string[] } | { unknown: string[] };
/**
 * The model a person means by a name typed after `@Hermes-` ("Opus-5.5", "gpt-5.5", "bedrock-opus-5.5"), among the
 * models the agent offers (its ACP list). Case and punctuation do not matter, and the words must appear in the ID whole
 * and in that order ("Opus-5.5" is `…claude-opus-5.5`, never `claude-opus-4-5-5`). A name that ends a model's own name
 * ("sonnet-5" is `claude-sonnet-5`, not `claude-sonnet-5-5`) is preferred to one only inside it. When what is left is one
 * model offered through several providers, `preferred` decides (the provider of the agent's default model, then Nous
 * Portal); otherwise the person is asked to say which, with the candidates. An unknown name gets the closest models.
 */
export function matchModel(name: string, offered: readonly string[], preferred: readonly string[] = []): ModelMatch {
  const wanted = words(name); if (!wanted.length) return { unknown: [] };
  const exact = offered.filter((model) => baseModel(model) === wanted.join('-')); if (exact.length === 1) return { model: exact[0] };
  let found = offered.filter((model) => contains(words(model), wanted));
  if (!found.length) found = offered.filter((model) => inOrder(wanted, words(model)));
  if (!found.length) {
    const score = (model: string) => { const have = new Set(words(model)); return wanted.filter((word) => have.has(word)).length; };
    return { unknown: offered.map((model) => ({ model, score: score(model) })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.model.length - b.model.length).slice(0, 5).map((item) => item.model) };
  }
  const ending = found.filter((model) => { const core = words(modelCore(model)); return core.length >= wanted.length && core.slice(-wanted.length).join('-') === wanted.join('-'); });
  if (ending.length) found = ending;
  const cores = new Set(found.map((model) => baseModel(modelCore(model))));
  if (cores.size === 1) {
    for (const provider of [...preferred, 'nous']) { const pick = found.filter((model) => modelProvider(model) === provider); if (pick.length === 1) return { model: pick[0] }; }
    if (found.length === 1) return { model: found[0] };
  }
  return { ambiguous: found.slice(0, 8) };
}

/** A seat's name for `@Hermes-Opus-5.5`: "Hermes · Opus 5.5", which `@Hermes-Opus-5.5` then addresses (mentionKey ignores the dot and spaces). */
export const modelSeatName = (agent: string, typed: string) => `${agent} · ${typed.replace(/[-_]+/g, ' ').trim()}`;
/** What Trace says when a name matches no model or several. */
export function modelMatchProblem(agent: string, typed: string, match: Exclude<ModelMatch, { model: string }>): string {
  if ('ambiguous' in match) return `@${agent}-${typed} could be ${match.ambiguous.join(', ')}. Add more of the name (a provider such as nous or anthropic, or the version), then send again.`;
  return match.unknown.length ? `${agent} offers no model called ${typed}. The closest: ${match.unknown.join(', ')}.` : `${agent} offers no model called ${typed}.`;
}
