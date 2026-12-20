import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENGINE_CURSOR, laptopScreen, SMALL_SCREEN_WIDTH, TERMINAL_THEME, terminalFontSize, windowsPty } from './terminal-theme';

/** The hex value a token has in src/tokens.css (the first definition, which is the one on :root). */
const sheet = readFileSync(resolve(__dirname, '../tokens.css'), 'utf8');
const token = (name: string) => new RegExp(`--tr-${name}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(sheet)?.[1].toLowerCase();

describe('the terminal theme', () => {
  it('repeats the Midnight tokens it mirrors, since xterm cannot read CSS variables', () => {
    const mirrored = { background: 'term', cursorAccent: 'term', foreground: 'fg', cursor: 'fg', selectionBackground: 'control-on', black: 'surface', red: 'danger', green: 'success', yellow: 'warning',
      blue: 'accent', magenta: 'st-waiting', cyan: 'ch-codex', white: 'fg', brightBlack: 'fg-faint', brightRed: 'del', brightGreen: 'add', brightWhite: 'fg-strong',
      scrollbarSliderBackground: 'line', scrollbarSliderHoverBackground: 'line-strong', scrollbarSliderActiveBackground: 'accent' } as const;
    for (const [key, name] of Object.entries(mirrored)) expect(`${key} ${TERMINAL_THEME[key as keyof typeof mirrored]}`).toBe(`${key} ${token(name)}`);
  });
  it('gives each engine its own colour as the cursor', () => {
    expect(ENGINE_CURSOR).toEqual({ claude: token('ch-claude'), codex: token('ch-codex'), gemini: token('ch-gemini'), custom: token('ch-custom'), shell: token('ch-shell') });
  });
});

describe('the terminals’ font size', () => {
  it('shows a size left at the default one smaller on a laptop’s screen, and keeps a size the person set', () => {
    expect(terminalFontSize(13, true, true)).toBe(12); expect(terminalFontSize(13, true, false)).toBe(13);
    expect(terminalFontSize(14, true, true)).toBe(14); expect(terminalFontSize(11, true, true)).toBe(11);
    // Turned off in Settings: 13 on a laptop too.
    expect(terminalFontSize(13, false, true)).toBe(13);
  });
  it('counts the computer’s own screen as a laptop’s, and a monitor as not, whatever their width', () => {
    expect(laptopScreen(true, 2560)).toBe(true); expect(laptopScreen(true, 1470)).toBe(true);
    // A 1920 × 1080 monitor at Windows’ 125% is 1536 points wide: a laptop’s by width alone (before 1.60.0), not now.
    expect(laptopScreen(false, 1536)).toBe(false); expect(laptopScreen(false, 1280)).toBe(false);
  });
  it('goes by width where Electron cannot tell which screen is built in', () => {
    for (const unknown of [null, undefined]) {
      expect(laptopScreen(unknown, 1470)).toBe(true); expect(laptopScreen(unknown, 1536)).toBe(true);
      expect(laptopScreen(unknown, SMALL_SCREEN_WIDTH)).toBe(false); expect(laptopScreen(unknown, 2560)).toBe(false);
      // No screen to measure (a test window): not a laptop's.
      expect(laptopScreen(unknown, Infinity)).toBe(false);
    }
  });
});

describe('what a Windows terminal tells xterm about ConPTY', () => {
  it('names ConPTY and the Windows build on Windows, only ConPTY when the build is unknown, and nothing on a Mac', () => {
    expect(windowsPty(true, 26100)).toEqual({ backend: 'conpty', buildNumber: 26100 });
    expect(windowsPty(true, null)).toEqual({ backend: 'conpty' }); expect(windowsPty(true, undefined)).toEqual({ backend: 'conpty' });
    expect(windowsPty(false, 26100)).toBeUndefined();
  });
});
