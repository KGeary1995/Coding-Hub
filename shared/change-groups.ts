import type { DiffArea, GitChange } from './types';

/**
 * The three groups in plain words (the owner's choice of 2026-12-12), each with Git's own term in its tooltip, and the
 * short word a file's row and the diff's badge use.
 */
export const groups: { area: DiffArea; title: string; git: string; short: string }[] = [{ area: 'working', title: 'Not included yet', git: 'Unstaged', short: 'Not included' }, { area: 'staged', title: 'Included in the commit', git: 'Staged', short: 'Included' }, { area: 'untracked', title: 'New files', git: 'Untracked', short: 'New file' }];
export function includes(change: GitChange, area: DiffArea) { return area === 'untracked' ? change.untracked : !change.untracked && (area === 'staged' ? change.indexStatus : change.worktreeStatus) !== ' '; }
export function statusLabel(change: GitChange, area: DiffArea) {
  if (change.conflicted) return 'Conflict';
  const letter = area === 'staged' ? change.indexStatus : change.worktreeStatus;
  return ({ M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', '?': 'New file' } as Record<string, string>)[letter] ?? letter;
}
