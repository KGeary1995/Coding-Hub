import fs from 'node:fs';
import type { ManagedWorktree, WorktreeSetupResult } from '../../../shared/project-tools';
import { setupNote } from '../../../shared/project-tools';
import type { RemoteCopy } from '../../../shared/remote';
import { HubError } from '../cli/engine-adapter';

interface Deps {
  /** Throws while no copy may be made here (an update, a restart or a backup under way). */
  hold(): void;
  /** Makes the worktree, as the window's own start screen does. */
  create(directory: string): Promise<ManagedWorktree>;
  /** The shared rules, applied to the new copy. */
  rules(directory: string): void;
  /** Its dependencies and the project's own setup (WorktreeSetup). */
  setup(id: string): Promise<WorktreeSetupResult>;
}
type Job = { directory: string; done: Promise<RemoteCopy>; state: 'working' | 'made' | 'failed'; copy?: RemoteCopy };

/**
 * Copies of a project (worktrees) made for a phone or a linked computer before it starts a channel there (POST
 * /api/worktree). A checkout and an install can take many minutes, longer than a phone keeps a request open, so the
 * device names its request and asks again with the same id: it hears `null` while this works, then the copy. The same id
 * always answers the same copy while that folder is there, so an answer lost on the way, or a start that failed, never
 * makes a second one. One at a time for each device.
 */
export class RemoteCopies {
  private jobs = new Map<string, Job>();
  constructor(private deps: Deps, private wait = 20_000) {}
  /** A copy is being made: updates and backups wait (main.ts longJobs). */
  get running() { return [...this.jobs.values()].some((job) => job.state === 'working'); }
  /** The copy, or null while it is still being made. A failure is said once; the same id then tries again. */
  async ask(device: string, id: string, directory: string): Promise<RemoteCopy | null> {
    const key = `${device}:${id}`; let job = this.jobs.get(key);
    // Removed on the computer since: made again.
    if (job?.copy && !fs.existsSync(job.copy.directory)) { this.jobs.delete(key); job = undefined; }
    if (job && job.directory !== directory) throw new HubError('COPY_OTHER', 'That copy was asked for another project. Try again.');
    if (!job) { this.deps.hold(); job = this.begin(device, key, directory); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([job.done, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), this.wait); })]); }
    catch (error) { if (this.jobs.get(key) === job) this.jobs.delete(key); throw error; }
    finally { clearTimeout(timer); }
  }
  private begin(device: string, key: string, directory: string): Job {
    for (const [other, job] of this.jobs) {
      if (!other.startsWith(`${device}:`)) continue;
      if (job.state === 'working') throw new HubError('COPY_BUSY', 'A copy is already being made for this device. Wait until it is done.');
      // Nobody came back for its answer, or its folder is gone.
      if (job.state === 'failed' || !fs.existsSync(job.copy!.directory)) this.jobs.delete(other);
    }
    const job: Job = { directory, state: 'working', done: this.make(directory) }; this.jobs.set(key, job);
    job.done.then((copy) => { job.state = 'made'; job.copy = copy; }, () => { job.state = 'failed'; });
    return job;
  }
  private async make(directory: string): Promise<RemoteCopy> {
    const tree = await this.deps.create(directory);
    // Rules that cannot be applied do not lose the copy: the channel's start checks them again, and says what to do.
    try { this.deps.rules(tree.directory); } catch { /* Said by the start (launch-rules.ts). */ }
    // As the window's installWorktree: a setup that could not run is a failed one, and the agent is told.
    const setup = await this.deps.setup(tree.id).catch((error): WorktreeSetupResult => ({ state: 'failed', command: null, summary: error instanceof HubError ? error.message : 'Trace could not run the setup.' }));
    const note = setupNote(setup).slice(0, 2000); return { directory: tree.directory, ...(note ? { note } : {}) };
  }
}
