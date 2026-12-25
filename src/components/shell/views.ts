import { Bot, ChartColumn, ClipboardList, Files, FileDiff, FolderCog, GraduationCap, History, ListChecks, type LucideIcon } from 'lucide-react';
import { openProject } from '../../state/projects';
import { showNew } from '../../state/sidebar';
import { useWorkspaceStore, type NavigationView } from '../../state/workspace-store';

/**
 * The pages in the sidebar's More menu, the daily ones first (docs/plans/project-sidebar.md). `icon` is the view's own: its page
 * heading should show the same one. Settings stands beside More, and Search is the command field's (Ctrl+Shift+F).
 */
export const MORE_VIEWS: { view: NavigationView; label: string; icon: LucideIcon }[] = [
  { view: 'diff', label: 'Changes', icon: FileDiff }, { view: 'files', label: 'Files', icon: Files }, { view: 'tasks', label: 'Tasks', icon: ClipboardList }, { view: 'bots', label: 'Bots', icon: Bot },
  { view: 'usage', label: 'Usage', icon: ChartColumn }, { view: 'history', label: 'Session history', icon: History },
  // AI coaching and Verification are advanced tools (1.31.5): left out while Show advanced tools is off (state/simple-mode.ts).
  { view: 'coaching', label: 'AI coaching', icon: GraduationCap }, { view: 'verification', label: 'Verification profiles', icon: ListChecks },
  { view: 'projects', label: 'Projects', icon: FolderCog },
];

/** Opens the native folder picker, and the start of a new channel in the folder chosen; the browser preview uses the typed path in Projects. */
export async function openProjectFolder() {
  if (!window.codingHub) { useWorkspaceStore.getState().setView('projects'); return; }
  const selected = await window.codingHub.pickDirectory();
  if (selected) { openProject(selected); showNew(selected); }
}
