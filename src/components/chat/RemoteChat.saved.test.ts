import { afterEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../../state/chat-store';
import { receiveChat, showSaved } from './RemoteChat';

afterEach(() => { useChatStore.setState({ threads: {} }); });
describe('a bot’s chat followed on the phone (docs/bots.md, section 22)', () => {
  it('shows its saved conversation while it is stopped, and keeps it when the chat starts again', () => {
    showSaved('bot-chat', { type: 'history', messages: [{ role: 'user', text: 'earlier question', images: 0 }], results: {} }, 'Claude');
    expect(useChatStore.getState().threads['bot-chat'].items.some((item) => item.kind === 'user' && item.text === 'earlier question')).toBe(true);
    receiveChat({ sessionId: 'bot-chat', runId: 'run-2', event: { type: 'user', text: 'and now', images: 0 } });
    const items = useChatStore.getState().threads['bot-chat'].items;
    expect(items.some((item) => item.kind === 'user' && item.text === 'earlier question')).toBe(true); expect(items.at(-1)).toMatchObject({ kind: 'user', text: 'and now' });
    // A channel's chat on the phone starts afresh with each run, as before.
    receiveChat({ sessionId: 'channel', runId: 'a', event: { type: 'user', text: 'one', images: 0 } }); receiveChat({ sessionId: 'channel', runId: 'b', event: { type: 'user', text: 'two', images: 0 } });
    expect(useChatStore.getState().threads.channel.items.map((item) => item.kind === 'user' ? item.text : '')).toEqual(['two']);
  });
});
