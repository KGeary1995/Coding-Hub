import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '../shared/ipc';
import { countsAsShown } from './window-shown';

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
