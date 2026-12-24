import type { SavedChain } from './chat';
import type { LegacySavedWorkspace } from './schemas';
import { LEGACY_CHAIN_STEPS } from './schemas';
import type { GridTile, SavedWorkspace } from './types';

/**
 * What a saved workspace becomes without Trace 1.20's Gemini seat (a fixed extra seat of a hierarchy table, removed in
 * 1.21): that hidden seat (a table's `challenger`) is dropped, with any tile; the
 * hierarchy table forgets it, and a chain saved at one of its steps (second-reviewing, comparing) is at 'reviewing'.
 * Gemini terminal channels (1.19 and since) stay, and so does a Gemini CLI seat of today's tables (from 1.28): one
 * named in a table's `seats`, which 1.20 did not write. Up to 1.38 a Gemini chat that no table seats (so with a tile of
 * its own: the schema gives every other channel one) was dropped too; from 1.39 that is a Gemini chat channel, a table's
 * lead or one that led one, and stays.
 * `removedChannels`: the dropped channels the person saw (tiles), so the window can say why they are gone. `workspace`
 * is null when no channel is left; `rootDirectory` is the saved project folder either way, so it is not lost with them.
 */
export function migrateWorkspace(saved: LegacySavedWorkspace | SavedWorkspace): { workspace: SavedWorkspace | null; removedChannels: number; rootDirectory: string | null } {
  const challengers = new Set(saved.sessions.map((session) => (session.roundTable as { challenger?: string } | undefined)?.challenger).filter(Boolean));
  const gemini = new Set(saved.sessions.filter((session) => (session.config as { engine: string }).engine === 'gemini' && challengers.has(session.id)).map((session) => session.id));
  const tiled = new Set(saved.tiles.map((tile) => tile.sessionId));
  const removedChannels = [...gemini].filter((id) => tiled.has(id)).length;
  const sessions = saved.sessions.filter((session) => !gemini.has(session.id)).map((session) => {
    if (!session.roundTable) return session as SavedWorkspace['sessions'][number];
    const { challenger: _challenger, chain, ...table } = session.roundTable as typeof session.roundTable & { challenger?: string };
    return { ...session, roundTable: { ...table, ...(chain ? { chain: migrateChain(chain as unknown as Record<string, unknown>) } : {}) } } as SavedWorkspace['sessions'][number];
  });
  if (!sessions.length) return { workspace: null, removedChannels, rootDirectory: saved.rootDirectory };
  const ids = new Set(sessions.map((session) => session.id));
  // A removed tile would leave a gap the grid never closes (it only moves tiles up), so the rest are laid out again.
  const kept = saved.tiles.filter((tile) => ids.has(tile.sessionId));
  const tiles: GridTile[] = removedChannels ? arrangeChannels([...kept].sort((a, b) => a.y - b.y || a.x - b.x).map((tile) => tile.sessionId), saved.layoutMode) : kept;
  return {
    workspace: { ...saved, sessions, tiles, focusedSessionId: saved.focusedSessionId && ids.has(saved.focusedSessionId) ? saved.focusedSessionId : null },
    removedChannels, rootDirectory: saved.rootDirectory,
  };
}

/** The rows a grid of this many channels has. */
export const gridRows = (count: number) => count <= 2 ? 1 : count <= 8 ? 2 : 3;
/**
 * Tiles for channels in order, as a layout lays them out: columns wrap after four, rows stack, and the grid keeps two
 * rows up to eight channels (five to eight sit three or four across) and three above, never more than four across, the
 * most a tile's least width allows. A grid's last row with fewer channels than the first shares
 * the whole width (three channels: two above, one wide below), so no part of the window stays empty; in columns every
 * tile keeps one width. The window's arrangeTiles calls this.
 */
export function arrangeChannels(ids: string[], mode: SavedWorkspace['layoutMode']): GridTile[] {
  const columns = mode === 'rows' ? 1 : mode === 'columns' ? Math.min(4, ids.length) : Math.ceil(ids.length / gridRows(ids.length));
  // The channels of a grid's short last row (one to three, so 12 always divides evenly).
  const short = mode === 'grid' ? ids.length % columns : 0;
  return ids.map((sessionId, index) => { const width = 12 / (index < ids.length - short ? columns : short); return { sessionId, x: (index % columns) * width, y: Math.floor(index / columns) * 12, w: width, h: 12, minW: 3, minH: 10 }; });
}

/**
 * A grid as Trace arranged it up to 1.23, when a short second row kept the upper row's width (three channels: the
 * bottom-right quarter empty), laid out by today's rule. Only tiles that still stand exactly as that rule put them (the
 * person moved or resized none); any other layout is the person's and comes back as it is.
 */
export function widenShortRow(tiles: GridTile[], mode: SavedWorkspace['layoutMode']): GridTile[] {
  const columns = Math.ceil(tiles.length / 2); const width = 12 / columns;
  if (mode !== 'grid' || tiles.length < 3 || tiles.length % columns === 0) return tiles;
  return tiles.every((tile, index) => tile.x === (index % columns) * width && tile.y === Math.floor(index / columns) * 12 && tile.w === width && tile.h === 12) ? arrangeChannels(tiles.map((tile) => tile.sessionId), mode) : tiles;
}

/** A chain without Trace 1.20's Gemini steps and flags. */
function migrateChain(chain: Record<string, unknown>): SavedChain {
  const { geminiReviewed: _reviewed, compared: _compared, firstFinding: _first, blocked, step, stoppedAt, ...rest } = chain;
  const legacy = (value: unknown) => (LEGACY_CHAIN_STEPS as readonly unknown[]).includes(value) ? 'reviewing' : value;
  return { ...rest, step: legacy(step), ...(stoppedAt !== undefined ? { stoppedAt: legacy(stoppedAt) } : {}), ...(blocked && blocked !== 'challenger' ? { blocked } : {}) } as SavedChain;
}
