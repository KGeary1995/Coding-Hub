import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dropHiddenStart, noteHiddenStart, startsHiddenAfterUpdate, takeUpdateStart, UpdateService, updatesEnabled } from './update-service';

const directories: string[] = [];
class FakeUpdater extends EventEmitter {
  autoDownload = true; autoInstallOnAppQuit = true; allowPrerelease = true; allowDowngrade = true; autoRunAppAfterInstall = true;
  checkForUpdates = vi.fn(async () => { this.emit('update-available', { version: '1.3.0' }); });
  /** Whether electron-updater would add its quit handler: it does when a download ends, only while autoInstallOnAppQuit is on. */
  quitHandler = false;
  downloadUpdate = vi.fn(async () => { this.emit('download-progress', { percent: 51 }); this.emit('update-downloaded', { version: '1.3.0' }); this.quitHandler ||= this.autoInstallOnAppQuit; });
  quitAndInstall = vi.fn();
}
function fixture(enabled = true, platform = 'win32') {
  const directory = mkdtempSync(path.join(tmpdir(), 'hub-updates-')); directories.push(directory);
  const updater = new FakeUpdater();
  const publish = vi.fn(); const held = vi.fn((_where: 'here' | 'there'): string | null => null); const prepareRestart = vi.fn(async () => true);
  const record = vi.fn(); const dependencies = { installationFailed: vi.fn(), record, version: '1.2.0', enabled, disabledReason: 'Installed Windows edition required.', storageDirectory: directory, platform, updater, publish, held, prepareRestart };
  const service = new UpdateService(dependencies);
  return { service, updater, publish, held,prepareRestart, directory, dependencies, record };
}
afterEach(() => { vi.useRealTimers(); directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })); });
describe('Windows update lifecycle', () => {
  it('installs when a linked computer asks: checks, downloads, saves without a dialog, then installs silently (no Finish page to click) and restarts after answering', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart, held } = fixture();
    held.mockReturnValueOnce('The update there waits for 1 channel.'); await expect(service.remoteInstall()).rejects.toMatchObject({ code: 'ACTIVE_SESSIONS', message: 'The update there waits for 1 channel.' }); expect(held).toHaveBeenCalledExactlyOnceWith('there');
    expect(await service.remoteInstall()).toMatch(/Installing Trace 1\.3\.0 there/);
    expect(updater.checkForUpdates).toHaveBeenCalled(); expect(updater.downloadUpdate).toHaveBeenCalled(); expect(prepareRestart).toHaveBeenCalledWith(true);
    expect(updater.quitAndInstall).not.toHaveBeenCalled(); vi.advanceTimersByTime(1500); expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
  it('reports a failed restart asked for by a linked computer, rather than staying in "restarting"', async () => {
    vi.useFakeTimers(); const { service, updater, dependencies } = fixture(); updater.quitAndInstall.mockImplementationOnce(() => { throw new Error('Installer missing'); });
    await service.remoteInstall(); vi.advanceTimersByTime(1500);
    expect(dependencies.installationFailed).toHaveBeenCalledOnce(); expect(service.status().phase).toBe('error');
  });
  it('is ready again when the restart to install is called off (Keep Trace open), instead of staying in "installing"', async () => {
    const { service, updater, dependencies } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); await service.execute({ action: 'install' });
    expect(updater.quitAndInstall).toHaveBeenCalledOnce(); expect(service.status().phase).toBe('installing');
    service.installCalledOff(); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.0' }); expect(dependencies.installationFailed).not.toHaveBeenCalled();
    // Nothing to call off: the phase is left as it is.
    const idle = fixture(); idle.service.installCalledOff(); expect(idle.service.status().phase).toBe(new UpdateService(idle.dependencies).status().phase);
  });
  it('keeps checking on schedule while a found update waits to be downloaded, so a newer one is noticed', async () => {
    vi.useFakeTimers(); const { service, updater } = fixture();
    // Its download failed (no connection, say): the next check still comes.
    updater.downloadUpdate.mockImplementation(async () => { updater.emit('error', new Error('offline')); });
    service.start(); await vi.advanceTimersByTimeAsync(30_000); expect(service.status()).toMatchObject({ phase: 'error', availableVersion: '1.3.0' });
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000); expect(updater.checkForUpdates).toHaveBeenCalledTimes(2); service.close();
  });
  it('says so when a linked computer asks and it is already up to date', async () => {
    const { service, updater } = fixture(); updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit('update-not-available'); });
    expect(await service.remoteInstall()).toMatch(/already the latest/); expect(updater.downloadUpdate).not.toHaveBeenCalled();
    await expect(fixture(false).service.remoteInstall()).rejects.toMatchObject({ code: 'UPDATES_DISABLED' });
  });
  it('checks stable releases, explicitly downloads and restarts', async () => {
    const { service, updater, publish } = fixture();
    expect(updater.autoDownload).toBe(false);
    expect(updater.allowPrerelease).toBe(false); expect(updater.allowDowngrade).toBe(false);
    expect((await service.execute({ action: 'check' })).phase).toBe('available');
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect((await service.execute({ action: 'download' })).phase).toBe('ready');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await service.execute({ action: 'install' });
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(publish.mock.calls.some(([state]) => state.progress === 51)).toBe(true);
  });
  it('blocks active sessions, honors cancellation, and blocks installation when saving fails', async () => {
    const { service, updater, held, prepareRestart } = fixture();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    held.mockReturnValue('The update waits for CH1 · Shell.');
    await expect(service.execute({ action: 'install' })).rejects.toMatchObject({ code: 'ACTIVE_SESSIONS', message: 'The update waits for CH1 · Shell.' }); expect(held).toHaveBeenCalledExactlyOnceWith('here');
    expect(prepareRestart).not.toHaveBeenCalled();
    held.mockReturnValue(null); prepareRestart.mockResolvedValue(false);
    expect((await service.execute({ action: 'install' })).phase).toBe('ready');
    prepareRestart.mockRejectedValue(new Error('Storage unavailable'));
    expect((await service.execute({ action: 'install' })).phase).toBe('error');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });
  it('unlocks launches when the updater fails to start the installer and retains the downloaded update for retry', async () => {
    const { service, updater, dependencies } = fixture();
    dependencies.installationFailed = vi.fn();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    updater.quitAndInstall.mockImplementationOnce(() => { updater.emit('error', new Error('Installer locked')); });
    expect((await service.execute({ action: 'install' })).phase).toBe('error');
    expect(dependencies.installationFailed).toHaveBeenCalledOnce();
    expect((await service.execute({ action: 'install' })).phase).toBe('installing');
  });
  it('rejects invalid actions/URLs and unsafe lifecycle transitions', async () => {
    const { service } = fixture();
    await expect(service.execute({ action: 'check', url: 'https://untrusted.invalid' })).rejects.toMatchObject({ code: 'INVALID_UPDATE_REQUEST' });
    await expect(service.execute({ action: 'install' })).rejects.toMatchObject({ code: 'UPDATE_STATE' });
    await expect(service.execute({ action: 'download' })).rejects.toMatchObject({ code: 'UPDATE_STATE' });
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    // Downloaded: checking again is allowed (a newer release may have come out); the same version stays ready.
    expect((await service.execute({ action: 'check' })).phase).toBe('ready');
  });
  it('installs the newest release, not the first one it downloaded, when Trace stays open for days', async () => {
    vi.useFakeTimers(); const { service, updater } = fixture();
    service.start(); await vi.advanceTimersByTimeAsync(30_000); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.0' });
    // 1.3.1 comes out: the next scheduled check finds and downloads it in place of 1.3.0.
    updater.checkForUpdates.mockImplementation(async () => { updater.emit('update-available', { version: '1.3.1' }); });
    updater.downloadUpdate.mockImplementation(async () => { updater.emit('update-downloaded', { version: '1.3.1' }); });
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.1' });
    // Nothing newer, or the check fails: the downloaded one stays ready to install.
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.1' });
    updater.checkForUpdates.mockImplementation(async () => { updater.emit('error', new Error('offline')); });
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.1' }); service.close();
  });
  it('Restart to install downloads a newer release first, so the newest is what installs', async () => {
    const { service, updater } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    updater.checkForUpdates.mockImplementation(async () => { updater.emit('update-available', { version: '1.4.0' }); });
    updater.downloadUpdate.mockImplementation(async () => { updater.emit('update-downloaded', { version: '1.4.0' }); });
    expect(await service.execute({ action: 'install' })).toMatchObject({ phase: 'installing', availableVersion: '1.4.0' }); expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });
  it('Restart to install, offline, installs the downloaded update after 10 seconds, and a late answer changes nothing', async () => {
    const { service, updater, dependencies } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    vi.useFakeTimers(); let fail!: (error: Error) => void; const offline = new Error('offline');
    updater.checkForUpdates.mockImplementation(() => new Promise<void>((_resolve, reject) => { fail = (error) => { updater.emit('error', error); reject(error); }; }));
    const installing = service.execute({ action: 'install' }); await vi.advanceTimersByTimeAsync(9_000); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000); expect(await installing).toMatchObject({ phase: 'installing', availableVersion: '1.3.0' }); expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
    updater.emit('update-available', { version: '1.4.0' }); updater.emit('update-not-available'); fail(offline); await vi.advanceTimersByTimeAsync(0);
    expect(service.status()).toMatchObject({ phase: 'installing', availableVersion: '1.3.0' }); expect(dependencies.installationFailed).not.toHaveBeenCalled();
  });
  it('still hears an install failure that comes while a late check is out, once that check ends', async () => {
    const { service, updater, dependencies } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    vi.useFakeTimers(); let end!: () => void;
    updater.checkForUpdates.mockImplementation(() => new Promise<void>((resolve) => { end = resolve; }));
    const installing = service.execute({ action: 'install' }); await vi.advanceTimersByTimeAsync(10_000); await installing;
    updater.emit('error', new Error('Squirrel could not install')); expect(service.status().phase).toBe('installing');
    end(); await vi.advanceTimersByTimeAsync(0); expect(service.status().phase).toBe('error'); expect(dependencies.installationFailed).toHaveBeenCalled();
  });
  it('reports network/verification errors without leaking diagnostics and allows retry', async () => {
    const { service, updater } = fixture();
    updater.checkForUpdates.mockRejectedValueOnce(new Error('secret-token'));
    expect((await service.execute({ action: 'check' })).phase).toBe('error');
    expect(service.status().message).not.toContain('secret-token');
    await service.execute({ action: 'check' });
    updater.downloadUpdate.mockRejectedValueOnce(new Error('Checksum mismatch'));
    expect((await service.execute({ action: 'download' })).phase).toBe('error');
    expect((await service.execute({ action: 'download' })).phase).toBe('ready');
  });
  it('serializes concurrent checks and downloads', async () => {
    const { service, updater } = fixture();
    let resolve!: () => void;
    updater.checkForUpdates.mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }));
    const pending = service.execute({ action: 'check' });
    await expect(service.execute({ action: 'check' })).rejects.toMatchObject({ code: 'UPDATE_BUSY' });
    updater.emit('update-available', { version: '1.3.0' }); resolve(); await pending;
  });
  it('downloads what an automatic check finds, so it is ready to install', async () => {
    vi.useFakeTimers(); const { service, updater } = fixture();
    service.start(); await vi.advanceTimersByTimeAsync(30_000);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1); expect(service.status()).toMatchObject({ phase: 'ready', message: 'Update downloaded. It installs when you quit Trace, or restart now to install it.' }); service.close();
  });
  it('on Windows, installs a downloaded update when Trace quits, unless turned off or something was left running', async () => {
    const { service, updater, directory, dependencies } = fixture();
    // Before anything is downloaded, quitting installs nothing.
    expect(updater.autoInstallOnAppQuit).toBe(false); expect(service.quitting({ safe: true, kept: true })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(false);
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    // The quit handler is added, but any quit other than Trace's own (a second one while it shuts down) installs nothing.
    expect(updater.quitHandler).toBe(true); expect(updater.autoInstallOnAppQuit).toBe(false);
    // Channels kept in the background runner do not hold it back on Windows; the updater's own quit handler installs.
    expect(service.quitting({ safe: true, kept: true })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(true); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.quitting({ safe: false, kept: false })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(false);
    expect((await service.execute({ action: 'install-on-quit', enabled: false })).message).toBe('Update downloaded. Choose Restart and install to install it.');
    expect(service.quitting({ safe: true, kept: false })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(JSON.parse(readFileSync(path.join(directory, 'updates.json'), 'utf8'))).toEqual({ automaticChecks: true, installOnQuit: false });
    expect(new UpdateService(dependencies).status().installOnQuit).toBe(false);
  });
  it('on Windows, installs on quit when the setting is turned on only after the download (the quit handler is added at download)', async () => {
    const { updater, directory, dependencies } = fixture(); writeFileSync(path.join(directory, 'updates.json'), JSON.stringify({ automaticChecks: true, installOnQuit: false }));
    const off = new UpdateService(dependencies);
    await off.execute({ action: 'check' }); await off.execute({ action: 'download' }); expect(updater.quitHandler).toBe(true); expect(updater.autoInstallOnAppQuit).toBe(false);
    await off.execute({ action: 'install-on-quit', enabled: true }); off.quitting({ safe: true, kept: false }); expect(updater.autoInstallOnAppQuit).toBe(true);
  });
  it('on Windows with the screen service wanted, installs on quit silently and starts Trace again, hidden in the tray', async () => {
    const { service, updater, directory } = fixture(); const note = path.join(directory, 'update-start-hidden.json');
    // Nothing downloaded, or a quit that is not safe (left running, reopening, a restart): nothing installs, nothing noted.
    expect(service.quitting({ safe: true, kept: false, relaunch: true })).toBe(false); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    expect(service.quitting({ safe: false, kept: false, relaunch: true })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(false); expect(updater.quitAndInstall).not.toHaveBeenCalled(); expect(existsSync(note)).toBe(false);
    // Install on quit turned off: still nothing.
    await service.execute({ action: 'install-on-quit', enabled: false }); service.quitting({ safe: true, kept: true, relaunch: true }); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await service.execute({ action: 'install-on-quit', enabled: true });
    // Kept channels do not hold it back on Windows. Not the quit handler (no relaunch): silent, run after, with the note.
    expect(service.quitting({ safe: true, kept: true, relaunch: true })).toBe(false); expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true); expect(JSON.parse(readFileSync(note, 'utf8'))).toMatchObject({ version: '1.3.0' });
    // The Trace the installer starts reads it once.
    // After the person's own quit it is quiet: hidden even with closing to the tray off, and none of the quit's channels start again.
    expect(takeUpdateStart(directory, '1.3.0')).toBe('quiet'); expect(existsSync(note)).toBe(false); expect(startsHiddenAfterUpdate(directory, '1.3.0')).toBe(false);
  });
  it('starts hidden after an update only on the version installed, soon after, and only once', () => {
    const { directory } = fixture(); const note = path.join(directory, 'update-start-hidden.json'); const at = 1_000_000;
    const write = () => writeFileSync(note, JSON.stringify({ version: '1.3.0', at }));
    // The install failed: the old Trace the person opens shows its window, and the note is gone.
    write(); expect(startsHiddenAfterUpdate(directory, '1.2.0', at + 1000)).toBe(false); expect(existsSync(note)).toBe(false);
    write(); expect(startsHiddenAfterUpdate(directory, '1.3.0', at + 10 * 60 * 1000)).toBe(false);
    write(); expect(startsHiddenAfterUpdate(directory, '1.3.0', at + 60 * 1000)).toBe(true);
    writeFileSync(note, 'not json'); expect(startsHiddenAfterUpdate(directory, '1.3.0', at)).toBe(false); expect(existsSync(note)).toBe(false);
    // An install that does not happen after all (called off, or the Mac install script gave up) leaves nothing to hide for.
    noteHiddenStart(directory, '1.3.0', at); dropHiddenStart(directory); expect(existsSync(note)).toBe(false); dropHiddenStart(directory);
    expect(startsHiddenAfterUpdate(directory, '1.3.0')).toBe(false);
  });
  it('on a Mac, installs on quit unless kept channels would stop with it (App Translocation), and never through Squirrel on any quit', async () => {
    const { service, updater } = fixture(true, 'darwin');
    expect(updater.autoInstallOnAppQuit).toBe(false);
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    expect(service.status().message).toBe('Update downloaded. It installs when you quit Trace, or restart now to install it.');
    expect(service.quitting({ safe: true, kept: true })).toBe(false); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    const giveUp = vi.fn(); expect(service.quitting({ safe: true, kept: false, giveUp })).toBe(true); expect(updater.autoRunAppAfterInstall).toBe(false); expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    // Opened again meanwhile: it opens on the new version once installed.
    expect(service.reopenAfterInstall()).toBe(true); expect(updater.autoRunAppAfterInstall).toBe(true);
    // Squirrel failed: Trace quits at once instead of waiting.
    updater.emit('error', new Error('read-only volume')); expect(giveUp).toHaveBeenCalledTimes(1); expect(service.reopenAfterInstall()).toBe(false);
  });
  it('reads a preferences file saved before install on quit existed', () => {
    const { directory, dependencies } = fixture(); writeFileSync(path.join(directory, 'updates.json'), JSON.stringify({ automaticChecks: false }));
    expect(new UpdateService(dependencies).status()).toMatchObject({ automaticChecks: false, installOnQuit: true });
  });
  it('persists automatic-check preference and stops scheduled checks when disabled', async () => {
    vi.useFakeTimers();
    const { service, updater, directory, dependencies } = fixture();
    service.start(); await vi.advanceTimersByTimeAsync(30_000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await service.execute({ action: 'automatic', enabled: false });
    expect(JSON.parse(readFileSync(path.join(directory, 'updates.json'), 'utf8')).automaticChecks).toBe(false);
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    const restored = new UpdateService(dependencies);
    expect(restored.status().automaticChecks).toBe(false); restored.close(); service.close();
  });
  it('disables source/portable/non-Windows hosts even when update metadata is present', async () => {
    const { service, directory } = fixture(false);
    await expect(service.execute({ action: 'check' })).rejects.toMatchObject({ code: 'UPDATES_DISABLED' });
    writeFileSync(path.join(directory, 'app-update.yml'), 'provider: github');
    expect(updatesEnabled(true, 'win32', directory, false)).toBe(true);
    expect(updatesEnabled(false, 'win32', directory, false)).toBe(false);
    expect(updatesEnabled(true, 'linux', directory, false)).toBe(false);
    expect(updatesEnabled(true, 'win32', directory, true)).toBe(false);
    expect(updatesEnabled(true, 'win32', path.join(directory, 'missing'), false)).toBe(false);
    // A Mac app updates itself only when it was built with a Developer ID.
    expect(updatesEnabled(true, 'darwin', directory, false)).toBe(false);
    expect(updatesEnabled(true, 'darwin', directory, false, true)).toBe(true);
    expect(updatesEnabled(false, 'darwin', directory, false, true)).toBe(false);
    expect(updatesEnabled(true, 'darwin', path.join(directory, 'missing'), false, true)).toBe(false);
  });
  it('opens the downloads page from any edition, updating or not', async () => {
    for (const enabled of [false, true]) {
      const { service, dependencies } = fixture(enabled); const openDownloads = vi.fn(async () => {});
      const withPage = new UpdateService({ ...dependencies, openDownloads });
      expect((await withPage.execute({ action: 'downloads' })).phase).toBe(enabled ? 'idle' : 'disabled');
      expect(openDownloads).toHaveBeenCalledOnce();
      await expect(service.execute({ action: 'downloads', url: 'https://example.com' })).rejects.toMatchObject({ code: 'INVALID_UPDATE_REQUEST' });
    }
  });
});

describe('an update another computer asks for (after 1.63.1)', () => {
  const none = () => null;
  it('says it is up to date at once, after checking now', async () => {
    const { service, updater } = fixture(); updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit('update-not-available'); });
    expect(await service.remoteUpdate(none)).toMatchObject({ state: 'current', message: expect.stringContaining('1.2.0 there is the latest') });
    expect(updater.checkForUpdates).toHaveBeenCalledOnce(); expect(updater.downloadUpdate).not.toHaveBeenCalled();
    // The updater is free again: a later check or request is not refused as busy, nor answered as a download under way.
    updater.checkForUpdates.mockImplementation(async () => { updater.emit('update-not-available'); });
    await expect(service.execute({ action: 'check' })).resolves.toMatchObject({ phase: 'current' });
    expect(await service.remoteUpdate(none)).toMatchObject({ state: 'current' });
  });
  it('answers "downloading" at once, then installs once it is ready, reading the rules again then', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart } = fixture();
    let release!: () => void; updater.downloadUpdate.mockImplementationOnce(() => new Promise<void>((resolve) => { release = () => { updater.emit('update-downloaded', { version: '1.3.0' }); resolve(); }; }));
    const refusal = vi.fn(none);
    expect(await service.remoteUpdate(refusal)).toMatchObject({ state: 'downloading', version: '1.3.0' }); expect(service.status().phase).toBe('downloading');
    // Asked again while it downloads: the same answer, nothing started twice.
    expect(await service.remoteUpdate(refusal)).toMatchObject({ state: 'downloading' }); expect(updater.downloadUpdate).toHaveBeenCalledOnce();
    release(); await vi.advanceTimersByTimeAsync(0);
    expect(refusal).toHaveBeenCalledTimes(3); expect(prepareRestart).toHaveBeenCalledWith(true, false); expect(service.status().phase).toBe('installing');
    await vi.advanceTimersByTimeAsync(1500); expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
  it('is refused before anything downloads, and says why it was not installed when something started meanwhile', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart } = fixture();
    const busy = { reason: 'running' as const, message: 'Something is running there.' };
    expect(await service.remoteUpdate(() => busy)).toMatchObject({ state: 'refused', reason: 'running' }); expect(updater.checkForUpdates).not.toHaveBeenCalled();
    let calls = 0; expect(await service.remoteUpdate(() => calls++ ? busy : null)).toMatchObject({ state: 'downloading' });
    await vi.advanceTimersByTimeAsync(0);
    expect(prepareRestart).not.toHaveBeenCalled(); expect(service.status().phase).toBe('ready'); expect(service.remoteNote).toMatch(/1\.3\.0 is downloaded there but not installed: Something is running there\./);
    // Asked again once it is free: the downloaded update installs at once.
    expect(await service.remoteUpdate(none)).toMatchObject({ state: 'installing', version: '1.3.0' }); expect(service.remoteNote).toBeNull();
  });
  it('passes on that kept channels an update would stop may stop, and installs what a check found and downloaded on its own', async () => {
    vi.useFakeTimers(); const { service, prepareRestart, updater, dependencies } = fixture(true, 'darwin'); const noted = vi.fn(); Object.assign(dependencies, { remoteInstalling: noted });
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); expect(service.status().phase).toBe('ready');
    expect(await service.remoteUpdate(none, true, 'Laptop')).toMatchObject({ state: 'installing' }); expect(prepareRestart).toHaveBeenCalledWith(true, true);
    // Who asked, and the version installing, are noted just before the installer starts, for the notice once Trace is back.
    expect(noted).not.toHaveBeenCalled(); await vi.advanceTimersByTimeAsync(1500);
    expect(noted).toHaveBeenCalledExactlyOnceWith('Laptop', '1.3.0'); expect(noted.mock.invocationCallOrder[0]).toBeLessThan(updater.quitAndInstall.mock.invocationCallOrder[0]);
  });
  it('asks again before installing one downloaded earlier, and downloads a newer one in its place', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart } = fixture();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.3.0' });
    updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit('update-available', { version: '1.4.0' }); });
    updater.downloadUpdate.mockImplementationOnce(async () => { updater.emit('update-downloaded', { version: '1.4.0' }); });
    expect(await service.remoteUpdate(none)).toMatchObject({ state: 'downloading', version: '1.4.0' }); expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0); expect(prepareRestart).toHaveBeenCalledOnce(); expect(service.status()).toMatchObject({ phase: 'installing', availableVersion: '1.4.0' });
  });
  it('follows the check under way when asked during it: installs what is ready, and lets go once nothing is newer', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart } = fixture();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    // The four-hourly check of a downloaded update: it finds the same version, which stays ready, and is installed.
    let answer!: () => void; updater.checkForUpdates.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = () => { updater.emit('update-available', { version: '1.3.0' }); resolve(); }; }));
    const checking = service.execute({ action: 'check' });
    expect(await service.remoteUpdate(none)).toMatchObject({ state: 'checking' });
    answer(); await checking; await vi.advanceTimersByTimeAsync(0);
    expect(prepareRestart).toHaveBeenCalledWith(true, false); expect(service.status().phase).toBe('installing');
    // Elsewhere: asked during a check that finds nothing newer, a later download does not install on that old request.
    const other = fixture(); let done!: () => void;
    other.updater.checkForUpdates.mockImplementationOnce(() => new Promise<void>((resolve) => { done = () => { other.updater.emit('update-not-available'); resolve(); }; }));
    const first = other.service.execute({ action: 'check' }); expect(await other.service.remoteUpdate(none)).toMatchObject({ state: 'checking' });
    done(); await first; await other.service.execute({ action: 'check' }); await other.service.execute({ action: 'download' }); await vi.advanceTimersByTimeAsync(0);
    expect(other.prepareRestart).not.toHaveBeenCalled(); expect(other.service.status().phase).toBe('ready');
  });
  it('comes back as it was, on Windows and on a Mac: hidden when noted so, and Squirrel on a Mac starts Trace again', async () => {
    for (const platform of ['win32', 'darwin']) {
      vi.useFakeTimers(); const { service, updater, dependencies, directory } = fixture(true, platform);
      // main.ts notes a hidden start when the window was not showing (remoteInstalling); here, as it would.
      Object.assign(dependencies, { remoteInstalling: (_from: string, version: string | null) => noteHiddenStart(directory, version) });
      await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
      // A Mac's install on quit turned Squirrel's restart off earlier (and its quit was called off).
      updater.autoRunAppAfterInstall = false;
      expect(await service.remoteUpdate(() => null, false, 'Laptop')).toMatchObject({ state: 'installing' }); await vi.advanceTimersByTimeAsync(1500);
      expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true); expect(updater.autoRunAppAfterInstall).toBe(true);
      // The Trace that starts on that version starts hidden in the tray, as after Restart, once; not quiet: its channels resume as designed.
      expect(takeUpdateStart(directory, '1.3.0')).toBe('hidden'); expect(startsHiddenAfterUpdate(directory, '1.3.0')).toBe(false);
      vi.useRealTimers();
    }
  });
  it('keeps no request once an install is refused, so a later download does not install on it', async () => {
    vi.useFakeTimers(); const { service, updater, prepareRestart } = fixture();
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    let answer!: () => void; updater.checkForUpdates.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = () => { updater.emit('update-available', { version: '1.3.0' }); resolve(); }; }));
    // A finds one downloaded and asks again first; B comes while that check runs and waits on it; then something starts.
    let busy = false; const refusal = () => busy ? { reason: 'running' as const, message: 'Something is running there.' } : null;
    const first = service.remoteUpdate(refusal); expect(await service.remoteUpdate(refusal)).toMatchObject({ state: 'checking' });
    busy = true; answer(); expect(await first).toMatchObject({ state: 'refused', reason: 'running' });
    // Days later a newer release downloads: neither old request installs it.
    busy = false; updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit('update-available', { version: '1.4.0' }); });
    updater.downloadUpdate.mockImplementationOnce(async () => { updater.emit('update-downloaded', { version: '1.4.0' }); });
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); await vi.advanceTimersByTimeAsync(0);
    expect(service.status()).toMatchObject({ phase: 'ready', availableVersion: '1.4.0' }); expect(prepareRestart).not.toHaveBeenCalled();
  });
  it('refuses a copy that cannot update itself, and says when it could not check', async () => {
    expect(await fixture(false).service.remoteUpdate(none)).toMatchObject({ state: 'refused', reason: 'manual', message: 'Installed Windows edition required.' });
    const { service, updater } = fixture(); updater.checkForUpdates.mockImplementationOnce(async () => { updater.emit('error', new Error('offline')); });
    await expect(service.remoteUpdate(none)).rejects.toMatchObject({ code: 'UPDATE_FAILED' }); expect(service.status().phase).toBe('error');
  });
});
describe('a Mac update gets ready before Trace refuses new channels (2026-12-12)', () => {
  /** macOS's installer taking the update in, finished when the test says. */
  const staging = () => { let finish!: (ok: boolean) => void; const stage = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; })); return { stage, finish: (ok = true) => finish(ok) }; };
  it('asked for by another computer: answers at once, and starts the restart only once the installer has the update', async () => {
    vi.useFakeTimers(); const { stage, finish } = staging(); const { service, updater, prepareRestart } = fixture(true, 'darwin');
    (service as unknown as { dependencies: { stage: typeof stage } }).dependencies.stage = stage;
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    expect(await service.remoteUpdate(() => null)).toMatchObject({ state: 'installing', message: expect.stringContaining('ready to install') });
    expect(stage).toHaveBeenCalledOnce(); expect(prepareRestart).not.toHaveBeenCalled();
    // Asked again meanwhile: it is under way, nothing staged twice.
    expect(await service.remoteUpdate(() => null)).toMatchObject({ state: 'installing' }); expect(stage).toHaveBeenCalledOnce();
    finish(); await vi.advanceTimersByTimeAsync(0);
    expect(prepareRestart).toHaveBeenCalledWith(true, false); await vi.advanceTimersByTimeAsync(1500); expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });
  it('a channel started while it got ready holds the install back, and says why', async () => {
    vi.useFakeTimers(); const { stage, finish } = staging(); const { service, updater, prepareRestart } = fixture(true, 'darwin');
    (service as unknown as { dependencies: { stage: typeof stage } }).dependencies.stage = stage;
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    let started = false; const refusal = () => started ? { reason: 'running' as const, message: 'A channel is running there.' } : null;
    expect(await service.remoteUpdate(refusal)).toMatchObject({ state: 'installing' });
    started = true; finish(); await vi.advanceTimersByTimeAsync(2000);
    expect(prepareRestart).not.toHaveBeenCalled(); expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(service.remoteNote).toMatch(/downloaded there but not installed: A channel is running there\./); expect(service.status().phase).toBe('ready');
  });
  it('Restart to install here: the installer takes the update in first, then the restart', async () => {
    const { stage, finish } = staging(); const { service, updater, prepareRestart } = fixture(true, 'darwin');
    (service as unknown as { dependencies: { stage: typeof stage } }).dependencies.stage = stage;
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' });
    const installing = service.execute({ action: 'install' });
    await vi.waitFor(() => expect(stage).toHaveBeenCalledOnce()); expect(prepareRestart).not.toHaveBeenCalled();
    finish(); await installing; expect(prepareRestart).toHaveBeenCalledOnce(); expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });
});

describe('the stability record says who started an update (2026-12-19)', () => {
  const events = (record: ReturnType<typeof vi.fn>) => record.mock.calls.map(([event, reason]) => `${event}: ${reason}`);
  it('Restart and install here is noted as the person here, after the download', async () => {
    const { service, record } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); await service.execute({ action: 'install' });
    expect(events(record)).toEqual(['update-downloaded: 1.3.0 by an automatic or manual check', 'update-installing: 1.3.0 by Restart and install here']);
  });
  it('an update a linked computer asked for is noted with that computer, at the download and at the install', async () => {
    vi.useFakeTimers(); const { service, updater, record } = fixture();
    expect(await service.remoteUpdate(() => null, false, 'Laptop')).toMatchObject({ state: 'downloading' }); await vi.advanceTimersByTimeAsync(0);
    expect(events(record)).toEqual(['update-downloaded: 1.3.0 asked by Laptop']); await vi.advanceTimersByTimeAsync(1500);
    expect(events(record)).toEqual(['update-downloaded: 1.3.0 asked by Laptop', 'update-installing: 1.3.0 asked by linked computer Laptop']); expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
  it('Restart and install asked for by a linked computer (the older route) is noted with that computer', async () => {
    vi.useFakeTimers(); const { service, record } = fixture(); await service.remoteInstall('Laptop'); await vi.advanceTimersByTimeAsync(1500);
    expect(events(record)).toContain('update-installing: 1.3.0 asked by linked computer Laptop');
  });
  it('an update that installs when Trace quits is noted as the quit, and nothing is noted when it does not install', async () => {
    const { service, record } = fixture(); await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); record.mockClear();
    service.quitting({ safe: false, kept: false }); expect(record).not.toHaveBeenCalled();
    service.quitting({ safe: true, kept: false }); expect(events(record)).toEqual(['update-installing: 1.3.0 on quit']);
    // With the screen service wanted, Trace starts again hidden: said so.
    record.mockClear(); service.quitting({ safe: true, kept: false, relaunch: true }); expect(events(record)).toEqual(['update-installing: 1.3.0 on quit (starts again hidden)']);
  });
  it('an update that is only downloaded by an automatic check installs nothing and notes no install', async () => {
    vi.useFakeTimers(); const { service, updater, record } = fixture(); service.start(); await vi.advanceTimersByTimeAsync(30_000);
    expect(service.status().phase).toBe('ready'); expect(updater.quitAndInstall).not.toHaveBeenCalled(); expect(events(record)).toEqual(['update-downloaded: 1.3.0 by an automatic or manual check']); service.close();
  });
  it('a record that cannot be written never stops the install', async () => {
    const { service, updater, record } = fixture(); record.mockImplementation(() => { throw new Error('disk full'); });
    await service.execute({ action: 'check' }); await service.execute({ action: 'download' }); await service.execute({ action: 'install' }); expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });
});
