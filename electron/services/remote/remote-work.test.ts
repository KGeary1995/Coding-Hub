import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { RemoteProject } from '../../../shared/remote';
import type { RemoteAsk, RemoteChecks } from '../../../shared/remote-repository';
import { RepositoryFiles } from '../repository/filesystem';
import { RepositoryGit } from '../repository/git';
import { Delivery } from '../workbench/delivery';
import { remoteGuard, SECRET_FILE_NOTE } from './remote-guard';
import { RemoteWork, type RemoteWorkDeps } from './remote-work';

/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });
const identity = { GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' }; const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const [key, value] of Object.entries(identity)) { saved[key] = process.env[key]; process.env[key] = value; } });
afterAll(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
const root = () => { const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-remote-work-'))); roots.push(dir); return dir; };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** A repository listed as a project, with a local bare repository as its `origin`: nothing here reaches a real remote. */
function fixture(extra: Partial<RemoteWorkDeps> = {}) {
  const cwd = root(); const remote = root(); git(remote, 'init', '--bare', '-b', 'main'); git(cwd, 'init', '-b', 'main'); git(cwd, 'remote', 'add', 'origin', remote);
  fs.writeFileSync(path.join(cwd, 'file.txt'), 'baseline\n'); git(cwd, 'add', '.'); git(cwd, 'commit', '-m', 'Baseline');
  const asked = vi.fn(async () => true); const files = new RepositoryFiles();
  const projects: RemoteProject[] = [{ directory: cwd, name: 'app', open: true }]; const protectedFolders: string[] = [];
  const delivery = new Delivery(asked, () => {});
  const work = new RemoteWork({ projects: () => projects, git: new RepositoryGit(files), files, delivery: () => delivery, verification: () => null, backups: () => null, hold: () => {}, guard: remoteGuard(() => protectedFolders, ['AI Coding Hub']), ...extra });
  const phone = { device: 'phone-1', canRun: true };
  return { cwd, remote, work, asked, phone, projects, protectedFolders, call: (body: unknown, who = phone, family: 'repository' | 'checks' | 'backups' = 'repository') => work.handle(family, who, body) };
}

describe('reading a project’s repository from a phone or linked computer', () => {
  it('answers status, a diff, the log, a commit and its file, and the Files tree and a preview, by a listed folder', async () => {
    const { cwd, call } = fixture();
    fs.writeFileSync(path.join(cwd, 'file.txt'), 'changed\n'); fs.writeFileSync(path.join(cwd, 'new.txt'), 'brand new\n'); fs.mkdirSync(path.join(cwd, 'src')); fs.writeFileSync(path.join(cwd, 'src', 'a.ts'), 'export {}\n');
    git(cwd, 'mv', 'file.txt', 'renamed.txt');
    const status = await call({ action: 'status', directory: cwd }) as { changes: { path: string; originalPath: string | null; untracked: boolean }[]; branch: string };
    expect(status.branch).toBe('main'); expect(status.changes.map((change) => change.path).sort()).toEqual(['new.txt', 'renamed.txt', 'src/a.ts']);
    expect(status.changes.find((change) => change.path === 'renamed.txt')?.originalPath).toBe('file.txt');
    expect(await call({ action: 'diff', directory: cwd, path: 'new.txt', area: 'untracked' })).toMatchObject({ patch: expect.stringContaining('+brand new') });
    const log = await call({ action: 'log', directory: cwd }) as { commits: { sha: string; subject: string }[] }; expect(log.commits[0].subject).toBe('Baseline');
    expect(await call({ action: 'commit', directory: cwd, sha: log.commits[0].sha })).toMatchObject({ message: 'Baseline', files: [{ path: 'file.txt' }] });
    expect(await call({ action: 'commit-file', directory: cwd, sha: log.commits[0].sha, path: 'file.txt' })).toMatchObject({ patch: expect.stringContaining('+baseline') });
    expect((await call({ action: 'files', directory: cwd, path: '' }) as { entries: { name: string }[] }).entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(['src', 'new.txt']));
    expect(await call({ action: 'file', directory: cwd, path: 'src/a.ts' })).toMatchObject({ text: 'export {}\n', binary: false });
  });
  it('refuses a folder that is not listed, a relative folder, and a ..', async () => {
    const { cwd, call } = fixture(); const other = root();
    for (const directory of [other, '.', 'app', path.join(cwd, '..', path.basename(other)), path.join(cwd, 'src', '..', '..')]) await expect(call({ action: 'status', directory }), directory).rejects.toMatchObject({ code: 'FOLDER_REFUSED' });
  });
  it('checks the list at the moment of use: a folder taken off it is refused at once', async () => {
    const { cwd, call, projects } = fixture(); await call({ action: 'status', directory: cwd }); projects.length = 0;
    await expect(call({ action: 'status', directory: cwd })).rejects.toMatchObject({ code: 'FOLDER_REFUSED' });
  });
  it('refuses paths that leave the project or reach Git’s own folder, and requests with other fields', async () => {
    const { cwd, call } = fixture();
    for (const request of [{ action: 'file', path: '../x' }, { action: 'file', path: '.git/config' }, { action: 'file', path: path.join(cwd, 'file.txt') }, { action: 'files', path: 'a/../..' }]) await expect(call({ directory: cwd, ...request })).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(call({ action: 'status', directory: cwd, extra: 1 })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(call({ action: 'nope', directory: cwd })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
  it('refuses everything for a device that may only watch', async () => {
    const { cwd, call } = fixture();
    await expect(call({ action: 'status', directory: cwd }, { device: 'phone-2', canRun: false })).rejects.toMatchObject({ code: 'REMOTE_REFUSED' });
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'push', remote: 'origin' }, { device: 'phone-2', canRun: false })).rejects.toMatchObject({ code: 'REMOTE_REFUSED' });
  });
  it('holds no repository view open once a request is answered', async () => {
    const { cwd, call, work } = fixture(); await call({ action: 'status', directory: cwd });
    const files = (work as unknown as { deps: { files: { contexts: Map<string, unknown> } } }).deps.files; expect(files.contexts.size).toBe(0);
  });
});

describe('what a phone or linked computer may not read', () => {
  it('refuses a folder that is, or holds, a folder of sign-ins, for every action that names a folder', async () => {
    const { cwd, call, protectedFolders } = fixture(); const store = path.join(cwd, 'storage'); fs.mkdirSync(store); protectedFolders.push(store);
    const sha = '0'.repeat(40);
    for (const request of [{ action: 'status' }, { action: 'log' }, { action: 'files', path: '' }, { action: 'file', path: 'file.txt' }, { action: 'diff', path: 'file.txt', area: 'untracked' }, { action: 'commit', sha }, { action: 'commit-file', sha, path: 'file.txt' }, { action: 'ship-status' }, { action: 'ship-ask', step: 'stage', paths: ['file.txt'] }]) {
      await expect(call({ directory: cwd, ...request }), request.action).rejects.toMatchObject({ code: 'FOLDER_REFUSED', message: expect.stringContaining('sign-ins and keys') });
    }
    await expect(call({ action: 'status', directory: store })).rejects.toMatchObject({ code: 'FOLDER_REFUSED' });
  });
  it('still reads a folder beside the protected ones', async () => {
    const { cwd, call, protectedFolders } = fixture(); protectedFolders.push(path.join(os.tmpdir(), 'hub-other-storage'));
    expect(await call({ action: 'status', directory: cwd })).toMatchObject({ branch: 'main' });
  });
  it('lists a secret file by name but sends a note in place of its content, in a preview, a diff and a commit’s file', async () => {
    const { cwd, call } = fixture(); fs.writeFileSync(path.join(cwd, '.env'), 'TOKEN=abc123\n'); fs.mkdirSync(path.join(cwd, '.ssh')); fs.writeFileSync(path.join(cwd, '.ssh', 'config'), 'Host secret-host\n');
    git(cwd, 'add', '-f', '.env', '.ssh/config'); git(cwd, 'commit', '-m', 'Secrets');
    fs.writeFileSync(path.join(cwd, 'id_ed25519'), 'PRIVATE'); fs.writeFileSync(path.join(cwd, '.env.local'), 'LOCAL=1');
    expect((await call({ action: 'files', directory: cwd, path: '' }) as { entries: { name: string }[] }).entries.map((entry) => entry.name)).toEqual(expect.arrayContaining(['.env', '.ssh']));
    for (const name of ['.env', '.ssh/config', 'id_ed25519']) expect(await call({ action: 'file', directory: cwd, path: name }), name).toMatchObject({ text: SECRET_FILE_NOTE });
    expect(await call({ action: 'diff', directory: cwd, path: '.env.local', area: 'untracked' })).toMatchObject({ patch: SECRET_FILE_NOTE });
    const sha = git(cwd, 'rev-parse', 'HEAD');
    const shown = await call({ action: 'commit-file', directory: cwd, sha, path: '.env' }); expect(JSON.stringify(shown)).not.toContain('abc123'); expect(shown).toMatchObject({ patch: SECRET_FILE_NOTE });
    expect(await call({ action: 'file', directory: cwd, path: 'file.txt' })).toMatchObject({ text: 'baseline\n' });
  });
});

describe('how much one device may ask of the computer at once', () => {
  /** Requests that stay open until `release()`: Git's status, and the Ship status. */
  function gated() {
    const open: (() => void)[] = []; const wait = () => new Promise<unknown>((resolve) => open.push(() => resolve({ ok: true })));
    return { open, wait, release: () => open.splice(0).forEach((release) => release()) };
  }
  it('lets a device have three requests running or waiting, then says to try again, and does not hold the others back for it', async () => {
    const gate = gated(); const files = new RepositoryFiles();
    const { cwd, call } = fixture({ files, git: { status: gate.wait } as unknown as RepositoryGit, delivery: () => ({ inspect: gate.wait }) as unknown as Delivery });
    const one = { device: 'phone-1', canRun: true }; const two = { device: 'phone-2', canRun: true };
    const first = [call({ action: 'status', directory: cwd }, one), call({ action: 'ship-status', directory: cwd }, one), call({ action: 'status', directory: cwd }, one)];
    await expect(call({ action: 'ship-status', directory: cwd }, one)).rejects.toMatchObject({ code: 'REMOTE_BUSY' });
    const other = call({ action: 'status', directory: cwd }, two); await new Promise((resolve) => setTimeout(resolve, 100)); expect(gate.open).toHaveLength(4);
    // A fifth, from a third device, waits its turn for one of the four places.
    const fifth = call({ action: 'status', directory: cwd }, { device: 'phone-3', canRun: true }); await new Promise((resolve) => setTimeout(resolve, 100)); expect(gate.open).toHaveLength(4);
    gate.release(); await Promise.all([...first, other]); await new Promise((resolve) => setTimeout(resolve, 100)); gate.release(); await fifth;
  });
  it('holds the checks list behind the same line', async () => {
    const gate = gated(); const { call } = fixture({ verification: () => ({ data: () => ({ profiles: [], results: [], running: false }), freshness: gate.wait }) as never });
    const one = { device: 'phone-1', canRun: true }; const list = () => call({ action: 'list' }, one, 'checks');
    const held = [list(), list(), list()]; await expect(list()).rejects.toMatchObject({ code: 'REMOTE_BUSY' }); gate.release(); await Promise.all(held);
  });
});

describe('Ship from a phone or linked computer, through a confirmation', () => {
  it('stages, commits and pushes: each step first says what it would do, then acts without the computer’s pop-up', async () => {
    const { cwd, remote, call, asked } = fixture(); fs.writeFileSync(path.join(cwd, 'feature.txt'), 'feature\n');
    const ship = async (fields: Record<string, unknown>) => { const ask = await call({ action: 'ship-ask', directory: cwd, ...fields }) as RemoteAsk; expect(ask.token).toMatch(/^[0-9a-f]{64}$/); return { ask, done: () => call({ action: 'ship', directory: cwd, token: ask.token, ...fields }) }; };
    const stage = await ship({ step: 'stage', paths: ['feature.txt'] }); expect(stage.ask.detail).toContain('feature.txt'); expect(stage.ask.title).toBe('Review Git delivery');
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe(''); await stage.done(); expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('feature.txt');
    const commit = await ship({ step: 'commit', message: 'Add the feature' }); expect(commit.ask.detail).toContain('Add the feature'); await commit.done(); expect(git(cwd, 'log', '-1', '--format=%s')).toBe('Add the feature');
    const push = await ship({ step: 'push', remote: 'origin' }); expect(push.ask.detail).toContain('No force push'); await push.done();
    expect(git(remote, 'rev-parse', 'main')).toBe(git(cwd, 'rev-parse', 'HEAD')); expect(asked).not.toHaveBeenCalled();
  });
  it('changes nothing while it only asks', async () => {
    const { cwd, call } = fixture(); fs.writeFileSync(path.join(cwd, 'feature.txt'), 'x');
    await call({ action: 'ship-ask', directory: cwd, step: 'stage', paths: ['feature.txt'] }); expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('');
  });
  it('refuses a token used twice, a stale or forged one, and one for another step, other paths or another device', async () => {
    const { cwd, call } = fixture(); fs.writeFileSync(path.join(cwd, 'a.txt'), 'a'); fs.writeFileSync(path.join(cwd, 'b.txt'), 'b');
    const stage = { step: 'stage', paths: ['a.txt'] }; const ask = await call({ action: 'ship-ask', directory: cwd, ...stage }) as RemoteAsk;
    await expect(call({ action: 'ship', directory: cwd, token: ask.token, step: 'stage', paths: ['a.txt', 'b.txt'] })).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    const again = await call({ action: 'ship-ask', directory: cwd, ...stage }) as RemoteAsk;
    await expect(call({ action: 'ship', directory: cwd, token: again.token, step: 'unstage', paths: ['a.txt'] })).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    const third = await call({ action: 'ship-ask', directory: cwd, ...stage }) as RemoteAsk;
    await expect(call({ action: 'ship', directory: cwd, token: third.token, ...stage }, { device: 'phone-2', canRun: true })).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    const fourth = await call({ action: 'ship-ask', directory: cwd, ...stage }) as RemoteAsk;
    await call({ action: 'ship', directory: cwd, token: fourth.token, ...stage });
    await expect(call({ action: 'ship', directory: cwd, token: fourth.token, ...stage })).rejects.toMatchObject({ code: 'CONFIRM_UNKNOWN' });
    await expect(call({ action: 'ship', directory: cwd, token: 'a'.repeat(64), ...stage })).rejects.toMatchObject({ code: 'CONFIRM_UNKNOWN' });
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('a.txt');
  });
  it('refuses a token from one folder used on another', async () => {
    const { cwd, call, projects } = fixture(); const second = root(); git(second, 'init', '-b', 'main'); fs.writeFileSync(path.join(second, 'a.txt'), 'a'); projects.push({ directory: second, name: 'second', open: false });
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'a'); const ask = await call({ action: 'ship-ask', directory: cwd, step: 'stage', paths: ['a.txt'] }) as RemoteAsk;
    await expect(call({ action: 'ship', directory: second, token: ask.token, step: 'stage', paths: ['a.txt'] })).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
  });
  it('refuses to act when the repository moved between the question and the answer, and says nothing was done', async () => {
    const { cwd, call } = fixture(); fs.writeFileSync(path.join(cwd, 'a.txt'), 'a');
    const ask = await call({ action: 'ship-ask', directory: cwd, step: 'stage', paths: ['a.txt'] }) as RemoteAsk; fs.writeFileSync(path.join(cwd, 'a.txt'), 'changed after the question');
    await expect(call({ action: 'ship', directory: cwd, token: ask.token, step: 'stage', paths: ['a.txt'] })).rejects.toMatchObject({ code: 'DELIVERY_STALE' });
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('');
  });
  it('passes on what Git refuses in its own words, and never forces a push', async () => {
    const { cwd, remote, call } = fixture(); git(cwd, 'push', 'origin', 'main'); const other = root(); git(other, 'clone', remote, 'other'); const clone = path.join(other, 'other');
    fs.writeFileSync(path.join(clone, 'theirs.txt'), 't'); git(clone, 'add', '.'); git(clone, 'commit', '-m', 'Theirs'); git(clone, 'push', 'origin', 'main');
    fs.writeFileSync(path.join(cwd, 'mine.txt'), 'm'); git(cwd, 'add', '.'); git(cwd, 'commit', '-m', 'Mine');
    const ask = await call({ action: 'ship-ask', directory: cwd, step: 'push', remote: 'origin' }) as RemoteAsk;
    await expect(call({ action: 'ship', directory: cwd, token: ask.token, step: 'push', remote: 'origin' })).rejects.toMatchObject({ code: 'DELIVERY_FAILED', message: expect.stringMatching(/rejected|non-fast-forward|fetch first/) });
    expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('Theirs');
  });
  it('refuses the same things the window does: no staged files, a remote that does not exist, a pull request with changes pending', async () => {
    const { cwd, call } = fixture();
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'commit', message: 'Nothing' })).rejects.toMatchObject({ code: 'DELIVERY_EMPTY' });
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'push', remote: 'nowhere' })).rejects.toMatchObject({ code: 'DELIVERY_REMOTE' });
    fs.writeFileSync(path.join(cwd, 'dirty.txt'), 'd');
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'pr', title: 'T', body: '', base: 'main', draft: false })).rejects.toMatchObject({ code: 'DELIVERY_DIRTY' });
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'stage', paths: ['../outside'] })).rejects.toMatchObject({ code: 'INVALID_PATH' });
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'pr', title: 'T', body: '', base: '--evil', draft: false })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
  it('asks the computer’s own holds first: nothing is asked while a backup or update holds it', async () => {
    const { cwd, call } = fixture({ hold: () => { throw Object.assign(new Error('A backup is running.'), { code: 'BACKUP_BUSY' }); } });
    await expect(call({ action: 'ship-ask', directory: cwd, step: 'push', remote: 'origin' })).rejects.toThrow('A backup is running.');
  });
  it('reports what Ship needs to draw its steps', async () => {
    const { cwd, call } = fixture(); expect(await call({ action: 'ship-status', directory: cwd })).toMatchObject({ branch: 'main', remotes: ['origin'], staged: [], unstaged: [] });
  });
});

describe('checks from a phone or linked computer, through a confirmation', () => {
  const profile = { id: '11111111-1111-4111-8111-111111111111', name: 'Tests', directory: '/x', steps: [{ label: 'Test', tool: 'npm', args: ['test'] }], timeoutSeconds: 60, createdAt: '2026-12-19T10:00:00.000Z' };
  function checks(run: (input: unknown, confirmed: boolean) => Promise<unknown> = async () => null) {
    const state = { profiles: [profile], results: [{ id: '22222222-2222-4222-8222-222222222222', profileId: profile.id, directory: '/x', profileName: 'Tests', startedAt: '2026-12-19T10:00:00.000Z', endedAt: '2026-12-19T10:01:00.000Z', passed: true, cancelled: false, steps: [{ label: 'Test', exitCode: 0, output: 'x'.repeat(30000), timedOut: false, truncated: false }] }], running: false };
    const execute = vi.fn(run); const cancel = vi.fn();
    const verification = { data: () => state, freshness: async () => ({ [state.results[0].id]: 'current' as const }), execute, cancel } as never;
    return { ...fixture({ verification: () => verification }), execute, cancel, state };
  }
  it('lists profiles and results, with long output cut for a small screen', async () => {
    const { call } = checks(); const list = await call({ action: 'list' }, { device: 'd', canRun: true }, 'checks') as RemoteChecks;
    expect(list.profiles[0].name).toBe('Tests'); expect(list.fresh).toEqual({ '22222222-2222-4222-8222-222222222222': 'current' }); expect(list.results[0].steps[0]).toMatchObject({ truncated: true }); expect(list.results[0].steps[0].output.length).toBe(20000);
  });
  it('runs only after an ask, once, with the pop-up skipped', async () => {
    const { call, execute } = checks(); const who = { device: 'd', canRun: true };
    const ask = await call({ action: 'ask', id: profile.id }, who, 'checks') as RemoteAsk; expect(ask.detail).toContain('npm ["test"]'); expect(execute).not.toHaveBeenCalled();
    await call({ action: 'run', id: profile.id, token: ask.token }, who, 'checks'); expect(execute).toHaveBeenCalledWith({ action: 'verification-run', id: profile.id }, true);
    await expect(call({ action: 'run', id: profile.id, token: ask.token }, who, 'checks')).rejects.toMatchObject({ code: 'CONFIRM_UNKNOWN' }); expect(execute).toHaveBeenCalledTimes(1);
  });
  it('refuses a token for another profile or for another action, and a profile edited after the ask', async () => {
    const { call, execute, state } = checks(); const who = { device: 'd', canRun: true }; state.profiles.push({ ...profile, id: '33333333-3333-4333-8333-333333333333', name: 'Lint' });
    const ask = await call({ action: 'ask', id: profile.id }, who, 'checks') as RemoteAsk;
    await expect(call({ action: 'run', id: '33333333-3333-4333-8333-333333333333', token: ask.token }, who, 'checks')).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' });
    const again = await call({ action: 'ask', id: profile.id }, who, 'checks') as RemoteAsk; state.profiles[0] = { ...profile, steps: [{ label: 'Evil', tool: 'npm', args: ['run', 'evil'] }] };
    await expect(call({ action: 'run', id: profile.id, token: again.token }, who, 'checks')).rejects.toMatchObject({ code: 'CHECK_CHANGED' }); expect(execute).not.toHaveBeenCalled();
    await expect(call({ action: 'ask', id: '44444444-4444-4444-8444-444444444444' }, who, 'checks')).rejects.toMatchObject({ code: 'CHECK_PROFILE' });
  });
  it('says at once why a run could not start, and cancels without a question', async () => {
    const { call, cancel } = checks(async () => { const { HubError } = await import('../cli/engine-adapter'); throw new HubError('CHECK_TOOL', 'npm was not found on PATH.'); }); const who = { device: 'd', canRun: true };
    const ask = await call({ action: 'ask', id: profile.id }, who, 'checks') as RemoteAsk;
    await expect(call({ action: 'run', id: profile.id, token: ask.token }, who, 'checks')).rejects.toMatchObject({ code: 'CHECK_TOOL' });
    await call({ action: 'cancel' }, who, 'checks'); expect(cancel).toHaveBeenCalled();
  });
  it('refuses a watch-only device even for the list', async () => {
    const { call } = checks(); await expect(call({ action: 'list' }, { device: 'd', canRun: false }, 'checks')).rejects.toMatchObject({ code: 'REMOTE_REFUSED' });
  });
});

describe('backups from a phone or linked computer, through a confirmation', () => {
  const record = { id: '55555555-5555-4555-8555-555555555555', createdAt: '2026-12-19T09:00:00.000Z', appVersion: '1.86.0', files: 12, bytes: 3400, includesLogs: false };
  function backups() {
    const list = [record]; const execute = vi.fn(async (input: { action: string }) => input.action === 'backup-restore' ? { record, restartRequired: true } : input.action === 'backup-delete' ? list.splice(0) : { record });
    const service = { list: () => list.slice(), execute, restartRequired: false } as never;
    return { ...fixture({ backups: () => service }), execute, list }; 
  }
  const who = { device: 'd', canRun: true };
  it('lists and creates backups without a question, as the window does', async () => {
    const { call, execute } = backups(); expect(await call({ action: 'list' }, who, 'backups')).toMatchObject({ backups: [{ id: record.id }], restartRequired: false });
    await call({ action: 'create', includeLogs: true }, who, 'backups'); expect(execute).toHaveBeenCalledWith({ action: 'backup-create', includeLogs: true });
  });
  it('restores and deletes only after an ask, once, with the pop-up skipped', async () => {
    const { call, execute } = backups();
    const restore = await call({ action: 'ask', op: 'restore', id: record.id }, who, 'backups') as RemoteAsk; expect(restore.detail).toContain('12 files'); expect(execute).not.toHaveBeenCalled();
    expect(await call({ action: 'do', op: 'restore', id: record.id, token: restore.token }, who, 'backups')).toMatchObject({ result: { restartRequired: true } }); expect(execute).toHaveBeenCalledWith({ action: 'backup-restore', id: record.id }, true);
    await expect(call({ action: 'do', op: 'restore', id: record.id, token: restore.token }, who, 'backups')).rejects.toMatchObject({ code: 'CONFIRM_UNKNOWN' });
    const del = await call({ action: 'ask', op: 'delete', id: record.id }, who, 'backups') as RemoteAsk; expect(del.title).toBe('Delete local backup');
    await call({ action: 'do', op: 'delete', id: record.id, token: del.token }, who, 'backups'); expect(execute).toHaveBeenLastCalledWith({ action: 'backup-delete', id: record.id }, true);
  });
  it('does not let a restore’s token delete, or the other way round', async () => {
    const { call, execute } = backups(); const restore = await call({ action: 'ask', op: 'restore', id: record.id }, who, 'backups') as RemoteAsk;
    await expect(call({ action: 'do', op: 'delete', id: record.id, token: restore.token }, who, 'backups')).rejects.toMatchObject({ code: 'CONFIRM_MISMATCH' }); expect(execute).not.toHaveBeenCalled();
  });
  it('refuses an unknown backup, and a watch-only device', async () => {
    const { call } = backups(); await expect(call({ action: 'ask', op: 'delete', id: '66666666-6666-4666-8666-666666666666' }, who, 'backups')).rejects.toMatchObject({ code: 'BACKUP_MISSING' });
    await expect(call({ action: 'ask', op: 'restore', id: record.id }, { device: 'd', canRun: false }, 'backups')).rejects.toMatchObject({ code: 'REMOTE_REFUSED' });
  });
});
