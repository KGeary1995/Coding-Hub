import { lazy, Suspense, useEffect, useState, type CSSProperties } from 'react';
/** Round Table's setup panel, fetched when + Channel first opens it (audit 1.72 A11). */
const TableSetup = lazy(() => import('../chat/TableSetup').then((module) => ({ default: module.TableSetup })));
import { workbench } from '../../runtime/workbench';
import type { PluginData } from '../../../shared/plugins';
import { useShallow } from 'zustand/react/shallow';
import { seatRoom } from '../../runtime/round-table';
import type { TableKind } from '../../../shared/table-seats';
import { addLinkedChannel, refreshLinkedAgents, refreshLinkedProjects, useLinkedStore, waitingOn } from '../../state/linked-store';
import type { LinkedComputer } from '../../../shared/remote';
import { useBotWindow } from '../../state/bot-window';
import { botAttention, refreshBots, useBotStore } from '../../state/bot-store';
import { useBotChats } from '../../state/bot-chats';
import { BellRing, Bot, Puzzle, ChartColumn, CircleHelp, ClipboardList, Columns2, Files, Folder, FolderCog, FolderOpen, Grid2X2, GraduationCap, History, ListChecks, Monitor, Network, PanelLeft, Plus, Rows2, Settings2, UsersRound, type LucideIcon } from 'lucide-react';
import { channelsFullNote, channelsOf, useWorkspaceStore, type NavigationView } from '../../state/workspace-store';
import { CommandMenu } from '../CommandMenu';
import { StartOrderButton } from './StartOrderButton';
import { shownViews, useAdvanced } from '../../state/simple-mode';
import { isSettingsView } from '../../state/settings-section';
import { MenuButton, type MenuChoice, type MenuItem } from './MenuButton';
import { TraceMark } from './TraceMark';
import { useStartScreen } from '../../state/start-screen';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { refreshAgents, useAgentStore } from '../../state/agent-store';
import { EngineAvatar } from '../tile/EngineAvatar';
import { folderName, openProject, otherProjects, projectLabel, setAllProjects, useAllProjects, useWorktrees } from '../../state/projects';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import { useEngineUse } from '../../state/engine-use';
import { channelNameNow } from '../../state/channel-names';
import { jumpToChannel } from './StatusBar';
import type { Session } from '../../../shared/types';

/**
 * Daily views sit in the tab row; the rest are one menu away (the owner's top bar of 2026-12-09). Projects is reached from
 * the project menu's Manage projects, and Search from the command field (Ctrl+Shift+F), so neither is a tab or menu item.
 * `narrow`: in a narrow window the tab leaves the row for the More menu (shell.css), so the bar never scrolls or wraps;
 * it is the icon the menu shows, the view's page heading's.
 */
export const PRIMARY_VIEWS: { view: NavigationView; label: string; narrow?: LucideIcon }[] = [{ view: 'workspace', label: 'Workspace' }, { view: 'diff', label: 'Changes' }, { view: 'files', label: 'Files', narrow: Files }, { view: 'tasks', label: 'Tasks', narrow: ClipboardList }, { view: 'bots', label: 'Bots', narrow: Bot }];
/** `icon` is the view's own: its menu entry shows it, and its page heading should show the same one. */
export const ACTIVITY_VIEWS: { view: NavigationView; label: string; icon: LucideIcon }[] = [
  { view: 'usage', label: 'Usage', icon: ChartColumn }, { view: 'history', label: 'Session history', icon: History },
  // AI coaching and Verification (advanced tools) sit here too (1.31.5): a More tools page that held only these two was one step more.
  { view: 'coaching', label: 'AI coaching', icon: GraduationCap }, { view: 'verification', label: 'Verification profiles', icon: ListChecks },
];
/** The three ways to arrange the channels, in the Layout menu with Show explorer. */
const ARRANGEMENTS = [{ mode: 'columns' as const, icon: Columns2, label: 'Columns' }, { mode: 'rows' as const, icon: Rows2, label: 'Rows' }, { mode: 'grid' as const, icon: Grid2X2, label: 'Grid' }];
/** What + Channel adds, each with its avatar: an engine's is the one its tile shows. */
const CHANNEL_KINDS = {
  shell: { label: 'Terminal', icon: ENGINE_ICONS.shell, tone: 'shell' }, claude: { label: 'Claude Code', icon: ENGINE_ICONS.claude, tone: 'claude' }, codex: { label: 'Codex', icon: ENGINE_ICONS.codex, tone: 'codex' }, gemini: { label: 'Gemini', icon: ENGINE_ICONS.gemini, tone: 'gemini' },
  claudeChat: { label: 'Claude Code chat', icon: ENGINE_ICONS.claude, tone: 'claude' }, codexChat: { label: 'Codex chat', icon: ENGINE_ICONS.codex, tone: 'codex' }, geminiChat: { label: 'Gemini chat', icon: ENGINE_ICONS.gemini, tone: 'gemini' },
  table: { label: 'Round Table', icon: UsersRound, tone: 'you' }, hierarchy: { label: 'Round Table (hierarchy)', icon: Network, tone: 'planner' },
} as const;
const channelItem = (kind: keyof typeof CHANNEL_KINDS, onSelect: () => void): MenuItem => { const { label, icon: Icon, tone } = CHANNEL_KINDS[kind]; return { label, icon: <span className={`ui-avatar small ${tone}`} aria-hidden="true"><Icon /></span>, onSelect }; };
/** One row for a kind that comes in two ways: each choice keeps the full name the menu used to list it by. `detail`: a line under the row's name. */
const channelRow = (item: MenuItem, choices: MenuChoice[], detail?: string): MenuItem => ({ ...item, onSelect: choices[0].onSelect, choices, ...(detail ? { detail } : {}) });
/**
 * An agent's two ways, in plain words ("CLI" and "Chat" until 1.72), the technical term in each one's tooltip. Each one's
 * name holds the word it shows ("Claude Code terminal", "Claude Code chat"), so a person who says what they see, with
 * speech input, gets it (WCAG 2.5.3; until the 1.72 audit the terminal was named "Claude Code").
 */
export const agentChoices = (name: string, chatName: string, terminal: () => void, chat: () => void): MenuChoice[] => [
  { label: 'Terminal', name: `${name} terminal`, title: `${name} in its own terminal (the CLI), as you would run it yourself`, onSelect: terminal },
  { label: 'Chat', name: chatName, title: `${name} as a conversation in Trace's chat view (the same CLI underneath)`, onSelect: chat }];

/** Each agent's line under its name in + Channel (audit 1.72: only Terminal and Round Table said what they were). */
const AGENT_DETAIL: Record<(typeof BUILT_IN_ENGINES)[number], string> = { claude: 'Anthropic’s coding agent', codex: 'OpenAI’s coding agent', gemini: 'Google’s coding agent' };
/**
 * The channels that need the person, first in + Channel: the open menu lies over the tiles below it, a waiting tile's
 * Answer among them (audit 1.72 A6), so the menu answers too. At most two; Needs you in the status bar lists them all.
 */
export function waitingItems(channels: Session[]): MenuItem[] {
  return channels.flatMap((session, index) => session.attention ? [{ label: `Answer ${channelNameNow(session)} · CH${index + 1}`, detail: session.attention.message, icon: <span className="ui-avatar small waiting" aria-hidden="true">◆</span>, onSelect: () => jumpToChannel(session.id) }] : []).slice(0, 2);
}

/** Opens the native folder picker; the browser preview uses the typed path in Projects. */
export async function openProjectFolder() {
  const state = useWorkspaceStore.getState();
  if (!window.codingHub) { state.setView('projects'); return; }
  const selected = await window.codingHub.pickDirectory();
  if (selected) openProject(selected);
}

/** The project menu's projects (from otherProjects), led by All projects; under it each says what picking it does. */
export function projectMenuItems(withChannels: { folder: string; channels: number }[], rootDirectory: string | null, allProjects: boolean): MenuItem[] {
  return [
    ...(withChannels.length || allProjects ? [{ label: 'All projects', detail: allProjects && rootDirectory ? `On · pick to show only ${folderName(rootDirectory)}’s channels` : 'Show every project’s channels at once', icon: <Folder size={16} aria-hidden="true" />, current: allProjects, onSelect: () => setAllProjects(!allProjects) }] : []),
    ...withChannels.map(({ folder, channels }) => { const open = allProjects && folder === rootDirectory;
      return { label: folderName(folder), detail: `${!allProjects ? '' : open ? 'New channels start here · ' : 'Start new channels here · '}${channels ? `${channels} ${channels === 1 ? 'channel' : 'channels'}` : 'No channels'} · ${folder}`, icon: <Folder size={16} aria-hidden="true" />, current: open, onSelect: () => openProject(folder) }; }),
  ];
}

/** The keycap and the name; it leads back to the workspace. */
function Wordmark() {
  return <a className="tr-wordmark" href="#workspace" aria-label="Trace home" onClick={(event) => { event.preventDefault(); useWorkspaceStore.getState().setView('workspace'); }}>
    <TraceMark size={20} /><span className="tr-wordmark-text">Trace</span>
  </a>;
}

/**
 * A Round Table that could not open: the error goes on its tile (the newest channel). Marked a failed launch only when
 * that channel is not running: the Claude chat that did start keeps its Stop, so it is never hidden while it runs.
 */
function tableFailed(error: string) {
  const tile = channelsOf(useWorkspaceStore.getState().sessions).at(-1); if (!tile) return;
  useWorkspaceStore.getState().setSessionError(tile.id, error, tile.status !== 'running' && tile.status !== 'starting');
}
/** Opens a linked computer's tab: its channels, Screen, Start, Restart and Update are on that view. */
const openComputer = (id: string) => useWorkspaceStore.setState({ computerId: id, activeView: 'computer' });
const computerStatus = (computer: LinkedComputer) => computer.connected ? `connected, ${computer.channels.length} ${computer.channels.length === 1 ? 'channel' : 'channels'}` : 'not connected';
/**
 * Linked computers, at the right of the bar apart from the views: a compact button each (a screen mark, the name and a
 * dot for connected or away) while there are one or two; past two, or two in a window of 1440 px or less, one Computers
 * menu (shell.css shows one form or the other). A count marks channels there that need the person.
 */
function Computers({ computers, current }: { computers: LinkedComputer[]; current: string | null }) {
  if (!computers.length) return null;
  const waitingAll = computers.reduce((sum, computer) => sum + waitingOn(computer), 0);
  const menu = <MenuButton className="tr-computers-menu" ariaLabel={`Linked computers${waitingAll ? `, ${waitingAll} waiting` : ''}`} active={current !== null}
    label={<><Monitor size={16} aria-hidden="true" /><span className="tr-wide-label">Computers</span>{waitingAll > 0 && <span className="tr-tab-badge ui-count waiting" aria-hidden="true">{waitingAll}</span>}</>}
    items={computers.map((computer) => { const waiting = waitingOn(computer);
      return { label: computer.name, detail: `${computer.connected ? 'Connected' : 'Not connected'}${waiting ? ` · ${waiting} waiting` : ''}`, icon: <span className={`tr-computer-mark ${computer.connected ? 'on' : 'off'}`} aria-hidden="true"><Monitor size={16} /></span>, current: current === computer.id, onSelect: () => openComputer(computer.id) }; })} />;
  if (computers.length > 2) return menu;
  return <><div className={`tr-computers ${computers.length > 1 ? 'several' : ''}`} role="group" aria-label="Linked computers">
    {computers.map((computer) => { const waiting = waitingOn(computer); const chosen = current === computer.id;
      return <button key={computer.id} className={`tr-computer-tab ${chosen ? 'active' : ''} ${computer.connected ? '' : 'offline'}`} aria-current={chosen ? 'page' : undefined} aria-label={`${computer.name}, ${computer.connected ? 'connected' : 'not connected'}${waiting ? `, ${waiting} waiting` : ''}`} title={`${computer.name}: ${computerStatus(computer)}`} onClick={() => openComputer(computer.id)}>
        <span className={`tr-computer-mark ${computer.connected ? 'on' : 'off'}`} aria-hidden="true"><Monitor size={16} /></span><span className="tr-computer-name">{computer.name}</span>{waiting > 0 && <span className="tr-tab-badge ui-count waiting" aria-hidden="true">{waiting}</span>}</button>; })}
  </div>{computers.length > 1 && menu}</>;
}

export function Topbar({ explorer, onToggleExplorer }: { explorer: boolean; onToggleExplorer: () => void }) {
  const { activeView, setView, rootDirectory, sessions, layoutMode, arrange, addSession } = useWorkspaceStore(useShallow((s) => ({ activeView: s.activeView, setView: s.setView, rootDirectory: s.rootDirectory, sessions: s.sessions, layoutMode: s.layoutMode, arrange: s.arrange, addSession: s.addSession })));
  const chats = useBotChats((state) => state.chats); const bots = useBotStore((state) => state.data.bots);
  const poppedOut = useBotWindow((state) => Boolean(state.child)); const showingBots = activeView === 'bots' || poppedOut;
  // The Bots page watches its own list. Elsewhere listen for changes without reading the teams' conversations.
  useEffect(() => {
    if (showingBots || !window.codingHub) return;
    void refreshBots();
    return window.codingHub.onBotsChanged?.(() => void refreshBots());
  }, [showingBots]);
  const waiting = botAttention(bots, Object.values(chats), sessions);
  const botNotice = waiting.length ? (waiting.length === 1 ? waiting[0] + ' needs you' : waiting.length + ' bots need you — ' + waiting.join(', ')) : undefined;
  const badge = botNotice && <span className="tr-bot-attention" aria-hidden="true"><BellRing size={14} />{waiting.length}</span>;
  /** The Round Table setup panel, opened by the two Round Table items; it outlives the menu that opened it. */
  const [setup, setSetup] = useState<TableKind | null>(null);
  const linkedComputers = useLinkedStore((state) => state.computers); const computerId = useWorkspaceStore((state) => state.computerId);
  const allProjects = useAllProjects((state) => state.on); const project = projectLabel(rootDirectory, allProjects); const startShown = useStartScreen((state) => state.shown);
  // The project menu lists only the other projects with open channels (the owner's choice of 2026-12-07; the grid shows only
  // the active project's). Recent and other computers' projects are on Projects. Under All projects the open one is listed
  // too, as the one new channels start in (the button names none). Picking a project then only moves new channels there,
  // and All projects itself turns it off (the owner's choice of 2026-12-07; until 1.62.0 picking a project did).
  const worktrees = useWorktrees((state) => state.list);
  const withChannels = otherProjects(channelsOf(sessions), rootDirectory, worktrees, allProjects);
  const recentItems = projectMenuItems(withChannels, rootDirectory, allProjects);
  const toItems = (views: { view: NavigationView; label: string; icon: LucideIcon }[]): MenuItem[] => views.map(({ view, label, icon: Icon }) => ({ label, ...(view === 'bots' && botNotice ? { detail: botNotice } : {}), icon: <Icon size={16} aria-hidden="true" />, current: activeView === view, onSelect: () => setView(view) }));
  const advanced = useAdvanced();
  const activity = ACTIVITY_VIEWS.find((item) => item.view === activeView);
  const narrowTab = PRIMARY_VIEWS.find((item) => item.narrow && item.view === activeView);
  const settingsActive = isSettingsView(activeView);
  // Each channel is its own CLI process; past four, say so where the next one is added.
  // On a linked computer's tab, + Channel adds the channel on that computer, a chat too (Claude Code, Codex and Gemini).
  // The order is the person's: Terminal, Claude Code, Codex, Gemini, the agents they added, then Round Table (on the phone
  // too). Since 1.43.0 each agent is one row with CLI and Chat, and Round Table one row with Discussion and Hierarchy.
  const other = activeView === 'computer' ? linkedComputers.find((item) => item.id === computerId) : undefined;
  // The tiles of the plugins that are on (docs/plugins.md), read again when the view changes (after Skills & plugins).
  const [tiles, setTiles] = useState<{ plugin: string; tile: string; title: string; name: string }[]>([]);
  // The custom agents turned on here (docs/custom-agents.md), read again the same way (after Settings → Agents).
  const agents = useAgentStore((state) => state.agents).filter((agent) => agent.active); const use = useEngineUse();
  useEffect(() => { void refreshAgents(); }, [activeView]);
  // On another computer's tab, its own agents (1.40 there and later), read when the tab opens or it connects again.
  const otherAgents = useLinkedStore((state) => other ? state.agents[other.id] : undefined) ?? [];
  useEffect(() => { if (other?.connected) { void refreshLinkedAgents(other.id); void refreshLinkedProjects(other.id); } }, [other?.id, other?.connected]);
  // Its projects, and the folder chosen for the channels added there: its tab's own picker, beside + Channel (nothing when that Trace lists none).
  const theirProjects = useLinkedStore((state) => other ? state.projects[other.id] : undefined) ?? []; const otherFolder = useLinkedStore((state) => other ? state.folder[other.id] : undefined);
  const chosenProject = theirProjects.find((project) => project.directory === otherFolder) ?? theirProjects.find((project) => project.open);
  useEffect(() => { void workbench<PluginData>({ action: 'plugin-list' }).then((data) => setTiles(data.plugins.filter((plugin) => plugin.enabled && !plugin.problem).flatMap((plugin) => plugin.tiles.map((tile) => ({ plugin: plugin.id, tile: tile.id, title: tile.title, name: plugin.name }))))).catch(() => setTiles([])); }, [activeView]);
  const addPluginTile = useWorkspaceStore((state) => state.addPluginTile);
  const channelMenu: MenuItem[] = other
    ? [channelItem('shell', () => void addLinkedChannel(other.id, 'shell')),
      // Each agent as a terminal or a chat there, as on this computer; its chat is drawn on this tab.
      ...(['claude', 'codex', 'gemini'] as const).map((engine) => channelRow(channelItem(engine, () => void addLinkedChannel(other.id, engine)),
        agentChoices(CHANNEL_KINDS[engine].label, CHANNEL_KINDS[`${engine}Chat`].label, () => void addLinkedChannel(other.id, engine), () => void addLinkedChannel(other.id, engine, undefined, true)), AGENT_DETAIL[engine])),
      // This tab does not draw a custom agent's chat yet, so an agent that is a chat only is not offered here.
      ...otherAgents.filter((agent) => !agent.chatOnly).map((agent): MenuItem => ({ label: agent.name, icon: <span className="ui-avatar small custom" style={{ '--tone': agent.color } as CSSProperties} aria-hidden="true">{agent.initials}</span>, onSelect: () => void addLinkedChannel(other.id, 'custom', agent.id) }))]
    : [...waitingItems(channelsOf(sessions)), { ...channelItem('shell', () => addSession('shell')), detail: 'Your own shell, no agent' },
      // Each agent in its terminal (CLI) or as a chat (1.39.0): the same CLI, its conversation in Trace's own view.
      // Only the engines used on this computer (Settings → Agents).
      ...BUILT_IN_ENGINES.filter((engine) => use[engine]).map((engine) => channelRow(channelItem(engine, () => addSession(engine)),
        agentChoices(CHANNEL_KINDS[engine].label, CHANNEL_KINDS[`${engine}Chat`].label, () => addSession(engine), () => useWorkspaceStore.getState().addChatSession(engine)), AGENT_DETAIL[engine])),
      // The agents added on the Agents page; one that speaks ACP comes as a chat too (custom agents, phase 2).
      ...agents.map((agent): MenuItem => { const item: MenuItem = { label: agent.look.name, icon: <EngineAvatar engine="custom" agentId={agent.id} />, onSelect: () => addSession('custom', undefined, { id: agent.id, name: agent.look.name }) };
        // A chat only (its program is the ACP server itself): no CLI to offer.
        if (agent.look.chatOnly) return { ...item, label: `${agent.look.name} chat`, onSelect: () => useWorkspaceStore.getState().addChatSession('custom', { id: agent.id, name: agent.look.name }) };
        return agent.look.chat ? channelRow(item, agentChoices(agent.look.name, `${agent.look.name} chat`, item.onSelect, () => useWorkspaceStore.getState().addChatSession('custom', { id: agent.id, name: agent.look.name }))) : item; }),
      // A table is at least two agents, each a channel's worth of the eight: offered while two places are free. The panel opens with that kind's built-in (or last-used) table.
      ...(seatRoom() >= 2 ? [channelRow(channelItem('table', () => setSetup('discussion')), [{ label: 'Discuss', name: `${CHANNEL_KINDS.table.label}: discuss`, title: 'Round Table discussion: the agents talk your question over in rounds, then one makes the changes', onSelect: () => setSetup('discussion') }, { label: 'Plan and build', name: `${CHANNEL_KINDS.table.label}: plan and build`, title: 'Round Table hierarchy: one agent plans, you approve the plan, others build and review it', onSelect: () => setSetup('hierarchy') }], 'Two or more agents on one question')] : []),
      ...tiles.map((item): MenuItem => ({ label: `${item.title} (${item.name})`, icon: <span className="ui-avatar small shell" aria-hidden="true"><Puzzle /></span>, onSelect: () => addPluginTile({ id: item.plugin, tile: item.tile }, item.title) }))];
  return <header className="tr-topbar">
    <Wordmark />
    {/* A secondary button with a folder mark; the chosen tab beside it takes the accent (shell.css). */}
    {project
      ? <MenuButton className="tr-project" buttonClassName="quiet-button" ariaLabel={`Project ${project}`} label={<><Folder className="tr-project-icon" size={16} aria-hidden="true" /><span className="tr-project-name" title={allProjects ? `New channels open in ${rootDirectory}` : rootDirectory ?? undefined}>{project}</span></>} items={[...recentItems, { label: 'Change project', icon: <FolderOpen size={16} aria-hidden="true" />, onSelect: () => void openProjectFolder() }, { label: 'Manage projects', icon: <FolderCog size={16} aria-hidden="true" />, onSelect: () => setView('projects') }]} />
      // No project open: Open project, and beside it the project menu's other ways in (its projects, Manage projects), so Projects stays reachable.
      // On the start screen its own Open project is the way in, so the bar names no second one: the menu holds the others.
      : startShown ? <MenuButton className="tr-project" buttonClassName="quiet-button" ariaLabel="No project: project choices" label={<><Folder className="tr-project-icon" size={16} aria-hidden="true" /><span className="tr-project-name">No project</span></>} items={[...recentItems, { label: 'Open project', icon: <FolderOpen size={16} aria-hidden="true" />, onSelect: () => void openProjectFolder() }, { label: 'Manage projects', icon: <FolderCog size={16} aria-hidden="true" />, onSelect: () => setView('projects') }]} />
      : <div className="tr-project tr-project-split"><button className="quiet-button" onClick={() => void openProjectFolder()}><Folder className="tr-project-icon" size={16} aria-hidden="true" />Open project</button>
        <MenuButton className="tr-project-more" buttonClassName="icon-button" ariaLabel="Project choices" label={<span className="tr-sr-only">Project choices</span>} items={[...recentItems, { label: 'Manage projects', icon: <FolderCog size={16} aria-hidden="true" />, onSelect: () => setView('projects') }]} /></div>}
    <nav className="tr-tabs" aria-label="Main views">
      {PRIMARY_VIEWS.map(({ view, label, narrow }) => <button key={view} className={`${activeView === view ? 'active' : ''} ${narrow ? 'tr-narrow-out' : ''}`} aria-current={activeView === view ? 'page' : undefined} title={view === 'bots' ? botNotice : undefined} onClick={() => setView(view)}>{label}{view === 'bots' && badge}</button>)}
    </nav>
    {/* The name starts with the words shown, the view it is on, so a voice command that says them finds it (WCAG 2.5.3; audit F8), and it is the current page while it shows one. */}
    <MenuButton className="tr-activity" ariaLabel={activity ? `${activity.label}, Activity views` : 'Activity views'} active={Boolean(activity)} current={Boolean(activity)} label={<span className="tr-menu-label">{activity?.label ?? 'Activity'}</span>} items={toItems(shownViews(ACTIVITY_VIEWS, advanced))} />
    {/* A narrow window: Files, Tasks and Bots leave the tab row for this menu, and Activity's views join them. */}
    <MenuButton className="tr-more" ariaLabel={narrowTab || activity ? `${(narrowTab ?? activity)!.label}, More views` : 'More views'} active={Boolean(narrowTab || activity)} current={Boolean(narrowTab || activity)} title={botNotice} label={<><span className="tr-menu-label">{narrowTab?.label ?? activity?.label ?? 'More'}</span>{badge}</>}
      items={toItems([...PRIMARY_VIEWS.flatMap(({ view, label, narrow }) => narrow ? [{ view, label, icon: narrow }] : []), ...shownViews(ACTIVITY_VIEWS, advanced)])} />
    <span className="tr-spacer" />
    {activeView === 'workspace' && <StartOrderButton />}
    {/* Show explorer and the three arrangements, in one control (the owner's top bar of 2026-12-09: four buttons crowded the right). */}
    {activeView === 'workspace' && <MenuButton className="tr-layout" ariaLabel="Layout" title="Layout: explorer and arrangement" label={(() => { const Icon = ARRANGEMENTS.find((item) => item.mode === layoutMode)?.icon ?? Grid2X2; return <Icon size={16} aria-hidden="true" />; })()}
      items={[{ label: 'Show explorer', icon: <PanelLeft size={16} aria-hidden="true" />, role: 'menuitemcheckbox', checked: explorer, onSelect: onToggleExplorer },
        ...ARRANGEMENTS.map(({ mode, icon: Icon, label }): MenuItem => ({ label, icon: <Icon size={16} aria-hidden="true" />, role: 'menuitemradio', checked: layoutMode === mode, onSelect: () => arrange(mode) }))]} />}
    <Computers computers={linkedComputers.filter((computer) => computer.linked)} current={activeView === 'computer' ? computerId : null} />
    <CommandMenu />
    <button className="tr-icon icon-button" aria-label="Open help" title="Help & AI guide (F1), with the keyboard shortcuts" onClick={() => setView('help')}><CircleHelp size={16} /></button>
    {/* One Settings since 1.65: Agent setup's pages are its sections (src/components/settings). */}
    <button className={`tr-menu-button tr-settings-entry ${settingsActive ? 'active' : ''}`} aria-label="Settings" title="Settings" aria-current={settingsActive ? 'page' : undefined} onClick={() => setView('settings')}><Settings2 size={16} aria-hidden="true" /><span className="tr-wide-label">Settings</span></button>
    {setup && <Suspense fallback={null}><TableSetup mode={{ type: 'new', table: setup }} onFailure={tableFailed} onClose={() => { setSetup(null); document.querySelector<HTMLElement>('.tr-new-channel .tr-menu-button')?.focus(); }} /></Suspense>}
    {other && theirProjects.length > 0 && <MenuButton className="tr-project" buttonClassName="quiet-button" ariaLabel={`Folder for new channels on ${other.name}${chosenProject ? `: ${chosenProject.name}` : ''}`} title={chosenProject?.directory} disabled={!other.connected}
      label={<><Folder className="tr-project-icon" size={16} aria-hidden="true" /><span className="tr-project-name">{chosenProject?.name ?? 'Folder'}</span></>}
      items={theirProjects.map((project): MenuItem => ({ label: project.name, detail: `${project.directory}${project.open ? ' · open project' : ''}`, role: 'menuitemradio', checked: project.directory === chosenProject?.directory, onSelect: () => useLinkedStore.setState((state) => ({ folder: { ...state.folder, [other.id]: project.directory } })) }))} />}
    <MenuButton className="tr-new-channel" buttonClassName="button primary" ariaLabel="New channel" title={!other && sessions.length >= MAX_CHANNELS ? channelsFullNote(sessions) ?? undefined : undefined} disabled={other ? !other.connected || other.channels.length >= MAX_CHANNELS : sessions.length >= MAX_CHANNELS} label={<><Plus size={16} aria-hidden="true" /><span className="tr-wide-label">Channel</span></>} items={channelMenu} />
  </header>;
}
