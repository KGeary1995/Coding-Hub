import { MAX_CHANNELS } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { showNotice } from '../state/page-notice';
import { showNew, openChannel, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';
import { closeChannel, settled, startSession, stopSession } from './use-native-host';

const sessionOf = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);
/** Finished channels that can be closed to make room, the oldest first. One that leads a Round Table is left: closing it would take its seats and findings along unasked. */
export const closable = (sessions: readonly Session[], finished: readonly string[]) => finished.filter((id) => { const session = sessions.find((item) => item.id === id); return session && !session.roundTable && session.status !== 'running' && session.status !== 'starting'; });
/** Whether a new channel has a place, counting the finished channels that would give theirs up. */
export const hasRoom = (sessions: readonly Session[], finished: readonly string[]) => sessions.length < MAX_CHANNELS || closable(sessions, finished).length > 0;
/**
 * Makes a place for a new channel: with every one taken, the channel finished longest ago closes. Its conversation stays
 * in Session history, which can resume it. False when there is none to close.
 */
export async function makeRoom(): Promise<boolean> {
  while (useWorkspaceStore.getState().sessions.length >= MAX_CHANNELS) {
    const [oldest] = closable(useWorkspaceStore.getState().sessions, useSidebar.getState().finished);
    if (!oldest || !(await closeChannel(oldest))) return false;
  }
  return true;
}

/**
 * Marks a channel finished: it stops, and moves under its project's finished ones. A message or a start brings it back
 * (sidebar.ts), and Undo at once. `name`: what the notice calls it. Whether it was marked.
 */
export async function finishChannel(id: string, name: string): Promise<boolean> {
  const session = sessionOf(id); if (!session) return false; const ran = session.status === 'running';
  if (session.status === 'starting') { showNotice('That channel is still starting. Mark it finished once it runs.'); return false; }
  if (ran) { if (!(await stopSession(id))) { showNotice(`“${name}” could not be stopped, so it stays open.`); return false; } await settled([id]); }
  if (sessionOf(id)?.status === 'running' || !sessionOf(id)) return false;
  const large = useWorkspaceStore.getState().focusedSessionId === id;
  useSidebar.setState((state) => ({ finished: [...state.finished.filter((item) => item !== id), id] }));
  // From the grid, or a large channel opened from it, back to the grid; else to the start of the next one.
  if (large && useWorkspaceStore.getState().activeView === 'workspace') { if (useSidebar.getState().grid) useWorkspaceStore.setState({ focusedSessionId: null }); else showNew(); }
  showNotice(`“${name}” is finished.`, { undo: () => { reopenChannel(id); if (large) openChannel(id); if (ran) void startSession(id); } });
  return true;
}
/** Takes the mark off; the channel stays stopped until it is started or written to. */
export const reopenChannel = (id: string) => useSidebar.setState((state) => ({ finished: state.finished.filter((item) => item !== id) }));
