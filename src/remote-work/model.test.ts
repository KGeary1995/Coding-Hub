import { describe, expect, it } from 'vitest';
import type { GitChange } from '../../shared/types';
import { askExpired, changeGroups, diffRows, freshWord, projectName, pullRequestLink, resultWord, ROWS_SHOWN, shipBlock, shipReady, shipStep, sizeWord } from './model';

const change = (path: string, over: Partial<GitChange> = {}): GitChange => ({ path, originalPath: null, indexStatus: ' ', worktreeStatus: 'M', untracked: false, conflicted: false, submodule: false, ...over });

describe('Changes from another computer', () => {
  it('groups changed files as Changes does, in plain words, leaving empty groups out', () => {
    const groups = changeGroups({ changes: [change('a.ts'), change('b.ts', { indexStatus: 'M', worktreeStatus: ' ' }), change('c.ts', { untracked: true, indexStatus: '?', worktreeStatus: '?' }), change('new.ts', { originalPath: 'old.ts', indexStatus: 'R', worktreeStatus: ' ' }), change('both.ts', { indexStatus: 'M', worktreeStatus: 'M' })] });
    expect(groups.map((group) => [group.title, group.items.map((item) => item.change.path)])).toEqual([['Not included yet', ['a.ts', 'both.ts']], ['Included in the commit', ['b.ts', 'new.ts', 'both.ts']], ['New files', ['c.ts']]]);
    expect(groups[1].items.map((item) => item.label)).toEqual(['Modified', 'Renamed', 'Modified']); expect(groups[2].items[0].label).toBe('New file');
    expect(changeGroups({ changes: [] })).toEqual([]);
  });
  it('draws a patch’s rows without Git’s header lines, and bounds how many it draws', () => {
    const patch = 'diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n';
    const shown = diffRows(patch); expect(shown).toMatchObject({ additions: 1, deletions: 1, hidden: 0 }); expect(shown.rows.map((row) => row.kind)).toEqual(['hunk', 'context', 'deletion', 'addition']); expect(shown.rows[0].text).toBe('Lines 1–2');
    const long = diffRows(`@@ -0,0 +1,${ROWS_SHOWN + 10} @@\n` + Array.from({ length: ROWS_SHOWN + 10 }, (_, i) => `+line ${i}`).join('\n') + '\n'); expect(long.rows).toHaveLength(ROWS_SHOWN); expect(long.hidden).toBe(11);
  });
});

describe('Ship from another computer', () => {
  const state = { branch: 'main', staged: [] as string[], unstaged: [] as string[], remotes: ['origin'] };
  it('says why a step cannot be taken yet, in the words Ship uses', () => {
    expect(shipBlock(state, 'stage')).toMatch(/Nothing is waiting/); expect(shipBlock(state, 'commit')).toMatch(/Include the changes/);
    expect(shipBlock({ ...state, unstaged: ['a'] }, 'stage')).toBeNull(); expect(shipBlock({ ...state, staged: ['a'] }, 'commit')).toBeNull(); expect(shipBlock({ ...state, staged: ['a'] }, 'unstage')).toBeNull();
    expect(shipBlock({ ...state, branch: null }, 'push')).toMatch(/named branch/); expect(shipBlock({ ...state, remotes: [] }, 'push')).toMatch(/no remote/); expect(shipBlock(state, 'push')).toBeNull();
    expect(shipBlock({ ...state, staged: ['a'] }, 'pr')).toMatch(/Commit the pending/); expect(shipBlock(state, 'pr')).toBeNull();
  });
  it('sends only the fields of the step it asks for', () => {
    const form = { paths: ['a.ts'], message: '  Add it  ', remote: 'origin', title: ' T ', body: 'B', base: ' main ', draft: true };
    expect(shipStep('stage', form)).toEqual({ step: 'stage', paths: ['a.ts'] }); expect(shipStep('commit', form)).toEqual({ step: 'commit', message: 'Add it' });
    expect(shipStep('push', form)).toEqual({ step: 'push', remote: 'origin' }); expect(shipStep('pr', form)).toEqual({ step: 'pr', title: 'T', body: 'B', base: 'main', draft: true });
  });
  it('is ready only with what the step needs', () => {
    expect(shipReady({ step: 'stage', paths: [] })).toBe(false); expect(shipReady({ step: 'unstage', paths: ['a'] })).toBe(true); expect(shipReady({ step: 'commit', message: '' })).toBe(false); expect(shipReady({ step: 'push', remote: '' })).toBe(false);
    expect(shipReady({ step: 'pr', title: 'T', body: '', base: 'main', draft: false })).toBe(true); expect(shipReady({ step: 'pr', title: 'T', body: '', base: '--evil', draft: false })).toBe(false); expect(shipReady({ step: 'pr', title: '', body: '', base: 'main', draft: false })).toBe(false);
  });
  it('lets a confirmation expire, and links only to a GitHub pull request', () => {
    expect(askExpired({ expiresAt: new Date(1000).toISOString() }, 999)).toBe(false); expect(askExpired({ expiresAt: new Date(1000).toISOString() }, 1000)).toBe(true);
    expect(pullRequestLink('https://github.com/a/b/pull/12')).toBe('https://github.com/a/b/pull/12'); for (const bad of ['javascript:alert(1)', 'https://evil.example/a/b/pull/1', 'https://github.com/a/b/issues/1', null, undefined]) expect(pullRequestLink(bad)).toBeNull();
  });
});

describe('words for checks and backups', () => {
  it('names results, freshness, sizes and projects', () => {
    expect(resultWord({ passed: true, cancelled: false })).toBe('Passed'); expect(resultWord({ passed: false, cancelled: false })).toBe('Failed'); expect(resultWord({ passed: false, cancelled: true })).toBe('Cancelled');
    expect(freshWord('current')).toMatch(/matches/); expect(freshWord('changed')).toMatch(/changed since/); expect(freshWord('unknown')).toBe('');
    expect(sizeWord(500)).toBe('500 B'); expect(sizeWord(2048)).toBe('2 KB'); expect(sizeWord(3 * 1048576)).toBe('3.0 MB');
    expect(projectName({ name: '', directory: 'C:\\code\\app\\' })).toBe('app'); expect(projectName({ name: 'App', directory: '/x' })).toBe('App');
  });
});
