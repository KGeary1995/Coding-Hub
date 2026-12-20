/**
 * Quote part of a reply (T3 Code's Cite, MIT, PR #44977): the words selected in an agent's reply or a Round Table's
 * plan review, as a Markdown quote in the message box, with the person's comment to follow. Pure, so it is tested
 * without a DOM; `Quote.tsx` reads the selection and draws the button.
 */

/** The most of a selection a quote keeps: a passage to answer, not a whole reply (the box itself takes 200,000). */
export const QUOTE_LIMIT = 4000;

/**
 * The selected words as a Markdown quote: `> ` on each line (a bare `>` on a blank one, so the quote stays one block),
 * blank lines at either end dropped and runs of them kept to one. Longer than `limit`, it is cut at the last line or
 * word break before it and ends in "…"; `trimmed` says so. Empty when nothing but space was selected.
 */
export function quoteBlock(selected: string, limit = QUOTE_LIMIT): { quote: string; trimmed: boolean } {
  let text = selected.replace(/\r\n?/g, '\n').replace(/ /g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  if (!text.trim()) return { quote: '', trimmed: false };
  const trimmed = text.length > limit;
  if (trimmed) {
    const cut = text.slice(0, limit); const line = cut.lastIndexOf('\n'); const word = cut.lastIndexOf(' ');
    // A break in the last fifth is kept to; further back, the cut is mid-word rather than losing that much.
    const at = line > limit * 0.8 ? line : word > limit * 0.8 ? word : limit;
    text = `${cut.slice(0, at).replace(/\s+$/, '')}…`;
  }
  return { quote: text.split('\n').map((line) => line ? `> ${line}` : '>').join('\n'), trimmed };
}

/**
 * The draft with a quote added below what was already written, a blank line before it, and a blank line after it where
 * the cursor goes for the comment. Added below, not at the cursor: pressing Quote moves the focus out of the box, so
 * its cursor is where the person last left it, which may be mid-sentence, and quotes taken one after another stay in
 * the order they were taken. Space at the end of the draft is dropped so the gap is always one blank line.
 */
export function withQuote(draft: string, quote: string): { text: string; cursor: number } {
  if (!quote) return { text: draft, cursor: draft.length };
  const before = draft.replace(/\s+$/, ''); const text = `${before ? `${before}\n\n` : ''}${quote}\n\n`;
  return { text, cursor: text.length };
}
