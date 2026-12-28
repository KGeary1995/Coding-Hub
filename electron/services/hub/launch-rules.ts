import type { HubPreferences } from '../../../shared/hub';
import type { RulesApplied } from '../../../shared/ipc';
import { HubError } from '../cli/engine-adapter';
import type { RulesService } from './rules';

/** A start's error after its shared rules were applied (LaunchRules.start): main.ts handle() passes `rulesApplied` on with it. */
export class LaunchError extends HubError { constructor(code: string, message: string, readonly rulesApplied: RulesApplied) { super(code, message); } }

/**
 * The shared rules check of a channel's start (main.ts prepareLaunch and customLaunch): RulesService.launchRules, with
 * the saved rules applied to the folder first when Settings → Memory and rules allows it. `preferences` is null when the
 * saved preferences cannot be read or are invalid: then nothing is applied, as before the setting (fails closed); a valid
 * file without the setting is on. What was applied is kept by session for that start's reply or error (start).
 */
export class LaunchRules {
  private applied = new Map<string, RulesApplied>();
  constructor(private rules: () => RulesService | null | undefined, private preferences: () => HubPreferences | null) {}
  /** Throws as verifyLaunch does when the rules are not there and are not (or cannot be) applied. */
  check(run: { sessionId: string; cwd: string }) {
    const rules = this.rules(); if (!rules) return;
    const saved = this.preferences(); const done = rules.launchRules(run.cwd, saved !== null && saved.autoApplyRules !== false);
    if (done) this.applied.set(run.sessionId, { directory: run.cwd, ...(done === 'removed' ? { removed: true as const } : {}) });
  }
  /** The same once a chat runs: there is no reply left to say it in. */
  late(run: { sessionId: string; cwd: string }) { try { this.check(run); } finally { this.applied.delete(run.sessionId); } }
  /**
   * A start (`start`, which runs check on the way), with what its check applied: in its reply, never its events, and in its
   * error when it fails after that, since the files did change. A failure that is not Trace's own keeps the generic message.
   */
  async start<T extends object>(sessionId: unknown, start: () => Promise<T>): Promise<T & { rulesApplied?: RulesApplied }> {
    const id = typeof sessionId === 'string' ? sessionId : null; const take = () => { const applied = id === null ? undefined : this.applied.get(id); if (id !== null) this.applied.delete(id); return applied; };
    let started: T;
    try { started = await start(); }
    catch (error) { const applied = take(); if (!applied) throw error; throw error instanceof HubError ? new LaunchError(error.code, error.message, applied) : new LaunchError('HOST_ERROR', 'The native operation failed. Check file permissions and refresh before retrying.', applied); }
    const applied = take(); return applied ? { ...started, rulesApplied: applied } : started;
  }
}
