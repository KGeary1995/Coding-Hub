import { describe, expect, it } from 'vitest';
import { INTERFACE_SCALES, stepScale, zoomKey, zoomKeyIsTrace } from './interface-scale';

const key = (key: string, mods: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) => ({ altKey: false, ctrlKey: false, metaKey: false, key, ...mods });
/** A page element inside the given parts (selectors as the code writes them): `closest` finds any of them. */
const inside = (...parts: string[]) => ({ closest: (selector: string) => selector.split(', ').some((part) => parts.includes(part)) ? {} : null }) as unknown as Element;

describe('the zoom keys', () => {
  it('are Ctrl+= or Ctrl++ bigger, Ctrl+- smaller and Ctrl+0 back to 100% on Windows and Linux', () => {
    expect(zoomKey(key('=', { ctrlKey: true }), false)).toBe('bigger');
    // Ctrl++ is Ctrl+Shift+= on a US keyboard, its own key on a German one, and the number pad's +.
    expect(zoomKey(key('+', { ctrlKey: true }), false)).toBe('bigger');
    expect(zoomKey(key('-', { ctrlKey: true }), false)).toBe('smaller');
    expect(zoomKey(key('0', { ctrlKey: true }), false)).toBe('reset');
  });
  it('take Cmd on a Mac, where Ctrl+- and Ctrl+= stay the terminal’s', () => {
    expect(zoomKey(key('=', { metaKey: true }), true)).toBe('bigger'); expect(zoomKey(key('-', { metaKey: true }), true)).toBe('smaller'); expect(zoomKey(key('0', { metaKey: true }), true)).toBe('reset');
    expect(zoomKey(key('=', { ctrlKey: true }), true)).toBeNull(); expect(zoomKey(key('-', { ctrlKey: true }), true)).toBeNull();
    expect(zoomKey(key('=', { metaKey: true }), false)).toBeNull();
  });
  it('leave other keys alone: no modifier, Ctrl+_ (the CLI’s ^_), AltGr, both Ctrl and Cmd, and other characters', () => {
    expect(zoomKey(key('='), false)).toBeNull(); expect(zoomKey(key('-'), false)).toBeNull();
    expect(zoomKey(key('_', { ctrlKey: true }), false)).toBeNull();
    expect(zoomKey(key('=', { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(zoomKey(key('=', { ctrlKey: true, metaKey: true }), false)).toBeNull(); expect(zoomKey(key('=', { ctrlKey: true, metaKey: true }), true)).toBeNull();
    expect(zoomKey(key(')', { ctrlKey: true }), false)).toBeNull(); expect(zoomKey(key('9', { ctrlKey: true }), false)).toBeNull();
  });
});

describe('a zoom key’s step of Interface scale', () => {
  it('uses the setting’s own sizes and stops at 80% and 125%', () => {
    expect(INTERFACE_SCALES).toEqual([80, 90, 100, 110, 125]);
    expect(stepScale(100, 'bigger')).toBe(110); expect(stepScale(110, 'bigger')).toBe(125); expect(stepScale(125, 'bigger')).toBe(125);
    expect(stepScale(100, 'smaller')).toBe(90); expect(stepScale(90, 'smaller')).toBe(80); expect(stepScale(80, 'smaller')).toBe(80);
  });
  it('goes back to 100%, and starts from 100% when the saved size is not one of the steps', () => {
    for (const scale of INTERFACE_SCALES) expect(stepScale(scale, 'reset')).toBe(100);
    expect(stepScale(105, 'bigger')).toBe(110); expect(stepScale(105, 'smaller')).toBe(90);
  });
});

describe('where a zoom key is Trace’s', () => {
  it('is anywhere on the page, and in a terminal, where xterm sends the CLI nothing for these keys', () => {
    expect(zoomKeyIsTrace(inside())).toBe(true); expect(zoomKeyIsTrace(null)).toBe(true); expect(zoomKeyIsTrace(window_())).toBe(true);
    // xterm takes keys in a hidden textarea of its own.
    expect(zoomKeyIsTrace(inside('textarea', '.xterm'))).toBe(true);
  });
  it('is never in a field the person types in, nor in another computer’s screen', () => {
    expect(zoomKeyIsTrace(inside('input'))).toBe(false); expect(zoomKeyIsTrace(inside('textarea'))).toBe(false);
    expect(zoomKeyIsTrace(inside('[contenteditable="true"]'))).toBe(false); expect(zoomKeyIsTrace(inside('[contenteditable=""]'))).toBe(false);
    expect(zoomKeyIsTrace(inside('.linked-screen'))).toBe(false); expect(zoomKeyIsTrace(inside('.linked-screen', '.xterm', 'textarea'))).toBe(false);
  });
  it('is on a checkbox, a radio button, a slider or a button, where nothing is typed; not in a text, number or search field', () => {
    for (const type of ['checkbox', 'radio', 'range', 'color', 'button', 'submit']) expect(zoomKeyIsTrace(input(type))).toBe(true);
    for (const type of ['text', 'number', 'search', 'password', 'email', 'url', 'date']) expect(zoomKeyIsTrace(input(type))).toBe(false);
  });
});

/** An input of this type (as the DOM gives it, lower case) that has the focus. */
function input(type: string) { return { closest: (selector: string) => selector.split(', ').includes('input') ? { tagName: 'INPUT', type } : null } as unknown as Element; }
/** The window itself as an event's target (nothing focused): it has no `closest`. */
function window_() { return {} as EventTarget; }
