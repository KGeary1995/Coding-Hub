import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { LAYOUT_BACKUP_FOLDER, LAYOUT_BACKUPS, WorkspaceStorage } from './workspace-storage';
import type { SavedWorkspace } from '../../../shared/types';

const directories: string[] = [];
const databases: WorkspaceStorage[] = [];
function open(limits = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-storage-'));
  directories.push(root);
  const storage = new WorkspaceStorage(root, undefined, limits);
  databases.push(storage);
  return { root, storage };
}
function workspace(): SavedWorkspace {
  return {
    version: 1, rootDirectory: '/projects/root', layoutMode: 'columns', focusedSessionId: null,
    sessions: [
      { id: 'claude', title: 'Claude Code', config: { engine: 'claude', model: 'claude-sonnet-4-6', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: 8192, maxSessionTokens: null } }, binding: { mode: 'workspace' }, createdAt: new Date().toISOString() },
      { id: 'codex', title: 'Codex', config: { engine: 'codex', model: 'gpt-5.3-codex', reasoningEffort: 'high' }, binding: { mode: 'independent', cwd: '/projects/second' }, createdAt: new Date().toISOString() },
    ],
    tiles: ['claude', 'codex'].map((sessionId, index) => ({ sessionId, x: index * 6, y: 0, w: 6, h: 14, minW: 3, minH: 10 })),
  };
}
function run(storage: WorkspaceStorage) {
  const reference = { sessionId: 'codex', runId: randomUUID(), pid: 12345, engine: 'codex' as const, cwd: '/projects/second' };
  storage.beginRun(reference, { engine: 'codex', model: 'gpt-5.3-codex', reasoningEffort: 'high' });
  return reference.runId;
}
afterEach(() => {
  databases.splice(0).forEach((database) => database.close());
  directories.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

describe('a workspace saved with Gemini (1.19, 1.20)', () => {
  it('loads a Gemini channel as it is, and from 1.39 a Gemini chat with a tile too (up to 1.38 it was taken for 1.20’s seat and dropped)', () => {
    const { root, storage } = open(); storage.close(); databases.splice(databases.indexOf(storage), 1);
    const at = new Date().toISOString();
    const gemini = { version: 1, rootDirectory: '/projects/root', layoutMode: 'columns', focusedSessionId: null, sessions: [{ id: 'gem', title: 'Gemini', config: { engine: 'gemini', model: 'gemini-4-argon-high' }, binding: { mode: 'workspace' }, createdAt: at }], tiles: [{ sessionId: 'gem', x: 0, y: 0, w: 12, h: 12, minW: 3, minH: 10 }] };
    const database = new DatabaseSync(path.join(root, 'storage.db')); database.prepare('INSERT INTO workspace(id,snapshot) VALUES(1,?)').run(JSON.stringify(gemini)); database.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened);
    expect(reopened.loadMigrated()).toEqual({ workspace: gemini, removedChannels: 0, rootDirectory: '/projects/root' });
    const seat = { ...gemini, sessions: [{ ...gemini.sessions[0], config: { ...gemini.sessions[0].config, chat: true } }] };
    const again = new DatabaseSync(path.join(root, 'storage.db')); again.prepare('UPDATE workspace SET snapshot=? WHERE id=1').run(JSON.stringify(seat)); again.close();
    // A read is kept (loadMigrated caches it), so the changed row is read by a storage opened again.
    reopened.close(); databases.splice(databases.indexOf(reopened), 1); const seated = new WorkspaceStorage(root); databases.push(seated);
    expect(seated.loadMigrated()).toEqual({ workspace: seat, removedChannels: 0, rootDirectory: '/projects/root' });
  });
});

describe('local workspace storage', () => {
  it('restores exact settings and resized layout from a reopened SQLite database', () => {
    const { root, storage } = open();
    expect(storage.load()).toBeNull();
    const snapshot = workspace();
    snapshot.focusedSessionId = 'codex';
    storage.save(snapshot); storage.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened);
    expect(reopened.load()).toEqual(snapshot);
    expect(readFileSync(path.join(root, 'storage.db')).subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('rejects live PIDs, duplicate/missing tiles, overlaps and traversal log references without replacing data', () => {
    const { storage } = open(); const snapshot = workspace(); storage.save(snapshot);
    expect(() => storage.save({ ...snapshot, sessions: snapshot.sessions.map((item) => ({ ...item, pid: 42 })) })).toThrow();
    expect(() => storage.save({ ...snapshot, tiles: [snapshot.tiles[0], snapshot.tiles[0]] })).toThrow();
    expect(() => storage.save({ ...snapshot, tiles: snapshot.tiles.map((tile) => ({ ...tile, x: 0 })) })).toThrow();
    expect(() => storage.readLog({ runId: '../../other' })).toThrow();
    expect(() => storage.readLog({ runId: randomUUID(), path: '/etc/passwd' })).toThrow();
    expect(storage.load()).toEqual(snapshot);
  });

  it('answers repeated reads from what was last read or saved, without parsing the row again', () => {
    const { root, storage } = open(); const snapshot = workspace(); storage.save(snapshot); storage.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened); const parse = vi.spyOn(JSON, 'parse');
    try {
      const first = reopened.load(); expect(first).toEqual(snapshot); expect(parse).toHaveBeenCalledTimes(1);
      expect(reopened.load()).toBe(first); expect(parse).toHaveBeenCalledTimes(1);
      const changed = { ...snapshot, focusedSessionId: 'claude' }; reopened.save(changed);
      expect(reopened.load()).toEqual(changed); expect(() => reopened.save({ ...changed, tiles: [] })).toThrow(); expect(reopened.load()).toEqual(changed);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally { parse.mockRestore(); }
    reopened.close(); const fresh = new WorkspaceStorage(root); databases.push(fresh); expect(fresh.load()).toEqual({ ...snapshot, focusedSessionId: 'claude' });
  });

  it('preserves unreadable settings and rejects future database versions', () => {
    const { root, storage } = open(); storage.close();
    const db = new DatabaseSync(path.join(root, 'storage.db'));
    db.prepare('INSERT INTO workspace(id,snapshot) VALUES(1,?)').run('{bad json'); db.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened);
    expect(() => reopened.load()).toThrow('Existing data was preserved'); reopened.close();
    const check = new DatabaseSync(path.join(root, 'storage.db'));
    expect(check.prepare('SELECT snapshot FROM workspace').get()?.snapshot).toBe('{bad json');
    check.exec('PRAGMA user_version=99'); check.close();
    expect(() => new WorkspaceStorage(root)).toThrow('newer version');
  });

  it('flushes ANSI output and split emoji on exit, and distinguishes interrupted runs after restart', () => {
    const { root, storage } = open(); const ended = run(storage);
    storage.append(ended, '\x1b[32mREADY\x1b[0m\n\ud83d');
    storage.history(); // Force a flush at a chunk boundary.
    storage.append(ended, '\ude80 final output'); storage.endRun(ended, 7);
    expect(storage.readLog({ runId: ended }).text).toBe('READY\n🚀 final output');
    const interrupted = run(storage); storage.append(interrupted, 'unfinished run'); storage.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened);
    const history = reopened.history();
    expect(history.find((item) => item.runId === ended)).toMatchObject({ status: 'completed', exitCode: 7, config: { reasoningEffort: 'high' } });
    expect(history.find((item) => item.runId === interrupted)).toMatchObject({ status: 'interrupted', exitCode: null });
    expect(reopened.readLog({ runId: interrupted }).text).toBe('unfinished run');
    expect(history.every((item) => !('pid' in item))).toBe(true);
  });

  // Before, a run the background runner kept stayed Interrupted after a restart, and its later output and exit were dropped.
  it('goes on saving a run taken up again after a restart, and records its exit', () => {
    const { root, storage } = open(); const config = { engine: 'codex' as const, model: 'gpt-5.3-codex', reasoningEffort: 'high' as const };
    const kept = { sessionId: 'codex', runId: randomUUID(), pid: 1, engine: 'codex' as const, cwd: '/projects/second' };
    storage.beginRun(kept, config); storage.append(kept.runId, 'before the restart\n');
    // Still open (a quit the person cancelled): nothing is opened twice or written over.
    expect(Date.parse(storage.runStartedAt(kept.runId)!)).toBeLessThanOrEqual(Date.now()); expect(storage.runStartedAt('unknown')).toBeNull();
    storage.resumeRun(kept, config); storage.append(kept.runId, 'same launch\n'); storage.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened);
    expect(reopened.history().find((item) => item.runId === kept.runId)).toMatchObject({ status: 'interrupted' });
    reopened.resumeRun({ ...kept, pid: 2 }, config); reopened.append(kept.runId, 'after the restart');
    expect(reopened.history().find((item) => item.runId === kept.runId)).toMatchObject({ status: 'running', endedAt: null, exitCode: null });
    reopened.endRun(kept.runId, 3);
    const ended = reopened.history().filter((item) => item.runId === kept.runId); expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ status: 'completed', exitCode: 3, recordedBytes: Buffer.byteLength('before the restart\nsame launch\nafter the restart'), logTruncated: false });
    expect(reopened.readLog({ runId: kept.runId }).text).toBe('before the restart\nsame launch\nafter the restart');
  });
  it('keeps the size limit and the newest output of a taken-up run that was already past the start of its log', () => {
    const { root, storage } = open({ maxLogBytes: 1000 }); const config = { engine: 'codex' as const, model: 'gpt-5.3-codex', reasoningEffort: 'high' as const };
    const kept = { sessionId: 'codex', runId: randomUUID(), pid: 1, engine: 'codex' as const, cwd: '/projects/second' };
    storage.beginRun(kept, config); storage.append(kept.runId, 'START' + 'x'.repeat(595)); storage.history();
    for (let i = 0; i < 6; i++) { storage.append(kept.runId, `early ${i} ` + 'y'.repeat(40) + '\n'); storage.history(); }
    storage.close();
    const reopened = new WorkspaceStorage(root, undefined, { maxLogBytes: 1000 }); databases.push(reopened); reopened.resumeRun(kept, config);
    // The newest segment is appended to, not emptied: what was saved just before the restart still leads into what follows.
    reopened.append(kept.runId, 'RESUMED\n'); reopened.history();
    expect(reopened.readLog({ runId: kept.runId }).text).toContain('early 5 ' + 'y'.repeat(40) + '\nRESUMED\n');
    for (let i = 0; i < 40; i++) { reopened.append(kept.runId, `line ${i} ` + 'y'.repeat(40) + '\n'); reopened.history(); }
    reopened.append(kept.runId, 'FINAL'); reopened.endRun(kept.runId, 0);
    const log = reopened.readLog({ runId: kept.runId }); expect(log).toMatchObject({ logTruncated: true, tailOnly: true }); expect(log.text.endsWith('line 39 ' + 'y'.repeat(40) + '\nFINAL')).toBe(true);
    const files = readdirSync(path.join(root, 'logs')).filter((name) => name.startsWith(kept.runId)); const saved = files.reduce((sum, name) => sum + statSync(path.join(root, 'logs', name)).size, 0);
    expect(statSync(path.join(root, 'logs', `${kept.runId}.log`)).size).toBe(600); expect(saved).toBeLessThanOrEqual(1000);
    expect(reopened.history().find((item) => item.runId === kept.runId)).toMatchObject({ status: 'completed', recordedBytes: saved });
  });
  it('records a taken-up run afresh when its row was pruned at the restart', () => {
    const { root, storage } = open(); const config = { engine: 'codex' as const, model: 'gpt-5.3-codex', reasoningEffort: 'high' as const };
    const kept = { sessionId: 'codex', runId: randomUUID(), pid: 1, engine: 'codex' as const, cwd: '/projects/second' };
    storage.beginRun(kept, config); storage.append(kept.runId, 'old'); storage.close();
    // No ended run is kept at this launch, so the run (ended, as far as the restart knows) goes with its log.
    const reopened = new WorkspaceStorage(root, undefined, { maxCompletedRuns: 0 }); databases.push(reopened);
    expect(reopened.history()).toEqual([]);
    reopened.resumeRun(kept, config); reopened.append(kept.runId, 'new');
    expect(reopened.history().map((item) => item.status)).toEqual(['running']); expect(reopened.readLog({ runId: kept.runId }).text).toBe('new');
  });

  it('bounds UTF-8 logs without cutting a character and preserves active runs during retention', () => {
    const { storage } = open({ maxLogBytes: 10, maxCompletedRuns: 1 });
    const active = run(storage); storage.append(active, 'active');
    // The start keeps 6 bytes and the newest output 2: the emoji does not fit whole, so it is dropped, not cut.
    const first = run(storage); storage.append(first, 'abcdef🚀more'); storage.endRun(first, 0);
    expect(storage.readLog({ runId: first })).toMatchObject({ text: 're', logTruncated: true });
    const second = run(storage); storage.append(second, 'newest'); storage.endRun(second, 0);
    expect(storage.history().map((item) => item.runId).sort()).toEqual([active, second].sort());
    expect(() => storage.readLog({ runId: first })).toThrow('no longer available');
    expect(storage.readLog({ runId: active }).text).toBe('active');
  });

  it('skips an old log it cannot delete, instead of turning storage off for the launch', () => {
    const { root, storage } = open(); const snapshot = workspace(); storage.save(snapshot);
    const old = run(storage); storage.append(old, 'old'); storage.endRun(old, 0); storage.close(); databases.splice(databases.indexOf(storage), 1);
    // The log is something that cannot be unlinked (a folder stands in for a locked file).
    const log = path.join(root, 'logs', `${old}.log`); rmSync(log); mkdirSync(log);
    const reopened = new WorkspaceStorage(root, undefined, { maxCompletedRuns: 0 }); databases.push(reopened);
    expect(reopened.load()).toEqual(snapshot);
    // Kept, with its record, to be tried again later.
    expect(reopened.history().map((item) => item.runId)).toEqual([old]);
  });

  it('keeps the newest output of a long run, not only its first megabytes, within the per-run limit', () => {
    const { root, storage } = open({ maxLogBytes: 1000 }); const id = run(storage);
    storage.append(id, 'START' + 'x'.repeat(595)); storage.history();
    for (let i = 0; i < 40; i++) { storage.append(id, `line ${i} ` + 'y'.repeat(40) + '\n'); storage.history(); }
    storage.append(id, 'FINAL'); storage.endRun(id, 1);
    const log = storage.readLog({ runId: id });
    expect(log).toMatchObject({ logTruncated: true, tailOnly: true }); expect(log.text.endsWith('line 39 ' + 'y'.repeat(40) + '\nFINAL')).toBe(true); expect(log.text).not.toContain('START');
    const saved = readdirSync(path.join(root, 'logs')).filter((name) => name.startsWith(id)).reduce((sum, name) => sum + statSync(path.join(root, 'logs', name)).size, 0);
    expect(saved).toBeLessThanOrEqual(1000); expect(storage.history().find((item) => item.runId === id)?.recordedBytes).toBe(saved);
    // A run that fits reads back whole, start and end together.
    const short = run(storage); storage.append(short, 'a'.repeat(600)); storage.history(); storage.append(short, 'b'.repeat(150)); storage.endRun(short, 0);
    expect(storage.readLog({ runId: short })).toMatchObject({ text: 'a'.repeat(600) + 'b'.repeat(150), logTruncated: false, tailOnly: false });
  });

  it('still reads a run that 1.22.0 or earlier cut off at the limit, which has its start and no tail files', () => {
    const { root, storage } = open(); const id = run(storage); storage.append(id, 'saved before the update'); storage.endRun(id, 0);
    const writer = new DatabaseSync(path.join(root, 'storage.db'));
    try { writer.prepare('UPDATE runs SET logTruncated=1 WHERE runId=?').run(id); } finally { writer.close(); }
    expect(readdirSync(path.join(root, 'logs')).filter((name) => name.startsWith(id))).toEqual([`${id}.log`]);
    expect(storage.readLog({ runId: id })).toMatchObject({ text: 'saved before the update', logTruncated: true });
  });

  it('lists every kept completed run however many channels are running', () => {
    const { storage } = open({ maxCompletedRuns: 1 }); const done = run(storage); storage.endRun(done, 0);
    const running = Array.from({ length: 6 }, () => run(storage));
    expect(storage.history().map((item) => item.runId).sort()).toEqual([done, ...running].sort());
  });

  it('does not commit to the database on each 200 ms output flush', async () => {
    const { root, storage } = open(); const id = run(storage);
    storage.append(id, 'streamed output'); await new Promise((resolve) => setTimeout(resolve, 400));
    expect(readFileSync(path.join(root, 'logs', `${id}.log`), 'utf8')).toBe('streamed output');
    const reader = new DatabaseSync(path.join(root, 'storage.db'), { readOnly: true });
    try { expect(reader.prepare('SELECT recordedBytes FROM runs WHERE runId=?').get(id)?.recordedBytes).toBe(0); } finally { reader.close(); }
    expect(storage.history().find((item) => item.runId === id)?.recordedBytes).toBe(15);
  });

  it('returns only a bounded tail for a large log', () => {
    const { storage } = open(); const id = run(storage);
    storage.append(id, 'x'.repeat(1100000) + '\nFINAL'); storage.endRun(id, 0);
    const log = storage.readLog({ runId: id });
    expect(log.tailOnly).toBe(true);
    expect(log.text.endsWith('\nFINAL')).toBe(true);
    expect(Buffer.byteLength(log.text)).toBeLessThanOrEqual(1024 * 1024);
  });
});

describe('automatic layout backups', () => {
  afterEach(() => { vi.useRealTimers(); });
  const START = Date.UTC(2026, 11, 5, 9, 0, 0);
  const at = (minutes: number) => vi.setSystemTime(START + minutes * 60000);
  const folder = (root: string) => path.join(root, LAYOUT_BACKUP_FOLDER);
  const copies = (root: string) => readdirSync(folder(root)).filter((name) => name.startsWith('workspace-')).sort();
  /** Replaces the saved row with text Trace cannot read as a workspace, and opens the storage again, as a restart would. */
  function breakRow(root: string, storage: WorkspaceStorage) {
    storage.close(); databases.splice(databases.indexOf(storage), 1);
    const database = new DatabaseSync(path.join(root, 'storage.db')); database.prepare('UPDATE workspace SET snapshot=? WHERE id=1').run('{"version":1,"broken'); database.close();
    const reopened = new WorkspaceStorage(root); databases.push(reopened); return reopened;
  }

  it('keeps a copy of the saved row at most every 15 minutes, written whole, and only the newest 48', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at(0);
    const { root, storage } = open(); const snapshot = workspace();
    storage.save(snapshot); at(5); storage.save({ ...snapshot, layoutMode: 'rows' });
    expect(copies(root)).toEqual([`workspace-${START}.json`]);
    // The row as it was saved then (the channels and their layout, nothing else); the row itself holds the later save.
    const reader = new DatabaseSync(path.join(root, 'storage.db'), { readOnly: true }); let row: string;
    try { row = String(reader.prepare('SELECT snapshot FROM workspace WHERE id=1').get()?.snapshot); } finally { reader.close(); }
    const copy = readFileSync(path.join(folder(root), copies(root)[0]), 'utf8'); expect(JSON.parse(copy)).toEqual(snapshot); expect(JSON.parse(row)).toEqual({ ...snapshot, layoutMode: 'rows' });
    at(15); storage.save({ ...snapshot, layoutMode: 'grid' }); expect(copies(root)).toHaveLength(2);
    for (let step = 2; step < 52; step++) { at(step * 15); storage.save(snapshot); }
    const kept = copies(root); expect(kept).toHaveLength(LAYOUT_BACKUPS); expect(kept.at(-1)).toBe(`workspace-${START + 51 * 15 * 60000}.json`); expect(kept[0]).toBe(`workspace-${START + 4 * 15 * 60000}.json`);
    // Written through a temporary file that is renamed: none is left behind.
    expect(readdirSync(folder(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    // A storage opened again knows when the newest copy was taken.
    storage.close(); databases.splice(databases.indexOf(storage), 1); const reopened = new WorkspaceStorage(root); databases.push(reopened);
    at(51 * 15 + 5); reopened.save(snapshot); expect(copies(root)).toEqual(kept);
  });

  it('offers nothing while the saved workspace reads', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at(0);
    const { storage } = open(); storage.save(workspace());
    expect(storage.newestBackup()).toBeNull();
    expect(() => storage.restoreBackup('anything')).toThrow(expect.objectContaining({ code: 'WORKSPACE_READABLE' }));
  });

  it('offers the newest copy that reads when the saved workspace cannot be read, and restores it only as asked, keeping the unreadable row', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at(0);
    const { root, storage } = open(); const first = workspace(); const second = { ...workspace(), layoutMode: 'grid' as const };
    storage.save(first); at(15); storage.save(second); at(30); storage.save({ ...second, layoutMode: 'rows' });
    // The newest copy was damaged too: the one before it is offered.
    writeFileSync(path.join(folder(root), `workspace-${START + 30 * 60000}.json`), '{"not a workspace"');
    const broken = breakRow(root, storage);
    expect(() => broken.loadMigrated()).toThrow(expect.objectContaining({ code: 'INVALID_SAVED_WORKSPACE' }));
    const offered = broken.newestBackup();
    expect(offered).toMatchObject({ savedAt: new Date(START + 15 * 60000).toISOString(), channels: 2 });
    // Nothing changes until it is restored; a file that is not the one offered is refused.
    expect(() => broken.loadMigrated()).toThrow();
    expect(() => broken.restoreBackup(path.join(folder(root), `workspace-${START}.json`))).toThrow(expect.objectContaining({ code: 'LAYOUT_BACKUP_CHANGED' }));
    broken.restoreBackup(offered!.file);
    expect(broken.load()).toEqual(second);
    const aside = readdirSync(folder(root)).filter((name) => name.startsWith('unreadable-'));
    expect(aside).toHaveLength(1); expect(readFileSync(path.join(folder(root), aside[0]), 'utf8')).toBe('{"version":1,"broken');
    expect(broken.newestBackup()).toBeNull();
  });

  it('offers nothing when no copy reads', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); at(0);
    const { root, storage } = open(); storage.save(workspace());
    writeFileSync(path.join(folder(root), copies(root)[0]), 'garbage');
    expect(breakRow(root, storage).newestBackup()).toBeNull();
  });
});

describe('side chats', () => {
  it('are named by their runs, which are their copies\' conversation ids, apart from every other run', () => {
    const { storage } = open(); run(storage);
    const side = { sessionId: 'side-1', runId: randomUUID(), pid: 1, engine: 'claude' as const, cwd: '/projects/root' };
    storage.beginRun(side, { engine: 'claude', chat: true, forkOf: randomUUID(), model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } });
    expect(storage.sideRuns()).toEqual([side.runId]);
  });
  it('stay known after their runs are pruned, and take no history slot', () => {
    const { root, storage } = open({ maxCompletedRuns: 1 }); const done = run(storage); storage.endRun(done, 0);
    const side = { sessionId: 'side-1', runId: randomUUID(), pid: 1, engine: 'claude' as const, cwd: '/projects/root' };
    storage.beginRun(side, { engine: 'claude', chat: true, forkOf: randomUUID(), model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }); storage.endRun(side.runId, 0);
    // Opened again (pruning runs then): the side chat's run is gone, its id is still known, and the one real run is kept.
    storage.close(); databases.splice(databases.indexOf(storage), 1); const reopened = new WorkspaceStorage(root, undefined, { maxCompletedRuns: 1 }); databases.push(reopened);
    expect(reopened.history().map((item) => item.runId)).toEqual([done]); expect(reopened.sideRuns()).toEqual([side.runId]);
  });
  it('know a Codex copy by the thread it names (thread/fork gives it an id of its own), and take no history slot', () => {
    const { root, storage } = open({ maxCompletedRuns: 1 }); const done = run(storage); storage.endRun(done, 0);
    const side = { sessionId: 'side-2', runId: randomUUID(), pid: 1, engine: 'codex' as const, cwd: '/projects/root' }; const copy = randomUUID();
    storage.beginRun(side, { engine: 'codex', chat: true, forkOf: randomUUID(), model: '', reasoningEffort: null }); storage.sideConversation(copy); storage.sideConversation(copy); storage.endRun(side.runId, 0);
    expect(storage.sideRuns()).toEqual([copy]);
    storage.close(); databases.splice(databases.indexOf(storage), 1); const reopened = new WorkspaceStorage(root, undefined, { maxCompletedRuns: 1 }); databases.push(reopened);
    expect(reopened.history().map((item) => item.runId)).toEqual([done]); expect(reopened.sideRuns()).toContain(copy);
  });
});
