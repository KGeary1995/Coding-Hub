import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { closeAsks, ConfirmStep } from './ConfirmStep';
import { focusBack, focusLost, placesOf } from './focus-return';

/** Just enough of an element for focusBack: a tag, a name, children, whether it is on the page, and focus. */
class Fake {
  children: Fake[] = []; parentElement: Fake | null = null; isConnected = true; disabled = false; focus = vi.fn();
  constructor(public tagName: string, private label: string | null = null, public textContent = '') {}
  getAttribute(name: string) { return name === 'aria-label' ? this.label : null; }
  add(...items: Fake[]) { for (const item of items) { item.parentElement = this; this.children.push(item); } return this; }
  querySelectorAll(tag: string): Fake[] { return this.children.flatMap((child) => [...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag)]); }
}
const el = (fake: Fake) => fake as unknown as Element;

describe('asking before something that cannot be undone', () => {
  it('Close asks only while the channel runs', () => {
    expect(closeAsks('running')).toBe(true);
    for (const status of ['idle', 'stopped', 'error', 'starting']) expect(closeAsks(status)).toBe(false);
  });
  it('names the action and offers Keep, which takes focus', () => {
    const html = renderToStaticMarkup(<ConfirmStep question="Stop Claude Code and close channel 2?" action="Stop and close" className="tr-detail-button" actionClassName="tr-detail-button stop" onConfirm={() => {}} onCancel={() => {}} />);
    expect(html).toContain('role="group" aria-label="Stop Claude Code and close channel 2?"');
    expect(html).toContain('<button type="button" class="tr-detail-button stop">Stop and close</button>');
    expect(html).toMatch(/<button type="button" class="tr-detail-button"[^>]*>Keep<\/button>/);
  });
  it('gives focus back to the button that asked, or to the one drawn in its place, after Keep or Escape', () => {
    // Still on the page: itself.
    const same = new Fake('BUTTON', 'Delete routine Morning check'); expect(focusBack(el(same), [])).toBe(same); expect(same.focus).toHaveBeenCalled();
    // Swapped for a new button of the same name, in the row the question stood in (the Bots roster, Tasks, Templates).
    const row = new Fake('LI'); const old = new Fake('BUTTON', 'Delete routine Morning check'); old.isConnected = false;
    const other = new Fake('BUTTON', null, 'Edit'); const drawn = new Fake('BUTTON', 'Delete routine Morning check'); row.add(other, drawn);
    expect(focusBack(el(old), [el(row)])).toBe(drawn); expect(drawn.focus).toHaveBeenCalled(); expect(other.focus).not.toHaveBeenCalled();
    // Named by its words when it has no label; a part of the page that is gone is passed over for the next one out.
    const gone = new Fake('SPAN'); gone.isConnected = false; const card = new Fake('ARTICLE'); const close = new Fake('BUTTON', null, ' Close table '); card.add(close);
    const was = new Fake('BUTTON', null, 'Close table'); was.isConnected = false; expect(focusBack(el(was), [el(gone), el(card)])).toBe(close);
    // Nothing asked (focus was on the page), nothing like it left, or only a disabled one: focus is left alone.
    expect(focusBack(el(new Fake('BODY')), [el(row)])).toBeNull(); expect(focusBack(null, [el(row)])).toBeNull();
    const lost = new Fake('BUTTON', 'Remove'); lost.isConnected = false; expect(focusBack(el(lost), [el(row)])).toBeNull();
    const off = new Fake('BUTTON', 'Remove'); off.disabled = true; row.add(off); expect(focusBack(el(lost), [el(row)])).toBeNull(); expect(off.focus).not.toHaveBeenCalled();
  });
  it('gives focus back only when it was lost, and looks nearest first', () => {
    const body = new Fake('BODY'); const button = new Fake('BUTTON'); const detached = new Fake('BUTTON'); detached.isConnected = false;
    expect(focusLost(null, el(body))).toBe(true); expect(focusLost(el(body), el(body))).toBe(true); expect(focusLost(el(detached), el(body))).toBe(true); expect(focusLost(el(button), el(body))).toBe(false);
    const li = new Fake('LI'); const ul = new Fake('UL').add(li); body.add(ul); expect(placesOf(el(li))).toEqual([li, ul]); expect(placesOf(null)).toEqual([]);
  });
});
