import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '../shared/ipc';
import { countsAsShown, FirstOpening, shownWatch } from './window-shown';

class FakeWindow extends EventEmitter {
  visible = true; minimized = false; destroyed = false; webContents = new EventEmitter();
  isVisible() { return this.visible; } isMinimized() { return this.minimized; } isDestroyed() { return this.destroyed; }
}
describe('what the window is told of being seen', () => {
  const setup = (hiddenTest = false) => { const told: boolean[] = []; const power = new EventEmitter(); const watch = shownWatch(hiddenTest, (shown) => { told.push(shown); }); watch.power(power); const window = new FakeWindow(); watch.window(window); return { told, power, watch, window, since: () => told.splice(0) }; };
  it('is told once at each event that may change it, as it is then', () => {
    const { window, since } = setup(); expect(since()).toEqual([]); window.webContents.emit('did-finish-load'); expect(since()).toEqual([true]);
    window.visible = false; window.emit('hide'); expect(since()).toEqual([false]); window.visible = true; window.emit('show'); expect(since()).toEqual([true]);
    for (const back of ['restore', 'maximize', 'focus']) { window.minimized = true; window.emit('minimize'); expect(since()).toEqual([false]); window.minimized = false; window.emit(back); expect(since(), back).toEqual([true]); }
    window.visible = false; window.webContents.emit('did-finish-load'); expect(since(), 'loaded again while hidden').toEqual([false]);
  });
  it('is not seen while the computer is locked, whatever the window does, and is as it was once unlocked', () => {
    const { window, power, since } = setup(); power.emit('lock-screen'); expect(since()).toEqual([false]); window.emit('focus'); window.webContents.emit('did-finish-load'); expect(since()).toEqual([false, false]); power.emit('unlock-screen'); expect(since()).toEqual([true]);
    window.minimized = true; window.emit('minimize'); power.emit('lock-screen'); power.emit('unlock-screen'); expect(since()).toEqual([false, false, false]);
  });
  it('remembers a lock from before the window, tells a window opened later, and nothing once it is gone', () => {
    const { window, power, watch, since } = setup(); window.destroyed = true; power.emit('lock-screen'); window.emit('hide'); expect(since()).toEqual([]);
    const next = new FakeWindow(); watch.window(next); next.webContents.emit('did-finish-load'); expect(since()).toEqual([false]); power.emit('unlock-screen'); expect(since(), 'once, for the window open now').toEqual([true]);
  });
  it('takes a check’s hidden window for seen, but not on a locked computer', () => { const { window, power, since } = setup(true); window.visible = false; window.emit('hide'); expect(since()).toEqual([true]); power.emit('lock-screen'); expect(since()).toEqual([false]); });
});

describe('what waits for the window after a start nobody saw', () => {
  const setup = () => { let opened = 0; const first = new FirstOpening(() => { opened++; }); const power = new EventEmitter(); const watch = shownWatch(false, (shown) => { first.shown(shown); }); watch.power(power); const window = new FakeWindow(); window.visible = false; watch.window(window); return { first, power, window, opened: () => opened }; };
  it('waits while the window is in the tray, minimized or behind the lock, and is told once when it is opened', () => {
    const { first, power, window, opened } = setup(); first.quietly(); expect(first.waiting).toBe(true); window.webContents.emit('did-finish-load');
    window.visible = true; window.minimized = true; window.emit('minimize'); power.emit('lock-screen'); window.minimized = false; window.emit('restore'); expect(opened()).toBe(0); expect(first.waiting).toBe(true);
    power.emit('unlock-screen'); expect(opened()).toBe(1); expect(first.waiting).toBe(false);
    window.visible = false; window.emit('hide'); window.visible = true; window.emit('show'); expect(opened()).toBe(1);
  });
  it('waits for nothing after any other start, hidden or not', () => { const { first, window, opened } = setup(); window.webContents.emit('did-finish-load'); expect(first.waiting).toBe(false); window.visible = true; window.emit('show'); expect(opened()).toBe(0); });
});

describe('whether the window counts as seen', () => {
  it.each([
    // visible, minimized, locked, a check's hidden window: seen
    [true, false, false, false, true], [true, true, false, false, false], [false, false, false, false, false], [false, true, false, false, false],
    [true, false, true, false, false], [true, true, true, false, false], [false, false, true, false, false], [false, true, true, false, false],
    [false, false, false, true, true], [false, true, false, true, true], [true, false, false, true, true], [true, true, false, true, true],
    [false, false, true, true, false], [false, true, true, true, false], [true, false, true, true, false], [true, true, true, true, false],
  ])('visible %s, minimized %s, locked %s, hidden test %s: %s', (visible, minimized, locked, hiddenTest, seen) => { expect(countsAsShown({ visible, minimized, locked, hiddenTest })).toBe(seen); });
  it('is told on the channel the preload listens to, whose name is written out there', () => {
    const listened = [...readFileSync(resolve(__dirname, 'preload.ts'), 'utf8').matchAll(/ipcRenderer\.on\('([^']+)', \(_event, shown\b/g)].map((match) => match[1]); expect(listened).toEqual([IPC_CHANNELS.windowShown]);
  });
});
