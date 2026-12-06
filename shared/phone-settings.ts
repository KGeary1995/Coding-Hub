import type { HubPreferences } from './hub';
import type { SettingsSectionId } from './settings-index';

/**
 * The everyday settings a paired phone may read and change (GET and POST /api/settings): what agents may do and the
 * alerts and budgets, ten in all. Each is harmless in the hands of whoever holds a lost phone: none takes a path or a
 * program, none reaches another device, and the six about agents change no more than a phone that may start and stop
 * agents already can through a channel's own settings. Everything else in Settings is changed on the computer: backups,
 * sync and the Drive folder, phone access and pairing, other computers, event hooks, engines, updates, screen sharing.
 */
export interface PhoneSettings { safeActions: boolean; taskPullRequests: boolean; watchPullRequests: boolean; autoCleanup: boolean; autoChecks: boolean; taskTools: boolean; alerts: boolean; dailyTokens: number | null; dailyCost: number | null; limitWarning: number | null }
/** What a phone sends: the fields to change, the others left out. `null` clears a budget, or puts the warning share back to 80%. */
export type PhoneSettingsChange = Partial<PhoneSettings>;
/** `run`: decides how agents run, so changing it takes Can start and stop agents, as a channel's settings do. `name` is the setting's name in shared/settings-index.ts, where the phone's search finds it. */
export interface PhoneSetting { field: keyof PhoneSettings; section: SettingsSectionId; name: string; note: string; kind: 'switch' | 'tokens' | 'dollars' | 'percent'; run?: true }
export const PHONE_SETTINGS: PhoneSetting[] = [
  { field: 'safeActions', section: 'agents', run: true, kind: 'switch', name: 'Let agents run safe commands without asking', note: 'Look-only commands, tests and builds skip the prompt. For channels started after this.' },
  { field: 'taskPullRequests', section: 'agents', run: true, kind: 'switch', name: 'Open a pull request when a task is ready for review', note: 'Pushes a new branch to GitHub, never to main and never forced.' },
  { field: 'watchPullRequests', section: 'agents', run: true, kind: 'switch', name: 'Watch each task\'s pull request', note: 'Every 2 minutes: failing checks go back to the agent to fix; passing checks, reviews and a merge come to you.' },
  { field: 'autoCleanup', section: 'agents', run: true, kind: 'switch', name: 'Clean up finished work by itself', note: 'When a task’s pull request is merged, the task moves to Done and its worktree is removed if nothing in it would be lost.' },
  { field: 'autoChecks', section: 'agents', run: true, kind: 'switch', name: 'Check the project after each agent turn', note: 'Runs the project’s own checks and sends a failure back to the agent, up to 3 times.' },
  { field: 'taskTools', section: 'agents', run: true, kind: 'switch', name: 'Let agents read and update Tasks', note: 'Agents can’t move a task to Done or remove it: you do, or Trace once its pull request is merged. For channels started after this.' },
  { field: 'alerts', section: 'alerts', kind: 'switch', name: 'Desktop notifications', note: 'On the computer, when a channel needs you or fails, or a limit gets close.' },
  { field: 'dailyTokens', section: 'alerts', kind: 'tokens', name: 'Daily token budget', note: 'New tokens on the computer. Leave empty for none.' },
  { field: 'dailyCost', section: 'alerts', kind: 'dollars', name: 'Daily cost budget in USD', note: 'Leave empty for none.' },
  { field: 'limitWarning', section: 'alerts', kind: 'percent', name: 'Warn at this share of a budget or plan limit (%)', note: 'From 50 to 99. Leave empty for 80.' },
];
/** The phone's settings as the saved preferences have them: a switch is on unless saved as off, as on the computer. */
export function phoneSettings(preferences: HubPreferences): PhoneSettings {
  return { safeActions: preferences.safeActions !== false, taskPullRequests: preferences.taskPullRequests !== false, watchPullRequests: preferences.watchPullRequests !== false, autoCleanup: preferences.autoCleanup !== false, autoChecks: preferences.autoChecks !== false, taskTools: preferences.taskTools !== false, alerts: preferences.alerts !== false,
    dailyTokens: preferences.dailyTokens ?? null, dailyCost: preferences.dailyCost ?? null, limitWarning: preferences.limitWarning ?? null };
}
/** The saved preferences with a phone's change in them, and nothing else touched. Only the ten fields are read from `change`, whatever else it holds. */
export function withPhoneSettings(preferences: HubPreferences, change: PhoneSettingsChange): HubPreferences {
  const next = { ...preferences };
  for (const { field } of PHONE_SETTINGS) {
    const value = change[field]; if (value === undefined) continue;
    if (field === 'limitWarning') { if (value === null) delete next.limitWarning; else next.limitWarning = value as number; }
    else if (field === 'dailyTokens' || field === 'dailyCost') next[field] = value as number | null;
    else next[field] = value as boolean;
  }
  return next;
}
