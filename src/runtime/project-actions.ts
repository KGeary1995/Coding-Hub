import { create } from 'zustand';
import { MAX_HIDDEN_PROJECTS } from '../../shared/hub';
import { GIT_SUMMARY_LIMIT, type ProjectGitSummary, type ProjectRequest, type ProjectResponse } from '../../shared/projects';
import type { ManagedWorktree } from '../../shared/project-tools';
import { updatePreferences, useHubStore } from '../state/hub-store';
import { refreshWorktrees } from '../state/projects';

/**
 * The Projects page's Git line for each folder, read the first time its card is shown and again on Refresh, a dozen
 * folders a request (the host reads three at a time): never Git on every project at once. `missing`: the folders gone.
 */
export const useProjectGit = create<{ byFolder: Record<string, ProjectGitSummary | 'loading'>; missing: string[] }>(() => ({ byFolder: {}, missing: [] }));

async function call(request: ProjectRequest): Promise<ProjectResponse> {
  const host = window.codingHub; if (!host) throw new Error('This needs the desktop app.');
  const result = await host.projects(request); if (!result.ok) throw new Error(result.error.message); return result.value;
}
const chunks = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size));

/** Reads the Git state of these folders, those not read yet (all of them `again`). One that cannot be read shows as no Git. */
export async function loadProjectGit(directories: string[], again = false) {
  if (!window.codingHub) return;
  const known = useProjectGit.getState().byFolder; const wanted = [...new Set(directories)].filter((item) => again ? known[item] !== 'loading' : !(item in known)); if (!wanted.length) return;
  useProjectGit.setState((state) => ({ byFolder: { ...state.byFolder, ...Object.fromEntries(wanted.map((item) => [item, 'loading' as const])) } }));
  for (const asked of chunks(wanted, GIT_SUMMARY_LIMIT)) {
    const found = await call({ action: 'git-summary', directories: asked }).then((value) => (value as { summaries?: ProjectGitSummary[] }).summaries ?? [], () => [] as ProjectGitSummary[]);
    useProjectGit.setState((state) => ({ byFolder: { ...state.byFolder, ...Object.fromEntries(asked.map((item) => [item, found.find((summary) => summary.directory === item) ?? { directory: item, git: false as const }])) } }));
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
 * back when it is opened again (rememberProjects). `entry`: its folder, or `github:owner/repository` for another computer's.
 */
export async function hideProject(entry: string, directory: string | null) {
  const preferences = useHubStore.getState().preferences; const hidden = preferences.hiddenProjects ?? [];
  await updatePreferences({ hiddenProjects: [entry, ...hidden.filter((item) => item !== entry)].slice(0, MAX_HIDDEN_PROJECTS), ...(directory && preferences.recentProjects?.includes(directory) ? { recentProjects: preferences.recentProjects.filter((item) => item !== directory) } : {}) });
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
