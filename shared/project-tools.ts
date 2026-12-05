export interface ManagedWorktree { id: string; repository: string; directory: string; branch: string; createdAt: string }
/**
 * Setting up a new worktree before its agent starts (electron/services/repository/worktree-setup.ts): its dependencies
 * installed from its lockfile. `done` installed; `skipped` nothing to do (no lockfile, or the setting is off); `failed`
 * not installed (the tool is missing, the command failed, ran too long or was stopped). `output`: the end of a failure's output.
 */
export interface WorktreeSetupResult { state: 'done' | 'failed' | 'skipped'; command: string | null; summary: string; output?: string }
/** The one line a new worktree's agent is told in its first message when setup did not install its dependencies; '' otherwise. */
export function setupNote(result: WorktreeSetupResult) { return result.state === 'failed' ? `[Trace setup] This worktree's dependencies were not installed: ${result.summary} Install them before building or testing.` : ''; }
export type ProjectToolsRequest = { action: 'worktree-list' } | { action: 'worktree-create'; directory: string } | { action: 'worktree-remove'; id: string } | { action: 'worktree-setup'; id: string } | { action: 'worktree-setup-stop'; id: string };
export type ProjectToolsResponse = ManagedWorktree[] | ManagedWorktree | WorktreeSetupResult | null;
