import { create } from 'zustand';

/**
 * Notices with Undo (docs/design/midnight/README.md, Notices): a line that says what was just done, and for a few seconds
 * a way to take it back. They stand in the window's corner with the channels' notices (shell/Toasts.tsx), on every page,
 * so one is still there when the person has gone to look elsewhere; each leaves by itself. Ctrl+Z (Cmd+Z on a Mac),
 * outside a field, takes back the newest, so the keyboard need not find the button in its few seconds.
 */
export interface PageNotice { id: string; text: string; /** Takes it back; the notice leaves once it has answered. */ undo?: () => void | Promise<unknown>; /** When it leaves, in the window's clock. */ until: number; busy?: boolean }
/** How long a notice without Undo stays, and one with it when its caller names no time. */
export const NOTICE_MS = 4000; export const UNDO_NOTICE_MS = 7000;
export const usePageNotices = create<{ items: PageNotice[] }>(() => ({ items: [] }));
const timers = new Map<string, ReturnType<typeof setTimeout>>(); let made = 0;

/** Leaves now: its time passed, the person closed it, or it was undone. */
export function dismissNotice(id: string) { const timer = timers.get(id); if (timer) clearTimeout(timer); timers.delete(id); usePageNotices.setState((state) => ({ items: state.items.filter((item) => item.id !== id) })); }
/** Says `text` for a few seconds; with `undo`, offers Undo for `ms` (the time the host still holds what was removed). Its id. */
export function showNotice(text: string, options: { undo?: PageNotice['undo']; ms?: number } = {}): string {
  const id = `notice-${++made}`; const ms = Math.max(1000, options.ms ?? (options.undo ? UNDO_NOTICE_MS : NOTICE_MS));
  usePageNotices.setState((state) => ({ items: [...state.items, { id, text, ...(options.undo ? { undo: options.undo } : {}), until: Date.now() + ms }] }));
  timers.set(id, setTimeout(() => dismissNotice(id), ms)); return id;
}
/** Undo, once: the notice stays (busy) until what takes it back has answered, then leaves. False when it has none or is already at it. */
export async function undoNotice(id: string): Promise<boolean> {
  const notice = usePageNotices.getState().items.find((item) => item.id === id); if (!notice?.undo || notice.busy) return false;
  const timer = timers.get(id); if (timer) clearTimeout(timer); timers.delete(id);
  usePageNotices.setState((state) => ({ items: state.items.map((item) => item.id === id ? { ...item, busy: true } : item) }));
  try { await notice.undo(); } finally { dismissNotice(id); } return true;
}
/** The newest notice that can be undone, for the keyboard's Undo. */
export const latestUndo = (items: readonly PageNotice[]) => [...items].reverse().find((item) => item.undo && !item.busy) ?? null;
/** Whether a key press is the keyboard's Undo for a notice: Ctrl+Z or Cmd+Z alone, outside a field, a terminal or a dialog. */
export function undoKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>, target: { closest?: (selector: string) => unknown } | null): boolean {
  if (event.defaultPrevented || event.altKey || event.shiftKey || event.ctrlKey === event.metaKey || event.key.toLowerCase() !== 'z') return false;
  return !target?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm, dialog');
}
/** Every notice leaves (tests, and a window that starts afresh). */
export function clearNotices() { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); usePageNotices.setState({ items: [] }); }
