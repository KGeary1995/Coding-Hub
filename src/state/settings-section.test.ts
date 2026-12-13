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
