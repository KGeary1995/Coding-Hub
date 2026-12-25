import { MAC } from '../platform';

/**
 * F6 and Shift+F6 move between the window's parts (WCAG 2.1.1, 2.4.3): the top bar, each channel in the order its tiles
 * are drawn, the getting started guide when it sits beside them, the page when no channels show, and the status bar.
 * Tab in a terminal is the CLI's, so F6 is also the way out of one: in a channel's terminal or chat it goes to that
 * channel first, and from there on to the next part. A modal dialog (the command menu) keeps the keys to itself.
 */
export type PaneKind = 'top' | 'tile' | 'guide' | 'main' | 'status';
/**
 * Whether F6 itself is the program's: in the terminal of a shell or a custom program's channel, whose program may use it
 * (Midnight Commander's Move is F6). There Ctrl+F6 moves instead; it does everywhere, so it is the one way out of any
 * terminal (audit-all A6). Claude Code, Codex and Gemini do not use F6, so in theirs, and in a chat, F6 leaves as before.
 */
export const f6IsProgram = (engine: string | undefined, inTerminal: boolean) => inTerminal && engine !== 'claude' && engine !== 'codex' && engine !== 'gemini';
/**
 * The keys that move from any terminal, a program's own F6 included: Ctrl+F6, and on a Mac Cmd+F6 too, since macOS keeps
 * Ctrl+F6 for itself (Move focus to the floating window, https://support.apple.com/en-us/102650) and may not pass it on.
 */
export const LEAVE_KEY = MAC ? 'Cmd+F6' : 'Ctrl+F6';
export const leavesAny = (event: { ctrlKey: boolean; metaKey: boolean }, mac = MAC) => event.ctrlKey || (mac && event.metaKey);
export interface PaneInfo { kind: PaneKind; top: number; left: number; /** The focus is in it. */ holds: boolean; /** The focus is in a channel's terminal or chat, not on its tile or header. */ inBody?: boolean }

const RANK: Record<PaneKind, number> = { top: 0, tile: 1, guide: 2, main: 3, status: 4 };
/** Tiles in reading order: by row (a few pixels of difference is the same row), then from the left. */
export function orderPanes<T extends PaneInfo>(panes: T[]): T[] {
  return [...panes].sort((a, b) => RANK[a.kind] - RANK[b.kind] || (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left));
}
/** The part F6 (`step` 1) or Shift+F6 (-1) goes to, as an index into the ordered list; -1 when there is none. */
export function paneMove(panes: PaneInfo[], step: 1 | -1): number {
  if (!panes.length) return -1;
  const at = panes.findIndex((pane) => pane.holds);
  if (at >= 0 && step > 0 && panes[at].inBody) return at;
  if (at < 0) return step > 0 ? 0 : panes.length - 1;
  return (at + step + panes.length) % panes.length;
}

const visible = (element: Element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; };
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
/**
 * Where a part takes the focus: a tile or the page itself; in the top bar the control that shows the current view (its tab,
 * or in a narrow window the More or Activity button that holds it, or Settings), else its first control. Only one that is
 * drawn: a tab a narrow window hides took the focus nowhere and swallowed the key. Null when nothing can take it, so the
 * part is skipped (audit-all A2). An open menu's items are not the bar's own controls.
 */
export function landing(kind: PaneKind, element: HTMLElement): HTMLElement | null {
  if (kind === 'tile' || kind === 'main') return element;
  const controls = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => visible(item) && item.tabIndex >= 0 && !item.closest('[role="menu"]'));
  return (kind === 'top' ? controls.find((item) => item.getAttribute('aria-current') === 'page') : undefined) ?? controls[0] ?? null;
}
/** Moves the focus one part on from `from`; false when the key is not for this (inside a modal dialog). */
export function movePane(from: Element, step: 1 | -1, root: Document = document): boolean {
  if (from.closest('[aria-modal="true"], dialog[open]')) return false;
  const tiles = [...root.querySelectorAll<HTMLElement>('.session-tile')].filter(visible);
  const found: [PaneKind, HTMLElement | null][] = [['top', root.querySelector('.tr-topbar')], ...tiles.map((tile): [PaneKind, HTMLElement] => ['tile', tile]),
    ['guide', root.querySelector('.getting-started.docked')], ['main', tiles.length ? null : root.querySelector('#main-content')], ['status', root.querySelector('.app-statusbar')]];
  const parts = orderPanes(found.flatMap(([kind, element]) => {
    if (!element || !visible(element) || !landing(kind, element)) return [];
    const rect = element.getBoundingClientRect(); const holds = element.contains(from);
    return [{ kind, element, top: rect.top, left: rect.left, holds, inBody: holds && kind === 'tile' && from !== element && !from.closest('.tr-tile-top') }];
  }));
  const next = parts[paneMove(parts, step)]; const target = next && landing(next.kind, next.element);
  if (!target) return false;
  target.focus(); target.scrollIntoView?.({ block: 'nearest' });
  return true;
}
