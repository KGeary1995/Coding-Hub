import os from 'node:os';
import { z } from 'zod';
import { atEscaped, othersText } from '../../../shared/at-file';
import type { Task } from '../../../shared/workbench';
import type { ManagedWorktree } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { findGitHub } from '../cli/account-connections';
import { freshHostEnvironment } from '../cli/discovery';
import { execFileTree, type TreeError } from '../repository/process-tree';
import { load, save } from './local-store';
import { withNote } from './task-pr';
import type { Tasks } from './tasks';

/** A check on the pull request as `gh pr checks --json` gives it; bucket is pass, fail, pending, skipping or cancel. */
export interface PullRequestCheck { name: string; bucket: string; link: string; workflow: string }
export interface PullRequestReview { id: string; author: string; state: string; body: string; trusted: boolean }
/** What Trace reads of a pull request each look. required: the names of its required checks, null when the branch has none. */
export interface PullRequestState { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; branch: string; createdAt: string; reviews: PullRequestReview[]; checks: PullRequestCheck[]; required: string[] | null }
export interface PullRequestWatchDeps {
  /** Settings → Agents → Watch each task's pull request (on unless false). */
  enabled(): boolean;
  /** Settings → Agents → Clean up finished work by itself (on unless false). */
  cleanup(): boolean;
  /** An update, a restart or a backup is under way: this look waits for the next. */
  held(): boolean;
  tasks: Pick<Tasks, 'list' | 'setNotes' | 'execute'>;
  read(url: string): Promise<PullRequestState>;
  /** A few lines of a failed check's log, or null; tests pass a fake, as gh cannot run there. */
  excerpt(url: string, check: PullRequestCheck): Promise<string | null>;
  /** The task's channel: ready for a message, running but waiting on an approval, or not running. */
  channel(sessionId: string): 'ready' | 'waiting' | 'stopped';
  send(sessionId: string, text: string): Promise<void>;
  /** One desktop notice (the Tasks view opens on a click). */
  alert(title: string, body: string): void;
  changed(): void;
  /** Removes the task folder's managed worktree when it is safe (WorktreeService.removeFinished); throws HubError saying why not. */
  removeWorktree(directory: string, pushed: string): Promise<ManagedWorktree | null>;
}

/** Every 2 minutes, as T3 Code looks at a thread's pull request. */
export const WATCH_INTERVAL = 120_000;
/** A pull request older than this when Trace first sees it: what already happened on it is taken as known, not told again. */
const SETTLED_AGE = 24 * 60 * 60_000;
/** Failed checks wait for the others on the same commit to finish (a matrix fails job by job); a check still running after this no longer holds them back. */
const FAIL_WAIT = 20 * 60_000;
const record = z.object({ url: z.string().max(300), said: z.array(z.string().max(300)).max(200), head: z.string().max(64).optional(), ended: z.enum(['MERGED', 'CLOSED']).optional(), cleaned: z.boolean().optional() }).strict();
type WatchRecord = z.infer<typeof record>;
const FILE = 'pr-watch.json';
const quote = (title: string) => `"${title.length > 80 ? `${title.slice(0, 79)}…` : title}"`;
const list = (names: string[]) => names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

/**
 * Watching a finished task's pull request (T3 Code's idea, its docs/user/source-control.md): every 2 minutes Trace reads
 * each open task pull request with gh. Failing checks go back to the task's channel, when it still runs, with a few lines
 * of the failure, to fix and push; passing required checks and new reviews go to the person; a merged or closed one stops
 * the watch. Each thing is said once: what was said is kept in pr-watch.json, so a restart does not say it again. Once a
 * pull request is merged or closed, Trace cleans up (when that is on): a merged task moves to Done, and its managed
 * worktree is removed when nothing in it would be lost; otherwise it is left, and the task says why.
 */
export class PullRequestWatch {
  private looking = false; private timer: ReturnType<typeof setInterval> | null = null; private first: ReturnType<typeof setTimeout> | null = null;
  constructor(private root: string, private deps: PullRequestWatchDeps) {}
  start() { this.first = setTimeout(() => void this.look(), 30_000); this.first.unref?.(); this.timer = setInterval(() => void this.look(), WATCH_INTERVAL); this.timer.unref?.(); }
  stop() { if (this.first) clearTimeout(this.first); if (this.timer) clearInterval(this.timer); }
  /** One record that does not read (an older Trace, a damaged file) loses only its own task's history, never every task's. */
  private records(): Record<string, WatchRecord> {
    let raw: Record<string, unknown> = {}; try { raw = load(this.root, FILE, z.record(z.string().max(64), z.unknown()), {}); } catch { return {}; }
    return Object.fromEntries(Object.entries(raw).flatMap(([id, value]) => { const parsed = record.safeParse(value); return parsed.success ? [[id, parsed.data]] : []; }));
  }
  /** One look at every watched pull request. Never throws; a look still going when the next is due is not doubled. */
  async look(): Promise<void> {
    if (this.looking || this.deps.held()) return; this.looking = true;
    try {
      const tasks = this.deps.tasks.list(); const saved = this.records(); const next: Record<string, WatchRecord> = {};
      const told: string[] = []; const cleaned: string[] = []; const left: string[] = [];
      for (const task of tasks) {
        if (!task.pullRequest) continue;
        const known = saved[task.id]?.url === task.pullRequest ? saved[task.id] : undefined; const item: WatchRecord = known ?? { url: task.pullRequest, said: [] };
        // A pull request is first recorded once it has been read with the watch on: until then its next look is still its
        // first, so an old one's past stays unsaid (the watch turned on later, or gh not reached).
        let seen = Boolean(known);
        if (!item.ended && this.deps.enabled()) seen = await this.watch(task, item, !known, told).then(() => true, () => seen);
        if (!seen) continue; next[task.id] = item;
        if (item.ended && !item.cleaned && this.deps.cleanup()) await this.clean(task, item, cleaned, left);
      }
      try { save(this.root, FILE, next); } catch { /* Storage unwritable: the next look reads the old record and may say an event again. */ }
      if (told.length) this.deps.alert(told.length === 1 ? told[0].split(': ')[0] : `${told.length} updates on your tasks' pull requests`, told.length === 1 ? told[0].split(': ').slice(1).join(': ') : told.join(' '));
      if (cleaned.length || left.length) this.deps.alert('Trace cleaned up finished work', [...cleaned, ...left].join(' '));
      if (told.length || cleaned.length || left.length) this.deps.changed();
    } catch { /* The task board could not be read: the next look tries again. */ }
    finally { this.looking = false; }
  }
  /** Says `key` once: false when it was said before (a restart keeps what was said). */
  private once(item: WatchRecord, key: string) { if (item.said.includes(key)) return false; item.said = [...item.said, key].slice(-200); return true; }
  private note(task: Task, text: string) { try { const current = this.deps.tasks.list().find((item) => item.id === task.id); if (current) this.deps.tasks.setNotes(task.id, withNote(current.notes, text)); } catch { /* The task was removed meanwhile. */ } }
  private async watch(task: Task, item: WatchRecord, fresh: boolean, told: string[]) {
    const pr = await this.deps.read(task.pullRequest!); item.head = pr.head;
    // An old pull request seen for the first time (Trace updated, or the setting turned on): its past is not news.
    const quiet = fresh && Date.now() - Date.parse(pr.createdAt) > SETTLED_AGE;
    const tell = (key: string, line: string) => { if (this.once(item, key) && !quiet) told.push(line); };
    if (pr.state !== 'OPEN') {
      item.ended = pr.state; this.once(item, pr.state);
      const line = pr.state === 'MERGED' ? `Pull request merged: ${quote(task.title)} is in the main branch.` : `Pull request closed: ${quote(task.title)} was closed without being merged.`;
      if (!quiet) told.push(line); this.note(task, pr.state === 'MERGED' ? 'Its pull request was merged.' : 'Its pull request was closed without being merged.'); return;
    }
    for (const review of pr.reviews) {
      if (!this.once(item, `review:${review.id}`) || quiet) continue;
      const what = review.state === 'APPROVED' ? 'approved' : review.state === 'CHANGES_REQUESTED' ? 'asked for changes to' : 'commented on';
      told.push(`New review: ${review.author} ${what} the pull request for ${quote(task.title)}.`);
      // Changes asked by someone with a say in the repository go to the agent too; anyone else's words stay with the person.
      if (review.state === 'CHANGES_REQUESTED' && review.trusted && task.sessionId && this.deps.channel(task.sessionId) === 'ready') await this.deps.send(task.sessionId, `[Trace] ${atEscaped(review.author)} asked for changes to the pull request for your task ${atEscaped(quote(task.title))} (${task.pullRequest}):\n\n${othersText(review.body.trim().slice(0, 3000)) || '(no comment; see the review on GitHub)'}\n\nMake the changes, commit them and push to branch ${pr.branch} (never force).`).catch(() => {});
    }
    const failed = pr.checks.filter((check) => check.bucket === 'fail'); const pending = pr.checks.some((check) => check.bucket === 'pending');
    if (failed.length) {
      // Once per commit (keys from older versions also carried the failing checks' fingerprint), with every failure: while other
      // checks on it still run, a matrix whose jobs fail minutes apart would otherwise be told job by job. A check that
      // stays pending (stuck, or waiting on someone) holds them back only FAIL_WAIT from the first failure seen.
      const head = pr.head.slice(0, 64); const key = `fail:${head}`;
      if (item.said.some((said) => said === key || said.startsWith(`${key}:`)) || quiet) { this.once(item, key); return; }
      if (pending) {
        const first = Number(item.said.find((said) => said.startsWith(`failing:${head}:`))?.split(':').at(-1)) || 0;
        if (!first) this.once(item, `failing:${head}:${Date.now()}`);
        if (!first || Date.now() - first < FAIL_WAIT) return;
      }
      const running = pending ? ' Other checks are still running.' : '';
      const channel = task.sessionId ? this.deps.channel(task.sessionId) : 'stopped';
      if (channel === 'ready') {
        const excerpt = await this.deps.excerpt(task.pullRequest!, failed[0]).catch(() => null);
        // What GitHub shows is others' text, and this goes with nobody pressing Send. The branch is this task's own, by its exact name.
        await this.deps.send(task.sessionId!, `[Trace] Checks failed on the pull request for your task ${atEscaped(quote(task.title))} (${task.pullRequest}): ${atEscaped(list(failed.map((check) => check.name)))}.${running}${excerpt ? `\n\nFrom the log of ${atEscaped(failed[0].name)}:\n${othersText(excerpt)}` : ''}\n\nFind the cause and fix it, run the checks here if you can, then commit and push to branch ${pr.branch} (never force).`);
        this.once(item, key); told.push(`Checks failed: ${list(failed.map((check) => check.name))} on ${quote(task.title)}. Its channel was asked to fix them.`);
      // Waiting on an approval: said at a later look, once it can be read.
      } else if (channel === 'stopped') {
        this.once(item, key); told.push(`Checks failed: ${list(failed.map((check) => check.name))} on ${quote(task.title)}. Its channel is not running, so ask an agent to fix them.`);
        this.note(task, `Checks failed on its pull request: ${list(failed.map((check) => check.name))}.`);
      }
      return;
    }
    const required = pr.required ? pr.checks.filter((check) => pr.required!.includes(check.name)) : pr.checks;
    if (required.length && !pending && required.every((check) => check.bucket === 'pass' || check.bucket === 'skipping')) tell(`pass:${pr.head}`, `Checks passed: ${pr.required ? 'the required checks' : 'every check'} on the pull request for ${quote(task.title)}. It is ready for you to merge.`);
  }
  private async clean(task: Task, item: WatchRecord, cleaned: string[], left: string[]) {
    if (item.ended === 'MERGED' && task.status === 'review' && this.once(item, 'settled')) {
      try { await this.deps.tasks.execute({ action: 'task-status', id: task.id, status: 'done' }); cleaned.push(`Moved ${quote(task.title)} to Done (its pull request was merged).`); } catch { /* Removed meanwhile. */ }
    }
    try {
      const removed = await this.deps.removeWorktree(task.directory, item.head ?? ''); item.cleaned = true;
      // Its branch goes too only when Git counts it merged (pruneBranches); its commits are on GitHub either way.
      if (removed) { cleaned.push(`Removed the worktree of ${quote(task.title)}; its work is on GitHub.`); this.note(task, `Its worktree (branch ${removed.branch}) was removed; its work is on GitHub.`); }
    } catch (error) {
      const why = error instanceof HubError ? error.code === 'WORKTREE_IN_USE' ? 'a channel still works in it. Close that channel and Trace removes it' : error.code === 'WORKTREE_UNPUSHED' ? 'it has commits that are not on GitHub' : error.code === 'WORKTREE_DIRTY' ? 'it has changes or ignored files (such as .env or build output) that would be lost' : error.code === 'WORKTREE_BUSY' || error.code === 'WORKTREE_SETTING_UP' ? '' : error.message.replace(/\.$/, '') : '';
      // Tried again each look (a channel closed, a push made); the reason is said once.
      if (why && this.once(item, `left:${error instanceof HubError ? error.code : ''}`)) { left.push(`Kept the worktree of ${quote(task.title)}: ${why}.`); this.note(task, `Its worktree was kept: ${why}.`); }
    }
  }
}

/** A failed check's log as `gh run view --log-failed` prints it: tab-separated job, step and a timestamped line. */
export function failureExcerpt(log: string) {
  const lines = log.split(/\r?\n/).map((line) => line.replace(/^[^\t]*\t[^\t]*\t(\d{4}-\d\d-\d\dT[\d:.]+Z )?/, '').trimEnd()).filter(Boolean);
  const marked = lines.filter((line) => /##\[error\]|\bFAIL(ED)?\b|\b(Error|ERROR|AssertionError|TypeError)\b[:\s]|npm ERR!|✗|×/.test(line));
  const text = [...new Set(marked)].slice(0, 12).map((line) => line.slice(0, 200)).join('\n');
  return text ? text.slice(0, 1500) : null;
}
const PR_URL = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/\d+$/;
/** Reads a pull request with gh (findGitHub), with fixed arguments, outside any project folder; what gh printed, even when it exits non-zero. */
export async function gh(args: string[], maxBuffer = 1024 * 1024): Promise<{ stdout: string; stderr: string; code: number }> {
  const env = await freshHostEnvironment(); const executable = await findGitHub(env);
  try { const output = await execFileTree(executable.file, [...executable.prefixArgs, ...args], { cwd: os.homedir(), env: { ...env, ...executable.extraEnv, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, timeout: 60_000, maxBuffer }); return { stdout: output.stdout.toString('utf8'), stderr: output.stderr.toString('utf8'), code: 0 }; }
  catch (error) { const failed = error as TreeError; if (failed.killed || typeof failed.code !== 'number') throw new HubError('PR_WATCH_GH', 'GitHub CLI did not answer.'); return { stdout: failed.stdout.toString('utf8'), stderr: failed.stderr.toString('utf8'), code: failed.code }; }
}
const checkList = z.array(z.object({ name: z.string(), bucket: z.string(), link: z.string().optional().default(''), workflow: z.string().optional().default('') }));
/** A pull request's state, reviews and checks, from `gh pr view` and `gh pr checks` (its required checks too, when the branch has any). */
export async function readPullRequest(url: string): Promise<PullRequestState> {
  if (!PR_URL.test(url)) throw new HubError('PR_WATCH_URL', 'Not a GitHub pull request link.');
  const view = await gh(['pr', 'view', url, '--json', 'state,headRefOid,headRefName,createdAt,reviews']);
  if (view.code !== 0) throw new HubError('PR_WATCH_GH', 'GitHub CLI could not read the pull request.');
  const pr = z.object({ state: z.enum(['OPEN', 'MERGED', 'CLOSED']), headRefOid: z.string(), headRefName: z.string(), createdAt: z.string(), reviews: z.array(z.object({ id: z.string(), author: z.object({ login: z.string() }).nullable().optional(), authorAssociation: z.string().optional(), state: z.string(), body: z.string().optional().default('') })) }).parse(JSON.parse(view.stdout));
  const reviews = pr.reviews.filter((review) => review.state !== 'PENDING').map((review) => ({ id: review.id, author: review.author?.login ?? 'Someone', state: review.state, body: review.body, trusted: ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(review.authorAssociation ?? '') }));
  if (pr.state !== 'OPEN') return { state: pr.state, head: pr.headRefOid, branch: pr.headRefName, createdAt: pr.createdAt, reviews, checks: [], required: null };
  // gh exits 8 while checks are pending and 1 when one failed or none are reported, still printing the JSON it has.
  const all = await gh(['pr', 'checks', url, '--json', 'name,bucket,link,workflow']);
  const checks = all.stdout.trim().startsWith('[') ? checkList.parse(JSON.parse(all.stdout)) : [];
  const asked = await gh(['pr', 'checks', url, '--required', '--json', 'name,bucket']);
  const required = asked.stdout.trim().startsWith('[') ? checkList.parse(JSON.parse(asked.stdout)).map((check) => check.name) : null;
  return { state: pr.state, head: pr.headRefOid, branch: pr.headRefName, createdAt: pr.createdAt, reviews, checks, required: required?.length ? required : null };
}
/** A few lines of a failed GitHub Actions job's log (`gh run view --job <id> --log-failed`); null for other checks, or a log too big to read cheaply. */
export async function readFailure(url: string, check: PullRequestCheck): Promise<string | null> {
  const repo = url.match(PR_URL); const job = check.link.match(/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/actions\/runs\/\d+\/job(?:s)?\/(\d+)/)?.[1];
  if (!repo || !job) return null;
  const log = await gh(['run', 'view', '--job', job, '--log-failed', '--repo', `${repo[1]}/${repo[2]}`], 8 * 1024 * 1024).catch(() => null);
  return log && log.code === 0 ? failureExcerpt(log.stdout) : null;
}
