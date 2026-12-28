import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HubService } from './service';
import { defaultDriveDirectory } from './preferences';

/** Stands in for the system's encryption. */
const cipher = { available: () => true, encrypt: (text: string) => Buffer.from(text).reverse().toString('base64'), decrypt: (value: string) => Buffer.from(value, 'base64').reverse().toString() };
import { mainStalls } from '../storage/host-health';
import { DEFAULT_PREFERENCES, type HubPreferences, type MemoryNote, type UsageRecord } from '../../../shared/hub';
import { SYNC_FOLDER } from './device-sync';
import type { TelemetryService } from './telemetry';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0)) await step(); });

describe('installing project memory', () => {
  it('refuses a subfolder of a repository, where CLIs never read project MCP settings', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const project = path.join(root, 'project'); const sub = path.join(project, 'packages', 'app'); fs.mkdirSync(sub, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: project });
    const hub = new HubService(path.join(root, 'hub')); cleanup.push(() => hub.close());
    expect(() => hub.execute({ action: 'memory-install', directory: sub })).toThrow("repository's top folder");
    expect(fs.existsSync(path.join(sub, '.mcp.json'))).toBe(false);
  });
});

describe('Drive sync from the hub', () => {
  /** A hub whose Drive folder is a temporary one (never the person's real Drive), or none. `yes`: projects someone has said yes to. */
  function hub(drive: boolean, yes = ['shared', 'other']) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const folder = path.join(root, 'drive'); if (drive) for (const project of yes) fs.mkdirSync(path.join(folder, 'AI-Coding-Hub-Memory', project), { recursive: true });
    const service = new HubService(path.join(root, 'hub'), cipher);
    // A note write starts a Drive sync the test need not wait for: removing the folder under it left the folder behind.
    cleanup.push(async () => { await service.drain(5000); service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    service.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, driveDirectory: drive ? folder : '' } });
    return { service, copy: (note: MemoryNote) => path.join(folder, 'AI-Coding-Hub-Memory', note.project, note.id + '.json'), tracked: () => (service as unknown as { projects: Set<string> }).projects };
  }
  it('saves a note at once and copies it to Drive without holding the process', async () => {
    const { service, copy, tracked } = hub(true);
    const note = service.execute({ action: 'memory-write', project: 'shared', title: 'Handoff', content: 'Body', author: 'human' }) as MemoryNote;
    // Before: the Drive folder was listed and the note copied before the request returned.
    expect(fs.existsSync(copy(note))).toBe(false); expect(tracked().has('shared')).toBe(true);
    await service.syncProject('shared'); expect(fs.existsSync(copy(note))).toBe(true);
  });
  it('lets quitting wait for a note saved at the end of a session to reach Drive', async () => {
    const { service, copy } = hub(true);
    const note = service.execute({ action: 'memory-write', project: 'shared', title: 'Session summary', content: 'Body', author: 'claude' }) as MemoryNote;
    await service.drain(5000); expect(fs.existsSync(copy(note))).toBe(true);
    // Nothing pending: it returns at once rather than waiting out the limit.
    const started = Date.now(); await service.drain(5000); expect(Date.now() - started).toBeLessThan(1000);
  });
  it('starts a channel’s sync in the background, and a launch can wait for it; neither throws while Drive is unavailable', async () => {
    const { service, tracked } = hub(false);
    expect(service.trackProject('shared')).toBeUndefined(); expect(tracked().has('shared')).toBe(true);
    await expect(service.syncProject('shared')).resolves.toBeUndefined();
    // Sync now still tells the person why it cannot run.
    await expect(service.executeAsync({ action: 'drive-sync', project: 'shared' })).rejects.toThrow('No Google Drive folder is selected');
    expect(() => service.execute({ action: 'drive-sync', project: 'shared' })).toThrow('executeAsync');
    // While Drive cannot be read, a key opened in the Memory panel still joins the sync, so its notes arrive when Drive does.
    tracked().clear(); expect(await service.executeAsync({ action: 'memory-list', project: 'elsewhere' })).toEqual([]); expect(tracked().has('elsewhere')).toBe(true);
  });
  it('keeps a key typed in the Memory panel out of the 30-second sync unless it has notes here or on Drive', async () => {
    const { service, tracked } = hub(true);
    expect(await service.executeAsync({ action: 'memory-list', project: 'shar' })).toEqual([]); expect(tracked().has('shar')).toBe(false);
    service.execute({ action: 'memory-write', project: 'shared', title: 'Handoff', content: 'Body', author: 'human' }); await service.syncProject('shared'); tracked().clear();
    expect(await service.executeAsync({ action: 'memory-list', project: 'shared' })).toHaveLength(1); expect(tracked().has('shared')).toBe(true);
    expect(await service.executeAsync({ action: 'memory-projects' })).toEqual([expect.objectContaining({ key: 'shared', notes: 1 })]);
  });
  it('asks before a project first syncs: nothing goes to Drive by any way until Sync it, and a kept or a chosen project is not asked about', async () => {
    const { service, copy } = hub(true, ['chosen']); service.projectName = (project) => project === 'fresh-0123456789' ? 'Fresh folder' : null;
    const written = ['fresh-0123456789', 'bare-0123456789', 'chosen', 'kept'].map((project) => service.memory.write(project, 'Handoff', 'Body', 'gemini'));
    for (const note of written) service.trackProject(note.project); await service.executeAsync({ action: 'memory-keep', project: 'kept', on: true });
    await service.drain(5000); await (service as unknown as { tick(): Promise<void> }).tick();
    expect(written.map((note) => fs.existsSync(copy(note)))).toEqual([false, false, true, false]);
    await expect(service.executeAsync({ action: 'drive-sync', project: 'fresh-0123456789' })).rejects.toThrow('does not sync with Google Drive yet');
    expect(await service.executeAsync({ action: 'memory-undecided' })).toEqual([{ project: 'fresh-0123456789', name: 'Fresh folder' }, { project: 'bare-0123456789', name: 'bare' }]);
    await service.executeAsync({ action: 'memory-choose', project: 'fresh-0123456789' }); await service.drain(5000); expect(fs.existsSync(copy(written[0]))).toBe(true);
    expect(await service.executeAsync({ action: 'memory-undecided' })).toEqual([{ project: 'bare-0123456789', name: 'bare' }]);
  });
  it('gives the key and the recovery code only to the host: neither is in an answer or an error, and another computer’s key is checked', async () => {
    const { service } = hub(true); const answers: unknown[] = []; const ask = async (request: object) => { try { answers.push(await service.executeAsync(request)); } catch (error) { answers.push((error as Error).message); } return answers.at(-1); };
    await ask({ action: 'memory-lock-set', on: true }); let code = ''; service.showCode = async (value) => { code = value; }; await ask({ action: 'memory-lock-show' }); expect(code).toMatch(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
    expect(await ask({ action: 'memory-lock' })).toMatchObject({ on: true, state: 'on', available: true });
    // A second computer: asks the linked ones, and refuses a key that is not the one Drive names.
    const other = hub(false).service; other.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, driveDirectory: service.preferences().driveDirectory } });
    const second = async (request: object) => { try { answers.push(await other.executeAsync(request)); } catch (error) { answers.push((error as Error).message); } return answers.at(-1); };
    expect(await second({ action: 'memory-lock-fetch' })).toContain('No other computer is linked'); other.askComputers = async () => Buffer.alloc(32, 7); expect(await second({ action: 'memory-lock-fetch' })).toContain('another key');
    expect(await second({ action: 'memory-lock-code', code: code.replace(/^./, (letter) => letter === '0' ? '1' : '0') })).toContain('not a recovery code'); expect(await second({ action: 'memory-lock' })).toMatchObject({ on: true, state: 'needs-key' });
    // The switch turned off while the question stood open there: the late key does not turn it on again.
    other.askComputers = async (id) => { await second({ action: 'memory-lock-set', on: false }); return service.keys.key(id)!; }; expect(await second({ action: 'memory-lock-fetch' })).toBeNull(); expect(await second({ action: 'memory-lock' })).toMatchObject({ on: false }); await second({ action: 'memory-lock-set', on: true });
    other.askComputers = async (id) => service.keys.key(id)!; expect(await second({ action: 'memory-lock-fetch' })).toBeNull(); expect(await second({ action: 'memory-lock' })).toMatchObject({ on: true, state: 'on' });
    // A computer where nothing was chosen, whose tick finds the encrypted notes while the question stands: the key is still taken.
    const third = hub(false).service; third.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, driveDirectory: service.preferences().driveDirectory } }); expect(third.keys.state().choice).toBe('new');
    third.askComputers = async (id) => { await (third as unknown as { tick(): Promise<void> }).tick(); expect(third.keys.state().choice).toBe('on'); return service.keys.key(id)!; }; await third.executeAsync({ action: 'memory-lock-fetch' }); expect(await third.executeAsync({ action: 'memory-lock' })).toMatchObject({ on: true, state: 'on' });
    await service.drain(5000); const said = JSON.stringify(answers); const key = service.keys.currentKey()!; for (const secret of [code, code.replaceAll('-', ''), code.slice(0, 9), key.toString('base64'), key.toString('hex')]) expect(said.includes(secret)).toBe(false);
  });
  it('saves several notes with one Drive sync per project, and says how many were saved when one fails', async () => {
    const { service, copy } = hub(true); const sync = vi.spyOn(service, 'syncProject');
    const note = (project: string, title: string) => ({ project, title, content: 'Body', author: 'codex' as const });
    const notes = service.execute({ action: 'memory-write-many', notes: [note('shared', 'F1'), note('shared', 'F2'), note('other', 'F3')] }) as MemoryNote[];
    expect(notes.map((item) => item.title)).toEqual(['F1', 'F2', 'F3']); expect(sync.mock.calls.map(([project]) => project).sort()).toEqual(['other', 'shared']);
    await service.drain(5000); for (const item of notes) expect(fs.existsSync(copy(item))).toBe(true);
    sync.mockClear();
    expect(() => service.execute({ action: 'memory-write-many', notes: [note('shared', 'F4'), { ...note('shared', 'F5'), supersedes: '00000000-0000-4000-8000-000000000000' }] })).toThrow('1 of 2 notes were saved');
    expect(sync.mock.calls.map(([project]) => project)).toEqual(['shared']);
    expect(() => service.execute({ action: 'memory-write-many', notes: [] })).toThrow();
  });
});

describe('the Drive folder of a computer with no saved preferences', () => {
  it('is Google Drive for desktop’s usual folder on Windows and none elsewhere, unless CODING_HUB_DEFAULT_DRIVE_DIR says otherwise', () => {
    expect(defaultDriveDirectory({}, 'win32')).toBe('G:\\My Drive\\Coding Hub'); expect(defaultDriveDirectory({}, 'darwin')).toBe('');
    expect(defaultDriveDirectory({ CODING_HUB_DEFAULT_DRIVE_DIR: '' }, 'win32')).toBe(''); expect(defaultDriveDirectory({ CODING_HUB_DEFAULT_DRIVE_DIR: '/tmp/drive' }, 'darwin')).toBe('/tmp/drive');
  });
  // Tests and smokes start Trace with no preferences.json; their notes reached the person's real Drive folder.
  it('keeps tests out of the person’s real Drive, while a saved folder still applies', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const service = new HubService(path.join(root, 'hub'));
    cleanup.push(() => { vi.unstubAllEnvs(); service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    expect(service.preferences().driveDirectory).toBe(''); expect(service.drive.status().problem).toContain('No Google Drive folder is selected');
    // Off Windows the line above holds without the variable too: a folder named by it shows that the hub reads it.
    const named = path.join(root, 'named'); vi.stubEnv('CODING_HUB_DEFAULT_DRIVE_DIR', named); expect(service.preferences().driveDirectory).toBe(named);
    service.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, driveDirectory: root } }); expect(service.preferences().driveDirectory).toBe(root);
  });
});

describe('saving some settings', () => {
  // A window saved its whole copy, up to a minute old, so a setting synced from another computer meanwhile was put back.
  it('changes only the given settings on top of the saved ones, and answers with the result', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const service = new HubService(path.join(root, 'hub'));
    cleanup.push(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    service.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, prices: [], limitWarning: 70 } });
    // Synced from another computer after the window read its copy.
    service.execute({ action: 'save-preferences', preferences: { ...service.preferences(), terminalFontSize: 17 } });
    const saved = service.execute({ action: 'update-preferences', changes: { guideSeen: true }, unset: ['limitWarning'] }) as HubPreferences;
    expect(saved).toMatchObject({ terminalFontSize: 17, guideSeen: true }); expect(saved.limitWarning).toBeUndefined(); expect(service.preferences()).toEqual(saved);
    // A value the settings do not allow, an unknown setting, or unsetting a required one is refused, and nothing changes.
    expect(() => service.execute({ action: 'update-preferences', changes: { terminalFontSize: 99 } })).toThrow(); expect(() => service.execute({ action: 'update-preferences', changes: { other: 1 } })).toThrow();
    expect(() => service.execute({ action: 'update-preferences', changes: {}, unset: ['driveDirectory'] })).toThrow(); expect(service.preferences()).toEqual(saved);
    // With none saved yet, the defaults are the base.
    fs.rmSync(service.preferencesPath); expect(service.execute({ action: 'update-preferences', changes: { advancedTools: true } })).toMatchObject({ advancedTools: true, terminalFontSize: DEFAULT_PREFERENCES.terminalFontSize });
  });
});

describe('device sync from the hub', () => {
  it('publishes this computer’s usage at once for Sync now and when Trace quits, and at most every few minutes otherwise', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const service = new HubService(path.join(root, 'hub')); const sync = vi.spyOn(service.devices, 'sync');
    service.execute({ action: 'device-sync-now' }); expect(sync).toHaveBeenLastCalledWith(true);
    sync.mockClear(); service.close(); expect(sync).toHaveBeenCalledWith(true);
    // A failure at quit does not stop the rest of closing.
    sync.mockImplementation(() => { throw new Error('Drive gone'); }); expect(() => service.close()).not.toThrow();
  });
  /** A hub syncing between computers through a temporary Drive folder, with `list` standing in for its usage store. */
  function syncing(list: () => UsageRecord[]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const drive = path.join(root, 'drive'); fs.mkdirSync(drive);
    const service = new HubService(path.join(root, 'hub')); cleanup.push(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    service.execute({ action: 'save-preferences', preferences: { ...DEFAULT_PREFERENCES, prices: [], driveDirectory: drive, syncDevices: true } });
    service.telemetry = { list, close: () => {} } as unknown as TelemetryService;
    return { service, usage: (suffix: string) => path.join(drive, SYNC_FOLDER, 'usage', service.devices.machine.id + suffix) };
  }
  const run = (runId: string, engine: UsageRecord['engine']): UsageRecord => ({ runId, sessionId: 's', engine, model: 'm', cwd: '/p', timestamp: new Date().toISOString(), input: 10, output: 5, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost: null });
  // 1.58.1 gave Gemini runs their own file, but the hub filtered them out before device sync saw them.
  it('shares Gemini CLI runs with the other computers, in their own file', () => {
    const { service, usage } = syncing(() => [run('run-c', 'claude'), run('run-g', 'gemini')]);
    service.execute({ action: 'device-sync-now' });
    const read = (suffix: string) => (JSON.parse(fs.readFileSync(usage(suffix), 'utf8')) as { value: UsageRecord[] }).value.map((record) => record.runId);
    expect(read('.json')).toEqual(['run-c']); expect(read('.gemini.json')).toEqual(['run-g']);
  });
  it('keeps this computer’s shared usage when its usage store could not be opened', () => {
    const { service, usage } = syncing(() => [run('run-c', 'claude')]);
    service.execute({ action: 'device-sync-now' }); const before = fs.readFileSync(usage('.json'), 'utf8');
    // A locked or damaged usage.db leaves the hub without telemetry: before, an empty list was published over the history.
    service.telemetry = null; service.execute({ action: 'device-sync-now' });
    expect(fs.readFileSync(usage('.json'), 'utf8')).toBe(before);
  });
  it('labels the device sync in the 30-second tick for the stall record', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const service = new HubService(path.join(root, 'hub'));
    const timed = vi.spyOn(mainStalls, 'timed'); const sync = vi.spyOn(service.devices, 'sync');
    cleanup.push(() => { timed.mockRestore(); service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    await (service as unknown as { tick(): Promise<void> }).tick();
    expect(timed).toHaveBeenCalledWith('hub-tick', expect.any(Function)); expect(sync).toHaveBeenCalledTimes(1);
  });
  it('fetches what device sync reads before it holds the process, in the tick and for Sync now, and stops if a backup began meanwhile', async () => {
    const { service } = syncing(() => []); const order: string[] = []; let held = false; service.held = () => held; const warm = vi.spyOn(service.devices, 'warm').mockImplementation(async () => { order.push('warm'); }); const sync = vi.spyOn(service.devices, 'sync'); sync.mockImplementation(() => { order.push('sync'); return service.devices.status(); });
    const tick = () => (service as unknown as { tick(): Promise<void> }).tick(); await tick(); await service.executeAsync({ action: 'device-sync-now' }); expect(order).toEqual(['warm', 'sync', 'warm', 'sync']);
    warm.mockImplementation(async () => { held = true; }); await tick(); expect(sync).toHaveBeenCalledTimes(2);
    // Sync now says why it wrote nothing, instead of writing into the backup.
    held = false; await expect(service.executeAsync({ action: 'device-sync-now' })).rejects.toMatchObject({ code: 'BACKUP_BUSY' }); expect(sync).toHaveBeenCalledTimes(2);
  });
  it('skips the tick while held (a backup copying storage), and syncs again at the next one', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-service-'))); const service = new HubService(path.join(root, 'hub'));
    const sync = vi.spyOn(service.devices, 'sync'); const drive = vi.spyOn(service.drive, 'syncLater');
    cleanup.push(() => { service.close(); fs.rmSync(root, { recursive: true, force: true }); });
    service.execute({ action: 'memory-write', project: 'shared', title: 'Handoff', content: 'Body', author: 'human' }); await service.drain(5000); drive.mockClear();
    const tick = () => (service as unknown as { tick(): Promise<void> }).tick();
    let held = true; service.held = () => held;
    await tick(); expect(sync).not.toHaveBeenCalled(); expect(drive).not.toHaveBeenCalled();
    held = false; await tick(); expect(sync).toHaveBeenCalledTimes(1); expect(drive).toHaveBeenCalledWith('shared');
  });
});
