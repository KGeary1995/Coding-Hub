import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { BellRing, Bot, ChevronRight, CircleHelp, Coins, Ellipsis, FolderPlus, LayoutGrid, Monitor, PanelLeft, Plus, Settings2, TriangleAlert } from 'lucide-react';
import { botTeams, teamDoing, teamKey, type BotTeam } from '../../../shared/bot-teams';
import { isDefaultTitle } from '../../../shared/channel-name';
import { remoteChannelState, STATE_WORDS } from '../../../shared/channel-state';
import type { CloudSession } from '../../../shared/cloud-sessions';
import type { LinkedComputer, RemoteChannel } from '../../../shared/remote';
import type { Session } from '../../../shared/types';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { channelsOf, placesUsed, useWorkspaceStore } from '../../state/workspace-store';
import { refreshClaudeProfiles } from '../../state/account-store';
import { useCloudSessions } from '../../runtime/cloud-sessions';
import { cloudHome, useCloudStore } from '../../state/cloud-store';
import { useBotChats } from '../../state/bot-chats';
import { useBotRooms } from '../../state/bot-rooms';
import { selectTeam, shownBots, useBotStore } from '../../state/bot-store';
import { dollars, useHubStore } from '../../state/hub-store';
import { showLinkedChannel, useLinkedStore, waitingOn } from '../../state/linked-store';
import { botsWaiting, waited } from '../../state/needs-you';
import { buildProjects } from '../../state/project-list';
import { clean, folderName, refreshWorktrees, useWorktrees } from '../../state/projects';
import { isSettingsView } from '../../state/settings-section';
import { computerKey, movedProject, needRows, showGrid, showNew, sidebarGroups, stageOf, toggleFolded, toggleSidebar, toggleTucked, useSidebar, withOrder, type NeedRow, type SidebarGroup } from '../../state/sidebar';
import { shownViews, useAdvanced } from '../../state/simple-mode';
import { useHealthLevel, useHealthWatch } from '../../state/system-health';
import { useStartScreen } from '../../state/start-screen';
import { closable, useRoom } from '../../runtime/finish-channel';
import { focusSoon } from '../focus-return';
import { CommandTrigger } from '../CommandMenu';
import { keyCap, MAC } from '../platform';
import { ChannelRow, ENGINE_NAME } from './ChannelRow';
import { CloudRow } from './CloudRow';
import { compact } from './compact';
import { MenuButton, type MenuItem } from './MenuButton';
import { goToNeed, useNeeds } from './NeedsYou';
import { AssistantsCell, PlanLimitCells, SaveState, useToday } from './StatusBar';
import { TraceMark } from './TraceMark';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { linkedItems, projectItems, renameLinked, type ProjectMoves } from './row-items';
import { RowRename, useRowMenu } from './RowMenu';
import { MORE_VIEWS, openProjectFolder, PAGES } from './views';

/** Ctrl+N is a terminal's own (the next command, the next line), so there it stays the terminal's; Cmd+N on a Mac never is one. */
export const newChannelKey = (event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, inTerminal: boolean, mac = MAC) => event.key.toLowerCase() === 'n' && !event.altKey && !event.shiftKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey && !inTerminal);
/** The New channel key, kept by the window (App): it works while the sidebar is hidden too. */
export function useNewChannelKey() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { const target = event.target instanceof Element ? event.target : null; if (event.defaultPrevented || !newChannelKey(event, Boolean(target?.closest('.xterm, .linked-screen'))) || document.querySelector('dialog[open], [aria-modal="true"]')) return; event.preventDefault(); showNew(); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function NeedsGroup({ rows, sessions, names }: { rows: NeedRow[]; sessions: Session[]; names: ReadonlyMap<string, string> }) {
  if (!rows.length) return null;
  return <section className="tr-side-needing" aria-labelledby="tr-side-needs"><h2 className="tr-side-needs" id="tr-side-needs">Needs you</h2>
    {rows.map((row) => { const session = row.kind === 'channel' ? sessions.find((item) => item.id === row.id) : undefined;
      return session ? <ChannelRow key={row.item.key} session={session} project={names.get(session.id) ?? 'No project'} detail={row.item.detail} since={row.item.since} />
        : <button type="button" key={row.item.key} className="tr-side-row unread" title={row.item.detail} onClick={() => { useSidebar.setState({ drawer: false }); goToNeed(row.item); }}><BellRing className="tr-state waiting" size={16} aria-hidden="true" /><span className="tr-side-title">{row.item.title}</span><span className="tr-side-meta"><span className="tr-side-who">{row.item.detail}</span>{row.item.since && <span className="tr-side-when">{waited(row.item.since).replace('just now', 'now')}</span>}</span></button>; })}
  </section>;
}

/** A project's bot team: one line, who is working or how many there are; it opens the Bots page at that team. */
function BotsRow({ team, project }: { team: BotTeam; project: string }) {
  const pausedAll = useBotStore((state) => state.data.pausedAll); const busy = useBotChats(useShallow((state) => Object.values(state.chats).filter((chat) => chat.busy).map((chat) => chat.botId)));
  const replies = useBotChats((state) => team.bots.some((bot) => state.unread[bot.id])); const room = useBotRooms((state) => Boolean(state.unread[team.key])); const unread = replies || room;
  const current = useWorkspaceStore((state) => state.activeView === 'bots'); const shown = useBotStore((state) => current && shownBots(botTeams(state.data.bots, state.data.teams), state).team?.key === team.key);
  return <button type="button" className={`tr-side-row one ${unread ? 'unread' : ''}`} data-bots={team.key} aria-current={shown ? 'page' : undefined} title={`${project}’s bots: ${team.bots.map((bot) => bot.name).join(', ')}`} onClick={() => { useSidebar.setState({ drawer: false }); selectTeam(team.key); useWorkspaceStore.getState().setView('bots'); }}>
    <Bot size={16} aria-hidden="true" /><span className="tr-side-title">Bots</span><span className="tr-side-end">{unread ? <><span className="tr-side-word done">{STATE_WORDS.done}</span><span className="tr-sr-only">{teamDoing(team, pausedAll, busy)}</span></> : <span className="tr-side-who">{teamDoing(team, pausedAll, busy)}</span>}</span></button>;
}

/** What a dragged project is, for the browser: no text, so a message box or terminal it is let go over takes nothing. */
const DRAGGED = 'application/x-trace-project';
/**
 * `next`: the project that opens in this one's place when it is removed while it is the open one. `move` puts it before
 * another project, or last (null); `ends`: the projects it stands between. `drag`: it is being dragged, or where the one dragged would go.
 */
function ProjectGroup({ group, team, cloud, next, move, ends, drag, onDrag }: { group: SidebarGroup; team?: BotTeam; cloud: readonly CloudSession[]; next: string | null; move: (before: string | null) => void; ends: { up?: string; down?: string | null }; drag: '' | 'dragged' | 'drop-before' | 'drop-after'; onDrag: () => void }) {
  const { key, name, directory, live, finished, waiting } = group; const open = useSidebar((state) => !state.folded.includes(key)); const listed = useSidebar((state) => state.tucked.includes(key));
  // The line keeps the focus: the page loses it when a line changes places.
  const moved = (before: string | null) => () => { move(before); focusSoon(() => menu.row.ref.current); };
  const moves: ProjectMoves = { ...(ends.up !== undefined ? { up: moved(ends.up) } : {}), ...(ends.down !== undefined ? { down: moved(ends.down) } : {}) };
  const menu = useRowMenu(name, (ask) => directory ? projectItems({ ...group, directory }, Boolean(team), cloud.length > 0, next, moves, ask) : [], true);
  // With nothing in it there is nothing to fold: its name starts its first channel, as its + does.
  const empty = Boolean(directory) && !live.length && !waiting && !finished.length && !team && !cloud.length; const count = live.length + waiting + cloud.length;
  return <section className={`tr-side-group ${empty ? 'empty' : ''} ${drag}`} data-project={name} data-group={directory ? key : undefined}>
    <div className="tr-side-head" {...(directory ? { ...menu.line, draggable: true, onDragStart: (event: DragEvent) => { event.dataTransfer.setData(DRAGGED, key); event.dataTransfer.effectAllowed = 'move'; onDrag(); } } : {})}><h3><button type="button" {...(directory ? menu.row : {})} className="tr-side-name" aria-expanded={empty ? undefined : open} title={empty ? `${directory}\nNo open channels. Click to start one.` : directory ?? 'Channels with no folder chosen'} onClick={() => { if (empty) showNew(directory); else toggleFolded(key); }}>{!empty && <ChevronRight size={14} aria-hidden="true" />}<span>{name}</span>{empty && <span className="tr-sr-only">, no open channels</span>}</button></h3>
      {!open && count > 0 && <span className="tr-side-count" aria-label={`${count} open`}>{count}</span>}
      {directory && <>{menu.dots}<button type="button" className="icon-button" aria-label={`New channel in ${name}`} title={`New channel in ${name}`} onClick={() => showNew(directory)}><Plus size={16} aria-hidden="true" /></button></>}</div>{menu.popup}
    {open && !empty && <>{live.map((session) => <ChannelRow key={session.id} session={session} />)}
      {cloud.map((session) => <CloudRow key={session.id} session={session} />)}
      {team && <BotsRow team={team} project={name} />}
      {!live.length && (waiting > 0 || (!team && !cloud.length)) && <p className="tr-side-none">{waiting ? 'Waiting for you, above' : 'No open channels'}</p>}
      {finished.length > 0 && <button type="button" className="tr-side-tucked" aria-expanded={listed} onClick={() => toggleTucked(key)}>{listed ? 'Hide finished' : `${finished.length} finished`}</button>}
      {listed && finished.map((session) => <ChannelRow key={session.id} session={session} />)}</>}
  </section>;
}

/** Another computer's channel, in the words its own page has for it; it opens that page at the channel. */
function LinkedRow({ computer, channel }: { computer: LinkedComputer; channel: RemoteChannel }) {
  const state = remoteChannelState(channel); const agent = channel.table ? 'Round Table' : channel.agent?.name ?? ENGINE_NAME[channel.engine]; const Icon = ENGINE_ICONS[channel.engine];
  const title = isDefaultTitle(channel.engine, channel.title) ? channel.topic || agent : channel.title; const folder = channel.directory ? folderName(channel.directory) : channel.folder;
  const mark = <Icon className={`tr-state ${channel.engine}`} style={channel.agent ? { color: channel.agent.color } : undefined} size={16} aria-hidden="true" />;
  const [naming, setNaming] = useState(false); const menu = useRowMenu(`${title} on ${computer.name}`, (ask) => linkedItems(computer, channel, { title, agent, rename: () => setNaming(true) }, ask));
  if (naming) return <RowRename icon={mark} name={title} onDone={(next, byKey) => { if (next) renameLinked(computer.id, channel.sessionId, next); setNaming(false); if (byKey) focusSoon(() => menu.row.ref.current); }} />;
  return <><div className="tr-side-line" {...menu.line}><button type="button" {...menu.row} className={`tr-side-row one ${state === 'done' || state === 'failed' ? 'unread' : ''}`} data-there={channel.sessionId} title={[`${computer.name} CH${channel.channel} · ${title}`, [agent === title ? '' : agent, folder, STATE_WORDS[state]].filter(Boolean).join(' · ')].join('\n')} onClick={() => { useSidebar.setState({ drawer: false }); showLinkedChannel(computer.id, channel.sessionId); }}>
    {mark}<span className="tr-side-title">{title}</span>
    <span className="tr-side-end">{state === 'ready' ? <span className="tr-side-who">{folder}</span> : <span className={`tr-side-word ${state} ${state === 'working' ? channel.engine : ''}`}>{STATE_WORDS[state]}</span>}<span className="tr-sr-only">{[agent === title ? '' : agent, state === 'ready' ? STATE_WORDS[state] : folder].filter(Boolean).join(' · ')}</span></span></button>{menu.dots}</div>{menu.popup}</>;
}
/** The channels of another computer under its row: those that need the person are above, as this computer's are. */
function LinkedRows({ computer, needing }: { computer: LinkedComputer; needing: ReadonlySet<string> }) {
  const key = computerKey(computer.id, true); const listed = useSidebar((state) => state.tucked.includes(key));
  const finished = computer.channels.filter((channel) => channel.finished); const open = computer.channels.filter((channel) => !channel.finished); const live = open.filter((channel) => !needing.has(channel.sessionId));
  return <>{live.map((channel) => <LinkedRow key={channel.sessionId} computer={computer} channel={channel} />)}
    {!live.length && <p className="tr-side-none">{open.length ? 'Waiting for you, above' : 'No open channels'}</p>}
    {finished.length > 0 && <button type="button" className="tr-side-tucked" aria-expanded={listed} onClick={() => toggleTucked(key)}>{listed ? 'Hide finished' : `${finished.length} finished`}</button>}
    {listed && finished.map((channel) => <LinkedRow key={channel.sessionId} computer={computer} channel={channel} />)}</>;
}

const channels = (count: number) => `${count} ${count === 1 ? 'channel' : 'channels'}`;
function ComputersGroup({ computers, current, needing }: { computers: LinkedComputer[]; current: string | null; needing: ReadonlySet<string> }) {
  const tucked = useSidebar((state) => state.tucked); const bots = useLinkedStore((state) => state.bots);
  if (!computers.length) return null;
  return <section className="tr-side-group" aria-labelledby="tr-side-computers"><h2 className="tr-side-label" id="tr-side-computers">Other computers</h2>
    {computers.map((computer) => { const waiting = waitingOn(computer) + (computer.connected ? botsWaiting(bots[computer.id]).length : 0); const key = computerKey(computer.id); const open = computer.connected && tucked.includes(key); const count = computer.channels.filter((channel) => !channel.finished).length;
      return <div key={computer.id} data-computer={computer.name}><div className="tr-side-pair"><button type="button" className="tr-side-row one tr-computer" aria-current={current === computer.id ? 'page' : undefined} title={computer.connected ? `${computer.name}: connected · ${channels(count)}` : `${computer.name}: not connected`} onClick={() => { useSidebar.setState({ drawer: false }); useWorkspaceStore.setState({ computerId: computer.id, activeView: 'computer' }); }}>
        <Monitor size={16} aria-hidden="true" /><span className="tr-side-title">{computer.name}</span>
        <span className="tr-side-end">{waiting > 0 ? <span className="tr-side-word waiting">{waiting} waiting</span> : <span className="tr-side-who">{!computer.connected ? 'Not connected' : count ? channels(count) : 'Connected'}</span>}</span></button>
        {computer.connected && computer.channels.length > 0 && <button type="button" className="icon-button tr-side-open" aria-expanded={open} aria-label={`Channels on ${computer.name}`} title={open ? 'Hide its channels' : 'List its channels here'} onClick={() => toggleTucked(key)}><ChevronRight size={14} aria-hidden="true" /></button>}</div>
        {open && computer.channels.length > 0 && <LinkedRows computer={computer} needing={needing} />}</div>; })}
  </section>;
}

/** Always in view at the sidebar's foot: each plan's limits, today's tokens, the places taken, and anything wrong with saving. */
function SidebarStatus() {
  // Finished channels give their places up when one is needed, so they are not counted.
  const sessions = useWorkspaceStore((state) => state.sessions); const finished = useSidebar((state) => state.finished); const given = closable(sessions, finished); const places = placesUsed(sessions.filter((session) => !given.includes(session.id))); const { today, level, title } = useToday(); const start = useStartScreen((state) => state.shown);
  return <div className="tr-side-status" role="group" aria-label="Usage and limits">
    {!start && <PlanLimitCells />}
    <div className="tr-side-today">
      <button type="button" className={`tr-sb-cell tr-sb-today ${level}`} title={title} onClick={() => useWorkspaceStore.getState().setView('usage')}><Coins size={12} aria-hidden="true" />Today <b>{compact(today.tokens)} tokens</b>{today.cost !== null && <span className="tr-sb-cost">{dollars(today.cost)}</span>}</button>
      <AssistantsCell />
    </div>
    {/* How many places are taken matters only once few are left. */}
    {!start && places.used >= MAX_CHANNELS - 2 && <span className={`tr-side-places ${places.full ? 'full' : ''}`} title={places.note}><span aria-hidden="true">{places.used} of {MAX_CHANNELS} places taken</span><span className="tr-sr-only">{places.note}</span></span>}
    <SaveState shown="tr-side-error" />
  </div>;
}

/**
 * The window's one way around (docs/plans/project-sidebar.md): the pages, what needs the person, then every project with
 * its channels, and at the foot the usage and limits, More and Settings. `explorer`: the file explorer beside the channels.
 */
export function Sidebar({ explorer, onToggleExplorer }: { explorer: boolean; onToggleExplorer: () => void }) {
  const { sessions, rootDirectory, activeView, setView, focused, computerId } = useWorkspaceStore(useShallow((state) => ({ sessions: state.sessions, rootDirectory: state.rootDirectory, activeView: state.activeView, setView: state.setView, focused: state.focusedSessionId, computerId: state.computerId })));
  const channels = useMemo(() => channelsOf(sessions), [sessions]); const { finished, order, grid, cloud } = useSidebar(useShallow((state) => ({ finished: state.finished, order: state.order, grid: state.grid, cloud: state.cloud })));
  const stage = stageOf(focused, channels, grid, cloud).kind; const here = activeView === 'workspace';
  const worktrees = useWorktrees((state) => state.list); useEffect(() => { void refreshWorktrees(); }, [channels.length]); useEffect(() => { void refreshClaudeProfiles(); }, []);
  // The times ("6 min") stay current.
  const [, tick] = useState(0); useEffect(() => { const timer = setInterval(() => { if (!document.hidden) tick((count) => count + 1); }, 60000); return () => clearInterval(timer); }, []);
  const recent = useHubStore((state) => state.preferences.recentProjects); const openedAt = useHubStore((state) => state.preferences.projectOpenedAt);
  // A project's bot team is found by its folder; one with no channel, and not among the recent projects, is listed for its bots.
  const bots = useBotStore((state) => state.data); const teams = useMemo(() => new Map(botTeams(bots.bots, bots.teams).flatMap((team) => team.directory && team.bots.length ? [[team.key, team] as const] : [])), [bots]);
  // So is one with only cloud sessions, by the folder they were started from.
  useCloudSessions(); const clouds = useCloudStore((state) => state.sessions); const cloudOf = useMemo(() => { const found = new Map<string, { directory: string; sessions: CloudSession[] }>(); for (const session of clouds) { const directory = cloudHome(session.directory, worktrees); const own = found.get(clean(directory)); if (own) own.sessions.push(session); else found.set(clean(directory), { directory, sessions: [session] }); } return found; }, [clouds, worktrees]);
  const cards = useMemo(() => buildProjects({ rootDirectory, recent: [...(recent ?? []), ...[...teams.values()].map((team) => team.directory!), ...[...cloudOf.values()].map((own) => own.directory)], openedAt: openedAt ?? {}, hidden: [], synced: [], worktrees, channels, tasks: [], usage: [] }), [rootDirectory, recent, teams, cloudOf, openedAt, worktrees, channels]);
  const teamAt = (directory: string | null) => directory ? teams.get(teamKey({ kind: 'project', directory })) : undefined;
  const needs = needRows(useNeeds(), sessions, finished); const needing = new Set(needs.flatMap((row) => row.kind === 'channel' ? [row.id] : []));
  const there = new Set(needs.flatMap((row) => row.item.computerId && row.item.sessionId ? [row.item.sessionId] : []));
  const groups = sidebarGroups(cards, channels, finished, needing, order, new Set(cards.flatMap((card) => teamAt(card.directory) || cloudOf.has(card.key) ? [card.key] : []))); const names = new Map(cards.flatMap((card) => card.channels.map((session) => [session.id, card.name] as const)));
  const keys = groups.map((group) => group.key).join('\n');
  useEffect(() => { const next = withOrder(useSidebar.getState().order, keys.split('\n')); if (next !== useSidebar.getState().order) useSidebar.setState({ order: next }); }, [keys]);
  // A project dragged by its name goes where the line shows: before the first project whose middle is under the pointer, or last.
  const shown = groups.flatMap((group) => group.directory ? [group.key] : []); const list = useRef<HTMLElement>(null); const [drag, setDrag] = useState<{ key: string; /** Undefined: not over the list. */ before?: string | null } | null>(null); const [placed, setPlaced] = useState('');
  const moveTo = (key: string, before: string | null) => { const now = useSidebar.getState().order; const next = movedProject(now, shown, key, before); if (next === now) return; useSidebar.setState({ order: next }); setPlaced(`${groups.find((group) => group.key === key)?.name} is now ${next.filter((item) => shown.includes(item)).indexOf(key) + 1} of ${shown.length}`); };
  const dropAt = (y: number) => [...list.current?.querySelectorAll<HTMLElement>('[data-group]') ?? []].find((section) => { const box = section.getBoundingClientRect(); return y < box.top + box.height / 2; })?.dataset.group ?? null;
  const lands = drag && drag.before !== undefined && movedProject(order, shown, drag.key, drag.before) !== order;
  const markOf = (key: string) => !drag ? '' : lands && drag.before === key ? 'drop-before' : lands && drag.before === null && key === shown.at(-1) ? 'drop-after' : drag.key === key ? 'dragged' : '';
  const places = (key: string) => { const at = shown.indexOf(key); return { move: (before: string | null) => moveTo(key, before), ends: { ...(at > 0 ? { up: shown[at - 1] } : {}), ...(at >= 0 && at < shown.length - 1 ? { down: shown[at + 2] ?? null } : {}) }, drag: markOf(key), onDrag: () => setDrag({ key }) } as const; };
  const computers = useLinkedStore((state) => state.computers).filter((computer) => computer.linked);
  const go = (view: Parameters<typeof setView>[0]) => { useSidebar.setState({ drawer: false }); setView(view); };
  useHealthWatch(); const level = useHealthLevel((state) => state.level);
  const views = shownViews(MORE_VIEWS, useAdvanced()); const page = views.find((item) => item.view === activeView);
  const more: MenuItem[] = [...views.map(({ view, label, icon: Icon }): MenuItem => ({ label, icon: <Icon size={16} aria-hidden="true" />, current: activeView === view, onSelect: () => go(view) })),
    ...(here && stage !== 'new' && stage !== 'cloud' ? [{ label: 'Show explorer', icon: <PanelLeft size={16} aria-hidden="true" />, role: 'menuitemcheckbox' as const, checked: explorer, onSelect: onToggleExplorer }] : []),
    { label: 'Help and shortcuts', icon: <CircleHelp size={16} aria-hidden="true" />, current: activeView === 'help', onSelect: () => go('help') }];
  const settings = isSettingsView(activeView); const room = useRoom(); const other = computers.some((computer) => computer.connected); const full = `All ${MAX_CHANNELS} places are taken. Close a channel, or mark one finished.`;
  return <aside className="tr-sidebar" aria-label="Projects and channels">
    <div className="tr-side-top">
      <a className="tr-wordmark" href="#workspace" aria-label="Trace home" onClick={(event) => { event.preventDefault(); go('workspace'); }}><TraceMark size={20} /><span>Trace</span></a>
      <CommandTrigger />
      <button type="button" className={`icon-button ${here && stage === 'grid' ? 'active' : ''}`} aria-pressed={here && stage === 'grid'} aria-label="See all channels at once" title="See all channels at once" onClick={() => { if (here && stage === 'grid') showNew(); else showGrid(); }}><LayoutGrid size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label="Hide the sidebar" title="Hide the sidebar" onClick={toggleSidebar}><PanelLeft size={16} aria-hidden="true" /></button>
    </div>
    <div className="tr-side-new">
      <button type="button" className="tr-side-start" aria-current={here && stage === 'new' ? 'page' : undefined} disabled={!room && !other} title={room ? undefined : full} onClick={() => showNew()}><Plus size={16} aria-hidden="true" /><span>New channel</span><kbd aria-hidden="true">{keyCap('N')}</kbd></button>
    </div>
    <nav className="tr-side-pages" aria-label="Pages">{PAGES.map(({ view, label, short, icon: Icon }) => <a key={view} href={`#${view}`} draggable={false} aria-label={short || view === 'health' ? label : undefined} aria-description={view === 'health' && level === 'low' ? 'This computer is short of memory' : undefined} title={short ? label : undefined} aria-current={activeView === view ? 'page' : undefined} onClick={(event) => { event.preventDefault(); go(view); }}><Icon size={16} aria-hidden="true" /><span>{short ?? label}</span>{view === 'health' && level === 'low' && <span className="tr-side-low"><TriangleAlert size={12} aria-hidden="true" />Low memory</span>}</a>)}</nav>
    <NeedsGroup rows={needs} sessions={sessions} names={names} />
    <nav ref={list} className="tr-side-list" aria-label="Projects and channels" onDragOver={(event) => { if (!drag) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const before = dropAt(event.clientY); if (before !== drag.before) setDrag({ ...drag, before }); }}
      onDragLeave={(event) => { if (drag && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag({ key: drag.key }); }} onDrop={(event) => { if (!drag) return; event.preventDefault(); moveTo(drag.key, dropAt(event.clientY)); setDrag(null); }} onDragEnd={() => setDrag(null)}>
      <div className="tr-side-head tr-side-projects"><h2><a href="#projects" draggable={false} aria-current={activeView === 'projects' ? 'page' : undefined} title="All your projects, on this computer and your others" onClick={(event) => { event.preventDefault(); go('projects'); }}>Projects</a></h2>
        <button type="button" className="icon-button" aria-label="Open a project folder" title="Open a project folder" onClick={() => void openProjectFolder()}><FolderPlus size={16} aria-hidden="true" /></button></div>
      {groups.map((group) => <ProjectGroup key={group.key} group={group} team={teamAt(group.directory)} cloud={cloudOf.get(group.key)?.sessions ?? []} next={groups.find((other) => other.directory && other.key !== group.key)?.directory ?? null} {...places(group.key)} />)}
      <span className="tr-sr-only" role="status">{placed}</span>
      <ComputersGroup computers={computers} current={activeView === 'computer' ? computerId : null} needing={there} />
    </nav>
    <SidebarStatus />
    <div className="tr-side-foot">
      <MenuButton className="tr-side-more" buttonClassName="quiet-button" bare ariaLabel={page ? `${page.label}, More` : 'More'} active={Boolean(page)} current={Boolean(page)} label={<><Ellipsis size={16} aria-hidden="true" /><span>{page?.label ?? 'More'}</span></>} items={more} />
      <button type="button" className={`icon-button ${settings ? 'active' : ''}`} aria-label="Settings" title="Settings" aria-current={settings ? 'page' : undefined} onClick={() => go('settings')}><Settings2 size={16} aria-hidden="true" /></button>
    </div>
  </aside>;
}
