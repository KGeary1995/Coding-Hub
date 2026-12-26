import { describe, expect, it } from 'vitest';
import { withModel } from '../../../shared/model-name';
import type { ChannelConfig } from '../../../shared/types';
import { modelMenu } from './model-menu-model';

const claude = [{ id: 'claude-opus-5-6', name: 'Opus 5.6', efforts: ['low', 'high', 'max'] }, { id: 'claude-haiku-4-5', name: 'Haiku 4.5', efforts: [] }];
const codex = [{ id: 'gpt-a', name: 'A', efforts: ['low', 'ultra'], defaultEffort: 'low' }, { id: 'gpt-b', name: 'B', efforts: ['medium', 'high'], defaultEffort: 'medium' }];
const gemini = [['neon-high', 'Neon (High)'], ['neon-low', 'Neon (Low)'], ['carbon-medium', 'Carbon (Medium)'], ['carbon-low', 'Carbon (Low)'], ['orchestrator', 'Orchestrator']].map(([id, name]) => ({ id: `gemini-${id}`, name: `Gemini ${name}` }));

describe('the model menu of a chat', () => {
  it('marks the model and effort in use, the effort as the header names it too', () => {
    const view = modelMenu('claude', claude, 'claude-opus-5-6', 'High');
    expect(view.models.map((item) => item.checked)).toEqual([true, false]); expect(view.efforts.filter((item) => item.checked)).toEqual([{ level: 'high', name: 'High', checked: true, change: { effort: 'high' } }]);
  });
  it('sends an effort with the model only when the new one does not have the one in use', () => {
    expect(modelMenu('claude', claude, 'claude-opus-5-6', 'max').models[1].change).toEqual({ model: 'claude-haiku-4-5', effort: null });
    expect(modelMenu('codex', codex, 'gpt-a', 'ultra').models[1].change).toEqual({ model: 'gpt-b', effort: 'medium' });
    expect(modelMenu('codex', codex, 'gpt-b', 'high').models[1].change).toEqual({ model: 'gpt-b' });
  });
  it('lists the model in use though the CLI does not', () => { expect(modelMenu('claude', claude, 'claude-opus-5-5', null).models[0]).toMatchObject({ id: 'claude-opus-5-5', name: 'Opus 5.5', checked: true }); });
  it('shows each Gemini model once, its levels as the effort, and keeps the level where the other has it', () => {
    const view = modelMenu('gemini', gemini, 'gemini-neon-low', null);
    expect(view.models.map((item) => [item.name, item.checked, item.change.model])).toEqual([['Gemini Neon', true, 'gemini-neon-low'], ['Gemini Carbon', false, 'gemini-carbon-low'], ['Gemini Orchestrator', false, 'gemini-orchestrator']]);
    expect(view.efforts.map((item) => [item.name, item.checked, item.change])).toEqual([['Low', true, { model: 'gemini-neon-low' }], ['High', false, { model: 'gemini-neon-high' }]]);
  });
  it('is kept in each agent\u2019s own setting', () => {
    expect(withModel({ engine: 'codex', model: '', reasoningEffort: null } as ChannelConfig, { model: 'gpt-b', effort: 'high' })).toEqual({ engine: 'codex', model: 'gpt-b', reasoningEffort: 'high' });
    expect(withModel({ engine: 'claude', model: 'a', effort: 'max' } as ChannelConfig, { effort: null })).toEqual({ engine: 'claude', model: 'a', effort: undefined });
    expect(withModel({ engine: 'gemini', model: 'a' } as ChannelConfig, { model: 'b', effort: 'high' })).toEqual({ engine: 'gemini', model: 'b' });
  });
});
