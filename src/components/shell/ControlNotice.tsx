import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { workbench } from '../../runtime/workbench';

/**
 * What another computer did to Trace here before this start ("Restarted from Laptop.", electron trace-control-note.ts).
 * The host hands it out once, so it is asked for once per window and kept here, and stays until dismissed: a Trace that
 * came back hidden in the tray shows it when its window first opens, since this window was made then or waited hidden.
 */
let asked: Promise<string | null> | null = null; let dismissed = false;
/** Asks the host once (`ask`: a stand-in for tests); later calls get the same answer. */
export function controlNotice(ask: () => Promise<{ message: string } | null> = () => workbench<{ message: string } | null>({ action: 'control-notice' })) {
  return asked ??= ask().then((answer) => answer?.message ?? null, () => null);
}
/** For tests: as at a new window. */
export function resetControlNotice() { asked = null; dismissed = false; }

export function ControlNoticeCard({ text, onDismiss }: { text: string; onDismiss(): void }) {
  return <article className="tr-toast" aria-label="Another computer">
    <header><strong>From another computer</strong><button className="tr-toast-close icon-button small" aria-label="Dismiss the notice from another computer" onClick={onDismiss}><X /></button></header>
    <p>{text}</p>
  </article>;
}
export function ControlNotice() {
  const [text, setText] = useState<string | null>(null); const [gone, setGone] = useState(dismissed);
  useEffect(() => { let live = true; void controlNotice().then((next) => { if (live) setText(next); }); return () => { live = false; }; }, []);
  if (!text || gone) return null;
  return <ControlNoticeCard text={text} onDismiss={() => { dismissed = true; setGone(true); }} />;
}
