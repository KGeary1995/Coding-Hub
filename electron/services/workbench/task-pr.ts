import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { looksSecret } from '../../../shared/secret-files';
import type { Task } from '../../../shared/workbench';
import { HubError } from '../cli/engine-adapter';
import { noHookGitOptions } from '../repository/git-safety';
import { createPullRequest, deliveryCommand, gitHubRepository, pullRequestUrl, type Delivery } from './delivery';
import { bindingProblem, limited, matchesScope, type Tasks } from './tasks';
import type { CheckResult } from './auto-checks';
import { filesState, repositoryState } from './repository-state';

/** Whether GitHub CLI is there and signed in (Settings → Accounts). */
export type GitHubSignIn = 'signed-in' | 'signed-out' | 'missing' | 'unknown';
export interface TaskPullRequestDeps {
  enabled(): boolean;
  tasks: Pick<Tasks, 'list' | 'setNotes' | 'execute'>;
  delivery: Pick<Delivery, 'inspect' | 'hold'>;
  /** The project's automatic checks on its files as they are now (AutoChecks.settled), with the files they ran on (`tested`, repositoryState); null when it has none or they are off. */
  checks(folder: string, sessionId: string): Promise<Pick<CheckResult, 'passed' | 'summary' | 'tested' | 'unsettled'> | null>;
  /** The folder the task's channel works in: its running program's, else where it is saved to start; null when Trace cannot tell (the channel is gone). */
  channelFolder?(sessionId: string): string | null;
  /** The task channel's agent as people call it ("Gemini") and its last reply; reply is null when Trace cannot read that agent's conversation. */
  agent(sessionId: string | null): { name: string | null; reply: string | null };
  github(): Promise<GitHubSignIn>;
  /** A task changed: the window reads the board again. */
  changed(): void;
  /** Opens the pull request and returns what gh printed (createPullRequest); tests pass a fake, as gh cannot run there. */
  openPullRequest?(folder: string, request: { repository?: string; head: string; base: string; title: string; body: string; draft: boolean }): Promise<string>;
  /** Whether a remote's URL is on GitHub; tests count a local bare repository as one. */
  isGitHub?(url: string): boolean;
  /** The branch a task's pull request is opened from, and whether it is in another repository (a fork), or null when it cannot be read (pullRequestHead); tests pass a fake. */
  pullRequestHead?(folder: string, url: string): Promise<{ branch: string; fork: boolean } | null>;
}

/** A note Trace adds says why there is no pull request; the reason starts every one, so move the task back to try again. */
const AGAIN = 'Then move the task to Ready for review again.';
/** Notes Trace wrote start with this; each new one replaces the last, so retries do not pile up. */
const MARK = 'Trace: ';
const onGitHub = (url: string) => /(^|[@/])github\.com[/:]/i.test(url.trim());
/** A branch name from the task's title: trace/add-dark-mode-switch. */
export const branchName = (title: string) => `trace/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'task'}`;
/** A branch Trace made for this task: its name from the title, or that name with the number added when it was taken. */
const ownBranch = (title: string, branch: string) => branch === branchName(title) || (branch.startsWith(`${branchName(title)}-`) && /^\d+$/.test(branch.slice(branchName(title).length + 1)));
export { gitHubRepository, looksSecret };
/** Up to five names, then how many more. */
const some = (names: string[]) => `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`;
/** The task's notes with Trace's note in place of its last one, on one line, within the 2000 characters notes hold. */
export function withNote(notes: string, note: string) {
  const kept = notes.split('\n').filter((line) => !line.startsWith(MARK)).join('\n').trim(); const line = MARK + note.replace(/\s+/g, ' ').trim().slice(0, 900);
  const value = kept ? `${kept}\n${line}` : line; return value.length > 2000 ? `…${value.slice(-1999)}` : value;
}
/** Why nothing was opened, as the task shows it: what happened and what to do. */
class Refusal extends Error {}
/** A pull request's head branch, read with gh (`gh pr view`); null when gh cannot read it or says something else. */
export async function pullRequestHead(folder: string, url: string) {
  if (pullRequestUrl(url) !== url) return null;
  try { const read = JSON.parse((await deliveryCommand(folder, 'gh', ['pr', 'view', url, '--json', 'headRefName,isCrossRepository'], 30000)).toString()) as { headRefName?: unknown; isCrossRepository?: unknown }; return typeof read.headRefName === 'string' && read.headRefName ? { branch: read.headRefName, fork: read.isCrossRepository === true } : null; }
  catch { return null; }
}

/**
 * Pull requests for finished tasks (1.39.0): when a task moves to Ready for review in a GitHub project, and its checks
 * pass, Trace commits the task's changes (only its files when it has some; never new files that look like secrets) on a
 * branch of its own, pushes it and opens a pull request with a summary, then puts the link on the task. Turning this on
 * stands in for Ship's confirmations for this flow only. Nothing is ever forced, and only a branch Trace made for the task
 * is pushed (never main, develop or another shared branch); when something is missing, nothing is changed and a note on
 * the task says why. What is pushed is what the checks passed: files that changed after them, or while they were
 * committed, or a channel now working in another project, stop it.
 */
export class TaskPullRequests {
  private working = new Set<string>();
  constructor(private deps: TaskPullRequestDeps) {}
  get running() { return this.working.size > 0; }
  /** A task moved to Ready for review: its pull request, or a note saying why there is none. Never throws. */
  async ready(id: string): Promise<void> {
    if (!this.deps.enabled() || this.working.has(id)) return;
    const task = this.deps.tasks.list().find((item) => item.id === id); if (!task || task.status !== 'review') return;
    this.working.add(id);
    try {
      const done = await this.deliver(task); if (!done) return;
      // Edited to another folder while its pull request was opened: that pull request is the old folder's work, never this task's link.
      const moved = done.url && this.deps.tasks.list().find((item) => item.id === id)?.directory !== task.directory;
      this.note(id, moved ? `A pull request was opened from ${task.directory}, where this task was until it was changed: ${done.url}. It is not linked to this task.` : done.note, moved ? undefined : done.url);
    }
    catch (error) { this.note(id, error instanceof Refusal ? error.message : `No pull request was opened: ${error instanceof HubError ? error.message : 'something unexpected went wrong.'}`); }
    finally { this.working.delete(id); this.deps.changed(); }
  }
  private note(id: string, note: string, url?: string) {
    try {
      const task = this.deps.tasks.list().find((item) => item.id === id); if (!task) return;
      this.deps.tasks.setNotes(id, withNote(task.notes, note));
      if (url) void this.deps.tasks.execute({ action: 'task-pr', id, url });
    } catch { /* The task was removed meanwhile. */ }
  }
  private git(cwd: string, args: string[], timeout?: number) { return deliveryCommand(cwd, 'git', args, timeout).then((output) => output.toString().trim()); }
  private async deliver(task: Task): Promise<{ note: string; url?: string } | null> {
    const first = await this.deps.delivery.inspect(task.directory).catch((error) => { if (error instanceof HubError && error.code === 'NOT_A_REPOSITORY') throw new Refusal('No pull request: this project does not use Git, so there is nothing to send to GitHub.'); throw error; });
    const root = first.directory; const isGitHub = this.deps.isGitHub ?? onGitHub;
    // origin first, as people and GitHub name it; else the first remote on GitHub.
    const remotes = [...first.remotes].sort((a, b) => Number(b === 'origin') - Number(a === 'origin')); let remote: string | null = null; let remoteUrl = '';
    for (const name of remotes) { const url = await this.git(root, ['remote', 'get-url', '--push', name]).catch(() => ''); if (isGitHub(url)) { remote = name; remoteUrl = url; break; } }
    if (!remote) throw new Refusal(`No pull request: this project is not on GitHub yet. Publish it to GitHub (GitHub Desktop or "gh repo create" can do it). ${AGAIN}`);
    const signIn = await this.deps.github();
    if (signIn !== 'signed-in') throw new Refusal(signIn === 'missing' ? `No pull request: GitHub CLI is not installed. Install it and sign in to GitHub in Settings → Accounts to have pull requests opened for you. ${AGAIN}` : signIn === 'signed-out' ? `No pull request: sign in to GitHub in Settings → Accounts to have pull requests opened for you. ${AGAIN}` : `No pull request: Trace could not tell whether GitHub is signed in. Check Settings → Accounts. ${AGAIN}`);
    // The channel may work in another project or folder since the task was saved or sent: its work is not this folder's changes.
    const bound = async () => { const problem = task.sessionId && this.deps.channelFolder ? await bindingProblem(task, this.deps.channelFolder(task.sessionId)) : null; if (problem) throw new Refusal(`No pull request: ${problem} ${AGAIN}`); };
    await bound();
    /**
     * Whether the task still waits in Ready for review as this try read it: false once it was moved on or removed (nothing
     * more is done), refused once it was edited to another folder, channel or files (the checks ran for what it was).
     */
    const still = () => {
      const now = this.deps.tasks.list().find((item) => item.id === task.id); if (now?.status !== 'review') return false;
      if (now.directory !== task.directory || now.sessionId !== task.sessionId || now.scope.join('\n') !== task.scope.join('\n')) throw new Refusal(`No pull request: this task was changed while Trace worked on it (its folder, channel or files), so what was checked is not what it asks for now. ${AGAIN}`);
      return true;
    };
    const checks = task.sessionId ? await this.deps.checks(task.directory, task.sessionId) : null;
    if (checks?.unsettled) throw new Refusal(`No pull request: ${checks.summary} ${AGAIN}`);
    if (checks && !checks.passed) throw new Refusal(`No pull request: the project's checks did not pass (${checks.summary.replace(/\.$/, '')}). Fix them, or ask the agent to. ${AGAIN}`);
    if (checks && checks.tested === null) throw new Refusal(`No pull request: Trace could not tell which files the checks ran on (too many changed files, or Git did not answer), so it cannot make sure it sends what passed. Commit or set aside some changes. ${AGAIN}`);
    // The checks can take minutes: the person may have moved the task on, or the files changed, meanwhile.
    if (!still()) return null;
    // A task with a pull request sends its changes to that pull request's branch, whatever its name: one opened before 1.59.2
    // from a managed worktree is on coding-hub/<uuid>, and the title may have changed since (not the trace/<title> made now).
    const head = task.pullRequest ? await (this.deps.pullRequestHead ?? pullRequestHead)(root, task.pullRequest) : null;
    if (task.pullRequest && !head) throw new Refusal(`No changes sent: Trace could not read which branch its pull request (${task.pullRequest}) is on. Check that GitHub can be reached and the pull request still exists. ${AGAIN}`);
    // A pull request attached from another repository would get this project's push under a branch name it happens to share.
    const prRepo = task.pullRequest ? gitHubRepository(task.pullRequest) : null; const pushRepo = gitHubRepository(remoteUrl);
    if (prRepo && pushRepo && prRepo !== pushRepo) throw new Refusal(`No changes sent: its pull request (${task.pullRequest}) is in another repository than ${remote} (${pushRepo}), so Trace does not push there.`);
    if (head?.fork) throw new Refusal(`No changes sent: its pull request is opened from another repository (a fork), which Trace does not push to. Push branch ${head.branch} there yourself.`);
    return this.deps.delivery.hold(root, async () => {
      await bound(); if (!still()) return null;
      const status = await this.deps.delivery.inspect(root); const all = [...new Set([...status.staged, ...status.unstaged])];
      // Only files in the task's folder (all of it, the repository's top or a folder in it, when it has no files of its own;
      // its checks ran there), and only its files when it has some (paths from the repository's top, scopes from the
      // task's folder); other channels' work stays as it is, uncommitted. New files that look like secrets are never added.
      const within = path.relative(root, task.directory).replace(/\\/g, '/'); const inScope = (file: string) => (!within || file.startsWith(`${within}/`)) && (!limited(task) || matchesScope(within ? file.slice(within.length + 1) : file, task.scope));
      // New is untracked, or added to the index since the last commit (an agent may have run git add on its .env).
      const untracked = new Set((await this.git(root, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean));
      const added = new Set((await this.git(root, ['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=A'])).split('\0').filter(Boolean));
      const outside = all.filter((file) => !inScope(file)); const secrets = all.filter((file) => inScope(file) && (untracked.has(file) || added.has(file)) && looksSecret(file));
      const changes = all.filter((file) => inScope(file) && !secrets.includes(file));
      const left = [...(outside.length ? [`${outside.length === 1 ? '1 file' : `${outside.length} files`} outside the task's files (${some(outside)})`] : []), ...(secrets.length ? [`new files that may hold secrets (${some(secrets)})`] : [])];
      const leftOut = left.length ? ` Left out of the commit: ${left.join('; ')}.` : '';
      const { base, tip } = await this.defaultBranch(root, remote!);
      // Null: nothing to compare with. A commit here then proves nothing: taken for work to send, it pushed an empty branch.
      const ahead = !status.head ? 0 : tip ? await this.git(root, ['rev-list', '--count', `${tip}..HEAD`]).then(Number, () => null) : null;
      if (!changes.length && ahead === null) throw new Refusal(`No pull request: no changed files, and Trace could not compare this project with ${base} on GitHub to see whether its commits are there already.${leftOut} Run git fetch in the project. ${AGAIN}`);
      if (!changes.length && !ahead) throw new Refusal(`No pull request: there are no changes ${all.length ? 'in this task\'s files' : 'in this project'} to send.${leftOut} Move the task to Ready for review again once there are.`);
      // What is committed must be what the checks passed (`tested`): its files are read now, then the folder as the checks
      // saw it (a change in between shows there), and the same files again once committed.
      // Files the commit leaves out were there when the checks ran: what would be pushed (a new commit, or HEAD as it is) was never checked without them.
      const kept = [...outside, ...secrets];
      if (checks && kept.length) throw new Refusal(`No pull request: the checks ran with changed files this pull request would leave out (${some(kept)}), so what it would send was never checked on its own. Commit, stash or remove those files, or do the task in a worktree of its own (Start in worktree). ${AGAIN}`);
      const paths = [...new Set([...changes, ...changes.flatMap((file) => status.renames[file] ? [status.renames[file]] : [])])];
      const before = checks ? await filesState(root, paths) : null;
      if (checks && before === null) throw new Refusal(`No pull request: the task's changed files are too large for Trace to read (over 256 MB), so it cannot make sure it sends what the checks passed. Commit or set aside some of them. ${AGAIN}`);
      // The commit checked out, read before the folder is compared with what the checks saw ('' in a repository with none): what
      // the new commit holds is read against it, and with nothing to commit it is what is sent.
      const from = await this.git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => ''); let send = from;
      if (checks && await repositoryState(task.directory).catch(() => null) !== checks.tested) throw new Refusal(`No pull request: files changed after the checks passed, so Trace would send something they did not check. ${AGAIN} Trace checks them again first.`);
      let branch = status.branch ?? '';
      // Its pull request's branch only when that is the one checked out here: committing elsewhere and pushing there could send other work.
      if (head) { if (branch !== head.branch) throw new Refusal(`No changes sent: its pull request is on branch ${head.branch}, but this folder is on ${branch ? `branch ${branch}` : 'no branch'}. Switch to ${head.branch}. ${AGAIN}`); }
      // A branch Trace made for this task is used again; any other (main, develop, release/…, someone's feature) is never pushed to.
      else if (!branch || !ownBranch(task.title, branch)) {
        branch = branchName(task.title); for (let n = 2; await this.exists(root, remote!, branch); n++) branch = `${branchName(task.title)}-${n}`;
        // Only HEAD moves to the new branch (the same commit); the repository's checkout hooks are not run for it.
        await this.git(root, [...noHookGitOptions(), 'switch', '-c', branch]);
      }
      if (branch === base) throw new Refusal('No pull request: Trace never pushes to the main branch.');
      // The commit leaves them out (--only); out of the index too, so a later commit does not take them. Only the index: the files stay.
      const stagedSecrets = secrets.filter((file) => added.has(file));
      if (stagedSecrets.length) await this.git(root, ['rm', '--cached', '-f', '-q', '--', ...stagedSecrets]);
      if (changes.length) {
        // As Ship commits: the repository's own hooks run.
        // Exactly these paths (literal, GIT_LITERAL_PATHSPECS), from a file: no command-line limit. A renamed file's old path goes too.
        const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'trace-task-pr-')); const list = (name: string, names: string[]) => { const file = path.join(folder, name); fs.writeFileSync(file, names.join('\0')); return file; };
        /** Whether any of the task's paths differ from the last commit: in the index (`cached`), else on disk. */
        const differs = (cached: boolean, commit = 'HEAD') => this.git(root, ['diff', ...(cached ? ['--cached'] : []), '--no-ext-diff', '--name-only', '-z', '--no-renames', commit]).then((text) => text.split('\0').some((file) => paths.includes(file)), () => true);
        try {
          const add = changes.filter((file) => status.unstaged.includes(file));
          if (add.length) await this.git(root, ['add', `--pathspec-from-file=${list('add', add)}`, '--pathspec-file-nul']);
          // Added, they can hold just what the last commit does (a try stopped after a hook changed its commit): nothing to commit, that commit is sent.
          if (await differs(true)) await this.git(root, ['commit', '--only', `--pathspec-from-file=${list('commit', paths)}`, '--pathspec-file-nul', '-m', task.title, '-m', `Task: ${task.title}${task.details ? `\n\n${task.details}` : ''}`], 120000).catch((error) => { throw new Refusal(`No pull request: Git could not commit the changes on branch ${branch}. ${error instanceof HubError ? error.message : ''}`); });
          else if (ahead === 0) throw new Refusal(`No pull request: there are no changes in this task's files to send. Move the task to Ready for review again once there are.`);
        } finally { await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {}); }
        // From here on this commit, by its id: another program may commit on the branch before it is pushed.
        send = await this.git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '');
        // Files that changed while they were committed (another program, or the repository's own hooks, such as a formatter)
        // make a commit the checks did not see: it stays here, unpushed, and the next try checks it first.
        // A hook can also put other files in the commit (git add in pre-commit): files the task did not have, in a state no check saw.
        const committed = (await this.git(root, from ? ['diff', '--no-ext-diff', '--name-only', '-z', '--no-renames', from, send] : ['ls-tree', '-r', '--name-only', '-z', send]).catch(() => null))?.split('\0').filter(Boolean) ?? null;
        const beyond = committed?.filter((file) => !paths.includes(file)) ?? [];
        if (checks && (committed === null || beyond.length)) throw new Refusal(`No pull request: ${committed === null ? `Trace could not read what the commit on branch ${branch} holds` : `the repository's own hooks put files in the commit on branch ${branch} that Trace did not (${some(beyond)})`}, so it is not what the checks passed. It was not pushed. ${AGAIN} Trace checks the commit first.`);
        if (checks && (await differs(false, send) || await filesState(root, paths) !== before)) throw new Refusal(`No pull request: files changed while Trace committed them (the repository's own hooks, or another program), so the commit on branch ${branch} is not what the checks passed. It was not pushed. ${AGAIN} Trace checks the commit first.`);
      }
      // The commit can take minutes (hooks): a task changed meanwhile is not sent as it was.
      if (!still()) return null;
      if (!send) throw new Refusal(`No pull request: Trace could not read the commit on branch ${branch}, so it was not pushed. ${AGAIN}`);
      // Never forced: a push GitHub refuses stops here, with what it said. The commit's id, not HEAD, which may have moved on.
      await this.git(root, ['push', '--', remote!, `${send}:refs/heads/${branch}`], 120000).catch((error) => { throw new Refusal(`No pull request: GitHub did not accept the push of branch ${branch}. Your changes are committed on it here. ${error instanceof HubError ? error.message : ''}`); });
      if (task.pullRequest) return { note: `Sent the new changes to its pull request on branch ${branch}.${leftOut}` };
      const files = !tip ? changes : await this.git(root, ['diff', '--name-only', `${tip}...${send}`]).then((text) => text.split(/\r?\n/).filter(Boolean), () => changes);
      // In the repository it was pushed to, said outright: gh would send it to a remote named upstream, someone else's when this one is a fork.
      const output = await (this.deps.openPullRequest ?? createPullRequest)(root, { ...(pushRepo ? { repository: pushRepo } : {}), head: branch, base, title: task.title, body: this.body(task, files, checks), draft: false });
      const url = pullRequestUrl(output);
      if (!url) throw new Refusal(`No pull request: branch ${branch} is on GitHub, but GitHub did not give back a pull request link. Open one from the branch on GitHub.`);
      return { note: `Opened a pull request from branch ${branch}.${leftOut}`, url };
    });
  }
  /**
   * GitHub's main branch and the commit to compare with. Asked of GitHub first: Git never updates its own record (origin/HEAD)
   * when the main branch is renamed or changed there, and the pull request would go to the old one. The record is for when
   * GitHub does not answer. The commit is GitHub's when this copy has it, else the branch as last fetched; one never
   * fetched here (renamed, and gone on since) is fetched now, and null when that fails.
   */
  private async defaultBranch(root: string, remote: string): Promise<{ base: string; tip: string | null }> {
    const heard = await this.git(root, ['ls-remote', '--symref', '--', remote, 'HEAD'], 30000).catch(() => '');
    const asked = heard.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1]; const sha = heard.match(/^([a-f0-9]{40,64})\s+HEAD/m)?.[1];
    const known = asked ? '' : await this.git(root, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]).catch(() => '');
    const base = asked ?? (known.startsWith(`${remote}/`) ? known.slice(remote.length + 1) : '');
    if (!base) throw new Refusal(`No pull request: Trace could not tell which branch is this project's main branch on GitHub. Check that GitHub can be reached. ${AGAIN}`);
    const has = (commit: string) => this.git(root, ['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false); const fetched = `refs/remotes/${remote}/${base}`;
    const tip = async () => asked && sha && await has(sha) ? sha : await has(fetched) ? fetched : null; const now = await tip(); if (now || !asked) return { base, tip: now };
    await this.git(root, ['fetch', '--no-tags', '--no-recurse-submodules', '--', remote, `refs/heads/${base}`], 120000).catch(() => {}); return { base, tip: await tip() };
  }
  private async exists(root: string, remote: string, branch: string) {
    for (const ref of [`refs/heads/${branch}`, `refs/remotes/${remote}/${branch}`]) if (await this.git(root, ['rev-parse', '--verify', '--quiet', ref]).then(() => true, () => false)) return true;
    return false;
  }
  /** The pull request's description, in plain words: the task, what the agent said, the files and the checks. */
  private body(task: Task, files: string[], checks: { passed: boolean; summary: string } | null) {
    const agent = this.deps.agent(task.sessionId);
    return [`## Task`, task.title, ...(task.details ? ['', task.details] : []), ...(agent.name ? ['', `Done by ${agent.name}.`] : []),
      '', `## What the agent said`, agent.reply ? agent.reply.slice(-6000) : `${agent.name ? `${agent.name}'s` : 'The agent\'s'} summary of its work was not available.`,
      '', `## Files changed`, ...(files.length ? files.slice(0, 100).map((file) => `- \`${file}\``) : ['None listed.']), ...(files.length > 100 ? [`- …and ${files.length - 100} more`] : []),
      '', `## Checks`, checks ? checks.summary : 'No automatic checks ran: the project defines none, or they are turned off in Trace\'s Settings.',
      '', '---', 'Opened by Trace when the task was marked ready for review.'].join('\n');
  }
}
