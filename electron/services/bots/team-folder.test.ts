import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderOrigins, folderOrigin, mainOf, mayFollow } from './team-folder';

/** Which project a bot's folder belongs to (docs/bots.md, section 21.1), on repositories Git itself made. */
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, windowsHide: true, stdio: 'pipe' }).toString().trim();
/** Writes a folder's `.git` file anew: Git hides it on Windows, which refuses to write over a hidden file. */
const writeGit = (folder: string, text: string) => { const file = path.join(folder, '.git'); fs.rmSync(file); fs.writeFileSync(file, text); };
function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-origin-'))); roots.push(root);
  const repo = (name: string) => { const made = path.join(root, name); fs.mkdirSync(made); git(made, 'init', '-q'); git(made, 'commit', '-q', '--allow-empty', '-m', 'Start'); return made; };
  const main = repo('App'); const copy = path.join(root, 'App-copy'); git(main, 'worktree', 'add', '-q', '-b', 'copy', copy);
  return { root, repo, main, copy, store: path.join(main, '.git', 'worktrees', 'App-copy') };
}

describe('a bot’s folder and its project', () => {
  it('is a copy of the main checkout for a worktree Git made and lists, and nothing for the checkout itself, a plain folder or a folder inside a copy', () => {
    const { root, main, copy } = setup(); const inside = path.join(copy, 'src'); const plain = path.join(root, 'plain'); fs.mkdirSync(inside); fs.mkdirSync(plain);
    expect(folderOrigin(copy)).toEqual({ kind: 'copy', main });
    for (const folder of [main, inside, plain, path.join(root, 'gone')]) expect(folderOrigin(folder)).toBeNull();
  });
  it('reads relative paths from the folder of the file each is written in', () => {
    const { main, copy, store } = setup();
    writeGit(copy, 'gitdir: ../App/.git/worktrees/App-copy\n'); fs.writeFileSync(path.join(store, 'gitdir'), '../../../../App-copy/.git\n');
    expect(folderOrigin(copy)).toEqual({ kind: 'copy', main }); expect(git(copy, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('copy');
  });
  it('only claims a project whose own Git files do not list it: a folder that copies another’s .git file, or names one that is not there', () => {
    const { root, main, copy } = setup(); const thief = path.join(root, 'thief'); fs.mkdirSync(thief);
    fs.copyFileSync(path.join(copy, '.git'), path.join(thief, '.git')); expect(folderOrigin(thief)).toEqual({ kind: 'claim', main });
    writeGit(thief, `gitdir: ${path.join(main, '.git', 'worktrees', 'none')}\n`); expect(folderOrigin(thief)).toEqual({ kind: 'claim', main });
    // The true copy moved by hand, with nothing told to Git: the list still names its old place.
    const moved = path.join(root, 'moved'); fs.renameSync(copy, moved); expect(folderOrigin(moved)).toEqual({ kind: 'claim', main });
  });
  it('still claims its project while the main checkout is away or one of Git’s files cannot be read', () => {
    const { root, main, copy, store } = setup(); const listed = fs.readFileSync(path.join(store, 'gitdir'));
    fs.renameSync(main, path.join(root, 'away')); expect(folderOrigin(copy)).toEqual({ kind: 'claim', main });
    fs.renameSync(path.join(root, 'away'), main); expect(folderOrigin(copy)).toEqual({ kind: 'copy', main });
    for (const name of ['gitdir', 'commondir']) { const file = path.join(store, name); const kept = fs.readFileSync(file); fs.rmSync(file); expect(folderOrigin(copy), name).toEqual({ kind: 'claim', main }); fs.writeFileSync(file, kept); }
    fs.writeFileSync(path.join(store, 'gitdir'), ''); expect(folderOrigin(copy)).toEqual({ kind: 'claim', main }); fs.writeFileSync(path.join(store, 'gitdir'), listed);
    // The copy's own file gone, or not Git's: it names nothing.
    writeGit(copy, 'something else'); expect(folderOrigin(copy)).toBeNull(); fs.rmSync(path.join(copy, '.git')); expect(folderOrigin(copy)).toBeNull();
  });
  it('is nothing for a submodule, or a worktree of a bare repository, which has no main checkout', () => {
    const { root, main, repo } = setup(); const lib = repo('lib'); git(main, 'submodule', 'add', '-q', lib, 'lib');
    expect(fs.statSync(path.join(main, 'lib', '.git')).isFile()).toBe(true); expect(folderOrigin(path.join(main, 'lib'))).toBeNull();
    const bare = path.join(root, 'bare.git'); git(root, 'clone', '-q', '--bare', main, bare); const tree = path.join(root, 'bare-tree'); git(bare, 'worktree', 'add', '-q', '-b', 'other', tree);
    expect(folderOrigin(tree)).toBeNull();
  });
  it('reads Windows paths: drives, either slash, a drive’s root, and shares', () => {
    expect(mainOf('C:\\Work\\App\\.git\\worktrees\\App-copy')).toBe('C:\\Work\\App'); expect(mainOf('C:/Work/App/.git/worktrees/App-copy/')).toBe('C:/Work/App');
    expect(mainOf('D:\\.git\\worktrees\\x')).toBe('D:\\'); expect(mainOf('/.git/worktrees/x')).toBe('/'); expect(mainOf('\\\\nas\\code\\App\\.git\\worktrees\\x')).toBe('\\\\nas\\code\\App');
    for (const other of ['C:\\Work\\App\\.git\\modules\\lib', 'C:\\Work\\App.git\\worktrees\\x', 'C:\\Work\\App\\.git', 'C:\\Work\\App\\.git\\worktrees']) expect(mainOf(other), other).toBeNull();
    // A share is opened only for a folder on that same share.
    expect(mayFollow('C:\\Work\\App-copy', '\\\\nas\\code\\App\\.git')).toBe(false); expect(mayFollow('\\\\NAS\\code\\copy', '//nas/Code/App/.git')).toBe(true); expect(mayFollow('\\\\nas\\code\\copy', '\\\\other\\code\\App')).toBe(false); expect(mayFollow('\\\\nas\\code\\copy', 'C:\\Work\\App')).toBe(true);
  });
  it('keeps an answer five seconds, not longer, and reads again at once when told to, or when the clock goes back', () => {
    vi.useFakeTimers({ now: 100_000 }); const read = vi.fn(() => null); const origins = new FolderOrigins(read);
    origins.of('/a'); vi.setSystemTime(104_999); origins.of('/a'); expect(read).toHaveBeenCalledTimes(1);
    vi.setSystemTime(105_000); origins.of('/a'); expect(read).toHaveBeenCalledTimes(2);
    vi.setSystemTime(50_000); origins.of('/a'); expect(read).toHaveBeenCalledTimes(3); origins.forget(); origins.of('/a'); expect(read).toHaveBeenCalledTimes(4);
  });
  it('asks a folder that was slow to answer (a network drive that is away) again only much later, whoever asks', () => {
    vi.useFakeTimers({ now: 0 }); let took = 2000; const read = vi.fn(() => { vi.setSystemTime(Date.now() + took); return null; }); const origins = new FolderOrigins(read);
    origins.of('/slow'); origins.forget(); vi.setSystemTime(2000 + 199_999); origins.of('/slow'); expect(read).toHaveBeenCalledTimes(1);
    took = 60_000; vi.setSystemTime(202_000); origins.of('/slow'); expect(read).toHaveBeenCalledTimes(2); vi.setSystemTime(262_000 + 599_999); origins.of('/slow'); expect(read).toHaveBeenCalledTimes(2);
    took = 249; vi.setSystemTime(862_000); origins.of('/slow'); expect(read).toHaveBeenCalledTimes(3); origins.forget(); origins.of('/slow'); expect(read).toHaveBeenCalledTimes(4);
  });
});
