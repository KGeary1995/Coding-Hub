import type { SettingsSectionId } from './settings-index';
import type { LinkedChatEvent, LinkedComputerEvent, RemoteControlRequest, RemoteResumeRequest, RemoteSide, ScheduledRunRequest } from './remote';
import type { BotRunRequest } from './bots';
import type { BotChatView } from './bot-chat';
import type { PlanLimits } from './plan-limits';
import type { ChatEnvelope, ChatRequest } from './chat';
import type { WorkbenchRequest, WorkbenchResponse } from './workbench';
import type { ScreenEvent, ScreenRequest, ScreenResponse } from './screen';
import type { CoachingRequest, CoachingResponse, LiveTip } from './coaching';
import type { AutoCheckStatus } from './auto-checks';
import type { UndoStatus } from './undo';
import type { PreviewEvent } from './app-preview';
import type { DesignRequest, DesignResponse } from './design';
import type { ProjectRequest, ProjectResponse } from './projects';
import type { AccountRequest, AccountResponse, AccountEvent } from './accounts';
import type { ChannelConfig, ChannelEngine, CLIEngine, LayoutBackup, SavedWorkspace, StorageInfo, SessionHistoryRun, RunLog, RepositoryContext, DirectoryListing, FilePreview, GitStatus, GitFileDiff, DiffArea, GitLog, GitCommitDetail, GitCommitFileDiff } from './types';
import type { ProjectCheckRequest, ProjectAudit, CheckResult } from './project-checks';
import type { ProjectToolsRequest, ProjectToolsResponse } from './project-tools';
import type { UpdateRequest, UpdateStatus } from './updates';
import type { HubRequest, HubResponse, UsageRecord } from './hub';
import type { AttentionKind } from './terminal-approval';
import type { PhoneUnreachable } from './phone-reach';

/** `rulesApplied`: a channel's start that failed after Trace had applied the shared rules to its folder (startSession). */
export interface HostError { code: string; message: string; rulesApplied?: RulesApplied }
export type HostResult<T> = { ok: true; value: T } | { ok: false; error: HostError };
export interface EngineInfo {
  engine: CLIEngine;
  available: boolean;
  executable: string | null;
  version: string | null;
  supportsResume?: boolean;
  /** Claude's --fork-session (with --resume): a side chat starts from a copy of the conversation. */
  supportsFork?: boolean;
  /** Claude's --prompt-suggestions (2.1.337 has it): a chat gets a suggested next message after each reply. */
  supportsPromptSuggestions?: boolean;
  supportsModel: boolean;
  supportsConfig: boolean;
  supportsCloud?: boolean;
  supportsCloudTasks?: boolean;
  supportsCloudTarget?: boolean;
  supportsNewCloudProject?: boolean;
  supportsNoDaemon: boolean;
  supportsSessionId?: boolean;
  supportsAppendSystemPrompt?: boolean;
  supportsMcpConfig?: boolean;
  supportsSettings?: boolean;
  /** Claude's --strict-mcp-config (only the --mcp-config servers) and --disable-slash-commands (no skills or commands): a bot keeps to its own (docs/bots.md, section 15). */
  supportsStrictMcpConfig?: boolean;
  supportsDisableSlashCommands?: boolean;
  /** Claude's --permission-mode and --allow-dangerously-skip-permissions; Codex's -a and -s. */
  supportsPermissions?: boolean;
  /** Claude's --chrome (Claude in Chrome). */
  supportsChrome?: boolean;
  supportsEffort?: boolean;
  authentication?: { state: 'authenticated' | 'not-authenticated' | 'unknown'; checkedAt: string; message: string };
  checkedAt?: string;
  error: string | null;
}
export interface StartSessionRequest {
  cloud?: import('./cloud-terminal').CloudTerminal;
  /** The Claude Code cloud session (its ID) a new chat goes on from. */ teleport?: string;
  docker?: 'terminal' | 'login' | 'offline';
  sessionId: string;
  cwd: string;
  config: ChannelConfig;
  cols: number;
  rows: number;
  /** A custom agent's first request, given as its `firstRequest.args` when its definition has them (docs/custom-agents.md). */
  firstRequest?: string;
}
export interface RunReference { sessionId: string; runId: string }
export interface RunningSession extends RunReference { docker?: true; cloud?: true; /** It goes on from a cloud session: that needs a folder without changes, so its shared rules are applied once it has begun. */ teleport?: true; accountProfileId?: string; pid: number; cwd: string; engine: ChannelEngine;
  /** The account and conversation the host started it with instead of the window's (a bot chat's: docs/bots.md, 15.5); absent fields: none. */
  imposed?: { accountProfileId?: string; resumeId?: string };
  /** The start request's `firstRequest` went to the program as arguments, so it is not typed after. */
  prompted?: true;
  /** A chat the background runner kept that could not be taken up: it was stopped and started again as this run, so a reply it was writing was cut off. */
  restarted?: true;
  /** Taken up from before an update: what that update brought to agents as they start, which this run goes on without (shared/new-at-start.ts). */
  missing?: string[] }
/**
 * The shared rules Trace applied by itself to a channel's folder as it started (rules.ts launchRules), or took out of it
 * once they were cleared (`removed`). Only in the start's reply (startSession), never in its events.
 */
export interface RulesApplied { directory: string; removed?: true }
/** A run of an agent (Claude Code, Codex, Gemini CLI or a custom agent), which history follows; Terminal channels never reach them. */
export type AgentRunningSession = RunningSession & { engine: CLIEngine | 'custom' };
/** A run of a built-in CLI, whose usage and memory files Trace reads. */
export type BuiltInRunningSession = RunningSession & { engine: CLIEngine };
export const isBuiltInRun = (run: AgentRunningSession): run is BuiltInRunningSession => run.engine !== 'custom';
/** A message for a terminal channel: typed in now, or held while the person has a half-typed line there (drafts.ts). */
export type MessageDelivery = 'sent' | 'held';
export type SessionEvent =
  | ({ type: 'started' } & RunningSession)
  /** `replay`: output a terminal wrote before Trace opened again, kept by the background runner; it is drawn, not saved again. */
  | ({ type: 'data'; data: string; replay?: true } & RunReference)
  | ({ type: 'exit'; diagnostic?: string; exitCode: number; signal?: number } & RunReference)
  | ({ type: 'error'; message: string } & RunReference)
  /** The CLI is waiting for the person (for example a permission prompt). Cleared by their next input. */
  /** `at` is when the host saw the request, so a later answer from a phone can be ordered against it. */
  /** `kind`: what it waits for (shared/terminal-approval.ts); missing from a Trace before 2026-12, taken for none known. */
  | ({ type: 'attention'; message: string; at: string; kind?: AttentionKind } & RunReference)
  /** The person typed into the CLI from a paired phone; clears a waiting prompt raised before `at`. */
  /** `finished`: the agent's turn ended (Claude Code's Stop hook), not just a tool. */
  | ({ type: 'answered'; at: string; finished?: true } & RunReference)
  /** A terminal agent's turn started (`open`) or ended, by the host's own check (PtyManager.midTurn): Working or Ready (1.72). */
  | ({ type: 'turn'; open: boolean } & RunReference)
  /** A Claude terminal run moved to another conversation (`/clear`, `/resume` inside it): the channel resumes that one now. */
  | ({ type: 'conversation'; conversationId: string } & RunReference);

/** Launch known engines, never renderer-supplied executables or shell commands. */
export interface CodingHubHost {
  /** The Windows build (19045, 26100…), or null on a Mac or when unknown: terminals tell xterm about ConPTY (windowsPty). */
  windowsBuild?: number | null;
  /** Whether the OS reports a screen reader (Electron's accessibility support), now and when it changes: terminals then build xterm's accessibility tree. Called at once with the latest value. */
  onScreenReader?(listener: (on: boolean) => void): () => void;
  /** Whether the window can be seen, now and when it changes: not while it is hidden or minimized or the computer is locked. The page cannot tell (`backgroundThrottling: false`). Called at once with the latest value. */
  onWindowShown?(listener: (shown: boolean) => void): () => void;
  workbench(request: WorkbenchRequest): Promise<HostResult<WorkbenchResponse>>;
  coaching(request: CoachingRequest): Promise<HostResult<CoachingResponse>>;
  /** Claude Design handoff import into a project; unused by the window until the planned Claude tab. */
  designs(request: DesignRequest): Promise<HostResult<DesignResponse>>;
  projects(request: ProjectRequest): Promise<HostResult<ProjectResponse>>;
  accounts(request: AccountRequest): Promise<HostResult<AccountResponse>>;
  onAccountEvent(listener: (event: AccountEvent) => void): () => void;
  projectChecks(request: ProjectCheckRequest): Promise<HostResult<ProjectAudit | CheckResult>>;
  projectTools(request: ProjectToolsRequest): Promise<HostResult<ProjectToolsResponse>>;
  updates(request: UpdateRequest): Promise<HostResult<UpdateStatus>>;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
  hub(request: HubRequest): Promise<HostResult<HubResponse>>;
  onUsage(listener: (usage: UsageRecord) => void): () => void;
  openRepository(request: { directory: string }): Promise<HostResult<RepositoryContext>>;
  closeRepository(request: { repositoryId: string }): Promise<HostResult<null>>;
  listDirectory(request: { repositoryId: string; path: string }): Promise<HostResult<DirectoryListing>>;
  readFile(request: { repositoryId: string; path: string }): Promise<HostResult<FilePreview>>;
  gitStatus(request: { repositoryId: string }): Promise<HostResult<GitStatus>>;
  gitDiff(request: { repositoryId: string; path: string; area: DiffArea }): Promise<HostResult<GitFileDiff>>;
  /** Changes → History: read-only, nothing here checks out, merges or rewrites. */
  gitLog(request: { repositoryId: string }): Promise<HostResult<GitLog>>;
  gitCommit(request: { repositoryId: string; sha: string }): Promise<HostResult<GitCommitDetail>>;
  gitCommitFile(request: { repositoryId: string; sha: string; path: string }): Promise<HostResult<GitCommitFileDiff>>;
  /** `removedChannels`: the hidden Gemini seats of Trace 1.20's hierarchy tables (`challenger`), dropped on load (shared/workspace-migration.ts). Gemini channels, chats and today's table seats stay. */
  /** `rootDirectory`: the saved project folder when that left no channel (`workspace` is null then). */
  /** `resume`: the channels running when Trace last quit, to start again (1.32.0). */
  loadWorkspace(): Promise<HostResult<{ workspace: SavedWorkspace | null; info: StorageInfo; removedChannels?: number; rootDirectory?: string; resume?: string[]; /** Chats among `resume` cut off mid-reply when Trace quit: asked to go on once started. */ interrupted?: string[]; /** Channels whose terminals the background runner kept running while Trace was closed: taken up, conversation or not. */ kept?: string[] }>>;
  saveWorkspace(workspace: SavedWorkspace): Promise<HostResult<null>>;
  /** While the saved workspace cannot be read: the newest automatic layout backup that reads (null when there is none). */
  layoutBackup(): Promise<HostResult<LayoutBackup | null>>;
  /** Restores it after the host asks the person (false when they cancel); the window then loads the workspace again. */
  restoreLayoutBackup(): Promise<HostResult<boolean>>;
  listHistory(): Promise<HostResult<SessionHistoryRun[]>>;
  readRunLog(request: { runId: string }): Promise<HostResult<RunLog>>;
  onStorageError(listener: (message: string) => void): () => void;
  /** The window's own health (a lost WebGL context, a long stall), for Settings' lifecycle diagnostics. */
  reportWindowHealth?(report: WindowHealthReport): Promise<HostResult<null>>;
  onWorkspaceFlush(listener: (requestId: string) => void): () => void;
  finishWorkspaceFlush(request: { requestId: string; workspace?: SavedWorkspace }): Promise<HostResult<null>>;
  pickDirectory(): Promise<string | null>;
  discoverEngines(): Promise<HostResult<EngineInfo[]>>;
  startSession(request: StartSessionRequest): Promise<HostResult<RunningSession & { rulesApplied?: RulesApplied }>>;
  writeSession(request: RunReference & { data: string }): Promise<HostResult<null>>;
  /**
   * Trace's own request typed into a terminal and sent (a task, a bot task routine's, the handoff request): 'held' while the
   * person has a half-typed line there, typed once they send or clear it (electron/services/cli/drafts.ts). `bracketed`:
   * the window's terminal says its program asked for bracketed paste.
   */
  submitSession(request: RunReference & { text: string; bracketed: boolean }): Promise<HostResult<MessageDelivery>>;
  resizeSession(request: RunReference & { cols: number; rows: number }): Promise<HostResult<null>>;
  /** The window drew this much of a run's output (flow control). */
  ackSession(request: RunReference & { bytes: number }): Promise<HostResult<null>>;
  /** The person focused a channel's tile: this computer's desktop leads that channel's size again (1.35.2). */
  focusChannel(request: { sessionId: string }): Promise<HostResult<null>>;
  /**
   * The channels this window shows as Replied (all of them, each time they change), for phones and linked computers; with
   * them those its tiles show Ready (`ready`) and with a hierarchy plan at review (`review`), so those show the same (1.72).
   */
  channelsDone(request: { sessionIds: string[]; ready?: string[]; review?: string[]; finished?: string[]; /** Chats a side question can be asked of, and the side chats open, by their chat. */ asides?: string[]; sides?: Record<string, RemoteSide> }): Promise<HostResult<null>>;
  /** A phone or a linked computer looked at a channel: its Done clears here too. */
  onChannelSeen(listener: (sessionId: string) => void): () => void;
  stopSession(request: RunReference): Promise<HostResult<null>>;
  onSessionEvent(listener: (event: SessionEvent) => void): () => void;
  clipboardImage(): Promise<HostResult<ClipboardImage | null>>;
  /** Puts text on the clipboard: what a full-screen CLI copied when the person selected text in it. */
  copyText(text: string): Promise<HostResult<null>>;
  onLinkedEvent(listener: (event: LinkedComputerEvent) => void): () => void;
  /** Linked computers' chat channels, for their tabs: live events, and recent ones when a tab opens. */
  onLinkedChatEvent(listener: (event: LinkedChatEvent) => void): () => void;
  /** A linked computer's screen: its connection, the bytes both ways, and its saved sign-in. */
  screen(request: ScreenRequest): Promise<HostResult<ScreenResponse>>;
  onScreenEvent(listener: (event: ScreenEvent) => void): () => void;
  onCoachingEvent(listener: (tip: LiveTip) => void): () => void;
  onAutoCheckEvent(listener: (status: AutoCheckStatus) => void): () => void;
  /** Undo last turn changed for a channel (a snapshot, an undo or a redo). */
  onUndoEvent(listener: (status: UndoStatus) => void): () => void;
  /** App preview (1.39.0): a channel printed a dev server's address, its run ended, or the open preview loaded or stopped. */
  onPreviewEvent(listener: (event: PreviewEvent) => void): () => void;
  /** Whether the window is on the computer's own screen (Electron's Display.internal); null where Electron cannot tell. */
  builtInScreen(): Promise<HostResult<boolean | null>>;
  /** Work in the window that is not saved (its name, as Shared rules), or null: closing the window or quitting Trace asks first. */
  unsavedWork(name: string | null): Promise<HostResult<void>>;
  /** What builtInScreen() answers, again each time the window moves to another display or the displays change. */
  onBuiltInScreen(listener: (internal: boolean | null) => void): () => void;
  /** The Tasks board changed outside the window (an agent's task tools, a plugin): read it again. */
  onTasksChanged(listener: () => void): () => void;
  /** What the Trace connector's assistants ask for, or whether it is on, changed: read `connector-status` again. */
  onConnectorChanged(listener: () => void): () => void;
  /** Paired phones and linked computers cannot reach this computer any more (why), or can again (null). */
  onPhoneReach(listener: (problem: PhoneUnreachable | null) => void): () => void;
  /** A desktop notification was clicked: open what it is about. */
  onAlertClick(listener: (target: AlertTarget) => void): () => void;
  /** A chat channel: send a message (with images), answer an approval, or interrupt the reply. */
  chat(request: ChatRequest): Promise<HostResult<{ path: string } | null>>;
  onChatEvent(listener: (envelope: ChatEnvelope) => void): () => void;
  /** A linked computer asks this window to start, stop or restart a channel, or add one; answer with finishRemoteControl. */
  onRemoteControl(listener: (request: RemoteControlRequest) => void): () => void;
  /** A phone allowed to start agents resumes a CLI conversation here in a new channel; answer with finishRemoteControl. */
  onRemoteResume(listener: (request: RemoteResumeRequest) => void): () => void;
  /** A bot task routine's run is due (scheduled jobs' until they became routines): open and start its channel here, answer with finishRemoteControl, then send its task. */
  onScheduledRun(listener: (request: ScheduledRunRequest) => void): () => void;
  /**
   * A bot routine's message for the bot's chat (docs/bots.md, section 4): open the chat if it must, then send it, or
   * answer `held` while the person writes there, it replies or it waits on an approval; answer with finishRemoteControl.
   */
  onBotRun(listener: (request: BotRunRequest) => void): () => void;
  /** Bots or their runs changed on the host: the Bots page reads them again. */
  onBotsChanged(listener: () => void): () => void;
  /** Bots' chats the host runs on the Bots page (docs/bots.md, section 22) changed: the whole list each time. */
  onBotChats(listener: (chats: BotChatView[]) => void): () => void;
  /** Plan limits read again by the host on its own (Hermes' readings once a Hermes chat's gateway is up): the status bar shows them. */
  onPlanLimitsChanged(listener: (limits: PlanLimits[]) => void): () => void;
  finishRemoteControl(result: { requestId: string; error?: string; held?: true }): Promise<HostResult<null>>;
  /** The local path of a file dropped on the page, or '' when it has none. */
  pathForFile(file: File): string;
}
/** An image on the system clipboard, as PNG data URLs: a small one for the strip and one capped at 2000px to enlarge. */
export interface ClipboardImage { thumbnail: string; full: string; width: number; height: number; hasText: boolean }
/** The most a CLI can put on the clipboard at once. */
export const COPY_LIMIT = 1024 * 1024;
/** A copied image up to this size is shown as it was copied; a bigger one is scaled down (and encoded) first. */
export const CLIPBOARD_PREVIEW_LIMIT = 8 * 1024 * 1024;
/**
 * The type a copied image can be shown with as it is, without encoding it again on the main process: PNG or JPEG
 * (which a linked computer can also read) within CLIPBOARD_PREVIEW_LIMIT. Null when it must be re-encoded.
 */
export function clipboardPreviewType(type: string, bytes: number): 'image/png' | 'image/jpeg' | null {
  const name = type.toLowerCase().split(';')[0].trim();
  return (name === 'image/png' || name === 'image/jpeg') && bytes > 0 && bytes <= CLIPBOARD_PREVIEW_LIMIT ? name : null;
}
/** What a desktop notification opens: a channel here, another computer's tab, or Usage. */
/** `section`: where in Settings an alert about a setting opens (Phone and computers for screen sharing and sync); `bot`: the bot the Bots page opens at (its chat needs you). */
export type AlertTarget = { sessionId: string } | { computerId: string; /** Its channel there. */ channel?: string } | { view: 'usage' | 'settings' | 'skills' | 'tasks' | 'bots'; section?: SettingsSectionId; bot?: string };
/** What the window reports about itself (windowHealthSchema): `ms` is how long a task or stall took, `detail` a short label. */
export interface WindowHealthReport { kind: 'long-task' | 'stall' | 'context-lost' | 'context-restored'; ms?: number; detail?: string }
export const IPC_CHANNELS = {
  workbench: 'coding-hub:workbench',
  coaching: 'coding-hub:coaching',
  designs: 'coding-hub:designs',
  projects: 'coding-hub:projects',
  accounts: 'coding-hub:accounts',
  accountEvent: 'coding-hub:account-event',
  projectChecks: 'coding-hub:project-checks',
  projectTools: 'coding-hub:project-tools',
  updates: 'coding-hub:updates',
  updateStatus: 'coding-hub:update-status',
  screenReader: 'coding-hub:screen-reader',
  windowShown: 'coding-hub:window-shown',
  hub: 'coding-hub:hub',
  usage: 'coding-hub:usage',
  openRepository: 'coding-hub:open-repository',
  closeRepository: 'coding-hub:close-repository',
  listDirectory: 'coding-hub:list-directory',
  readFile: 'coding-hub:read-file',
  gitStatus: 'coding-hub:git-status',
  gitDiff: 'coding-hub:git-diff',
  gitLog: 'coding-hub:git-log',
  gitCommit: 'coding-hub:git-commit',
  gitCommitFile: 'coding-hub:git-commit-file',
  loadWorkspace: 'coding-hub:load-workspace',
  saveWorkspace: 'coding-hub:save-workspace',
  layoutBackup: 'coding-hub:layout-backup',
  restoreLayoutBackup: 'coding-hub:restore-layout-backup',
  listHistory: 'coding-hub:list-history',
  readRunLog: 'coding-hub:read-run-log',
  storageError: 'coding-hub:storage-error',
  windowHealth: 'coding-hub:window-health',
  workspaceFlush: 'coding-hub:workspace-flush',
  finishWorkspaceFlush: 'coding-hub:finish-workspace-flush',
  pickDirectory: 'coding-hub:pick-directory',
  discoverEngines: 'coding-hub:discover-engines',
  startSession: 'coding-hub:start-session',
  writeSession: 'coding-hub:write-session',
  submitSession: 'coding-hub:submit-session',
  resizeSession: 'coding-hub:resize-session',
  ackSession: 'coding-hub:ack-session',
  focusChannel: 'coding-hub:focus-channel',
  channelsDone: 'coding-hub:channels-done',
  channelSeen: 'coding-hub:channel-seen',
  stopSession: 'coding-hub:stop-session',
  sessionEvent: 'coding-hub:session-event',
  clipboardImage: 'coding-hub:clipboard-image',
  copyText: 'coding-hub:copy-text',
  linkedEvent: 'coding-hub:linked-event',
  linkedChatEvent: 'coding-hub:linked-chat-event',
  screen: 'coding-hub:screen',
  screenEvent: 'coding-hub:screen-event',
  coachingEvent: 'coding-hub:coaching-event',
  autoCheckEvent: 'coding-hub:auto-check-event',
  undoEvent: 'coding-hub:undo-event',
  previewEvent: 'coding-hub:preview-event',
  builtInScreen: 'coding-hub:built-in-screen',
  unsavedWork: 'coding-hub:unsaved-work',
  builtInScreenEvent: 'coding-hub:built-in-screen-event',
  tasksChanged: 'coding-hub:tasks-changed',
  connectorChanged: 'coding-hub:connector-changed',
  phoneReach: 'coding-hub:phone-reach',
  alertClick: 'coding-hub:alert-click',
  chat: 'coding-hub:chat',
  chatEvent: 'coding-hub:chat-event',
  remoteControl: 'coding-hub:remote-control',
  finishRemoteControl: 'coding-hub:finish-remote-control',
  remoteResume: 'coding-hub:remote-resume',
  scheduledRun: 'coding-hub:scheduled-run',
  botRun: 'coding-hub:bot-run',
  botsChanged: 'coding-hub:bots-changed',
  botChats: 'coding-hub:bot-chats',
  planLimitsChanged: 'coding-hub:plan-limits-changed',
} as const;
