import { Activity, Bot, ChartColumn, ClipboardList, Files, FileDiff, GraduationCap, History, ListChecks, type LucideIcon } from 'lucide-react';
import { openProject } from '../../state/projects';
import { showNew } from '../../state/sidebar';
import { useWorkspaceStore, type NavigationView } from '../../state/workspace-store';

/**
 * The pages always in sight in the sidebar (until 1.99.0 behind More, where they were hard to find; the owner's report of
 * 2026-12-25). `short`: the word on the link where the page's name has no room. Projects is the heading of its own list there.
 */
export const PAGES: PageView[] = [
  { view: 'tasks', label: 'Tasks', icon: ClipboardList }, { view: 'diff', label: 'Changes', icon: FileDiff }, { view: 'files', label: 'Files', icon: Files }, { view: 'bots', label: 'Bots', icon: Bot },
  { view: 'usage', label: 'Usage', icon: ChartColumn }, { view: 'history', label: 'Session history', short: 'History', icon: History },
  { view: 'health', label: 'System health', icon: Activity },
];
export interface PageView { view: NavigationView; label: string; short?: string; icon: LucideIcon }
/**
 * The other pages, in the sidebar's More menu (docs/plans/project-sidebar.md). `icon` is the view's own: its page
 * heading should show the same one. Settings stands beside More, and Search is the command field's (Ctrl+Shift+F).
 */
export const MORE_VIEWS: PageView[] = [
  // AI coaching and Verification are advanced tools (1.31.5): left out while Show advanced tools is off (state/simple-mode.ts).
  { view: 'coaching', label: 'AI coaching', icon: GraduationCap }, { view: 'verification', label: 'Verification profiles', icon: ListChecks },
];

/** Opens the native folder picker, and the start of a new channel in the folder chosen; the browser preview uses the typed path in Projects. */
export async function openProjectFolder() {
  if (!window.codingHub) { useWorkspaceStore.getState().setView('projects'); return; }
  const selected = await window.codingHub.pickDirectory();
  if (selected) { openProject(selected); showNew(selected); }
}
