import { describe, expect, it } from 'vitest';
import { treeMove } from './FileTree';

// .claude (closed), src (open) > a.ts, b.ts, README.md
const items = [{ level: 1, expanded: false }, { level: 1, expanded: true }, { level: 2 }, { level: 2 }, { level: 1 }];

describe('the file tree by keyboard (audit F6)', () => {
  it('moves up and down, to the first and last item, and stops at the ends', () => {
    expect(treeMove('ArrowDown', items, 0)).toEqual({ focus: 1 }); expect(treeMove('ArrowDown', items, 4)).toEqual({ focus: 4 });
    expect(treeMove('ArrowUp', items, 0)).toEqual({ focus: 0 }); expect(treeMove('Home', items, 3)).toEqual({ focus: 0 }); expect(treeMove('End', items, 0)).toEqual({ focus: 4 });
  });
  it('opens a closed folder with Right, and goes into an open one', () => {
    expect(treeMove('ArrowRight', items, 0)).toEqual({ toggle: 0 }); expect(treeMove('ArrowRight', items, 1)).toEqual({ focus: 2 });
    expect(treeMove('ArrowRight', items, 2)).toBeNull();
  });
  it('closes an open folder with Left, and goes from a file to its folder', () => {
    expect(treeMove('ArrowLeft', items, 1)).toEqual({ toggle: 1 }); expect(treeMove('ArrowLeft', items, 3)).toEqual({ focus: 1 });
    expect(treeMove('ArrowLeft', items, 0)).toBeNull(); expect(treeMove('Enter', items, 2)).toBeNull();
  });
});
