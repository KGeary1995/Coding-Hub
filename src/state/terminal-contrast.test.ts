import { expect, it } from 'vitest';
import { onTerminalContrast, setTerminalContrast, terminalContrast } from './terminal-contrast';

it('raises terminal text to 4.5:1 only while Higher contrast is on', () => {
  const heard: number[] = []; const stop = onTerminalContrast((ratio) => heard.push(ratio));
  expect(terminalContrast()).toBe(1);
  setTerminalContrast(true); setTerminalContrast(true); expect(terminalContrast()).toBe(4.5);
  setTerminalContrast(false); expect(terminalContrast()).toBe(1); expect(heard).toEqual([4.5, 1]);
  stop(); setTerminalContrast(true); expect(heard).toEqual([4.5, 1]); setTerminalContrast(false);
});
