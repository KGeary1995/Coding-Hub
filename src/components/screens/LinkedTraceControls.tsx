import { useEffect, useState } from 'react';
import { Download, LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react';
import type { LinkedComputer, LinkedTraceStatus, LinkedUpdateAnswer } from '../../../shared/remote';
import { workbench } from '../../runtime/workbench';

/** How long a restart may take before the tab says Trace there has not restarted (something there may be waiting for an answer). */
export const RESTART_LATE_MS = 120_000;
const counted = (count: number) => `${count} ${count === 1 ? 'channel' : 'channels'}`;

/**
 * What Restart and Update say for a computer (pure, for tests). `status` is undefined while it is read and null from a
 * Trace there too old to say (1.63.1 or before: Update then uses the older route, and there is no Restart).
 */
export function traceControls(name: string, status: LinkedTraceStatus | null | undefined, running: number) {
  // Whether an update there stops its kept channels: as it says (a Mac in App Translocation); an earlier Trace's Mac did.
  const stops = status?.keptStop ?? status?.platform === 'darwin'; const kept = status?.kept ?? 0; const others = Math.max(0, (status?.running ?? running) - kept);
  const available = status?.update.availableVersion && status.update.phase !== 'current' ? status.update.availableVersion : null;
  const stays = [kept ? `${counted(kept)} ${kept === 1 ? 'keeps' : 'keep'} running` : '', others ? `${counted(others)} ${others === 1 ? 'stops' : 'stop'} and ${others === 1 ? 'starts' : 'start'} again on ${others === 1 ? 'its conversation' : 'their conversations'}` : ''].filter(Boolean).join('; ');
  return {
    restart: status !== null && status !== undefined,
    restartConfirm: kept + others > 0 ? `Restart Trace on ${name}? ${stays[0].toUpperCase()}${stays.slice(1)}.` : null,
    update: status?.update.canUpdate !== false,
    updateLabel: available ? `Update to ${available}` : 'Update',
    updateTitle: status?.update.canUpdate === false ? `Trace on ${name} is a source or portable copy, updated by hand there` : `Check for a newer Trace on ${name} now, then download and install it there`,
    /** Kept channels an update there stops (a Mac in App Translocation, or an earlier Trace's Mac): said plainly, and confirmed. */
    stopsKept: stops && kept > 0,
    updateConfirm: stops && kept > 0
      ? `Updating Trace on ${name} stops its ${counted(kept)} kept running in the background${status?.keptStop ? ': Trace there runs from a copy macOS opened in App Translocation' : ': on a Mac they run from the app the update replaces'}. Agents start again on their conversations afterwards; whatever was running inside a terminal does not.`
      : kept + others > 0 ? `Install the latest Trace on ${name}? It restarts there. ${stays[0].toUpperCase()}${stays.slice(1)}.` : null,
  };
}
/**
 * The status line while an update asked for from here goes on there, from its trace-status; null once it is no longer
 * under way. `ready` with no note: downloaded, and Trace there is saving its workspace to install it (UpdateService.installAsked).
 */
export function updateProgress(name: string, status: LinkedTraceStatus): { text: string; error: boolean } | null {
  const { phase, availableVersion, progress, note, message } = status.update; const version = availableVersion ?? 'the update';
  if (phase === 'checking') return { text: `Checking for an update on ${name}…`, error: false };
  if (phase === 'downloading') return { text: `Downloading ${version} on ${name}${progress !== null ? `: ${Math.round(progress)}%` : ''}…`, error: false };
  if (phase === 'installing') return { text: `Installing ${version} on ${name}; Trace there restarts.`, error: false };
  if (note) return { text: note, error: true };
  if (phase === 'error') return { text: message, error: true };
  if (phase === 'ready') return { text: `${version} is downloaded on ${name}; Trace there restarts to install it.`, error: false };
  if (phase === 'current') return { text: `Trace ${status.version} on ${name} is the latest version.`, error: false };
  return null;
}

type Confirm = 'restart' | 'update' | null;
export interface TraceButtonsProps { name: string; connected: boolean; controls: ReturnType<typeof traceControls>; busy: 'restart' | 'update' | null; restarting: boolean; onRestart(): void; onUpdate(): void }
/** Restart and Update in the computer's header. */
export function TraceButtons({ name, connected, controls, busy, restarting, onRestart, onUpdate }: TraceButtonsProps) {
  const off = !connected || Boolean(busy) || restarting;
  return <>
    {controls.restart && <button className="tr-detail-button" disabled={off} title={`Restart Trace on ${name}; channels in its background runner keep running`} onClick={onRestart}>{busy === 'restart' || restarting ? <LoaderCircle size={13} className="spin" /> : <RotateCcw size={13} className="tr-detail-icon" />}<span className="tr-detail-label">{restarting ? 'Restarting' : 'Restart'}</span></button>}
    <button className="tr-detail-button" disabled={off || !controls.update} title={controls.updateTitle} onClick={onUpdate}>{busy === 'update' ? <LoaderCircle size={13} className="spin" /> : <Download size={13} className="tr-detail-icon" />}<span className="tr-detail-label">{busy === 'update' ? 'Updating' : controls.updateLabel}</span></button>
  </>;
}
/**
 * `kept`: Trace there refused the update because channels its runner keeps would stop (its words), asked here again:
 * said even when its status could not be read again, and confirmed with stopKept.
 */
export interface TraceLineProps { name: string; controls: ReturnType<typeof traceControls>; confirm: Confirm; note: { text: string; error: boolean } | null; kept?: string | null; onConfirm(): void; onCancel(): void }
/** Under the header: a confirmation, or what the last Restart or Update did there. */
export function TraceLine({ name, controls, confirm, note, kept = null, onConfirm, onCancel }: TraceLineProps) {
  if (confirm) {
    const warn = confirm === 'update' && (controls.stopsKept || kept !== null);
    const text = confirm === 'restart' ? controls.restartConfirm : controls.stopsKept ? controls.updateConfirm : kept ?? controls.updateConfirm;
    return <div className={`ui-banner ${warn ? 'warning' : 'info'} linked-trace-confirm`} role="group" aria-label={confirm === 'restart' ? `Restart Trace on ${name}?` : `Update Trace on ${name}?`}>
      {warn && <TriangleAlert aria-hidden="true" />}<span>{text}</span>
      <button className="tr-detail-button stop" onClick={onConfirm}><span className="tr-detail-label">{confirm === 'restart' ? 'Restart' : warn ? 'Update and stop them' : 'Update'}</span></button>
      <button className="tr-detail-button" onClick={onCancel}><span className="tr-detail-label">Cancel</span></button>
    </div>;
  }
  return note ? <p className={`linked-trace-note ${note.error ? 'error-message' : 'muted'}`} role="status">{note.text}</p> : null;
}

/**
 * Restart and Update for another computer's Trace (after 1.63.1), with what each did. A restart, or an update that
 * installs, shows Restarting until the link drops and comes back (linked computers reconnect by themselves); one that
 * never drops is said to be late. A download is followed in that computer's trace-status every 3 s.
 */
export function useTraceControls(shown: LinkedComputer | undefined) {
  // Called before the tab knows its computer is still linked (hooks run every render); nothing is asked for until it is.
  const computer = shown ?? { id: '', name: '', url: null, linked: false, connected: false, error: null, channels: [] };
  const [status, setStatus] = useState<LinkedTraceStatus | null | undefined>(undefined);
  const [confirm, setConfirm] = useState<Confirm>(null); const [busy, setBusy] = useState<'restart' | 'update' | null>(null);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [restarting, setRestarting] = useState<{ down: boolean } | null>(null); const [following, setFollowing] = useState(false);
  /** Trace there refused because kept channels would stop (its message): the confirmation sends stopKept, whatever the status says. */
  const [kept, setKept] = useState<string | null>(null);
  const name = computer.name; const running = computer.channels.filter((channel) => channel.running).length;
  const read = () => !computer.id ? Promise.resolve(undefined) : workbench<LinkedTraceStatus | null>({ action: 'linked-trace-status', id: computer.id }).then((next) => { setStatus(next); return next; }).catch(() => undefined);
  useEffect(() => { setStatus(undefined); setNote(null); setConfirm(null); setRestarting(null); setFollowing(false); setKept(null); }, [computer.id]);
  useEffect(() => { if (computer.connected && !restarting) void read(); }, [computer.id, computer.connected]);
  // A download there: its progress, until it installs (then it restarts) or stops with a reason.
  useEffect(() => {
    if (!following || !computer.connected) return;
    // Downloaded, it installs once Trace there has saved (seconds); one still not installing after RESTART_LATE_MS is said.
    let readyAt = 0;
    const timer = setInterval(() => void read().then((next) => {
      if (!next) return; let line = updateProgress(name, next);
      if (next.update.phase === 'installing') { setFollowing(false); setRestarting({ down: false }); }
      if (next.update.phase === 'ready' && line && !line.error && Date.now() - (readyAt ||= Date.now()) > RESTART_LATE_MS) line = { text: `${next.update.availableVersion ?? 'The update'} is downloaded on ${name} but has not installed yet. Try Update again, or install it there.`, error: true };
      if (!line || line.error || next.update.phase === 'current') setFollowing(false);
      if (line) setNote(line);
    }), 3000);
    return () => clearInterval(timer);
  }, [following, computer.connected, computer.id]);
  // Restarting: the link drops, then connects again by itself.
  useEffect(() => {
    if (!restarting) return;
    if (!computer.connected && !restarting.down) setRestarting({ down: true });
    if (computer.connected && restarting.down) { setRestarting(null); void read().then((next) => setNote({ text: `Trace on ${name} is back${next ? ` (${next.version})` : ''}.`, error: false })); }
  }, [computer.connected, restarting]);
  useEffect(() => {
    if (!restarting || restarting.down) return;
    const timer = setTimeout(() => { setRestarting(null); setNote({ text: `Trace on ${name} has not restarted yet. Something there may be waiting for an answer, such as channels that could not be stopped.`, error: true }); }, RESTART_LATE_MS);
    return () => clearTimeout(timer);
  }, [restarting?.down]);
  const controls = traceControls(name, status, running);
  async function restart() {
    setConfirm(null); setBusy('restart'); setNote(null);
    try { setNote({ text: (await workbench<{ message: string }>({ action: 'linked-restart', id: computer.id })).message, error: false }); setRestarting({ down: false }); }
    catch (error) { setNote({ text: (error as Error).message, error: true }); }
    finally { setBusy(null); }
  }
  async function update(stopKept: boolean) {
    setConfirm(null); setKept(null); setBusy('update'); setNote(null);
    try {
      const answer = await workbench<LinkedUpdateAnswer>({ action: 'linked-trace-update', id: computer.id, ...(stopKept ? { stopKept } : {}) });
      // Its kept channels would stop (a Mac): asked here first, with the warning, then sent again.
      if (answer.state === 'refused' && answer.reason === 'kept') { setKept(answer.message); const next = await read(); if (next) setStatus({ ...next, kept: Math.max(next.kept, 1) }); setConfirm('update'); return; }
      setNote({ text: answer.message, error: answer.state === 'refused' });
      if (answer.state === 'downloading' || answer.state === 'checking') setFollowing(true);
      if (answer.state === 'installing') setRestarting({ down: false });
    } catch (error) { setNote({ text: (error as Error).message, error: true }); }
    finally { setBusy(null); }
  }
  const askRestart = () => { if (controls.restartConfirm) setConfirm('restart'); else void restart(); };
  const askUpdate = () => { if (controls.updateConfirm) setConfirm('update'); else void update(false); };
  return {
    buttons: <TraceButtons name={name} connected={computer.connected} controls={controls} busy={busy} restarting={Boolean(restarting)} onRestart={askRestart} onUpdate={askUpdate} />,
    line: <TraceLine name={name} controls={controls} confirm={confirm} note={note} kept={kept} onCancel={() => { setConfirm(null); setKept(null); }} onConfirm={() => { if (confirm === 'restart') void restart(); else void update(controls.stopsKept || kept !== null); }} />,
  };
}
