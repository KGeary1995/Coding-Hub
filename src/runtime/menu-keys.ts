/** The items of an open menu that can be chosen, in the order the arrow keys move through them. */
export const MENU_ITEMS = ':is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]):not(:disabled)';

/**
 * Where a key moves the focus in a menu of `count` items with item `index` focused (-1: none): the next or previous
 * one, wrapping, or the first or last. null for any other key.
 */
export function menuMove(key: string, index: number, count: number): number | null {
  if (!count) return null;
  if (key === 'ArrowDown') return (index + 1 + count) % count;
  if (key === 'ArrowUp') return index < 0 ? count - 1 : (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * A menu drawn outside React (or a React menu's open state) as MenuButton's: focus moves to its first item, the arrow
 * keys, Home and End move through the items, Escape closes it and puts focus back on `opener`, Tab closes it, and a
 * press outside the menu and its opener closes it. `close` hides the menu. Returns what removes these listeners.
 */
export function wireMenu(menu: HTMLElement, opener: HTMLElement, close: () => void): () => void {
  const items = () => [...menu.querySelectorAll<HTMLElement>(MENU_ITEMS)];
  items()[0]?.focus();
  const keydown = (event: KeyboardEvent) => {
    const all = items(); const next = menuMove(event.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (next !== null) { event.preventDefault(); all[next]?.focus(); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); opener.focus(); }
    else if (event.key === 'Tab') close();
  };
  const outside = (event: PointerEvent) => { const target = event.target as Node; if (!menu.contains(target) && !opener.contains(target)) close(); };
  menu.addEventListener('keydown', keydown); document.addEventListener('pointerdown', outside, true);
  return () => { menu.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', outside, true); };
}
