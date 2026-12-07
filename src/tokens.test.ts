import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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
