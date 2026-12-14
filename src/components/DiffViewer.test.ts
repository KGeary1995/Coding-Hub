import { describe, expect, it } from 'vitest';
import { drawnCount, groups, ROW_PAGE } from './DiffViewer';

describe('the change list’s groups', () => {
  it('are named in plain words, with Git’s own term kept for the tooltip', () => {
    expect(groups.map(({ title, git }) => [title, git])).toEqual([['Not included yet', 'Unstaged'], ['Included in the commit', 'Staged'], ['New files', 'Untracked']]);
    expect(groups.map(({ short }) => short)).toEqual(['Not included', 'Included', 'New file']);
  });
});

describe('the rows a diff draws (audit C6)', () => {
  it('keeps the file’s own limit, and stretches it to the last row with a comment, never past 4,000', () => {
    expect(drawnCount(ROW_PAGE, [])).toBe(500); expect(drawnCount(1000, [3, 20])).toBe(1000);
    expect(drawnCount(ROW_PAGE, [10, 812, 640])).toBe(813); expect(drawnCount(ROW_PAGE, [9000])).toBe(4000);
  });
});
