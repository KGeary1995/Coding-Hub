import { create } from 'zustand';

/**
 * The Shared rules being written, kept when the panel goes (another section, another view, advanced tools turned off) so
 * coming back finds them (2026-12-12), with the saved rules they were written over (`revision`, `base`): RulesPanel's
 * resumeDraft.
 */
export interface KeptRulesDraft { text: string | null; revision: string | null; base: string }
export const NO_DRAFT: KeptRulesDraft = { text: null, revision: null, base: '' };
export const useRulesDraft = create<KeptRulesDraft>(() => NO_DRAFT);
/** Reloading the window with a kept draft asks first (main.ts will-prevent-unload). */
export function warnBeforeUnload(event: BeforeUnloadEvent) { if (useRulesDraft.getState().text === null) return; event.preventDefault(); event.returnValue = ''; }
/**
 * While a draft is kept: a reload asks (beforeunload), and the host knows, so closing the window or quitting Trace asks
 * too (main.ts: the window's close and before-quit end the page without a beforeunload). Returns what undoes it.
 */
export function guardUnsavedRules() {
  window.addEventListener('beforeunload', warnBeforeUnload);
  const unsubscribe = useRulesDraft.subscribe((state, previous) => { if ((state.text === null) !== (previous.text === null)) void window.codingHub?.unsavedWork?.(state.text === null ? null : 'Shared rules'); });
  return () => { window.removeEventListener('beforeunload', warnBeforeUnload); unsubscribe(); };
}
