import { describe, expect, it } from 'vitest';
import { fitWindow, WINDOW_MINIMUM, WINDOW_SIZE } from './window-size';

describe('the window fits the screen it is on', () => {
  it('keeps the usual sizes on a big screen', () => { expect(fitWindow({ width: 2560, height: 1400 })).toEqual({ size: WINDOW_SIZE, minimum: WINDOW_MINIMUM }); });
  it('shrinks both on a laptop at 125% or 150%, so nothing is past the taskbar', () => {
    // 1366×768 at 125%, taskbar 48 px: 1093×576 of work area; 1280×720 at 150%: 853×448.
    expect(fitWindow({ width: 1092.8, height: 576 })).toEqual({ size: { width: 1092, height: 576 }, minimum: { width: 900, height: 576 } });
    expect(fitWindow({ width: 853.3, height: 448 })).toEqual({ size: { width: 853, height: 448 }, minimum: { width: 853, height: 448 } });
  });
});
