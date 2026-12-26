import { effortChoices, effortFor, effortLabel, modelLabel, type ModelChoice } from '../../../shared/model-name';
import type { ModelChange } from '../../../shared/chat';

/** What the chat's model menu shows: each model once, and the levels of the one in use. */
export interface ModelMenuView { models: { id: string; name: string; checked: boolean; change: ModelChange }[]; efforts: { level: string; name: string; checked: boolean; change: ModelChange }[] }

/** Gemini CLI lists a model once for each effort ("gemini-4-neon-high", "Gemini Neon (High)"): the model, and the level its ID ends in. */
const GEMINI_LEVEL = /-(low|medium|high|xhigh|max)$/;
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function geminiModel(id: string): { base: string; level: string | null } { const level = GEMINI_LEVEL.exec(id); return level ? { base: id.slice(0, level.index), level: level[1] } : { base: id, level: null }; }

function geminiView(list: readonly ModelChoice[], model: string): ModelMenuView {
  const now = geminiModel(model); const groups = new Map<string, { name: string; ids: Map<string | null, string> }>();
  for (const item of list) { const { base, level } = geminiModel(item.id); const group = groups.get(base) ?? { name: level ? item.name.replace(/\s*\([^()]*\)$/, '') : item.name, ids: new Map() }; group.ids.set(level, item.id); groups.set(base, group); }
  const mine = groups.get(now.base);
  return {
    // Another model at the level in use, else at the first it is listed with (agy lists the one it starts at first).
    models: [...groups].map(([base, group]) => ({ id: base, name: group.name, checked: base === now.base, change: { model: group.ids.get(now.level) ?? [...group.ids.values()][0] } })),
    efforts: LEVELS.filter((level) => mine?.ids.has(level)).map((level) => ({ level, name: effortLabel(level), checked: level === now.level, change: { model: mine!.ids.get(level)! } })),
  };
}

/** `model` and `effort`: the ones in use; the effort by its level, or as the chat's header names it. */
export function modelMenu(engine: 'claude' | 'codex' | 'gemini', list: readonly ModelChoice[], model: string, effort: string | null): ModelMenuView {
  if (engine === 'gemini') return geminiView(list, model);
  const levels = effortChoices(engine, list, model); const level = levels.find((item) => item === effort || effortLabel(item) === effort) ?? null;
  const models = list.some((item) => item.id === model) || !model ? list : [{ id: model, name: modelLabel(model) }, ...list];
  return {
    // The effort goes with it only when the new model does not have the one in use.
    models: models.map((item) => { const next = effortFor(engine, models, item.id, level); return { id: item.id, name: item.name, checked: item.id === model, change: { model: item.id, ...(next === level ? {} : { effort: next }) } }; }),
    efforts: levels.map((item) => ({ level: item, name: effortLabel(item) || item, checked: item === level, change: { effort: item } })),
  };
}
