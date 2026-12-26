import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { MENU_ITEMS, menuMove } from '../../runtime/menu-keys';

/** One way of an item that comes in two (an agent's CLI or chat, a Round Table's discussion or hierarchy): `label` is the button's word, `name` its full name. */
export interface MenuChoice { label: string; name: string; onSelect: () => void; /** What the choice is, in a tooltip (the technical term one step away); else its name. */ title?: string; /** One of a set: whether it is the one in use. */ checked?: boolean }
/**
 * `icon` is drawn before the label: a view's icon (the one its page heading shows) or an engine's avatar. With
 * `choices`, the row itself is no command: each choice is its own menu item, a small button on the row.
 */
export interface MenuItem { label: string; detail?: string; icon?: ReactNode; onSelect: () => void; disabled?: boolean; current?: boolean; choices?: MenuChoice[]; /** A setting rather than a place: a switch (checkbox) or one of a set (radio), with `checked`. */ role?: 'menuitemcheckbox' | 'menuitemradio'; checked?: boolean }

/** A menu's rows, for the menu a button opens and the one a sidebar line does (RowMenu.tsx). `done` runs before what was chosen. */
export function MenuItems({ items, done }: { items: MenuItem[]; done: () => void }) {
  const id = useId();
  return <>
    {/* Keyed by place too: two projects whose folders have the same name are two rows with one label. */}
    {items.map((item, index) => item.choices ? <div key={`${index}:${item.label}`} className="tr-menu-row" role="group" aria-label={item.label}>
      {item.icon}<span className="tr-menu-row-label">{item.label}{item.detail && <small>{item.detail}</small>}</span>
      <span className="tr-menu-choices">{item.choices.map((choice) => <button key={choice.name} role={choice.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={choice.checked} className={choice.checked ? 'current' : undefined} aria-label={choice.name} title={choice.title ?? choice.name} disabled={item.disabled} onClick={() => { done(); choice.onSelect(); }}>{choice.label}</button>)}</span>
    </div> : <button key={`${index}:${item.label}`} role={item.role ?? 'menuitem'} aria-describedby={item.detail ? `${id}-${index}` : undefined} className={item.current || item.checked ? 'current' : ''} aria-current={item.current ? 'page' : undefined} aria-checked={item.role ? Boolean(item.checked) : undefined} disabled={item.disabled} onClick={() => { done(); item.onSelect(); }}>
      {/* With a detail, the label is the item's name and the detail its description, so it is found and read by its name:
          the detail is left out of the name (aria-hidden; still read as the description), and the name comes from the
          words shown rather than an aria-label, so it is those words (WCAG 2.5.3; audit 1.72 A4). */}
      {item.icon}<span>{item.label}</span>{item.detail && <small id={`${id}-${index}`} aria-hidden="true">{item.detail}</small>}
    </button>)}
  </>;
}

/**
 * A button that opens a keyboard-navigable menu (arrows, Home/End, Escape). Selecting an item closes it. Without a
 * `buttonClassName` the button is a top-bar item, drawn like a tab; with one it is that shared button (`button primary`).
 */
export function MenuButton({ label, ariaLabel, items, className = '', buttonClassName = '', active = false, current = false, disabled = false, title, describedBy, bare = false }: { label: ReactNode; ariaLabel: string; items: MenuItem[]; className?: string; buttonClassName?: string; active?: boolean; /** The view shown now is one of its items: said to a screen reader as the current page, as a tab is. */ current?: boolean; disabled?: boolean; title?: string; /** The id of a line saying why the button is off. */ describedBy?: string; /** No caret of its own: the label is an icon that says it. */ bare?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const options = () => [...(root.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEMS) ?? [])];
  useEffect(() => {
    if (!open) return;
    options()[0]?.focus();
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', outside);
    return () => window.removeEventListener('mousedown', outside);
  }, [open]);
  function onKeyDown(event: React.KeyboardEvent) {
    if (!open) return;
    // The same moves as the phone's menus and RemoteChat's (runtime/menu-keys.ts).
    const all = options(); const next = menuMove(event.key, all.indexOf(document.activeElement as HTMLButtonElement), all.length);
    if (next !== null) { event.preventDefault(); all[next]?.focus(); }
    else if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') { event.preventDefault(); button.current?.focus(); } setOpen(false); }
  }
  return <div className={`tr-menu ${className}`} ref={root} onKeyDown={onKeyDown}>
    <button ref={button} className={`tr-menu-button ${buttonClassName} ${active ? 'active' : ''}`} aria-label={ariaLabel} aria-current={current ? 'page' : undefined} title={title} aria-describedby={describedBy} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}>{label}{!bare && <span aria-hidden="true" className="tr-caret">▾</span>}</button>
    {open && <div className="tr-menu-list" role="menu" id={id} aria-label={ariaLabel}>
      <MenuItems items={items} done={() => setOpen(false)} />
    </div>}
  </div>;
}
