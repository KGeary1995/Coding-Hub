import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPullRequest, Delivery, pullRequestTarget } from './delivery';
/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = []; const savedPath = process.env.PATH;
afterEach(() => { process.env.PATH = savedPath; for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
function folder() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pr-target-')); roots.push(dir); return dir; }
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
/** A repository on branch `fix` with one commit after main; `remotes` by name, and `has`: the branches each is known to have, at which commit. */
function project(remotes: Record<string, string>, has: Record<string, string> = {}) {
  const cwd = folder(); git(cwd, 'init', '-b', 'main'); fs.writeFileSync(path.join(cwd, 'a.txt'), 'a'); git(cwd, 'add', '.'); git(cwd, 'commit', '-m', 'Start');
  git(cwd, 'switch', '-c', 'fix'); fs.writeFileSync(path.join(cwd, 'a.txt'), 'b'); git(cwd, 'commit', '-am', 'Fix');
  for (const [name, url] of Object.entries(remotes)) git(cwd, 'remote', 'add', name, url);
  for (const [ref, commit] of Object.entries(has)) git(cwd, 'update-ref', `refs/remotes/${ref}`, commit);
  return cwd;
}
const target = (cwd: string, branch = 'fix') => pullRequestTarget(git(cwd, 'remote').split('\n').filter(Boolean), branch, async (args) => git(cwd, ...args));
const fork = { origin: 'git@github.com:Me/App.git', upstream: 'https://github.com/Source/App.git' };

describe('where a pull request goes', () => {
  it('from a fork: to its source, as the fork’s branch', async () => {
    expect(await target(project(fork, { 'origin/fix': 'fix', 'origin/main': 'main', 'upstream/main': 'main' }))).toEqual({ repository: 'Source/App', remote: 'upstream', head: 'Me:fix' });
  });
  it('from the fork’s own main: the fork’s, though the source has a main too', async () => {
    const cwd = project(fork, { 'upstream/main': 'main' }); git(cwd, 'switch', 'main'); fs.writeFileSync(path.join(cwd, 'a.txt'), 'c'); git(cwd, 'commit', '-am', 'On main'); git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(await target(cwd, 'main')).toEqual({ repository: 'Source/App', remote: 'upstream', head: 'Me:main' });
  });
  it('pushed to the source itself: a branch of its own, with no owner', async () => {
    expect(await target(project(fork, { 'origin/fix': 'fix', 'upstream/fix': 'fix' }))).toMatchObject({ repository: 'Source/App', head: 'fix' });
  });
  it('one remote: that repository, pushed or not', async () => {
    expect(await target(project({ origin: 'https://token@github.com/me/app' }, { 'origin/fix': 'fix' }))).toEqual({ repository: 'me/app', remote: 'origin', head: 'fix' });
    expect(await target(project({ origin: 'https://github.com/me/app.git' }))).toEqual({ repository: 'me/app', remote: 'origin', head: 'fix' });
  });
  it('the repository chosen with gh repo set-default, a remote or another one', async () => {
    const cwd = project(fork, { 'origin/fix': 'fix' }); git(cwd, 'config', 'remote.origin.gh-resolved', 'base');
    expect(await target(cwd)).toEqual({ repository: 'Me/App', remote: 'origin', head: 'fix' });
    git(cwd, 'config', 'remote.origin.gh-resolved', 'Other/App'); expect(await target(cwd)).toEqual({ repository: 'Other/App', remote: null, head: 'Me:fix' });
  });
  it('no remote on github.com: left to gh', async () => {
    expect(await target(project({ origin: 'git@example.com:me/app.git' }, { 'origin/fix': 'fix' }))).toBeNull(); expect(await target(project({}))).toBeNull();
  });
});

describe('Ship from a fork', () => {
  it('names the repository in its confirmation, offers the source’s default branch, and is out of date once the remotes change', async () => {
    const cwd = project(fork, { 'origin/fix': 'fix', 'origin/main': 'main', 'upstream/trunk': 'main' }); git(cwd, 'remote', 'set-head', 'origin', 'main'); git(cwd, 'remote', 'set-head', 'upstream', 'trunk');
    const asked: string[] = []; const service = new Delivery(async (_title, detail) => { asked.push(detail); return false; }, () => {});
    const state = await service.inspect(cwd); expect(state).toMatchObject({ defaultBranch: 'trunk', pullRequest: { repository: 'Source/App', head: 'Me:fix' } });
    const request = { action: 'flow-git-pr', directory: cwd, revision: state.revision, title: 'Fix', body: '', base: 'trunk', draft: true };
    expect(await service.execute(request)).toBeNull(); expect(asked[0]).toContain('Me:fix → trunk in Source/App');
    git(cwd, 'config', 'remote.origin.gh-resolved', 'base'); await expect(service.execute(request)).rejects.toMatchObject({ code: 'DELIVERY_STALE' });
  });
  it('offers no branch the source no longer has, though the fork still names it as its own main branch', async () => {
    const cwd = project(fork, { 'origin/fix': 'fix', 'origin/master': 'main', 'upstream/master': 'main' }); for (const remote of ['origin', 'upstream']) git(cwd, 'remote', 'set-head', remote, 'master'); const service = new Delivery(async () => false, () => {}); expect((await service.inspect(cwd)).defaultBranch).toBe('master');
    // Renamed at the source, and pruned here. A main or master of this folder's own proves nothing either.
    git(cwd, 'update-ref', '-d', 'refs/remotes/upstream/master'); expect((await service.inspect(cwd)).defaultBranch).not.toBe('master');
  });
  // A script stands in for gh; Windows would need a program.
  it.skipIf(process.platform === 'win32')('tells gh the repository and whose branch it is', async () => {
    const bin = folder(); const said = path.join(bin, 'said.txt'); fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}'\necho https://github.com/Source/App/pull/7\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`; const words = () => fs.readFileSync(said, 'utf8').split('\n');
    await createPullRequest(folder(), { repository: 'Source/App', head: 'Me:fix', base: 'trunk', title: 'Fix', body: '', draft: true });
    expect(words().slice(0, 9)).toEqual(['pr', 'create', '--repo', 'Source/App', '--head', 'Me:fix', '--base', 'trunk', '--title']);
    await createPullRequest(folder(), { head: 'fix', base: 'trunk', title: 'Fix', body: '', draft: false }); expect(words()).not.toContain('--repo');
  });
});
