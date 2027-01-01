import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AlertTarget, CodingHubHost, SessionEvent } from '../shared/ipc';
import type { AccountEvent } from '../shared/accounts';
import type { UpdateStatus } from '../shared/updates';
import type { UsageRecord } from '../shared/hub';
import type { LinkedChatEvent, LinkedComputerEvent, RemoteControlRequest, RemoteResumeRequest, ScheduledRunRequest } from '../shared/remote';
import type { BotRunRequest } from '../shared/bots';
import type { BotChatView } from '../shared/bot-chat';
import type { PlanLimits } from '../shared/plan-limits';
import type { ChatEnvelope } from '../shared/chat';
import type { ScreenEvent } from '../shared/screen';
import type { LiveTip } from '../shared/coaching';
import type { AutoCheckStatus } from '../shared/auto-checks';
import type { UndoStatus } from '../shared/undo';
import type { PreviewEvent } from '../shared/app-preview';

/** The third part of Windows' version (10.0.26100 gives 26100); sandboxed preloads still have process.getSystemVersion. */
function windowsBuild(): number | null {
  if (process.platform !== 'win32') return null;
  try { const build = Number(process.getSystemVersion().split('.')[2]); return Number.isInteger(build) && build > 0 ? build : null; } catch { return null; }
}

/** The OS's screen reader as the host last said (it says so after each page load and on every change): kept here, as the page's own listeners may start after the first word. */
let screenReader = false; const screenReaderListeners = new Set<(on: boolean) => void>();
ipcRenderer.on('coding-hub:screen-reader', (_event, on: unknown) => { screenReader = on === true; for (const listener of screenReaderListeners) listener(screenReader); });
/** Whether the window can be seen, kept in the same way. */
let windowShown = true; const windowShownListeners = new Set<(shown: boolean) => void>();
ipcRenderer.on('coding-hub:window-shown', (_event, shown: unknown) => { windowShown = shown === true; for (const listener of windowShownListeners) listener(windowShown); });

// Sandbox preloads cannot require project modules; keep the allowlisted channel literal here.
const host: CodingHubHost = {
  windowsBuild: windowsBuild(),
  onScreenReader: (listener) => { screenReaderListeners.add(listener); listener(screenReader); return () => { screenReaderListeners.delete(listener); }; },
  onWindowShown: (listener) => { windowShownListeners.add(listener); listener(windowShown); return () => { windowShownListeners.delete(listener); }; },
  workbench: (request) => ipcRenderer.invoke('coding-hub:workbench', request),
  coaching: (request) => ipcRenderer.invoke('coding-hub:coaching', request),
  designs: (request) => ipcRenderer.invoke('coding-hub:designs', request),
  projects: (request) => ipcRenderer.invoke('coding-hub:projects', request),
  accounts: (request) => ipcRenderer.invoke('coding-hub:accounts', request),
  onAccountEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: AccountEvent) => listener(value);
    ipcRenderer.on('coding-hub:account-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:account-event', receive);
  },
  projectChecks: (request) => ipcRenderer.invoke('coding-hub:project-checks', request),
  projectTools: (request) => ipcRenderer.invoke('coding-hub:project-tools', request),
  updates: (request) => ipcRenderer.invoke('coding-hub:updates', request),
  onUpdateStatus: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => listener(status);
    ipcRenderer.on('coding-hub:update-status', receive);
    return () => ipcRenderer.removeListener('coding-hub:update-status', receive);
  },
  hub: (request) => ipcRenderer.invoke('coding-hub:hub', request),
  onUsage: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, usage: UsageRecord) => listener(usage);
    ipcRenderer.on('coding-hub:usage', receive);
    return () => ipcRenderer.removeListener('coding-hub:usage', receive);
  },
  openRepository: (request) => ipcRenderer.invoke('coding-hub:open-repository', request),
  closeRepository: (request) => ipcRenderer.invoke('coding-hub:close-repository', request),
  listDirectory: (request) => ipcRenderer.invoke('coding-hub:list-directory', request),
  readFile: (request) => ipcRenderer.invoke('coding-hub:read-file', request),
  gitStatus: (request) => ipcRenderer.invoke('coding-hub:git-status', request),
  gitDiff: (request) => ipcRenderer.invoke('coding-hub:git-diff', request),
  gitLog: (request) => ipcRenderer.invoke('coding-hub:git-log', request),
  gitCommit: (request) => ipcRenderer.invoke('coding-hub:git-commit', request),
  gitCommitFile: (request) => ipcRenderer.invoke('coding-hub:git-commit-file', request),
  loadWorkspace: () => ipcRenderer.invoke('coding-hub:load-workspace'),
  saveWorkspace: (workspace) => ipcRenderer.invoke('coding-hub:save-workspace', workspace),
  layoutBackup: () => ipcRenderer.invoke('coding-hub:layout-backup'),
  restoreLayoutBackup: () => ipcRenderer.invoke('coding-hub:restore-layout-backup'),
  listHistory: () => ipcRenderer.invoke('coding-hub:list-history'),
  readRunLog: (request) => ipcRenderer.invoke('coding-hub:read-run-log', request),
  finishWorkspaceFlush: (request) => ipcRenderer.invoke('coding-hub:finish-workspace-flush', request),
  onWorkspaceFlush: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, requestId: string) => listener(requestId);
    ipcRenderer.on('coding-hub:workspace-flush', receive);
    return () => ipcRenderer.removeListener('coding-hub:workspace-flush', receive);
  },
  onStorageError: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, message: string) => listener(message);
    ipcRenderer.on('coding-hub:storage-error', receive);
    return () => ipcRenderer.removeListener('coding-hub:storage-error', receive);
  },
  reportWindowHealth: (report) => ipcRenderer.invoke('coding-hub:window-health', report),
  pickDirectory: () => ipcRenderer.invoke('coding-hub:pick-directory'),
  discoverEngines: () => ipcRenderer.invoke('coding-hub:discover-engines'),
  startSession: (request) => ipcRenderer.invoke('coding-hub:start-session', request),
  writeSession: (request) => ipcRenderer.invoke('coding-hub:write-session', request),
  submitSession: (request) => ipcRenderer.invoke('coding-hub:submit-session', request),
  resizeSession: (request) => ipcRenderer.invoke('coding-hub:resize-session', request),
  ackSession: (request) => ipcRenderer.invoke('coding-hub:ack-session', request),
  focusChannel: (request) => ipcRenderer.invoke('coding-hub:focus-channel', request),
  channelsDone: (request) => ipcRenderer.invoke('coding-hub:channels-done', request),
  onChannelSeen: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, sessionId: string) => listener(sessionId);
    ipcRenderer.on('coding-hub:channel-seen', receive);
    return () => ipcRenderer.removeListener('coding-hub:channel-seen', receive);
  },
  stopSession: (request) => ipcRenderer.invoke('coding-hub:stop-session', request),
  onSessionEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, payload: SessionEvent) => listener(payload);
    ipcRenderer.on('coding-hub:session-event', receive);
    return () => { ipcRenderer.removeListener('coding-hub:session-event', receive); };
  },
  clipboardImage: () => ipcRenderer.invoke('coding-hub:clipboard-image'),
  copyText: (text) => ipcRenderer.invoke('coding-hub:copy-text', text),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onLinkedEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: LinkedComputerEvent) => listener(value);
    ipcRenderer.on('coding-hub:linked-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:linked-event', receive);
  },
  onLinkedChatEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: LinkedChatEvent) => listener(value);
    ipcRenderer.on('coding-hub:linked-chat-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:linked-chat-event', receive);
  },
  screen: (request) => ipcRenderer.invoke('coding-hub:screen', request),
  onScreenEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: ScreenEvent) => listener(value);
    ipcRenderer.on('coding-hub:screen-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:screen-event', receive);
  },
  onTasksChanged: (listener) => {
    const receive = () => listener();
    ipcRenderer.on('coding-hub:tasks-changed', receive);
    return () => ipcRenderer.removeListener('coding-hub:tasks-changed', receive);
  },
  onConnectorChanged: (listener) => {
    const receive = () => listener();
    ipcRenderer.on('coding-hub:connector-changed', receive);
    return () => ipcRenderer.removeListener('coding-hub:connector-changed', receive);
  },
  onPhoneReach: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on('coding-hub:phone-reach', receive);
    return () => ipcRenderer.removeListener('coding-hub:phone-reach', receive);
  },
  onAlertClick: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: AlertTarget) => listener(value);
    ipcRenderer.on('coding-hub:alert-click', receive);
    return () => ipcRenderer.removeListener('coding-hub:alert-click', receive);
  },
  onAutoCheckEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: AutoCheckStatus) => listener(value);
    ipcRenderer.on('coding-hub:auto-check-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:auto-check-event', receive);
  },
  onUndoEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: UndoStatus) => listener(value);
    ipcRenderer.on('coding-hub:undo-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:undo-event', receive);
  },
  onPreviewEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: PreviewEvent) => listener(value);
    ipcRenderer.on('coding-hub:preview-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:preview-event', receive);
  },
  builtInScreen: () => ipcRenderer.invoke('coding-hub:built-in-screen'),
  unsavedWork: (name) => ipcRenderer.invoke('coding-hub:unsaved-work', name),
  onBuiltInScreen: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: boolean | null) => listener(value);
    ipcRenderer.on('coding-hub:built-in-screen-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:built-in-screen-event', receive);
  },
  onCoachingEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: LiveTip) => listener(value);
    ipcRenderer.on('coding-hub:coaching-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:coaching-event', receive);
  },
  onRemoteControl: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: RemoteControlRequest) => listener(value);
    ipcRenderer.on('coding-hub:remote-control', receive);
    return () => ipcRenderer.removeListener('coding-hub:remote-control', receive);
  },
  onRemoteResume: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: RemoteResumeRequest) => listener(value);
    ipcRenderer.on('coding-hub:remote-resume', receive);
    return () => ipcRenderer.removeListener('coding-hub:remote-resume', receive);
  },
  onScheduledRun: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: ScheduledRunRequest) => listener(value);
    ipcRenderer.on('coding-hub:scheduled-run', receive);
    return () => ipcRenderer.removeListener('coding-hub:scheduled-run', receive);
  },
  onBotRun: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: BotRunRequest) => listener(value);
    ipcRenderer.on('coding-hub:bot-run', receive);
    return () => ipcRenderer.removeListener('coding-hub:bot-run', receive);
  },
  onBotChats: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: BotChatView[]) => listener(value);
    ipcRenderer.on('coding-hub:bot-chats', receive);
    return () => ipcRenderer.removeListener('coding-hub:bot-chats', receive);
  },
  onBotsChanged: (listener) => {
    const receive = () => listener();
    ipcRenderer.on('coding-hub:bots-changed', receive);
    return () => ipcRenderer.removeListener('coding-hub:bots-changed', receive);
  },
  onPlanLimitsChanged: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, limits: PlanLimits[]) => listener(limits);
    ipcRenderer.on('coding-hub:plan-limits-changed', receive);
    return () => ipcRenderer.removeListener('coding-hub:plan-limits-changed', receive);
  },
  finishRemoteControl: (result) => ipcRenderer.invoke('coding-hub:finish-remote-control', result),
  chat: (request) => ipcRenderer.invoke('coding-hub:chat', request),
  onChatEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: ChatEnvelope) => listener(value);
    ipcRenderer.on('coding-hub:chat-event', receive);
    return () => ipcRenderer.removeListener('coding-hub:chat-event', receive);
  },
};
contextBridge.exposeInMainWorld('codingHub', host);
