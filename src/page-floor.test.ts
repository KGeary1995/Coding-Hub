import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WINDOW_MINIMUM, fitWindow } from '../electron/window-size';

/** The floor under every page (body's min-width in src/ui.css), in what the person sees. */
const floor = Number(/body \{[^}]*min-width: calc\((\d+)px \/ var\(--display-scale, 1\)\)/.exec(readFileSync(resolve(__dirname, 'ui.css'), 'utf8'))?.[1]);

describe('pages reflow down to the smallest window Trace opens (audit F5)', () => {
  it('has a floor no wider than the window on a 1366x768 or 1280x720 laptop at 175% and 200%', () => {
    expect(floor).toBeGreaterThan(0);
    // A screen's work area in DIPs is its size over its scale (less the taskbar, which only narrows height).
    for (const [width, height, scale] of [[1366, 768, 1.75], [1366, 768, 2], [1280, 720, 2]]) {
      const { minimum } = fitWindow({ width: Math.floor(width / scale), height: Math.floor(height / scale) - 24 });
      expect(floor, `${width}x${height} at ${scale * 100}%`).toBeLessThanOrEqual(minimum.width);
    }
    expect(floor).toBeLessThanOrEqual(WINDOW_MINIMUM.width);
  });
});
