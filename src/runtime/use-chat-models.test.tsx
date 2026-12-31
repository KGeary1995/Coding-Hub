// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const bench = vi.hoisted(() => ({ workbench: vi.fn() })); vi.mock('./workbench', () => bench);
import type { AgentConfig } from '../../shared/types';
import { createSession } from '../state/workspace-store';
import { useChatModels } from './chat-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });
/** What the hook gives a menu that is open, once everything asked has answered. */
async function listed(config: AgentConfig, away?: Parameters<typeof useChatModels>[3]) {
  let found: ReturnType<typeof useChatModels> | undefined; const Menu = () => { found = useChatModels(config, '/alpha', true, away); return null; }; const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Menu />); }); await act(async () => {}); act(() => root.unmount()); return found!;
}

describe('the models of a chat on another computer', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('are the ones it lists for %s, and this computer’s are not asked for', async (engine) => {
    vi.stubGlobal('window', Object.assign(window, { codingHub: {} })); const read = vi.fn(async () => ({ models: [{ id: 'theirs', name: 'Theirs' }], defaults: { model: 'theirs' } })); const { config } = createSession(engine) as { config: AgentConfig };
    expect(await listed(config, { id: 'mini', read })).toMatchObject({ models: [{ id: 'theirs', name: 'Theirs' }], defaults: { model: 'theirs' }, error: '' }); expect(read).toHaveBeenCalledOnce(); expect(bench.workbench).not.toHaveBeenCalled();
    expect(await listed(config, { id: 'mini', read: async () => { throw new Error('Update Trace on Mini.'); } })).toMatchObject({ models: null, error: 'Update Trace on Mini.' });
    bench.workbench.mockResolvedValue({ models: [], source: 'catalog' }); await listed(config); expect(bench.workbench).toHaveBeenCalledWith(expect.objectContaining({ action: `${engine}-models` }));
  });
});
