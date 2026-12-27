import { create } from 'zustand';
import type { Session } from '../../shared/types';
import { channelName, sessionTopic, terminalTitle } from '../../shared/channel-name';
import { useWorkspaceStore } from './workspace-store';

/** The latest title each channel's CLI gave its terminal, kept for the run (see sessionTopic). */
export const useTitleStore = create<{ titles: Record<string, string> }>(() => ({ titles: {} }));
export function setTerminalTitle(sessionId: string, raw: string) {
  // CLIs animate a spinner in front of their title many times a second while working; only a change in the words
  // themselves is stored, so a busy channel does not redraw its tile on every frame.
  const title = terminalTitle(raw);
  if (useTitleStore.getState().titles[sessionId] === title) return;
  useTitleStore.setState((state) => ({ titles: { ...state.titles, [sessionId]: title } }));
}
export function clearTerminalTitle(sessionId: string) {
  if (!(sessionId in useTitleStore.getState().titles)) return;
  useTitleStore.setState((state) => { const titles = { ...state.titles }; delete titles[sessionId]; return { titles }; });
}

/** Gives a channel a name (one the person typed: `nameChannel`, sidebar.ts); the workspace is left alone when it has it already. */
export function renameChannel(id: string, title: string) { if (useWorkspaceStore.getState().sessions.some((session) => session.id === id && session.title !== title)) useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, title } : session) })); }

/** The folder a channel works in: where it runs, else where it will start. */
export const channelDirectory = (session: Session, rootDirectory: string | null) => session.runningCwd ?? (session.binding.mode === 'independent' ? session.binding.cwd : rootDirectory);

/**
 * A channel tile's name (its project folder, unless the person named it) and, while running, what it is working on. The tile
 * names its project, as before 1.72 (the owner's choice): its agent shows in its icon and edge. Notices and menus keep
 * channelNameNow's agent name, which says whose a request is.
 */
export function useChannelName(session: Session) {
  const rootDirectory = useWorkspaceStore((state) => state.rootDirectory);
  const title = useTitleStore((state) => state.titles[session.id]);
  const name = channelName({ engine: session.config.engine, title: session.title, cwd: channelDirectory(session, rootDirectory) });
  const topic = title && session.status === 'running' ? sessionTopic(title, session.config.engine, name) : null;
  return { name, topic };
}
/** The same, outside React (command menu labels and the like). */
export function channelNameNow(session: Session) {
  const { rootDirectory } = useWorkspaceStore.getState();
  return channelName({ engine: session.config.engine, title: session.title, cwd: channelDirectory(session, rootDirectory) }, rootDirectory);
}
