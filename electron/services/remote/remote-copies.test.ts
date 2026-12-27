import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorktreeSetupResult } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { inRepository, projectName } from './project-folders';
import { RemoteCopies } from './remote-copies';

let root = ''; beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-copies-')); }); afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222'; const DONE: WorktreeSetupResult = { state: 'done', command: 'npm ci', summary: 'Installed.' };
/** The service over stand-ins that make real folders; `setup` is held until released when asked. */
function copies(options: { setup?: () => Promise<WorktreeSetupResult>; rules?: () => void; hold?: () => void; wait?: number } = {}) {
  let made = 0; const create = vi.fn(async (directory: string) => { const folder = path.join(root, `tree-${++made}`); fs.mkdirSync(folder, { recursive: true }); return { id: `t${made}`, repository: directory, directory: folder, branch: `coding-hub/t${made}`, createdAt: '' }; });
  const rules = vi.fn(options.rules ?? (() => {})); const setup = vi.fn(options.setup ?? (async () => DONE)); const hold = vi.fn(options.hold ?? (() => {}));
  return { service: new RemoteCopies({ hold, create, rules, setup }, options.wait ?? 5000), create, rules, setup, hold };
}

describe('a copy of a project made for another device', () => {
  it('is made with the shared rules and its dependencies, and the same request always gets the same one', async () => {
    const { service, create, rules, setup } = copies(); const copy = await service.ask('phone', A, '/site');
    expect(copy).toEqual({ directory: path.join(root, 'tree-1') }); expect(rules).toHaveBeenCalledWith(copy!.directory); expect(setup).toHaveBeenCalledWith('t1');
    expect(await service.ask('phone', A, '/site')).toEqual(copy); expect(create).toHaveBeenCalledOnce(); expect(service.running).toBe(false);
    expect(await service.ask('phone', B, '/site')).toEqual({ directory: path.join(root, 'tree-2') });
  });
  it('answers null while it works, holds updates back, and makes one at a time for a device', async () => {
    let release!: (result: WorktreeSetupResult) => void; const { service, create } = copies({ wait: 5, setup: () => new Promise((resolve) => { release = resolve; }) });
    expect(await service.ask('phone', A, '/site')).toBeNull(); expect(await service.ask('phone', A, '/site')).toBeNull(); expect(create).toHaveBeenCalledOnce(); expect(service.running).toBe(true);
    await expect(service.ask('phone', B, '/other')).rejects.toMatchObject({ code: 'COPY_BUSY' }); await expect(service.ask('phone', A, '/other')).rejects.toMatchObject({ code: 'COPY_OTHER' });
    release(DONE); await vi.waitFor(() => expect(service.running).toBe(false)); expect(await service.ask('phone', A, '/site')).toEqual({ directory: path.join(root, 'tree-1') });
  });
  it('tells the agent of a setup that did not finish, or could not run at all, and still gives the copy', async () => {
    const failed = copies({ setup: async () => ({ state: 'failed', command: 'npm ci', summary: 'npm ci failed (exit code 1).' }) }); expect((await failed.service.ask('phone', A, '/site'))!.note).toBe('[Trace setup] This worktree\'s dependencies were not installed: npm ci failed (exit code 1). Install them before building or testing.');
    const broken = copies({ setup: async () => { throw new HubError('WORKTREE_BUSY', 'This worktree is being removed.'); } }); expect((await broken.service.ask('laptop', A, '/site'))!.note).toContain('This worktree is being removed.');
  });
  it('keeps the copy when the shared rules wait for the person: the start says so', async () => {
    const { service } = copies({ rules: () => { throw new HubError('RULES_PENDING', 'New rules wait.'); } }); expect(await service.ask('phone', A, '/site')).toEqual({ directory: path.join(root, 'tree-1') });
  });
  it('says why one could not be made, and the same request then tries again', async () => {
    const { service, create } = copies(); create.mockRejectedValueOnce(new HubError('WORKTREE_GIT_FAILED', 'No commit yet.'));
    await expect(service.ask('phone', A, '/site')).rejects.toMatchObject({ message: 'No commit yet.' }); expect(service.running).toBe(false); expect(await service.ask('phone', A, '/site')).toEqual({ directory: path.join(root, 'tree-1') });
  });
  it('makes it again once it was removed on the computer', async () => {
    const { service } = copies(); const first = await service.ask('phone', A, '/site'); fs.rmSync(first!.directory, { recursive: true }); expect(await service.ask('phone', A, '/site')).toEqual({ directory: path.join(root, 'tree-2') });
  });
  it('makes nothing during an update, a restart or a backup', async () => {
    const { service, create } = copies({ hold: () => { throw new HubError('BACKUP_BUSY', 'Finish the backup operation first.'); } }); await expect(service.ask('phone', A, '/site')).rejects.toMatchObject({ code: 'BACKUP_BUSY' }); expect(create).not.toHaveBeenCalled();
  });
});

describe('a copy in the list of projects', () => {
  const at = (...parts: string[]) => path.resolve(root, ...parts); const tree = (id: string, repository: string) => ({ id, repository, directory: at('trees', id), branch: `coding-hub/${id}`, createdAt: '' });
  it('goes by its project’s name, also a copy of a copy', () => {
    const one = tree('1a2b3c4d', at('site')); const two = tree('9f8e7d6c', one.directory);
    expect([at('site'), one.directory, two.directory].map((folder) => projectName(folder, [one, two]))).toEqual(['site', 'site (copy 1a2b)', 'site (copy 9f8e)']);
  });
  it('is offered for a folder in a repository, at its top or below, and for no other', () => {
    fs.mkdirSync(at('site', 'packages', 'app'), { recursive: true }); fs.mkdirSync(at('site', '.git')); fs.mkdirSync(at('plain')); fs.mkdirSync(at('tree')); fs.writeFileSync(at('tree', '.git'), 'gitdir: x');
    expect([at('site'), at('site', 'packages', 'app'), at('tree'), at('plain')].map(inRepository)).toEqual([true, true, true, false]);
  });
});
