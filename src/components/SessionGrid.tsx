import { useShallow } from 'zustand/react/shallow';
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';
import GridLayout from 'react-grid-layout';
import { Columns2, Grid2X2, Rows2 } from 'lucide-react';
import type { Session } from '../../shared/types';
import { gridRows } from '../../shared/workspace-migration';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { mergeTiles, shownTiles } from '../state/projects';
import { openChannels, stageOf, useSidebar } from '../state/sidebar';
import { SessionTile } from './SessionTile';
import { ErrorBoundary } from './ErrorBoundary';
import { ChangesPanel } from './workspace/ChangesPanel';
import { MenuButton, type MenuItem } from './shell/MenuButton';
import { StartOrderButton } from './shell/StartOrderButton';
/** The start of a channel, a step from the start-up bundle: it takes the chat's parts with it. */
const NewChannel = lazy(() => import('./workspace/NewChannel').then((module) => ({ default: module.NewChannel })));
const CloudView = lazy(() => import('./cloud/CloudView').then((module) => ({ default: module.CloudView })));

/** The three ways to arrange the grid. */
const ARRANGEMENTS = [{ mode: 'columns' as const, icon: Columns2, label: 'Columns' }, { mode: 'rows' as const, icon: Rows2, label: 'Rows' }, { mode: 'grid' as const, icon: Grid2X2, label: 'Grid' }];

/**
 * The height of one of the grid's rows (a tile spans twelve, 8 px apart) so that `bands` rows of tiles fill a canvas
 * `height` tall. Not rounded down: the grid rounds each tile, and a whole pixel lost on each of 24 rows left up to 23 px
 * unused. One or two bands (grid, columns) always fit: the 14 px floor made a 2 × 2 grid 520 px tall, taller than the
 * canvas of a 1280 × 720 screen at 125% (488 px), so its lower tiles were cut and the grid scrolled. More bands (rows,
 * and a grid of nine channels or more) keep the floor and scroll, so their tiles stay usable. 2 px are left over: the grid rounds each tile's top and height
 * to whole pixels and the canvas's measured height is rounded too, so an exact fit reached 1.5 px past the canvas at 125%.
 */
export function gridRowHeight(height: number, bands: number) {
  const rows = bands * 12; const fit = (height - 2 - (rows - 1) * 8) / rows;
  return bands > 2 ? Math.max(14, fit) : Math.max(1, fit);
}

/** What the workspace shows (docs/plans/project-sidebar.md): one channel large, a cloud session, the start of a new one, or every open channel at once. */
export function SessionGrid() {
  const { sessions: all, focused } = useWorkspaceStore(useShallow((state) => ({ sessions: state.sessions, focused: state.focusedSessionId }))); const grid = useSidebar((state) => state.grid); const cloud = useSidebar((state) => state.cloud); const changes = useSidebar((state) => state.changes);
  // A Round Table's partner runs in the background: its lead's tile shows the table.
  const channels = useMemo(() => channelsOf(all), [all]); const stage = stageOf(focused, channels, grid, cloud);
  if (stage.kind === 'grid') return <OpenChannels channels={channels} />;
  if (stage.kind === 'cloud') return <Suspense fallback={null}><CloudView key={stage.id} id={stage.id} /></Suspense>;
  if (stage.kind === 'new') return <Suspense fallback={null}><NewChannel /></Suspense>;
  const index = channels.findIndex((session) => session.id === stage.id); const session = channels[index];
  return <><div className="session-grid-container"><h1 className="tr-sr-only">Channel {index + 1}</h1>
    <div className="focused-session"><ErrorBoundary key={session.id} label={`Channel ${index + 1}`}><SessionTile session={session} index={index} /></ErrorBoundary></div></div>
    {changes && session.config.engine !== 'shell' && <ChangesPanel session={session} />}</>;
}

/** Every open channel at once, each in its tile: dragged and sized as the person likes. Those marked finished are left out. */
function OpenChannels({ channels }: { channels: Session[] }) {
  const { tiles, setTiles, layoutMode, arrange } = useWorkspaceStore(useShallow((s) => ({ tiles: s.tiles, setTiles: s.setTiles, layoutMode: s.layoutMode, arrange: s.arrange })));
  const finished = useSidebar((state) => state.finished); const sessions = useMemo(() => openChannels(channels, finished), [channels, finished]);
  const filtered = sessions.length !== channels.length;
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => { setWidth(element.clientWidth); setHeight(element.clientHeight); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // With some hidden, the shown ones keep a layout made while they were shown, else are laid out afresh (their places
  // among the hidden ones would leave gaps); the hidden ones go below them (mergeTiles).
  const layout = useMemo(() => (filtered ? shownTiles(tiles, sessions, layoutMode) : tiles).map(({ sessionId, ...tile }) => ({ i: sessionId, ...tile })), [filtered, sessions, layoutMode, tiles]);
  // A standard tile spans twelve grid rows. Fit the selected arrangement to the
  // canvas; user-resized tiles can extend it and remain reachable by scrolling.
  const bands = layoutMode === 'rows' ? sessions.length : layoutMode === 'grid' ? gridRows(sessions.length) : Math.ceil(sessions.length / 4);
  const rowHeight = gridRowHeight(height, bands); const Arrangement = ARRANGEMENTS.find((item) => item.mode === layoutMode)?.icon ?? Grid2X2;
  return <div className="tr-grid-stage">
    <header className="tr-grid-bar"><h1>All channels</h1><span className="tr-grid-count">{sessions.length} open</span><span className="tr-spacer" /><StartOrderButton />
      <MenuButton className="tr-layout" buttonClassName="icon-button" bare ariaLabel="Layout" title="How the channels are arranged" label={<Arrangement size={16} aria-hidden="true" />} items={ARRANGEMENTS.map(({ mode, icon: Icon, label }): MenuItem => ({ label, icon: <Icon size={16} aria-hidden="true" />, role: 'menuitemradio', checked: layoutMode === mode, onSelect: () => arrange(mode) }))} /></header>
    <div ref={container} className="session-grid-container">
    {sessions.length === 0 ? <div className="project-empty ui-card" role="status"><strong>No open channels</strong><p className="ui-hint">Start one with <b>New channel</b>. Finished ones are under their project in the sidebar.</p></div>
    : width > 0 && <GridLayout
      className="session-grid"
      width={width}
      cols={12}
      rowHeight={rowHeight}
      margin={[8, 8]}
      containerPadding={[0, 0]}
      layout={layout}
      draggableHandle=".tile-drag-handle"
      draggableCancel="button,input,select,.terminal-viewport"
      compactType="vertical"
      resizeHandles={['se']}
      onLayoutChange={(next) => { const moved = next.map(({ i, x, y, w, h, minW, minH }) => ({ sessionId: i, x, y, w, h, minW: minW ?? 3, minH: minH ?? 10 })); setTiles(filtered ? mergeTiles(tiles, moved) : moved); }}
    >
      {sessions.map((session) => { const index = channels.indexOf(session); return <div key={session.id}><ErrorBoundary label={`Channel ${index + 1}`}><SessionTile session={session} index={index} /></ErrorBoundary></div>; })}
    </GridLayout>}
    </div>
  </div>;
}
