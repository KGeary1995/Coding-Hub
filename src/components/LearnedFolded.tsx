import { useEffect, useRef, useState, type ReactNode } from 'react';
import { learnedParts, lessonLines, lessonsWords, type LearnedLook } from '../../shared/bot-learning';
import { focusLost } from './focus-return';

/** An entry's own key. A phone and a linked computer are sent no ids: when it was learned and what it says tell it apart. */
const keyOf = (item: LearnedLook) => item.id ?? `${item.kind}|${item.at}|${item.routine}|${item.text ?? ''}`;
/** An opened part shows this many entries, and as many more each time it is asked. */
const STEP = 10;
export interface LearnedFoldedProps<T extends LearnedLook> {
  items: readonly T[]; /** Where an entry is from, in the screen's own words for a time. */ from: (item: T) => string;
  /** Takes an entry back; none where the list is only read. */ onUndo?: (item: T) => void; busy?: boolean;
  /** The line with the count is said by the part this is in. */ bare?: boolean; /** Said in the line's place when no lesson is in effect. */ none?: ReactNode; /** The screen's own list and row. */ list?: string; row?: string;
}
/**
 * What a bot learned and keeps (docs/bots.md, section 12.2), on the Bots page, in a bot's settings, on the phone and for
 * a linked computer: how many lessons, the newest three, then a closed part for each routine; skills; and undone ones in a
 * closed part of their own. What waits for the person is not drawn here: it stays whole, above.
 */
export function LearnedFolded<T extends LearnedLook>({ items, from, onUndo, busy = false, bare, none, list = 'bot-list', row = 'bot-item' }: LearnedFoldedProps<T>) {
  const parts = learnedParts(items); const root = useRef<HTMLDivElement>(null);
  // Kept here and not by the elements: an entry that a newer one pushes into its routine's part is drawn anew there.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()); const turn = (key: string, on: boolean) => setOpen((was) => { if (was.has(key) === on) return was; const next = new Set(was); if (on) next.add(key); else next.delete(key); return next; });
  // How far each opened part is shown, by when its last shown entry was learned: newer ones that come push none of them out again.
  const [until, setUntil] = useState<Readonly<Record<string, string>>>({}); const reach = (key: string, own: readonly T[], count: number) => setUntil((was) => ({ ...was, [key]: own[Math.min(count, own.length) - 1].at }));
  /** The first of the entries just asked for with Show more: it takes the focus. */
  const fresh = useRef<string | null>(null);
  useEffect(() => { const key = fresh.current; fresh.current = null; if (key) [...root.current?.querySelectorAll<HTMLElement>('[data-learned]') ?? []].find((item) => item.dataset.learned === key)?.querySelector<HTMLElement>('summary')?.focus(); }, [until]);
  /** The entry being undone, and who takes the focus once it is gone: the rows after it in its own list, then the ones before, then the newest from the last up. */
  const undoing = useRef<{ key: string; next: string[] } | null>(null);
  const undo = (item: T, own: readonly T[]) => { if (busy || !onUndo) return; const at = own.indexOf(item); undoing.current = { key: keyOf(item), next: [...own.slice(at + 1), ...own.slice(0, at).reverse(), ...[...parts.newest].reverse()].map(keyOf) }; onUndo(item); };
  useEffect(() => {
    const was = undoing.current; const place = root.current; if (!was || !place || items.some((item) => item.status === 'saved' && keyOf(item) === was.key)) return; undoing.current = null;
    if (!focusLost(place.ownerDocument.activeElement, place.ownerDocument.body)) return;
    const rows = new Map([...place.querySelectorAll<HTMLElement>('[data-learned]')].filter((item) => !item.parentElement!.closest('details:not([open])')).map((item) => [item.dataset.learned, item.querySelector<HTMLElement>('summary')]));
    (was.next.map((key) => rows.get(key)).find(Boolean) ?? place.querySelector<HTMLElement>('.learned-line') ?? place).focus();
  }, [items]);

  const rows = (own: readonly T[], order: readonly T[] = own) => <ul className={list}>{own.map((item) => { const key = keyOf(item); const skill = item.kind === 'skill'; const lines = skill ? [] : lessonLines(item.text); const name = item.skill?.name ?? item.routine;
    return <li key={key} className={row} data-learned={key}><details className="learned-row" open={open.has(key)} onToggle={(event) => turn(key, event.currentTarget.open)}><summary><span>{skill ? `Skill: ${name}` : lines[0] ?? item.routine}</span>
      {lines.length > 1 && !open.has(key) && <small className="learned-more"><span aria-hidden="true">+{lines.length - 1}</span><span className="tr-sr-only">and {lines.length - 1} more {lines.length === 2 ? 'lesson' : 'lessons'}</span></small>}</summary>
      <div className="learned-body">{lines.length > 1 && <ul>{lines.slice(1).map((line, index) => <li key={index}>{line}</li>)}</ul>}{skill && item.text && <p className="learned-text">{item.text}</p>}<p className="learned-from">{from(item)}</p>
        {onUndo && item.status === 'saved' && <div className="bot-item-acts"><button type="button" className="quiet-button small" aria-label={skill ? `Undo the skill ${name}` : `Undo the lesson from ${item.routine}`} aria-disabled={busy || undefined} onClick={() => undo(item, order)}>Undo</button></div>}</div></details></li>; })}</ul>;
  const part = (key: string, name: string, count: number, own: readonly T[]) => {
    const last = until[key]; const shown = Math.max(Math.min(STEP, own.length), last === undefined ? 0 : own.filter((item) => item.at >= last).length); const left = own.length - shown;
    return <details key={key} className="learned-part" open={open.has(key)} onToggle={(event) => { const on = event.currentTarget.open; turn(key, on); if (on && last === undefined) reach(key, own, STEP); }}><summary><span>{name} ({count})</span></summary>{rows(own.slice(0, shown), own)}
      {left > 0 && <button type="button" className="quiet-button small" onClick={() => { fresh.current = keyOf(own[shown]); reach(key, own, shown + STEP); }}>{left > STEP ? `Show ${STEP} more (${left} left)` : `Show ${left} more`}</button>}</details>;
  };
  const words = lessonsWords(parts); const line = words || none;
  return <div className="learned-parts" ref={root} tabIndex={-1} role="group" aria-label="What it learned">
    {!bare && line && <p className="learned-line" tabIndex={-1}>{line}</p>}
    {/* After the third of the newest comes the newest of the rest, which takes its place. */}
    {parts.newest.length > 0 && rows(parts.newest, [...parts.newest, ...parts.groups.flatMap((group) => group.items).sort((a, b) => b.at.localeCompare(a.at))])}
    {parts.groups.map((group) => part(`routine:${group.key}`, group.name, group.lessons, group.items))}
    {parts.skills.length > 0 && rows(parts.skills)}
    {parts.undone.length > 0 && part('undone', 'Undone', parts.undone.reduce((sum, item) => sum + (item.kind === 'lesson' ? lessonLines(item.text).length : 1), 0), parts.undone)}
  </div>;
}
