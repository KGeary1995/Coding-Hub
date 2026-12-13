import { useEffect, useRef, useState } from 'react';

/** What a control is called: its aria-label, or its words. */
const nameOf = (element: Element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim();
type Focusable = Element & { focus: () => void; disabled?: boolean };
/** The parts of the page around `element`, nearest first (the body itself left out). */
export function placesOf(element: Element | null): Element[] { const list: Element[] = []; for (let at = element; at && at.tagName !== 'BODY'; at = at.parentElement) list.push(at); return list; }
/**
 * Focus back to the control that asked: itself while it is still on the page, else the control drawn in its place (the
 * same tag and name, its callers swap the question for a new button) in the nearest of `places` still on the page.
 * Returns what took focus, or null (nothing asked, or nothing like it left).
 */
export function focusBack(opener: Element | null, places: Element[]): Element | null {
  if (!opener || opener.tagName === 'BODY') return null;
  if (opener.isConnected) { (opener as Focusable).focus(); return opener; }
  const name = nameOf(opener); const place = places.find((item) => item.isConnected); if (!place || !name) return null;
  const match = [...place.querySelectorAll(opener.tagName)].find((item) => nameOf(item) === name && !(item as Focusable).disabled) as Focusable | undefined;
  match?.focus(); return match ?? null;
}
/** Whether focus was lost (on the body, or on nothing): only then is it given back, so a caller that moved it keeps its choice. */
export const focusLost = (active: Element | null, body: Element | null) => !active || active === body || !active.isConnected;

/**
 * A question in place, before an action that cannot be undone (closing a running channel, removing a task): the action
 * and Keep, where the button was. Keep has focus, so Enter, Escape or a second stray click leaves things as they are.
 * Keep comes last; the action is the solid red button, the only place that form is used, unless the caller names its own.
 * Keep and Escape give focus back to the control that asked (focusBack): every caller swaps the question back for its
 * button, a new element, so focus would otherwise fall to the page's start (the 1.72 audit).
 */
export function ConfirmStep({ question, action, onConfirm, onCancel, className = 'button small', actionClassName = `${className} danger solid`, busy = false }: { question: string; action: string; onConfirm: () => void; onCancel: () => void; className?: string; actionClassName?: string; busy?: boolean }) {
  // The control that had focus as the question was drawn: the button that asked, clicked or pressed.
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement);
  const ref = useRef<HTMLSpanElement>(null); const places = useRef<Element[]>([]); const back = useRef(false);
  useEffect(() => {
    places.current = [...placesOf(ref.current?.parentElement ?? null), ...placesOf(opener?.parentElement ?? null)];
    // After the caller has drawn its button again in the question's place.
    return () => { if (!back.current) return; const list = places.current; setTimeout(() => { if (focusLost(document.activeElement, document.body)) focusBack(opener, list); }, 0); };
  }, []);
  const cancel = () => { back.current = true; onCancel(); };
  return <span ref={ref} className="confirm-step" role="group" aria-label={question} onKeyDown={(event) => { if (event.key === 'Escape') { /* In a <dialog>, Escape's default closes it: only the question goes (before 1.31.2 the whole panel did). */ event.preventDefault(); event.stopPropagation(); cancel(); } }}>
    <span className="confirm-step-question">{question}</span>
    <button type="button" className={actionClassName} disabled={busy} onClick={onConfirm}>{action}</button>
    <button type="button" className={className} autoFocus onClick={cancel}>Keep</button>
  </span>;
}

/** A channel whose CLI runs is stopped by Close, so Close asks first; one that is not running closes at once. */
export const closeAsks = (status: string) => status === 'running';
