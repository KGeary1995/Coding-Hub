/** The size Trace's window opens at and the smallest it may be, before they are fitted to the screen (`fitWindow`). */
export const WINDOW_SIZE = { width: 1520, height: 980 } as const;
export const WINDOW_MINIMUM = { width: 900, height: 640 } as const;
export interface Area { width: number; height: number }
/**
 * Both sizes kept inside a screen's work area (the screen less the taskbar or the Dock, in the display's own scaled
 * pixels). A 1366×768 laptop at 125% has about 1093×614 of it, less than either size asked for, and Windows let the
 * window grow past the screen, so the status bar (and Needs you in it) could sit behind the taskbar (audit P1).
 */
export function fitWindow(area: Area): { size: Area; minimum: Area } {
  const width = Math.max(1, Math.floor(area.width)); const height = Math.max(1, Math.floor(area.height));
  return { size: { width: Math.min(WINDOW_SIZE.width, width), height: Math.min(WINDOW_SIZE.height, height) }, minimum: { width: Math.min(WINDOW_MINIMUM.width, width), height: Math.min(WINDOW_MINIMUM.height, height) } };
}
