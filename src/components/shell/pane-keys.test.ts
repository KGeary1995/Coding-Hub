import { describe, expect, it } from 'vitest';
import { orderPanes, paneMove, type PaneInfo } from './pane-keys';

const pane = (kind: PaneInfo['kind'], top = 0, left = 0, holds = false, inBody = false): PaneInfo => ({ kind, top, left, holds, inBody });

describe('F6 between the parts of the window (audit 1.72 A1)', () => {
  it('puts the top bar first, the channels in reading order, then the guide and the status bar', () => {
    const ordered = orderPanes([pane('status', 900), pane('tile', 400, 0), pane('guide', 50, 1600), pane('tile', 50, 800), pane('top'), pane('tile', 52, 0)]);
    expect(ordered.map((item) => `${item.kind}@${item.top},${item.left}`)).toEqual(['top@0,0', 'tile@52,0', 'tile@50,800', 'tile@400,0', 'guide@50,1600', 'status@900,0']);
  });
  it('goes on with F6 and back with Shift+F6, round from the last part to the first', () => {
    const parts = [pane('top'), pane('tile', 50, 0, true), pane('tile', 50, 800), pane('status', 900)];
    expect(paneMove(parts, 1)).toBe(2); expect(paneMove(parts, -1)).toBe(0);
    const last = [pane('top'), pane('tile'), pane('status', 900, 0, true)];
    expect(paneMove(last, 1)).toBe(0); expect(paneMove([pane('top', 0, 0, true), pane('status')], -1)).toBe(1);
  });
  it('leaves a terminal or chat for its own channel first, the way out of a terminal that keeps Tab', () => {
    const parts = [pane('top'), pane('tile', 50, 0, true, true), pane('tile', 50, 800), pane('status')];
    expect(paneMove(parts, 1)).toBe(1); expect(paneMove(parts, -1)).toBe(0);
  });
  it('starts at the top bar, or at the end going back, when the focus is in no part', () => {
    const parts = [pane('top'), pane('tile'), pane('status')];
    expect(paneMove(parts, 1)).toBe(0); expect(paneMove(parts, -1)).toBe(2); expect(paneMove([], 1)).toBe(-1);
  });
});
