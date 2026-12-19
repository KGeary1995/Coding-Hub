import type { DirectoryListing, FilePreview, GitCommitDetail, GitCommitFileDiff, GitFileDiff, GitLog, GitStatus } from './types';
import type { DeliveryResult, DeliveryStatus } from './productivity';
import type { BackupRecord, BackupResult, VerificationData, VerificationFreshness } from './workbench';

/**
 * A phone's and a linked computer's view of a project's repository, its checks and its backups (docs/architecture.md,
 * "Remote confirmations"). A project is named by its full folder, one the computer lists (GET /api/projects); the computer
 * checks that on every request. Three routes carry them, one per family, each a POST with an `action`.
 */
export type RemoteWorkFamily = 'repository' | 'checks' | 'backups';
/** The route of each family (remote-server.ts). */
export const REMOTE_WORK_ROUTE: Record<RemoteWorkFamily, string> = { repository: 'api/repository', checks: 'api/checks', backups: 'api/backups' };

/** What Ship takes, as its steps: stage and unstage name paths, commit a message, push a remote, a pull request its words. */
export type ShipStep =
  | { step: 'stage'; paths: string[] }
  | { step: 'unstage'; paths: string[] }
  | { step: 'commit'; message: string }
  | { step: 'push'; remote: string }
  | { step: 'pr'; title: string; body: string; base: string; draft: boolean };
export type ShipStepName = ShipStep['step'];

export type RepositoryRequest =
  | { action: 'status'; directory: string }
  | { action: 'diff'; directory: string; path: string; area: 'working' | 'staged' | 'untracked' }
  | { action: 'log'; directory: string }
  | { action: 'commit'; directory: string; sha: string }
  | { action: 'commit-file'; directory: string; sha: string; path: string }
  | { action: 'files'; directory: string; path: string }
  | { action: 'file'; directory: string; path: string }
  /** What Ship needs to draw its steps: branch, staged and unstaged paths, remotes, the default branch (DeliveryStatus). */
  | { action: 'ship-status'; directory: string }
  /** What a step would do, in words, and the token that lets this device go ahead with exactly it (RemoteAsk). */
  | ({ action: 'ship-ask'; directory: string } & ShipStep)
  /** The step itself, with the token its ask gave (DeliveryResult). */
  | ({ action: 'ship'; directory: string; token: string } & ShipStep);

export type ChecksRequest =
  | { action: 'list' }
  | { action: 'ask'; id: string }
  | { action: 'run'; id: string; token: string }
  | { action: 'cancel' };

export type BackupsRequest =
  | { action: 'list' }
  | { action: 'create'; includeLogs: boolean }
  | { action: 'ask'; op: 'restore' | 'delete'; id: string }
  | { action: 'do'; op: 'restore' | 'delete'; id: string; token: string };

/**
 * A question the computer asked in its own pop-up, put to the person on the device they use instead. `token` is single-use,
 * short-lived and good for exactly this action with exactly these inputs, on this device: send it back with the same inputs
 * once the person says yes. A watch-only phone is never given one.
 */
export interface RemoteAsk { token: string; title: string; detail: string; confirm: string; expiresAt: string }

/** The last checks the computer ran (VerificationData), with whether each result still describes the files, and why a run just started failed. */
export interface RemoteChecks extends VerificationData { fresh: VerificationFreshness; failure: string | null }
/** The backups on the computer, and whether one was restored and waits for Trace to restart there. */
export interface RemoteBackups { backups: BackupRecord[]; restartRequired: boolean }
export type RemoteBackupDone = RemoteBackups & { result: BackupResult | null };

/** Any answer of the three routes: a screen knows which it asked for. */
export type LinkedWorkAnswer = RepositoryAnswer | RemoteChecks | RemoteBackups | RemoteBackupDone;
export type RepositoryAnswer = GitStatus | GitFileDiff | GitLog | GitCommitDetail | GitCommitFileDiff | DirectoryListing | FilePreview | DeliveryStatus | RemoteAsk | DeliveryResult;

/** What a screen shows when the other Trace is older than these routes (the route answers 404). */
export const updateTrace = (name: string, what: string) => `Update Trace on ${name} to ${what} from here.`;

/** The most a check's output sent to a phone or linked computer keeps per step; the computer's own window shows it all. */
export const REMOTE_OUTPUT_LIMIT = 20_000;
