import { lazy, Suspense, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, Folder, Network, Plus, Puzzle, UsersRound } from 'lucide-react';
import { workbench } from '../../runtime/workbench';
import type { PluginData } from '../../../shared/plugins';
import { MAX_CHANNELS } from '../../../shared/schemas';
import type { LinkedComputer } from '../../../shared/remote';
import type { TableKind } from '../../../shared/table-seats';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import { seatRoom } from '../../runtime/round-table';
import { makeRoom, useRoom } from '../../runtime/finish-channel';
import { addLinkedChannel, refreshLinkedAgents, refreshLinkedProjects, useLinkedStore } from '../../state/linked-store';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';
import { refreshAgents, useAgentStore } from '../../state/agent-store';
import { useEngineUse } from '../../state/engine-use';
import { addIn } from '../../state/sidebar';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { EngineAvatar } from '../tile/EngineAvatar';
import { MenuButton, type MenuChoice, type MenuItem } from './MenuButton';
/** Round Table's setup panel, fetched when it is first opened (audit 1.72 A11). */
const TableSetup = lazy(() => import('../chat/TableSetup').then((module) => ({ default: module.TableSetup })));

/** What the menu adds, each with its avatar: an engine's is the one its tile shows. */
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
/** Each agent's line under its name (audit 1.72: only Terminal and Round Table said what they were). */
const AGENT_DETAIL: Record<(typeof BUILT_IN_ENGINES)[number], string> = { claude: 'Anthropic’s coding agent', codex: 'OpenAI’s coding agent', gemini: 'Google’s coding agent' };

/**
 * A Round Table that could not open: the error goes on its tile (the newest channel). Marked a failed launch only when
 * that channel is not running: the Claude chat that did start keeps its Stop, so it is never hidden while it runs.
 */
function tableFailed(error: string) {
  const tile = channelsOf(useWorkspaceStore.getState().sessions).at(-1); if (!tile) return;
  useWorkspaceStore.getState().setSessionError(tile.id, error, tile.status !== 'running' && tile.status !== 'starting');
}
/**
 * The other ways to start a channel, beside New channel: a plain terminal, each agent in its own terminal or an empty
 * chat, the agents added on the Agents page, a Round Table, and plugins' tiles. `directory`: the project they start in.
 */
export function ChannelMenu({ directory, className = '', buttonClassName = 'icon-button' }: { directory: string | null; className?: string; buttonClassName?: string }) {
  const full = !useRoom(); const view = useWorkspaceStore((state) => state.activeView);
  /** The Round Table setup panel, opened by the two Round Table items; it outlives the menu that opened it. */
  const [setup, setSetup] = useState<TableKind | null>(null);
  // The tiles of the plugins that are on (docs/plugins.md) and the custom agents turned on here (docs/custom-agents.md), read again when the view changes (after Settings).
  const [tiles, setTiles] = useState<{ plugin: string; tile: string; title: string; name: string }[]>([]);
  const agents = useAgentStore((state) => state.agents).filter((agent) => agent.active); const use = useEngineUse();
  useEffect(() => { void refreshAgents(); void workbench<PluginData>({ action: 'plugin-list' }).then((data) => setTiles(data.plugins.filter((plugin) => plugin.enabled && !plugin.problem).flatMap((plugin) => plugin.tiles.map((tile) => ({ plugin: plugin.id, tile: tile.id, title: tile.title, name: plugin.name }))))).catch(() => setTiles([])); }, [view]);
  const store = useWorkspaceStore.getState; const add = (channel: () => void) => { if (makeRoom()) addIn(directory, channel); }; const terminal = (...args: Parameters<ReturnType<typeof store>['addSession']>) => () => { add(() => store().addSession(...args)); };
  const chat = (...args: Parameters<ReturnType<typeof store>['addChatSession']>) => () => { add(() => store().addChatSession(...args)); };
  const items: MenuItem[] = [{ ...channelItem('shell', terminal('shell')), detail: 'Your own shell, no agent' },
    // Only the engines used on this computer (Settings → Agents).
    ...BUILT_IN_ENGINES.filter((engine) => use[engine]).map((engine) => channelRow(channelItem(engine, terminal(engine)), agentChoices(CHANNEL_KINDS[engine].label, CHANNEL_KINDS[`${engine}Chat`].label, terminal(engine), chat(engine)), AGENT_DETAIL[engine])),
    ...agents.map((agent): MenuItem => { const named = { id: agent.id, name: agent.look.name }; const item: MenuItem = { label: named.name, icon: <EngineAvatar engine="custom" agentId={agent.id} />, onSelect: terminal('custom', undefined, named) };
      // A chat only (its program is the ACP server itself): no CLI to offer.
      if (agent.look.chatOnly) return { ...item, label: `${named.name} chat`, onSelect: chat('custom', named) };
      return agent.look.chat ? channelRow(item, agentChoices(named.name, `${named.name} chat`, item.onSelect, chat('custom', named))) : item; }),
    // A table is at least two agents, each taking a place of its own: offered while two places are free. The panel opens with that kind's built-in (or last-used) table.
    ...(seatRoom() >= 2 ? [channelRow(channelItem('table', () => setSetup('discussion')), [{ label: 'Discuss', name: `${CHANNEL_KINDS.table.label}: discuss`, title: 'Round Table discussion: the agents talk your question over in rounds, then one makes the changes', onSelect: () => setSetup('discussion') }, { label: 'Plan and build', name: `${CHANNEL_KINDS.table.label}: plan and build`, title: 'Round Table hierarchy: one agent plans, you approve the plan, others build and review it', onSelect: () => setSetup('hierarchy') }], 'Two or more agents on one question')] : []),
    ...tiles.map((item): MenuItem => ({ label: `${item.title} (${item.name})`, icon: <span className="ui-avatar small shell" aria-hidden="true"><Puzzle /></span>, onSelect: () => { add(() => store().addPluginTile({ id: item.plugin, tile: item.tile }, item.title)); } }))];
  return <>
    <MenuButton className={`tr-channel-menu ${className}`} buttonClassName={buttonClassName} bare ariaLabel="Other ways to start a channel" title={full ? `All ${MAX_CHANNELS} places are taken. Close a channel, or mark one finished.` : 'A plain terminal, an agent’s own terminal, or a Round Table'} disabled={full} label={<ChevronDown size={16} aria-hidden="true" />} items={items} />
    {setup && <Suspense fallback={null}><TableSetup mode={{ type: 'new', table: setup }} directory={directory} onFailure={tableFailed} onClose={() => { setSetup(null); document.querySelector<HTMLElement>('.tr-channel-menu .tr-menu-button')?.focus(); }} /></Suspense>}
  </>;
}

/** On a linked computer's page: the folder its new channels work in, and + Channel, which adds one there. */
export function LinkedChannelMenu({ computer }: { computer: LinkedComputer }): ReactNode {
  // Its own agents (1.40 there and later) and its projects, read when the page opens or it connects again.
  const agents = useLinkedStore((state) => state.agents[computer.id]) ?? []; const projects = useLinkedStore((state) => state.projects[computer.id]) ?? []; const folder = useLinkedStore((state) => state.folder[computer.id]);
  useEffect(() => { if (computer.connected) { void refreshLinkedAgents(computer.id); void refreshLinkedProjects(computer.id); } }, [computer.id, computer.connected]);
  const chosen = projects.find((project) => project.directory === folder) ?? projects.find((project) => project.open);
  const items: MenuItem[] = [channelItem('shell', () => void addLinkedChannel(computer.id, 'shell')),
    // Each agent as a terminal or a chat there, as on this computer; its chat is drawn on this page.
    ...BUILT_IN_ENGINES.map((engine) => channelRow(channelItem(engine, () => void addLinkedChannel(computer.id, engine)), agentChoices(CHANNEL_KINDS[engine].label, CHANNEL_KINDS[`${engine}Chat`].label, () => void addLinkedChannel(computer.id, engine), () => void addLinkedChannel(computer.id, engine, undefined, true)), AGENT_DETAIL[engine])),
    // An agent that is a chat only (Strata) is added as one: this page draws a custom agent's chat (1.86).
    ...agents.map((agent): MenuItem => ({ label: agent.chatOnly ? `${agent.name} chat` : agent.name, icon: <span className="ui-avatar small custom" style={{ '--tone': agent.color } as CSSProperties} aria-hidden="true">{agent.initials}</span>, onSelect: () => void addLinkedChannel(computer.id, 'custom', agent.id, agent.chatOnly) }))];
  return <>
    {projects.length > 0 && <MenuButton className="tr-project" buttonClassName="quiet-button" ariaLabel={`Folder for new channels on ${computer.name}${chosen ? `: ${chosen.name}` : ''}`} title={chosen?.directory} disabled={!computer.connected}
      label={<><Folder className="tr-project-icon" size={16} aria-hidden="true" /><span className="tr-project-name">{chosen?.name ?? 'Folder'}</span></>}
      items={projects.map((project): MenuItem => ({ label: project.name, detail: `${project.directory}${project.open ? ' · open project' : ''}`, role: 'menuitemradio', checked: project.directory === chosen?.directory, onSelect: () => useLinkedStore.setState((state) => ({ folder: { ...state.folder, [computer.id]: project.directory } })) }))} />}
    <MenuButton className="tr-linked-channel" buttonClassName="button primary" ariaLabel={`New channel on ${computer.name}`} disabled={!computer.connected || computer.channels.filter((channel) => !channel.finished).length >= MAX_CHANNELS} label={<><Plus size={16} aria-hidden="true" /><span>Channel</span></>} items={items} />
  </>;
}
