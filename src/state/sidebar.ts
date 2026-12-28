import { create } from 'zustand';
import type { ManagedWorktree } from '../../shared/project-tools';
import type { Session } from '../../shared/types';
import { fileName, splitFiles } from '../../shared/attached-files';
import { isDefaultTitle, saysNothing } from '../../shared/channel-name';
import { STATE_WORDS, type ChannelState } from '../../shared/channel-state';
import { channelDirectory, renameChannel } from './channel-names';
import type { NeedsYouItem } from './needs-you';
import type { ProjectCard } from './project-list';
import { cloudHome, useCloudStore } from './cloud-store';
import { clean, useWorktrees, within } from './projects';
import { channelsOf, leadOf, useWorkspaceStore } from './workspace-store';

/**
 * The sidebar (docs/plans/project-sidebar.md): what it remembers of itself, on this computer only. None of it is in the
 * saved workspace: an older Trace refuses a field it does not know, and a finished channel is an ordinary stopped one there.
 */
interface Remembered {
  /** The sidebar is drawn; hidden, the status bar takes its foot's place. */ shown: boolean;
  /** Projects folded to their name, and those whose finished channels are listed, by the project's key; and other computers whose channels are listed (`computerKey`). */ folded: string[]; tucked: string[];
  /** The projects in the order they first came, or were put in: one never moves by itself while the person looks for it. */ order: string[];
  /** Channels the person marked finished, the oldest first (makeRoom closes them in this order). */ finished: string[];
  /** Every open channel at once, rather than one. */ grid: boolean;
  /** What each channel was last known to be about: its first message, or its terminal's topic. */ about: Record<string, string>;
  /** The names Trace gave channels by what they are about, so the next one may take its place and a name the person typed never is. */ named: Record<string, string>;
  /** Channels whose name the person typed. */ typed: string[];
}
/** What a new channel is: a chat that begins with what you write, a terminal, or agents at a Round Table. */
export type ChannelKind = 'chat' | 'terminal' | 'table';
interface SidebarState extends Remembered {
  /** The project a new channel starts in, chosen on the start screen or by a project's +. Null: the one in use. */ project: string | null;
  /** The other computer a new channel starts on, chosen on the start screen. Null: this one. */ elsewhere: string | null;
  /** What the start screen starts: a chat each time it is opened. */ kind: ChannelKind;
  /** In a narrow window the sidebar lies over the page while it is open. */ drawer: boolean;
  /** The window is too narrow for the sidebar to stand beside the page (App measures it). */ narrow: boolean;
  /** What the page shows is worth the whole window (another computer's screen): the sidebar lies over it too, as in a narrow one. */ whole: boolean;
  /** The changes beside a large channel. */ changes: boolean;
  /** The cloud session the page shows (cloud-store.ts), while no channel is. */ cloud: string | null;
}
/** In a window this wide or less, in the page's own pixels, the sidebar is a drawer. */
export const NARROW = 860;
const KEY = 'trace-sidebar';
const FRESH: Remembered = { shown: true, folded: [], tucked: [], order: [], finished: [], grid: false, about: {}, named: {}, typed: [] };
const texts = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const named = (value: unknown): Record<string, string> => value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
/** What was remembered, each part checked by itself, so one that does not read loses only itself. */
export function readSidebar(saved: string | null): Remembered {
  let value: Record<string, unknown>; try { value = JSON.parse(saved ?? '{}') as Record<string, unknown>; } catch { return FRESH; }
  if (!value || typeof value !== 'object') return FRESH;
  return { shown: value.shown !== false, folded: texts(value.folded), tucked: texts(value.tucked), order: texts(value.order), finished: texts(value.finished), grid: value.grid === true, about: named(value.about), named: named(value.named), typed: texts(value.typed) };
}
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const useSidebar = create<SidebarState>(() => ({ ...readSidebar(stored()), project: null, elsewhere: null, kind: 'chat', drawer: false, narrow: false, whole: false, changes: false, cloud: null }));
useSidebar.subscribe((state) => {
  const { shown, folded, tucked, order, finished, grid, about, named, typed } = state; const next = JSON.stringify({ shown, folded, tucked, order, finished, grid, about, named, typed });
  try { if (localStorage.getItem(KEY) !== next) localStorage.setItem(KEY, next); } catch { /* It lasts for this window. */ }
});

/** What the workspace shows: one channel large, a cloud session, every open channel, or the start of a new one. */
export type Stage = { kind: 'channel'; id: string } | { kind: 'cloud'; id: string } | { kind: 'grid' } | { kind: 'new' };
export function stageOf(focused: string | null, channels: readonly Session[], grid: boolean, cloud: string | null = null): Stage {
  return focused && channels.some((session) => session.id === focused) ? { kind: 'channel', id: focused } : cloud ? { kind: 'cloud', id: cloud } : grid ? { kind: 'grid' } : { kind: 'new' };
}
export const stageNow = (): Stage => { const state = useWorkspaceStore.getState(); return stageOf(state.focusedSessionId, channelsOf(state.sessions), useSidebar.getState().grid, useSidebar.getState().cloud); };
/** The channels the grid shows: those not marked finished. */
export const openChannels = (channels: Session[], finished: readonly string[]) => finished.length ? channels.filter((session) => !finished.includes(session.id)) : channels;

const toWorkspace = () => { useSidebar.setState({ drawer: false }); useWorkspaceStore.getState().setView('workspace'); };
/** One channel, large. A Round Table's hidden seat is its lead's. */
export function openChannel(id: string) {
  const sessions = useWorkspaceStore.getState().sessions; const own = leadOf(sessions, id)?.id ?? id;
  if (!sessions.some((session) => session.id === own)) return;
  // In a narrow window the changes stand in the channel's place: asking for a channel shows the channel.
  if (useSidebar.getState().narrow) useSidebar.setState({ changes: false });
  useWorkspaceStore.setState({ focusedSessionId: own }); toWorkspace();
}
/** One cloud session, large. */
export function openCloud(id: string) { useSidebar.setState({ cloud: id }); useWorkspaceStore.setState({ focusedSessionId: null }); toWorkspace(); }
// A channel shown takes the page from it, however it came to be shown.
useWorkspaceStore.subscribe((state, previous) => { if (state.focusedSessionId && state.focusedSessionId !== previous.focusedSessionId && useSidebar.getState().cloud) useSidebar.setState({ cloud: null }); });
/** Every open channel at once. */
export function showGrid() { useSidebar.setState({ grid: true, cloud: null }); useWorkspaceStore.setState({ focusedSessionId: null }); toWorkspace(); }
/** The channel on screen, or the one the person comes back to from a page like Usage. None on a linked computer's page: what is shown there is that computer's. */
export const channelInView = (): Session | null => { const { sessions, focusedSessionId, activeView } = useWorkspaceStore.getState(); return activeView === 'computer' ? null : channelsOf(sessions).find((session) => session.id === focusedSessionId) ?? null; };
/** The project of the cloud session in view, its copies' own folder where it has them. */
function cloudProject(): string | null { const stage = stageNow(); const folder = stage.kind === 'cloud' && useWorkspaceStore.getState().activeView !== 'computer' ? useCloudStore.getState().sessions.find((session) => session.id === stage.id)?.directory : null; return folder ? cloudHome(folder, useWorktrees.getState().list) : null; }
/** The start of a new channel, in `project` when one is named, else in the project of the channel in view: a project is this computer's. */
export function showNew(project?: string | null) {
  const { rootDirectory } = useWorkspaceStore.getState(); const session = project ? null : channelInView(); const at = project || cloudProject() || (session && startProject(null, session, rootDirectory, useWorktrees.getState().list));
  // The open project goes unnamed: opening another one then moves the start screen with it.
  useSidebar.setState({ grid: false, cloud: null, kind: 'chat', ...(at ? { project: !project && isRoot(at, rootDirectory) ? null : at, elsewhere: null } : {}) }); useWorkspaceStore.setState({ focusedSessionId: null }); toWorkspace();
}
/** Runs what adds a channel and shows the new one: large, or in the grid when that is what the person looks at. Its id, or null when none was added. */
export function showAdded(add: () => void): string | null {
  const before = new Set(useWorkspaceStore.getState().sessions.map((session) => session.id)); const grid = stageNow().kind === 'grid';
  add(); const added = channelsOf(useWorkspaceStore.getState().sessions).find((session) => !before.has(session.id)); if (!added) return null;
  if (grid) toWorkspace(); else openChannel(added.id);
  return added.id;
}
/** Whether a folder is the open project's own, so a channel there can follow it. */
export const isRoot = (directory: string, rootDirectory: string | null) => Boolean(rootDirectory) && clean(directory) === clean(rootDirectory!);
/** Adds a channel that works in `directory` and shows it. The open project's own channels follow it, as they always did; another project's keep their folder. Its id, or null when no place is free. */
export function addIn(directory: string | null | undefined, add: () => void): string | null {
  return showAdded(() => {
    const before = new Set(useWorkspaceStore.getState().sessions.map((session) => session.id)); add();
    const added = useWorkspaceStore.getState().sessions.find((session) => !before.has(session.id));
    if (added && directory && !isRoot(directory, useWorkspaceStore.getState().rootDirectory)) useWorkspaceStore.getState().updateBinding(added.id, { mode: 'independent', cwd: directory });
  });
}
const toggled = (list: string[], key: string) => list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
export const toggleFolded = (key: string) => useSidebar.setState((state) => ({ folded: toggled(state.folded, key) }));
export const toggleTucked = (key: string) => useSidebar.setState((state) => ({ tucked: toggled(state.tucked, key) }));
/** An other computer's key in `tucked`: its channels are listed under its row, and with `finished` its finished ones too. */
export const computerKey = (id: string, finished = false) => `computer:${id}${finished ? ':finished' : ''}`;
/** Whether the sidebar, when asked for, lies over the page rather than beside it. */
export const sidebarOver = (state: Pick<SidebarState, 'narrow' | 'whole'>) => state.narrow || state.whole;
/** Whether the sidebar is drawn now. */
export const sidebarDrawn = (state: Pick<SidebarState, 'narrow' | 'whole' | 'drawer' | 'shown'>) => sidebarOver(state) ? state.drawer : state.shown;
export const toggleSidebar = () => useSidebar.setState((state) => sidebarOver(state) ? { drawer: !state.drawer } : { shown: !state.shown });

/** A finished channel that starts again is open again, and one that is closed is forgotten. Never before the saved workspace is in: its channels are not known yet. */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.sessions === previous.sessions || !state.persistenceReady) return;
  const sidebar = useSidebar.getState(); const byId = new Map(state.sessions.map((session) => [session.id, session]));
  const finished = sidebar.finished.filter((id) => { const session = byId.get(id); return session && session.status !== 'running' && session.status !== 'starting'; });
  const gone = [...Object.keys(sidebar.about), ...Object.keys(sidebar.named), ...sidebar.typed].filter((id) => !byId.has(id)); const kept = (names: Record<string, string>) => Object.fromEntries(Object.entries(names).filter(([id]) => byId.has(id)));
  if (finished.length === sidebar.finished.length && !gone.length) return;
  useSidebar.setState({ finished, ...(gone.length ? { about: kept(sidebar.about), named: kept(sidebar.named), typed: sidebar.typed.filter((id) => byId.has(id)) } : {}) });
});

/** A message's first line as a title: 52 characters at most. The line Trace puts above one from an assistant, a channel or a plugin is not it. */
export function titleOf(text: string) { const { body, files } = splitFiles(text.trim().replace(/^\[Message from [^\n]*\]\n+/, '')); const line = (body.trim() || files.map(fileName).join(', ')).split('\n')[0].trim(); return line.length > 52 ? `${line.slice(0, 50).trimEnd()}…` : line; }
/** The first of a chat's messages that says what it is about: "Proceed" does not. */
export const firstSaid = (messages: readonly string[]) => messages.find((text) => text.trim() && !saysNothing(text)) ?? '';
/** Remembers what a channel is about; the store is left alone when it already says so. */
export function rememberAbout(id: string, text: string) { const line = titleOf(text); if (line && useSidebar.getState().about[id] !== line) useSidebar.setState((state) => ({ about: { ...state.about, [id]: line } })); }
/** Gives a channel the name the person typed, which no topic takes the place of. */
export function nameChannel(id: string, title: string) { renameChannel(id, title); useSidebar.setState((state) => state.typed.includes(id) ? {} : { typed: [...state.typed, id] }); }
/** A channel's line in the sidebar: the name the person or its first message gave it, else what it is about, else its agent. */
export const rowTitle = (session: Pick<Session, 'title' | 'config'>, about: string | undefined, agent: string) => !isDefaultTitle(session.config.engine, session.title) && session.title !== agent ? session.title : about || agent;
/**
 * What a channel's line says of its state, beside its name. Null when that says nothing: it has read the reply and waits for
 * the next message, which is when the time is worth more.
 */
export const quietWord = (state: ChannelState, marked: boolean, ran: boolean): string | null => state === 'ready' && !marked ? null : rowWord(state, marked, ran);
/** A channel's state in the sidebar. "Finished" is the person's own mark there, so one that only stopped says so. */
export const rowWord = (state: ChannelState, marked: boolean, ran: boolean) => marked ? STATE_WORDS.finished : state === 'finished' || (state === 'idle' && ran) ? 'Stopped' : state === 'idle' ? 'Not started' : STATE_WORDS[state];

/** One line under Needs you: a channel of this computer's, or what else waits (a task, a bot, another computer's channel). */
export type NeedRow = { kind: 'channel'; id: string; item: NeedsYouItem } | { kind: 'other'; item: NeedsYouItem };
/**
 * What waits for the person, a channel once: a reply not seen yet and a channel near its limit stay in their project, and
 * one marked finished has been dealt with.
 */
export function needRows(items: readonly NeedsYouItem[], sessions: Session[], finished: readonly string[]): NeedRow[] {
  const seen = new Set<string>(); const rows: NeedRow[] = [];
  for (const item of items) {
    if (item.kind === 'done' || item.kind === 'limit') continue;
    const own = !item.computerId && !item.botId && item.sessionId ? leadOf(sessions, item.sessionId)?.id ?? item.sessionId : null;
    // A task whose channel is gone, or that only the Tasks board can move on, is its own line.
    if (!own || item.kind.startsWith('task-') || !sessions.some((session) => session.id === own)) { rows.push({ kind: 'other', item }); continue; }
    if (finished.includes(own) || seen.has(own)) continue;
    seen.add(own); rows.push({ kind: 'channel', id: own, item });
  }
  return rows;
}

export interface SidebarGroup { key: string; name: string; directory: string | null; /** All of its channels. */ channels: readonly Session[]; live: Session[]; finished: Session[]; /** Its channels under Needs you. */ waiting: number }
/** The key of the channels that have no folder yet. */
export const NO_PROJECT = '';
/**
 * The projects the sidebar lists: the open one, and each with a channel or a bot team (`botted`: their cards' keys), in the person's order (`order`). A channel that needs
 * the person is under Needs you instead of its project, which says so.
 */
export function sidebarGroups(cards: readonly ProjectCard[], channels: readonly Session[], finished: readonly string[], needing: ReadonlySet<string>, order: readonly string[], botted: ReadonlySet<string> = new Set()): SidebarGroup[] {
  const group = (key: string, name: string, directory: string | null, own: readonly Session[]): SidebarGroup => ({ key, name, directory, channels: own, live: own.filter((session) => !finished.includes(session.id) && !needing.has(session.id)), finished: own.filter((session) => finished.includes(session.id)), waiting: own.filter((session) => needing.has(session.id)).length });
  const placed = new Set(cards.flatMap((card) => card.channels.map((session) => session.id))); const loose = channels.filter((session) => !placed.has(session.id));
  const place = (key: string) => { const at = order.indexOf(key); return at < 0 ? order.length : at; };
  return [...cards.filter((card) => card.directory && (card.open || card.channels.length || botted.has(card.key))).map((card) => group(card.key, card.name, card.directory, card.channels)).sort((a, b) => place(a.key) - place(b.key)), ...(loose.length ? [group(NO_PROJECT, 'No project', null, loose)] : [])];
}
/** The order with the projects that are new to it at its end; the same array when there are none. */
export const withOrder = (order: string[], keys: readonly string[]) => { const added = keys.filter((key) => key && !order.includes(key)); return added.length ? [...order, ...added] : order; };

/**
 * The order with `key` just before the project `before`, or after the last one listed (null); the same array when it is
 * there already. `shown`: the projects listed now, as listed: one that is not keeps its place among them.
 */
export function movedProject(order: string[], shown: readonly string[], key: string, before: string | null): string[] {
  const at = shown.indexOf(key); if (at < 0 || before === key || (shown[at + 1] ?? null) === before) return order;
  const kept = withOrder(order, shown).filter((item) => item !== key); const last = shown.filter((item) => item !== key).at(-1);
  const to = before === null ? kept.indexOf(last ?? '') + 1 : kept.indexOf(before); if (to < 0) return order;
  return [...kept.slice(0, to), key, ...kept.slice(to)];
}

/** The project a new channel is offered for: the one chosen, else the open channel's, else the open project. */
export function startProject(chosen: string | null, session: Session | null, rootDirectory: string | null, worktrees: readonly ManagedWorktree[]): string | null {
  if (chosen) return chosen;
  const folder = session ? channelDirectory(session, rootDirectory) : null;
  return folder ? worktrees.find((tree) => within(folder, tree.directory))?.repository ?? folder : rootDirectory;
}
