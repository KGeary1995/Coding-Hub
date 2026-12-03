import { useEffect, useRef } from 'react';
import type { Session } from '../../shared/types';
import { getTerminal } from '../runtime/terminals';

/** How long a tile's size must hold before its terminal, and the CLI in it, takes it. */
const FIT_SETTLE_MS = 120;

export function TerminalViewport({ session }: { session: Session }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const entry = getTerminal(session, container.current);
    container.current.appendChild(entry.element);
    const fit = () => { if (entry.element.isConnected) { try { entry.fit.fit(); } catch { /* Detached/hidden terminals fit when shown again. */ } } };
    // Each new size makes the CLI redraw, and a redraw cut short by the next one leaves copies of its lines behind
    // (Claude Code cannot erase lines that have scrolled up). So a tile being dragged or animated is fitted once it
    // has held its size for a moment, not at every step.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => { clearTimeout(settle); settle = setTimeout(fit, FIT_SETTLE_MS); });
    observer.observe(container.current);
    fit();
    return () => { clearTimeout(settle); observer.disconnect(); entry.element.remove(); };
  // Session identity owns the terminal; configuration/status updates must not recreate it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);
  return <div ref={container} className="terminal-viewport" role="region" aria-label={`${session.config.engine} interactive terminal`} />;
}
