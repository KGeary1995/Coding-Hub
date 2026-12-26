import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession, useWorkspaceStore } from '../state/workspace-store';
import type { Session } from '../../shared/types';
import { changeModel, named } from './chat-model';

describe('the names in a chat’s model menu', () => {
  it('are the ones its button says, and the CLI’s own where Trace has none', () => {
    const models = [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low'] }, { id: 'claude-opus-5-6', name: 'Opus' }, { id: 'house-model', name: 'House Model' }];
    expect(named(models)).toEqual([{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: ['low'] }, { id: 'claude-opus-5-6', name: 'Opus 5.6' }, { id: 'house-model', name: 'House Model' }]);
  });
});

describe('the default effort of a running Codex chat', () => {
  afterEach(() => vi.unstubAllGlobals());
  const start = (catalog: unknown) => {
    const made = createSession('codex'); const live = { ...made, status: 'running', runId: '11111111-1111-4111-8111-111111111111', config: { ...made.config, chat: true, model: 'gpt-a', reasoningEffort: 'high' } } as Session;
    useWorkspaceStore.setState({ sessions: [live], rootDirectory: '/project' });
    const chat = vi.fn(async (_request: Record<string, unknown>) => ({ ok: true })); vi.stubGlobal('window', { codingHub: { chat, workbench: async () => catalog } }); return { id: live.id, chat };
  };
  const models = [{ model: 'gpt-a', reasoningEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }, { model: 'gpt-b', reasoningEfforts: ['minimal', 'low'], defaultEffort: 'minimal' }];
  it('goes as its own level, since a turn cannot say the default: the person’s where the model has it, else the model’s', async () => {
    const plain = start({ ok: true, value: { models } }); expect(await changeModel(plain.id, { effort: null })).toBeNull(); expect(plain.chat).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'model', effort: 'medium' }));
    const own = start({ ok: true, value: { models, defaults: { effort: 'low' } } }); await changeModel(own.id, { effort: null }); expect(own.chat).toHaveBeenLastCalledWith(expect.objectContaining({ effort: 'low' }));
    const other = start({ ok: true, value: { models, defaults: { effort: 'high' } } }); await changeModel(other.id, { model: 'gpt-b', effort: null }); expect(other.chat).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-b', effort: 'minimal' }));
  });
  it('is refused, and nothing sent, when the levels cannot be read', async () => {
    const { id, chat } = start({ ok: false, error: { message: 'No Codex.' } }); expect(await changeModel(id, { effort: null })).toMatch(/by its name/); expect(chat).not.toHaveBeenCalled();
  });
});
