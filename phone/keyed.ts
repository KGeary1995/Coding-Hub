/**
 * Lists the phone redraws as the computer reports (the channel list, Needs you, the side list, the computer picker),
 * updated in place, one keyed item at a time (audit A2/A8). Before, each update (one per input or output that changed a
 * channel's state) rebuilt the whole list: focus on a card fell to the page, and the cards were laid out again for nothing.
 */

/**
 * One item: its key (a channel's session id) and its element, built off the page. What it looks like is its markup
 * (handlers are properties, not markup, and an item's handlers act on its own key), compared with what is drawn.
 */
export interface KeyedItem { key: string; element: HTMLElement }

/** What a redraw changes, given the keys and looks drawn now: items to draw afresh, and whether anything changes at all. */
export function keyedPlan(drawn: readonly { key: string; sig: string }[], next: readonly { key: string; sig: string }[]) {
  const before = new Map(drawn.map((item) => [item.key, item.sig]));
  const rebuild = new Set(next.filter((item) => before.get(item.key) !== item.sig).map((item) => item.key));
  const same = !rebuild.size && drawn.length === next.length && drawn.every((item, index) => item.key === next[index].key);
  return { rebuild, same };
}

/**
 * Draws `items` in `container`: an item that looks as it did keeps its element (and its focus), a changed one is drawn
 * again in its place, and the order follows `items`. When the item holding the focus is drawn again or moved, the
 * focus goes to the same place in its new element (an element's id, else its first control), not to the page.
 */
export function drawKeyed(container: HTMLElement, items: readonly KeyedItem[]) {
  const children = [...container.children] as HTMLElement[];
  const drawn = children.filter((child) => child.dataset.key !== undefined).map((child) => ({ key: child.dataset.key!, sig: child.dataset.sig ?? '' }));
  const next = items.map((item) => ({ key: item.key, sig: item.element.outerHTML }));
  const { rebuild, same } = keyedPlan(drawn, next);
  if (same && drawn.length === children.length) return;
  const active = document.activeElement instanceof HTMLElement && container.contains(document.activeElement) ? document.activeElement : null;
  const holder = active?.closest<HTMLElement>('[data-key]'); const focusKey = holder?.dataset.key; const focusId = active?.id;
  const old = new Map(children.map((child) => [child.dataset.key, child]));
  const elements = items.map((item, index) => {
    const kept = old.get(item.key);
    if (kept && !rebuild.has(item.key)) return kept;
    const element = item.element; element.dataset.key = item.key; element.dataset.sig = next[index].sig; return element;
  });
  const keep = new Set(elements);
  for (const child of children) if (!keep.has(child)) child.remove();
  elements.forEach((element, index) => { if (container.children[index] !== element) container.insertBefore(element, container.children[index] ?? null); });
  if (focusKey !== undefined && !(document.activeElement instanceof HTMLElement && container.contains(document.activeElement))) {
    const target = elements.find((element) => element.dataset.key === focusKey);
    const place = target && ((focusId && target.querySelector<HTMLElement>(`#${CSS.escape(focusId)}`)) || (target.matches('button, a, input, select, textarea') ? target : target.querySelector<HTMLElement>('button, a, input, select, textarea')));
    place?.focus({ preventScroll: true });
  }
}
