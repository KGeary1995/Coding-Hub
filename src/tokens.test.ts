import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_COLORS, botTone } from '../shared/bots';

/** The Midnight tokens' contrast (docs/design/midnight/README.md, section 2), measured from src/tokens.css itself. */
const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
const sheet = read('tokens.css');
const root = sheet.slice(sheet.indexOf(':root {'), sheet.indexOf('\n}', sheet.indexOf(':root {')));
const defined = new Map([...root.matchAll(/(--tr-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
/** A token's hex value, following var() to the token it names. */
const hex = (name: string): string => { const value = defined.get(name); if (!value) throw new Error(`${name} is not in :root`); const alias = /^var\((--tr-[\w-]+)\)$/.exec(value); if (alias) return hex(alias[1]); if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is ${value}, not a hex colour`); return value; };
const luminance = (colour: string) => { const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const ratio = (a: string, b: string) => contrast(hex(a), hex(b));

describe('a well that stands on the window', () => {
  it('has an edge of about 2:1 against the window and the well, since --tr-term alone is all but the window', () => {
    expect(ratio('--tr-term', '--tr-bg')).toBeLessThan(1.1);
    expect(ratio('--tr-well-line', '--tr-bg')).toBeGreaterThanOrEqual(2); expect(ratio('--tr-well-line', '--tr-term')).toBeGreaterThanOrEqual(2);
  });
  it('draws that edge on a linked computer\'s screen and on the phone\'s terminal and shared screen', () => {
    expect(read('styles/linked.css')).toMatch(/\.linked-screen-view \{[^}]*border: 1px solid var\(--tr-well-line\)/);
    const phone = read('../phone/phone.css');
    expect(phone).toMatch(/\.terminal:not\(\.xterm\) \{[^}]*border: 1px solid var\(--tr-well-line\)/); expect(phone).toMatch(/\.screen-view \{[^}]*border: 1px solid var\(--tr-well-line\)/);
  });
});

describe('the interface font', () => {
  it('names Segoe UI, then the system\'s font, for the Cyrillic and Greek that Instrument Sans lacks', () => {
    expect(defined.get('--tr-font-ui')).toBe('"Instrument Sans", "Segoe UI", system-ui, sans-serif');
  });
});

describe('a bot\'s avatar', () => {
  it('has a token for each saved colour, under an initial 4.5:1 or more on it', () => {
    BOT_COLORS.forEach((_, index) => expect(`${index} ${ratio(`--tr-avatar-${index}`, '--tr-avatar-ink') >= 4.5}`).toBe(`${index} true`));
    expect(defined.has(`--tr-avatar-${BOT_COLORS.length}`)).toBe(false);
  });
  it('maps a saved colour to its token\'s class, and one not in the list to the first', () => {
    expect(BOT_COLORS.map(botTone)).toEqual(BOT_COLORS.map((_, index) => `bot-tone-${index}`)); expect(botTone('#4F8CFF')).toBe('bot-tone-0'); expect(botTone('#123456')).toBe('bot-tone-0');
  });
  it('draws its initial and colours from those tokens, on the computer and the phone', () => {
    for (const css of [read('styles/bots.css'), read('../phone/phone.css')]) {
      expect(css).toMatch(/\.bot-avatar \{[^}]*color: var\(--tr-avatar-ink\)/); expect(css).not.toMatch(/\.bot-avatar \{[^}]*#fff/);
      BOT_COLORS.forEach((_, index) => expect(css).toContain(`.bot-tone-${index} { background: var(--tr-avatar-${index}); }`));
    }
  });
});

describe('a level meter', () => {
  const surfaces = ['--tr-bg', '--tr-panel', '--tr-surface', '--tr-surface-2', '--tr-well', '--tr-term', '--tr-hover', '--tr-raised'];
  it('tells a lit segment from an unlit one by 3:1 or more, not by hue alone', () => {
    for (const lit of ['--tr-meter-ok', '--tr-meter-warn', '--tr-meter-hot']) expect(`${lit} ${ratio(lit, '--tr-meter-off') >= 3}`).toBe(`${lit} true`);
  });
  it('keeps an unlit segment\'s outline 3:1 on every surface, so an empty meter still reads as one', () => {
    for (const surface of surfaces) expect(`${surface} ${ratio('--tr-meter-off-line', surface) >= 3}`).toBe(`${surface} true`);
  });
  it('draws an unlit segment as the dark fill inside that outline, on the computer and the phone', () => {
    for (const css of [read('ui.css'), read('../phone/phone.css')]) {
      expect(css).toContain('.ui-level > i { flex: 1 1 0; min-width: 1px; border-radius: 1px; background: var(--tr-meter-off); box-shadow: inset 0 0 0 1px var(--tr-meter-off-line); }');
      expect(css).toContain('.ui-level > i.on { background: var(--tone); box-shadow: none; }');
    }
  });
});

describe('the 1.72 audit of the workspace shell', () => {
  const shell = read('shell.css'); const ui = read('ui.css');
  it('keeps meaning with reduced motion: nothing moves, but fades, blinks and a still, breathing spinner stay (A12)', () => {
    const reduced = sheet.slice(sheet.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).not.toMatch(/animation: none !important/); expect(reduced).not.toMatch(/transition: none !important/);
    expect(reduced).toMatch(/transition-property: color, background-color, border-color, outline-color, opacity/);
    expect(reduced).not.toMatch(/transition-property:[^;]*transform/);
    expect(reduced).toMatch(/\.spin \{ animation: tr-still-pulse/); expect(reduced).toMatch(/\.tr-toast \{ animation: tr-fade-in/);
    expect(sheet).toMatch(/@keyframes tr-fade-in \{ from \{ opacity: 0; \} \}/);
  });
  it('draws what is current, chosen or pressed in system colours when Windows forces its colours (A9)', () => {
    const forced = ui.slice(ui.indexOf('@media (forced-colors: active)'));
    expect(forced).toMatch(/\.active, \[aria-current="page"\]\) \{ box-shadow: none; border-bottom: 3px solid Highlight; \}/);
    expect(forced).toMatch(/\[aria-pressed="true"\]/); expect(forced).toMatch(/\.selected/); expect(forced).toMatch(/outline: 2px solid Highlight/);
  });
  it('makes the status bar’s chips 24 px tall, the least for a target (A7)', () => { expect(shell).toMatch(/\.tr-sb-cell \{ flex: none; height: 24px;/); });
  it('stands the getting started guide beside the channels, never over them (A2)', () => {
    expect(shell).not.toMatch(/\.getting-started \{[^}]*position: fixed/);
    expect(shell).toMatch(/\.getting-started\.docked \{[^}]*flex: none; width: var\(--tr-guide-w\)/);
    expect(shell).toMatch(/\.app-shell:has\(\.getting-started\.docked\) \.tr-toasts \{ right:/);
  });
});


describe('the phone\'s chat follows the phone\'s text size once (audit C4)', () => {
  const phone = read('../phone/phone.css'); const zoomed = '.phone-chat :is(.chat-thread > *, .chat-composer, .table-bar, .chain-bar)';
  it('works the type tokens out in px inside the zoomed chat, the desktop\'s own values', () => {
    expect(phone).toContain(`${zoomed} { --u: 1px; }`); expect(phone).toContain(`:root, ${zoomed} {`);
    const block = phone.slice(phone.indexOf(`:root, ${zoomed} {`), phone.indexOf('\n}', phone.indexOf(`:root, ${zoomed} {`)));
    const tokens = [...block.matchAll(/(--tr-t-[\w-]+):\s*([^;]+);/g)]; expect(tokens.length).toBeGreaterThan(5);
    for (const [, name, value] of tokens) expect(`${name}: ${value.replace(/calc\((\d+) \* var\(--u\)\)/g, '$1px')}`).toBe(`${name}: ${defined.get(name)}`);
  });
  it('sizes nothing in the chat in --u, which the zoom would scale a second time', () => {
    for (const rule of phone.match(/^\.phone-chat[^{]*\{[^}]*\}/gm) ?? []) expect(rule).not.toContain('var(--u)');
    expect(phone).toContain('.phone-chat .chat-thread { padding: 16px; font-size: 15px; }'); expect(phone).toContain('.phone-chat .chat-input-row textarea { font-size: 16px; }');
  });
  it('lets the channel switcher\'s count grow with its text, and spaces the side list\'s rows', () => {
    const count = /\.channel-switcher \.count \{([^}]*)\}/.exec(phone)![1]; expect(count).toContain('min-height: 18px'); expect(count).not.toMatch(/(^|[ ;])height: 18px/);
    expect(phone).toMatch(/\.side-list \.side-rows \{[^}]*display: flex;[^}]*flex-direction: column;[^}]*gap: 6px/);
  });
});
