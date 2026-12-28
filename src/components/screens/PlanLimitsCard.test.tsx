import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlanLimits } from '../../../shared/plan-limits';
import { PlanLimitsCard } from './PlanLimitsCard';

/** A server render reads a zustand store's initial state, so the card is given its readings through a stand-in. */
const store = vi.hoisted(() => ({ limits: [] as unknown[], loading: false }));
vi.mock('../../state/plan-limits-store', async (original) => ({ ...await original<typeof import('../../state/plan-limits-store')>(), usePlanLimits: () => store }));

const reading = (fields: Partial<PlanLimits>): PlanLimits => ({ engine: 'codex', account: 'Default', windows: [], plan: null, checkedAt: '2026-11-18T12:00:00.000Z', error: null, ...fields });
const shown = (limits: PlanLimits[]) => { store.limits = limits; return renderToStaticMarkup(<PlanLimitsCard />); };

describe('a reading without limits on Usage', () => {
  it('shows a failed check as a warning, with what to try next (not red: nothing the person did is wrong)', () => {
    const html = shown([reading({ error: 'Codex could not be started.', failed: true })]);
    expect(html).toMatch(/<p class="ui-banner warning"><svg[^>]*lucide-circle-alert[^>]*>.*<span>Codex could not be started\.<\/span><\/p>/);
    // And what to try next, which a failed check never said.
    expect(html).toContain('Check that Codex is installed and signed in, then press Check now.'); expect(html).toContain('Open Accounts');
  });
  it('shows a fact about the account as information, and so does an older reading that does not say which it is', () => {
    for (const item of [reading({ error: 'This Codex account has no usage limits to show.', failed: false }), reading({ error: 'This Codex account has no usage limits to show.' })]) {
      const html = shown([item]);
      expect(html).toMatch(/<p class="ui-banner info"><svg[^>]*lucide-info[^>]*>.*<span>This Codex account has no usage limits to show\.<\/span><\/p>/);
      expect(html).not.toContain('ui-banner danger'); expect(html).not.toContain('Open Accounts');
    }
  });
});

describe('a reading with limits on Usage', () => {
  it('shows each login once: the default sign-in signed in to a profile\u2019s account is that profile, not a second "Claude · Personal"', () => {
    const week = [{ label: 'Week', usedPercent: 58, resets: '2026-12-19T15:00:00.000Z' }] as PlanLimits['windows'];
    const html = shown([reading({ engine: 'claude', account: 'Default', signedInAs: 'Personal', windows: week }), reading({ engine: 'claude', account: 'Personal', windows: week }), reading({ engine: 'claude', account: 'Work', windows: [{ ...week[0], usedPercent: 16 }] })]);
    expect(html.split('Claude · Personal').length - 1).toBe(1); expect(html.split('Claude · Work').length - 1).toBe(1);
    // Without the profile's own reading, the default's stays, under the profile's name.
    expect(shown([reading({ engine: 'claude', account: 'Default', signedInAs: 'Personal', windows: week })]).split('Claude · Personal').length - 1).toBe(1);
  });
  it('draws each limit as a level meter of 20 segments, read out by the limit’s name and its percentage', () => {
    const html = shown([reading({ engine: 'claude', windows: [{ label: 'Session', usedPercent: 30, resets: null }, { label: 'Week', usedPercent: 92, resets: null }] })]);
    expect(html).toContain('<span class="ui-level ok" role="meter" aria-label="Session used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="30" aria-valuetext="30%">');
    expect(html).toContain('class="ui-level critical" role="meter" aria-label="Week used"');
    expect(html.match(/<i class="on"><\/i>/g)).toHaveLength(6 + 19);
  });
});

describe('an earlier reading kept while its check fails, on Usage', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('says when %s was last read and why it stands in, dimmed, and never as checked just now', (engine) => {
    const old = reading({ engine, windows: [{ label: 'Week', usedPercent: 40, resets: null }], kept: 'It did not answer.' });
    const html = shown([old]); expect(html).toContain('tr-plan-account kept'); expect(html).toMatch(/As of [^<]+, the last reading: It did not answer\./); expect(html).toContain('40%'); expect(html).not.toContain('· checked');
    expect(shown([old, reading({ engine: 'hermes', windows: old.windows })])).toContain('· checked');
  });
});
