import { describe, expect, it } from 'vitest';
import { moveTileIn, tilePlace } from './workspace-store';

const tile = (sessionId: string, x: number, y: number, w = 6, h = 12) => ({ sessionId, x, y, w, h, minW: 3, minH: 10 });

describe('moving a tile with the keyboard', () => {
  const tiles = [tile('b', 6, 0), tile('a', 0, 0), tile('c', 0, 12, 12, 8)];
  it('trades place and size with its neighbour in reading order', () => {
    const moved = moveTileIn(tiles, 'b', 1);
    expect(moved.find((t) => t.sessionId === 'b')).toMatchObject({ x: 0, y: 12, w: 12, h: 8, minW: 3 });
    expect(moved.find((t) => t.sessionId === 'c')).toMatchObject({ x: 6, y: 0, w: 6, h: 12 });
    expect(moved.find((t) => t.sessionId === 'a')).toEqual(tiles[1]);
    expect(tilePlace(tiles, 'a')).toEqual({ at: 0, count: 3 }); expect(tilePlace(tiles, 'c')).toEqual({ at: 2, count: 3 });
  });
  it('does nothing past either end, or for a channel without a tile', () => {
    expect(moveTileIn(tiles, 'a', -1)).toBe(tiles); expect(moveTileIn(tiles, 'c', 1)).toBe(tiles); expect(moveTileIn(tiles, 'zz', 1)).toBe(tiles);
  });
});
