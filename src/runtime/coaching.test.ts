import { describe, expect, it } from 'vitest';
import { COACHING_REQUEST, isCoachingChannel } from './coaching';

describe('a channel Prepare coaching made (audit F13)', () => {
  it('is known by its prepared request, so its tile can say a report is waiting', () => {
    expect(isCoachingChannel({ preparedRequest: { label: COACHING_REQUEST } })).toBe(true);
    expect(isCoachingChannel({ preparedRequest: { label: 'Send first request' } })).toBe(false);
    expect(isCoachingChannel({})).toBe(false);
  });
});
