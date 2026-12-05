import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { gone, ProjectSetup } from './project-setup';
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
  expect(gone('/Volumes/Unplugged-Trace-Test/code/app')).toBe(false); expect(gone('/media/someone/USB-Trace-Test/app')).toBe(false);
  await expect(service.execute({ action: 'missing', directories: ['relative/path'] })).rejects.toMatchObject({ code: 'INVALID_PROJECT_REQUEST' });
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
