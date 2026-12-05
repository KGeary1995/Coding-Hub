import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Quote as QuoteIcon } from 'lucide-react';
import { QUOTE_LIMIT, quoteBlock, withQuote } from './quote-text';

/** What can be quoted: an agent's reply, and a hierarchy table's challenges to the plan and its findings (ChainBar). */
const QUOTABLE = '.chat-message.assistant, .chain-challenges, .table-findings';
const quotableOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest(QUOTABLE) ?? null;

/**
 * A message box's side of Quote: the words go in below what is written (withQuote), the box takes the focus with the
 * cursor after the quote, and `note` says when a long selection was shortened, until the box is emptied (sent).
 */
export function useQuoteInto(input: RefObject<HTMLTextAreaElement>, text: string, setText: (text: string) => void) {
  const [note, setNote] = useState(''); const caret = useRef<number | null>(null);
  useEffect(() => {
    if (!text) setNote(''); const at = caret.current; caret.current = null; const area = input.current; if (at === null || !area) return;
    area.focus(); area.setSelectionRange(at, at); area.scrollTop = area.scrollHeight;
  }, [text]);
  const quote = (selected: string) => {
    const { quote: block, trimmed } = quoteBlock(selected); if (!block) return; const next = withQuote(text, block);
    caret.current = next.cursor; setText(next.text); setNote(trimmed ? `The quote is the first ${QUOTE_LIMIT.toLocaleString('en-US')} characters of what you selected.` : '');
  };
  return { quote, note };
}

interface Offer { text: string; top: number; left: number }
/**
 * Words selected inside one reply (or the plan's challenges or findings) in `root` offer **Quote** under the selection;
 * it, or Alt+Q while the selection stands, hands the words to `onQuote`. A selection across two messages offers nothing:
 * a quote is part of one reply. On a touch screen the selection may end before the tap's click lands, so the button
 * stays a moment after it ends.
 */
export function QuoteButton({ root, onQuote, disabled = false }: { root: RefObject<HTMLElement>; onQuote: (text: string) => void; disabled?: boolean }) {
  const [offer, setOffer] = useState<Offer | null>(null); const latest = useRef(onQuote); latest.current = onQuote;
  useEffect(() => {
    if (disabled) { setOffer(null); return; }
    let frame = 0; let hide = 0;
    const read = () => {
      frame = 0; const element = root.current; const selection = window.getSelection();
      const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
      const start = range ? quotableOf(range.startContainer) : null; const text = range ? selection!.toString() : '';
      if (!element || !range || !start || start !== quotableOf(range.endContainer) || !element.contains(start) || !text.trim()) {
        if (!hide) hide = window.setTimeout(() => { hide = 0; setOffer(null); }, 300); return;
      }
      window.clearTimeout(hide); hide = 0;
      const box = element.getBoundingClientRect(); const rect = range.getBoundingClientRect();
      // Under the selection's end, kept inside the chat (a selection scrolled out of view leaves it at the edge).
      const top = Math.max(4, Math.min(rect.bottom - box.top + 4, box.height - 36)); const left = Math.max(4, Math.min(rect.right - box.left - 40, box.width - 96));
      setOffer({ text, top, left });
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(read); };
    document.addEventListener('selectionchange', later); window.addEventListener('resize', later); root.current?.addEventListener('scroll', later, true);
    const element = root.current;
    return () => { document.removeEventListener('selectionchange', later); window.removeEventListener('resize', later); element?.removeEventListener('scroll', later, true); cancelAnimationFrame(frame); window.clearTimeout(hide); };
  }, [root, disabled]);
  const quote = () => { if (!offer) return; latest.current(offer.text); window.getSelection()?.removeAllRanges(); setOffer(null); };
  // Alt+Q, only while a quote is offered: the focus is then outside the message box, wherever the selection was made.
  useEffect(() => {
    if (!offer) return;
    const key = (event: KeyboardEvent) => { if (event.code === 'KeyQ' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) { event.preventDefault(); quote(); } };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  if (!offer) return null;
  // The press must not end the selection before its click (pointerdown's default would).
  return <button type="button" className="quiet-button small chat-quote" style={{ '--quote-top': `${offer.top}px`, '--quote-left': `${offer.left}px` } as CSSProperties} title="Quote these words in your message (Alt+Q)" onPointerDown={(event) => event.preventDefault()} onClick={quote}><QuoteIcon size={13} aria-hidden="true" />Quote</button>;
}
