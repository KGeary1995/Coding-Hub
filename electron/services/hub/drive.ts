import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { DriveStatus, HubPreferences, MemoryConflict, MemoryNote, MemoryPlace } from '../../../shared/hub';
import { ARCHIVE, MemoryService, noteSchema } from './memory';
import { HubError } from '../cli/engine-adapter';

/**
 * Why a Drive folder cannot be used, or null when it can. A Windows path such as `G:\My Drive` is not a full path on a
 * Mac, and sync used to stop there without saying so.
 */
export function driveFolderProblem(directory: string, isAbsolute: (value: string) => boolean = path.isAbsolute): string | null {
  if (!directory.trim()) return 'No Google Drive folder is selected. Choose the folder Google Drive for desktop keeps on this computer.';
  if (!isAbsolute(directory)) return `${directory} is not a full folder path on this computer. Choose the folder Google Drive for desktop keeps here.`;
  try { if (fs.statSync(directory).isDirectory()) return null; } catch { /* Below. */ }
  return `${directory} was not found. Start Google Drive for desktop, or choose the folder it keeps on this computer.`;
}

/** Pairs compared before, kept beside the local notes: by Drive project folder, then note id, "size here:size on Drive". */
export const COMPARED_FILE = '.drive-compared.json';
const comparedSchema = z.record(z.string(), z.record(z.string(), z.string().regex(/^\d+:\d+$/)));
const CONFLICT = 'A Drive note has conflicting contents. No notes were overwritten. Review that file before syncing.';
/** Marks a project's folder, here and on Drive, whose notes stay out of Drive; `machine`: the computer it was turned on at. */
export const KEPT_FILE = '.kept-here.json';
const keptSchema = z.object({ version: z.literal(1), machine: z.string().max(100), since: z.iso.datetime() }).loose();
/** The computer that keeps this folder's notes out of Drive, or null. A marker that cannot be read counts: the notes must not go out by mistake. */
async function keptBy(folder: string): Promise<string | null> {
  let text: string; try { text = await fs.promises.readFile(path.join(folder, KEPT_FILE), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try { return keptSchema.parse(JSON.parse(text)).machine; } catch { return 'another computer'; }
}
async function markKept(folder: string, machine: string) {
  await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 }); const temporary = path.join(folder, `.${randomUUID()}.tmp`);
  try { await fs.promises.writeFile(temporary, JSON.stringify({ version: 1, machine, since: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 }); await fs.promises.rename(temporary, path.join(folder, KEPT_FILE)); }
  finally { await fs.promises.unlink(temporary).catch(() => { /* Renamed. */ }); }
}
/** A note's file, listed or archived, and what it holds (null: not there, or not readable as JSON). */
async function noteFile(folder: string, id: string): Promise<{ file: string; holds: string | null } | null> {
  for (const file of [path.join(folder, id + '.json'), path.join(folder, ARCHIVE, id + '.json')]) {
    let text: string; try { text = await fs.promises.readFile(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    try { return { file, holds: JSON.stringify(JSON.parse(text)) }; } catch { return { file, holds: null }; }
  }
  return null;
}
const hash = (note: MemoryNote) => createHash('sha256').update(JSON.stringify(note)).digest('hex');

/**
 * Google Drive for desktop owns authentication and cloud transport. Only curated notes sync. Everything that touches
 * the Drive folder runs without holding the main process: Drive answers each file in about half a millisecond and
 * downloads files it has not cached, so reading a project's notes there froze the window and terminals for seconds.
 */
export class DriveMirror {
  constructor(private local: MemoryService, private preferences: () => HubPreferences) {}
  status(): DriveStatus { const p = this.preferences(); const problem = driveFolderProblem(p.driveDirectory); return { connected: !problem, problem }; }
  /** The Drive copy of the notes. Offline or misplaced folders throw; local notes stay usable. */
  private async mirror(): Promise<MemoryService> {
    const problem = this.status().problem;
    if (problem) throw new HubError('DRIVE_OFFLINE', `${problem} Local handoffs remain available.`);
    const root = path.join(await fs.promises.realpath(this.preferences().driveDirectory), 'AI-Coding-Hub-Memory');
    await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
    if (await fs.promises.realpath(root) === await fs.promises.realpath(this.local.root)) throw new HubError('DRIVE_PATH', 'Choose a shared folder outside the local memory folder.');
    // Made once per folder: its constructor checks the folder synchronously.
    let mirror = this.mirrors.get(root); if (!mirror) this.mirrors.set(root, mirror = new MemoryService(root));
    return mirror;
  }
  private mirrors = new Map<string, MemoryService>();
  /** Whether Drive has a folder for this project, or null when Drive cannot be read (not mounted yet, say). */
  async hasProject(project: string): Promise<boolean | null> {
    let mirror: MemoryService; try { mirror = await this.mirror(); } catch { return null; }
    try { return (await fs.promises.stat(await mirror.directoryLater(project))).isDirectory(); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null; }
  }
  /** Whether this computer keeps the project's notes out of Drive, and the computer that says so on Drive (null: none, or Drive cannot be read). */
  async place(project: string): Promise<MemoryPlace> {
    const here = await keptBy(await this.local.directoryLater(project)) !== null; let by: string | null = null;
    try { by = await keptBy(await (await this.mirror()).directoryLater(project)); } catch { /* Offline: as this computer has it. */ }
    return { here, by };
  }
  /**
   * Keeps a project's notes out of Drive, or lets them sync again. On: marked here first, so nothing goes out from now on
   * even with Drive offline, then the copies on Drive are taken off (`left`: how many are still there, null while Drive
   * cannot be reached; the next sync goes on with it). Off: the notes sync as before.
   */
  keep(project: string, on: boolean, machine: string): Promise<{ left: number | null }> {
    return this.exclusive(project, async () => {
      const folder = await this.local.directoryLater(project);
      if (on) { await markKept(folder, machine); try { return { left: await this.takeOff(await this.mirror(), project, machine) }; } catch { return { left: null }; } }
      // Drive's first: with Drive offline nothing changes, rather than half of it.
      await fs.promises.rm(path.join(await (await this.mirror()).directoryLater(project), KEPT_FILE), { force: true }); await fs.promises.rm(path.join(folder, KEPT_FILE), { force: true }); return { left: 0 };
    });
  }
  /**
   * Takes a kept project's notes off Drive and returns how many stay. The other computers are told first (the marker), the
   * notes only Drive has are brought here, and a copy goes only when this computer holds the very same note.
   */
  private async takeOff(mirror: MemoryService, project: string, machine: string): Promise<number> {
    const here = await this.local.directoryLater(project); const there = await mirror.directoryLater(project);
    if (await keptBy(there) === null) await markKept(there, machine);
    const [mine, theirs] = await Promise.all([this.local.listing(project), mirror.listing(project)]); const ids = [...theirs.sizes.keys()]; if (!ids.length) return 0;
    const missing = ids.filter((id) => !mine.sizes.has(id) && !theirs.archived.has(id));
    if (missing.length) await this.local.importLater(project, [...(await mirror.notesLater(project, missing)).values()].filter((note): note is MemoryNote => note !== null));
    const old = ids.filter((id) => !mine.sizes.has(id) && theirs.archived.has(id)); if (old.length) await fs.promises.mkdir(path.join(here, ARCHIVE), { recursive: true, mode: 0o700 });
    for (const id of old) await fs.promises.copyFile(path.join(there, ARCHIVE, id + '.json'), path.join(here, ARCHIVE, id + '.json'), fs.constants.COPYFILE_EXCL);
    let left = 0;
    for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      try { const [local, remote] = await Promise.all([noteFile(here, id), noteFile(there, id)]); if (!remote) return; if (local?.holds && local.holds === remote.holds) await fs.promises.unlink(remote.file); else left++; } catch { left++; }
    }));
    return left;
  }
  /** Notes that differ here and on Drive. None for a project kept out of Drive, by this computer or another: resolving one (which asks here again first) would put this computer's version on Drive. */
  async conflicts(project: string): Promise<MemoryConflict[]> {
    if (await keptBy(await this.local.directoryLater(project)) !== null) return [];
    const mirror = await this.mirror(); if (await keptBy(await mirror.directoryLater(project)) !== null) return [];
    const [mine, theirs] = await Promise.all([this.local.listLater(project), mirror.listLater(project)]);
    const local = new Map(mine.map((note) => [note.id, note]));
    return theirs.filter((note) => local.has(note.id) && hash(local.get(note.id)!) !== hash(note)).map((remote) => ({ id: remote.id, local: local.get(remote.id)!, remote, localHash: hash(local.get(remote.id)!), remoteHash: hash(remote) }));
  }
  /**
   * Keeps both versions of a conflicting note. Drive's keeps the note's ID and this computer's copy is replaced by it; this
   * computer's version is saved as a new note (here and on Drive). Every computer compares its copy with Drive's, so the
   * Drive version is the one they can all agree on: replacing Drive's instead moved the conflict to the computer that
   * wrote it, whose own resolution moved it back. Waits for a sync of the project that is running.
   */
  resolve(project: string, id: string, localHash: string, remoteHash: string): Promise<void> {
    return this.exclusive(project, async () => {
      const conflict = (await this.conflicts(project)).find((item) => item.id === id);
      if (!conflict || conflict.localHash !== localHash || conflict.remoteHash !== remoteHash) throw new HubError('MEMORY_CHANGED', 'Conflict changed. Refresh before resolving.');
      const mirror = await this.mirror(); const file = path.join(this.local.directory(project), id + '.json');
      if (fs.lstatSync(file).isSymbolicLink()) throw new HubError('MEMORY_PATH', 'Conflict file cannot be a link.');
      const before = fs.readFileSync(file, 'utf8');
      if (hash(noteSchema.parse(JSON.parse(before)) as MemoryNote) !== localHash) throw new HubError('MEMORY_CHANGED', 'Conflict changed. Refresh before resolving.');
      // Both content versions remain: the original ID with Drive's version, and a new ID with this computer's.
      const preserved: MemoryNote = { ...conflict.local, id: randomUUID(), title: ('Drive conflict: ' + conflict.local.title).slice(0, 200), supersedes: id };
      this.local.import(preserved); const { failure } = await mirror.importLater(project, [preserved]); if (failure) throw failure;
      fs.writeFileSync(file + '.conflict-backup-' + randomUUID(), before, { flag: 'wx', mode: 0o600 });
      const temporary = file + '.tmp-' + randomUUID();
      try {
        fs.writeFileSync(temporary, JSON.stringify(conflict.remote, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        const currentRemote = mirror.note(project, id);
        if (!currentRemote || hash(currentRemote) !== remoteHash || fs.readFileSync(file, 'utf8') !== before) throw new HubError('MEMORY_CHANGED', 'A note changed during resolution. Both versions remain preserved; refresh.');
        fs.renameSync(temporary, file);
      } finally { try { fs.unlinkSync(temporary); } catch { /* Already renamed. */ } }
    });
  }
  /** Each project's work, one job at a time: a sync and a resolution never touch the same folder together. */
  private queues = new Map<string, Promise<void>>();
  private exclusive<T>(project: string, job: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(project) ?? Promise.resolve()).then(job, job);
    const done = next.then(() => {}, () => {}); this.queues.set(project, done);
    void done.then(() => { if (this.queues.get(project) === done) this.queues.delete(project); });
    return next;
  }
  /** A sync waiting for its project's running one: later requests join it, as it reads both folders after they were made. */
  private waiting = new Map<string, Promise<{ uploaded: number; downloaded: number }>>();
  /**
   * Syncs one project's notes with Drive, without holding the process. A request while one runs waits for it and then
   * runs once more (joined by any other request in that time), so a note written meanwhile is not left for the next tick.
   */
  syncLater(project: string): Promise<{ uploaded: number; downloaded: number }> {
    const waiting = this.waiting.get(project); if (waiting) return waiting;
    const run = this.exclusive(project, () => { this.waiting.delete(project); return this.run(project); });
    this.waiting.set(project, run); return run;
  }
  /** Pairs already compared and found the same, read once from COMPARED_FILE and kept up to date in it. */
  private comparing: Promise<Map<string, Map<string, string>>> | null = null;
  private compared() {
    return this.comparing ??= fs.promises.readFile(path.join(this.local.root, COMPARED_FILE), 'utf8')
      .then((text) => new Map(Object.entries(comparedSchema.parse(JSON.parse(text))).map(([folder, pairs]) => [folder, new Map(Object.entries(pairs))])))
      .catch(() => new Map<string, Map<string, string>>()); // Missing or unreadable: compared again once.
  }
  private saving: Promise<void> = Promise.resolve();
  /** Written beside the notes (temporary file, then renamed), one write at a time. Only a cache: a failed write is compared again next start. */
  private saveCompared(all: Map<string, Map<string, string>>) {
    this.saving = this.saving.then(async () => {
      const file = path.join(this.local.root, COMPARED_FILE); const temporary = path.join(this.local.root, `.${randomUUID()}.tmp`);
      const text = JSON.stringify(Object.fromEntries([...all].map(([folder, pairs]) => [folder, Object.fromEntries(pairs)])));
      try { await fs.promises.writeFile(temporary, text, { flag: 'wx', mode: 0o600 }); await fs.promises.rename(temporary, file); }
      catch { /* Compared again after the next start. */ }
      finally { await fs.promises.unlink(temporary).catch(() => { /* Renamed. */ }); }
    });
    return this.saving;
  }
  private async run(project: string) {
    const kept = await keptBy(await this.local.directoryLater(project)); const mirror = await this.mirror();
    // Kept by this computer: what another one (or an older Trace) put on Drive since is taken off again. Kept by another: nothing goes either way.
    if (kept !== null) { await this.takeOff(mirror, project, kept); return { uploaded: 0, downloaded: 0 }; }
    if (await keptBy(await mirror.directoryLater(project)) !== null) return { uploaded: 0, downloaded: 0 };
    const [here, there] = await Promise.all([this.local.listing(project), mirror.listing(project)]);
    // Notes are immutable files named by their id, so a note with the same size on both sides is the same note, and
    // is not read. A note whose sizes differ (another program rewrote its line endings, say) is read once on each
    // side; when the two hold the same note, the pair of sizes is kept in COMPARED_FILE so it is never read again.
    const all = await this.compared(); const folder = path.join(mirror.root, project); const known = all.get(folder) ?? new Map<string, string>();
    const same = new Map<string, string>(); const differ: string[] = [];
    // A note either computer archived (moved aside when the project was full) is neither compared nor copied again.
    for (const [id, size] of here.sizes) {
      const other = there.sizes.get(id); if (other === undefined || other === size || here.archived.has(id) || there.archived.has(id)) continue;
      if (known.get(id) === `${size}:${other}`) same.set(id, `${size}:${other}`); else differ.push(id);
    }
    // One unreadable or conflicting file must not stop every other note from syncing; neither is ever overwritten.
    let conflict: HubError | null = null; let failure: unknown = null;
    if (differ.length) {
      const [locals, remotes] = await Promise.all([this.local.notesLater(project, differ), mirror.notesLater(project, differ)]);
      for (const id of differ) {
        const local = locals.get(id); const remote = remotes.get(id);
        if (local && remote) { if (JSON.stringify(local) === JSON.stringify(remote)) same.set(id, `${here.sizes.get(id)}:${there.sizes.get(id)}`); else conflict ??= new HubError('MEMORY_CONFLICT', CONFLICT); }
        // One copy cannot be read (truncated, half-synced): both files stay, and it is reported after the rest has synced.
        else if (local || remote) failure ??= new HubError('MEMORY_CONFLICT', 'A remote handoff conflicts with a local ID. Both files were preserved; inspect the remote note before importing.');
      }
    }
    if (same.size !== known.size || [...same].some(([id, pair]) => known.get(id) !== pair)) { if (same.size) all.set(folder, same); else all.delete(folder); await this.saveCompared(all); }
    const copy = async (from: MemoryService, to: MemoryService, ids: string[]) => {
      if (!ids.length) return 0;
      try { const notes = [...(await from.notesLater(project, ids)).values()].filter((note): note is MemoryNote => note !== null); const { imported, failure: failed } = await to.importLater(project, notes); failure ??= failed; return imported; }
      catch (error) { failure ??= error; return 0; }
    };
    const downloaded = await copy(mirror, this.local, [...there.sizes.keys()].filter((id) => !here.sizes.has(id) && !there.archived.has(id)));
    const uploaded = await copy(this.local, mirror, [...here.sizes.keys()].filter((id) => !there.sizes.has(id) && !here.archived.has(id)));
    if (conflict ?? failure) throw conflict ?? failure;
    return { uploaded, downloaded };
  }
}
