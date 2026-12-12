import type { ReactNode } from 'react';
import { Waypoints } from 'lucide-react';
import { TOOL_SOURCES, type ToolOrigin } from '../../shared/tool-sources';
import { ENGINE_ICONS } from './tile/engine-icons';

/** A group's mark: the engine whose tools it holds, or Trace's for its own. */
function OriginMark({ origin }: { origin: ToolOrigin }) {
  const engine = TOOL_SOURCES[origin].engine; const Glyph = engine ? ENGINE_ICONS[engine] : Waypoints;
  return <span className={`ui-avatar small ${engine ?? 'accent'}`} aria-hidden="true"><Glyph /></span>;
}
/** The small badge each item carries: where it comes from. */
export function OriginBadge({ origin }: { origin: ToolOrigin }) { return <span className={`ui-badge tool-origin ${origin}`}>{TOOL_SOURCES[origin].badge}</span>; }

/**
 * One source's group in Settings → Tools and the bot pickers (shared/tool-sources.ts): a heading with its count (said as
 * "N items" to a screen reader) and one plain line about it, which collapses: the summary's chevron (ui.css) turns when
 * it is open. `open`: at first (a search that finds something inside opens it).
 */
export function ToolGroup({ origin, count, open, children }: { origin: ToolOrigin; count: number; open: boolean; children: ReactNode }) {
  const source = TOOL_SOURCES[origin];
  // Keyed on `open` so a search that finds something inside opens a group the person had closed.
  return <details key={String(open)} className="tool-group" open={open} data-origin={origin}>
    <summary><OriginMark origin={origin} /><span className="tool-group-title"><strong>{source.title}</strong><small>{source.about}</small></span>{count > 0 && <span className="ui-count neutral"><span aria-hidden="true">{count}</span><span className="tr-visually-hidden">{`${count} ${count === 1 ? 'item' : 'items'}`}</span></span>}</summary>
    <div className="tool-group-body">{children}</div>
  </details>;
}
