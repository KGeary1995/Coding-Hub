import { describe, expect, it } from 'vitest';
import { hunkLabel, NO_TEXT_CHANGES, parseDiff, readableRows, splitRows } from './diff-parser';

describe('a diff with no text changes, Git header hidden', () => {
  it('says so and keeps the lines that name a rename, instead of an empty pane', () => {
    const { rows } = parseDiff('diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n');
    expect(readableRows(rows, false).map((row) => row.text)).toEqual([NO_TEXT_CHANGES, 'similarity index 100%', 'rename from old.ts', 'rename to new.ts']);
    expect(readableRows(rows, false)[0].kind).toBe('notice');
  });
  it('keeps a mode change', () => {
    const { rows } = parseDiff('diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n');
    expect(readableRows(rows, false).map((row) => row.text)).toEqual([NO_TEXT_CHANGES, 'old mode 100644', 'new mode 100755']);
  });
  it('shows Git’s own words for a binary file, and nothing for an empty diff', () => {
    const { rows } = parseDiff('diff --git a/a.png b/a.png\nindex 1..2 100644\nBinary files a/a.png and b/a.png differ\n');
    expect(readableRows(rows, false).map((row) => row.text)).toEqual(['Binary files a/a.png and b/a.png differ']);
    expect(readableRows(parseDiff('').rows, false)).toEqual([]);
  });
});

describe('visual diff rows', () => {
  it('numbers both sides of multiple hunks and counts changes without counting headers', () => {
    const parsed = parseDiff('--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n unchanged\n-old\n+new\n@@ -20 +30 @@\n-last\n+++new content\n\\ No newline at end of file\n');
    expect(parsed).toMatchObject({ additions: 2, deletions: 2, combined: false });
    expect(parsed.rows.filter((row) => row.kind === 'addition')).toEqual([
      { kind: 'addition', oldLine: null, newLine: 2, text: 'new' }, { kind: 'addition', oldLine: null, newLine: 30, text: '++new content' },
    ]);
    expect(parsed.rows.find((row) => row.kind === 'context')).toMatchObject({ oldLine: 1, newLine: 1 });
  });
  it('numbers blank context lines written without a leading space', () => {
    const parsed = parseDiff('@@ -1,3 +1,3 @@\n first\n\n-old\n+new\n');
    expect(parsed.rows.filter((row) => row.kind === 'context').map((row) => row.oldLine)).toEqual([1, 2]);
    expect(parsed.rows.find((row) => row.kind === 'addition')).toMatchObject({ newLine: 3 });
  });
  it('keeps combined merge hunks and binary/mode metadata readable without invented line numbers', () => {
    const parsed = parseDiff('diff --cc conflict.txt\n@@@ -1,1 -1,1 +1,5 @@@\n++<<<<<<< HEAD\nBinary files a/file and b/file differ\n');
    expect(parsed.combined).toBe(true); expect(parsed.additions).toBe(0);
    expect(parsed.rows.every((row) => row.oldLine === null && row.newLine === null)).toBe(true);
    expect(parseDiff('')).toMatchObject({ rows: [], additions: 0, deletions: 0 });
  });
});

describe('a diff side by side', () => {
  it('puts each removed line beside the line that took its place, and context on both sides', () => {
    const { rows } = parseDiff('@@ -1,4 +1,4 @@\n same\n-old one\n-old two\n+new one\n end\n');
    const pairs = splitRows(rows);
    expect(pairs[0]).toMatchObject({ full: { kind: 'hunk' } });
    expect(pairs[1]).toMatchObject({ left: { text: 'same' }, right: { text: 'same' } });
    expect(pairs[2]).toMatchObject({ left: { kind: 'deletion', text: 'old one', oldLine: 2 }, right: { kind: 'addition', text: 'new one', newLine: 2 } });
    expect(pairs[3]).toMatchObject({ left: { kind: 'deletion', text: 'old two' }, right: null });
    expect(pairs[4]).toMatchObject({ left: { text: 'end' }, right: { text: 'end' } });
  });
  it('starts a new run when a line is removed after one was added', () => {
    const { rows } = parseDiff('@@ -1,2 +1,2 @@\n+a\n-b\n');
    expect(splitRows(rows).slice(1)).toMatchObject([{ left: null, right: { text: 'a' } }, { left: { text: 'b' }, right: null }]);
  });
});

describe('readable diff rows', () => {
  it('says a hunk header in words, with its function context', () => {
    expect(hunkLabel("@@ -2,5 +2,7 @@ import { formatName } from './format';")).toBe("Lines 2–8 · import { formatName } from './format';");
    expect(hunkLabel('@@ -0,0 +1 @@')).toBe('Line 1');
    expect(hunkLabel('@@ -4,2 +4,0 @@')).toBe('Line 4');
    expect(hunkLabel('not a hunk')).toBe('not a hunk');
  });
  it('leaves Git’s header lines out unless asked, and keeps every code line', () => {
    const { rows } = parseDiff('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n');
    const plain = readableRows(rows, false);
    expect(plain.map((row) => row.kind)).toEqual(['hunk', 'context', 'deletion', 'addition']);
    expect(plain[0].text).toBe('Lines 1–2');
    expect(readableRows(rows, true)).toBe(rows);
  });
});
