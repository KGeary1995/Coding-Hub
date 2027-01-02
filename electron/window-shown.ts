/**
 * Whether Trace's window counts as seen, which its page cannot know (backgroundThrottling); main.ts tells it. Not on a locked
 * computer. A check's hidden window (`hiddenTest`) counts, as it is the one the check looks at.
 */
export const countsAsShown = (window: { visible: boolean; minimized: boolean; locked: boolean; hiddenTest: boolean }) => !window.locked && (window.hiddenTest || (window.visible && !window.minimized));

/** After a start nobody saw (main.ts quietStart), what may not run unattended waits until the window is first seen. */
export class FirstOpening {
  waiting = false;
  constructor(private readonly opened: () => void) {}
  quietly() { this.waiting = true; }
  /** Each thing shownWatch tells. */
  shown(shown: boolean) { if (!shown || !this.waiting) return; this.waiting = false; this.opened(); }
}

/** What this needs of Electron's window and power monitor. */
interface Shown { isDestroyed(): boolean; isVisible(): boolean; isMinimized(): boolean; on(event: 'show' | 'hide' | 'minimize' | 'restore' | 'maximize' | 'focus', listener: () => void): unknown; webContents: { on(event: 'did-finish-load', listener: () => void): unknown } }
interface Power { on(event: 'lock-screen' | 'unlock-screen', listener: () => void): unknown }
/**
 * Tells whether the window counts as seen, at each event that may change it. The two are given apart: a window may be opened
 * again (on a Mac), and one opened while the computer is locked has to know it.
 */
export function shownWatch(hiddenTest: boolean, tell: (shown: boolean) => void) {
  let window: Shown | null = null; let locked = false;
  const say = () => { if (window && !window.isDestroyed()) tell(countsAsShown({ visible: window.isVisible(), minimized: window.isMinimized(), locked, hiddenTest })); };
  return {
    window(next: Shown) {
      window = next; next.webContents.on('did-finish-load', say);
      // A window minimized while it filled the screen may come back with only `maximize` or `focus` (Windows).
      for (const event of ['show', 'hide', 'minimize', 'restore', 'maximize', 'focus'] as const) next.on(event, say);
    },
    power(monitor: Power) { monitor.on('lock-screen', () => { locked = true; say(); }); monitor.on('unlock-screen', () => { locked = false; say(); }); },
  };
}
