import { expect, it } from 'vitest';
import { chatModelLabel, defaultReasoningLabel, effortLabel, modelChoices, modelLabel } from './model-name';
import { MODEL_PATTERN } from './schemas';

it('names models the way people say them', () => {
  expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5');
  expect(modelLabel('claude-haiku-5-5-20260101')).toBe('Haiku 5.5');
  expect(modelLabel('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5 (1M)');
  expect(modelLabel('claude-fable-5-1')).toBe('Fable 5.1');
  expect(modelLabel('gpt-6.1-sol')).toBe('GPT-6.1 Sol');
  expect(modelLabel('gpt-6.1')).toBe('GPT-6.1');
  expect(modelLabel('opus')).toBe('Opus');
  expect(modelLabel('opus[1m]')).toBe('Opus (1M)'); expect(modelLabel('Sonnet[1M]')).toBe('Sonnet (1M)'); expect(modelLabel('GPT-6.1-SOL')).toBe('GPT-6.1 Sol');
  expect(modelLabel('some-custom-model')).toBe('some-custom-model');
});

it('puts the reported effort next to the Chat model once and omits missing or malformed levels', () => {
  expect(chatModelLabel('gpt-6.3-astra', effortLabel('high'), false)).toBe('GPT-6.3 Astra | High');
  expect(chatModelLabel('claude-opus-5-5', effortLabel('xhigh'), false)).toBe('Opus 5.5 | Extra High');
  expect(chatModelLabel('gemini-4-neon-high', '', true)).toBe('Gemini 4 Neon | High');
  expect(modelLabel('gemini-4-carbon-xhigh')).toBe('Gemini 4 Carbon (Extra High)'); expect(modelLabel('gemini-helium-low')).toBe('Gemini Helium (Low)'); expect(modelLabel('gemini-3.5-flash-lite')).toBe('Gemini 3.5 Flash Lite'); expect(modelLabel('gemini-pro-orchestrator-neon')).toBe('gemini-pro-orchestrator-neon');
  expect(chatModelLabel('custom-high', '', false)).toBe('custom-high');
  expect(chatModelLabel('', effortLabel(null), false)).toBe('Default model');
  expect(effortLabel('high\nlow')).toBe('');
});

it('lists each engine’s models by name, with IDs a channel and a bot both take', () => {
  expect(modelChoices({ engine: 'claude', ids: ['claude-opus-5-5', 'claude-haiku-5-5'] })).toEqual([{ id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-haiku-5-5', name: 'Haiku 5.5' }]);
  // Hermes' ACP IDs are provider:model, shown as they are.
  const hermes = modelChoices({ engine: 'custom', ids: ['nous:openai/gpt-5.5', 'anthropic:claude-opus-5-5'] });
  expect(hermes).toEqual([{ id: 'nous:openai/gpt-5.5', name: 'nous:openai/gpt-5.5' }, { id: 'anthropic:claude-opus-5-5', name: 'anthropic:claude-opus-5-5' }]);
  const codex = [{ model: 'gpt-6.1-sol', displayName: '', description: '', hidden: false, isDefault: true, reasoningEfforts: ['low', 'high'] }, { model: 'gpt-6.1-mini', displayName: 'GPT-6.1 Mini', description: '', hidden: true, isDefault: false, reasoningEfforts: [] }];
  // An additional (hidden) model only when it is the one chosen.
  expect(modelChoices({ engine: 'codex', models: codex })).toEqual([{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: ['low', 'high'] }]);
  expect(modelChoices({ engine: 'codex', models: codex }, 'gpt-6.1-mini').map((item) => item.id)).toEqual(['gpt-6.1-sol', 'gpt-6.1-mini']);
  expect(modelChoices({ engine: 'gemini', models: [{ model: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' }, { model: 'gemini-4-neon-low', displayName: '' }] })).toEqual([{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }, { id: 'gemini-4-neon-low', name: 'gemini-4-neon-low' }]);
  for (const id of ['claude-opus-5-5', 'opus[1m]', 'nous:openai/gpt-5.5', 'gpt-6.1-sol', 'gemini-4-neon-high']) expect(MODEL_PATTERN.test(id)).toBe(true);
});

it('distinguishes a configured default, the chosen model’s own level and missing settings', () => {
  const choices = [{ id: 'test', name: 'Test', efforts: ['low', 'high'], defaultEffort: 'low' }];
  expect(defaultReasoningLabel(choices, '', { model: 'test' })).toBe('CLI default (Low)');
  expect(defaultReasoningLabel(choices, 'test', { effort: 'high' })).toBe('CLI default (High)');
  expect(defaultReasoningLabel(choices, 'test', { effort: 'medium' })).toBe('CLI default (not reported)');
  expect(defaultReasoningLabel(choices, 'test')).toBe('CLI default (not reported)');
});
