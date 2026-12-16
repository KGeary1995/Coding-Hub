import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { clearNotices, showNotice, usePageNotices } from '../../state/page-notice';
import { PageNoticeCard, PageNotices, UNDO_HINT, UNDO_KEYS } from './PageNotices';

afterEach(() => clearNotices());
describe('a notice with Undo', () => {
  it('says what was done, with Undo (and its key) and a way to close it', () => {
    const html = renderToStaticMarkup(<PageNoticeCard notice={{ id: 'notice-1', text: 'Vera was removed.', undo: () => {}, until: 0, ms: 4000 }} onUndo={() => {}} onDismiss={() => {}} />);
    expect(html).toMatch(/^<article class="tr-toast tr-notice" data-notice="notice-1"><p>Vera was removed\.<\/p><footer>/);
    expect(html).toMatch(new RegExp(`<button type="button" class="tr-toast-action button small secondary" aria-keyshortcuts="${UNDO_KEYS.replace('+', '\\+')}" title="Undo \\(${UNDO_HINT.replace('+', '\\+')}\\)"><svg[^>]*aria-hidden="true"[^>]*>.*?</svg>Undo<kbd aria-hidden="true">${UNDO_HINT.replace('+', '\\+')}</kbd></button>`));
    expect(html).toMatch(/<button type="button" class="tr-toast-close icon-button small" aria-label="Close this notice"><svg[^>]*aria-hidden="true"/);
    expect(['Control+Z', 'Meta+Z']).toContain(UNDO_KEYS);
  });
  it('has no Undo when there is nothing to take back, and keeps a busy Undo focusable', () => {
    expect(renderToStaticMarkup(<PageNoticeCard notice={{ id: 'n', text: 'The App team is back at work.', until: 0, ms: 4000 }} onUndo={() => {}} onDismiss={() => {}} />)).not.toContain('Undo');
    const busy = renderToStaticMarkup(<PageNoticeCard notice={{ id: 'n', text: 'Vera was removed.', undo: () => {}, until: 0, ms: 7000, busy: true }} onUndo={() => {}} onDismiss={() => {}} />);
    expect(busy).toContain('aria-disabled="true"'); expect(busy).not.toContain('disabled=""');
  });
  it('draws every notice showing, newest last, in the window’s column of notices (a polite live region)', () => {
    expect(renderToStaticMarkup(<PageNotices />)).toBe('');
    // (A server render reads a store as it began, so the cards are drawn here from what the store holds now.)
    showNotice('One.'); showNotice('Two.', { undo: () => {} }); const html = renderToStaticMarkup(<>{usePageNotices.getState().items.map((notice) => <PageNoticeCard key={notice.id} notice={notice} onUndo={() => {}} onDismiss={() => {}} />)}</>);
    expect([...html.matchAll(/<p>([^<]*)<\/p>/g)].map((match) => match[1])).toEqual(['One.', 'Two.']); expect(html.match(/Undo</g)).toHaveLength(1);
    const toasts = readFileSync(resolve(__dirname, 'Toasts.tsx'), 'utf8'); expect(toasts).toContain('<PageNotices />'); expect(toasts).toMatch(/className=\{`tr-toasts[^>]*aria-label="Notifications" aria-live="polite"/);
    const css = readFileSync(resolve(__dirname, '../../shell.css'), 'utf8'); expect(css).toContain('.tr-notice { display: flex; align-items: center; gap: 12px;');
  });
});
