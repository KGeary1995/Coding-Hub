import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatImage } from '../../../shared/chat';
// Server rendering reads a store's initial state, so the threads come from this stand-in.
vi.mock('../../state/chat-store', async (actual) => ({ ...(await actual<typeof import('../../state/chat-store')>()), useChatStore: (select: (state: { threads: Record<string, unknown> }) => unknown) => select({ threads: {} }), chatAnswered: () => {}, chatSuggestionUsed: () => {} }));
const { RemoteChat, changeDraft, chatDraft, draftSent, hasChatDrafts, heldLeaves, heldWent, keepDrafts, linkedChatKey } = await import('./RemoteChat');

const { chatWaiting } = await import('../../state/chat-store');

const image = (data: string): ChatImage => ({ mediaType: 'image/png', data });

describe('a message being written in a chat on the phone or another computer’s tab (audit #10)', () => {
  it('keeps what is written and attached while a send is on its way, and drops only what went once it is taken', () => {
    const first = image('Zmlyc3Q='); const second = image('c2Vjb25k');
    changeDraft('chat', () => ({ text: 'the first message', images: [first] })); const submitted = chatDraft('chat');
    // The answer is held back: a follow-up is written and another image attached meanwhile.
    changeDraft('chat', (draft) => ({ ...draft, text: 'the follow-up' })); changeDraft('chat', (draft) => ({ ...draft, images: [...draft.images, second] }));
    draftSent('chat', submitted);
    expect(chatDraft('chat')).toEqual({ text: 'the follow-up', images: [second] });
    // Nothing changed while it went: the box is empty again, and no draft is left over.
    draftSent('chat', chatDraft('chat')); expect(chatDraft('chat')).toEqual({ text: '', images: [] }); expect(hasChatDrafts()).toBe(false);
  });
  it('shows an unsent message again when the chat is drawn again (a new run, an idle stop, the chat opened again)', () => {
    changeDraft('bot-chat', () => ({ text: 'not sent yet', images: [image('aW1hZ2U=')] }));
    for (const running of [false, true]) {
      const html = renderToStaticMarkup(<RemoteChat sessionId="bot-chat" runId={running ? 'run-2' : null} engine="claude" running={running} send={async () => {}} wake={async () => {}} />);
      expect(html).toMatch(/<textarea[^>]*>not sent yet<\/textarea>/); expect(html).toContain('src="data:image/png;base64,aW1hZ2U="');
    }
    expect(hasChatDrafts()).toBe(true); changeDraft('bot-chat', () => ({ text: '', images: [] })); expect(hasChatDrafts()).toBe(false);
  });
  it('shows attached files by name beside the words, not as part of them', () => {
    changeDraft('files', () => ({ text: 'Check these\n\nAttached files:\n@"/kept/q3 totals.csv"', images: [] }));
    const html = renderToStaticMarkup(<RemoteChat sessionId="files" runId="r" engine="claude" running send={async () => {}} />);
    expect(html).toMatch(/<textarea[^>]*>Check these<\/textarea>/); expect(html).toContain('<span>q3 totals.csv</span>'); expect(html).toContain('aria-label="Remove q3 totals.csv"'); expect(html).toMatch(/<input type="file" multiple="" hidden=""\/>/);
    changeDraft('files', () => ({ text: '', images: [] }));
  });
  it('keeps each computer’s chats apart', () => {
    changeDraft(linkedChatKey('pc-a')('chat'), () => ({ text: 'for A', images: [] }));
    const other = renderToStaticMarkup(<RemoteChat sessionId="chat" runId="r" engine="codex" running keyOf={linkedChatKey('pc-b')} send={async () => {}} />);
    expect(other).not.toContain('for A');
    expect(renderToStaticMarkup(<RemoteChat sessionId="chat" runId="r" engine="codex" running keyOf={linkedChatKey('pc-a')} send={async () => {}} />)).toMatch(/<textarea[^>]*>for A<\/textarea>/);
    changeDraft(linkedChatKey('pc-a')('chat'), () => ({ text: '', images: [] }));
  });
  // Last: it stays on for the rest of the file.
  it('has its words kept by the phone, not its pictures, which a reload would still lose', () => {
    const kept = new Map<string, string>(); keepDrafts([['reopened', 'written before the app closed']], (key, text) => { kept.set(key, text); });
    expect(chatDraft('reopened')).toEqual({ text: 'written before the app closed', images: [] }); expect(hasChatDrafts()).toBe(false);
    changeDraft('phone', () => ({ text: 'half a tho', images: [] })); expect(kept.get('phone')).toBe('half a tho'); expect(hasChatDrafts()).toBe(false);
    changeDraft('phone', (draft) => ({ ...draft, images: [image('cGlj')] })); expect(hasChatDrafts()).toBe(true);
    draftSent('phone', chatDraft('phone')); expect(kept.get('phone')).toBe(''); expect(hasChatDrafts()).toBe(false);
  });
  it('keeps a message held until a reply ended until the computer has it, and puts it back in the box when it does not', () => {
    const kept = new Map<string, string>(); keepDrafts([], (key, text) => { kept.set(key, text); }); expect(heldLeaves('held')).toBeNull();
    chatWaiting.set('held', { text: 'held words', images: [] }); const first = heldLeaves('held')!; expect(kept.get('held')).toBe('held words'); expect(hasChatDrafts()).toBe(true); expect(chatWaiting.has('held')).toBe(false);
    changeDraft('held', () => ({ text: 'written since', images: [] })); expect(kept.get('held')).toBe('held words\n\nwritten since');
    heldWent('held', first, true); expect(kept.get('held')).toBe('written since'); expect(hasChatDrafts()).toBe(false);
    chatWaiting.set('held', { text: 'refused', images: [] }); heldWent('held', heldLeaves('held')!, false); expect(chatDraft('held').text).toBe('refused\n\nwritten since'); expect(kept.get('held')).toBe('refused\n\nwritten since');
  });
});
