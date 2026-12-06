import type { ITheme, IWindowsPty } from '@xterm/xterm';
import { DEFAULT_PREFERENCES } from '../../shared/hub';

/**
 * Trace terminal colours ("Midnight", docs/design/midnight/README.md). xterm takes literal values, not CSS variables, so
 * each one repeats a token of src/tokens.css, named beside it; terminal-theme.test.ts fails when the two drift apart.
 */
export const TERMINAL_FONT = '"IBM Plex Mono", ui-monospace, Consolas, monospace';
/** Narrower than this (points), a screen is a laptop's: a 13 or 14 inch MacBook is 1470-1512 wide at its default scale. */
export const SMALL_SCREEN_WIDTH = 1600;
/**
 * Whether a screen is a laptop's: the computer's own panel, where Electron can tell. Only where it cannot, narrower than
 * SMALL_SCREEN_WIDTH, as before 1.60.0, which also took a 1920 × 1080 monitor at Windows' 125% (1536 points) for one.
 */
export function laptopScreen(internal: boolean | null | undefined, width: number) { return typeof internal === 'boolean' ? internal : width < SMALL_SCREEN_WIDTH; }
/**
 * The font size terminals use: the one in Settings, except that a size left at the default shows one smaller on a
 * laptop's screen, for more lines in each channel (the owner's choice of 2026-11-25). A size the person set is kept as
 * set, and the setting itself, which syncs between computers, is not changed. `fit` false (Settings, this computer only)
 * keeps the default as set too, for a person who wants 13 on a laptop.
 */
export function terminalFontSize(size: number, fit: boolean, laptop: boolean) {
  return fit && size === DEFAULT_PREFERENCES.terminalFontSize && laptop ? size - 1 : size;
}
/** The cursor is the engine's colour: --tr-ch-claude, --tr-ch-codex, --tr-ch-gemini, --tr-ch-shell. */
export const ENGINE_CURSOR = { claude: '#ffb547', codex: '#5fe1ff', gemini: '#8c9cff', custom: '#c4b5fd', shell: '#9fc3b8' } as const;
export const TERMINAL_THEME: ITheme = {
  // --tr-term under --tr-fg; a selection is --tr-control-on.
  background: '#050912', foreground: '#dbe4f5', cursor: '#dbe4f5', cursorAccent: '#050912', selectionBackground: '#1b3260',
  // xterm draws its own scroll slider, coloured like the window's scrollbars: --tr-line, --tr-line-strong when pointed at,
  // and --tr-accent while dragged.
  scrollbarSliderBackground: '#2c4474', scrollbarSliderHoverBackground: '#6584c8', scrollbarSliderActiveBackground: '#4c9aff',
  // --tr-surface, --tr-danger, --tr-success, --tr-warning, --tr-accent, --tr-st-waiting, --tr-ch-codex, --tr-fg.
  black: '#0d1628', red: '#ff6b6b', green: '#3ddc97', yellow: '#f7b84b', blue: '#4c9aff', magenta: '#ff6ad5', cyan: '#5fe1ff', white: '#dbe4f5',
  // --tr-fg-faint (dim text), --tr-del, --tr-add, then lighter tints of the four above with no token of their own, and --tr-fg-strong.
  brightBlack: '#8192b4', brightRed: '#ff8c8c', brightGreen: '#7fe89c', brightYellow: '#ffd27f', brightBlue: '#8dbdff', brightMagenta: '#ff9be3', brightCyan: '#9cecff', brightWhite: '#f4f7ff',
};

/**
 * What a Windows terminal tells xterm about ConPTY. Without it xterm treats ConPTY as a Unix pty: rows added when a
 * terminal grows stay empty instead of bringing back lines from scrollback, and older ConPTY (before build 21376) and
 * xterm both rewrap lines on a resize, so a CLI's redraw lands among the copies: duplicated text and wide gaps.
 */
export function windowsPty(windows: boolean, build: number | null | undefined): IWindowsPty | undefined {
  if (!windows) return undefined;
  return build ? { backend: 'conpty', buildNumber: build } : { backend: 'conpty' };
}
