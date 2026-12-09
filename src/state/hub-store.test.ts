import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../shared/hub';
import { preferenceChanges } from './hub-store';

describe('saving the Settings form', () => {
  // The form's draft starts from the window's copy, which can be a minute old: only what the person changed is sent.
  it('sends only the settings the form changed, and the ones it cleared as unset', () => {
    const before = { ...DEFAULT_PREFERENCES, prices: [], limitWarning: 70, dailyTokens: 1000 };
    const after = { ...before, terminalFontSize: 15, limitWarning: undefined, dailyTokens: null };
    expect(preferenceChanges(before, after)).toEqual({ changes: { terminalFontSize: 15, dailyTokens: null }, unset: ['limitWarning'] });
    expect(preferenceChanges(before, { ...before })).toEqual({ changes: {}, unset: [] });
  });
});

describe('the preferences Trace started with', () => {
  it('are the first saved ones to arrive, kept while later ones change', async () => {
    const { useHubStore } = await import('./hub-store');
    useHubStore.getState().setPreferences({ ...DEFAULT_PREFERENCES, terminalWebGL: false });
    useHubStore.getState().setPreferences({ ...DEFAULT_PREFERENCES, terminalWebGL: true });
    expect(useHubStore.getState().startedWith?.terminalWebGL).toBe(false); expect(useHubStore.getState().preferences.terminalWebGL).toBe(true);
  });
});
