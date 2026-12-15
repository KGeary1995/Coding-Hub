import { describe, expect, it } from 'vitest';
import { closingQuits, holdsQuit, neverHeldBack, quitOutcome } from './quit-plan';

describe('closing a window that does not hide in the tray', () => {
  it('quits Trace through its own quit on Windows and Linux, so the channels to start again are recorded; a Mac only stops the window\'s channels', () => {
    expect(closingQuits('win32')).toBe(true); expect(closingQuits('linux')).toBe(true); expect(closingQuits('darwin')).toBe(false);
  });
});
describe('a quit asked for while one is under way', () => {
  it('is held until the clean-up has finished, and only then let through', () => {
    expect(holdsQuit(true, false)).toBe(true); expect(holdsQuit(true, true)).toBe(false); expect(holdsQuit(false, false)).toBe(false);
  });
  it('is not under way once the quit was called off (Keep Trace open), so a failure there never quits Trace', () => {
    expect(holdsQuit(false, false)).toBe(false); expect(holdsQuit(false, true)).toBe(false);
  });
});
describe('how a quit ends', () => {
  const plain = { reopened: false, restart: null, updateRestart: false, scriptUpdate: false, leftBehind: false };
  it('installs a downloaded update on a plain quit, unless something was left running', () => {
    expect(quitOutcome(plain)).toEqual({ reopening: false, hidden: false, safe: true });
    expect(quitOutcome({ ...plain, leftBehind: true }).safe).toBe(false);
  });
  it('starts Trace again once after a Restart, with its window, and does not install on that quit', () => {
    expect(quitOutcome({ ...plain, restart: { hidden: false } })).toEqual({ reopening: true, hidden: false, safe: false });
  });
  it('starts again in the tray for a linked computer\'s Restart with no window showing, unless Trace was opened again meanwhile', () => {
    expect(quitOutcome({ ...plain, restart: { hidden: true } })).toEqual({ reopening: true, hidden: true, safe: false });
    expect(quitOutcome({ ...plain, restart: { hidden: true }, reopened: true })).toEqual({ reopening: true, hidden: false, safe: false });
  });
  it('a Restart called off (nothing asks for it any more) leaves a later quit plain', () => {
    expect(quitOutcome({ ...plain, restart: null }).reopening).toBe(false);
  });
  it('never starts Trace again itself after an update\'s restart, which does that', () => {
    expect(quitOutcome({ ...plain, reopened: true, updateRestart: true })).toEqual({ reopening: false, hidden: false, safe: false });
    expect(quitOutcome({ ...plain, restart: { hidden: false }, scriptUpdate: true })).toEqual({ reopening: false, hidden: false, safe: false });
  });
});
describe('requests a backup or a Git delivery never holds back', () => {
  it('lets a worktree setup be stopped, and nothing else', () => {
    expect(neverHeldBack(true, { action: 'worktree-setup-stop' })).toBe(true);
    expect(neverHeldBack(true, { action: 'worktree-setup' })).toBe(false); expect(neverHeldBack(false, { action: 'worktree-setup-stop' })).toBe(false);
    expect(neverHeldBack(true, null)).toBe(false); expect(neverHeldBack(true, 'worktree-setup-stop')).toBe(false);
  });
});
