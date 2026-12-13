import { describe, expect, it } from 'vitest';
import { stepProps } from './DiscordSetup';
import { VIEW_KEYS } from '../runtime/view-shortcuts';

describe('Discord setup steps', () => {
  it('marks the step to do now for a screen reader too, once, and keeps the others quiet', () => {
    expect(stepProps('current')).toEqual({ className: 'current', 'aria-current': 'step' });
    // Steps 2 to 4 go with step 1 until the token is saved: only one current step is said.
    expect(stepProps('current', false)).toEqual({ className: 'current' });
    expect(stepProps('done')).toEqual({ className: 'done' }); expect(stepProps('later')).toEqual({ className: 'later' });
  });
  it('reaches the Bots page with G then B', () => { expect(VIEW_KEYS.b).toBe('bots'); expect(new Set(Object.values(VIEW_KEYS)).size).toBe(Object.keys(VIEW_KEYS).length); });
});
