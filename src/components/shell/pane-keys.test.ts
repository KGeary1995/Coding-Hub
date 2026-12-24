import { describe, expect, it } from 'vitest';
import { f6IsProgram, landing, leavesAny, movePane, orderPanes, paneMove, type PaneInfo } from './pane-keys';

const pane = (kind: PaneInfo['kind'], top = 0, left = 0, holds = false, inBody = false): PaneInfo => ({ kind, top, left, holds, inBody });

describe('F6 between the parts of the window (audit 1.72 A1)', () => {
  it('puts the top bar first, the channels in reading order, then the guide and the status bar', () => {
    const ordered = orderPanes([pane('status', 900), pane('tile', 400, 0), pane('guide', 50, 1600), pane('tile', 50, 800), pane('top'), pane('tile', 52, 0)]);
    expect(ordered.map((item) => `${item.kind}@${item.top},${item.left}`)).toEqual(['top@0,0', 'tile@52,0', 'tile@50,800', 'tile@400,0', 'guide@50,1600', 'status@900,0']);
  });
  it('goes on with F6 and back with Shift+F6, round from the last part to the first', () => {
    const parts = [pane('top'), pane('tile', 50, 0, true), pane('tile', 50, 800), pane('status', 900)];
    expect(paneMove(parts, 1)).toBe(2); expect(paneMove(parts, -1)).toBe(0);
    const last = [pane('top'), pane('tile'), pane('status', 900, 0, true)];
    expect(paneMove(last, 1)).toBe(0); expect(paneMove([pane('top', 0, 0, true), pane('status')], -1)).toBe(1);
  });
  it('leaves a terminal or chat for its own channel first, the way out of a terminal that keeps Tab', () => {
    const parts = [pane('top'), pane('tile', 50, 0, true, true), pane('tile', 50, 800), pane('status')];
    expect(paneMove(parts, 1)).toBe(1); expect(paneMove(parts, -1)).toBe(0);
  });
  it('starts at the top bar, or at the end going back, when the focus is in no part', () => {
    const parts = [pane('top'), pane('tile'), pane('status')];
    expect(paneMove(parts, 1)).toBe(0); expect(paneMove(parts, -1)).toBe(2); expect(paneMove([], 1)).toBe(-1);
  });
});

/** A top-bar control as pane-keys reads it: drawn or not, its tabIndex, aria-current, and whether it sits in an open menu. */
const control = (name: string, { shown = true, current = false, inMenu = false, tabIndex = 0 } = {}) => ({ name, tabIndex, getBoundingClientRect: () => ({ width: shown ? 40 : 0, height: shown ? 20 : 0, top: 0, left: 0 }), getAttribute: (key: string) => key === 'aria-current' && current ? 'page' : null, closest: (selector: string) => selector === '[role="menu"]' && inMenu ? {} : null }) as unknown as HTMLElement & { name: string };
const bar = (controls: ReturnType<typeof control>[]) => ({ querySelectorAll: () => controls }) as unknown as HTMLElement;
const landed = (element: HTMLElement) => (landing('top', element) as unknown as { name: string } | null)?.name;

describe('where F6 lands in the top bar (audit-all A2)', () => {
  it('is the current view’s tab while it is drawn', () => {
    expect(landed(bar([control('Project'), control('Workspace', { current: true }), control('More')]))).toBe('Workspace');
  });
  it('is the More or Activity button holding the view when a narrow window hides its tab, not the hidden tab', () => {
    expect(landed(bar([control('Project'), control('Files', { current: true, shown: false }), control('More', { current: true })]))).toBe('More');
  });
  it('is the first drawn control when no control shows the view, never an open menu’s item', () => {
    expect(landed(bar([control('Hidden', { shown: false }), control('Item', { current: true, inMenu: true }), control('Project'), control('Help')]))).toBe('Project');
  });
  it('is nothing when nothing can take the focus, so F6 is not swallowed', () => {
    expect(landing('top', bar([control('Hidden', { shown: false, current: true }), control('Off', { tabIndex: -1 })]))).toBeNull();
    const root = { querySelector: () => null, querySelectorAll: () => [] } as unknown as Document;
    expect(movePane({ closest: () => null } as unknown as Element, 1, root)).toBe(false);
  });
});

describe('F6 in a terminal (audit-all A6)', () => {
  it('is the program’s in a shell or custom program’s terminal, and leaves Claude Code’s, Codex’s and Gemini’s, and any chat', () => {
    expect(f6IsProgram('shell', true)).toBe(true); expect(f6IsProgram('custom', true)).toBe(true); expect(f6IsProgram(undefined, true)).toBe(true);
    for (const engine of ['claude', 'codex', 'gemini']) expect(f6IsProgram(engine, true)).toBe(false);
    expect(f6IsProgram('shell', false)).toBe(false);
  });
  it('leaves any terminal with Ctrl+F6, and on a Mac, which may keep that for itself, with Cmd+F6 too', () => {
    const plain = { ctrlKey: false, metaKey: false }; const ctrl = { ...plain, ctrlKey: true }; const cmd = { ...plain, metaKey: true };
    for (const mac of [true, false]) { expect(leavesAny(ctrl, mac)).toBe(true); expect(leavesAny(plain, mac)).toBe(false); }
    expect(leavesAny(cmd, true)).toBe(true); expect(leavesAny(cmd, false)).toBe(false);
  });
});
