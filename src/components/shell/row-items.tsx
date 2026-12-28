import { ArrowDown, ArrowUp, CircleCheck, CircleX, Copy, FileDiff, Files, FolderOpen, Maximize2, PencilLine, Play, Plus, RotateCcw, Square } from 'lucide-react';
import type { ChannelState } from '../../../shared/channel-state';
import type { ChannelControl, LinkedComputer, RemoteChannel } from '../../../shared/remote';
import type { Session } from '../../../shared/types';
import { finishChannel, makeRoom, reopenChannel } from '../../runtime/finish-channel';
import { refreshLinked } from '../../runtime/linked-terminals';
import { revealProject } from '../../runtime/project-actions';
import { keptBy, removeProject } from '../../runtime/remove-project';
import { closeChannel, startSession, stopSession } from '../../runtime/use-native-host';
import { workbench } from '../../runtime/workbench';
import { showRoot } from '../../state/last-channel';
import { showLinkedChannel } from '../../state/linked-store';
import { showNotice } from '../../state/page-notice';
import { openProject } from '../../state/projects';
import { openChannel, showAdded, showNew, useSidebar, type SidebarGroup } from '../../state/sidebar';
import { channelsOf, useWorkspaceStore, type NavigationView } from '../../state/workspace-store';
import { closeAsks, finishAsks } from '../ConfirmStep';
import type { MenuItem } from './MenuButton';
import type { RowAsk } from './RowMenu';

const icon = (Icon: typeof Play) => <Icon size={16} aria-hidden="true" />;
const KEPT = 'Its conversation stays in Session history';
/** What a channel's tile says of a stop or close that did not work, said here too: the tile may not be on screen. */
const failed = (id: string, text: string) => { const session = useWorkspaceStore.getState().sessions.find((item) => item.id === id); if (session) showNotice(session.error ?? text); };

/** One of this computer's channels: what its tile's controls do, by the same code. `offered`: its engine is on, so it can be duplicated. */
export function channelItems(session: Session, row: { title: string; agent: string; state: ChannelState; marked: boolean; offered: boolean; room: boolean; rename: () => void }, ask: (step: RowAsk) => void): MenuItem[] {
  const { id } = session; const { title, agent, marked } = row; const running = session.status === 'running'; const starting = session.status === 'starting'; const only = channelsOf(useWorkspaceStore.getState().sessions).length <= 1;
  const close = () => void closeChannel(id).then((closed) => { if (!closed) failed(id, `“${title}” could not be closed.`); }); const finish = () => void finishChannel(id, title);
  return [
    { label: 'Open', icon: icon(Maximize2), onSelect: () => openChannel(id) },
    { label: 'Rename', icon: icon(PencilLine), onSelect: row.rename },
    ...(row.offered ? [{ label: 'Duplicate', icon: icon(Copy), disabled: !row.room, onSelect: () => { if (makeRoom(1, id)) showAdded(() => useWorkspaceStore.getState().addSession(session.config.engine, id)); } }] : []),
    running ? { label: 'Stop', icon: icon(Square), onSelect: () => void stopSession(id).then((stopped) => { if (!stopped) failed(id, `“${title}” could not be stopped.`); }) }
      : { label: 'Start', icon: icon(Play), disabled: starting, onSelect: () => void startSession(id) },
    marked ? { label: 'Bring back', icon: icon(RotateCcw), onSelect: () => reopenChannel(id) }
      : { label: 'Mark finished', icon: icon(CircleCheck), disabled: starting, onSelect: () => { if (finishAsks(session, row.state)) ask({ question: `Stop ${agent} and mark “${title}” finished?`, action: 'Stop and finish', run: finish }); else finish(); } },
    { label: 'Close', icon: icon(CircleX), detail: only ? 'Trace keeps at least one channel' : session.config.engine === 'shell' ? undefined : KEPT, disabled: only || starting, onSelect: () => { if (closeAsks(session.status)) ask({ question: `Stop ${agent} and close “${title}”?`, action: 'Stop and close', run: close }); else close(); } },
  ];
}

/** Another computer's channel: what its page here can do. Marking one finished is that computer's own list, and none is duplicated from here. */
export function linkedItems(computer: LinkedComputer, channel: RemoteChannel, row: { title: string; agent: string; rename: () => void }, ask: (step: RowAsk) => void): MenuItem[] {
  const off = !computer.connected; const { running, sessionId } = channel;
  const control = (action: ChannelControl) => void workbench({ action: 'linked-control', id: computer.id, sessionId, control: action }).then(() => refreshLinked()).catch((error: Error) => showNotice(error.message));
  return [
    { label: 'Open', icon: icon(Maximize2), onSelect: () => { useSidebar.setState({ drawer: false }); showLinkedChannel(computer.id, sessionId); } },
    { label: 'Rename', icon: icon(PencilLine), disabled: off, onSelect: row.rename },
    running ? { label: 'Stop', icon: icon(Square), disabled: off, onSelect: () => control('stop') } : { label: 'Start', icon: icon(Play), disabled: off, onSelect: () => control('start') },
    { label: 'Close', icon: icon(CircleX), detail: channel.engine === 'shell' ? undefined : `${KEPT} on ${computer.name}`, disabled: off, onSelect: () => ask({ question: running ? `Stop ${row.agent} and close “${row.title}” on ${computer.name}?` : `Close “${row.title}” on ${computer.name}?`, action: running ? 'Stop and close' : 'Close', run: () => control('close') }) },
  ];
}
/** Gives another computer's channel a new name there. */
export const renameLinked = (computer: string, sessionId: string, title: string) => void workbench({ action: 'linked-change', id: computer, change: { sessionId, title } }).then(() => refreshLinked()).catch((error: Error) => showNotice(error.message));

/** A page at a project's own folder, not at the channel used last. */
function showAt(directory: string, view: NavigationView) { openProject(directory); showRoot(); useSidebar.setState({ drawer: false }); useWorkspaceStore.setState({ reviewSessionId: null }); useWorkspaceStore.getState().setView(view); }
/** Moves a project one place in the sidebar, as dragging it does; none at that end of the list, or alone in it. */
export interface ProjectMoves { up?: () => void; down?: () => void }
/** A project. `next`: the project that opens in its place when it is the open one. */
export function projectItems(group: SidebarGroup & { directory: string }, bots: boolean, cloud: boolean, next: string | null, moves: ProjectMoves, ask: (step: RowAsk) => void): MenuItem[] {
  const { name, directory, channels } = group; const kept = keptBy(channels, bots, channelsOf(useWorkspaceStore.getState().sessions).length, cloud); const remove = () => void removeProject(group, next);
  return [
    { label: 'New channel', icon: icon(Plus), onSelect: () => showNew(directory) },
    { label: 'Changes', icon: icon(FileDiff), onSelect: () => showAt(directory, 'diff') }, { label: 'Files', icon: icon(Files), onSelect: () => showAt(directory, 'files') },
    { label: 'Show folder', icon: icon(FolderOpen), onSelect: () => void revealProject(directory).catch((error: Error) => showNotice(error.message)) },
    ...(moves.up || moves.down ? [{ label: 'Move up', icon: icon(ArrowUp), disabled: !moves.up, onSelect: () => moves.up?.() }, { label: 'Move down', icon: icon(ArrowDown), disabled: !moves.down, onSelect: () => moves.down?.() }] : []),
    { label: 'Remove from sidebar', icon: icon(CircleX), detail: kept ?? 'Its files are not touched', disabled: kept !== null, onSelect: () => { if (channels.length) ask({ question: `Close ${channels.length === 1 ? 'its channel' : `its ${channels.length} channels`} and remove ${name}?`, action: 'Close and remove', run: remove }); else remove(); } },
  ];
}
