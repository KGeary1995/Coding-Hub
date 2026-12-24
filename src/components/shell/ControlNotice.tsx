import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { workbench } from '../../runtime/workbench';
import { resumeChannels } from '../../runtime/use-native-host';

/** `start`: the channels a quit's update left stopped, and the chats among them cut off mid-reply; the notice offers to start them. */
export interface Notice { message: string; start?: { sessions: string[]; interrupted: string[] } }
/**
 * What another computer did to Trace here before this start ("Restarted from Laptop.", electron trace-control-note.ts),
 * or the channels an update installed on quit did not start again.
 * The host hands it out once, so it is asked for once per window and kept here, and stays until dismissed: a Trace that
 * came back hidden in the tray shows it when its window first opens, since this window was made then or waited hidden.
 */
let asked: Promise<Notice | null> | null = null; let dismissed = false;
/** Asks the host once (`ask`: a stand-in for tests); later calls get the same answer. */
export function controlNotice(ask: () => Promise<Notice | null> = () => workbench<Notice | null>({ action: 'control-notice' })) {
  return asked ??= ask().catch(() => null);
}
/** For tests: as at a new window. */
export function resetControlNotice() { asked = null; dismissed = false; }

export function ControlNoticeCard({ text, onDismiss, onStart, count = 0 }: { text: string; onDismiss(): void; onStart?(): void; count?: number }) {
  const [label, title] = onStart ? ['Trace was updated', 'Trace was updated'] : ['Another computer', 'From another computer'];
  return <article className="tr-toast" aria-label={label}>
    <header><strong>{title}</strong><button className="tr-toast-close icon-button small" aria-label={onStart ? 'Dismiss the update notice' : 'Dismiss the notice from another computer'} onClick={onDismiss}><X /></button></header>
    <p>{text}</p>
    {onStart && <footer><button type="button" className="tr-toast-action button small primary" onClick={onStart}>{count === 1 ? 'Start it again' : 'Start them again'}</button></footer>}
  </article>;
}
export function ControlNotice() {
  const [notice, setNotice] = useState<Notice | null>(null); const [gone, setGone] = useState(dismissed);
  useEffect(() => { let live = true; void controlNotice().then((next) => { if (live) setNotice(next); }); return () => { live = false; }; }, []);
  if (!notice || gone) return null;
  const { start } = notice; const dismiss = () => { dismissed = true; setGone(true); };
  return <ControlNoticeCard text={notice.message} onDismiss={dismiss} count={start?.sessions.length} onStart={start && (() => { dismiss(); void resumeChannels(start.sessions, [], start.interrupted); })} />;
}
