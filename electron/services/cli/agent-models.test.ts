import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentModels, LIST_MS, type ModelSources } from './agent-models';

const sources = (change: Partial<ModelSources> = {}) => ({
  claude: vi.fn(async () => ({ models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6' }], defaults: { model: 'claude-opus-5-6' }, source: 'claude-cli' as const })),
  codex: vi.fn(async () => ({ models: [{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', description: '', hidden: false, isDefault: true, reasoningEfforts: ['low', 'high'], defaultEffort: 'low' }, { model: 'gpt-old', displayName: 'Old', description: '', hidden: true, isDefault: false, reasoningEfforts: [] }], defaults: { model: 'gpt-6.2-sol' }, checkedAt: '', source: 'codex-app-server' as const, directory: '/app' })),
  gemini: vi.fn(async () => ({ models: [{ model: 'gemini-3.8-flash-high', displayName: 'Gemini 3.8 Flash (High)' }], checkedAt: '', source: 'agy-models' as const })), custom: vi.fn(() => ({ ids: ['small'] })), ...change });
afterEach(() => { vi.useRealTimers(); });

describe('the models an agent lists', () => {
  it('are asked of each agent for the account, and of Codex in the folder', async () => {
    const from = sources(); expect(await agentModels(from, { engine: 'claude', accountProfileId: 'p' }, '/app')).toEqual({ models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6' }], defaults: { model: 'claude-opus-5-6' } }); expect(from.claude).toHaveBeenCalledWith('p');
    expect(await agentModels(from, { engine: 'codex', accountProfileId: 'p' }, '/app')).toEqual({ models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: ['low', 'high'], defaultEffort: 'low' }], defaults: { model: 'gpt-6.2-sol' } }); expect(from.codex).toHaveBeenCalledWith('/app', 'p');
    expect(await agentModels(from, { engine: 'gemini', accountProfileId: 'p' }, '/app')).toEqual({ models: [{ id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)' }] }); expect(from.gemini).toHaveBeenCalledWith('p');
    expect(await agentModels(from, { engine: 'custom', agentId: 'mine' }, '/app')).toEqual({ models: [{ id: 'small', name: 'small' }] }); expect(from.custom).toHaveBeenCalledWith('mine');
    expect((await agentModels(from, { engine: 'codex', model: 'gpt-old' }, null)).models.map((item) => item.id)).toEqual(['gpt-6.2-sol', 'gpt-old']);
  });
  it('are the ones Trace knows of, and said to be unlisted, when Claude Code does not list them', async () => {
    expect(await agentModels(sources({ claude: async () => ({ models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6' }], source: 'catalog' }) }), { engine: 'claude' }, null)).toEqual({ models: [{ id: 'claude-opus-5-6', name: 'Opus 5.6' }], unlisted: true });
  });
  it('are an added agent’s own, and said to be unlisted while its program was not asked', async () => {
    expect(await agentModels(sources({ custom: () => ({ ids: ['small'], unlisted: true }) }), { engine: 'custom', agentId: 'mine' }, null)).toEqual({ models: [{ id: 'small', name: 'small' }], unlisted: true });
  });
  it.each(['codex', 'gemini'] as const)('are none, and said to be unlisted, from a %s that fails or never answers', async (engine) => {
    expect(await agentModels(sources({ [engine]: async () => { throw new Error('Sign in.'); } }), { engine }, null)).toEqual({ models: [], unlisted: true });
    vi.useFakeTimers(); let answer: unknown; void agentModels(sources({ [engine]: () => new Promise(() => {}) }), { engine }, null).then((value) => { answer = value; }); await vi.advanceTimersByTimeAsync(LIST_MS - 1); expect(answer).toBeUndefined(); await vi.advanceTimersByTimeAsync(1); expect(answer).toEqual({ models: [], unlisted: true });
  });
});
