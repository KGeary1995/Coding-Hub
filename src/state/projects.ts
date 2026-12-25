import { create } from 'zustand';
import type { GridTile, Session } from '../../shared/types';
import type { ManagedWorktree } from '../../shared/project-tools';
import { arrangeTiles, standArranged, useWorkspaceStore, type LayoutMode } from './workspace-store';

/**
 * Several projects (docs/plans/several-projects.md, docs/plans/project-sidebar.md). A channel's project is the folder it
 * works in, or for a managed worktree the repository the worktree came from (project-list.ts). Nothing new is saved with a
 * channel (an older Trace reading a synced template would refuse a field it does not know): it is worked out from its binding.
 */
export const useWorktrees = create<{ list: ManagedWorktree[]; loaded: boolean }>(() => ({ list: [], loaded: false }));
/** Opens a project: where Files, Search and a plain new channel start. Every open channel stays as it is, in the folder it has. */
export function openProject(directory: string) { useWorkspaceStore.getState().setRootDirectory(directory); }
/** A folder's last part: the name a project goes by in the project menu. */
export const folderName = (directory: string) => directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory;
export async function refreshWorktrees() { const result = await window.codingHub?.projectTools({ action: 'worktree-list' }).catch(() => null); useWorktrees.setState({ list: result?.ok ? result.value as ManagedWorktree[] : useWorktrees.getState().list, loaded: true }); }

/** A folder as one key: forward slashes, no trailing slash, no case (as Windows compares paths). */
export const clean = (folder: string) => folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
/** Whether `folder` is `project` or inside it (paths compared as Windows does, without case). */
export const within = (folder: string, project: string) => { const a = clean(folder); const b = clean(project); return a === b || a.startsWith(b + '/'); };

/**
 * The shown channels' tiles while others are hidden: their saved places when they stand above every hidden one (as
 * mergeTiles leaves them after a drag or resize), so a layout the person made is kept; else laid out afresh to fit. Every
 * channel as Trace arranged them is not the person's: the shown ones' share of it would leave the rest of the grid empty.
 */
export function shownTiles(saved: GridTile[], shown: Session[], mode: LayoutMode): GridTile[] {
  const ids = new Set(shown.map((session) => session.id)); const mine = saved.filter((tile) => ids.has(tile.sessionId)); const bottom = Math.max(0, ...mine.map((tile) => tile.y + tile.h));
  return mine.length === ids.size && !standArranged(saved, mode) && saved.every((tile) => ids.has(tile.sessionId) || tile.y >= bottom) ? mine : arrangeTiles(shown, mode);
}
/**
 * The saved tiles after the shown ones moved (the grid lays out only the shown ones, afresh from the top): the hidden
 * channels' tiles keep their order among themselves, below the shown ones, since a saved workspace must not overlap.
 */
export function mergeTiles(saved: GridTile[], moved: GridTile[]): GridTile[] {
  const hidden = saved.filter((tile) => !moved.some((item) => item.sessionId === tile.sessionId)); if (!hidden.length) return moved;
  const shift = Math.max(0, Math.max(0, ...moved.map((tile) => tile.y + tile.h)) - Math.min(...hidden.map((tile) => tile.y)));
  return [...hidden.map((tile) => ({ ...tile, y: tile.y + shift })), ...moved];
}
