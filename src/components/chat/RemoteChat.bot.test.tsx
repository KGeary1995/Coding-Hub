import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
// Server rendering reads a store's initial state, so the threads come from this stand-in.
vi.mock('../../state/chat-store', async (actual) => ({ useChatStore: (select: (state: { threads: Record<string, unknown> }) => unknown) => select({ threads: {} }), chatAnswered: () => {}, chatSuggestionUsed: () => {}, chatWorking: (await actual<typeof import('../../state/chat-store')>()).chatWorking }));
const { RemoteChat } = await import('./RemoteChat');

describe('a bot’s chat on the phone (docs/bots.md, section 22)', () => {
  it('takes a message while it is stopped when the computer can start it, and none on a watch-only phone', () => {
    const stopped = renderToStaticMarkup(<RemoteChat sessionId="chat" runId={null} engine="claude" running={false} send={async () => {}} wake={async () => {}} />);
    expect(stopped).toContain('<textarea rows="1" placeholder="Message Claude" aria-label="Message to Claude"'); expect(stopped).not.toMatch(/<textarea[^>]*disabled/);
    expect(stopped).toContain('No messages yet');
    // A channel's chat that is not running stays as it was: nothing to write to.
    expect(renderToStaticMarkup(<RemoteChat sessionId="chat" runId={null} engine="claude" running={false} send={async () => {}} />)).toMatch(/<textarea rows="1" disabled="" placeholder="Not running"/);
    const watching = renderToStaticMarkup(<RemoteChat sessionId="chat" runId={null} engine="claude" running={false} send={async () => {}} wake={async () => {}} watchOnly="Watch only." />);
    expect(watching).not.toContain('<textarea'); expect(watching).toContain('Watch only.');
  });
});
