import { describe, expect, it } from 'vitest';
import { activeAfterClose, activeAfterListing, tabStop, treeMove } from './FileTree';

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

describe('the file tree is exactly one Tab stop, held in React state (audit C3)', () => {
  const drawn = ['.claude', 'src', 'src/a.ts', 'src/link', 'README.md'];
  const stops = (active: string | null) => drawn.map((path, index) => tabStop(path, active, index === 0)).filter((stop) => stop === 0).length;
  it('gives the stop to the first item until one is focused, then to that item only', () => {
    expect(tabStop('.claude', null, true)).toBe(0); expect(tabStop('src', null, false)).toBe(-1);
    for (const active of [null, ...drawn]) expect(stops(active)).toBe(1);
    // A symbolic link is focusable (aria-disabled, not disabled), so the stop it holds is one the keyboard reaches.
    expect(tabStop('src/link', 'src/link', false)).toBe(0);
  });
  it('moves the stop to a folder that closes over it, and leaves it elsewhere', () => {
    expect(activeAfterClose('src/a.ts', 'src')).toBe('src'); expect(activeAfterClose('src/deep/b.ts', 'src')).toBe('src');
    expect(activeAfterClose('src', 'src')).toBe('src'); expect(activeAfterClose('srcx/a.ts', 'src')).toBe('srcx/a.ts'); expect(activeAfterClose(null, 'src')).toBeNull();
    expect(activeAfterClose('src\\a.ts', 'src')).toBe('src');
  });
  it('moves the stop to the folder (or the first item) when its item, or a folder on its way, is gone after a reload', () => {
    expect(activeAfterListing('src/a.ts', 'src', ['src/a.ts', 'src/b.ts'])).toBe('src/a.ts');
    expect(activeAfterListing('src/a.ts', 'src', ['src/b.ts'])).toBe('src'); expect(activeAfterListing('src/a.ts', 'src', null)).toBe('src');
    expect(activeAfterListing('src/a.ts', '', ['README.md'])).toBeNull(); expect(activeAfterListing('src/a.ts', '', ['src', 'README.md'])).toBe('src/a.ts');
    expect(activeAfterListing('src/deep/b.ts', 'src', ['src/a.ts'])).toBe('src'); expect(activeAfterListing('lib/x.ts', 'src', [])).toBe('lib/x.ts');
    expect(activeAfterListing(null, '', [])).toBeNull();
  });
});
