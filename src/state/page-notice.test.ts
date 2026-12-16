import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNotices, dismissNotice, latestUndo, NOTICE_MS, showNotice, UNDO_NOTICE_MS, undoKey, undoNotice, usePageNotices } from './page-notice';

const items = () => usePageNotices.getState().items;
beforeEach(() => { vi.useFakeTimers(); clearNotices(); });
afterEach(() => { clearNotices(); vi.useRealTimers(); });

describe('notices with Undo', () => {
  it('says what was done for a few seconds, then leaves by itself', () => {
    const id = showNotice('The App team is paused.'); expect(items()).toEqual([{ id, text: 'The App team is paused.', until: Date.now() + NOTICE_MS }]); expect(items()[0].undo).toBeUndefined();
    vi.advanceTimersByTime(NOTICE_MS - 1); expect(items()).toHaveLength(1); vi.advanceTimersByTime(1); expect(items()).toEqual([]);
  });
  it('offers Undo for as long as its caller says the removal is still held, never less than a second', () => {
    showNotice('Vera was removed.', { undo: () => {}, ms: 7000 }); showNotice('Short.', { undo: () => {}, ms: 10 }); showNotice('By itself.', { undo: () => {} });
    expect(items().map((item) => item.until - Date.now())).toEqual([7000, 1000, UNDO_NOTICE_MS]);
    vi.advanceTimersByTime(1000); expect(items().map((item) => item.text)).toEqual(['Vera was removed.', 'By itself.']); vi.advanceTimersByTime(6000); expect(items()).toEqual([]);
  });
  it('runs Undo once, stays until it has answered, then leaves; a second press does nothing', async () => {
    let answer: () => void = () => {}; const undo = vi.fn(() => new Promise<void>((resolve) => { answer = resolve; }));
    const id = showNotice('Vera was removed.', { undo, ms: 7000 }); const first = undoNotice(id);
    expect(items()[0]).toMatchObject({ id, busy: true }); expect(await undoNotice(id)).toBe(false); expect(undo).toHaveBeenCalledTimes(1);
    // Its own time does not take it away while the host is still answering.
    vi.advanceTimersByTime(60_000); expect(items()).toHaveLength(1);
    answer(); expect(await first).toBe(true); expect(items()).toEqual([]); expect(await undoNotice(id)).toBe(false);
    // An Undo that fails still leaves: what went wrong is the page's to say.
    const failing = showNotice('Gone.', { undo: async () => { throw new Error('too late'); } }); await expect(undoNotice(failing)).rejects.toThrow('too late'); expect(items()).toEqual([]);
    expect(await undoNotice(showNotice('Nothing to undo.'))).toBe(false);
  });
  it('closes when the person closes it, and its time is not left behind', () => {
    const id = showNotice('One.'); showNotice('Two.'); dismissNotice(id); expect(items().map((item) => item.text)).toEqual(['Two.']); vi.advanceTimersByTime(NOTICE_MS); expect(items()).toEqual([]);
  });
  it('takes back the newest one that can be, with Ctrl+Z or Cmd+Z alone, outside a field, a terminal or a dialog', () => {
    showNotice('First.', { undo: () => {} }); const second = showNotice('Second.', { undo: () => {} }); showNotice('Just said.');
    expect(latestUndo(items())?.id).toBe(second); expect(latestUndo([])).toBeNull(); expect(latestUndo([{ id: 'x', text: 'x', until: 0 }])).toBeNull();
    const key = (change: Partial<Parameters<typeof undoKey>[0]> = {}) => ({ key: 'z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...change });
    const on = (inside: string | null) => ({ closest: (selector: string) => inside && selector.split(',').map((part) => part.trim()).includes(inside) ? {} : null });
    expect(undoKey(key(), on(null))).toBe(true); expect(undoKey(key({ key: 'Z' }), null)).toBe(true); expect(undoKey(key({ ctrlKey: false, metaKey: true }), on(null))).toBe(true);
    for (const change of [{ ctrlKey: false }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }, { key: 'y' }]) expect(undoKey(key(change), on(null)), JSON.stringify(change)).toBe(false);
    // A field's own Undo, a terminal's, and a dialog's are theirs.
    for (const inside of ['input', 'textarea', 'select', '[contenteditable="true"]', '.xterm', 'dialog']) expect(undoKey(key(), on(inside)), inside).toBe(false);
  });
});
