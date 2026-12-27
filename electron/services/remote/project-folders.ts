import fs from 'node:fs';
import path from 'node:path';
import type { ManagedWorktree } from '../../../shared/project-tools';
import type { RemoteProject } from '../../../shared/remote';

/** The most projects a computer lists for a phone's or a linked computer's new channel (GET /api/projects). */
export const MAX_REMOTE_PROJECTS = 60;
/** A folder compared on this computer: resolved, without a closing separator, and (Windows) without case. */
export const folderKey = (value: string) => { const resolved = path.resolve(value).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? resolved.toLowerCase() : resolved; };
/**
 * The folder a phone or another computer named, as this computer lists it, or why it is refused. A folder is taken only when it is
 * one of `projects` (this computer's own list: a project it knows, or a folder a channel works in): a relative path, a `..`, or
 * any other folder is refused, so a remote caller can never make this computer open a path it does not already know. The listed
 * spelling is returned, not the caller's.
 */
export function listedFolder(named: string, projects: readonly RemoteProject[]): { directory: string } | { refusal: string } {
  if (named.includes('\0') || !path.isAbsolute(named) || named.split(/[\\/]+/).includes('..')) return { refusal: 'Choose a folder from this computer’s projects: a full path, without “..”.' };
  const key = folderKey(named); const found = projects.find((project) => folderKey(project.directory) === key);
  return found ? { directory: found.directory } : { refusal: 'That folder is not one of this computer’s projects. Open it as a project in Trace on the computer first.' };
}
/** What a listed folder is called: its own name, but a copy Trace made (a worktree, whose folder is only an id) goes by its repository's, with the start of its id to tell two apart. */
export function projectName(directory: string, trees: readonly ManagedWorktree[]): string {
  const treeOf = (folder: string) => trees.find((tree) => folderKey(tree.directory) === folderKey(folder)); const tree = treeOf(directory);
  if (!tree) return path.basename(directory) || directory;
  // A copy of a copy goes by the project both came from. Each step is another record, so this ends.
  let from = tree.repository; for (let step = 0; step < trees.length; step++) { const next = treeOf(from); if (!next) break; from = next.repository; }
  return `${path.basename(from) || from} (copy ${tree.id.slice(0, 4)})`;
}
/** Whether a folder is in a Git repository (`.git` in it or above it), so a worktree can be made of it. */
export function inRepository(directory: string): boolean {
  for (let at = path.resolve(directory); ; at = path.dirname(at)) { if (fs.existsSync(path.join(at, '.git'))) return true; if (path.dirname(at) === at) return false; }
}
