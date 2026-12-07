import type { ChannelConfig } from './types';
import type { AgentDefinition } from './agent-definition';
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
/**
 * How a Hermes terminal takes a model (docs/hermes.md): its ACP id whole, `-m nous:openai/gpt-5.5`, without `--provider`.
 * Hermes Agent 0.23.6 reads `-m provider:model` with the same parser its ACP server reads a picked id with
 * (`parse_model_input`, through `resolve_startup_model_route`), so `custom:<name>:<model>` ids reach the same provider too.
 */
export const HERMES_MODEL_ARG: readonly string[] = ['-m', '{model}'];
/**
 * The arguments a definition's terminal takes a model with: its `models.arg`, or for the ready-made Hermes (keyed on its
 * id, like the rest of this file) HERMES_MODEL_ARG, because a copy added before its terminal took a model was saved with none (and a changed copy would need confirming again). Null: no model.
 */
export const terminalModelArg = (definition: Pick<AgentDefinition, 'id' | 'models' | 'acp'>): readonly string[] | null => definition.models?.arg ?? (definition.id === HERMES_ID && definition.acp ? HERMES_MODEL_ARG : null);
/**
 * What a Hermes terminal says at Ask and Allow edits (docs/hermes.md): `hermes chat` has no setting that asks before a file
 * edit (Hermes Agent 0.23.6: its approvals are for commands it finds dangerous), so its terminal edits files at every
 * level. Its chat asks before each edit (ACP's `default` mode), and Trace declines them at Ask. Null at Full access.
 */
export const hermesTerminalNote = (level: string | undefined) => level === 'full' ? null : `Hermes edits files without asking in a terminal, at ${level === 'edits' ? 'Allow edits' : 'Ask'} too: its terminal has no setting for that. To review edits first, use a Hermes chat (+ Channel → Hermes Agent chat), which asks before each one.`;
/**
 * What Hermes' chat does without asking, whatever the level (docs/hermes.md): shell commands its own check does not find
 * dangerous. Hermes Agent 0.23.6's approvals (`approvals.mode`: manual, its default and strictest, smart or off) ask only
 * for commands matching its dangerous patterns; no mode asks for every command, and no flag or environment variable sets
 * one per launch (only its config.yaml, which Trace does not change).
 */
export const HERMES_COMMANDS_NOTE = 'Hermes runs shell commands it does not find dangerous without asking, at every level: its approvals ask only for commands it finds risky, and it has no stricter setting.';
/** Its ACP command that compacts the conversation (listed in `available_commands_update`; answered by Hermes itself, with a model request of its own). */
export const HERMES_COMPACT = 'compress';
/**
 * A message written during a Hermes reply joins it (docs/hermes.md, Writing while Hermes works): a prompt of `/steer <text>`,
 * which Hermes Agent 0.23.6's ACP adapter answers with its gateway's `session.steer` on the running turn, and with this
 * line once taken (acp_adapter/gateway_commands.py `_steer`), or else submits as the next turn.
 */
export const HERMES_STEER = { command: 'steer', taken: '⏩ Steer queued for the active turn: ' };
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
  // A provider named in the words ("anthropic-opus-5.5", "bedrock-…") picks that provider's: "anthropic" is also in Nous Portal's `nous:anthropic/…`.
  const byProvider = found.filter((model) => wanted.includes(modelProvider(model))); if (byProvider.length) found = byProvider;
  const ending = found.filter((model) => { const core = words(modelCore(model)); return core.length >= wanted.length && core.slice(-wanted.length).join('-') === wanted.join('-'); });
  if (ending.length) found = ending;
  const cores = new Set(found.map((model) => baseModel(modelCore(model))));
  if (cores.size === 1) {
    for (const provider of [...preferred, 'nous']) { const pick = found.filter((model) => modelProvider(model) === provider); if (pick.length === 1) return { model: pick[0] }; }
    if (found.length === 1) return { model: found[0] };
  }
  return { ambiguous: found.slice(0, 8) };
}

/**
 * The @name being typed at the start of a message, up to the caret: its text after @ and where that starts. Only a
 * leading @name (as leadingMentions reads them), so an address later in the text never opens the model list.
 */
export function typedMention(before: string): { token: string; start: number } | null {
  const match = /^\s*(?:@[\p{L}\p{N}_.-]+(?:\s+and\s+|[\s,;:&]+))*@([\p{L}\p{N}_.-]*)$/u.exec(before); if (!match) return null;
  return { token: match[1], start: before.length - match[1].length };
}
/** The models to offer for what was typed after `@Hermes-` ("op", "opus-5"): those whose ID has its words in order, the first `limit`; all of them for nothing typed. */
export function modelOptions(typed: string, offered: readonly string[], limit = 8): string[] {
  const wanted = words(typed); return offered.filter((model) => !wanted.length || inOrder(wanted, words(model)) || baseModel(model).includes(wanted.join('-'))).slice(0, limit);
}
/**
 * How a model is written after `@Hermes-` so it can be read again (an @name holds no `:` or `/`): its own name when that
 * finds it ("claude-opus-5.5" for Nous Portal's), else with its provider, else its whole ID with dashes.
 */
export function mentionName(model: string, offered: readonly string[]): string {
  const dashed = (value: string) => value.replace(/[:/]+/g, '-'); const core = dashed(modelCore(model)); const provider = modelProvider(model);
  for (const name of [core, provider ? `${provider}-${core}` : '', dashed(model)]) { if (!name) continue; const found = matchModel(name, offered); if ('model' in found && found.model === model) return name; }
  return dashed(model);
}

/** A seat's name for `@Hermes-Opus-5.5`: "Hermes · Opus 5.5", which `@Hermes-Opus-5.5` then addresses (mentionKey ignores the dot and spaces). */
export const modelSeatName = (agent: string, typed: string) => `${agent} · ${typed.replace(/[-_]+/g, ' ').trim()}`;
/** What Trace says when a name matches no model or several. */
export function modelMatchProblem(agent: string, typed: string, match: Exclude<ModelMatch, { model: string }>): string {
  if ('ambiguous' in match) return `@${agent}-${typed} could be ${match.ambiguous.join(', ')}. Add more of the name (a provider such as nous or anthropic, or the version), then send again.`;
  return match.unknown.length ? `${agent} offers no model called ${typed}. The closest: ${match.unknown.join(', ')}.` : `${agent} offers no model called ${typed}.`;
}
