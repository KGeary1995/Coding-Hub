import { z } from 'zod';
import type { LinkedWorkAnswer, RemoteWorkFamily } from '../../../shared/remote-repository';

/**
 * What a linked computer may answer to the repository, checks and backups routes (shared/remote-repository.ts), checked here before
 * anything shows it: every list and text is cut to what the screens can draw (the limits of the other Trace's own reads, with room),
 * and a field that is not named is dropped. An answer that does not fit is not drawn at all.
 */
const text = (max: number) => z.string().max(max);
const pathText = text(4096);
const sha = text(64);
const iso = text(40);
const count = z.number().int().min(0).max(1e12);
const ASK = z.object({ token: text(200), title: text(300), detail: text(100_000), confirm: text(300), expiresAt: iso });
const status = z.object({ root: pathText, branch: text(500).nullable(), head: sha.nullable(), upstream: text(500).optional(), ahead: count.optional(), behind: count.optional(),
  changes: z.array(z.object({ path: pathText, originalPath: pathText.nullable(), indexStatus: text(4), worktreeStatus: text(4), untracked: z.boolean(), conflicted: z.boolean(), submodule: z.boolean() })).max(10_000), limited: z.boolean() });
const diff = z.object({ path: pathText, area: z.enum(['working', 'staged', 'untracked']), patch: text(6 * 1024 * 1024), binary: z.boolean(), truncated: z.boolean(), conflicted: z.boolean() });
const ref = z.object({ name: text(500), kind: z.enum(['branch', 'remote', 'tag']), current: z.literal(true).optional() });
const log = z.object({ head: sha.nullable(), branch: text(500).nullable(), limited: z.boolean(),
  commits: z.array(z.object({ sha, parents: z.array(sha).max(16), author: text(300), date: iso, subject: text(2000), refs: z.array(ref).max(200) })).max(300) });
const commit = z.object({ sha, parents: z.array(sha).max(16), author: text(300), date: iso, message: text(40_000), limited: z.boolean(),
  files: z.array(z.object({ path: pathText, originalPath: pathText.nullable(), additions: count.nullable(), deletions: count.nullable() })).max(10_000) });
const commitFile = z.object({ sha, path: pathText, patch: text(6 * 1024 * 1024), binary: z.boolean() });
const listing = z.object({ path: pathText, limited: z.boolean(), entries: z.array(z.object({ name: text(1024), path: pathText, kind: z.enum(['directory', 'file', 'symlink', 'other']) })).max(600) });
const file = z.object({ path: pathText, text: text(4 * 1024 * 1024).nullable(), encoding: z.enum(['utf-8', 'utf-16le', 'utf-16be']).nullable(), size: count, truncated: z.boolean(), binary: z.boolean() });
const shipStatus = z.object({ directory: pathText, branch: text(500).nullable(), head: sha.nullable(), revision: text(200), renames: z.record(pathText, pathText).refine((value) => Object.keys(value).length <= 10_000), staged: z.array(pathText).max(10_000), unstaged: z.array(pathText).max(10_000), remotes: z.array(text(200)).max(100),
  upstream: text(500).optional(), ahead: count.optional(), behind: count.optional(), defaultBranch: text(500).optional() });
const shipResult = z.object({ output: text(200_000), url: text(2000).nullable() });

const profile = z.object({ id: text(100), name: text(300), directory: pathText, timeoutSeconds: z.number().min(0).max(1e6), createdAt: iso,
  steps: z.array(z.object({ label: text(300), tool: z.enum(['npm', 'pnpm', 'yarn', 'python', 'cargo', 'go', 'dotnet']), args: z.array(text(2000)).max(50) })).max(50) });
const result = z.object({ id: text(100), profileId: text(100), directory: pathText, profileName: text(300), startedAt: iso, endedAt: iso, passed: z.boolean(), cancelled: z.boolean(),
  steps: z.array(z.object({ label: text(300), exitCode: z.number().int().nullable(), output: text(40_000), timedOut: z.boolean(), truncated: z.boolean() })).max(50),
  tested: z.object({ state: text(200), changedDuring: z.boolean() }).optional() });
const checks = z.object({ profiles: z.array(profile).max(200), results: z.array(result).max(500), running: z.boolean(), fresh: z.record(text(100), z.enum(['current', 'changed', 'unknown'])).refine((value) => Object.keys(value).length <= 1000), failure: text(1000).nullable() });
const backup = z.object({ id: text(100), createdAt: iso, appVersion: text(40), files: count, bytes: count, includesLogs: z.boolean() });
const backups = z.object({ backups: z.array(backup).max(1000), restartRequired: z.boolean() });
const backupDone = backups.extend({ result: z.object({ record: backup, restoredPath: pathText.optional(), restartRequired: z.boolean().optional() }).nullable() });

const REPOSITORY: Record<string, z.ZodType> = { status, diff, log, commit, 'commit-file': commitFile, files: listing, file, 'ship-status': shipStatus, 'ship-ask': ASK, ship: shipResult };
const CHECKS: Record<string, z.ZodType> = { list: checks, ask: ASK, run: checks, cancel: checks };
const BACKUPS: Record<string, z.ZodType> = { list: backups, create: backups, ask: ASK, do: backupDone };
/** The most a family's answer may weigh on the wire (a file's preview and a diff are the largest). */
export const WORK_BODY_LIMIT = 16 * 1024 * 1024;

/** The answer to `request` (already checked as a request), or null when it is not what that request is answered with. */
export function checkedWorkAnswer(family: RemoteWorkFamily, request: unknown, body: unknown): LinkedWorkAnswer | null {
  const action = request && typeof request === 'object' ? (request as { action?: unknown }).action : undefined;
  const schema = typeof action === 'string' && Object.hasOwn(family === 'repository' ? REPOSITORY : family === 'checks' ? CHECKS : BACKUPS, action) ? (family === 'repository' ? REPOSITORY : family === 'checks' ? CHECKS : BACKUPS)[action] : undefined;
  const parsed = schema?.safeParse(body); return parsed?.success ? parsed.data as LinkedWorkAnswer : null;
}
