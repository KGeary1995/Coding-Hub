import { useEffect, useRef } from 'react';

/**
 * Focus on the tool pages (Projects, templates, Tasks): a panel that opens takes focus, and one that closes gives it back to
 * what opened it, never leaving it on the page's body, where the next Tab starts again from the top (audit A2, 2026-12).
 */

/** Something focus can go back to: still on the page, and focusable. */
type Focusable = { isConnected?: boolean; focus?: () => void; tagName?: string } | null | undefined;
/**
 * Focuses `target` once React has committed the change that brings it (it may not be on the page yet). A timer, not an
 * animation frame: a window that is not drawn (hidden, or minimised) runs no frames, and the focus never moved.
 */
export function focusSoon(target: () => Focusable) { setTimeout(() => { const element = target(); if (element?.isConnected && element.focus) element.focus(); }, 0); }
/** Where focus goes when a panel closes: what opened it while it is still on the page (the body is no place), else `fallback`. */
export function returnTarget(opener: Focusable, fallback: Focusable): Focusable { return opener?.isConnected && typeof opener.focus === 'function' && opener.tagName !== 'BODY' ? opener : fallback ?? null; }
/**
 * While `open`, remembers what had focus when it opened; when it closes, focus goes back there (or to `fallback`, for an
 * opener that left the page, as New task does). `first`: what takes focus on opening. A panel already open when the page
 * mounts (a kept draft) takes no focus, so arriving on the page does not jump into it.
 */
export function usePanelFocus(open: boolean, { first, fallback }: { first?: () => Focusable; fallback?: () => Focusable }) {
  const opener = useRef<Focusable>(null); const was = useRef(open);
  useEffect(() => {
    if (open === was.current) return; was.current = open;
    if (open) { opener.current = document.activeElement as Focusable; if (first) focusSoon(first); }
    else { const back = opener.current; opener.current = null; focusSoon(() => returnTarget(back, fallback?.())); }
  }, [open]);
}
/** Escape closes an inline panel, unless something in it (a menu, a confirmation) has already taken the key. */
export const closeOnEscape = (close: () => void) => (event: { key: string; defaultPrevented: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault(); event.stopPropagation(); close();
};
