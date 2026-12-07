import type { HubPreferences } from './hub';

/**
 * Settings shows one section at a time, grouped by what a person wants to do, the everyday ones first (until 1.57.1 it
 * was one long page of eight sections). `fields`: the saved preferences a section edits, so the Save bar can say where
 * unsaved changes are.
 */
export const SETTINGS_SECTIONS = [
  { id: 'general', title: 'General', about: 'How Trace looks, and what it does when it opens and closes.', fields: ['terminalFontSize', 'terminalFontFit', 'terminalWebGL', 'closeToTray', 'openAtLogin', 'quitWarning', 'backgroundRunner', 'chatsInRunner', 'resumeOnStart'] },
  { id: 'agents', title: 'Agents', about: 'What agents may do by themselves, and the tools Trace gives them.', fields: ['useClaude', 'useCodex', 'useGemini', 'safeActions', 'suggestReplies', 'suggestRepliesOthers', 'autoChecks', 'worktreeSetup', 'taskPullRequests', 'watchPullRequests', 'autoCleanup', 'taskTools', 'channelTools', 'automaticMemory'] },
  { id: 'alerts', title: 'Alerts and budget', about: 'When Trace tells you something, and how much you want to spend in a day.', fields: ['alerts', 'dailyTokens', 'dailyCost', 'limitWarning', 'prices'] },
  { id: 'devices', title: 'Phone and computers', about: 'Use Trace from your phone, and share settings and channels between your computers.', fields: ['driveDirectory', 'folderId', 'syncDevices'] },
  { id: 'data', title: 'Backup and data', about: 'Copies of what Trace keeps on this computer, and where it keeps it.', fields: [] },
  { id: 'about', title: 'Updates and support', about: 'This copy of Trace: its version, its updates, and reports for when something goes wrong.', fields: [] },
] as const satisfies readonly { id: string; title: string; about: string; fields: readonly (keyof HubPreferences)[] }[];
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];
/**
 * One line of "Find a setting". `name` is the setting's own words on screen: the start of its label or its card's
 * heading, which is how the page finds it to jump to (`at` where the words to look for differ from the name shown).
 * `words`: what else a person may type for it. No `section`: it is on every section (the switch beside the tabs).
 */
export interface SettingEntry { name: string; section?: SettingsSectionId; words?: string; at?: string; advanced?: true }
export const SETTINGS_INDEX: SettingEntry[] = [
  { name: 'Show advanced tools', words: 'simple mode hidden more settings coaching verification memory rules mcp' },
  { section: 'general', name: 'Interface scale', words: 'zoom size bigger smaller display text theme appearance look' },
  { section: 'general', name: 'Information density', words: 'compact comfortable spacing display theme appearance look' },
  { section: 'general', name: 'Higher contrast', words: 'accessibility colour color display theme dark appearance look' },
  { section: 'general', name: 'Keyboard shortcuts', at: 'Display and keyboard', words: 'keys hotkeys' },
  { section: 'general', name: 'Terminal font size', words: 'text size letters' },
  { section: 'general', name: 'Smaller on a laptop\'s screen', words: 'terminal font size' },
  { section: 'general', name: 'Enable terminal WebGL acceleration', words: 'gpu graphics rendering', advanced: true },
  { section: 'general', name: 'Keep running when the window is closed', words: 'tray menu bar background close hide' },
  { section: 'general', name: 'Open Trace when you sign in', words: 'startup start login boot autostart' },
  { section: 'general', name: 'Ask before quitting while other devices use this computer', words: 'quit exit warning confirm' },
  { section: 'general', name: 'Keep channels running after Trace quits', words: 'background quit exit crash' },
  { section: 'general', name: 'Keep chats running after Trace quits too', words: 'background quit exit crash chat' },
  { section: 'general', name: 'Start channels again when Trace opens', words: 'resume restore restart conversations' },
  { section: 'agents', name: 'Use Claude Code', words: 'engines switch off turn off hide disable unused subscription' },
  { section: 'agents', name: 'Use Codex', words: 'engines switch off turn off hide disable unused subscription openai' },
  { section: 'agents', name: 'Use Gemini CLI', words: 'engines switch off turn off hide disable unused subscription google agy' },
  { section: 'agents', name: 'Let agents run safe commands without asking', words: 'permissions approvals prompts allow' },
  { section: 'agents', name: 'Suggest your next message after each reply', words: 'suggestions predicted prompt reply chat tab autocomplete' },
  { section: 'agents', name: 'Also in Codex and Gemini chats', words: 'suggestions predicted prompt reply small model cost' },
  { section: 'agents', name: 'Check the project after each agent turn', words: 'tests typecheck automatic checks build' },
  { section: 'agents', name: 'Set up new worktrees before their agent starts', words: 'install dependencies npm ci pnpm yarn bun node_modules lockfile' },
  { section: 'agents', name: 'Open a pull request when a task is ready for review', words: 'github pr push commit branch' },
  { section: 'agents', name: 'Watch each task\'s pull request', words: 'github pr checks ci review merge notify' },
  { section: 'agents', name: 'Clean up finished work by itself', words: 'cleanup tidy worktree remove merged done archive' },
  { section: 'agents', name: 'Let agents read and update Tasks', words: 'task board tools' },
  { section: 'agents', name: 'Let agents see and message other channels', words: 'channel tools talk', advanced: true },
  { section: 'agents', name: 'Automatic shared memory for every project', words: 'handoff notes remember' },
  { section: 'agents', name: 'VS Code', words: 'editor extension visual studio code send' },
  { section: 'agents', name: 'Event hooks', words: 'script program run notify sound webhook', advanced: true },
  { section: 'agents', name: 'Local engines', words: 'claude codex gemini cli installed version detection', advanced: true },
  { section: 'agents', name: 'Managed Git worktrees', words: 'branch worktree remove', advanced: true },
  { section: 'alerts', name: 'Desktop notifications', words: 'alerts notify needs you' },
  { section: 'alerts', name: 'Daily token budget', words: 'limit usage spend' },
  { section: 'alerts', name: 'Daily cost budget in USD', words: 'money dollars limit spend price' },
  { section: 'alerts', name: 'Warn at this share of a budget or plan limit (%)', words: 'warning percent alert' },
  { section: 'alerts', name: 'Model pricing', words: 'rates price cost per million tokens', advanced: true },
  { section: 'devices', name: 'Phone access', words: 'mobile iphone android pair qr code tailscale remote' },
  { section: 'devices', name: 'Local Drive folder', words: 'google drive choose folder memory sync' },
  { section: 'devices', name: 'Drive folder ID', words: 'google drive' },
  { section: 'devices', name: 'Sync settings, rules, templates and usage between computers', words: 'google drive' },
  { section: 'devices', name: 'Sync between computers', words: 'google drive sync now status' },
  { section: 'devices', name: 'Other computers', words: 'link mac pc laptop remote share this screen screen sharing administrator' },
  { section: 'data', name: 'Local backup and recovery', words: 'backups restore export import copy' },
  { section: 'data', name: 'Local storage', words: 'database sqlite logs session output retention where data folder' },
  { section: 'about', name: 'Application updates', words: 'updates version upgrade download automatic install new release' },
  { section: 'about', name: 'Running application', words: 'version executable folder edition about' },
  { section: 'about', name: 'Application stability & crash diagnostics', words: 'crashes stalls freeze hang lifecycle' },
  { section: 'about', name: 'Export a support report', words: 'diagnostic help problem' },
  { section: 'about', name: 'Release integrity', words: 'signature publisher signed installer' },
];
/**
 * The settings a search finds, from every section: those with every typed word in their name, their other words or
 * their section's name, in that order (typing "phone" puts Phone access first, then the rest of Phone and computers).
 * Advanced ones are found too, also while advanced tools are hidden: the page says so and shows them when one is chosen.
 */
export function findSettings(query: string): SettingEntry[] {
  const typed = query.toLowerCase().split(/\s+/).filter(Boolean); if (!typed.length) return [];
  const has = (text: string) => typed.every((word) => text.toLowerCase().includes(word));
  const rank = (entry: SettingEntry) => { const own = `${entry.name} ${entry.words ?? ''}`; return has(entry.name) ? 0 : has(own) ? 1 : has(`${own} ${SETTINGS_SECTIONS.find((section) => section.id === entry.section)?.title ?? ''}`) ? 2 : 3; };
  // Among names that hold the words, the one that says them sooner comes first ("update": Application updates, before Let agents read and update Tasks).
  const place = (entry: SettingEntry) => Math.max(0, entry.name.toLowerCase().indexOf(typed[0]));
  return SETTINGS_INDEX.map((entry) => ({ entry, rank: rank(entry) })).filter((item) => item.rank < 3).sort((a, b) => a.rank - b.rank || (a.rank === 0 ? place(a.entry) - place(b.entry) : 0)).map((item) => item.entry);
}
