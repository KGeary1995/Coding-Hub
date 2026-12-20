export interface GitHubRepository { nameWithOwner: string; description: string | null; isPrivate: boolean; updatedAt: string }
/**
 * A project's Git state for its card on the Projects page: its branch (null on a detached HEAD) and how many files
 * differ, as Changes counts them (`limited`: more than Changes lists). `git: false`: not a Git repository; with
 * `unavailable`, its Git state could not be read (Git failed or timed out, or the host left the folder out).
 */
export type ProjectGitSummary = { directory: string; git: true; branch: string | null; changed: number; limited: boolean } | { directory: string; git: false; unavailable?: true };
/** At most this many folders' Git state in one request; the host reads a few at a time. */
export const GIT_SUMMARY_LIMIT = 12;
export type ProjectRequest = { action: 'github-list'; owner?: string } | { action: 'github-clone'; repository: string; parent: string } | { action: 'create'; parent: string; name: string; initializeGit: boolean } | { action: 'validate'; directory: string }
  /** Which of these folders are gone (recent projects): absent from a drive that is there, not on a drive or share that is away. */
  | { action: 'missing'; directories: string[] }
  /** The Git state of projects Trace knows (main.ts knownProject); other folders are left out of the answer. */
  | { action: 'git-summary'; directories: string[] }
  /** Shows a project Trace knows in the file manager. */
  | { action: 'reveal'; directory: string }
  /** The owner/name of a project's GitHub `origin` (the New bot wizard); null for a folder Trace does not know, or with no GitHub origin. */
  | { action: 'github-origin'; directory: string };
export type ProjectResponse = GitHubRepository[] | { directory: string } | { missing: string[] } | { summaries: ProjectGitSummary[] } | { repository: string | null } | null;
