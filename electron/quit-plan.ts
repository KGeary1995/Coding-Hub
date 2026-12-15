/**
 * The decisions of closing the window and quitting (main.ts's close handler, before-quit and handle()), kept apart from
 * Electron so they can be tested.
 */
/**
 * Closing a window that does not hide in the tray. On Windows and Linux that ends Trace, so it goes through Trace's own
 * quit: the quit records the channels to start again before it stops them. Stopping them first left that list empty,
 * and nothing started again (1.32.0 to 1.74). On a Mac Trace stays in the Dock, and only the window's channels stop.
 */
export const closingQuits = (platform: NodeJS.Platform) => platform !== 'darwin';
/**
 * A quit asked for while one is under way is held until that one's clean-up has finished (`ready`): the clean-up quits
 * Trace itself. Let through, it ended Trace before memory summaries and storage were saved. Also whether a clean-up that
 * failed still has a quit to finish: not once it is ready, nor after the quit was called off (Keep Trace open).
 */
export const holdsQuit = (quitting: boolean, ready: boolean) => quitting && !ready;
/**
 * How a quit ends. `reopening`: Trace starts again (it was opened again while quitting, or a Restart asked for it), never
 * after an update's restart, which starts it itself; `hidden`: in the tray; `safe`: a downloaded update may install now.
 */
export function quitOutcome(quit: { reopened: boolean; restart: { hidden: boolean } | null; updateRestart: boolean; scriptUpdate: boolean; leftBehind: boolean }) {
  const reopening = (quit.reopened || quit.restart !== null) && !quit.updateRestart && !quit.scriptUpdate;
  return { reopening, hidden: quit.restart?.hidden === true && !quit.reopened, safe: !quit.leftBehind && !reopening && !quit.updateRestart && !quit.scriptUpdate };
}
/**
 * Stopping a worktree's setup is never held back by a backup or a Git delivery (handle()'s busy checks): it only ends a
 * job that is running. `action`: the request's, on the projectTools channel.
 */
export const neverHeldBack = (projectTools: boolean, payload: unknown) => projectTools && (payload as { action?: unknown } | null)?.action === 'worktree-setup-stop';
