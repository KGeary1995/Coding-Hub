import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remoteGuard } from './remote-guard';

const home = os.homedir();
const guard = remoteGuard(() => [path.join(home, '.coding-hub'), path.join(home, 'AppData', 'Roaming', 'AI Coding Hub'), path.join(home, '.ssh'), path.join(home, '.config', 'gh')], ['AI Coding Hub']);

describe('remoteGuard', () => {
  it('refuses a protected folder, the folders above it (the home folder, a drive’s root) and what is inside it', () => {
    for (const folder of [home, path.dirname(home), path.parse(home).root, path.join(home, '.ssh'), path.join(home, '.ssh', 'sub'), path.join(home, '.config'), path.join(home, '.coding-hub')]) expect(guard.folderRefusal(folder), folder).toMatch(/sign-ins and keys/);
  });
  it('allows a project folder, even one beside the protected ones', () => {
    for (const folder of [path.join(home, 'projects', 'app'), path.join(home, '.configs'), path.join(home, 'Documents')]) expect(guard.folderRefusal(folder), folder).toBeNull();
  });
  it('sees through a link to a protected folder', () => {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-guard-')));
    try {
      const target = path.join(base, 'keys'); fs.mkdirSync(target); const link = path.join(base, 'link');
      try { fs.symlinkSync(target, link, 'junction'); } catch { return; }
      expect(remoteGuard(() => [target], []).folderRefusal(link)).toMatch(/sign-ins/);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
  it('opens the copies of projects Trace made, and nothing else in its storage folder', () => {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-guard-')));
    try {
      const storage = path.join(base, '.coding-hub'); const root = path.join(storage, 'worktrees'); const at = (name: string) => path.join(root, name);
      for (const name of ['copy', 'unknown', 'bare', path.join('copy', 'src'), path.join('keys', 'inner')]) fs.mkdirSync(at(name), { recursive: true }); for (const name of ['copy', 'unknown', 'keys']) fs.writeFileSync(path.join(at(name), '.git'), `gitdir: ${path.join(base, 'site', '.git', 'worktrees', name)}\n`);
      const made = [at('copy'), at('bare'), at('keys'), path.join(storage, 'memory')]; const own = [storage, path.join(at('keys'), 'inner')]; const allowed = remoteGuard(() => own, [], { root, made: () => made });
      expect(allowed.folderRefusal(at('copy'))).toBeNull(); expect(remoteGuard(() => own, []).folderRefusal(at('copy')), 'without the exception').toMatch(/sign-ins/);
      // The storage folder and the folder of copies, one Trace has no record of, a folder in a copy, one recorded elsewhere, a copy without its .git, and one that holds a protected folder.
      for (const folder of [storage, root, at('unknown'), path.join(at('copy'), 'src'), path.join(storage, 'memory'), at('bare'), at('keys')]) expect(allowed.folderRefusal(folder), folder).toMatch(/sign-ins/);
      const link = path.join(root, 'link'); try { fs.symlinkSync(path.join(storage), link, 'junction'); } catch { return; } made.push(link); expect(allowed.folderRefusal(link), 'a link out of the copies').toMatch(/sign-ins/);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
  it('marks secret files by their name and by the folders they are in, in either slash', () => {
    for (const file of ['.env', 'a/.env.local', 'certs/site.pem', 'id_rsa', '.ssh/config', 'x\\.AWS\\credentials', '.gnupg/pubring.kbx', '.coding-hub/linked-computers.json', 'AI Coding Hub/Preferences', 'up/.claude/.credentials.json', '.codex/auth.json']) expect(guard.secretPath(file), file).toBe(true);
    for (const file of ['src/app.ts', '.env.example', 'docs/auth.json', '.claude/settings.json', 'keys.ts']) expect(guard.secretPath(file), file).toBe(false);
  });
});
