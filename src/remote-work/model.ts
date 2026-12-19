import type { DeliveryStatus } from '../../shared/productivity';
import type { DiffArea, GitChange, GitStatus } from '../../shared/types';
import type { VerificationResult } from '../../shared/workbench';
import { groups, includes, statusLabel } from '../../shared/change-groups';
import { parseDiff, readableRows, type DiffRow } from '../../shared/diff-parser';
import type { RemoteAsk, RemoteWorkFamily, ShipStep, ShipStepName } from '../../shared/remote-repository';

/** How a screen reaches the computer it shows: the phone's `api`, a linked computer's `linked-work`. Rejects with the computer's own words. */
export type Call = (family: RemoteWorkFamily, body: unknown) => Promise<unknown>;

/** The changed files in the three groups of Changes, in plain words, each with the word for its status; empty groups left out. */
export function changeGroups(status: Pick<GitStatus, 'changes'>): { area: DiffArea; title: string; git: string; items: { change: GitChange; label: string }[] }[] {
  return groups.flatMap(({ area, title, git }) => {
    const items = status.changes.filter((change) => includes(change, area)).map((change) => ({ change, label: `${statusLabel(change, area)}${change.submodule ? ' · Submodule' : ''}` }));
    return items.length ? [{ area, title, git, items }] : [];
  });
}
/** The most diff rows a small screen draws; the rest is said, not drawn. */
export const ROWS_SHOWN = 1500;
/** A patch as rows to draw: Git's header lines left out, hunks in words, and how many rows were left undrawn. */
export function diffRows(patch: string): { rows: DiffRow[]; additions: number; deletions: number; combined: boolean; hidden: number } {
  const parsed = parseDiff(patch); const rows = readableRows(parsed.rows, false);
  return { ...parsed, rows: rows.slice(0, ROWS_SHOWN), hidden: Math.max(0, rows.length - ROWS_SHOWN) };
}
export const rowMark = (row: DiffRow) => row.kind === 'addition' ? '+' : row.kind === 'deletion' ? '−' : ' ';

/** Why a Ship step cannot be taken now, or null: the words say what to do, as Ship on the computer does. */
export function shipBlock(state: Pick<DeliveryStatus, 'branch' | 'staged' | 'unstaged' | 'remotes'>, step: ShipStepName): string | null {
  if (step === 'stage') return state.unstaged.length ? null : 'Nothing is waiting to be included.';
  if (step === 'unstage') return state.staged.length ? null : 'Nothing is included yet.';
  if (step === 'commit') return state.staged.length ? null : 'Include the changes you want to commit first.';
  if (!state.branch) return 'Check out a named branch on the computer first.';
  if (step === 'push') return state.remotes.length ? null : 'This repository has no remote to push to.';
  return state.staged.length || state.unstaged.length ? 'Commit the pending changes first.' : null;
}
/** The request a Ship form makes, from what was typed: the step's own fields only, so a token for one cannot be used on another. */
export function shipStep(step: ShipStepName, form: { paths: string[]; message: string; remote: string; title: string; body: string; base: string; draft: boolean }): ShipStep {
  if (step === 'stage' || step === 'unstage') return { step, paths: form.paths };
  if (step === 'commit') return { step, message: form.message.trim() };
  if (step === 'push') return { step, remote: form.remote };
  return { step, title: form.title.trim(), body: form.body, base: form.base.trim(), draft: form.draft };
}
/** Whether a Ship form has what its step needs (the computer checks again). */
export const shipReady = (step: ShipStep) => step.step === 'stage' || step.step === 'unstage' ? step.paths.length > 0 : step.step === 'commit' ? step.message.length > 0 : step.step === 'push' ? step.remote.length > 0 : step.title.length > 0 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(step.base);

/** A question the person has had too long to answer: the computer would refuse its token. */
export const askExpired = (ask: Pick<RemoteAsk, 'expiresAt'>, now = Date.now()) => new Date(ask.expiresAt).getTime() <= now;
/** A GitHub pull request address, the only kind shown as a link. */
export const pullRequestLink = (url: string | null | undefined) => url && /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(url) ? url : null;

export const resultWord = (result: Pick<VerificationResult, 'passed' | 'cancelled'>) => result.cancelled ? 'Cancelled' : result.passed ? 'Passed' : 'Failed';
export const freshWord = (state: 'current' | 'changed' | 'unknown' | undefined) => state === 'current' ? 'Still matches the files' : state === 'changed' ? 'Files changed since' : '';
export function sizeWord(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`; }
export function whenWord(iso: string) { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
/** A folder's last part, for a picker: the computer's own project name is better, this is for a folder with none. */
export const projectName = (project: { name: string; directory: string }) => project.name || project.directory.split(/[\\/]/).filter(Boolean).at(-1) || project.directory;
