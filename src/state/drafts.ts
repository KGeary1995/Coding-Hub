import { useCallback, useReducer } from 'react';

/**
 * What the person was writing in a form that is drawn anew whenever its page or tile is (a new task, a handoff, the
 * answers to an agent's question), by form; as chatDrafts keeps a chat's unsent message. In memory only. A draft back at
 * its empty value is dropped, and only the newest MAX_DRAFTS are kept (one per question an agent asked, say).
 */
const drafts = new Map<string, unknown>();
const MAX_DRAFTS = 200;
const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

/** The draft kept under `key`, or `empty`. */
export function draftOf<T>(key: string, empty: T): T { return drafts.has(key) ? drafts.get(key) as T : empty; }
/** Keeps a draft, or drops it once it is back to `empty`. */
export function keepDraft<T>(key: string, value: T, empty: T) {
  drafts.delete(key); if (same(value, empty)) return;
  drafts.set(key, value); if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

/**
 * useState for a draft: the value outlives the component, under `key`; a component given another key shows that key's
 * draft. `empty` is compared by value, so it need not be the same object on each render.
 */
export function useDraft<T>(key: string, empty: T): [T, (next: T | ((current: T) => T)) => void] {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const set = useCallback((next: T | ((current: T) => T)) => { keepDraft(key, typeof next === 'function' ? (next as (current: T) => T)(draftOf(key, empty)) : next, empty); redraw(); }, [key]);
  return [draftOf(key, empty), set];
}
