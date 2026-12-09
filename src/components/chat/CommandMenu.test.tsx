import { describe, expect, it } from 'vitest';
import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { menuKey, useCommandMenu } from './CommandMenu';
import { chatCommands, matchCommands } from './command-menu-model';

const list = chatCommands({ engine: 'codex', agent: 'Codex', reported: undefined, aside: true });

describe('the command list’s keys', () => {
  const shown = matchCommands(list, '');
  it('moves with Up and Down, round the ends', () => {
    expect(menuKey({ key: 'ArrowDown' }, shown, 0, '')).toEqual({ do: 'move', to: 1 });
    expect(menuKey({ key: 'ArrowUp' }, shown, 0, '')).toEqual({ do: 'move', to: shown.length - 1 });
    expect(menuKey({ key: 'ArrowDown' }, shown, shown.length - 1, '')).toEqual({ do: 'move', to: 0 });
  });
  it('picks with Enter or Tab, but Enter on a command typed in full passes on to send it', () => {
    const compact = shown.findIndex((command) => command.name === 'compact'); const clear = shown.findIndex((command) => command.name === 'clear');
    expect(menuKey({ key: 'Enter' }, shown, compact, 'co')).toEqual({ do: 'pick', command: shown[compact] });
    expect(menuKey({ key: 'Tab' }, shown, compact, 'compact')).toEqual({ do: 'pick', command: shown[compact] });
    expect(menuKey({ key: 'Enter' }, shown, compact, 'compact')).toEqual({ do: 'pass' });
    // An alias typed in full is the command too.
    expect(menuKey({ key: 'Enter' }, shown, clear, 'new')).toEqual({ do: 'pass' });
  });
  it('says why for a terminal-only command instead of writing it, and leaves Shift+Enter, composing and other keys to the box', () => {
    const model = shown.findIndex((command) => command.name === 'model');
    expect(menuKey({ key: 'Enter' }, shown, model, 'model')).toEqual({ do: 'say', command: shown[model] });
    expect(menuKey({ key: 'Enter', shiftKey: true }, shown, 0, '')).toBeNull(); expect(menuKey({ key: 'Enter', composing: true }, shown, 0, '')).toBeNull();
    expect(menuKey({ key: 'a' }, shown, 0, '')).toBeNull(); expect(menuKey({ key: 'Escape' }, shown, 0, '')).toEqual({ do: 'close' });
    expect(menuKey({ key: 'Enter' }, [], 0, '')).toBeNull();
  });
});

describe('the command list', () => {
  function Box({ text }: { text: string }) { const menu = useCommandMenu(text, () => {}, createRef(), list, () => {}); return <div><textarea aria-label="Message" {...menu.combo} readOnly value={text} />{menu.list}</div>; }
  it('shows under a box that holds a / command: a listbox the box controls, the first chosen, terminal-only ones greyed', () => {
    const html = renderToStaticMarkup(<Box text="/" />);
    expect(html).toContain('role="listbox"'); expect(html).toContain('aria-label="Commands"'); expect(html).toMatch(/aria-activedescendant="[^"]+-command-0"/);
    expect(html).toMatch(/<li[^>]*role="option" aria-selected="true"[^>]*>.*?\/btw/); expect(html).toMatch(/aria-disabled="true" class="terminal-only"[^>]*><span class="chat-command-name">\/model/);
    expect(html).toContain('Terminal only'); expect(html).toContain('Free up context by summarizing the conversation so far');
  });
  it('is not shown for other text, or when nothing matches', () => {
    for (const text of ['hello', '/compact now', '/zzz']) { const html = renderToStaticMarkup(<Box text={text} />); expect(html).not.toContain('listbox'); expect(html).not.toContain('aria-activedescendant'); }
  });
});
