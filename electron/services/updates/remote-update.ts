import type { LinkedRefusal } from '../../../shared/remote';
import type { UpdatePhase } from '../../../shared/updates';

/**
 * Restart and Update asked for by a linked computer (after 1.63.1): the rules, kept apart from Electron so they can be
 * tested. main.ts reads the gate at the moment of asking; update-service.ts walks the steps.
 */
export interface RemoteGate {
  /**
   * An update here stops the channels the background runner keeps (runnerOutlivesUpdate, kit.ts): only a Mac whose Trace
   * or runner runs from App Translocation. Windows and other Macs keep them running through it.
   */
  keptStop: boolean;
  /** Trace here is already quitting, restarting or installing an update. */
  closing: boolean;
  /**
   * Work a quit would cut off and not bring back: channels outside the background runner that do not start again (a
   * terminal, a Round Table; a chat when restarting channels is off), bot runs, sign-ins, project checks, verification, Git
   * delivery, worktree changes, a backup or restore.
   */
  blocked: boolean;
  /** Channels the background runner keeps running through a quit (and through an update, unless `keptStop`). */
  kept: number;
}
export interface Refusal { reason: LinkedRefusal; message: string }
const counted = (count: number) => `${count} ${count === 1 ? 'channel' : 'channels'}`;

/** Why Trace here will not restart now, or null: kept channels go on running, every other one stops and starts again. */
export function restartRefusal(gate: RemoteGate): Refusal | null {
  if (gate.closing) return { reason: 'closing', message: 'Trace there is already quitting, restarting or installing an update.' };
  if (gate.blocked) return { reason: 'running', message: 'Something is running there that a restart would cut off (a terminal or Round Table outside the background runner, a bot run, a sign-in, a project check, Git delivery or a backup). Finish or stop it there, then try again.' };
  return null;
}
/**
 * Why Trace here will not install an update now, or null. The background runner's channels keep running through it
 * (on Windows its runner runs outside the install folder; a Mac's keeps running the replaced app's program). Where they
 * would stop (`keptStop`), only once the person who asked has confirmed that (`stopKept`), and they start again afterwards.
 */
export function updateRefusal(gate: RemoteGate, stopKept: boolean): Refusal | null {
  const refused = restartRefusal(gate); if (refused) return refused;
  if (gate.keptStop && gate.kept > 0 && !stopKept) return { reason: 'kept', message: `${counted(gate.kept)} there ${gate.kept === 1 ? 'is' : 'are'} kept running by the background runner, which runs from a copy of Trace macOS opened in App Translocation (Trace.app was not moved to Applications): updating stops ${gate.kept === 1 ? 'it' : 'them'}. Agents start again on their conversations after the update; what was running inside a terminal does not.` };
  return null;
}
/**
 * The next step of an update asked for from another computer, from where the updater is (`recovered`: the phase before
 * an error, so a failed download is tried again rather than checked from the start).
 * - `check`: ask the feed now. `download`: one was found. `install`: one is downloaded and ready.
 * - `wait`: a check or download is already under way (automatic, or asked for before); it is answered with its progress.
 * - `busy`: it is installing already.
 */
export function remoteStep(phase: UpdatePhase, recovered: 'idle' | 'available' | 'ready', busy: boolean): 'check' | 'download' | 'install' | 'wait' | 'busy' {
  if (phase === 'installing') return 'busy';
  if (busy || phase === 'checking' || phase === 'downloading') return 'wait';
  const at = phase === 'error' ? recovered : phase;
  return at === 'ready' ? 'install' : at === 'available' ? 'download' : 'check';
}
