import { create } from 'zustand';
import type { SettingsSectionId } from '../../shared/settings-index';
import type { HubPreferences } from '../../shared/hub';
import { guardView, useWorkspaceStore, type NavigationView } from './workspace-store';
import { preferenceChanges } from './hub-store';

/** The sections, the search's index and its matching are shared with the phone app (shared/settings-index.ts). */
export { findSettings, SETTINGS_GROUPS, SETTINGS_INDEX, SETTINGS_SECTIONS, type SettingEntry, type SettingsSectionId } from '../../shared/settings-index';
/**
 * Where Settings is: its section, and a page a step below it (`agent:<engine or agent id>` for one agent's page, `notes`
 * for the shared memory notes). Kept while Trace runs, so coming back to Settings shows the place last used, and another
 * screen can open Settings at a section (Getting started's "Set up the phone").
 */
export const useSettingsSection = create<{ section: SettingsSectionId; page: string | null }>(() => ({ section: 'agents', page: null }));
/**
 * The views Settings shows. Agent setup's views (until 1.65 its own menu) are kept as names, so the command menu, Needs
 * you, desktop alerts, a channel's handoff button and a view saved by an earlier Trace still land in the right place.
 */
export const SETTINGS_VIEWS: readonly NavigationView[] = ['settings', 'accounts', 'agents', 'memory', 'rules', 'connectors', 'skills'];
export const isSettingsView = (view: NavigationView) => SETTINGS_VIEWS.includes(view);
/** Where each of those views lands: Shared memory notes is a page a step below Memory and rules. */
export function settingsPlace(view: NavigationView, stored: { section: SettingsSectionId; page: string | null }): { section: SettingsSectionId; page: string | null } {
  if (view === 'memory') return { section: 'memory', page: 'notes' };
  const section = ({ accounts: 'accounts', agents: 'agents', rules: 'memory', connectors: 'tools', skills: 'tools' } as const satisfies Partial<Record<NavigationView, SettingsSectionId>>)[view as 'accounts'];
  return section ? { section, page: null } : stored;
}
/**
 * Work on the page in view that is not saved yet (Shared rules' draft, 2026-12-12): its name, and what saves and what
 * drops it. While one is held, going to another place in Settings, or to another view (a top bar tab, the command menu,
 * a G key: anything through setView), asks first (`leaving`) instead of losing it.
 */
export interface SettingsDraft { name: string; saveLabel: string; busy?: boolean; save: () => Promise<void>; discard: () => void }
export type SettingsLeaving = { section: SettingsSectionId; page: string | null } | { view: NavigationView };
export const useSettingsDraft = create<{ draft: SettingsDraft | null; leaving: SettingsLeaving | null }>(() => ({ draft: null, leaving: null }));
/** Holds (or, with null, lets go of) the page's unsaved work; letting go also forgets a question asked about it. */
export function holdDraft(draft: SettingsDraft | null) { useSettingsDraft.setState(draft ? { draft } : { draft: null, leaving: null }); }
/** Where Settings is now: the view's own place (G R opens Memory and rules) or the one kept. */
export function settingsHere() { return settingsPlace(useWorkspaceStore.getState().activeView, useSettingsSection.getState()); }
/** Opens Settings at a section (and a page in it). With unsaved work on the page in view, it asks first (`leaving`). */
export function openSettings(section: SettingsSectionId, page: string | null = null) {
  const { draft } = useSettingsDraft.getState(); const here = settingsHere();
  if (draft && isSettingsView(useWorkspaceStore.getState().activeView) && (here.section !== section || here.page !== page)) { useSettingsDraft.setState({ leaving: { section, page } }); return; }
  useSettingsSection.setState({ section, page }); useWorkspaceStore.getState().setView('settings');
}
/** Whether going to `view` would take the page holding unsaved work away: then it asks first and the view stays. */
export function leavesDraft(view: NavigationView) {
  const { draft } = useSettingsDraft.getState(); const current = useWorkspaceStore.getState().activeView;
  if (!draft || !isSettingsView(current) || view === current) return false;
  const here = settingsHere(); const there = isSettingsView(view) ? settingsPlace(view, useSettingsSection.getState()) : null;
  if (there && there.section === here.section && there.page === here.page) return false;
  useSettingsDraft.setState({ leaving: { view } }); return true;
}
guardView(leavesDraft);
/** The answer to "leave without saving?": `leave` drops the draft and goes; otherwise the page stays as it is. */
export function answerLeaving(leave: boolean) {
  const { draft, leaving } = useSettingsDraft.getState(); useSettingsDraft.setState({ leaving: null });
  if (!leave || !leaving) return;
  draft?.discard(); useSettingsDraft.setState({ draft: null });
  if ('view' in leaving) useWorkspaceStore.getState().setView(leaving.view); else openSettings(leaving.section, leaving.page);
}

/** A change made in Settings, kept while Trace runs so it can be undone: the list beside the section shows the last few. */
export interface SettingChange { id: number; label: string; value: string; undo: () => Promise<void> }
export const useSettingChanges = create<{ changes: SettingChange[] }>(() => ({ changes: [] }));
let nextChange = 0;
export const MAX_CHANGES = 5;
export function recordChange(label: string, value: string, undo: () => Promise<void>) {
  const change = { id: ++nextChange, label, value, undo };
  useSettingChanges.setState((state) => ({ changes: [change, ...state.changes.filter((item) => item.label !== label)].slice(0, MAX_CHANGES) }));
}
export const forgetChange = (id: number) => useSettingChanges.setState((state) => ({ changes: state.changes.filter((item) => item.id !== id) }));
/**
 * What puts `keys` back as they were in `before`, from the preferences now: their old values, and the optional ones that
 * were not set then (unset), so Undo leaves a setting exactly as it found it.
 */
export function revertChanges(now: HubPreferences, before: HubPreferences, keys: (keyof HubPreferences)[]) {
  const target = { ...now } as Record<string, unknown>; for (const key of keys) target[key] = before[key];
  return preferenceChanges(now, target as unknown as HubPreferences);
}
