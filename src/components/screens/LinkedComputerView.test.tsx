import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedComputer, RemoteChannel } from '../../../shared/remote';

// The real modules draw terminals and need a DOM; a chat tile uses neither.
vi.mock('../../runtime/linked-terminals', () => ({ linkedTerminal: () => { throw new Error('A chat tile has no terminal.'); } }));
vi.mock('../../runtime/terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {} }));
const { LinkedTile } = await import('./LinkedComputerView');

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
