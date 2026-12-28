import type { Session } from '../../shared/types';
import { showNotice } from '../state/page-notice';
import { openProject } from '../state/projects';
import { isRoot, useSidebar, type SidebarGroup } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';
import { closeChannel } from './use-native-host';

/** Why a project cannot leave the sidebar yet, or null. `total`: how many channels Trace has; it keeps at least one. */
export function keptBy(channels: readonly Pick<Session, 'status'>[], bots: boolean, total: number, cloud = false): string | null {
  if (channels.some((session) => session.status === 'running' || session.status === 'starting')) return 'Stop its channels first';
  if (bots) return 'Its bots are listed here';
  if (cloud) return 'Its cloud sessions are listed here';
  return channels.length && channels.length >= total ? 'Trace’s only channels are here' : null;
}
/**
 * Takes a project off the sidebar: its stopped channels close (their conversations stay in Session history), and when it
 * is the open one, which the sidebar always lists, `next` opens in its place, or none. Its folder is not touched, and it
 * stays on the Projects page. Undo only when nothing was closed: a closed channel is not put back.
 */
export async function removeProject({ name, directory, channels }: Pick<SidebarGroup, 'name' | 'directory' | 'channels'>, next: string | null): Promise<boolean> {
  for (const { id, title } of channels) if (!(await closeChannel(id))) {
    showNotice(useWorkspaceStore.getState().sessions.find((session) => session.id === id)?.error ?? `“${title}” could not be closed, so ${name} stays.`); return false;
  }
  const { rootDirectory, setRootDirectory } = useWorkspaceStore.getState(); const open = directory !== null && isRoot(directory, rootDirectory);
  if (open) setRootDirectory(next);
  if (useSidebar.getState().project === directory) useSidebar.setState({ project: null });
  showNotice(`${name} is off the sidebar. It is still on the Projects page.`, open && !channels.length ? { undo: () => openProject(directory) } : {});
  return true;
}
