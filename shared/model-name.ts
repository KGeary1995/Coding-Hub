const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const isClaudeEffort = (value: unknown): value is typeof CLAUDE_EFFORTS[number] => CLAUDE_EFFORTS.some(level => level === value);
export function effortChoices(engine: string, models: readonly ModelChoice[], model: string, defaults?: { model?: string }): readonly string[] {
  return models.find(item => item.id === (model || defaults?.model))?.efforts ?? (engine === 'claude' ? CLAUDE_EFFORTS : ['none', 'low', 'medium', 'high', 'xhigh']);
}

/** The effort to go on with when the model changes: the one in use if the new model has it, else the new model's own (null when it names none). */
export function effortFor(engine: string, models: readonly ModelChoice[], model: string, effort: string | null): string | null {
  return effort && effortChoices(engine, models, model).includes(effort) ? effort : models.find((item) => item.id === model)?.defaultEffort ?? null;
}
/** When a chat that runs takes another model or effort, in the settings a phone or linked computer shows. */
export const LIVE_NOTE: Record<string, string> = { claude: 'The model changes at once, the effort with your next message.', codex: 'The model and effort change with your next message.', gemini: 'The model changes with your next message.' };
/** A channel's config with a model or effort chosen for it; Gemini's effort is part of its model's ID. */
export function withModel<T extends import('./types').ChannelConfig>(config: T, { model, effort }: import('./chat').ModelChange): T {
  if (config.engine === 'shell') return config;
  return { ...config, ...(model !== undefined ? { model } : {}), ...(effort === undefined ? {} : config.engine === 'codex' ? { reasoningEffort: effort } : config.engine === 'claude' ? { effort: effort ?? undefined } : {}) };
}

/** Only short level names are safe to print in both a terminal and a Chat header. */
export function effortLabel(level: unknown): string {
  return level === 'xhigh' ? 'Extra High' : typeof level === 'string' && /^[a-z]{1,12}$/.test(level) ? capital(level) : '';
}

/** Gemini includes its thought level in the model ID. Display it only once. */
export function chatModelLabel(model: string, effort: string, gemini: boolean): string {
  const suffix = gemini && /^gemini-/.test(model) ? /-(low|medium|high|xhigh|max)$/.exec(model) : null;
  const name = modelLabel(suffix ? model.slice(0, suffix.index) : model) || DEFAULT_MODEL;
  return [name, effort || effortLabel(suffix?.[1])].filter(Boolean).join(' | ');
}

/** What a channel, a seat or a saved run with no model named runs on, in one wording everywhere (a tile, a table's seat, Session history, a template). */
export const DEFAULT_MODEL = 'Default model';

/**
 * A model id as people say it: "claude-opus-5-5" → "Opus 5.5", "claude-haiku-5-5-20260101" → "Haiku 5.5",
 * "gpt-6.1-sol" → "GPT-6.1 Sol", "gemini-4-carbon-medium" → "Gemini 4 Carbon (Medium)", "opus" → "Opus", "sonnet[1m]" →
 * "Sonnet (1M)". Anything else is shown as it is.
 */
export function modelLabel(id: string): string {
  const value = id.trim(); if (!value) return value;
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8}|-latest)?(\[1m\])?$/i.exec(value);
  if (claude) return `${capital(claude[1].toLowerCase())} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}${claude[4] ? ' (1M)' : ''}`;
  const gpt = /^gpt-([\d.]+)(?:-([a-z][\w-]*))?$/i.exec(value);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ' ' + gpt[2].toLowerCase().split('-').map(capital).join(' ') : ''}`;
  const gemini = /^gemini-(\d[\d.]*(?:-[a-z]+)+?|[a-z]+?)(?:-(low|medium|high|xhigh|max))?$/i.exec(value);
  if (gemini) return `Gemini ${gemini[1].toLowerCase().split('-').map(capital).join(' ')}${gemini[2] ? ` (${effortLabel(gemini[2].toLowerCase())})` : ''}`;
  const alias = /^(opus|sonnet|haiku|fable)(\[1m\])?$/i.exec(value); if (alias) return `${capital(alias[1].toLowerCase())}${alias[2] ? ' (1M)' : ''}`;
  return value;
}

/**
 * Fallback when Claude Code cannot list the selected account's models. The full IDs, not the
 * aliases: Claude Code runs the alias `haiku` on Sonnet in plan mode.
 */
export const CLAUDE_MODELS = ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'] as const;

/** A model to choose by name: what a phone's channel settings (main.ts, `channelSettings`) and the bot editor list. */
export interface ModelChoice { id: string; name: string; efforts?: string[]; defaultEffort?: string }

/** An explicit CLI setting takes precedence. A catalog default alone cannot tell us about local overrides. */
export function defaultReasoning(models: readonly ModelChoice[], model: string, defaults?: import('./workbench').CodexDefaults) {
  if (!defaults) return '';
  const selected = models.find(m => m.id === (model || defaults.model));
  const level = defaults.effort ?? selected?.defaultEffort;
  if (!level || (selected?.efforts?.length && !selected.efforts.includes(level))) return '';
  return effortLabel(level);
}
export function defaultReasoningLabel(models: readonly ModelChoice[], model: string, defaults?: import('./workbench').CodexDefaults) {
  const level = defaultReasoning(models, model, defaults);
  return level ? 'CLI default (' + level + ')' : 'CLI default (not reported)';
}
/**
 * An engine's models as Trace reads them, to choose by name: Claude Code's fallback from the catalog, Codex's and Gemini CLI's as
 * the CLI lists them, a custom agent's as its definition or ACP server offers them (IDs such as Hermes' `provider:model`,
 * shown as they are). Codex's additional (hidden) models only when one is already chosen, as its picker shows them.
 */
export function modelChoices(list: { engine: 'claude' | 'custom'; ids: readonly string[] } | { engine: 'codex'; models: readonly import('./workbench').CodexModel[] } | { engine: 'gemini'; models: readonly { model: string; displayName: string }[] }, current = ''): ModelChoice[] {
  if ('ids' in list) { const named = list.engine === 'claude'; return list.ids.map((id) => ({ id, name: named ? modelLabel(id) : id })); }
  if (list.engine === 'gemini') return list.models.map((item) => ({ id: item.model, name: item.displayName || item.model }));
  return list.models.filter((item) => !item.hidden || item.model === current).map((item) => ({ id: item.model, name: item.displayName || modelLabel(item.model), ...(item.reasoningEfforts.length ? { efforts: item.reasoningEfforts } : {}), ...(item.defaultEffort ? { defaultEffort: item.defaultEffort } : {}) }));
}
