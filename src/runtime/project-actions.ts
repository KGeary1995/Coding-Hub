import { create } from 'zustand';
import { MAX_HIDDEN_PROJECTS } from '../../shared/hub';
import { GIT_SUMMARY_LIMIT, type ProjectGitSummary, type ProjectRequest, type ProjectResponse } from '../../shared/projects';
import type { ManagedWorktree } from '../../shared/project-tools';
import { updatePreferences, useHubStore } from '../state/hub-store';
import { clean, refreshWorktrees } from '../state/projects';
import { withRecent } from './recent-projects';

/**
 * The Projects page's Git line for each folder, read when its card is shown and the line is older than GIT_FRESH_MS (so
 * again when the page is opened again), and on Refresh, a dozen folders a request (the host reads three at a time):
 * never Git on every project at once. `readAt`: when each line was read. `missing`: the folders gone.
 */
export const useProjectGit = create<{ byFolder: Record<string, ProjectGitSummary | 'loading'>; readAt: Record<string, number>; missing: string[] }>(() => ({ byFolder: {}, readAt: {}, missing: [] }));
/** How long a card's Git line stands before showing the card reads it again. */
export const GIT_FRESH_MS = 60_000;
/** The folders being read now: each is read once at a time, and a card read before keeps its line meanwhile. */
const reading = new Set<string>();

async function call(request: ProjectRequest): Promise<ProjectResponse> {
  const host = window.codingHub; if (!host) throw new Error('This needs the desktop app.');
  const result = await host.projects(request); if (!result.ok) throw new Error(result.error.message); return result.value;
}
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size));

/** Reads the Git state of these folders, those not read in the last GIT_FRESH_MS (all of them `again`). One the host did not answer for is unavailable. */
export async function loadProjectGit(directories: string[], again = false) {
  if (!window.codingHub) return;
  const { byFolder, readAt } = useProjectGit.getState(); const now = Date.now();
  const wanted = [...new Set(directories)].filter((item) => !reading.has(item) && (again || !(item in byFolder) || now - (readAt[item] ?? 0) >= GIT_FRESH_MS)); if (!wanted.length) return;
  for (const item of wanted) reading.add(item);
  useProjectGit.setState((state) => ({ byFolder: { ...state.byFolder, ...Object.fromEntries(wanted.filter((item) => !(item in state.byFolder)).map((item) => [item, 'loading' as const])) } }));
  for (const asked of chunks(wanted, GIT_SUMMARY_LIMIT)) {
    try {
      const found = await call({ action: 'git-summary', directories: asked }).then((value) => (value as { summaries?: ProjectGitSummary[] }).summaries ?? [], () => [] as ProjectGitSummary[]); const at = Date.now();
      useProjectGit.setState((state) => ({ byFolder: { ...state.byFolder, ...Object.fromEntries(asked.map((item) => [item, found.find((summary) => summary.directory === item) ?? { directory: item, git: false as const, unavailable: true as const }])) }, readAt: { ...state.readAt, ...Object.fromEntries(asked.map((item) => [item, at])) } }));
    } finally { for (const item of asked) reading.delete(item); }
  }
}
/** Which of these folders are gone (deleted or moved; not on a drive that is away), as the recent list's check finds. */
export async function findMissing(directories: string[]) {
  if (!window.codingHub || !directories.length) return;
  const missing: string[] = [];
  for (const asked of chunks([...new Set(directories)], 50)) { const value = await call({ action: 'missing', directories: asked }).catch(() => null); missing.push(...((value as { missing?: string[] } | null)?.missing ?? [])); }
  useProjectGit.setState({ missing });
}
/** Shows a project's folder in the file manager (only one Trace lists: the host checks). */
export async function revealProject(directory: string) { await call({ action: 'reveal', directory }); }

/**
 * Takes a project off the Projects page's list and the project menu's recent ones; its files are not touched. It comes
 * back when it is opened or added again (rememberProjects, addProject). `entry`: its folder, or `github:owner/repository` for another computer's.
 */
export async function hideProject(entry: string, directory: string | null) {
  const preferences = useHubStore.getState().preferences; const hidden = preferences.hiddenProjects ?? [];
  await updatePreferences({ hiddenProjects: [entry, ...hidden.filter((item) => item !== entry)].slice(0, MAX_HIDDEN_PROJECTS), ...(directory && preferences.recentProjects?.includes(directory) ? { recentProjects: preferences.recentProjects.filter((item) => item !== directory) } : {}) });
}
/**
 * Puts a removed project back on the list (Show hidden projects). A folder also goes back first among the recent projects,
 * as hiding took it out of them: a folder no channel, task or run knows would otherwise have no card to come back to.
 */
export async function showProject(entry: string) {
  const preferences = useHubStore.getState().preferences; const recent = preferences.recentProjects ?? [];
  await updatePreferences({ hiddenProjects: (preferences.hiddenProjects ?? []).filter((item) => item !== entry), ...(!entry.startsWith('github:') && !recent.includes(entry) ? { recentProjects: withRecent(recent, entry) } : {}) });
}

/**
 * Lists a folder on the Projects page without opening it (Add project; the owner's choice of 2026-12-07: adding eight in a
 * row left the last one open, so new channels went there): first among the recent projects, and off the hidden ones. Not
 * marked opened: its card says Not opened here yet until it is.
 */
export async function addProject(directory: string) {
  const preferences = useHubStore.getState().preferences; const hidden = preferences.hiddenProjects ?? []; const shown = hidden.filter((item) => clean(item) !== clean(directory));
  await updatePreferences({ recentProjects: withRecent(preferences.recentProjects ?? [], directory), ...(shown.length < hidden.length ? { hiddenProjects: shown } : {}) });
}

/** What Clean up did: the worktrees removed, and each one kept with the reason removal gave. */
export interface CleanupResult { removed: ManagedWorktree[]; kept: { tree: ManagedWorktree; reason: string }[] }
/** Removes these worktrees one at a time through the usual removal, whose checks keep any with work that would be lost. */
export async function cleanUpWorktrees(trees: ManagedWorktree[]): Promise<CleanupResult> {
  const out: CleanupResult = { removed: [], kept: [] }; const host = window.codingHub; if (!host) return out;
  for (const tree of trees) {
    const result = await host.projectTools({ action: 'worktree-remove', id: tree.id }).catch(() => null);
    if (result?.ok) out.removed.push(tree); else out.kept.push({ tree, reason: result?.error.message ?? 'Trace could not reach the removal.' });
  }
  await refreshWorktrees(); return out;
}
