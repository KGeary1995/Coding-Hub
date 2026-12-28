import { askConnector } from '../state/connector-store';
import { useEffect } from 'react';
import { openSettings } from '../state/settings-section';
import type { ChannelControl, RemoteChannelChange, RemoteResumeRequest } from '../../shared/remote';
import { isClaudeEffort } from '../../shared/model-name';
import { permissionLevel } from '../../shared/schemas';
import type { ChannelEngine, Session } from '../../shared/types';
import { HIERARCHY_MODELS, RETIRED_REVIEWER_MODELS, type ChainStep, type RoundTableState } from '../../shared/chat';
import { promptFits } from '../../shared/agent-definition';
import { refreshLinked, routeLinkedEvent } from './linked-terminals';
import { linkedChatKey, receiveChat, receiveReplay } from '../components/chat/RemoteChat';
import { archiveFindings, forgetTable, rememberTable, restoreTables } from './round-table';
import { remoteAside, remoteSides, sideEvent, watchSideChats } from './side-chat';
import { useSideChats } from '../state/side-chats';
import { applyBotChats, botChatEvent, botChatReplied, loadBotChats, watchBotDrafts, watchBotTiles } from '../state/bot-chats';
import { openBotPage } from '../state/bot-store';
import { applyChatEvent, chatEnded, chatStarted } from '../state/chat-store';
import { nameChannel, useSidebar } from '../state/sidebar';
import { roomNote } from './finish-channel';
import { showLinkedChannel } from '../state/linked-store';
import { arrangeTiles, channelsOf, createSession, hiddenSeats, resumeConfig, RESUMED_TITLE, leadOf, savedWorkspace, tableDirectory, useWorkspaceStore } from '../state/workspace-store';
import { focusTerminal, onWebGLContextLost, releaseRemovedTerminals, routeTerminalEvent, terminalDimensions } from './terminals';
import { reportWindowHealth } from './window-health';
import { hubCall, useHubStore } from '../state/hub-store';
import { loadLiveCoaching, receiveTip } from '../state/coaching-store';
import { jumpToChannel } from '../components/shell/StatusBar';
import { chainTasks, loadTasks, refreshTaskWatch, returnTasks, startTaskAutomation, taskTurnDone } from '../state/task-store';
import { useChatStore } from '../state/chat-store';
import { remoteTurns } from '../state/channel-state';

/**
 * A chat turn ended. The task sits with the channel that leads a Round Table; there, only the driver's reply says whether it
 * is done (the reviewer's turn ending says nothing about the work).
 */
function chatTurnDone(sessionId: string, failed: boolean) {
  // Near its context limit, the agent is asked to save a handoff itself (a seat at a Round Table is not).
  if (!failed) void askForHandoff(sessionId).catch(() => {});
  const sessions = useWorkspaceStore.getState().sessions; const lead = leadOf(sessions, sessionId) ?? sessions.find((session) => session.id === sessionId);
  const table = lead ? useChatStore.getState().threads[lead.id]?.table : null; const seat = sessions.find((session) => session.id === sessionId);
  // A hierarchy's task is done on the planner's APPROVED (chainTasks), never when a seat's turn ends.
  if (table?.kind === 'hierarchy' || lead?.roundTable?.kind === 'hierarchy') return;
  // Only the driver's reply says whether the work is done: the seat that edits (by session from 1.26, else by its agent).
  if (lead && table && seat && (table.driverSeat ? sessionId !== table.driverSeat : seat.config.engine !== table.driver)) return;
  if (!failed) turnDone(lead?.id ?? sessionId);
  void taskTurnDone(lead?.id ?? sessionId, failed, { chat: sessionId });
}

/**
 * An agent's turn ended (Claude Code's Stop hook, or a chat turn; for a Round Table, the driver's reply). Unless the person
 * is looking at that channel (Trace in front, on the channels, with that tile focused), it shows Done until they look.
 */
/**
 * Coming back to Trace with focus in a channel's tile is looking at it: no focus event reaches the tile then, so a
 * turn that ended while Trace was in the background stayed Done (and in Needs you) until the tile was clicked again.
 */
export function seenOnReturn() {
  const state = useWorkspaceStore.getState(); if (state.activeView !== 'workspace') return;
  // Focus in its terminal or conversation, as a click there is (SessionTile seenIn); a header control is not looking at it.
  const id = document.activeElement?.closest('.terminal-frame') ? document.activeElement.closest('.session-tile')?.getAttribute('data-session') : null; if (id) state.markSeen(id);
}
/** The channels showing Replied, as phones and linked computers are told of them (looking at one there clears it here: onChannelSeen). */
export function doneChannels(sessions: Session[]) { return channelsOf(sessions).filter((session) => session.unseen && session.status === 'running').map((session) => session.id); }
function turnDone(sessionId: string) {
  guideTurnEnded();
  const state = useWorkspaceStore.getState(); if (!channelsOf(state.sessions).some((session) => session.id === sessionId)) return;
  const looking = document.hasFocus() && state.activeView === 'workspace' && document.activeElement?.closest('.session-tile')?.getAttribute('data-session') === sessionId;
  if (!looking) state.markDone(sessionId);
}
/**
 * Claude Code's Stop hook fired for a run. A chat's turn end comes as its 'done' instead (chatTurnDone), which knows a Round
 * Table's rules (only the driver's reply counts, and a hierarchy's task is done on APPROVED): the hook fires for a chat
 * too, and acting on it here marked a table's task unconfirmed mid-review, counted a turn twice and asked for the handoff twice.
 */
export function hookTurnDone(sessionId: string) {
  const ended = useWorkspaceStore.getState().sessions.find((item) => item.id === sessionId); if (ended && isChatRun(ended.config)) return;
  turnDone(sessionId); void taskTurnDone(sessionId); void askForHandoff(sessionId).catch(() => {});
}
/** The steps at which a hierarchy Round Table's work rests with the person once it had been under way (a plan at review shows as Needs you by itself). */
const REACHED: ChainStep[] = ['done', 'needs-you', 'stopped']; const RESTING: ChainStep[] = ['idle', 'plan-review', ...REACHED];
/**
 * A hierarchy Round Table's step changed. Its seats' turn ends say nothing (chatTurnDone), and its lead's Stop hook is
 * left alone (hookTurnDone), so the lead shows Replied when the work reaches the person: approved, needing them, or
 * stopped part way. Only from a step under way (`before`, the step shown until now), so a table opened again after a
 * restart or published again marks nothing; and not on an approval that starts what waits (a message, or the next task from Tasks).
 */
export function chainTurnDone(leadId: string, before: ChainStep | undefined, table: RoundTableState) {
  const chain = table.kind === 'hierarchy' ? table.chain : undefined; if (!chain || !before || RESTING.includes(before) || !REACHED.includes(chain.step)) return;
  if (chain.step === 'done' && (chain.nextTasks?.length || (table.waiting !== undefined && !table.waitingKept))) return;
  turnDone(leadId);
}
import { permissionsRefused, setPermissions } from './permissions';
import { changeModel, modelTaken } from './chat-model';
import { askForHandoff } from './auto-handoff';
import { hiddenSeatIds } from '../../shared/table-seats';
import type { UsageRecord, HubPreferences, SharedRules } from '../../shared/hub';
import { isAgentConfig, isChatRun } from '../../shared/types';
import { AGENT_NAME } from '../components/chat/seat-view';
import { autoStartInOrder, sendWhenReady } from './start-order';
import { takeCoachingPrompt } from './coaching';
import { SETUP_NOTE_LABEL } from '../../shared/project-tools';
import { receiveAutoCheck } from '../state/auto-check-store';
import { guideTurnEnded } from '../state/guide-store';
import { receiveUndo } from '../state/undo-store';
import { scheduledRun } from './scheduled-run';
import { remoteStart } from './remote-start';
import { openChosenTable } from './remote-table-open';
import { botRun } from './bot-run';
import { CONTINUE_REQUEST } from '../../shared/bot-chat';
import { sendToChannel } from './send-to-channel';
import { loadPreviews, receivePreview } from '../state/preview-store';
import { lookOf, useAgentStore } from '../state/agent-store';
import { validResumeId } from '../../shared/agent-definition';
import { channelDirectory, renameChannel } from '../state/channel-names';
import { rememberProjects } from './recent-projects';
import { refreshWorktrees } from '../state/projects';
import { channelTopic } from './channel-topic';
import { announceSyncedRules, rulesApplied, rulesOfFailure } from '../state/rules-notice';
import { askAboutSync } from '../state/sync-ask';
import { phoneReachSaid } from '../state/phone-reach';
import { workbench } from './workbench';
import type { RemoteStatus } from '../../shared/remote';

export async function refreshEngines() {
  if (!window.codingHub) return;
  useWorkspaceStore.getState().setDiscovering();
  try {
    const result = await window.codingHub.discoverEngines();
    useWorkspaceStore.getState().setDiscovery(result.ok ? result.value : [], result.ok ? null : result.error.message);
  } catch { useWorkspaceStore.getState().setDiscovery([], 'The native host connection is unavailable.'); }
}

/** Reloads settings and usage after a device sync: other computers' runs, and costs recalculated with synced price rates. */
export async function refreshSynced() {
  const before = new Map(useHubStore.getState().usage.map((record) => [record.runId, record]));
  const [preferences, usage] = await Promise.all([hubCall<HubPreferences>({ action: 'preferences' }), hubCall<UsageRecord[]>({ action: 'usage' })]);
  const store = useHubStore.getState(); if (JSON.stringify(preferences) !== JSON.stringify(store.preferences)) store.setPreferences(preferences);
  // Take the host's records (costs follow synced price rates), except ones a live update replaced during the request.
  const current = new Map(store.usage.map((record) => [record.runId, record])); const fetched = new Set(usage.map((record) => record.runId));
  const merged = usage.map((record) => { const live = current.get(record.runId); return live && live !== before.get(record.runId) ? live : record; });
  store.setUsage([...merged, ...store.usage.filter((record) => !record.machine && !fetched.has(record.runId))]);
}

/** Loads the saved workspace again (after a layout backup was restored); null until the window has tried once. */
let reloadWorkspace: (() => void) | null = null;
/**
 * Restores the newest automatic layout backup that reads, while the saved workspace cannot be read. The host asks the
 * person first and keeps the unreadable copy; the workspace is then loaded again. Returns why it could not, or null.
 */
export async function restoreLayout(): Promise<string | null> {
  const host = window.codingHub; if (!host) return 'Restoring a layout needs the desktop app.';
  try {
    const result = await host.restoreLayoutBackup(); if (!result.ok) return result.error.message;
    if (result.value) { useWorkspaceStore.setState({ layoutBackup: null }); reloadWorkspace?.(); }
    return null;
  } catch { return 'The layout backup could not be restored.'; }
}

export function useNativeHost() {
  // The channels' ids, joined: the list itself changes at every status, and only a channel leaving matters here.
  const sessionIds = useWorkspaceStore((state) => state.sessions.map((session) => session.id).join('\n'));
  useEffect(() => {
    const host = window.codingHub;
    if (!host) { useWorkspaceStore.setState({ persistenceReady: true, persistenceStatus: 'browser' }); return; }
    let cancelled = false;
    let loaded = false;
    // A terminal's lost WebGL context (once per incident) goes into the health record, which a GPU process death alone would miss.
    onWebGLContextLost(() => reportWindowHealth('context-lost', undefined, 'terminal WebGL'));
    let unsubscribeSave = () => {};
    const unsubscribeUsage = host.onUsage((usage) => {
      useHubStore.getState().upsert(usage);
      // Only when a channel's conversation really changed: every usage update would otherwise redraw the whole window.
      const resumed = (session: Session) => session.runId === usage.runId && session.config.engine === usage.engine && session.config.resumeId !== usage.conversationId;
      if (usage.conversationId && useWorkspaceStore.getState().sessions.some(resumed)) useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => resumed(session) ? { ...session, config: { ...session.config, resumeId: usage.conversationId } } : session) }));
    });
    void hubCall<UsageRecord[]>({ action: 'usage' }).then((usage) => { if (!cancelled) { const live = useHubStore.getState().usage; useHubStore.getState().setUsage([...live, ...usage.filter((u) => !live.some((l) => l.runId === u.runId))]); } }).catch(() => {});
    void hubCall<HubPreferences>({ action: 'preferences' }).then((preferences) => { if (!cancelled) useHubStore.getState().setPreferences(preferences); }).catch(() => {});
    void hubCall<{ asOf: string; claudeModels: string[] }>({ action: 'catalog' }).then((catalog) => { if (!cancelled) useHubStore.setState({ catalog }); }).catch(() => { /* The built-in list. */ });
    // Settings and usage from other computers arrive through the background sync; pick them up once a minute.
    // Shared rules synced from another computer wait for approval: announced once per arrival (rules-notice.ts), also ones that came while Trace was closed.
    const announce = () => void announceSyncedRules(() => hubCall<SharedRules>({ action: 'rules-read', directories: [] })).catch(() => { /* Tried again next minute. */ });
    announce();
    // A project whose notes have not been said yes or no to for Google Drive: asked about once, whatever else syncs (sync-ask.ts).
    const askSync = () => void askAboutSync().catch(() => { /* Tried again next minute. */ });
    askSync();
    const syncTimer = setInterval(() => { askSync(); if (useHubStore.getState().preferences.syncDevices) { void refreshSynced().catch(() => { /* Tried again next minute. */ }); announce(); } }, 60000);
    const unsubscribeChat = host.onChatEvent((envelope) => {
      // The agent refused a permission change: the control shows the level still in effect.
      if (envelope.event.type === 'permissions') { void permissionsRefused(envelope.sessionId, envelope.runId, envelope.event.level); return; }
      if (envelope.event.type === 'model') modelTaken(envelope.sessionId, envelope.runId, envelope.event);
      if (envelope.event.type === 'title') { channelTopic(envelope.sessionId, envelope.event.text); return; }
      // A custom agent's chat names its ACP session once ready: kept as its conversation, so a restart loads it (Trace reads no usage files of its).
      if (envelope.event.type === 'ready') keepAcpSession(envelope.sessionId, envelope.runId, envelope.event.conversationId);
      // The step shown until now: a hierarchy table that comes to rest from a step under way marks its lead Replied (chainTurnDone).
      const stepBefore = envelope.event.type === 'table' ? useChatStore.getState().threads[envelope.sessionId]?.table?.chain?.step : undefined;
      applyChatEvent(envelope); if (envelope.event.type === 'done') { chatTurnDone(envelope.sessionId, envelope.event.isError); /* A reply that ended, not one stopped or failed. */ if (!envelope.event.isError) botChatReplied(envelope.sessionId); } if (envelope.event.type === 'table' && envelope.event.table) { rememberTable(envelope.sessionId, envelope.event.table); chainTasks(envelope.sessionId, envelope.event.table); chainTurnDone(envelope.sessionId, stepBefore, envelope.event.table); }
      // Tasks from Tasks the host removed from a hierarchy table without starting them (dropped, or the table closed): back to To do.
      if (envelope.event.type === 'table' && envelope.event.discarded?.length) void returnTasks(envelope.sessionId, envelope.event.discarded, envelope.event.table?.chain?.task);
      // Closed by the person, here or from a phone or linked computer: forgotten, and its hidden seats stopped and removed.
      if (envelope.event.type === 'table' && envelope.event.closed) void forgetTable(envelope.sessionId); });
    // A saved Round Table is opened again once both of its chats run (after a restart).
    const unsubscribeTables = useWorkspaceStore.subscribe(restoreTables);
    // A side chat closes with its channel's run.
    const unsubscribeSides = watchSideChats();
    // Bots' chats the host runs on the Bots page (docs/bots.md, section 22): the whole list on each change, and as the window opens.
    const unsubscribeBotChats = host.onBotChats(applyBotChats); void loadBotChats(); const stopBotDrafts = watchBotDrafts(); const stopBotTiles = watchBotTiles();
    const stopRecent = rememberProjects();
    const stopTasks = startTaskAutomation();
    // A closed Round Table's findings that could not be written to shared memory stay with its channel (Needs you lists
    // them, with Save to memory): they are tried again every few minutes, so a Drive folder that came back needs no click.
    const findingsTimer = setInterval(() => { const sessions = useWorkspaceStore.getState().sessions; for (const session of sessions) { const record = session.roundTable; if (record?.findings?.length && !hiddenSeatIds(record, session.id).some((seat) => sessions.some((other) => other.id === seat))) void forgetTable(session.id); } }, 5 * 60000);
    const unsubscribe = host.onSessionEvent((event) => {
      // A side chat's run has no channel: its start and end go to its panel.
      if (sideEvent(event)) { routeTerminalEvent(event); return; }
      // Nor has a bot's chat the host runs on the Bots page: its state comes with the host's list (state/bot-chats.ts).
      if (botChatEvent(event)) return;
      // A terminal's turn end; a chat's comes as its 'done' (chatTurnDone), so its Stop hook is left alone (hookTurnDone).
      if (event.type === 'answered' && event.finished) hookTurnDone(event.sessionId);
      // A chat channel's thread starts (or continues, when resuming) with each run and closes its approvals at exit.
      const before = useWorkspaceStore.getState().sessions.find((item) => item.id === event.sessionId);
      // A chat's thread: Claude Code's or Codex's, or a Round Table's Gemini seat.
      const chatRun = before && isChatRun(before.config);
      if (event.type === 'started' && before && chatRun) { const config = before.config; const agent = config.engine === 'custom' ? lookOf(useAgentStore.getState().agents, config.agentId).name : config.engine === 'shell' ? undefined : AGENT_NAME[config.engine];
        chatStarted(event.sessionId, event.runId, isAgentConfig(config) && Boolean(config.resumeId), agent); }
      if (event.type === 'exit' && chatRun) chatEnded(event.sessionId);
      useWorkspaceStore.getState().applyEvent(event);
      try { routeTerminalEvent(event); }
      catch { useWorkspaceStore.getState().setSessionError(event.sessionId, 'The terminal display failed. Stop the channel and restart the app with software terminal rendering in Settings. Recorded output remains available in Session history.'); }
    });
    const unsubscribeErrors = host.onStorageError((logError) => useWorkspaceStore.setState({ logError }));
    const unsubscribeLinked = host.onLinkedEvent(routeLinkedEvent); void refreshLinked();
    // Another computer's chat channels: their events, into this window's chat store, kept apart by computer.
    const unsubscribeLinkedChat = host.onLinkedChatEvent((event) => { const keyOf = linkedChatKey(event.id); if (event.type === 'chat') receiveChat(event.envelope, keyOf); else receiveReplay(event.replay, keyOf); });
    const unsubscribeCoaching = host.onCoachingEvent(receiveTip); void loadLiveCoaching();
    window.addEventListener('focus', seenOnReturn);
    // "Seen" is shared (herdr's idea): the host publishes which channels show Replied, and a phone or linked computer that
    // looks at one clears it here. The whole set goes each time it changes, so a reloaded window also clears what it no longer shows.
    // With it go the channels the tiles show Ready or with a plan at review (remoteTurns), so phones and linked computers
    // show the tiles' own state (1.72); a chat's turn is in the chat store, so its changes publish too. The channels marked
    // finished go as well (sidebar.ts): the host counts their places as free, and the other screens put them away too.
    let shownDone: string | null = null;
    const publishDone = () => { const sessions = useWorkspaceStore.getState().sessions; const ids = doneChannels(sessions); const turns = remoteTurns(sessions); const finished = useSidebar.getState().finished.filter((id) => sessions.some((session) => session.id === id)); const asked = remoteSides(sessions); const key = JSON.stringify([ids, turns, finished, asked]); if (key === shownDone) return; shownDone = key; void host.channelsDone({ sessionIds: ids, ...turns, finished, ...asked }).catch(() => { shownDone = null; }); };
    publishDone(); const unsubscribeWorkspaceDone = useWorkspaceStore.subscribe(publishDone); const unsubscribeChatDone = useChatStore.subscribe(publishDone); const unsubscribeFinished = useSidebar.subscribe(publishDone); const unsubscribeAsides = useSideChats.subscribe(publishDone);
    const unsubscribeDone = () => { unsubscribeWorkspaceDone(); unsubscribeChatDone(); unsubscribeFinished(); unsubscribeAsides(); };
    const unsubscribeSeen = host.onChannelSeen((sessionId) => useWorkspaceStore.getState().markSeen(sessionId));
    const unsubscribeChecks = host.onAutoCheckEvent(receiveAutoCheck); const unsubscribeUndo = host.onUndoEvent(receiveUndo);
    // App preview (1.39.0): addresses channels printed, and the open preview's state; read once for a reloaded window.
    const unsubscribePreview = host.onPreviewEvent(receivePreview); void loadPreviews();
    // Smaller on a laptop's screen goes by the display the window is on: asked once, then told when it moves to another.
    const screenSaid = (builtInScreen: boolean | null) => useHubStore.setState({ builtInScreen });
    const unsubscribeScreen = host.onBuiltInScreen(screenSaid); void host.builtInScreen().then((result) => { if (!cancelled && result.ok) screenSaid(result.value); }).catch(() => {});
    // An agent (task tools) or a plugin changed the Tasks board: shown at once.
    const unsubscribeTasks = host.onTasksChanged(() => { void loadTasks().then(() => refreshTaskWatch()); });
    const unsubscribeConnector = host.onConnectorChanged(() => { void askConnector().catch(() => {}); });
    // Phones out of reach (Tailscale on another network, or off): asked once for a window opened later, then told.
    const unsubscribeReach = host.onPhoneReach(phoneReachSaid); void workbench<RemoteStatus>({ action: 'remote-status' }).then((status) => { if (!cancelled) phoneReachSaid(status.unreachable); }).catch(() => {});
    // A clicked desktop notification opens what it is about.
    // A bot's chat that needs the person opens the Bots page at that bot (it has no channel to jump to).
    const unsubscribeAlerts = host.onAlertClick((target) => { if ('sessionId' in target) jumpToChannel(target.sessionId); else if ('computerId' in target) showLinkedChannel(target.computerId, target.channel ?? null); else if (target.section) openSettings(target.section); else if (target.view === 'bots' && target.bot) openBotPage(target.bot); else useWorkspaceStore.getState().setView(target.view); });
    // A phone resumed a conversation from its History: a channel for it here, as Session history's Resume makes.
    const unsubscribeResume = host.onRemoteResume((request) => { const error = remoteResume(request); host.finishRemoteControl({ requestId: request.requestId, ...(error ? { error } : {}) }); });
    // A bot task routine's run is due (docs/bots.md; scheduled jobs' from 1.39.0): its channel opens here, and its task is sent once the agent is ready.
    // A bot routine's message for the bot's chat (docs/bots.md): its chat opens here if it must; `held` while the person writes there.
    const unsubscribeBots = host.onBotRun((request) => { void botRun(request).catch(() => ({ error: 'The bot’s chat could not be opened.' })).then((result) => host.finishRemoteControl({ requestId: request.requestId, ...result })).catch(() => {}); });
    const unsubscribeScheduled = host.onScheduledRun((request) => { void scheduledRun(request).catch(() => 'The channel could not be opened.').then((error) => host.finishRemoteControl({ requestId: request.requestId, ...(error ? { error } : {}) })).catch(() => {}); });
    const unsubscribeControl = host.onRemoteControl((request) => {
      void ('preferences' in request ? refreshSynced().then(() => undefined) : 'settings' in request ? remoteSettings(request.settings) : 'aside' in request ? remoteAside(request.aside.sessionId, request.aside.open).catch(() => 'The side question could not be opened.') : 'table' in request ? openChosenTable(request.table).catch(() => 'The Round Table could not be opened.') : 'start' in request ? remoteStart(request.start).catch(() => 'The agent could not be started.') : 'add' in request ? (request.directory ? refreshWorktrees().catch(() => {}) : Promise.resolve()).then(() => remoteAdd(request.add, request.chat === true, request.like, request.agent, request.directory, request.account)) : remoteControl(request.sessionId, request.control))
        .then((error) => host.finishRemoteControl({ requestId: request.requestId, ...(error ? { error } : {}) })).catch(() => {});
    });
    const unsubscribeFlush = host.onWorkspaceFlush((requestId) => {
      void host.finishWorkspaceFlush({ requestId, ...(loaded ? { workspace: savedWorkspace() } : {}) }).catch(() => {});
    });
    const load = () => host.loadWorkspace().then((result) => {
      if (cancelled || loaded) return;
      if (!result.ok) {
        useWorkspaceStore.setState({ persistenceReady: true, persistenceStatus: 'error', persistenceError: result.error.message });
        // The newest automatic layout backup that reads is offered in the notice (restoreLayout); restoring is the person's choice.
        void host.layoutBackup().then((found) => { if (!cancelled) useWorkspaceStore.setState({ layoutBackup: found.ok ? found.value : null }); }).catch(() => {});
        return;
      }
      useWorkspaceStore.setState({ layoutBackup: null });
      useWorkspaceStore.getState().hydrate(result.value.workspace, result.value.info, result.value.removedChannels, result.value.rootDirectory);
      loaded = true;
      // Channels that were running come back first; Start in order then runs only if none did (src/runtime/start-order.ts).
      void (result.value.resume || result.value.kept ? resumeChannels(result.value.resume ?? [], result.value.kept ?? [], result.value.interrupted ?? []) : Promise.resolve()).then(() => autoStartInOrder());
      let previous = JSON.stringify(savedWorkspace());
      let generation = 0;
      // What the saved workspace is made of: when none of these changed (a status line, a view), nothing is serialized.
      const parts = (state: ReturnType<typeof useWorkspaceStore.getState>) => [state.sessions, state.tiles, state.layoutMode, state.rootDirectory, state.focusedSessionId] as const;
      let seen = parts(useWorkspaceStore.getState());
      unsubscribeSave = useWorkspaceStore.subscribe((state) => {
        const now = parts(state); if (now.every((part, index) => part === seen[index])) return; seen = now;
        const workspace = savedWorkspace(state);
        const next = JSON.stringify(workspace);
        if (next === previous) return;
        previous = next;
        const current = ++generation;
        useWorkspaceStore.setState({ persistenceStatus: 'saving' });
        void host.saveWorkspace(workspace).then((saved) => {
          if (cancelled || current !== generation) return;
          useWorkspaceStore.setState({ persistenceStatus: saved.ok ? 'saved' : 'error', persistenceError: saved.ok ? null : saved.error.message });
        }).catch(() => {
          if (!cancelled && current === generation) useWorkspaceStore.setState({ persistenceStatus: 'error', persistenceError: 'The native storage connection is unavailable.' });
        });
      });
    }).catch(() => {
      if (!cancelled) useWorkspaceStore.setState({ persistenceReady: true, persistenceStatus: 'error', persistenceError: 'The saved workspace could not be loaded. Automatic saving is disabled.' });
    });
    void load(); reloadWorkspace = () => { void load(); };
    void refreshEngines();
    return () => { cancelled = true; reloadWorkspace = null; window.removeEventListener('focus', seenOnReturn); unsubscribeDone(); unsubscribeSeen(); onWebGLContextLost(null); clearInterval(syncTimer); clearInterval(findingsTimer); unsubscribeSave(); stopRecent(); unsubscribe(); unsubscribeErrors(); unsubscribeFlush(); unsubscribeUsage(); unsubscribeLinked(); unsubscribeLinkedChat(); unsubscribeTables(); unsubscribeSides(); unsubscribeBotChats(); stopBotDrafts(); stopBotTiles(); unsubscribeResume(); unsubscribeCoaching(); unsubscribeChecks(); unsubscribeUndo(); unsubscribeTasks(); unsubscribeAlerts(); unsubscribeConnector(); unsubscribeReach(); stopTasks(); unsubscribeControl(); unsubscribeChat(); unsubscribeScheduled(); unsubscribeBots(); unsubscribePreview(); unsubscribeScreen(); };
  }, []);
  useEffect(() => { releaseRemovedTerminals(sessionIds ? sessionIds.split('\n') : []); }, [sessionIds]);
}

/**
 * Starts again the channels that were running when Trace quit (1.32.0): an agent on the conversation it saved (one with
 * none would start a new one, so it is left stopped), a shell afresh. Round Table seats too, so the table opens again
 * (restoreTables). One at a time, after the tiles have drawn, so each starts at its own size.
 * `kept`: channels whose terminals the background runner kept running while Trace was closed (docs/background-runner.md).
 * Starting one takes its terminal up again, so it needs no saved conversation, and it is said apart.
 * `interrupted`: chats in the middle of a reply when Trace quit (PtyManager.interrupted): each is sent CONTINUE_REQUEST once
 * running, except a kept one that was taken up, whose reply never stopped (RunningSession.restarted says which was not).
 */
/** What a chat cut off mid-reply by Trace closing is sent once it is running again (a bot's chat on the Bots page is sent the same by the host). */
export { CONTINUE_REQUEST };
/** Chats the runner kept that their start could not take up, so it started them again (startSession). */
const startedAgain = new Set<string>();
export async function resumeChannels(ids: string[], kept: string[] = [], interrupted: string[] = []) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const running = (id: string) => useWorkspaceStore.getState().sessions.find((item) => item.id === id)?.status === 'running';
  const back = useWorkspaceStore.getState().sessions.filter((session) => kept.includes(session.id) && session.status === 'idle');
  // A chat cut off mid-reply is asked to go on (T3 Code's restart continuation): only from a quit Trace recorded, so a reply that crashes Trace is never asked again.
  const goOn = async (id: string) => { const now = useWorkspaceStore.getState().sessions.find((item) => item.id === id); if (now?.status === 'running' && interrupted.includes(id) && isChatRun(now.config)) await sendToChannel(now, CONTINUE_REQUEST); };
  const again: string[] = [];
  for (const session of back) { startedAgain.delete(session.id); await startSession(session.id); if (startedAgain.delete(session.id)) { again.push(session.id); await goOn(session.id); } }
  const taken = back.filter((session) => running(session.id) && !again.includes(session.id)).length;
  if (taken) { const note = `${taken === 1 ? 'A channel' : `${taken} channels`} kept running while Trace was closed.`; useWorkspaceStore.setState((state) => ({ loadNotice: state.loadNotice ? `${state.loadNotice} ${note}` : note })); }
  const chosen = useWorkspaceStore.getState().sessions.filter((session) => ids.includes(session.id) && session.status === 'idle' && (!isAgentConfig(session.config) || Boolean(session.config.resumeId)));
  for (const session of chosen) { await startSession(session.id); await goOn(session.id); }
  const all = [...again, ...chosen.map((session) => session.id)]; const started = all.filter(running).length;
  const shown = channelsOf(useWorkspaceStore.getState().sessions).filter((session) => all.includes(session.id)).length;
  if (!started) return;
  const going = all.filter((id) => interrupted.includes(id) && running(id)).length;
  const line = `${shown === 1 ? 'A channel' : `${shown} channels`} running when Trace closed ${shown === 1 ? 'was' : 'were'} started again on ${shown === 1 ? 'its' : 'their'} conversations${started < all.length ? ', and some could not be' : ''}.${going ? ` ${going === 1 ? 'A chat' : `${going} chats`} stopped in the middle of a reply ${going === 1 ? 'was' : 'were'} asked to go on.` : ''} Settings → Starting and quitting can turn this off.`;
  useWorkspaceStore.setState((state) => ({ loadNotice: state.loadNotice ? `${state.loadNotice} ${line}` : line }));
}

/**
 * Starts a channel. `firstRequest`: a custom agent's first request, which its host gives the program as arguments when
 * the definition says how (docs/custom-agents.md). Whether it did: otherwise the caller types it once the agent is ready.
 */
export async function startSession(id: string, options: { firstRequest?: string; docker?: 'terminal' | 'login' | 'offline'; cloud?: import('../../shared/cloud-terminal').CloudTerminal; teleport?: string } = {}): Promise<boolean> {
  const state = useWorkspaceStore.getState();
  if (!state.persistenceReady) return false;
  const session = state.sessions.find((item) => item.id === id);
  if (!session || session.status === 'running' || session.status === 'starting') return false;
  if ((options.cloud || options.docker) && (session.preparedRequest || session.roundTable || session.startup || leadOf(state.sessions, id)?.roundTable)) {
    state.setSessionError(id, 'Choose a terminal without pending tasks or startup actions for cloud or Docker work.', true); return false;
  }
  // A hierarchy table's reviewer saved before it had a model of its own would start on whatever Codex's settings
  // default to, and one saved on a retired reviewer model (gpt-6-astra) on that: both get the table's (Models on the bar
  // can change it while the channel is stopped).
  // A table saved from 1.26 has its seats' own models ('' is a choice there): only the retired reviewer model is replaced.
  const hierarchyLead = leadOf(state.sessions, id)?.roundTable;
  if (session.config.engine === 'codex' && hierarchyLead?.kind === 'hierarchy' && (RETIRED_REVIEWER_MODELS.includes(session.config.model) || (!session.config.model && !hierarchyLead.seats))) {
    state.updateConfig(id, { ...session.config, model: HIERARCHY_MODELS.reviewer });
    const updated = useWorkspaceStore.getState().sessions.find((item) => item.id === id);
    if (updated?.config.engine === 'codex' && updated.config.model) return startSession(id, options);
  }
  if (!window.codingHub) { state.setSessionError(id, 'Live channels require the Electron desktop app. Run npm.cmd run dev on Windows, or npm run dev on macOS/Linux.', true); return false; }
  // A Round Table's lead starts in its table's folder (its hidden seats keep theirs), so the table can be seated again.
  const cwd = tableDirectory(state.sessions, session) ?? (session.binding.mode === 'independent' ? session.binding.cwd : state.rootDirectory);
  if (!cwd) { state.setSessionError(id, 'Choose a workspace root or an independent repository folder first.', true); return false; }
  state.markStarting(id, Boolean(options.cloud), Boolean(options.docker)); let prompted = false;
  const firstRequest = session.config.engine === 'custom' && options.firstRequest && promptFits(options.firstRequest) ? options.firstRequest : undefined;
  try {
    const result = await window.codingHub.startSession({ sessionId: id, cwd, config: session.config, ...terminalDimensions(id), ...(options.cloud ? { cloud: options.cloud } : {}), ...(options.teleport ? { teleport: options.teleport } : {}), ...(options.docker ? { docker: options.docker } : {}), ...(firstRequest ? { firstRequest } : {}) });
    if (!result.ok) { useWorkspaceStore.getState().setSessionError(id, result.error.message, true); rulesOfFailure(result.error); }
    else {
      prompted = result.value.prompted === true; if (result.value.restarted) startedAgain.add(id);
      // Trace applied the shared rules to the channel's folder itself (launchRules): the person is told, once a folder.
      const { rulesApplied: applied, ...started } = result.value; if (applied) rulesApplied(applied);
      // The started event usually precedes the invoke reply; never overwrite a later exit.
      if (useWorkspaceStore.getState().sessions.find((item) => item.id === id)?.status === 'starting') {
        useWorkspaceStore.getState().applyEvent({ type: 'started', ...started });
        routeTerminalEvent({ type: 'started', ...started });
      }
      focusTerminal(id);
    }
  } catch { useWorkspaceStore.getState().setSessionError(id, 'The channel could not be started.', true); }
  if (options.cloud || options.docker) return false;
  // A worktree setup that failed before this start (task-worktree.ts tellWhenStarted): the agent is told once it is ready
  // to read, or the note is offered on its tile. Taken off first, so the tile does not offer it while it waits to go.
  const told = useWorkspaceStore.getState().sessions.find((item) => item.id === id);
  if (told?.status === 'running' && told.preparedRequest?.label === SETUP_NOTE_LABEL) { const { prompt } = told.preparedRequest; takeCoachingPrompt(id); void sendWhenReady(id, prompt, undefined, undefined, SETUP_NOTE_LABEL); }
  // A Round Table's hidden seats have no tile to start them from: they start with their lead, and restoreTables seats them again.
  const lead = useWorkspaceStore.getState().sessions.find((item) => item.id === id);
  const seats = hiddenSeats(useWorkspaceStore.getState().sessions, id);
  await Promise.all(seats.map((seat) => lead?.status === 'running' && seat.status !== 'running' && seat.status !== 'starting' ? startSession(seat.id) : undefined));
  return prompted;
}

/** Waits (up to `ms`) until none of these sessions is running, or only until they are past starting. */
export async function settled(ids: (string | undefined)[], past: 'running' | 'starting' = 'running', ms = 5000) {
  const busy = () => useWorkspaceStore.getState().sessions.some((session) => ids.includes(session.id) && (session.status === 'starting' || (past === 'running' && session.status === 'running')));
  for (const end = Date.now() + ms; busy() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100));
}

/** Stops a channel, and the hidden seats of a Round Table it leads with it (they have no Stop of their own). */
export async function stopSession(id: string): Promise<boolean> {
  const seats = hiddenSeats(useWorkspaceStore.getState().sessions, id);
  const stopped = await Promise.all([stopRun(id), ...seats.map((seat) => stopRun(seat.id))]);
  return stopped.every(Boolean);
}
/**
 * Stops a channel and closes it, with a Round Table's hidden seats; false when it could not be stopped, or when the table's
 * findings could not be saved to shared memory (the channel stays then, with the reason on it).
 */
/**
 * Removes a stopped channel, and with it its Undo copies in its project's repository (owner's decision, 2026-12-15):
 * nothing else ever deleted them. Only once the channel is really gone: the store keeps the last channel and a live one.
 */
export function removeChannel(id: string) {
  const before = useWorkspaceStore.getState(); const session = before.sessions.find((item) => item.id === id);
  before.removeSession(id);
  if (session && !useWorkspaceStore.getState().sessions.some((item) => item.id === id)) void Promise.resolve().then(() => window.codingHub?.workbench?.({ action: 'undo-forget', sessionId: id, directory: channelDirectory(session, before.rootDirectory) })).catch(() => {});
}
export async function closeChannel(id: string): Promise<boolean> {
  const seats = hiddenSeats(useWorkspaceStore.getState().sessions, id); const ids = [id, ...seats.map((seat) => seat.id)];
  if (!(await stopSession(id))) {
    // A run still starting cannot be stopped yet; without this the Close button seems to do nothing.
    if (useWorkspaceStore.getState().sessions.some((session) => ids.includes(session.id) && session.status === 'starting')) useWorkspaceStore.getState().setSessionError(id, 'This channel is still starting. Close it again once it runs.');
    return false;
  }
  // The exit events can arrive just after the stop requests return; a session still running is never removed.
  await settled(ids);
  const unsaved = await keepTableFindings(id); if (unsaved) { useWorkspaceStore.getState().setSessionError(id, unsaved); return false; }
  removeChannel(id);
  return !useWorkspaceStore.getState().sessions.some((session) => session.id === id);
}
/**
 * A Round Table's findings go to shared memory before its channel closes, as closing the table itself does
 * (ChatView's closeTable). Its runs have stopped by now, so no later table event brings them back. The reason, or null.
 */
async function keepTableFindings(id: string): Promise<string | null> {
  // removeSession keeps a live channel, so archiving now would save the findings with the table still open.
  const status = useWorkspaceStore.getState().sessions.find((session) => session.id === id)?.status;
  if (status === 'starting') return 'This channel is still starting. Close it again once it runs.';
  if (status === 'running') return 'This channel is still running. Close it again once it stops.';
  const unsaved = await archiveFindings(id); return unsaved ? `${unsaved} The channel stays open; try Close again.` : null;
}
async function stopRun(id: string): Promise<boolean> {
  const session = useWorkspaceStore.getState().sessions.find((item) => item.id === id);
  if (!session?.runId || session.status !== 'running') return session?.status !== 'starting';
  if (!window.codingHub) return false;
  try {
    const result = await window.codingHub.stopSession({ sessionId: id, runId: session.runId });
    if (!result.ok) useWorkspaceStore.getState().setSessionError(id, result.error.message);
    return result.ok;
  } catch { useWorkspaceStore.getState().setSessionError(id, 'The channel could not be stopped.'); return false; }
}

/**
 * Carries out a linked computer's request to start, stop, restart or close one of this computer's channels, the same
 * way the buttons on its tile would. Returns why it could not, for the other computer to show.
 */
/** What a phone or linked computer is told when it asks for a channel before the saved workspace has loaded. */
const NOT_LOADED = 'Trace was still opening its workspace.';
/**
 * A phone's Resume: a channel that continues the conversation in its own folder, as Session history's Resume does (the
 * computer already checked the conversation exists). The desktop's view is left as it is: the person is elsewhere.
 */
export function remoteResume(request: RemoteResumeRequest): string | undefined {
  // Before the saved workspace has loaded, hydrate would replace the channel just added: refused, as scheduledRun and botRun do.
  if (!useWorkspaceStore.getState().persistenceReady) return NOT_LOADED;
  const full = roomNote(); if (full) return full;
  const state = useWorkspaceStore.getState();
  const session = createSession(request.engine, { mode: 'independent', cwd: request.directory });
  session.config = resumeConfig(request.engine, request.id, request.profileId);
  session.title = request.title || RESUMED_TITLE[request.engine];
  // In the layout the desktop already uses: the person is elsewhere.
  const sessions = [...state.sessions, session];
  useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
  return undefined;
}
/**
 * A phone's channel settings: the name, and for an agent what it may do without asking, its model and (Codex) its
 * reasoning effort, changed as the channel's own settings change them. Permissions also reach a running chat (and
 * every seat at its Round Table); the model and effort are saved only while the channel is stopped, like on its tile.
 * Returns why something could not be changed.
 */
export async function remoteSettings(change: RemoteChannelChange): Promise<string | undefined> {
  const find = () => useWorkspaceStore.getState().sessions.find((item) => item.id === change.sessionId);
  const session = find(); if (!session) return 'That channel is no longer on this computer.';
  // The folder, like the model, changes only while the channel is stopped (the host checked it is one of this computer's projects).
  // Refused before anything is changed, so a change that cannot be made whole does not rename the channel on its way out.
  if (session.config.engine === 'claude' && change.effort != null && !isClaudeEffort(change.effort)) return 'Choose a Claude Code effort level.';
  const moves = change.directory !== undefined && channelDirectory(session, useWorkspaceStore.getState().rootDirectory) !== change.directory;
  if (moves && (session.status === 'running' || session.status === 'starting')) return 'The folder changes only while the channel is stopped. Stop it, then choose again.';
  // One that has not run yet is named by what starts it, after its message (startChannelOn): not a name somebody chose.
  if (change.title !== undefined) (session.status === 'idle' && !useSidebar.getState().about[session.id] ? renameChannel : nameChannel)(session.id, change.title);
  if (moves) useWorkspaceStore.getState().updateBinding(session.id, { mode: 'independent', cwd: change.directory! });
  const agentChange = change.permissions !== undefined || change.model !== undefined || change.effort !== undefined;
  if (!isAgentConfig(session.config)) return agentChange ? 'A terminal channel has no agent settings.' : undefined;
  if (change.permissions !== undefined && change.permissions !== permissionLevel(session.config)) { const error = await setPermissions(session.id, change.permissions); if (error) return error; }
  const now = find(); if (!now || !isAgentConfig(now.config)) return 'That channel is no longer on this computer.';
  const config = now.config; const model = change.model ?? config.model;
  const current = config.engine === 'codex' ? config.reasoningEffort : config.engine === 'claude' ? config.effort ?? null : null;
  const effort = change.effort !== undefined ? change.effort : current;
  if (model === config.model && current === effort) return undefined;
  // A running chat of the three takes both as its own menu gives them (ModelMenu); by name, as there is no going back to a default while it runs.
  if (now.status === 'running' && isChatRun(config) && config.engine !== 'custom') return !model && model !== config.model ? 'Choose a model by its name while the chat is running.' : await changeModel(now.id, { ...(model !== config.model ? { model } : {}), ...(current !== effort ? { effort } : {}) }) ?? undefined;
  if (now.status === 'running' || now.status === 'starting') return `The ${config.engine === 'codex' || config.engine === 'claude' ? 'model and reasoning effort change' : 'model changes'} only while the channel is stopped. Stop it, then choose again.`;
  useWorkspaceStore.getState().updateConfig(now.id, config.engine === 'codex' ? { ...config, model, reasoningEffort: effort } : config.engine === 'claude' ? { ...config, model, effort: effort ?? undefined } : { ...config, model });
  return undefined;
}
/** A linked computer's + Channel: adds the channel here, as this window's own + Channel does. */
/** `agent`: a custom agent's id, for a 'custom' channel; it is named as the Agents page lists it. */
/** A custom agent's chat (phase 2) keeps the ACP session it runs as its `resumeId`, when the id is one a config may hold. */
function keepAcpSession(sessionId: string, runId: string, conversationId: string) {
  const fits = (session: Session) => session.id === sessionId && session.runId === runId && session.config.engine === 'custom' && session.config.chat === true && session.config.resumeId !== conversationId;
  if (!validResumeId(conversationId) || !useWorkspaceStore.getState().sessions.some(fits)) return;
  useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => fits(session) && session.config.engine === 'custom' ? { ...session, config: { ...session.config, resumeId: conversationId } } : session) }));
}
export function remoteAdd(engine: ChannelEngine, chat = false, like?: string, agent?: string, directory?: string, account?: string | null): string | undefined {
  if (!useWorkspaceStore.getState().persistenceReady) return NOT_LOADED;
  const full = roomNote(like); if (full) return full;
  const before = useWorkspaceStore.getState().sessions.length;
  // A chat channel (Claude, Codex or Gemini chat, or a custom agent's ACP chat) when the phone or other computer asked for one.
  const named = engine === 'custom' && agent ? { id: agent, name: lookOf(useAgentStore.getState().agents, agent).name } : undefined;
  if (chat && engine === 'custom' && !useAgentStore.getState().agents.some((item) => item.id === agent && item.look.chat)) return `${named?.name ?? 'This agent'} has no chat: its definition has no acp arguments.`;
  if (chat && engine !== 'shell') useWorkspaceStore.getState().addChatSession(engine, named); else useWorkspaceStore.getState().addSession(engine, undefined, named);
  // In the folder another channel works in (a Round Table's seat), whatever the workspace root is now.
  const source = like ? useWorkspaceStore.getState().sessions.find((session) => session.id === like) : undefined;
  if (source) { const cwd = channelDirectory(source, null); const added = useWorkspaceStore.getState().sessions.at(-1);
    if (added && added.id !== source.id) useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === added.id ? { ...session, binding: cwd ? { mode: 'independent', cwd } : { ...source.binding } } : session) })); }
  // A folder the host checked as one of this computer's projects: the channel works there, as one added here and given its folder does.
  if (directory && !source) { const added = useWorkspaceStore.getState().sessions.at(-1);
    if (added && useWorkspaceStore.getState().sessions.length > before) useWorkspaceStore.getState().updateBinding(added.id, { mode: 'independent', cwd: directory }); }
  // The account the connector asked for, whatever a new channel would take (null: the CLI's own sign-in).
  if (account !== undefined) { const added = useWorkspaceStore.getState().sessions.at(-1);
    if (added && useWorkspaceStore.getState().sessions.length > before && (added.config.engine === 'claude' || added.config.engine === 'codex' || added.config.engine === 'gemini')) { const { accountProfileId: _own, ...config } = added.config; useWorkspaceStore.getState().updateConfig(added.id, (account ? { ...config, accountProfileId: account } : config) as typeof added.config); } }
  return useWorkspaceStore.getState().sessions.length > before ? undefined : 'The channel could not be added.';
}
export async function remoteControl(id: string, control: ChannelControl): Promise<string | undefined> {
  const current = () => useWorkspaceStore.getState().sessions.find((item) => item.id === id);
  const session = current(); if (!session) return 'That channel is no longer on this computer.';
  const seats = hiddenSeats(useWorkspaceStore.getState().sessions, id);
  if (control !== 'start' && [session, ...seats].some((seat) => seat.status === 'running')) {
    if (!(await stopSession(id))) return current()?.error ?? 'The channel could not be stopped.';
    // The exit events (a Round Table's hidden seats' too) can arrive just after the stop requests return.
    await settled([id, ...seats.map((seat) => seat.id)]);
  }
  if (control === 'stop') return undefined;
  if (control === 'close') {
    // The same rule as the X on its tile: a computer keeps at least one channel.
    if (channelsOf(useWorkspaceStore.getState().sessions).length <= 1) return 'This is the only channel on this computer, so it was stopped but not closed.';
    const unsaved = await keepTableFindings(id); if (unsaved) return unsaved;
    removeChannel(id);
    return current() ? 'The channel could not be closed.' : undefined;
  }
  const ready = current(); if (!ready) return 'That channel is no longer on this computer.';
  if (ready.status === 'running' || ready.status === 'starting') return control === 'start' ? undefined : 'The channel is still running.';
  await startSession(id);
  const after = current();
  return after && (after.status === 'running' || after.status === 'starting') ? undefined : after?.error ?? 'The channel could not start.';
}
