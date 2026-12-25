import { useEffect, useRef, useState } from 'react';
import type { ChannelState } from '../../shared/channel-state';
import type { Session } from '../../shared/types';
import { focusBack, focusLost, placesOf } from './focus-return';

/**
 * A question in place, before an action that cannot be undone (closing a running channel, removing a task): the action
 * and Keep, where the button was. Keep has focus, so Enter, Escape or a second stray click leaves things as they are.
 * Keep comes last; the action is the solid red button, the only place that form is used, unless the caller names its own.
 * Keep and Escape give focus back to the control that asked (focusBack, focus-return.ts): every caller swaps the question back for its
 * button, a new element, so focus would otherwise fall to the page's start (the 1.72 audit).
 */
export function ConfirmStep({ question, action, onConfirm, onCancel, className = 'button small', actionClassName = `${className} danger solid`, busy = false, keep = 'Keep' }: { question: string; action: string; onConfirm: () => void; onCancel: () => void; className?: string; actionClassName?: string; busy?: boolean; /** The word for leaving things as they are, where Keep would not say it. */ keep?: string }) {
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
    <button type="button" className={className} autoFocus onClick={cancel}>{keep}</button>
  </span>;
}

/** A channel whose CLI runs is stopped by Close, so Close asks first; one that is not running closes at once. */
export const closeAsks = (status: string) => status === 'running';
/** Mark finished asks first only where it would cut something short: a turn under way, or a program in a terminal. */
export const finishAsks = (session: Pick<Session, 'status' | 'config'>, state: ChannelState) => session.status === 'running' && (session.config.engine === 'shell' || (session.config.engine === 'custom' && !session.config.chat) || state === 'working' || state === 'waiting');
