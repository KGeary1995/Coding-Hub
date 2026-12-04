import { create } from 'zustand';
import type { SettingsSectionId } from '../../shared/settings-index';

/** The sections, the search's index and its matching are shared with the phone app (shared/settings-index.ts). */
export { findSettings, SETTINGS_INDEX, SETTINGS_SECTIONS, type SettingEntry, type SettingsSectionId } from '../../shared/settings-index';
/** The section Settings shows. It is kept while Trace runs, so coming back to Settings shows the section last used, and another screen can open Settings at a section (Getting started's "Set up the phone"). */
export const useSettingsSection = create<{ section: SettingsSectionId }>(() => ({ section: 'general' }));
