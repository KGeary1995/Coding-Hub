import fs from 'node:fs';
import path from 'node:path';
import { sameFolder } from '../../../shared/channel-name';
import { worktreeGitFolder } from '../repository/worktrees';

/**
 * Which project a bot's folder belongs to (docs/bots.md, section 21.1): the one place that decides it. A folder that is a
 * Git worktree is a copy of its main checkout's project. Read from Git's own files, not from Trace's list of worktrees: one
 * made with `git worktree add` is not in it. `copy`: the main repository lists this folder too. `claim`: the folder's
 * `.git` names a main project, but that could not be confirmed (it is gone, cannot be read, or does not list the folder):
 * the bot joins nothing, and is only held while that project's team is paused. Null: neither (a folder of its own, a
 * repository, a submodule, a worktree of a bare repository, a folder inside a worktree).
 */
export type FolderOrigin = { kind: 'copy' | 'claim'; main: string } | null;

/** The main checkout a worktree's Git folder is in, by the text of its path alone (`<main>/.git/worktrees/<name>`), in either system's spelling. */
export function mainOf(gitFolder: string): string | null {
  const main = /^(.*?)[\\/]+\.git[\\/]+worktrees[\\/]+[^\\/]+[\\/]*$/i.exec(gitFolder)?.[1]; if (main === undefined) return null;
  return main === '' ? '/' : /^[a-z]:$/i.test(main) ? `${main}\\` : main;
}
/** The share a network path is on (`//server/share`), or null for a path on this computer. */
const share = (at: string) => { const found = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(at); return found ? `${found[1]}/${found[2]}`.toLowerCase() : null; };
/** Whether a path a folder's files name may be opened: never one on a network share the folder is not on itself, which would sign in to a server of the file's choosing. */
export const mayFollow = (from: string, to: string) => share(to) === null || share(to) === share(from);

export function folderOrigin(directory: string): FolderOrigin {
  const git = worktreeGitFolder(directory); const main = git && mainOf(git); if (!git || !main) return null;
  const claim = { kind: 'claim' as const, main };
  try {
    // Each path is taken from the folder of the file it is written in: Git can write relative ones (worktree.useRelativePaths).
    const read = (name: string) => { const named = path.resolve(git, fs.readFileSync(path.join(git, name), 'utf8').trim()); if (!mayFollow(directory, named)) throw new Error('On another computer.'); return fs.realpathSync.native(named); };
    if (!mayFollow(directory, git)) return claim;
    // The project's folder as the store saves one (local-store.ts `directory`), so it is the one its bots and record have.
    const home = fs.realpathSync(main); const store = fs.realpathSync.native(path.join(main, '.git'));
    const listed = fs.statSync(store).isDirectory() && sameFolder(path.dirname(fs.realpathSync.native(git)), path.join(store, 'worktrees'))
      && sameFolder(read('commondir'), store) && sameFolder(read('gitdir'), fs.realpathSync.native(path.join(directory, '.git')));
    return listed ? { kind: 'copy', main: home } : { kind: 'claim', main: home };
  } catch { return claim; }
}

/** How long an answer is kept: the bots are asked about many times in one tick, and a folder can be on a slow disk. */
const KEEP_MS = 5000;
/** A folder that took this long to answer (a network drive that is away can take many seconds, and Trace waits for it) is asked again only after a hundred times as long, ten minutes at most, whoever asks. */
const SLOW_MS = 250; const LONGEST_MS = 600_000;
/** The answers for the bots' folders, kept a few seconds and never saved: after a restart they are read from Git's files again. */
export class FolderOrigins {
  private known = new Map<string, { at: number; keep: number; origin: FolderOrigin }>();
  constructor(private read = folderOrigin) {}
  of(directory: string): FolderOrigin {
    const kept = this.known.get(directory); const now = Date.now(); if (kept && now >= kept.at && now - kept.at < kept.keep) return kept.origin;
    const origin = this.read(directory); const at = Date.now(); const took = at - now;
    this.known.set(directory, { at, keep: took >= SLOW_MS ? Math.min(took * 100, LONGEST_MS) : KEEP_MS, origin }); return origin;
  }
  /** Read afresh at the next question: before what the person asks for is done. Not a slow folder's, which would hold up every click. */
  forget() { for (const [directory, { keep }] of this.known) if (keep === KEEP_MS) this.known.delete(directory); }
}
