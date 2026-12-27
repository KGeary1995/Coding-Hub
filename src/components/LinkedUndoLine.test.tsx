// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LinkedComputer, RemoteChannel } from '../../shared/remote';

const host = vi.hoisted(() => ({ asked: [] as Record<string, unknown>[], answer: (_request: { action: string }): unknown => null }));
const one = (request: { id?: string; request: { action: string } }) => { host.asked.push({ id: request.id, ...request.request }); return host.answer(request.request) as { refused?: { code: string; message: string } }; };
vi.mock('../runtime/workbench', () => ({
  workbench: async (request: Parameters<typeof one>[0]) => { const value = one(request); if (value.refused) throw new Error(value.refused.message); return value; },
  workbenchAsk: async (request: Parameters<typeof one>[0]) => { const value = one(request); return value.refused ? { ok: false, error: value.refused } : { ok: true, value }; },
}));
import { LinkedUndoLine } from './UndoTurnLine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const computer: LinkedComputer = { id: 'pc', name: 'Desktop', url: null, linked: true, connected: true, error: null, channels: [] };
const channel = (more: Partial<RemoteChannel> = {}): RemoteChannel => ({ sessionId: 's1', channel: 4, title: 'Work', engine: 'gemini', runId: 'r1', running: true, attention: null, cols: null, rows: null, chat: true, ...more });
const status = (more: object) => ({ sessionId: 's1', available: true, canUndo: false, canRedo: false, ...more });
let root: Root; let page: HTMLElement;
beforeEach(() => { host.asked.length = 0; page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => root.unmount()); page.remove(); });
const draw = (item: RemoteChannel, there = computer) => act(async () => root.render(<LinkedUndoLine computer={there} channel={item} />));
const press = (name: string) => act(async () => { [...page.querySelectorAll('button')].find((button) => button.textContent === name)!.click(); });

it('reads the status again as a turn there ends, and undoes exactly what was asked, asking again when the files changed', async () => {
  let changed = false; let files = 2; let stale = true;
  host.answer = ({ action }) => action === 'undo-status' ? status({ canUndo: changed }) : action === 'undo-preview' ? { files, others: ['CH2'], token: String(files).repeat(64) } : stale ? { refused: { code: 'UNDO_STALE', message: 'The files changed.' } } : { files, status: status({ canRedo: true }) };
  await draw(channel()); expect(page.textContent).toBe('');
  changed = true; await draw(channel({ ready: true })); expect(page.textContent).toContain('The last turn changed files.');
  await press('Undo last turn'); expect(page.textContent).toContain("Put the files back as they were before CH4's last turn? 2 files change. CH2 also works in this folder; its changes go back too.");
  files = 3; await press('Undo last turn'); expect(page.textContent).toContain('The files changed since you were asked, so nothing was changed yet.'); expect(page.textContent).toContain('3 files change.');
  stale = false; await press('Undo last turn'); expect(page.textContent).toContain('Files restored. The agent is told with your next message.'); expect(page.textContent).toContain('Redo'); expect(page.textContent).not.toContain('Undo last turn');
  expect(host.asked.filter((item) => item.action === 'undo-turn')).toEqual([{ id: 'pc', action: 'undo-turn', sessionId: 's1', token: '2'.repeat(64) }, { id: 'pc', action: 'undo-turn', sessionId: 's1', token: '3'.repeat(64) }]);
  // The next turn starts: what was said about the last undo goes.
  changed = false; await draw(channel()); expect(page.textContent).toBe('');
});
it('offers nothing for a computer on an older Trace, or one out of reach', async () => {
  host.answer = () => ({ refused: { code: 'LINK_OLD', message: 'Update Trace on Desktop to undo a turn there from here.' } });
  await draw(channel({ ready: true })); expect(page.textContent).toBe(''); expect(host.asked).toHaveLength(1);
  await draw(channel({ ready: true }), { ...computer, connected: false }); expect(host.asked).toHaveLength(1);
});
