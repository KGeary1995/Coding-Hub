import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ManagedWorktree, ProjectToolsResponse } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { hostEnvironment } from '../cli/discovery';
import { noHookGitOptions, readOnlyGitOptions } from './git-safety';
import { execFileTree, type TreeError } from './process-tree';
const recordSchema = z.object({ id: z.uuid(), repository: z.string(), directory: z.string(), branch: z.string(), createdAt: z.string() }).strict();
const requestSchema = z.discriminatedUnion('action', [z.object({ action: z.literal('worktree-list') }).strict(), z.object({ action: z.literal('worktree-create'), directory: z.string().min(1).max(4096).refine((v) => path.isAbsolute(v) && !v.includes('\0')) }).strict(), z.object({ action: z.literal('worktree-remove'), id: z.uuid() }).strict()]);
/**
 * Reads use readOnlyGitOptions; `worktree add` checks files out, which needs the repository's filters (`checkout`).
 * A checkout of a large repository can take minutes; a time limit ends Git and everything it started (execFileTree).
 * The environment is the other Git calls' (hostEnvironment): a Git installed since Trace started is found here too.
 */
async function git(directory: string, args: string[], checkout = false): Promise<string> {
  const safe = checkout ? noHookGitOptions() : await readOnlyGitOptions(directory);
  try { return (await execFileTree('git', [...safe, ...args], { cwd: directory, env: { ...hostEnvironment(), GIT_TERMINAL_PROMPT: '0' }, timeout: checkout ? 300_000 : 30_000, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.toString('utf8').trim(); }
  catch (error) {
    if ((error as TreeError).code === 'ENOENT') throw new HubError('GIT_NOT_FOUND', 'Git was not found on PATH. Install Git and restart Trace.');
    throw new HubError('WORKTREE_GIT_FAILED', 'Git could not complete the worktree operation. Check that the repository has a commit, is unlocked, and has no unsaved changes before removal.');
  }
}
/**
 * Deletes Trace's worktree branches (`coding-hub/<id>`) in a repository that no worktree uses any more, but only those
 * already merged (`git branch -d`): a branch with commits that exist nowhere else is kept, so no work is lost.
 */
export async function pruneBranches(repository: string, keep: string[] = []) {
  let branches: string[]; let used: string;
  try { branches = (await git(repository, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/coding-hub/'])).split(/\r?\n/).filter(Boolean); used = await git(repository, ['worktree', 'list', '--porcelain']); } catch { return; }
  for (const branch of branches) {
    if (keep.includes(branch) || used.includes(`branch refs/heads/${branch}`)) continue;
    try { await git(repository, ['branch', '-d', branch], true); } catch { /* Not merged: kept. */ }
  }
}
/** The files a project's setup copied into a worktree, kept in the worktree's own Git folder so they go with it. */
const COPIED = 'trace-setup-copies.json';
/** A worktree's own Git folder (its `.git` file names it), or null. */
export function worktreeGitFolder(worktree: string) {
  try { const named = /^gitdir: (.+)$/m.exec(fs.readFileSync(path.join(worktree, '.git'), 'utf8'))?.[1]?.trim(); return named ? path.resolve(worktree, named) : null; } catch { return null; }
}
/**
 * How much of what the setup copied is hashed, at setup and again at removal: a .env or a config file is tiny, while a
 * copied dataset or virtual environment would take minutes each time. A copied item over this is not recorded, so it
 * keeps the worktree for the person to look at, as any file the setup did not copy does: nothing is lost by it.
 */
export const HASH_LIMIT = { bytes: 256 * 1024 * 1024, files: 10_000 };
/** What is left of HASH_LIMIT for one recording or one check; `halted` stops it between files (Stop, the setup's time limit). */
interface HashBudget { bytes: number; files: number; halted?(): boolean }
/**
 * Each file under `relative` (itself, or a folder's files; links left out), by its path with forward slashes, with its
 * SHA-256. Read as a stream a file at a time, so the window, terminals and phone server keep going; throws once `budget` runs out.
 */
export async function fileHashes(root: string, relative: string, into: Record<string, string> = {}, budget: HashBudget = { ...HASH_LIMIT }): Promise<Record<string, string>> {
  if (budget.halted?.()) throw new Error('Stopped.');
  const at = path.resolve(root, relative); const stat = await fs.promises.lstat(at); const key = relative.replace(/\\/g, '/').replace(/\/$/, '');
  if (stat.isSymbolicLink()) return into;
  if (stat.isDirectory()) { for (const name of await fs.promises.readdir(at)) await fileHashes(root, `${key}/${name}`, into, budget); return into; }
  budget.bytes -= stat.size; budget.files--; if (budget.bytes < 0 || budget.files < 0) throw new Error('Too much to hash.');
  const hash = createHash('sha256'); for await (const chunk of fs.createReadStream(at)) hash.update(chunk as Buffer);
  into[key] = hash.digest('hex'); return into;
}
/** trace-setup-copies.json: the main folder they were copied from, and each copied file's hash. Anything else keeps the worktree. */
const copiedSchema = z.object({ main: z.string().min(1), files: z.record(z.string(), z.string()) }).strict();
/** Records what the setup copied from `main` (WorktreeSetup), so removal can tell those files from the person's or an agent's. An item too large to hash (HASH_LIMIT) is left out. */
export async function recordCopied(worktree: string, main: string, relatives: string[], halted?: () => boolean) {
  const folder = worktreeGitFolder(worktree); if (!folder || !relatives.length) return;
  const hashes: Record<string, string> = {}; const budget: HashBudget = { ...HASH_LIMIT, halted };
  for (const relative of relatives) { const one: Record<string, string> = {}; try { await fileHashes(worktree, relative, one, budget); Object.assign(hashes, one); } catch { /* Gone already, or too large: not recorded, so it keeps the worktree. */ } }
  await fs.promises.writeFile(path.join(folder, COPIED), JSON.stringify({ main, files: hashes } satisfies z.infer<typeof copiedSchema>));
}
/**
 * Whether a `git status --porcelain --ignored` line is only files the setup copied and nobody changed since, and the
 * main folder still has each of them as it was copied: removing them loses nothing. A changed, added or quoted path is
 * not, nor one the main folder no longer has or has changed since (the worktree's copy may be the only one left).
 */
export async function copiedUnchanged(worktree: string, line: string) {
  const match = /^(?:!!|\?\?) ([^"].*?)\/?$/.exec(line); const folder = worktreeGitFolder(worktree); if (!match || !folder) return false;
  let copied: z.infer<typeof copiedSchema>; try { copied = copiedSchema.parse(JSON.parse(fs.readFileSync(path.join(folder, COPIED), 'utf8'))); } catch { return false; }
  let now: Record<string, string>; try { now = await fileHashes(worktree, match[1]); } catch { return false; }
  const files = Object.entries(now); if (!files.length || !files.every(([file, hash]) => copied.files[file] === hash)) return false;
  const budget: HashBudget = { ...HASH_LIMIT };
  for (const [file, hash] of files) { try { if ((await fileHashes(copied.main, file, {}, budget))[file] !== hash) return false; } catch { return false; } }
  return true;
}
/**
 * An ignored dependency folder in `git status --porcelain --ignored` output (`!! node_modules/`, also one in a workspace
 * package), as a path inside the worktree; null for any other line. A quoted path (unusual characters) is not one.
 */
export function dependencyFolder(worktree: string, line: string): string | null {
  const match = /^!! ([^"].*)\/$/.exec(line); if (!match || path.posix.basename(match[1]) !== 'node_modules') return null;
  const folder = path.resolve(worktree, match[1]); const inside = path.relative(worktree, folder);
  return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? folder : null;
}
/** A folder as one key: Windows paths are compared without case, as Windows does. */
const pathKey = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
/** Whether `folder` is `parent` or in it. */
export const isInside = (parent: string, folder: string) => { const inside = path.relative(pathKey(parent), pathKey(folder)); return !inside.startsWith('..') && !path.isAbsolute(inside); };
/**
 * Whether `git worktree remove` will take this worktree: it refuses a locked one and one with submodules checked out.
 * Asked before Trace deletes anything in it, so a refusal leaves the worktree whole.
 */
async function removable(repository: string, directory: string) {
  const block = (await git(repository, ['worktree', 'list', '--porcelain'])).split(/\r?\n\r?\n/).find((part) => { const line = part.split(/\r?\n/).find((item) => item.startsWith('worktree ')); return line !== undefined && pathKey(line.slice(9)) === pathKey(directory); });
  if (block && /^locked\b/m.test(block)) throw new HubError('WORKTREE_LOCKED', 'This worktree is locked (git worktree lock), so Git will not remove it. Unlock it with git worktree unlock, then try again.');
  const gitDirectory = path.resolve(directory, await git(directory, ['rev-parse', '--git-dir']));
  const paths = !fs.existsSync(path.join(directory, '.gitmodules')) ? [] : (await git(directory, ['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']).catch(() => '')).split(/\r?\n/).flatMap((line) => line.includes(' ') ? [line.slice(line.indexOf(' ') + 1)] : []);
  if (fs.existsSync(path.join(gitDirectory, 'modules')) || paths.some((item) => fs.existsSync(path.join(directory, item, '.git')))) throw new HubError('WORKTREE_SUBMODULES', 'This worktree has submodules checked out, so Git will not remove it by itself. Check that nothing in it is needed, then remove it with git worktree remove --force.');
}
export class WorktreeService {
  private busy = false; private removal: ManagedWorktree | null = null;
  get active() { return this.busy; }
  /** This worktree is being removed: Setup must not install into it (worktree-setup.ts). */
  removing(id: string) { return this.removal?.id === id; }
  /** A folder in the worktree being removed: no channel may start there (main.ts). */
  removingFolder(folder: string) { return this.removal !== null && isInside(this.removal.directory, folder); }
  private file: string;
  private root: string;
  /** `settingUp`: a worktree whose dependencies are being installed (worktree-setup.ts) is not removed under the install. */
  constructor(storage: string, private inUse: (directory: string) => boolean, private settingUp: (id: string) => boolean = () => false) { this.file = path.join(storage, 'worktrees.json'); this.root = path.join(storage, 'worktrees'); }
  list(): ManagedWorktree[] {
    if (!fs.existsSync(this.file)) return [];
    try { return z.array(recordSchema).max(100).parse(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
    catch { throw new HubError('WORKTREE_STORAGE', 'Worktree records are unreadable. The existing file was preserved.'); }
  }
  /** The branches of the other worktrees Trace manages, which pruning leaves alone. */
  private branches(records: ManagedWorktree[], removed: ManagedWorktree) { return records.filter((item) => item.id !== removed.id).map((item) => item.branch); }
  private save(records: ManagedWorktree[]) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const temporary = this.file + '.tmp'; fs.writeFileSync(temporary, JSON.stringify(records, null, 2), { mode: 0o600 }); fs.renameSync(temporary, this.file); }
  /**
   * A finished task's worktree, removed by itself once its pull request is merged or closed (pr-watch.ts): only when
   * every commit in it is on GitHub too (HEAD is the pull request's last commit, or no commit is missing from the remote
   * branches), as well as removal's own checks below. null: the folder is not a worktree Trace manages.
   */
  async removeFinished(directory: string, pushed: string): Promise<ManagedWorktree | null> {
    const record = this.list().find((item) => pathKey(item.directory) === pathKey(directory)); if (!record) return null;
    await this.execute({ action: 'worktree-remove', id: record.id }, pushed); return record;
  }
  /** `pushed` (removeFinished only, never from the window): the commit GitHub holds; a worktree with other commits is kept. */
  async execute(input: unknown, pushed?: string, isolated = false): Promise<ProjectToolsResponse> {
    const parsed = requestSchema.safeParse(input); if (!parsed.success) throw new HubError('INVALID_WORKTREE_REQUEST', 'Invalid worktree request.');
    const request = parsed.data; if (request.action === 'worktree-list') return this.list();
    if (this.busy) throw new HubError('WORKTREE_BUSY', 'A worktree operation is already in progress.');
    this.busy = true;
    try {
      const records = this.list();
      if (request.action === 'worktree-create') {
        if (records.length >= 100) throw new HubError('WORKTREE_LIMIT', 'Remove unused worktrees before creating more.');
        const selected = fs.realpathSync(request.directory);
        // Said as what is wrong, not as the general failure: from a phone there is no terminal to look in.
        const because = (message: string) => (error: unknown): never => { throw (error as HubError).code === 'WORKTREE_GIT_FAILED' ? new HubError('WORKTREE_GIT_FAILED', message) : error; };
        const repository = await git(selected, ['rev-parse', '--show-toplevel']).catch(because('Git found no repository it can read in this folder, so it cannot have a copy of its own.'));
        await git(repository, ['rev-parse', '--verify', 'HEAD']).catch(because('This repository has no commit yet, so there is nothing to copy. Commit once, then try again.'));
        fs.mkdirSync(this.root, { recursive: true });
        const id = randomUUID(); const directory = path.join(fs.realpathSync(this.root), id); const branch = `coding-hub/${id}`;
        const record = { id, repository, directory, branch, createdAt: new Date().toISOString() };
        // Recorded first: a checkout that fails or times out can still leave a worktree and branch behind, which Trace
        // must then remove or at least list.
        try { this.save([...records, record]); } catch { throw new HubError('WORKTREE_STORAGE', 'Worktree records could not be saved, so no worktree was created. Check that Trace’s data folder is writable.'); }
        try { await git(repository, [...(isolated ? await readOnlyGitOptions(repository) : []), 'worktree', 'add', '-b', branch, directory, 'HEAD'], true); }
        catch (error) {
          // The new branch is at HEAD and nothing was done in the new folder yet, so forcing both away loses no work.
          let left = false;
          if (fs.existsSync(directory)) { try { await git(repository, ['worktree', 'remove', '--force', directory], true); } catch { left = true; } }
          try { await git(repository, ['worktree', 'prune']); if (await git(repository, ['for-each-ref', '--format=%(refname:short)', `refs/heads/${branch}`])) await git(repository, ['branch', '-D', branch], true); } catch { left = true; }
          if (!left) this.save(records);
          throw left ? new HubError('WORKTREE_GIT_FAILED', `Git could not finish creating the worktree, and part of it is left at ${directory}. Remove it with git worktree remove --force in that repository, then remove it from the list here.`) : error;
        }
        return record;
      }
      const record = records.find((item) => item.id === request.id);
      // Records restored from a backup keep their original storage folder (worktrees are not copied).
      let root = this.root; try { root = fs.realpathSync(root); } catch { /* No worktrees created in this storage yet. */ }
      const managedLocation = record && (path.dirname(record.directory) === root || (path.basename(record.directory) === record.id && path.basename(path.dirname(record.directory)) === 'worktrees'));
      if (!record || !managedLocation) throw new HubError('UNKNOWN_WORKTREE', 'This worktree is not managed by Trace.');
      this.removal = record;
      if (this.inUse(record.directory)) throw new HubError('WORKTREE_IN_USE', 'Unbind all channels from this worktree before removing it.');
      if (this.settingUp(record.id)) throw new HubError('WORKTREE_SETTING_UP', 'Its dependencies are being installed. Wait for that to finish, or stop it, before removing the worktree.');
      // Removed outside the app (terminal, agent, restore elsewhere): let Git forget it and drop the record.
      if (!fs.existsSync(record.directory)) {
        if (fs.existsSync(record.repository)) { try { await git(record.repository, ['worktree', 'prune']); } catch { /* The record is still stale. */ } }
        this.save(records.filter((item) => item.id !== record.id));
        if (fs.existsSync(record.repository)) await pruneBranches(record.repository, this.branches(records, record));
        return null;
      }
      const directory = fs.realpathSync(record.directory);
      if (directory !== record.directory) throw new HubError('WORKTREE_PATH', 'Worktree path changed. Inspect it before removal.');
      // `git worktree remove` deletes ignored files (.env, local databases, build output), so they count as changes.
      // `normal` collapses ignored folders (`!! node_modules/`) so large ones stay within the output limit; it is
      // explicit because `status.showUntrackedFiles=no` would otherwise hide untracked files that removal deletes.
      // Submodules are not looked into (their own filters would run); `git worktree remove` refuses one that has them.
      // Installed dependencies (`node_modules`, which Setup for new worktrees puts there) can always be installed again,
      // so they alone do not keep a worktree; anything else ignored or changed does.
      const status = await git(directory, ['status', '--porcelain', '--ignored', '--untracked-files=normal', '--ignore-submodules=dirty']);
      const lines = status.split('\n').filter(Boolean);
      // Files the project's setup copied in (a .env) are still in the main folder: unchanged, they do not keep it either,
      // and are deleted with the installed packages (Git refuses a worktree with untracked files).
      const dependencies: (string | null)[] = [];
      for (const line of lines) { const folder = dependencyFolder(directory, line) ?? (await copiedUnchanged(directory, line) ? path.resolve(directory, line.slice(3).replace(/\/$/, '')) : null); dependencies.push(folder); if (!folder) break; }
      if (dependencies.some((folder) => folder === null)) throw new HubError('WORKTREE_DIRTY', 'This worktree has changes or ignored files (for example .env or build output). Review and preserve them before removal.');
      // Commits made on a detached HEAD belong to no branch, and would be lost with the worktree.
      // `symbolic-ref` fails only on a detached HEAD; a branch with no commit yet (`checkout --orphan`) is not one.
      if (await git(directory, ['symbolic-ref', '-q', 'HEAD']).then(() => false, () => true)) {
        const head = await git(directory, ['rev-parse', 'HEAD']);
        if (!await git(record.repository, ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${head}`, 'refs/heads', 'refs/remotes', 'refs/tags'])) throw new HubError('WORKTREE_DIRTY', 'This worktree has commits on a detached HEAD that no branch holds. Create a branch for them before removal.');
      }
      if (pushed !== undefined && await git(directory, ['rev-parse', 'HEAD']).catch(() => '') !== pushed && await git(directory, ['rev-list', '--count', 'HEAD', '--not', '--remotes']).then(Number, () => 1) !== 0) throw new HubError('WORKTREE_UNPUSHED', 'This worktree has commits that are not on GitHub yet.');
      await removable(record.repository, directory);
      // Asked again just before anything is deleted: a channel or Setup may have started there during the Git calls above.
      if (this.inUse(record.directory)) throw new HubError('WORKTREE_IN_USE', 'Unbind all channels from this worktree before removing it.');
      if (this.settingUp(record.id)) throw new HubError('WORKTREE_SETTING_UP', 'Its dependencies are being installed. Wait for that to finish, or stop it, before removing the worktree.');
      // Removed by Trace first: `rm` takes a link inside them (a workspace package, `npm link`) away without following it,
      // so nothing outside the worktree is touched. A file held open (Windows: an editor, a dev server) stops it, said plainly.
      for (const folder of dependencies) {
        try { fs.rmSync(folder!, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
        catch (error) { throw new HubError('WORKTREE_FILES_BUSY', `Trace could not delete ${path.relative(directory, folder!).replace(/\\/g, '/')} in this worktree${(error as NodeJS.ErrnoException).code ? ` (${(error as NodeJS.ErrnoException).code})` : ''}: a program may be using files there, such as an editor, a dev server or a test run. Close it, then try again. Part of that folder may be gone already; install again if you keep working there.`); }
      }
      try { await git(record.repository, ['worktree', 'remove', record.directory]); }
      catch { throw new HubError('WORKTREE_GIT_FAILED', 'Git could not remove the worktree. Close programs that use files in it, then try again. Its installed packages (node_modules) were removed first; install again if you keep working there.'); }
      this.save(records.filter((item) => item.id !== record.id));
      await pruneBranches(record.repository, this.branches(records, record));
      return null;
    } finally { this.busy = false; this.removal = null; }
  }
}
