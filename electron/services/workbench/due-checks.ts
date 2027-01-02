import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { load, save } from './local-store';

/**
 * The automatic checks (auto-checks.ts) a quit or an update's restart stopped, or that were due, so the next start runs
 * each once. Written as Trace closes and read once, as the resume list is (storage/resume-list.ts): a start after a
 * crash, which never wrote it, runs none. Those that wait for the window after a start nobody saw are written back until
 * they run (AutoChecks.restore).
 */
const FILE = 'due-checks.json'; const MAX = 64;
const schema = z.object({ checks: z.array(z.object({ folder: z.string().min(1).max(4096), sessions: z.array(z.string().min(1).max(100)).min(1).max(MAX), baseline: z.string().min(1).max(200).nullable(), fixes: z.number().int().min(0).max(100), owner: z.string().min(1).max(100).nullable().optional() }).strict()).max(MAX), savedAt: z.iso.datetime() }).strict();
/**
 * `sessions`: the channels whose turns ended there since the last check, the one whose turn ended or was shown last, last. `baseline`: what
 * the files were at that check (repositoryState; null when unknown), as after the restart the changed files are all there
 * is to see. `fixes`: failures already sent in a row. `owner`: the channel a failure goes to, null when no agent's turn
 * changed the files; left out when that is the last of `sessions`, or could not be told (then it goes there too).
 */
export interface DueCheck { folder: string; sessions: string[]; baseline: string | null; fixes: number; owner?: string | null }

export function saveDueChecks(root: string, checks: DueCheck[]) {
  if (!checks.length) { fs.rmSync(path.join(root, FILE), { force: true }); return; }
  save(root, FILE, { checks: checks.slice(0, MAX).map((check) => ({ ...check, sessions: check.sessions.slice(-MAX) })), savedAt: new Date().toISOString() });
}
/** The list, once: removed whether or not it could be read. */
export function takeDueChecks(root: string): DueCheck[] {
  try { return load(root, FILE, schema, { checks: [], savedAt: new Date(0).toISOString() }).checks; } catch { return []; }
  finally { try { fs.rmSync(path.join(root, FILE), { force: true }); } catch { /* Read-only: it is read again next time. */ } }
}
