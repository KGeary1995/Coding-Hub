import { focusBots } from './bot-window';
import { create } from 'zustand';
import type { AgentConfig, ChannelEngine, CLIEngine, CLIEngineConfig, GridTile, LayoutBackup, Session, WorkspaceBinding, SavedWorkspace, StorageInfo, SessionHistoryRun } from '../../shared/types';
import type { EngineInfo, RunningSession, SessionEvent } from '../../shared/ipc';
import { MAX_CHANNELS, type LegacySavedWorkspace } from '../../shared/schemas';
import { isAgentConfig } from '../../shared/types';
import { DEFAULT_TITLES } from '../../shared/channel-name';
import { arrangeChannels, migrateWorkspace, widenShortRow } from '../../shared/workspace-migration';
import { hiddenSeatIds, savedSeats, type SavedSeat } from '../../shared/table-seats';

export type NavigationView = 'computer' | 'workspace' | 'agents' | 'bots' | 'coaching' | 'tasks' | 'verification' | 'projects' | 'accounts' | 'history' | 'files' | 'diff' | 'usage' | 'connectors' | 'skills' | 'memory' | 'rules' | 'help' | 'settings' | 'search';
export type LayoutMode = 'columns' | 'rows' | 'grid';

/** A channel's settings for resuming a CLI's own conversation (from Session history, here or on a phone). */
/** Asked before setView changes the view (settings-section.ts: unsaved Shared rules ask first); true keeps the view. */
let viewGuard: ((view: NavigationView) => boolean) | null = null;
export const guardView = (guard: ((view: NavigationView) => boolean) | null) => { viewGuard = guard; };
export function resumeConfig(engine: CLIEngine, id: string, profileId?: string): CLIEngineConfig {
  return engine === 'claude' ? { engine, resumeId: id, ...(profileId ? { accountProfileId: profileId } : {}), model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }
    : engine === 'codex' ? { engine, resumeId: id, ...(profileId ? { accountProfileId: profileId } : {}), model: '', reasoningEffort: null } : { engine, resumeId: id, ...(profileId ? { accountProfileId: profileId } : {}), model: '' };
}
export const RESUMED_TITLE: Record<CLIEngine, string> = { claude: 'Claude · resumed', codex: 'Codex · resumed', gemini: 'Gemini · resumed' };

/** `agent`: the custom agent a 'custom' channel runs (docs/custom-agents.md), named by its definition's id and name. */
export function createSession(engine: ChannelEngine, binding: WorkspaceBinding = { mode: 'workspace' }, agent?: { id: string; name: string }): Session {
  return {
    id: crypto.randomUUID(),
    title: engine === 'custom' && agent ? agent.name : DEFAULT_TITLES[engine],
    config: engine === 'claude'
      ? { engine, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }
      : engine === 'codex' ? { engine, model: '', reasoningEffort: null } : engine === 'gemini' ? { engine, model: '' } : engine === 'custom' ? { engine, agentId: agent?.id ?? '', model: '' } : { engine },
    binding,
    status: 'idle',
    pid: null,
    runId: null,
    runningCwd: null,
    error: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
    exitCode: null,
    logFile: null,
  };
}

/**
 * Chat channels seated at another channel's Round Table (every saved seat but the lead's own: `roundTable.seats`, or the
 * `partner` and `planner` of a table saved before 1.26). They run in the background with no tile, number or alert of their own: the lead's tile carries the table. Tables saved by 1.16
 * name their partner the same way, so those partners are hidden on load too.
 */
export function seatedIds(sessions: Session[]) {
  const ids = new Set<string>();
  for (const session of sessions) for (const seat of session.roundTable ? hiddenSeatIds(session.roundTable, session.id) : []) if (sessions.some((item) => item.id === seat)) ids.add(seat);
  return ids;
}
/** The channels the person sees, in tile order: every session but seated partners (the same array when there are none). */
export function channelsOf(sessions: Session[]) { const seated = seatedIds(sessions); return seated.size ? sessions.filter((session) => !seated.has(session.id)) : sessions; }
/** The channel whose Round Table this session sits at, if it is a seated partner. */
export const leadOf = (sessions: Session[], id: string) => sessions.find((session) => session.id !== id && session.roundTable && hiddenSeatIds(session.roundTable, session.id).includes(id)) ?? null;
/** The hidden planner of a channel that leads a hierarchy Round Table. */
export const plannerOf = (sessions: Session[], id: string) => { const lead = sessions.find((session) => session.id === id); return lead?.roundTable?.planner ? sessions.find((session) => session.id === lead.roundTable!.planner && session.id !== id) ?? null : null; };
/** Every hidden seat at the Round Table a channel leads, in saved order, those that still exist. */
export const hiddenSeats = (sessions: Session[], id: string) => { const lead = sessions.find((session) => session.id === id); return lead?.roundTable ? hiddenSeatIds(lead.roundTable, id).flatMap((seat) => sessions.find((session) => session.id === seat) ?? []) : []; };
/** The seats a channel's table has, the lead first, each with its session (null when that channel is gone): what the person set for it, and who it is. */
export const seatsOf = (sessions: Session[], leadId: string): { seat: SavedSeat; session: Session | null }[] => { const lead = sessions.find((session) => session.id === leadId); return lead?.roundTable ? savedSeats(lead.roundTable, leadId).map((seat) => ({ seat, session: sessions.find((session) => session.id === seat.session) ?? null })) : []; };
/** A session's channel number as the person sees it (a Round Table's partner goes by its lead's), or 0 for none. */
export const channelNumber = (sessions: Session[], id: string | null) => id ? channelsOf(sessions).findIndex((session) => session.id === (leadOf(sessions, id)?.id ?? id)) + 1 : 0;
/**
 * The folder a Round Table's lead must start in: a hidden seat's, when it has a folder of its own. Hidden seats
 * keep the folder they were seated in; a lead that follows the workspace root would otherwise start elsewhere after the
 * root changed, and the host refuses to seat agents in different folders. Null for anything else.
 */
export function tableDirectory(sessions: Session[], session: Session): string | null {
  if (!session.roundTable) return null;
  // Where everyone does their part the hidden seats run in copies: the table keeps the folder itself.
  if (session.roundTable.folder) return session.roundTable.folder;
  const seat = hiddenSeats(sessions, session.id).find((item) => item.binding.mode === 'independent');
  return seat?.binding.mode === 'independent' ? seat.binding.cwd : null;
}
/**
 * Why no channel can be added: every session counts toward the limit, a hidden Round Table partner too (it is a running
 * CLI), so the message says so when one is why the person sees fewer tiles than that.
 */
export function channelsFullNote(sessions: Session[]) {
  if (sessions.length < MAX_CHANNELS) return null;
  return seatedIds(sessions).size
    ? `This computer already runs ${MAX_CHANNELS} agents and terminals, the most Trace runs at once (a Round Table runs several agents in one channel). Close a channel first.`
    : `This computer already has ${MAX_CHANNELS} channels. Close one there first.`;
}

/** How many of the places Trace has are taken, for the status bar: `seated` of them by a Round Table's agents that have no tile of their own. */
export function placesUsed(sessions: Session[]) {
  const seated = sessions.length - channelsOf(sessions).length;
  return { used: sessions.length, seated, full: sessions.length >= MAX_CHANNELS, note: `${sessions.length} of ${MAX_CHANNELS} agents and terminals are open${seated ? `, ${seated} of them inside a Round Table without a tile of ${seated === 1 ? 'its' : 'their'} own` : ''}. A stopped channel counts until you close it.` };
}

/** The channels the person sees, laid out as the host lays out a migrated workspace (one copy of the rule). */
/** A tile and its neighbour in reading order (top to bottom, then left to right) trade places and sizes; the same array when there is none. */
export function moveTileIn(tiles: GridTile[], id: string, step: -1 | 1): GridTile[] {
  const order = [...tiles].sort((a, b) => a.y - b.y || a.x - b.x); const at = order.findIndex((tile) => tile.sessionId === id); const other = order[at + step];
  if (at < 0 || !other) return tiles; const self = order[at];
  const place = (tile: GridTile) => ({ x: tile.x, y: tile.y, w: tile.w, h: tile.h });
  return tiles.map((tile) => tile.sessionId === self.sessionId ? { ...tile, ...place(other) } : tile.sessionId === other.sessionId ? { ...tile, ...place(self) } : tile);
}
/** The place of a channel's tile in reading order and how many tiles there are, for Move earlier and Move later. */
export function tilePlace(tiles: GridTile[], id: string) { const order = [...tiles].sort((a, b) => a.y - b.y || a.x - b.x); return { at: order.findIndex((tile) => tile.sessionId === id), count: order.length }; }
export function arrangeTiles(all: Session[], mode: LayoutMode): GridTile[] {
  return arrangeChannels(channelsOf(all).map((session) => session.id), mode);
}

/** Whether tiles stand exactly as Trace arranges them in this layout: the person has not dragged or resized one since. */
export const standArranged = (tiles: GridTile[], mode: LayoutMode) => { const own = arrangeChannels(tiles.map((tile) => tile.sessionId), mode); return tiles.every((tile, index) => tile.x === own[index].x && tile.y === own[index].y && tile.w === own[index].w && tile.h === own[index].h); };

/**
 * Tiles that match the channels the person sees: one each, none for a hidden Round Table seat or a removed session.
 * The same tiles when they already match; a channel without a tile lays all out again. Extra tiles are dropped in place
 * from a layout the person dragged or resized (it is theirs); tiles that still stood as Trace arranged them are laid
 * out again, so the rest close the gap (in the grid, the third of three takes the spare width).
 */
export function fitTiles(sessions: Session[], tiles: GridTile[], mode: LayoutMode): GridTile[] {
  const shown = new Set(channelsOf(sessions).map((session) => session.id));
  const kept = tiles.filter((tile, index) => shown.has(tile.sessionId) && tiles.findIndex((other) => other.sessionId === tile.sessionId) === index);
  if (kept.length !== shown.size || !kept.length) return arrangeTiles(sessions, mode);
  if (kept.length === tiles.length) return tiles;
  return standArranged(tiles, mode) ? arrangeTiles(sessions, mode) : kept;
}

/** Where this window remembers the arrangement rule its saved workspace was last opened under. */
const RULE_KEY = 'coding-hub-layout-rule'; const LAYOUT_RULE = '2';
/**
 * Whether this is the first workspace opened since the grid's rule changed (after 1.23: a short second row shares the whole
 * width). Only then is a grid that still stands as the older rule arranged it laid out again (widenShortRow): after
 * that, a third tile at half width is the person's own choice. False where the window cannot remember it.
 */
function firstUnderRule() { try { if (localStorage.getItem(RULE_KEY) === LAYOUT_RULE) return false; localStorage.setItem(RULE_KEY, LAYOUT_RULE); return true; } catch { return false; } }

interface WorkspaceState {
  persistenceReady: boolean;
  persistenceStatus: 'loading' | 'saving' | 'saved' | 'error' | 'browser';
  persistenceError: string | null;
  logError: string | null;
  /** The newest automatic layout backup that reads, offered while the saved workspace cannot be read. */
  layoutBackup: LayoutBackup | null;
  storageInfo: StorageInfo | null;
  /**
   * Takes a saved workspace in. One saved by 1.20 can hold hidden Gemini seats, which are dropped (migrateWorkspace)
   * before anything is stored; `removedChannels`: those the host already dropped. Either way `loadNotice` says so.
   */
  hydrate: (workspace: SavedWorkspace | LegacySavedWorkspace | null, info: StorageInfo, removedChannels?: number, rootDirectory?: string) => void;
  /** A line about what loading the workspace changed (Gemini seats removed), until the person dismisses it. */
  loadNotice: string | null;
  rootDirectory: string | null;
  sessions: Session[];
  tiles: GridTile[];
  layoutMode: LayoutMode;
  focusedSessionId: string | null;
  activeView: NavigationView;
  helpTopicId: string;
  /** What Session history shows: its runs, the CLIs' own conversations, or failed runs (Recovery, until 1.31 in the Workflow center). */
  historyMode: 'runs' | 'native' | 'failed';
  recoverySessionId: string | null;
  /** The linked computer whose channels the 'computer' view shows. */
  computerId: string | null;
  /** The channel whose repository Changes should open on next; cleared once Changes reads it. */
  reviewSessionId: string | null;
  /** An absolute file path Files should select next (from the command menu); cleared once Files reads it. */
  openFilePath: string | null;
  /** A verification profile to run once Verification profiles opens (from the command menu, 1.33.1); cleared there. */
  runVerificationId: string | null;
  /** What Search should look for as it opens (the command field's Search files and context); cleared once Search reads it. */
  searchQuery: string | null;
  /** A memory note Shared memory should show next (from the command menu); cleared once Shared memory reads it. */
  openMemoryNote: { project: string; id: string } | null;
  engines: EngineInfo[];
  discovering: boolean;
  discoveryError: string | null;
  setDiscovery: (engines: EngineInfo[], error?: string | null) => void;
  setDiscovering: () => void;
  markStarting: (id: string, cloud?: boolean, docker?: boolean) => void;
  setSessionError: (id: string, message: string, launchFailure?: boolean) => void;
  applyEvent: (event: SessionEvent) => void;
  /** The person answered: input sent at `sentAt` reached the CLI. A request that arrived after it stays. */
  clearAttention: (id: string, sentAt?: string) => void;
  setRootDirectory: (directory: string) => void;
  setView: (view: NavigationView) => void;
  restoreRun: (run: SessionHistoryRun) => boolean;
  addSession: (engine: ChannelEngine, sourceSessionId?: string, agent?: { id: string; name: string }) => void;
  /** A plugin tile: a Terminal channel that runs a plugin's tile program (docs/plugins.md). */
  addPluginTile: (plugin: { id: string; tile: string }, title: string) => void;
  /** A Claude channel shown as a conversation (chat) rather than a terminal. */
  /** `gemini`: a Gemini chat (from 1.39.1 in + Channel too); `custom`: a custom agent's ACP chat (phase 2), naming its agent. */
  addChatSession: (engine: 'claude' | 'codex' | 'gemini' | 'custom', agent?: { id: string; name: string }) => void;
  removeSession: (id: string) => void;
  updateConfig: (id: string, config: AgentConfig) => void;
  resetCodexConfig: (id: string) => void;
  updateBinding: (id: string, binding: WorkspaceBinding) => void;
  setTiles: (tiles: GridTile[]) => void;
  /** Swaps a tile's place with the one before or after it in reading order: dragging, for the keyboard (WCAG 2.1.1). */
  moveTile: (id: string, step: -1 | 1) => void;
  arrange: (mode: LayoutMode) => void;
  toggleFocus: (id: string) => void;
  /** A turn ended in a channel the person is not looking at: it shows Done until they do (`seen`). */
  markDone: (id: string) => void;
  markSeen: (id: string) => void;
}

/** A Claude channel's config with the account and conversation the host started it with (a bot chat's account, docs/bots.md 15.5). */
function imposedConfig(config: Exclude<Session['config'], { engine: 'shell' }>, imposed: NonNullable<RunningSession['imposed']>): Session['config'] {
  const { accountProfileId: _account, resumeId: _resume, ...rest } = config;
  return { ...rest, ...(imposed.accountProfileId ? { accountProfileId: imposed.accountProfileId } : {}), ...(imposed.resumeId ? { resumeId: imposed.resumeId } : {}) };
}
/** A session after one of its events; the same object when the event changes nothing. */
function applied(session: Session, event: Exclude<SessionEvent, { type: 'data' }>): Session {
  if (session.id !== event.sessionId) return session;
  if (event.type === 'started') return session.status === 'starting' ? { ...session, ...(event.imposed && session.config.engine !== 'shell' ? { config: imposedConfig(session.config, event.imposed) } : {}), ...(event.cloud || session.cloud ? { cloud: Boolean(event.cloud) } : {}), ...(event.docker || session.docker ? { docker: Boolean(event.docker) } : {}), status: 'running', runId: event.runId, pid: event.pid, runningCwd: event.cwd, error: null, attention: null, unseen: false, turnOpen: false } : session;
  if (event.runId !== session.runId) return session;
  if (event.type === 'answered') return session.attention && session.attention.at <= event.at ? { ...session, attention: null } : session;
  // The host's own check of a turn under way (PtyManager.midTurn), the one phones are given as `ready`: Working, else Ready.
  if (event.type === 'turn') return Boolean(session.turnOpen) === event.open ? session : { ...session, turnOpen: event.open };
  if (event.type === 'attention') return session.status === 'running' ? { ...session, attention: { message: event.message, at: event.at } } : session;
  if (event.type === 'exit') return { ...session, unseen: false, turnOpen: false, status: 'exited', pid: null, /* An input error from while it ran (a write that failed) does not make a stopped channel a failed one. */ error: event.diagnostic ?? null, exitCode: event.exitCode, endedAt: new Date().toISOString(), attention: null };
  if (event.type === 'error') return session.error === event.message ? session : { ...session, error: event.message };
  // A terminal run writes to another conversation (Claude after /clear or /resume), or Gemini CLI said which one as it ended.
  if (event.type === 'conversation') return ((session.config.engine === 'gemini' && !session.config.chat) || (session.config.engine === 'claude' && !session.config.chat)) && session.config.resumeId !== event.conversationId ? { ...session, config: { ...session.config, resumeId: event.conversationId } } : session;
  return session;
}

const initialSessions = [createSession('claude'), createSession('codex')];

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  persistenceReady: false,
  persistenceStatus: 'loading',
  persistenceError: null,
  logError: null,
  layoutBackup: null,
  storageInfo: null,
  loadNotice: null,
  hydrate: (saved, storageInfo, removedByHost = 0, keptRoot) => {
    const migrated = saved ? migrateWorkspace(saved) : { workspace: null, removedChannels: 0, rootDirectory: keptRoot ?? null }; const first = firstUnderRule();
    const removed = removedByHost + migrated.removedChannels;
    const loadNotice = removed ? `${removed === 1 ? 'A Gemini chat was' : `${removed} Gemini chats were`} removed from this workspace: they were Trace 1.20’s Gemini seat, which Trace no longer runs.` : null;
    // Nothing but Gemini seats was saved (here, or already dropped by the host): the default channels, in the saved folder.
    const workspace = migrated.workspace;
    if (!workspace && migrated.rootDirectory) { set({ rootDirectory: migrated.rootDirectory, loadNotice, storageInfo, persistenceReady: true, persistenceStatus: 'saved', persistenceError: null }); return; }
    // A Gemini channel still named "Gemini CLI" (its default before 1.38.0) takes today's default name.
    const sessions = workspace?.sessions.map((session): Session => ({ ...session, ...(session.config.engine === 'gemini' && session.title === 'Gemini CLI' ? { title: DEFAULT_TITLES.gemini } : {}), status: 'idle' as const, pid: null, runId: null, runningCwd: null, error: null, endedAt: null, exitCode: null, logFile: null }));
    // A workspace from 1.16 gave a Round Table's partner its own tile: laid out again without it.
    const seated = sessions ? seatedIds(sessions) : new Set<string>();
    const tiles = workspace && sessions && workspace.tiles.some((tile) => seated.has(tile.sessionId)) ? arrangeTiles(sessions, workspace.layoutMode) : workspace && first ? widenShortRow(workspace.tiles, workspace.layoutMode) : workspace?.tiles;
    const focused = workspace?.focusedSessionId && seated.has(workspace.focusedSessionId) ? null : workspace?.focusedSessionId ?? null;
    set({ ...(workspace && sessions && tiles ? { ...workspace, sessions, tiles, focusedSessionId: focused } : {}), loadNotice, storageInfo, persistenceReady: true, persistenceStatus: 'saved', persistenceError: null });
  },
  rootDirectory: null,
  sessions: initialSessions,
  tiles: arrangeTiles(initialSessions, 'columns'),
  layoutMode: 'columns',
  focusedSessionId: null,
  activeView: 'workspace',
  helpTopicId: 'overview',
  historyMode: 'runs', recoverySessionId: null, computerId: null, reviewSessionId: null, openFilePath: null, runVerificationId: null, searchQuery: null, openMemoryNote: null,
  engines: [],
  discovering: false,
  discoveryError: null,
  setDiscovering: () => set({ discovering: true, discoveryError: null }),
  setDiscovery: (engines, discoveryError = null) => set({ engines, discovering: false, discoveryError }),
  markStarting: (id, cloud = false, docker = false) => set((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, ...(cloud || session.cloud ? { cloud } : {}), ...(docker || session.docker ? { docker } : {}), status: 'starting', runId: null, pid: null, runningCwd: null, error: null, exitCode: null, endedAt: null } : session) })),
  setSessionError: (id, error, launchFailure = false) => set((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, error, ...(launchFailure ? { status: 'error' as const, pid: null } : {}) } : session) })),
  clearAttention: (id, sentAt) => set((state) => {
    const answered = (session: Session) => session.id === id && session.attention && (!sentAt || session.attention.at <= sentAt);
    return state.sessions.some(answered) ? { sessions: state.sessions.map((session) => answered(session) ? { ...session, attention: null } : session) } : state;
  }),
  // The same state when nothing changed (an `answered` after each Claude tool call, say), so nothing redraws for it.
  applyEvent: (event) => set((state) => { if (event.type === 'data') return state; let changed = false; const sessions = state.sessions.map((session) => { const next = applied(session, event); if (next !== session) changed = true; return next; }); return changed ? { sessions } : state; }),
  // Another project: the channels of the one open stay with it (pinned to its folder), so the grid, which shows the active
  // project's channels, keeps them under their project (several projects, step 6). With none open before, they follow.
  // The tiles are laid out again, so the grid fits however many channels the project shows (saved places left gaps), and a
  // channel maximised in the last project is not kept so (it is not drawn here, but notices and jumps went by it).
  setRootDirectory: (rootDirectory) => set((state) => { const before = state.rootDirectory; const pin = before && before !== rootDirectory;
    const sessions = state.sessions.map((session) => session.binding.mode !== 'workspace' ? session : pin ? { ...session, binding: { mode: 'independent' as const, cwd: before } } : session.status !== 'running' && session.status !== 'starting' ? { ...session, error: null, runningCwd: null, status: session.status === 'error' ? 'idle' as const : session.status } : session);
    return { rootDirectory, sessions, ...(before !== rootDirectory ? { tiles: arrangeTiles(sessions, state.layoutMode), focusedSessionId: null } : {}) }; }),
  setView: (activeView) => { if (activeView === 'bots' && focusBots()) return; if (viewGuard?.(activeView)) return; set({ activeView }); },
  restoreRun: (run) => {
    const state = get();
    // Only a channel the person sees, and never one that leads a Round Table (its seats and saved findings would go with it).
    const slot = state.sessions.length >= MAX_CHANNELS ? channelsOf(state.sessions).find((session) => session.status !== 'running' && session.status !== 'starting' && !session.roundTable) : null;
    if (state.sessions.length >= MAX_CHANNELS && !slot) return false;
    const session = createSession(run.engine, { mode: 'independent', cwd: run.cwd }); session.config = structuredClone(run.config);
    const sessions = slot ? state.sessions.map((item) => item.id === slot.id ? session : item) : [...state.sessions, session];
    set({ sessions, tiles: arrangeTiles(sessions, 'grid'), layoutMode: 'grid', focusedSessionId: null, activeView: 'workspace' });
    return true;
  },
  // Only the session just added becomes a chat: with all places taken, none is added, and the last one is left as it was.
  addChatSession: (engine, agent) => { const before = new Set(get().sessions.map((session) => session.id)); get().addSession(engine, undefined, agent); set((state) => { const added = state.sessions.find((session) => !before.has(session.id)); return added && added.config.engine === engine ? { sessions: state.sessions.map((session) => session.id === added.id && isAgentConfig(session.config) ? { ...session, config: { ...session.config, chat: true } } : session) } : state; }); },
  addSession: (engine, sourceSessionId, agent) => set((state) => {
    if (state.sessions.length >= MAX_CHANNELS) return state;
    const source = state.sessions.find((session) => session.id === sourceSessionId);
    // A custom channel names its agent: from + Channel, or the channel it duplicates.
    if (engine === 'custom' && !agent && source?.config.engine !== 'custom') return state;
    const session = createSession(engine, source ? { ...source.binding } : undefined, agent);
    if (source?.config.engine === engine) { session.config = structuredClone(source.config); if (isAgentConfig(session.config)) delete session.config.resumeId; }
    const sessions = [...state.sessions, session];
    return { sessions, tiles: arrangeTiles(sessions, 'grid'), layoutMode: 'grid', focusedSessionId: null };
  }),
  addPluginTile: (plugin, title) => set((state) => {
    if (state.sessions.length >= MAX_CHANNELS) return state;
    const session = createSession('shell'); session.config = { engine: 'shell', plugin }; session.title = title.slice(0, 80);
    const sessions = [...state.sessions, session];
    return { sessions, tiles: arrangeTiles(sessions, 'grid'), layoutMode: 'grid', focusedSessionId: null };
  }),
  removeSession: (id) => set((state) => {
    const live = (session: Session) => session.status === 'running' || session.status === 'starting';
    if (channelsOf(state.sessions).length <= 1 && !leadOf(state.sessions, id) || state.sessions.some((session) => session.id === id && live(session))) return state;
    // A lead takes its hidden partner along once that has stopped; a partner still running is kept, and shows as its own tile.
    const seats = hiddenSeats(state.sessions, id); const gone = new Set([id, ...seats.flatMap((seat) => !live(seat) ? [seat.id] : [])]);
    const sessions = state.sessions.filter((session) => !gone.has(session.id)).map((session) => {
      if (!session.roundTable) return session;
      // Findings not yet saved to shared memory stay on the record (Needs you saves them), as a closed table's do.
      if (hiddenSeatIds(session.roundTable, session.id).some((seat) => gone.has(seat))) return session.roundTable.findings?.length ? session : { ...session, roundTable: undefined };
      return session;
    });
    return {
      sessions,
      tiles: arrangeTiles(sessions, state.layoutMode),
      focusedSessionId: state.focusedSessionId && gone.has(state.focusedSessionId) ? null : state.focusedSessionId,
    };
  }),
  updateConfig: (id, config) => set((state) => ({
    sessions: state.sessions.map((session) => session.id === id && session.config.engine === config.engine && session.status !== 'running' && session.status !== 'starting'
      ? { ...session, config } : session),
  })),
  resetCodexConfig: (id) => set((state) => ({ sessions: state.sessions.map((session) => session.id === id && session.config.engine === 'codex' && session.status !== 'running' && session.status !== 'starting' ? { ...session, config: { engine: 'codex' as const, model: '', reasoningEffort: null } } : session) })),
  updateBinding: (id, binding) => set((state) => ({
    sessions: state.sessions.map((session) => session.id === id && session.status !== 'running' && session.status !== 'starting' ? { ...session, binding, error: null, runningCwd: null, status: session.status === 'error' ? 'idle' as const : session.status } : session),
  })),
  setTiles: (tiles) => set({ tiles }),
  moveTile: (id, step) => set((state) => { const tiles = moveTileIn(state.tiles, id, step); return tiles === state.tiles ? {} : { tiles }; }),
  arrange: (layoutMode) => set((state) => ({ layoutMode, tiles: arrangeTiles(state.sessions, layoutMode) })),
  toggleFocus: (id) => set((state) => ({ focusedSessionId: state.focusedSessionId === id ? null : id })),
  markDone: (id) => set((state) => state.sessions.some((session) => session.id === id && session.status === 'running' && !session.unseen) ? { sessions: state.sessions.map((session) => session.id === id ? { ...session, unseen: true } : session) } : state),
  markSeen: (id) => set((state) => state.sessions.some((session) => session.id === id && session.unseen) ? { sessions: state.sessions.map((session) => session.id === id ? { ...session, unseen: false } : session) } : state),
}));

export function savedWorkspace(state = useWorkspaceStore.getState()): SavedWorkspace {
  return {
    version: 1, rootDirectory: state.rootDirectory,
    // A table whose hidden seats are all gone is not saved, unless it still holds findings that could not be saved to memory.
    sessions: state.sessions.map(({ id, title, config, binding, createdAt, budget, preparedRequest, roundTable, startup }) => ({ id, title, config, binding, createdAt, ...(budget ? { budget } : {}), ...(preparedRequest ? { preparedRequest } : {}), ...(startup ? { startup } : {}), ...(roundTable && (hiddenSeatIds(roundTable, id).some((seat) => state.sessions.some((item) => item.id === seat)) || roundTable.findings?.length) ? { roundTable } : {}) })),
    // Saved tiles always match the channels, whichever path added or removed a hidden seat.
    tiles: fitTiles(state.sessions, state.tiles, state.layoutMode), layoutMode: state.layoutMode,
    focusedSessionId: state.focusedSessionId && channelsOf(state.sessions).some((session) => session.id === state.focusedSessionId) ? state.focusedSessionId : null,
  };
}
