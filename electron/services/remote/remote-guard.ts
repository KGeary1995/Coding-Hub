import fs from 'node:fs';
import path from 'node:path';
import { looksSecret } from '../../../shared/secret-files';
import { worktreeGitFolder } from '../repository/worktrees';
import { folderKey } from './project-folders';

/** What a device is told about a folder it may not browse. */
export const SECRET_FOLDER_REFUSAL = 'This folder holds sign-ins and keys, so its files are read on the computer itself.';
/** What takes the place of a secret file's content. */
export const SECRET_FILE_NOTE = 'This file may hold sign-ins or keys, so it is read on the computer itself.';
/** Folders whose name alone marks what is inside (a project's own copy is as secret as the home folder's). */
const SECRET_SEGMENTS = ['.ssh', '.aws', '.gnupg', '.coding-hub'];
/** Sign-in files of the two agents, in their own folders: found under any parent (a Git repository that starts above the folder listed). */
const AGENT_LOGINS: Record<string, string[]> = { '.claude': ['.credentials.json'], '.codex': ['auth.json'] };

/** What a phone or a linked computer may not read of a listed folder (remote-work.ts); the local window is not bound by it. */
export interface RemoteGuard {
  /** Why this folder may not be browsed (it is, or holds, a folder of sign-ins), or null. */
  folderRefusal(directory: string): string | null;
  /** Whether the content of this file (a path inside a repository, `/` or `\`) is read on the computer only. */
  secretPath(relative: string): boolean;
}

const real = (value: string) => { try { return fs.realpathSync.native(value); } catch { return value; } };
const within = (parent: string, child: string) => { const base = parent.endsWith(path.sep) ? parent : parent + path.sep; return child === parent || child.startsWith(base); };

/**
 * `protectedFolders`: Trace's storage root and the Electron profile, and the agents' and tools' sign-in folders in the home folder.
 * A folder that is one of them, or an ancestor of one (the home folder, a drive's root), is refused (so is one inside them): its Git and Files would reach every
 * secret below it. `secretNames`: folder names (Trace's storage folder and profile) that mark a secret path inside any repository.
 * `copies`: the worktrees Trace made (`made`), each a folder of its own right in `root`, which is in Trace's storage folder.
 * Those alone may be browsed there (the owner's decision of 2026-12-27): they hold a project's files, not Trace's. Not the
 * folder they are in, nor one inside a copy, nor a copy whose `.git` is gone: Git would then look in the folders above it.
 */
export function remoteGuard(protectedFolders: () => readonly string[], secretNames: readonly string[], copies?: { root: string; made(): readonly string[] }): RemoteGuard {
  const names = new Set([...SECRET_SEGMENTS, ...secretNames.filter(Boolean)].map((name) => name.toLowerCase()));
  const isCopy = (directory: string) => {
    if (!copies) return false; const at = folderKey(real(directory)); if (path.dirname(at) !== folderKey(real(copies.root))) return false;
    return copies.made().some((copy) => folderKey(real(copy)) === at) && worktreeGitFolder(directory) !== null;
  };
  return {
    folderRefusal(directory) {
      const keys = [folderKey(directory), folderKey(real(directory))]; const copy = isCopy(directory); const root = copies && folderKey(real(copies.root));
      // For a copy, only the folders that hold Trace's copies are passed over: any other protected folder still refuses it.
      for (const folder of protectedFolders()) for (const target of [folderKey(folder), folderKey(real(folder))]) if (!(copy && within(folderKey(real(folder)), root!)) && keys.some((key) => within(key, target) || within(target, key))) return SECRET_FOLDER_REFUSAL;
      return null;
    },
    secretPath(relative) {
      const parts = relative.replace(/\\/g, '/').split('/').filter(Boolean).map((part) => part.toLowerCase());
      if (parts.some((part) => names.has(part))) return true;
      const last = parts.length - 1;
      return looksSecret(parts.join('/')) || parts.some((part, index) => index < last && AGENT_LOGINS[part]?.includes(parts[last]) === true);
    },
  };
}
