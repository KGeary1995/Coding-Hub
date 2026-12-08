import { describe, expect, it } from 'vitest';
import { ADVANCED_VIEWS, shownViews } from './simple-mode';
import { INSIGHT_VIEWS } from '../components/shell/Topbar';
import { isSettingsView, settingsPlace } from './settings-section';

describe('simple mode', () => {
  it('leaves the advanced views out of the menus until advanced tools are shown', () => {
    expect(shownViews(INSIGHT_VIEWS, false).map((item) => item.label)).toEqual(['Usage', 'Session history', 'Files', 'Search']);
    expect(shownViews(INSIGHT_VIEWS, true)).toHaveLength(INSIGHT_VIEWS.length);
    expect(ADVANCED_VIEWS).not.toContain('settings');
  });
  it('keeps Agent setup\'s views as names that open their place in Settings', () => {
    const stored = { section: 'alerts' as const, page: null };
    for (const view of ['settings', 'accounts', 'agents', 'memory', 'rules', 'connectors', 'skills'] as const) expect(isSettingsView(view)).toBe(true);
    expect(isSettingsView('usage')).toBe(false);
    expect(settingsPlace('settings', stored)).toEqual(stored);
    expect(settingsPlace('accounts', stored)).toEqual({ section: 'accounts', page: null });
    expect(settingsPlace('agents', stored)).toEqual({ section: 'agents', page: null });
    expect(settingsPlace('memory', stored)).toEqual({ section: 'memory', page: 'notes' });
    expect(settingsPlace('rules', stored)).toEqual({ section: 'memory', page: null });
    expect(settingsPlace('connectors', stored)).toEqual({ section: 'tools', page: null });
    expect(settingsPlace('skills', stored)).toEqual({ section: 'tools', page: null });
  });
});
