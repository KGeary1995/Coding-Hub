import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';
import { wireMenu } from '../../runtime/menu-keys';
import { ConfirmStep } from '../ConfirmStep';
import { MenuItems, type MenuItem } from './MenuButton';

/** A question an item asks in the menu's place before it does what cannot be taken back. */
export interface RowAsk { question: string; action: string; run: () => void }
interface Point { x: number; y: number }
const EDGE = 8;
/** Where a menu opened at a point stands: down and right of it, up from it where there is no room below, and always whole in the window. */
export function menuPlace(at: Point, size: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number } {
  const above = at.y - size.height; const fits = at.y + size.height + EDGE <= view.height;
  return { left: Math.max(EDGE, Math.min(at.x, view.width - size.width - EDGE)), top: fits ? at.y : above >= EDGE ? above : Math.max(EDGE, view.height - size.height - EDGE) };
}

/** The menu, or its question, over the page: the sidebar's list clips what is in it. */
export function Popup({ at, row, dots, label, items, asking, close, done, className = '' }: { at: Point; className?: string; row: RefObject<HTMLButtonElement>; dots: RefObject<HTMLButtonElement>; label: string; items: MenuItem[]; asking: RowAsk | null; close: () => void; done: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = box.current!; const rect = menu.getBoundingClientRect(); const scale = menu.offsetWidth ? rect.width / menu.offsetWidth : 1;
    // The pointer and the window are measured in screen pixels, a style in the page's own (Settings' display scale).
    const place = menuPlace(at, rect, { width: window.innerWidth, height: window.innerHeight }); menu.style.left = `${place.left / scale}px`; menu.style.top = `${place.top / scale}px`;
    const unwire = asking ? undefined : wireMenu(menu, row.current ?? menu, close);
    const outside = (event: PointerEvent) => { const target = event.target as Node; if (!menu.contains(target) && !dots.current?.contains(target)) close(); };
    document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', close);
    return () => { unwire?.(); document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', close); };
    // Placed again once a list that was still being read has come.
  }, [at, asking, items.length]);
  return createPortal(asking ? <div ref={box} className="tr-menu-list tr-row-menu asking"><ConfirmStep question={asking.question} action={asking.action} onConfirm={() => { close(); asking.run(); }} onCancel={close} /></div>
    : <div ref={box} className={`tr-menu-list tr-row-menu ${className}`.trim()} role="menu" aria-label={label}><MenuItems items={items} done={done} /></div>, document.body);
}

/**
 * What a line of the sidebar offers: a right click on it, Shift+F10 or the Menu key (a Mac has neither for the page, so
 * both are read here), and the ⋯ shown at its end while it is pointed at. `items` is asked for while the menu is open,
 * so it follows the channel; an item that must ask first calls `ask`. `line` goes on the element around the row and its
 * ⋯, `row` on the row's own button, and `popup` beside the line, never in it: React would bring a right click in the menu back to it.
 */
export function useRowMenu(name: string, items: (ask: (step: RowAsk) => void) => MenuItem[], dotsTab = false) {
  const row = useRef<HTMLButtonElement>(null); const dots = useRef<HTMLButtonElement>(null); const [at, setAt] = useState<Point>({ x: 0, y: 0 }); const [shown, setShown] = useState<'menu' | RowAsk | null>(null);
  const label = `Actions for ${name}`; const close = () => setShown(null); const open = (point: Point) => { setAt(point); setShown('menu'); };
  const under = (element: Element) => { const rect = element.getBoundingClientRect(); return { x: rect.left, y: rect.bottom }; };
  const popup: ReactNode = shown && <Popup at={at} row={row} dots={dots} label={label} items={shown === 'menu' ? items(setShown) : []} asking={shown === 'menu' ? null : shown} close={close} done={() => { row.current?.focus(); close(); }} />;
  return {
    popup, focus: () => row.current?.focus(),
    line: { onContextMenu: (event: MouseEvent) => { event.preventDefault(); open({ x: event.clientX, y: event.clientY }); } },
    row: { ref: row, 'aria-keyshortcuts': 'Shift+F10', onKeyDown: (event: KeyboardEvent) => { if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return; event.preventDefault(); open(under(event.currentTarget)); } },
    // Not a stop of its own on a channel's line: the keyboard has Shift+F10 there, and twelve channels would be twelve more stops.
    dots: <button ref={dots} type="button" className="icon-button tr-side-dots" tabIndex={dotsTab ? undefined : -1} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={shown !== null} onClick={(event) => { if (shown) close(); else open(under(event.currentTarget)); }}><Ellipsis size={14} aria-hidden="true" /></button>,
  };
}

/** A row's name, changed in its place: Enter or leaving the field keeps it, Escape or an empty name leaves it as it was. `onDone`: the new name, or null, and whether a key ended it. */
export function RowRename({ icon, name, onDone }: { icon: ReactNode; name: string; onDone: (next: string | null, byKey: boolean) => void }) {
  const [text, setText] = useState(name); const ended = useRef(false);
  const end = (keep: boolean, byKey: boolean) => { if (ended.current) return; ended.current = true; const next = text.trim(); onDone(keep && next && next !== name ? next : null, byKey); };
  return <div className="tr-side-row renaming">{icon}<input autoFocus aria-label={`New name for ${name}`} maxLength={100} value={text} onFocus={(event) => event.target.select()} onChange={(event) => setText(event.target.value)} onBlur={() => end(true, false)}
    onKeyDown={(event) => { if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return; event.preventDefault(); event.stopPropagation(); end(event.key === 'Enter', true); }} /></div>;
}
