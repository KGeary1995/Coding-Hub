import { describe, expect, it } from 'vitest';
import { named } from './chat-model';

describe('the names in a chat’s model menu', () => {
  it('are the ones its button says, and the CLI’s own where Trace has none', () => {
    const models = [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low'] }, { id: 'claude-opus-5-6', name: 'Opus' }, { id: 'house-model', name: 'House Model' }];
    expect(named(models)).toEqual([{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: ['low'] }, { id: 'claude-opus-5-6', name: 'Opus 5.6' }, { id: 'house-model', name: 'House Model' }]);
  });
});
