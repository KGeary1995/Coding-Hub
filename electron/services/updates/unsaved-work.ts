/**
 * Unsaved work in the window (Shared rules' draft, rules-draft.ts) at a quit or a restart: whether to ask first, and what
 * an update or restart says about it. A quit nobody is there to answer never waits on a question: an update's restart
 * (its own question, or another computer's request, says the work goes), the Mac install script's, or a restart another
 * computer asked for.
 */
export interface QuitKind { updateRestart: boolean; scriptUpdate: boolean; remoteRestart: boolean }
export const unattended = (quit: QuitKind) => quit.updateRestart || quit.scriptUpdate || quit.remoteRestart;
/** Whether a quit asks before unsaved work goes. */
export const asksBeforeQuit = (unsaved: string | null, quit: QuitKind) => Boolean(unsaved) && !unattended(quit);
/** The words an update or restart adds for unsaved work (`there`: said to another computer), or nothing without any. */
export const unsavedNote = (unsaved: string | null, there = '') => unsaved ? ` ${unsaved}${there} has changes that are not saved; they are dropped.` : '';
