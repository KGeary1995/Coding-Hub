import { describe, expect, it } from 'vitest';
import { groups } from './DiffViewer';

describe('the change list’s groups', () => {
  it('are named in plain words, with Git’s own term kept for the tooltip', () => {
    expect(groups.map(({ title, git }) => [title, git])).toEqual([['Not included yet', 'Unstaged'], ['Included in the commit', 'Staged'], ['New files', 'Untracked']]);
    expect(groups.map(({ short }) => short)).toEqual(['Not included', 'Included', 'New file']);
  });
});
