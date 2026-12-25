import { MAX_CHANNELS } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { showNotice } from '../state/page-notice';
import { showNew, openChannel, useSidebar } from '../state/sidebar';
import { channelsFullNote, useWorkspaceStore } from '../state/workspace-store';
import { removeChannel, settled, startSession, stopSession } from './use-native-host';

const sessionOf = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);
/** Finished channels that can be closed to make room, the oldest first. One that leads a Round Table is left: closing it would take its seats and findings along unasked. */
export const closable = (sessions: readonly Session[], finished: readonly string[]) => finished.filter((id) => { const session = sessions.find((item) => item.id === id); return session && !session.roundTable && session.status !== 'running' && session.status !== 'starting'; });
/** The places a new channel or a Round Table's seats can have, counting the finished channels that would give theirs up. */
export const placesLeft = (sessions: readonly Session[], finished: readonly string[]) => Math.max(0, MAX_CHANNELS - sessions.length) + closable(sessions, finished).length;
export const placesNow = () => placesLeft(useWorkspaceStore.getState().sessions, useSidebar.getState().finished);
/** Whether a new channel has a place, kept current for a button that adds one. */
export function useRoom() { const finished = useSidebar((state) => state.finished); return useWorkspaceStore((state) => placesLeft(state.sessions, finished) > 0); }
/**
 * Makes a place for a new channel, or `places` for a Round Table's seats: with too few free, the channels finished longest
 * ago close. Their conversations stay in Session history, which can resume them. Everything that adds a channel asks here
 * first: a phone, another computer, a bot and a routine too. `keep`: a channel the new one is made from. False, with
 * nothing closed, when there are too few.
 */
export function makeRoom(places = 1, keep?: string): boolean {
  const { sessions } = useWorkspaceStore.getState(); const short = sessions.length + places - MAX_CHANNELS; if (short <= 0) return true;
  const given = closable(sessions, useSidebar.getState().finished).filter((id) => id !== keep); if (given.length < short) return false;
  // Already stopped, and leading no Round Table: nothing to wait for or to save.
  for (const id of given.slice(0, short)) removeChannel(id);
  return useWorkspaceStore.getState().sessions.length + places <= MAX_CHANNELS;
}
/** Makes a place for one channel; why there is none, or null. */
export const roomNote = (keep?: string) => makeRoom(1, keep) ? null : channelsFullNote(useWorkspaceStore.getState().sessions);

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
