import { useEffect, useRef } from 'react';
import type { Session } from '../../shared/types';
import { getTerminal } from '../runtime/terminals';

/** `channel`: its number, so two channels of one engine are told apart by name ("Claude Code terminal, channel 3"). */
export function TerminalViewport({ session, name = session.config.engine, channel }: { session: Session; name?: string; channel?: number }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const entry = getTerminal(session, container.current);
    container.current.appendChild(entry.element);
    const fit = () => { if (entry.element.isConnected) { try { entry.fit.fit(); } catch { /* Detached/hidden terminals fit when shown again. */ } } };
    // At most one fit per frame: a drag reports many sizes in one frame, and each fit measures the page.
    let frame = 0; const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; fit(); }); };
    const observer = new ResizeObserver(later);
    observer.observe(container.current);
    fit();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); entry.element.remove(); };
  // Session identity owns the terminal; configuration/status updates must not recreate it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);
  return <div ref={container} className="terminal-viewport" role="region" aria-label={`${name} terminal${channel ? `, channel ${channel}` : ''}`} />;
}
