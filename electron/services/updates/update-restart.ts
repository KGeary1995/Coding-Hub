import { HubError } from '../cli/engine-adapter';

/** How long Trace may refuse work as "restarting" without quitting: past Squirrel's longest wait. */
export const RESTART_LIMIT_MS = 10 * 60_000;
/** What main.ts gives it. */
export interface UpdateRestartHost {
  platform: NodeJS.Platform;
  /** main.ts's `updateRestart`: while it is set, Trace refuses new work. */
  restarting: boolean;
  quitting(): boolean;
  /** Stops automatic checks (AutoChecks.pause), and lets them run again (resume). */
  pause(): Promise<void>; resume(): void;
  /** Whether the workspace was saved; null when none is loaded. */
  saveWorkspace(): Promise<boolean | null>;
  /** Memory summaries and notes still on their way. */
  drain(): Promise<void>;
  stopKept(): void;
  /** Undoes what was set for the quit: channels to stop, and the note for the next start. */
  clear(): void;
  /** The update waits again, ready to install. */
  ready(): void;
  /** The restart never came: for the stability record. */
  record(): void;
}
/**
 * The steps of restarting to install an update, and every way it is called off: each ends with the automatic checks
 * running again, once. Kept apart from Electron so it is tested.
 */
export class UpdateRestart {
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly host: UpdateRestartHost) {}
  /** After the person's yes. `refuse` throws while something holds the update. */
  async prepare(refuse: () => void, stopKept = false): Promise<void> {
    const { host } = this; clearTimeout(this.timer); host.restarting = true;
    try {
      refuse();
      // Automatic checks end here, with their processes, as the installer leaves no time for it; they run again after the
      // restart, or here when it does not come. That takes a few seconds, so what holds the update is read once more.
      await host.pause(); refuse();
      const saved = await host.saveWorkspace();
      if (!saved) throw new HubError('UPDATE_SAVE_FAILED', saved === null ? 'Load the local workspace successfully before updating.' : 'The workspace could not be saved. Resolve the storage issue before updating.');
      await host.drain();
      if (stopKept) host.stopKept();
      this.timer = setTimeout(() => this.overdue(), RESTART_LIMIT_MS); this.timer.unref?.();
    } catch (error) { host.restarting = false; host.resume(); throw error; }
  }
  /** The installer could not be started. */
  failed(): void { this.host.restarting = false; this.host.clear(); this.host.resume(); }
  /**
   * Keep Trace open. On a Mac, where the install goes through this quit, Trace works again and the update waits, ready.
   * Windows' installer is already running by then and ends Trace itself: what the checks saved is for the next start
   * (overdue otherwise).
   */
  quitCalledOff(): void {
    if (this.host.restarting && this.host.platform !== 'win32') { this.host.restarting = false; this.host.ready(); }
    if (!this.host.restarting) this.host.resume();
  }
  /** The installer never closed Trace: it takes work again, and the update waits, ready, instead of "restarting" until a quit by hand. */
  private overdue(): void {
    if (!this.host.restarting || this.host.quitting()) return;
    this.host.restarting = false; this.host.clear(); this.host.ready(); this.host.resume(); this.host.record();
  }
}
