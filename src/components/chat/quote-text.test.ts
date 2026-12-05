import { describe, expect, it } from 'vitest';
import { QUOTE_LIMIT, quoteBlock, withQuote } from './quote-text';

describe('quoteBlock', () => {
  it('puts "> " before each line and a bare ">" on a blank one', () => {
    expect(quoteBlock('First line\n\nSecond line')).toEqual({ quote: '> First line\n>\n> Second line', trimmed: false });
  });
  it('drops blank lines at the ends, keeps runs of them to one, and reads Windows line ends and no-break spaces', () => {
    expect(quoteBlock('\n\n  one  \r\n\r\n\r\n\r\ntwo words\n\n').quote).toBe('>   one\n>\n> two words');
  });
  it('quotes nothing when only space was selected', () => {
    expect(quoteBlock(' \n\t\n ')).toEqual({ quote: '', trimmed: false });
  });
  it('keeps a selection at the limit whole', () => {
    const text = 'a'.repeat(QUOTE_LIMIT);
    expect(quoteBlock(text)).toEqual({ quote: `> ${text}`, trimmed: false });
  });
  it('cuts a long selection at a word break near the limit, ends it in "…" and says so', () => {
    const words = 'word '.repeat(2000); const { quote, trimmed } = quoteBlock(words, 100);
    expect(trimmed).toBe(true); expect(quote).toBe(`> ${'word '.repeat(20).trim()}…`);
  });
  it('cuts at a line break near the limit rather than mid-line', () => {
    const text = `${'x'.repeat(90)}\n${'y'.repeat(50)}`;
    expect(quoteBlock(text, 100).quote).toBe(`> ${'x'.repeat(90)}…`);
  });
  it('cuts mid-word when no break is near the limit', () => {
    expect(quoteBlock('z'.repeat(150), 100).quote).toBe(`> ${'z'.repeat(100)}…`);
  });
});

describe('withQuote', () => {
  it('fills an empty box with the quote, a blank line and the cursor after it', () => {
    expect(withQuote('', '> said')).toEqual({ text: '> said\n\n', cursor: 8 });
  });
  it('adds below what was written, one blank line apart, whatever space the draft ended in', () => {
    expect(withQuote('My question', '> said').text).toBe('My question\n\n> said\n\n');
    expect(withQuote('My question\n\n\n  ', '> said').text).toBe('My question\n\n> said\n\n');
  });
  it('takes quotes one after another in the order they were taken', () => {
    const first = withQuote('', '> one'); const second = withQuote(`${first.text}About one.`, '> two');
    expect(second).toEqual({ text: '> one\n\nAbout one.\n\n> two\n\n', cursor: second.text.length });
  });
  it('leaves the draft as it was when there is nothing to quote', () => {
    expect(withQuote('Draft  ', '')).toEqual({ text: 'Draft  ', cursor: 7 });
  });
});
