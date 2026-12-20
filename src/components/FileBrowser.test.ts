import { describe, expect, it } from 'vitest';
import { isSelectAll, lineWindow, selectedText } from './FileBrowser';

describe('copying from the file view reads the file, not the lines drawn (audit C7)', () => {
  const lines = ['const a = 1;', '', 'function b() {', '  return a;', '}'];
  it('copies from one place to another, in either order, with the lines between whole', () => {
    expect(selectedText(lines, { line: 0, offset: 6 }, { line: 3, offset: 8 })).toBe('a = 1;\n\nfunction b() {\n  return');
    expect(selectedText(lines, { line: 3, offset: 8 }, { line: 0, offset: 6 })).toBe('a = 1;\n\nfunction b() {\n  return');
    expect(selectedText(lines, { line: 2, offset: 9 }, { line: 2, offset: 12 })).toBe('b()'); expect(selectedText(lines, { line: 2, offset: 12 }, { line: 2, offset: 9 })).toBe('b()');
  });
  it('takes a whole line from a line number or a row edge, and never reads past a line', () => {
    expect(selectedText(lines, { line: 2, offset: null }, { line: 4, offset: null })).toBe('function b() {\n  return a;\n}');
    expect(selectedText(lines, { line: 1, offset: 1 }, { line: 1, offset: null })).toBe(''); expect(selectedText(lines, { line: 4, offset: 0 }, { line: 4, offset: 99 })).toBe('}');
    // A selection across thousands of lines, most of them never drawn, copies every one.
    const long = Array.from({ length: 4000 }, (_, index) => `line ${index}`);
    expect(selectedText(long, { line: 0, offset: null }, { line: 3999, offset: null }).split('\n')).toEqual(long);
  });
  it('knows Ctrl+A and Cmd+A, and nothing else', () => {
    expect(isSelectAll({ key: 'a', ctrlKey: true, metaKey: false, altKey: false })).toBe(true); expect(isSelectAll({ key: 'A', ctrlKey: false, metaKey: true, altKey: false })).toBe(true);
    expect(isSelectAll({ key: 'a', ctrlKey: false, metaKey: false, altKey: false })).toBe(false); expect(isSelectAll({ key: 'a', ctrlKey: true, metaKey: false, altKey: true })).toBe(false); expect(isSelectAll({ key: 'c', ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
  });
});

describe('a long file draws only the lines in view (audit F19)', () => {
  it('draws a short file whole', () => { expect(lineWindow(0, 600, 120)).toEqual([0, 120]); });
  it('draws the lines in view with some to spare, and no more', () => {
    expect(lineWindow(0, 600, 4000)).toEqual([0, 70]);
    expect(lineWindow(20 * 1000, 600, 4000)).toEqual([960, 1070]);
    expect(lineWindow(20 * 3990, 600, 4000)).toEqual([3950, 4000]);
  });
});
