import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { DriveStatus, HubPreferences, MemoryConflict, MemoryLock, MemoryNote, MemoryPlace } from '../../../shared/hub';
import { MemoryService, noteSchema, projectSchema } from './memory';
import type { MemoryKeys } from './memory-keys';
import { KEY_ID, keyIdOf, keyOfCode, sealedFormat, sealedWith } from './sealed-notes';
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

/** Notes read or written on Drive at once. */
const AT_ONCE = 8;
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
/**
 * On the memory folder's root on Drive: the notes there are encrypted, with the key of this id (never the key). It makes
 * every computer that lacks the key stop rather than put plain notes beside them.
 */
export const LOCK_FILE = '.trace-encrypted.json';
const lockSchema = z.object({ version: z.literal(1), key: z.string().regex(KEY_ID), since: z.iso.datetime() }).loose();
/** The key id that file names (null: it cannot be read, which still counts as encrypted), or null without the file. */
async function lockedWith(root: string): Promise<{ key: string | null } | null> {
  let text: string; try { text = await fs.promises.readFile(path.join(root, LOCK_FILE), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try { return { key: lockSchema.parse(JSON.parse(text)).key }; } catch { return { key: null }; }
}
async function nameKey(root: string, key: string) {
  const temporary = path.join(root, `.${randomUUID()}.tmp`);
  try { await fs.promises.writeFile(temporary, JSON.stringify({ version: 1, key, since: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 }); await fs.promises.rename(temporary, path.join(root, LOCK_FILE)); }
  finally { await fs.promises.unlink(temporary).catch(() => { /* Renamed. */ }); }
}
const NEEDS_KEY = 'The notes on Google Drive are encrypted and this computer does not have the key, so none go there or come from there. Get the key in Settings → Memory and rules → Shared memory notes.';
const UNREADABLE_LOCK = `The file that says which key the notes on Google Drive use (${LOCK_FILE}) cannot be read, so none go there or come from there.`;
/** The two forms notes take on Drive, each a MemoryService on the same folder: it sees only its own files. */
interface Forms { plain: MemoryService; sealed: MemoryService }
const hash = (note: MemoryNote) => createHash('sha256').update(JSON.stringify(note)).digest('hex');
/** Deletes a copy on Drive. One that another computer, or a turn cut short that was still ending, deleted first is as it should be. */
const unlinked = (file: string) => fs.promises.unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });

/**
 * Google Drive for desktop owns authentication and cloud transport. Only curated notes sync. Everything that touches
 * the Drive folder runs without holding the main process: Drive answers each file in about half a millisecond and
 * downloads files it has not cached, so reading a project's notes there froze the window and terminals for seconds.
 */
export class DriveMirror {
  /** `keys`: this computer's keys for encrypted notes; without them, notes another computer encrypted stop the sync. */
  constructor(private local: MemoryService, private preferences: () => HubPreferences, private keys: MemoryKeys | null = null) {}
  status(): DriveStatus { const p = this.preferences(); const problem = driveFolderProblem(p.driveDirectory); return { connected: !problem, problem }; }
  /** The Drive copy of the notes, in both forms. Offline or misplaced folders throw; local notes stay usable. */
  private async forms(): Promise<Forms> {
    const problem = this.status().problem;
    if (problem) throw new HubError('DRIVE_OFFLINE', `${problem} Local handoffs remain available.`);
    const root = path.join(await fs.promises.realpath(this.preferences().driveDirectory), 'AI-Coding-Hub-Memory');
    await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
    if (await fs.promises.realpath(root) === await fs.promises.realpath(this.local.root)) throw new HubError('DRIVE_PATH', 'Choose a shared folder outside the local memory folder.');
    // Made once per folder: its constructor checks the folder synchronously.
    let forms = this.mirrors.get(root); if (!forms) this.mirrors.set(root, forms = { plain: new MemoryService(root), sealed: new MemoryService(root, undefined, sealedFormat(() => this.keys?.currentKey() ?? null, (id) => this.keys?.key(id) ?? null)) });
    return forms;
  }
  private mirrors = new Map<string, Forms>();
  /** Whether notes on Drive are encrypted, as this computer and the file on Drive have it, changing nothing. `key`: the one in use or missing. */
  private async lockState(root: string): Promise<{ state: Exclude<MemoryLock['state'], 'offline'>; key: string | null; onDrive: boolean; problem: string | null }> {
    const here = this.keys?.state() ?? { choice: 'new' as const, current: null }; const there = await lockedWith(root); const onDrive = there !== null;
    if (here.choice === 'damaged') return { state: 'needs-key', key: there?.key ?? null, onDrive, problem: 'This computer’s record of its key cannot be read. Enter the recovery code, or get the key from another computer.' };
    if (here.choice === 'off') return { state: onDrive ? 'elsewhere' : 'off', key: there?.key ?? null, onDrive, problem: null };
    if (there && there.key === null) return { state: 'needs-key', key: null, onDrive, problem: UNREADABLE_LOCK };
    if (here.choice === 'new' && !there) return { state: 'off', key: null, onDrive, problem: null };
    const key = there?.key ?? here.current; return { state: key && this.keys?.key(key) ? 'on' : 'needs-key', key, onDrive, problem: null };
  }
  /**
   * The form notes take on Drive now. What this computer chose decides: once on here, a file removed or changed on Drive
   * never brings plain notes back. Without the key in use nothing goes either way (thrown), and a computer that finds
   * encrypted notes is on from then too.
   */
  private async open(): Promise<Forms & { mirror: MemoryService; encrypted: boolean }> {
    const forms = await this.forms(); const root = forms.plain.root; const now = await this.lockState(root);
    if (now.state === 'off') return { ...forms, mirror: forms.plain, encrypted: false };
    if (this.keys?.state().choice === 'new') this.keys.use(now.key);
    if (now.state === 'elsewhere') throw new HubError('MEMORY_LOCKED', 'Another computer encrypts the notes on Google Drive, and it is off here, so none go there or come from there. Turn it on here, or off there.');
    if (now.state !== 'on') throw new HubError('MEMORY_LOCKED', now.problem ?? NEEDS_KEY);
    if (this.keys!.state().current !== now.key) this.keys!.use(now.key);
    if (!now.onDrive) await nameKey(root, now.key!);
    return { ...forms, mirror: forms.sealed, encrypted: true };
  }
  /** Whether Drive has a folder for this project, or null when Drive cannot be read (not mounted yet, say). */
  async hasProject(project: string): Promise<boolean | null> {
    let forms: Forms; try { forms = await this.forms(); } catch { return null; }
    try { return (await fs.promises.stat(await forms.plain.directoryLater(project))).isDirectory(); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null; }
  }
  /** Sync it: the project's folder on Drive, which is the yes that every computer reads. Until it is there, or the notes are kept here, nothing of the project goes to Drive. */
  async choose(project: string) { const { plain } = await this.forms(); await fs.promises.mkdir(await plain.directoryLater(project), { recursive: true, mode: 0o700 }); }
  /** Of `projects`, those with notes here that nobody has said yes or no to. None while Drive cannot be read. */
  async undecided(projects: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const project of projects) try { if (await this.hasProject(project) === false && await keptBy(await this.local.directoryLater(project)) === null && (await this.local.listing(project)).sizes.size) out.push(project); } catch { /* Asked another time. */ }
    return out;
  }
  /** Whether this computer keeps the project's notes out of Drive, and the computer that says so on Drive (null: none, or Drive cannot be read). */
  async place(project: string): Promise<MemoryPlace> {
    const here = await keptBy(await this.local.directoryLater(project)) !== null; let by: string | null = null;
    try { by = await keptBy(await (await this.forms()).plain.directoryLater(project)); } catch { /* Offline: as this computer has it. */ }
    return { here, by, chosen: await this.hasProject(project) };
  }
  /**
   * Keeps a project's notes out of Drive, or lets them sync again. On: marked here first, so nothing goes out from now on
   * even with Drive offline, then the copies on Drive are taken off (`left`: how many are still there, null while Drive
   * cannot be reached; the next sync goes on with it). Off: the notes sync as before.
   */
  keep(project: string, on: boolean, machine: string): Promise<{ left: number | null }> {
    return this.exclusive(project, async () => {
      const folder = await this.local.directoryLater(project);
      if (on) { await markKept(folder, machine); try { return { left: await this.takeOff(project, machine) }; } catch { return { left: null }; } }
      // Drive's first: with Drive offline nothing changes, rather than half of it.
      const there = await (await this.forms()).plain.directoryLater(project); await fs.promises.mkdir(there, { recursive: true, mode: 0o700 }); await fs.promises.rm(path.join(there, KEPT_FILE), { force: true }); await fs.promises.rm(path.join(folder, KEPT_FILE), { force: true }); return { left: 0 };
    });
  }
  /** Notes only Drive has, brought here from one form: listed ones as sync does, archived ones into the archive. What cannot be opened or taken stays there. */
  private async bring(from: MemoryService, project: string) {
    const [mine, theirs] = await Promise.all([this.local.listing(project), from.listing(project)]); const missing = [...theirs.sizes.keys()].filter((id) => !mine.sizes.has(id));
    const listed = missing.filter((id) => !theirs.archived.has(id));
    if (listed.length) await this.local.importLater(project, [...(await from.notesLater(project, listed)).values()].filter((note): note is MemoryNote => note !== null));
    for (const id of missing.filter((item) => theirs.archived.has(item))) { const old = await from.file(project, id); if (old?.holds) await this.local.put(project, id, old.holds, true); }
  }
  /**
   * Takes a kept project's notes off Drive, in either form, and returns how many stay. The other computers are told first
   * (the marker), the notes only Drive has are brought here, and a copy goes only when this computer holds the very same
   * note. While notes are encrypted, a plain one that is not here is left there: see convert().
   */
  private async takeOff(project: string, machine: string): Promise<number> {
    const forms = await this.forms(); const there = await forms.plain.directoryLater(project); if (await keptBy(there) === null) await markKept(there, machine);
    const plainTrusted = this.trusts(project); let left = 0;
    for (const form of [forms.sealed, forms.plain]) {
      const ids = [...(await form.listing(project)).sizes.keys()]; if (!ids.length) continue;
      if (form === forms.sealed || plainTrusted) await this.bring(form, project);
      for (let i = 0; i < ids.length; i += AT_ONCE) await Promise.all(ids.slice(i, i + AT_ONCE).map(async (id) => {
        try { const [local, remote] = await Promise.all([this.local.file(project, id), form.file(project, id)]); if (!remote) return; if (local?.holds && local.holds === remote.holds) await unlinked(remote.file); else left++; } catch { left++; }
      }));
    }
    return left;
  }
  /** Whether a plain note on Drive may be brought here unasked: always while notes there are plain; once they are encrypted, only what was there when that was turned on. */
  private trusts(project: string) { const here = this.keys?.state(); return !here || here.choice === 'new' || here.choice === 'off' || here.pending.includes(project); }
  /**
   * Turns a project's notes on Drive from one form into the other, and returns the ids that stay in the old one. A note
   * goes over only when this computer holds the very same one; its new file is read back before the old is deleted, so a
   * stop at any moment leaves at least one good copy, and the next call goes on from there. `differ`: not the same as the
   * one here (or not readable). `strange`: not here at all, and left, since anyone who can write to the folder could have
   * put it there for agents to read.
   */
  private async convert(project: string, from: MemoryService, to: MemoryService, bring: boolean): Promise<{ differ: Set<string>; strange: Set<string> }> {
    const differ = new Set<string>(); const strange = new Set<string>(); const ids = [...(await from.listing(project)).sizes.keys()]; if (!ids.length) return { differ, strange };
    if (bring) await this.bring(from, project); const mine = (await this.local.listing(project)).sizes;
    for (let i = 0; i < ids.length; i += AT_ONCE) await Promise.all(ids.slice(i, i + AT_ONCE).map(async (id) => {
      if (!mine.has(id)) { strange.add(id); return; }
      const [local, old] = await Promise.all([this.local.file(project, id), from.file(project, id)]); if (!old) return;
      if (!old.holds || local?.holds !== old.holds) { differ.add(id); return; }
      if (!await to.file(project, id)) await to.put(project, id, old.holds, old.archived);
      if ((await to.file(project, id))?.holds === old.holds) await unlinked(old.file); else differ.add(id);
    }));
    return { differ, strange };
  }
  /** Notes still encrypted with an earlier key kept here (two computers turned it on at once, and one's key won) are encrypted with the one in use: looked for once a start. */
  private rekeyed = new Set<string>();
  private async rekey(project: string, sealed: MemoryService) {
    const folder = path.join(sealed.root, project); if (this.rekeyed.has(folder) || (this.keys?.count() ?? 0) < 2) return; const { current } = this.keys!.state();
    for (const id of (await sealed.listing(project)).sizes.keys()) { const old = await sealed.file(project, id); if (old?.holds && sealedWith(await fs.promises.readFile(old.file)) !== current) await sealed.put(project, id, old.holds, old.archived); }
    this.rekeyed.add(folder);
  }
  /** A project's notes on Drive all in the form in use. */
  private async tidy(project: string, forms: Forms, encrypted: boolean) {
    if (!encrypted) { if (this.keys?.count()) await this.convert(project, forms.sealed, forms.plain, true); return null; }
    await this.rekey(project, forms.sealed); const rest = await this.convert(project, forms.plain, forms.sealed, this.trusts(project)); this.keys!.brought(project); return rest;
  }

  /** `left`: projects a sweep has still to look at; null when none runs. */
  private left: number | null = null; /** The Drive folder that was gone through: another one chosen in Settings is gone through too. */ private swept: string | null = null; /** Counts the changes of form: a sweep that one overtook runs again. */ private turned = 0; private sweeping: Promise<void> | null = null;
  /** Notes on Drive are being turned into the other form: a backup, a restart and an update wait for it. */
  get converting() { return this.left !== null; }
  /**
   * Every project on Drive, open here or not, brought into the form in use: when encryption is turned on or off, and once
   * after each start (an older Trace may have put plain notes back, or the last sweep was cut short). Goes on where it
   * stopped; `held`: a backup or update waits, so it stops between projects.
   */
  sweep(held: () => boolean = () => false): Promise<void> {
    return this.sweeping ??= this.sweepAll(held).finally(() => { this.left = null; this.sweeping = null; });
  }
  private async sweepAll(held: () => boolean) {
    const { root } = (await this.forms()).plain; if (this.swept === root && !this.keys?.state().pending.length) return; const turned = this.turned; const { plain } = await this.open(); if (held()) return;
    const projects = (await fs.promises.readdir(plain.root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && projectSchema.safeParse(entry.name).success).map((entry) => entry.name); this.left = projects.length;
    for (const project of projects) {
      if (held()) return;
      await this.exclusive(project, async () => {
        const { encrypted, ...forms } = await this.open(); const kept = await keptBy(await this.local.directoryLater(project));
        if (kept !== null) await this.takeOff(project, kept); else if (await keptBy(await forms.plain.directoryLater(project)) === null) await this.tidy(project, forms, encrypted); else this.keys?.brought(project);
      });
      this.left = Math.max(0, (this.left ?? 1) - 1);
    }
    for (const project of this.keys?.state().pending ?? []) if (!projects.includes(project)) this.keys!.brought(project);
    this.swept = turned === this.turned && (await this.forms()).plain.root === root ? root : null;
  }
  /** For the Memory page: `on` is this computer's choice, `state` what comes of it. */
  async lock(): Promise<MemoryLock> {
    const choice = this.keys?.state().choice ?? 'new'; const on = choice === 'on' || choice === 'damaged'; const base = { available: this.keys?.available() ?? false, left: this.left };
    let forms: Forms; try { forms = await this.forms(); } catch { return { ...base, on, state: 'offline', problem: null }; }
    const now = await this.lockState(forms.plain.root); return { ...base, on: on || (choice === 'new' && now.state !== 'off'), state: now.state, problem: now.problem };
  }
  /** One change of the encryption at a time. */
  private changing: Promise<unknown> = Promise.resolve();
  private change<T>(job: () => Promise<T>): Promise<T> { const next = this.changing.then(job, job); this.changing = next.catch(() => {}); return next; }
  /** Encrypts the notes on Drive from now on. A key is made only when Drive holds none and names none; the notes there follow in sweep(). */
  lockOn(): Promise<void> {
    return this.change(async () => {
      const keys = this.keys; if (!keys?.available()) throw new HubError('MEMORY_CIPHER', 'This computer cannot keep the key safely, so notes cannot be encrypted from here.');
      const { plain } = await this.forms(); const now = await this.lockState(plain.root); const { choice, current } = keys.state();
      if (choice === 'damaged' || now.onDrive && !now.key) throw new HubError('MEMORY_LOCKED', now.problem ?? UNREADABLE_LOCK);
      if (now.onDrive) { const have = Boolean(keys.key(now.key!)); keys.use(now.key); this.swept = null; this.turned++; if (!have) throw new HubError('MEMORY_KEY_NEEDED', NEEDS_KEY); return; }
      const projects = (await fs.promises.readdir(plain.root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && projectSchema.safeParse(entry.name).success).map((entry) => entry.name);
      if (current && keys.key(current)) keys.use(current, projects);
      else {
        for (const project of projects) if ((await plain.listing(project)).sealed) throw new HubError('MEMORY_KEY_NEEDED', 'Google Drive already holds encrypted notes, made with a key this computer does not have. Get that key first: a second one would leave them unreadable.');
        keys.create(projects);
      }
      // This computer's choice is saved first: a stop here leaves it on, and the next sync names the key on Drive.
      this.swept = null; this.turned++; await this.open();
    });
  }
  /** Takes the key from another computer or a recovery code. It must be the one Drive names; the key and code are never repeated in an error. */
  adopt(key: Buffer): Promise<void> {
    return this.change(async () => {
      const { plain } = await this.forms(); const there = await lockedWith(plain.root);
      if (there && there.key === null) throw new HubError('MEMORY_LOCKED', UNREADABLE_LOCK);
      if (there && there.key !== keyIdOf(key)) throw new HubError('MEMORY_KEY_WRONG', 'That is the key of other notes, not of the ones on this Google Drive.');
      this.keys!.adopt(key); this.swept = null; this.turned++; this.rekeyed.clear(); await this.open();
    });
  }
  async enterCode(code: string) { const key = keyOfCode(code); if (!key) throw new HubError('MEMORY_CODE', 'That is not a recovery code: a letter is wrong or missing. It has 56 letters and digits.'); await this.adopt(key); }
  /** The id of the key this computer still needs, to ask another computer for. */
  async missingKey(): Promise<string> {
    const now = await this.lockState((await this.forms()).plain.root); if (now.state !== 'needs-key' && now.state !== 'elsewhere') throw new HubError('MEMORY_KEY', 'This computer does not need a key.');
    if (!now.key) throw new HubError('MEMORY_LOCKED', now.problem ?? UNREADABLE_LOCK); return now.key;
  }
  /**
   * This computer writes plain notes again. The file on Drive goes only when it names a key kept here; a computer that
   * still encrypts puts it back, and this one then waits (`elsewhere`). The notes there follow in sweep().
   */
  lockOff(): Promise<void> {
    return this.change(async () => {
      const { plain } = await this.forms(); const there = await lockedWith(plain.root); this.keys!.off(); this.swept = null; this.turned++;
      if (there?.key && this.keys!.key(there.key)) await fs.promises.rm(path.join(plain.root, LOCK_FILE), { force: true });
    });
  }
  /** Plain notes on Drive that this computer does not have, while notes there are encrypted: left until the person says so. */
  async strangers(project: string): Promise<MemoryNote[]> {
    const forms = await this.forms(); if ((await this.lockState(forms.plain.root)).state !== 'on' || this.trusts(project) || await this.keptAnywhere(project, forms)) return [];
    const [mine, theirs] = await Promise.all([this.local.listing(project), forms.plain.listing(project)]);
    return [...(await forms.plain.notesLater(project, [...theirs.sizes.keys()].filter((id) => !mine.sizes.has(id) && !theirs.archived.has(id)))).values()].filter((note): note is MemoryNote => note !== null);
  }
  /** Brings those of them the person saw (`ids`) here; the sync then encrypts their copies on Drive. */
  bringIn(project: string, ids: string[]): Promise<number> {
    return this.exclusive(project, async () => { const seen = (await this.strangers(project)).filter((note) => ids.includes(note.id)); const { imported, failure } = await this.local.importLater(project, seen); if (failure) throw failure; return imported; });
  }
  private async keptAnywhere(project: string, forms: Forms) { return await keptBy(await this.local.directoryLater(project)) !== null || await keptBy(await forms.plain.directoryLater(project)) !== null; }
  /** Notes that differ here and on Drive. None for a project kept out of Drive, by this computer or another: resolving one (which asks here again first) would put this computer's version on Drive. */
  async conflicts(project: string): Promise<MemoryConflict[]> {
    if (await keptBy(await this.local.directoryLater(project)) !== null) return [];
    const kept = await keptBy(await (await this.forms()).plain.directoryLater(project)); if (kept !== null) return [];
    const { mirror, plain, encrypted } = await this.open(); const [mine, theirs, older] = await Promise.all([this.local.listLater(project), mirror.listLater(project), encrypted ? plain.listLater(project) : []]);
    const local = new Map(mine.map((note) => [note.id, note])); const differs = (note: MemoryNote) => local.has(note.id) && hash(local.get(note.id)!) !== hash(note);
    // While notes are encrypted, a plain one that differs from the one here is a conflict too (an older Trace put it there); after the encrypted copy's own, when that differs as well.
    const first = theirs.filter(differs); const settled = new Set(first.map((note) => note.id));
    return [...first, ...older.filter((note) => !settled.has(note.id) && differs(note))].map((remote) => ({ id: remote.id, local: local.get(remote.id)!, remote, localHash: hash(local.get(remote.id)!), remoteHash: hash(remote) }));
  }
  /**
   * Keeps both versions of a conflicting note. Drive's keeps the note's ID and this computer's copy is replaced by it; this
   * computer's version is saved as a new note (here and on Drive). Every computer compares its copy with Drive's, so the
   * Drive version is the one they can all agree on: replacing Drive's instead moved the conflict to the computer that
   * wrote it, whose own resolution moved it back. Waits for a sync of the project that is running. A plain copy beside an
   * encrypted one that is the same as the note here is the odd one out: it becomes the new note, and its file goes.
   */
  resolve(project: string, id: string, localHash: string, remoteHash: string): Promise<void> {
    return this.exclusive(project, async () => {
      const conflict = (await this.conflicts(project)).find((item) => item.id === id);
      if (!conflict || conflict.localHash !== localHash || conflict.remoteHash !== remoteHash) throw new HubError('MEMORY_CHANGED', 'Conflict changed. Refresh before resolving.');
      const { mirror, plain, encrypted } = await this.open(); const agreed = encrypted ? await mirror.file(project, id) : null;
      if (agreed?.holds && agreed.holds === (await this.local.file(project, id))?.holds) {
        const odd: MemoryNote = { ...conflict.remote, id: randomUUID(), title: ('Drive conflict: ' + conflict.remote.title).slice(0, 200), supersedes: id };
        this.local.import(odd); const { failure } = await mirror.importLater(project, [odd]); if (failure) throw failure;
        const old = await plain.file(project, id); const now = plain.note(project, id); if (!old || !now || hash(now) !== remoteHash) throw new HubError('MEMORY_CHANGED', 'A note changed during resolution. Both versions remain preserved; refresh.');
        await fs.promises.unlink(old.file); return;
      }
      const file = path.join(this.local.directory(project), id + '.json');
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
        const currentRemote = mirror.note(project, id) ?? plain.note(project, id);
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
    const kept = await keptBy(await this.local.directoryLater(project)); const { plain } = await this.forms(); const folder = await plain.directoryLater(project);
    // Kept by this computer: what another one (or an older Trace) put on Drive since is taken off again. Kept by another: nothing goes either way.
    if (kept !== null) { await this.takeOff(project, kept); return { uploaded: 0, downloaded: 0 }; }
    if (await keptBy(folder) !== null) return { uploaded: 0, downloaded: 0 };
    // Nobody has said yes to this project yet (choose()): asked here, so no caller can forget to.
    const chosen = await this.hasProject(project); if (chosen !== true) throw chosen === null ? new HubError('DRIVE_OFFLINE', 'Google Drive could not be read. Local handoffs remain available.') : new HubError('MEMORY_UNDECIDED', 'This project does not sync with Google Drive yet. Choose Sync it, or Keep it here, in Settings → Memory and rules → Shared memory notes.');
    const { mirror, encrypted, ...forms } = await this.open(); const rest = await this.tidy(project, forms, encrypted);
    const [here, there] = await Promise.all([this.local.listing(project), mirror.listing(project)]);
    // Notes are immutable files named by their id, so a note with the same size on both sides is the same note, and
    // is not read. A note whose sizes differ (another program rewrote its line endings, say) is read once on each
    // side; when the two hold the same note, the pair of sizes is kept in COMPARED_FILE so it is never read again.
    // Encrypted notes on Drive though nothing names their key and nothing was chosen here: the file that says so is missing, not the encryption.
    if (!encrypted && there.sealed && (this.keys?.state().choice ?? 'new') === 'new') throw new HubError('MEMORY_LOCKED', NEEDS_KEY);
    const all = await this.compared(); const known = all.get(folder) ?? new Map<string, string>();
    const same = new Map<string, string>(); const differ: string[] = [];
    // A note either computer archived (moved aside when the project was full) is neither compared nor copied again.
    for (const [id, size] of here.sizes) {
      const other = there.sizes.get(id); if (other === undefined || other === size || here.archived.has(id) || there.archived.has(id)) continue;
      if (known.get(id) === `${size}:${other}`) same.set(id, `${size}:${other}`); else differ.push(id);
    }
    // One unreadable or conflicting file must not stop every other note from syncing; neither is ever overwritten.
    let conflict: HubError | null = rest?.differ.size ? new HubError('MEMORY_CONFLICT', CONFLICT) : null; let failure: unknown = null;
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
      try { const read = await from.notesLater(project, ids); const notes = [...read.values()].filter((note): note is MemoryNote => note !== null); if (from === forms.sealed && notes.length < read.size) failure ??= new HubError('MEMORY_SEALED', `${read.size - notes.length} encrypted ${read.size - notes.length === 1 ? 'note' : 'notes'} on Google Drive could not be opened: changed or damaged there, or made with another key. Trace left ${read.size - notes.length === 1 ? 'it' : 'them'} there.`); const { imported, failure: failed } = await to.importLater(project, notes); failure ??= failed; return imported; }
      catch (error) { failure ??= error; return 0; }
    };
    const downloaded = await copy(mirror, this.local, [...there.sizes.keys()].filter((id) => !here.sizes.has(id) && !there.archived.has(id)));
    const uploaded = await copy(this.local, mirror, [...here.sizes.keys()].filter((id) => !there.sizes.has(id) && !here.archived.has(id) && !rest?.differ.has(id)));
    if (conflict ?? failure) throw conflict ?? failure;
    return { uploaded, downloaded };
  }
}
