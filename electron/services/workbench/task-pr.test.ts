import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Task } from '../../../shared/workbench';
import { Delivery } from './delivery';
import { Tasks } from './tasks';
import type { Verification } from './verification';
import { branchName, gitHubRepository, looksSecret, TaskPullRequests, withNote, type GitHubSignIn, type TaskPullRequestDeps } from './task-pr';
import { repositoryState } from './repository-state';
import { AutoChecks, type AutoCheck } from './auto-checks';
/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
// The commit runs git with the user's environment; CI runners have no commit identity configured.
const identity = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' }; const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const [key, value] of Object.entries(identity)) { saved[key] = process.env[key]; process.env[key] = value; } });
afterAll(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
function folder() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-task-pr-')); roots.push(dir); return dir; }
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const PR = 'https://github.com/owner/repo/pull/12';

/** A project on "GitHub" (a bare repository standing in for it) with one commit on main, and a Tasks board with one task in review. */
async function setup(options: { remote?: boolean; knownHead?: boolean; signIn?: GitHubSignIn; checks?: { passed: boolean; summary: string } | null; checksWith?: TaskPullRequestDeps['checks']; channelFolder?: () => string | null; agent?: { name: string | null; reply: string | null }; task?: Partial<Task>; scope?: string[]; prHead?: { branch: string; fork: boolean } | null; onOpen?: () => Promise<unknown> } = {}) {
  const work = folder(); const remote = folder();
  git(remote, 'init', '--bare', '-b', 'main');
  git(work, 'init', '-b', 'main'); git(work, 'config', 'commit.gpgsign', 'false'); fs.writeFileSync(path.join(work, 'README.md'), 'hello\n'); git(work, 'add', '.'); git(work, 'commit', '-m', 'Start');
  if (options.remote !== false) { git(work, 'remote', 'add', 'origin', remote); git(work, 'push', 'origin', 'main'); if (options.knownHead !== false) git(work, 'remote', 'set-head', 'origin', 'main'); }
  const tasks = new Tasks(folder(), {} as Verification);
  const created = await tasks.execute({ action: 'task-save', title: 'Add a dark mode switch', details: 'In Settings.', directory: work, sessionId: '00000000-0000-4000-8000-000000000001', scope: options.scope ?? ['**'], status: 'review', notes: 'Look at the colours.', verificationId: null }) as Task;
  if (options.task?.pullRequest) await tasks.execute({ action: 'task-pr', id: created.id, url: options.task.pullRequest });
  const opened: { folder: string; head: string; base: string; title: string; body: string }[] = []; let changed = 0;
  const deps: TaskPullRequestDeps = { enabled: () => true, tasks, delivery: new Delivery(async () => true, () => {}), changed: () => { changed++; },
    // As AutoChecks.settled says: the files as they were when the checks ran (`tested`).
    checks: options.checksWith ?? (async (cwd) => { const result = options.checks === undefined ? { passed: true, summary: 'Checks passed: npm test' } : options.checks; return result && { ...result, tested: await repositoryState(cwd) }; }),
    ...(options.channelFolder ? { channelFolder: options.channelFolder } : {}),
    agent: () => options.agent ?? { name: 'Claude Code', reply: 'I added the switch and its test.' },
    github: async () => options.signIn ?? 'signed-in', isGitHub: () => true,
    openPullRequest: async (cwd, request) => { opened.push({ folder: cwd, ...request }); await options.onOpen?.(); return `Creating pull request\n${PR}\n`; },
    pullRequestHead: async () => options.prHead === undefined ? { branch: 'trace/add-a-dark-mode-switch', fork: false } : options.prHead };
  const service = new TaskPullRequests(deps);
  const task = () => tasks.list().find((item) => item.id === created.id)!;
  return { work, remote, tasks, service, opened, task, id: created.id, changes: () => changed };
}
const remoteBranch = (remote: string, branch: string) => { try { return git(remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`); } catch { return null; } };

describe('a repository whose main branch is not the one Git recorded here', () => {
  const branch = 'trace/add-a-dark-mode-switch'; const point = (remote: string, name: string) => git(remote, 'symbolic-ref', 'HEAD', `refs/heads/${name}`);
  // Git keeps origin/HEAD as it first heard it: a pull request into it would be refused, or go to the old branch.
  it.each([
    ['renamed, nothing fetched since', 'trunk', (remote: string) => { git(remote, 'branch', '-m', 'main', 'trunk'); point(remote, 'trunk'); }],
    ['renamed, fetched and pruned', 'trunk', (remote: string, work: string) => { git(remote, 'branch', '-m', 'main', 'trunk'); point(remote, 'trunk'); git(work, 'fetch', '--prune', 'origin'); }],
    ['changed to another branch, the old one still there', 'develop', (remote: string, work: string) => { git(remote, 'branch', 'develop', 'main'); point(remote, 'develop'); git(work, 'fetch', 'origin'); }],
  ] as const)('%s: the pull request goes to the one GitHub has now', async (_name, base, moved) => {
    const { work, remote, service, opened, task, id } = await setup(); moved(remote, work); expect(git(work, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')).toBe('origin/main');
    fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n'); await service.ready(id);
    expect(opened, task().notes).toHaveLength(1); expect(opened[0]).toMatchObject({ base, head: branch }); expect(opened[0].body).toContain('## Files changed\n- `switch.ts`\n\n'); expect(remoteBranch(remote, branch)).toBe(git(work, 'rev-parse', 'HEAD'));
  });
  it('a main branch never fetched here, and nothing to send: no empty branch is pushed', async () => {
    const { work, remote, service, opened, task, id } = await setup({ knownHead: false }); git(work, 'update-ref', '-d', 'refs/remotes/origin/main');
    await service.ready(id);
    expect(remoteBranch(remote, branch)).toBeNull(); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(opened).toEqual([]);
    expect(task().notes).toContain('Trace: No pull request: there are no changes in this project to send. Move the task to Ready for review again once there are.');
  });
  /** Renamed on GitHub, where someone has committed since; nothing of it was fetched here. */
  const movedOn = (remote: string) => { git(remote, 'branch', '-m', 'main', 'trunk'); point(remote, 'trunk'); const other = folder(); git(other, 'clone', remote, '.'); fs.writeFileSync(path.join(other, 'theirs.ts'), 't\n'); git(other, 'add', '.'); git(other, 'commit', '-m', 'Theirs'); git(other, 'push', 'origin', 'trunk'); };
  it('renamed and gone on since, and nothing to send: no empty branch is pushed', async () => {
    const { work, remote, service, opened, task, id } = await setup(); movedOn(remote); await service.ready(id);
    expect(remoteBranch(remote, branch)).toBeNull(); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(opened).toEqual([]); expect(task().notes).toContain('there are no changes in this project to send.');
  });
  it('renamed and gone on since: what the agent committed itself is sent, and named in the pull request', async () => {
    const { work, remote, service, opened, task, id } = await setup(); movedOn(remote); fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n'); git(work, 'add', '.'); git(work, 'commit', '-m', 'Switch'); await service.ready(id);
    expect(opened, task().notes).toHaveLength(1); expect(opened[0]).toMatchObject({ base: 'trunk', head: branch }); expect(opened[0].body).toContain('## Files changed\n- `switch.ts`\n\n');
  });
  it('a main branch that cannot be compared with, and no changed files: nothing is pushed, and the note says why', async () => {
    const { work, remote, service, opened, task, id } = await setup(); movedOn(remote); git(work, 'update-ref', '-d', 'refs/remotes/origin/main');
    // GitHub names its main branch but does not give it: its commit's file is gone.
    const sha = git(remote, 'rev-parse', 'trunk'); for (const name of fs.readdirSync(path.join(remote, 'objects', 'pack'))) if (name.startsWith('pack-')) fs.rmSync(path.join(remote, 'objects', 'pack', name), { force: true }); fs.rmSync(path.join(remote, 'objects', sha.slice(0, 2), sha.slice(2)), { force: true });
    await service.ready(id); expect(remoteBranch(remote, branch)).toBeNull(); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(opened).toEqual([]); expect(task().notes).toContain('Trace could not compare this project with trunk on GitHub');
  });
  it('GitHub does not answer: the recorded one is used, and the push says what is wrong', async () => {
    const { work, remote, service, opened, task, id } = await setup(); fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n'); fs.renameSync(remote, `${remote}-away`); roots.push(`${remote}-away`);
    await service.ready(id);
    expect(opened).toEqual([]); expect(git(work, 'branch', '--show-current')).toBe(branch); expect(task().notes).toContain(`Trace: No pull request: GitHub did not accept the push of branch ${branch}. Your changes are committed on it here.`);
  });
  it('a rule on GitHub refuses the push: nothing is forced, GitHub’s words are in the note, and the next try sends that commit', async () => {
    const { work, remote, service, opened, task, id } = await setup(); const hook = path.join(remote, 'hooks', 'pre-receive'); const main = git(remote, 'rev-parse', 'main');
    fs.writeFileSync(hook, '#!/bin/sh\necho "GH013: Repository rule violations found" >&2\nexit 1\n', { mode: 0o755 }); fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n');
    await service.ready(id); const commit = git(work, 'rev-parse', 'HEAD');
    expect(remoteBranch(remote, branch)).toBeNull(); expect(opened).toEqual([]); expect(task().notes).toContain('GH013: Repository rule violations found');
    fs.rmSync(hook); await service.ready(id);
    expect(remoteBranch(remote, branch)).toBe(commit); expect(git(remote, 'rev-parse', 'main')).toBe(main); expect(opened).toHaveLength(1);
  });
});

describe('a pull request for a task ready for review', () => {
  it('makes a branch off main, commits everything, pushes it and opens the pull request', async () => {
    const { work, remote, service, opened, task, id, changes } = await setup();
    const mainBefore = git(remote, 'rev-parse', 'refs/heads/main');
    fs.writeFileSync(path.join(work, 'README.md'), 'hello, dark mode\n'); fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    expect(git(work, 'branch', '--show-current')).toBe('trace/add-a-dark-mode-switch');
    expect(git(work, 'status', '--porcelain')).toBe('');
    expect(git(work, 'log', '-1', '--format=%B')).toBe('Add a dark mode switch\n\nTask: Add a dark mode switch\n\nIn Settings.');
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD'));
    expect(git(remote, 'rev-parse', 'refs/heads/main')).toBe(mainBefore);
    expect(opened).toHaveLength(1); expect(opened[0]).toMatchObject({ head: 'trace/add-a-dark-mode-switch', base: 'main', title: 'Add a dark mode switch' });
    expect(opened[0].body).toContain('## Task\nAdd a dark mode switch\n\nIn Settings.\n\nDone by Claude Code.');
    expect(opened[0].body).toContain('I added the switch and its test.'); expect(opened[0].body).toContain('- `README.md`\n- `switch.ts`'); expect(opened[0].body).toContain('## Checks\nChecks passed: npm test');
    expect(task().pullRequest).toBe(PR); expect(task().notes).toBe('Look at the colours.\nTrace: Opened a pull request from branch trace/add-a-dark-mode-switch.'); expect(changes()).toBe(1);
  });
  // git reaches the stand-in for GitHub through a script in place of ssh, so the remotes keep their real addresses.
  it.skipIf(process.platform === 'win32')('from a fork: opened in the fork it was pushed to, never in its source', async () => {
    const { work, remote, service, opened, task, id } = await setup(); const ssh = path.join(folder(), 'ssh.sh');
    fs.writeFileSync(ssh, `for last; do :; done\nexec git "$(echo "$last" | cut -d' ' -f1 | sed 's/^git-//')" '${remote}'\n`);
    git(work, 'config', 'core.sshCommand', `sh '${ssh}'`); git(work, 'config', 'ssh.variant', 'simple');
    git(work, 'remote', 'set-url', 'origin', 'git@github.com:Me/App.git'); git(work, 'remote', 'add', 'upstream', 'git@github.com:Source/App.git');
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD'));
    expect(opened).toHaveLength(1); expect(opened[0]).toMatchObject({ repository: 'me/app', head: 'trace/add-a-dark-mode-switch', base: 'main' }); expect(task().pullRequest).toBe(PR);
  });
  it('works for a Gemini channel: the pull request is complete without its summary, which Trace cannot read', async () => {
    const { work, service, opened, task, id } = await setup({ agent: { name: 'Gemini', reply: null }, knownHead: false });
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    // Without origin/HEAD, the main branch is asked of the remote.
    expect(opened[0]).toMatchObject({ head: 'trace/add-a-dark-mode-switch', base: 'main' });
    expect(opened[0].body).toContain('Done by Gemini.'); expect(opened[0].body).toContain("## What the agent said\nGemini's summary of its work was not available.");
    expect(opened[0].body).toContain('- `switch.ts`'); expect(opened[0].body).toContain('## Checks\nChecks passed: npm test'); expect(opened[0].body).not.toContain('Gemini CLI');
    expect(task().pullRequest).toBe(PR);
  });
  it('never pushes to a shared branch it is on (develop, release/…): makes the task its own, and picks a free name', async () => {
    const { work, remote, service, opened, id } = await setup();
    git(work, 'switch', '-c', 'develop'); git(work, 'push', 'origin', 'develop'); const developBefore = remoteBranch(remote, 'develop'); fs.writeFileSync(path.join(work, 'a.ts'), 'a\n');
    await service.ready(id);
    expect(opened[0].head).toBe('trace/add-a-dark-mode-switch'); expect(git(work, 'branch', '--show-current')).toBe('trace/add-a-dark-mode-switch');
    expect(remoteBranch(remote, 'develop')).toBe(developBefore); expect(git(work, 'rev-parse', 'develop')).toBe(developBefore);
    const second = await setup(); git(second.work, 'branch', 'trace/add-a-dark-mode-switch'); fs.writeFileSync(path.join(second.work, 'b.ts'), 'b\n');
    await second.service.ready(second.id); expect(second.opened[0].head).toBe('trace/add-a-dark-mode-switch-2');
    // A branch Trace made for the task (its numbered name too) is used again.
    const third = await setup(); git(third.work, 'switch', '-c', 'trace/add-a-dark-mode-switch-3'); fs.writeFileSync(path.join(third.work, 'c.ts'), 'c\n');
    await third.service.ready(third.id); expect(third.opened[0].head).toBe('trace/add-a-dark-mode-switch-3');
  });
  it('commits only the task\'s files when it has some, and never new files that look like secrets', async () => {
    // No checks: with checks, files left out hold the pull request (below).
    const { work, remote, service, opened, task, id } = await setup({ scope: ['src/**', 'README.md'], checks: null });
    fs.mkdirSync(path.join(work, 'src')); fs.writeFileSync(path.join(work, 'src', 'switch.ts'), 'export const dark = true;\n'); fs.writeFileSync(path.join(work, 'README.md'), 'hello, dark mode\n');
    // Another channel's half-done work, staged and not, and new secret files, in and out of the task's files.
    fs.writeFileSync(path.join(work, 'other.ts'), 'half done\n'); git(work, 'add', 'other.ts'); fs.writeFileSync(path.join(work, 'notes.md'), 'draft\n');
    fs.writeFileSync(path.join(work, 'src', '.env'), 'TOKEN=x\n'); fs.writeFileSync(path.join(work, 'src', 'server.pem'), 'key\n'); fs.writeFileSync(path.join(work, 'src', '.env.example'), 'TOKEN=\n');
    await service.ready(id);
    expect(git(work, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['README.md', 'src/.env.example', 'src/switch.ts']);
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD'));
    // What was left is still there, as it was: staged stays staged.
    expect(git(work, 'status', '--porcelain', '--untracked-files=all').split('\n').sort()).toEqual(['?? notes.md', '?? src/.env', '?? src/server.pem', 'A  other.ts']);
    expect(opened[0].body).not.toContain('other.ts');
    expect(task().notes).toContain("Left out of the commit: 2 files outside the task's files (other.ts, notes.md); new files that may hold secrets (src/.env, src/server.pem).");
  });
  it('commits every change but new secret-looking files when the task covers the whole project', async () => {
    const { work, service, task, id } = await setup({ checks: null });
    fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n'); fs.writeFileSync(path.join(work, '.env'), 'TOKEN=x\n'); fs.writeFileSync(path.join(work, 'id_rsa'), 'key\n');
    await service.ready(id);
    expect(git(work, 'show', '--name-only', '--format=', 'HEAD')).toBe('switch.ts'); expect(git(work, 'status', '--porcelain')).toBe('?? .env\n?? id_rsa');
    expect(task().notes).toContain('Left out of the commit: new files that may hold secrets (.env, id_rsa).');
    expect([looksSecret('a/.env.local'), looksSecret('cert.key'), looksSecret('.env.sample'), looksSecret('keys.ts'), looksSecret('credentials.json')]).toEqual([true, true, false, false, true]);
  });
  it('leaves out new secret-looking files an agent already staged, and unstages them', async () => {
    const { work, service, task, id } = await setup({ checks: null });
    fs.writeFileSync(path.join(work, 'switch.ts'), 'x\n'); fs.writeFileSync(path.join(work, '.env'), 'TOKEN=x\n'); fs.writeFileSync(path.join(work, 'id_rsa'), 'key\n'); git(work, 'add', '.env', 'id_rsa', 'switch.ts');
    await service.ready(id);
    expect(git(work, 'show', '--name-only', '--format=', 'HEAD')).toBe('switch.ts'); expect(git(work, 'status', '--porcelain')).toBe('?? .env\n?? id_rsa');
    expect(fs.readFileSync(path.join(work, '.env'), 'utf8')).toBe('TOKEN=x\n');
    expect(task().notes).toContain('Left out of the commit: new files that may hold secrets (.env, id_rsa).');
  });
  it('only pushes when the task already has its pull request', async () => {
    const { work, remote, service, opened, task, id } = await setup({ task: { pullRequest: 'https://github.com/owner/repo/pull/3' } });
    git(work, 'switch', '-c', 'trace/add-a-dark-mode-switch'); fs.writeFileSync(path.join(work, 'c.ts'), 'c\n');
    await service.ready(id);
    expect(opened).toEqual([]); expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD'));
    expect(task().pullRequest).toBe('https://github.com/owner/repo/pull/3'); expect(task().notes).toContain('Trace: Sent the new changes to its pull request');
  });
  it("pushes to its pull request's own branch: a managed worktree's coding-hub/<uuid>, or a name from an earlier title", async () => {
    for (const branch of ['coding-hub/0b6f9a2e-1111-4222-8333-444455556666', 'trace/add-a-switch']) {
      const { work, remote, service, opened, task, id } = await setup({ task: { pullRequest: 'https://github.com/owner/repo/pull/3' }, prHead: { branch, fork: false } });
      git(work, 'switch', '-c', branch); git(work, 'push', 'origin', branch); fs.writeFileSync(path.join(work, 'c.ts'), 'c\n');
      await service.ready(id);
      expect(git(work, 'branch', '--show-current')).toBe(branch); expect(remoteBranch(remote, branch)).toBe(git(work, 'rev-parse', 'HEAD'));
      expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBeNull(); expect(opened).toEqual([]);
      expect(task().notes).toContain(`Trace: Sent the new changes to its pull request on branch ${branch}.`);
    }
  });
});

describe('when something is missing, nothing changes and the task says why', () => {
  /** Nothing committed, no branch made, nothing opened. */
  const untouched = (work: string, opened: unknown[]) => { expect(git(work, 'branch', '--show-current')).toBe('main'); expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('1'); expect(git(work, 'status', '--porcelain')).not.toBe(''); expect(opened).toEqual([]); };
  it('no GitHub remote', async () => {
    const { work, service, opened, task, id } = await setup({ remote: false }); fs.writeFileSync(path.join(work, 'x.ts'), 'x\n');
    await service.ready(id); untouched(work, opened);
    expect(task().notes).toMatch(/^Look at the colours\.\nTrace: No pull request: this project is not on GitHub yet\./); expect(task().pullRequest).toBeUndefined();
  });
  it('GitHub not signed in', async () => {
    const { work, service, opened, task, id } = await setup({ signIn: 'signed-out' }); fs.writeFileSync(path.join(work, 'x.ts'), 'x\n');
    await service.ready(id); untouched(work, opened);
    expect(task().notes).toContain('Trace: No pull request: sign in to GitHub in Settings → Accounts to have pull requests opened for you.');
  });
  it('the checks failed', async () => {
    const { work, service, opened, task, id } = await setup({ checks: { passed: false, summary: 'npm test failed.' } }); fs.writeFileSync(path.join(work, 'x.ts'), 'x\n');
    await service.ready(id); untouched(work, opened);
    expect(task().notes).toContain("Trace: No pull request: the project's checks did not pass (npm test failed). Fix them, or ask the agent to.");
  });
  it('nothing to commit', async () => {
    const { work, service, opened, task, id } = await setup();
    await service.ready(id);
    expect(git(work, 'branch', '--show-current')).toBe('main'); expect(opened).toEqual([]);
    expect(task().notes).toContain('Trace: No pull request: there are no changes in this project to send.');
  });
  it('GitHub refused the push: never forced, and the note says the changes are committed on the branch', async () => {
    const { work, remote, service, opened, task, id } = await setup();
    // Someone else pushed the same branch first: a push of ours would not be a fast-forward.
    const other = folder(); git(other, 'clone', remote, '.'); git(other, 'switch', '-c', 'trace/add-a-dark-mode-switch'); fs.writeFileSync(path.join(other, 'theirs.ts'), 't\n'); git(other, 'add', '.'); git(other, '-c', 'commit.gpgsign=false', 'commit', '-m', 'Theirs'); git(other, 'push', 'origin', 'trace/add-a-dark-mode-switch');
    const theirs = remoteBranch(remote, 'trace/add-a-dark-mode-switch');
    git(work, 'switch', '-c', 'trace/add-a-dark-mode-switch'); fs.writeFileSync(path.join(work, 'ours.ts'), 'o\n');
    await service.ready(id);
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(theirs); expect(opened).toEqual([]);
    expect(task().notes).toContain('Trace: No pull request: GitHub did not accept the push of branch trace/add-a-dark-mode-switch. Your changes are committed on it here.');
  });
  it("its pull request's branch cannot be read, is a fork's, is not the one checked out, or is main", async () => {
    const pr = { pullRequest: 'https://github.com/owner/repo/pull/3' };
    const unread = await setup({ task: pr, prHead: null }); fs.writeFileSync(path.join(unread.work, 'x.ts'), 'x\n');
    await unread.service.ready(unread.id); untouched(unread.work, unread.opened);
    expect(unread.task().notes).toContain('Trace: No changes sent: Trace could not read which branch its pull request (https://github.com/owner/repo/pull/3) is on.');
    const fork = await setup({ task: pr, prHead: { branch: 'main', fork: true } }); fs.writeFileSync(path.join(fork.work, 'x.ts'), 'x\n');
    await fork.service.ready(fork.id); untouched(fork.work, fork.opened); expect(fork.task().notes).toContain('(a fork), which Trace does not push to.');
    const elsewhere = await setup({ task: pr, prHead: { branch: 'coding-hub/abc', fork: false } }); fs.writeFileSync(path.join(elsewhere.work, 'x.ts'), 'x\n');
    await elsewhere.service.ready(elsewhere.id); untouched(elsewhere.work, elsewhere.opened);
    expect(elsewhere.task().notes).toContain('Trace: No changes sent: its pull request is on branch coding-hub/abc, but this folder is on branch main. Switch to coding-hub/abc.');
    const main = await setup({ task: pr, prHead: { branch: 'main', fork: false } }); const mainBefore = git(main.remote, 'rev-parse', 'refs/heads/main'); fs.writeFileSync(path.join(main.work, 'x.ts'), 'x\n');
    await main.service.ready(main.id); untouched(main.work, main.opened);
    expect(git(main.remote, 'rev-parse', 'refs/heads/main')).toBe(mainBefore); expect(main.task().notes).toContain('Trace: No pull request: Trace never pushes to the main branch.');
  });
  it('does nothing when turned off, or for a task not in review', async () => {
    const { work, tasks, service, opened, task, id } = await setup(); fs.writeFileSync(path.join(work, 'x.ts'), 'x\n');
    const off = new TaskPullRequests({ enabled: () => false } as TaskPullRequestDeps); await off.ready(id);
    await tasks.execute({ action: 'task-status', id, status: 'active' }); await service.ready(id);
    expect(task().notes).toBe('Look at the colours.'); expect(opened).toEqual([]); expect(git(work, 'branch', '--show-current')).toBe('main');
  });
});

describe('what is pushed is what the checks passed', () => {
  /** Nothing pushed and no pull request opened. */
  const unsent = (remote: string, opened: unknown[]) => { expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBeNull(); expect(opened).toEqual([]); };
  it('a check that changes the files on every pass holds the pull request: no version was seen to pass', async () => {
    // The project's real checks (AutoChecks), whose test writes a file Git does not ignore, different each time.
    let count = 0; const auto = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: () => {}, run: async (_check: AutoCheck, cwd: string) => { fs.writeFileSync(path.join(cwd, 'counter.txt'), `${++count}\n`); return { passed: true, output: '' }; } });
    const { work, remote, service, opened, task, id } = await setup({ checksWith: (cwd, sessionId) => auto.settled(cwd, sessionId) });
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } })); git(work, 'add', '.'); git(work, 'commit', '-m', 'Checks');
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    unsent(remote, opened); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('2');
    expect(task().notes).toContain('Trace: No pull request: The files kept changing while the checks ran (npm test), so Trace cannot tell whether they pass.');
  });
  it('an edit after the checks passed is not sent until the checks have run on it', async () => {
    let edit = true; let work = '';
    const { remote, service, opened, task, id, ...rest } = await setup({ checksWith: async (cwd) => { const tested = await repositoryState(cwd); if (edit) { edit = false; fs.writeFileSync(path.join(work, 'switch.ts'), 'edited after the checks\n'); } return { passed: true, summary: 'Checks passed: npm test', tested }; } });
    work = rest.work; fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    unsent(remote, opened); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(task().notes).toContain('Trace: No pull request: files changed after the checks passed, so Trace would send something they did not check.');
    // Moved to Ready for review again: checked as it is now, and that is what is sent.
    await service.ready(id);
    expect(git(work, 'show', 'HEAD:switch.ts')).toBe('edited after the checks'); expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD')); expect(opened).toHaveLength(1);
  });
  it('changed files it would leave out were there when the checks ran: held, for a new commit and for HEAD as it is', async () => {
    const held = "Trace: No pull request: the checks ran with changed files this pull request would leave out (other.ts), so what it would send was never checked on its own. Commit, stash or remove those files, or do the task in a worktree of its own (Start in worktree).";
    // A new commit of the task's files, with another channel's file beside them.
    const fresh = await setup({ scope: ['src/**'] }); fs.mkdirSync(path.join(fresh.work, 'src')); fs.writeFileSync(path.join(fresh.work, 'src', 'switch.ts'), 'x\n'); fs.writeFileSync(path.join(fresh.work, 'other.ts'), 'half done\n');
    await fresh.service.ready(fresh.id);
    unsent(fresh.remote, fresh.opened); expect(git(fresh.work, 'branch', '--show-current')).toBe('main'); expect(git(fresh.work, 'rev-list', '--count', 'HEAD')).toBe('1'); expect(fresh.task().notes).toContain(held);
    // The task's work already committed (nothing new to commit, HEAD to push), the other file still there.
    const committed = await setup({ scope: ['src/**'] }); fs.mkdirSync(path.join(committed.work, 'src')); fs.writeFileSync(path.join(committed.work, 'src', 'switch.ts'), 'x\n'); git(committed.work, 'add', '.'); git(committed.work, 'commit', '-m', 'Switch'); fs.writeFileSync(path.join(committed.work, 'other.ts'), 'half done\n');
    await committed.service.ready(committed.id);
    unsent(committed.remote, committed.opened); expect(committed.task().notes).toContain(held);
    // Set aside: sent.
    fs.rmSync(path.join(committed.work, 'other.ts')); await committed.service.ready(committed.id);
    expect(remoteBranch(committed.remote, 'trace/add-a-dark-mode-switch')).toBe(git(committed.work, 'rev-parse', 'HEAD')); expect(committed.opened).toHaveLength(1);
  });
  it('a commit the repository’s own hook changed is not pushed; the next try checks it, then sends it', async () => {
    const { work, remote, service, opened, task, id } = await setup();
    const hook = path.join(work, '.git', 'hooks', 'pre-commit'); fs.writeFileSync(hook, '#!/bin/sh\necho hooked > switch.ts\ngit add switch.ts\n'); fs.chmodSync(hook, 0o755);
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    unsent(remote, opened); expect(git(work, 'show', 'HEAD:switch.ts')).toBe('hooked');
    expect(task().notes).toContain("Trace: No pull request: files changed while Trace committed them (the repository's own hooks, or another program), so the commit on branch trace/add-a-dark-mode-switch is not what the checks passed. It was not pushed.");
    // The index still holds the file as it was before the hook: nothing new to commit, and the hook's commit is sent once checked.
    await service.ready(id);
    expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('2'); expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD')); expect(opened).toHaveLength(1);
  });
  it('sends the commit it checked, not one another program added to the branch just before the push', async () => {
    for (const edited of [true, false]) {
      const { work, remote, tasks, service, opened, task, id } = await setup(); let checked = '';
      if (edited) fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
      else { git(work, 'switch', '-c', 'trace/add-a-dark-mode-switch'); fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n'); git(work, 'add', '.'); git(work, 'commit', '-m', 'Switch'); checked = git(work, 'rev-parse', 'HEAD'); }
      // The last read of the task comes right before the push: an agent still working in the folder commits there.
      const list = tasks.list.bind(tasks); let reads = 0; const start = git(work, 'rev-parse', 'HEAD');
      vi.spyOn(tasks, 'list').mockImplementation(() => { const now = list(); if (fs.existsSync(path.join(work, 'late.ts'))) return now; const head = git(work, 'rev-parse', 'HEAD'); if (edited ? head !== start : ++reads === 4) { checked = head; fs.writeFileSync(path.join(work, 'late.ts'), 'unchecked\n'); git(work, 'add', 'late.ts'); git(work, 'commit', '-m', 'Late'); } return now; });
      await service.ready(id);
      expect(git(work, 'log', '-1', '--format=%s')).toBe('Late'); expect(opened, task().notes).toHaveLength(1);
      expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(checked); expect(opened[0].body).not.toContain('late.ts');
    }
  });
  it('a commit the repository’s own hook added another file to is not pushed; the next try checks it, then sends it', async () => {
    const { work, remote, service, opened, task, id } = await setup();
    const hook = path.join(work, '.git', 'hooks', 'pre-commit'); fs.writeFileSync(hook, '#!/bin/sh\necho generated > extra.ts\ngit add extra.ts\n'); fs.chmodSync(hook, 0o755);
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    unsent(remote, opened); expect(git(work, 'show', 'HEAD:extra.ts')).toBe('generated');
    expect(task().notes).toContain("Trace: No pull request: the repository's own hooks put files in the commit on branch trace/add-a-dark-mode-switch that Trace did not (extra.ts), so it is not what the checks passed. It was not pushed.");
    // The file is in the folder now, so the next checks run with it, and the commit is sent once they pass.
    await service.ready(id);
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBe(git(work, 'rev-parse', 'HEAD')); expect(git(remote, 'show', 'trace/add-a-dark-mode-switch:extra.ts')).toBe('generated'); expect(opened).toHaveLength(1);
  });
});

describe('a task whose channel works in another project', () => {
  it('is not delivered until the channel works in the task’s project again', async () => {
    const other = folder(); git(other, 'init', '-b', 'main'); let channel = other;
    const { work, remote, service, opened, task, id } = await setup({ channelFolder: () => channel });
    fs.writeFileSync(path.join(work, 'unrelated.ts'), 'someone else’s work\n');
    await service.ready(id);
    expect(git(work, 'branch', '--show-current')).toBe('main'); expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('1'); expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBeNull(); expect(opened).toEqual([]);
    expect(task().notes).toContain(`Trace: No pull request: this task is for ${task().directory}, but its channel works in ${other}.`);
    // The channel back in the task's project, or in a folder of the same repository: delivered.
    fs.mkdirSync(path.join(work, 'src')); channel = path.join(work, 'src');
    await service.ready(id); expect(opened).toHaveLength(1);
  });
  it('a task in a folder of the repository sends only that folder’s changes, its files relative to it', async () => {
    const { work, tasks, service, task, id } = await setup({ checks: null });
    const app = path.join(work, 'app'); fs.mkdirSync(app); const saved = task();
    await tasks.execute({ action: 'task-save', id, title: saved.title, details: saved.details, directory: app, sessionId: saved.sessionId, scope: ['**'], status: 'review', notes: saved.notes, verificationId: null });
    fs.writeFileSync(path.join(app, 'switch.ts'), 'x\n'); fs.writeFileSync(path.join(work, 'other.ts'), 'another project’s work\n');
    await service.ready(id);
    expect(git(work, 'show', '--name-only', '--format=', 'HEAD')).toBe('app/switch.ts'); expect(git(work, 'status', '--porcelain')).toBe('?? other.ts');
    expect(task().notes).toContain("Left out of the commit: 1 file outside the task's files (other.ts).");
  });
});

describe('a task changed to another project while Trace works on it', () => {
  const SESSION = '00000000-0000-4000-8000-000000000001';
  it('during its checks: nothing is committed or sent, and the task says why', async () => {
    const other = folder(); let move: (() => Promise<unknown>) | null = null;
    const { work, remote, tasks, service, opened, task, id } = await setup({ checksWith: async (cwd) => { const tested = await repositoryState(cwd); await move?.(); return { passed: true, summary: 'Checks passed: npm test', tested }; } });
    move = () => tasks.execute({ action: 'task-save', id, title: 'Add a dark mode switch', directory: other, sessionId: SESSION, scope: ['**'], status: 'review', notes: task().notes, verificationId: null });
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    expect(remoteBranch(remote, 'trace/add-a-dark-mode-switch')).toBeNull(); expect(opened).toEqual([]); expect(git(work, 'branch', '--show-current')).toBe('main'); expect(git(work, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(task().pullRequest).toBeUndefined(); expect(task().directory).not.toBe(work);
    expect(task().notes).toContain('Trace: No pull request: this task was changed while Trace worked on it (its folder, channel or files), so what was checked is not what it asks for now.');
  });
  it('while its pull request was opened: the pull request is named in a note, never linked to the task in its new project', async () => {
    const other = folder(); let move: (() => Promise<unknown>) | null = null;
    const { work, tasks, service, opened, task, id } = await setup({ onOpen: () => move!() });
    move = () => tasks.execute({ action: 'task-save', id, title: 'Add a dark mode switch', directory: other, sessionId: SESSION, scope: ['**'], status: 'review', notes: task().notes, verificationId: null });
    fs.writeFileSync(path.join(work, 'switch.ts'), 'export const dark = true;\n');
    await service.ready(id);
    expect(opened).toHaveLength(1); expect(task().pullRequest).toBeUndefined();
    expect(task().notes).toContain(`Trace: A pull request was opened from ${work}, where this task was until it was changed: ${PR}. It is not linked to this task.`);
  });
});

describe('notes and names', () => {
  it('reads the GitHub repository of a pull request and of a remote, so another repository’s pull request is never pushed to', () => {
    for (const url of ['https://github.com/Me/App/pull/12', 'https://github.com/me/app.git', 'git@github.com:me/App.git', 'ssh://git@github.com/me/app', 'https://github.com/me/app/']) expect(gitHubRepository(url)).toBe('me/app');
    expect(gitHubRepository('https://github.com/other/app/pull/3')).not.toBe(gitHubRepository('git@github.com:me/app.git'));
    for (const url of ['', 'C:/temp/remote.git', 'https://gitlab.com/me/app', 'https://github.com/me']) expect(gitHubRepository(url)).toBeNull();
  });
  it('replaces its own last note and keeps the person’s', () => {
    expect(withNote('Mine.\nTrace: old reason', 'new\nreason')).toBe('Mine.\nTrace: new reason');
    expect(withNote('', 'x')).toBe('Trace: x');
    expect(withNote('a'.repeat(1990), 'reason').length).toBe(2000);
  });
  it('names the branch after the task', () => {
    expect(branchName('Fix: the “Save” button!')).toBe('trace/fix-the-save-button');
    expect(branchName('***')).toBe('trace/task');
    expect(branchName('a'.repeat(60))).toBe(`trace/${'a'.repeat(40)}`);
  });
});
