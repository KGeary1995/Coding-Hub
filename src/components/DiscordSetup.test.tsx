import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PairingCode, stepProps } from './DiscordSetup';
import { codesIn } from '../../shared/bot-discord';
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

describe('Discord pairing code', () => {
  const html = (heard: boolean) => renderToStaticMarkup(<PairingCode pairing={{ code: '953032', expiresAt: '2026-12-09T09:10:00Z', triesLeft: 5, heard }} server="Kim’s server" now={Date.parse('2026-12-09T09:00:00Z')} busy={false} onCancel={() => {}} />);
  it('is taken as the card shows it', () => {
    const shown = /<p class="phone-code"[^>]*>([^<]+)<\/p>/.exec(html(false))![1]; expect(shown).toBe('953 032'); expect(codesIn(shown)).toEqual(['953032']);
  });
  it('says when Trace read a message that held no code, and how a private channel can be read', () => {
    expect(html(false)).not.toMatch(/no code in it/); expect(html(true)).toMatch(/role="status"[^>]*>Trace read a message in Kim’s server, but it had no code in it/);
    expect(html(false)).toMatch(/private channel, add the Trace bot to the channel first/);
  });
});
