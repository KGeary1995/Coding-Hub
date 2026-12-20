import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNotices, dismissNotice, latestUndo, NOTICE_MS, showNotice, UNDO_KEY_OWNERS, UNDO_NOTICE_MS, undoKey, undoNotice, usePageNotices } from './page-notice';

const items = () => usePageNotices.getState().items;
beforeEach(() => { vi.useFakeTimers(); clearNotices(); });
afterEach(() => { clearNotices(); vi.useRealTimers(); });

describe('notices with Undo', () => {
  it('says what was done for a few seconds, then leaves by itself', () => {
    const id = showNotice('The App team is paused.'); expect(items()).toEqual([{ id, text: 'The App team is paused.', until: Date.now() + NOTICE_MS, ms: NOTICE_MS }]); expect(items()[0].undo).toBeUndefined();
    vi.advanceTimersByTime(NOTICE_MS - 1); expect(items()).toHaveLength(1); vi.advanceTimersByTime(1); expect(items()).toEqual([]);
  });
  it('offers Undo for as long as its caller says the removal is still held, never less than a second', () => {
    showNotice('Vera was removed.', { undo: () => {}, ms: 7000 }); showNotice('Short.', { undo: () => {}, ms: 10 }); showNotice('By itself.', { undo: () => {} });
    expect(items().map((item) => item.ms)).toEqual([7000, 1000, UNDO_NOTICE_MS]);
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
    expect(await undoNotice(showNotice('Nothing to undo.'))).toBe(false);
  });
  it('keeps the notice, with its Undo, for its whole time again when it could not be taken back yet', async () => {
    // The host refused (no room for the bot) and holds the removal again: the person can make room and press Undo once more.
    let refuse = true; const undo = vi.fn(async () => { if (refuse) throw new Error('Up to 50 bots are kept.'); });
    const id = showNotice('Vera was removed.', { undo, ms: 7000 }); vi.advanceTimersByTime(6000);
    expect(await undoNotice(id)).toBe(false); expect(items()).toEqual([expect.objectContaining({ id, text: 'Vera was removed.', busy: false, until: Date.now() + 7000 })]); expect(latestUndo(items())?.id).toBe(id);
    // Its first time has long passed: it is still there, and leaves only when the new one ends.
    vi.advanceTimersByTime(6999); expect(items()).toHaveLength(1);
    refuse = false; expect(await undoNotice(id)).toBe(true); expect(undo).toHaveBeenCalledTimes(2); expect(items()).toEqual([]);
    const left = showNotice('Tess was removed.', { undo: async () => { throw new Error('no room'); }, ms: 7000 }); await undoNotice(left); vi.advanceTimersByTime(7000); expect(items()).toEqual([]);
  });
  it('closes when the person closes it, and its time is not left behind', () => {
    const id = showNotice('One.'); showNotice('Two.'); dismissNotice(id); expect(items().map((item) => item.text)).toEqual(['Two.']); vi.advanceTimersByTime(NOTICE_MS); expect(items()).toEqual([]);
  });
  it('takes back the newest one that can be, with Ctrl+Z or Cmd+Z alone, outside a field, a terminal or a dialog', () => {
    showNotice('First.', { undo: () => {} }); const second = showNotice('Second.', { undo: () => {} }); showNotice('Just said.');
    expect(latestUndo(items())?.id).toBe(second); expect(latestUndo([])).toBeNull(); expect(latestUndo([{ id: 'x', text: 'x', until: 0, ms: 4000 }])).toBeNull();
    const key = (change: Partial<Parameters<typeof undoKey>[0]> = {}) => ({ key: 'z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...change });
    const on = (inside: string | null) => ({ closest: (selector: string) => inside && selector.split(',').map((part) => part.trim()).includes(inside) ? {} : null });
    expect(undoKey(key(), on(null))).toBe(true); expect(undoKey(key({ key: 'Z' }), null)).toBe(true); expect(undoKey(key({ ctrlKey: false, metaKey: true }), on(null))).toBe(true);
    for (const change of [{ ctrlKey: false }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }, { key: 'y' }]) expect(undoKey(key(change), on(null)), JSON.stringify(change)).toBe(false);
    // A field's own Undo, a terminal's, another computer's screen, a menu and a dialog of either kind are theirs (the guard of runtime/view-shortcuts.ts).
    for (const inside of ['input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])', '.xterm', '.linked-screen', '[role="menu"]', '[role="dialog"]', 'dialog']) expect(undoKey(key(), on(inside)), inside).toBe(false);
    expect(UNDO_KEY_OWNERS.split(',').map((part) => part.trim())).toEqual(['input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])', '.xterm', '.linked-screen', '[role="menu"]', '[role="dialog"]', 'dialog']);
    // Every part view-shortcuts keeps its keys from, this keeps Ctrl+Z from too.
    const guard = /closest\?\.\('([^']+)'\)/.exec(readFileSync(resolve(__dirname, '../runtime/view-shortcuts.ts'), 'utf8'))![1].split(',').map((part) => part.trim());
    for (const part of guard) expect(part === '[contenteditable="true"]' || UNDO_KEY_OWNERS.includes(part), part).toBe(true);
    // While any dialog is open (a native one may leave focus on the page), the key is not the page's, wherever focus is.
    expect(undoKey(key(), on(null), true)).toBe(false); expect(undoKey(key(), on(null), false)).toBe(true);
  });
});
