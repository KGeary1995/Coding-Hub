import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
// Server rendering reads a store's initial state, so the threads come from this stand-in.
let threads: Record<string, unknown> = {};
vi.mock('../../state/chat-store', async (actual) => ({ ...(await actual<typeof import('../../state/chat-store')>()), useChatStore: (select: (state: { threads: Record<string, unknown> }) => unknown) => select({ threads }), chatAnswered: () => {}, chatSuggestionUsed: () => {} }));
const { RemoteChat, lastSent } = await import('./RemoteChat'); const { chatWaiting, holdMessage } = await import('../../state/chat-store');

const said = (id: string, text: string) => ({ kind: 'assistant' as const, id, order: 1, blocks: [{ type: 'text' as const, text }], streaming: '' });
const thread = (extra: object = {}) => ({ runId: 'r', items: [said('a', 'Done.')], results: {}, busy: false, model: null, ...extra });
const chat = (props: object = {}) => renderToStaticMarkup(<RemoteChat sessionId="s" runId="r" engine="gemini" running send={async () => {}} {...props} />);

describe('a message written while a Gemini or custom agent’s chat is replying, on a phone or in another computer’s tab', () => {
  it('leaves Send on while the reply goes on, and says the next message can be written (it is held on this device)', () => {
    threads = { s: thread({ busy: true }) };
    const html = chat({ agentName: undefined }); expect(html).toContain('placeholder="Gemini is working. You can write your next message."');
    expect(html).not.toMatch(/<button[^>]*aria-label="Send"[^>]*disabled/);
    // Claude and Codex (and Hermes) still take it into the reply.
    expect(chat({ engine: 'claude' })).toContain('placeholder="Claude is working. Send to add to its reply."');
  });
  it('shows the held message above the box with Take back, as the computer’s own chat does', () => {
    threads = { s: thread({ busy: true }) }; chatWaiting.set('s', holdMessage(null, 'And then add a test', []));
    try { const html = chat(); expect(html).toContain('Waiting to send once Gemini has replied: And then add a test'); expect(html).toContain('Take back'); }
    finally { chatWaiting.clear(); }
    expect(chat()).not.toContain('Waiting to send');
  });
  it('keeps each linked computer’s held message apart by its chat key', () => {
    threads = { 'pc:s': thread({ busy: true }) }; chatWaiting.set('pc:s', holdMessage(null, 'Held on the PC', []));
    try { expect(chat({ keyOf: (id: string) => `pc:${id}` })).toContain('Held on the PC'); expect(chat()).not.toContain('Held on the PC'); } finally { chatWaiting.clear(); }
  });
});

describe('Send again on a phone or in another computer’s tab', () => {
  const failed = { kind: 'notice' as const, id: 'n', order: 3, text: 'The API returned 529.', error: true };
  const user = (text: string) => ({ kind: 'user' as const, id: 'u', order: 2, text, images: [], at: '' });
  it('is offered after a reply that ended in an error, for the message this device sent', () => {
    threads = { s: thread({ items: [user('Fix it'), failed] }) }; lastSent.set('s', { text: 'Fix it', images: [] });
    try { const html = chat({ engine: 'claude' }); expect(html).toContain('Send again'); expect(html).toContain('Send your last message again: Fix it'); }
    finally { lastSent.clear(); }
  });
  it('is not offered for a message another device sent, or while the thread is working', () => {
    threads = { s: thread({ items: [user('Fix it'), failed] }) }; expect(chat({ engine: 'claude' })).not.toContain('Send again');
    lastSent.set('s', { text: 'Fix it', images: [] });
    try { threads = { s: thread({ items: [user('Fix it'), failed], busy: true }) }; expect(chat({ engine: 'claude' })).not.toContain('Send again'); } finally { lastSent.clear(); }
  });
});

describe('the whole conversation from inside a chat', () => {
  it('is offered where the computer can read it, and not for a chat with no transcript', () => {
    threads = { s: thread() };
    expect(chat({ engine: 'claude', transcript: async () => null })).toContain('Whole conversation'); expect(chat({ engine: 'claude' })).not.toContain('Whole conversation');
  });
});

describe('earlier messages', () => {
  it('shows the latest page of a long thread and a button for the earlier ones, as the computer’s chat does', () => {
    threads = { s: thread({ items: Array.from({ length: 120 }, (_, index) => said(`m${index}`, `Message number ${index}.`)) }) };
    const html = chat({ engine: 'claude' }); expect(html).toContain('Show earlier messages'); expect(html).toContain('Message number 119.'); expect(html).not.toContain('Message number 3.');
  });
});

describe('slash commands in the message box', () => {
  it('wires the box to the command list, which opens as `/` is typed (the list itself is tested in CommandMenu and command-menu-model)', () => {
    threads = { s: thread({ commands: [{ name: 'context', description: 'Show current context usage', source: 'claude' }] }) };
    // The list opens as a `/` is typed, which a server render cannot do; the box itself is wired to it.
    expect(chat({ engine: 'claude' })).toContain('aria-autocomplete="list"');
  });
});
