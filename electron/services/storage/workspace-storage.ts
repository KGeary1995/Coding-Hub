import { DatabaseSync } from 'node:sqlite';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import type { AgentConfig, LayoutBackup, RunLog, SavedWorkspace, SessionHistoryRun, StorageInfo } from '../../../shared/types';
import type { AgentRunningSession } from '../../../shared/ipc';
import { legacyWorkspaceSchema, readRunLogSchema, savedWorkspaceSchema } from '../../../shared/schemas';
import { migrateWorkspace } from '../../../shared/workspace-migration';
import { HubError } from '../cli/engine-adapter';

/**
 * A run's output: the start in `<runId>.log`, then, once that is full, the newest output in `.tail.log` with the segment
 * before it in `.tail-1.log` (renamed, never rewritten). `bytes` counts what is kept; `truncated`: something was dropped.
 */
interface ActiveLog { fd: number; bytes: number; head: number; tail: { fd: number; bytes: number; previous: number } | null; truncated: boolean; pending: string; timer?: ReturnType<typeof setTimeout> }
type StoredRow = Omit<SessionHistoryRun, 'config' | 'logTruncated'> & { config: string; logTruncated: number };

function write(fd: number, buffer: Buffer) {
  for (let offset = 0; offset < buffer.length;) {
    const written = writeSync(fd, buffer, offset, buffer.length - offset);
    if (written <= 0) throw new Error('Could not write session output.');
    offset += written;
  }
}

/** Written to a temporary file in the same folder, flushed to disk, then renamed over the name: a reader never sees half a file. */
function writeAtomic(file: string, text: string) {
  const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`); const fd = openSync(temporary, 'wx', 0o600);
  try { write(fd, Buffer.from(text, 'utf8')); fsyncSync(fd); closeSync(fd); renameSync(temporary, file); }
  catch (error) { try { closeSync(fd); } catch { /* Closed. */ } try { unlinkSync(temporary); } catch { /* Gone. */ } throw error; }
}

/**
 * Rolling copies of the saved workspace (its channels and their layout, exactly the row saved: no output, no
 * credentials), as herdr keeps copies of its session layout: at most one every 15 minutes, the newest 48 kept.
 */
export const LAYOUT_BACKUP_MS = 15 * 60000; export const LAYOUT_BACKUPS = 48;
export const LAYOUT_BACKUP_FOLDER = 'workspace-backups';
/** A copy is named for when it was taken. The unreadable row a restore set aside is named `unreadable-<ms>.json`: kept, never offered or pruned. */
const LAYOUT_BACKUP = /^workspace-(\d{13})\.json$/;
/** A copy bigger than this is not read (a Round Table's images make a row a few MB at most). */
const LAYOUT_BACKUP_LIMIT = 64 * 1024 * 1024;

/** Only the host chooses paths; renderer requests are validated IDs and settings. */
export class WorkspaceStorage {
  readonly info: StorageInfo;
  private database: DatabaseSync;
  private active = new Map<string, ActiveLog>();
  private closed = false;
  private readonly backupsDirectory: string;
  /** When the newest layout backup was taken (ms), read from the folder the first time it is needed. */
  private lastBackup: number | null = null;
  /** A backup that could not be written is said once a launch; saving goes on. */
  private backupFailed = false;
  /**
   * The saved workspace as last read or saved. Phones, linked computers and alerts read it on every keystroke and channel
   * change, and with a table's images it is megabytes to parse and validate. Callers must not change it.
   */
  private saved: ReturnType<typeof migrateWorkspace> | null = null;

  constructor(root: string, private onError: (message: string) => void = () => {}, limits: Partial<Pick<StorageInfo, 'maxLogBytes' | 'maxCompletedRuns' | 'retentionDays'>> = {}) {
    if (!path.isAbsolute(root)) throw new HubError('STORAGE_PATH', 'The local storage folder must be absolute.');
    this.info = { databasePath: path.join(root, 'storage.db'), logsDirectory: path.join(root, 'logs'), maxLogBytes: 5 * 1024 * 1024, maxCompletedRuns: 100, retentionDays: 30, ...limits };
    this.backupsDirectory = path.join(root, LAYOUT_BACKUP_FOLDER);
    mkdirSync(this.info.logsDirectory, { recursive: true, mode: 0o700 });
    closeSync(openSync(this.info.databasePath, 'a', 0o600));
    this.database = new DatabaseSync(this.info.databasePath);
    try {
      const version = Number(this.database.prepare('PRAGMA user_version').get()?.user_version);
      if (version > 1) throw new HubError('STORAGE_VERSION', 'This database requires a newer version of Trace. Existing data was preserved.');
      this.database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
      if (version === 0) this.database.exec(`BEGIN;
        CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), snapshot TEXT NOT NULL);
        CREATE TABLE runs (runId TEXT PRIMARY KEY, sessionId TEXT NOT NULL, engine TEXT NOT NULL, config TEXT NOT NULL, cwd TEXT NOT NULL, startedAt TEXT NOT NULL, endedAt TEXT, status TEXT NOT NULL, exitCode INTEGER, recordedBytes INTEGER NOT NULL DEFAULT 0, logTruncated INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX runs_started ON runs(startedAt DESC);
        PRAGMA user_version=1; COMMIT;`);
      // Side chats' conversation ids, kept apart from the runs (which are pruned) so their copies of a Claude conversation
      // stay out of the conversations to resume for good. A table an older Trace ignores: the version stays 1.
      this.database.exec("CREATE TABLE IF NOT EXISTS side_chats (runId TEXT PRIMARY KEY, startedAt TEXT NOT NULL); INSERT OR IGNORE INTO side_chats(runId,startedAt) SELECT runId, startedAt FROM runs WHERE json_extract(config,'$.forkOf') IS NOT NULL;");
      // A prior host cannot own processes after this restart. Never reattach old PIDs. A run the background runner kept
      // is running again once it is taken up (resumeRun).
      const interrupted = this.database.prepare("SELECT runId FROM runs WHERE status='running'").all();
      for (const row of interrupted) {
        let bytes = 0;
        for (const file of this.logFiles(String(row.runId))) try { bytes += statSync(file).size; } catch { /* An absent log is surfaced when opened. */ }
        this.database.prepare("UPDATE runs SET status='interrupted', endedAt=?, recordedBytes=? WHERE runId=?").run(new Date().toISOString(), bytes, String(row.runId));
      }
      this.prune();
    } catch (error) { this.database.close(); throw error; }
  }

  load(): SavedWorkspace | null { return this.loadMigrated().workspace; }
  /**
   * The saved workspace in today's shape: one saved by 1.20 can hold hidden Gemini seats, which are dropped
   * (migrateWorkspace). `removedChannels`: how many of those the person could see, so the window can say so.
   */
  loadMigrated(): { workspace: SavedWorkspace | null; removedChannels: number; rootDirectory: string | null } {
    if (this.saved) return this.saved;
    const row = this.database.prepare('SELECT snapshot FROM workspace WHERE id=1').get();
    if (!row) return { workspace: null, removedChannels: 0, rootDirectory: null };
    let saved;
    try { saved = legacyWorkspaceSchema.parse(JSON.parse(String(row.snapshot))); }
    catch { throw new HubError('INVALID_SAVED_WORKSPACE', 'Saved workspace settings could not be read. Existing data was preserved; automatic saving is disabled for this launch.'); }
    return this.saved = migrateWorkspace(saved);
  }

  save(payload: unknown) {
    const result = savedWorkspaceSchema.safeParse(payload);
    if (!result.success) throw new HubError('INVALID_WORKSPACE', result.error.issues.map((issue) => issue.message).join(' '));
    const snapshot = JSON.stringify(result.data);
    this.database.prepare('INSERT INTO workspace(id,snapshot) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot').run(snapshot);
    // What a read of the row just written gives (it has no Gemini seats left to drop), without reading it back.
    this.saved = migrateWorkspace(result.data);
    this.keepBackup(snapshot);
  }

  /** A rolling copy of the row just saved, once the newest copy is 15 minutes old (or from a clock set back); old ones beyond 48 go. */
  private keepBackup(snapshot: string) {
    const now = Date.now();
    try {
      this.lastBackup ??= this.backups()[0]?.at ?? 0;
      if (now >= this.lastBackup && now - this.lastBackup < LAYOUT_BACKUP_MS) return;
      mkdirSync(this.backupsDirectory, { recursive: true, mode: 0o700 });
      writeAtomic(path.join(this.backupsDirectory, `workspace-${now}.json`), snapshot); this.lastBackup = now;
      for (const old of this.backups().slice(LAYOUT_BACKUPS)) try { unlinkSync(old.file); } catch { /* Tried again after the next copy. */ }
    } catch {
      if (!this.backupFailed) { this.backupFailed = true; this.onError('Automatic layout backups could not be written. The workspace itself is still saved.'); }
    }
  }
  /** The layout backups, newest first. */
  private backups(): { file: string; at: number }[] {
    let names: string[]; try { names = readdirSync(this.backupsDirectory); } catch { return []; }
    return names.flatMap((name) => { const match = LAYOUT_BACKUP.exec(name); return match ? [{ file: path.join(this.backupsDirectory, name), at: Number(match[1]) }] : []; }).sort((a, b) => b.at - a.at);
  }
  /** A backup's text and the workspace it holds, or null when it is not a file Trace can read as one. */
  private readBackup(file: string): { text: string; channels: number } | null {
    try {
      const stat = lstatSync(file); if (!stat.isFile() || stat.size > LAYOUT_BACKUP_LIMIT) return null;
      const text = readFileSync(file, 'utf8'); const workspace = migrateWorkspace(legacyWorkspaceSchema.parse(JSON.parse(text))).workspace;
      return workspace ? { text, channels: workspace.tiles.length } : null;
    } catch { return null; }
  }
  /** Whether the saved workspace reads (or there is none); false only for a row Trace cannot read. */
  private readable() {
    try { this.loadMigrated(); return true; }
    catch (error) { if (error instanceof HubError && error.code === 'INVALID_SAVED_WORKSPACE') return false; throw error; }
  }
  /** While the saved workspace cannot be read: the newest layout backup that reads, to offer. Null otherwise, or when none reads. */
  newestBackup(): (LayoutBackup & { file: string }) | null {
    if (this.readable()) return null;
    for (const backup of this.backups()) { const read = this.readBackup(backup.file); if (read) return { file: backup.file, savedAt: new Date(backup.at).toISOString(), channels: read.channels }; }
    return null;
  }
  /**
   * Puts a layout backup (`file`, as newestBackup gave it once the person agreed) in place of the saved workspace that
   * cannot be read. That row is kept first, beside the backups; nothing is restored if it cannot be.
   */
  restoreBackup(file: string) {
    if (this.readable()) throw new HubError('WORKSPACE_READABLE', 'The saved workspace can be read, so nothing was restored.');
    const newest = this.newestBackup(); const read = newest?.file === file ? this.readBackup(file) : null;
    if (!read) throw new HubError('LAYOUT_BACKUP_CHANGED', 'That layout backup is no longer the newest one that reads. Nothing was restored; try again.');
    const row = this.database.prepare('SELECT snapshot FROM workspace WHERE id=1').get();
    if (row) writeAtomic(path.join(this.backupsDirectory, `unreadable-${Date.now()}.json`), String(row.snapshot));
    this.database.prepare('INSERT INTO workspace(id,snapshot) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot').run(read.text);
    this.saved = null;
  }

  beginRun(run: AgentRunningSession, config: AgentConfig) {
    const file = openSync(this.logPath(run.runId), 'wx', 0o600);
    try {
      const startedAt = new Date().toISOString();
      this.database.prepare("INSERT INTO runs(runId,sessionId,engine,config,cwd,startedAt,status) VALUES(?,?,?,?,?,?,'running')").run(run.runId, run.sessionId, run.engine, JSON.stringify(config), run.cwd, startedAt);
      if (config.engine === 'claude' && config.forkOf) this.database.prepare('INSERT OR IGNORE INTO side_chats(runId,startedAt) VALUES(?,?)').run(run.runId, startedAt);
      this.active.set(run.runId, { fd: file, bytes: 0, head: 0, tail: null, truncated: false, pending: '' });
    } catch (error) { closeSync(file); throw error; }
  }

  /**
   * A run the background runner kept while Trace was closed, taken up again under the same id. This launch marked it
   * interrupted (constructor) and only beginRun opened a log, so everything it printed from then on, and its exit, went
   * unsaved. Its row is running again and its log goes on where it stopped: the start, or the newest segment once that
   * was begun. Nothing for a run still open (a quit the person cancelled). One whose row was pruned at this launch is
   * recorded afresh. Output it printed while Trace was closed reached no log and is not added here.
   */
  resumeRun(run: AgentRunningSession, config: AgentConfig) {
    if (this.active.has(run.runId)) return;
    const row = this.database.prepare('SELECT logTruncated FROM runs WHERE runId=?').get(run.runId);
    if (!row) { this.beginRun(run, config); return; }
    const [head, current, previous] = this.logFiles(run.runId);
    const size = (file: string) => { try { return statSync(file).size; } catch { return 0; } };
    const fd = openSync(head, 'a', 0o600); let tail: ActiveLog['tail'] = null;
    try {
      // Opened to append: writeTail's own 'w' would empty the newest segment.
      const kept = size(current); const before = size(previous); if (kept || before) tail = { fd: openSync(current, 'a', 0o600), bytes: kept, previous: before };
      const start = size(head);
      this.database.prepare("UPDATE runs SET status='running', endedAt=NULL, exitCode=NULL WHERE runId=?").run(run.runId);
      this.active.set(run.runId, { fd, bytes: start + kept + before, head: start, tail, truncated: Boolean(row.logTruncated), pending: '' });
    } catch (error) { closeSync(fd); if (tail) closeSync(tail.fd); throw error; }
  }

  append(runId: string, data: string) {
    const log = this.active.get(runId);
    if (!log) return;
    log.pending += data;
    if (log.pending.length >= 128 * 1024) this.flush(runId);
    else if (!log.timer) log.timer = setTimeout(() => {
      try { this.flush(runId); } catch { this.onError('Session output could not be saved. Live terminal output remains available.'); }
    }, 200);
  }

  /** The newest output kept once the start is full: two segments, each a fifth of the per-run limit. */
  private get segment() { return Math.max(1, Math.floor(this.info.maxLogBytes / 5)); }

  /**
   * `record`: also write the byte count to the database. The 200 ms flushes skip it: one synchronous commit each, per
   * printing channel, was steady main-process work. History, reading a log and the end of a run record it, and a
   * restart takes it from the files (constructor).
   */
  private flush(runId: string, final = false, record = false) {
    const log = this.active.get(runId);
    if (!log) return;
    clearTimeout(log.timer); log.timer = undefined;
    let text = log.pending;
    log.pending = '';
    // PTY/IPC chunks can split UTF-16 surrogate pairs. Hold the trailing half.
    if (!final && /[\uD800-\uDBFF]$/.test(text)) { log.pending = text.slice(-1); text = text.slice(0, -1); }
    let buffer = Buffer.from(text, 'utf8'); const truncated = log.truncated;
    if (!log.tail) {
      const room = this.info.maxLogBytes - 2 * this.segment - log.head; let end = Math.min(buffer.length, Math.max(0, room));
      if (end < buffer.length) while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--;
      write(log.fd, buffer.subarray(0, end)); log.head += end; log.bytes = log.head; buffer = buffer.subarray(end);
    }
    if (buffer.length) this.writeTail(runId, log, buffer);
    if (record || log.truncated !== truncated) this.database.prepare('UPDATE runs SET recordedBytes=?, logTruncated=? WHERE runId=?').run(log.bytes, Number(log.truncated), runId);
  }

  /** Appends to the newest segment; a full one is renamed to `.tail-1.log`, replacing (dropping) the one before. */
  private writeTail(runId: string, log: ActiveLog, data: Buffer) {
    const [, current, previous] = this.logFiles(runId); let buffer = data; let kept = log.tail?.previous ?? 0;
    const drop = () => { try { unlinkSync(previous); } catch { /* None yet. */ } kept = 0; };
    if (buffer.length > this.segment) {
      // One flush larger than a segment: keep its end only, and nothing older from the tail.
      let start = buffer.length - this.segment; while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
      buffer = buffer.subarray(start); log.truncated = true;
      if (log.tail) { closeSync(log.tail.fd); log.tail = null; } drop();
    } else if (log.tail && log.tail.bytes + buffer.length > this.segment) {
      closeSync(log.tail.fd); if (kept) log.truncated = true;
      // A segment another program holds open (Windows) cannot be renamed: start the tail again rather than stop saving.
      try { renameSync(current, previous); kept = log.tail.bytes; } catch { log.truncated = true; drop(); }
      log.tail = null;
    }
    if (!log.tail) log.tail = { fd: openSync(current, 'w', 0o600), bytes: 0, previous: kept };
    write(log.tail.fd, buffer); log.tail.bytes += buffer.length; log.bytes = log.head + log.tail.bytes + log.tail.previous;
  }

  endRun(runId: string, exitCode: number) {
    const log = this.active.get(runId);
    if (!log) return;
    try { this.flush(runId, true, true); }
    finally { closeSync(log.fd); if (log.tail) closeSync(log.tail.fd); this.active.delete(runId); }
    this.database.prepare("UPDATE runs SET status='completed', endedAt=?, exitCode=? WHERE runId=?").run(new Date().toISOString(), exitCode, runId);
    this.prune();
  }

  /** The runs of side chats (a Claude conversation's copy, `forkOf`): each run's id is its copy's conversation id. A Codex copy's is added as it is named (sideConversation). */
  /** Side chats' runs (their copies' conversation ids), newest first; kept after their runs are pruned. */
  /** When a run began (ISO), or null for one this history does not have. */
  runStartedAt(runId: string): string | null { const row = this.database.prepare('SELECT startedAt FROM runs WHERE runId=?').get(runId); return row ? String(row.startedAt) : null; }
  sideRuns(): string[] { return this.database.prepare('SELECT runId FROM side_chats ORDER BY startedAt DESC LIMIT 5000').all().map((row) => String(row.runId)); }
  /** A side chat's copy named once it is made: a Codex thread's copy (thread/fork) has an id of its own, not its run's. */
  sideConversation(id: string) { this.database.prepare('INSERT OR IGNORE INTO side_chats(runId,startedAt) VALUES(?,?)').run(id, new Date().toISOString()); }

  history(): SessionHistoryRun[] {
    for (const runId of this.active.keys()) this.flush(runId, false, true);
    return (this.database.prepare('SELECT * FROM runs ORDER BY startedAt DESC, rowid DESC LIMIT ?').all(this.info.maxCompletedRuns + Math.max(4, this.active.size)) as unknown as StoredRow[]).map((row) => ({ ...row, config: JSON.parse(row.config) as AgentConfig, logTruncated: Boolean(row.logTruncated) }));
  }

  readLog(payload: unknown): RunLog {
    const parsed = readRunLogSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_LOG_REFERENCE', 'Choose a valid session history entry.');
    const { runId } = parsed.data;
    this.flush(runId, false, true);
    const record = this.database.prepare('SELECT logTruncated FROM runs WHERE runId=?').get(runId);
    if (!record) throw new HubError('LOG_NOT_FOUND', 'This session history entry is no longer available.');
    const [head, current, previous] = this.logFiles(runId);
    try { statSync(head); } catch { throw new HubError('LOG_NOT_FOUND', 'The saved output file is no longer available.'); }
    // With a gap (logTruncated) the start no longer leads into the tail, so only the newest output is shown. A run
    // saved by 1.22.0 or earlier has no tail files: its log is the start alone (it stopped at the limit), so that is read.
    const sized = (files: string[]) => files.map((file) => { try { return { file, size: statSync(file).size }; } catch { return { file, size: 0 }; } });
    const tails = sized([previous, current]); const parts = record.logTruncated && tails.some((part) => part.size) ? tails : sized([head, previous, current]);
    const total = parts.reduce((sum, part) => sum + part.size, 0); const limit = 1024 * 1024; let skip = Math.max(0, total - limit);
    const buffer = Buffer.alloc(total - skip); let read = 0;
    for (const part of parts) {
      if (skip >= part.size) { skip -= part.size; continue; }
      const fd = openSync(part.file, 'r');
      try { for (let position = skip; position < part.size && read < buffer.length;) { const count = readSync(fd, buffer, read, Math.min(part.size - position, buffer.length - read), position); if (!count) break; read += count; position += count; } }
      finally { closeSync(fd); }
      skip = 0;
    }
    let start = 0;
    if (total > limit || record.logTruncated) while (start < read && (buffer[start] & 0xc0) === 0x80) start++;
    return { runId, text: stripVTControlCharacters(buffer.subarray(start, read).toString('utf8')), tailOnly: total > limit || Boolean(record.logTruncated), logTruncated: Boolean(record.logTruncated) };
  }

  private logPath(runId: string) {
    if (!readRunLogSchema.safeParse({ runId }).success) throw new HubError('INVALID_LOG_REFERENCE', 'Invalid run ID in local history.');
    return path.join(this.info.logsDirectory, runId + '.log');
  }
  /** The start, the newest segment and the one before it. */
  private logFiles(runId: string) { const head = this.logPath(runId); return [head, head.replace(/\.log$/, '.tail.log'), head.replace(/\.log$/, '.tail-1.log')] as const; }

  private prune() {
    const cutoff = new Date(Date.now() - this.info.retentionDays * 86400000).toISOString();
    // A side chat's run is no conversation of its own (side_chats keeps its id): it goes once ended, using no history slot.
    const completed = this.database.prepare("SELECT runId, endedAt, json_extract(config,'$.forkOf') IS NOT NULL AS side FROM runs WHERE status!='running' ORDER BY startedAt DESC, rowid DESC").all();
    let kept = 0;
    completed.forEach((row) => {
      if (!row.side && kept < this.info.maxCompletedRuns && String(row.endedAt) >= cutoff) { kept++; return; }
      // A log Windows will not delete now (locked, read-only) stays, with its record, and is tried again next time:
      // one stubborn file must not turn storage off for the whole launch.
      const [head, ...tail] = this.logFiles(String(row.runId));
      try { unlinkSync(head); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return; }
      for (const file of tail) try { unlinkSync(file); } catch { /* Absent. */ }
      this.database.prepare('DELETE FROM runs WHERE runId=?').run(String(row.runId));
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const runId of [...this.active.keys()]) {
      const log = this.active.get(runId)!;
      try { this.flush(runId, true, true); }
      catch { this.onError('Final session output could not be saved.'); }
      finally { clearTimeout(log.timer); closeSync(log.fd); if (log.tail) closeSync(log.tail.fd); this.active.delete(runId); }
    }
    this.database.close();
  }
}
