import fs, { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { dependencyFolder, fileHashes, HASH_LIMIT, recordCopied, WorktreeService } from './worktrees';
import type { ManagedWorktree } from '../../../shared/project-tools';
/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
// Deleting thousands of files is slow on Windows.
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })), 120_000);
it('isolates two agents from uncommitted files and blocks removing changed or bound worktrees', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git('add', '.'); git('commit', '-m', 'baseline'); writeFileSync(path.join(repository, 'app.txt'), 'uncommitted');
  const inUse = vi.fn(() => false); const service = new WorktreeService(path.join(root, 'storage'), inUse);
  const a = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  const b = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  expect(a.branch).not.toBe(b.branch); expect(readFileSync(path.join(a.directory, 'app.txt'), 'utf8')).toBe('committed');
  writeFileSync(path.join(a.directory, 'app.txt'), 'agent A'); expect(readFileSync(path.join(b.directory, 'app.txt'), 'utf8')).toBe('committed'); expect(readFileSync(path.join(repository, 'app.txt'), 'utf8')).toBe('uncommitted');
  await expect(service.execute({ action: 'worktree-remove', id: a.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  inUse.mockReturnValue(true); await expect(service.execute({ action: 'worktree-remove', id: b.id })).rejects.toMatchObject({ code: 'WORKTREE_IN_USE' });
  inUse.mockReturnValue(false); await service.execute({ action: 'worktree-remove', id: b.id }); expect(service.list()).toHaveLength(1);
  // Its branch had nothing of its own, so it goes with it; the other worktree's branch stays.
  expect(git('branch', '--list', b.branch).toString()).toBe(''); expect(git('branch', '--list', a.branch).toString()).toContain(a.branch);
  await expect(service.execute({ action: 'worktree-create', directory: 'relative' })).rejects.toMatchObject({ code: 'INVALID_WORKTREE_REQUEST' });
});
it('refuses to remove a worktree whose only contents are ignored files', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), '.env\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  writeFileSync(path.join(tree.directory, '.env'), 'SECRET=1');
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  expect(readFileSync(path.join(tree.directory, '.env'), 'utf8')).toBe('SECRET=1');
});
it('refuses removal of untracked files even when Git is configured to hide them', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git('add', '.'); git('commit', '-m', 'baseline'); git('config', 'status.showUntrackedFiles', 'no');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  writeFileSync(path.join(tree.directory, 'important.txt'), 'keep');
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  expect(readFileSync(path.join(tree.directory, 'important.txt'), 'utf8')).toBe('keep');
});
it('drops a record whose worktree was removed outside the app, and removes one whose only extra files are a large node_modules', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), 'node_modules/\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const gone = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  git('worktree', 'remove', gone.directory); await service.execute({ action: 'worktree-remove', id: gone.id }); expect(service.list()).toHaveLength(0);
  const big = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; const modules = path.join(big.directory, 'node_modules'); mkdirSync(modules);
  // About 1.2 MB of `git status --untracked-files=all` output: more than the helper's 1 MB buffer.
  for (let index = 0; index < 12000; index++) writeFileSync(path.join(modules, `package-file-${index}-${'x'.repeat(60)}.js`), '');
  // Installed dependencies can be installed again (Setup for new worktrees puts them there): they alone keep no worktree.
  await service.execute({ action: 'worktree-remove', id: big.id }); expect(existsSync(big.directory)).toBe(false); expect(service.list()).toHaveLength(0);
}, 60_000);
it('keeps a worktree with node_modules and other ignored files, and never follows a link out of node_modules', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), 'node_modules/\n.env\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  mkdirSync(path.join(tree.directory, 'node_modules', 'left-pad'), { recursive: true }); writeFileSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'), '');
  writeFileSync(path.join(tree.directory, '.env'), 'SECRET=1');
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  expect(existsSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'))).toBe(true); expect(readFileSync(path.join(tree.directory, '.env'), 'utf8')).toBe('SECRET=1');
  // A linked package (npm link, a workspace) points outside the worktree: removing the worktree leaves its target alone.
  rmSync(path.join(tree.directory, '.env')); const outside = path.join(root, 'outside-package'); mkdirSync(outside); writeFileSync(path.join(outside, 'keep.js'), 'keep');
  symlinkSync(outside, path.join(tree.directory, 'node_modules', 'linked'), 'junction');
  await service.execute({ action: 'worktree-remove', id: tree.id }); expect(existsSync(tree.directory)).toBe(false);
  expect(readFileSync(path.join(outside, 'keep.js'), 'utf8')).toBe('keep');
});
it('does not remove a worktree while its dependencies are being installed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git('add', '.'); git('commit', '-m', 'baseline');
  let installing = true; const service = new WorktreeService(path.join(root, 'storage'), () => false, () => installing);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_SETTING_UP' }); expect(existsSync(tree.directory)).toBe(true);
  installing = false; await service.execute({ action: 'worktree-remove', id: tree.id }); expect(existsSync(tree.directory)).toBe(false);
});
it('checks Git will remove a worktree before deleting anything in it, and says plainly when a file is held open', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); const library = path.join(root, 'library'); mkdirSync(repository); mkdirSync(library);
  const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd }).toString();
  run(library, 'init'); writeFileSync(path.join(library, 'lib.txt'), 'lib'); run(library, 'add', '.'); run(library, 'commit', '-m', 'lib');
  run(repository, 'init'); writeFileSync(path.join(repository, '.gitignore'), 'node_modules/\n'); run(repository, 'add', '.'); run(repository, 'commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const withPackages = async () => { const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; mkdirSync(path.join(tree.directory, 'node_modules', 'left-pad'), { recursive: true }); writeFileSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'), ''); return tree; };
  // Locked: refused, and its installed packages are still there.
  const locked = await withPackages(); run(repository, 'worktree', 'lock', locked.directory);
  await expect(service.execute({ action: 'worktree-remove', id: locked.id })).rejects.toMatchObject({ code: 'WORKTREE_LOCKED' });
  expect(existsSync(path.join(locked.directory, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  run(repository, 'worktree', 'unlock', locked.directory);
  // A file held open (EBUSY on Windows): a HubError that says what to do, and the worktree stays listed.
  const spy = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  try { await expect(service.execute({ action: 'worktree-remove', id: locked.id })).rejects.toMatchObject({ code: 'WORKTREE_FILES_BUSY', message: expect.stringContaining('node_modules in this worktree (EBUSY)') }); } finally { spy.mockRestore(); }
  expect(service.list().map((item) => item.id)).toContain(locked.id);
  await service.execute({ action: 'worktree-remove', id: locked.id }); expect(existsSync(locked.directory)).toBe(false);
  // Submodules checked out: Git would refuse, so nothing is deleted.
  run(repository, 'submodule', 'add', library, 'library'); run(repository, 'commit', '-m', 'submodule');
  const modules = await withPackages(); run(modules.directory, 'submodule', 'update', '--init');
  await expect(service.execute({ action: 'worktree-remove', id: modules.id })).rejects.toMatchObject({ code: 'WORKTREE_SUBMODULES' });
  expect(existsSync(path.join(modules.directory, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
});
it('asks again whether a channel or Setup uses the worktree just before deleting, and says it is being removed meanwhile', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), 'node_modules/\n'); git('add', '.'); git('commit', '-m', 'baseline');
  let calls = 0; let seen: boolean[] = []; let setupCalls = 0;
  // A channel starts in it while Git is asked about it: the first look finds none, the second one.
  const service: WorktreeService = new WorktreeService(path.join(root, 'storage'), (directory) => { seen.push(service.removing(tree.id), service.removingFolder(path.join(directory, 'src')), service.removingFolder(repository)); return calls++ > 0; }, () => setupCalls++ > 0);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  mkdirSync(path.join(tree.directory, 'node_modules', 'left-pad'), { recursive: true }); writeFileSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'), '');
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_IN_USE' });
  expect(existsSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
  expect(seen.slice(0, 3)).toEqual([true, true, false]); expect([service.removing(tree.id), service.removingFolder(tree.directory)]).toEqual([false, false]);
  // Setup starting there meanwhile: the same.
  calls = -100; setupCalls = 0; seen = [];
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_SETTING_UP' });
  expect(existsSync(path.join(tree.directory, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
});
it('reads only node_modules folders inside the worktree as installed dependencies', () => {
  const tree = path.resolve('/w');
  expect(dependencyFolder(tree, '!! node_modules/')).toBe(path.join(tree, 'node_modules')); expect(dependencyFolder(tree, '!! packages/app/node_modules/')).toBe(path.join(tree, 'packages', 'app', 'node_modules'));
  for (const line of ['!! .env', '!! dist/', '?? node_modules/', ' M node_modules/', '!! "odd name/node_modules/"', '!! ../node_modules/', '!! node_modules_old/']) expect(dependencyFolder(tree, line)).toBeNull();
});
it('deletes a removed worktree branch, and earlier leftover ones, only when their commits exist elsewhere', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository }).toString();
  git('init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git('add', '.'); git('commit', '-m', 'baseline');
  // A branch an older Trace left behind, already merged.
  git('branch', 'coding-hub/00000000-0000-4000-8000-000000000000');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  const gitIn = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: tree.directory });
  writeFileSync(path.join(tree.directory, 'app.txt'), 'agent work'); gitIn('commit', '-am', 'agent work');
  await service.execute({ action: 'worktree-remove', id: tree.id });
  expect(git('branch', '--list', tree.branch)).toContain(tree.branch); expect(git('branch', '--list', 'coding-hub/00000000-0000-4000-8000-000000000000')).toBe('');
});
it('cleans up the worktree and branch a failed checkout leaves, and keeps no record of it', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository }).toString();
  git('init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); writeFileSync(path.join(repository, '.gitattributes'), '*.txt filter=broken\n'); git('add', '.'); git('commit', '-m', 'baseline');
  // A required filter that fails: Git has made the folder and branch when the checkout stops.
  git('config', 'filter.broken.smudge', 'false'); git('config', 'filter.broken.required', 'true');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  await expect(service.execute({ action: 'worktree-create', directory: repository })).rejects.toMatchObject({ code: 'WORKTREE_GIT_FAILED' });
  expect(service.list()).toEqual([]); expect(git('branch', '--list', 'coding-hub/*')).toBe(''); expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
});
it('refuses to remove a worktree whose detached HEAD holds commits no branch has', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd }).toString();
  git(repository, 'init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git(repository, 'add', '.'); git(repository, 'commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  git(tree.directory, 'checkout', '-q', '--detach'); git(tree.directory, 'commit', '-q', '--allow-empty', '-m', 'detached work');
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' }); expect(service.list()).toHaveLength(1);
  git(tree.directory, 'checkout', '-q', '-b', 'kept'); await service.execute({ action: 'worktree-remove', id: tree.id }); expect(service.list()).toHaveLength(0);
  // A clean branch with no commit yet (checkout --orphan) is not a detached HEAD, and is removed as before.
  const orphan = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  git(orphan.directory, 'checkout', '-q', '--orphan', 'fresh'); git(orphan.directory, 'rm', '-q', '-rf', '.');
  await service.execute({ action: 'worktree-remove', id: orphan.id }); expect(service.list()).toHaveLength(0);
}, 60_000);
it('removes a finished task\'s worktree only when its commits are on GitHub', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); const remote = path.join(root, 'remote.git'); mkdirSync(repository);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd }).toString().trim();
  git(root, 'init', '--bare', remote); git(repository, 'init'); writeFileSync(path.join(repository, 'app.txt'), 'committed'); git(repository, 'add', '.'); git(repository, 'commit', '-m', 'baseline'); git(repository, 'remote', 'add', 'origin', remote); git(repository, 'push', 'origin', 'HEAD:refs/heads/main');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  expect(await service.removeFinished(repository, '')).toBeNull(); // Not a worktree Trace manages: nothing to do.
  const a = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; const b = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree;
  writeFileSync(path.join(a.directory, 'app.txt'), 'agent A'); git(a.directory, 'commit', '-am', 'A');
  await expect(service.removeFinished(a.directory, 'f'.repeat(40))).rejects.toMatchObject({ code: 'WORKTREE_UNPUSHED' }); expect(service.list()).toHaveLength(2);
  // The pull request's last commit is this one (its branch may be gone from GitHub after a squash merge): nothing is lost.
  expect(await service.removeFinished(a.directory, git(a.directory, 'rev-parse', 'HEAD'))).toMatchObject({ id: a.id }); expect(git(repository, 'branch', '--list', a.branch)).toContain(a.branch);
  writeFileSync(path.join(b.directory, 'app.txt'), 'agent B'); git(b.directory, 'commit', '-am', 'B'); git(b.directory, 'push', 'origin', `HEAD:refs/heads/${b.branch}`);
  expect(await service.removeFinished(b.directory, 'f'.repeat(40))).toMatchObject({ id: b.id }); expect(service.list()).toHaveLength(0);
});
it('removes a worktree whose only extra files are ones the project setup copied in, unchanged, and keeps one where they changed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), '.env\nconfig/\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  // The main folder has them too (ignored there), as the setup copied them.
  const files = (directory: string) => { writeFileSync(path.join(directory, '.env'), 'KEY=1'); mkdirSync(path.join(directory, 'config'), { recursive: true }); writeFileSync(path.join(directory, 'config', 'local.json'), '{}'); };
  files(repository); const copy = async (directory: string) => { files(directory); await recordCopied(directory, repository, ['.env', 'config']); };
  const kept = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; await copy(kept.directory);
  // Changed since the setup copied it: work that would be lost, so the worktree stays.
  writeFileSync(path.join(kept.directory, 'config', 'local.json'), '{"changed":true}');
  await expect(service.execute({ action: 'worktree-remove', id: kept.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' }); expect(existsSync(kept.directory)).toBe(true);
  // A file added beside the copied ones keeps it too.
  writeFileSync(path.join(kept.directory, 'config', 'local.json'), '{}'); writeFileSync(path.join(kept.directory, 'config', 'mine.json'), '{}');
  await expect(service.execute({ action: 'worktree-remove', id: kept.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  const clean = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; await copy(clean.directory);
  await service.execute({ action: 'worktree-remove', id: clean.id }); expect(existsSync(clean.directory)).toBe(false);
});
it('keeps a worktree whose copied files the main folder no longer has as they were, or whose record of them is not one', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repository });
  git('init'); writeFileSync(path.join(repository, '.gitignore'), '.env\n'); git('add', '.'); git('commit', '-m', 'baseline');
  const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const tree = await service.execute({ action: 'worktree-create', directory: repository }) as ManagedWorktree; writeFileSync(path.join(tree.directory, '.env'), 'KEY=1');
  const record = () => path.join(path.resolve(tree.directory, readFileSync(path.join(tree.directory, '.git'), 'utf8').replace(/^gitdir: /, '').trim()), 'trace-setup-copies.json');
  // Gone from the main folder since: the worktree's copy may be the only one.
  await recordCopied(tree.directory, repository, ['.env']);
  await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  // Changed in the main folder since.
  writeFileSync(path.join(repository, '.env'), 'KEY=2'); await expect(service.execute({ action: 'worktree-remove', id: tree.id })).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' });
  // A record that is not one (null, a list, the old shape): kept, said plainly, never a generic error.
  writeFileSync(path.join(repository, '.env'), 'KEY=1');
  for (const text of ['null', '[]', JSON.stringify({ '.env': 'x' }), '{ not json']) { writeFileSync(record(), text); await expect(service.execute({ action: 'worktree-remove', id: tree.id }), text).rejects.toMatchObject({ code: 'WORKTREE_DIRTY' }); }
  await recordCopied(tree.directory, repository, ['.env']); await service.execute({ action: 'worktree-remove', id: tree.id }); expect(existsSync(tree.directory)).toBe(false);
});
it('hashes copied files a file at a time within a limit, and leaves out an item too large to hash, so it keeps the worktree', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', 'a.bin'), 'a'.repeat(40)); writeFileSync(path.join(root, 'data', 'b.bin'), 'b'.repeat(40)); writeFileSync(path.join(root, '.env'), 'KEY=1');
  const hashing = fileHashes(root, 'data'); expect(hashing).toBeInstanceOf(Promise); expect(Object.keys(await hashing).sort()).toEqual(['data/a.bin', 'data/b.bin']);
  await expect(fileHashes(root, 'data', {}, { bytes: 60, files: 10 })).rejects.toThrow(); await expect(fileHashes(root, 'data', {}, { bytes: 1000, files: 1 })).rejects.toThrow();
  await expect(fileHashes(root, 'data', {}, { bytes: 1000, files: 10, halted: () => true })).rejects.toThrow();
  // Recorded: the .env, not the folder over the limit.
  mkdirSync(path.join(root, 'gitdir')); writeFileSync(path.join(root, '.git'), `gitdir: ${path.join(root, 'gitdir')}\n`); const bytes = HASH_LIMIT.bytes; HASH_LIMIT.bytes = 60;
  try { await recordCopied(root, root, ['.env', 'data']); } finally { HASH_LIMIT.bytes = bytes; }
  expect(Object.keys(JSON.parse(readFileSync(path.join(root, 'gitdir', 'trace-setup-copies.json'), 'utf8')).files)).toEqual(['.env']);
});
it('says in words that a folder is in no repository, or that its repository has no commit, and makes nothing', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-')); roots.push(root); const repository = path.join(root, 'repo'); mkdirSync(repository); const service = new WorktreeService(path.join(root, 'storage'), () => false);
  const make = () => service.execute({ action: 'worktree-create', directory: repository });
  await expect(make()).rejects.toMatchObject({ code: 'WORKTREE_GIT_FAILED', message: expect.stringContaining('no repository it can read') });
  execFileSync('git', ['init', '-q'], { cwd: repository }); await expect(make()).rejects.toMatchObject({ code: 'WORKTREE_GIT_FAILED', message: expect.stringContaining('no commit yet') }); expect(service.list()).toEqual([]);
});
