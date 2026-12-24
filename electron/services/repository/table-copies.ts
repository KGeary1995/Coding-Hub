import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ManagedWorktree, TableCopy } from '../../../shared/project-tools';
import { HubError } from '../cli/engine-adapter';
import { changes, currentTree, guardIgnored, indexFile, openRepo, type Repo, restoreFiles, runGit, snapshotRoot } from './turn-snapshots';
import { isInside, PLAIN_EOL, worktreeGitFolder } from './worktrees';

/** Names a worktree as a Round Table seat's copy, and the project folder it copies; in the worktree's own Git folder, so it goes with it. */
const MARKER = 'trace-table-copy.json';
/** Parts kept in a repository (refs/trace/table/<copy>/<n>), for all its tables; older ones are let go. */
const PARTS_KEPT = 40;
/** A new copy no table has used yet is left alone this long: its seat is still starting. */
const NEW_COPY_MS = 60 * 60_000;
/** After the workspace is saved, before copies no channel uses any more are looked for. */
const SWEEP_MS = 10_000;
const refs = (id: string) => `refs/trace/table/${id}`;

/** The window's request for a seat's copy (projectTools). */
export const tableCopySchema = z.object({ action: z.literal('table-copy'), directory: z.string().min(1).max(4096).refine((value) => path.isAbsolute(value) && !value.includes('\0')) }).strict();

/** What a seat changed in its copy: a commit on no branch, whose parent is the project as the seat was given it. `fresh`: saved just now. */
export interface CopyPart { commit: string; files: string[]; fresh: boolean }
interface Worktrees { list(): ManagedWorktree[]; execute(input: unknown, pushed?: string, isolated?: boolean): Promise<unknown> }

/**
 * The seats' copies of the project at a Round Table where everyone does their part (chat/round-table.ts): each seat but
 * the lead runs in a Git worktree of its own from the start, so its CLI's own sandbox keeps it there and no seat can
 * overwrite another's work. A copy is made the same as the project folder before each message (uncommitted and new files
 * too, through a temporary index; files Git ignores stay out), and what a seat changed is kept as a commit under
 * refs/trace/table, which the lead reads in the project folder: a worktree shares the repository's objects. Whatever a copy
 * holds is kept that way before the copy is written over or removed, so no work is lost.
 */
export class TableCopies {
  private jobs = 0; private queue: Promise<unknown> = Promise.resolve(); private used = new Set<string>(); private stuck = new Set<string>(); private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private worktrees: Worktrees, private inUse: (directory: string) => boolean, private held: () => boolean = () => false, private sweepMs = SWEEP_MS) {}
  /** A copy is being made, read or removed (updates and backups wait for it). */
  get running() { return this.jobs > 0; }
  /** Once the copies being made, read or removed now are done: a quit waits for this (main.ts). Never rejects. */
  async settled(): Promise<void> { await this.queue; }
  /** One at a time: WorktreeService refuses a second operation, and a table asks for several copies. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => { this.jobs++; try { return await work(); } finally { this.jobs--; } });
    this.queue = next.catch(() => {}); return next;
  }
  private marker(record: ManagedWorktree): string | null {
    const folder = worktreeGitFolder(record.directory); if (!folder) return null;
    try { const { project } = JSON.parse(fs.readFileSync(path.join(folder, MARKER), 'utf8')) as { project?: unknown }; return typeof project === 'string' ? project : null; } catch { return null; }
  }
  private find(cwd: string) {
    const record = this.worktrees.list().find((item) => isInside(item.directory, cwd)); const project = record && this.marker(record);
    return record && project ? { record, project } : null;
  }
  /** The project folder this folder is a seat's copy of; null for any other folder, a person's own worktree included. */
  projectOf(cwd: string): string | null { try { return this.find(cwd)?.project ?? null; } catch { return null; } }
  private known(cwd: string) { const found = this.find(cwd); if (!found) throw new HubError('TABLE_COPY_GONE', 'This agent’s copy of the project is gone. Take its seat away and add it again.'); return found; }

  /** A copy of the project folder for one seat, as the project is now. `folder`: where the seat runs (the project may be a folder inside its repository). */
  create(directory: string): Promise<TableCopy> {
    return this.serial(async () => {
      // As a running chat's folder is written (pty-manager), so a seat's copy is matched to its lead's run.
      const project = await fs.promises.realpath(directory).catch(() => directory);
      const root = await snapshotRoot(project);
      if (!root) throw new HubError('TABLE_COPY_GIT', '“Everyone does their part” needs a Git repository with at least one commit, because each agent works in its own copy of it. Choose one agent to do the work instead, or run git init and commit in this folder first.');
      const record = await this.worktrees.execute({ action: 'worktree-create', directory: project }, undefined, true) as ManagedWorktree;
      const folder = path.join(record.directory, path.relative(root, project));
      try {
        const git = worktreeGitFolder(record.directory); if (!git) throw new HubError('TABLE_COPY_GIT', 'Git did not make this agent’s copy of the project. Try again.');
        await fs.promises.writeFile(path.join(git, MARKER), JSON.stringify({ project }));
        await this.bring(record, project, true); await fs.promises.mkdir(folder, { recursive: true });
      } catch (error) {
        // Nothing was done in it yet. One that cannot be removed stays listed under Worktrees.
        await this.remove(record).catch(() => {}); throw said(error);
      }
      return { ...record, folder };
    });
  }
  /** Makes a seat's copy the same as the project folder now. What the seat had changed there and nobody was given is kept first, and returned. */
  refresh(cwd: string): Promise<CopyPart | null> {
    return this.serial(async () => {
      const { record, project } = this.known(cwd); this.used.add(record.id);
      try { const kept = await this.keep(record); await this.bring(record, project); return kept?.fresh ? kept : null; } catch (error) { throw said(error); }
    });
  }
  /** What a seat changed in its copy since it was last made the same as the project; null when nothing. */
  collect(cwd: string): Promise<CopyPart | null> { return this.serial(async () => { try { return await this.keep(this.known(cwd).record); } catch (error) { throw said(error); } }); }

  private async bring(record: ManagedWorktree, project: string, made = false) {
    const root = await snapshotRoot(project); if (!root) throw new HubError('TABLE_COPY_GIT', 'The project folder is no longer a Git repository.');
    const from = await openRepo(root); const wanted = await currentTree(from); const head = (await runGit(from, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    const copy = await openRepo(record.directory);
    // Already so, and written before: left alone, which spares the wait in `write`.
    const same = !made && await currentTree(copy) === wanted && (await runGit(copy, ['rev-parse', 'HEAD'])).trim() === head; if (!same) await this.write(copy, wanted, head);
    // The copy's own tree, not `wanted`: a submodule is not checked out in it, and must not read as the seat's change.
    const base = (await runGit(copy, ['commit-tree', '--no-gpg-sign', '-p', head, '-m', 'Trace Round Table: the project as the agent was given it', await currentTree(copy)])).trim();
    await runGit(copy, ['update-ref', `${refs(record.id)}/base`, base]);
  }
  /**
   * The copy's files as `tree` has them, on `head`: what Git shows as changed there is then what it shows in the project.
   * First as `head` has them, by Git's own checkout, attributes and all: its index then knows each file as it is on disk.
   * Files written past that index (or the index reset with conversions off) read as changed where Git converts line
   * endings: a part held files its seat never touched, and no copy could be removed (Windows). Then what `tree` has otherwise.
   */
  private async write(copy: Repo, tree: string, head: string) {
    const committed = (await runGit(copy, ['rev-parse', '--verify', `${head}^{tree}`])).trim();
    const back = await changes(copy, await currentTree(copy), committed); await guardIgnored(copy, back.remove, back.write); await restoreFiles(copy, committed, { ...back, write: [] });
    await runGit({ ...copy, attr: undefined }, [...PLAIN_EOL, '-c', 'submodule.recurse=false', 'reset', '-q', '--hard', head]);
    // Git takes a file as old as its index for one that may have changed since, and compares its content, here without the
    // conversions it was checked out with (`*.bat text eol=crlf`, Git LFS). From the next second on, the times tell them apart.
    await new Promise((resolve) => setTimeout(resolve, 1020 - Date.now() % 1000)); const now = new Date(); await fs.promises.utimes(await indexFile(copy), now, now);
    if (tree !== committed) { const plan = await changes(copy, committed, tree); await guardIgnored(copy, plan.remove, plan.write); await restoreFiles(copy, tree, plan); }
  }
  private async keep(record: ManagedWorktree): Promise<CopyPart | null> {
    const copy = await openRepo(record.directory);
    const listed = (await runGit(copy, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(tree)%00%(parent)', refs(record.id)])).split('\n').map((line) => line.replace(/\r$/, '').split('\0')).filter((fields) => fields.length === 4)
      .map(([ref, commit, tree, parent]) => ({ name: ref.slice(ref.lastIndexOf('/') + 1), commit, tree, parent }));
    const base = listed.find((item) => item.name === 'base'); if (!base) return null;
    const tree = await currentTree(copy); if (tree === base.tree) return null;
    const files = [...(await changes(copy, base.tree, tree)).names].sort();
    const same = listed.find((item) => item.name !== 'base' && item.tree === tree && item.parent === base.commit); if (same) return { commit: same.commit, files, fresh: false };
    const commit = (await runGit(copy, ['commit-tree', '--no-gpg-sign', '-p', base.commit, '-m', 'Trace Round Table: an agent’s part', tree])).trim();
    const next = Math.max(0, ...listed.map((item) => Number(item.name)).filter(Number.isInteger)) + 1;
    await runGit(copy, ['update-ref', `${refs(record.id)}/${next}`, commit]);
    const parts = (await runGit(copy, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/trace/table'])).split(/\r?\n/).filter((ref) => ref && !ref.endsWith('/base'));
    for (const ref of parts.slice(PARTS_KEPT)) await runGit(copy, ['update-ref', '-d', ref]);
    return { commit, files, fresh: true };
  }

  /** The workspace was saved: copies whose seats are gone from it are removed a little later. */
  saved() { if (this.timer) return; this.timer = setTimeout(() => { this.timer = undefined; void this.sweep(); }, this.sweepMs); this.timer.unref?.(); }
  /**
   * Removes the copies no channel uses any more (the table closed, the seat went, Trace ended first). One with files Git
   * ignores in it (build output, a changed .env) is refused by WorktreeService and stays, listed under Worktrees.
   */
  async sweep() {
    if (this.held()) return;
    let records: ManagedWorktree[]; try { records = this.worktrees.list(); } catch { return; }
    for (const record of records) {
      if (this.stuck.has(record.id) || this.marker(record) === null) continue;
      if (!this.used.has(record.id) && Date.now() - Date.parse(record.createdAt) < NEW_COPY_MS) continue;
      // None is begun once Trace is quitting (`held`), so none is cut off part way: the next Trace removes the rest.
      // One only busy for now (another worktree operation, its dependencies still being installed) is tried again later.
      await this.serial(async () => { if (!this.held() && !this.inUse(record.directory)) await this.remove(record); }).catch((error: unknown) => { if (!(error instanceof HubError && ['WORKTREE_BUSY', 'WORKTREE_IN_USE', 'WORKTREE_SETTING_UP'].includes(error.code))) this.stuck.add(record.id); });
    }
  }
  private async remove(record: ManagedWorktree) {
    await this.keep(record); const copy = await openRepo(record.directory);
    // Its files back as its last commit has them, so what is left is only what Git ignores, for WorktreeService to judge.
    await this.write(copy, (await runGit(copy, ['rev-parse', 'HEAD^{tree}'])).trim(), 'HEAD'); await runGit(copy, ['update-ref', '-d', `${refs(record.id)}/base`]);
    await this.worktrees.execute({ action: 'worktree-remove', id: record.id });
  }
}
/** The snapshot code's messages are about Undo; here they are about the copies. */
function said(error: unknown) {
  if (error instanceof HubError && error.code === 'UNDO_TOO_LARGE') return new HubError('TABLE_COPY_LARGE', 'This project has over 200 MB of new files that .gitignore does not list, too much to copy for each agent. Add large files to .gitignore, then try again.');
  if (error instanceof HubError && error.code === 'UNDO_GIT_FAILED') return new HubError('TABLE_COPY_FAILED', 'Git could not copy the project’s files for this agent. Close programs that may hold them open, then try again.');
  return error;
}
