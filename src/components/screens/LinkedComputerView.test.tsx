import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LinkedComputer, RemoteChannel } from '../../../shared/remote';

// The real modules draw terminals and need a DOM; a chat tile uses neither.
vi.mock('../../runtime/linked-terminals', () => ({ linkedTerminal: () => { throw new Error('A chat tile has no terminal.'); } }));
vi.mock('../../runtime/terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {} }));
const { LinkedBotChatsLine, LinkedTile } = await import('./LinkedComputerView'); const { watchLinkedBots } = await import('../../runtime/linked-bots');

const channel = (fields: Partial<RemoteChannel>): RemoteChannel => ({ sessionId: 's1', channel: 1, title: 'Notes', engine: 'claude', runId: 'r1', running: true, attention: null, cols: null, rows: null, ...fields });
const computer = (channels: RemoteChannel[]): LinkedComputer => ({ id: 'c1', name: 'MacBook', url: null, linked: true, connected: true, error: null, channels });
const tile = (item: RemoteChannel) => renderToStaticMarkup(<LinkedTile computer={computer([item])} channel={item} />);

describe('a channel on another computer’s tab', () => {
  it('draws a custom agent’s chat as a chat, named by the agent, with no terminal and no whole-conversation button (it has no transcript)', () => {
    const html = tile(channel({ engine: 'custom', chat: true, agent: { id: 'hermes', name: 'Hermes Agent', color: '#888888', initials: 'HA', chat: true } }));
    expect(html).toContain('linked-chat'); expect(html).toContain('aria-label="Message to Hermes Agent"'); expect(html).toContain('Ask Hermes Agent anything.'); expect(html).not.toContain('This tab does not show');
    expect(html).not.toContain('Whole conversation'); expect(html).not.toContain('terminal-viewport'); expect(html).not.toContain('Agent terminal on MacBook');
    // Its channel can still be stopped and restarted from here.
    expect(html).toContain('>Stop</span>'); expect(html).toContain('>Restart</span>');
  });
  it('still draws a custom agent’s terminal, and a built-in agent’s chat as a chat', () => {
    expect(tile(channel({ engine: 'custom' }))).toContain('aria-label="Agent terminal on MacBook"');
    const chat = tile(channel({ chat: true })); expect(chat).toContain('linked-chat'); expect(chat).not.toContain('chat is on MacBook');
  });
  it('offers a side question where that computer says one can be asked, and shows the one open there', () => {
    expect(tile(channel({ chat: true }))).not.toContain('aria-label="Side question"');
    expect(tile(channel({ chat: true, aside: true }))).toContain('aria-label="Side question"');
    const open = tile(channel({ chat: true, aside: true, side: { id: 'side-1', engine: 'claude', agent: 'Claude', runId: 'q1', status: 'running', error: null } }));
    expect(open).toContain('Claude reads this conversation and the project'); expect(open).toContain('aria-label="Close the side question"');
    // Out of reach, there is nobody to ask.
    expect(renderToStaticMarkup(<LinkedTile computer={{ ...computer([]), connected: false }} channel={channel({ chat: true, aside: true })} />)).not.toContain('aria-label="Side question"');
  });
  it('offers the whole conversation and a Round Table inside a Claude Code or Codex chat, and the conversation inside a Gemini chat', () => {
    const claude = tile(channel({ chat: true })); expect(claude).toContain('Whole conversation'); expect(claude).toContain('aria-label="Round Table: add Codex"');
    expect(tile(channel({ chat: true, engine: 'codex' }))).toContain('aria-label="Round Table: add Claude"');
    const gemini = tile(channel({ chat: true, engine: 'gemini' })); expect(gemini).toContain('Whole conversation'); expect(gemini).not.toContain('Round Table: add');
    // Not while the computer is out of reach: the table needs it to add and start the other agent.
    expect(renderToStaticMarkup(<LinkedTile computer={{ ...computer([channel({ chat: true })]), connected: false }} channel={channel({ chat: true })} />)).not.toContain('Round Table: add');
  });
});

describe('another computer’s bots’ chats, on its tab (docs/bots.md, section 24)', () => {
  const line = (bots: Parameters<typeof LinkedBotChatsLine>[0]['bots']) => renderToStaticMarkup(<LinkedBotChatsLine name="MacBook" bots={bots} />);
  it('says which bots’ chats run there and where to read and answer them, and draws no tile for them', () => {
    const html = line({ bots: 3, running: [{ botId: 'b1', name: 'Vera', team: 'Coding-Hub', busy: false, waiting: 'Approve Write: notes.txt' }, { botId: 'b2', name: 'Scout', busy: true, waiting: null }, { botId: 'b3', name: 'Solo', busy: false, waiting: null }] });
    expect(html).toContain('role="status"'); expect(html).toContain('3 bots’ chats are running on MacBook: ');
    expect(html).toContain('<strong>Vera (Coding-Hub)</strong> needs you (“Approve Write: notes.txt”)'); expect(html).toContain('<strong>Scout</strong> is replying'); expect(html).toContain('<strong>Solo</strong> is ready');
    expect(html).toContain('Bots’ chats are not channels, so this tab has no tile for them: open one from Bots.');
    expect(html).not.toContain('<button'); expect(html).not.toContain('session-tile');
  });
  it('with bots but none running, says only where their chats are; with no bots, or a computer that cannot say, nothing', () => {
    const idle = line({ bots: 2, running: [] }); expect(idle).toContain('Bots’ chats are not channels'); expect(idle).not.toContain('running on');
    expect(line({ bots: 1, running: [{ botId: 'b1', name: 'Vera', busy: false, waiting: null }] })).toContain('A bot’s chat is running on MacBook: <span><strong>Vera</strong> is ready</span>.');
    expect(line({ bots: 0, running: [] })).toBe(''); expect(line(null)).toBe('');
  });
});

describe('reading another computer’s bots’ chats for its tab (docs/bots.md, section 24.5)', () => {
  it('reads at once and every 30 seconds, never while the window is hidden, and keeps what was last said when a read fails', async () => {
    vi.useFakeTimers();
    try {
      const listeners: (() => void)[] = []; const page = { hidden: false, addEventListener: (_type: string, listener: () => void) => { listeners.push(listener); }, removeEventListener: (_type: string, listener: () => void) => { listeners.splice(listeners.indexOf(listener), 1); } };
      let reads = 0; let fail = false; const said: number[] = [];
      const stop = watchLinkedBots(async () => { reads++; if (fail) throw new Error('timed out'); return { bots: reads, running: [] }; }, (bots) => said.push(bots.bots), page as never);
      await vi.advanceTimersByTimeAsync(0); expect([reads, said]).toEqual([1, [1]]);
      await vi.advanceTimersByTimeAsync(30_000); expect([reads, said]).toEqual([2, [1, 2]]);
      // A read that fails says nothing: the line keeps its last value.
      fail = true; await vi.advanceTimersByTimeAsync(30_000); expect([reads, said]).toEqual([3, [1, 2]]); fail = false;
      // Hidden: no read at all, however long; shown again: one read at once.
      page.hidden = true; await vi.advanceTimersByTimeAsync(300_000); expect(reads).toBe(3);
      page.hidden = false; listeners[0](); await vi.advanceTimersByTimeAsync(0); expect([reads, said]).toEqual([4, [1, 2, 4]]);
      // Stopped (the tab left): no more reads, the listener gone, and an answer still on its way is not said.
      stop(); expect(listeners).toEqual([]); await vi.advanceTimersByTimeAsync(120_000); expect(reads).toBe(4);
    } finally { vi.useRealTimers(); }
  });
});
