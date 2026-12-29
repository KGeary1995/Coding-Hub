import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Backups, RESTORE_TRIES, activateRestore, resolveStorageRoot } from './backups';
import { RemoteServer, type RemoteHost } from '../remote/remote-server';
import { ClaudeProfiles } from '../cli/claude-profiles';
import { NativeSessions } from './native-sessions';
import { Tasks, scopesOverlap, matchesScope, taskPrompt } from './tasks';
import { execFileSync } from 'node:child_process';
import { Verification } from './verification';
import { repositoryState } from './repository-state';
import { movedTask } from '../../../src/state/task-move';
import { SIGNAL_INSTRUCTION } from '../../../shared/task-signal';
import { Experiments } from './experiments';
import { DeviceSync, SYNC_FOLDER } from '../hub/device-sync';
import { RulesService } from '../hub/rules';
import { DEFAULT_PREFERENCES, type HubPreferences } from '../../../shared/hub';
import type { Experiment, ExperimentsData, Trial } from '../../../shared/workbench';
/** Real Git commands and checks that run real programs (eight noisy steps in one test): a busy Windows runner can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
function fixture() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-enterprise-')); roots.push(root); return root; }
describe('backup and restore integrity', () => {
  it('snapshots SQLite with WAL data, excludes credentials, and activates a separate restored copy', async () => {
    const root = fixture(); const profile = path.join(root, 'profile'); const active = path.join(root, 'data'); fs.mkdirSync(active);
    const db = new DatabaseSync(path.join(active, 'storage.db')); db.exec('PRAGMA journal_mode=WAL; CREATE TABLE records(value TEXT); INSERT INTO records VALUES(\'preserved\');');
    fs.mkdirSync(path.join(active, 'claude-profiles'), { recursive: true }); fs.writeFileSync(path.join(active, 'claude-profiles/profiles.json'), '[]'); fs.mkdirSync(path.join(active, 'claude-profiles/private')); fs.writeFileSync(path.join(active, 'claude-profiles/private/.credentials.json'), 'NEVER EXPORT');
    const service = new Backups(active, active, profile, '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    try { const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; expect(created.record.files).toBe(2);
      const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any; expect(restored.restoredPath).not.toBe(active); expect(resolveStorageRoot(active, profile)).toBe(restored.restoredPath);
      const read = new DatabaseSync(path.join(restored.restoredPath, 'storage.db')); try { expect(read.prepare('SELECT value FROM records').get()?.value).toBe('preserved'); } finally { read.close(); }
      expect(fs.existsSync(path.join(restored.restoredPath, 'claude-profiles/private/.credentials.json'))).toBe(false); expect(fs.readFileSync(path.join(active, 'claude-profiles/private/.credentials.json'), 'utf8')).toBe('NEVER EXPORT');
    } finally { db.close(); }
  });
  it('restored rules from a backup made before the approval record wait for one approval; a newer backup keeps its own', async () => {
    for (const older of [true, false]) {
      const root = fixture(); const profile = path.join(root, 'profile'); const active = path.join(root, 'data'); fs.mkdirSync(active);
      const rules = new RulesService(active); rules.save('Backed up rules', rules.read([]).revision, []); if (older) fs.rmSync(path.join(active, 'shared-rules-approved.json'));
      const service = new Backups(active, active, profile, '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
      const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
      const back = new RulesService(restored.restoredPath); expect(back.read([]).content).toBe('Backed up rules');
      if (older) { expect(back.read([]).pending).toEqual({ from: 'a restored backup', at: '' }); expect(back.approve(back.read([]).revision).pending).toBeUndefined(); }
      else expect(back.read([]).pending).toBeUndefined();
      // The update migration is unchanged: the same rules without a record, not restored, count as made here.
      if (older) expect(rules.read([]).pending).toBeUndefined();
    }
  });
  it('rebases app-managed paths in restored SQLite while preserving external repositories', async () => {
    const root = fixture(); const active = path.join(root, 'data'); fs.mkdirSync(active); const report = path.join(active, 'coaching/reports/report');
    const db = new DatabaseSync(path.join(active, 'storage.db')); db.exec('CREATE TABLE workspace(id INTEGER PRIMARY KEY,snapshot TEXT); CREATE TABLE runs(runId TEXT,cwd TEXT);');
    const profileResume = { binding: { mode: 'independent', cwd: root }, config: { engine: 'claude', accountProfileId: 'work', resumeId: '11111111-2222-4333-8444-555555555555' } };
    const defaultResume = { binding: { mode: 'independent', cwd: root }, config: { engine: 'claude', resumeId: '11111111-2222-4333-8444-666666666666' } };
    db.prepare('INSERT INTO workspace VALUES(1,?)').run(JSON.stringify({ rootDirectory: root, sessions: [{ binding: { mode: 'independent', cwd: report } }, profileResume, defaultResume] }));
    db.prepare('INSERT INTO runs VALUES(?,?)').run('recorded', report);
    const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    try {
      const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
      const read = new DatabaseSync(path.join(restored.restoredPath, 'storage.db'));
      try { const workspace = JSON.parse(String(read.prepare('SELECT snapshot FROM workspace').get()?.snapshot)); expect(workspace.rootDirectory).toBe(root); expect(workspace.sessions[0].binding.cwd).toBe(path.join(restored.restoredPath, 'coaching/reports/report')); expect(read.prepare('SELECT cwd FROM runs').get()?.cwd).toBe(workspace.sessions[0].binding.cwd);
        // A named profile's conversations are not in backups, so its channel starts afresh; the default account's still resumes.
        expect(workspace.sessions[1].config).toEqual({ engine: 'claude', accountProfileId: 'work' }); expect(workspace.sessions[2].config.resumeId).toBe(defaultResume.config.resumeId); } finally { read.close(); }
      expect(db.prepare('SELECT cwd FROM runs').get()?.cwd).toBe(report);
    } finally { db.close(); }
  });
  it('keeps managed worktree paths pointing at the live checkouts after a restore', async () => {
    const root = fixture(); const active = path.join(root, 'data'); fs.mkdirSync(active); const tree = path.join(active, 'worktrees', randomUUID());
    fs.writeFileSync(path.join(active, 'worktrees.json'), JSON.stringify([{ id: path.basename(tree), repository: path.join(root, 'repo'), directory: tree, branch: 'coding-hub/x', createdAt: new Date().toISOString() }]));
    const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
    expect(JSON.parse(fs.readFileSync(path.join(restored.restoredPath, 'worktrees.json'), 'utf8'))[0].directory).toBe(tree);
  });
  it('rejects tampered content and path traversal before activating a restore', async () => {
    const root = fixture(); const file = path.join(root, 'bad.gz'); const profile = path.join(root, 'profile'); const bytes = Buffer.from('bad');
    const manifest = { version: 1, record: { id: randomUUID(), createdAt: new Date().toISOString(), appVersion: '1.6.0', files: 1, bytes: bytes.length, includesLogs: false }, entries: [{ path: '../outside', hash: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('base64') }] };
    fs.writeFileSync(file, gzipSync(JSON.stringify(manifest)));
    const service = new Backups(root, root, profile, '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => file, confirmRestore: async () => true });
    await expect(service.execute({ action: 'backup-import' })).rejects.toMatchObject({ code: 'BACKUP_PATH' }); expect(resolveStorageRoot(root, profile)).toBe(root); expect(fs.existsSync(path.join(profile, 'storage-location.json'))).toBe(false);
    manifest.entries[0].path = 'preferences.json'; manifest.entries[0].hash = '0'.repeat(64); fs.writeFileSync(file, gzipSync(JSON.stringify(manifest)));
    await expect(service.execute({ action: 'backup-import' })).rejects.toMatchObject({ code: 'BACKUP_HASH' });
  });
  it('backs up a usage database over 16 MiB, and names a plain file that is too large', async () => {
    const root = fixture(); const active = path.join(root, 'data'); fs.mkdirSync(path.join(active, 'telemetry'), { recursive: true });
    const db = new DatabaseSync(path.join(active, 'telemetry/usage.db')); db.exec('CREATE TABLE usage(value BLOB)'); db.prepare('INSERT INTO usage VALUES(?)').run(randomBytes(17 * 1024 * 1024)); db.close();
    const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; expect(created.record.bytes).toBeGreaterThan(17 * 1024 * 1024);
    const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any; expect(fs.statSync(path.join(restored.restoredPath, 'telemetry/usage.db')).size).toBeGreaterThan(17 * 1024 * 1024);
    fs.mkdirSync(path.join(active, 'memory')); fs.writeFileSync(path.join(active, 'memory/huge.json'), Buffer.alloc(17 * 1024 * 1024));
    await expect(service.execute({ action: 'backup-create', includeLogs: false })).rejects.toThrow('memory/huge.json');
  }, 60000);
  it('keeps this computer’s identity, phones and linked computers through a restore, and never puts them in a backup', async () => {
    const root = fixture(); const active = path.join(root, 'data'); fs.mkdirSync(active); const machine = JSON.stringify({ id: randomUUID(), name: 'Desk' });
    fs.writeFileSync(path.join(active, 'machine.json'), machine); fs.writeFileSync(path.join(active, 'memory-key.json'), '{}'); fs.writeFileSync(path.join(active, 'remote-devices.json'), '[]'); fs.writeFileSync(path.join(active, 'cloud-sessions.json'), '{"sessions":[]}'); fs.writeFileSync(path.join(active, 'linked-computers.json'), '[]'); fs.writeFileSync(path.join(active, 'remote-unlinked.json'), '[]'); fs.writeFileSync(path.join(active, 'linked-unlinking.json'), '[]'); fs.writeFileSync(path.join(active, 'linked-hidden.json'), '[]'); fs.writeFileSync(path.join(active, 'linked-revocations.json'), '{}'); fs.writeFileSync(path.join(active, 'remote-removed-phones.json'), '[]'); fs.writeFileSync(path.join(active, 'device-sync.json'), '{}'); fs.writeFileSync(path.join(active, 'preferences.json'), '{}');
    const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; expect(created.record.files).toBe(1);
    fs.writeFileSync(path.join(active, 'remote.json'), JSON.stringify({ enabled: true }));
    const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
    // Nothing of this computer's is copied while Trace still runs on the old folder; it moves over at the next start.
    expect(fs.existsSync(path.join(restored.restoredPath, 'machine.json'))).toBe(false);
    expect(resolveStorageRoot(active, path.join(root, 'profile'))).toBe(restored.restoredPath); expect(activateRestore(active, path.join(root, 'profile'), restored.restoredPath)).toEqual({ left: [], retry: false });
    expect(fs.existsSync(path.join(active, 'machine.json'))).toBe(false); expect(JSON.parse(fs.readFileSync(path.join(root, 'profile', 'storage-location.json'), 'utf8'))).toEqual({ base: active, directory: restored.restoredPath });
    expect(fs.readFileSync(path.join(restored.restoredPath, 'machine.json'), 'utf8')).toBe(machine); expect(JSON.parse(fs.readFileSync(path.join(restored.restoredPath, 'remote.json'), 'utf8'))).toEqual({ enabled: true });
    expect(fs.existsSync(path.join(restored.restoredPath, 'linked-computers.json'))).toBe(true); expect(fs.existsSync(path.join(restored.restoredPath, 'remote-devices.json'))).toBe(true);
    // The key of the encrypted notes on Google Drive stays here, in no backup (one file above). Keys this computer still owes an unlink or a linked computer a revocation, and phones removed here, stay this computer's; the sync baseline belongs to the old data, not this computer.
    for (const name of ['memory-key.json', 'remote-unlinked.json', 'linked-unlinking.json', 'linked-hidden.json', 'linked-revocations.json', 'remote-removed-phones.json', /* Kept online, and listed only here. */ 'cloud-sessions.json']) expect(fs.existsSync(path.join(restored.restoredPath, name)), name).toBe(true); expect(fs.existsSync(path.join(restored.restoredPath, 'device-sync.json'))).toBe(false);
  });
  describe('device changes while a restore waits for the restart', () => {
    const phone = randomUUID(); const other = randomUUID(); const computer = randomUUID(); const passedOn = randomUUID();
    const host = { sessions: () => [], running: () => [], write: () => {} } as unknown as RemoteHost;
    /** Two phones (one may run channels), a linked computer and a phone it passed on; a computer this one linked to. */
    const setUp = () => {
      const root = fixture(); const active = path.join(root, 'data'); const profile = path.join(root, 'profile'); fs.mkdirSync(active); fs.writeFileSync(path.join(active, 'preferences.json'), '{}');
      const device = (id: string, name: string, extra: object = {}) => ({ id, name, tokenHash: 'a'.repeat(64), createdAt: new Date().toISOString(), lastSeen: null, ...extra });
      fs.writeFileSync(path.join(active, 'remote-devices.json'), JSON.stringify([device(phone, 'Phone', { canRun: true }), device(other, 'Tablet'), device(computer, 'Laptop', { kind: 'computer', machineId: randomUUID() }), device(passedOn, 'Laptop phone', { relayKey: `${computer}:k` })]));
      fs.writeFileSync(path.join(active, 'linked-computers.json'), JSON.stringify([{ id: 'desk' }])); fs.writeFileSync(path.join(active, 'linked-revocations.json'), '{}');
      return { root, active, profile, remote: new RemoteServer(active, host, 0) };
    };
    /** Backs up, restores (`during` runs while the restore asks to confirm), runs `after`, then starts on the restored data. */
    const restore = async (active: string, profile: string, during: () => void, after: () => void = () => {}) => {
      const service = new Backups(active, active, profile, '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => { during(); return true; } });
      const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any; after();
      const next = resolveStorageRoot(active, profile); expect(next).toBe(restored.restoredPath); return { next, activation: activateRestore(active, profile, next) };
    };
    const listed = (root: string) => new RemoteServer(root, host, 0).status().devices.map((item) => ({ id: item.id, canRun: item.canRun }));
    it('a phone removed during the confirmation stays removed, and a later start moves nothing again', async () => {
      const { active, profile, remote } = setUp(); fs.writeFileSync(path.join(active, 'connector-preview'), ''); const { next, activation } = await restore(active, profile, () => remote.revoke(phone));
      // What turns the Trace connector on for this computer goes with its settings (they alone would leave it stopped).
      expect(fs.existsSync(path.join(next, 'connector-preview'))).toBe(true);
      expect(activation).toEqual({ left: [], retry: false }); expect(listed(next).map((item) => item.id)).toEqual([other, computer, passedOn]);
      // The old folder keeps no pairing to come back from, and a second start does not take one written there since.
      expect(fs.existsSync(path.join(active, 'remote-devices.json'))).toBe(false); expect(listed(active)).toEqual([]);
      fs.copyFileSync(path.join(next, 'remote-devices.json'), path.join(active, 'remote-devices.json')); new RemoteServer(next, host, 0).revoke(other);
      expect(activateRestore(active, profile, next)).toEqual({ left: [], retry: false }); expect(listed(next).map((item) => item.id)).toEqual([computer, passedOn]);
    });
    it('a phone removed after the confirmation, before the restart, stays removed', async () => {
      const { active, profile, remote } = setUp(); const { next } = await restore(active, profile, () => {}, () => remote.revoke(phone));
      expect(listed(next).map((item) => item.id)).not.toContain(phone);
    });
    it('a phone no longer allowed to run channels stays watch-only', async () => {
      const { active, profile, remote } = setUp(); const { next } = await restore(active, profile, () => {}, () => remote.setCanRun(phone, false));
      expect(listed(next).find((item) => item.id === phone)).toEqual({ id: phone, canRun: false });
    });
    it('a linked computer removed (with the phone it passed on) and a computer unlinked stay so', async () => {
      const { active, profile, remote } = setUp();
      const { next } = await restore(active, profile, () => remote.revoke(computer), () => { fs.writeFileSync(path.join(active, 'linked-computers.json'), '[]'); fs.writeFileSync(path.join(active, 'linked-revocations.json'), JSON.stringify({ desk: 'owed' })); });
      expect(listed(next).map((item) => item.id)).toEqual([phone, other]);
      expect(JSON.parse(fs.readFileSync(path.join(next, 'linked-computers.json'), 'utf8'))).toEqual([]); expect(JSON.parse(fs.readFileSync(path.join(next, 'linked-revocations.json'), 'utf8'))).toEqual({ desk: 'owed' });
    });
    /** The old folder's device list held: `times` failed moves (Infinity: always), and a copy that fails too unless `copies`. */
    const held = (active: string, times: number, copies = false) => {
      const rename = fs.renameSync; const copy = fs.copyFileSync; const source = path.join(active, 'remote-devices.json'); let failures = 0;
      const renames = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (String(from) === source && failures++ < times) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); rename(from, to); });
      const copied = vi.spyOn(fs, 'copyFileSync').mockImplementation((from, to, mode) => { if (String(from) === source && !copies) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); copy(from, to, mode); });
      return () => { renames.mockRestore(); copied.mockRestore(); };
    };
    const pointer = (profile: string) => JSON.parse(fs.readFileSync(path.join(profile, 'storage-location.json'), 'utf8'));
    it('moves a file held for a moment on a second try', async () => {
      const { active, profile, remote } = setUp(); const release = held(active, 2);
      try { const { next, activation } = await restore(active, profile, () => remote.revoke(phone)); expect(activation).toEqual({ left: [], retry: false }); expect(listed(next).map((item) => item.id)).toEqual([other, computer, passedOn]); expect(pointer(profile).machineFrom).toBeUndefined(); } finally { release(); }
    });
    it('copies a file it cannot move, as the old Trace left it, and removes it there', async () => {
      const { active, profile, remote } = setUp(); const release = held(active, Infinity, true);
      try { const { next, activation } = await restore(active, profile, () => {}, () => remote.setCanRun(phone, false)); expect(activation).toEqual({ left: [], retry: false }); expect(listed(next).find((item) => item.id === phone)).toEqual({ id: phone, canRun: false }); } finally { release(); }
      expect(fs.existsSync(path.join(active, 'remote-devices.json'))).toBe(false);
    });
    it('takes a file still held at the first start at the next one, never an older copy meanwhile', async () => {
      const { active, profile, remote } = setUp(); const release = held(active, Infinity); let next = '';
      try { const restored = await restore(active, profile, () => remote.revoke(phone)); next = restored.next; expect(restored.activation).toEqual({ left: ['remote-devices.json'], retry: true }); expect(listed(next)).toEqual([]); expect(fs.existsSync(path.join(next, 'linked-computers.json'))).toBe(true); expect(pointer(profile).machineFrom).toBe(active); } finally { release(); }
      expect(activateRestore(active, profile, next)).toEqual({ left: [], retry: false }); expect(listed(next).map((item) => item.id)).toEqual([other, computer, passedOn]); expect(pointer(profile).machineFrom).toBeUndefined();
    });
    it('never replaces a file the restored data has since, and stops looking', async () => {
      const { active, profile, remote } = setUp(); const release = held(active, Infinity); let next = '';
      try { next = (await restore(active, profile, () => {})).next; } finally { release(); }
      // Paired on the restored data before the next start (here: an empty list after removing one).
      fs.writeFileSync(path.join(next, 'remote-devices.json'), '[]'); remote.revoke(other);
      expect(activateRestore(active, profile, next)).toEqual({ left: [], retry: false }); expect(listed(next)).toEqual([]); expect(pointer(profile)).toEqual({ base: active, directory: next });
    });
    it('gives up after a few starts, losing the pairing rather than using an older copy, and says so', async () => {
      const { active, profile } = setUp(); const release = held(active, Infinity);
      try { const { next, activation } = await restore(active, profile, () => {}); const results = [activation];
        for (let start = 0; start < RESTORE_TRIES; start++) results.push(activateRestore(active, profile, next));
        expect(results.map((item) => item.retry)).toEqual([...Array(RESTORE_TRIES).fill(true), false]); expect(results.every((item) => item.left.join() === 'remote-devices.json')).toBe(true);
        expect(pointer(profile)).toEqual({ base: active, directory: next }); expect(activateRestore(active, profile, next)).toEqual({ left: [], retry: false }); expect(listed(next)).toEqual([]);
      } finally { release(); }
    });
  });
  it('after a restore, sync neither deletes templates made since the backup nor replaces newer shared rules', async () => {
    const root = fixture(); const drive = path.join(root, 'drive'); fs.mkdirSync(drive);
    const computer = (storage: string) => { fs.mkdirSync(storage, { recursive: true }); let preferences: HubPreferences = { ...DEFAULT_PREFERENCES, prices: [], driveDirectory: drive, syncDevices: true }; const rules = new RulesService(storage); return { rules, sync: new DeviceSync(storage, () => preferences, (next) => { preferences = next; }, rules, () => []) }; };
    const setRules = (rules: RulesService, content: string) => rules.save(content, rules.read([]).revision, []);
    const desk = path.join(root, 'desk'); const a = computer(desk); const b = computer(path.join(root, 'laptop'));
    // The desk's (empty) template list is in the backup, so a restore does not by itself start a new template baseline.
    fs.writeFileSync(path.join(desk, 'project-templates.json'), '[]');
    setRules(a.rules, 'Shared start.'); a.sync.sync(); b.sync.sync(); expect(b.rules.content()).toBe('Shared start.');
    const service = new Backups(desk, desk, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any;
    // After the backup the laptop adds a template and edits the rules, and the desk takes both.
    const id = randomUUID(); const sessions = [randomUUID()];
    const template = { id, name: 'Later', description: '', rules: '', checks: [], createdAt: new Date().toISOString(), workspace: { version: 1, rootDirectory: null, layoutMode: 'columns', focusedSessionId: null, sessions: sessions.map((session) => ({ id: session, title: 'Claude', createdAt: new Date().toISOString(), config: { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, binding: { mode: 'workspace' } })), tiles: sessions.map((sessionId) => ({ sessionId, x: 0, y: 0, w: 6, h: 12, minW: 3, minH: 10 })) } };
    fs.writeFileSync(path.join(root, 'laptop', 'project-templates.json'), JSON.stringify([template])); setRules(b.rules, 'Laptop edit.'); b.sync.sync(); a.sync.sync();
    expect(a.rules.content()).toBe('Laptop edit.'); expect(fs.existsSync(path.join(desk, 'device-sync.json'))).toBe(true);
    const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
    const after = computer(restored.restoredPath); const status = after.sync.sync(); b.sync.sync();
    const shared = path.join(drive, SYNC_FOLDER, 'templates', id + '.json');
    expect(fs.existsSync(shared)).toBe(true); expect(JSON.parse(fs.readFileSync(path.join(root, 'laptop', 'project-templates.json'), 'utf8')).map((item: { id: string }) => item.id)).toEqual([id]);
    expect(JSON.parse(fs.readFileSync(path.join(restored.restoredPath, 'project-templates.json'), 'utf8')).map((item: { id: string }) => item.id)).toEqual([id]);
    expect(status.conflicts).toEqual([expect.objectContaining({ document: 'rules' })]); expect(b.rules.content()).toBe('Laptop edit.'); expect(after.rules.content()).toBe('Shared start.');
  });
  it('deletes a backup, so the 50-backup limit is not a dead end', async () => {
    const root = fixture(); const active = path.join(root, 'data'); fs.mkdirSync(active); fs.writeFileSync(path.join(active, 'preferences.json'), '{}');
    let allow = false; const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true, confirmDelete: async () => allow });
    const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; const file = path.join(active, 'backups', created.record.id + '.hub-backup.gz');
    expect(await service.execute({ action: 'backup-delete', id: created.record.id })).toBeNull(); expect(fs.existsSync(file)).toBe(true);
    allow = true; expect(await service.execute({ action: 'backup-delete', id: created.record.id })).toEqual([]); expect(fs.existsSync(file)).toBe(false);
    await expect(service.execute({ action: 'backup-delete', id: created.record.id })).rejects.toMatchObject({ code: 'BACKUP_MISSING' });
    // With no host confirmation wired, the window alone cannot delete one.
    const unconfirmed = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    const kept = await unconfirmed.execute({ action: 'backup-create', includeLogs: false }) as any;
    await expect(unconfirmed.execute({ action: 'backup-delete', id: kept.record.id })).rejects.toMatchObject({ code: 'BACKUP_DELETE_UNAVAILABLE' }); expect(fs.existsSync(path.join(active, 'backups', kept.record.id + '.hub-backup.gz'))).toBe(true);
  });
  it('copies memory notes the memory server moves to archive/ or removes while the backup reads them', async () => {
    const root = fixture(); const active = path.join(root, 'data'); const project = path.join(active, 'memory', 'proj'); fs.mkdirSync(project, { recursive: true });
    const moved = randomUUID(); const removed = randomUUID(); const kept = randomUUID();
    for (const id of [moved, removed, kept]) fs.writeFileSync(path.join(project, id + '.json'), JSON.stringify({ id }));
    // As MemoryService.makeRoom (another process) would, between the backup listing the folder and reading the file.
    const stat = fs.promises.stat; const raced = new Set<string>();
    const spy = vi.spyOn(fs.promises, 'stat').mockImplementation(async (file, ...rest) => {
      const name = path.basename(String(file), '.json');
      if (path.dirname(String(file)) === project && !raced.has(name)) { raced.add(name); if (name === moved) { fs.mkdirSync(path.join(project, 'archive'), { recursive: true }); fs.renameSync(String(file), path.join(project, 'archive', name + '.json')); } if (name === removed) fs.rmSync(String(file)); }
      return (stat as (...args: unknown[]) => Promise<fs.Stats>)(file, ...rest);
    });
    const service = new Backups(active, active, path.join(root, 'profile'), '1.6.0', { ready: async () => {}, exportFile: async () => null, importFile: async () => null, confirmRestore: async () => true });
    try {
      const created = await service.execute({ action: 'backup-create', includeLogs: false }) as any; expect(created.record.files).toBe(2);
      spy.mockRestore(); const restored = await service.execute({ action: 'backup-restore', id: created.record.id }) as any;
      expect(fs.existsSync(path.join(restored.restoredPath, 'memory/proj/archive', moved + '.json'))).toBe(true); expect(fs.existsSync(path.join(restored.restoredPath, 'memory/proj', kept + '.json'))).toBe(true);
    } finally { spy.mockRestore(); }
  });
});
describe('native history and task scope', () => {
  it('discovers profile conversations without loading full prompts and validates resume identity and directories', async () => {
    const root = fixture(); const profiles = new ClaudeProfiles(root); const account = profiles.create('Work'); const folder = path.join(profiles.directory(account.id), 'projects/project'); fs.mkdirSync(folder, { recursive: true }); const id = randomUUID(); fs.writeFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({ type: 'user', cwd: root, sessionId: id, message: { content: 'Private prompt not listed' } }) + '\n');
    const sessions = new NativeSessions(profiles); const found = (await sessions.list()).find((item) => item.id === id)!; expect(found.profileId).toBe(account.id); expect(JSON.stringify(found)).not.toContain('Private prompt'); expect((await sessions.execute({ action: 'native-resume', key: found.key }) as any).directory).toBe(root); await expect(sessions.execute({ action: 'native-resume', key: 'unknown' })).rejects.toThrow('no longer available');
  });
  it('lists the newest conversations from every CLI, and finds an older one by its id', async () => {
    const root = fixture(); const claude = path.join(root, 'claude'); const codex = path.join(root, 'codex'); vi.stubEnv('CODEX_HOME', codex);
    try {
      const folder = path.join(claude, 'projects', 'project'); fs.mkdirSync(folder, { recursive: true }); const write = (file: string, at: number) => { fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: root }) + '\n'); fs.utimesSync(file, at, at); };
      const ids = Array.from({ length: 520 }, () => randomUUID()); ids.forEach((id, index) => write(path.join(folder, id + '.jsonl'), 1_000_000 + index));
      const newest = ids[0]; write(path.join(folder, newest + '.jsonl'), 3_000_000); const oldest = ids[1];
      const rollouts = path.join(codex, 'sessions', '2026', '10', '26'); fs.mkdirSync(rollouts, { recursive: true }); const thread = randomUUID();
      fs.writeFileSync(path.join(rollouts, `rollout-${thread}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: thread, cwd: root } }) + '\n'); fs.utimesSync(path.join(rollouts, `rollout-${thread}.jsonl`), 2_000_000, 2_000_000);
      const sessions = new NativeSessions(new ClaudeProfiles(root), [], claude); const listed = await sessions.list();
      expect(listed).toHaveLength(500); expect(listed[0].id).toBe(newest); expect(listed[1]).toMatchObject({ id: thread, engine: 'codex' });
      expect(listed.some((item) => item.id === oldest)).toBe(false); expect(sessions.source('claude', oldest)).toBe(path.join(folder, oldest + '.jsonl'));
    } finally { vi.unstubAllEnvs(); }
  });
  it('detects nested overlaps and lets a task be marked done without notes', async () => {
    expect(scopesOverlap(['src/**'], ['src/ui/**'])).toBe(true); expect(scopesOverlap(['src/**'], ['docs/**'])).toBe(false); expect(matchesScope('src/a.ts', ['src/**'])).toBe(true); expect(matchesScope('secret.txt', ['src/**'])).toBe(false);
    const root = fixture(); const verification = new Verification(root, async () => true); const tasks = new Tasks(root, verification);
    await tasks.execute({ action: 'task-save', title: 'Done', directory: root, sessionId: null, scope: ['src/**'], status: 'done', notes: '', verificationId: null });
    await tasks.execute({ action: 'task-remove', id: tasks.list()[0].id }); expect(tasks.list()).toEqual([]);
    const record = await tasks.execute({ action: 'task-save', title: 'Task', directory: root, sessionId: null, scope: ['src/**'], status: 'queued', notes: '', verificationId: null }) as any; expect(tasks.list()[0].id).toBe(record.id);
    // Folder scopes saved before stricter validation (`src/`) stay readable; empty and dot segments are still rejected.
    await tasks.execute({ action: 'task-save', title: 'Folder', directory: root, sessionId: null, scope: ['src/'], status: 'queued', notes: '', verificationId: null }); expect(tasks.list()).toHaveLength(2);
    for (const bad of ['src//a.ts', 'src/./a.ts']) await expect(tasks.execute({ action: 'task-save', title: 'Bad', directory: root, sessionId: null, scope: [bad], status: 'queued', notes: '', verificationId: null })).rejects.toThrow();
    // The task tools' note changes the notes alone, within their limit.
    expect(tasks.setNotes(record.id, 'CH2: done the parser')).toMatchObject({ id: record.id, title: 'Task', scope: ['src/**'], status: 'queued', notes: 'CH2: done the parser' });
    expect(() => tasks.setNotes(record.id, 'x'.repeat(2001))).toThrow(); expect(tasks.list().find((item) => item.id === record.id)?.notes).toBe('CH2: done the parser');
    expect(() => tasks.setNotes(randomUUID(), 'x')).toThrow(/no longer here/);
  });
  it('sends a task as one message, and follows what its agent changes from then on', async () => {
    expect(taskPrompt({ title: 'Add a dark mode switch', details: 'In Settings.\nKeep the current look as default.', scope: ['src/settings/**'] })).toBe('Task: Add a dark mode switch. In Settings. Keep the current look as default. Change only these files or folders: src/settings/**. If the task needs others, ask me first. ' + SIGNAL_INSTRUCTION);
    expect(taskPrompt({ title: 'Fix the footer.', scope: ['**'] })).toBe('Task: Fix the footer. ' + SIGNAL_INSTRUCTION);
    const root = fixture(); const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root });
    git('init'); fs.mkdirSync(path.join(root, 'src')); fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'a'); fs.writeFileSync(path.join(root, 'README.md'), 'r'); git('add', '.'); git('commit', '-m', 'base');
    fs.writeFileSync(path.join(root, 'README.md'), 'already changed before the task');
    const tasks = new Tasks(fixture(), new Verification(fixture(), async () => true)); const session = randomUUID();
    const saved = await tasks.execute({ action: 'task-save', title: 'Settings', directory: root, sessionId: session, scope: ['src/**'], status: 'queued', notes: '', verificationId: null }) as any;
    const sent = await tasks.execute({ action: 'task-send', id: saved.id }) as any; expect(sent.task.status).toBe('active'); expect(sent.prompt).toContain('src/**');
    expect(sent.task.sendId).toMatch(/^t-[0-9a-f]{8}$/); expect(sent.prompt.startsWith(`Task ${sent.task.sendId}: Settings.`)).toBe(true);
    const again = await tasks.execute({ action: 'task-send', id: saved.id }) as any; expect(again.task.sendId).not.toBe(sent.task.sendId); expect(again.prompt).toContain(again.task.sendId);
    // A task saved while a send waits for git status is kept: the send writes back the list as it is then.
    const sending = tasks.execute({ action: 'task-send', id: saved.id });
    const meanwhile = await tasks.execute({ action: 'task-save', title: 'Saved meanwhile', directory: root, sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null }) as any;
    await sending; expect(tasks.list().map((item) => item.id).sort()).toEqual([saved.id, meanwhile.id].sort());
    await tasks.execute({ action: 'task-remove', id: meanwhile.id });
    expect(await tasks.execute({ action: 'task-watch' })).toEqual({ changed: { [saved.id]: [] }, warnings: [] });
    // The agent changes its file, and one outside its task.
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'changed'); fs.writeFileSync(path.join(root, 'package.json'), '{}');
    const watched = await tasks.execute({ action: 'task-watch' }) as any;
    expect(watched.changed[saved.id].sort()).toEqual(['package.json', 'src/a.ts']); expect(watched.warnings).toEqual([{ taskIds: [saved.id], text: "Changed package.json outside this task's files." }]);
    // A second limited task over the same files: both are told.
    const other = await tasks.execute({ action: 'task-save', title: 'Styles', directory: root, sessionId: randomUUID(), scope: ['src/a.ts'], status: 'queued', notes: '', verificationId: null }) as any;
    await tasks.execute({ action: 'task-send', id: other.id }); fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'changed again');
    const both = await tasks.execute({ action: 'task-watch' }) as any;
    expect(both.warnings.some((warning: { taskIds: string[]; text: string }) => warning.taskIds.length === 2 && /same files|src\/a\.ts/.test(warning.text))).toBe(true);
    expect((await tasks.execute({ action: 'task-status', id: saved.id, status: 'review' }) as any).status).toBe('review');
    // A channel that stopped leaves its task in Working, marked; sending it again or moving it by hand clears the mark.
    const stopped = await tasks.execute({ action: 'task-status', id: other.id, status: 'active', outcome: 'stopped' }) as any; expect(stopped).toMatchObject({ status: 'active', outcome: 'stopped' });
    expect((await tasks.execute({ action: 'task-save', id: other.id, title: 'Styles, renamed', directory: root, sessionId: other.sessionId, scope: ['src/a.ts'], status: 'active', notes: '', verificationId: null }) as any).outcome).toBe('stopped');
    expect((await tasks.execute({ action: 'task-send', id: other.id }) as any).task.outcome).toBeUndefined();
    await tasks.execute({ action: 'task-status', id: other.id, status: 'review', outcome: 'quiet' }); expect((await tasks.execute({ action: 'task-status', id: other.id, status: 'done' }) as any).outcome).toBeUndefined();
    // Dropped back to To do, a task no longer counts as sent; the next send gives it a new time and mark.
    const resent = (await tasks.execute({ action: 'task-send', id: other.id }) as any).task; expect(resent.sentAt).toBeTruthy(); expect(resent.sendId).toBeTruthy();
    const dropped = await tasks.execute({ action: 'task-status', id: other.id, status: 'queued' }) as any; expect(dropped.sentAt).toBeUndefined(); expect(dropped.sendId).toBeUndefined(); expect(tasks.list().find((t) => t.id === other.id)!.sentAt).toBeUndefined();
    // A pull request belongs to the task it was opened for, and only a GitHub pull request address is taken; the details give branch and commit.
    await tasks.execute({ action: 'task-pr', id: saved.id, url: 'https://github.com/owner/repo/pull/7' }); await expect(tasks.execute({ action: 'task-pr', id: other.id, url: 'https://example.com/not-a-pr' })).rejects.toBeTruthy();
    const listed = tasks.list(); expect(listed.find((t) => t.id === saved.id)!.pullRequest).toBe('https://github.com/owner/repo/pull/7'); expect(listed.find((t) => t.id === other.id)!.pullRequest).toBeUndefined();
    const detail = await tasks.execute({ action: 'task-detail', id: saved.id }) as any; expect(detail.head).toMatch(/^[0-9a-f]{7,}$/); expect(typeof detail.branch).toBe('string');
    expect((await tasks.execute({ action: 'task-save', id: saved.id, title: 'Settings', directory: root, sessionId: saved.sessionId, scope: ['src/**'], status: 'review', notes: 'kept', verificationId: null }) as any).pullRequest).toBe('https://github.com/owner/repo/pull/7');
  });
  it('sends a task only to a channel working in its project: another project is refused until the channel is back', async () => {
    const repo = () => { const root = fixture(); execFileSync('git', ['init'], { cwd: root }); return root; };
    const app = repo(); const academy = repo(); const plain = fixture(); fs.mkdirSync(path.join(app, 'web'));
    // The channel's folder as the host knows it (its running program's): moved to another project after the task was saved.
    let channel = app; const tasks = new Tasks(fixture(), new Verification(fixture(), async () => true), () => channel); const session = randomUUID();
    const saved = await tasks.execute({ action: 'task-save', title: 'Fix the login', directory: app, sessionId: session, scope: ['src/**'], status: 'queued', notes: '', verificationId: null }) as any;
    for (const elsewhere of [academy, plain]) {
      channel = elsewhere;
      await expect(tasks.execute({ action: 'task-send', id: saved.id })).rejects.toThrow(`Not sent: this task is for ${saved.directory}, but its channel works in ${elsewhere}. Edit the task to choose the channel's folder or another channel, or open the channel in the task's folder.`);
      // Nothing marked: still in To do, never sent.
      expect(tasks.list().find((t) => t.id === saved.id)).toMatchObject({ status: 'queued' }); expect(tasks.list().find((t) => t.id === saved.id)!.sentAt).toBeUndefined();
    }
    // Back in the task's project: sent, and the prompt does not name a folder it already works in.
    channel = app; const sent = await tasks.execute({ action: 'task-send', id: saved.id }) as any; expect(sent.task.status).toBe('active'); expect(sent.prompt).not.toContain('Work in the folder');
    // A folder of the same repository: the task is for app/web, the channel at the top; the prompt names the folder, and the files are relative to it.
    const web = await tasks.execute({ action: 'task-save', title: 'Fix the page', directory: path.join(app, 'web'), sessionId: session, scope: ['src/**'], status: 'queued', notes: '', verificationId: null }) as any;
    const inWeb = await tasks.execute({ action: 'task-send', id: web.id }) as any;
    expect(inWeb.prompt).toContain(`Work in the folder ${web.directory}; the files below are relative to it. Change only these files or folders: src/**.`);
    // A channel gone (not running, nowhere saved) cannot be compared: as before.
    const unknown = new Tasks(fixture(), new Verification(fixture(), async () => true), () => null);
    const loose = await unknown.execute({ action: 'task-save', title: 'Fix it', directory: app, sessionId: session, scope: ['**'], status: 'queued', notes: '', verificationId: null }) as any;
    expect((await unknown.execute({ action: 'task-send', id: loose.id }) as any).task.status).toBe('active');
  });
});
describe('a task moved into a worktree', () => {
  it('lets go of a check from its old folder, which the host would refuse, and says so in its notes', async () => {
    const old = fixture(); const tree = fixture(); const verification = new Verification(fixture(), async () => true); const tasks = new Tasks(fixture(), verification);
    const profile = await verification.execute({ action: 'verification-save', name: 'Check', directory: old, steps: [{ label: 'Pass', tool: 'python', args: ['-c', 'print(1)'] }], timeoutSeconds: 10 }) as any;
    const check = await verification.execute({ action: 'verification-run', id: profile.id }) as any; expect(check.passed).toBe(true);
    const saved = await tasks.execute({ action: 'task-save', title: 'Fix it', directory: old, sessionId: null, scope: ['**'], status: 'queued', notes: 'Earlier note', verificationId: check.id }) as any;
    // What saveTask sends: the host keeps these fields itself.
    const fields = ({ sentAt: _s, baseline: _b, designRef: _d, createdAt: _c, outcome: _o, outcomeNote: _n, pullRequest: _p, sendId: _i, ...rest }: any) => rest;
    const channel = randomUUID();
    await expect(tasks.execute({ action: 'task-save', ...fields({ ...saved, sessionId: channel, directory: tree }) })).rejects.toMatchObject({ code: 'TASK_CHECK' });
    const moved = await tasks.execute({ action: 'task-save', ...fields(movedTask(saved, channel, tree)) }) as any;
    expect(moved).toMatchObject({ id: saved.id, sessionId: channel, verificationId: null, status: 'queued' }); expect(path.resolve(moved.directory)).toBe(path.resolve(tree));
    expect(moved.notes).toContain('Earlier note'); expect(moved.notes).toContain(`the check attached before (${check.id})`);
  });
});
describe('verification and experiment evidence', () => {
  it('deletes a profile and keeps its recorded results, which a task may cite', async () => {
    const root = fixture(); const verification = new Verification(root, async () => true);
    const profile = await verification.execute({ action: 'verification-save', name: 'Check', directory: root, steps: [{ label: 'Pass', tool: 'python', args: ['-c', 'print(1)'] }], timeoutSeconds: 10 }) as any;
    const check = await verification.execute({ action: 'verification-run', id: profile.id }) as any;
    expect(await verification.execute({ action: 'verification-delete', id: profile.id })).toBeNull();
    expect(verification.data().profiles).toHaveLength(0); expect(verification.data().results.map((r) => r.id)).toEqual([check.id]);
    await expect(verification.execute({ action: 'verification-delete', id: profile.id })).rejects.toMatchObject({ code: 'CHECK_PROFILE' });
  });
  it('executes approved argument arrays and saves passing results, while cancelled review runs nothing', async () => {
    const root = fixture(); let approved = false; const verification = new Verification(root, async () => approved);
    const profile = await verification.execute({ action: 'verification-save', name: 'Check', directory: root, steps: [{ label: 'Python assertion', tool: 'python', args: ['-c', 'print("verified")'] }], timeoutSeconds: 5 }) as any;
    expect(await verification.execute({ action: 'verification-run', id: profile.id })).toBeNull(); expect(verification.data().results).toHaveLength(0); approved = true;
    const result = await verification.execute({ action: 'verification-run', id: profile.id }) as any; expect(result.passed).toBe(true); expect(result.steps[0].output).toContain('verified'); expect(verification.data().results).toHaveLength(1);
  });
  it('ends a step when a process it left running holds the output open, so verification is not stuck busy', async () => {
    const root = fixture(); const service = new Verification(root, async () => true);
    // The step starts a background process that shares its output pipes and outlives it by 8 s (so run in a folder that is not cleaned up).
    const code = 'import subprocess,sys; subprocess.Popen([sys.executable,"-c","import time; time.sleep(8)"],stdout=sys.stdout,stderr=sys.stderr); print("done")';
    const profile = await service.execute({ action: 'verification-save', name: 'Leaves a job', directory: os.tmpdir(), steps: [{ label: 'Check', tool: 'python', args: ['-c', code] }], timeoutSeconds: 30 }) as any;
    const started = Date.now(); const result = await service.execute({ action: 'verification-run', id: profile.id }) as any;
    expect(result.passed).toBe(true); expect(result.steps[0].output).toContain('done'); expect(Date.now() - started).toBeLessThan(6500); expect(service.running).toBe(false);
  }, 20000);
  it('does not leave verification stuck when a saved project directory disappears', async () => {
    const root = fixture(); const project = path.join(root, 'project'); fs.mkdirSync(project); const service = new Verification(root, async () => true);
    const profile = await service.execute({ action: 'verification-save', name: 'Missing folder', directory: project, steps: [{ label: 'Check', tool: 'python', args: ['-c', 'print(1)'] }], timeoutSeconds: 5 }) as any;
    fs.rmdirSync(project); await expect(service.execute({ action: 'verification-run', id: profile.id })).rejects.toBeTruthy(); expect(service.running).toBe(false);
  });
  it('records the files a check ran on, and says when they changed since or while it ran', async () => {
    const project = fixture(); const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project });
    git('init'); fs.writeFileSync(path.join(project, 'a.txt'), 'a'); git('add', '.'); git('commit', '-m', 'base');
    const service = new Verification(fixture(), async () => true);
    const quiet = await service.execute({ action: 'verification-save', name: 'Reads only', directory: project, steps: [{ label: 'Check', tool: 'python', args: ['-c', 'print(1)'] }], timeoutSeconds: 10 }) as any;
    const first = await service.execute({ action: 'verification-run', id: quiet.id }) as any; expect(first.tested).toMatchObject({ changedDuring: false });
    expect(await service.execute({ action: 'verification-fresh' })).toEqual({ [first.id]: 'current' });
    fs.writeFileSync(path.join(project, 'a.txt'), 'edited after the check');
    expect(await service.execute({ action: 'verification-fresh' })).toEqual({ [first.id]: 'changed' });
    const writes = await service.execute({ action: 'verification-save', name: 'Writes', directory: project, steps: [{ label: 'Edit', tool: 'python', args: ['-c', 'open("a.txt","w").write("edited by the check")'] }], timeoutSeconds: 10 }) as any;
    const during = await service.execute({ action: 'verification-run', id: writes.id }) as any; expect(during.tested.changedDuring).toBe(true);
    expect((await service.execute({ action: 'verification-fresh' }) as any)[during.id]).toBe('changed');
    // An edit of the same size with its time put back is still seen: the content is read, not just size and time.
    const again = await service.execute({ action: 'verification-run', id: quiet.id }) as any; expect((await service.execute({ action: 'verification-fresh' }) as any)[again.id]).toBe('current');
    const file = path.join(project, 'a.txt'); const { atime, mtime } = fs.statSync(file); const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace('e', 'E')); fs.utimesSync(file, atime, mtime); expect(fs.statSync(file).size).toBe(Buffer.byteLength(text));
    expect((await service.execute({ action: 'verification-fresh' }) as any)[again.id]).toBe('changed');
  }, 60000);
  it('cannot tell, rather than says current, when there are more changed files than it reads', async () => {
    const project = fixture(); execFileSync('git', ['init'], { cwd: project });
    for (let i = 0; i <= 5000; i++) fs.writeFileSync(path.join(project, `f${i}.txt`), String(i));
    expect(await repositoryState(project)).toBeNull();
    fs.rmSync(path.join(project, 'f5000.txt')); expect(await repositoryState(project)).toMatch(/^[0-9a-f]{64}$/);
  }, 60000);
  it('reads changed files without blocking the main process, and still sees a content change', async () => {
    const project = fixture(); execFileSync('git', ['init'], { cwd: project });
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(project, `f${i}.txt`), 'x'.repeat(200_000));
    const reads = vi.spyOn(fs, 'readFileSync'); const stats = vi.spyOn(fs, 'statSync');
    try {
      const before = await repositoryState(project); expect(before).toMatch(/^[0-9a-f]{64}$/);
      const touched = [...reads.mock.calls, ...stats.mock.calls].filter(([file]) => String(file).startsWith(project)); expect(touched).toEqual([]);
      fs.writeFileSync(path.join(project, 'f7.txt'), 'y'.repeat(200_000)); expect(await repositoryState(project)).not.toBe(before);
    } finally { reads.mockRestore(); stats.mockRestore(); }
  }, 60000);
  it('requires real run references and prevents counting one run twice in an experiment', () => {
    const root = fixture(); const id = randomUUID(); const service = new Experiments(root, (run) => run === id);
    const experiment = service.execute({ action: 'experiment-save', name: 'Scope', hypothesis: 'Explicit scope reduces rework', criterion: 'Tests pass with no fixes', promptA: 'Fix it', promptB: 'Fix this function and verify tests' }) as any;
    const trial = { action: 'trial-add', experimentId: experiment.id, variant: 'A', runId: id, minutes: 5, rework: 1, outcome: 'partial', evidence: 'One failing test corrected' }; service.execute(trial); expect(() => service.execute(trial)).toThrow('already'); expect(() => service.execute({ ...trial, runId: randomUUID() })).toThrow('recorded');
  });
  it('deletes a trial, or an experiment with its trials, and answers with the list', () => {
    const root = fixture(); const service = new Experiments(root, () => true); const fields = { name: 'Scope', hypothesis: 'h', criterion: 'c', promptA: 'a', promptB: 'b' };
    const kept = service.execute({ action: 'experiment-save', ...fields }) as Experiment; const gone = service.execute({ action: 'experiment-save', ...fields, name: 'Other' }) as Experiment;
    const trial = (experimentId: string) => service.execute({ action: 'trial-add', experimentId, variant: 'A', runId: null, minutes: 5, rework: 0, outcome: 'successful', evidence: 'Tests pass' }) as Trial;
    const first = trial(kept.id); const second = trial(kept.id); trial(gone.id);
    const afterTrial = service.execute({ action: 'trial-delete', id: first.id }) as ExperimentsData;
    expect(afterTrial.trials.map((t) => t.id)).not.toContain(first.id); expect(afterTrial.trials).toHaveLength(2);
    const afterExperiment = service.execute({ action: 'experiment-delete', id: gone.id }) as ExperimentsData;
    expect(afterExperiment).toEqual({ experiments: [kept], trials: [second] }); expect(service.execute({ action: 'experiment-list' })).toEqual(afterExperiment);
    // An id that is gone (deleted from another window) says so; the saved data is left as it was.
    expect(() => service.execute({ action: 'trial-delete', id: first.id })).toThrow(expect.objectContaining({ code: 'TRIAL_MISSING' }));
    expect(() => service.execute({ action: 'experiment-delete', id: gone.id })).toThrow(expect.objectContaining({ code: 'EXPERIMENT_MISSING' }));
    expect(() => service.execute({ action: 'trial-delete', id: 'not-an-id' })).toThrow(); expect(service.execute({ action: 'experiment-list' })).toEqual(afterExperiment);
  });
});

it('loads and edits a saved task that still links to a removed design annotation, and no longer accepts new links', async () => {
 const root=fixture(), tasks=new Tasks(root,new Verification(root,async()=>true));
 const designRef={snapshotId:randomUUID(),annotationId:randomUUID()};
 const fields={title:'Design fix',directory:root,sessionId:null,scope:['src/**'],status:'queued',notes:'',verificationId:null};
 const id=randomUUID(); fs.writeFileSync(path.join(root,'tasks.json'),JSON.stringify([{...fields,id,designRef,createdAt:new Date().toISOString()}]));
 expect((await tasks.execute({action:'task-list'}) as any[]).map((task)=>task.id)).toEqual([id]);
 const updated=await tasks.execute({action:'task-save',...fields,id,title:'Updated design fix'}) as any;
 expect(updated.title).toBe('Updated design fix'); expect(updated.designRef).toEqual(designRef);
 await expect(tasks.execute({action:'task-save',...fields,designRef})).rejects.toThrow();
});

it('persists all steps of noisy verification without exceeding the JSON record limit', async () => {
 const root=fixture(), checks=new Verification(root,async()=>true);
 const profile=await checks.execute({action:'verification-save',name:'Noisy checks',directory:root,steps:Array.from({length:8},(_,i)=>({label:`Step ${i}`,tool:'python',args:['-c','import sys;sys.stdout.write(chr(1)*512000)']})),timeoutSeconds:5}) as any;
 const result=await checks.execute({action:'verification-run',id:profile.id}) as any;
 expect(result.passed).toBe(true); expect(result.steps).toHaveLength(8); expect(result.steps.some((step:any)=>step.truncated)).toBe(true);
 expect(checks.data().results[0].id).toBe(result.id); expect(fs.statSync(path.join(root,'verification.json')).size).toBeLessThanOrEqual(4*1024*1024);
});

describe('Gemini CLI conversations in Session history', () => {
  it('lists them among the others by when they changed, leaves out Trace’s own folders, and resumes one agy still has', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-history-')); const claude = path.join(root, 'claude');
    // Codex's history is looked for in CODEX_HOME: an empty folder here, never the person's.
    const codexHome = process.env.CODEX_HOME; process.env.CODEX_HOME = path.join(root, 'codex');
    try {
      const project = path.join(root, 'project'); const hidden = path.join(root, 'coaching'); fs.mkdirSync(project);
      const id = '7912ead9-5b11-4648-97cd-206300d499d7'; const older = '4bc61dda-c49d-4037-a006-51a82664c8d7'; const mine = 'caf3f572-52a4-467c-8bc0-c7621834d34a';
      const list = () => [{ id, directory: project, modified: Date.parse('2026-11-19T05:00:00Z'), file: '/agy/a.db' }, { id: mine, directory: hidden, modified: Date.parse('2026-11-19T06:00:00Z'), file: '/agy/m.db' }, { id: older, directory: null, modified: NaN, file: '/agy/o.db' }];
      const sessions = new NativeSessions(new ClaudeProfiles(root), [hidden], claude, { list, file: (wanted) => wanted === id ? '/agy/a.db' : undefined });
      const listed = await sessions.list();
      expect(listed.map((item) => [item.engine, item.id, item.directory])).toEqual([['gemini', id, project], ['gemini', older, null]]);
      expect(listed[0]).toMatchObject({ key: `gemini:default:${id}`, title: `Gemini · project · ${id.slice(0, 8)}`, modifiedAt: '2026-11-19T05:00:00.000Z' });
      expect(listed[1].modifiedAt).toBe(new Date(0).toISOString());
      expect(sessions.source('gemini', id)).toBe('/agy/a.db'); expect(sessions.source('gemini', older)).toBeUndefined();
      expect(await sessions.execute({ action: 'native-resume', key: `gemini:default:${id}` })).toMatchObject({ conversation: { engine: 'gemini', id }, directory: project });
    } finally { if (codexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = codexHome; fs.rmSync(root, { recursive: true, force: true }); }
  });
});
