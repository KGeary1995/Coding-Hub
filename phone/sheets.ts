/**
 * The phone's sheets (Channel, Switch channel, Copy text, Conversation, App preview) as the modal dialogs they say they
 * are (WCAG 2.4.3, audit A1): while one is open the page behind it is inert, so neither Tab nor a screen reader's swipe
 * reaches the controls it covers; Tab and Shift+Tab wrap inside it; and Escape closes the top sheet wherever the focus
 * is. Before, Tab walked out onto the hidden keys behind a sheet, and Escape then no longer closed it.
 */

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]:not([tabindex="-1"])';

/** Where Tab (or Shift+Tab with `back`) from item `index` of `count` must go to stay in a dialog; null where the browser's own move already stays inside. */
export function wrapFocus(index: number, count: number, back: boolean): number | null {
  if (!count) return null;
  if (index < 0) return back ? count - 1 : 0;
  if (back && index === 0) return count - 1;
  if (!back && index === count - 1) return 0;
  return null;
}

type Open = { sheet: HTMLElement; close: () => void; dismiss: () => void };
/** The open sheets, the top one last. */
const stack: Open[] = [];
/** The page's other parts made inert while a sheet is open, and whether each was inert already. */
let made: { element: HTMLElement; was: boolean }[] = [];

/** Everything in the body but the top sheet is inert; with no sheet, as it was. */
function settle() {
  for (const { element, was } of made) element.inert = was;
  made = [];
  const top = stack.at(-1)?.sheet; if (!top) return;
  for (const element of [...document.body.children] as HTMLElement[]) if (element !== top && element.tagName !== 'SCRIPT') { made.push({ element, was: element.inert }); element.inert = true; }
}

const visible = (element: HTMLElement) => element.getClientRects().length > 0 && !element.closest('[hidden], [inert]');
if (typeof document !== 'undefined') document.addEventListener('keydown', (event) => {
  const top = stack.at(-1); if (!top) return;
  if (event.key === 'Escape') { if (event.defaultPrevented) return; event.preventDefault(); top.dismiss(); return; }
  if (event.key !== 'Tab') return;
  const items = [...top.sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  const next = wrapFocus(items.indexOf(document.activeElement as HTMLElement), items.length, event.shiftKey);
  if (next !== null) { event.preventDefault(); items[next]?.focus(); }
});

/**
 * Opens a sheet: focus moves into it (its title, so a screen reader starts there), and closing puts focus back on what
 * opened it. `onClose` runs once, however it is closed. `dismiss`: what Escape does instead of closing at once (the
 * Channel sheet asks before dropping unsaved changes, as its Close does). Returns the sheet's close.
 */
export function openSheet(sheet: HTMLElement, onClose?: () => void, dismiss?: () => void): () => void {
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    const at = stack.findIndex((item) => item.sheet === sheet); if (at >= 0) stack.splice(at, 1);
    sheet.remove(); settle(); onClose?.();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  document.body.append(sheet); stack.push({ sheet, close, dismiss: dismiss ?? close }); settle();
  const title = sheet.querySelector<HTMLElement>('strong') ?? sheet.querySelector<HTMLElement>(FOCUSABLE);
  if (title) { if (!title.matches(FOCUSABLE)) title.tabIndex = -1; title.focus({ preventScroll: true }); }
  return close;
}

/** Closes every open sheet (the phone leaving the view they belong to). */
export function closeSheets() { for (const item of [...stack].reverse()) item.close(); }
