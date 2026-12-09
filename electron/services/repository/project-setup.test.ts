import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { gone, ProjectSetup } from './project-setup';
import { gitSummary } from './git';
const roots: string[] = []; afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
function fixture() { const parent = mkdtempSync(path.join(os.tmpdir(), 'hub-project-')); roots.push(parent); const execute = vi.fn(async (_file: string, _args: string[], _cwd?: string, _timeout?: number) => ''); const findGitHub = vi.fn(async () => ({ file: '/gh', prefixArgs: [], extraEnv: {}, displayPath: '/gh' })); return { parent, execute, findGitHub, service: new ProjectSetup({ execute, findGitHub }) }; }
it('creates local folders without login, validates paths, and preserves existing files', async () => {
  const { parent, service, execute } = fixture(); const result = await service.execute({ action: 'create', parent, name: 'new-project', initializeGit: false }); expect(result).toEqual({ directory: path.join(parent, 'new-project') }); expect(execute).not.toHaveBeenCalled();
  writeFileSync(path.join(parent, 'new-project', 'preserve.txt'), 'keep');
  await expect(service.execute({ action: 'create', parent, name: 'new-project', initializeGit: true })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' }); expect(readFileSync(path.join(parent, 'new-project', 'preserve.txt'), 'utf8')).toBe('keep');
  expect(await service.execute({ action: 'validate', directory: parent })).toEqual({ directory: parent });
  for (const name of ['../outside', 'CON', 'bad.', '--flags']) await expect(service.execute({ action: 'create', parent, name, initializeGit: false })).rejects.toMatchObject({ code: 'INVALID_PROJECT_REQUEST' });
});
it('says which recent project folders are gone, not those on a drive that is away', async () => {
  const { parent, service } = fixture(); const deleted = path.join(parent, 'deleted');
  // A drive letter (or root) that is not there: the folder may be on an unplugged drive, so it is not gone.
  const away = process.platform === 'win32' ? 'Q:\\nowhere\\project' : '/nonexistent-volume-for-trace-test/project';
  const result = await service.execute({ action: 'missing', directories: [parent, deleted, path.join(deleted, 'inside'), away] });
  expect(result).toEqual({ missing: [deleted, path.join(deleted, 'inside')] });
  // Under a mount folder (an unplugged drive on a Mac or Linux): not gone.
  expect(await gone('/Volumes/Unplugged-Trace-Test/code/app')).toBe(false); expect(await gone('/media/someone/USB-Trace-Test/app')).toBe(false);
  // A share that does not answer is not gone either: it is left as unknown after the timeout, and never blocks.
  const hanging = () => new Promise(() => {}); const started = Date.now();
  expect(await gone(deleted, 50, hanging)).toBe(false); expect(Date.now() - started).toBeLessThan(1000);
  // A path not there whose parent answers late (a share waking up) is not gone; one under a folder that is there is.
  const enoent = () => Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' }));
  expect(await gone(path.join(parent, 'x'), 50, (item) => item === parent ? new Promise(() => {}) : enoent())).toBe(false);
  expect(await gone(path.join(parent, 'x'), 50, (item) => item === parent ? Promise.resolve({}) : enoent())).toBe(true);
  await expect(service.execute({ action: 'missing', directories: ['relative/path'] })).rejects.toMatchObject({ code: 'INVALID_PROJECT_REQUEST' });
});
it('reads Git and shows in the file manager only the projects Trace knows, a few folders at a time', async () => {
  const { parent } = fixture(); const known = path.join(parent, 'known'); const other = path.join(parent, 'other'); mkdirSync(known); mkdirSync(other);
  let reading = 0; let most = 0; const asked: string[] = [];
  const summary = vi.fn(async (directory: string) => { reading++; most = Math.max(most, reading); asked.push(directory); await new Promise((resolve) => setTimeout(resolve, 5)); reading--; return { directory, git: true as const, branch: 'main', changed: 2, limited: false }; });
  const many = Array.from({ length: 7 }, (_, index) => path.join(parent, `p${index}`)); many.forEach((folder) => mkdirSync(folder));
  const revealed: string[] = []; const service = new ProjectSetup({ known: (directory) => directory !== other, summary, reveal: (directory) => revealed.push(directory) });
  // The unknown folder and a gone one are left out; the rest are read three at a time.
  const result = await service.execute({ action: 'git-summary', directories: [known, other, path.join(parent, 'gone'), ...many] }) as { summaries: { directory: string }[] };
  expect(result.summaries.map((item) => item.directory)).toEqual([known, ...many]); expect(asked).not.toContain(other); expect(most).toBe(3);
  await expect(service.execute({ action: 'git-summary', directories: Array.from({ length: 13 }, () => known) })).rejects.toMatchObject({ code: 'INVALID_PROJECT_REQUEST' });
  expect(await service.execute({ action: 'reveal', directory: known })).toBeNull(); expect(revealed).toEqual([realpathSync(known)]);
  await expect(service.execute({ action: 'reveal', directory: other })).rejects.toMatchObject({ code: 'PROJECT_UNKNOWN' }); expect(revealed).toHaveLength(1);
  // Not wired to know any project: nothing is read or shown.
  expect(await new ProjectSetup({ summary }).execute({ action: 'git-summary', directories: [known] })).toEqual({ summaries: [] });
  await expect(new ProjectSetup().execute({ action: 'reveal', directory: known })).rejects.toMatchObject({ code: 'PROJECT_UNKNOWN' });
});
it('reads a project’s branch and changed files as Changes counts them, and says when a folder has no Git', async () => {
  const { parent } = fixture(); const repository = path.join(parent, 'repo'); mkdirSync(repository);
  execFileSync('git', ['init', '-b', 'trunk', repository], { windowsHide: true }); writeFileSync(path.join(repository, 'a.txt'), 'a'); writeFileSync(path.join(repository, 'b.txt'), 'b');
  expect(await gitSummary(repository)).toEqual({ directory: repository, git: true, branch: 'trunk', changed: 2, limited: false });
  expect(await gitSummary(parent)).toEqual({ directory: parent, git: false });
  // A repository Git cannot read (here a worktree whose repository is gone) is not "no Git".
  const broken = path.join(parent, 'broken'); mkdirSync(path.join(broken, 'src'), { recursive: true }); writeFileSync(path.join(broken, '.git'), `gitdir: ${path.join(parent, 'nowhere')}
`);
  expect(await gitSummary(broken)).toEqual({ directory: broken, git: false, unavailable: true }); expect(await gitSummary(path.join(broken, 'src'))).toEqual({ directory: path.join(broken, 'src'), git: false, unavailable: true });
});
it('reads the GitHub owner/name of a known project’s origin only', async () => {
  const { parent } = fixture(); const repository = path.join(parent, 'repo'); mkdirSync(repository);
  execFileSync('git', ['init', '-b', 'main', repository], { windowsHide: true }); const service = new ProjectSetup({ known: (directory) => directory === repository });
  expect(await service.execute({ action: 'github-origin', directory: repository })).toEqual({ repository: null });
  execFileSync('git', ['-C', repository, 'remote', 'add', 'origin', 'git@github.com:Octo-Org/web.app.git'], { windowsHide: true });
  expect(await service.execute({ action: 'github-origin', directory: repository })).toEqual({ repository: 'Octo-Org/web.app' });
  execFileSync('git', ['-C', repository, 'remote', 'set-url', 'origin', 'ssh://git@github.com:22/Octo-Org/api.git'], { windowsHide: true });
  expect(await service.execute({ action: 'github-origin', directory: repository })).toEqual({ repository: 'Octo-Org/api' });
  execFileSync('git', ['-C', repository, 'remote', 'set-url', 'origin', 'https://evil.example/github.com/Octo-Org/api.git'], { windowsHide: true });
  expect(await service.execute({ action: 'github-origin', directory: repository })).toEqual({ repository: null });
  // Another folder is never read, and a non-GitHub origin has no owner/name.
  const origin = vi.fn(async () => 'https://github.com/a/b'); expect(await new ProjectSetup({ origin }).execute({ action: 'github-origin', directory: repository })).toEqual({ repository: null }); expect(origin).not.toHaveBeenCalled();
  expect(await new ProjectSetup({ known: () => true, origin: async () => 'https://gitlab.com/a/b.git' }).execute({ action: 'github-origin', directory: repository })).toEqual({ repository: null });
});
it('uses fixed GitHub CLI listing/clone arguments and never accepts URLs or arbitrary commands', async () => {
  const { parent, service, execute } = fixture(); const repos = [{ nameWithOwner: 'owner/project', description: 'Code', isPrivate: true, updatedAt: '2026-01-01' }]; execute.mockResolvedValueOnce(JSON.stringify(repos));
  expect(await service.execute({ action: 'github-list' })).toEqual(repos); expect(execute.mock.calls[0][1]).toEqual(['repo', 'list', '--limit', '100', '--json', 'nameWithOwner,description,isPrivate,updatedAt']);
  await service.execute({ action: 'github-clone', repository: 'owner/project', parent }); expect(execute.mock.calls[1][1]).toEqual(['repo', 'clone', 'owner/project', path.join(parent, 'project'), '--', '--config', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`]);
  // The clone gets half an hour, not the two minutes the quick commands (list, config) keep.
  expect(execute.mock.calls[1][3]).toBe(30 * 60_000); expect(execute.mock.calls[0][3]).toBeUndefined();
  expect(execute.mock.calls[2]).toEqual(['git', ['-C', path.join(parent, 'project'), 'config', '--unset', 'core.hooksPath'], parent]);
  await expect(service.execute({ action: 'github-clone', repository: 'https://evil.invalid/repo', parent })).rejects.toMatchObject({ code: 'INVALID_PROJECT_REQUEST' });
  execute.mockRejectedValueOnce(new Error('private token')); await expect(service.execute({ action: 'github-clone', repository: 'owner/other', parent })).rejects.toMatchObject({ code: 'PROJECT_SETUP_FAILED' }); expect(existsSync(path.join(parent, 'other'))).toBe(true);
});
