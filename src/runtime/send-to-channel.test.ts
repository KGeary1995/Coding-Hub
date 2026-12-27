import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../shared/types';
import { retryMessage, useChatStore } from '../state/chat-store';

vi.mock('./terminals', () => ({ submitTerminal: vi.fn() }));
import { sendToChannel } from './send-to-channel';

const session = { id: 'a', runId: 'r', config: { engine: 'claude', chat: true }, status: 'running' } as unknown as Session; const chat = vi.fn();
beforeEach(() => { useChatStore.setState({ threads: {} }); vi.stubGlobal('window', { codingHub: { chat } }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('a message Trace sends for the person', () => {
  it.each([['refused', async () => ({ ok: false, error: { code: 'X', message: 'Not now.' } })], ['lost on the way', async () => { throw new Error('gone'); }]])('stays in the channel, whole and offered again, when it is %s', async (_how, answer) => {
    chat.mockImplementation(answer); const image = { mediaType: 'image/png' as const, data: 'aW1hZ2U=' };
    expect(await sendToChannel(session, 'Fix the login loop', [image])).toBe(false);
    const thread = useChatStore.getState().threads.a; expect(thread.busy).toBe(false); expect(retryMessage(thread.items)).toEqual({ text: 'Fix the login loop', images: [image] });
  });
});
