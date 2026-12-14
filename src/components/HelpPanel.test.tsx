import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { topicStep, withKeys } from './HelpPanel';

const draw = (text: string) => renderToStaticMarkup(<>{withKeys(text)}</>);

describe('keys in Help', () => {
  it('draws shortcuts and function keys as key caps', () => {
    expect(draw('F1: open this guide.')).toBe('<kbd>F1</kbd>: open this guide.');
    expect(draw('Ctrl+Shift+P (Cmd+Shift+P): the command menu')).toBe('<kbd>Ctrl+Shift+P</kbd> (<kbd>Cmd+Shift+P</kbd>): the command menu');
  });
  it('draws the zoom keys, = and -, as key caps too', () => {
    expect(draw('Ctrl+= and Ctrl+- (Cmd+= on a Mac); Ctrl+0 resets.')).toBe('<kbd>Ctrl+=</kbd> and <kbd>Ctrl+-</kbd> (<kbd>Cmd+=</kbd> on a Mac); <kbd>Ctrl+0</kbd> resets.');
  });
  it('leaves a Round Table’s finding numbers as words', () => {
    expect(draw('Trace numbers them F1, F2, …; the driver answers FIXED or DECLINED.')).toBe('Trace numbers them F1, F2, …; the driver answers FIXED or DECLINED.');
  });
});

describe('the topic list by keyboard (audit F7)', () => {
  it('moves with Up, Down, Home and End and stops at the ends', () => {
    expect(topicStep('ArrowDown', 0, 3)).toBe(1); expect(topicStep('ArrowDown', 2, 3)).toBe(2);
    expect(topicStep('ArrowUp', 0, 3)).toBe(0); expect(topicStep('Home', 2, 3)).toBe(0); expect(topicStep('End', 0, 3)).toBe(2);
    expect(topicStep('Tab', 1, 3)).toBeNull(); expect(topicStep('ArrowDown', 0, 0)).toBeNull();
  });
});
