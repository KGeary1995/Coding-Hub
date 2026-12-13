import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerLeaving, holdDraft, openSettings, useSettingsDraft, useSettingsSection } from './settings-section';
import { useWorkspaceStore } from './workspace-store';

afterEach(() => { holdDraft(null); useSettingsSection.setState({ section: 'agents', page: null }); useWorkspaceStore.setState({ activeView: 'workspace' }); });
const draft = (discard = vi.fn()) => ({ name: 'Shared rules', saveLabel: 'Save and apply', save: async () => {}, discard });

describe('unsaved work in Settings (Shared rules’ draft)', () => {
  it('asks before another place in Settings replaces it, and stays until answered', () => {
    openSettings('memory'); const discard = vi.fn(); holdDraft(draft(discard));
    openSettings('appearance');
    expect(useSettingsSection.getState()).toEqual({ section: 'memory', page: null });
    expect(useSettingsDraft.getState().leaving).toEqual({ section: 'appearance', page: null });
    answerLeaving(false);
    expect(useSettingsDraft.getState().leaving).toBeNull(); expect(useSettingsSection.getState().section).toBe('memory'); expect(discard).not.toHaveBeenCalled();
  });
  it('drops the draft and goes on Leave without saving', () => {
    openSettings('memory'); const discard = vi.fn(); holdDraft(draft(discard));
    openSettings('agents', 'agent:codex'); answerLeaving(true);
    expect(discard).toHaveBeenCalledOnce(); expect(useSettingsSection.getState()).toEqual({ section: 'agents', page: 'agent:codex' }); expect(useSettingsDraft.getState().draft).toBeNull();
  });
  it('does not ask for the place already shown, from outside Settings, or with nothing unsaved', () => {
    openSettings('memory'); holdDraft(draft());
    openSettings('memory'); expect(useSettingsDraft.getState().leaving).toBeNull();
    // Another view (Workspace) keeps the draft (RulesPanel's store) and Settings opens where it is asked to.
    useWorkspaceStore.setState({ activeView: 'workspace' }); openSettings('alerts'); expect(useSettingsSection.getState().section).toBe('alerts');
    holdDraft(null); openSettings('data'); expect(useSettingsSection.getState().section).toBe('data');
  });
  it('compares with the place a view’s own name opens (G R is Memory and rules)', () => {
    useSettingsSection.setState({ section: 'agents', page: null }); useWorkspaceStore.setState({ activeView: 'rules' }); holdDraft(draft());
    openSettings('memory'); expect(useSettingsDraft.getState().leaving).toBeNull();
    openSettings('agents'); expect(useSettingsDraft.getState().leaving).toEqual({ section: 'agents', page: null });
  });
});

describe('leaving Settings with unsaved work by another way than its own menu', () => {
  it('asks before a top bar tab, the command menu or a G key changes the view, and goes on Leave', () => {
    openSettings('memory'); const discard = vi.fn(); holdDraft(draft(discard));
    useWorkspaceStore.getState().setView('help');
    expect(useWorkspaceStore.getState().activeView).toBe('settings'); expect(useSettingsDraft.getState().leaving).toEqual({ view: 'help' });
    answerLeaving(false); expect(useWorkspaceStore.getState().activeView).toBe('settings'); expect(discard).not.toHaveBeenCalled();
    useWorkspaceStore.getState().setView('workspace'); answerLeaving(true);
    expect(discard).toHaveBeenCalledOnce(); expect(useWorkspaceStore.getState().activeView).toBe('workspace');
  });
  it('asks before the top bar Settings button takes G R’s Memory and rules to another section', () => {
    useSettingsSection.setState({ section: 'agents', page: null }); useWorkspaceStore.setState({ activeView: 'rules' }); holdDraft(draft());
    useWorkspaceStore.getState().setView('settings');
    expect(useWorkspaceStore.getState().activeView).toBe('rules'); expect(useSettingsDraft.getState().leaving).toEqual({ view: 'settings' });
  });
  it('does not ask for a view showing the same place, or with nothing unsaved', () => {
    useSettingsSection.setState({ section: 'memory', page: null }); useWorkspaceStore.setState({ activeView: 'rules' }); holdDraft(draft());
    useWorkspaceStore.getState().setView('settings'); expect(useWorkspaceStore.getState().activeView).toBe('settings');
    holdDraft(null); useWorkspaceStore.getState().setView('help'); expect(useWorkspaceStore.getState().activeView).toBe('help');
  });
});
