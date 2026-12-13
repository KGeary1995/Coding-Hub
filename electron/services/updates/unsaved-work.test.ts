import { describe, expect, it } from 'vitest';
import { asksBeforeQuit, unsavedNote } from './unsaved-work';

const quit = (more: Partial<{ updateRestart: boolean; scriptUpdate: boolean; remoteRestart: boolean }> = {}) => ({ updateRestart: false, scriptUpdate: false, remoteRestart: false, ...more });
describe('unsaved work at a quit', () => {
  it('asks before a quit the person started, with unsaved work only', () => {
    expect(asksBeforeQuit('Shared rules', quit())).toBe(true); expect(asksBeforeQuit(null, quit())).toBe(false);
  });
  it('never holds an unattended quit: an update’s restart, the Mac install script, a restart another computer asked for', () => {
    for (const kind of [{ updateRestart: true }, { scriptUpdate: true }, { remoteRestart: true }]) expect(asksBeforeQuit('Shared rules', quit(kind))).toBe(false);
  });
  it('is said by Restart and install and by another computer’s update or restart notice', () => {
    expect(unsavedNote('Shared rules')).toBe(' Shared rules has changes that are not saved; they are dropped.');
    expect(unsavedNote('Shared rules', ' there')).toBe(' Shared rules there has changes that are not saved; they are dropped.');
    expect(unsavedNote(null, ' there')).toBe('');
  });
});
