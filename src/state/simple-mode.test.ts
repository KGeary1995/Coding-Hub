import { describe, expect, it } from 'vitest';
import { ADVANCED_VIEWS, shownViews } from './simple-mode';
import { ACTIVITY_VIEWS, PRIMARY_VIEWS } from '../components/shell/Topbar';
import { isSettingsView, settingsPlace } from './settings-section';

describe('simple mode', () => {
  it('leaves the advanced views out of the menus until advanced tools are shown', () => {
    expect(shownViews(ACTIVITY_VIEWS, false).map((item) => item.label)).toEqual(['Usage', 'Session history']);
    expect(shownViews(ACTIVITY_VIEWS, true).map((item) => item.label)).toEqual(['Usage', 'Session history', 'AI coaching', 'Verification profiles']);
    expect(ADVANCED_VIEWS).not.toContain('settings');
  });
  it("keeps the owner's top bar: Files a tab, Projects and Search in no tab or menu, none of the tabs advanced", () => {
    expect(PRIMARY_VIEWS.map((item) => item.label)).toEqual(['Workspace', 'Changes', 'Files', 'Tasks', 'Bots']);
    const listed = [...PRIMARY_VIEWS, ...ACTIVITY_VIEWS].map((item) => item.view);
    expect(listed).not.toContain('projects'); expect(listed).not.toContain('search');
    expect(PRIMARY_VIEWS.filter((item) => ADVANCED_VIEWS.includes(item.view))).toEqual([]);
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
