import path from 'node:path';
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
