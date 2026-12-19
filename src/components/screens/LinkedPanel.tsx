import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, CircleAlert, LoaderCircle, RotateCcw } from 'lucide-react';
import type { LinkedComputer } from '../../../shared/remote';
import { workbench } from '../../runtime/workbench';
import type { WorkbenchRequest, WorkbenchResponse } from '../../../shared/workbench';

/**
 * One of another computer's views on its tab (Usage, Tasks, Memory, Settings): read from that computer when it opens and
 * on Refresh, with a way back to its channels. An older Trace there that lacks the route, or a refusal in its own words,
 * is said as the host words it. `read` is the request for this computer's answer; `children` draws it.
 */
export function LinkedPanel<T extends WorkbenchResponse>({ computer, title, request, onChannels, children }: { computer: LinkedComputer; title: string; request: (id: string) => WorkbenchRequest; onChannels: () => void; children: (data: T, reload: () => void) => ReactNode }) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState(''); const asked = useRef(0);
  const load = () => { const mine = ++asked.current; setError(''); void workbench<T>(request(computer.id)).then((answer) => { if (mine === asked.current) setData(answer); }).catch((reason: Error) => { if (mine === asked.current) setError(reason.message); }); };
  useEffect(() => { setData(null); load(); return () => { asked.current++; }; }, [computer.id]);
  return <section className="linked-panel" aria-label={`${title} on ${computer.name}`}>
    <div className="linked-history-head"><button className="tr-detail-button" onClick={onChannels}><ArrowLeft size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Channels</span></button><h2 className="linked-panel-title">{title}</h2><span className="tr-spacer" />
      <button className="tr-detail-button" title="Read it again" disabled={data === null && !error} onClick={load}><RotateCcw size={13} className="tr-detail-icon" aria-hidden="true" /><span className="tr-detail-label">Refresh</span></button></div>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
    {!error && data === null && <div className="ui-empty linked-empty" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h3>Reading {computer.name}…</h3></div>}
    {data !== null && children(data, load)}
  </section>;
}
/** The line a change made on that computer says, under its controls: what was done, or what the computer answered. */
export function useNote() {
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const line = note && <p className={note.error ? 'error-message' : 'muted'} role={note.error ? 'alert' : 'status'}>{note.text}</p>;
  return { line, say: (text: string) => setNote({ text, error: false }), fail: (reason: unknown) => setNote({ text: (reason as Error).message, error: true }), clear: () => setNote(null) };
}
