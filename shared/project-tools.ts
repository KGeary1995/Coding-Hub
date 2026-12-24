export interface ManagedWorktree { id: string; repository: string; directory: string; branch: string; createdAt: string }
/** A Round Table seat's own copy of the project (electron/services/repository/table-copies.ts). `folder`: where the seat runs in it. */
export interface TableCopy extends ManagedWorktree { folder: string }
/**
 * Setting up a new worktree before its agent starts (electron/services/repository/worktree-setup.ts): its dependencies
 * installed from its lockfile, then the project's own setup if the person set one. `done` all of it ran; `skipped`
 * nothing to do (no lockfile and no project setup, or the setting is off); `failed` a step did not finish (the tool is
 * missing, the command failed, ran too long or was stopped, a file could not be copied), and the steps after it did not
 * run. `command`: what ran, in order. `project`: the project's own setup ran (so a failure was in it, not the install).
 * `output`: the end of a failure's output.
 */
export interface WorktreeSetupResult { state: 'done' | 'failed' | 'skipped'; command: string | null; summary: string; output?: string; project?: true }
/**
 * A project's own setup for its new worktrees, set once by the person: files copied from the project's main folder
 * (paths inside it), then one command of theirs, run in the worktree after the install. `directory`: the main folder.
 */
export interface WorktreeProjectSetup { directory: string; copy: string[]; command: string | null }
/** At most this many files or folders to copy, and this long a command (one line). */
export const SETUP_COPY_LIMIT = 20; export const SETUP_COMMAND_LIMIT = 1000;
/** The one line a new worktree's agent is told in its first message when setup did not finish; '' otherwise. */
export function setupNote(result: WorktreeSetupResult) {
  if (result.state !== 'failed') return '';
  return result.project ? `[Trace setup] This worktree's own setup did not finish: ${result.summary} Finish it before building or testing.` : `[Trace setup] This worktree's dependencies were not installed: ${result.summary} Install them before building or testing.`;
}
/** The label of a failed setup's note kept on a channel until its agent starts (src/runtime/task-worktree.ts tellWhenStarted). */
export const SETUP_NOTE_LABEL = 'Tell the agent about the setup';
/** The steps of a project's setup in a few words, as the person set them: shown before a worktree is made. */
export function projectSetupText(setup: Pick<WorktreeProjectSetup, 'copy' | 'command'>) { return [setup.copy.length ? `copy ${setup.copy.join(', ')} from the main folder` : '', setup.command ? `run ${setup.command}` : ''].filter(Boolean).join(', then '); }
export type ProjectToolsRequest = { action: 'worktree-list' } | { action: 'worktree-create'; directory: string } | { action: 'worktree-remove'; id: string } | { action: 'table-copy'; directory: string } | { action: 'worktree-setup'; id: string } | { action: 'worktree-setup-stop'; id: string }
  | { action: 'worktree-project-setup'; directory: string } | { action: 'worktree-project-setup-save'; directory: string; copy: string[]; command: string | null };
export type ProjectToolsResponse = ManagedWorktree[] | ManagedWorktree | TableCopy | WorktreeSetupResult | WorktreeProjectSetup | null;
