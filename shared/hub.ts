import type { ChatEngine, CLIEngine, MCPConfig, LocalExtension } from './types';

/** `notes`: lines about groups that are not items (connectors that live on claude.ai or in ChatGPT: shared/tool-sources.ts). */
export interface ConfigInventory { servers: MCPConfig[]; extensions: (LocalExtension & { preview: string; enabled: boolean | null })[]; warnings: string[]; notes?: import('./tool-sources').ToolNote[] }
/** One server as an agent reported it at Check: ok (it connected), failed, signin, pending (a project server not approved yet), off, configured (the CLI does not check), unknown. `text`: its status and reason, never its command. */
export interface ToolHealth { state: 'ok' | 'failed' | 'signin' | 'pending' | 'off' | 'configured' | 'unknown'; text: string }
/** Check's answer: each agent asked, with its servers by name, or why it could not be asked. */
export interface ToolCheck { checkedAt: string; engines: Partial<Record<import('./types').CLIEngine, { state: 'checked' | 'unavailable'; message?: string; servers: Record<string, ToolHealth> }>> }
export type HubRequest =
  | { action: 'rules-read'; directories: string[] }
  /** `approve`: saved by the person on the Shared rules page, which also approves rules synced from another computer. */
  | { action: 'rules-save'; content: string; revision: string; targets: RulesTargetReference[]; approve?: true }
  /** Use the new rules: rules synced from another computer, approved for channels' starts to apply (rules.ts approve). */
  | { action: 'rules-approve'; revision: string }
  /** Removes a registered project whose folder was deleted from the shared-rules registry; refused while the folder exists. */
  | { action: 'rules-forget'; directory: string }
  | { action: 'inventory'; directory: string | null; /** False: no file text (Settings → Tools reads one with extension-preview). */ previews?: boolean }
  | { action: 'extension-preview'; id: string }
  | { action: 'toggle-server'; id: string; enabled: boolean }
  | { action: 'remove-server'; id: string }
  | { action: 'add-server'; directory: string | null; engine: CLIEngine; scope: 'user' | 'project'; name: string; command: string; args: string[]; envNames: string[]; url?: string }
  | { action: 'toggle-extension'; id: string; enabled: boolean }
  /** Settings → Tools' Check: asks the CLIs about their servers (electron/services/hub/tool-check.ts); answered by executeAsync. */
  | { action: 'tools-check'; directory: string | null }
  | { action: 'drive-conflicts'; project: string }
  | { action: 'drive-resolve'; project: string; id: string; localHash: string; remoteHash: string }
  | { action: 'memory-list'; project: string }
  /** The open items, decisions and revisions alone, read past the note limit too: a project too full to list still shows them to resolve. */
  | { action: 'memory-items'; project: string }
  | { action: 'memory-key'; directory: string }
  /** Every memory project on this computer, with its note count and newest note, for choosing a channel's. */
  | { action: 'memory-projects' }
  /** Whether commits a note names are in the folder's clone and on remote branches (as of the last fetch). */
  | { action: 'memory-commits'; directory: string; shas: string[] }
  | { action: 'memory-write'; project: string; title: string; content: string; author: ChatEngine | 'human'; supersedes?: string }
  /** Several notes at once (a closing table's findings), with one Drive sync per project rather than one per note. */
  | { action: 'memory-write-many'; notes: { project: string; title: string; content: string; author: ChatEngine | 'human'; supersedes?: string }[] }
  | { action: 'memory-install'; directory: string; project?: string }
  | { action: 'memory-entries'; directory: string }
  | { action: 'memory-use-auto-key'; directory: string }
  | { action: 'usage' }
  /** The price list's date and Claude Code's model names in use: built in, or newer from the downloads page. */
  | { action: 'catalog' }
  | { action: 'preferences' }
  | { action: 'save-preferences'; preferences: HubPreferences }
  /**
   * Changes only the given settings, on top of the saved ones (`unset` returns optional ones to their defaults), and
   * answers with the saved result. The window's copy can be a minute old: saving all of it put back settings changed
   * meanwhile (synced from another computer, or the Drive folder moved), and sync then sent the old values everywhere.
   */
  | { action: 'update-preferences'; changes: Partial<HubPreferences>; unset?: (keyof HubPreferences)[] }
  | { action: 'drive-status' }
  | { action: 'device-sync-status' }
  | { action: 'device-sync-now' }
  /** The other computers' projects (GitHub repositories) this one has not opened: name, owner/repository, computer. */
  | { action: 'synced-projects' }
  | { action: 'device-sync-resolve'; document: SyncedDocument; keep: 'local' | 'remote' }
  | { action: 'drive-sync'; project: string }
  | { action: 'memory-place'; project: string }
  | { action: 'memory-keep'; project: string; on: boolean }
  /** Sync it: a project's first yes to Google Drive (drive.ts choose). */
  | { action: 'memory-choose'; project: string }
  /** The projects used since Trace started that have notes and no answer yet, for the notice that asks. */
  | { action: 'memory-undecided' }
  /** Encrypted notes on Google Drive (drive.ts lock): how they stand, turning it on and off, the key from a linked computer or a recovery code, and showing the code (in a dialog of the host's, never answered here). */
  | { action: 'memory-lock' }
  | { action: 'memory-lock-set'; on: boolean }
  | { action: 'memory-lock-fetch' }
  | { action: 'memory-lock-code'; code: string }
  | { action: 'memory-lock-show' }
  /** Plain notes on Drive this computer does not have, while notes there are encrypted; and bringing in the ones the person saw. */
  | { action: 'memory-strangers'; project: string }
  | { action: 'memory-bring-in'; project: string; ids: string[] };
/**
 * What Trace asks an agent near the end of its context (src/runtime/auto-handoff.ts; a Round Table seat's from the host,
 * 1.47). `server`: the memory tools' server as that agent sees it (Gemini's come from Trace's agy plugin, named otherwise).
 * `seated`: a seat is asked while its table rests, so it is told to do nothing more (no work to carry on, and no one sees its reply).
 */
/**
 * What a handoff request asks a Hermes run to start its note's title with (docs/hermes.md): Hermes writes as an author it
 * picks, so its note is told from another channel's by this tag, made from its run id, not by its author.
 */
export const handoffTag = (runId: string) => `[Trace ${runId.slice(0, 8)}]`;
export const handoffRequest = (percent: number, server = 'coding-hub-memory', seated = false, tag?: string) => `Trace: this conversation has used ${percent}% of its context window. Before anything else, save a handoff with the write_handoff tool (${server}): the decisions made, the files changed, the checks run, what is left to do and any blockers.${tag ? ` Start the handoff's title with ${tag}.` : ''} ${seated ? 'Then reply only that it is saved and change nothing: this turn is between you and Trace, and the Round Table goes on with the person\'s next message.' : 'Then carry on with what you were doing.'}`;
export interface MemoryNote { id: string; project: string; title: string; content: string; author: CLIEngine | 'human'; createdAt: string; supersedes?: string }
export interface MemoryConflict { id: string; local: MemoryNote; remote: MemoryNote; localHash: string; remoteHash: string }
/** `machine` names the other computer a record was synced from; it is absent for this computer's own runs. */
/** `incomplete`: Trace could not read all of the run's usage log, so its totals may be low. */
export interface UsageRecord { machine?: string; conversationId?: string; incomplete?: boolean; source?: 'claude-session-jsonl' | 'codex-rollout-jsonl' | 'cli-logs' | 'acp'; confidence?: 'reported'; /** `agent-reported`: a custom agent's own cost (ACP `usage_update`). */ costBasis?: 'configured-model-rates' | 'unpriced' | 'agent-reported'; eventCount?: number; runId: string; sessionId: string;
  /** `gemini`: a Gemini CLI run (TelemetryService.startGemini, from its conversation file), or a day record made from those files (logRecords). `custom`: a custom agent's run (startCustom), this computer's only. `hermes`: a run of Hermes Agent, the ready-made custom agent (docs/hermes.md), counted like a built-in engine's, or a day record made from its state.db. */ engine: ChatEngine | 'gemini' | 'hermes' | 'custom';
  /** A custom agent's run: the agent's name; when the run ended; `unreported`: the agent reported no tokens (its zeros are not counts). */
  agent?: string; endedAt?: string; unreported?: true; model: string; cwd: string; timestamp: string; input: number; output: number; cached: number; cacheWrite: number; reasoning: number | null; context: { used: number; limit: number } | null; cost: number | null;
  /** How many of `cacheWrite` Claude Code wrote for 5 minutes, not an hour (its subagents do): they cost less. Absent: none, or read by a Trace before this. */
  cacheWrite5m?: number;
  /** New tokens and cost by the local day they were used on (`localDay`), for runs that span midnight. */
  days?: Record<string, { tokens: number; cost: number | null }>;
  /** When the agent last replied (or compacted) in the run's own conversation, not a subagent's; absent until it has. Not `timestamp`, the run's start. */
  lastReply?: string;
  /** The run's tokens by model (its own, its subagents', suggested replies'), synced so another computer prices each at its own rate (from 1.60; an older Trace drops it). */
  models?: { model: string; input: number; output: number; cached: number; cacheWrite: number; cacheWrite5m?: number }[] }
export interface PriceRate { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }
/** The published prices and Claude Code's models (IDs, most capable first), as of `asOf` (a date). */
export interface PublishedCatalog { asOf: string; prices: PriceRate[]; claudeModels: string[] }
export interface HubPreferences { folderId: string; driveDirectory: string; prices: PriceRate[]; terminalFontSize: number; terminalWebGL?: boolean; /** The default font size one smaller on a laptop's screen (1.45.0; off: as set). This computer only. */ terminalFontFit?: boolean; automaticMemory?: boolean; /** A channel's start applies the saved shared rules to its folder when they are not there, as Save and apply would (rules.ts launchRules; on unless false). */ autoApplyRules?: boolean; /** Start again the channels running when Trace quit (1.32.0; on unless false). */ resumeOnStart?: boolean; /** Agents may list, read, message and wait for other channels (1.33.0; off unless true). */ channelTools?: boolean; /** The project's own checks run after an agent's turn changes files, a failure going back to it (1.38.0; on unless false). */ autoChecks?: boolean; /** A new managed worktree gets its dependencies installed from its lockfile before its channel starts (on unless false). */ worktreeSetup?: boolean; /** Every view and setting is shown, not only the everyday ones (1.38.0; off unless true). */ advancedTools?: boolean; /** A Claude Code channel at Allow edits runs the safe commands (shared/safe-actions.ts) without asking (1.39.0; on unless false). */ safeActions?: boolean; /** A chat suggests the person's next message after each reply (1.60.0; on unless false): Claude Code's own suggestion. */ suggestReplies?: boolean; /** And in Codex and Gemini chats, asked of a small model by Trace (chat/suggest.ts), with suggestReplies on (1.60.0; off unless true). */ suggestRepliesOthers?: boolean; /** The built-in engines used on this computer (shared/engine-use.ts; each on unless false; not synced): one off is not offered and its CLI is not run in the background. */ useClaude?: boolean; useCodex?: boolean; useGemini?: boolean; /** Trace keeps the agents' CLIs up to date by itself (cli/agent-updates.ts; on unless false; this computer only). */ updateAgents?: boolean; /** The getting started guide was hidden (1.39.0). */ guideSeen?: boolean; /** The project folders opened last on this computer, newest first (at most 10; not synced). */ recentProjects?: string[]; /** When each project folder was last opened here (the Projects page; at most MAX_OPENED_AT, the newest; not synced). */ projectOpenedAt?: Record<string, string>; /** Folders, and `github:owner/repository` for another computer's projects, removed from the Projects page's list (files untouched; not synced). */ hiddenProjects?: string[];/** A task moved to Ready for review gets a branch, a commit, a push and a pull request on GitHub (1.39.0; on unless false). */ taskPullRequests?: boolean; /** A task's pull request is read every 2 minutes: failing checks go to its channel, passing checks, reviews, a merge or a close to the person (on unless false). */ watchPullRequests?: boolean; /** A merged task moves to Done and its managed worktree is removed when nothing would be lost (on unless false). */ autoCleanup?: boolean; /** Agents may list their project's tasks, add one to To do, and move one to Working or Ready for review with a note (1.38.0; on unless false). */ taskTools?: boolean; /** Agents get Trace's watch-and-listen skill for videos and recordings (1.102.0; on unless false). */ watchVideos?: boolean; /** Closing the window hides Trace and its channels keep running (1.34.0; on unless false). */ closeToTray?: boolean; /** Open Trace in the tray when you sign in (1.43.0; on unless false; this computer only). */ openAtLogin?: boolean; /** No sleep from being idle while plugged in and a phone, computer or assistant can reach this one (awake.ts; on unless false; this computer only). */ keepAwake?: boolean; /** Ask before Quit when other computers or phones would lose this computer (1.43.0; on unless false). */ quitWarning?: boolean; /** Terminal channels run in the background runner and keep running after Trace quits (1.36.0; on unless false; installed app only). */ backgroundRunner?: boolean; /** Claude Code and Codex chats, and Gemini CLI bots', run in the background runner too, and are taken up again by replaying their journal (off unless true; needs backgroundRunner; docs/background-runner.md, section 10). */ chatsInRunner?: boolean; syncDevices?: boolean;
  /** Desktop notifications (on unless false); daily budgets, counted across every synced computer (null or absent: none); the plan-limit share to warn at. */
  alerts?: boolean; dailyTokens?: number | null; dailyCost?: number | null; limitWarning?: number;
  /** The person's own Round Table presets (shared/table-seats.ts); the two built in are not kept here. */
  tablePresets?: import('./table-seats').TablePreset[] }
export type SyncedDocument = 'settings' | 'rules';
export interface SyncedComputer { id: string; name: string; updatedAt: string }
export interface DeviceSyncStatus { enabled: boolean; connected: boolean; machine: { id: string; name: string }; lastSync: string | null; error: string | null; computers: SyncedComputer[]; conflicts: { document: SyncedDocument; from: string; at: string }[]; rulesFrom: { name: string; at: string } | null;
  /**
   * Other computers sync through another folder of the same Drive (`directory` is the Drive folder to set here to join
   * them), so nothing reaches them from here or the other way. `switchHere`: this computer is the one to change, as
   * more computers use that folder (each computer works this out the same way, so only one side is asked to move).
   */
  elsewhere?: { directory: string; computers: string[]; switchHere: boolean } | null;
  /** Trace moved this computer's Drive folder by itself to join the others (once per folder; `from` is what it used before, to move back). */
  joined?: { directory: string; from: string; computers: string[]; at: string } | null }
/** `problem` says why the Drive folder cannot be used, in words a person can act on; null when it can. */
/** Where a project's notes may go. `here`: this computer keeps them out of Drive. `by`: the computer that says so on Drive, which every computer follows. */
export interface MemoryPlace { here: boolean; by: string | null; /** Drive has the project's folder: someone said yes to it. False: nobody has yet, so nothing goes there. Null: Drive cannot be read. */ chosen?: boolean | null }
/** A project the notice asks about: its key, and the name to show. */
export interface UndecidedProject { project: string; name: string }
/**
 * Encrypted notes on Google Drive. `on`: this computer's choice. `state`: `on` with the key here; `needs-key`: encrypted,
 * and the key is not here; `elsewhere`: off here while another computer encrypts; the last two stop the sync. `available`:
 * this computer can keep a key safely. `left`: projects still to be gone through, or null. `problem`: more on why it waits.
 */
export interface MemoryLock { on: boolean; state: 'off' | 'on' | 'needs-key' | 'elsewhere' | 'offline'; available: boolean; left: number | null; problem: string | null }
export interface DriveStatus { connected: boolean; problem?: string | null }
export interface RulesTargetReference { directory: string; claudeHash: string; codexHash: string }
export interface RulesTarget extends RulesTargetReference { applied: boolean; error?: string }
/** `pending`: these rules came from elsewhere (`from` when known: another computer, a restored backup) and wait for the person to approve them here; channels' starts do not apply them until then. */
export interface SharedRules { content: string; revision: string; directories: string[]; targets: RulesTarget[]; pending?: { from?: string; at: string } }
/**
 * A coding-hub-memory entry in a project's own settings; `key` and `root` are null when Trace did not write it, and
 * `current` says whether it uses this computer's notes folder and the folder's automatic key.
 */
export interface MemoryEntry { engine: CLIEngine; file: string; key: string | null; root: string | null; current: boolean }
/** A memory project on this computer (memory-projects). */
export interface MemoryProject { key: string; notes: number; latest: string }
/** A project another computer opened: its folder's name, its GitHub owner/repository, and that computer's name. */
export interface SyncedProject { name: string; repository: string; machine: string }
export type HubResponse = SyncedProject[] | Pick<PublishedCatalog, 'asOf' | 'claudeModels'> | import('./commit-refs').CommitStatus | MemoryProject[] | MemoryEntry[] | string[] | MemoryConflict[] | SharedRules | ConfigInventory | ToolCheck | MemoryNote[] | MemoryNote | UsageRecord[] | HubPreferences | DriveStatus | MemoryPlace | MemoryLock | UndecidedProject[] | { imported: number } | { left: number | null } | DeviceSyncStatus | string | { uploaded: number; downloaded: number } | null;
/** The most projects whose opening time is kept, and the most removed from the Projects page's list. */
export const MAX_OPENED_AT = 50; export const MAX_HIDDEN_PROJECTS = 100;
/** Until the person fills it in. Never a real folder's ID: this file is public. Not empty, which other versions' settings refuse. */
export const DEFAULT_DRIVE_FOLDER = 'not-set';
export const DEFAULT_PREFERENCES: HubPreferences = { folderId: DEFAULT_DRIVE_FOLDER, driveDirectory: 'G:\\My Drive\\Coding Hub', terminalFontSize: 13, terminalWebGL: false, automaticMemory: true, prices: [] };

/**
 * New tokens for a run: input not served from the prompt cache, plus output. This is what "tok" means everywhere in
 * Trace (tiles, status bar, today's total, Usage, budgets and Claude's session limit). Cache re-reads, which repeat the
 * whole conversation every turn and cost a fraction of new input, are shown separately. Codex's input already includes
 * its cached input; Claude's does not. Claude reports input it writes to the cache apart from `input`, but it is new
 * input all the same (often most of a turn's), so it is counted.
 */
export const freshInput = (usage: Pick<UsageRecord, 'engine' | 'input' | 'cached'> & { cacheWrite?: number }) => usage.engine === 'codex' ? Math.max(0, usage.input - usage.cached) : usage.input + (usage.cacheWrite ?? 0);
/** A computer's local calendar day, as `days` keys it: 2026-10-26. */
export const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export const newTokens = (usage: Pick<UsageRecord, 'engine' | 'input' | 'cached' | 'output'> & { cacheWrite?: number }) => freshInput(usage) + usage.output;
/** This computer's reported input + output tokens today (cache excluded) and cost, by local date. Cost is null when nothing is priced. */
export function todayTotals(records: UsageRecord[], now = new Date()) {
  const today = localDay(now); let tokens = 0; let cost: number | null = null;
  for (const record of records) {
    if (record.machine) continue;
    // Usage by day, where the run reports it; older records count on the day the run started.
    const started = new Date(record.timestamp);
    const day = record.days ? record.days[today] : !Number.isNaN(started.getTime()) && localDay(started) === today ? { tokens: newTokens(record), cost: record.cost } : undefined;
    if (!day) continue;
    tokens += day.tokens;
    if (day.cost !== null) cost = (cost ?? 0) + day.cost;
  }
  return { tokens, cost };
}
/** Today's new tokens on this computer from the CLIs' own logs, in Trace or not; `complete` is false while a long day is still being read. */
/** `gemini`: from 1.28, read from Gemini CLI's own conversation files (absent from an older Trace). `hermes`: Hermes Agent's, from its state.db (docs/hermes.md). */
export interface DayUsage { day: string; claude: number; codex: number; gemini?: number; hermes?: number; cost: number | null; complete: boolean;
  /** The other computers' totals for the same day, from what each published to the sync folder (DeviceSync.otherDays; after 1.70.3). */
  others?: DayElsewhere[] }
/** Another computer's new tokens and cost on a day, as it counts its own (DayUsage totals), published through device sync. */
export interface DayElsewhere { machine: string; tokens: number; cost: number | null; updatedAt: string }
/** The other computers' tokens and cost added up: cost null only when none of them has one. */
export const elsewhereTotal = (others: readonly Pick<DayElsewhere, 'tokens' | 'cost'>[] = []) => ({ tokens: others.reduce((sum, item) => sum + item.tokens, 0), cost: others.reduce<number | null>((sum, item) => item.cost === null ? sum : (sum ?? 0) + item.cost, null) });
/** How many local days of the CLIs' logs are kept: the Usage screen's longest window and the one before it. */
export const LOG_DAYS = 60;
/** One engine's usage on one day from the CLIs' logs; `input` is input outside the cache. */
export interface LogDay { input: number; output: number; cached: number; cacheWrite: number; cost: number | null;
  /** Hermes' tokens (input, cache writes and output) on the Claude subscription through Hermes: in its totals at no cost, drawing on the Claude plan's limits (docs/hermes.md, Cost). */
  claudePlan?: number }
export interface LogUsage { days: Record<string, { claude?: LogDay; codex?: LogDay; gemini?: LogDay; hermes?: LogDay }>; complete: boolean }
