import { describe, expect, it } from 'vitest';
import { showsWelcome } from './welcome';

describe('an idle channel’s start panel', () => {
  const idle = { status: 'idle', runId: null };
  it('holds the Start of a channel that has not started', () => { expect(showsWelcome(idle, false, false)).toBe(true); });
  it('gives way, and so the Start to the header, while the settings or the saved conversation are open', () => {
    expect(showsWelcome(idle, true, false)).toBe(false);
    expect(showsWelcome(idle, false, true)).toBe(false);
  });
  it('is not shown for a channel that runs or ran', () => {
    expect(showsWelcome({ status: 'running', runId: 'r' }, false, false)).toBe(false);
    expect(showsWelcome({ status: 'idle', runId: 'r' }, false, false)).toBe(false);
  });
});
