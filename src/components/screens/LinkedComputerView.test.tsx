import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedComputer, RemoteChannel } from '../../../shared/remote';

// The real modules draw terminals and need a DOM; a chat tile uses neither.
vi.mock('../../runtime/linked-terminals', () => ({ linkedTerminal: () => { throw new Error('A chat tile has no terminal.'); } }));
vi.mock('../../runtime/terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {} }));
const { LinkedBotChatsLine, LinkedTile } = await import('./LinkedComputerView');

const channel = (fields: Partial<RemoteChannel>): RemoteChannel => ({ sessionId: 's1', channel: 1, title: 'Notes', engine: 'claude', runId: 'r1', running: true, attention: null, cols: null, rows: null, ...fields });
const computer = (channels: RemoteChannel[]): LinkedComputer => ({ id: 'c1', name: 'MacBook', url: null, linked: true, connected: true, error: null, channels });
const tile = (item: RemoteChannel) => renderToStaticMarkup(<LinkedTile computer={computer([item])} channel={item} />);

describe('a channel on another computer’s tab', () => {
  it('says where a custom agent’s chat is, in the place of an empty tile named a terminal', () => {
    const html = tile(channel({ engine: 'custom', chat: true, agent: { id: 'hermes', name: 'Hermes Agent', color: '#888888', initials: 'HA', chat: true } }));
    expect(html).toContain('<strong>Hermes Agent’s chat is on MacBook</strong>'); expect(html).toContain('This tab does not show a custom agent’s chat yet. Write to it on MacBook, or from a phone linked to it.');
    expect(html).not.toContain('terminal-viewport'); expect(html).not.toContain('Agent terminal on MacBook');
    // Its channel can still be stopped and restarted from here.
    expect(html).toContain('>Stop</span>'); expect(html).toContain('>Restart</span>');
  });
  it('still draws a custom agent’s terminal, and a built-in agent’s chat as a chat', () => {
    expect(tile(channel({ engine: 'custom' }))).toContain('aria-label="Agent terminal on MacBook"');
    const chat = tile(channel({ chat: true })); expect(chat).toContain('linked-chat'); expect(chat).not.toContain('chat is on MacBook');
  });
});

describe('another computer’s bots’ chats, on its tab (docs/bots.md, section 24)', () => {
  const line = (bots: Parameters<typeof LinkedBotChatsLine>[0]['bots']) => renderToStaticMarkup(<LinkedBotChatsLine name="MacBook" bots={bots} />);
  it('says which bots’ chats run there and where to read and answer them, and draws no tile for them', () => {
    const html = line({ bots: 3, running: [{ botId: 'b1', name: 'Vera', team: 'Coding-Hub', busy: false, waiting: 'Approve Write: notes.txt' }, { botId: 'b2', name: 'Scout', busy: true, waiting: null }, { botId: 'b3', name: 'Solo', busy: false, waiting: null }] });
    expect(html).toContain('role="status"'); expect(html).toContain('3 bots’ chats are running on MacBook: ');
    expect(html).toContain('<strong>Vera (Coding-Hub)</strong> needs you (“Approve Write: notes.txt”)'); expect(html).toContain('<strong>Scout</strong> is replying'); expect(html).toContain('<strong>Solo</strong> is ready');
    expect(html).toContain('Bots’ chats are not channels, so this tab does not show them: read and answer them on MacBook’s Bots page, or from a phone paired with MacBook.');
    expect(html).not.toContain('<button'); expect(html).not.toContain('session-tile');
  });
  it('with bots but none running, says only where their chats are; with no bots, or a computer that cannot say, nothing', () => {
    const idle = line({ bots: 2, running: [] }); expect(idle).toContain('Bots’ chats are not channels'); expect(idle).not.toContain('running on');
    expect(line({ bots: 1, running: [{ botId: 'b1', name: 'Vera', busy: false, waiting: null }] })).toContain('A bot’s chat is running on MacBook: <span><strong>Vera</strong> is ready</span>.');
    expect(line({ bots: 0, running: [] })).toBe(''); expect(line(null)).toBe('');
  });
});
