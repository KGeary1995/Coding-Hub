import { describe, expect, it } from 'vitest';
import { ADVANCED_VIEWS, shownViews } from './simple-mode';
import { MORE_VIEWS, PAGES } from '../components/shell/views';
import { isSettingsView, settingsPlace } from './settings-section';

describe('simple mode', () => {
  it('leaves the advanced views out of the menus until advanced tools are shown', () => {
    expect(shownViews(MORE_VIEWS, false).map((item) => item.label)).toEqual([]);
    expect(shownViews(MORE_VIEWS, true).map((item) => item.label)).toEqual(['AI coaching', 'Verification profiles']);
    expect(ADVANCED_VIEWS).not.toContain('settings');
    // The everyday ones are in sight, not in a menu.
    expect(PAGES.map((item) => item.label)).toEqual(['Tasks', 'Changes', 'Files', 'Bots', 'Usage', 'Session history', 'System health']); expect(shownViews(PAGES, false)).toEqual(PAGES);
  });
  it('has the search in no menu: it is the command field’s', () => { expect(MORE_VIEWS.map((item) => item.view)).not.toContain('search'); expect(MORE_VIEWS.map((item) => item.view)).not.toContain('settings'); });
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
