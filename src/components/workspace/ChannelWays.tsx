import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Puzzle, UsersRound } from 'lucide-react';
import { BUILT_IN_ENGINES } from '../../../shared/engine-use';
import type { PluginData } from '../../../shared/plugins';
import { MAX_CHANNELS } from '../../../shared/schemas';
import type { LinkedComputer } from '../../../shared/remote';
import type { TableKind } from '../../../shared/table-seats';
import { makeRoom, useRoom } from '../../runtime/finish-channel';
import { openTerminal, useNewChannel } from '../../runtime/new-channel';
import { seatRoom } from '../../runtime/round-table';
import { workbench } from '../../runtime/workbench';
import { useAgentStore } from '../../state/agent-store';
import { useEngineUse } from '../../state/engine-use';
import { addLinkedChannel, refreshLinkedAgents, useLinkedStore } from '../../state/linked-store';
import { addIn, stageNow, useSidebar } from '../../state/sidebar';
import { channelsOf, useWorkspaceStore } from '../../state/workspace-store';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { EngineAvatar } from '../tile/EngineAvatar';
/** Round Table's setup panel, fetched when it is first opened (audit 1.72 A11). */
const TableSetup = lazy(() => import('../chat/TableSetup').then((module) => ({ default: module.TableSetup })));

/** One way to start a channel: pressed, it opens. */
interface Way { key: string; label: string; detail: string; icon: ReactNode; open: () => void }
const mark = (engine: keyof typeof ENGINE_ICONS) => { const Icon = ENGINE_ICONS[engine]; return <span className={`ui-avatar small ${engine}`} aria-hidden="true"><Icon /></span>; };
const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const; const AGENT = 'In its own terminal screen';

/** The rows, and under them where it opens (`children`: the start screen's choices of computer and project). */
function Ways({ label, ways, disabled, note, children }: { label: string; ways: Way[]; disabled: boolean; /** What one press does, or why there is none. */ note: string; children: ReactNode }) {
  return <><div className="tr-new-ways" role="group" aria-label={label}>{ways.map((way) => <button key={way.key} type="button" disabled={disabled} onClick={way.open}>{way.icon}<span><strong>{way.label}</strong><small>{way.detail}</small></span><ChevronRight size={16} aria-hidden="true" /></button>)}
    <div className="tr-new-foot"><div className="tr-new-picks">{children}</div></div></div><div className="tr-new-hint"><span>{note}</span></div></>;
}
const FULL = `All ${MAX_CHANNELS} places are taken. Close a channel, or mark one finished.`;

/** The start screen's Terminal: your own shell, each agent in its own screen (the CLI), the added agents that have one, and plugins' tiles. `there`: the other computer it opens on. */
export function TerminalWays({ directory, there, children }: { directory: string | null; there?: LinkedComputer; children: ReactNode }) {
  const room = useRoom(); const use = useEngineUse(); const agents = useAgentStore((state) => state.agents).filter((agent) => agent.active && !agent.look.chatOnly);
  const theirs = useLinkedStore((state) => there ? state.agents[there.id] : undefined)?.filter((agent) => !agent.chatOnly) ?? [];
  const [tiles, setTiles] = useState<{ plugin: string; tile: string; title: string; name: string }[]>([]);
  useEffect(() => { void workbench<PluginData>({ action: 'plugin-list' }).then((data) => setTiles(data.plugins.filter((plugin) => plugin.enabled && !plugin.problem).flatMap((plugin) => plugin.tiles.map((tile) => ({ plugin: plugin.id, tile: tile.id, title: tile.title, name: plugin.name }))))).catch(() => setTiles([])); }, []);
  useEffect(() => { if (there?.connected) void refreshLinkedAgents(there.id); }, [there?.id, there?.connected]);
  if (there) {
    // Its page says why one could not be added, so it is shown first.
    const add = (...args: [Parameters<typeof addLinkedChannel>[1], string?]) => () => { useSidebar.setState({ elsewhere: null }); useWorkspaceStore.setState({ computerId: there.id, activeView: 'computer' }); void addLinkedChannel(there.id, ...args); };
    const full = there.channels.filter((channel) => !channel.finished).length >= MAX_CHANNELS;
    return <Ways label="Terminals" disabled={!there.connected || full} note={!there.connected ? `${there.name} is not connected.` : full ? `All ${MAX_CHANNELS} places on ${there.name} are taken.` : `It opens on ${there.name}’s page, where you start it.`} ways={[
      { key: 'shell', label: 'Plain terminal', detail: 'A shell, no agent', icon: mark('shell'), open: add('shell') },
      ...BUILT_IN_ENGINES.map((engine): Way => ({ key: engine, label: NAMES[engine], detail: AGENT, icon: mark(engine), open: add(engine) })),
      ...theirs.map((agent): Way => ({ key: agent.id, label: agent.name, detail: AGENT, icon: <span className="ui-avatar small custom" aria-hidden="true">{agent.initials}</span>, open: add('custom', agent.id) }))]}>{children}</Ways>;
  }
  const add = (channel: () => void) => () => { if (makeRoom()) addIn(directory, channel); }; const store = useWorkspaceStore.getState;
  return <Ways label="Terminals" disabled={!room} note={room ? 'A plain terminal starts at once. An agent opens with its settings and a Start button.' : FULL} ways={[
    { key: 'shell', label: 'Plain terminal', detail: 'Your own shell, no agent', icon: mark('shell'), open: () => void openTerminal(directory) },
    // Only the engines used on this computer (Settings → Agents).
    ...BUILT_IN_ENGINES.filter((engine) => use[engine]).map((engine): Way => ({ key: engine, label: NAMES[engine], detail: AGENT, icon: mark(engine), open: add(() => store().addSession(engine)) })),
    ...agents.map((agent): Way => ({ key: agent.id, label: agent.look.name, detail: AGENT, icon: <EngineAvatar engine="custom" agentId={agent.id} />, open: add(() => store().addSession('custom', undefined, { id: agent.id, name: agent.look.name })) })),
    ...tiles.map((item): Way => ({ key: `${item.plugin}:${item.tile}`, label: item.title, detail: `From the ${item.name} plugin`, icon: <span className="ui-avatar small shell" aria-hidden="true"><Puzzle /></span>, open: add(() => store().addPluginTile({ id: item.plugin, tile: item.tile }, item.title)) }))]}>{children}</Ways>;
}

/**
 * A Round Table that could not open says why on the start screen while that is still shown, else on its tile (the newest
 * channel). Marked a failed launch only when that channel is not running: the chat that did start keeps its Stop.
 */
function tableFailed(error: string) {
  if (stageNow().kind === 'new') { useNewChannel.setState({ error }); return; }
  const tile = channelsOf(useWorkspaceStore.getState().sessions).at(-1); if (!tile) return;
  useWorkspaceStore.getState().setSessionError(tile.id, error, tile.status !== 'running' && tile.status !== 'starting');
}
/** The start screen's Round Table: its two kinds, each opening the setup panel with that kind's built-in (or last-used) table. */
export function TableWays({ directory, there, children }: { directory: string | null; there?: LinkedComputer; children: ReactNode }) {
  useRoom(); const [setup, setSetup] = useState<TableKind | null>(null); const from = useRef<HTMLElement | null>(null);
  const open = (kind: TableKind) => () => { from.current = document.activeElement as HTMLElement | null; useNewChannel.setState({ error: '' }); setSetup(kind); }; const icon = <span className="ui-avatar small you" aria-hidden="true"><UsersRound /></span>;
  // A table is at least two agents, each taking a place of its own.
  const room = seatRoom() >= 2;
  return <><Ways label="Round Tables" disabled={Boolean(there) || !room} note={there ? 'A Round Table starts on this computer. Choose This computer above.' : room ? 'Next you choose who takes part.' : `A Round Table needs two free places of Trace’s ${MAX_CHANNELS}. Close a channel, or mark one finished.`} ways={[
    { key: 'discussion', label: 'Discuss', detail: 'The agents talk your question over in rounds, then one makes the changes', icon, open: open('discussion') },
    { key: 'hierarchy', label: 'Plan and build', detail: 'One agent plans, you approve the plan, others build and review it', icon, open: open('hierarchy') }]}>{children}</Ways>
    {setup && <Suspense fallback={null}><TableSetup mode={{ type: 'new', table: setup }} directory={directory} onFailure={tableFailed} onClose={() => { setSetup(null); from.current?.focus(); }} /></Suspense>}</>;
}
