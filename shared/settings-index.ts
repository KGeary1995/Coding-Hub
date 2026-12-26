import type { HubPreferences } from './hub';

/**
 * Settings: one area for every setting, Agent setup's pages included (until 1.65 two lists and a menu), in three groups,
 * one section at a time. `fields`: the saved preferences a section edits (each in one section; the phone draws its
 * settings under the same sections). Every setting saves as soon as it is changed, so there is no Save bar.
 */
export const SETTINGS_GROUPS = ['Agents', 'Trace', 'This computer'] as const;
export const SETTINGS_SECTIONS = [
  { id: 'agents', group: 'Agents', title: 'Agents', about: 'The coding agents your channels run, and what they may do by themselves.', fields: ['useClaude', 'useCodex', 'useGemini', 'updateAgents', 'safeActions', 'suggestReplies', 'suggestRepliesOthers', 'taskTools', 'watchVideos', 'channelTools'] },
  { id: 'accounts', group: 'Agents', title: 'Accounts', about: 'Sign in to the CLIs, and choose a Claude account for each channel.', fields: [] },
  { id: 'memory', group: 'Agents', title: 'Memory and rules', about: 'What every agent remembers between channels, and the instructions they all follow.', fields: ['automaticMemory', 'autoApplyRules'] },
  { id: 'tools', group: 'Agents', title: 'Tools', about: 'What your agents load when a channel starts: MCP servers, skills and plugins.', fields: [] },
  { id: 'tasks', group: 'Agents', title: 'Tasks and checks', about: 'Checks after each turn, pull requests, and tidying up when work is merged.', fields: ['autoChecks', 'worktreeSetup', 'taskPullRequests', 'watchPullRequests', 'autoCleanup'] },
  { id: 'devices', group: 'Trace', title: 'Phone and computers', about: 'Use Trace from your phone, and share settings and channels between your computers.', fields: ['driveDirectory', 'folderId', 'syncDevices'] },
  { id: 'alerts', group: 'Trace', title: 'Alerts and budget', about: 'When Trace tells you something, and how much you want to spend in a day.', fields: ['alerts', 'dailyTokens', 'dailyCost', 'limitWarning', 'prices'] },
  { id: 'discord', group: 'Trace', title: 'Discord', about: 'Bots post their news to your own Discord server, one channel per bot.', fields: [] },
  { id: 'extend', group: 'Trace', title: 'Extend Trace', about: 'Add to Trace itself: Trace plugins, event hooks and the VS Code connection.', fields: [] },
  { id: 'appearance', group: 'Trace', title: 'Appearance and keyboard', about: 'How big Trace draws, its terminals, its keys, and how much it shows.', fields: ['terminalFontSize', 'terminalFontFit', 'terminalWebGL', 'advancedTools'] },
  { id: 'starting', group: 'Trace', title: 'Starting and quitting', about: 'What Trace does when it opens, when its window closes, and when it quits.', fields: ['closeToTray', 'openAtLogin', 'keepAwake', 'quitWarning', 'backgroundRunner', 'chatsInRunner', 'resumeOnStart'] },
  { id: 'about', group: 'This computer', title: 'Updates and support', about: 'This copy of Trace: its version, its updates, and reports for when something goes wrong.', fields: [] },
  { id: 'data', group: 'This computer', title: 'Backup and data', about: 'Copies of what Trace keeps on this computer, and where it keeps it.', fields: [] },
] as const satisfies readonly { id: string; group: (typeof SETTINGS_GROUPS)[number]; title: string; about: string; fields: readonly (keyof HubPreferences)[] }[];
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];
/**
 * One line of "Find a setting". `name` is the setting's own words on screen: the start of its label or its card's
 * heading, which is how the page finds it to mark (`at` where the words to look for differ from the name shown).
 * `words`: what else a person may type for it. `advanced`: shown only with Show advanced tools.
 */
export interface SettingEntry { name: string; section: SettingsSectionId; words?: string; at?: string; advanced?: true }
export const SETTINGS_INDEX: SettingEntry[] = [
  { section: 'agents', name: 'Use Claude Code', words: 'engines agents switch off turn off hide disable unused subscription' },
  { section: 'agents', name: 'Use Codex', words: 'engines agents switch off turn off hide disable unused subscription openai' },
  { section: 'agents', name: 'Use Gemini CLI', words: 'engines agents switch off turn off hide disable unused subscription google agy' },
  { section: 'agents', name: 'Keep Claude Code, Codex and Gemini CLI up to date', words: 'update upgrade cli version latest npm automatic install' },
  { section: 'agents', name: 'Let agents run safe commands without asking', words: 'permissions approvals prompts allow' },
  { section: 'agents', name: 'Suggest your next message after each reply', words: 'suggestions predicted prompt reply chat tab autocomplete' },
  { section: 'agents', name: 'Also in Codex and Gemini chats', words: 'suggestions predicted prompt reply small model cost' },
  { section: 'agents', name: 'Let agents read and update Tasks', words: 'task board tools' },
  { section: 'agents', name: 'Let agents see and message other channels', words: 'channel tools talk', advanced: true },
  { section: 'agents', name: 'Add an agent', words: 'custom agents program aider goose hermes strata local model ready-made github definition' },
  { section: 'accounts', name: 'Accounts & connections', words: 'sign in login connect cli github claude codex gemini credentials' },
  { section: 'accounts', name: 'Claude account profiles', words: 'profiles several logins work personal' },
  { section: 'memory', name: 'Automatic shared memory for every project', words: 'handoff notes remember' },
  { section: 'memory', name: 'Shared memory notes', words: 'handoffs decisions open items project key drive install' },
  { section: 'memory', name: 'Apply shared rules automatically when a channel starts', words: 'instructions claude.md agents.md apply projects auto' },
  { section: 'memory', name: 'Shared rules', words: 'instructions claude.md agents.md apply projects', advanced: true },
  { section: 'tools', name: 'What your agents get', words: 'mcp servers connectors stdio http server skills extensions plugins claude.ai chatgpt apps sources add server grid claude code codex' },
  { section: 'extend', name: 'Trace plugins', words: 'trace plugins add-ons install github link folder actions' },
  { section: 'extend', name: 'VS Code', words: 'editor extension visual studio code send' },
  { section: 'extend', name: 'Event hooks', words: 'script program run notify sound webhook', advanced: true },
  { section: 'tasks', name: 'Check the project after each agent turn', words: 'tests typecheck automatic checks build' },
  { section: 'tasks', name: 'Set up new worktrees before their agent starts', words: 'install dependencies npm ci pnpm yarn bun node_modules lockfile' },
  { section: 'tasks', name: 'Open a pull request when a task is ready for review', words: 'github pr push commit branch' },
  { section: 'tasks', name: 'Watch each task\'s pull request', words: 'github pr checks ci review merge notify' },
  { section: 'tasks', name: 'Clean up finished work by itself', words: 'cleanup tidy worktree remove merged done archive' },
  { section: 'tasks', name: 'Managed Git worktrees', words: 'branch worktree remove', advanced: true },
  { section: 'devices', name: 'Phone access', words: 'mobile iphone android pair qr code tailscale remote' },
  { section: 'devices', name: 'Other computers', words: 'link mac pc laptop remote share this screen screen sharing administrator' },
  { section: 'devices', name: 'Sync between computers', words: 'google drive sync now status' },
  { section: 'devices', name: 'Sync settings, rules, templates and usage between computers', words: 'google drive' },
  { section: 'devices', name: 'Local Drive folder', words: 'google drive choose folder memory sync' },
  { section: 'devices', name: 'Drive folder ID', words: 'google drive', advanced: true },
  { section: 'alerts', name: 'Desktop notifications', words: 'alerts notify needs you' },
  { section: 'alerts', name: 'Quiet hours for bots', words: 'night sleep do not disturb mute phone alerts notify' },
  { section: 'alerts', name: 'Daily token budget', words: 'limit usage spend' },
  { section: 'alerts', name: 'Daily cost budget in USD', words: 'money dollars limit spend price' },
  { section: 'alerts', name: 'Warn at this share of a budget or plan limit (%)', words: 'warning percent alert' },
  { section: 'alerts', name: 'Model pricing', words: 'rates price cost per million tokens', advanced: true },
  { section: 'discord', name: 'Discord', words: 'bots messages chat server channel notifications post token pairing' },
  { section: 'discord', name: 'Connect Discord', words: 'bot token developer portal invite' },
  { section: 'appearance', name: 'Interface scale', words: 'zoom size bigger smaller display text theme appearance look' },
  { section: 'appearance', name: 'Information density', words: 'compact comfortable spacing display theme appearance look' },
  { section: 'appearance', name: 'Higher contrast', words: 'accessibility colour color display theme dark appearance look' },
  { section: 'appearance', name: 'Screen reader support in terminals', words: 'accessibility screen reader voiceover nvda jaws narrator blind terminal output aria' },
  { section: 'appearance', name: 'Show advanced tools', words: 'simple mode hidden more settings coaching verification memory rules mcp' },
  { section: 'appearance', name: 'Keyboard shortcuts', at: 'Display and keyboard', words: 'keys hotkeys' },
  { section: 'appearance', name: 'Terminal font size', words: 'text size letters' },
  { section: 'appearance', name: 'Smaller on a laptop\'s screen', words: 'terminal font size' },
  { section: 'appearance', name: 'Enable terminal WebGL acceleration', words: 'gpu graphics rendering', advanced: true },
  { section: 'starting', name: 'Keep running when the window is closed', words: 'tray menu bar background close hide' },
  { section: 'starting', name: 'Open Trace when you sign in', words: 'startup start login boot autostart' },
  { section: 'starting', name: 'Keep this computer awake while it is plugged in', words: 'sleep asleep power energy battery caffeine phone reach reconnecting tailscale' },
  { section: 'starting', name: 'Ask before quitting while other devices use this computer', words: 'quit exit warning confirm' },
  { section: 'starting', name: 'Keep channels running after Trace quits', words: 'background quit exit crash' },
  { section: 'starting', name: 'Keep chats running after Trace quits too', words: 'background quit exit crash chat' },
  { section: 'starting', name: 'Start channels again when Trace opens', words: 'resume restore restart conversations' },
  { section: 'about', name: 'Application updates', words: 'updates version upgrade download automatic install new release' },
  { section: 'about', name: 'Running application', words: 'version executable folder edition about' },
  { section: 'about', name: 'Application stability & crash diagnostics', words: 'crashes stalls freeze hang lifecycle' },
  { section: 'about', name: 'Export a support report', words: 'diagnostic help problem' },
  { section: 'about', name: 'Release integrity', words: 'signature publisher signed installer' },
  { section: 'data', name: 'Local backup and recovery', words: 'backups restore export import copy' },
  { section: 'data', name: 'Local storage', words: 'database sqlite logs session output retention where data folder' },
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
/**
 * Where a setting is, as text tells a person to find it: "Settings → Phone and computers → Phone access". One place, so a
 * renamed section changes every message (the phone said "Settings → Phone access" and "Other computers" while the section
 * was already Phone and computers).
 */
export function settingsPlace(section: SettingsSectionId, card?: string) {
  const title = SETTINGS_SECTIONS.find((item) => item.id === section)!.title;
  return `Settings → ${title}${card ? ` → ${card}` : ''}`;
}
/** The card on the computer that pairs phones and says what each may do. */
export const PHONE_ACCESS_PLACE = settingsPlace('devices', 'Phone access');
/** What a watch-only phone (no Can start and stop agents) is told where it would type, and what the computer answers it (remote-server.ts). */
export const WATCH_ONLY = `This phone can watch only. Allow it to start and stop agents in ${settingsPlace('devices')} on the computer.`;
/** The card on the computer that links computers and shares this screen. */
export const OTHER_COMPUTERS_PLACE = settingsPlace('devices', 'Other computers');
