import './services/bots/managed-accounts';
import { managedMode } from '../shared/team-ops';
import { fitWindow } from './window-size';
import { asksBeforeQuit, unattended, unsavedNote as unsavedWorkNote } from './services/updates/unsaved-work';
import { redactDiagnostic } from '../shared/productivity';
import { Workflows } from './services/workbench/workflows';
import { Delivery } from './services/workbench/delivery';
import { TaskPullRequests } from './services/workbench/task-pr';
import { gh, PullRequestWatch, readFailure, readPullRequest } from './services/workbench/pr-watch';
import { processUsage } from './services/bots/team-health';
import { writeGhCheck } from './services/bots/gh-check';
import { BotService, type BotHost, type SealedSpawn } from './services/bots/service';
import { BotChats, exitReason, type BotChatsHost, type Bound } from './services/bots/chats';
import { SendAsMe } from './services/bots/send-as-me';
import { DiscordService } from './services/bots/discord/service';
import type { TalkHost } from './services/bots/discord/talk';
import { LocalHookServer } from './services/bots/local-hook';
import { BOT_HOOK_PORT, botMemoryKey } from '../shared/bots';
import { GitHubWatch } from './services/bots/github';
import { liveNotes } from '../shared/bot-learning';
import { SleepWatch, sleepTold, type SleepTold } from '../shared/awake-time';
import type { MemoryNote, DayUsage as DayUsageTotals, UsageRecord } from '../shared/hub';
import { phoneTaskFields, remoteBots, remoteObjectives, channelFactsMemo, remoteUsagePeriod, runBotAction, runBotRoom } from './services/remote/phone-data';
import { remoteBotRuns, remoteBotSettings, runBotManage, skillManageSchema } from './services/remote/bot-manage';
import { MAX_ROOM_TEXT } from '../shared/bot-room';
import { botAsks } from '../shared/bot-teams';
import { withBotApps, withBotPrompt } from './services/bots/launch';
import { withClaudeOwn, withCodexOwn } from './services/bots/isolate';
import { sealedRun } from './services/bots/sealed-run';
import { inspectAccount } from './services/cli/account-connections';
import { ChildProcess, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { Diagnostics } from './services/workbench/diagnostics';
import { NativeSessions } from './services/workbench/native-sessions';
import { Backups, DELETE_DETAIL, RESTORE_DETAIL, activateRestore, resolveStorageRoot } from './services/workbench/backups';
import { HUB_READS, workbenchWrite } from './services/workbench/backup-gate';
import { Verification, verificationDetail } from './services/workbench/verification';
import { Tasks } from './services/workbench/tasks';
import { migrateScheduledJobs } from './services/bots/jobs-migration';
import { Experiments } from './services/workbench/experiments';
import { z } from 'zod';
import { CoachingService } from './services/coaching/service';
import { LiveCoach } from './services/coaching/live';
import { HandoffImport } from './services/design/handoff';
import { agentModels, type ModelSources } from './services/cli/agent-models';
import { nameAccount, type AccountLabel, type AccountLabels } from '../shared/accounts';
import type { ChannelConfig, ChannelEngine, CustomChannelConfig } from '../shared/types';
import { ALL_ENGINES_ON, BUILT_IN_ENGINES, engineOffRefusal, enginesInUse } from '../shared/engine-use';
import { REMOTE_PORT, type ChannelControl, type ChannelTranscript, type LinkedTraceStatus, type LinkedUpdateAnswer, type RemoteChannelChange, type RemoteChannelSettings, type RemoteProject, type RemoteResumeRequest, type RemoteStart, type RemoteStartModels, type ScheduledRunRequest } from '../shared/remote';
import type { BotChatRequest, BotData } from '../shared/bots';
import { CLAUDE_MODELS, modelChoices } from '../shared/model-name';
import type { NativeResume, Task, TaskDetail, TaskSent } from '../shared/workbench';
import { ProjectSetup } from './services/repository/project-setup';
import { AccountLoginManager } from './services/cli/account-login-manager';
import { autoUpdater as squirrel, app, shell, nativeImage, clipboard, ClipboardItem, BrowserWindow, dialog, ipcMain, Menu, Tray, webContents, crashReporter, powerMonitor, powerSaveBlocker, safeStorage, Notification, screen, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import { ProjectChecks } from './services/repository/project-checks';
import { WorktreeService } from './services/repository/worktrees';
import { TableCopies, tableCopySchema } from './services/repository/table-copies';
import { WorktreeSetup } from './services/repository/worktree-setup';
import { autoUpdater } from 'electron-updater';
import { dropHiddenStart, noteHiddenStart, takeUpdateStart, UpdateService, updatesEnabled } from './services/updates/update-service';
import { pathToFileURL } from 'node:url';
import os, { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { chatHistory, chatText, resumedHistory, taskHistory, writtenReplies } from './services/chat/transcript';
import { thumbnails } from './services/chat/thumbnails';
import { cancelHermesTurns, HermesTurnLedger, onGatewayUp, watchHermesSession } from './services/chat/hermes-gateway';
import { forWindow } from './services/remote/chat-replay';
import { isSideChat, isSideConfig } from '../shared/chat';
import { macScreenLock } from './services/remote/screen-lock';
import { POWERSHELL, windowsPowerShellEnv } from './services/remote/screen-input';
import { clipboardPreviewType, COPY_LIMIT, IPC_CHANNELS, type AgentRunningSession, type HostResult, type SessionEvent } from '../shared/ipc';
import { adoptLoginShellPath, discoverEngine, findExecutable, freshHostEnvironment, hostEnvironment } from './services/cli/discovery';
import { AgentUpdates } from './services/cli/agent-updates';
import { geminiConversations, geminiConversationSince, geminiHome, geminiPermissions, geminiSubagents } from './services/cli/gemini-conversations';
import { HubError } from './services/cli/engine-adapter';
import { agentSandbox, sandboxBusy } from './services/cli/agent-sandbox';
import { cloudDestination, type CloudTerminal } from '../shared/cloud-terminal';
import { CloudSessionService } from './services/cloud/service';
import { conptyOptions, nodePty } from './services/cli/native-pty';
import { LaunchError, LaunchRules } from './services/hub/launch-rules';
import { phoneSettings, withPhoneSettings } from '../shared/phone-settings';
import { ClaudeProfiles } from './services/cli/claude-profiles';
import { HOST_OWNER, isWithinDirectory, PtyManager } from './services/cli/pty-manager';
import { AttentionServer, CODEX_ATTENTION_CONFIG, claudeAttentionSettings, ownStatusLine, supportsHttpHooks, supportsSessionHook, systemCurl, withLoopbackNoProxy } from './services/cli/attention';
import { ModelCatalog } from './services/cli/model-catalog';
import { WorkspaceStorage } from './services/storage/workspace-storage';
import { saveResume, takeResume } from './services/storage/resume-list';
import { BackgroundRunner } from './services/runner/background';
import { Jobs } from './services/runner/jobs';
import { readPorts, runnerOutlivesUpdate, runnerPlace, SERVER_SCRIPTS, writePorts } from './services/runner/kit';
import { ChannelTools } from './services/cli/channel-tools';
import { Drafts, type MessageDelivery } from './services/cli/drafts';
import { EventHooks } from './services/workbench/event-hooks';
import { AutoChecks } from './services/workbench/auto-checks';
import { saveDueChecks, takeDueChecks } from './services/workbench/due-checks';
import { claudeLookOnlyRules, claudeMemoryRules, claudeSafeRules, geminiSafeSettings, LOOK_ONLY_TOOLS } from '../shared/safe-actions';
import { talksFromDiscord } from '../shared/bot-discord';
import { UndoNotes } from './services/chat/undo-notes';
import { heldInput as heldFailure, TurnGate, TurnSnapshots } from './services/repository/turn-snapshots';
import { PreviewOffers } from './services/workbench/preview-offers';
import { AppPreview } from './services/workbench/app-preview';
import { EditorBridge, installVSCodeExtension, vscodeStatus } from './services/editor/editor-bridge';
import { Plugins, type PluginContext } from './services/plugins/plugins';
import { PluginApi } from './services/plugins/plugin-api';
import type { PluginEventName } from '../shared/plugins';
import { SystemMonitor, type Tracked } from './services/workbench/system-health';
import { gpuCrashWindows, HostHealth, mainStalls, pruneCrashDumps, timed } from './services/storage/host-health';
import { warmProcessList } from './services/cli/windows-tree';
import { clearAttachments, saveAttachment } from './services/chat/attachments';
import { chatImage, chatRequestSchema, finishWorkspaceFlushSchema, MAX_CHANNELS, openLinkSchema, permissionLevel, resizeSessionSchema, submitSessionSchema, webLink, windowHealthSchema } from '../shared/schemas';
import { DOWNLOADS_URL } from '../shared/updates';
import { RepositoryFiles } from './services/repository/filesystem';
import { RepositoryGit } from './services/repository/git';
import { HubService } from './services/hub/service';
import { BUILT_IN_PRESETS } from '../shared/table-seats';
import { remoteTableOpenSchema } from '../shared/remote-tables-schema';
import { listTable, startedSeats, type RemoteTableAgent, type RemoteTableOpen, type RemoteTables } from '../shared/remote-tables';
import { asideSchema, botActionSchema, channelChangeSchema, phoneSettingsSchema, RemoteServer, undoSchema } from './services/remote/remote-server';
import { folderKey, inRepository, MAX_REMOTE_PROJECTS, projectName } from './services/remote/project-folders';
import { RemoteCopies } from './services/remote/remote-copies';
import { remoteGuard } from './services/remote/remote-guard';
import { RemoteWork, parseWork } from './services/remote/remote-work';
import { serveFailure, serveRemote, stopServing, tailnetAddresses, tailscalePeers, tailscaleRunner, tailscaleState, type TailscaleError } from './services/remote/tailscale';
import { INPUT_TIMEOUT, LinkedComputers, sideSchema, siblingOrigin, tailnetOf } from './services/remote/linked-computers';
import { connectorAccount, connectorAccounts, connectorBot, connectorChannels } from './services/connector/channels';
import { Connector, decideSchema } from './services/connector/connector';
import { KeepAwake } from './services/awake';
import { redactOutgoing } from './services/bots/threats';
import { openTraceScreen, ScreenSharing, screenHost, type SecretCipher } from './services/remote/screen-sharing';
import { linkedHere, localScreenToken, saveStartEnabled, serviceWanted, shareEnabled, startEnabled } from './services/remote/screen-service-server';
import { bundleOf, MacStartAgent, macServiceScript, traceAnswers } from './services/remote/mac-start-agent';
import { restartRefusal, updateRefusal, type RemoteGate } from './services/updates/remote-update';
import { channelsThroughUpdate, heldList, heldText, holdsBackup, updateHolds, type UpdateHolds, type Work } from './services/updates/update-holds';
import { UpdateRestart } from './services/updates/update-restart';
import { dropControlNote, dropStartNote, saveControlNote, takeControlNote } from './services/remote/trace-control-note';
import { hiddenStartWindow, relaunchArgs } from './relaunch-args';
import { closingQuits, holdsQuit, neverHeldBack, quitOutcome } from './quit-plan';
import { FirstOpening, shownWatch } from './window-shown';
import { CHANNEL_TOOL_SECONDS, codexChannelToolsArgs } from './services/hub/channel-address';
import { ScreenShare } from './services/remote/screen-share';
import { MAX_DISPLAYS, SCREEN_PORT, SCREEN_SERVICE_PATH, SCREEN_SERVICE_PORT, type TraceStartStatus } from '../shared/screen';
import { PlanLimitsService } from './services/hub/plan-limits';
import { DayUsage } from './services/hub/day-usage';
import { hermesConversations, hermesHome } from './services/hub/hermes-usage';
import { HERMES_ID } from '../shared/hermes';
import { STRATA_ID } from '../shared/strata';
import { prepareStrata, strataAddress, strataModel } from './services/agents/strata';
import { load, save } from './services/workbench/local-store';
import { isNewerVersion, latestMacRelease, startMacUpdate } from './services/updates/mac-script-update';
import { LinkedAlerts } from './services/remote/linked-alerts';
import { usageAlerts, type DesktopAlert } from './services/alerts';
import { firstKey, KeyAsks } from './services/hub/key-asks';
import { channelName, DEFAULT_TITLES } from '../shared/channel-name';
import { hiddenSeatIds } from '../shared/table-seats';
import { TelemetryService, totalTokens } from './services/hub/telemetry';
import { AutoMemory, codexInstructions, projectMemoryKey } from './services/hub/auto-memory';
import { claudeSkillRules, skillFolder, skillNote } from './services/hub/skills';
import { missingFrom } from '../shared/new-at-start';
import { GEMINI_PLUGIN, GEMINI_TOOL_RULES, geminiConfigRoot, geminiPluginOff, installGeminiPlugin, repointGeminiPlugins } from './services/hub/gemini-plugin';
import { setBackupRoot } from './services/hub/file-backups';
import { isAgentConfig, isBuiltInAgent, isChatRun } from '../shared/types';
import { CustomAgents } from './services/agents/agents';
import { buildAcpLaunch, buildCustomLaunch, serversInArguments, takesTools, type McpServer } from './services/agents/launch';
import { AGENT_ID } from '../shared/agent-definition';
import { isBuiltInRun, type BuiltInRunningSession } from '../shared/ipc';
/** The screen smoke tests serve a stand-in screen on loopback (source runs only): a linked computer's, and this one's for a phone. */
const testScreen = !app.isPackaged && process.env.CODING_HUB_TEST_SCREEN_PORT ? Number(process.env.CODING_HUB_TEST_SCREEN_PORT) : null;

const storageBase = process.env.CODING_HUB_STORAGE_DIR ? path.resolve(process.env.CODING_HUB_STORAGE_DIR) : path.join(homedir(), '.coding-hub');
// The app installed as "AI Coding Hub" before it was renamed Trace; its Electron profile (window and display settings,
// a restored data folder) stays in the folder that name gave it, so the rename loses nothing.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'AI Coding Hub'));
// Its name in the Mac's menu bar (About Trace, Hide Trace, Quit Trace): Electron otherwise takes package.json's name,
// ai-coding-hub, which stays as it is (AGENTS.md). After the profile's path, which keeps the old name.
app.setName('Trace');
/**
 * A source run on a Mac with HOME pointed elsewhere (the smoke tests and tours keep a throwaway home): macOS looks for the
 * keychain under that HOME, finds none and asks the person to reset theirs ("Keychain Not Found"). A mock keychain instead.
 */
if (process.platform === 'darwin' && !app.isPackaged && homedir() !== os.userInfo().homedir) app.commandLine.appendSwitch('use-mock-keychain');
const profileRoot = app.commandLine.getSwitchValue('user-data-dir') || app.getPath('userData');
const storageRoot = resolveStorageRoot(storageBase, profileRoot);
/** Files sent for a chat (chat/attachments.ts): in the profile, so no backup or sync carries them. */
const attachmentRoot = path.join(profileRoot, 'attachments');
/** The system's encryption (DPAPI on Windows, the Keychain on a Mac) for secrets Trace keeps: screen-sharing passwords, outgoing webhooks' signing secrets. */
/** This computer's tailnet's addresses as last read for bots' webhooks, and when. */
let tailnetRead: { at: number; addresses: string[] | null } | null = null;
const systemCipher: SecretCipher = { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text).toString('base64'), decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')) };
// Backups of configuration and instruction files Trace edits go here, never beside the file.
setBackupRoot(storageRoot);
let hostHealth: HostHealth | null = null;
let systemHealth: SystemMonitor | null = null;
process.on('uncaughtExceptionMonitor', (_error, origin) => hostHealth?.record('host-uncaught-exception', origin));
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit') return;
  hostHealth?.record('child-process-gone', `${details.type}: ${details.reason}`, details.exitCode);
  // With a GPU crash, each window's state, to tell a black window from one that was hidden, minimized or behind another.
  if (details.type === 'GPU') hostHealth?.record('gpu-crash-windows', gpuCrashWindows(BrowserWindow.getAllWindows()));
  // Also in the stall list, which channel starts cannot push out: a GPU restart can look like a short freeze.
  if (details.type === 'GPU') hostHealth?.stall('gpu', 'gpu-gone', null, details.reason);
});
let workflows: Workflows | null = null;
let delivery: Delivery | null = null;
/** Pull requests for tasks ready for review (1.39.0): built with Delivery, below. */
let taskPullRequests: TaskPullRequests | null = null;
let verification: Verification | null = null;
let backups: Backups | null = null;
let worktrees: WorktreeService | null = null;
let worktreeSetup: WorktreeSetup | null = null; let tableCopies: TableCopies | null = null; let remoteCopies: RemoteCopies | null = null;
const production = process.argv.includes('--production') || app.isPackaged;
let window: BrowserWindow | null = null;
let quitting = false;
let updateRestart = false;
/** Sets and ends `updateRestart`: the steps before an update's restart, and the ways it is called off. */
const restartForUpdate = new UpdateRestart({
  platform: process.platform, get restarting() { return updateRestart; }, set restarting(value) { updateRestart = value; }, quitting: () => quitting,
  pause: () => autoChecks.pause(), resume: () => autoChecks.resume(),
  saveWorkspace: async () => { if (!workspaceLoaded) return null; await flushWorkspace(); return lastFlushSucceeded; },
  drain: async () => {
    // The installer closes Trace about two seconds after it starts and then ends it by force, so nothing slow may be
    // left for quitting: memory summaries of sessions that just ended are saved now, while Trace is still running.
    await autoMemory?.drain(10000)?.catch(() => hostHealth?.record('shutdown-stop-failed'));
    // Then those summaries (and other notes still on their way) reach Drive for the other computers.
    await hub?.drain(5000)?.catch(() => hostHealth?.record('shutdown-stop-failed'));
  },
  stopKept: () => { stopChannelsOnQuit = true; }, clear: () => { stopChannelsOnQuit = false; dropControlNote(storageRoot); },
  ready: () => updates?.installCalledOff(), record: () => hostHealth?.record('update-restart-overdue'),
});
/** A linked computer started the Mac install script here: it quits Trace once its download checks out. */
let scriptUpdate = false;
/** Jobs the install script would cut off do not start while it downloads; everything else keeps working. */
function refuseDuringScriptUpdate() { if (scriptUpdate) throw new HubError('UPDATE_RUNNING', 'Trace is installing an update another computer started. It restarts in a minute or two; try again then.'); }
/** Changes to Trace's own data (settings, rules, memory, tasks), from the window or a phone, wait out a backup copying it and an update restart. */
function refuseDataWrite() {
  if (backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation before changing settings, memory or tasks.');
  if (updateRestart) throw new HubError('HOST_CLOSING', 'Trace is restarting to install an update. Try again once it has opened.');
}
let lastFlushSucceeded = false;
let updates: UpdateService | null = null;
let projectChecks: ProjectChecks | null = null;
let storage: WorkspaceStorage | null = null;
let hub: HubService | null = null;
let remote: RemoteServer | null = null;
let linked: LinkedComputers | null = null;
let screens: ScreenSharing | null = null;
let connector: Connector | null = null;
/** What agents in channels would send a bot as the person, waiting for them (docs/bots.md, section 26). */
let sendAsMe: SendAsMe | null = null;
let cloudSessions: CloudSessionService | null = null;
let screenShare: ScreenShare | null = null;
/** Start/stop requests from linked computers, waiting for the desktop window to carry them out. */
const pendingControls = new Map<string, { resolve: (held?: 'held') => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
let autoMemory: AutoMemory | null = null;
/** The window that owns each run, so a token limit stops the run even when that window is not the current one. */
const runOwners = new Map<string, number>();
/** Small copies of a chat message's images, decoded and redrawn by Electron (chat/thumbnails.ts). */
const pictureThumbnails = (images: readonly { data: string }[]) => thumbnails((bytes) => nativeImage.createFromBuffer(bytes), images);
/** Whether anything an update or backup would cut off is running: channels, sign-ins and the other long jobs (set once they exist). */
async function confirmSandbox(owner: number, detail: string) {
  const parent = window;
  if (!parent || parent.isDestroyed() || parent.webContents.id !== owner || updateRestart || backups?.busy) return false;
  const choice = await dialog.showMessageBox(parent, { type: 'question', title: 'Docker sandbox', message: 'Run in this local Docker sandbox?',
    detail, buttons: ['Cancel', 'Run in Docker'], defaultId: 0, cancelId: 0 });
  return choice.response === 1 && !parent.isDestroyed() && !updateRestart && !backups?.busy;
}
/** Asked before anything starts in the cloud, from the sidebar or as a terminal, for each agent: what is sent leaves this computer. `goes`: where to, and the task. */
async function confirmCloudStart({ engine, directory, profileId, goes, uploads, note, terminal }: { engine: CloudTerminal['engine']; directory: string; profileId?: string; goes: string; uploads: boolean; note?: string; terminal?: true }): Promise<boolean> {
  const parent = window; if (!parent || parent.isDestroyed() || updateRestart) return false;
  const provider = engine === 'claude' ? 'Claude Code' : engine === 'codex' ? 'Codex' : 'Antigravity'; const account = channelAccount({ engine, accountProfileId: profileId })?.name ?? (profileId || 'Default account');
  const detail = [`${provider} · ${account}\nLocal folder: ${directory}`, goes, ...(note ? [note] : []),
    ...(uploads ? ['Claude may upload this repository, including uncommitted tracked changes. The task is passed on the command line.'] : []),
    `The provider controls remote access, billing and permissions. ${terminal ? 'Stopping the terminal may leave the cloud task running.' : 'It goes on there with this computer off.'}`].join('\n\n');
  const { response } = await dialog.showMessageBox(parent, { type: 'question', title: terminal ? 'Cloud terminal' : 'Cloud session', message: terminal ? `Open ${provider} in the cloud?` : `Start ${provider} in the cloud?`, detail, buttons: ['Cancel', terminal ? 'Open cloud terminal' : 'Start in the cloud'], defaultId: 0, cancelId: 0 });
  return response === 1 && !parent.isDestroyed() && !updateRestart;
}
/** What holds an update back here (update-holds.ts), or null; only the channels, until the jobs exist. */
let updateHeld = (): UpdateHolds | null => { const channels = heldChannels(false); return channels.length ? { channels, work: [] } : null; };
/** The channels an update or restart would cut off, by the name the person knows: a tile's number and title, or a bot's chat. `kept`: those in the background runner run on. */
const heldChannels = (kept: boolean) => manager.updateBlockers(kept, preference((saved) => saved.resumeOnStart !== false, true)).map(({ sessionId, starting }) => { const bot = botChats?.nameOf(sessionId); return { name: bot ? `${bot.name}’s chat` : channelLabel(sessionId), starting }; });
/** As an error, before something that must not go on while it is held. */
function refuseHeld(holds: UpdateHolds | null, where: 'here' | 'there') { if (holds) throw new HubError('ACTIVE_SESSIONS', heldText(holds, where)); }
/**
 * Whether the channels the background runner keeps go on running through an update here (runnerOutlivesUpdate): Windows,
 * and a Mac unless Trace or the runner runs from App Translocation.
 */
const keptThroughUpdate = () => Boolean(background) && runnerOutlivesUpdate(process.platform, [process.execPath, ...(background instanceof BackgroundRunner ? background.programs : [])]);
/** What holds back a restart or update a linked computer asks for (remote-update.ts); everything, until the jobs exist. */
let remoteGate = (): RemoteGate => ({ keptStop: false, closing: true, blocked: null, kept: 0 });
/** A linked computer restarted Trace: it starts again once quit (in the tray when its window was not showing). Kept Trace open: cleared. */
let restartAfterQuit: { hidden: boolean } | null = null;
/** Started by Windows' installer after the person's own quit (takeUpdateStart 'quiet'): in the tray, or minimized with no tray icon. */
let quietStart = false;
/** What another computer did to Trace before this start ("Restarted from Laptop."), for the window once shown; then null. */
let controlNotice: string | null = null;
/** The channels an install on quit did not start again (startedHidden), which the notice about them offers to start. */
let notStarted: ReturnType<typeof takeResume> | null = null;
/** Pairings a restore that became active could not carry over (yet) at this start, for the same notice. */
let restoreNotice: string | null = null;
/** A Mac's LaunchAgent for Let my other computers start Trace here (mac-start-agent.ts); null elsewhere and in source runs. */
let macStart: MacStartAgent | null = null;
let storageFailure = 'Local storage is unavailable. Check access to ~/.coding-hub.';
let workspaceLoaded = false;
let pendingFlush: { requestId: string; owner: number; resolve: () => void; promise: Promise<void> } | null = null;
const rendererFile = path.join(__dirname, '../../dist/index.html');
const claudeProfiles = new ClaudeProfiles(storageRoot);
/** Whether this Mac build was signed with a Developer ID, so it may update itself (`traceMacUpdates`, electron-builder.cjs). */
const macUpdates = () => { try { return (JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { traceMacUpdates?: unknown }).traceMacUpdates === true; } catch { return false; } };
/** Whose account each Claude channel runs on, for phones and linked computers. Read again at most every 30 s. */
let labelCache: { at: number; value: AccountLabels } | null = null;
const accountLabels = () => {
  if (!labelCache || Date.now() - labelCache.at > 30000) { let value: AccountLabels = { default: null, profiles: {} }; try { value = claudeProfiles.labels(); } catch { /* No profile registry: no names. */ } labelCache = { at: Date.now(), value }; }
  return labelCache.value;
};
const channelAccount = (config: { engine: string; accountProfileId?: string }): AccountLabel | undefined => config.engine !== 'claude' && !config.accountProfileId ? undefined : (config.accountProfileId ? accountLabels().profiles[config.accountProfileId] : accountLabels().default) ?? undefined;
const accountError = (error: string, run: { engine: string; accountProfileId?: string }) => nameAccount(error, run.engine, run.accountProfileId, channelAccount(run)?.name);
/** The CLI data folders used for history and daily totals, without inspecting sign-ins. */
function namedHomes(provider: 'gemini' | 'hermes') {
  const registry = claudeProfiles.forProvider(provider);
  try { return registry.list().map(({ id }) => ({ id, home: provider === 'gemini' ? geminiAccountHome(id) : registry.directory(id) })); } catch { return []; }
}
const dayUsage = new DayUsage(() => [{ engine: 'claude' as const, root: process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude') }, { engine: 'codex' as const, root: process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex') }, ...(() => { try { return claudeProfiles.all().flatMap((profile) => { const engine = profile.provider ?? 'claude'; return engine === 'claude' || engine === 'codex' ? [{ engine, root: claudeProfiles.forProvider(engine).directory(profile.id) }] : []; }); } catch { return []; } })()], () => hub?.preferences().prices ?? [], undefined, path.join(storageRoot, 'day-usage.json'),
  // Gemini CLI's own conversation files: its terminal channels' and Round Table seats' usage. Hermes Agent's state.db
  // (docs/hermes.md), only once its ready-made agent is added and turned on here.
  () => geminiHome(), () => hermesInUse() ? hermesHome() : null, namedHomes);
/** Whether Hermes Agent (the ready-made custom agent `hermes`) is added and turned on here: only then does Trace read its files or run it by itself. */
function hermesInUse() { try { return Boolean(customAgents?.looks().some((look) => look.id === HERMES_ID)); } catch { return false; } }
/** Hermes Agent's program as the person confirmed it, or null when it is not in use here: plan limits and Accounts run this one, not whichever hermes PATH finds. */
const hermesProgram = async (env: Record<string, string>) => hermesInUse() && customAgents ? (await customAgents.launchable(HERMES_ID, env)).executable : null;
/** Hermes chat turns under way, kept on disk so a turn Trace could not stop is stopped in Hermes' gateway when it next starts (chat/hermes-gateway.ts). */
const hermesTurns = (profile?: string) => new HermesTurnLedger(path.join(profile ? claudeProfiles.forProvider('hermes').directory(profile) : storageRoot, 'hermes-turns.json'));
const hermesEnvironment = async (profile?: string) => { const base = await freshHostEnvironment(); return profile ? claudeProfiles.forProvider('hermes').environment(base, profile) : base; };
/** Stops these Hermes sessions' turns in its gateway with the confirmed program; once the gateway could be asked, they leave the list. */
function cancelHermes(ids: string[], profile?: string) {
  void (async () => { const env = await hermesEnvironment(profile); const program = await hermesProgram(env).catch(() => null); if (!program) return; if (await cancelHermesTurns(program, env, ids)) hermesTurns(profile).ended(ids); })().catch(() => hostHealth?.record('hermes-cancel-failed'));
}
/** The Hermes chat sessions open here, watched in Hermes' gateway (docs/hermes.md, Gateway viewer); the newest is what plan limits ask Nous' account usage for. */
const hermesWatched = new Set<string>();
/** A Hermes chat's session watched in its gateway with the confirmed program, until the chat ends. */
function watchHermes(sessionId: string, listener: (type: string, payload: Record<string, unknown>) => void, profile?: string) {
  let closed = false; let handle: { close(): void } | null = null; if (!profile) { hermesWatched.delete(sessionId); hermesWatched.add(sessionId); }
  // Its first stats say the gateway is up: Nous Portal's plan is read then, not at the next five minutes (the gateway is never started for it).
  const relay = onGatewayUp(listener, () => { if (!closed) void planLimits.refreshHermes().then((limits) => sendToRenderer(IPC_CHANNELS.planLimitsChanged, limits), () => {}); });
  void (async () => { const env = await hermesEnvironment(profile); const program = await hermesProgram(env).catch(() => null); if (!program || closed) return; handle = watchHermesSession(program, env, sessionId, relay); })().catch(() => hostHealth?.record('hermes-watch-failed'));
  return { close() { closed = true; if (!profile) hermesWatched.delete(sessionId); handle?.close(); } };
}
const geminiAccountHome = (id?: string) => id ? path.join(claudeProfiles.forProvider('gemini').directory(id), '.gemini', 'antigravity-cli') : geminiHome();
const planLimits = new PlanLimitsService(() => claudeProfiles.all(), (base, id, provider) => claudeProfiles.forProvider(provider ?? 'claude').environment(base, id), undefined, undefined, () => claudeProfiles.labels().default?.name ?? null, () => engineUse(), hermesProgram, () => [...hermesWatched].at(-1) ?? null, undefined, hermesInUse, (limits) => sendToRenderer(IPC_CHANNELS.planLimitsChanged, limits));
const accounts = new AccountLoginManager((owner, event) => { if (event.type === 'exit') planLimits.forget(event.provider, event.profileId); sendToRenderer(IPC_CHANNELS.accountEvent, event, owner); }, { onEventError: () => hostHealth?.record('login-event-delivery-failed'), engines: () => engineUse(), hermes: hermesProgram, profiles: claudeProfiles, profileInUse: (id) => manager.usesProfile(id), refuseUpdating: (engine) => agentUpdates?.refuse(engine), openGuide: (url) => shell.openExternal(url) });
// Live coaching's reviews run in its coaching folder; their sessions are kept so their usage counts, but are not history.
const nativeSessions = new NativeSessions(claudeProfiles, [path.join(storageRoot, 'coaching')]);
// Hermes Agent's sessions in Session history (docs/hermes.md), only once its agent is turned on here.
nativeSessions.hermes = () => hermesInUse() ? [...hermesConversations(hermesHome()), ...namedHomes('hermes').flatMap(({ id, home }) => hermesConversations(home).map((item) => ({ ...item, profileId: id })))] : [];
const modelCatalog = new ModelCatalog({ clientVersion: app.getVersion(), profile: (engine, env, id) => claudeProfiles.forProvider(engine).environment(env, id) });
const repositoryFiles = new RepositoryFiles();
const repositoryGit = new RepositoryGit(repositoryFiles);
// Claude Code reports permission prompts to this loopback endpoint; see services/cli/attention.ts.
// SessionStart says which conversation a run is in: telemetry follows it there, then tells the window (see onConversation).
/**
 * Channel tools (1.33.0): agents may list, read, message and wait for other channels, only while the person has turned
 * that on. A Round Table counts as its lead's channel, and a message to it goes to the table; to a chat it goes in as a chat
 * message, to a terminal as a line.
 */
/** This computer's channels in order, a Round Table counted as its lead's (for the channel tools and plugins). */
function channelList() { const running = new Map(manager.running().map((run) => [run.sessionId, run])); return workspaceChannels().filter((session) => !session.seatedAt).map((session, index) => ({ channel: index + 1, sessionId: session.id, name: session.title, engine: session.engine, running: running.has(session.id), waiting: null, folder: running.get(session.id)?.cwd ?? null })); }
/** The agent a channel runs, by name: a custom agent's own (docs/custom-agents.md), else the engine's. */
function agentName(sessionId: string, engine: ChannelEngine): string { return (engine === 'custom' ? workspaceChannels().find((session) => session.id === sessionId)?.agent?.name : undefined) ?? DEFAULT_TITLES[engine] ?? engine; }
/** A channel's last `count` replies, from its CLI's own conversation, as text; the end of each, `longest` characters at most. */
function channelReplies(sessionId: string, count: number, longest = 8000) { return (channelTranscript(sessionId)?.messages ?? []).flatMap((message) => message.role === 'assistant' ? [message.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n').trim()] : []).filter(Boolean).slice(-count).map((text) => text.slice(-longest)); }
/** Types a message into a running channel: a chat gets it as a message (a Round Table's lead passes it to the table), a terminal as a line. */
async function typeIntoChannel(sessionId: string, text: string, bracketed?: boolean) {
  const run = manager.running().find((item) => item.sessionId === sessionId); if (!run) throw new HubError('CHANNEL_TOOLS_STOPPED', 'That channel is not running.');
  // A Round Table's lead passes it to the table, as a message typed there does (1.33.2; before, the lead alone got it).
  // A turn starts: its snapshot first (turnGate), then the message.
  if (workspaceChannels().find((session) => session.id === sessionId)?.chat) await turnGate.deliver(sessionId, true, () => manager.chatRemote({ action: manager.leadsTable(run.runId) ? 'table-send' : 'send', sessionId, runId: run.runId, text, images: [] })); else await turnGate.deliver(sessionId, true, () => manager.submitRemote({ sessionId, runId: run.runId }, text, bracketed));
}
/**
 * Hold while typing: what the person types in a terminal channel (the window or a phone) is followed here, and a message
 * for a channel where they have an unsent draft waits until it is sent or cleared, or 60 s after their last key
 * (services/cli/drafts.ts). A chat channel has its own message box, so nothing typed there is mixed and it gets no draft.
 */
const drafts: Drafts = new Drafts({ deliver: (sessionId, text, bracketed) => typeIntoChannel(sessionId, text, bracketed), ready: (sessionId): boolean => !channelTools.waitingOf(sessionId),
  // Checked live 2026-12-05: Ctrl+C empties Claude Code's and Codex's input line; Gemini CLI keeps it (drafts.ts).
  interruptClears: (sessionId) => { const engine = manager.running().find((run) => run.sessionId === sessionId)?.engine; return engine === 'claude' || engine === 'codex'; } });
/** A message from an agent, a plugin or Trace's checks: typed in now, or 'held' while the person is typing there. */
function sendToChannel(sessionId: string, text: string, dropped?: (reason: string) => void): Promise<MessageDelivery> { return drafts.send(sessionId, text, dropped); }
/** What a plugin action is about (docs/plugins.md, section 3): the project, the channel it was asked on, its folder and branch. */
function pluginContext(sessionId?: string, repository?: string): PluginContext {
  const channel = sessionId ? channelList().find((item) => item.sessionId === sessionId) : undefined; const folder = repository ?? channel?.folder ?? storage?.load()?.rootDirectory ?? null;
  let branch: string | null = null; if (folder) try { branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: folder, encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { /* Not a Git folder. */ }
  return { project: storage?.load()?.rootDirectory ?? null, channel: channel?.channel ?? null, channelName: channel?.name ?? null, folder, branch };
}
/**
 * The `trace` helper's launcher (TRACE_CLI): a small script that runs trace-cli.js with Trace's own runtime, so a plugin
 * written as a shell or PowerShell script can call the plugin API in one line. Written again at each start.
 */
function writeTraceCli(folder: string) {
  const cli = path.join(__dirname, 'services', 'plugins', 'trace-cli.js');
  const file = path.join(folder, process.platform === 'win32' ? 'trace.cmd' : 'trace');
  const text = process.platform === 'win32' ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${cli}" %*\r\n` : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${cli}" "$@"\n`;
  // Storage that cannot be written (Trace then runs without it) leaves plugins without the helper, not Trace unstarted.
  try { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o755 }); } catch { hostHealth?.record('trace-cli-unwritable'); }
  return file;
}
const channelTools = new ChannelTools({
  enabled: () => { try { return hub?.preferences().channelTools === true; } catch { return false; } },
  channels: () => channelList(),
  sessionOf: (runId) => manager.running().find((run) => run.runId === runId)?.sessionId ?? null,
  replies: (sessionId, count) => channelReplies(sessionId, count),
  send: (sessionId, text, dropped) => sendToChannel(sessionId, text, dropped), heldFor: (sessionId) => drafts.reason(sessionId),
  limits: (sessionId) => connector?.limits(workspaceChannels().find((session) => session.id === sessionId)?.seatedAt ?? sessionId) ?? null,
  botLimits: (sessionId) => { const reaches = connector?.botLimits(sessionId); return reaches ? (bot, build) => reaches(connectorBot(bot, bots?.teams.teamFolder(bot) ?? null, bots?.profileOf(bot) ?? null, accountLabels()), build) : null; },
});
/** Automatic project checks (1.38.0): the project's own checks after an agent's turn changes files; a failure goes back to that agent. */
const autoChecks = new AutoChecks({
  enabled: () => { try { return hub?.preferences().autoChecks !== false; } catch { return false; } },
  canMessage: (sessionId) => { const channel = channelList().find((item) => item.sessionId === sessionId); return Boolean(channel?.running && !channelTools.waitingOf(sessionId)); },
  send: async (sessionId, text) => { await sendToChannel(sessionId, text); },
  publish: (status) => { sendToRenderer(IPC_CHANNELS.autoCheckEvent, status); },
  // For the next start, as Trace closes. A quit before the workspace loaded leaves the last list, which was not read yet.
  save: (due) => { if (workspaceLoaded) try { saveDueChecks(storageRoot, due); } catch { hostHealth?.record('due-checks-failed'); } },
  // Where channels share a folder, which one's turn changed the files: told by Undo's snapshots before and after it.
  turnChanged: async (sessionId, folder, since, landed) => { const own = workspaceChannels().find((session) => session.id === sessionId); return own ? turnSnapshots.turnChanged(own, folder, since, landed) : null; },
});
/**
 * App preview (1.39.0): dev-server addresses any channel prints (Claude Code, Codex, Gemini or a terminal), and the page
 * that shows one beside the channels. The window may show only what is offered here.
 */
const previewOffers = new PreviewOffers();
const appPreview = new AppPreview(() => window, (sessionId, port, status) => { sendToRenderer(IPC_CHANNELS.previewEvent, { type: 'status', sessionId, port, status }); });
/** A run's output and end, for the app preview: a new address is offered to the window and phones, an ended run's taken back. */
function previewEvent(event: SessionEvent) {
  if (event.type === 'data') {
    const found = previewOffers.data(event.sessionId, event.runId, event.data); if (!found.length) return;
    for (const { address, fresh } of found) sendToRenderer(IPC_CHANNELS.previewEvent, { type: 'found', offer: { sessionId: event.sessionId, port: address.port, url: address.url }, fresh });
    remote?.channelsChanged();
  } else if (event.type === 'exit') { appPreview.ended(event.sessionId); if (previewOffers.exit(event.sessionId, event.runId)) { sendToRenderer(IPC_CHANNELS.previewEvent, { type: 'gone', sessionId: event.sessionId }); remote?.channelsChanged(); } }
}
/** The VS Code extension's way in (1.38.0): it lists the running agent channels and sends one the code selected there. */
const editorBridge = new EditorBridge({
  channels: () => channelList().filter((channel) => channel.running && channel.engine !== 'shell').map((channel) => ({ channel: channel.channel, sessionId: channel.sessionId, name: channel.name, engine: agentName(channel.sessionId, channel.engine as ChannelEngine), waiting: Boolean(channelTools.waitingOf(channel.sessionId)) })),
  // The person's own selection, sent from their editor: typed in at once, as before (not held like an agent's message).
  send: (sessionId, text) => typeIntoChannel(sessionId, text),
});
/** Undo last turn (1.39.0): hidden snapshots of each agent channel's files before its turns, put back from its tile. */
const turnSnapshots = new TurnSnapshots({ publish: (status) => { sendToRenderer(IPC_CHANNELS.undoEvent, status); }, midTurn: (sessionId) => manager.midTurn(sessionId) });
/**
 * A turn's start (the person's chat message, Enter in a terminal, an agent's typed message) waits for Undo's snapshot
 * of the files, at most 3 s, so the snapshot is taken before the agent gets it. A seat's turn counts only as its table's.
 */
const turnGate = new TurnGate({
  snapshot: (sessionId) => {
    const own = workspaceChannels().find((session) => session.id === sessionId); if (!own || own.seatedAt || own.engine === 'shell') return null;
    const folder = manager.running().find((run) => run.sessionId === sessionId)?.cwd; return folder ? turnSnapshots.turnStarting(own, folder) : null;
  },
  notStarted: (sessionId) => turnSnapshots.turnNotStarted(sessionId),
  problem: (kind) => hostHealth?.record(kind === 'slow' ? 'turn-snapshot-slow' : 'turn-snapshot-failed'),
});
/** What a chat's agent is told with the next message after Undo or Redo, whichever device it comes from. */
const undoNotes = new UndoNotes();
/** heldInput (turn-snapshots.ts), its failure kept in the health record. */
const heldInput = (held: void | Promise<void>) => heldFailure(held, () => { hostHealth?.record('held-input-failed'); });
/** Chat requests that start a turn. */
const startsTurn = (request: unknown) => {
  const value = request as { action?: unknown; allow?: unknown; requestId?: unknown } | null;
  return value?.action === 'send' || value?.action === 'table-send' || (value?.action === 'answer' && value.allow === true && typeof value.requestId === 'string' && value.requestId.startsWith('codex-async-'));
};
/** Passes an agent channel's start and turn ends to the automatic checks and Undo last turn, by its folder; a seat's turn counts only as its table's. */
function checkEvent(event: 'started' | 'turn-ended', sessionId: string) {
  try {
    const channels = workspaceChannels(); const own = channels.find((session) => session.id === sessionId); if (!own || own.seatedAt || own.engine === 'shell') return;
    const running = manager.running().find((run) => run.sessionId === sessionId); if (!running || running.docker || running.cloud) return;
    const folder = running.cwd; if (!folder) return;
    void (event === 'started' ? turnSnapshots.started(own, folder) : turnSnapshots.turnEnded(own, folder)).catch(() => hostHealth?.record('turn-snapshot-failed'));
    if (event === 'started') void autoChecks.started(folder); else autoChecks.turnEnded(sessionId, folder);
  } catch { hostHealth?.record('auto-checks-failed'); }
}
/** Event hooks (1.33.1): built once storage is known, below; until then events run none. */
let eventHooks: EventHooks | null = null;
/** Trace plugins (1.35.0, docs/plugins.md) and their API: built once storage is known, below. */
let plugins: Plugins | null = null; let pluginApi: PluginApi | null = null;
/** Runs the person's event hooks for a channel's event, named as the window names it. Seats count as their table's channel. */
function hookEvent(event: 'needs-you' | 'turn-ended' | 'failed' | 'started' | 'stopped', sessionId: string, message: string) {
  if (!eventHooks && !plugins) return;
  try {
    const channels = workspaceChannels(); const own = channels.find((session) => session.id === sessionId); const lead = own?.seatedAt ? channels.find((session) => session.id === own.seatedAt) : own;
    const shown = channels.filter((session) => !session.seatedAt); const index = lead ? shown.indexOf(lead) : -1;
    // A bot's chat on the Bots page (docs/bots.md, section 22) is no channel: the person's event hooks run for it as for any chat, named by
    // its bot with channel number 0 (as a hook's Test); plugins' channel events are about channels, and are not sent for it.
    if (index < 0) { const bot = botChats?.nameOf(sessionId); if (bot && (event === 'needs-you' || event === 'turn-ended' || event === 'failed')) eventHooks?.fire(event, sessionId, { channel: 0, name: bot.name, message, folder: manager.running().find((run) => run.sessionId === sessionId)?.cwd ?? null }); return; }
    // A seat's turn ending says nothing about the table's work: only its lead's (or an approval or failure) is passed on.
    if (event === 'turn-ended' && own?.seatedAt) return;
    const folder = manager.running().find((run) => run.sessionId === lead!.id)?.cwd ?? null;
    if (event === 'needs-you' || event === 'turn-ended' || event === 'failed') eventHooks?.fire(event, lead!.id, { channel: index + 1, name: lead!.title, message, folder });
    // A seat starting or stopping is its table's business: only the lead's is passed on to plugins.
    if ((event === 'started' || event === 'stopped') && own?.seatedAt) return;
    plugins?.fire(`channel.${event}` as PluginEventName, lead!.id, { project: storage?.load()?.rootDirectory ?? null, channel: index + 1, channelName: lead!.title, folder, message });
  } catch { hostHealth?.record('event-hook-failed'); }
}
/**
 * The background runner (docs/background-runner.md): terminal channels run in it, so they keep running after Trace quits
 * or fails, and Trace takes them up again when it opens. On in the installed app unless turned off in Settings;
 * CODING_HUB_RUNNER=1 turns it on for a source run or a smoke test, CODING_HUB_NO_RUNNER=1 off.
 */
let background: BackgroundRunner | null = null;
/**
 * A setting read where a preferences file that fails its schema must not stop the work (loading the workspace, starting a
 * channel, an update): its default instead, and the problem said once.
 */
let preferencesNoticed = false;
/**
 * The shared rules check of a channel's start (launch-rules.ts): the saved rules applied to its folder first when the
 * setting allows it. Unreadable or invalid preferences (preference's fallback, null) apply nothing.
 */
/** Chats that went on from a cloud session and have not answered yet, by run: their folder gets the shared rules then. */
const teleported = new Map<string, { sessionId: string; cwd: string }>();
const launchRules = new LaunchRules(() => hub?.rules, () => preference((saved) => saved, null));
function preference<T>(read: (preferences: ReturnType<HubService['preferences']>) => T, fallback: T): T {
  if (!hub) return fallback;
  try { return read(hub.preferences()); }
  catch { if (!preferencesNoticed) { preferencesNoticed = true; hostHealth?.record('preferences-unreadable'); reportStorageError('Trace’s saved settings could not be read, so it is using its default settings for now.'); } return fallback; }
}
/** The built-in engines used on this computer (Settings → Agents; shared/engine-use.ts). */
function engineUse() { return preference((saved) => enginesInUse(saved), ALL_ENGINES_ON); }
function runnerOn() { if (process.env.CODING_HUB_NO_RUNNER) return false; return process.env.CODING_HUB_RUNNER === '1' || (app.isPackaged && preference((saved) => saved.backgroundRunner !== false, true)); }
/** What Trace's MCP servers run with: on Windows the background runner's kit, which an update does not stop (background.ts). */
function serverProgram() { return runner()?.serverProgram() ?? process.execPath; }
/**
 * The script of one of Trace's MCP servers as a launch names it: on Windows this Trace's copy in that kit, since the
 * installer removes the install folder and writes it again while it updates (kit.ts ensureServers); else its own.
 */
function serverScript(name: keyof typeof SERVER_SCRIPTS) { return runner()?.serverScripts()?.[name] ?? path.join(__dirname, 'services', 'hub', SERVER_SCRIPTS[name]); }
function runner() { if (!runnerOn()) return null; if (!background) { background = new BackgroundRunner(storageRoot, app.getAppPath(), process.execPath); background.meta = (meta) => ({ attention: attention.token(meta.session.runId), tools: channelTools.token(meta.session.runId), trace: app.getVersion() }); background.onProblem = (message) => reportStorageError(message); background.onKits = (kits) => { repointGeminiPlugins(geminiPrograms(), [geminiPluginRoot(), ...claudeProfiles.forProvider('gemini').list().map((profile) => geminiPluginRoot(profile.id))], kits, watchSkill()); }; } return background; }
/**
 * Windows job objects for the channels Trace runs itself (chats, and terminals with the runner off), through the same
 * helper as the runner's (dist-electron/native/trace-jobs.exe), started the first time a channel starts.
 */
let ownJobs: Jobs | null = null;
const jobs = () => ownJobs ??= new Jobs(path.join(app.getAppPath(), 'dist-electron', 'native', 'trace-jobs.exe'), (message) => hostHealth?.record('job-helper', message.slice(0, 200)));
const savedPorts = () => readPorts(runnerPlace(storageRoot));
function savePorts() { try { writePorts(runnerPlace(storageRoot), { attention: attention.listening, tools: channelTools.listening }); } catch { hostHealth?.record('runner-ports-unsaved'); } }
/** The tray's Stop all channels and quit: the runner's channels stop too, instead of running on, and so do the bot routines it holds (docs/bots.md, section 4.4). Cleared when that quit is called off (quitAborted), so a later ordinary quit keeps them. */
let stopChannelsOnQuit = false;
/** The channel-tools MCP server's private file for each run (Claude's settings file, Codex's address file; a custom agent's is one or the other), removed when the run ends. A run taken up after a restart is listed again (onAdopted). */
const channelToolFiles = new Map<string, string>();
/** The skill Trace gives every agent (hub/skills.ts), unless Settings → Agents turned it off; read at each launch. */
const watchSkill = () => preference((saved) => saved.watchVideos !== false, true) ? skillFolder() : null;
const watchNote = () => { const folder = watchSkill(); return folder ? skillNote(folder) : null; };
/**
 * Trace's agy plugin (gemini-plugin.ts), written or pointed at this Trace before each Gemini launch. False when it could
 * not be, or the person turned it off in agy: the channel then starts without shared memory and channel tools, said once.
 */
const geminiNoticed = new Set<string>();
const geminiPluginRoot = (profile?: string) => profile ? path.join(claudeProfiles.forProvider('gemini').directory(profile), '.gemini', 'config') : geminiConfigRoot();
/** Its two servers, as Claude Code's and Codex's launches name them: on Windows the runner kit's, which an update leaves alone. */
const geminiPrograms = () => ({ executable: serverProgram(), memoryServer: serverScript('memory'), channelServer: serverScript('channels') });
function geminiPluginReady(profile?: string): boolean {
  const root = geminiPluginRoot(profile);
  const say = (id: string, message: string) => { if (geminiNoticed.has(id)) return; geminiNoticed.add(id); reportStorageError(message); };
  try { installGeminiPlugin(geminiPrograms(), root, watchSkill()); }
  catch (error) { hostHealth?.record('gemini-plugin-failed'); say('failed', `Gemini channels start without shared memory and channel tools: Trace could not write its plugin for Gemini in ${path.join(root, 'plugins', GEMINI_PLUGIN)}${error instanceof HubError ? ` (${error.message})` : ''}. Check that this folder can be written, then start the channel again.`); return false; }
  if (geminiPluginOff(root)) { say('off', 'Gemini channels start without shared memory and channel tools, because Trace’s plugin is turned off in Gemini. Run agy plugin enable trace to turn it back on.'); return false; }
  return true;
}
const attention = new AttentionServer((runId, message, kind) => manager.notifyAttention(runId, message, kind), (runId, finished) => manager.notifyResolved(runId, finished), (runId, conversationId) => hub?.telemetry?.follow(runId, conversationId), (runId, size) => hub?.telemetry?.setContextWindow(runId, size));
// Each session event is labelled for the stall record (host-health.ts): saving output and ending runs happen here.
const manager = new PtyManager((owner, event) => timed(`session-${event.type}`, () => {
  if (event.type === 'started') hostHealth?.record('cli-started', event.engine);
  if (event.type === 'exit') hostHealth?.record('cli-exited', null, event.exitCode);
  try {
    // A replay is what the background runner kept for a channel taken up again: its log has it already, or it was
    // printed while Trace was closed, which is not saved (it cannot be told from what the log has).
    if (event.type === 'data' && !event.replay) storage?.append(event.runId, event.data);
    if (event.type === 'exit') storage?.endRun(event.runId, event.exitCode);
  } catch { reportStorageError('Session output could not be saved. Live terminal output remains available.'); }
  if (event.type === 'exit') { attention.unregister(event.runId); runOwners.delete(event.runId); const file = channelToolFiles.get(event.runId); if (file) { channelToolFiles.delete(event.runId); fs.rm(file, { force: true }, () => {}); } }
  try { channelTools.onSessionEvent(event); } catch { hostHealth?.record('channel-tools-event-failed'); }
  // A stopped channel drops the messages held for it; an approval answered lets them go.
  if (event.type === 'exit') drafts.ended(event.sessionId); else if (event.type === 'answered' || event.type === 'started') drafts.retry(event.sessionId);
  turnSnapshots.activity(event);
  if (event.type === 'started' || event.type === 'exit') try { updateTray(); } catch { hostHealth?.record('tray-unavailable'); }
  // A side chat is no channel: its approvals, turns and end are not the person's hooks' or checks' business.
  if (isSideChat(event.sessionId)) { /* Its panel shows them. */ }
  else if (event.type === 'attention') hookEvent('needs-you', event.sessionId, event.message);
  else if (event.type === 'answered' && event.finished) { hookEvent('turn-ended', event.sessionId, 'The agent ended its turn.'); checkEvent('turn-ended', event.sessionId); }
  else if (event.type === 'exit' && event.diagnostic) hookEvent('failed', event.sessionId, event.diagnostic);
  if (isSideChat(event.sessionId)) { /* As above. */ }
  else if (event.type === 'started') { hookEvent('started', event.sessionId, 'The channel started.'); checkEvent('started', event.sessionId); }
  else if (event.type === 'exit') hookEvent('stopped', event.sessionId, event.diagnostic ?? 'The channel stopped.');
  // A Gemini CLI terminal names its conversation as it quits (pty-manager): its usage is read from that conversation's
  // file, before the run is ended below. For any other run this is nothing new to telemetry.
  if (event.type === 'conversation') try { hub?.telemetry?.setGeminiConversation(event.runId, event.conversationId); } catch { hostHealth?.record('telemetry-read-failed'); }
  if (event.type === 'exit') {
    // Telemetry's last read of the run can be what finds a short run's transcript, so the summary waits for it.
    const transcript = hub?.telemetry?.transcript(event.runId) ?? null;
    const ended = hub?.telemetry ? hub.telemetry.end(event.runId).catch(() => { hostHealth?.record('telemetry-finalization-failed'); reportStorageError('Usage recording could not finish for this run. The CLI exit is still reported.'); return transcript; }) : Promise.resolve(null);
    void autoMemory?.finish(event.runId, ended).catch(() => hostHealth?.record('auto-memory-summary-failed'));
  }
  // A bot's chat the host runs (docs/bots.md, section 22) first: its list reaches the window before the event itself, so the
  // window knows the run as a bot's chat (and starts its thread) before any of its chat events.
  let botChat = false; try { botChat = Boolean(botChats?.sessionEvent(event)); } catch { hostHealth?.record('bot-chats-event-failed'); }
  // Phones and linked computers show channels: a side chat, which lives in its chat's panel here, is not one.
  try { if (!isSideChat(event.sessionId)) remote?.onSessionEvent(event); } catch { hostHealth?.record('remote-event-failed'); }
  sendToRenderer(IPC_CHANNELS.sessionEvent, event, windowOf(owner));
  try { previewEvent(event); } catch { hostHealth?.record('app-preview-failed'); }
  // After the window has the event: naming the channel reads the saved workspace, which can fail, and a failed alert
  // must not leave a stopped channel showing as running.
  try {
    // A bot's chat on the Bots page is named by its bot, and its alert opens the Bots page at that bot (it has no channel to jump to).
    const bot = botChat ? botChats?.nameOf(event.sessionId) ?? null : null; const label = bot ? bot.name : channelLabel(event.sessionId); const target = bot ? { view: 'bots' as const, bot: bot.botId } : { sessionId: event.sessionId };
    if (event.type === 'attention' && !isSideChat(event.sessionId)) {
      const alert = () => desktopAlert({ title: label + ' needs you', body: event.message, target });
      // The permission card follows attention synchronously. Hold only the exact request assigned to a lead.
      if (bot && event.kind === 'permission') queueMicrotask(() => {
        const pending = () => botChats?.pendingAt(event.sessionId, event.runId, event.at);
        const request = pending();
        const review = request && bots?.fileReviews.reviewing(event.sessionId, event.runId, request);
        if (!review) return alert();
        void review.then(() => { if (pending() === request) alert(); });
      });
      else alert();
    }
    if (event.type === 'exit' && event.exitCode !== 0 && event.diagnostic && !isSideChat(event.sessionId)) desktopAlert({ title: bot ? `${bot.name}’s chat stopped with an error` : `${label} stopped with an error`, body: bot ? exitReason(event.diagnostic) : event.diagnostic.split('\n')[0], target });
  } catch { hostHealth?.record('desktop-alert-failed'); }
}), {
  ...(process.platform === 'win32' ? { jobs: { add: (pid: number) => jobs().add(pid), kill: (pid: number) => jobs().kill(pid), drop: (pid: number) => jobs().drop(pid) } } : {}),
  held: { spawn: (file, args, options, meta) => runner()?.spawn(file, args, options, meta) ?? Promise.reject(new Error('The background runner is off.')), take: (sessionId) => runner()?.take(sessionId) ?? Promise.resolve(null),
    // Chats only in a runner that keeps notes (background.ts).
    spawnChat: (file, args, options, meta) => runner()?.spawnChat(file, args, options, meta) ?? Promise.reject(new Error('The background runner does not keep chats.')) },
  tableCopies: { projectOf: (cwd) => tableCopies?.projectOf(cwd) ?? null, refresh: async (cwd) => await tableCopies?.refresh(cwd) ?? null, collect: async (cwd) => await tableCopies?.collect(cwd) ?? null },
  // Preferences → Keep chats running after Trace quits (off unless turned on): with the runner on, new Claude Code and Codex chats, and Gemini CLI bots', start in it.
  chatsHeld: () => preference((saved) => saved.chatsInRunner === true, false),
  // A channel taken up after a restart: its agent's hooks and channel tools call with the tokens it was started with.
  // Claude's usage is followed again (telemetry.adopt), so its context, tokens and limits do not stop where Trace closed.
  onAdopted: (session, meta, owner) => {
    runOwners.set(session.runId, owner); attention.restore(session.runId, meta.attention); channelTools.restore(session.runId, meta.tools);
    // Its channel-tools file was written by the Trace that started it: listed again, so it is removed when the run ends.
    for (const name of [`${session.runId}.address`, `${session.runId}.mcp.json`]) { const file = path.join(storageRoot, 'channel-tools', name); if (fs.existsSync(file)) channelToolFiles.set(session.runId, file); }
    // Its run is running again in history and its log goes on: this launch had marked it interrupted (WorkspaceStorage.resumeRun).
    if (isAgentConfig(meta.config)) try { storage?.resumeRun(session as AgentRunningSession, meta.config); } catch { reportStorageError('This run\'s later output could not be saved to local history. The CLI session is still available.'); }
    // What an update since brought to agents as they start, which this one goes on without: the window says so (UpdatedAgents.tsx).
    if (isAgentConfig(meta.config)) { const missing = missingFrom({ trace: meta.trace, startedAt: storage?.runStartedAt(session.runId) }, (setting) => preference((saved) => setting === 'channelTools' ? saved[setting] === true : saved[setting] !== false, true)); if (missing.length) session.missing = missing; }
    const config = meta.config; if (session.engine === 'claude' && isBuiltInAgent(config) && config.engine === 'claude') try { hub?.telemetry?.adopt(session as BuiltInRunningSession, config, config.accountProfileId ? claudeProfiles.directory(config.accountProfileId) : undefined); } catch { hostHealth?.record('telemetry-read-failed'); }
  },
  pluginTile: (plugin) => { if (!plugins) throw new HubError('PLUGIN_TILE', 'Plugins are unavailable: Trace\'s storage could not be opened.'); return plugins.tile(plugin.id, plugin.tile); },
  sandbox: (owner, request) => agentSandbox(request, detail => confirmSandbox(owner, detail)),
  confirmCloud: async (owner, cwd, cloud, profile) => {
    if (!window || window.isDestroyed() || window.webContents.id !== owner) return false;
    return confirmCloudStart({ engine: cloud.engine, directory: cwd, profileId: profile, goes: cloudDestination(cloud), uploads: cloud.engine === 'claude' && cloud.action === 'create', terminal: true,
      ...('job' in cloud && cloud.job === 'exec' ? { note: 'The task is passed on the command line and sent to Codex Cloud.' } : {}) });
  },
  defaultEffort: async (session, model) => {
    if ((session.engine !== 'claude' && session.engine !== 'codex') || !storage?.load()?.sessions.some(s => s.id === session.sessionId)) return '';
    return modelCatalog.chatDefault(session.engine, session.cwd, model, session.accountProfileId);
  },
  onChat: (owner, envelope) => {
  // Claude Code's first answer is the list of its commands; `ready` comes only with a message.
  const over = envelope.event.type === 'commands' || envelope.event.type === 'ready' ? teleported.get(envelope.runId) : undefined;
  if (over) { teleported.delete(envelope.runId); try { launchRules.late(over); } catch { /* Its next start says why. */ } }
  // A chat run's conversation is kept in its saved output as text, so it can be searched and exported like a terminal's.
  const text = chatText(envelope.event); if (text) try { storage?.append(envelope.runId, text); } catch { reportStorageError('Session output could not be saved. Live terminal output remains available.'); }
  // A Gemini CLI seat says which conversation it writes to as soon as it is ready: its tokens are counted from that file.
  if (envelope.event.type === 'ready') try { hub?.telemetry?.setGeminiConversation(envelope.runId, envelope.event.conversationId); } catch { hostHealth?.record('telemetry-read-failed'); }
  // A Codex chat names its thread too: its usage is read from that thread's rollout (another Codex run in the folder, its
  // side chat say, would otherwise leave it unknown). A side chat's copy (a new thread) stays out of the conversations to resume.
  if (envelope.event.type === 'ready') try { hub?.telemetry?.setCodexThread(envelope.runId, envelope.event.conversationId); } catch { hostHealth?.record('telemetry-read-failed'); }
  if (envelope.event.type === 'ready' && isSideChat(envelope.sessionId)) try { storage?.sideConversation(envelope.event.conversationId); } catch { reportStorageError('A side chat could not be recorded, so its copy may be listed among the conversations to resume.'); }
  // A bot's chat names its conversation (kept per bot, to resume it on the Bots page), and the host's own bot chats follow their turns.
  if (envelope.event.type === 'permission' || envelope.event.type === 'permission-done' || envelope.event.type === 'done')
    try { bots?.fileReviews.event(envelope); } catch { hostHealth?.record('bots-event-failed'); }
  try { botChats?.chatEvent(envelope); } catch { hostHealth?.record('bot-chats-event-failed'); }
  sendToRenderer(IPC_CHANNELS.chatEvent, forWindow(envelope), windowOf(owner));
  try { channelTools.onChat(envelope); } catch { hostHealth?.record('channel-tools-event-failed'); }
  turnSnapshots.chatActivity(envelope.sessionId, envelope.event.type);
  if (envelope.event.type === 'done' && !envelope.event.isError) checkEvent('turn-ended', envelope.sessionId);
  // A routine run sent to a bot's chat ends with that chat's reply (docs/bots.md, section 4).
  if (envelope.event.type === 'done') try { bots?.chatEvent(envelope.sessionId, 'done', envelope.event.isError); } catch { hostHealth?.record('bots-event-failed'); }
  // A message went into a chat: a Team room turn stopped before its message was in is stopped now (docs/bots.md, section 23.8).
  if (envelope.event.type === 'user') try { bots?.chatEvent(envelope.sessionId, 'user', false, envelope.event.text); } catch { hostHealth?.record('bots-event-failed'); }
  // Turns from Discord end with their reply there, and bots' approvals go to Discord and back (docs/bots.md, section 19).
  if (['user', 'delta', 'assistant', 'done', 'permission', 'permission-done', 'notice'].includes(envelope.event.type)) try { discord?.chatEvent(envelope.sessionId, envelope.runId, envelope.event); } catch { hostHealth?.record('discord-event-failed'); }
  // Its text, for the routine run's summary and its lessons (docs/bots.md, section 12): only a bot's chat or a task routine's channel keeps it.
  if (envelope.event.type === 'assistant') try { bots?.chatEvent(envelope.sessionId, 'assistant', false, envelope.event.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n\n')); } catch { hostHealth?.record('bots-event-failed'); }
  if (envelope.event.type === 'done') hookEvent(envelope.event.isError ? 'failed' : 'turn-ended', envelope.sessionId, envelope.event.isError ? envelope.event.error ?? 'The turn ended with an error.' : 'The agent ended its turn.');
  // Phones and linked computers following the channel get it too.
  // The command list too (from 1.86: a phone's and a linked computer's message box list them); the replay keeps only the latest (ChatReplayBuffer).
  try { remote?.onChat(envelope); } catch { hostHealth?.record('remote-event-failed'); }
}, onReplay: (owner, envelope) => { sendToRenderer(IPC_CHANNELS.chatEvent, forWindow(envelope), windowOf(owner)); },
  // A chat's name is the window's to give; phones and linked computers read it from the channel list.
  saveAttachment: (name, data) => saveAttachment(attachmentRoot, name, data), attachmentRoot,
  onTopic: (owner, envelope) => { sendToRenderer(IPC_CHANNELS.chatEvent, envelope, windowOf(owner)); }, channelTitle: (sessionId) => storage?.load()?.sessions.find((session) => session.id === sessionId)?.title ?? null, geminiKnown: (profile) => geminiConversations(geminiAccountHome(profile), 500).map((item) => item.id), geminiConversation: (cwd, since, known, profile) => geminiConversationSince(cwd, since, known, geminiAccountHome(profile)), chatHistory: (config) => { if (!config.resumeId) return null; const file = nativeSessions.source(config.engine, config.resumeId, config.accountProfileId); return file ? resumedHistory(config.engine, file, pictureThumbnails) : null; }, thumbnails: pictureThumbnails, onEventError: () => hostHealth?.record('session-event-delivery-failed'), onContextWindow: (runId, size, used) => hub?.telemetry?.setContextWindow(runId, size, used), onStall: () => hostHealth?.record('output-acknowledgement-stalled'), profileEnvironment: (base, id, provider) => (id && provider ? claudeProfiles.forProvider(provider) : claudeProfiles).environment(base, id),
  // Other computers' notes are brought over and read before prepareLaunch builds the memory context (at most 1.5 s).
  onStopping: (engine) => hostHealth?.record('cli-stopping', engine),
  safeActions: () => preference((saved) => saved.safeActions !== false, true),
  suggestions: () => preference((saved) => ({ claude: saved.suggestReplies !== false, others: saved.suggestReplies !== false && saved.suggestRepliesOthers === true, engines: enginesInUse(saved) }), { claude: true, others: false, engines: ALL_ENGINES_ON }),
  onAgentUsage: (runId, usage) => { try { hub?.telemetry?.addAgentUsage(runId, usage); } catch { hostHealth?.record('telemetry-read-failed'); } },
  hermesTurn: (id, running, profile) => { if (running) hermesTurns(profile).started(id); else hermesTurns(profile).ended([id]); }, cancelHermes, watchHermes,
  // Hermes' suggestions are in its state.db, which the day's totals read (DayUsage.readHermes): not told twice.
  onSuggestionUsage: (runId, id, usage, engine, conversation) => { if (engine !== 'hermes') dayUsage.addSuggestion(id, engine, usage, conversation); try { hub?.telemetry?.addSuggestion(runId, id, usage); } catch { hostHealth?.record('telemetry-read-failed'); } },
  beforeLaunch: (cwd, config) => { const own = config.engine === 'gemini' && config.chat ? bots?.botOfFolder(cwd) : null; return autoMemory ? autoMemory.ready(cwd, own ? botMemoryKey(own.id) : config.engine === 'gemini' || config.engine === 'custom' ? undefined : config.memoryKey) : Promise.resolve(); },
  // A bot chat's Claude account, whatever the window sent, and how it was set up (docs/bots.md, section 15.5).
  refuseStart: (engine) => agentUpdates?.refuse(engine),
  asks: (sessionId) => Boolean(bots?.ownsChannel(sessionId)), botLevel: (sessionId) => bots?.botOfChat(sessionId)?.permissions ?? null,
  launchConfig: (sessionId, config) => { const bot = launchBot(sessionId, config); return bot ? bots!.launchConfig(bot, config) : config; },
  // A paused bot's chat takes no message, nor one just removed (docs/bots.md, section 21); approvals and Stop still reach it.
  undoNotes,
  refuseSend: (sessionId) => { let why: string | null = null; try { why = bots?.chatRefusal(sessionId) ?? null; } catch { /* Unreadable bots: sent as to any chat. */ } if (why) throw new HubError('BOT_PAUSED', why); },
  nameAccount: accountError,
  launchStamp: (sessionId, config) => { const bot = launchBot(sessionId, config); return bot ? bots!.launchStamp(bot) : undefined; },
  customLaunch: (run, config, base, prompt) => customLaunch(run, config, base, prompt), customStatus: (agentId) => customAgents?.status(agentId) ?? null, prepareLaunch: (run, config, info, launch) => timed('launch-prepare', () => {
  // Claude Code takes a cloud session over only into a folder without changes, and still reads rules written once it answers (tried with 2.1.358).
  if (run.teleport) teleported.set(run.runId, { sessionId: run.sessionId, cwd: run.cwd }); else launchRules.check(run);
  // Gemini CLI resumes agy's own conversation. Its usage is read from that conversation's file once the run has started
  // (telemetry.startGemini). Shared memory and the channel tools come from Trace's agy plugin (gemini-plugin.ts), told
  // this run's notes and channel through agy's environment; the memory key is always the folder's own, or the bot's for a
  // bot with its own folder, as Claude Code's and Codex's bots have it. A bot's instructions go in its chat's messages.
  if (config.engine === 'gemini') {
    const bot = config.chat ? launchBot(run.sessionId, config) : null;
    if (config.resumeId) {
      const saved = new Map((storage?.load()?.sessions ?? []).map((session) => [session.id, session.config]));
      // A bot's chat is in no saved workspace: its conversation is the one kept for its bot.
      if (manager.running().some((other) => other.runId !== run.runId && other.engine === 'gemini' && ((saved.get(other.sessionId) as { resumeId?: string } | undefined)?.resumeId ?? botChats?.transcript(other.sessionId)?.conversation) === config.resumeId)) throw new HubError('RESUME_BUSY', 'This conversation is still active in another tile. Stop it before resuming.');
      if (!nativeSessions.source('gemini', config.resumeId, config.accountProfileId)) throw new HubError('NATIVE_SESSION', 'Gemini no longer has this conversation. Clear the resume, or pick another from Session history.');
    }
    const plugin = geminiPluginReady(config.accountProfileId);
    if (plugin) { autoMemory?.prepare(run, config.model, info, launch, bot?.folder.kind === 'own' ? botMemoryKey(bot.id) : undefined); const toolsUrl = channelTools.register(run.runId, run.sessionId); if (toolsUrl) launch.env.CODING_HUB_CHANNEL_TOOLS_URL = toolsUrl; }
    if (bot) launch.instructions = bots!.promptFor(bot, channelTools.token(run.runId) !== null);
    // At Allow edits (shared/safe-actions.ts): the safe commands, as agy matches them exactly, and Trace's own tools that
    // Codex runs without asking, beside the person's own rules. A terminal only: `agy acp` (a chat, a Round Table seat)
    // takes no --settings (agy 1.5.16 prints its help and exits 1). There Trace answers agy's requests for the same safe
    // commands and tools itself (geminiAllows, gemini-stream.ts).
    const safe = preference((saved) => saved.safeActions !== false, true);
    if (!config.chat && permissionLevel(config) === 'edits' && info.supportsSettings && (safe || plugin)) {
      launch.args.push('--settings', geminiSafeSettings(geminiPermissions(geminiAccountHome(config.accountProfileId)), plugin ? GEMINI_TOOL_RULES : [], safe));
    }
    return;
  }
  // A side chat copies the conversation as Claude or Codex saved it: one not replied in yet has nothing to copy. A Codex
  // copy is its app server's thread/fork, in a chat (pty-manager), never a terminal or a resumed thread.
  if (config.engine === 'codex' && config.forkOf && (!config.chat || config.resumeId)) throw new HubError('INVALID_FORK', 'A side chat is a chat of its own that starts from a copy of the conversation.');
  if ((config.engine === 'claude' || config.engine === 'codex') && config.forkOf && !nativeSessions.source(config.engine, config.forkOf, config.accountProfileId)) { const agent = config.engine === 'claude' ? 'Claude' : 'Codex'; throw new HubError('NATIVE_SESSION', `${agent} has not saved this conversation yet. Ask a side question once ${agent} has replied.`); }
  if (config.resumeId) { if (hub?.telemetry?.isConversationActive(config.engine, config.resumeId)) throw new HubError('RESUME_BUSY', 'This conversation is still active in another tile. Stop it before resuming.'); const source = nativeSessions.source(config.engine, config.resumeId, config.accountProfileId); if (!source) throw new HubError('NATIVE_SESSION', 'This native conversation is unavailable. Refresh CLI history before resuming.'); hub?.telemetry?.setResumeSource(run.runId, source, config.engine, config.model); }
  if (config.engine === 'claude' && config.tokenLimits.maxSessionTokens !== null && !hub?.telemetry) throw new HubError('TELEMETRY_UNAVAILABLE', 'Token limits require writable local telemetry storage.');
  hub?.telemetry?.prepare(run, config, info, launch);
  // The channel tools' address for this run (null when both settings are off), added to the CLI below. Registered once:
  // each registration makes a new secret.
  // A side chat (a read-only copy of a Claude conversation or a Codex thread) gets neither the channel tools nor shared
  // memory: it would otherwise write handoffs and message channels from a question the main chat never sees.
  const side = isSideConfig(config); const skill = side ? null : watchSkill();
  // A bot's chat, or a side chat copied from one, keeps to the bot's own skills and apps unless its switch lets in the
  // rest (docs/bots.md, section 15); its shared memory then always comes as Trace's own --mcp-config file.
  const ownBot = config.engine === 'claude' || config.engine === 'codex' ? launchBot(run.sessionId, config, run.cwd) : null;
  if (ownBot && !side) { botConversations.set(run.runId, ownBot.id); if (config.resumeId) botConversations.set(config.resumeId, ownBot.id); }
  const own = ownBot ? bots!.ownOnly(ownBot, run.cwd, config.engine === 'claude' && config.accountProfileId ? claudeProfiles.directory(config.accountProfileId) : undefined) : undefined;
  const toolsUrl = side ? null : channelTools.register(run.runId, run.sessionId);
  // Let the agent say when it is waiting for the person. Older CLIs run without it.
  if (config.engine === 'claude' && info.supportsSettings && supportsHttpHooks(info.version)) {
    const url = attention.register(run.runId);
    // A terminal reports its context window through Trace's status line, unless the person has their own (chats report it with each reply).
    const claudeHome = config.accountProfileId ? claudeProfiles.directory(config.accountProfileId) : process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
    const statusLine = !config.chat && !ownStatusLine(claudeHome, run.cwd);
    // At Allow edits, the safe commands run without asking unless the person turned that off (shared/safe-actions.ts).
    // Trace's tools that only look, and its shared memory tools, run without asking at every level, as for Codex (the
    // owner's decisions of 2026-11-25). A rule for a server this run does not have matches nothing.
    // A bot's chat that takes messages from Discord goes without them (docs/bots.md, section 19).
    const discordTalk = Boolean(ownBot && config.engine === 'claude' && talksFromDiscord(bots?.extra.discord(ownBot.id)));
    const allow = [...claudeSafeRules(permissionLevel(config), preference((saved) => saved.safeActions !== false, true), discordTalk), ...(toolsUrl && info.supportsMcpConfig ? claudeLookOnlyRules() : []), ...(info.supportsMcpConfig && !side ? claudeMemoryRules() : []), ...(skill ? claudeSkillRules(skill) : [])];
    if (url) { launch.args.push('--settings', claudeAttentionSettings(url, supportsSessionHook(info.version) ? systemCurl() : null, statusLine, allow)); Object.assign(launch.env, withLoopbackNoProxy({ ...process.env, ...launch.env })); }
  }
  if (config.engine === 'codex' && info.supportsConfig) for (const value of CODEX_ATTENTION_CONFIG) launch.args.push('--config', value);
  // A Claude chat suggests the person's next message after each reply (a prompt_suggestion, claude-stream.ts), unless
  // turned off; not a side chat. The value is given, as the flag's is optional. Before --mcp-config, which takes a list.
  if (config.engine === 'claude' && config.chat && !side && info.supportsPromptSuggestions && preference((saved) => saved.suggestReplies !== false, true)) launch.args.push('--prompt-suggestions', 'true');
  // Last: Claude's --mcp-config takes a list of values.
  if (!side) autoMemory?.prepare(run, config.model, info, launch, config.memoryKey, Boolean(own));
  // Then the channel tools, when turned on, join that list (or start it). Codex takes the three that only look (list,
  // read, wait) without asking, so a Codex chat, which has no prompt for it, can use them too (1.33.2; checked with
  // codex-cli 0.171.0); sending a message still asks, which a chat shows as a card (an MCP elicitation, codex-stream.ts). The task tools ride the same
  // server when their own setting is on (either one adds it); list_tasks only looks, adding or updating a task asks.
  if (toolsUrl) {
    const server = { command: serverProgram(), args: [serverScript('channels')], env: { ELECTRON_RUN_AS_NODE: '1', CODING_HUB_CHANNEL_TOOLS_URL: toolsUrl } };
    if (config.engine === 'claude' && info.supportsMcpConfig) {
      try {
        const folder = path.join(storageRoot, 'channel-tools'); fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const file = path.join(folder, `${run.runId}.mcp.json`); fs.writeFileSync(file, JSON.stringify({ mcpServers: { 'trace-channels': { ...server, timeout: CHANNEL_TOOL_SECONDS * 1000 } } }), { mode: 0o600 }); channelToolFiles.set(run.runId, file);
        if (launch.args.at(-2) === '--mcp-config') launch.args.push(file); else launch.args.push('--mcp-config', file);
      } catch { channelTools.unregister(run.runId); }
    } else if (config.engine === 'codex' && info.supportsConfig) {
      // Codex takes the server as arguments, which other accounts on the computer can read: they name a private file
      // that holds the address (channel-address.ts), never the address.
      try {
        const folder = path.join(storageRoot, 'channel-tools'); fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const file = path.join(folder, `${run.runId}.address`); fs.writeFileSync(file, toolsUrl, { mode: 0o600 }); channelToolFiles.set(run.runId, file);
        launch.args.push(...codexChannelToolsArgs(server.command, server.args, file), ...LOOK_ONLY_TOOLS.flatMap((tool) => ['--config', `mcp_servers.trace-channels.tools.${tool}.approval_mode="approve"`]));
      } catch { channelTools.unregister(run.runId); }
    }
    else channelTools.unregister(run.runId);
  }
  // A bot's chat (docs/bots.md, section 3): its system prompt joins the launch's, and a Claude Code bot's apps join the
  // --mcp-config list, which stays last. Any other channel is told of Trace's skill the same way (a bot's prompt has it).
  const bot = side ? null : ownBot;
  let args = launch.args;
  if (skill && !bot && (config.engine === 'claude' ? info.supportsAppendSystemPrompt : info.supportsConfig)) args = withBotPrompt(config.engine, args, skillNote(skill), (text) => codexInstructions(run.cwd, text));
  if (bot && (config.engine === 'claude' ? info.supportsAppendSystemPrompt : info.supportsConfig)) {
    args = withBotPrompt(config.engine, args, bots!.promptFor(bot, channelTools.token(run.runId) !== null), (text) => codexInstructions(run.cwd, text));
    if (config.engine === 'claude' && info.supportsMcpConfig) try { args = withBotApps(args, bot.apps, path.join(storageRoot, 'bots', bot.id)); } catch { /* Started without its apps. */ }
  }
  // Only its own skills and apps, read from the Claude folder it signs in with (its account is imposed: launchConfig);
  // the new flags go before --mcp-config, which stays last.
  if (own?.settings && config.engine === 'claude') args = withClaudeOwn(args, own.settings, info, false);
  else if (own?.config && config.engine === 'codex' && info.supportsConfig) args = withCodexOwn(args, own.config);
  if (args !== launch.args) launch.args.splice(0, launch.args.length, ...args);
}), abandonLaunch: (run) => { attention.unregister(run.runId); channelTools.unregister(run.runId); const file = channelToolFiles.get(run.runId); if (file) { channelToolFiles.delete(run.runId); fs.rm(file, { force: true }, () => {}); } hub?.telemetry?.abandon(run.runId); autoMemory?.abandon(run.runId); }, onSeated: (runIds) => autoMemory?.seated(runIds), onDenied: (sessionId) => { try { bots?.chatDenied(sessionId); } catch { hostHealth?.record('bots-event-failed'); } }, onStarted: (run, config, owner) => {
  runOwners.set(run.runId, owner);
  try { storage?.beginRun(run, config); }
  catch { reportStorageError('This run could not be recorded in local history. The CLI session is still available.'); }
  // A side chat writes no session summary: the conversation it was copied from has its own. Nor does a bot's chat the host
  // runs (docs/bots.md, section 22.9): it stops whenever it is idle, so each few messages would leave a summary note, which
  // can never be deleted and syncs; its conversation goes on, and what it learned is its lessons'.
  if (isSideConfig(config) || owner === HOST_OWNER) autoMemory?.seated([run.runId]);
  // A custom agent has no usage files Trace reads (docs/custom-agents.md): its run is recorded, with the tokens and cost
  // an ACP chat reports (onAgentUsage), so Sessions lists it, saying when it reported none.
  if (config.engine === 'custom') { try { hub?.telemetry?.startCustom(run, config.model || 'Agent default', customAgents?.look(config.agentId)?.name ?? config.agentId, config.agentId); } catch { reportStorageError('Usage recording is unavailable for this run.'); } return; }
  if (run.docker || run.cloud || !isBuiltInRun(run) || !isBuiltInAgent(config)) return;
  if (config.engine === 'gemini') { try { hub?.telemetry?.startGemini(run, config); } catch { reportStorageError('Usage recording is unavailable for this run.'); } return; }
  try { hub?.telemetry?.start(run, config, config.accountProfileId ? claudeProfiles.forProvider(config.engine).directory(config.accountProfileId) : undefined); }
  catch {
    // Without a usage watcher a session token limit would silently go unenforced.
    if (config.engine === 'claude' && config.tokenLimits.maxSessionTokens !== null) {
      reportStorageError('Usage recording is unavailable, so the session token limit cannot be enforced. The channel was stopped.');
      setImmediate(() => void manager.stop(owner, { sessionId: run.sessionId, runId: run.runId }).catch(() => hostHealth?.record('token-limit-stop-failed')));
    } else reportStorageError('Usage recording is unavailable for this run.');
  }
} });

/**
 * The bot a launch belongs to: its chat, or (a side chat) the bot whose chat its conversation was copied from, found by
 * that conversation among the running runs and the saved channels.
 */
function launchBot(sessionId: string, config: ChannelConfig, cwd?: string): ReturnType<BotService['botOfChat']> {
  if (!bots || !('chat' in config) || !config.chat) return null;
  if (!isSideConfig(config)) return bots.botOfChat(sessionId);
  const conversation = (config as { forkOf?: string }).forkOf ?? '';
  const parent = manager.running().find((run) => run.runId === conversation)?.sessionId ?? (storage?.load()?.sessions ?? []).find((session) => (session.config as { resumeId?: string }).resumeId === conversation)?.id;
  // Fails closed: a conversation a bot chat ran here, or a side chat in a bot's own folder, is that bot's even when its
  // channel is not found (closed, not saved yet). One in a project folder no bot chat ran is an ordinary side chat.
  const known = botConversations.get(conversation);
  return (parent ? bots.botOfChat(parent) : null) ?? (known ? bots.store.bots().find((bot) => bot.id === known) ?? null : null) ?? (cwd ? bots.botOfFolder(cwd) : null);
}
/** The conversations bot chats ran on this Trace, to the bot (a side chat copied from one is that bot's: launchBot). */
const botConversations = new Map<string, string>();
/** Custom agents (1.40.0, docs/custom-agents.md): built once storage is known, below. */
let customAgents: CustomAgents | null = null;
/** Bots (docs/bots.md): built once storage is known, below. */
let bots: BotService | null = null;
/** Bots' chats on the Bots page, which the host runs itself (docs/bots.md, section 22): built with the bots. */
let botChats: BotChats | null = null;
/** bot-chats.json could not be read, and no window has been told yet. */
let botChatsUnread = false;
/** The person's message to a bot from outside its page: a phone, or their Send as me (docs/bots.md, sections 22 and 26). */
async function sayToBot(botId: string, text: string, images: import('../shared/chat').ChatImage[], bound: Bound | null): Promise<{ queued?: true }> {
  if (!botChats) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.');
  if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.'); return botChats.say(botId, text, images, false, bound ?? undefined);
}
/** Whether a session is a channel of the saved workspace (a bot's chat open as a tile is the window's, not the host's). */
const inWorkspace = (sessionId: string) => { try { return Boolean(storage?.load()?.sessions.some((session) => session.id === sessionId)); } catch { return false; } };
/** Keeps the agents' CLIs up to date (Settings → Agents; cli/agent-updates.ts): built with the bots, whose runs it waits for. */
let agentUpdates: AgentUpdates | null = null;
/** Bots' Discord (docs/bots.md, section 18): built with them. */
let discord: DiscordService | null = null;
/**
 * A stand-in Discord for screenshots and smoke tests: honoured only in a copy run from source (never an installed Trace),
 * and only at http://127.0.0.1, so the bot token can never be sent anywhere but Discord or this computer.
 */
function testDiscord(): { api: string } | null {
  const value = process.env.CODING_HUB_TEST_DISCORD; if (!value || app.isPackaged) return null;
  try { const url = new URL(value); return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? { api: url.href.replace(/\/+$/, '') } : null; } catch { return null; }
}
/** Lets the connector's relay be on this computer, without HTTPS (scripts/connector-smoke.cjs): a copy run from source alone, as above. */
const testConnector = () => process.env.CODING_HUB_TEST_CONNECTOR === '1' && !app.isPackaged;
/** Bot webhooks on this computer, 127.0.0.1 only (docs/bots.md, section 5.3); the phone server takes them over Tailscale too. */
const localHooks = new LocalHookServer((routineId, timestamp, signature, body) => bots ? bots.webhook(routineId, timestamp, signature, body) : { status: 401 }, BOT_HOOK_PORT);
/** The bots' CLIs as last found (prepare, below). */
const botEngines = new Map<'claude' | 'codex', { at: number; found: Awaited<ReturnType<typeof discoverEngine>> }>();
/**
 * A custom agent's launch: its confirmed definition and program, the shared rules check, and, when the definition says
 * how the program takes MCP servers, shared memory (with its notes as instructions) and the channel tools. A claude-json
 * file goes where the channel tools' files go, and is removed with them when the run ends or does not start.
 */
async function customLaunch(run: AgentRunningSession, config: CustomChannelConfig, base: Record<string, string>, prompt?: string) {
  if (!customAgents) throw new HubError('CUSTOM_AGENTS', 'Custom agents are unavailable: Trace’s storage could not be opened.');
  if (config.forkOf && (!config.chat || config.resumeId)) throw new HubError('INVALID_FORK', 'A side chat is a chat of its own that starts from a copy of the conversation.');
  const { definition, executable } = await customAgents.launchable(config.agentId, base);
  if (config.accountProfileId && (await inspectAccount('hermes', base, executable)).connection.state !== 'authenticated') throw new HubError('PROFILE_LOGIN_REQUIRED', 'Connect this Hermes profile in Settings → Accounts.');
  // Strata (docs/strata.md): its own agent on the model it has loaded here. It gets neither the shared notes nor the
  // channel tools, which would carry its words to agents that work online.
  if (config.agentId === STRATA_ID) {
    if (!config.chat) throw new HubError('AGENT_NO_TERMINAL', 'Strata runs as a chat in Trace. Add it with + Channel → Strata chat.');
    const url = strataAddress(definition.env); const model = await strataModel(url);
    return timed('launch-prepare', () => {
      launchRules.check(run); const launch = prepareStrata({ root: storageRoot, runId: run.runId, entry: definition.program.command, executable, model, url });
      return { file: launch.file, name: definition.name, status: definition.status, level: permissionLevel(config), args: launch.args, env: { ...base, ...launch.env }, chat: { ...buildAcpLaunch({ definition, config, servers: {}, instructions: null }).agent, ...launch.agent } };
    });
  }
  return timed('launch-prepare', () => {
    launchRules.check(run);
    const servers: Record<string, McpServer> = {}; let instructions: string | null = null;
    // An ACP chat takes MCP servers in its protocol (every ACP agent must take stdio servers), whatever its terminal takes.
    // A side question's copy (forkOf) gets neither shared memory nor the channel tools, as Claude's and Codex's do not.
    if ((takesTools(definition) || config.chat) && !isSideConfig(config)) {
      const memory = autoMemory?.customMemory(run.cwd) ?? null; if (memory) { servers['coding-hub-memory'] = memory.server; instructions = memory.context; }
      // A bot's chat: its system prompt, where the definition takes instructions (docs/bots.md, section 3).
      const bot = config.chat ? bots?.botOfChat(run.sessionId) : null; if (bot) instructions = [bots!.promptFor(bot, channelTools.listening !== null), instructions].filter(Boolean).join('\n\n');
      else instructions = [watchNote(), instructions].filter(Boolean).join('\n\n') || null;
      const toolsUrl = channelTools.register(run.runId, run.sessionId);
      // Servers given as arguments (codex-toml) name a private file that holds the address, never the address, as Codex's do (prepareLaunch).
      let toolsEnv: Record<string, string> | null = toolsUrl ? { CODING_HUB_CHANNEL_TOOLS_URL: toolsUrl } : null;
      if (toolsUrl && serversInArguments(definition, Boolean(config.chat))) try {
        const folder = path.join(storageRoot, 'channel-tools'); fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        const file = path.join(folder, `${run.runId}.address`); fs.writeFileSync(file, toolsUrl, { mode: 0o600 }); channelToolFiles.set(run.runId, file);
        toolsEnv = { CODING_HUB_CHANNEL_TOOLS_FILE: file };
      } catch { channelTools.unregister(run.runId); toolsEnv = null; }
      if (toolsEnv) servers['trace-channels'] = { command: serverProgram(), args: [serverScript('channels')], env: { ELECTRON_RUN_AS_NODE: '1', ...toolsEnv } };
    }
    const common = { file: executable.file, name: definition.name, status: definition.status };
    // A chat (phase 2): the program as an ACP server; its level is Trace's to keep (modes and answers), so the channel's own.
    if (config.chat) { const launch = buildAcpLaunch({ definition, config, servers, instructions }); return { ...common, level: permissionLevel(config), args: [...executable.prefixArgs, ...launch.args], env: { ...base, ...executable.extraEnv, ...launch.env }, chat: launch.agent }; }
    const folder = path.join(storageRoot, 'channel-tools'); const mcpFile = path.join(folder, `${run.runId}.mcp.json`);
    const launch = buildCustomLaunch({ definition, config, servers, instructions, mcpFile, ...(prompt ? { prompt } : {}) });
    if (launch.mcpConfig) { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); fs.writeFileSync(mcpFile, launch.mcpConfig, { mode: 0o600 }); channelToolFiles.set(run.runId, mcpFile); }
    return { ...common, args: [...executable.prefixArgs, ...launch.args], env: { ...base, ...executable.extraEnv, ...launch.env }, prompted: launch.prompted };
  });
}

/** This computer's channels in tile order, named as their tiles name them (`useChannelName`: the folder, unless the person named it; for phones, linked computers, assistants and alerts). */
function workspaceChannels() {
  const saved = storage?.load(); const running = new Map(manager.running().map((run) => [run.sessionId, run.cwd]));
  // A Round Table's hidden seats (every seat but the lead's, as the window hides them) are marked, not listed as channels.
  const seats = new Map<string, string>(); for (const session of saved?.sessions ?? []) for (const seat of session.roundTable ? hiddenSeatIds(session.roundTable, session.id) : []) if (saved!.sessions.some((item) => item.id === seat)) seats.set(seat, session.id);
  return (saved?.sessions ?? []).map((session) => ({ id: session.id, engine: session.config.engine, ...(isChatRun(session.config) ? { chat: true as const } : {}), ...(seats.has(session.id) ? { seatedAt: seats.get(session.id)! } : {}),
    ...(channelAccount(session.config) ? { account: channelAccount(session.config)! } : {}), ...(session.config.engine === 'custom' && customAgents?.look(session.config.agentId) ? { agent: customAgents.look(session.config.agentId)! } : {}), ...(running.get(session.id) ?? (session.binding.mode === 'independent' ? session.binding.cwd : saved?.rootDirectory) ? { directory: (running.get(session.id) ?? (session.binding.mode === 'independent' ? session.binding.cwd : saved?.rootDirectory))! } : {}), ...(isAgentConfig(session.config) && session.config.model ? { model: session.config.model } : {}), title: channelName({ engine: session.config.engine, title: session.title, cwd: running.get(session.id) ?? (session.binding.mode === 'independent' ? session.binding.cwd : saved?.rootDirectory ?? null) }) }));
}
/** A channel's folder: where it runs, else where it would start (Undo last turn works on a stopped channel too). */
function channelFolder(sessionId: string) { const saved = storage?.load(); const session = saved?.sessions.find((item) => item.id === sessionId); return manager.running().find((run) => run.sessionId === sessionId)?.cwd ?? (!session ? null : session.binding.mode === 'independent' ? session.binding.cwd : saved?.rootDirectory ?? null); }
/**
 * A channel was closed in the window: its Undo copies go from its project's repository. The window names the folder, as
 * the channel is no longer in the workspace by now. Never for a channel that still runs, and only refs under that
 * channel's own id are touched (an id is letters, digits, - and _, so it names no other ref).
 */
async function forgetUndo(payload: unknown) {
  const request = z.object({ action: z.literal('undo-forget'), sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), directory: z.string().min(1).max(4096).nullable() }).strict().parse(payload);
  if (manager.running().some((run) => run.sessionId === request.sessionId)) throw new HubError('UNDO_BUSY', 'This channel is still running.');
  undoNotes.told(request.sessionId); await turnSnapshots.forget(request.sessionId, request.directory); return null;
}
/** Undo last turn's requests from a tile or a phone: its state, what it would change, and Undo or Redo itself (refused while that agent works). */
async function undoRequest(payload: unknown) {
  const request = z.object({ action: z.enum(['undo-status', 'undo-preview', 'undo-turn', 'redo-turn']), sessionId: z.string().min(1).max(100), redo: z.boolean().optional(), token: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict().parse(payload);
  const channel = workspaceChannels().find((item) => item.id === request.sessionId); const folder = channelFolder(request.sessionId);
  if (!channel || !folder) throw new HubError('UNDO_NO_FOLDER', 'This channel has no project folder yet. Choose one in its settings first.');
  if (request.action === 'undo-status') return turnSnapshots.status(channel, folder);
  if (request.action === 'undo-preview') {
    const preview = await turnSnapshots.preview(channel, folder, request.redo === true); const inside = (other: string) => { const relative = path.relative(preview.root, other); return !relative.startsWith('..') && !path.isAbsolute(relative); };
    // Other agents in the same project: their changes since the last turn go back too, so the question names them.
    return { files: preview.files, between: preview.between, token: preview.token, others: channelList().filter((item) => item.sessionId !== request.sessionId && item.running && item.engine !== 'shell' && item.folder && inside(item.folder)).map((item) => `CH${item.channel}`) };
  }
  // Undo or Redo acts only on what its question showed (the preview's token): one without is refused, never planned afresh.
  if (!request.token) throw new HubError('UNDO_STALE', 'Trace changes files only after showing what Undo or Redo would change. Choose it again to see the question.');
  if (turnSnapshots.busy(request.sessionId)) throw new HubError('UNDO_BUSY', `${channelLabel(request.sessionId).split(' · ')[0]} is still working. Wait until its turn ends, then try again.`);
  if (backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.');
  const redo = request.action === 'redo-turn'; const result = await turnSnapshots.restore(channel, folder, redo, request.token);
  if (channel.chat) undoNotes.add(channel.id, redo);
  return result;
}
/** The memory project (projectMemoryKey) of each of this computer's channels' folders, in tile order, each once. */
function channelProjects(): { project: string; directory: string }[] {
  const saved = storage?.load(); const running = new Map(manager.running().map((run) => [run.sessionId, run.cwd])); const found = new Map<string, string>();
  for (const session of saved?.sessions ?? []) {
    const cwd = running.get(session.id) ?? (session.binding.mode === 'independent' ? session.binding.cwd : saved?.rootDirectory ?? null); if (!cwd) continue;
    try { const project = projectMemoryKey(cwd); if (!found.has(project)) found.set(project, cwd); } catch { /* An unreadable folder has no notes to show. */ }
  }
  return [...found].map(([project, directory]) => ({ project, directory }));
}
/**
 * A desktop notification, unless they are turned off in Settings. A channel's alert is shown only while Trace is not in
 * front (the window shows it then); budget and plan-limit warnings always are. Clicking brings Trace forward on it.
 */
function desktopAlert(alert: DesktopAlert, always = false) {
  try { if (hub?.preferences().alerts === false) return; } catch { /* Unreadable preferences: alerts stay on. */ }
  // A test's Trace is hidden (CODING_HUB_TEST_HIDDEN): its alerts never reach the person's screen as banners.
  if (TEST_HIDDEN || !Notification.isSupported() || (!always && window && !window.isDestroyed() && window.isFocused())) return;
  const notice = new Notification({ title: alert.title, body: alert.body.slice(0, 200) });
  notice.on('click', () => { if (!window || window.isDestroyed() || TEST_HIDDEN) return; if (window.isMinimized()) window.restore(); window.show(); window.focus(); sendToRenderer(IPC_CHANNELS.alertClick, alert.target); });
  notice.show();
}
/**
 * Asks here before the notes' key goes to a linked computer. Always over the window: macOS closes a message box by itself
 * (the question's 2 minutes) only when it belongs to one, so a hidden window is shown first.
 */
const keyAsks = new KeyAsks(async (computer, signal) => {
  desktopAlert({ title: `${computer} asks for a key`, body: 'It wants to read the encrypted notes on Google Drive. Answer in Trace.', target: { view: 'settings', section: 'memory' } });
  if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) showWindow();
  const over = window; if (over && !over.isDestroyed() && !over.isVisible()) await new Promise<void>((resolve) => { over.once('show', () => resolve()); setTimeout(resolve, 5000).unref(); });
  if (!over || over.isDestroyed()) throw new HubError('MEMORY_KEY_UNANSWERED', 'Trace could not ask there. Open its window and try again.');
  const { response } = await dialog.showMessageBox(over, { type: 'question', title: 'Key for the notes on Google Drive', message: `Give ${computer} the key to the notes on Google Drive?`, detail: `With the key, ${computer} can read and add to every project's encrypted notes, and it keeps the key if you unlink it later. Say yes only if you just asked for it there.\n\nThis question closes after 2 minutes, and no key is given.`, buttons: ['Don’t give it', 'Give the key'], defaultId: 0, cancelId: 0, signal });
  return response === 1;
});
/** This computer's channel, by number and name as its tile shows it, for alerts. */
function channelLabel(sessionId: string) {
  const all = workspaceChannels(); const seat = all.find((channel) => channel.id === sessionId && channel.seatedAt);
  // A Round Table's partner is named after the channel it sits in, with its agent.
  const channels = all.filter((channel) => !channel.seatedAt); const index = channels.findIndex((channel) => channel.id === (seat?.seatedAt ?? sessionId));
  return index >= 0 ? `CH${index + 1} · ${channels[index].title}${seat ? ` (${seat.agent?.name ?? DEFAULT_TITLES[seat.engine]})` : ''}` : 'A channel';
}
/** The window a run's events go to: its owner's, or for a bot's chat the host runs itself (HOST_OWNER) the window open now. */
function windowOf(owner: number): number | undefined { return owner === HOST_OWNER ? undefined : owner; }
function sendToRenderer(channel: string, value: unknown, owner?: number): boolean {
  try {
    const id = owner ?? (window && !window.isDestroyed() ? window.webContents.id : undefined);
    const target = id === undefined ? null : webContents.fromId(id);
    if (!target || target.isDestroyed()) return false;
    target.send(channel, value); return true;
  } catch { hostHealth?.record('renderer-event-delivery-failed', channel); return false; }
}
function reportStorageError(message: string) { sendToRenderer(IPC_CHANNELS.storageError, message); }
/**
 * On a Mac, installing Trace.app does not replace the copy named AI Coding Hub.app from before the rename (Windows'
 * installer does, by the shared app ID). Once, Trace offers to move that old copy to the Trash.
 */
async function offerToRemoveOldApp() {
  // Never from a copy with its own profile (tests, or a second setup): only the person's own Trace asks.
  if (process.platform !== 'darwin' || !app.isPackaged || app.commandLine.hasSwitch('user-data-dir')) return;
  // As a sheet on Trace's window once it is up, so it is clearly this app asking.
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const parent = window && !window.isDestroyed() ? window : null; if (!parent) return;
  const old = '/Applications/AI Coding Hub.app'; const asked = path.join(app.getPath('userData'), 'old-app-offered');
  if (!fs.existsSync(old) || fs.existsSync(asked) || app.getPath('exe').startsWith(old + '/')) return;
  // Nothing is moved unless the person clicks Move to Trash: Return, Escape or closing the question keeps the old copy.
  const { response } = await dialog.showMessageBox(parent, { type: 'question', buttons: ['Keep it', 'Move to Trash'], defaultId: 0, cancelId: 0, title: 'Remove the old copy?', message: 'An older copy of this app, named AI Coding Hub, is still in Applications.', detail: 'Trace replaces it and keeps all your settings, channels and history. If AI Coding Hub is in your Dock, remove it and add Trace instead.' });
  fs.writeFileSync(asked, new Date().toISOString());
  if (response === 1) await shell.trashItem(old);
}
/** A team's key as a linked computer's /api/bots gave it (docs/bots.md, section 23.9): never a folder. */
const roomTeamKey = z.string().regex(/^t[0-9a-f]{20}$/);
const linkedSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('linked-status') }).strict(),
  z.object({ action: z.literal('linked-link'), id: z.uuid(), code: z.string().min(1).max(40) }).strict(),
  z.object({ action: z.literal('linked-unlink'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-hide'), id: z.uuid(), hidden: z.boolean() }).strict(),
  z.object({ action: z.literal('linked-input'), id: z.uuid(), sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), data: z.string().min(1).max(4096) }).strict(),
  z.object({ action: z.literal('linked-control'), id: z.uuid(), sessionId: z.string().min(1).max(100), control: z.enum(['start', 'stop', 'restart', 'close']) }).strict(),
  z.object({ action: z.literal('linked-add'), id: z.uuid(), engine: z.enum(['claude', 'codex', 'gemini', 'custom', 'shell']), chat: z.boolean().optional(), like: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(), agent: z.string().regex(AGENT_ID).optional(), directory: z.string().min(1).max(1000).optional() }).strict().refine((value) => !(value.chat && value.engine === 'shell'), 'A terminal can’t be a chat.').refine((value) => (value.engine === 'custom') === Boolean(value.agent), 'A custom agent channel names its agent.'),
  z.object({ action: z.literal('linked-agents'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-projects'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-copy'), id: z.uuid(), request: z.uuid(), directory: z.string().min(1).max(1000).optional() }).strict(),
  z.object({ action: z.literal('linked-chat'), id: z.uuid(), request: chatRequestSchema }).strict(),
  z.object({ action: z.literal('linked-chat-history'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-history'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-work'), id: z.uuid(), family: z.enum(['repository', 'checks', 'backups']), request: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('linked-history-resume'), id: z.uuid(), key: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal('linked-bot-chats'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-bot-asks'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-bot-teams'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-usage'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-tasks'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-task-move'), id: z.uuid(), taskId: z.uuid(), status: z.enum(['todo', 'working', 'review', 'done']) }).strict(),
  z.object({ action: z.literal('linked-memory'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-handoff'), id: z.uuid(), project: z.string().min(1).max(80), title: z.string().trim().min(1).max(200), content: z.string().min(1).max(60000) }).strict(),
  z.object({ action: z.literal('linked-bot-action'), id: z.uuid(), request: botActionSchema }).strict(),
  z.object({ action: z.literal('linked-bot-skills'), id: z.uuid(), botId: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-bot-manage'), id: z.uuid(), request: skillManageSchema }).strict(),
  z.object({ action: z.literal('linked-bot-chat-open'), id: z.uuid(), botId: z.uuid(), saved: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('linked-bot-chat-say'), id: z.uuid(), botId: z.uuid(), text: z.string().max(200_000), images: z.array(chatImage).max(10).optional() }).strict(),
  z.object({ action: z.literal('linked-preview'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-prefs'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-prefs-change'), id: z.uuid(), change: phoneSettingsSchema }).strict(),
  z.object({ action: z.literal('linked-bot-room'), id: z.uuid(), request: z.discriminatedUnion('action', [z.object({ action: z.literal('read'), team: roomTeamKey }).strict(), z.object({ action: z.literal('send'), team: roomTeamKey, text: z.string().max(MAX_ROOM_TEXT * 2) }).strict(), z.object({ action: z.literal('stop'), team: roomTeamKey, botId: z.uuid(), work: z.uuid().optional() }).strict()]) }).strict(),
  z.object({ action: z.literal('linked-open-trace'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-trace-status'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-restart'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-trace-update'), id: z.uuid(), stopKept: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('linked-paste-image'), id: z.uuid(), sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), image: z.string().min(8).max(21 * 1024 * 1024) }).strict(),
  z.object({ action: z.literal('linked-watch'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-unwatch'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-screen-state'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-screen-clipboard'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-transcript'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-run-context'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-settings'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-change'), id: z.uuid(), change: channelChangeSchema }).strict(),
  z.object({ action: z.literal('linked-undo'), id: z.uuid(), request: undoSchema }).strict(),
  asideSchema.extend({ action: z.literal('linked-aside'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('linked-start-models'), id: z.uuid(), engine: z.enum(['claude', 'codex', 'gemini']), directory: z.string().min(1).max(1000).optional() }).strict(),
  z.object({ action: z.literal('linked-tables'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('linked-table-open'), id: z.uuid(), open: remoteTableOpenSchema }).strict(),
  z.object({ action: z.literal('linked-fit'), id: z.uuid(), sessionId: z.string().min(1).max(100), runId: z.string().min(1).max(100), cols: z.number().int().min(20).max(300).optional(), rows: z.number().int().min(6).max(200).optional() }).strict(),
  z.object({ action: z.literal('linked-seen'), id: z.uuid(), sessionId: z.string().min(1).max(100) }).strict(),
]);
const previewBounds = z.object({ x: z.number().finite().min(0).max(32000), y: z.number().finite().min(0).max(32000), width: z.number().finite().min(0).max(32000), height: z.number().finite().min(0).max(32000) }).strict();
const previewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview-list') }).strict(),
  z.object({ action: z.literal('preview-show'), sessionId: z.string().min(1).max(100), port: z.number().int().min(1024).max(65535) }).strict(),
  z.object({ action: z.literal('preview-bounds'), bounds: previewBounds.nullable() }).strict(),
  z.object({ action: z.literal('preview-reload') }).strict(), z.object({ action: z.literal('preview-browser') }).strict(), z.object({ action: z.literal('preview-close') }).strict(),
]);
/** The app preview's requests from the window: it names a channel and a port, and the address is the one that channel printed. */
async function previewRequest(payload: unknown) {
  const request = previewSchema.parse(payload);
  if (request.action === 'preview-show') appPreview.show(request.sessionId, previewOffers.allowed(request.sessionId, request.port));
  else if (request.action === 'preview-bounds') { appPreview.place(request.bounds); return null; }
  else if (request.action === 'preview-reload') { const shown = appPreview.current(); if (!shown) throw new HubError('PREVIEW_CLOSED', 'No app preview is open.'); appPreview.show(shown.sessionId, previewOffers.allowed(shown.sessionId, shown.port)); }
  else if (request.action === 'preview-browser') { await appPreview.openInBrowser(); return null; }
  else if (request.action === 'preview-close') { appPreview.close(); return null; }
  return { offers: previewOffers.list(), shown: appPreview.current() };
}
const screenSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('screen-open'), id: z.uuid(), streamId: z.uuid(), display: z.number().int().min(0).max(MAX_DISPLAYS).optional() }).strict(),
  z.object({ action: z.literal('screen-send'), streamId: z.uuid(), data: z.instanceof(Uint8Array).refine((data) => data.byteLength > 0 && data.byteLength <= 1024 * 1024) }).strict(),
  z.object({ action: z.literal('screen-close'), streamId: z.uuid() }).strict(),
  z.object({ action: z.literal('screen-credentials'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('screen-save-credentials'), id: z.uuid(), username: z.string().min(1).max(256), password: z.string().min(1).max(1024) }).strict(),
  z.object({ action: z.literal('screen-forget-credentials'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('screen-share-status') }).strict(),
  z.object({ action: z.literal('screen-share-set'), enabled: z.boolean(), elevated: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('trace-start-status') }).strict(),
  z.object({ action: z.literal('trace-start-set'), enabled: z.boolean() }).strict(),
]);
async function screenRequest(owner: number, payload: unknown) {
  const request = screenSchema.parse(payload);
  if (request.action === 'screen-share-status' || request.action === 'screen-share-set') {
    if (!screenShare) throw new HubError('SCREEN_UNAVAILABLE', 'Sharing this screen needs writable local storage.');
    return request.action === 'screen-share-set' ? screenShare.set(request.enabled, request.elevated) : screenShare.status();
  }
  // Let my other computers start Trace here: Windows' screen service, or a Mac's LaunchAgent.
  if (request.action === 'trace-start-status' || request.action === 'trace-start-set') {
    if (request.action === 'trace-start-set') {
      if (process.platform === 'win32') { if (!screenShare) throw new HubError('SCREEN_UNAVAILABLE', 'Starting Trace from other computers needs writable local storage.'); await screenShare.setStart(request.enabled); }
      else if (macStart) { saveStartEnabled(storageRoot, request.enabled); await ensureMacStart(true); }
      else throw new HubError('START_UNSUPPORTED', 'Only an installed Trace on Windows or a Mac can be started from your other computers.');
    }
    return traceStartStatus();
  }
  if (!screens) throw new HubError('SCREEN_UNAVAILABLE', 'Screen sharing needs linked computers, which need writable local storage.');
  if (request.action === 'screen-open') return screens.open(owner, request.id, request.streamId, request.display ?? 0);
  if (request.action === 'screen-send') return screens.send(owner, request.streamId, request.data);
  if (request.action === 'screen-close') return screens.close(owner, request.streamId);
  if (request.action === 'screen-save-credentials') return screens.saveCredentials(request.id, { username: request.username, password: request.password });
  if (request.action === 'screen-forget-credentials') return screens.forgetCredentials(request.id);
  return screens.credentials(request.id);
}
/**
 * Restart and install, asked for by a linked computer. An edition that updates itself does so; a Mac copy that cannot
 * (not signed with Trace's Developer ID) runs the install script, which puts the old version back if the new one does
 * not answer. Either way the workspace is saved first and running channels must be stopped.
 */
async function remoteUpdate(from: string): Promise<string> {
  if (updates && updates.status().phase !== 'disabled') return updates.remoteInstall(from);
  if (process.platform !== 'darwin' || !app.isPackaged) throw new HubError('UPDATES_DISABLED', 'This copy of Trace is updated by hand (a portable or source copy).');
  return (await macScriptUpdate(from)).message;
}
/** macOS's installer (Squirrel) has taken in the downloaded update: installing it is then a quit and a restart. */
let squirrelHas = false;
/** How long the installer may take to take in an update before Trace restarts anyway (quitAndInstall then waits for it). */
const STAGE_LIMIT_MS = 10 * 60_000;
/**
 * Hands the downloaded update to macOS's installer and waits until it has it (UpdateService `stage`): electron-updater
 * serves it to Squirrel from a local server set up when the download ended, and Squirrel fetches it on checkForUpdates.
 * Before this, quitAndInstall did it after Trace had begun refusing new channels for the restart.
 */
function stageMacUpdate(): Promise<boolean> {
  if (squirrelHas) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); squirrel.off('update-downloaded', yes); squirrel.off('error', no); if (ok) squirrelHas = true; resolve(ok); };
    const yes = () => done(true); const no = () => done(false); const timer = setTimeout(() => done(false), STAGE_LIMIT_MS);
    squirrel.on('update-downloaded', yes); squirrel.on('error', no);
    try { squirrel.checkForUpdates(); } catch { done(false); }
  });
}
/** The Mac install script's update (a copy not signed with the Developer ID): `current` when there is nothing newer. */
async function macScriptUpdate(from: string): Promise<{ current: boolean; version: string; message: string }> {
  const release = await latestMacRelease(); if (!release) throw new HubError('UPDATE_FAILED', 'Trace there could not read the latest version. Check its connection.');
  const { version } = release;
  if (!isNewerVersion(version, app.getVersion())) return { current: true, version, message: `Trace ${app.getVersion()} there is already the latest version (the downloads page has ${version}).` };
  // The script quits Trace without asking again, so nothing may be running, and nothing may start while it downloads.
  if (updateRestart || scriptUpdate) throw new HubError('UPDATE_RUNNING', 'Trace there is already installing an update.');
  // An automatic check may: the script's quit is an ordinary one, which stops it and saves it for the next start.
  refuseHeld(updateHeld(), 'there');
  if (workspaceLoaded) { await flushWorkspace(); if (!lastFlushSucceeded) throw new HubError('UPDATE_SAVE_FAILED', 'Trace there could not save its workspace. Resolve the storage issue there before updating.'); }
  if (updateRestart || scriptUpdate) throw new HubError('UPDATE_RUNNING', 'Trace there is already installing an update.');
  refuseHeld(updateHeld(), 'there');
  // Only new jobs are refused while the script downloads: Settings, usage and the status bar keep working.
  scriptUpdate = true; let script: unknown;
  // Noted first: the script quits Trace once the new version is in place. One that gives up leaves the note to age out.
  remoteInstalling(from, version); hostHealth?.record('update-installing', `${version} asked by linked computer ${from}, by the install script`.slice(0, 120));
  try { script = startMacUpdate(storageRoot, version, REMOTE_PORT, release.sha512); } catch (error) { scriptUpdate = false; dropControlNote(storageRoot); throw error; }
  // A script that gives up (download or checksum failed) leaves Trace running: jobs can start again once it exits, or
  // after 15 minutes when Trace cannot see it exit.
  // Seen ending while Trace still runs: the script gave up, so there is no update to tell of or start hidden for.
  let ended = false; const end = () => { if (!ended) { ended = true; scriptUpdate = false; dropControlNote(storageRoot); dropHiddenStart(storageRoot); } };
  if (script instanceof ChildProcess) script.once('exit', end); setTimeout(end, 15 * 60000).unref();
  return { current: false, version, message: `Installing Trace ${version} there. It quits, restarts and is back in about a minute; if the new version does not start, the old one is put back.` };
}
/**
 * Update asked for from a linked computer's tab (after 1.63.1), answered at once: a copy that updates itself checks now,
 * downloads and installs (UpdateService.remoteUpdate, under the rules of remote-update.ts); a Mac copy that cannot uses
 * the install script, which needs nothing running; a source or portable copy is refused.
 */
async function remoteTraceUpdate(stopKept: boolean, from: string): Promise<LinkedUpdateAnswer> {
  const answer = await remoteTraceUpdateAnswer(stopKept, from);
  return answer.state === 'installing' || answer.state === 'downloading' ? { ...answer, message: answer.message + unsavedNote(' there') } : answer;
}
async function remoteTraceUpdateAnswer(stopKept: boolean, from: string): Promise<LinkedUpdateAnswer> {
  if (updates && updates.status().phase !== 'disabled') return updates.remoteUpdate(() => updateRefusal(remoteGate(), stopKept), stopKept && !keptThroughUpdate(), from);
  if (process.platform !== 'darwin' || !app.isPackaged) return { state: 'refused', reason: 'manual', version: null, message: 'This copy of Trace is updated by hand (a source or portable copy): install the latest version there.' };
  try { const done = await macScriptUpdate(from); return { state: done.current ? 'current' : 'installing', version: done.version, message: done.message }; }
  catch (error) {
    if (error instanceof HubError && (error.code === 'ACTIVE_SESSIONS' || error.code === 'UPDATE_RUNNING')) return { state: 'refused', reason: error.code === 'UPDATE_RUNNING' ? 'closing' : 'running', version: null, message: error.message };
    throw error;
  }
}
/**
 * Restart asked for from a linked computer's tab (after 1.63.1): Trace's own quit, then it starts again (restartAfterQuit),
 * so the quit's rules hold: channels in the background runner keep running, others stop and come back on their
 * conversations, and what quitting cannot stop is asked about on this computer (Try stopping again / Keep Trace open).
 * Refused while that quit would cut off work (remote-update.ts). `quit` quits, once the answer has gone.
 */
async function remoteRestart(from: string): Promise<{ message: string; quit: () => void }> {
  const refused = restartRefusal(remoteGate()); if (refused) throw new HubError('RESTART_REFUSED', refused.message);
  if (workspaceLoaded) { await flushWorkspace(); if (!lastFlushSucceeded) throw new HubError('RESTART_SAVE_FAILED', 'Trace there could not save its workspace. Resolve the storage issue there before restarting.'); }
  const gate = remoteGate(); const again = restartRefusal(gate); if (again) throw new HubError('RESTART_REFUSED', again.message);
  const count = (n: number) => `${n} ${n === 1 ? 'channel' : 'channels'}`; const others = manager.running().length - gate.kept;
  const resume = preference((saved) => saved.resumeOnStart !== false, true);
  const message = ['Restarting Trace there; it is back in a few seconds.', gate.kept ? `${count(gate.kept)} keep running.` : '', others > 0 ? `${count(others)} stop${resume ? ' and start again on their conversations' : ''}.` : ''].filter(Boolean).join(' ');
  // Noted for the Trace that starts again (a quit called off removes it, quitAborted).
  return { message: message + unsavedNote(' there'), quit: () => { if (quitting) return; remoteRestarting = true; restartAfterQuit = { hidden: !windowShowing() }; saveControlNote(storageRoot, 'restart', from); app.quit(); } };
}
/**
 * Today's totals on this computer, with the other computers' for the same day (DeviceSync.otherDays), for the status bar
 * the phone and the budget alerts (all computers count towards the daily budget, owner 2026-12-12).
 */
function todayEverywhere(): DayUsageTotals { const today = dayUsage.totals(); return { ...today, others: hub?.devices.otherDays(today.day) ?? [] }; }
/** Whether Trace's window is showing now: Restart and Update from another computer bring Trace back as it was. */
function windowShowing() { return Boolean(window && !window.isDestroyed() && window.isVisible()); }
/**
 * An update another computer asked for is installing (`version`): who asked, for the notice, and, with the window not
 * showing, a start hidden in the tray, as Restart does (startsHiddenAfterUpdate; the installer or Squirrel starts Trace).
 */
function remoteInstalling(from: string, version: string | null) {
  saveControlNote(storageRoot, 'update', from, version);
  if (!windowShowing()) try { noteHiddenStart(storageRoot, version); } catch { hostHealth?.record('hidden-start-note-failed'); }
}
/** This Trace for a linked computer's Restart and Update (GET /api/trace-status). */
function traceStatus(): LinkedTraceStatus {
  const status = updates?.status(); const self = Boolean(status && status.phase !== 'disabled');
  return { version: app.getVersion(), platform: process.platform, running: manager.running().length, kept: background ? manager.heldCount : 0, keptStop: remoteGate().keptStop,
    update: { phase: status?.phase ?? 'disabled', availableVersion: status?.availableVersion ?? null, progress: status?.progress ?? null, message: (status?.message ?? '').slice(0, 400), canUpdate: self || (process.platform === 'darwin' && app.isPackaged), note: updates?.remoteNote ?? null } };
}
/**
 * Let my other computers start Trace here, on a Mac: its LaunchAgent and Tailscale path follow the setting and whether a
 * computer is linked here (Windows: ScreenShare). `serve`: put the path back even when nothing changed (at start, and
 * after phone access set Tailscale up again). An installed Trace only, as for Open Trace when you sign in.
 */
async function ensureMacStart(serve: boolean) {
  if (!macStart) return;
  const wanted = serviceWanted(storageRoot); const name = hub?.devices.machine.name ?? os.hostname();
  // Trace's program as plain Node on the service's script (the plist sets ELECTRON_RUN_AS_NODE), never the app itself.
  const result = await macStart.apply(wanted, process.execPath, [macServiceScript(app.getAppPath()), `--storage=${storageRoot}`, `--name=${name}`]);
  const tailscale = tailscaleRunner();
  if (result === 'removed') await tailscale(['serve', '--https=443', `--set-path=${SCREEN_SERVICE_PATH}`, 'off']).catch(() => {});
  else if (wanted && (serve || result !== 'unchanged')) await tailscale(['serve', '--bg', '--https=443', `--set-path=${SCREEN_SERVICE_PATH}`, `http://127.0.0.1:${SCREEN_SERVICE_PORT}`]).catch(() => hostHealth?.record('start-service-serve-failed'));
}
async function traceStartStatus(): Promise<TraceStartStatus> {
  return { supported: Boolean(screenShare?.supported && screenShare.startsHere()) || macStart !== null, enabled: startEnabled(storageRoot), linked: linkedHere(storageRoot), running: await traceAnswers(SCREEN_SERVICE_PORT) };
}
async function linkedRequest(payload: unknown) {
  if (!linked) throw new HubError('LINK_UNAVAILABLE', 'Linking computers needs writable local storage.');
  const request = linkedSchema.parse(payload);
  if (request.action === 'linked-link') return linked.link(request.id, request.code);
  if (request.action === 'linked-unlink') return linked.unlink(request.id);
  if (request.action === 'linked-hide') return linked.hide(request.id, request.hidden);
  if (request.action === 'linked-input') { await linked.input(request.id, request.sessionId, request.runId, request.data, AbortSignal.timeout(INPUT_TIMEOUT)); return null; }
  if (request.action === 'linked-control') { await linked.control(request.id, request.sessionId, request.control); return null; }
  if (request.action === 'linked-add') { await linked.add(request.id, request.engine, request.chat === true, request.agent, request.directory, request.like); return null; }
  if (request.action === 'linked-agents') return linked.agents(request.id);
  if (request.action === 'linked-projects') return linked.projects(request.id);
  if (request.action === 'linked-copy') return linked.copy(request.id, request.request, request.directory);
  if (request.action === 'linked-chat') return linked.chat(request.id, request.request);
  if (request.action === 'linked-chat-history') return linked.chatHistory(request.id, request.sessionId);
  if (request.action === 'linked-history') return linked.history(request.id);
  if (request.action === 'linked-work') return linked.work(request.id, request.family, parseWork(request.family, request.request));
  if (request.action === 'linked-bot-chats') return linked.botChats(request.id);
  if (request.action === 'linked-bot-asks') return linked.botAsks(request.id);
  if (request.action === 'linked-bot-teams') return linked.botTeams(request.id);
  if (request.action === 'linked-bot-room') return linked.botRoom(request.id, request.request);
  if (request.action === 'linked-usage') return linked.usage(request.id);
  if (request.action === 'linked-tasks') return linked.tasks(request.id);
  if (request.action === 'linked-task-move') { await linked.moveTask(request.id, request.taskId, request.status); return null; }
  if (request.action === 'linked-memory') return linked.memory(request.id);
  if (request.action === 'linked-handoff') { await linked.handoff(request.id, request.project, request.title, request.content); return null; }
  if (request.action === 'linked-bot-action') return linked.botAction(request.id, request.request);
  if (request.action === 'linked-bot-skills') return linked.botSkills(request.id, request.botId);
  if (request.action === 'linked-bot-manage') return linked.botManage(request.id, request.request);
  if (request.action === 'linked-bot-chat-open') return linked.botChatOpen(request.id, request.botId, request.saved !== false);
  if (request.action === 'linked-bot-chat-say') return linked.botChatSay(request.id, request.botId, request.text, request.images);
  if (request.action === 'linked-preview') return linked.preview(request.id, request.sessionId);
  if (request.action === 'linked-prefs') return linked.prefs(request.id);
  if (request.action === 'linked-prefs-change') return linked.changePrefs(request.id, request.change);
  if (request.action === 'linked-history-resume') { await linked.resumeHistory(request.id, request.key); return null; }
  if (request.action === 'linked-open-trace') { await linked.openTrace(request.id); return null; }
  if (request.action === 'linked-trace-status') return linked.traceStatus(request.id);
  if (request.action === 'linked-restart') return linked.restart(request.id);
  if (request.action === 'linked-trace-update') return linked.traceUpdate(request.id, request.stopKept === true);
  if (request.action === 'linked-paste-image') { await linked.pasteImage(request.id, request.sessionId, request.runId, request.image); return null; }
  if (request.action === 'linked-screen-state') return linked.screenState(request.id);
  // Written here, so the text never passes through the page: only whether something was copied goes back.
  if (request.action === 'linked-screen-clipboard') { const text = await linked.screenClipboard(request.id); if (text) await clipboard.writeText(text); return { copied: Boolean(text) }; }
  if (request.action === 'linked-transcript') return linked.transcript(request.id, request.sessionId);
  if (request.action === 'linked-run-context') return linked.runContext(request.id, request.sessionId);
  if (request.action === 'linked-settings') return linked.settings(request.id, request.sessionId);
  if (request.action === 'linked-change') return linked.changeSettings(request.id, request.change);
  if (request.action === 'linked-undo') return linked.undo(request.id, request.request);
  if (request.action === 'linked-start-models') return linked.startModels(request.id, request.engine, request.directory);
  if (request.action === 'linked-tables') return linked.tables(request.id, request.sessionId);
  if (request.action === 'linked-table-open') { await linked.openTable(request.id, request.open); return null; }
  if (request.action === 'linked-aside') { await linked.aside(request.id, request.sessionId, request.open); return null; }
  if (request.action === 'linked-watch') { linked.watch(request.id); return null; }
  if (request.action === 'linked-unwatch') { linked.unwatch(request.id); return null; }
  if (request.action === 'linked-seen') { await linked.seen(request.id, request.sessionId); return null; }
  if (request.action === 'linked-fit') { await linked.fit(request.id, request.sessionId, request.runId, request.cols && request.rows ? { cols: request.cols, rows: request.rows } : null); return null; }
  return linked.status();
}
/**
 * A channel's whole conversation, read from its CLI's own transcript: every restart resumes the same conversation, so
 * this covers them all, while the terminal shows only the current run. Null for terminals and channels never run.
 */
function channelTranscript(sessionId: string): ChannelTranscript { const source = transcriptSource(sessionId); return source ? chatHistory(source.engine, source.file) : null; }
/** One task's part of a channel's conversation (its prompt to the next task's prompt); null when it cannot be found there, and for Gemini (its tasks are read from the screen). */
async function taskTranscript(sessionId: string, mark: string): Promise<ChannelTranscript> { const source = transcriptSource(sessionId); return source && source.engine !== 'gemini' ? taskHistory(source.engine, source.file, mark) : null; }
/** The CLI's own transcript file for a channel; null for terminals and channels never run. */
function transcriptSource(sessionId: string) {
  const config = storage?.load()?.sessions.find((session) => session.id === sessionId)?.config;
  // A bot's chat that is no channel (docs/bots.md, section 22): read from the conversation the host keeps for its bot, so it reads while stopped too.
  if (!config) { const kept = botChats?.transcript(sessionId); if (!kept) return null; const file = nativeSessions.source(kept.engine, kept.conversation, kept.profile ?? undefined); return file ? { engine: kept.engine, file } : null; }
  if (!isBuiltInAgent(config) || !config.resumeId) return null;
  const file = nativeSessions.source(config.engine, config.resumeId, config.accountProfileId);
  return file ? { engine: config.engine, file } : null;
}
/** A linked computer asked to start, stop, restart or close one of this computer's channels; the desktop window does it. */
function controlChannel(sessionId: string, control: ChannelControl): Promise<void> { return askWindow({ sessionId, control }); }
/** The same account-aware list and offline fallback for desktop and paired devices. */
function claudeCatalog(input: unknown) {
  return modelCatalog.claude(input, hub?.catalog.current().claudeModels ?? CLAUDE_MODELS);
}

/** Where agentModels asks each agent here. */
const modelSources: ModelSources = { claude: (profileId) => claudeCatalog({ action: 'claude-models', profileId }), codex: (directory, profileId) => modelCatalog.execute({ action: 'codex-models', directory, profileId }), gemini: (profileId) => modelCatalog.gemini({ action: 'gemini-models', profileId }), custom: (agentId) => ({ ids: customAgents?.choices(agentId) ?? [] }) };
/** What a new chat for an agent can start with, asked before there is one: on the account a new channel here takes. An agent whose definition takes no model lists none. */
async function startModels({ engine, agent, directory }: Pick<RemoteStart, 'engine' | 'agent' | 'directory'>): Promise<RemoteStartModels> {
  const off = engineOffRefusal(engineUse(), engine); if (off) throw new HubError('ENGINE_OFF', off);
  return agentModels({ ...modelSources, custom: (id) => customAgents?.startChoices(id) ?? { ids: [] } }, { engine, ...(agent ? { agentId: agent } : {}) }, directory ?? storage?.load()?.rootDirectory ?? null);
}
/** Read the saved channel and the models its CLI lists, keeping a saved model even if it is no longer offered. */
async function channelSettings(sessionId: string): Promise<RemoteChannelSettings | null> {
  const saved = storage?.load(); const session = saved?.sessions.find((item) => item.id === sessionId); if (!saved || !session) return null;
  const config = session.config; const running = manager.running().find((run) => run.sessionId === sessionId);
  const title = workspaceChannels().find((channel) => channel.id === sessionId)?.title ?? session.title;
  // The folder it works in (the open project's, for a channel that follows the workspace), shown so the phone can choose another while it is stopped.
  const folder = running?.cwd ?? (session.binding.mode === 'independent' ? session.binding.cwd : saved.rootDirectory);
  const base = { sessionId, title, engine: config.engine, chat: isChatRun(config), running: Boolean(running), ...(folder ? { directory: folder } : {}) };
  if (!isAgentConfig(config)) return { ...base, models: [] };
  const { models, defaults } = await agentModels(modelSources, config, folder ?? null);
  const agent = config.engine === 'custom' ? { name: customAgents?.look(config.agentId)?.name ?? config.agentId, ...customAgents?.settings(config.agentId, isChatRun(config)) ?? { models: false, permissions: false } } : null;
  const live = manager.takesModel(sessionId);
  return { ...base, ...(live ? { live } : {}), permissions: permissionLevel(config), model: config.model, ...(config.engine === 'codex' ? { effort: config.reasoningEffort } : config.engine === 'claude' ? { effort: config.effort ?? null } : {}), ...(defaults ? { defaults } : {}), models, ...(agent ? { agent } : {}) };
}
/** A linked computer (or a phone allowed to) adds a channel here: the window adds it to this computer's workspace, as + Channel does. */
function addChannel(engine: ChannelEngine, chat = false, like?: string, agent?: string, directory?: string, account?: string | null): Promise<void> {
  // A phone, a linked computer or a plugin can't add a channel of an engine switched off here (Settings → Agents).
  const off = engineOffRefusal(engineUse(), engine); if (off) return Promise.reject(new HubError('ENGINE_OFF', off));
  return askWindow({ add: engine, ...(chat && engine !== 'shell' ? { chat: true as const } : {}), ...(like ? { like } : {}), ...(engine === 'custom' && agent ? { agent } : {}), ...(directory ? { directory } : {}), ...(account !== undefined ? { account } : {}) }); }
/** Work started from a phone in one step: the window opens the channel, starts it and gives it the request (src/runtime/remote-start.ts). */
function startWork(start: RemoteStart): Promise<void> {
  const off = engineOffRefusal(engineUse(), start.engine); if (off) return Promise.reject(new HubError('ENGINE_OFF', off));
  return askWindow({ start });
}
const tablesHere = () => [...BUILT_IN_PRESETS, ...preference((preferences) => preferences.tablePresets ?? [], [])];
/** The Round Tables a phone or linked computer can open on a chat here, and the agents turned on for their seats with the models each lists (none from one that does not answer in time). */
async function remoteTables(sessionId: string): Promise<RemoteTables | null> {
  const saved = storage?.load(); const config = saved?.sessions.find((item) => item.id === sessionId)?.config; if (!saved || !config || !isAgentConfig(config)) return null;
  const use = engineUse(); const profile = (engine: string) => config.engine === engine && 'accountProfileId' in config ? config.accountProfileId : undefined;
  const within = <T>(work: () => Promise<T>): Promise<T | null> => Promise.race([Promise.resolve().then(work).catch(() => null), new Promise<null>((resolve) => { setTimeout(() => resolve(null), 8000).unref(); })]);
  const cwd = manager.running().find((run) => run.sessionId === sessionId)?.cwd ?? saved.rootDirectory;
  const built = await Promise.all([
    use.claude && within(() => claudeCatalog({ action: 'claude-models', profileId: profile('claude') })).then((catalog): RemoteTableAgent => ({ engine: 'claude', name: 'Claude Code', models: catalog?.models ?? [] })),
    use.codex && within(() => modelCatalog.execute({ action: 'codex-models', directory: cwd, profileId: profile('codex') })).then((catalog): RemoteTableAgent => ({ engine: 'codex', name: 'Codex', models: modelChoices({ engine: 'codex', models: catalog?.models ?? [] }) })),
    use.gemini && within(() => modelCatalog.gemini({ action: 'gemini-models', profileId: profile('gemini') })).then((catalog): RemoteTableAgent => ({ engine: 'gemini', name: 'Gemini', models: modelChoices({ engine: 'gemini', models: catalog?.models ?? [] }) })),
  ]);
  const own = (customAgents?.looks() ?? []).filter((look) => look.chat).map((look): RemoteTableAgent => ({ engine: 'custom', agent: look.id, name: look.name, models: modelChoices({ engine: 'custom', ids: customAgents?.choices(look.id) ?? [] }) }));
  const agents = [...built.filter((agent): agent is RemoteTableAgent => Boolean(agent)), ...own].map((agent) => ({ ...agent, models: agent.models.map(({ id, name }) => ({ id, name })) }));
  return { tables: tablesHere().map(listTable), agents };
}
/** A Round Table chosen on another device: every agent it starts must be turned on here (its chat already runs); the window then opens it as its own panel does (src/runtime/remote-table-open.ts). */
function openRemoteTable(open: RemoteTableOpen): Promise<void> {
  for (const seat of startedSeats(tablesHere(), open)) {
    const off = engineOffRefusal(engineUse(), seat.engine); if (off) return Promise.reject(new HubError('ENGINE_OFF', off));
    if (seat.engine === 'custom' && !customAgents?.looks().some((look) => look.id === seat.agent && look.chat)) return Promise.reject(new HubError('CUSTOM_AGENTS', 'That agent is not turned on on this computer, or has no chat.'));
  }
  return askWindow({ table: open });
}
/**
 * A phone resumes a conversation from Session history here: the window adds the channel, as Resume there does. The key
 * must be one the history lists, and the conversation's own folder is used (a phone cannot choose another).
 */
async function resumeConversation(key: string): Promise<void> {
  const { conversation, directory } = await nativeSessions.execute({ action: 'native-resume', key }) as NativeResume;
  if (conversation.engine === 'hermes') throw new HubError('NATIVE_SESSION', 'Resume a Hermes conversation from Session history on that computer.');
  // As addChannel: a conversation of an engine switched off here is not resumed into a new channel.
  const off = engineOffRefusal(engineUse(), conversation.engine); if (off) throw new HubError('ENGINE_OFF', off);
  const label = workflows?.labels().find((item) => item.key === conversation.key)?.name;
  return askWindow({ engine: conversation.engine, id: conversation.id, ...(conversation.profileId ? { profileId: conversation.profileId } : {}), directory, title: label || `${({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini' } as const)[conversation.engine]} · resumed` }, IPC_CHANNELS.remoteResume);
}
function askWindow(request: { sessionId: string; control: ChannelControl } | { add: ChannelEngine; chat?: true; agent?: string; directory?: string; account?: string | null } | { settings: RemoteChannelChange } | { aside: { sessionId: string; open: boolean } } | { preferences: true } | { start: RemoteStart } | { table: RemoteTableOpen } | Omit<RemoteResumeRequest, 'requestId'> | Omit<ScheduledRunRequest, 'requestId'>, channel: string = IPC_CHANNELS.remoteControl): Promise<void> {
  return askWindowFor(request, channel).then(() => undefined);
}
/** As askWindow; the window may answer `held` (a bot routine's message waits: docs/bots.md, section 4.3). */
function askWindowFor(request: Parameters<typeof askWindow>[0] | BotChatRequest, channel: string): Promise<'held' | void> {
  if (!window || window.isDestroyed()) return Promise.reject(new HubError('REMOTE_NO_WINDOW', 'Trace’s window is closed on this computer, so its channels cannot be started or stopped from elsewhere.'));
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingControls.delete(requestId); reject(new HubError('REMOTE_CONTROL_TIMEOUT', 'This computer did not finish in time. Check the channel there.')); }, 45000);
    pendingControls.set(requestId, { resolve, reject, timer });
    if (!sendToRenderer(channel, { requestId, ...request })) { clearTimeout(timer); pendingControls.delete(requestId); reject(new HubError('REMOTE_NO_WINDOW', 'Trace’s window on this computer is not available.')); }
  });
}
/**
 * Asks what to do when channels could not be stopped. Closing or quitting anyway leaves them running with no Trace
 * controls, so that is a choice the person makes with the process IDs in front of them, never a silent default.
 */
async function leftRunningChoice(parent: BrowserWindow | null, pids: number[], leave: string, keep: string): Promise<'retry' | 'quit' | 'keep'> {
  const options: Electron.MessageBoxOptions = {
    type: 'warning', title: 'Some channels are still running', buttons: ['Try stopping again', leave, keep], defaultId: 0, cancelId: 2,
    message: pids.length === 1 ? 'A channel or sign-in terminal could not be stopped.' : `${pids.length} channels or sign-in terminals could not be stopped.`,
    detail: `Process ${pids.length === 1 ? 'ID' : 'IDs'}: ${pids.join(', ')}. If you ${leave.toLowerCase()}, ${pids.length === 1 ? 'it keeps' : 'they keep'} running without Trace; end ${pids.length === 1 ? 'it' : 'them'} in ${process.platform === 'win32' ? 'Task Manager' : 'Activity Monitor'} later.`,
  };
  try { const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options); return response === 0 ? 'retry' : response === 1 ? 'quit' : 'keep'; }
  catch { return 'keep'; }
}
function localStorage() {
  if (!storage) throw new HubError('STORAGE_UNAVAILABLE', storageFailure);
  return storage;
}
function flushWorkspace(): Promise<void> {
  if (pendingFlush) return pendingFlush.promise;
  // No window (a Mac's closed one, flushed as it closed): nothing unsaved is left in one, so an earlier flush's answer is not kept.
  if (!window || window.webContents.isDestroyed()) { lastFlushSucceeded = true; return Promise.resolve(); }
  if (!workspaceLoaded) return Promise.resolve();
  let resolve!: () => void;
  lastFlushSucceeded = false;
  const promise = new Promise<void>((done) => { resolve = done; });
  const request = { requestId: randomUUID(), owner: window.webContents.id, resolve, promise };
  pendingFlush = request;
  const timer = setTimeout(resolve, 2000);
  if (!sendToRenderer(IPC_CHANNELS.workspaceFlush, request.requestId, request.owner)) resolve();
  void promise.finally(() => { clearTimeout(timer); if (pendingFlush === request) pendingFlush = null; });
  return promise;
}

function assertSender(event: IpcMainInvokeEvent) {
  const expectedURL = production ? pathToFileURL(rendererFile).href : 'http://127.0.0.1:5173/';
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url.split('#')[0] !== expectedURL) {
    throw new HubError('UNTRUSTED_SENDER', 'Untrusted native-host request.');
  }
}

/** A request's name for the stall record: its channel and action, never what it carries. */
function jobLabel(channel: string, payload: unknown) {
  const action = payload && typeof payload === 'object' && 'action' in payload && typeof payload.action === 'string' && /^[\w-]{1,40}$/.test(payload.action) ? ` ${payload.action}` : '';
  return channel.replace(/^coding-hub:/, '') + action;
}
function handle<T>(channel: string, operation: (owner: number, payload: unknown) => T | Promise<T>) {
  ipcMain.handle(channel, async (event, payload): Promise<HostResult<T>> => {
    try {
      assertSender(event);
      // Stopping a worktree's setup is let through whatever runs (quit-plan.ts); before, a delivery refused it here.
      const held = !neverHeldBack(channel === IPC_CHANNELS.projectTools, payload);
      if (held && backups?.busy && [IPC_CHANNELS.startSession, IPC_CHANNELS.accounts, IPC_CHANNELS.projects, IPC_CHANNELS.projectChecks, IPC_CHANNELS.projectTools].includes(channel as never)) throw new HubError('BACKUP_BUSY', 'Finish the backup operation before starting or changing local jobs.');
      if (held && (delivery?.running || workflows?.running) && [IPC_CHANNELS.startSession, IPC_CHANNELS.projectChecks, IPC_CHANNELS.projectTools].some((item) => item === channel)) throw new HubError('DELIVERY_BUSY', 'Finish Git delivery before starting or changing local jobs.');
      return { ok: true, value: await timed(jobLabel(channel, payload), () => operation(event.sender.id, payload)) };
    } catch (error) {
      return { ok: false, error: error instanceof z.ZodError ? { code: 'INVALID_REQUEST', message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' ').slice(0, 1500) } : error instanceof HubError ? { code: error.code, message: error.message, ...(error instanceof LaunchError ? { rulesApplied: error.rulesApplied } : {}) } : { code: 'HOST_ERROR', message: 'The native operation failed. Check file permissions and refresh before retrying.' } };
    }
  });
}

/**
 * Close to the tray (1.34.0): closing the window hides Trace, and its channels, the phone and alerts keep running until
 * Quit in the tray (Windows) or menu bar (Mac) menu, or the app menu's Quit on a Mac. Before, closing the window stopped
 * every channel. Settings → Starting and quitting → "Keep running when the window is closed" turns it off.
 */
let tray: Tray | null = null; let toldAboutTray = false;
/**
 * Work in the window that is not saved (Shared rules' draft, which the window reports: rules-draft.ts). Closing the window
 * and quitting end the page without its beforeunload (the window is destroyed), so they ask here first.
 */
let unsavedWork: string | null = null;
/** Channels marked finished in the window's sidebar, as it last said: their places are free for a new one. */
let finishedChannels: string[] = [];
/** A restart another computer asked for (remoteRestart): unattended, so unsaved work does not hold it (its answer says so, unsavedNote). */
let remoteRestarting = false;
/** What an update or restart says when unsaved work goes with it: the Restart and install question, and another computer's notice. */
const unsavedNote = (there = '') => unsavedWorkNote(unsavedWork, there);
/** A quit nobody is there to answer: an update's restart, the Mac install script's, a restart another computer asked for. */
const unattendedQuit = () => unattended({ updateRestart, scriptUpdate, remoteRestart: remoteRestarting });
/** Asks before unsaved work goes: over the window when it shows, else on its own (a quit from the tray, the window hidden), as quitFromTrace does. */
async function leaveUnsaved(window: BrowserWindow | null, quit: boolean) {
  if (!unsavedWork) return true;
  const parent = window && !window.isDestroyed() && window.isVisible() ? window : null;
  const options: Electron.MessageBoxOptions = { type: 'warning', buttons: [quit ? 'Quit without saving' : 'Close without saving', 'Keep editing'], defaultId: 1, cancelId: 1, title: 'Changes not saved', message: `${unsavedWork} has changes that are not saved.`, detail: quit ? 'Quitting Trace drops them. Keep editing to save them first.' : 'Closing the window drops them. Keep editing to save them first.' };
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  if (response !== 0) { if (window && !window.isDestroyed() && !window.isVisible()) showWindow(); return false; }
  unsavedWork = null; return true;
}
const closeToTray = () => { try { return hub?.preferences().closeToTray !== false; } catch { return true; } };
/**
 * Settings → Open Trace when you sign in (1.43.0, on unless turned off): an installed Trace starts in the tray at sign-in,
 * so its other computers and phones reach it again after a restart or an update without anyone opening it. Windows passes
 * --hidden; a Mac says it opened Trace at login. A source run, or one on another data folder (tests), never registers.
 */
const LOGIN_ARGS = ['--hidden'];
const openAtLogin = () => { try { return hub?.preferences().openAtLogin !== false; } catch { return true; } };
function applyLoginItem(changed = false) {
  if (!app.isPackaged || process.env.CODING_HUB_STORAGE_DIR) return;
  try {
    const wanted = openAtLogin(); const windows = process.platform === 'win32';
    // At start only when it differs, so an entry the person turned off in Windows' Startup apps stays off.
    if (!changed && app.getLoginItemSettings(windows ? { path: process.execPath, args: LOGIN_ARGS } : undefined).openAtLogin === wanted) return;
    app.setLoginItemSettings(windows ? { openAtLogin: wanted, path: process.execPath, args: LOGIN_ARGS, name: 'Trace' } : { openAtLogin: wanted });
  } catch { hostHealth?.record('login-item-failed'); }
}
/** When this computer slept: bots' limits leave it out, and nothing scheduled starts in a brief wake (docs/bots.md, section 4.3). */
const asleep = sleepTold(new SleepWatch());
/** Settings → Keep this computer awake: looked at every 10 seconds with Tailscale (below), and at once when the setting or the power changes. */
const awake = new KeepAwake(powerSaveBlocker, () => ({ wanted: hub?.preferences().keepAwake !== false, onBattery: powerMonitor.isOnBatteryPower(), reached: Boolean(connector?.forPhones()?.on) || Boolean(remote?.enabled && remote.status().devices.length) }));
/**
 * Trace's own Quit (the tray's, and Cmd+Q on a Mac; never a shutdown or sign-out, which quit without asking): while phones
 * or other computers hold a key to this one, quitting cuts them off, so it asks first and offers the tray instead.
 * "Don't ask again" turns it off (Settings → Ask before quitting). `stopChannels`: the tray's Stop all channels and quit.
 */
async function quitFromTrace(stopChannels = false) {
  // Already quitting: a second Quit neither asks again nor changes what that quit stops. Once the clean-up has finished
  // (a Mac waiting for its update to install, up to a minute with no window), it quits at once, as the Dock's Quit does.
  if (quitting) { if (!holdsQuit(quitting, quitReady)) app.quit(); return; }
  let reached = 0; let ask = false;
  try { reached = remote?.enabled ? remote.status().devices.length : 0; ask = reached > 0 && closeToTray() && hub?.preferences().quitWarning !== false; } catch { /* Unreadable: quit as asked. */ }
  if (ask) {
    const options = { type: 'question' as const, buttons: ['Keep Trace in the tray', 'Quit anyway'], defaultId: 0, cancelId: 0, title: 'Quit Trace?', message: 'Your other computers and phones can’t reach this computer while Trace is closed.',
      detail: `${reached} ${reached === 1 ? 'device' : 'devices'} can reach it now. Keeping Trace in the tray leaves channels, the phone and other computers working; the window can still be closed.`, checkboxLabel: 'Don’t ask again' };
    const parent = window && !window.isDestroyed() && window.isVisible() ? window : null;
    const { response, checkboxChecked } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (checkboxChecked && response === 1 && hub) { try { hub.execute({ action: 'save-preferences', preferences: { ...hub.preferences(), quitWarning: false } }); } catch { /* Asked again next time. */ } }
    if (response !== 1) { if (window && !window.isDestroyed()) { updateTray(); if (tray) window.hide(); } return; }
  }
  if (stopChannels) stopChannelsOnQuit = true; app.quit();
}
/**
 * Tests and checks run on the person's own computer (CODING_HUB_TEST_HIDDEN=1): the window loads and is driven as usual
 * but is never shown, brought forward or put in the Dock or the menu bar, so a smoke test does not open Trace over their work.
 */
const TEST_HIDDEN = process.env.CODING_HUB_TEST_HIDDEN === '1';
/** After a quiet start (startedHidden), the automatic checks the last quit stopped wait for the window. */
const firstOpening = new FirstOpening(() => autoChecks.release());
/** Tells the window whether it can be seen. */
const shownWindow = shownWatch(TEST_HIDDEN, (shown) => { sendToRenderer(IPC_CHANNELS.windowShown, shown); firstOpening.shown(shown); });
// As early as it can be: a background app from the start, with no Dock icon even for a moment, never made the active app.
if (TEST_HIDDEN && process.platform === 'darwin') { try { app.dock?.hide(); app.setActivationPolicy?.('accessory'); } catch { /* Set again once ready. */ } }
// Nor does it open the person's browser: a link it would open is only noted (a test that checks one replaces this itself).
if (TEST_HIDDEN) { const opened: string[] = []; (globalThis as { traceTestOpened?: string[] }).traceTestOpened = opened; shell.openExternal = async (url: string) => { opened.push(url); }; }
// Nor a message box or file picker, which macOS shows even while the window is hidden (a test quitting with channels
// left running asked whether to try again): each is answered with its safe choice and noted (a test that needs one
// replaces it itself, as the smoke tests do with app.evaluate).
if (TEST_HIDDEN) {
  const asked: string[] = []; (globalThis as { traceTestDialogs?: string[] }).traceTestDialogs = asked;
  const answer = (args: unknown[]) => { const options = (args.find((arg) => arg && typeof arg === 'object' && 'message' in (arg as object)) ?? {}) as Electron.MessageBoxOptions; asked.push(options.message ?? ''); return { response: options.cancelId ?? options.defaultId ?? 0, checkboxChecked: false }; };
  dialog.showMessageBox = (async (...args: unknown[]) => answer(args)) as typeof dialog.showMessageBox;
  dialog.showMessageBoxSync = ((...args: unknown[]) => answer(args).response) as typeof dialog.showMessageBoxSync;
  dialog.showErrorBox = (title: string, content: string) => { asked.push(`${title}: ${content}`); };
  dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as typeof dialog.showOpenDialog;
  dialog.showSaveDialog = (async () => ({ canceled: true, filePath: '' })) as typeof dialog.showSaveDialog;
}
/**
 * Opened at sign-in, or by Windows' installer after an update installed on quit (UpdateService.quitting): the window
 * waits hidden, with the tray icon, until the person opens it (only while closing the window keeps Trace running).
 */
function startedHidden() {
  // Read first, so the installer's note is used up whatever the preference.
  const updated = takeUpdateStart(storageRoot, app.getVersion());
  // Started again by the installer after the person's own quit (with the start service wanted): hidden even with closing to
  // the tray off (then minimized on the taskbar, hiddenStartWindow), and the quit's channels are not started again: their
  // list is used up here, before the workspace loads, and the window says so once opened.
  if (updated === 'quiet') {
    quietStart = true; firstOpening.quietly(); const left = takeResume(storageRoot); const listed = left.sessions.length;
    if (listed && !controlNotice) notStarted = left;
    if (listed) controlNotice ??= `Trace was updated to ${app.getVersion()} when you quit. ${listed === 1 ? 'Its channel was' : `Its ${listed} channels were`} not started again.`;
    return true;
  }
  if (!closeToTray()) return false;
  if (updated || process.argv.includes('--hidden')) return true;
  try { return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin; } catch { return false; }
}
function showWindow() { if (quitting || TEST_HIDDEN) return; if (!window || window.isDestroyed()) { createWindow(); return; } if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
/** The tray's icon: the app's, at tray size (a source checkout has no built phone app, so its own assets folder). */
function trayImage() {
  for (const file of [path.join(__dirname, '../../dist/phone/icon-192.png'), path.join(__dirname, '../../assets/icon.png')]) { const image = nativeImage.createFromPath(file); if (!image.isEmpty()) return image.resize({ width: 16, height: 16, quality: 'best' }); }
  return nativeImage.createEmpty();
}
/** A hidden test's: no icon in the person's menu bar or tray, and closing the window still hides it, as with one. */
const unseenTray = () => ({ on() {}, setToolTip() {}, setContextMenu() {}, destroy() {} }) as unknown as Tray;
/** The tray icon and its menu, which says how many channels run (kept current as they start and stop). */
function updateTray() {
  if (!closeToTray()) { tray?.destroy(); tray = null; return; }
  if (!tray) { try { tray = TEST_HIDDEN ? unseenTray() : new Tray(trayImage()); } catch { hostHealth?.record('tray-unavailable'); return; } tray.on('click', showWindow); tray.on('double-click', showWindow); }
  const running = manager.running().length;
  const words = running ? `${running} ${running === 1 ? 'channel' : 'channels'} running` : 'No channels running';
  tray.setToolTip(`Trace · ${words}`);
  // Bot routines the runner would keep running after a quit count as running work too (docs/bots.md, section 4.4).
  // Asked of the bots, not of whether the runner was reached yet: armed from the start (BotService.start rebuilds this menu).
  let routines = false; try { routines = Boolean(bots?.runnerArmed()); } catch { /* Shown without them. */ }
  const kept = background && running ? (routines ? 'channels and bot routines' : 'channels') : routines ? 'bot routines' : null;
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Show Trace', click: showWindow }, { label: words, enabled: false }, { type: 'separator' }, ...(kept ? [{ label: 'Stop all channels and quit', click: () => void quitFromTrace(true) }] : []), { label: kept ? `Quit Trace (${kept} keep running)` : 'Quit Trace', click: () => void quitFromTrace() }]));
}
function createWindow(hidden = false) {
  // On the screen the pointer is on, where the window opens: its size and minimum inside that screen's work area.
  const fit = fitWindow(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea);
  window = new BrowserWindow({
    show: !hidden,
    width: fit.size.width,
    height: fit.size.height,
    minWidth: fit.minimum.width,
    minHeight: fit.minimum.height,
    backgroundColor: '#060a14',
    title: 'Trace',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Terminals keep reading and acknowledging output, and tasks keep moving, while Trace is minimized or covered.
      backgroundThrottling: false,
    },
  });
  // The Bots portal is an empty, same-origin document. Only the original window can call the host.
  let botWindow: BrowserWindow | null = null;
  window.webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    if (url !== 'about:blank' || frameName !== 'trace-bots' || features !== 'popup=yes' || botWindow) return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: {
      width: Math.min(fit.size.width, 1060), height: Math.min(fit.size.height, 820), minWidth: Math.min(fit.minimum.width, 592), minHeight: Math.min(fit.minimum.height, 480),
      title: 'Bots · Trace', autoHideMenuBar: true, backgroundColor: '#060a14', show: !TEST_HIDDEN,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    } };
  });
  window.webContents.on('did-create-window', (child) => {
    botWindow = child; child.once('closed', () => { botWindow = null; });
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.webContents.on('will-attach-webview', (event) => event.preventDefault());
    child.webContents.on('before-input-event', (event, input) => { if (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r')) event.preventDefault(); });
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // file:// pages never receive response headers, so production also ships this policy as a <meta> tag (vite.config.ts).
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  // Checks (navigator.permissions.query, HID, serial, USB) are refused too, not left to Chromium's defaults.
  window.webContents.session.setPermissionCheckHandler(() => false); window.webContents.session.setDevicePermissionHandler(() => false);
  window.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const scripts = production ? "'self'" : "'self' 'unsafe-inline'";
    const connections = production ? "'self'" : "'self' http://127.0.0.1:5173 ws://127.0.0.1:5173";
    callback({ responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': [`default-src 'self'; script-src ${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src ${connections}; object-src 'none'; frame-src 'self'; base-uri 'self'`],
    } });
  });
  if (production) void window.loadFile(path.join(__dirname, '../../dist/index.html'));
  else void window.loadURL('http://127.0.0.1:5173');
  const current = window;
  // View → Zoom in or out (Ctrl+= or Ctrl+-, the menu hidden) was kept by Chromium for the page and came back at every
  // start, on top of Windows' scaling and Settings → Interface scale, which still read 100%: Trace opened larger or
  // smaller with nothing saying why. Those keys now step Interface scale (the menu has no zoom; AccessibilityControls),
  // and a zoom saved by an older Trace is still undone here.
  current.webContents.once('did-finish-load', () => current.webContents.setZoomLevel(0));
  // Whether a screen reader runs (Electron turns accessibility support on for one), after every load, so terminals build xterm's accessibility tree.
  current.webContents.on('did-finish-load', () => sendToRenderer(IPC_CHANNELS.screenReader, app.isAccessibilitySupportEnabled()));
  shownWindow.window(current);
  // A window that loaded or reloaded is told where each of its running channels is in its turn (Working or Ready).
  current.webContents.on('did-finish-load', () => manager.resendTurns(owner));
  const owner = current.webContents.id;
  // Smaller on a laptop's screen follows the display the window is on: told again when it moves to another one, or when
  // the displays change (a monitor plugged in or out, a lid closed).
  let builtIn = builtInScreen(current);
  // The smallest size follows the screen too: never bigger than its work area (window-size.ts).
  const refitMinimum = () => { if (current.isDestroyed()) return; const { minimum } = fitWindow(screen.getDisplayMatching(current.getBounds()).workArea); current.setMinimumSize(minimum.width, minimum.height); };
  const recheckScreen = () => { refitMinimum(); const next = builtInScreen(current); if (next === builtIn) return; builtIn = next; sendToRenderer(IPC_CHANNELS.builtInScreenEvent, next, owner); };
  current.on('moved', recheckScreen); screen.on('display-metrics-changed', recheckScreen); screen.on('display-added', recheckScreen); screen.on('display-removed', recheckScreen);
  current.on('closed', () => { screen.removeListener('display-metrics-changed', recheckScreen); screen.removeListener('display-added', recheckScreen); screen.removeListener('display-removed', recheckScreen); });
  current.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    hostHealth?.record('renderer-process-gone', details.reason, details.exitCode);
    void Promise.all([manager.stopOwner(owner), accounts.stopOwner(owner)]).then(async () => {
      if (current.isDestroyed() || quitting) return;
      if (manager.ownedProcessIds(owner).length || accounts.processIds(owner).length) throw new HubError('STOP_FAILED', 'A CLI or sign-in process is still owned by this window.');
      const answer = await dialog.showMessageBox(current, { type: 'error', title: 'Workspace display stopped', message: 'The application display stopped unexpectedly. Coding and login terminals have been stopped.', detail: 'Reload restores the last saved workspace as idle tiles. Local lifecycle diagnostics are available in Settings.', buttons: ['Reload workspace', 'Close'], defaultId: 0, cancelId: 1 });
      if (current.isDestroyed()) return;
      if (answer.response === 0) current.webContents.reload(); else current.close();
    }).catch(() => {
      hostHealth?.record('renderer-recovery-failed');
      if (!quitting && !current.isDestroyed()) dialog.showErrorBox('Workspace recovery could not finish', `A coding or login process could not be confirmed stopped. Check your system process manager before restarting Trace.${manager.ownedProcessIds(owner).length ? '\nOwned coding process IDs: ' + manager.ownedProcessIds(owner).join(', ') : ''}\nLocal lifecycle diagnostics were preserved.`);
    });
  });
  // Reloading the page with unsaved work: its beforeunload holds it, and this asks (without an answer Electron would
  // keep the page silently). A quit or a close already asked (leaveUnsaved), so it goes.
  current.webContents.on('will-prevent-unload', (event) => {
    if (quitting || closing || unattendedQuit()) { event.preventDefault(); return; }
    const choice = dialog.showMessageBoxSync(current, { type: 'warning', buttons: ['Reload without saving', 'Keep editing'], defaultId: 1, cancelId: 1, title: 'Changes not saved', message: `${unsavedWork ?? 'A page'} has changes that are not saved.`, detail: 'Reloading drops them. Keep editing to save them first.' });
    if (choice === 0) { unsavedWork = null; event.preventDefault(); }
  });
  // A crashed or reloaded window never says it stopped watching other computers' active channels.
  // Nor says which channels are Ready: phones show its running channels Working until a window says again, as when it closes.
  current.webContents.on('render-process-gone', () => { unsavedWork = null; remote?.setTurns([], []); repositoryFiles.closeOwner(owner); screens?.closeAll(owner); linked?.unwatchAll(); });
  // did-start-navigation fires before will-navigate can cancel, so clean up only once the old page is really replaced.
  let firstDocument = true;
  current.webContents.on('did-navigate', () => {
    if (firstDocument) { firstDocument = false; return; }
    unsavedWork = null; void accounts.stopOwner(owner).catch(() => {}); void manager.stopOwner(owner); repositoryFiles.closeOwner(owner); screens?.closeAll(owner); linked?.unwatchAll(); appPreview.close();
  });
  let closing = false;
  current.on('close', (event) => {
    // Restart and install on a Mac: Squirrel's quitAndInstall closes the windows before Trace hears of the quit
    // (before-quit comes after), so this took it for the person closing the window, hid Trace in the menu bar, and the
    // install waited for a quit by hand (2026-12-12).
    if (closing || quitting || updateRestart) return;
    event.preventDefault();
    // Hidden, not closed: its channels keep running. The first time, a notice says where Trace went.
    if (closeToTray()) {
      updateTray(); if (!tray) { hostHealth?.record('tray-unavailable'); } else {
        current.hide();
        if (!toldAboutTray && !TEST_HIDDEN && Notification.isSupported()) { toldAboutTray = true; const notice = new Notification({ title: 'Trace is still running', body: `Your channels keep going. Open Trace from its icon in the ${process.platform === 'darwin' ? 'menu bar' : 'tray'}, or quit it there.` }); notice.on('click', showWindow); notice.show(); }
        return;
      }
    }
    // Not hidden, on Windows and Linux: closing the window ends Trace, so it is Trace's own quit (quit-plan.ts), which
    // asks the same questions, records the channels to start again and leaves the background runner its channels.
    if (closingQuits(process.platform)) { app.quit(); return; }
    // A Round Table's copies are Trace's own work, done after the window has gone too (before-quit waits for them).
    if (delivery?.running || workflows?.running || (worktrees?.active && !tableCopies?.running)) { void dialog.showMessageBox(current, { type: 'info', message: 'Wait for the reviewed workflow or worktree operation to finish before closing the app.' }); return; }
    if (unsavedWork) { void leaveUnsaved(current, false).then((leave) => { if (leave && !current.isDestroyed()) current.close(); }); return; }
    closing = true;
    void flushWorkspace().then(() => Promise.all([manager.stopOwner(owner), accounts.stopOwner(owner)])).catch(() => hostHealth?.record('shutdown-stop-failed')).then(async () => {
      // Closing the window takes away every control for a channel, so never do that silently while one still runs.
      const left = [...manager.ownedProcessIds(owner), ...accounts.processIds(owner)];
      if (left.length && !current.isDestroyed()) {
        hostHealth?.record('shutdown-processes-left', String(left.length));
        const choice = await leftRunningChoice(current, left, 'Close anyway', 'Keep the window open');
        closing = false;
        if (choice === 'retry') { current.close(); return; }
        if (choice === 'keep') return;
      }
      repositoryFiles.closeOwner(owner); if (!current.isDestroyed()) current.destroy();
    });
  });
  // With no window, nothing says which channels are Ready: phones show its running channels Working, as before 1.72.
  window.on('closed', () => { window = null; linked?.unwatchAll(); appPreview.close(); remote?.setTurns([], []); });
  // Chromium says so only after several seconds; shorter stalls come from the window itself (window-health.ts).
  current.on('unresponsive', () => hostHealth?.stall('window', 'unresponsive'));
  current.on('responsive', () => hostHealth?.stall('window', 'responsive'));
}
/** Whether a window is on the computer's own screen (Electron's Display.internal); null without one, or where Electron does not say. */
function builtInScreen(target: BrowserWindow | null): boolean | null {
  if (!target || target.isDestroyed()) return null;
  const internal: unknown = screen.getDisplayMatching(target.getBounds()).internal; return typeof internal === 'boolean' ? internal : null;
}
/**
 * Electron's default menu reloads (Ctrl+R, Ctrl+Shift+R) and closes (Ctrl+W) the window, which stops every channel
 * without asking, and opens DevTools in the installed app. Trace's menu keeps only editing, full screen and quitting
 * (DevTools in source runs); it stays hidden on Windows and Linux, as before, until Alt is pressed. It has no zoom: a
 * menu's keys are taken before the page sees them, even in a field, and Chromium's zoom is not Interface scale. Ctrl+=,
 * Ctrl+- and Ctrl+0 (Cmd on a Mac) reach the window, which steps Interface scale (AccessibilityControls).
 */
function applicationMenu(): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions = { label: 'View', submenu: [{ role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const])] };
  if (process.platform !== 'darwin') return [{ role: 'editMenu' }, view];
  // No Close Window (Cmd+W); the window's own close button and Quit (Cmd+Q) stay. Quit is Trace's own, so it can ask
  // before cutting off other computers and phones; the system's shutdown and sign-out still quit without asking.
  const appMenu: MenuItemConstructorOptions = { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { label: `Quit ${app.name}`, accelerator: 'Command+Q', click: () => void quitFromTrace() }] };
  return [appMenu, { role: 'editMenu' }, view, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] }];
}

// Opened from Finder or the Dock, the Mac app lacks the shell's PATH, where the CLIs and Node.js usually are.
if (process.platform === 'darwin' && app.isPackaged) adoptLoginShellPath();
/** Trace was opened again while this one was quitting: it starts again once this one has finished. */
let reopenAfterQuit = false;
/** The quit under way, across its Try stopping again retries; cleared when the person keeps Trace open. */
let quitAttempt: { kept: boolean } | null = null;
/**
 * Trace stays open after all: what quitting stopped comes back. The resume list goes (this Trace's first load already
 * read the last one), so a crash later does not start the channels of a quit that never happened.
 */
function quitAborted() {
  // A quit called off (a Restart's, or an update's) happens later or not at all: no notice, nothing to start hidden for.
  dropControlNote(storageRoot); dropHiddenStart(storageRoot); stopChannelsOnQuit = false; restartAfterQuit = null; remoteRestarting = false;
  // An update's restart goes with it on a Mac, not on Windows, and automatic checks run again.
  restartForUpdate.quitCalledOff();
  if (!quitAttempt) return; quitAttempt = null;
  try { saveResume(storageRoot, []); } catch { hostHealth?.record('resume-list-failed'); }
  // Nor are bots' chats asked to go on by a later start: none was cut off.
  try { botChats?.quitCalledOff(); } catch { hostHealth?.record('resume-list-failed'); }
  void editorBridge.start().catch(() => hostHealth?.record('editor-bridge-unavailable'));
  // Stop all channels and quit stopped the bots' clock; kept open, it runs again (and sends the runner its table).
  bots?.start();
}
/** The clean-up of the quit under way has finished: its own last quit, and the updater's, pass before-quit (quit-plan.ts holdsQuit). */
let quitReady = false;
// Opening Trace again (Start menu, shortcut, Dock) while it runs shows the window it already has, instead of nothing.
// While it is quitting (saving memory summaries can take seconds after the window is gone), it opens again afterwards.
app.on('second-instance', (_event, argv) => {
  // Whatever started it met this Trace, so a start note the start service wrote for it is not this start's.
  dropStartNote(storageRoot);
  // Started hidden (at sign-in, or by another computer through the start service) while Trace runs or quits: nothing to
  // show, and no reason to open again after quitting (before, it set reopenAfterQuit).
  if (argv.includes('--hidden')) return;
  if (quitting) { if (!updateRestart && !scriptUpdate) { reopenAfterQuit = true; updates?.reopenAfterInstall(); } return; }
  if (!window || window.isDestroyed()) return; showWindow();
});
if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  // Before anything reads them, and only in the instance holding the lock: the old folder may still be in use until then.
  const activation = activateRestore(storageBase, profileRoot, storageRoot);
  if (activation.left.length) restoreNotice = activation.retry
    ? 'The restored data is active, but some of this computer’s pairings and settings were in use and could not be carried over from before the restore yet. Trace tries again when it next starts; until then some phones and linked computers may not connect.'
    : `The restored data is active, but some of this computer’s pairings and settings could not be carried over from before the restore. Pair those phones and computers again.${activation.left.includes('machine.json') ? ' Sync and your linked computers see this computer as a new one.' : ''}`;
  void offerToRemoveOldApp().catch(() => {});
  // On the ports they had last time, so agents the background runner kept running still reach them.
  const ports = savedPorts();
  void attention.start(ports.attention).then(() => savePorts()).catch(() => hostHealth?.record('attention-endpoint-unavailable'));
  void channelTools.start(ports.tools).then(() => savePorts()).catch(() => hostHealth?.record('channel-tools-unavailable'));
  void editorBridge.start().catch(() => hostHealth?.record('editor-bridge-unavailable'));
  // The tray icon from the start, so Quit is always within reach, once the preferences can be read.
  setTimeout(() => { try { updateTray(); } catch { hostHealth?.record('tray-unavailable'); } }, 1500);
  hostHealth = new HostHealth(storageRoot);
  // About once a second: a main process blocked 250 ms or more is recorded with the job that ran (see timed()).
  mainStalls.start((ms, job) => hostHealth?.stall('main', 'main-stall', ms, job));
  powerMonitor.on('suspend', () => mainStalls.skip()); powerMonitor.on('resume', () => { mainStalls.skip(); linked?.resumed(); connector?.wake(); });
  shownWindow.power(powerMonitor);
  powerMonitor.on('on-ac', () => awake.apply()); powerMonitor.on('on-battery', () => awake.apply());
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu()));
  // The kept process lister starts a few seconds in, so the first Stop does not wait for PowerShell to start (windows-tree.ts).
  setTimeout(() => warmProcessList(), 5000).unref?.();
  void clearAttachments(attachmentRoot);
  try { const dumps = path.join(storageRoot, 'crash-dumps'); fs.mkdirSync(dumps, { recursive: true, mode: 0o700 }); app.setPath('crashDumps', dumps); crashReporter.start({ uploadToServer: false, ignoreSystemCrashHandler: false }); void pruneCrashDumps(dumps).catch(() => {}); }
  catch { hostHealth.record('crash-dump-setup-unavailable'); }
  try { storage = new WorkspaceStorage(storageRoot, reportStorageError); }
  catch (error) { if (error instanceof HubError) storageFailure = error.message; }
  // Side chats' copies of Claude conversations and Codex threads are left out of the conversations to resume.
  nativeSessions.hiddenIds = () => new Set(storage?.sideRuns() ?? []);
  try {
    hub = new HubService(storageRoot, systemCipher);
    // Encrypted notes on Google Drive: the key comes from another linked computer, whose person is asked there, and the recovery code is shown in a dialog of its own, so neither reaches the window.
    hub.askComputers = (id) => firstKey(linked?.status().filter((item) => item.linked) ?? [], id, (computer, signal) => linked!.memoryKey(computer, id, signal));
    hub.showCode = async (code) => {
      const options = { type: 'info' as const, title: 'Recovery code', message: 'Recovery code for the notes on Google Drive', detail: `${code}\n\nAnyone with this code and your Google Drive can read the notes. Keep it in a password manager or on paper, not in Google Drive.\n\nCopy keeps it on the clipboard for a minute.`, buttons: ['Done', 'Copy'], defaultId: 0, cancelId: 0 };
      const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options); if (response !== 1) return;
      await clipboard.writeText(code); setTimeout(() => { void (async () => { if (await clipboard.readText() === code) await clipboard.writeText(''); })().catch(() => { /* Left as it is. */ }); }, 60_000).unref();
    };
    hub.projectName = (project) => { const own = channelProjects().find((item) => item.project === project); if (own) return path.basename(own.directory); const bot = bots?.store.bots().find((item) => botMemoryKey(item.id) === project); return bot ? `${bot.name} (bot)` : null; };
    // Its sync tick waits out a backup copying storage and an update restart, as the window's writes do (refuseDataWrite).
    hub.held = () => Boolean(backups?.busy) || updateRestart;
    // Today's total from the CLIs' logs goes to the sync folder, so the other computers' Today adds it in (todayEverywhere).
    hub.devices.dayTotals = () => dayUsage.totals();
    // A newer price list and model names from the downloads page, once a day (an installed Trace only: tests and source runs keep what they were built with).
    if (app.isPackaged) { const catalog = hub.catalog; void catalog.refresh(); setInterval(() => void catalog.refresh(), 6 * 60 * 60 * 1000).unref(); }
    hub.telemetry = new TelemetryService(path.join(path.dirname(hub.preferencesPath), 'telemetry'), () => preference((saved) => saved.prices, []), (usage) => {
      sendToRenderer(IPC_CHANNELS.usage, usage);
    }, (run) => {
      // Called once per run, so it must act: through the window that started the run, whichever window is current.
      const owner = runOwners.get(run.runId) ?? (window && !window.isDestroyed() ? window.webContents.id : undefined);
      if (owner === undefined) { hostHealth?.record('token-limit-stop-failed', 'no owner'); return; }
      void manager.stop(owner, { sessionId: run.sessionId, runId: run.runId }).catch(() => { hostHealth?.record('token-limit-stop-failed'); reportStorageError('The reported token limit was reached, but the process could not be stopped.'); });
    });
    hub.telemetry.onError = (_run, message) => { hostHealth?.record('telemetry-read-failed'); reportStorageError(message); };
    hub.telemetry.onConversation = (run, conversationId) => manager.notifyConversation(run.runId, conversationId);
    hub.telemetry.geminiHome = geminiAccountHome; hub.telemetry.findGeminiConversation = (cwd, since, known, profile) => geminiConversationSince(cwd, since, known, geminiAccountHome(profile)); hub.telemetry.findGeminiSubagents = (conversation, profile) => geminiSubagents(conversation, geminiAccountHome(profile));
    // Once, two minutes after starting (it reads Claude Code's older transcripts): each older reply's day.
    const telemetry = hub.telemetry; setTimeout(() => { try { telemetry.backfillDays([process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), ...claudeProfiles.list().map((profile) => claudeProfiles.directory(profile.id))]); } catch { hostHealth?.record('usage-days-backfill-failed'); } }, 120000).unref();
  } catch { /* Live sessions remain available without optional storage integrations. */ }
  if (hub) {
    const memoryHub = hub;
    autoMemory = new AutoMemory({
      memory: memoryHub.memory,
      enabled: () => { try { return memoryHub.preferences().automaticMemory !== false; } catch { return true; } },
      // Runs that kept going in the runner while Trace was closed keep their memory config files (auto-memory.ts).
      kept: () => runner()?.keptRuns?.() ?? Promise.resolve([]),
      server: path.join(__dirname, 'services', 'hub', 'memory-server.js'),
      executable: process.execPath, program: serverProgram, script: () => serverScript('memory'),
      scratch: path.join(storageRoot, 'auto-memory'),
      onWrite: (key) => memoryHub.trackProject(key),
      refresh: (key) => memoryHub.trackProject(key),
      sync: (key) => memoryHub.syncProject(key),
      // Shown in the window's banner, which the person can dismiss (only a saving failure stays until a save works).
      onNotice: (message) => { hostHealth?.record('auto-memory-notice'); reportStorageError(message); },
    });
    // Once startup settles: repair stale memory entries in the folders this computer has run agents in (issue #19).
    const sweeping = autoMemory; setTimeout(() => { try { sweeping.sweep([...new Set((memoryHub.telemetry?.list() ?? []).map((record) => record.cwd))]); } catch { hostHealth?.record('auto-memory-sweep-failed'); } }, 90000).unref();
  }
  /** Claude Design handoff import only (the Design workspace was removed). No window calls it yet; the planned Claude tab will. */
  const handoffs = new HandoffImport(async (source) => {
    const result = source === 'zip'
      ? await dialog.showOpenDialog(window!, { title: 'Import a Claude Design handoff bundle', properties: ['openFile'], filters: [{ name: 'ZIP bundle', extensions: ['zip'] }] })
      : await dialog.showOpenDialog(window!, { title: 'Import an extracted Claude Design handoff folder', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle(IPC_CHANNELS.designs, (_owner, payload) => {
    if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.');
    return handoffs.execute(payload);
  });
  // A folder is in use while a session runs in it or a saved tile is bound to it.
  const directoryInUse = (directory: string) => {
    if (bots?.objectives.using(directory)) return true;
    if (manager.usesDirectory(directory)) return true;
    const workspace = storage?.load();
    return Boolean(workspace?.sessions.some((session) => {
      const binding = session.binding.mode === 'independent' ? session.binding.cwd : workspace.rootDirectory;
      return Boolean(binding && isWithinDirectory(directory, binding));
    }));
  };
  const liveCoach = new LiveCoach(path.join(storageRoot, 'coaching'), (tip) => { sendToRenderer(IPC_CHANNELS.coachingEvent, tip); remote?.channelsChanged(); }, async (engine, profileId) => {
    const env = await freshHostEnvironment(); const executable = await findExecutable(engine, env).catch(() => null);
    return executable ? { executable, env: profileId ? claudeProfiles.forProvider(engine).environment(env, profileId) : env } : null;
  });
  if (hub?.telemetry) hub.telemetry.onLine = (run, config, raw) => liveCoach.observe(run, config, raw);
  const coaching = hub ? new CoachingService(storageRoot, hub.rules, directoryInUse, liveCoach) : null;
  handle(IPC_CHANNELS.coaching, (_owner, payload) => { if (!coaching) throw new HubError('COACHING_STORAGE', 'Local coaching storage is unavailable.'); if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.'); return coaching.execute(payload); });
  const diagnostics = new Diagnostics(claudeProfiles);
  verification = new Verification(storageRoot, async (profile) => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Run verification', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Run trusted project commands', message: `${profile.name} — ${profile.directory}`, detail: verificationDetail(profile) })).response === 0 && !updateRestart);
  // A task is sent and delivered only where its channel works (bindingProblem): channelFolder, as Undo reads it.
  const tasks = new Tasks(storageRoot, verification, channelFolder);
  /** The board changed outside the window (an agent's task tools, a plugin): it reads it again at once, not at its next 30 s look. */
  const tasksChanged = () => { sendToRenderer(IPC_CHANNELS.tasksChanged, null); };
  /** A task's status, however it is set (the window, an agent's task tools, the phone): one newly ready for review gets its pull request (task-pr.ts). */
  const setTaskStatus = async (payload: unknown) => {
    // Ready for review pushes a branch: not while a Mac script update would cut it off, from any of them.
    refuseDuringScriptUpdate(); refuseDataWrite();
    const id = (payload as { id?: unknown } | null)?.id; const before = tasks.list().find((task) => task.id === id)?.status;
    const result = await tasks.execute(payload) as Task | null;
    // Plugins hear it too (task.ready-for-review), once, whoever moved it.
    if (result?.status === 'review' && before !== 'review') { void taskPullRequests?.ready(result.id); plugins?.fire('task.ready-for-review', result.id, { project: storage?.load()?.rootDirectory ?? null, message: result.title ?? '' }); }
    return result;
  };
  channelTools.tasks = {
    enabled: () => { try { return hub?.preferences().taskTools !== false; } catch { return false; } },
    folderOf: (runId) => manager.running().find((run) => run.runId === runId)?.cwd ?? null,
    list: () => tasks.list(), changed: tasksChanged, notes: (id, notes) => { refuseDataWrite(); return tasks.setNotes(id, notes); },
    add: async (fields) => { refuseDataWrite(); return await tasks.execute({ action: 'task-save', ...fields, sessionId: null, scope: ['**'], status: 'queued', verificationId: null }) as Task; },
    status: async (id, status) => await setTaskStatus({ action: 'task-status', id, status }) as Task,
  };
  /** Bots for agents in channels (docs/bots.md, section 26), and what an agent would send one as the person. */
  const botsReady = () => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); return bots; };
  sendAsMe = new SendAsMe({
    bot: (folder, name) => botsReady().channelBot(folder, name), open: (bot) => botChats?.tiled(bot.chatSessionId) ?? false, say: (botId, text, bound) => sayToBot(botId, text, [], bound),
    tell: (sessionId, text) => { void sendToChannel(sessionId, text).catch(() => {}); },
    asked: (title, body, bot) => { desktopAlert({ title, body, target: { view: 'bots', bot } }); void remote?.assistantAlert(title, body).catch(() => {}); },
    changed: () => { sendToRenderer(IPC_CHANNELS.connectorChanged, null); remote?.assistantsChanged(); },
  });
  channelTools.bots = {
    botChat: (sessionId) => botsReady().store.bots().some((bot) => bot.chatSessionId === sessionId),
    folderOf: (runId) => manager.running().find((run) => run.runId === runId)?.cwd ?? null,
    bots: (folder) => botsReady().channelBots(folder), bot: (folder, name, reading) => botsReady().channelBot(folder, name, reading),
    message: (folder, name, from, text) => { refuseDataWrite(); return botsReady().messageFromChannel(folder, name, from, text); }, run: (botId, sessionId) => botsReady().channelRun(botId, sessionId),
    replies: (bot, count) => { if (bot.engine.engine === 'custom') return botsReady().runReplies(bot.id, count); const source = transcriptSource(bot.chatSessionId); return source ? writtenReplies(source.engine, source.file, count).map((reply) => reply.text) : []; },
    working: (bot) => manager.midTurn(bot.chatSessionId), waiting: (bot) => channelTools.waitingOf(bot.chatSessionId), doing: (bot) => botsReady().doing(bot),
    askAsPerson: (from, bot, folder, text) => { refuseDataWrite(); return sendAsMe!.ask(from, bot, folder, text); }, asking: (sessionId, botId) => sendAsMe!.asking(sessionId, botId),
    leads: (sessionId) => bots?.leads(sessionId) === true, teammates: (sessionId) => botsReady().teammates(sessionId), teammate: (sessionId, name) => botsReady().teammate(sessionId, name),
  };
  /**
   * Discord (docs/bots.md, section 18): its token kept only as the system encrypts it (systemCipher), and never sent to the
   * window; its state changes tell the window as the bots' do.
   */
  discord = new DiscordService(storageRoot, { version: app.getVersion(), cipher: systemCipher, ...(testDiscord() ?? {}),
    // Two bots of one name (names are a team's own) get channels named after their team too: `channel`.
    bots: () => { if (!bots) return []; let saved: ReturnType<BotService['store']['bots']>; try { saved = bots.store.bots(); } catch { return []; } return saved.map((bot) => ({ id: bot.id, name: bot.name, ...(bots!.discordTeam(bot) ? { team: bots!.discordTeam(bot)! } : {}), discord: bots!.extra.discord(bot.id), engine: bot.engine.engine, permissions: bot.permissions, chatSessionId: bot.chatSessionId, routines: bot.routines.map((routine) => routine.name), away: bots!.runsAway(bot), minutesPerRun: bot.budgets.minutesPerRun })); },
    // Owners talk to bots from Discord (docs/bots.md, section 19): their messages are capped turns in the bot's chat, a few
    // words are commands, and approvals are answered here as from a phone (chatRemote), never raising a chat's level.
    talk: {
      ...asleep,
      turn: (botId, text, images, level, marker) => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); return bots.discordTurn(botId, text, images, level, marker); },
      run: async (botId, name) => {
        if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.');
        await bots.discordRun(botId, name);
      },
      paused: (botId) => { try { return bots?.discordPaused(botId) ?? null; } catch { return null; } },
      pause: async (botId, paused) => { const data = await bots?.execute({ action: 'bot-pause', id: botId, paused }) as BotData | undefined; return data?.bots.find((bot) => bot.id === botId); },
      resumeAll: async () => { await bots?.execute({ action: 'bot-pause-all', paused: false }); },
      stop: (by) => bots?.stopAll(by),
      interrupt: (sessionId) => { manager.interruptTurn(sessionId); },
      keep: (name, bytes) => saveAttachment(attachmentRoot, name, Buffer.from(bytes).toString('base64')),
      status: (botId) => bots?.discordStatus(botId) ?? 'Bots are unavailable on this computer.', team: (botId) => bots?.discordTeamStatus(botId) ?? 'Bots are unavailable on this computer.',
      routineIn: (sessionId) => Boolean(bots?.routineIn(sessionId)),
      answer: (reference, requestId, allow, allowEdits, answers) => manager.chatRemote({ action: 'answer', ...reference, requestId, allow, ...(allowEdits ? { allowEdits: true } : {}), ...(answers ? { answers } : {}) }),
      notify: (title, body) => desktopAlert({ title, body, target: { view: 'bots' } }, true),
    } satisfies TalkHost & SleepTold,
    switchOff: (botId) => { bots?.extra.setBot(botId, { discord: null }); sendToRenderer(IPC_CHANNELS.botsChanged, null); },
    notify: (title, body) => desktopAlert({ title, body, target: { view: 'settings', section: 'discord' } }, true),
    changed: () => sendToRenderer(IPC_CHANNELS.botsChanged, null),
    open: (url) => shell.openExternal(url),
  });
  /** Bots (docs/bots.md): their clock and queue here, the runner's table for when Trace is away, GitHub events and webhooks. */
  const impacts = () => {
    const chats = botChats?.list() ?? [];
    return manager.updateImpact(keptThroughUpdate(), preference(saved => saved.resumeOnStart !== false, true)).map(run => {
      const bot = chats.find(c => c.sessionId === run.sessionId);
      return { ...run, name: bot?.name || run.engine + ' · PID ' + run.pid, bot: bot?.botId };
    });
  };
  // The page names the window's own channels itself; the name here is for what has no channel there (a bot's chat).
  const trackedPrograms = (): Tracked[] => [{ id: 'trace', kind: 'trace', pid: process.pid, name: 'Trace itself' }, ...(background?.pid ? [{ id: 'trace', kind: 'trace' as const, pid: background.pid, name: 'Trace itself' }] : []),
    ...impacts().map((run): Tracked => ({ id: run.sessionId, kind: 'channel', pid: run.pid, name: run.bot ? run.name : '', engine: run.engine, sessionId: run.sessionId }))];
  systemHealth = new SystemMonitor({ tracked: trackedPrograms, stalls: () => hostHealth?.report().stalls ?? [], folder: storageRoot }); systemHealth.start();
  const updateSummary = () => impacts().map(r => '\n' + r.name + ' — ' + r.update).join('');
  const objectiveAccounts = () => claudeProfiles.all().filter(p => !p.provider || p.provider === 'claude' || p.provider === 'codex')
    .map(p => ({ name: p.name, id: p.id, provider: p.provider ?? 'claude' }));
  bots = new BotService(storageRoot, {
    objectives: {
      accounts: objectiveAccounts,
      occupied: () => botChats?.list().filter(c => c.status === 'starting' || c.busy || c.waiting).length ?? 0,
      busy: bot => !!botChats?.list().some(c => c.botId === bot.id && (c.busy || c.waiting || c.queued)),
      confirm: async (team, options, origin, endpoint) => {
        const selected = objectiveAccounts().filter(a => options.accounts.includes(a.id)).map(a => a.provider + ' · ' + a.name);
        const detail = [team.directory, 'Lead: ' + team.bots.find(b => b.id === team.lead)?.name,
          'The lead can approve project source reads and Git checks. Project context is sent to the selected bots’ providers.',
          !options.edits ? 'Read only.' : options.mode && options.mode !== 'separate' ? 'Stage reviewed edits in order on one managed worktree.' : 'Allow reviewed text edits in separate worktrees.',
          ...(options.mode === 'sandbox' ? ['Allow workers to run shell commands without individual prompts on filtered tracked source copies in local Docker at ' + endpoint + ' (node:22-bookworm). No host mounts or container network. The local CLI sends selected output to its provider. Only lead-reviewed text changes leave the container for the worktree. No automatic npm checks.'] : endpoint ? [(managedMode(options.mode) ? 'Send the entire tracked project snapshot, including committed secrets, to ' + endpoint + ' for npm installs and tests. Each attempt can incur provider charges outside the model budget. ' :
            'Send the entire tracked project snapshot to Docker at ' + endpoint + ' and run npm install scripts and checks in node:22-bookworm. ') +
            (options.network ? 'Network access is ON. Project code can send data out.' : 'Sandbox internet access is off.') +
            ' Failed output may go to your bots. Up to ' + (options.repairs ?? 0) + ' repair jobs.'] : []),
          ...(options.maxUsd ? ['Estimated cost limit $' + options.maxUsd + ' between calls. In-flight calls can exceed this.'] : []),
          ...(options.idleSeconds ? ['Stop a silent model call after ' + options.idleSeconds + ' seconds.'] : []),
          ...(options.minutes ? ['Stop after ' + options.minutes + ' minutes, including pauses and time with Trace closed, but not this computer’s sleep while Trace is open.'] : []),
          origin ? 'Push new branches and open draft pull requests on github.com/' + origin + '. No merges.' : 'No publishing.',
          'Fallback accounts: ' + (selected.join(', ') || 'none') + '.',
          options.maxJobs + ' jobs, ' + options.maxCalls + ' calls, ' + options.maxTokens + ' tokens (checked between calls). Continues after restart.',
          options.objective].join('\n\n');
        return (await dialog.showMessageBox(window!, { title: 'Team objective', type: 'question', message: 'Start this objective?', detail,
          buttons: ['Start objective', 'Cancel'], defaultId: 1, cancelId: 1 })).response === 0;
      },
      tree: async directory => {
        if (!worktrees) throw new HubError('WORKTREE_BUSY', 'Wait for Trace to finish starting.');
        const { id, directory: folder, branch } = await worktrees.execute({ action: 'worktree-create', directory }, undefined, true) as import('../shared/project-tools').ManagedWorktree;
        return { id, directory: folder, branch };
      },
      owns: (directory, tree) => !!worktrees?.list().some(w => w.id === tree.id && w.directory === tree.directory && w.branch === tree.branch && path.resolve(w.repository) === directory),
      diagnostics: async (members, workers) => {
        const usage = await processUsage();
        const metrics = app.getAppMetrics();
        const resources: import('../shared/team-ops').ResourceRow[] = [];
        const seen = new Set<number>();
        for (const w of BrowserWindow.getAllWindows()) {
          if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
          const pid = w.webContents.getOSProcessId();
          const metric = metrics.find(m => m.pid === pid);
          if (metric && !seen.has(pid)) resources.push({ name: (w === window ? 'Workspace' : 'Window ' + w.id), cpu: Math.round(metric.cpu.percentCPUUsage * 10) / 10, memory: Math.round(metric.memory.workingSetSize / 1024) });
          seen.add(pid);
        }
        for (const r of impacts()) {
          const u = hub?.telemetry?.runUsage(r.runId);
          resources.push({ name: r.name, update: r.update, ...usage(r.pid), tokens: u && !u.unreported ? totalTokens(u) : undefined });
        }
        for (const b of members) {
          const a = workers.get(b.id);
          if (a) resources.push({ name: b.name + ' · objective', update: 'Blocks restart', ...usage(a.pid), tokens: a.goal.usage[b.id], status: a.job?.title ?? 'Planning' });
        }
        const holds = (held => held ? heldList(held).map(h => 'An update waits for ' + h + '.') : [])(updateHeld());
        const stalls = (hostHealth?.report().stalls ?? []).slice(-8).reverse().map(s => ({ time: s.time, event: [s.side, s.kind, s.ms == null ? '' : s.ms + ' ms', s.job].filter(Boolean).join(' · ') }));
        return { resources, holds, stalls };
      },
    },
    confirmFileReview: async (name, directory, checks) => (await dialog.showMessageBox(window!, checks ? {
      type: 'question', title: 'Team project checks', buttons: ['Let the lead review checks', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Let ' + name + ' review read-only Git checks in ' + directory + '?',
      detail: 'On delegated jobs Trace can return the current commit, source file names, status or a whitespace check to the teammate. Each check uses a lead review and can add a teammate turn. This never authorizes a shell, writes, network access or merges.',
    } : {
      type: 'question', title: 'Team file requests', buttons: ['Let the lead decide', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Let ' + name + ' approve or decline individual file requests in ' + directory + '?',
      detail: 'Only existing project source files on jobs this lead delegates in the Team room qualify. Each review uses a separate model call with the task and proposed change. Commands, merges, broader access and uncertain requests still need you.',
    })).response === 0,
    pendingFile: (ref, cwd, engine) => botChats?.owns(ref.sessionId) && !botChats.tiled(ref.sessionId)
      ? manager.pendingBotFile(ref.sessionId, ref.runId, ref.requestId, cwd, engine) : undefined,
    answerFile: (ref, allow) => manager.chatRemote({ action: 'answer', ...ref, allow }),
    ready: () => workspaceLoaded && Boolean(window && !window.isDestroyed()),
    held: () => updateRestart || scriptUpdate ? 'Trace is installing an update.' : backups?.busy ? 'A backup or restore is running.' : null,
    // The routine's turn is capped at the routine level here, where the chat runs (docs/bots.md, section 7): the window
    // only sends the message. A message not sent (held, or the chat could not open) lifts the cap at once. A window that
    // did not answer may still send it later: that message is capped when it comes.
    deliver: async (request, turn) => {
      // A bot's chat that is no channel is the host's own (docs/bots.md, section 22): delivered here, with no window needed.
      if (botChats && !botChats.tiled(request.sessionId)) return botChats.deliver(request, turn);
      // A tile still running in the folder the bot had: its turn, with what it may do in its own folder, is not for there (the window only sends).
      if (manager.runsElsewhere(request.sessionId, request.directory)) throw new HubError('BOT_CHAT_FOLDER', `${request.title}’s chat is open as a channel that still runs in another folder than the bot’s, so nothing was sent. Stop or close that channel, then try again.`);
      // As the host's own chats do: held, and tried again, while Codex works.
      if (turn.strict && manager.strictBusy(request.sessionId)) return 'held';
      manager.capTurn(request.sessionId, turn.level, turn.marker, undefined, turn.strict, turn.alone);
      let answer: 'held' | void; try { answer = await askWindowFor(request, IPC_CHANNELS.botRun); } catch (error) { manager.uncapTurn(request.sessionId, true); throw error; }
      if (answer === 'held') { manager.uncapTurn(request.sessionId); return 'held'; } return 'sent';
    },
    mayBuildFor: (sessionId, bot) => { const may = connector?.botLimits(sessionId) ?? null; return may && may(connectorBot(bot, bots?.teams.teamFolder(bot) ?? null, bots?.profileOf(bot) ?? null, accountLabels()), true); },
    nameAccount: accountError,
    claudeHome: (profileId, provider = 'claude') => claudeProfiles.forProvider(provider).directory(profileId),
    // Outgoing webhooks' signing secrets are kept only as the system encrypts them (docs/bots.md, section 17).
    cipher: systemCipher,
    // http to a Tailscale address only when it is one of this computer's tailnet's devices; read once a minute at most.
    tailnet: async () => { if (tailnetRead && Date.now() - tailnetRead.at < 60_000) return tailnetRead.addresses; const addresses = await tailnetAddresses(tailscaleRunner()).catch(() => null); tailnetRead = { at: Date.now(), addresses }; return addresses; },
    hasConversation: (engine, conversation, profile) => { try { return Boolean(nativeSessions.source(engine, conversation, profile ?? undefined)); } catch { return false; } },
    memoryServer: (bot, key, folder, ownOnly) => autoMemory?.botServer(path.join(storageRoot, 'bots', bot.id, 'memory.mcp.json'), key ?? projectMemoryKey(folder), folder, ownOnly) ?? null,
    // Discord's stop says so in the chat ("Stopped from Discord."); a pause or a removal says "Stopped." (`by` 'trace').
    // A paused or removed bot's chat that leads a Round Table: the table's turns stop too, so the bot does not work on through it.
    // Its answer: whether a reply was under way (a room turn's Stop waits for one that has not opened yet: section 23.8).
    interruptChat: (sessionId, by) => { if (by === 'trace') manager.stopTableOf(sessionId); return manager.interruptTurn(sessionId, by ?? 'discord'); },
    // A team is added only for a folder on the host's own list of projects (docs/bots.md, section 21).
    knownProject: (directory) => knownProject(directory),
    verifyPanelRules: (directory) => {
      if (!hub) throw new HubError('STORAGE_UNAVAILABLE', 'Shared rules storage is unavailable.');
      hub.rules.verifyLaunch(directory);
    },
    chatNow: (sessionId) => { const state = manager.chatState(sessionId); return { working: manager.midTurn(sessionId), waiting: state?.awaiting === true || channelTools.waitingOf(sessionId) !== null, queued: botChats?.queuedFor(sessionId) ?? 0, ...(state?.turn ? { turn: state.turn } : {}) }; },
    chatStamp: (sessionId) => manager.stampOf(sessionId), atTable: (sessionId) => manager.seatedAtTable(sessionId),
    stopChat: (sessionId) => { const run = manager.running().find((item) => item.sessionId === sessionId); const owner = run ? runOwners.get(run.runId) : undefined; if (run && owner !== undefined) void manager.stop(owner, { sessionId, runId: run.runId }).catch(() => hostHealth?.record('bot-chat-stop-failed')); },
    ghCheck: writeGhCheck(path.join(storageRoot, 'bots', 'bin'), process.execPath, path.join(__dirname, 'services', 'bots', 'gh-check.js')),
    sandbox: request => agentSandbox(request, detail => window ? confirmSandbox(window.webContents.id, detail) : Promise.resolve(false)),
    prepare: async (bot, args, stdin, profileOverride) => {
      // Found once a minute per CLI: the runner's table seals every schedule routine at once, and each find runs the CLI twice.
      const engine = bot.engine.engine as 'claude' | 'codex'; const env = await freshHostEnvironment(); const known = botEngines.get(engine);
      const found = known && Date.now() - known.at < 60_000 ? known.found : await discoverEngine(engine, env); botEngines.set(engine, { at: known && known.found === found ? known.at : Date.now(), found });
      if (!found.executable) throw new HubError('ENGINE_UNAVAILABLE', found.info.error ?? 'The bot’s CLI is not installed.');
      // As a chat's environment, without another agent's session variables or Trace's per-run secrets; a Claude Code bot
      // signed in as its account profile as a channel on that profile is (CLAUDE_CONFIG_DIR, its sign-in overrides
      // cleared), so its usage and limits count under that profile. A profile since removed refuses the run.
      const profile = profileOverride === undefined ? bots!.profileOf(bot) : profileOverride;
      const signed = profile ? claudeProfiles.forProvider(engine).environment({ ...env, ...found.executable.extraEnv }, profile) : { ...env, ...found.executable.extraEnv };
      if (profile && (accounts.activeProfileId === profile || (await discoverEngine(engine, signed, { authentication: true })).info.authentication?.state !== 'authenticated')) throw new HubError('PROFILE_LOGIN_REQUIRED', 'Connect this bot’s account in Settings → Accounts.');
      agentUpdates?.refuse(engine);
      return { file: found.executable.file, args: [...found.executable.prefixArgs, ...args(found.info)], cwd: bots!.store.folderOf(bot), env: signed, stdin } satisfies SealedSpawn;
    },
    run: (spawn, minutes, idleSeconds) => sealedRun(spawn, minutes, idleSeconds),
    ...asleep,
    runner: () => { const held = runner(); return held instanceof BackgroundRunner ? held : null; },
    // A superseded note (a retired lesson) and the retiring note are left out (docs/bots.md, section 12).
    memoryTitles: (key) => liveNotes(hub?.memory.list(key) ?? []),
    skill: watchNote,
    writeMemory: (key, title, content, supersedes) => { if (!hub) return; refuseDataWrite(); return (hub.execute({ action: 'memory-write', project: key, title: title.slice(0, 200), content: content.slice(0, 60000), author: 'human', ...(supersedes ? { supersedes } : {}) }) as MemoryNote).id; },
    notify: (title, body) => desktopAlert({ title, body, target: { view: 'bots' } }, true),
    // Phones that turned alerts on (docs/bots.md, section 14); quiet hours, dedupe and caps are the bots' (bots/notify.ts).
    botAlert: (botId, title, body) => remote?.botAlert(botId, title, body) ?? false,
    notice: (sessionId, text) => { const run = manager.running().find((item) => item.sessionId === sessionId); if (!run) return; const envelope = { sessionId, runId: run.runId, event: { type: 'notice' as const, text: text.slice(0, 4500) } }; sendToRenderer(IPC_CHANNELS.chatEvent, envelope); try { remote?.onChat(envelope); } catch { hostHealth?.record('remote-event-failed'); } },
    // A bot's level, agent, model or folder changed in its settings: its running chat takes them (BotChats.refresh).
    changed: () => { sendToRenderer(IPC_CHANNELS.botsChanged, null); updateTray(); try { botChats?.refresh(); } catch { hostHealth?.record('bot-chats-event-failed'); } },
    discord, usage: () => hub?.telemetry ?? null,
    hooks: { want: (on) => { void localHooks.want(on).then(() => sendToRenderer(IPC_CHANNELS.botsChanged, null), () => hostHealth?.record('bot-hooks-unavailable')); }, address: () => ({ url: localHooks.url, error: localHooks.error }) },
    // Task routines (scheduled jobs until they became routines): the clock is here, so runs happen while the window is
    // hidden; the window opens each run's channel.
    tasks: {
      // As the window counts them (placesLeft): every saved channel, a Round Table's hidden seats too, but not one marked finished, which closes for a new one.
      channelsFull: (replace) => (storage?.load()?.sessions ?? []).filter((session) => session.id !== replace && !(finishedChannels.includes(session.id) && !session.roundTable)).length >= MAX_CHANNELS,
      channelRunning: (sessionId) => manager.running().some((run) => run.sessionId === sessionId),
      task: (id) => tasks.list().find((task) => task.id === id), list: () => tasks.list(),
      add: async (fields) => await tasks.execute({ action: 'task-save', ...fields, scope: ['**'], status: 'queued', verificationId: null }) as Task,
      note: (id, note) => { const task = tasks.list().find((item) => item.id === id); if (task) tasks.setNotes(id, [task.notes, note].filter(Boolean).join('\n').slice(-2000)); },
      open: (request) => askWindow(request, IPC_CHANNELS.scheduledRun),
      changed: tasksChanged,
    },
  } satisfies BotHost & SleepTold);
  /**
   * Bots' chats on the Bots page (docs/bots.md, section 22): the host runs each (HOST_OWNER) with no tile, starts it when a
   * message is for it, stops it when idle, and keeps its conversation per bot on this computer (bot-chats.json). A test's
   * Trace (source runs only) may shorten the idle stop: CODING_HUB_TEST_BOT_CHAT_IDLE_MS.
   */
  const testIdle = !app.isPackaged && Number(process.env.CODING_HUB_TEST_BOT_CHAT_IDLE_MS) > 0 ? { idleMs: Number(process.env.CODING_HUB_TEST_BOT_CHAT_IDLE_MS) } : {};
  botChats = new BotChats(storageRoot, {
    reserved: () => bots?.objectives.seats ?? 0, ...asleep,
    bots: () => bots?.store.bots() ?? [],
    // Only a pause of the bot or its team holds its chat; Pause all leaves chats as they were (docs/bots.md, section 7).
    refusal: (bot) => bots?.chatRefusal(bot.chatSessionId) ?? null,
    removed: (botId) => Boolean(bots?.trash.holds(botId)),
    folderOf: (bot) => bots!.store.folderOf(bot), teamFolder: (bot) => bots!.teams.teamFolder(bot), profileOf: (bot) => bots!.profileOf(bot), inWorkspace,
    // Its tools are listed as its chat starts, so a bot that leads its team now, or no longer, starts again. A chat with no stamp is none of these.
    restamped: (bot) => { const stamp = manager.stampOf(bot.chatSessionId); try { return typeof stamp === 'string' && stamp !== bots!.launchStamp(bot); } catch { return false; } },
    // A bot's chat that is still a channel: the conversation it is saved with, kept for the bot so its page goes on with it once the channel is closed.
    tiles: () => (storage?.load()?.sessions ?? []).flatMap((session) => { const config = session.config as { chat?: boolean; resumeId?: string; accountProfileId?: string }; return config.chat && config.resumeId ? [{ sessionId: session.id, engine: session.config.engine, conversation: config.resumeId, profile: config.accountProfileId ?? null, cwd: session.binding && 'cwd' in session.binding ? session.binding.cwd : null }] : []; }),
    hasConversation: (engine, conversation, profile) => { try { return Boolean(nativeSessions.source(engine, conversation, profile ?? undefined)); } catch { return false; } },
    // The same refusals as a channel's start (handle(startSession)), each saying when the chat can start.
    start: async (sessionId, cwd, config) => {
      if (updateRestart) throw new HubError('HOST_CLOSING', 'Trace is preparing to install an update, so the bot’s chat did not start. It starts once Trace has restarted.'); refuseDuringScriptUpdate();
      if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running, so the bot’s chat did not start. Try again once it is done.');
      // As a channel's start is refused (handle()): no agent starts in the project while Git delivery or a reviewed workflow works in it, nor in a worktree being removed.
      if (delivery?.running || workflows?.running) throw new HubError('DELIVERY_BUSY', 'Git delivery is running, so the bot’s chat did not start. Send the message again once it has finished.');
      if (worktrees?.removingFolder(cwd)) throw new HubError('WORKTREE_BUSY', 'The bot’s folder is a worktree that is being removed, so its chat did not start. Choose another folder in its settings.');
      if ('accountProfileId' in config && config.accountProfileId && accounts.activeProfileId === config.accountProfileId) throw new HubError('PROFILE_BUSY', 'Finish or cancel this account’s login, then send the message again.');
      const run = await launchRules.start(sessionId, () => manager.start(HOST_OWNER, { sessionId, cwd, config, cols: 100, rows: 30 })); return { runId: run.runId };
    },
    stop: (sessionId, runId) => manager.stop(HOST_OWNER, { sessionId, runId }),
    // The person's own message from the page is the window's (it shows it at once); every other is marked for the window to add.
    send: (reference, text, images, shown) => { if (shown) manager.chat(HOST_OWNER, { action: 'send', ...reference, text, images }); else manager.chatRemote({ action: 'send', ...reference, text, images }); },
    state: (sessionId) => manager.chatState(sessionId),
    cap: (sessionId, level, marker, strict, alone) => manager.capTurn(sessionId, level, marker, undefined, strict, alone), uncap: (sessionId) => manager.uncapTurn(sessionId),
    replay: (sessionId) => manager.replayChat(sessionId),
    notice: (sessionId, text) => { const run = manager.running().find((item) => item.sessionId === sessionId); if (!run) return; const envelope = { sessionId, runId: run.runId, event: { type: 'notice' as const, text: text.slice(0, 4500) } }; sendToRenderer(IPC_CHANNELS.chatEvent, envelope); try { remote?.onChat(envelope); } catch { hostHealth?.record('remote-event-failed'); } },
    interrupt: (sessionId) => { manager.interruptTurn(sessionId, 'trace'); },
    setLevel: (reference, level) => manager.chat(HOST_OWNER, { action: 'permissions', ...reference, level }),
    // Said once a window is there to say it to (the bot-chat-list it asks for as it opens), and kept in the health record.
    unreadable: () => { hostHealth?.record('bot-chats-unreadable'); botChatsUnread = true; },
    // A chat that ended with a routine's or a Team room request's turn under way: that run ends now, failed, with why. Not as Trace
    // quits: a run cut off by a quit is the next start's to record, and to run once more (BotService.reconcile).
    lost: (sessionId, why) => { if (quitAttempt) return; try { bots?.chatLost(sessionId, why); } catch { hostHealth?.record('bots-event-failed'); } },
    // A kept chat whose routine's (or room request's) reply ended while Trace was closed: that run is not made again (BotService.keptEnded).
    keptEnded: (sessionId) => { try { bots?.keptEnded(sessionId); } catch { hostHealth?.record('bots-event-failed'); } },
    changed: (list) => { sendToRenderer(IPC_CHANNELS.botChats, list); try { remote?.botChatsChanged(); } catch { hostHealth?.record('remote-event-failed'); } },
    kept: async () => await runner()?.kept().catch(() => []) ?? [],
    continueOn: () => preference((saved) => saved.resumeOnStart !== false, true),
  } satisfies BotChatsHost & SleepTold, testIdle);
  // Scheduled jobs become bot routines, once (docs/bots.md, section 10): before the clock starts, so none is run twice.
  try {
    const moved = migrateScheduledJobs(storageRoot, bots.store);
    if (moved && 'error' in moved) { hostHealth?.record('jobs-migration-failed'); desktopAlert({ title: 'Scheduled jobs were not moved to Bots', body: moved.error, target: { view: 'bots' } }, true); }
    else if (moved) hostHealth?.record('jobs-migrated', `${moved.moved} jobs into ${moved.bots} bots`);
  } catch { hostHealth?.record('jobs-migration-failed'); }
  bots.start(); discord.start();
  // Bots' chats the background runner kept through a quit are taken up, and those a quit cut off mid-reply are asked to go on.
  botChats.start(); void botChats.takeUp().then(async () => {
    if (preference((saved) => saved.resumeOnStart !== false, true))
      await bots?.resumePanels(await runner()?.kept() ?? []);
  }).catch(() => hostHealth?.record('bot-chats-take-up-failed'));
  // A check a few minutes after start, then every 6 hours, each engine only while nothing of it runs. A test's Trace
  // (CODING_HUB_TEST_NO_CLI_UPDATES, set by every smoke) never checks or updates the person's CLIs.
  agentUpdates = new AgentUpdates(storageRoot, {
    automatic: () => preference((saved) => saved.updateAgents !== false, true), engineOn: (engine) => engineUse()[engine],
    busy: (engine) => manager.usesEngine(engine) || Boolean(bots?.freshEngines().has(engine)) || accounts.active || updateRestart || scriptUpdate || Boolean(backups?.busy),
    kept: async () => { const held = runner(); return held instanceof BackgroundRunner ? held.keptEngines() : []; },
    find: async (engine) => discoverEngine(engine, await freshHostEnvironment(), { authentication: false }), environment: () => freshHostEnvironment(), record: (event) => hostHealth?.record(event),
  }, { disabled: process.env.CODING_HUB_TEST_NO_CLI_UPDATES === '1' });
  agentUpdates.start();
  // GitHub events for routines: the PR watch's gh, read only, every 2 minutes; it waits out updates and backups.
  new GitHubWatch(storageRoot, { api: async (route) => { const read = await gh(['api', '-H', 'Accept: application/vnd.github+json', route]); if (read.code !== 0) throw new HubError('BOTS_GH', 'GitHub CLI could not read it.'); return JSON.parse(read.stdout) as unknown; },
    routines: () => bots?.githubRoutines() ?? [], fire: (botId, routineId, fired, details) => { bots?.fire(botId, routineId, fired, details); }, held: () => updateRestart || scriptUpdate || Boolean(backups?.busy) || !workspaceLoaded }).start();
  // Plugins: the API they call back on, and the service that runs them (docs/plugins.md).
  pluginApi = new PluginApi({
    plugin: (id, token) => plugins?.pluginOfToken(id, token) ?? null,
    channels: () => channelList(), replies: (sessionId, count) => channelReplies(sessionId, count), waiting: (sessionId) => channelTools.waitingOf(sessionId), wait: (sessionId, timeout) => channelTools.waitFor(sessionId, timeout),
    send: (sessionId, text) => sendToChannel(sessionId, text), heldFor: (sessionId) => drafts.reason(sessionId), control: (sessionId, control) => controlChannel(sessionId, control), add: (engine, chat) => addChannel(engine, chat),
    tasks: () => { const shown = channelList(); return (tasks.list()).map((task) => ({ id: task.id, title: task.title, status: task.status, channel: shown.find((item) => item.sessionId === task.sessionId)?.channel ?? null })); },
    addTask: async (title, details, sessionId) => { refuseDataWrite(); const directory = storage?.load()?.rootDirectory; if (!directory) throw new HubError('PLUGIN_API_PROJECT', 'Open a project in Trace first: a task belongs to one.'); const saved = await tasks.execute({ action: 'task-save', title, ...(details ? { details } : {}), directory, sessionId, scope: ['**'], status: 'queued', notes: '', verificationId: null }) as { id: string }; tasksChanged(); return { id: saved.id }; },
    notify: (title, body) => desktopAlert({ title, body, target: { view: 'skills' } }, true),
  });
  void pluginApi.start().catch(() => hostHealth?.record('plugin-api-unavailable'));
  const traceCli = writeTraceCli(path.join(storageRoot, 'plugins', 'bin'));
  plugins = new Plugins(storageRoot, {
    version: app.getVersion(), environment: () => hostEnvironment(),
    api: (id, token) => ({ url: pluginApi?.url(id, token) ?? '', cli: traceCli }),
    confirm: async (preview) => (await dialog.showMessageBox(window!, { type: 'warning', buttons: [preview.title.split(' ')[0] === 'Link' ? 'Add plugin' : `${preview.title.split(' ')[0]} plugin`, 'Cancel'], defaultId: 1, cancelId: 1, title: preview.title, message: `${preview.title}? It runs as you, on this computer, and nobody has reviewed it.`,
      detail: [`${preview.title.startsWith('Link') ? 'Folder' : 'From'}: ${preview.folder}`, `Version ${preview.manifest.version}${preview.manifest.description ? ` · ${preview.manifest.description}` : ''}`, `It may use Trace to: ${preview.manifest.permissions.length ? preview.manifest.permissions.join(', ') : 'nothing'}`, '', 'Every command it may run:', ...preview.commands.map((item) => `  ${item.what}: ${item.command.map((part) => /\s/.test(part) ? JSON.stringify(part) : part).join(' ')}`)].join('\n') })).response === 0,
    context: (sessionId, repository) => pluginContext(sessionId, repository),
    failed: (name, what, why) => desktopAlert({ title: `${name} failed`, body: `${what}: ${why}`, target: { view: 'skills' } }),
  // Smoke tests fetch "GitHub" plugins from local repositories (<folder>/<owner>/<repo>); never set in use.
  }, process.env.CODING_HUB_TEST_PLUGIN_GIT ? { url: (owner, name) => path.join(process.env.CODING_HUB_TEST_PLUGIN_GIT!, owner, name) } : {});
  setTimeout(() => plugins?.fire('trace.started', 'trace', { project: storage?.load()?.rootDirectory ?? null }), 3000);
  // Once a day, where each GitHub plugin's branch or tag is now: the Plugins page offers Update; nothing installs by itself.
  const checkPlugins = () => void plugins?.checkUpdates().catch(() => hostHealth?.record('plugin-update-check-failed'));
  setTimeout(checkPlugins, 60_000).unref?.(); setInterval(checkPlugins, 24 * 60 * 60_000).unref?.();
  eventHooks = new EventHooks(storageRoot, async (item) => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Save event hook', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Run a program on an event', message: `When a channel ${item.event === 'needs-you' ? 'needs you' : item.event === 'turn-ended' ? 'ends its turn' : 'fails'}, Trace will run:`, detail: [item.program, ...item.args].map((part) => /\s/.test(part) ? JSON.stringify(part) : part).join(' ') + '\n\nIt runs as you, without a shell, with the channel\'s number, name, folder and message in TRACE_* environment variables. Save it only if you trust this program.' })).response === 0);
  customAgents = new CustomAgents(storageRoot, {
    confirmSave: async (agent) => (await dialog.showMessageBox(window!, { type: 'warning', buttons: [agent.activate ? 'Turn on agent' : 'Save agent', 'Cancel'], defaultId: 1, cancelId: 1, title: agent.activate ? 'Turn on a custom agent' : 'Add a custom agent', message: `${agent.activate ? 'Turn on' : 'Save'} ${agent.name}? Trace will run this program as you, in the folders of the channels you start with it:`, detail: `${agent.detail}

It runs without a shell. Save it only if you trust this program.` })).response === 0,
    confirmRun: async (run) => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Run', 'Cancel'], defaultId: 1, cancelId: 1, title: run.title, message: run.message, detail: run.detail })).response === 0,
  // "From a list" fetches from local repositories in smoke tests, as plugins do; never set in use.
  }, process.env.CODING_HUB_TEST_PLUGIN_GIT ? { github: { url: (owner, name) => path.join(process.env.CODING_HUB_TEST_PLUGIN_GIT!, owner, name) } } : {});
  // Hermes turns a Trace that crashed or was ended could not stop: stopped in Hermes' gateway now (docs/hermes.md, Stop).
  { const left = hermesTurns().list(); if (left.length) cancelHermes(left); }
  try { for (const { id } of claudeProfiles.forProvider('hermes').list()) { const left = hermesTurns(id).list(); if (left.length) cancelHermes(left, id); } } catch { hostHealth?.record('hermes-cancel-failed'); }
  const experiments = new Experiments(storageRoot, (id) => Boolean(storage?.history().some((run) => run.runId === id)));
  /**
   * The long jobs besides channels and backups that an update, a backup or a restart would cut off: one list for all three
   * (AGENTS.md rule 9), each with its words in update-holds.ts. An objective is part of bots.running: said as itself.
   */
  const longWork = (): Record<Exclude<Work, 'backup'>, boolean> => { const objective = Boolean(bots?.objectives.running); return {
    sandbox: sandboxBusy(), objective, bots: !objective && Boolean(bots?.running), signIn: accounts.active, taskPullRequest: Boolean(taskPullRequests?.running) || autoChecks.holding, delivery: Boolean(delivery?.running),
    projectSetup: projectSetup.active, projectChecks: Boolean(projectChecks?.running), verification: Boolean(verification?.running), workflow: Boolean(workflows?.running), worktree: Boolean(worktrees?.active), worktreeSetup: Boolean(worktreeSetup?.running), tableCopy: Boolean(tableCopies?.running),
    turnSnapshot: turnSnapshots.running, remoteCopy: Boolean(remoteCopies?.running), cloud: Boolean(cloudSessions?.changing), agentUpdate: Boolean(agentUpdates?.running), driveNotes: Boolean(hub?.drive.converting),
  }; };
  /** For a backup or restore. They wait for an automatic check after a turn too, which an update stops and runs again after it. */
  const longJobs = () => holdsBackup(autoChecks.running, longWork());
  // A bot's chat on the Bots page is a running agent too (docs/bots.md, section 22): said by name, as it has no tile to stop.
  const readyForBackup = async () => { const chatting = botChats?.list().filter((chat) => chat.status !== 'stopped') ?? []; if (chatting.length && manager.hasSessions && manager.running().every((run) => chatting.some((chat) => chat.sessionId === run.sessionId)) && !longJobs()) throw new HubError('BACKUP_BUSY', `${chatting.length === 1 ? `${chatting[0].name || 'A bot'}’s chat is` : `${chatting.length} bots’ chats are`} running on the Bots page. Each stops by itself a few minutes after its reply ends and nothing waits for your answer; back up then.`);
    if (hub?.drive.converting) throw new HubError('BACKUP_BUSY', 'Trace is changing how the notes on Google Drive are kept. Try again once the Memory page says it is done.');
    if (manager.hasSessions || longJobs()) throw new HubError('BACKUP_BUSY', 'Stop all channels and verification jobs before backing up or restoring.'); if (!storage || !workspaceLoaded) throw new HubError('BACKUP_STORAGE', 'Load a writable workspace before backing up.'); await flushWorkspace(); if (!lastFlushSucceeded) throw new HubError('BACKUP_SAVE', 'Save the workspace successfully before backing up.'); };
  backups = new Backups(storageBase, storageRoot, profileRoot, app.getVersion(), { ready: readyForBackup,
    exportFile: async () => (await dialog.showSaveDialog(window!, { title: 'Export local backup', defaultPath: `Trace-${app.getVersion()}.hub-backup.gz`, filters: [{ name: 'Trace backup', extensions: ['gz'] }] })).filePath ?? null,
    importFile: async () => { const selected = await dialog.showOpenDialog(window!, { title: 'Import local backup', properties: ['openFile'], filters: [{ name: 'Trace backup', extensions: ['gz'] }] }); return selected.canceled ? null : selected.filePaths[0] ?? null; },
    confirmRestore: async (record) => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Activate restored copy on restart', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Review verified restore', message: `${record.files} files · ${record.bytes} bytes · version ${record.appVersion}`, detail: RESTORE_DETAIL })).response === 0 && !updateRestart,
    // The host asks, never the window: deleting a backup cannot be undone.
    confirmDelete: async (record) => (await dialog.showMessageBox(window!, { type: 'warning', buttons: ['Delete backup', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Delete local backup', message: `${new Date(record.createdAt).toLocaleString()} · ${record.files} files`, detail: DELETE_DETAIL })).response === 0,
  });
  const confirmWorkflow = async (title: string, detail: string) => (await dialog.showMessageBox(window!, { type: 'question', title, message: title, detail, buttons: ['Confirm reviewed action', 'Cancel'], defaultId: 1, cancelId: 1 })).response === 0 && !updateRestart && !backups?.busy;
  const workflowReady = () => { const open = manager.running().map((run) => channelLabel(run.sessionId)); if (open.length) throw new HubError('WORKFLOW_BUSY', `Stop these channels before changing repositories or applying templates: ${[...new Set(open)].join(', ')}.`); if (manager.hasSessions || projectChecks?.running || verification?.running || workflows?.running || updateRestart || scriptUpdate || backups?.busy) throw new HubError('WORKFLOW_BUSY', 'Stop running channels and verification before changing repositories or applying templates.'); };
  delivery = new Delivery(confirmWorkflow, workflowReady);
  // The person turned this on in Settings (on by default): it stands in for Ship's confirmations, for this flow only.
  taskPullRequests = new TaskPullRequests({ tasks, delivery, changed: tasksChanged, channelFolder,
    enabled: () => { try { return hub?.preferences().taskPullRequests !== false; } catch { return false; } },
    checks: (folder, sessionId) => autoChecks.settled(folder, sessionId),
    // A reply is null when Trace cannot read the channel's conversation (transcriptSource), and the pull request says so.
    agent: (sessionId) => { const engine = sessionId ? workspaceChannels().find((session) => session.id === sessionId)?.engine : undefined; return { name: sessionId && engine && engine !== 'shell' ? agentName(sessionId, engine as ChannelEngine) : null, reply: sessionId ? channelReplies(sessionId, 1)[0] ?? null : null }; },
    github: async () => { const { connection } = await inspectAccount('github'); return !connection.installed ? 'missing' : connection.state === 'authenticated' ? 'signed-in' : connection.state === 'not-authenticated' ? 'signed-out' : 'unknown'; },
  });
  workflows = hub && storage ? new Workflows(storageRoot, nativeSessions, verification, hub.rules, storage, confirmWorkflow) : null;
  // CODING_HUB_TEST_SCREEN_SERVICE_PORT (source runs only): the phone Screen smoke test's own screen service, so it never reaches an installed Trace's.
  const testServicePort = !app.isPackaged && process.env.CODING_HUB_TEST_SCREEN_SERVICE_PORT ? Number(process.env.CODING_HUB_TEST_SCREEN_SERVICE_PORT) : null;
  // A phone's and a linked computer's repository, checks and backups (remote-work.ts), with views of its own (never a window's) and the same refusals as the window's requests.
  const remoteFiles = new RepositoryFiles();
  const channelFactsOf = channelFactsMemo();
  // Never browsed from a phone: Trace's storage and the Electron profile, and the agents' and tools' sign-ins in the home folder (remote-guard.ts).
  const protectedFolders = () => [storageRoot, storageBase, profileRoot, ...['.claude', '.codex', '.ssh', '.aws', '.gnupg', path.join('.config', 'gh')].map((name) => path.join(homedir(), name)), ...[process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].filter((folder): folder is string => Boolean(folder))]; const secretNames = [path.basename(storageRoot), path.basename(storageBase), path.basename(profileRoot)];
  const folderGuard = remoteGuard(protectedFolders, secretNames);
  // A phone and a linked computer may also open the copies of projects Trace made; assistants (the connector, folderGuard) may not.
  const workGuard = remoteGuard(protectedFolders, secretNames, { root: path.join(storageRoot, 'worktrees'), made: () => { try { return (worktrees?.list() ?? []).map((tree) => tree.directory); } catch { return []; } } });
  const remoteWork = new RemoteWork({ projects: () => remoteProjects(), files: remoteFiles, git: new RepositoryGit(remoteFiles), delivery: () => delivery, verification: () => verification, backups: () => backups,
    guard: workGuard,
    hold: (kind) => {
      if (kind !== 'ship') { if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.'); refuseDuringScriptUpdate(); }
      if (kind !== 'backup' && backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.');
      if (kind === 'checks' && (delivery?.running || workflows?.running)) throw new HubError('DELIVERY_BUSY', 'Finish Git delivery before starting another job.');
    } });
  // Phone remote: off until turned on in Settings. It listens on loopback only; Tailscale carries it to the phone.
  remote = new RemoteServer(storageRoot, {
    // Channels still called by their engine's name are named after their folder, as on the desktop.
    sessions: () => workspaceChannels(),
    running: () => manager.running(),
    write: (reference, data) => { const held = heldInput(turnGate.deliver(reference.sessionId, data.includes('\r'), () => manager.writeRemote(reference, data))); drafts.input(reference.sessionId, data); return held; },
    control: (sessionId, control) => controlChannel(sessionId, control),
    assistants: { read: () => { const known = connector?.forPhones() ?? null; const own = sendAsMe?.open() ?? []; return known || own.length ? { on: known?.on ?? false, names: known?.names ?? [], asks: [...own, ...(known?.asks ?? [])] } : null; }, decide: async (id, allow) => { if (sendAsMe?.has(id)) return sendAsMe.decide(id, allow); if (!connector) throw new HubError('CONNECTOR_UNAVAILABLE', 'Assistants are not available on this computer.'); await connector.decide(id, allow); }, pause: () => connector?.pause() },
    work: (family, who, body) => remoteWork.handle(family, who, body),
    channelSettings, changeChannel: (change) => askWindow({ settings: change }),
    // A phone's everyday settings (shared/phone-settings.ts) are saved as the window's own are (updateConfig, in the hub),
    // every other preference kept; the window then reads them again, so its Settings does not save an older copy over them.
    settings: () => { if (!hub) throw new HubError('HUB_UNAVAILABLE', 'This computer cannot show its settings right now.'); const base = phoneSettings(hub.preferences()); if (!bots) return base; const quiet = bots.extra.quiet(); return { ...base, quietHours: quiet ? { from: quiet.from, to: quiet.to } : null }; },
    // Bots' quiet hours are kept with the bots (bot-quiet-hours), in the zone already saved or this computer's own; every other field is a preference.
    changeSettings: async (change) => { if (!hub) throw new HubError('HUB_UNAVAILABLE', 'This computer cannot save settings right now.'); refuseDataWrite(); const { quietHours, ...preferences } = change;
      if (quietHours !== undefined) { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.'); await bots.execute({ action: 'bot-quiet-hours', quiet: quietHours && { from: quietHours.from, to: quietHours.to, timezone: bots.extra.quiet()?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone } }); }
      if (Object.values(preferences).some((value) => value !== undefined)) { hub.execute({ action: 'save-preferences', preferences: withPhoneSettings(hub.preferences(), preferences) }); void askWindow({ preferences: true }).catch(() => { /* No window: it reads the preferences when it opens. */ }); } },
    start: (request) => startWork(request), startModels, copy: (device, id, directory) => remoteCopies ? remoteCopies.ask(device, id, directory) : Promise.reject(new HubError('WORKTREE_STORAGE', 'Trace was still opening on this computer.')), undo: (request) => undoRequest(request), aside: (sessionId, open) => askWindow({ aside: { sessionId, open } }), tables: (sessionId) => remoteTables(sessionId), openTable: (open) => openRemoteTable(open),
    add: (engine, chat, like, agent, directory) => { if (directory && !remoteProjects().some((project) => folderKey(project.directory) === folderKey(directory))) return Promise.reject(new HubError('PROJECT_UNKNOWN', 'That folder is not one of this computer’s projects. Open it as a project in Trace on the computer first.')); return addChannel(engine, chat, like, agent, directory); }, projects: () => remoteProjects(), agents: () => customAgents?.looks() ?? [], engines: () => { const use = engineUse(); return BUILT_IN_ENGINES.filter((engine) => use[engine]); },
    chat: async (request) => await turnGate.deliver(request.sessionId, startsTurn(request), () => manager.chatRemote(request)),
    // Claude Code and Codex take an image from this computer's clipboard when they get their image key (Alt+V on
    // Windows, Ctrl+V on a Mac), so the pasted image is put there first, as a paste here would.
    pasteImage: async (reference, data) => {
      const run = manager.running().find((item) => item.sessionId === reference.sessionId && item.runId === reference.runId);
      if (!run) throw new HubError('STALE_SESSION', 'That channel is no longer running here.');
      if (run.engine === 'shell' || run.engine === 'gemini' || run.engine === 'custom') throw new HubError('PASTE_SHELL', 'Images paste into Claude Code and Codex channels, not terminals, Gemini or agents you added.');
      const image = nativeImage.createFromBuffer(data); if (image.isEmpty()) throw new HubError('PASTE_IMAGE', 'That image could not be read.');
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })]);
      manager.writeRemote(reference, process.platform === 'win32' ? '\x1bv' : '\x16');
    },
    resize: (reference, cols, rows) => manager.resizeRemote(reference, cols, rows),
    update: (from) => remoteUpdate(from),
    // Restart and Update from a linked computer's tab (after 1.63.1): what holds them back is remote-update.ts.
    traceStatus, traceUpdate: (stopKept, from) => remoteTraceUpdate(stopKept, from), restart: (from) => remoteRestart(from),
    coaching: (sessionId) => liveCoach.latest(sessionId),
    askCoach: (id) => liveCoach.ask(id),
    // Keyboard and mouse use of this computer, so a phone does not shrink channels while the person is here.
    // CODING_HUB_TEST_DESKTOP_IDLE (test-only): smoke tests say how long the computer has been idle; CI machines never are.
    // A Mac asks the system: Electron's idle state says active when Trace started while the Mac was already locked.
    transcript: channelTranscript,
    runContext: (runId) => { const usage = hub?.telemetry?.runUsage(runId); return usage?.context && usage.lastReply ? { used: usage.context.used, lastReply: usage.lastReply } : null; },
    // A phone's Screen reaches this Mac's own Screen Sharing on loopback, or, on Windows, Trace's screen service (when
    // Share this screen is on), signed in with Trace's own key and named as the phone.
    ...(testScreen ? { screenTarget: () => ({ host: '127.0.0.1', port: testScreen }) } : process.platform === 'darwin' ? { screenTarget: () => ({ host: '127.0.0.1', port: SCREEN_PORT }), screenClipboard: () => clipboard.readText() } : {}),
    ...(process.platform === 'win32' ? {
      screenService: () => shareEnabled(storageRoot),
      openScreenService: (viewer: string, display = 0) => { const token = localScreenToken(storageRoot); if (!token) throw new HubError('SCREEN_SERVICE', 'The screen service has not started yet.'); return openTraceScreen('This computer', `http://127.0.0.1:${testServicePort ?? SCREEN_SERVICE_PORT}/`, token, undefined, display, { 'X-Trace-Viewer': viewer }); },
    } : {}),
    screenLocked: process.platform === 'darwin' ? macScreenLock() : () => { const state = powerMonitor.getSystemIdleState(1); return state === 'unknown' ? null : state === 'locked'; },
    // Usage as the status bar shows it. Plan limits are what was last read; reading them starts the CLIs, so a phone only
    // asks for a fresh read in the background, at most every five minutes like Usage (PlanLimitsService.refresh).
    // A phone asks once per load, so it waits (at most 2 s) for the logs' latest growth instead of getting the last read.
    usage: async () => {
      void planLimits.refresh().catch(() => {});
      let budget: { dailyTokens?: number | null; dailyCost?: number | null; limitWarning?: number } | null = null; try { budget = hub?.preferences() ?? null; } catch { /* Unreadable preferences: no budget shown. */ }
      await dayUsage.settled(); return { today: todayEverywhere(), limits: planLimits.current(), budget };
    },
    tasks: () => tasks.list(),
    bots: () => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); return remoteBots(bots.data(), (id) => customAgents?.look(id)?.name ?? id, (botId) => { try { return bots!.learning.view(bots!.store.bot(botId)).items; } catch { return []; } }); },
    botObjectives: () => bots ? remoteObjectives(bots) : {},
    botAction: async (request) => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.');
      return await runBotAction(bots, request); },
    // A bot's settings, its runs and what a device may change of its bots (docs/bots.md, section 24.9): bot-manage.ts. The route says who may change.
    botSettings: async (botId) => {
      if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.');
      const data = bots.data();
      const settings = remoteBotSettings(data, botId, (id) => customAgents?.look(id)?.name ?? id, (() => { try { return bots!.learning.summary(bots!.store.bot(botId)).offers; } catch { return []; } })());
      const bot = data.bots.find(bot => bot.id === botId);
      if (settings.engine === 'claude') ({ models: settings.models, defaults: settings.defaults } = await claudeCatalog({ action: 'claude-models', profileId: bot?.profile }));
      if (settings.engine === 'codex') {
        const catalog = await modelCatalog.execute({ action: 'codex-models', directory: bot?.folder.kind === 'project' ? bot.folder.directory : null, profileId: bot?.profile }).catch(() => null);
        if (catalog) { settings.models = modelChoices({ engine: 'codex', models: catalog.models }, settings.model); settings.defaults = catalog.defaults; }
      }
      if (settings.engine === 'gemini') {
        const catalog = await modelCatalog.gemini({ action: 'gemini-models', profileId: bot?.profile }).catch(() => null);
        if (catalog) settings.models = modelChoices({ engine: 'gemini', models: catalog.models });
      }
      return settings;
    },
    botRuns: async (botId) => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); return remoteBotRuns(await bots.execute({ action: 'bot-runs', botId }) as never); },
    botManage: async (request) => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.'); return await runBotManage(bots, request); },
    // A team's room for a phone or a linked computer, the team by its key (docs/bots.md, section 23.9): phone-data.ts. The route says who may send or stop.
    botRoom: async (request) => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); if (request.action !== 'read' && backups?.busy) throw new HubError('BACKUP_BUSY', 'A backup or restore is running. Try again once it is done.'); return await runBotRoom(bots, request); },
    botHook: (routineId, timestamp, signature, body) => bots ? bots.webhook(routineId, timestamp, signature, body) : { status: 401 },
    // Bots' chats (docs/bots.md, section 22): every bot's that can chat, whether the host runs it or it is a channel in the workspace.
    botChats: () => botChats?.sessions() ?? [],
    botChatList: () => { if (!bots || !botChats) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); const hosted = botChats.list(); const saved = { has: (sessionId: string) => botChats!.tiled(sessionId) };
      return bots.store.bots().map((bot) => { const chat = hosted.find((item) => item.botId === bot.id); const state = manager.chatState(bot.chatSessionId); const attention = remote?.attentionOf(bot.chatSessionId) ?? null;
        return { botId: bot.id, sessionId: bot.chatSessionId, running: Boolean(state), runId: state?.runId ?? null, busy: Boolean(state?.turnOpen), waiting: chat?.waiting?.message ?? attention, workspace: saved.has(bot.chatSessionId), queued: chat?.queued ?? 0, name: bot.name, ...(bots!.discordTeam(bot) ? { team: bots!.discordTeam(bot)!.name } : {}), engine: bot.engine.engine, ...(bot.engine.engine === 'custom' ? { agentName: customAgents?.look(bot.engine.agent)?.name ?? bot.engine.agent } : {}) }; }); },
    botAsks: () => { if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable on this computer.'); return bots.data().bots.flatMap((bot) => { const asks = botAsks(bot); const team = asks ? bots!.discordTeam(bot)?.name : undefined; return asks ? [{ botId: bot.id, name: bot.name, ...(team ? { team } : {}), asks }] : []; }); },
    botChatSay: (botId, text, images) => sayToBot(botId, text, images, null),
    botChatName: (sessionId) => botChats?.nameOf(sessionId) ?? null,
    taskStatus: async (id, status) => { await setTaskStatus({ action: 'task-status', id, status }); },
    // A phone's task work (remote-server.ts): through the same Tasks service as the board, with the same checks; the window reads the board again.
    taskSave: async (save) => { refuseDataWrite(); await tasks.execute({ action: 'task-save', ...phoneTaskFields(save, save.id ? tasks.list().find((task) => task.id === save.id) : undefined) }); tasksChanged(); },
    taskRemove: async (id) => { refuseDataWrite(); await tasks.execute({ action: 'task-remove', id }); tasksChanged(); },
    taskDetail: async (id) => await tasks.execute({ action: 'task-detail', id }) as TaskDetail,
    taskSend: (id) => sendTaskFromPhone(id),
    channelFacts: () => { const running = new Map(manager.running().map((run) => [run.sessionId, run.runId])); return channelFactsOf(usageRecords(), workspaceChannels().filter((session) => !session.seatedAt).map((session) => ({ id: session.id, runId: running.get(session.id) ?? null }))); },
    usagePeriod: (days) => { const numbers = new Map(workspaceChannels().filter((session) => !session.seatedAt).map((session, index) => [session.id, index + 1])); return remoteUsagePeriod(usageRecords(), days, (sessionId) => numbers.get(sessionId) ?? null); },
    history: async () => { const labels = workflows?.labels() ?? []; return (await nativeSessions.list()).map((item) => { const label = labels.find((entry) => entry.key === item.key)?.name; return label ? { ...item, label } : item; }); },
    resume: (key) => resumeConversation(key),
    memoryProjects: () => channelProjects(),
    memoryNotes: (project) => { if (!hub) throw new HubError('HUB_STORAGE', 'Memory storage is unavailable on this computer.'); return hub.memory.listLater(project); },
    memoryKey: async (id, from, gone) => {
      if (!hub?.keys.key(id)) { hostHealth?.record('memory-key-asked'); return null; }
      try { await keyAsks.ask(from, hub.devices.machine.name, gone); } catch (error) { hostHealth?.record('memory-key-refused'); throw error; }
      hostHealth?.record('memory-key-given'); return hub.keys.key(id);
    },
    writeMemory: (project, title, content) => { if (!hub) throw new HubError('HUB_STORAGE', 'Memory storage is unavailable on this computer.'); refuseDataWrite(); hub.execute({ action: 'memory-write', project, title, content, author: 'human' }); },
    // The app a channel printed the address of (1.39.0): its address for the channel list, and pictures of it.
    preview: (sessionId) => previewOffers.list().find((offer) => offer.sessionId === sessionId)?.url ?? null,
    previewPicture: (sessionId) => { const offer = previewOffers.list().find((item) => item.sessionId === sessionId); if (!offer) throw new HubError('PREVIEW_UNKNOWN', 'This channel is not running an app Trace can show.'); return appPreview.picture(sessionId, previewOffers.allowed(sessionId, offer.port)); },
  // CODING_HUB_TEST_REMOTE_PORT (source runs only): smoke tests listen elsewhere, so they run while an installed Trace is open.
  }, !app.isPackaged && process.env.CODING_HUB_TEST_REMOTE_PORT ? Number(process.env.CODING_HUB_TEST_REMOTE_PORT) : undefined, path.join(__dirname, '../../dist/phone'));
  remote.version = app.getVersion();
  // A phone or linked computer looked at a channel showing Done: the window clears it, as looking at its tile does.
  remote.onSeen = (sessionId) => { sendToRenderer(IPC_CHANNELS.channelSeen, sessionId); };
  const runTailscale = tailscaleRunner(); const phone = remote; let serveConsent = false;
  // This Windows computer's screen, for linked computers, from a service that also runs while Trace is closed.
  screenShare = new ScreenShare(storageRoot, () => hub?.devices.machine.name ?? os.hostname(), runTailscale, testServicePort ?? undefined);
  // The smoke test starts its own service: this copy must not add a sign-in entry or a Tailscale path for it.
  // A service that runs but cannot capture is said at once, here and as a notification: nothing else would show it until someone tried Screen.
  screenShare.onProblem = (message) => { hostHealth?.record('screen-capture-failed'); reportStorageError(message); desktopAlert({ title: 'Screen sharing is not working', body: message, target: { view: 'settings', section: 'devices' } }, true); };
  if (!testServicePort) { void screenShare.ensure().catch(() => hostHealth?.record('screen-service-start-failed')); screenShare.watch(); }
  // A Mac's start service (Let my other computers start Trace here): an installed Trace in its own bundle only, never a
  // source run or one on another data folder (tests). Checked again every minute, so the first computer linked here gets it.
  if (process.platform === 'darwin' && app.isPackaged && !process.env.CODING_HUB_STORAGE_DIR && bundleOf(process.execPath)) {
    macStart = new MacStartAgent(os.homedir(), os.userInfo().uid, () => traceAnswers(SCREEN_SERVICE_PORT));
    const ensure = (serve: boolean) => void ensureMacStart(serve).catch(() => hostHealth?.record('start-service-failed'));
    ensure(true); setInterval(() => ensure(false), 60_000).unref();
  }
  // Other computers: each advertises its remote's tailnet address through the Drive sync folder, and links with a code.
  if (hub) {
    const devices = hub.devices; phone.identity = devices.machine;
    // Custom agent definitions sync too; one from another computer stays Off here until confirmed (docs/custom-agents.md).
    devices.agents = customAgents;
    // This computer's Drive folder was moved to the one its other computers use: said here and as a notification.
    devices.onJoined = (moved) => { hostHealth?.record('sync-folder-joined'); desktopAlert({ title: 'Trace now syncs with your other computers', body: `This computer’s Drive folder was changed to ${moved.to}, which ${moved.computers.join(', ')} ${moved.computers.length === 1 ? 'uses' : 'use'}. Settings → Sync between computers can move it back.`, target: { view: 'settings', section: 'devices' } }, true); };
    /** This computer's own tailnet (`tail1234.ts.net`), from its Tailscale name; null until that is known. */
    const ownTailnet = () => phone.tailscale.host ? tailnetOf('https://' + phone.tailscale.host) : null;
    devices.advertise = () => phone.enabled && phone.tailscale.serving ? phone.status().url : null;
    // Another computer's channel that needs the person is told here while this window is not in front; clicking opens its tab.
    const linkedAlerts = new LinkedAlerts((alert) => desktopAlert({ title: alert.title, body: alert.body, target: { computerId: alert.id, channel: alert.channel } }));
    linked = new LinkedComputers(storageRoot, () => devices.machine, () => devices.advertised(), (event) => { if (event.type === 'computers') linkedAlerts.update(event.computers); sendToRenderer(IPC_CHANNELS.linkedEvent, event); },
      { output: (sessionId, runId, data) => phone.relayOutput(sessionId, runId, data), resize: (sessionId, runId, cols, rows) => phone.relayResize(sessionId, runId, cols, rows), changed: () => phone.relayChanged(), chat: (envelope) => phone.relayChat(envelope) }, fetch, () => powerMonitor.getSystemIdleTime());
    linked.chatEvents = (event) => sendToRenderer(IPC_CHANNELS.linkedChatEvent, event);
    // A smoke test (an unpackaged run on its own remote port) must never find or link the owner's real computers on
    // the tailnet: it would leave links to a throwaway copy on them. CODING_HUB_TEST_TAILNET=1 opts a test back in.
    const isolatedTest = !app.isPackaged && Boolean(process.env.CODING_HUB_TEST_REMOTE_PORT) && process.env.CODING_HUB_TEST_TAILNET !== '1';
    phone.setRelay(linked); linked.peers = () => isolatedTest ? Promise.resolve([]) : tailscalePeers(runTailscale); linked.tailnet = ownTailnet;
    // An unreadable linked-computers.json must not keep the window from opening.
    try { linked.start(); } catch { hostHealth?.record('linked-computers-unreadable'); }
    // After this computer updated, its linked computers are asked to update too (the person's choice, 2026-11-22;
    // before: Update on each computer's tab). Each one refuses while anything runs there, so it is asked again every
    // half hour, for six hours. A copy that never ran before, or was not updated, asks nobody.
    if (app.isPackaged && !isolatedTest) {
      const versionFile = 'last-version.json'; const versionSchema = z.object({ version: z.string().max(40) }).strict().nullable();
      let before: string | null = null; try { before = load(storageRoot, versionFile, versionSchema, null)?.version ?? null; } catch { /* Unreadable: as if never run. */ }
      try { if (before !== app.getVersion()) save(storageRoot, versionFile, { version: app.getVersion() }); } catch { hostHealth?.record('last-version-unsaved'); }
      if (before && isNewerVersion(app.getVersion(), before)) {
        const updated = new Set<string>(); let tries = 0; const computers = linked;
        const ask = () => {
          for (const computer of computers.status()) if (computer.linked && computer.connected && !updated.has(computer.id)) void computers.update(computer.id).then(() => { updated.add(computer.id); }, () => { /* Busy, older than 1.15 or unreachable: asked again. */ });
          if (++tries < 12) setTimeout(ask, 30 * 60000).unref();
        };
        setTimeout(ask, 90000).unref();
      }
    }
    // Only a linked computer's Tailscale name is ever connected to; the window names the computer, never the address.
    // A Windows computer's Trace screen service is tried first, with the link key; then a Mac's own Screen Sharing.
    screens = new ScreenSharing(storageRoot, (id) => {
      const access = linked?.access(id); if (!access) return null; const host = testScreen ? '127.0.0.1' : screenHost(access.url);
      return { name: access.name, trace: testScreen ? null : { url: access.url, token: access.token }, system: host ? { host, port: testScreen ?? SCREEN_PORT } : null };
    }, (owner, event) => sendToRenderer(IPC_CHANNELS.screenEvent, event, owner), systemCipher);
    // The phone app the other computer served may call this one directly while that one is off.
    // Only addresses on this computer's own tailnet: a Drive writer could list another tailnet's (Funnel) name.
    // Linked computers count too: one linked over the tailnet may not share this computer's Drive folder.
    const linkedAddresses = () => { try { return linked?.status().filter((computer) => computer.linked).map((computer) => computer.url) ?? []; } catch { return []; } };
    phone.allowedOrigins = () => { const own = ownTailnet(); return [...new Set([...devices.advertised().map((computer) => computer.url), ...linkedAddresses()].flatMap((address) => { const origin = siblingOrigin(address); return origin && (!own || tailnetOf(origin) === own) ? [origin] : []; }))]; };
  }
  // Phones are accepted only on this computer's tailnet name: one failed `tailscale status` (a timeout, say) must not
  // forget it, or every phone request gets "Unknown host" until the next check.
  let checkedTailscale = 0; let discovered = 0; let checkingTailscale: Promise<void> | null = null;
  // One check at a time: Settings asking again while one runs waits for it instead of starting more tailscale processes.
  const refreshTailscale = (): Promise<void> => checkingTailscale ??= (async () => {
    if (!phone.enabled) { phone.reach.look(phone.tailscale, false, []); return; } const started = checkedTailscale = Date.now(); const next = await tailscaleState(runTailscale, phone.port);
    phone.tailscale = !next.host && next.error && phone.tailscale.host ? { ...next, host: phone.tailscale.host } : next;
    if (phone.tailscale.serving) { phone.serveProblem = null; phone.serveLink = null; }
    phone.reach.look(phone.tailscale, true, phone.status().devices);
    // The person's other computers on the tailnet are found (to link with a code) at most once a minute, however often Settings asks.
    // Timed from the check's start, as the timer is, so a quicker check a minute later is not skipped by a few milliseconds.
    if (phone.tailscale.running && started - discovered >= 60000 && !(!app.isPackaged && process.env.CODING_HUB_TEST_REMOTE_PORT && process.env.CODING_HUB_TEST_TAILNET !== '1')) { discovered = started; void linked?.discover().catch(() => {}); }
  })().finally(() => { checkingTailscale = null; });
  phone.onReach = (problem) => { if (problem) hostHealth?.record('phone-unreachable', problem.kind); sendToRenderer(IPC_CHANNELS.phoneReach, problem); };
  void phone.start().then(refreshTailscale).catch(() => hostHealth?.record('remote-start-failed'));
  // Every minute, and every ten seconds while the tailnet name is not known yet.
  setInterval(() => { awake.apply(); if (Date.now() - checkedTailscale >= 60000 || (phone.enabled && !phone.tailscale.host)) void timed('tailscale-check', refreshTailscale).catch(() => {}); }, 10000).unref();
  const remoteControl = async (payload: unknown) => {
    const request = z.discriminatedUnion('action', [
      z.object({ action: z.literal('remote-status') }).strict(), z.object({ action: z.literal('remote-enable'), enabled: z.boolean() }).strict(),
      z.object({ action: z.literal('remote-pair'), kind: z.enum(['phone', 'computer']).optional() }).strict(), z.object({ action: z.literal('remote-cancel-pairing') }).strict(),
      z.object({ action: z.literal('remote-revoke'), id: z.uuid() }).strict(), z.object({ action: z.literal('remote-serve'), automatic: z.boolean().optional() }).strict(),
      z.object({ action: z.literal('remote-open-tailscale') }).strict(),
      z.object({ action: z.literal('remote-test-alert'), id: z.uuid() }).strict(),
      z.object({ action: z.literal('remote-can-run'), id: z.uuid(), canRun: z.boolean() }).strict(),
    ]).parse(payload);
    if (request.action === 'remote-enable') { discovered = 0; await phone.setEnabled(request.enabled); if (!request.enabled) { serveConsent = false; await stopServing(runTailscale, phone.port).catch(() => hostHealth?.record('tailscale-serve-off-failed')); } }
    if (request.action === 'remote-cancel-pairing') return phone.cancelPairing();
    if (request.action === 'remote-revoke') return phone.revoke(request.id);
    if (request.action === 'remote-can-run') return phone.setCanRun(request.id, request.canRun);
    if (request.action === 'remote-test-alert') return phone.testAlert(request.id);
    if (request.action === 'remote-open-tailscale') { if (phone.serveLink) await shell.openExternal(phone.serveLink); return phone.status(); }
    if (request.action === 'remote-serve') {
      // Once agreed, a retry runs the same command: after fixing Tailscale's settings the person is not asked again.
      // An automatic retry never asks and never opens a page, so returning to Trace cannot bounce back to the browser.
      const confirmed = serveConsent || !request.automatic && (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Set up Tailscale HTTPS', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Reach Trace from your phone',
        message: 'Let devices on your tailnet reach Trace?', detail: `This runs "tailscale serve --bg --https=443 http://127.0.0.1:${phone.port}". Devices signed in to your Tailscale network can then open Trace's phone page; each phone still has to be paired here before it can see or type into channels, and each of your other computers linked with a code made here. It is not exposed to the internet. It stays set until you remove it with "tailscale serve reset".` })).response === 0;
      if (confirmed) {
        serveConsent = true;
        // An older Trace's "phone access off" removed /api/screen from Tailscale's settings; the screen service puts it back.
        try { await serveRemote(runTailscale, phone.port); phone.serveProblem = null; phone.serveLink = null; void screenShare?.ensure().catch(() => hostHealth?.record('screen-service-start-failed')); void ensureMacStart(true).catch(() => hostHealth?.record('start-service-failed')); }
        catch (error) {
          const { url, ...problem } = serveFailure(error as TailscaleError);
          phone.serveProblem = problem; phone.serveLink = url;
          if (url && !request.automatic) void shell.openExternal(url);
        }
      }
    }
    // A check already running may have read Tailscale before this change: the answer comes from one started after it.
    if (request.action === 'remote-serve' || request.action === 'remote-enable') await checkingTailscale?.catch(() => {});
    // Settings polls remote-status every few seconds while a code shows: it gets the last check unless that is 10 s old.
    if (request.action !== 'remote-status' || Date.now() - checkedTailscale >= 10000) await refreshTailscale().catch(() => {});
    return request.action === 'remote-pair' ? phone.pair(request.kind) : phone.status();
  };
  handle(IPC_CHANNELS.workbench, async (_owner, payload) => {
    const action = z.object({ action: z.string().max(60) }).passthrough().parse(payload).action;
    if (action === 'runtime') { z.object({ action: z.literal('runtime') }).strict().parse(payload); return { version: app.getVersion(), rendererVersion: app.getVersion(), edition: !app.isPackaged ? 'source' : process.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'installed', executable: process.execPath, applicationPath: app.getAppPath(), storagePath: storageRoot, platform: process.platform, restartRequired: backups!.restartRequired }; }
    if (updateRestart) throw new HubError('HOST_CLOSING', 'The application is restarting.');
    // Restart waits out every long job, as a backup does (and a backup itself, which readyForBackup runs inside).
    if (action === 'restart') { z.object({ action: z.literal('restart') }).strict().parse(payload); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.'); if (delivery?.running || workflows?.running) throw new HubError('DELIVERY_BUSY', 'Finish Git delivery before restarting.'); await readyForBackup(); /* Started again only once the quit is certain (before-quit): app.relaunch() here could not be undone when the quit was called off. */ restartAfterQuit = { hidden: false }; app.quit(); return null; }
    if (action === 'claude-models') return claudeCatalog(payload);
    if (action === 'codex-models') return modelCatalog.execute(payload);
    if (action === 'gemini-models') return modelCatalog.gemini(payload);
    if (action === 'system-health') { const { range } = z.object({ action: z.literal('system-health'), range: z.enum(['live', 'hour', 'day']).optional() }).strict().parse(payload); if (!systemHealth) throw new HubError('HOST_STARTING', 'Wait for Trace to finish starting.'); return range ? systemHealth.read(range) : { level: systemHealth.current }; }
    if (action === 'host-health') { z.object({ action: z.literal('host-health') }).strict().parse(payload); return hostHealth!.report(); }
    // Once: the window shows it as a notice (Toasts.tsx), also when it first opens long after a start in the tray.
    if (action === 'control-notice') { z.object({ action: z.literal('control-notice') }).strict().parse(payload); const text = controlNotice; const start = notStarted; controlNotice = null; notStarted = null; return text ? { message: text, ...(start ? { start } : {}) } : null; }
    if (action.startsWith('remote-')) return remoteControl(payload);
    if (action.startsWith('linked-')) return linkedRequest(payload);
    if (action.startsWith('cloud-')) { if (!cloudSessions) throw new HubError('CLOUD_UNAVAILABLE', 'Cloud sessions need writable local storage.'); return cloudSessions.request(payload); }
    if (action.startsWith('connector-')) { if (!connector) throw new HubError('CONNECTOR_UNAVAILABLE', 'The connector needs writable local storage.'); // An agent's Send as me waits beside what assistants ask: one card at a time, whoever asks.
      const status = action !== 'connector-decide' ? await connector.request(payload) : await (async ({ id, allow }) => sendAsMe?.has(id) ? (await sendAsMe.decide(id, allow), connector!.status()) : connector!.decide(id, allow))(decideSchema.parse(payload));
      return { ...status, asks: [...sendAsMe?.open() ?? [], ...status.asks] }; }
    if (action === 'channel-transcript') return channelTranscript(z.object({ action: z.literal('channel-transcript'), sessionId: z.string().min(1).max(100) }).strict().parse(payload).sessionId);
    if (action === 'channel-task-transcript') { const request = z.object({ action: z.literal('channel-task-transcript'), sessionId: z.string().min(1).max(100), mark: z.string().regex(/^Task t-[0-9a-f]{8}:$/) }).strict().parse(payload); return taskTranscript(request.sessionId, request.mark); }
    // Waiting (at most 2 s) for the logs' latest growth answers with current numbers in one ask.
    if (action === 'usage-today') { z.object({ action: z.literal('usage-today') }).strict().parse(payload); await dayUsage.settled(); return todayEverywhere(); }
    if (action === 'usage-days') { z.object({ action: z.literal('usage-days') }).strict().parse(payload); await dayUsage.settled(); return dayUsage.days(); }
    // A link in a chat reply: before the busy checks below, since opening a page changes nothing here. The window is
    // untrusted, so the host itself allows only web addresses.
    if (action === 'flow-open-link') {
      const link = webLink(openLinkSchema.parse(payload).url);
      if ('refused' in link) throw link.refused === 'scheme' ? new HubError('LINK_SCHEME', 'Only web links (http or https) open in the browser. Use Copy address for others.') : new HubError('LINK_INVALID', 'That link is not a web address Trace can open.');
      await shell.openExternal(link.href); return null;
    }
    if (action.startsWith('preview-')) return previewRequest(payload);
    // Agent updates (Settings → Agents): their lines, and Update now. The host finds each CLI itself; the window names none.
    if (action.startsWith('cli-updates')) { if (!agentUpdates) throw new HubError('CLI_UPDATES', 'Agent updates are unavailable: Trace’s storage could not be opened.'); return agentUpdates.execute(payload); }
    if (action === 'plan-limits') { const request = z.object({ action: z.literal('plan-limits'), force: z.boolean().optional() }).strict().parse(payload); return planLimits.refresh(request.force); }
    if ((delivery?.running || workflows?.running) && ['verification-run', 'flow-template-apply'].includes(action)) throw new HubError('DELIVERY_BUSY', 'Finish Git delivery before starting another job.');
    if (action.startsWith('flow-')) {
      if (backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.');
      if (action.startsWith('flow-git-')) return delivery!.execute(payload);
      if (action === 'flow-open-pr') { const request = z.object({ action: z.literal('flow-open-pr'), url: z.string().regex(/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/) }).strict().parse(payload); await shell.openExternal(request.url); return null; }
      if (action === 'flow-release-status') {
        z.object({ action: z.literal('flow-release-status') }).strict().parse(payload);
        if (!app.isPackaged || process.platform !== 'win32') return { state: app.isPackaged ? 'Platform verification unavailable' : 'Source edition — no installer signature', publisher: null };
        try { const signature = await promisify(execFile)(POWERSHELL, ['-NoProfile','-NonInteractive','-Command', `(Get-AuthenticodeSignature -LiteralPath '${process.execPath.replace(/'/g, "''")}') | Select-Object @{Name='Status';Expression={[string]$_.Status}},@{Name='Publisher';Expression={$_.SignerCertificate.Subject}} | ConvertTo-Json -Compress`], { timeout: 10000, maxBuffer: 8192, windowsHide: true, env: windowsPowerShellEnv() }); const info = JSON.parse(signature.stdout); return { state: String(info.Status), publisher: typeof info.Publisher === 'string' ? info.Publisher : null }; } catch { return { state: 'Signature verification failed', publisher: null }; }
      }
      if (action === 'flow-support-export') {
        const request = z.object({ action: z.literal('flow-support-export'), engine: z.enum(['claude','codex']), directory: z.string().max(4096).nullable(), profileId: z.uuid().optional() }).strict().parse(payload);
        const report = await diagnostics.execute({ ...request, action: 'diagnose' });
        const sanitized = redactDiagnostic(report, homedir(), request.directory);
        const result = await dialog.showSaveDialog(window!, { title: 'Export diagnostic report (no session output or credentials)', defaultPath: `Coding-Hub-${app.getVersion()}-diagnostics.json`, filters: [{ name: 'JSON report', extensions: ['json'] }] });
        if (!result.filePath) return { exported: false };
        if (fs.existsSync(result.filePath) && fs.lstatSync(result.filePath).isSymbolicLink()) throw new HubError('REPORT_PATH', 'Choose a regular output file.');
        fs.writeFileSync(result.filePath, JSON.stringify({ appVersion: app.getVersion(), platform: process.platform, packaged: app.isPackaged, report: sanitized, hostHealth: hostHealth?.report() ?? null, excludes: ['Session output','Prompt text','Environment values','Credentials','Configuration contents'] }, null, 2), { mode: 0o600 }); return { exported: true };
      }
      if (!workflows) throw new HubError('WORKFLOW_STORAGE', 'Writable local workflow storage is unavailable.');
      if (action === 'flow-template-apply') workflowReady();
      return workflows.execute(payload);
    }
    if (action === 'diagnose') return diagnostics.execute(payload);
    if (action.startsWith('native-')) return nativeSessions.execute(payload);
    if (backups?.busy && workbenchWrite(action)) throw new HubError('BACKUP_BUSY', 'Finish the backup operation before changing local workspace data.');
    // Jobs that run or rewrite local data wait out a Mac script update, as channel starts do (it restarts Trace once it is done).
    if (['verification-run', 'backup-create', 'backup-restore', 'backup-import', 'undo-turn', 'redo-turn'].includes(action)) refuseDuringScriptUpdate();
    if (action.startsWith('verification-')) return verification!.execute(payload);
    if (action.startsWith('hook-')) return eventHooks!.execute(payload);
    if (action.startsWith('agent-')) { if (!customAgents) throw new HubError('CUSTOM_AGENTS', 'Custom agents are unavailable: Trace’s storage could not be opened.'); return customAgents.execute(payload); }
    if (action === 'undo-forget') return forgetUndo(payload);
    if (action.startsWith('undo-') || action === 'redo-turn') return undoRequest(payload);
    if (action === 'editor-status') return vscodeStatus();
    if (action === 'editor-connect') { await installVSCodeExtension(app.getVersion(), path.join(app.getPath('temp'), 'trace-vscode')); return vscodeStatus(); }
    if (action.startsWith('plugin-')) return plugins!.execute(payload);
    if (action === 'task-status') return setTaskStatus(payload);
    if (action.startsWith('task-')) return tasks.execute(payload);
    // A bot's chat on the Bots page (docs/bots.md, section 22): the host runs it, the window only draws it.
    if (action.startsWith('bot-chat-')) {
      if (!botChats) throw new HubError('BOTS_STORAGE', 'Bots are unavailable: Trace’s storage could not be opened.');
      if (botChatsUnread && action === 'bot-chat-list') { botChatsUnread = false; setTimeout(() => reportStorageError(`Trace could not read ${path.join(storageRoot, 'bot-chats.json')}, which keeps each bot’s conversation. Bots’ chats still work, but each starts a new conversation after Trace restarts until that file is repaired or removed.`), 0); }
      return botChats.execute(payload);
    }
    if (action.startsWith('bot-')) {
      if (!bots) throw new HubError('BOTS_STORAGE', 'Bots are unavailable: Trace’s storage could not be opened.');
      if (action.startsWith('bot-ops')) return bots.objectives.execute(payload);
      const answer = await bots.execute(payload);
      // A bot's settings saved: its running chat takes a changed level, agent, model or folder now, not at the next tick (BotChats.refresh).
      if (action === 'bot-save') try { botChats?.refresh(); } catch { hostHealth?.record('bot-chats-event-failed'); }
      return answer;
    }
    // Discord for bots (docs/bots.md, section 18): its token goes in here once and never comes back out.
    if (action.startsWith('discord-')) { if (!discord) throw new HubError('BOTS_STORAGE', 'Discord is unavailable: Trace’s storage could not be opened.'); return discord.execute(payload); }
    if (action.startsWith('experiment-') || action.startsWith('trial-')) return experiments.execute(payload);
    if (action.startsWith('backup-')) return backups!.execute(payload);
    throw new HubError('INVALID_REQUEST', 'Unknown workbench operation.');
  });
  /**
   * A folder is a project Trace knows when it is a recent project, the workspace's folder or a channel's, a managed
   * worktree or its repository, a task's folder, or one this computer's recorded runs worked in: the Projects page lists
   * only these, so the window may have Git read or the file manager show no other folder. Run records are read last.
   */
  /** The folders known without reading the run history: the open project first, then recent projects, channels' folders, managed worktrees (the newest first, so one just made is on a phone's list) and tasks'. */
  const cheapFolders = () => {
    const saved = storage?.load(); let recent: string[] = []; try { recent = hub?.preferences().recentProjects ?? []; } catch { /* Unreadable preferences: the other places still count. */ }
    let trees: string[] = []; try { trees = (worktrees?.list() ?? []).reverse().flatMap((tree) => [tree.directory, tree.repository]); } catch { /* Unreadable worktree records. */ }
    return [saved?.rootDirectory ?? '', ...recent, ...(saved?.sessions ?? []).map((session) => session.binding.mode === 'independent' ? session.binding.cwd : ''), ...manager.running().map((run) => run.cwd), ...trees, ...tasks.list().map((task) => task.directory)];
  };
  const knownProject = (directory: string) => { const key = folderKey(directory); return cheapFolders().some((item) => item && folderKey(item) === key) || ranIn(key); };
  /**
   * The folders a phone or a linked computer may start a new channel in (GET /api/projects): this computer's own projects and the
   * folders its channels work in, each as knownProject counts it (the run history's old folders are left out), that still exist,
   * the open project first. The remote server accepts a named folder only if it is on this list (project-folders.ts).
   */
  // Kept for a few seconds: each folder is looked at on disk, and one on a network drive that is away can take long to
  // answer, which a phone asking again and again must not be able to make Trace wait for each time.
  let listedProjects: { at: number; list: RemoteProject[] } | null = null;
  const remoteProjects = (): RemoteProject[] => {
    if (listedProjects && Date.now() - listedProjects.at < 5000) return listedProjects.list;
    const open = storage?.load()?.rootDirectory ?? null; const seen = new Set<string>(); const found: RemoteProject[] = [];
    let trees: import('../shared/project-tools').ManagedWorktree[] = []; try { trees = worktrees?.list() ?? []; } catch { /* Unreadable worktree records: each goes by its folder's name. */ }
    for (const directory of cheapFolders()) {
      if (!directory || !path.isAbsolute(directory) || found.length >= MAX_REMOTE_PROJECTS) continue;
      const key = folderKey(directory); if (seen.has(key)) continue; seen.add(key);
      try { if (!fs.statSync(directory).isDirectory()) continue; } catch { continue; }
      found.push({ directory, name: projectName(directory, trees), open: Boolean(open) && key === folderKey(open!), ...(inRepository(directory) ? { copy: true as const } : {}), ...(bots?.teams.inAnother(directory) ? { ofAnother: true as const } : {}) });
    }
    listedProjects = { at: Date.now(), list: found }; return found;
  };
  // Cloud sessions (docs/cloud-sessions.md): each CLI on the account the session was started with.
  cloudSessions = new CloudSessionService({
    root: storageRoot, open: (url) => shell.openExternal(url), terminal: (file, args, options) => nodePty().spawn(file, args, { ...options, ...conptyOptions() }),
    account: (profileId) => channelAccount({ engine: 'claude', accountProfileId: profileId })?.name ?? (profileId || 'Default account'),
    confirm: ({ engine, task, directory, environment, profileId }) => confirmCloudStart({ engine, directory, profileId, uploads: engine === 'claude', goes: `${environment ? `Environment ${environment}` : 'New task'}\n${task.length > 600 ? `${task.slice(0, 600)}…` : task}` }),
    engine: async (engine, profileId) => { const env = claudeProfiles.forProvider(engine).environment(await freshHostEnvironment(), profileId); return { found: await discoverEngine(engine, env, { authentication: false }), env }; },
  });
  // The Trace connector (docs/plans/trace-connector.md): not shown or started without its preview file.
  try {
    connector = new Connector(storageRoot, systemCipher, {
      channels: () => {
        const running = new Map(manager.running().map((run) => [run.sessionId, run.runId])); const saved = new Map((storage?.load()?.sessions ?? []).map((session) => [session.id, session.config]));
        // A bot's chat may still hold a tile saved by an earlier Trace. Bots that cannot be read stop the answer, rather than let one through.
        return connectorChannels({ list: channelList(), all: workspaceChannels(), botChats: new Set((bots?.store.bots() ?? []).map((bot) => bot.chatSessionId)), run: (id) => running.get(id) ?? null, agent: (id, engine) => agentName(id, engine as ChannelEngine),
          chat: (id) => { const config = saved.get(id); return running.has(id) ? manager.chatState(id) !== null : Boolean(config && isChatRun(config)); }, table: (id) => manager.seatedAtTable(id),
          waiting: (id) => Boolean(channelTools.waitingOf(id)) || manager.chatState(id)?.awaiting === true, working: (id) => manager.midTurn(id),
          account: (id) => connectorAccount(saved.get(id), accountLabels()),
          // A change saved now holds for a terminal from its next start, so both count.
          levels: (id) => { const config = saved.get(id); return [config && isAgentConfig(config) ? permissionLevel(config) : null, manager.levelOf(id)]; } });
      },
      replies: (sessionId, count) => { const source = transcriptSource(sessionId); return source ? writtenReplies(source.engine, source.file, count) : []; }, wait: (sessionId, seconds) => channelTools.waitFor(sessionId, seconds), tasks: () => tasks.list(),
      folders: () => cheapFolders().filter((folder) => folder && path.isAbsolute(folder)),
      worktreeOf: (directory) => { let trees: ReturnType<WorktreeService['list']> = []; try { trees = worktrees?.list() ?? []; } catch { /* Unreadable records: then it is no worktree Trace knows. */ } for (const tree of trees) { const inside = path.relative(tree.directory, directory); if (inside !== '..' && !inside.startsWith('..' + path.sep) && !path.isAbsolute(inside)) return path.join(tree.repository, inside); } return null; },
      // Straight to the chat, past the hold for a terminal's half-written line (drafts), and looked at again once Undo's snapshot is taken.
      send: async (sessionId, text, still) => {
        const run = manager.running().find((item) => item.sessionId === sessionId); if (!run) throw new HubError('CHANNEL_TOOLS_STOPPED', 'That channel is not running.');
        await turnGate.deliver(sessionId, true, () => { still(); manager.chatRemote({ action: 'send', sessionId, runId: run.runId, text, images: [] }); });
      }, control: (sessionId, control) => controlChannel(sessionId, control),
      accounts: () => { let profiles: ReturnType<typeof claudeProfiles.all> = []; try { profiles = claudeProfiles.all(); } catch { /* No profile registry: the CLIs' own sign-ins. */ } return connectorAccounts(profiles, accountLabels(), (engine) => !engineOffRefusal(engineUse(), engine)); },
      usual: (engine) => connectorAccount({ engine }, accountLabels())?.id ?? `default-${engine}`,
      open: async (engine, directory, account) => {
        const before = new Set(workspaceChannels().map((channel) => channel.id)); await addChannel(engine, true, undefined, undefined, directory, account.startsWith('default-') ? null : account);
        // The window saves its channels a moment after it adds one, and that is where the host reads them.
        for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) { const made = workspaceChannels().filter((channel) => !before.has(channel.id) && channel.engine === engine && channel.directory && folderKey(channel.directory) === folderKey(directory)).at(-1); if (made) return made.id; }
        throw new HubError('CONNECTOR_OPEN', 'The channel was added, and Trace did not hear back from its window in time, so it was not started. The person can start it in Trace.');
      },
      addTask: async (directory, title, details, notes) => { refuseDataWrite(); await tasks.execute({ action: 'task-save', title, ...(details ? { details } : {}), directory, notes, sessionId: null, scope: ['**'], status: 'queued', verificationId: null }); tasksChanged(); },
      asked: (title, body) => { desktopAlert({ title, body, target: { view: 'settings', section: 'devices' } }); void remote?.assistantAlert(title, body).catch(() => {}); },
      changed: () => { sendToRenderer(IPC_CHANNELS.connectorChanged, null); remote?.assistantsChanged(); },
      projects: () => remoteProjects(), refusal: (directory) => folderGuard.folderRefusal(directory), redact: (text) => redactOutgoing(text),
      joined: (name) => desktopAlert({ title: `${name} connected to Trace`, body: 'It sees nothing until you choose projects for it in Settings → Phone and computers → Assistants. Not you? Disconnect it there.', target: { view: 'settings', section: 'devices' } }, true),
    }, testConnector());
    connector.start();
  } catch { hostHealth?.record('connector-unreadable'); }
  // The run history is a database read of up to 2000 runs: its folders are kept for half a minute (a page asks for a dozen).
  /** The usage records phones read (a channel's facts, Usage's longer windows): the database read is kept 15 seconds, as the channel list and a Usage page ask often. */
  let usageKept: { at: number; list: UsageRecord[] } | null = null;
  const usageRecords = (): UsageRecord[] => {
    if (!usageKept || Date.now() - usageKept.at > 15_000) { let list: UsageRecord[] = []; try { list = hub?.telemetry?.list() ?? []; } catch { hostHealth?.record('telemetry-read-failed'); } usageKept = { at: Date.now(), list }; }
    return usageKept.list;
  };
  /**
   * A phone sends a task to its channel, as Send on the Tasks board does (state/task-store.ts sendTask): the channel must run here, be an
   * agent's (not a terminal of no agent), not wait on an approval in its terminal and not lead a Round Table (its steps are the computer's to
   * take). The task is marked sent, its prompt typed in, and put back in To do when it cannot be (or is dropped while held).
   */
  const sendTaskFromPhone = async (id: string) => {
    refuseDuringScriptUpdate(); refuseDataWrite();
    const task = tasks.list().find((item) => item.id === id); const sessionId = task?.sessionId; if (!sessionId) throw new HubError('TASK_CHANNEL', 'Choose the channel to give this task to first.');
    const channels = workspaceChannels(); const channel = channels.find((item) => item.id === sessionId);
    if (!channel || channel.seatedAt) throw new HubError('TASK_CHANNEL', 'That channel is no longer on this computer.');
    if (!manager.running().some((run) => run.sessionId === sessionId)) throw new HubError('TASK_CHANNEL', 'Start that channel first, then send the task.');
    if (channel.engine === 'shell') throw new HubError('TASK_CHANNEL', 'Give tasks to an agent’s channel (Claude Code, Codex, Gemini or one you added), not a terminal.');
    if (channels.some((item) => item.seatedAt === sessionId)) throw new HubError('TASK_CHANNEL', 'That channel leads a Round Table. Send this task from the computer.');
    if (!channel.chat && channelTools.waitingOf(sessionId)) throw new HubError('TASK_CHANNEL', 'That channel is waiting for you. Answer what it asks first, then send the task.');
    const { prompt } = await tasks.execute({ action: 'task-send', id }) as TaskSent; tasksChanged();
    const back = () => { void tasks.execute({ action: 'task-status', id, status: 'queued' }).then(tasksChanged, () => {}); };
    try { await sendToChannel(sessionId, prompt, back); } catch { back(); throw new HubError('TASK_SEND', 'The task could not be typed into that channel. It is back in To do.'); }
  };
  let runFolders: { at: number; keys: Set<string> } | null = null;
  const ranIn = (key: string) => {
    if (!runFolders || Date.now() - runFolders.at > 30_000) runFolders = { at: Date.now(), keys: new Set((hub?.telemetry?.list() ?? []).flatMap((record) => !record.machine && record.cwd ? [folderKey(record.cwd)] : [])) };
    return runFolders.keys.has(key);
  };
  // Shown selected in its parent folder: nothing at the path is opened or run.
  const projectSetup = new ProjectSetup({ known: knownProject, reveal: (directory) => shell.showItemInFolder(directory) });
  handle(IPC_CHANNELS.projects, (_owner, payload) => { if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.'); refuseDuringScriptUpdate(); return projectSetup.execute(payload); });
  handle(IPC_CHANNELS.accounts, (owner, payload) => { if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is preparing an update.'); refuseDuringScriptUpdate(); return accounts.execute(owner, payload); });
  projectChecks = new ProjectChecks((directory) => { if (!hub) throw new HubError('STORAGE_UNAVAILABLE', 'Shared rules storage is unavailable.'); hub.rules.verifyLaunch(directory); });
  handle(IPC_CHANNELS.projectChecks, (_owner, payload) => { if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.'); refuseDuringScriptUpdate(); return projectChecks!.execute(payload, async () => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Run project code', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Run project check', message: 'Run this project’s npm script?', detail: 'Tests, typecheck, or lint scripts and their npm pre/post hooks execute project code with your local permissions. Only run checks in projects you trust. Output is capped and the check stops after 60 seconds.' })).response === 0 && !updateRestart); });
  worktrees = new WorktreeService(storageRoot, directoryInUse, (id) => worktreeSetup?.settingUp(id) ?? false);
  tableCopies = new TableCopies(worktrees, directoryInUse, () => quitting || updateRestart || scriptUpdate || Boolean(backups?.busy) || !workspaceLoaded);
  worktreeSetup = new WorktreeSetup({ enabled: () => { try { return hub?.preferences().worktreeSetup !== false; } catch { return false; } }, worktrees: () => worktrees!.list(), removing: (id) => worktrees?.removing(id) ?? false, root: storageRoot, known: knownProject,
    // A project's own setup command runs in each new worktree without asking again, so saving one asks here, with the exact command.
    confirm: async (setup) => (await dialog.showMessageBox(window!, { type: 'question', buttons: ['Save setup', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Run a command in new worktrees', message: `In each new worktree of ${setup.directory}, after its dependencies are installed, Trace will run:`, detail: `${setup.command}\n\nIt runs as you, through ${process.platform === 'win32' ? 'cmd' : 'sh'}, in the new worktree, without asking again, before its agent starts. Save it only if you trust this command.` })).response === 0 });
  /** A worktree request, from the window or for another device. A new one: plugins hear it (worktree.created), with its folder and branch. */
  const worktreeRequest = async (payload: unknown) => {
    const result = await worktrees!.execute(payload);
    const made = result as { directory?: string; branch?: string } | null; if ((payload as { action?: string })?.action === 'worktree-create' && made?.directory) plugins?.fire('worktree.created', made.directory, { project: storage?.load()?.rootDirectory ?? null, folder: made.directory, branch: made.branch ?? null });
    return result;
  };
  // "Its own copy" for a phone or a linked computer: what the start screen's own does (src/runtime/new-channel.ts ownCopy), on the host, as it can take longer than the window is waited for.
  remoteCopies = new RemoteCopies({
    hold: () => { if (updateRestart || quitting) throw new HubError('HOST_CLOSING', 'The app is restarting.'); refuseDuringScriptUpdate(); if (backups?.busy) throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.'); },
    // Listed at once, so the channel can start in it.
    create: async (directory) => { try { return await worktreeRequest({ action: 'worktree-create', directory }) as import('../shared/project-tools').ManagedWorktree; } finally { listedProjects = null; } },
    rules: (directory) => { hub?.rules.launchRules(directory, true); },
    setup: async (id) => await worktreeSetup!.execute({ action: 'worktree-setup', id }) as import('../shared/project-tools').WorktreeSetupResult,
  });
  /**
   * Watching task pull requests (pr-watch.ts): a short read-only look every 2 minutes, so it does not hold updates or
   * backups back (AGENTS.md rule 9); it waits for them instead (held). Its worktree removal goes through worktrees, whose
   * `active` does count while it runs.
   */
  new PullRequestWatch(storageRoot, { tasks, changed: tasksChanged, read: readPullRequest, excerpt: readFailure,
    enabled: () => { try { return hub?.preferences().watchPullRequests !== false; } catch { return false; } },
    cleanup: () => { try { return hub?.preferences().autoCleanup !== false; } catch { return false; } },
    held: () => updateRestart || scriptUpdate || Boolean(backups?.busy) || !workspaceLoaded,
    channel: (sessionId) => !channelList().find((item) => item.sessionId === sessionId)?.running ? 'stopped' : channelTools.waitingOf(sessionId) ? 'waiting' : 'ready',
    // Held while the person types in that channel (drafts.ts), it still goes in once they send or clear their line; if the
    // channel stops first, the person is told, since the watch already counts it as said.
    send: async (sessionId, text) => { await sendToChannel(sessionId, text, (reason) => desktopAlert({ title: 'A pull request note was not delivered', body: `${reason} Its failing checks are listed on the task's pull request.`, target: { view: 'tasks' } }, true)); },
    alert: (title, body) => desktopAlert({ title, body, target: { view: 'tasks' } }, true),
    removeWorktree: (directory, pushed) => worktrees!.removeFinished(directory, pushed),
  }).start();
  handle(IPC_CHANNELS.projectTools, async (_owner, payload) => {
    // Stop is always allowed: it only ends a setup that is running.
    if ((payload as { action?: string })?.action === 'worktree-setup-stop') return worktreeSetup!.execute(payload);
    if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is restarting.'); refuseDuringScriptUpdate();
    if (['worktree-setup', 'worktree-project-setup', 'worktree-project-setup-save'].includes((payload as { action?: string })?.action ?? '')) return worktreeSetup!.execute(payload);
    if ((payload as { action?: string })?.action === 'table-copy') { const asked = tableCopySchema.safeParse(payload); if (!asked.success) throw new HubError('INVALID_WORKTREE_REQUEST', 'Invalid worktree request.'); return tableCopies!.create(asked.data.directory); }
    return worktreeRequest(payload);
  });
  // An update leaves the background runner's channels running, so they do not hold one back: on Windows it runs outside
  // the install folder, and a Mac's keeps running the program of the app an update replaced (runnerOutlivesUpdate; not
  // from App Translocation, where they would stop).
  // A chat does not hold an update back while restarting channels is on: the updated Trace starts it again (and asks one cut off mid-reply to go on).
  const heldWith = (kept: boolean) => updateHolds(heldChannels(kept), { ...longWork(), backup: Boolean(backups?.busy) });
  updateHeld = () => heldWith(keptThroughUpdate());
  // For a linked computer's Restart and Update: the runner's channels counted apart (`kept`), since a quit leaves them
  // running everywhere and only an update from App Translocation stops them (remote-update.ts).
  remoteGate = () => ({ keptStop: Boolean(background) && !keptThroughUpdate(), closing: quitting || updateRestart || scriptUpdate, blocked: heldWith(Boolean(background)), kept: background ? manager.heldCount : 0 });
  updates = new UpdateService({
    version: app.getVersion(),
    enabled: updatesEnabled(app.isPackaged, process.platform, process.resourcesPath, Boolean(process.env.PORTABLE_EXECUTABLE_DIR), macUpdates()),
    disabledReason: process.platform === 'darwin' && app.isPackaged ? 'This Mac copy is not signed with Trace\'s Developer ID, so it cannot update itself. Install the latest version from the downloads page once; later versions then update themselves.' : 'Automatic updates require the installed Windows edition. Source and portable editions are updated manually.',
    openDownloads: () => shell.openExternal(DOWNLOADS_URL),
    storageDirectory: storageRoot,
    platform: process.platform,
    updater: autoUpdater,
    publish: (status) => { sendToRenderer(IPC_CHANNELS.updateStatus, status); },
    held: (where) => { const holds = updateHeld(); return holds && heldText(holds, where); },
    ...(process.platform === 'darwin' ? { stage: stageMacUpdate } : {}),
    installationFailed: () => restartForUpdate.failed(),
    // Who or what started an update, for the stability record (a later look says why Trace restarted).
    record: (event, reason) => hostHealth?.record(event, reason.slice(0, 120)),
    remoteInstalling,
    prepareRestart: async (remote, stopKept) => {
      const answer = remote ? { response: 0 } : await dialog.showMessageBox(window!, { type: 'question', buttons: ['Restart and install', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Install update', message: 'Save your workspace and restart Trace?', detail: `Local settings, history, rules, and memory remain in ~/.coding-hub.${channelsThroughUpdate(manager.hasSessions, preference((saved) => saved.resumeOnStart !== false, true))}${manager.hasSessions && process.platform === 'darwin' ? ' Installing can take up to a minute. Trace opens again by itself: opening it before then stops the install.' : ''}${updateSummary()}${unsavedNote()}` });
      if (answer.response !== 0) return false;
      // A Mac whose kept channels a linked computer agreed may stop: only the rest holds it back, and the quit stops them
      // (saved first, so they start again on their conversations).
      await restartForUpdate.prepare(() => refuseHeld(stopKept ? remoteGate().blocked : updateHeld(), remote ? 'there' : 'here'), stopKept);
      return true;
    },
  });
  // A new download is served to macOS's installer afresh: what it took in before is an older one.
  if (process.platform === 'darwin') autoUpdater.on('update-downloaded', () => { squirrelHas = false; });
  handle(IPC_CHANNELS.updates, (_owner, payload) => updates!.execute(payload));
  handle(IPC_CHANNELS.hub, async (_owner, payload) => {
    if (!hub) throw new HubError('STORAGE_UNAVAILABLE', 'Local integrations require a writable storage folder.');
    if (!HUB_READS.includes(String((payload as { action?: unknown } | null)?.action))) refuseDataWrite();
    const signIn = openAtLogin(); const result = await hub.executeAsync(payload);
    // A saved setting takes effect now: the sign-in entry, and the tray (Keep running when the window is closed). The
    // entry only when Open Trace when you sign in changed, so one turned off in Windows' Startup apps stays off.
    const action = (payload as { action?: unknown } | null)?.action; if (action === 'save-preferences' || action === 'update-preferences') { if (openAtLogin() !== signIn) applyLoginItem(true); awake.apply(); try { updateTray(); } catch { hostHealth?.record('tray-unavailable'); } }
    return result;
  });
  handle(IPC_CHANNELS.openRepository, (owner, payload) => repositoryFiles.open(owner, payload));
  handle(IPC_CHANNELS.closeRepository, (owner, payload) => { repositoryFiles.close(owner, payload); return null; });
  handle(IPC_CHANNELS.listDirectory, (owner, payload) => repositoryFiles.list(owner, payload));
  handle(IPC_CHANNELS.readFile, (owner, payload) => repositoryFiles.read(owner, payload));
  handle(IPC_CHANNELS.gitStatus, (owner, payload) => repositoryGit.status(owner, payload));
  handle(IPC_CHANNELS.gitDiff, (owner, payload) => repositoryGit.diff(owner, payload));
  handle(IPC_CHANNELS.gitLog, (owner, payload) => repositoryGit.log(owner, payload));
  handle(IPC_CHANNELS.gitCommit, (owner, payload) => repositoryGit.commit(owner, payload));
  handle(IPC_CHANNELS.gitCommitFile, (owner, payload) => repositoryGit.commitFile(owner, payload));
  handle(IPC_CHANNELS.loadWorkspace, async () => {
    const database = localStorage();
    const { workspace, removedChannels, rootDirectory } = database.loadMigrated();
    // Only on the first load: a reload of the window has no quit before it, so starts nothing. Channels whose terminals
    // the background runner kept running are taken up again whatever that setting says: they never stopped.
    const kept = workspaceLoaded || !workspace ? [] : await runner()?.kept().catch(() => []) ?? [];
    const saved = workspaceLoaded || !workspace ? { sessions: [], interrupted: [] } : takeResume(storageRoot);
    const resume = saved.sessions.filter((id) => !kept.includes(id)); // One the runner kept is asked to go on only if it could not be taken up (resumeChannels): otherwise its reply never stopped.
    const interrupted = saved.interrupted.filter((id) => resume.includes(id) || kept.includes(id));
    // The automatic checks the last quit or update stopped run once now that Trace is back, or once its window is opened.
    // Loaded first, as those that wait are saved again at once (autoChecks' save).
    const first = !workspaceLoaded; workspaceLoaded = true;
    if (first) autoChecks.restore(takeDueChecks(storageRoot), firstOpening.waiting);
    // Only 1.20's hidden Gemini seats were saved (migrateWorkspace dropped them): no workspace is left, but its project folder is kept.
    return { workspace, info: database.info, ...(removedChannels ? { removedChannels } : {}), ...(!workspace && rootDirectory ? { rootDirectory } : {}), ...(resume.length ? { resume } : {}), ...(interrupted.length ? { interrupted } : {}), ...(kept.length ? { kept } : {}) };
  });
  handle(IPC_CHANNELS.saveWorkspace, (_owner, payload) => {
    // Copies whose seats are gone from the workspace are removed a little later (table-copies.ts).
    tableCopies?.saved();
    if (!workspaceLoaded) throw new HubError('WORKSPACE_NOT_LOADED', 'Load the saved workspace before saving changes.');
    localStorage().save(payload); remote?.channelsChanged(); return null;
  });
  // The saved workspace could not be read: the newest automatic layout backup that reads, which the window's notice offers.
  handle(IPC_CHANNELS.layoutBackup, () => { if (workspaceLoaded) return null; const backup = localStorage().newestBackup(); return backup ? { savedAt: backup.savedAt, channels: backup.channels } : null; });
  // Never silent: the host asks, never the window, and says what comes back and where the unreadable copy is kept.
  handle(IPC_CHANNELS.restoreLayoutBackup, async () => {
    const database = localStorage();
    if (workspaceLoaded) throw new HubError('WORKSPACE_READABLE', 'The saved workspace is loaded, so there is nothing to restore.');
    if (manager.hasSessions) throw new HubError('RESTORE_BUSY', 'Stop every channel before restoring the layout.');
    const backup = database.newestBackup(); if (!backup) throw new HubError('NO_LAYOUT_BACKUP', 'No automatic layout backup could be read.');
    const { response } = await dialog.showMessageBox(window!, { type: 'question', buttons: ['Restore this layout', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Restore the workspace layout',
      message: `Restore the layout saved ${new Date(backup.savedAt).toLocaleString()}?`,
      detail: `Its ${backup.channels === 1 ? 'channel' : `${backup.channels} channels`} and how they were arranged come back as they were then; changes made since are not in it. The saved workspace that could not be read is kept in ${path.dirname(backup.file)}.` });
    if (response !== 0 || manager.hasSessions) return false;
    database.restoreBackup(backup.file); hostHealth?.record('layout-backup-restored'); return true;
  });
  // Side chats are asked from a chat channel and are not conversations of their own (their usage still counts).
  handle(IPC_CHANNELS.listHistory, () => localStorage().history().filter((run) => !isSideConfig(run.config)));
  handle(IPC_CHANNELS.readRunLog, (_owner, payload) => localStorage().readLog(payload));
  handle(IPC_CHANNELS.finishWorkspaceFlush, (owner, payload) => {
    const request = z.object({ requestId: z.string().uuid() }).passthrough().safeParse(payload);
    if (!request.success || !pendingFlush || pendingFlush.owner !== owner || request.data.requestId !== pendingFlush.requestId) throw new HubError('INVALID_FLUSH', 'Invalid workspace flush request.');
    const flush = pendingFlush;
    // A workspace that fails the schema still ends the wait now (not after 2 s), and the window is told what is wrong.
    try {
      const parsed = finishWorkspaceFlushSchema.safeParse(payload);
      if (!parsed.success) { hostHealth?.record('workspace-flush-invalid'); throw new HubError('INVALID_WORKSPACE', `The workspace could not be saved: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' ').slice(0, 1000)}`); }
      if (parsed.data.workspace && workspaceLoaded) { localStorage().save(parsed.data.workspace); lastFlushSucceeded = true; }
    } finally { flush.resolve(); }
    return null;
  });
  handle(IPC_CHANNELS.finishRemoteControl, (_owner, payload) => {
    const result = z.object({ requestId: z.uuid(), error: z.string().max(500).optional(), held: z.literal(true).optional() }).strict().parse(payload);
    const pending = pendingControls.get(result.requestId); if (!pending) return null;
    pendingControls.delete(result.requestId); clearTimeout(pending.timer);
    // `held`: a bot routine's message waits, as the person writes in that chat (docs/bots.md, section 4.3).
    if (result.error) pending.reject(new HubError('REMOTE_CONTROL', result.error)); else pending.resolve(result.held ? 'held' : undefined);
    return null;
  });
  ipcMain.handle(IPC_CHANNELS.pickDirectory, async (event) => {
    assertSender(event);
    const result = await dialog.showOpenDialog(window!, { title: 'Choose a local project folder — files are hidden in this view', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  // Read only to show the person what they pasted; the CLI reads the clipboard itself to attach the image.
  handle(IPC_CHANNELS.clipboardImage, async () => {
    const items = await clipboard.read();
    const type = items.flatMap((item) => item.types.map((name) => ({ item, name }))).sort((a, b) => Number(b.name === 'image/png') - Number(a.name === 'image/png')).find(({ name }) => name.startsWith('image/'));
    if (!type) return null;
    const bytes = Buffer.from(await (await type.item.getType(type.name) as Blob).arrayBuffer());
    const image = nativeImage.createFromBuffer(bytes); if (image.isEmpty()) return null;
    const { width, height } = image.getSize();
    // Encoding a large image as PNG blocks the main process (0.1-0.5 s for a screenshot), so a PNG or JPEG is shown as
    // it was copied; only the small thumbnail is encoded here, and a huge or unusual image is scaled down first.
    const original = clipboardPreviewType(type.name, bytes.length);
    const full = original ? `data:${original};base64,${bytes.toString('base64')}` : (Math.max(width, height) > 2000 ? image.resize(width >= height ? { width: 2000 } : { height: 2000 }) : image).toDataURL();
    return { thumbnail: image.resize({ height: Math.min(height, 160) }).toDataURL(), full, width, height, hasText: (await clipboard.readText()).length > 0 };
  });
  // Electron 44's clipboard is asynchronous: wait for the write, so a failure reaches the window instead of vanishing.
  handle(IPC_CHANNELS.screen, screenRequest);
  handle(IPC_CHANNELS.copyText, async (_owner, text) => { await clipboard.writeText(z.string().max(COPY_LIMIT).parse(text)); return null; });
  // The window's own trouble (a lost WebGL context, a stall), so a freeze leaves a record; limited, as the window is untrusted.
  handle(IPC_CHANNELS.windowHealth, (_owner, payload) => {
    const report = windowHealthSchema.parse(payload);
    hostHealth?.recordFromWindow(report.kind, report.ms ?? null, report.detail ?? null); return null;
  });
  handle(IPC_CHANNELS.builtInScreen, (_owner, payload) => { z.undefined().parse(payload); return builtInScreen(window); });
  handle(IPC_CHANNELS.unsavedWork, (_owner, payload) => { unsavedWork = z.string().min(1).max(80).nullable().parse(payload); });
  // An engine switched off in Settings → Agents is not run for its version and help (its open channels start without this).
  handle(IPC_CHANNELS.discoverEngines, async () => { const use = engineUse(); return (await Promise.all(BUILT_IN_ENGINES.filter((engine) => use[engine]).map((engine) => discoverEngine(engine)))).map((engine) => engine.info); });
  handle(IPC_CHANNELS.startSession, (owner, payload) => {
    if (updateRestart) throw new HubError('HOST_CLOSING', 'The app is preparing to install an update.'); refuseDuringScriptUpdate();
    // A worktree being removed (its folder about to go) takes no new channel.
    const cwd = (payload as { cwd?: unknown } | null)?.cwd; if (typeof cwd === 'string' && worktrees?.removingFolder(cwd)) throw new HubError('WORKTREE_BUSY', 'This worktree is being removed. Choose another folder for the channel.');
    // The manager validates the complete request. This guard also covers pending
    // login discovery, preventing a session from racing a credential replacement.
    if (payload && typeof payload === 'object' && 'config' in payload) {
      const config = (payload as { config?: { engine?: string; accountProfileId?: string } }).config;
      if (config?.accountProfileId && accounts.activeProfileId === config.accountProfileId) throw new HubError('PROFILE_BUSY', 'Finish or cancel this profile’s login before starting a channel.');
    }
    // The shared rules Trace applied for this start by itself go with its reply, or its error (launch-rules.ts), never its events.
    return launchRules.start((payload as { sessionId?: unknown } | null)?.sessionId, () => manager.start(owner, payload));
  });
  handle(IPC_CHANNELS.writeSession, (owner, payload) => {
    // Enter in a terminal that is not mid-turn starts a turn: it waits for Undo's snapshot (turnGate); other keys go at once.
    const typed = payload as { sessionId?: unknown; data?: unknown } | null;
    let held: Promise<void> | undefined;
    if (typeof typed?.sessionId !== 'string') manager.write(owner, payload);
    else held = heldInput(turnGate.deliver(typed.sessionId, typeof typed.data === 'string' && typed.data.includes('\r'), () => manager.write(owner, payload)));
    const input = payload as { sessionId?: unknown; data?: unknown }; if (typeof input.sessionId === 'string' && typeof input.data === 'string') { remote?.personInput(input.sessionId, input.data); drafts.input(input.sessionId, input.data); }
    return held ? held.then(() => null) : null;
  });
  /**
   * Trace's own request from the window (a task, a bot task routine's, the handoff request, review comments): held while the
   * person has a half-typed line there, as an agent's message is (drafts.ts). Already counted as sent there, so if the
   * channel stops first the person is told.
   */
  handle(IPC_CHANNELS.submitSession, (owner, payload) => {
    const request = submitSessionSchema.parse(payload); manager.ownTerminal(owner, request);
    return drafts.send(request.sessionId, request.text, (reason) => desktopAlert({ title: 'A request from Trace was not delivered', body: `${reason} ${channelLabel(request.sessionId)} did not get: “${request.text.slice(0, 80)}”`, target: { sessionId: request.sessionId } }, true), request.bracketed);
  });
  handle(IPC_CHANNELS.ackSession, (owner, payload) => { manager.ack(owner, payload); return null; });
  handle(IPC_CHANNELS.focusChannel, (_owner, payload) => { remote?.desktopFocus(z.object({ sessionId: z.string().min(1).max(100) }).strict().parse(payload).sessionId); return null; });
  // The channels the window shows as Done, for phones and linked computers (a looked-at one is cleared there too), and those marked finished.
  handle(IPC_CHANNELS.channelsDone, (_owner, payload) => { const ids = z.array(z.string().min(1).max(100)).max(MAX_CHANNELS); const told = z.object({ sessionIds: ids, ready: ids.optional(), review: ids.optional(), finished: ids.optional(), asides: ids.optional(), sides: z.record(z.string().min(1).max(100), sideSchema).optional() }).strict().parse(payload); finishedChannels = told.finished ?? []; remote?.setDone(told.sessionIds); remote?.setTurns(told.ready ?? [], told.review ?? []); remote?.setFinished(finishedChannels); remote?.setSides(told.asides ?? [], told.sides ?? {}); return null; });
  // A message that starts a turn goes once Undo's snapshot is taken (turnGate).
  handle(IPC_CHANNELS.chat, async (owner, payload) => { const sessionId = (payload as { sessionId?: unknown } | null)?.sessionId; return (typeof sessionId === 'string' ? await turnGate.deliver(sessionId, startsTurn(payload), () => manager.chat(owner, payload)) : await manager.chat(owner, payload)) ?? null; });
  handle(IPC_CHANNELS.resizeSession, (owner, payload) => {
    const parsed = resizeSessionSchema.safeParse(payload);
    // A channel a phone is showing keeps the phone's size; the desktop's new size is applied when the phone lets go.
    if (parsed.success && remote?.desktopResize(parsed.data.sessionId, parsed.data.runId, parsed.data.cols, parsed.data.rows)) return null;
    manager.resize(owner, payload);
    if (parsed.success) remote?.resized(parsed.data.sessionId);
    return null;
  });
  handle(IPC_CHANNELS.stopSession, async (owner, payload) => { await manager.stop(owner, payload); return null; });
  // Opened at sign-in: the window loads (channels need it) but stays hidden in the tray; with no tray, it shows.
  // What another computer did before this start (Restart, Update, Start), read before the window asks for it.
  controlNotice = [takeControlNote(storageRoot, app.getVersion()), restoreNotice].filter(Boolean).join(' ') || null;
  const hidden = startedHidden(); createWindow(hidden || TEST_HIDDEN);
  if (TEST_HIDDEN) { if (process.platform === 'darwin') { app.dock?.hide(); app.setActivationPolicy?.('accessory'); } } else if (hidden) { try { updateTray(); } catch { hostHealth?.record('tray-unavailable'); } const shown = hiddenStartWindow(Boolean(tray), quietStart); if (shown === 'show') window?.show(); else if (shown === 'minimized') window?.minimize(); }
  applyLoginItem();
  updates.start();
  // Today's usage against the budgets set in Settings, and the plan limits the CLIs last reported (Usage and the status
  // bar read them every 5 minutes): checked every minute. What was said is kept for the day, so a restart does not repeat it.
  const warnedFile = path.join(storageRoot, 'usage-alerts.json'); let warned = new Set<string>();
  try { warned = new Set(z.array(z.string().max(300)).max(500).parse(JSON.parse(fs.readFileSync(warnedFile, 'utf8')))); } catch { /* None yet. */ }
  // After the logs' latest growth is read (at most 2 s), so an alert is not a minute late.
  setInterval(() => { if (!hub) return; void dayUsage.settled().then(() => timed('usage-alerts', () => {
    if (!hub) return;
    try {
      const before = warned.size; const alerts = usageAlerts(todayEverywhere(), planLimits.current(), hub.preferences(), warned);
      for (const alert of alerts) desktopAlert(alert, true);
      if (warned.size !== before) fs.writeFileSync(warnedFile, JSON.stringify([...warned].slice(-300)), { mode: 0o600 });
    } catch { hostHealth?.record('usage-alerts-failed'); }
  })); }, 60000);
  // On a Mac, opening Trace from the Dock or Finder while it quits raises this, not second-instance: it opens afterwards.
  // A screen reader started or stopped while Trace runs: terminals follow it at once.
  app.on('accessibility-support-changed', (_event, on) => { sendToRenderer(IPC_CHANNELS.screenReader, on); });
  app.on('activate', () => { dropStartNote(storageRoot); if (TEST_HIDDEN) return; if (quitting) { if (!updateRestart && !scriptUpdate) { reopenAfterQuit = true; updates?.reopenAfterInstall(); } return; } if (BrowserWindow.getAllWindows().length === 0) createWindow(); else showWindow(); });
}).catch(() => {
  // Without this, a failure while starting left Trace running with no window, and opening it again showed nothing.
  hostHealth?.record('host-start-failed');
  if (!window) { dialog.showErrorBox('Trace could not start', 'Something stopped Trace from opening its window. Open Trace again; if this keeps happening, the lifecycle record in ~/.coding-hub/host-health.json can help find out why.'); app.quit(); }
});

// While quitting, the window closing must not end Trace before the clean-up below has finished (summaries, storage):
// that clean-up quits it itself.
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !quitting) app.quit(); });
app.on('before-quit', (event) => {
  // A second Quit during the clean-up waits for it, instead of ending Trace before summaries and storage are saved.
  if (quitting) { if (holdsQuit(quitting, quitReady)) event.preventDefault(); return; }
  event.preventDefault();
  // Unsaved work asks first (an update's restart was chosen in its own question).
  // Unattended quits do not wait on it: an update's restart (its question says so), a restart or update another computer asked for.
  if (asksBeforeQuit(unsavedWork, { updateRestart, scriptUpdate, remoteRestart: remoteRestarting })) { void leaveUnsaved(window, true).then((leave) => { if (leave) app.quit(); else quitAborted(); }); return; }
  // A start note left by the start service while this Trace ran would be shown at some later start (dropStartNote).
  dropStartNote(storageRoot);
  // A Round Table's copy is being made, read or removed (its table was just closed): nobody started that, so the quit waits for it and goes on.
  if (tableCopies?.running) { void tableCopies.settled().then(() => app.quit()); return; }
  if (delivery?.running || workflows?.running || worktrees?.active) { quitAborted(); if (window) void dialog.showMessageBox(window, { type: 'info', message: 'Wait for the reviewed workflow or worktree operation to finish before quitting.' }); return; }
  quitting = true; quitReady = false; editorBridge.stop();
  // Automatic checks are saved for the next start at once, then end beside the channels below (10 s at most). Already done for an update's restart.
  const checksEnded = autoChecks.pause();
  // Try stopping again runs this again with only the stuck runs left: the list, and whether channels were kept, are the first try's.
  const first = !quitAttempt; const attempt = quitAttempt ??= { kept: false };
  // The channels running now start again on their conversations when Trace next opens, unless that is turned off.
  // Chats cut off mid-reply are asked to go on (PtyManager.interrupted), unless restarting is off.
  if (first) try { const again = preference((saved) => saved.resumeOnStart !== false, true); const channel = (sessionId: string) => !botChats?.owns(sessionId); saveResume(storageRoot, again ? manager.running().map((run) => run.sessionId).filter(channel) : [], again ? manager.interrupted().filter(channel) : []); } catch { hostHealth?.record('resume-list-failed'); }
  // Bots' chats on the Bots page cut off mid-reply are noted too: the next Trace starts them again and asks them to go on (docs/bots.md, section 22).
  if (first) try { botChats?.quitting(manager.interrupted()); } catch { hostHealth?.record('resume-list-failed'); }
  // Where today's usage was read to, so the next start reads only what the logs gain (never rejects).
  const savingUsage = dayUsage.save();
  // Channels the background runner keeps running after this quit (read as they close to new starts): an update installs
  // with them, unless they would stop with it (keptThroughUpdate).
  let leftBehind = false;
  // Channels in the background runner keep running (Trace takes them up when it opens), unless the tray's Stop all
  // channels and quit was chosen. Bot routines too: the runner gets the final table before it is let go of. A retry finds none held (the first try let them go), so it keeps the first's answer.
  void flushWorkspace().then(() => { if (!stopChannelsOnQuit && Boolean(background) && manager.hasHeldSessions) attempt.kept = true; return Promise.all([manager.dispose(stopChannelsOnQuit || !background), accounts.close(), checksEnded, stopChannelsOnQuit ? bots?.stopRunnerRoutines() : bots?.quitting()]); }).catch(() => hostHealth?.record('shutdown-stop-failed'))
    .then(async () => {
      // Quitting would leave these running with nothing to control them; let the person decide.
      const left = [...manager.processIds(), ...accounts.processIds()];
      if (!left.length) return true;
      hostHealth?.record('shutdown-processes-left', String(left.length));
      const choice = await leftRunningChoice(window && !window.isDestroyed() ? window : null, left, 'Quit anyway', 'Keep Trace open');
      if (choice === 'quit') { leftBehind = true; return true; }
      quitting = false; quitReady = false; manager.reopen(); accounts.reopen();
      // Trying again keeps a request to reopen, so the relaunch after that quit still happens.
      if (choice === 'retry') { app.quit(); return false; }
      quitAborted();
      // Kept open after being opened again while this was asking: show a window rather than start another copy later.
      // Its window closed while it was quitting: on Windows and Linux, nothing else would show it.
      if ((reopenAfterQuit || process.platform !== 'darwin') && (!window || window.isDestroyed())) createWindow(); reopenAfterQuit = false;
      return false;
    })
    .then(async (quit) => {
    if (!quit) return;
    // Only now is the runner let go of, its channels still running: Keep Trace open (above) still had them (PtyManager.reopen).
    try { background?.close(); } catch { hostHealth?.record('shutdown-stop-failed'); }
    // Stopping sessions starts their memory summaries; let them save before storage closes.
    await autoMemory?.drain(10000)?.catch(() => hostHealth?.record('shutdown-stop-failed'));
    // Then those summaries reach Drive, or another computer starts without them.
    await hub?.drain(5000)?.catch(() => hostHealth?.record('shutdown-stop-failed')); await savingUsage;
    try { mainStalls.stop(); systemHealth?.stop(); bots?.close(); botChats?.stop(); discord?.close(); void localHooks.stop(); screens?.closeAll(); linked?.stop(); connector?.stop(); cloudSessions?.dispose(); void remote?.stop(); attention.close(); channelTools.close(); drafts.close(); appPreview.dispose(); plugins?.close(); pluginApi?.close(); tray?.destroy(); tray = null; modelCatalog.close(); projectChecks?.stop(); worktreeSetup?.stopAll(); verification?.cancel(); updates?.close(); hub?.close(); storage?.close(); hostHealth?.close(); }
    finally {
      // From here every quit passes before-quit: this one's own, Windows' updater's (updates.quitting) and Squirrel's on a Mac.
      quitReady = true;
      // A Restart (here, or a linked computer's) opens it again too, in the tray unless its window was showing (or it was opened again).
      const { reopening, hidden, safe } = quitOutcome({ reopened: reopenAfterQuit, restart: restartAfterQuit, updateRestart, scriptUpdate, leftBehind });
      // A downloaded update installs now (Install when Trace quits), unless something was left running, Trace opens
      // again at once, or this quit is itself a restart. On Windows with the screen service wanted (Share this screen,
      // or Let my other computers start Trace here with a computer linked), the installer stops that service and only
      // Trace starts it again, so Trace starts after the install, hidden in the tray. On a Mac the updater quits once
      // Squirrel has it; if it fails, or has not within a minute, Trace quits anyway, opening again if asked to meanwhile.
      const giveUp = () => { if (reopenAfterQuit) app.relaunch({ args: relaunchArgs(process.argv, false) }); app.quit(); };
      let installing = false; try { installing = Boolean(updates?.quitting({ safe, kept: attempt.kept && !keptThroughUpdate(), giveUp, relaunch: Boolean(screenShare?.shared) })); } catch { /* Quits as usual; the update stays for Restart and install. */ }
      // Always its own arguments, --hidden only when it is to start hidden (relaunchArgs): never this start's --hidden.
      if (reopening) app.relaunch({ args: relaunchArgs(process.argv, hidden) });
      // Its windows go while Squirrel fetches the update: storage is closed, so nothing done in them would be kept.
      if (installing) { for (const open of BrowserWindow.getAllWindows()) if (!open.isDestroyed()) open.destroy(); setTimeout(giveUp, 60_000); }
      // Restart and install on a Mac: this quit was Squirrel's, held back above to stop channels and save. Asked again
      // now (before-quit lets it through), so the update installs and Trace opens on it; without an update ready, a plain quit.
      else if (updateRestart && process.platform === 'darwin') { try { squirrel.quitAndInstall(); } catch { app.quit(); } }
      else app.quit();
    }
  // The clean-up failed before it could quit: quit all the same, or nothing could (a second Quit is held until quitReady).
  // Only while that quit is still held: not once it has quit, nor after Keep Trace open, where Trace stays open.
  }).catch(() => { if (!holdsQuit(quitting, quitReady)) return; hostHealth?.record('shutdown-stop-failed'); quitReady = true; app.quit(); });
});
