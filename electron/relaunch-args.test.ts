import { describe, expect, it } from 'vitest';
import { hiddenStartWindow, relaunchArgs } from './relaunch-args';

describe('a Trace that started hidden', () => {
  it('waits in the tray, or with no tray icon shows its window, minimized on the taskbar after an install on quit', () => {
    expect(hiddenStartWindow(true, false)).toBe('tray'); expect(hiddenStartWindow(true, true)).toBe('tray');
    expect(hiddenStartWindow(false, false)).toBe('show'); expect(hiddenStartWindow(false, true)).toBe('minimized');
  });
});
describe('the arguments Trace starts again with', () => {
  it('starts hidden only when asked to, whatever this start had', () => {
    const started = ['/Applications/Trace.app/Contents/MacOS/Trace', '--hidden', '--some-switch'];
    expect(relaunchArgs(started, false)).toEqual(['--some-switch']);
    expect(relaunchArgs(started, true)).toEqual(['--some-switch', '--hidden']);
    expect(relaunchArgs(['C:\Trace\Trace.exe'], true)).toEqual(['--hidden']);
    expect(relaunchArgs(['C:\Trace\Trace.exe', '--hidden', '--hidden'], true)).toEqual(['--hidden']);
  });
});
