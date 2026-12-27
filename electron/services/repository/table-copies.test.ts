import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorktree } from '../../../shared/project-tools';
import { TableCopies } from './table-copies';
import { WorktreeService } from './worktrees';

/** Many real Git commands in each test: a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })), 120_000);

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-copies-'))); roots.push(root); const project = path.join(root, 'project'); fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd }).toString().trim();
  const put = (folder: string, name: string, text: string) => fs.writeFileSync(path.join(folder, name), text); const read = (folder: string, name: string) => { try { return fs.readFileSync(path.join(folder, name), 'utf8'); } catch { return null; } };
  git(project, 'init'); git(project, 'config', 'core.autocrlf', 'false'); put(project, '.gitignore', 'secret.env\nbuild/\n'); put(project, 'a.txt', 'one\n'); put(project, 'gone.txt', 'old\n'); put(project, 'src/code.ts', 'code\n'); git(project, 'add', '.'); git(project, 'commit', '-m', 'first');
  const used = new Set<string>(); const service = new WorktreeService(path.join(root, 'storage'), (directory) => used.has(directory));
  return { root, project, git, put, read, used, service, copies: new TableCopies(service, (directory) => used.has(directory), () => false, 1) };
}

describe('a seat’s own copy of the project (table-copies.ts)', () => {
  it('has the project as it is now: uncommitted, new and deleted files, but nothing Git ignores', async () => {
    const { project, put, read, git, copies } = setup();
    put(project, 'a.txt', 'edited\n'); put(project, 'new.txt', 'new\n'); fs.rmSync(path.join(project, 'gone.txt')); put(project, 'secret.env', 'KEY=1\n');
    const before = git(project, 'status', '--porcelain'); const copy = await copies.create(project);
    expect([read(copy.folder, 'a.txt'), read(copy.folder, 'new.txt'), read(copy.folder, 'gone.txt'), read(copy.folder, 'secret.env')]).toEqual(['edited\n', 'new\n', null, null]);
    // What Git shows as changed there is what it shows in the project, whose own index and files are untouched.
    expect(git(copy.folder, 'status', '--porcelain').split('\n').sort()).toEqual(before.split('\n').sort()); expect(git(project, 'status', '--porcelain')).toBe(before);
    expect(copies.projectOf(copy.folder)).toBe(project); expect(copies.projectOf(path.join(copy.folder, 'src'))).toBe(project); expect(copies.projectOf(project)).toBeNull();
    expect(await copies.collect(copy.folder)).toBeNull();
  });

  it('hands over what the seat changed as a commit the project folder can read, on no branch', async () => {
    const { project, put, read, git, copies } = setup(); put(project, 'a.txt', 'edited\n'); const copy = await copies.create(project);
    put(copy.folder, 'src/code.ts', 'better\n'); put(copy.folder, 'report.md', 'found\n'); put(project, 'a.txt', 'the lead went on\n');
    const part = (await copies.collect(copy.folder))!;
    expect(part).toMatchObject({ files: ['report.md', 'src/code.ts'], fresh: true });
    // Only the seat's changes, not the project's own uncommitted ones.
    expect(git(project, 'show', '--format=', '--name-only', part.commit).split('\n').sort()).toEqual(['report.md', 'src/code.ts']); expect(git(project, 'show', `${part.commit}:report.md`)).toBe('found');
    expect(git(project, 'branch', '-a', '--contains', part.commit)).toBe(''); expect(read(project, 'report.md')).toBeNull(); expect(read(project, 'a.txt')).toBe('the lead went on\n');
    expect(await copies.collect(copy.folder)).toMatchObject({ commit: part.commit, fresh: false });
  });

  it('is brought up to date before the next message, and keeps work nobody was given', async () => {
    const { project, put, read, git, copies } = setup(); const copy = await copies.create(project);
    put(copy.folder, 'mine.txt', 'unfinished\n'); put(project, 'a.txt', 'combined\n'); git(project, 'add', '.'); git(project, 'commit', '-m', 'second');
    const kept = (await copies.refresh(copy.folder))!; expect(kept.files).toEqual(['mine.txt']); expect(git(project, 'show', `${kept.commit}:mine.txt`)).toBe('unfinished');
    expect([read(copy.folder, 'mine.txt'), read(copy.folder, 'a.txt')]).toEqual([null, 'combined\n']);
    expect(git(copy.folder, 'rev-parse', 'HEAD')).toBe(git(project, 'rev-parse', 'HEAD')); expect(git(copy.folder, 'status', '--porcelain')).toBe('');
    // Given over already (collect), it is not reported a second time.
    put(copy.folder, 'b.txt', 'b\n'); await copies.collect(copy.folder); expect(await copies.refresh(copy.folder)).toBeNull(); expect(read(copy.folder, 'b.txt')).toBeNull();
  });

  it.each([['CRLF, as Git for Windows checks files out', '\r\n', 'true'], ['LF where Git would write CRLF', '\n', 'true'], ['LF', '\n', 'false']])('holds only what the seat changed, and can be removed: files with %s', async (_name, eol, autocrlf) => {
    const { project, put, read, service, copies } = setup(); const lines = (...items: string[]) => items.map((item) => item + eol).join('');
    // The person's own Git settings, which `git` in setup() overrides.
    const own = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    own(project, 'config', 'core.autocrlf', autocrlf); put(project, '.gitattributes', '*.bat text eol=crlf\n'); for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) put(project, name, lines('one', 'two', 'three')); put(project, 'run.bat', 'echo one\r\necho two\r\n');
    own(project, 'add', '.'); own(project, 'commit', '-m', 'second');
    put(project, 'c.txt', lines('one', 'two', 'three', 'not committed')); const before = own(project, 'status', '--porcelain'); expect(before).toBe(' M c.txt\n');
    const copy = await copies.create(project); const sameStatus = () => expect(own(copy.folder, 'status', '--porcelain')).toBe(before); sameStatus();
    const text = (folder: string, name: string) => read(folder, name)!.replaceAll('\r\n', '\n'); expect(text(copy.folder, 'c.txt')).toBe(text(project, 'c.txt')); expect(read(copy.folder, 'run.bat')).toBe(read(project, 'run.bat')); expect(await copies.collect(copy.folder)).toBeNull();
    for (const round of ['first', 'second']) {
      put(copy.folder, 'a.txt', read(copy.folder, 'a.txt')!.replace('two', round)); put(copy.folder, 'c.txt', read(copy.folder, 'c.txt')!.replace('two', round)); put(copy.folder, 'run.bat', read(copy.folder, 'run.bat')!.replace('two', round)); own(copy.folder, 'status');
      // Written again with the other line endings, as an editor or agent may: no change where Git converts them, and none that keeps the copy.
      if (autocrlf === 'true') put(copy.folder, 'd.txt', round === 'first' ? 'one\ntwo\nthree\n' : 'one\r\ntwo\r\nthree\r\n');
      const part = (await copies.collect(copy.folder))!; expect(part.files).toEqual(['a.txt', 'c.txt', 'run.bat']);
      // One line of each, not every line of a file whose line endings differ.
      expect(own(project, 'show', '--numstat', '--format=', part.commit).trim().split('\n')).toEqual(['1\t1\ta.txt', '1\t1\tc.txt', '1\t1\trun.bat']);
      expect(await copies.refresh(copy.folder)).toBeNull(); sameStatus(); expect(await copies.collect(copy.folder)).toBeNull();
    }
    await copies.sweep(); expect(service.list()).toEqual([]); expect(fs.existsSync(copy.directory)).toBe(false); expect(own(project, 'status', '--porcelain')).toBe(before);
  });

  it('never deletes a file the seat told Git to ignore: the copy stays instead', async () => {
    const { project, put, read, service, copies } = setup(); const copy = await copies.create(project); await copies.refresh(copy.folder);
    put(copy.folder, '.gitignore', 'secret.env\nbuild/\nown.log\n'); put(copy.folder, 'own.log', 'kept nowhere else\n'); await copies.sweep();
    expect(service.list().map((item) => item.id)).toEqual([copy.id]); expect(read(copy.folder, 'own.log')).toBe('kept nowhere else\n');
  });

  it('follows the project’s attributes but never runs a filter its own config names', async () => {
    const { root, project, put, git, service, copies } = setup(); const ran = path.join(root, 'ran.txt'); const program = `echo ran >> '${ran.replace(/\\/g, '/')}'; cat`;
    put(project, '.gitattributes', '*.txt filter=own\n'); git(project, 'add', '.'); git(project, 'commit', '-m', 'attributes'); for (const step of ['clean', 'smudge']) git(project, 'config', `filter.own.${step}`, program);
    // Touched and new files, so that each is read again.
    fs.writeFileSync(path.join(project, 'a.txt'), 'edited\n'); const copy = await copies.create(project); put(copy.folder, 'gone.txt', 'edited too\n'); put(copy.folder, 'more.txt', 'new\n');
    expect((await copies.collect(copy.folder))!.files).toEqual(['gone.txt', 'more.txt']); await copies.refresh(copy.folder); await copies.sweep(); expect(service.list()).toEqual([]); expect(fs.existsSync(ran)).toBe(false);
  });

  it('keeps a seat’s own commits as part of what it changed', async () => {
    const { project, put, git, copies } = setup(); const copy = await copies.create(project);
    put(copy.folder, 'c.txt', 'c\n'); git(copy.folder, 'add', '.'); git(copy.folder, 'commit', '-m', 'committed anyway');
    expect((await copies.collect(copy.folder))!.files).toEqual(['c.txt']);
  });

  it('works for a project inside its repository, and refuses a folder without one', async () => {
    const { root, project, put, copies } = setup(); const inner = path.join(project, 'src'); const copy = await copies.create(inner);
    expect(copy.folder).toBe(path.join(copy.directory, 'src')); expect(copies.projectOf(copy.folder)).toBe(inner);
    put(copy.folder, 'code.ts', 'changed\n'); expect((await copies.collect(copy.folder))!.files).toEqual(['src/code.ts']);
    const plain = path.join(root, 'plain'); fs.mkdirSync(plain); await expect(copies.create(plain)).rejects.toMatchObject({ code: 'TABLE_COPY_GIT' });
  });

  it('makes several copies asked for at once, and removes them when no channel uses them, keeping their work', async () => {
    const { project, put, git, used, service, copies } = setup();
    const [a, b, c] = await Promise.all([copies.create(project), copies.create(project), copies.create(project)]); expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    const own = await service.execute({ action: 'worktree-create', directory: project }) as ManagedWorktree;
    // New and not used yet: its seat may still be starting.
    await copies.sweep(); expect(service.list()).toHaveLength(4);
    for (const copy of [a, b, c]) await copies.refresh(copy.folder);
    put(a.folder, 'left.txt', 'left\n'); fs.mkdirSync(path.join(b.folder, 'build')); put(b.folder, 'build/out.js', 'out\n'); used.add(c.directory);
    await copies.sweep();
    // a is gone with its work kept; b has files only Git ignores, c is in use, and the person's own worktree is never touched.
    expect(service.list().map((item) => item.id).sort()).toEqual([b.id, c.id, own.id].sort()); expect(fs.existsSync(a.directory)).toBe(false); expect(fs.existsSync(path.join(b.folder, 'build/out.js'))).toBe(true);
    const parts = git(project, 'for-each-ref', '--format=%(objectname)', `refs/trace/table/${a.id}`); expect(git(project, 'show', `${parts}:left.txt`)).toBe('left');
  });

  it('says when its work is done, for a quit that waits for a closed table’s copies, whether that work succeeds or not', async () => {
    const { root, project, service, copies } = setup(); await copies.settled();
    const copy = await copies.create(project); await copies.refresh(copy.folder);
    const sweep = copies.sweep(); await vi.waitFor(() => expect(service.active).toBe(true), { interval: 1, timeout: 30_000 }); expect(copies.running).toBe(true);
    await copies.settled(); expect(copies.running).toBe(false); expect(service.active).toBe(false); expect(service.list()).toEqual([]); await sweep;
    const refused = expect(copies.create(root)).rejects.toMatchObject({ code: 'TABLE_COPY_GIT' }); await copies.settled(); expect(copies.running).toBe(false); await refused;
  });

  it('begins no other removal once Trace is quitting, and leaves that copy whole', async () => {
    const { project, service, used } = setup(); let quitting = false; const copies = new TableCopies(service, (directory) => used.has(directory), () => quitting, 1);
    const [a, b] = await Promise.all([copies.create(project), copies.create(project)]); await copies.refresh(a.folder); await copies.refresh(b.folder);
    const sweep = copies.sweep(); await vi.waitFor(() => expect(service.active).toBe(true), { interval: 1, timeout: 30_000 }); quitting = true; await copies.settled(); await sweep;
    expect(service.list().map((item) => item.id)).toEqual([b.id]); expect(fs.existsSync(path.join(b.folder, 'a.txt'))).toBe(true);
    quitting = false; await copies.sweep(); expect(service.list()).toEqual([]);
  });

  it('never takes a person’s own worktree for a copy', async () => {
    const { project, service, copies } = setup(); const own = await service.execute({ action: 'worktree-create', directory: project }) as ManagedWorktree;
    expect(copies.projectOf(own.directory)).toBeNull(); await expect(copies.refresh(own.directory)).rejects.toMatchObject({ code: 'TABLE_COPY_GONE' }); await expect(copies.collect(own.directory)).rejects.toMatchObject({ code: 'TABLE_COPY_GONE' });
  });
});
