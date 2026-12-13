import { describe, expect, it } from 'vitest';
import { lineWindow } from './FileBrowser';

describe('a long file draws only the lines in view (audit F19)', () => {
  it('draws a short file whole', () => { expect(lineWindow(0, 600, 120)).toEqual([0, 120]); });
  it('draws the lines in view with some to spare, and no more', () => {
    expect(lineWindow(0, 600, 4000)).toEqual([0, 70]);
    expect(lineWindow(20 * 1000, 600, 4000)).toEqual([960, 1070]);
    expect(lineWindow(20 * 3990, 600, 4000)).toEqual([3950, 4000]);
  });
});
