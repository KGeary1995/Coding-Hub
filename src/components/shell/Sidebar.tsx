import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { BellRing, ChevronRight, CircleHelp, Coins, Ellipsis, LayoutGrid, Monitor, PanelLeft, Plus, Settings2 } from 'lucide-react';
import type { LinkedComputer } from '../../../shared/remote';
import type { Session } from '../../../shared/types';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { channelsOf, placesUsed, useWorkspaceStore } from '../../state/workspace-store';
import { refreshClaudeProfiles } from '../../state/account-store';
import { botAttention, refreshBots, useBotStore } from '../../state/bot-store';
import { useBotChats } from '../../state/bot-chats';
import { useBotWindow } from '../../state/bot-window';
import { dollars, useHubStore } from '../../state/hub-store';
import { useLinkedStore, waitingOn } from '../../state/linked-store';
import { waited } from '../../state/needs-you';
import { buildProjects } from '../../state/project-list';
import { refreshWorktrees, useWorktrees } from '../../state/projects';
import { isSettingsView } from '../../state/settings-section';
import { needRows, showGrid, showNew, sidebarGroups, stageOf, startProject, toggleFolded, toggleSidebar, toggleTucked, useSidebar, withOrder, type NeedRow, type SidebarGroup } from '../../state/sidebar';
import { shownViews, useAdvanced } from '../../state/simple-mode';
import { useStartScreen } from '../../state/start-screen';
import { closable, hasRoom } from '../../runtime/finish-channel';
import { CommandTrigger } from '../CommandMenu';
import { MAC, MOD_KEY } from '../platform';
import { ChannelMenu } from './ChannelMenu';
import { ChannelRow } from './ChannelRow';
import { compact } from './compact';
import { MenuButton, type MenuItem } from './MenuButton';
import { goToNeed, useNeeds } from './NeedsYou';
import { AssistantsCell, PlanLimitCells, SaveState, useToday } from './StatusBar';
import { TraceMark } from './TraceMark';
import { MORE_VIEWS } from './views';

/** Ctrl+N is a terminal's own (the next command, the next line), so there it stays the terminal's; Cmd+N on a Mac never is one. */
export const newChannelKey = (event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, inTerminal: boolean, mac = MAC) => event.key.toLowerCase() === 'n' && !event.altKey && !event.shiftKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey && !inTerminal);

function NeedsGroup({ rows, sessions, names }: { rows: NeedRow[]; sessions: Session[]; names: ReadonlyMap<string, string> }) {
  if (!rows.length) return null;
  return <section className="tr-side-needing" aria-labelledby="tr-side-needs"><h2 className="tr-side-needs" id="tr-side-needs">Needs you</h2>
    {rows.map((row) => { const session = row.kind === 'channel' ? sessions.find((item) => item.id === row.id) : undefined;
      return session ? <ChannelRow key={row.item.key} session={session} project={names.get(session.id) ?? 'No project'} detail={row.item.detail} since={row.item.since} />
        : <button type="button" key={row.item.key} className="tr-side-row unread" title={row.item.detail} onClick={() => { useSidebar.setState({ drawer: false }); goToNeed(row.item); }}><BellRing className="tr-state waiting" size={16} aria-hidden="true" /><span className="tr-side-title">{row.item.title}</span><span className="tr-side-meta"><span className="tr-side-who">{row.item.detail}</span>{row.item.since && <span className="tr-side-when">{waited(row.item.since).replace('just now', 'now')}</span>}</span></button>; })}
  </section>;
}

function ProjectGroup({ group }: { group: SidebarGroup }) {
  const { key, name, directory, live, finished, waiting } = group; const open = useSidebar((state) => !state.folded.includes(key)); const listed = useSidebar((state) => state.tucked.includes(key));
  return <section className="tr-side-group" data-project={name}>
    <div className="tr-side-head"><h2><button type="button" className="tr-side-name" aria-expanded={open} title={directory ?? 'Channels with no folder chosen'} onClick={() => toggleFolded(key)}><ChevronRight size={14} aria-hidden="true" /><span>{name}</span></button></h2>
      {!open && live.length + waiting > 0 && <span className="tr-side-count" aria-label={`${live.length + waiting} open`}>{live.length + waiting}</span>}
      {directory && <button type="button" className="icon-button" aria-label={`New channel in ${name}`} title={`New channel in ${name}`} onClick={() => showNew(directory)}><Plus size={16} aria-hidden="true" /></button>}</div>
    {open && <>{live.map((session) => <ChannelRow key={session.id} session={session} />)}
      {!live.length && <p className="tr-side-none">{waiting ? 'Waiting for you, above' : 'No open channels'}</p>}
      {finished.length > 0 && <button type="button" className="tr-side-tucked" aria-expanded={listed} onClick={() => toggleTucked(key)}>{listed ? 'Hide finished' : `${finished.length} finished`}</button>}
      {listed && finished.map((session) => <ChannelRow key={session.id} session={session} />)}</>}
  </section>;
}

function ComputersGroup({ computers, current }: { computers: LinkedComputer[]; current: string | null }) {
  if (!computers.length) return null;
  return <section className="tr-side-group" aria-labelledby="tr-side-computers"><h2 className="tr-side-label" id="tr-side-computers">Other computers</h2>
    {computers.map((computer) => { const waiting = waitingOn(computer); const count = computer.channels.length;
      return <button type="button" key={computer.id} className="tr-side-row tr-computer" aria-current={current === computer.id ? 'page' : undefined} onClick={() => { useSidebar.setState({ drawer: false }); useWorkspaceStore.setState({ computerId: computer.id, activeView: 'computer' }); }}>
        <Monitor size={16} aria-hidden="true" /><span className="tr-side-title">{computer.name}</span>
        <span className="tr-side-meta"><span className="tr-side-who">{computer.connected ? `Connected · ${count} ${count === 1 ? 'channel' : 'channels'}` : 'Not connected'}</span>{waiting > 0 && <span className="tr-side-word waiting">{waiting} waiting</span>}</span></button>; })}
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
 * The window's one way around (docs/plans/project-sidebar.md): what needs the person, then every project with its
 * channels, and at the foot the usage and limits, More and Settings. `explorer`: the file explorer beside the channels.
 */
export function Sidebar({ explorer, onToggleExplorer }: { explorer: boolean; onToggleExplorer: () => void }) {
  const { sessions, rootDirectory, activeView, setView, focused, computerId } = useWorkspaceStore(useShallow((state) => ({ sessions: state.sessions, rootDirectory: state.rootDirectory, activeView: state.activeView, setView: state.setView, focused: state.focusedSessionId, computerId: state.computerId })));
  const channels = useMemo(() => channelsOf(sessions), [sessions]); const { finished, order, grid, project } = useSidebar(useShallow((state) => ({ finished: state.finished, order: state.order, grid: state.grid, project: state.project })));
  const stage = stageOf(focused, channels, grid).kind; const here = activeView === 'workspace';
  const worktrees = useWorktrees((state) => state.list); useEffect(() => { void refreshWorktrees(); }, [channels.length]); useEffect(() => { void refreshClaudeProfiles(); }, []);
  // The times ("6 min") stay current.
  const [, tick] = useState(0); useEffect(() => { const timer = setInterval(() => { if (!document.hidden) tick((count) => count + 1); }, 60000); return () => clearInterval(timer); }, []);
  const recent = useHubStore((state) => state.preferences.recentProjects); const openedAt = useHubStore((state) => state.preferences.projectOpenedAt);
  const cards = useMemo(() => buildProjects({ rootDirectory, recent: recent ?? [], openedAt: openedAt ?? {}, hidden: [], synced: [], worktrees, channels, tasks: [], usage: [] }), [rootDirectory, recent, openedAt, worktrees, channels]);
  const needs = needRows(useNeeds(), sessions, finished); const needing = new Set(needs.flatMap((row) => row.kind === 'channel' ? [row.id] : []));
  const groups = sidebarGroups(cards, channels, finished, needing, order); const names = new Map(cards.flatMap((card) => card.channels.map((session) => [session.id, card.name] as const)));
  const keys = groups.map((group) => group.key).join('\n');
  useEffect(() => { const next = withOrder(useSidebar.getState().order, keys.split('\n')); if (next !== useSidebar.getState().order) useSidebar.setState({ order: next }); }, [keys]);
  const computers = useLinkedStore((state) => state.computers).filter((computer) => computer.linked);
  // The Bots page watches its own list. Elsewhere listen for changes without reading the teams' conversations.
  const chats = useBotChats((state) => state.chats); const bots = useBotStore((state) => state.data.bots); const poppedOut = useBotWindow((state) => Boolean(state.child)); const showingBots = activeView === 'bots' || poppedOut;
  useEffect(() => { if (showingBots || !window.codingHub) return; void refreshBots(); return window.codingHub.onBotsChanged?.(() => void refreshBots()); }, [showingBots]);
  const waiting = botAttention(bots, Object.values(chats), sessions); const botNotice = waiting.length === 1 ? `${waiting[0]} needs you` : waiting.length ? `${waiting.length} bots need you: ${waiting.join(', ')}` : undefined;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { const target = event.target instanceof Element ? event.target : null; if (event.defaultPrevented || !newChannelKey(event, Boolean(target?.closest('.xterm, .linked-screen'))) || document.querySelector('dialog[open], [aria-modal="true"]')) return; event.preventDefault(); showNew(); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
  const go = (view: Parameters<typeof setView>[0]) => { useSidebar.setState({ drawer: false }); setView(view); };
  const views = shownViews(MORE_VIEWS, useAdvanced()); const page = views.find((item) => item.view === activeView);
  const more: MenuItem[] = [...views.map(({ view, label, icon: Icon }): MenuItem => ({ label, ...(view === 'bots' && botNotice ? { detail: botNotice } : {}), icon: <Icon size={16} aria-hidden="true" />, current: activeView === view, onSelect: () => go(view) })),
    ...(here && stage !== 'new' ? [{ label: 'Show explorer', icon: <PanelLeft size={16} aria-hidden="true" />, role: 'menuitemcheckbox' as const, checked: explorer, onSelect: onToggleExplorer }] : []),
    { label: 'Help and shortcuts', icon: <CircleHelp size={16} aria-hidden="true" />, current: activeView === 'help', onSelect: () => go('help') }];
  const settings = isSettingsView(activeView); const room = hasRoom(sessions, finished); const full = `All ${MAX_CHANNELS} places are taken. Close a channel, or mark one finished.`;
  return <aside className="tr-sidebar" aria-label="Projects and channels">
    <div className="tr-side-top">
      <a className="tr-wordmark" href="#workspace" aria-label="Trace home" onClick={(event) => { event.preventDefault(); go('workspace'); }}><TraceMark size={20} /><span>Trace</span></a>
      <button type="button" className={`icon-button ${here && stage === 'grid' ? 'active' : ''}`} aria-pressed={here && stage === 'grid'} aria-label="See all channels at once" title="See all channels at once" onClick={() => { if (here && stage === 'grid') showNew(); else showGrid(); }}><LayoutGrid size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label="Hide the sidebar" title="Hide the sidebar" onClick={toggleSidebar}><PanelLeft size={16} aria-hidden="true" /></button>
    </div>
    <div className="tr-side-new">
      <button type="button" className="tr-side-start" aria-current={here && stage === 'new' ? 'page' : undefined} disabled={!room} title={room ? undefined : full} onClick={() => showNew()}><Plus size={16} aria-hidden="true" /><span>New channel</span><kbd aria-hidden="true">{MOD_KEY} N</kbd></button>
      <ChannelMenu directory={startProject(project, here ? channels.find((session) => session.id === focused) ?? null : null, rootDirectory, worktrees)} />
    </div>
    <CommandTrigger />
    <NeedsGroup rows={needs} sessions={sessions} names={names} />
    <nav className="tr-side-list" aria-label="Channels">
      {groups.map((group) => <ProjectGroup key={group.key} group={group} />)}
      <ComputersGroup computers={computers} current={activeView === 'computer' ? computerId : null} />
    </nav>
    <SidebarStatus />
    <div className="tr-side-foot">
      <MenuButton className="tr-side-more" buttonClassName="quiet-button" bare ariaLabel={page ? `${page.label}, More` : 'More'} title={botNotice} active={Boolean(page)} current={Boolean(page)} label={<><Ellipsis size={16} aria-hidden="true" /><span>{page?.label ?? 'More'}</span>{botNotice && <span className="tr-bot-attention" aria-hidden="true"><BellRing size={14} />{waiting.length}</span>}</>} items={more} />
      <button type="button" className={`icon-button ${settings ? 'active' : ''}`} aria-label="Settings" title="Settings" aria-current={settings ? 'page' : undefined} onClick={() => go('settings')}><Settings2 size={16} aria-hidden="true" /></button>
    </div>
  </aside>;
}
