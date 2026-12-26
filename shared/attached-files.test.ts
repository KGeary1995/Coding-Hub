import { describe, expect, it } from 'vitest';
import { fileName, joinFiles, joinMessages, nameable, splitFiles } from './attached-files';

describe('files attached to a message', () => {
  it('are its last lines, and come off again with the words exactly as written', () => {
    const files = ['/Users/sam/Stock list.csv', 'C:\\Work\\plan.pdf'];
    for (const body of ['', 'Look at these', 'Look ', 'Two\n\nparts\n', '\n']) expect(splitFiles(joinFiles(body, files))).toEqual({ body, files });
    expect(joinFiles('Look', files)).toBe('Look\n\nAttached files:\n@"/Users/sam/Stock list.csv"\n@"C:\\Work\\plan.pdf"'); expect(joinFiles('Look', [])).toBe('Look');
  });
  it('are only those lines: the same words in the middle of a message, or with no file, are the person’s own', () => {
    for (const text of ['Attached files:', 'Attached files:\nnone', 'Attached files:\n@"a.txt"\nand more', 'see Attached files:\n@"a.txt"']) expect(splitFiles(text)).toEqual({ body: text, files: [] });
  });
  it('stay last, each once, when two messages become one', () => {
    expect(joinMessages(joinFiles('One', ['/a', '/b']), joinFiles('Two', ['/b', '/c']))).toBe(joinFiles('One\n\nTwo', ['/a', '/b', '/c']));
    expect(joinMessages(undefined, 'Two')).toBe('Two'); expect(joinMessages(joinFiles('', ['/a']), '')).toBe(joinFiles('', ['/a']));
  });
  it('are shown by name, and a path that cannot be quoted is not named', () => {
    expect(fileName('/Users/sam/Stock list.csv')).toBe('Stock list.csv'); expect(fileName('C:\\Work\\plan.pdf')).toBe('plan.pdf'); expect(fileName('/Users/sam/folder/')).toBe('folder');
    expect([nameable('/a b'), nameable(''), nameable('/a"b'), nameable('/a\nb')]).toEqual([true, false, false, false]);
  });
});
