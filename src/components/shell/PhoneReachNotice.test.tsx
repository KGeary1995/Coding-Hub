import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { unreachableWords } from '../../../shared/phone-reach';
import { dismissPhoneReach, phoneReachSaid, usePhoneReach } from '../../state/phone-reach';
import { PhoneReachNotice } from './PhoneReachNotice';

afterEach(() => phoneReachSaid(null));
/** What the notice would show: the static renderer reads a store's first state. */
const shown = () => { const { problem, dismissed } = usePhoneReach.getState(); return problem && problem.kind !== dismissed ? problem.kind : null; };
describe('the notice that phones cannot reach this computer', () => {
  it('is not there while they can, stays closed for the same reason, and comes back for another or the next time', () => {
    expect(renderToStaticMarkup(<PhoneReachNotice />)).toBe('');
    phoneReachSaid({ kind: 'network', phones: true }); expect(shown()).toBe('network'); dismissPhoneReach(); expect(shown()).toBeNull(); phoneReachSaid({ kind: 'network', phones: true }); expect(shown()).toBeNull();
    phoneReachSaid({ kind: 'off', phones: true }); expect(shown()).toBe('off');
    // Another reason in between: the first one is told again (Codex's review).
    phoneReachSaid({ kind: 'network', phones: true }); expect(shown()).toBe('network'); phoneReachSaid({ kind: 'off', phones: true }); dismissPhoneReach(); phoneReachSaid(null); phoneReachSaid({ kind: 'off', phones: true }); expect(shown()).toBe('off');
  });
  it('says what is wrong and what to do, for a phone or for computers only', () => {
    expect(unreachableWords({ kind: 'network', phones: true })).toMatchObject({ title: 'Your phone can’t reach this computer', text: expect.stringContaining('signed in to a different network') });
    expect(unreachableWords({ kind: 'off', phones: false })).toMatchObject({ title: 'Your other computers can’t reach this computer', text: expect.stringContaining('Open Tailscale') });
  });
});
