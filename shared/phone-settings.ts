import type { HubPreferences } from './hub';
import type { SettingsSectionId } from './settings-index';
import { CLOCK_TIME } from './bot-notify';

/**
 * The everyday settings a paired phone may read and change (GET and POST /api/settings): which engines are used, what
 * agents may do and remember, and the alerts, quiet hours and budgets. Each is a switch, a number or a clock time, and
 * none takes a path, a program or a secret, or reaches another device. They are not harmless: a phone with Can start and stop
 * agents, or a linked computer, can turn on safe commands, channel tools, automatic memory and auto-apply rules, which change
 * what agents may do and remember. That is why changing any of them takes that switch (a watch-only phone only reads them), and
 * why a lost phone's switch is turned off on the computer. Everything else in Settings is changed on the computer: backups, sync and the Drive folder,
 * phone access and pairing, other computers, event hooks, updates of Trace itself, screen sharing, Discord, accounts, prices.
 * `quietHours` is kept with the bots, not in the preferences: its zone is the one already saved, or this computer's.
 */
export interface PhoneSettings { useClaude: boolean; useCodex: boolean; useGemini: boolean; updateAgents: boolean; safeActions: boolean; suggestReplies: boolean; suggestRepliesOthers: boolean; taskTools: boolean; channelTools: boolean; automaticMemory: boolean; autoApplyRules: boolean;
  taskPullRequests: boolean; watchPullRequests: boolean; autoCleanup: boolean; autoChecks: boolean; alerts: boolean; dailyTokens: number | null; dailyCost: number | null; limitWarning: number | null;
  /** Absent when the computer's bots cannot be read (or from an earlier Trace). */
  quietHours?: PhoneQuietHours | null }
/** Bots' quiet hours as a phone says them: two clock times, `from` after `to` running past midnight. */
export interface PhoneQuietHours { from: string; to: string }
/** A quiet-hours change a computer takes: two different clock times. */
export const validQuietHours = (value: PhoneQuietHours) => CLOCK_TIME.test(value.from) && CLOCK_TIME.test(value.to) && value.from !== value.to;
/** What a phone sends: the fields to change, the others left out. `null` clears a budget, or puts the warning share back to 80%. */
export type PhoneSettingsChange = Partial<PhoneSettings>;
/** `name` is the setting's name in shared/settings-index.ts, where the phone's search finds it. Changing any of them takes Can start and stop agents (remote-server.ts). */
export interface PhoneSetting { field: keyof PhoneSettings; section: SettingsSectionId; name: string; note: string; kind: 'switch' | 'tokens' | 'dollars' | 'percent' | 'quiet' }
export const PHONE_SETTINGS: PhoneSetting[] = [
  { field: 'useClaude', section: 'agents', kind: 'switch', name: 'Use Claude Code', note: 'Off: it is not offered for new channels. Channels already open keep working.' },
  { field: 'useCodex', section: 'agents', kind: 'switch', name: 'Use Codex', note: 'Off: it is not offered for new channels. Channels already open keep working.' },
  { field: 'useGemini', section: 'agents', kind: 'switch', name: 'Use Gemini CLI', note: 'Off: it is not offered for new channels. Channels already open keep working.' },
  { field: 'updateAgents', section: 'agents', kind: 'switch', name: 'Keep Claude Code, Codex and Gemini CLI up to date', note: 'The computer checks a few minutes after Trace starts, then every 6 hours.' },
  { field: 'safeActions', section: 'agents', kind: 'switch', name: 'Let agents run safe commands without asking', note: 'Look-only commands, tests and builds skip the prompt. For channels started after this.' },
  { field: 'suggestReplies', section: 'agents', kind: 'switch', name: 'Suggest your next message after each reply', note: 'In chats: a suggestion for what to say next, which you can take or ignore.' },
  { field: 'suggestRepliesOthers', section: 'agents', kind: 'switch', name: 'Also in Codex and Gemini chats', note: 'Also names the channel. Asks a small model through the same CLI, so it uses a little of that plan. Needs the setting above.' },
  { field: 'taskPullRequests', section: 'tasks', kind: 'switch', name: 'Open a pull request when a task is ready for review', note: 'Pushes a new branch to GitHub, never to main and never forced.' },
  { field: 'watchPullRequests', section: 'tasks', kind: 'switch', name: 'Watch each task\'s pull request', note: 'Every 2 minutes: failing checks go back to the agent to fix; passing checks, reviews and a merge come to you.' },
  { field: 'autoCleanup', section: 'tasks', kind: 'switch', name: 'Clean up finished work by itself', note: 'When a task’s pull request is merged, the task moves to Done and its worktree is removed if nothing in it would be lost.' },
  { field: 'autoChecks', section: 'tasks', kind: 'switch', name: 'Check the project after each agent turn', note: 'Runs the project’s own checks and sends a failure back to the agent, up to 3 times.' },
  { field: 'taskTools', section: 'agents', kind: 'switch', name: 'Let agents read and update Tasks', note: 'Agents can’t move a task to Done or remove it: you do, or Trace once its pull request is merged. For channels started after this.' },
  { field: 'channelTools', section: 'agents', kind: 'switch', name: 'Let agents see and message other channels', note: 'Agents can list, read, message and wait for your other channels. For channels started after this.' },
  { field: 'automaticMemory', section: 'memory', kind: 'switch', name: 'Automatic shared memory for every project', note: 'Agents in every project get the shared memory notes. For channels started after this.' },
  { field: 'autoApplyRules', section: 'memory', kind: 'switch', name: 'Apply shared rules automatically when a channel starts', note: 'A project without your current rules gets them in its CLAUDE.md and AGENTS.md as a channel starts.' },
  { field: 'alerts', section: 'alerts', kind: 'switch', name: 'Desktop notifications', note: 'On the computer, when a channel needs you or fails, or a limit gets close.' },
  { field: 'quietHours', section: 'alerts', kind: 'quiet', name: 'Quiet hours for bots', note: 'Bots’ phone alerts wait and come as one when quiet hours end; desktop notifications are left out. Past midnight is fine.' },
  { field: 'dailyTokens', section: 'alerts', kind: 'tokens', name: 'Daily token budget', note: 'New tokens on the computer. Leave empty for none.' },
  { field: 'dailyCost', section: 'alerts', kind: 'dollars', name: 'Daily cost budget in USD', note: 'Leave empty for none.' },
  { field: 'limitWarning', section: 'alerts', kind: 'percent', name: 'Warn at this share of a budget or plan limit (%)', note: 'From 50 to 99. Leave empty for 80.' },
];
/** The phone's settings as the saved preferences have them: a switch is on unless saved as off, as on the computer. */
export function phoneSettings(preferences: HubPreferences): PhoneSettings {
  return { useClaude: preferences.useClaude !== false, useCodex: preferences.useCodex !== false, useGemini: preferences.useGemini !== false, updateAgents: preferences.updateAgents !== false, suggestReplies: preferences.suggestReplies !== false, suggestRepliesOthers: preferences.suggestRepliesOthers === true, channelTools: preferences.channelTools === true, automaticMemory: preferences.automaticMemory !== false, autoApplyRules: preferences.autoApplyRules !== false,
    safeActions: preferences.safeActions !== false, taskPullRequests: preferences.taskPullRequests !== false, watchPullRequests: preferences.watchPullRequests !== false, autoCleanup: preferences.autoCleanup !== false, autoChecks: preferences.autoChecks !== false, taskTools: preferences.taskTools !== false, alerts: preferences.alerts !== false,
    dailyTokens: preferences.dailyTokens ?? null, dailyCost: preferences.dailyCost ?? null, limitWarning: preferences.limitWarning ?? null };
}
/** The saved preferences with a phone's change in them, and nothing else touched. Only the fields above (quiet hours aside: they are kept with the bots) are read from `change`, whatever else it holds. */
export function withPhoneSettings(preferences: HubPreferences, change: PhoneSettingsChange): HubPreferences {
  const next = { ...preferences };
  for (const { field } of PHONE_SETTINGS) {
    if (field === 'quietHours') continue;
    const value = change[field]; if (value === undefined) continue;
    if (field === 'limitWarning') { if (value === null) delete next.limitWarning; else next.limitWarning = value as number; }
    else if (field === 'dailyTokens' || field === 'dailyCost') next[field] = value as number | null;
    else next[field] = value as boolean;
  }
  return next;
}
