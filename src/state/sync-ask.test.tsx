import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { answerSyncAsk, askAboutSync, closeSyncAsk, CLOSED_KEY, decideSync, useSyncAsk } from './sync-ask';
import { usePageNotices } from './page-notice';
import { SyncAskCard } from '../components/shell/Toasts';

const A = { project: 'app-0123456789', name: 'app' }; const B = { project: 'site-0123456789', name: 'site' };
const memory = (start: Record<string, string> = {}) => { const kept = { ...start }; return { kept, getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; } }; };
const calls: unknown[] = []; let refuse: string | null = null;
beforeEach(() => {
  calls.length = 0; refuse = null; useSyncAsk.setState({ ask: null, busy: false, error: '', answered: 0 }); usePageNotices.setState({ items: [] });
  (globalThis as { window?: unknown }).window = { codingHub: { hub: vi.fn(async (request: unknown) => { calls.push(request); return refuse ? { ok: false, error: { code: 'DRIVE_OFFLINE', message: refuse } } : { ok: true, value: null }; }) } };
});

describe('the question before a project first syncs with Google Drive', () => {
  it('asks about one project at a time, and goes when it was decided elsewhere', async () => {
    const store = memory(); await askAboutSync(async () => [], store); expect(useSyncAsk.getState().ask).toBeNull();
    await askAboutSync(async () => [A, B], store); expect(useSyncAsk.getState().ask).toEqual(A);
    await askAboutSync(async () => [B, A], store); expect(useSyncAsk.getState().ask).toEqual(A);
    await askAboutSync(async () => [B], store); expect(useSyncAsk.getState().ask).toEqual(B);
    await askAboutSync(async () => [], store); expect(useSyncAsk.getState().ask).toBeNull(); expect(calls).toEqual([]);
  });
  it('is not asked again once closed, which sends nothing and decides nothing', async () => {
    const store = memory(); await askAboutSync(async () => [A, B], store); closeSyncAsk(store); expect(useSyncAsk.getState().ask).toBeNull();
    await askAboutSync(async () => [A, B], store); expect(useSyncAsk.getState().ask).toEqual(B); closeSyncAsk(store);
    await askAboutSync(async () => [A, B], store); expect(useSyncAsk.getState().ask).toBeNull(); expect(calls).toEqual([]);
    expect(JSON.parse(store.kept[CLOSED_KEY])).toEqual([A.project, B.project]);
    // A damaged record only asks again.
    await askAboutSync(async () => [A], memory({ [CLOSED_KEY]: '{oops' })); expect(useSyncAsk.getState().ask).toEqual(A);
  });
  it('sends the answer for the project asked about, says so, and asks about the next', async () => {
    const next = vi.fn(async () => {}); useSyncAsk.setState({ ask: A }); await answerSyncAsk(true, next);
    expect(calls).toEqual([{ action: 'memory-choose', project: A.project }]); expect(useSyncAsk.getState()).toMatchObject({ ask: null, busy: false, answered: 1 }); expect(next).toHaveBeenCalledOnce();
    useSyncAsk.setState({ ask: B }); await answerSyncAsk(false, next); expect(calls[1]).toEqual({ action: 'memory-keep', project: B.project, on: true });
    expect(usePageNotices.getState().items.map((item) => item.text)).toEqual(['app syncs with Google Drive from now on.', 'site’s memory stays on this computer.']);
  });
  it('stays with the reason when the answer could not be saved', async () => {
    refuse = 'Google Drive could not be read.'; const next = vi.fn(async () => {}); useSyncAsk.setState({ ask: A }); await answerSyncAsk(true, next);
    expect(useSyncAsk.getState()).toMatchObject({ ask: A, busy: false, error: refuse, answered: 0 }); expect(next).not.toHaveBeenCalled(); expect(usePageNotices.getState().items).toEqual([]);
  });
  it('goes when the Memory page answers it, and stays for another project', async () => {
    useSyncAsk.setState({ ask: A }); await decideSync(B.project, true); expect(useSyncAsk.getState()).toMatchObject({ ask: A, answered: 1 });
    await decideSync(A.project, false); expect(useSyncAsk.getState()).toMatchObject({ ask: null, answered: 2 });
  });
  it('names the project and offers both answers and a way to close it', () => {
    const html = renderToStaticMarkup(<SyncAskCard name="app" busy={false} error="" onAnswer={() => {}} onDismiss={() => {}} />);
    for (const words of ['Sync app’s memory?', 'only on this computer', '>Keep it here<', '>Sync it<', 'aria-label="Dismiss the question about syncing app"']) expect(html).toContain(words);
    expect(html).not.toContain('role="alert"'); expect(renderToStaticMarkup(<SyncAskCard name="app" busy error="No Drive." onAnswer={() => {}} onDismiss={() => {}} />)).toMatch(/role="alert">No Drive\.<[\s\S]*disabled=""/);
  });
});
