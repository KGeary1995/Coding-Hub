import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { INBOX_KEPT, INBOX_MAX_BYTES, INBOX_MAX_CHARS, INBOX_REFUSED, INBOX_REPORTS, INBOX_REQUESTS, INBOX_SCAN_MAX, INBOX_SETTLE_MS, INBOX_TAKEN, inboxGoogleFile, inboxIgnored, inboxNameOk, inboxReportName, refusedText, type InboxRecent } from '../../../shared/bot-inbox';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';

/**
 * A team's inbox folder (docs/bots.md, section 23.14): the folder side. `<inbox>/requests` takes text files, `requests/taken`
 * is where a taken one goes, `reports` gets a report for each. Everything here stays inside the inbox folder the person chose:
 * a folder or a file that is a link (a symbolic link or a Windows junction) is never followed, a file with another name for
 * it (a hard link) is refused, and what is read is bounded. The folder is the person's own, written by anyone they share it
 * with and by whatever syncs it, so nothing in it is trusted: its names and its text are checked before they are used.
 */
const LEDGER = 'bot-inbox.json';
const entrySchema = z.object({ id: z.uuid(), team: z.uuid(), name: z.string().max(200), hash: z.string().regex(/^[0-9a-f]{64}$/), at: z.iso.datetime(), request: z.uuid(), state: z.enum(['taken', 'done', 'failed', 'stopped']),
  endedAt: z.iso.datetime().optional(), report: z.string().max(200).optional(), note: z.string().max(500).optional() }).strip();
const ledgerSchema = z.object({ entries: z.array(entrySchema).max(INBOX_KEPT) }).strip();
export type InboxEntry = z.infer<typeof entrySchema>;
/** Why the inbox folder cannot be used (said to the person on the page). */
export class InboxProblem extends Error {}

/** The ledger of what was taken (`bot-inbox.json`, Trace's own data): a request is taken once, by its file's name and its text's hash, across restarts. */
export class BotInboxLedger {
  constructor(private root: string, private now = () => new Date()) {}
  private cache: InboxEntry[] | null = null;
  /** Throws (LOCAL_DATA) when the file cannot be read: nothing is then taken, since a request could be taken twice. */
  entries(): InboxEntry[] { return this.cache ??= load(this.root, LEDGER, ledgerSchema, { entries: [] }).entries; }
  unreadable(): boolean { try { this.entries(); return false; } catch { this.cache = null; return true; } }
  private write(entries: InboxEntry[]) { const kept = entries.slice(-INBOX_KEPT); save(this.root, LEDGER, ledgerSchema.parse({ entries: kept })); this.cache = kept; }
  has(team: string, name: string, hash: string): boolean { return this.entries().some((entry) => entry.team === team && entry.name === name && entry.hash === hash); }
  /** Requests taken from a team's inbox in the last `ms`. */
  takenSince(team: string, ms: number): number { const from = this.now().getTime() - ms; return this.entries().filter((entry) => entry.team === team && Date.parse(entry.at) >= from).length; }
  add(entry: InboxEntry) { this.write([...this.entries(), entrySchema.parse(entry)]); }
  change(id: string, edit: (entry: InboxEntry) => InboxEntry) { const all = this.entries(); if (all.some((entry) => entry.id === id)) this.write(all.map((entry) => entry.id === id ? entrySchema.parse(edit(entry)) : entry)); }
  /** The requests not ended yet. */
  open(): InboxEntry[] { return this.entries().filter((entry) => entry.state === 'taken'); }
  recent(team: string, count: number): InboxRecent[] {
    return this.entries().filter((entry) => entry.team === team).slice(-count).reverse().map((entry): InboxRecent => ({ name: entry.name, at: entry.at, state: entry.state, ...(entry.report ? { report: entry.report } : {}), ...(entry.note ? { note: entry.note } : {}) }));
  }
  /** An entry taken back (its request could not be put in the room, so it is not taken). */
  drop(id: string) { this.write(this.entries().filter((entry) => entry.id !== id)); }
  /** A team removed for good: what was kept of its requests goes. Never throws. */
  forget(team: string) { try { const all = this.entries(); if (all.some((entry) => entry.team === team)) this.write(all.filter((entry) => entry.team !== team)); } catch { /* Left as it is. */ } }
}

/** `<inbox>/requests`, `/requests/taken` and `/reports`, made when they are not there. */
export interface InboxDirs { root: string; requests: string; taken: string; reports: string }
const within = (parent: string, child: string) => { const rel = path.relative(parent, child); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); };
/** A folder inside the inbox that must be a real folder: made when missing; a link or a file in its place is refused. */
function subfolder(parent: string, name: string, real: string): string {
  const folder = path.join(parent, name); let found = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!found) { fs.mkdirSync(folder, { mode: 0o700 }); found = fs.lstatSync(folder); }
  if (found.isSymbolicLink() || !found.isDirectory()) throw new InboxProblem(`“${name}” in the inbox folder is a link or a file, and Trace never follows a link out of the inbox folder. Remove it, and Trace makes a real folder.`);
  if (!within(real, fs.realpathSync(folder))) throw new InboxProblem(`“${name}” in the inbox folder leads outside it, so Trace does not use it.`);
  return folder;
}
/**
 * The inbox's folders, made when missing. The folder given must be absolute and an existing folder (a link as the chosen
 * folder itself is followed once, here, as the person chose it; every folder and file under it must be real). Throws
 * InboxProblem with what to do.
 */
export function openInbox(folder: string): InboxDirs {
  if (!path.isAbsolute(folder) || folder.includes('\0')) throw new InboxProblem('The inbox folder must be an absolute path. Choose it again.');
  let real: string;
  try { real = fs.realpathSync(folder); if (!fs.statSync(real).isDirectory()) throw new Error(); } catch { throw new InboxProblem('The inbox folder is not there (or is not a folder). Choose it again, or turn the inbox off.'); }
  try {
    const requests = subfolder(real, INBOX_REQUESTS, real); const taken = subfolder(requests, INBOX_TAKEN, real); const reports = subfolder(real, INBOX_REPORTS, real);
    return { root: real, requests, taken, reports };
  } catch (error) {
    if (error instanceof InboxProblem) throw error;
    throw new InboxProblem('Trace cannot make its requests and reports folders in the inbox folder (it may be read-only, or syncing is paused). Check the folder, or choose another.');
  }
}

/** What one look at a file in `requests` found. `ignore`: not a request, nothing said. `later`: not settled yet. `refuse`: left where it is, with a note. */
export type Verdict = { kind: 'ignore' } | { kind: 'later' } | { kind: 'refuse'; why: string } | { kind: 'ask'; text: string; hash: string };
export interface Listed { name: string; file: string; size: number; mtimeMs: number; type: 'file' | 'link' | 'other'; links: number }
/** The entries of `requests` (at most INBOX_SCAN_MAX files; folders are not looked at), each by its own lstat: a link is a link, never followed. */
export function listRequests(dirs: InboxDirs): Listed[] {
  const found: (Listed & { rank: number })[] = []; const entries = fs.readdirSync(dirs.requests, { withFileTypes: true }).slice(0, INBOX_SCAN_MAX * 40); const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const file = path.join(dirs.requests, entry.name); let stat: fs.Stats; try { stat = fs.lstatSync(file); } catch { continue; }
    if (stat.isDirectory() && !stat.isSymbolicLink()) continue;
    // New files first, then those already refused (their note is beside them), then what is ignored anyway: sixty settled
    // files (thirty refused ones and their notes) would otherwise fill the list and hide every new request.
    const lower = entry.name.toLowerCase(); const rank = inboxIgnored(entry.name) ? 2 : names.has(`${lower}.refused.txt`) ? 1 : 0;
    found.push({ name: entry.name, file, size: stat.size, mtimeMs: stat.mtimeMs, type: stat.isSymbolicLink() ? 'link' : stat.isFile() ? 'file' : 'other', links: stat.nlink, rank });
  }
  return found.sort((x, y) => x.rank - y.rank).slice(0, INBOX_SCAN_MAX).map(({ rank: _rank, ...item }) => item);
}
const decoder = new TextDecoder('utf-8', { fatal: true });
/**
 * Whether a listed file is a request: ignored (not one, or a name the computer makes), refused (with why), not settled
 * yet, or its text and its hash. Reads the file only once its name, kind and size are right and it has not changed for
 * INBOX_SETTLE_MS; at most INBOX_MAX_BYTES + 1 bytes of it are read.
 */
export function judge(item: Listed, now: number, canRead = true): Verdict {
  if (inboxIgnored(item.name)) return { kind: 'ignore' };
  if (inboxGoogleFile(item.name)) return { kind: 'refuse', why: INBOX_REFUSED.google };
  if (item.type === 'link' || item.type === 'other' || item.links > 1) return { kind: 'refuse', why: INBOX_REFUSED.link };
  if (!/\.(?:md|txt)$/i.test(item.name)) return { kind: 'refuse', why: INBOX_REFUSED.type };
  if (!inboxNameOk(item.name) || item.name.length > 120) return { kind: 'refuse', why: INBOX_REFUSED.name };
  if (item.size > INBOX_MAX_BYTES) return { kind: 'refuse', why: INBOX_REFUSED.big };
  // Still being written: changed in the last few seconds. A time well in the future (a clock that was wrong) does not hold a file back for ever.
  if (!canRead || (now - item.mtimeMs < INBOX_SETTLE_MS && item.mtimeMs - now < 60_000)) return { kind: 'later' };
  let bytes: Buffer;
  try {
    const fd = fs.openSync(item.file, 'r');
    try { const again = fs.fstatSync(fd); if (!again.isFile() || again.nlink > 1) return { kind: 'refuse', why: INBOX_REFUSED.link }; bytes = Buffer.alloc(Math.min(again.size, INBOX_MAX_BYTES + 1)); const got = fs.readSync(fd, bytes, 0, bytes.length, 0); bytes = bytes.subarray(0, got); } finally { fs.closeSync(fd); }
  } catch { return { kind: 'refuse', why: INBOX_REFUSED.read }; }
  if (bytes.length > INBOX_MAX_BYTES) return { kind: 'refuse', why: INBOX_REFUSED.big };
  let text: string; try { text = decoder.decode(bytes); } catch { return { kind: 'refuse', why: INBOX_REFUSED.binary }; }
  text = text.replace(/^﻿/, '');
  // Control characters other than a line's own mean it is not text (a NUL is the usual sign of a binary file).
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return { kind: 'refuse', why: INBOX_REFUSED.binary };
  text = text.replace(/\r\n?/g, '\n').trim();
  if (!text) return { kind: 'refuse', why: INBOX_REFUSED.empty };
  if (text.length > INBOX_MAX_CHARS) return { kind: 'refuse', why: INBOX_REFUSED.big };
  return { kind: 'ask', text, hash: createHash('sha256').update(text).digest('hex') };
}

/** Writes a file in a folder of the inbox under a temporary name and renames it, so a syncing client never sees half of it. The folder is checked not to be a link first. */
export function writeInside(folder: string, name: string, text: string, overwrite: boolean) {
  if (path.basename(name) !== name || name.length > 240) throw new HubError('INBOX_WRITE', 'The file name is not one Trace writes.');
  if (fs.lstatSync(folder).isSymbolicLink()) throw new HubError('INBOX_WRITE', 'The folder is a link.');
  const target = path.join(folder, name); const found = fs.lstatSync(target, { throwIfNoEntry: false });
  if (found && (!overwrite || found.isSymbolicLink() || !found.isFile())) throw new HubError('INBOX_WRITE', `${name} is already there.`);
  const temporary = path.join(folder, `.${randomUUID()}.tmp`);
  try { fs.writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, target); } finally { try { fs.rmSync(temporary, { force: true }); } catch { /* Not there. */ } }
}
/** The note beside a refused file, unless it already has one that is newer than the file (the person has seen it). Never throws. */
export function refuse(dirs: InboxDirs, item: Listed, why: string): void {
  try {
    const note = `${item.name}.refused.txt`; if (item.name.length > 200) return;
    const there = fs.lstatSync(path.join(dirs.requests, note), { throwIfNoEntry: false }); if (there && there.mtimeMs >= item.mtimeMs) return;
    writeInside(dirs.requests, note, refusedText(why), true);
  } catch { /* The file stays where it is; the note is tried again when it changes. */ }
}
/** Moves a taken file into `requests/taken`, under a name not used there. Where it went (its name), or null when it could not be moved (it stays; it is never taken again). */
export function moveToTaken(dirs: InboxDirs, name: string, now: Date): string | null {
  try {
    if (fs.lstatSync(dirs.taken).isSymbolicLink()) return null;
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
    for (let n = 0; n < 50; n++) {
      const to = n === 0 ? name : `${base}.taken-${stamp}${n > 1 ? `-${n}` : ''}${ext}`;
      if (fs.existsSync(path.join(dirs.taken, to))) continue;
      fs.renameSync(path.join(dirs.requests, name), path.join(dirs.taken, to)); return to;
    }
  } catch { /* Left in place. */ }
  return null;
}
/**
 * Writes the request's report in `reports` and answers its name: `<name>.md`, or `<name> (2).md` and so on when a report
 * of that name is there already, so two requests with one name (a.txt and a.md, or the same name used again) each keep
 * their own. An earlier report is never written over. Throws when it cannot (the caller tries again, then gives up).
 */
export function writeReport(dirs: InboxDirs, name: string, text: string): string {
  if (!inboxNameOk(name)) throw new HubError('INBOX_WRITE', 'The request’s name is not one Trace writes a report for.');
  if (fs.lstatSync(dirs.reports).isSymbolicLink()) throw new HubError('INBOX_WRITE', 'The reports folder is a link.');
  const first = inboxReportName(name); const base = first.slice(0, -3);
  for (let n = 1; n <= 200; n++) {
    const report = n === 1 ? first : `${base} (${n}).md`;
    if (fs.lstatSync(path.join(dirs.reports, report), { throwIfNoEntry: false })) continue;
    writeInside(dirs.reports, report, text, false); return report;
  }
  throw new HubError('INBOX_WRITE', 'There are too many reports of this name. Move some out of the reports folder.');
}
