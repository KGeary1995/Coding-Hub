import { describe, expect, it } from 'vitest';
import { relaunchArgs } from './relaunch-args';

describe('the arguments Trace starts again with', () => {
  it('starts hidden only when asked to, whatever this start had', () => {
    const started = ['/Applications/Trace.app/Contents/MacOS/Trace', '--hidden', '--some-switch'];
    expect(relaunchArgs(started, false)).toEqual(['--some-switch']);
    expect(relaunchArgs(started, true)).toEqual(['--some-switch', '--hidden']);
    expect(relaunchArgs(['C:\Trace\Trace.exe'], true)).toEqual(['--hidden']);
    expect(relaunchArgs(['C:\Trace\Trace.exe', '--hidden', '--hidden'], true)).toEqual(['--hidden']);
  });
});
