import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { UpdateRequest, UpdateStatus } from '../../../shared/updates';
import type { LinkedUpdateAnswer } from '../../../shared/remote';
import { HubError } from '../cli/engine-adapter';
import { remoteStep, type Refusal } from './remote-update';

interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  autoRunAppAfterInstall: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}
interface Dependencies {
  version: string;
  enabled: boolean;
  disabledReason: string;
  storageDirectory: string;
  /** process.platform: Windows installs on quit through the updater's own quit handler, a Mac through Squirrel (quitting). */
  platform?: string;
  updater: Updater;
  publish: (status: UpdateStatus) => void;
  /** What holds the update back, as the error says it (update-holds.ts), or null: channels by name `here`, only kinds and counts `there` (another computer or a phone). */
  held: (where: 'here' | 'there') => string | null;
  /**
   * `remote`: asked for from a linked computer, so no one is here to answer a dialog. `stopKept`: that computer confirmed
   * that kept channels an update here would stop do stop (a Mac in App Translocation, remote-update.ts), so they do not
   * hold it back and are stopped as Trace quits.
   */
  prepareRestart: (remote?: boolean, stopKept?: boolean) => Promise<boolean>;
  installationFailed?: () => void;
  /**
   * The stability record (hostHealth): `update-downloaded` and `update-installing`, each with who or what asked, so a later
   * look at it says why Trace restarted. Never throws into an install.
   */
  record?: (event: string, reason: string) => void;
  /**
   * An update another computer asked for is about to install (`from`: its name, `version`: the one installing): main.ts
   * notes it for the Trace that starts after (trace-control-note.ts). Called just before the installer starts.
   */
  remoteInstalling?: (from: string, version: string | null) => void;
  /** Opens the public downloads page, for editions that are updated by hand. */
  openDownloads?: () => Promise<void>;
  /**
   * A Mac: hands the downloaded update to macOS's installer (Squirrel) and resolves once it has taken it in (false when it
   * could not). Done before Trace says it is restarting, which refuses new channels: taking in the update takes a minute
   * or more, and quitAndInstall alone did it after, so channels could not start all that time (2026-12-12).
   */
  stage?: () => Promise<boolean>;
}
/** An update another computer asked for: its rules, read again when it is ready to install, and whether kept channels it would stop may stop. */
type Asked = { refusal: () => Refusal | null; stopKept: boolean; from: string; staged?: boolean };
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['status', 'check', 'download', 'install', 'downloads']) }).strict(),
  z.object({ action: z.enum(['automatic', 'install-on-quit']), enabled: z.boolean() }).strict(),
]);

/** Only the native host selects the release provider. Renderer requests contain no URLs. */
/** How long Restart to install waits for GitHub before installing the update it has: offline, the check's own time limit is far longer. */
const RECHECK_LIMIT_MS = 10_000;
export class UpdateService {
  private state: UpdateStatus;
  private settingsPath: string;
  private timer?: ReturnType<typeof setTimeout>;
  private interval?: ReturnType<typeof setInterval>;
  private busy = false;
  private recoveryPhase: 'idle' | 'available' | 'ready' = 'idle';
  constructor(private dependencies: Dependencies) {
    this.settingsPath = path.join(dependencies.storageDirectory, 'updates.json');
    let automaticChecks = true; let installOnQuit = true;
    try {
      const parsed = z.object({ automaticChecks: z.boolean(), installOnQuit: z.boolean().optional() }).strict().parse(JSON.parse(readFileSync(this.settingsPath, 'utf8')));
      automaticChecks = parsed.automaticChecks; installOnQuit = parsed.installOnQuit ?? true;
    } catch { /* Invalid/missing preferences use the default; no credentials are stored here. */ }
    this.state = { phase: dependencies.enabled ? 'idle' : 'disabled', version: dependencies.version, availableVersion: null, progress: null, lastChecked: null, automaticChecks, installOnQuit, message: dependencies.enabled ? 'Ready to check for stable releases.' : dependencies.disabledReason };
    const updater = dependencies.updater;
    updater.autoDownload = false;
    // Off unless quitting turns it on for Trace's own quit: any other quit (a second one while Trace shuts down) installs
    // nothing. On Windows it is on only while a download runs, so the updater adds its quit handler then (download).
    // A Mac's Squirrel would install whatever quit came, so there quitting installs instead.
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on('update-available', (info: { version: string }) => {
      if (this.late) return;
      // Checked again with one downloaded (recheck): the same version stays ready to install; a newer one replaces it.
      if (this.recoveryPhase === 'ready' && info.version === this.state.availableVersion) return;
      this.recoveryPhase = 'available';
      this.set({ phase: 'available', availableVersion: info.version, progress: null, message: `Version ${info.version} is available to download.` });
    });
    updater.on('update-not-available', () => {
      if (this.late) return;
      this.recoveryPhase = 'idle';
      this.set({ phase: 'current', availableVersion: null, progress: null, message: 'You have the latest stable release.' });
    });
    updater.on('download-progress', (info: { percent: number }) => {
      if (this.state.phase === 'downloading') this.set({ progress: Number.isFinite(info.percent) ? Math.max(0, Math.min(100, info.percent)) : null });
    });
    updater.on('update-downloaded', (info: { version: string }) => {
      this.logged('update-downloaded', `${info.version}${this.asked ? ` asked by ${this.asked.from}` : this.installs ? ' for an install being started' : ' by an automatic or manual check'}`);
      this.recoveryPhase = 'ready';
      this.set({ phase: 'ready', availableVersion: info.version, progress: 100, message: this.readyMessage() });
    });
    // While a check that was given up on is out, an error is held until it ends: its own is not heard, any other is.
    updater.on('error', (error: unknown) => { if (this.late) this.unheard.push(error); else this.fail(); });
  }
  /** One line in the stability record (`record`); a failure to write it never stops an update. */
  private logged(event: string, reason: string) { try { this.dependencies.record?.(event, reason); } catch { /* The record is for diagnosis only. */ } }
  private get windows() { return (this.dependencies.platform ?? process.platform) === 'win32'; }
  private readyMessage() { return this.state.installOnQuit ? 'Update downloaded. It installs when you quit Trace, or restart now to install it.' : 'Update downloaded. Choose Restart and install to install it.'; }
  status(): UpdateStatus { return { ...this.state }; }
  /** Windows' quit handler is added when a download ends, and only while autoInstallOnAppQuit is on: on just for that. */
  private async download() {
    const updater = this.dependencies.updater; if (this.windows) updater.autoInstallOnAppQuit = true;
    // Another computer asked for this update: it installs now that it is here, if nothing holds it back by then. A failed
    // download lets go of it too, so a later one does not install and restart on an old request.
    try { await updater.downloadUpdate(); } finally { updater.autoInstallOnAppQuit = false; this.followAsked(); }
  }
  /**
   * After a download or a check, what an update another computer asked for does: installs one that is ready, downloads
   * one a check found (with automatic checks off, nothing else would), and is let go of otherwise (up to date, failed).
   */
  private followAsked() {
    const asked = this.asked; if (!asked) return;
    if (this.state.phase === 'available') { setTimeout(() => void this.execute({ action: 'download' }).catch(() => {}), 0); return; }
    this.asked = null; if (this.state.phase === 'ready') setTimeout(() => void this.installAsked(asked), 0);
  }
  /**
   * Installs an update another computer asked for and starts Trace again: noted first (remoteInstalling, who asked and
   * whether to start hidden). On a Mac, Squirrel starts it again only with autoRunAppAfterInstall, which quitting turns off.
   * Silent on Windows: nobody may be there, and the assisted installer's Finish page would wait for a click while the
   * screen service it stopped cannot reach it. `--force-run` starts Trace once done; a Mac ignores both arguments.
   */
  private remoteQuitAndInstall(from: string, version: string | null) {
    this.logged('update-installing', `${version ?? 'update'} asked by linked computer ${from}`);
    this.dependencies.remoteInstalling?.(from, version); this.dependencies.updater.autoRunAppAfterInstall = true; this.dependencies.updater.quitAndInstall(true, true);
  }
  /** A Mac's installer is taking the update in for an install another computer asked for (stage). */
  private staging = false;
  /** An update another computer asked for, to install once downloaded: its rules, read again then (remote-update.ts). */
  private asked: Asked | null = null;
  /** Restart to install, or the older update from a linked computer, is under way and installs by itself: nothing is asked beside it. */
  private installs = false;
  /** Why the update another computer asked for was not installed once downloaded, for that computer's tab. */
  private note: string | null = null;
  get remoteNote() { return this.note; }
  private async installAsked(asked: Asked): Promise<LinkedUpdateAnswer> {
    // This is the answer to every request waiting on it: installed or refused, none is kept for a later download.
    this.asked = null; const version = this.state.availableVersion; const refused = asked.refusal();
    if (refused) { this.note = `Trace ${version ?? 'update'} is downloaded there but not installed: ${refused.message}`; return { state: 'refused', ...refused, version }; }
    // A Mac's installer takes the update in first, after the answer, with channels still free to start: one that starts
    // meanwhile holds the install back (refusal, asked again), and it installs when Trace next quits.
    if (this.dependencies.stage && !asked.staged) {
      this.busy = true; this.staging = true; this.set({ message: 'Getting the update ready to install…' });
      void this.dependencies.stage().catch(() => false).then(() => { this.busy = false; this.staging = false; this.set({ message: this.readyMessage() }); return this.installAsked({ ...asked, staged: true }); }).catch(() => {});
      return { state: 'installing', version, message: `Getting Trace ${version ?? 'update'} ready to install there. It restarts in a minute or two, unless a channel starts there meanwhile.` };
    }
    try { if (!await this.dependencies.prepareRestart(true, asked.stopKept)) throw new HubError('UPDATE_FAILED', 'Trace there could not get ready to restart.'); }
    catch (error) { this.note = `Trace ${version ?? 'update'} is downloaded there but not installed: ${error instanceof HubError ? error.message : 'it could not get ready to restart.'}`; return { state: 'refused', reason: 'saving', version, message: this.note }; }
    this.note = null; this.set({ phase: 'installing', message: 'Restarting to install the update…' });
    // After the answer has gone; a throw here would otherwise leave Trace refusing everything as 'restarting'.
    setTimeout(() => { try { this.remoteQuitAndInstall(asked.from, version); } catch { this.fail(); } }, 1500);
    return { state: 'installing', version, message: `Installing Trace ${version ?? 'update'} there. It restarts and is back in about a minute.` };
  }
  /**
   * Update asked for by a linked computer (after 1.63.1), answered at once: it checks the feed now and says it is up to
   * date, or starts the download and installs once it is ready (`refusal` is asked then, as for an update the person
   * starts here), or installs one already downloaded. The other computer follows the download in /api/trace-status.
   */
  async remoteUpdate(refusal: () => Refusal | null, stopKept = false, from = 'another computer'): Promise<LinkedUpdateAnswer> {
    if (!this.dependencies.enabled) return { state: 'refused', reason: 'manual', version: null, message: this.state.message };
    let step = remoteStep(this.state.phase, this.recoveryPhase, this.busy); const version = () => this.state.availableVersion;
    if (this.staging) return { state: 'installing', version: version(), message: 'Trace there is getting the update ready to install.' };
    if (step === 'busy') return { state: 'installing', version: version(), message: 'Trace there is already installing an update.' };
    if (step === 'install' && !refusal()) {
      // One downloaded earlier may no longer be the newest (as for Restart to install): asked again first, for at most
      // RECHECK_LIMIT_MS, and a newer one is downloaded in its place.
      this.busy = true; try { await this.recheck(true); } finally { this.busy = false; }
      step = remoteStep(this.state.phase, this.recoveryPhase, this.busy);
    }
    if (step === 'install') return this.installAsked({ refusal, stopKept, from });
    // Refused before anything is downloaded, so the person hears it now rather than after the download.
    const refused = refusal(); if (refused) return { state: 'refused', ...refused, version: version() };
    this.note = null; if (!this.installs) this.asked = { refusal, stopKept, from };
    if (step === 'wait') return this.state.phase === 'checking' ? { state: 'checking', version: null, message: 'Trace there is checking for an update.' } : { state: 'downloading', version: version(), message: `Trace there is downloading ${version() ?? 'the update'}; it installs once it is ready.` };
    this.busy = true;
    try {
      if (step === 'check') {
        this.set({ phase: 'checking', lastChecked: new Date().toISOString(), message: 'Checking GitHub for stable releases…' }); await this.dependencies.updater.checkForUpdates();
        if (this.state.phase === 'current') { this.busy = false; this.asked = null; return { state: 'current', version: null, message: `Trace ${this.dependencies.version} there is the latest version.` }; }
        if (this.state.phase !== 'available') throw new Error('no answer');
      }
      this.set({ phase: 'downloading', progress: 0, message: 'Downloading and verifying the update…' });
    } catch { this.busy = false; this.asked = null; this.fail(); throw new HubError('UPDATE_FAILED', 'Trace there could not check for updates. Check its connection.'); }
    // The download goes on after the answer; installAsked follows it (download).
    void this.download().catch(() => { this.asked = null; this.fail(); }).finally(() => { this.busy = false; });
    return { state: 'downloading', version: version(), message: `Downloading Trace ${version() ?? 'update'} there. It installs and restarts once it is ready.` };
  }
  /**
   * Trace is quitting (main.ts, once channels were stopped or left to the background runner and storage is saved):
   * whether a downloaded update installs now. `safe`: nothing was left running that the installer would meet; `kept`:
   * channels keep running in the background runner that a Mac's update would stop (main.ts keptThroughUpdate: only from
   * App Translocation; elsewhere they keep running the replaced app's program, and Squirrel installs). On Windows
   * the updater installs on its own quit handler (false returned: quit as usual); on a Mac true means quitAndInstall
   * was called and quits Trace itself once Squirrel has the update. `relaunch` (Windows): the screen service is wanted
   * (ScreenShare.shared), which the installer stops and only Trace starts again, so the installer starts Trace after
   * it, hidden in the tray (startsHiddenAfterUpdate): the updater's quit handler would install with no relaunch.
   */
  quitting({ safe, kept, giveUp, relaunch = false }: { safe: boolean; kept: boolean; giveUp?: () => void; relaunch?: boolean }): boolean {
    const install = this.dependencies.enabled && this.state.installOnQuit && this.recoveryPhase === 'ready' && this.state.phase !== 'installing' && safe;
    const onQuit = () => this.logged('update-installing', `${this.state.availableVersion ?? 'update'} on quit${this.windows && relaunch ? ' (starts again hidden)' : ''}`);
    if (this.windows) {
      const updater = this.dependencies.updater; updater.autoInstallOnAppQuit = install && !relaunch; if (install) onQuit(); if (!install || !relaunch) return false;
      // Silent with --force-run: the installer starts Trace once done. It passes only --updated, so a note says to start hidden.
      // Quiet: the person quit Trace; it comes back only for the start service, so nothing starts again unattended.
      try { noteHiddenStart(this.dependencies.storageDirectory, this.state.availableVersion, Date.now(), true); updater.quitAndInstall(true, true); }
      catch { rmSync(path.join(this.dependencies.storageDirectory, HIDDEN_START_FILE), { force: true }); /* Quits as usual; the update stays for the next quit or Restart and install. */ }
      return false;
    }
    if (!install || kept) return false;
    onQuit(); this.giveUp = giveUp;
    try { this.dependencies.updater.autoRunAppAfterInstall = false; this.dependencies.updater.quitAndInstall(); return true; } catch { this.giveUp = undefined; return false; }
  }
  /** Trace was opened again while a Mac quits to install: it opens again, on the new version, once installed. */
  reopenAfterInstall() { if (this.giveUp) this.dependencies.updater.autoRunAppAfterInstall = true; return Boolean(this.giveUp); }
  /** The restart to install was called off (main.ts quitAborted: Keep Trace open on a Mac): the update is ready again, for the next quit or Restart and install. */
  installCalledOff() { if (this.state.phase === 'installing') this.set({ phase: 'ready', progress: 100, message: this.readyMessage() }); }
  private set(patch: Partial<UpdateStatus>) { this.state = { ...this.state, ...patch }; this.dependencies.publish(this.status()); }
  /** A Mac quitting to install (quitting): told when the updater fails, so Trace quits instead of waiting. */
  private giveUp?: () => void;
  private fail() { const giveUp = this.giveUp; this.giveUp = undefined; giveUp?.(); if (this.state.phase === 'installing') this.dependencies.installationFailed?.(); this.set({ phase: 'error', message: 'Update failed. Check your connection and that a stable GitHub release includes its installer and update feed (latest.yml, or latest-mac.yml on a Mac), then retry.' }); }
  start() {
    if (!this.dependencies.enabled || !this.state.automaticChecks || this.timer || this.interval) return;
    // 'available' too: a release found but not downloaded yet may have been replaced by a newer one since. And 'ready':
    // a Trace left open for days installed the first update it downloaded, though newer ones had come out since.
    // What a check finds is downloaded at once, so it is ready to install when Trace quits or restarts (1.51.0).
    const check = () => { if (!this.busy && ['idle', 'current', 'available', 'ready', 'error'].includes(this.state.phase)) void this.execute({ action: 'check' }).then(() => this.state.automaticChecks && this.state.phase === 'available' ? this.execute({ action: 'download' }) : undefined).catch(() => {}); };
    this.timer = setTimeout(() => { this.timer = undefined; check(); }, 30_000);
    this.interval = setInterval(check, 4 * 60 * 60 * 1000);
    this.timer.unref?.(); this.interval.unref?.();
  }
  /** A recheck that stopped waiting (`limited`) and is still out: what it says late is not heard, as the update went on installing. */
  private late: Promise<unknown> | null = null; private unheard: unknown[] = [];
  /**
   * Asks again while an update is downloaded: the same version stays ready (update-available ignores it); a newer one
   * becomes available, to download in its place. A check that fails leaves the downloaded one ready to install, as does
   * one that has not answered in RECHECK_LIMIT_MS when `limited` (Restart to install, offline).
   */
  private async recheck(limited = false) {
    const version = this.state.availableVersion;
    this.set({ phase: 'checking', lastChecked: new Date().toISOString(), message: 'Checking GitHub for a newer release…' });
    // A check given up on earlier and still out is waited on again (the updater runs one at a time), and heard now.
    const check = this.late ?? this.dependencies.updater.checkForUpdates(); this.late = null; let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([check.then(() => true, () => true), ...(limited ? [new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), RECHECK_LIMIT_MS); })] : [])]);
    clearTimeout(timer);
    if (!answered) {
      this.late = check;
      void check.then(() => undefined, (error: unknown) => error).then((own) => { if (this.late === check) this.late = null; const others = this.unheard.filter((error) => error !== own); this.unheard = []; if (others.length) this.fail(); });
    }
    if (this.state.phase === 'checking' || (this.state.phase === 'error' && this.recoveryPhase === 'ready')) this.set({ phase: 'ready', availableVersion: version, progress: 100, message: this.readyMessage() });
  }
  close() { if (this.timer) clearTimeout(this.timer); if (this.interval) clearInterval(this.interval); this.timer = undefined; this.interval = undefined; }
  /**
   * Restart and install, asked for from a linked computer: checks for and downloads the update first if needed, then
   * restarts shortly after answering, so the answer reaches that computer. Returns what will happen, in its words.
   */
  async remoteInstall(from = 'another computer'): Promise<string> {
    if (!this.dependencies.enabled) throw new HubError('UPDATES_DISABLED', this.state.message);
    if (this.busy) throw new HubError('UPDATE_BUSY', 'An update is already being checked or downloaded there. Try again in a minute.');
    const held = this.dependencies.held('there'); if (held) throw new HubError('ACTIVE_SESSIONS', held);
    this.busy = true; this.installs = true; this.asked = null;
    try {
      // One downloaded earlier may no longer be the newest: asked again first, so the newest one is installed.
      if ((this.state.phase === 'error' ? this.recoveryPhase : this.state.phase) === 'ready') await this.recheck(true);
      const phase = this.state.phase === 'error' ? this.recoveryPhase : this.state.phase;
      if (phase === 'idle' || phase === 'current' || phase === 'available') {
        if (phase !== 'available') { this.set({ phase: 'checking', lastChecked: new Date().toISOString(), message: 'Checking GitHub for stable releases…' }); await this.dependencies.updater.checkForUpdates(); }
        if (this.state.phase === 'current') return `Trace ${this.dependencies.version} there is already the latest version.`;
        if (this.state.phase !== 'available') throw new HubError('UPDATE_FAILED', 'Trace there could not check for updates. Check its connection.');
        this.set({ phase: 'downloading', progress: 0, message: 'Downloading and verifying the update…' }); await this.download();
      }
      if (this.state.phase !== 'ready') throw new HubError('UPDATE_FAILED', 'Trace there could not download the update.');
      if (!await this.dependencies.prepareRestart(true)) throw new HubError('UPDATE_FAILED', 'Trace there could not get ready to restart.');
      const version = this.state.availableVersion;
      this.set({ phase: 'installing', message: 'Restarting to install the update…' });
      // A throw here would otherwise leave Trace refusing everything as 'restarting' until restarted by hand.
      setTimeout(() => { try { this.remoteQuitAndInstall(from, version); } catch { this.fail(); } }, 1500);
      return `Installing Trace ${version ?? 'update'} there. It restarts and is back in about a minute.`;
    } catch (error) {
      if (error instanceof HubError) throw error;
      this.fail(); throw new HubError('UPDATE_FAILED', 'Trace there could not download the update. Check its connection.');
    } finally { this.busy = false; this.installs = false; }
  }
  async execute(payload: unknown): Promise<UpdateStatus> {
    const parsed = requestSchema.safeParse(payload);
    if (!parsed.success) throw new HubError('INVALID_UPDATE_REQUEST', 'Invalid update request.');
    const request: UpdateRequest = parsed.data;
    if (request.action === 'status') return this.status();
    if (request.action === 'downloads') { await this.dependencies.openDownloads?.(); return this.status(); }
    if (request.action === 'automatic' || request.action === 'install-on-quit') {
      const next = request.action === 'automatic' ? { automaticChecks: request.enabled, installOnQuit: this.state.installOnQuit } : { automaticChecks: this.state.automaticChecks, installOnQuit: request.enabled };
      mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      const temporary = `${this.settingsPath}.tmp`;
      writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
      renameSync(temporary, this.settingsPath);
      this.set(next);
      if (this.state.phase === 'ready') this.set({ message: this.readyMessage() });
      if (request.action === 'automatic') { this.close(); this.start(); }
      return this.status();
    }
    if (!this.dependencies.enabled) throw new HubError('UPDATES_DISABLED', this.state.message);
    if (this.busy) throw new HubError('UPDATE_BUSY', 'An update operation is already in progress.');
    const phase = this.state.phase === 'error' ? this.recoveryPhase : this.state.phase;
    if (request.action === 'check' && !['idle', 'current', 'available', 'ready'].includes(phase)) throw new HubError('UPDATE_STATE', 'Finish the update in progress before checking again.');
    if (request.action === 'download' && phase !== 'available') throw new HubError('UPDATE_STATE', 'Check for an available update before downloading.');
    if (request.action === 'install' && phase !== 'ready') throw new HubError('UPDATE_STATE', 'Download the update before installing.');
    this.busy = true;
    try {
      if (request.action === 'check') {
        // An update another computer asked for while this check ran ('wait' in remoteStep) follows what it found.
        try {
          if (phase === 'ready') await this.recheck();
          else { this.set({ phase: 'checking', lastChecked: new Date().toISOString(), message: 'Checking GitHub for stable releases…' }); await this.dependencies.updater.checkForUpdates(); }
        } finally { this.followAsked(); }
      } else if (request.action === 'download') {
        this.set({ phase: 'downloading', progress: 0, message: 'Downloading and verifying the update…' });
        await this.download();
      } else {
        // Restart to install, here: an update another computer asked for before is this one, or (cancelled here) none.
        this.asked = null; this.installs = true;
        const held = this.dependencies.held('here'); if (held) throw new HubError('ACTIVE_SESSIONS', held);
        // Restart to install: a newer release than the one downloaded is downloaded first, so the newest is installed.
        await this.recheck(true);
        if (this.state.phase === 'available') { this.set({ phase: 'downloading', progress: 0, message: 'Downloading and verifying the newest update…' }); await this.download(); }
        if (this.state.phase !== 'ready') return this.status();
        // A Mac's installer takes the update in before the restart refuses new channels (stage); prepareRestart then
        // refuses if one started meanwhile.
        if (this.dependencies.stage) { this.set({ message: 'Getting the update ready to install…' }); await this.dependencies.stage().catch(() => false); this.set({ message: this.readyMessage() }); }
        if (!await this.dependencies.prepareRestart()) return this.status();
        this.set({ phase: 'installing', message: 'Restarting to install the update…' });
        this.logged('update-installing', `${this.state.availableVersion ?? 'update'} by Restart and install here`);
        this.dependencies.updater.quitAndInstall(false, true);
      }
    } catch (error) {
      if (error instanceof HubError) throw error;
      this.fail();
    } finally { this.busy = false; this.installs = false; }
    return this.status();
  }
}

/**
 * Written as Windows installs an update on quit and starts Trace again (UpdateService.quitting), or as an update another
 * computer asked for installs while Trace's window was not showing (main.ts, either system); read once at the next start.
 */
const HIDDEN_START_FILE = 'update-start-hidden.json';
/** An install that does not happen after all (called off, or the install script gave up): nothing to start hidden for. */
export function dropHiddenStart(storageDirectory: string) { try { rmSync(path.join(storageDirectory, HIDDEN_START_FILE), { force: true }); } catch { /* The version check still holds. */ } }
/**
 * The Trace that starts on `version` (the one installing) starts hidden in the tray (takeUpdateStart). `quiet`: after
 * the person's own quit (Windows' install on quit with the start service wanted), it also starts hidden with closing
 * to the tray off, and starts none of the quit's channels again. Throws if it cannot be written.
 */
export function noteHiddenStart(storageDirectory: string, version: string | null, now = Date.now(), quiet = false) {
  writeFileSync(path.join(storageDirectory, HIDDEN_START_FILE), JSON.stringify({ version, at: now, ...(quiet ? { quiet } : {}) }), { mode: 0o600 });
}
/**
 * Started by the installer after an update installed on quit (UpdateService.quitting): start hidden in the tray. Only on
 * the version that was being installed, within ten minutes, so a failed install does not hide the window of the Trace
 * the person opens next. The note is removed either way.
 */
export function takeUpdateStart(storageDirectory: string, version: string, now = Date.now()): 'hidden' | 'quiet' | null {
  const file = path.join(storageDirectory, HIDDEN_START_FILE);
  try { const note = z.object({ version: z.string().nullable(), at: z.number(), quiet: z.boolean().optional() }).parse(JSON.parse(readFileSync(file, 'utf8'))); return note.version === version && now >= note.at && now - note.at < 10 * 60 * 1000 ? note.quiet ? 'quiet' : 'hidden' : null; }
  catch { return null; } finally { try { rmSync(file, { force: true }); } catch { /* Read again next start; the version check still holds. */ } }
}
export const startsHiddenAfterUpdate = (storageDirectory: string, version: string, now = Date.now()) => takeUpdateStart(storageDirectory, version, now) !== null;

/**
 * The installed Windows edition updates itself, and so does a Mac app built with a Developer ID (`macUpdates`, from
 * `traceMacUpdates` in its package.json): macOS installs an update only if it is signed by the same developer.
 */
export function updatesEnabled(packaged: boolean, platform: string, resourcesPath: string, portable: boolean, macUpdates = false): boolean {
  return packaged && (platform === 'win32' ? !portable : platform === 'darwin' && macUpdates) && existsSync(path.join(resourcesPath, 'app-update.yml'));
}
