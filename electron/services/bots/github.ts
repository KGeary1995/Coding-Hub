import { z } from 'zod';
import { githubRepo, type GitHubEvent } from '../../../shared/bots';
import { load, save } from '../workbench/local-store';

/**
 * GitHub events for bot routines (docs/bots.md, section 5.2), read every 2 minutes with the person's gh, as the PR watch
 * reads pull requests (pr-watch.ts `gh`): open pull requests (new, new commits), their check runs (failed), new issues
 * and new comments, in the repositories routines name. What was seen is kept in bots-github.json, so a restart says
 * nothing again; a repository's first look only records what is there.
 */
export const GITHUB_INTERVAL = 120_000;
const FILE = 'bots-github.json'; const KEEP = 500;
const seenSchema = z.object({ prs: z.record(z.string().max(12), z.string().max(64)), top: z.number().int().nonnegative().optional(), checked: z.array(z.string().max(64)).max(KEEP), issues: z.array(z.number().int()).max(KEEP), comments: z.array(z.number().int()).max(KEEP) }).strict();
type Seen = z.infer<typeof seenSchema>;
export interface WatchedRoutine { botId: string; routineId: string; repos: string[]; events: GitHubEvent[] }
export interface GitHubWatchDeps {
  /** `gh api <path>`'s JSON; throws when gh cannot read it. */
  api(path: string): Promise<unknown>;
  routines(): WatchedRoutine[];
  fire(botId: string, routineId: string, fired: string, details: string): void;
  /** An update, a restart or a backup is under way: this look waits for the next. */
  held(): boolean;
}
const pullSchema = z.array(z.object({ number: z.number().int(), title: z.string(), html_url: z.string(), user: z.object({ login: z.string() }).nullable().optional(), body: z.string().nullable().optional(), head: z.object({ sha: z.string() }) }).passthrough());
const issueSchema = z.array(z.object({ number: z.number().int(), title: z.string(), html_url: z.string(), user: z.object({ login: z.string() }).nullable().optional(), body: z.string().nullable().optional(), pull_request: z.unknown().optional() }).passthrough());
const commentSchema = z.array(z.object({ id: z.number().int(), html_url: z.string(), issue_url: z.string(), user: z.object({ login: z.string() }).nullable().optional(), body: z.string().nullable().optional() }).passthrough());
const checksSchema = z.object({ check_runs: z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable() }).passthrough()) }).passthrough();
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required']);
const text = (value: string | null | undefined, limit = 2000) => (value ?? '').trim().slice(0, limit);
const keep = <T>(list: T[]) => list.slice(-KEEP);
/** Open pull requests are read 100 at a time, at most this many pages (GitHub's most recently updated first). */
const PULL_PAGES = 3; const PER_PAGE = 100;

export class GitHubWatch {
  private looking = false; private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private root: string, private deps: GitHubWatchDeps) {}
  start() { if (!this.timer) { this.timer = setInterval(() => void this.look(), GITHUB_INTERVAL); this.timer.unref?.(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private records(): Record<string, Seen> {
    let raw: Record<string, unknown> = {}; try { raw = load(this.root, FILE, z.record(z.string().max(210), z.unknown()), {}); } catch { return {}; }
    return Object.fromEntries(Object.entries(raw).flatMap(([repo, value]) => { const parsed = seenSchema.safeParse(value); return parsed.success ? [[repo, parsed.data]] : []; }));
  }
  /** One look at every watched repository. Never throws. */
  async look(): Promise<void> {
    if (this.looking || this.deps.held()) return; this.looking = true;
    try {
      const routines = this.deps.routines(); const repos = [...new Set(routines.flatMap((routine) => routine.repos.filter(githubRepo).map((repo) => repo.toLowerCase())))];
      if (!repos.length) return;
      const saved = this.records(); const next: Record<string, Seen> = {};
      for (const repo of repos) {
        // Read into a copy, kept only once every read of the repository succeeded: a failed read mid-way leaves what was
        // seen as it was, so the events it found are found again next time instead of being recorded and never told.
        const known = saved[repo]; const seen: Seen = known ? structuredClone(known) : { prs: {}, checked: [], issues: [], comments: [] };
        const events: { kind: GitHubEvent; fired: string; details: string }[] = [];
        try { await this.read(repo, seen, !known, events); next[repo] = seen; } catch { if (known) next[repo] = known; continue; }
        for (const event of events) for (const routine of routines) if (routine.events.includes(event.kind) && routine.repos.some((item) => item.toLowerCase() === repo)) this.deps.fire(routine.botId, routine.routineId, event.fired, event.details);
      }
      try { save(this.root, FILE, next); } catch { /* Storage unwritable: an event may be said again. */ }
    } catch { /* The bots could not be read: the next look tries again. */ }
    finally { this.looking = false; }
  }
  private async read(repo: string, seen: Seen, first: boolean, events: { kind: GitHubEvent; fired: string; details: string }[]) {
    const pulls: z.infer<typeof pullSchema> = []; let capped = false;
    for (let page = 1; page <= PULL_PAGES; page++) {
      const read = pullSchema.parse(await this.deps.api(`repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`));
      pulls.push(...read); if (read.length < PER_PAGE) break; capped = page === PULL_PAGES;
    }
    // GitHub numbers pull requests and issues in one rising sequence, so one opened since the last look is numbered above
    // every pull request seen before; one not seen only because it was past the pages read is not new.
    const top = seen.top ?? Math.max(0, ...Object.keys(seen.prs).map(Number));
    // Check runs can be refused where the rest is read (a token without the checks scope: 403): that look skips them for
    // the repository, the commits stay unchecked for the next, and its pull requests, issues and comments are still told.
    let checks = true;
    for (const pull of pulls) {
      const key = String(pull.number); const before = seen.prs[key]; seen.prs[key] = pull.head.sha;
      const about = `Pull request #${pull.number} "${pull.title}" by ${pull.user?.login ?? 'someone'} in ${repo}\n${pull.html_url}`;
      if (first) { seen.checked = keep([...seen.checked, pull.head.sha]); continue; }
      if (before === undefined) { if (pull.number > top) events.push({ kind: 'pr-opened', fired: `GitHub: pull request #${pull.number} opened in ${repo}`, details: `${about}\n\n${text(pull.body)}` }); }
      else if (before !== pull.head.sha) events.push({ kind: 'pr-updated', fired: `GitHub: new commits on pull request #${pull.number} in ${repo}`, details: about });
      if (!checks || seen.checked.includes(pull.head.sha)) continue;
      // Once per commit, when a check failed; a commit whose checks all passed is not looked at again.
      let runs; try { runs = checksSchema.parse(await this.deps.api(`repos/${repo}/commits/${pull.head.sha}/check-runs?per_page=50`)).check_runs; } catch { checks = false; continue; }
      const failed = runs.filter((run) => run.conclusion && FAILED.has(run.conclusion));
      if (failed.length) { seen.checked = keep([...seen.checked, pull.head.sha]); events.push({ kind: 'checks-failed', fired: `GitHub: checks failed on pull request #${pull.number} in ${repo}`, details: `${about}\nFailed: ${failed.map((run) => run.name).slice(0, 10).join(', ')}` }); }
      else if (runs.length && runs.every((run) => run.status === 'completed')) seen.checked = keep([...seen.checked, pull.head.sha]);
    }
    seen.top = Math.max(top, ...pulls.map((pull) => pull.number));
    // Closed pull requests leave the record, so it stays small; past the pages read, one not listed may still be open.
    if (!capped) for (const key of Object.keys(seen.prs)) if (!pulls.some((pull) => String(pull.number) === key)) delete seen.prs[key];
    const issues = issueSchema.parse(await this.deps.api(`repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=30`)).filter((issue) => !issue.pull_request);
    for (const issue of issues) {
      if (seen.issues.includes(issue.number)) continue; seen.issues = keep([...seen.issues, issue.number]);
      if (!first) events.push({ kind: 'issue-opened', fired: `GitHub: issue #${issue.number} opened in ${repo}`, details: `Issue #${issue.number} "${issue.title}" by ${issue.user?.login ?? 'someone'} in ${repo}\n${issue.html_url}\n\n${text(issue.body)}` });
    }
    const comments = commentSchema.parse(await this.deps.api(`repos/${repo}/issues/comments?sort=created&direction=desc&per_page=30`));
    for (const comment of comments) {
      if (seen.comments.includes(comment.id)) continue; seen.comments = keep([...seen.comments, comment.id]);
      const number = comment.issue_url.match(/\/(\d+)$/)?.[1] ?? '?';
      if (!first) events.push({ kind: 'issue-comment', fired: `GitHub: new comment on #${number} in ${repo}`, details: `Comment by ${comment.user?.login ?? 'someone'} on #${number} in ${repo}\n${comment.html_url}\n\n${text(comment.body)}` });
    }
  }
}
