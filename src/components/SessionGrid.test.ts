import { describe, expect, it } from 'vitest';
import { gridRowHeight } from './SessionGrid';

/** The height a band of tiles takes: twelve rows and the eleven 8 px gaps between them. */
const tile = (row: number) => 12 * row + 11 * 8;

describe('gridRowHeight', () => {
  it('fits two bands of tiles in a short canvas (1280 × 720 at 125%: 488 px) instead of letting them scroll', () => {
    const total = 2 * tile(gridRowHeight(488, 2)) + 8;
    expect(total).toBeLessThanOrEqual(486); expect(total).toBeGreaterThan(485);
  });
  it('uses all of the canvas but the 2 px the grid’s rounding may take, not the pixels a rounded-down row lost', () => {
    expect(tile(gridRowHeight(776, 2)) * 2 + 8).toBeCloseTo(774);
    expect(tile(gridRowHeight(632, 1))).toBeCloseTo(630);
  });
  it('keeps its 14 px floor for more than two bands, which scroll', () => {
    expect(gridRowHeight(488, 8)).toBe(14);
    expect(gridRowHeight(4000, 4)).toBeCloseTo((4000 - 2 - 47 * 8) / 48);
  });
});
