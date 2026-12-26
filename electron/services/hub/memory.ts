import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MemoryNote } from '../../../shared/hub';
import { blankPatientNumbers } from './patient-numbers';
import { HubError } from '../cli/engine-adapter';
import { readConfig, updateConfig } from './config';
import { keepBackup } from './file-backups';
import { decisions, DECISION_PREFIX, isItemNote, OPEN_PREFIX, openItems } from '../../../shared/memory-items';

/** Notes a project keeps listed; past it, the oldest handoffs move to its archive folder. */
export const MAX_NOTES = 5000;
export const ARCHIVE = 'archive';
const NOTE_ID = /^[0-9a-f-]{36}$/;
export const projectSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
export const noteSchema = z.object({ id: z.uuid(), project: projectSchema, title: z.string().trim().min(1).max(200), content: z.string().min(1).max(60000), author: z.enum(['claude', 'codex', 'gemini', 'human']), createdAt: z.iso.datetime(), supersedes: z.uuid().optional() }).loose();
const MAX_NOTE_BYTES = 512000;
/** How a note stands in its file: plain JSON here, and on Drive unless its notes are encrypted (sealed-notes.ts). `extra`: bytes a file has beyond its note's text. `read`: null when it cannot be opened. */
export interface NoteFormat { extension: string; extra: number; write(text: string, project: string, id: string): string | Buffer; read(data: Buffer, project: string, id: string): string | null }
/** An encrypted note's ending on Drive (sealed-notes.ts). */
export const SEALED = '.sealed';
const PLAIN: NoteFormat = { extension: '.json', extra: 0, write: (text) => text, read: (data) => data.toString('utf8') };
const textOf = (note: MemoryNote) => JSON.stringify(note, null, 2) + '\n';
/** Notes read or written at once by the asynchronous paths: enough to overlap a slow Drive folder, few enough to leave the process free. */
const AT_ONCE = 8;
const CONFLICT = 'A remote handoff conflicts with a local ID. Both files were preserved; inspect the remote note before importing.';
const newestFirst = (a: MemoryNote, b: MemoryNote) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
/** A note file's text as the note `id` of `project`, or null when list() would leave it out. */
function parseNote(text: string | null, project: string, id: string): MemoryNote | null { if (text === null) return null; try { const note = noteSchema.parse(JSON.parse(text)); return note.project === project && note.id === id ? note : null; } catch { return null; } }
/** The open items and decisions in effect among `notes`, by id. */
const inEffect = (notes: MemoryNote[]) => new Set([...openItems(notes), ...decisions(notes)].map((item) => item.id));
/**
 * The notes that can move to the archive, newest first: all but the open items and decisions in effect and the notes
 * that close one still listed (moved first, the item would open again). A resolved item moves, and then its resolution,
 * so resolving open items makes room in a full project.
 */
function movable(notes: MemoryNote[]): MemoryNote[] {
  const held = inEffect(notes); const listed = new Map(notes.map((note) => [note.id, note]));
  return notes.filter((note) => { const closed = note.supersedes === undefined ? undefined : listed.get(note.supersedes); return !held.has(note.id) && !(closed && (closed.title.startsWith(OPEN_PREFIX) || closed.title.startsWith(DECISION_PREFIX))); });
}
/** An open item, decision or note that closes one, or any note replacing another: what openItems() and decisions() read. */
const itemOrRevision = (note: MemoryNote) => isItemNote(note) || note.supersedes !== undefined;
export class MemoryService {
  /** `limit`: notes a project keeps listed (MAX_NOTES; smaller in tests). */
  constructor(readonly root: string, private readonly limit = MAX_NOTES, private readonly format: NoteFormat = PLAIN) { fs.mkdirSync(root, { recursive: true, mode: 0o700 }); this.checkRoot(); }
  private name(id: string) { return id + this.format.extension; }
  /** The note a file name stands for, or null: not a note, or one in the other form. */
  private idOf(name: string) { const id = name.slice(0, -this.format.extension.length); return name.endsWith(this.format.extension) && NOTE_ID.test(id) ? id : null; }
  private async readFile(file: string, project: string, id: string): Promise<MemoryNote | null> { try { if ((await fs.promises.stat(file)).size > MAX_NOTE_BYTES + this.format.extra) return null; return parseNote(this.format.read(await fs.promises.readFile(file), project, id), project, id); } catch { return null; } }
  private checkRoot() { if (!fs.lstatSync(this.root).isDirectory() || fs.lstatSync(this.root).isSymbolicLink()) throw new HubError('MEMORY_PATH', 'Memory storage must be a real folder, not a symbolic link.'); }
  directory(project: string) { this.checkRoot(); projectSchema.parse(project); const target = path.join(this.root, project); if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new HubError('MEMORY_PATH', 'Memory project cannot be a symbolic link.'); return target; }
  /** Each project's count and newest date as last read, by the folder's modification time: notes are added or archived, never edited. */
  private counted = new Map<string, { stamp: number; notes: number; latest: string }>();
  /**
   * The memory projects with notes, newest first: key, how many notes, and when the newest was written. Without holding
   * the process (a channel's Settings asks for it each time it opens), and a project's notes are read again only when
   * its folder changed since the last ask.
   */
  async projectsLater(): Promise<{ key: string; notes: number; latest: string }[]> {
    await this.checkRootLater(); const out: { key: string; notes: number; latest: string }[] = [];
    for (const entry of await fs.promises.readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !projectSchema.safeParse(entry.name).success) continue;
      try {
        const stamp = (await fs.promises.stat(path.join(this.root, entry.name))).mtimeMs; let known = this.counted.get(entry.name);
        if (known?.stamp !== stamp) { known = { stamp, ...await this.countLater(entry.name, stamp) }; this.counted.set(entry.name, known); }
        if (known.notes) out.push({ key: entry.name, notes: known.notes, latest: known.latest });
      } catch { /* Skipped. */ }
    }
    return out.sort((a, b) => b.latest.localeCompare(a.latest)).slice(0, 200);
  }
  /**
   * A project's count and newest date. One past its limit is not read (listLater refuses it) but still listed, by its
   * files and its folder's time, so it can be picked and the next note written to it brings it back under the limit.
   */
  private async countLater(project: string, stamp: number): Promise<{ notes: number; latest: string }> {
    try { const notes = await this.listLater(project); return { notes: notes.length, latest: notes[0]?.createdAt ?? '' }; }
    catch (error) { if ((error as HubError).code !== 'MEMORY_LIMIT') throw error; }
    const files = (await fs.promises.readdir(path.join(this.root, project), { withFileTypes: true })).filter((e) => e.isFile() && this.idOf(e.name));
    return { notes: files.length, latest: new Date(stamp).toISOString() };
  }
  /** checkRoot() without holding the process on a slow folder such as Google Drive (lstat does not follow a link, so a linked root is no directory here). */
  private async checkRootLater() { if (!(await fs.promises.lstat(this.root)).isDirectory()) throw new HubError('MEMORY_PATH', 'Memory storage must be a real folder, not a symbolic link.'); }
  /** directory() without holding the process on a slow folder. */
  async directoryLater(project: string): Promise<string> {
    projectSchema.parse(project); await this.checkRootLater(); const target = path.join(this.root, project);
    if ((await fs.promises.lstat(target).catch(() => null))?.isSymbolicLink()) throw new HubError('MEMORY_PATH', 'Memory project cannot be a symbolic link.');
    return target;
  }
  /**
   * A project's notes by id, with each file's size, archived ones included, and the ids of the archived ones: from the
   * folder listings and file sizes alone (no note is read), without holding the process while a slow folder (Google
   * Drive answers each file in about half a millisecond) is read.
   */
  async listing(project: string): Promise<{ sizes: Map<string, number>; archived: Set<string>; /** The folder holds encrypted notes. */ sealed: boolean }> {
    const dir = await this.directoryLater(project); const sizes = new Map<string, number>(); const archived = new Set<string>(); let sealed = false;
    for (const folder of [dir, path.join(dir, ARCHIVE)]) {
      let entries: fs.Dirent[]; try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch { continue; }
      sealed ||= entries.some((e) => e.name.endsWith(SEALED)); const ids = entries.filter((e) => e.isFile()).flatMap((e) => this.idOf(e.name) ?? []);
      if (folder !== dir) for (const id of ids) archived.add(id);
      for (let i = 0; i < ids.length; i += 32) await Promise.all(ids.slice(i, i + 32).map(async (id) => { sizes.set(id, (await fs.promises.stat(path.join(folder, this.name(id)))).size - this.format.extra); }));
    }
    return { sizes, archived, sealed };
  }
  /** One listed note, or null when list() would leave it out: missing, archived, too large, or not a valid note of this project. */
  note(project: string, id: string): MemoryNote | null {
    const target = path.join(this.directory(project), this.name(id));
    try { if (fs.statSync(target).size > MAX_NOTE_BYTES + this.format.extra) return null; return parseNote(this.format.read(fs.readFileSync(target), project, id), project, id); } catch { return null; }
  }
  /** A note's file, listed or archived, and what it holds (null: it cannot be opened, or is not readable as JSON). Null: not there. */
  async file(project: string, id: string): Promise<{ file: string; archived: boolean; holds: string | null } | null> {
    const dir = await this.directoryLater(project);
    for (const archived of [false, true]) {
      const file = path.join(dir, archived ? ARCHIVE : '', this.name(id)); let data: Buffer; try { data = await fs.promises.readFile(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      try { const text = this.format.read(data, project, id); return { file, archived, holds: text === null ? null : JSON.stringify(JSON.parse(text)) }; } catch { return { file, archived, holds: null }; }
    }
    return null;
  }
  /** Writes what file() read of a note elsewhere (`holds`) into this folder, listed or archived, replacing its file here. */
  async put(project: string, id: string, holds: string, archived: boolean) {
    const dir = path.join(await this.directoryLater(project), archived ? ARCHIVE : ''); await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 }); const temporary = path.join(dir, `.${randomUUID()}.tmp`);
    try { await fs.promises.writeFile(temporary, this.format.write(textOf(JSON.parse(holds) as MemoryNote), project, id), { flag: 'wx', mode: 0o600 }); await fs.promises.rename(temporary, path.join(dir, this.name(id))); }
    finally { await fs.promises.unlink(temporary).catch(() => { /* Renamed. */ }); }
  }
  /** note() for each of `ids`, read `atOnce` at a time without holding the process. */
  async notesLater(project: string, ids: string[], atOnce = AT_ONCE): Promise<Map<string, MemoryNote | null>> {
    const dir = await this.directoryLater(project); const notes = new Map<string, MemoryNote | null>();
    for (let i = 0; i < ids.length; i += atOnce) await Promise.all(ids.slice(i, i + atOnce).map(async (id) => { notes.set(id, await this.readFile(path.join(dir, this.name(id)), project, id)); }));
    return notes;
  }
  /**
   * Room for `count` more notes in a full project: the oldest handoffs, summaries and closed items (never an open item or
   * decision in effect) move to the project's archive folder. Nothing is deleted. A project past its limit (another
   * writer added a note while Drive sync copied some) is read anyway, so the next write brings it back. A note that
   * resolves an open item or retires a decision is written even without room, so a project full of them can be cleared:
   * the id of its item, to move to the archive once the note is written, is returned.
   */
  private makeRoom(project: string, dir: string, count: number, adding: MemoryNote): string | null {
    const notes = this.read(project, Infinity); const oldest = movable(notes).slice(-count);
    const closing = oldest.length < count && adding.supersedes !== undefined && inEffect(notes).has(adding.supersedes) ? adding.supersedes : null;
    // Checked before any move: a write refused anyway must not archive handoffs for nothing.
    if (oldest.length < count && !closing) throw new HubError('MEMORY_LIMIT', this.fullMessage());
    fs.mkdirSync(path.join(dir, ARCHIVE), { recursive: true, mode: 0o700 });
    for (const note of oldest) fs.renameSync(path.join(dir, this.name(note.id)), path.join(dir, ARCHIVE, this.name(note.id)));
    return closing;
  }
  list(project: string): MemoryNote[] { return this.read(project, this.limit); }
  /**
   * The open items and decisions, the notes that close them and every other revision, newest first: read past the
   * limit too (up to twice it), so the open items of a project too full to list can still be seen and resolved.
   */
  items(project: string): MemoryNote[] { return this.read(project, 2 * this.limit).filter(itemOrRevision); }
  /** items(), without holding the process. */
  async itemsLater(project: string): Promise<MemoryNote[]> { return (await this.readLater(project, 2 * this.limit)).filter(itemOrRevision); }
  /** list(), reading up to `most` notes (Infinity: a project past its limit too, for making room in it). */
  private read(project: string, most: number): MemoryNote[] {
    const dir = this.directory(project); if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && this.idOf(e.name));
    if (files.length > most) throw new HubError('MEMORY_LIMIT', this.overMessage());
    const notes: MemoryNote[] = [];
    // Invalid records are preserved, never executed. A file locked or archived since the listing is left out, as listLater does.
    for (const file of files) {
      const target = path.join(dir, file.name); const id = this.idOf(file.name)!; let text: string | null;
      try { if (fs.statSync(target).size > MAX_NOTE_BYTES + this.format.extra) continue; text = this.format.read(fs.readFileSync(target), project, id); } catch { continue; }
      const note = parseNote(text, project, id); if (note) notes.push(note);
    }
    return notes.sort(newestFirst);
  }
  /** list(), without holding the process: the files are read a few dozen at a time. */
  listLater(project: string): Promise<MemoryNote[]> { return this.readLater(project, this.limit); }
  private async readLater(project: string, most: number): Promise<MemoryNote[]> {
    const dir = await this.directoryLater(project); let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const ids = entries.filter((e) => e.isFile()).flatMap((e) => this.idOf(e.name) ?? []);
    if (ids.length > most) throw new HubError('MEMORY_LIMIT', this.overMessage());
    return [...(await this.notesLater(project, ids, 32)).values()].filter((note): note is MemoryNote => note !== null).sort(newestFirst);
  }
  import(input: unknown): boolean {
    const note = noteSchema.parse(input); const dir = this.directory(note.project); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Full: the oldest handoff moves to the archive (kept), so new notes, the automatic summaries among them, still land.
    const count = fs.existsSync(path.join(dir, this.name(note.id))) ? 0 : fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && this.idOf(entry.name)).length;
    const closing = count >= this.limit ? this.makeRoom(note.project, dir, count - this.limit + 1, note) : null;
    // Write a temporary file and rename it into place so a crash never leaves a truncated note behind
    // (a partial file would block Drive sync for that ID forever). Notes are immutable, so never replace one.
    const target = path.join(dir, this.name(note.id)); const temporary = path.join(dir, `.${randomUUID()}.tmp`);
    try {
      if (fs.existsSync(target)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      try { fs.writeFileSync(temporary, this.format.write(textOf(note), note.project, note.id), { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, target); }
      finally { try { fs.unlinkSync(temporary); } catch { /* Renamed. */ } }
      // After the note that closes it, so an item never leaves the list still open. One that cannot move stays, closed.
      if (closing) try { fs.renameSync(path.join(dir, this.name(closing)), path.join(dir, ARCHIVE, this.name(closing))); } catch { /* Kept in place. */ }
      return true;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') { const original = this.note(note.project, note.id); if (original && JSON.stringify(original) === JSON.stringify(note)) return false; throw new HubError('MEMORY_CONFLICT', CONFLICT); } throw error; }
  }
  /**
   * import() for notes of one project, without holding the process (Drive sync copies hundreds at times): the folder is
   * listed once rather than once per note, room is made once for all of them, and a few are written at a time. One
   * that fails does not stop the rest; the first failure is returned with the count of notes written.
   */
  async importLater(project: string, input: unknown[]): Promise<{ imported: number; failure: unknown }> {
    const dir = await this.directoryLater(project); await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    let imported = 0; let failure: unknown = null; const notes: MemoryNote[] = []; let held: Promise<Set<string>> | null = null; const closed = new Set<string>();
    // Checked and normalised as import() does: these files land in the shared Drive folder too.
    for (const each of input) { const parsed = noteSchema.safeParse(each); if (!parsed.success) failure ??= new HubError('MEMORY_INVALID', 'A note was not copied because it is not a valid note. The other notes were copied.'); else if (parsed.data.project !== project) failure ??= new HubError('MEMORY_CONFLICT', CONFLICT); else notes.push(parsed.data as MemoryNote); }
    const listed = async () => new Set((await fs.promises.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).flatMap((e) => this.idOf(e.name) ?? []));
    let present = await listed(); const fresh = (some: MemoryNote[]) => some.filter((note) => !present.has(note.id)).length;
    /** Free places for `count` notes, after moving handoffs to the archive when there are too few. */
    const room = async (count: number) => { const free = this.limit - present.size; if (count <= free) return free; try { return free + await this.makeRoomLater(project, dir, count - free); } catch (error) { failure ??= error; return free; } };
    /** Whether a note with no place resolves or retires an item in effect here: written all the same, as import() does. */
    const closes = async (note: MemoryNote) => { const target = note.supersedes; if (target === undefined) return false; held ??= this.readLater(project, Infinity).then(inEffect, () => new Set<string>()); if (!(await held).has(target) || closed.has(target)) return false; closed.add(target); return true; };
    // Near the limit, another writer (a session summary, the memory server) can add a note while these are written:
    // count again before each batch. Far from it, a few such notes cannot pass the limit.
    const tight = present.size + fresh(notes) > this.limit - AT_ONCE;
    if (tight) await room(fresh(notes));
    for (let i = 0; i < notes.length; i += AT_ONCE) {
      const batch = notes.slice(i, i + AT_ONCE); let free = Infinity; let slot = 0;
      if (tight) { present = await listed(); free = await room(fresh(batch)); }
      await Promise.all(batch.map(async (note) => {
        // A slot is taken before the first await, so notes written together never pass the limit.
        const over = !present.has(note.id) && slot++ >= free;
        if (over && !await closes(note)) { failure ??= new HubError('MEMORY_LIMIT', this.fullMessage()); return; }
        try { if (await this.writeLater(dir, note)) { imported++; if (over) await this.archiveLater(dir, [note.supersedes!]).catch(() => { /* Kept in place, closed. */ }); } } catch (error) { failure ??= error; }
      }));
    }
    return { imported, failure };
  }
  /** One note written as import() writes it: false when the same note is there already; a different one there is a conflict. */
  private async writeLater(dir: string, note: MemoryNote): Promise<boolean> {
    const target = path.join(dir, this.name(note.id)); const temporary = path.join(dir, `.${randomUUID()}.tmp`);
    const there = async () => { if (!await fs.promises.lstat(target).then(() => true, () => false)) return false; const original = await this.readFile(target, note.project, note.id); if (original && JSON.stringify(original) === JSON.stringify(note)) return true; throw new HubError('MEMORY_CONFLICT', CONFLICT); };
    if (await there()) return false;
    try { await fs.promises.writeFile(temporary, this.format.write(textOf(note), note.project, note.id), { flag: 'wx', mode: 0o600 }); if (await there()) return false; await fs.promises.rename(temporary, target); return true; }
    finally { await fs.promises.unlink(temporary).catch(() => { /* Renamed. */ }); }
  }
  /** makeRoom() for `count` notes at once, without holding the process: how many handoffs moved to the archive. */
  private async makeRoomLater(project: string, dir: string, count: number): Promise<number> {
    const oldest = movable(await this.readLater(project, Infinity)).slice(-count);
    if (!oldest.length) throw new HubError('MEMORY_LIMIT', this.fullMessage());
    await this.archiveLater(dir, oldest.map((note) => note.id));
    return oldest.length;
  }
  private async archiveLater(dir: string, ids: string[]) {
    await fs.promises.mkdir(path.join(dir, ARCHIVE), { recursive: true, mode: 0o700 });
    for (const id of ids) await fs.promises.rename(path.join(dir, this.name(id)), path.join(dir, ARCHIVE, this.name(id)));
  }
  /** Why a project past its limit is not read, and what brings it back: write() and import() make room in it. */
  private overMessage() { return `This project exceeds ${this.limit.toLocaleString('en-US')} notes, so Trace does not read them. Save a handoff to it: its oldest handoffs move to the archive and its notes show again.`; }
  private fullMessage() { return `This project holds ${this.limit.toLocaleString('en-US')} notes and none can move to its archive: they are open items, decisions or files Trace cannot read. Resolve or retire some open items before adding more.`; }
  /** A new note, whoever writes it (an agent's tool, a session summary, the person): patient numbers are blanked first. */
  write(project: string, title: string, content: string, author: MemoryNote['author'], supersedes?: string): MemoryNote { if (supersedes && !this.note(project, supersedes)) throw new HubError('MEMORY_REVISION', 'The original handoff is unavailable. Refresh before saving a revision.'); const [heading, body] = typeof title === 'string' && typeof content === 'string' ? blankPatientNumbers(title, content) : [title, content]; const note = noteSchema.parse({ id: randomUUID(), project, title: heading, content: body, author, createdAt: new Date().toISOString(), ...(supersedes ? { supersedes } : {}) }); this.import(note); return note; }
  install(directory: string, project: string, server: string, executable: string) {
    projectSchema.parse(project); if (!path.isAbsolute(directory) || !fs.statSync(directory).isDirectory() || fs.realpathSync(directory) !== path.resolve(directory)) throw new HubError('PROJECT_PATH', 'Use the canonical project folder for memory installation.');
    const args = [server, this.root, project];
    // Refuse any partial replacement of an existing server with this reserved name.
    const targets = [path.join(directory, '.mcp.json'), path.join(directory, '.codex', 'config.toml')];
    for (const file of targets) {
      const data = readConfig(file).data;
      if ((data.mcpServers ?? data.mcp_servers)?.['coding-hub-memory']) throw new HubError('MEMORY_EXISTS', 'coding-hub-memory is already configured. Inspect the MCP page before reinstalling.');
    }
    const instruction = '\n<!-- coding-hub-memory:start -->\nUse the coding-hub-memory MCP server to read_memory at the start of a coding session. Before finishing, use write_handoff to record decisions, changed files, validation, remaining work, and blockers. Never include credentials or raw terminal logs in shared handoffs.\n<!-- coding-hub-memory:end -->\n';
    // Validate instruction files before mutating configuration.
    for (const name of ['AGENTS.md', 'CLAUDE.md']) { const file = path.join(directory, name); if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 1024 * 1024)) throw new HubError('MEMORY_INSTRUCTIONS', 'Instruction files must be regular files under 1 MiB.'); }
    const all = [...targets, ...['AGENTS.md', 'CLAUDE.md'].map((name) => path.join(directory, name))];
    const originals = new Map(all.map((file) => [file, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null]));
    // readConfig strips a UTF-8 BOM, so compare configuration files without it.
    const unmarked = (file: string) => (originals.get(file) ?? '').replace(/^\uFEFF/, '');
    const written = new Map<string, string>();
    const replace = (file: string, text: string) => { const temp = file + '.coding-hub-' + randomUUID(); try { fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file); } finally { try { fs.unlinkSync(temp); } catch { /* Already renamed. */ } } };
    try {
      for (const file of targets) { const inspected = readConfig(file); if (inspected.text !== unmarked(file)) throw new HubError('CONFIG_CHANGED', 'Configuration changed during installation.'); updateConfig(file, inspected.hash, (data) => { const key = file.endsWith('.toml') ? 'mcp_servers' : 'mcpServers'; data[key] ??= {}; data[key]['coding-hub-memory'] = { command: executable, args, env: { ELECTRON_RUN_AS_NODE: '1' } }; }); written.set(file, fs.readFileSync(file, 'utf8')); }
      for (const name of ['AGENTS.md', 'CLAUDE.md']) { const file = path.join(directory, name); const existing = originals.get(file) ?? ''; if (!existing.includes('<!-- coding-hub-memory:start -->')) { if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== existing) throw new HubError('CONFIG_CHANGED', 'Instructions changed during installation.'); if (existing) keepBackup(file, existing); replace(file, existing + instruction); written.set(file, existing + instruction); } }
    } catch {
      let incomplete = false;
      for (const [file, text] of [...written].reverse()) try { if (fs.readFileSync(file, 'utf8') !== text) { incomplete = true; continue; } const original = originals.get(file); if (original === null) fs.unlinkSync(file); else replace(file, original!); } catch { incomplete = true; }
      throw new HubError('MEMORY_INSTALL_FAILED', incomplete ? 'Installation failed and another change or file lock prevented full restoration. Review the MCP and instruction files; private backups were preserved.' : 'Installation failed. Files changed by this installation were restored; private backups were preserved. Check project file permissions and retry.');
    }
  }
}
