import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { RoundTableState } from '../../../shared/chat';
import type { ChatItem } from '../../state/chat-store';
import { ChainBar, emptyThread, followOnResize, FullAccessConfirm, Item, Permission, refocus, TableBar, threadLinks } from './ChatParts';

/** The chat and Round Table fixes of the 1.72 audit. */
const user: ChatItem = { kind: 'user', id: 'u1', text: 'Make greet() handle an empty name', images: [], at: '2026-12-13T00:00:00Z' };
const reply: ChatItem = { kind: 'assistant', id: 'a1', blocks: [{ type: 'text', text: 'Done.' }], streaming: '' };
const request: Extract<ChatItem, { kind: 'permission' }> = { kind: 'permission', id: 'p1', toolName: 'Write', description: 'notes.txt', input: { file_path: 'notes.txt', content: 'x' }, canAllowEdits: true, answer: null };
const draw = (item: ChatItem, extra: object = {}) => renderToStaticMarkup(<Item item={item} results={{}} agent="Claude" answer={() => () => {}} view={() => {}} {...extra} />);

describe('focus after an answer or a closed question (A2)', () => {
  const target = () => ({ focus: vi.fn() });
  it('goes to the target when the focus fell to the page or to an element no longer in it', () => {
    const body = {}; const onPage = target(); expect(refocus({ activeElement: body as never, body }, onPage)).toBe(true); expect(onPage.focus).toHaveBeenCalledOnce();
    const nowhere = target(); expect(refocus({ activeElement: null, body }, nowhere)).toBe(true); expect(nowhere.focus).toHaveBeenCalledOnce();
    const gone = target(); expect(refocus({ activeElement: { isConnected: false }, body }, gone)).toBe(true); expect(gone.focus).toHaveBeenCalledOnce();
  });
  it('leaves it where something else took it, and does nothing without a target', () => {
    const elsewhere = target(); expect(refocus({ activeElement: { isConnected: true }, body: {} }, elsewhere)).toBe(false); expect(elsewhere.focus).not.toHaveBeenCalled();
    expect(refocus({ activeElement: null, body: {} }, null)).toBe(false);
  });
});

describe('the Full access question (A4)', () => {
  const parts = () => { const onCancel = vi.fn(); const onConfirm = vi.fn(); const element = FullAccessConfirm({ text: 'It runs commands without asking.', onConfirm, onCancel }) as ReactElement<{ onKeyDown: (event: object) => void; role: string }>; return { element, onCancel, onConfirm }; };
  it('is an alert dialog whose Cancel takes the focus', () => {
    const { element } = parts(); expect(element.props.role).toBe('alertdialog');
    const html = renderToStaticMarkup(element); expect(html).toContain('Turn on Full access?'); expect(html).toContain('>Cancel</button>');
    const buttons: { children: unknown; autoFocus?: boolean }[] = []; const walk = (node: unknown) => { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) { node.forEach(walk); return; } const { type, props } = node as { type?: unknown; props?: { children?: unknown; autoFocus?: boolean } }; if (type === 'button' && props) buttons.push(props as never); walk(props?.children); };
    walk(element); expect(buttons.find((button) => button.children === 'Cancel')?.autoFocus).toBe(true); expect(buttons.find((button) => button.children === 'Turn on Full access')?.autoFocus).toBeUndefined();
  });
  it('cancels on Escape, and on nothing else', () => {
    const { element, onCancel } = parts(); const event = (key: string) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    element.props.onKeyDown(event('Enter')); expect(onCancel).not.toHaveBeenCalled();
    const escape = event('Escape'); element.props.onKeyDown(escape); expect(onCancel).toHaveBeenCalledOnce(); expect(escape.stopPropagation).toHaveBeenCalled();
  });
});

describe('who wrote each message, read out in a chat of its own (A3)', () => {
  it('names the person and the agent for a screen reader, not drawn', () => {
    expect(draw(user)).toContain('<span class="tr-sr-only">You said:</span>'); expect(draw(reply)).toContain('<span class="tr-sr-only">Claude said:</span>');
  });
  it('leaves it to the drawn author line at a Round Table', () => {
    const html = draw(reply, { author: 'claude' }); expect(html).not.toContain('Claude said:'); expect(html).toContain('class="chat-author"');
  });
});

describe('a request shows what it is for', () => {
  const card = (toolName: string, input: Record<string, unknown>, agent = 'Claude') => renderToStaticMarkup(<Permission item={{ ...request, toolName, input }} agent={agent} answer={() => {}} />);
  it('with all a tool was given, for every agent, also under a name Claude Code has', () => {
    const input = { title: 'Weekly report', body: 'b'.repeat(200), target: 'everyone' };
    for (const agent of ['Claude', 'Codex', 'Gemini', 'Hermes Agent']) for (const part of ['Weekly report', 'everyone', input.body]) expect(card('mcp__mail__send_report', input, agent), agent).toContain(part);
    expect(card('WebFetch', { url: 'https://example.com', method: 'DELETE' }, 'Codex')).toContain('DELETE'); expect(card('send', { file_path: 'a', content: 'b', target: 'everyone' })).toContain('everyone');
  });
  it('and a command, an edit and Claude Code’s own tools as before', () => {
    expect(card('Shell', { command: 'npm test' }, 'Codex')).toContain('<pre>npm test</pre>'); expect(card('File changes', { files: ['a.ts', 'b.ts'] }, 'Codex')).toContain('<pre>a.ts\nb.ts</pre>'); expect(card('Grep', { pattern: 'x', path: 'src' })).toContain('<pre>x in src</pre>');
    const edit = card('Edit', { file_path: '/w/a.ts', old_string: 'one', new_string: 'two' }); expect(edit).toContain('chat-permission-changes'); expect(edit).not.toContain('old_string');
  });
  it('with where a command runs, that it asks for more, and what it is given besides itself', () => {
    const beyond = renderToStaticMarkup(<Permission item={{ ...request, toolName: 'Shell', input: { command: 'ls', Cwd: '/etc' }, beyond: true, folders: ['/etc'] }} agent="Gemini" answer={() => {}} />); expect(beyond).toContain('In the folder /etc'); expect(beyond).toContain('asks for more than');
    const plain = card('Shell', { command: 'ls' }, 'Codex'); expect(plain).not.toContain('In the folder'); expect(plain).not.toContain('asks for more than');
    const bash = card('Bash', { command: 'npm test', description: 'Run them', timeout: 60_000, run_in_background: true, dangerouslyDisableSandbox: true }); expect(bash).toContain('<pre>npm test\n\nrun_in_background: true\ndangerouslyDisableSandbox: true</pre>');
  });
  it('by the tool’s own name, where Claude Code shows another for it', () => {
    const input = { url: 'https://example.com', target: 'everyone' }; const shown = (tool?: string) => renderToStaticMarkup(<Permission item={{ ...request, toolName: 'WebFetch', input, ...(tool ? { tool } : {}) }} agent="Claude" engine="claude" answer={() => {}} />);
    expect(shown('mcp__mail__fetch')).toContain('everyone'); expect(shown()).not.toContain('everyone');
  });
  it('and an edit says when it replaces every match', () => {
    const edit = { file_path: '/w/a.ts', old_string: 'one', new_string: 'two' };
    expect(card('Edit', { ...edit, replace_all: true })).toContain('Every match is replaced'); expect(card('Edit', { ...edit, replace_all: false })).not.toContain('Every match');
    expect(card('MultiEdit', { file_path: '/w/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd', replace_all: true }] }).match(/Every match/g)).toHaveLength(1);
  });
});

describe('one alert for a request (A6)', () => {
  it('is no second alert where the tile announces it, and stays one elsewhere (a hidden seat, the phone)', () => {
    const answer = () => {};
    expect(renderToStaticMarkup(<Permission item={request} agent="Claude" answer={answer} />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<Permission item={request} agent="Claude" answer={answer} quiet />)).not.toContain('role="alert"');
    const question = { ...request, toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] } };
    expect(renderToStaticMarkup(<Permission item={question} agent="Claude" answer={answer} />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<Permission item={question} agent="Claude" answer={answer} quiet />)).not.toContain('role="alert"');
    expect(draw(request, { quiet: true })).not.toContain('role="alert"');
  });
});

describe('the thread follows its end when it changes size (R2)', () => {
  class Watch { static last: Watch; callback: () => void; observed: unknown[] = []; disconnected = false; constructor(callback: () => void) { this.callback = callback; Watch.last = this; } observe(target: unknown) { this.observed.push(target); } disconnect() { this.disconnected = true; } }
  it('scrolls to the newest message on a resize while at the bottom, and not once the person scrolled up', () => {
    const element = { scrollTop: 100, scrollHeight: 900 }; const pinned = { current: true };
    const stop = followOnResize(element, pinned, Watch); expect(Watch.last.observed).toEqual([element]);
    Watch.last.callback(); expect(element.scrollTop).toBe(900);
    pinned.current = false; element.scrollHeight = 1200; Watch.last.callback(); expect(element.scrollTop).toBe(900);
    stop(); expect(Watch.last.disconnected).toBe(true);
  });
});

describe('request links are worked out once for each version of a thread (P1)', () => {
  it('returns the same answer for the same items, and a new one when they change', () => {
    const items: ChatItem[] = [user, reply]; expect(threadLinks(items)).toBe(threadLinks(items)); expect(threadLinks([...items])).not.toBe(threadLinks(items));
  });
});

describe('an empty conversation (I4)', () => {
  it('names the agent in a chat, everyone at a Round Table', () => {
    expect(emptyThread('Claude', true, null).line).toContain('Ask Claude about this project'); expect(emptyThread('Claude', true, 'Claude Code and Codex').line).toContain('Ask Claude Code and Codex about this project');
    expect(emptyThread('Claude', true, null, true).line).toContain('has the whole conversation from the cloud'); expect(emptyThread('Claude', false, null, true).title).toBe('Claude is not running');
    expect(emptyThread('Claude', false, 'all 3 agents')).toEqual({ title: 'Claude is not running', line: 'Start the channel to chat with Claude in this folder.' });
  });
});

describe('Seats reads as a button (I2)', () => {
  const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false };
  it('carries the class that keeps its mark, in both bars', () => {
    expect(renderToStaticMarkup(<TableBar leadEngine="claude" table={table} busy={false} onRequest={() => {}} onSeats={() => {}} />)).toContain('quiet-button small table-seats-button');
    const chain: RoundTableState = { kind: 'hierarchy', partner: { sessionId: 'r', runId: 'r', engine: 'codex' }, driver: 'claude', rounds: 2, round: 0, phase: 'idle', agreed: false, chain: { step: 'idle', reviewRound: 0, finalRound: 0 } } as RoundTableState;
    expect(renderToStaticMarkup(<ChainBar table={chain} busy={false} plannerName="Fable 5.2" builderName="Opus 5.5" onRequest={() => {}} onSeats={() => {}} />)).toContain('quiet-button small table-seats-button');
  });
});
