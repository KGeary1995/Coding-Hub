import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LevelMeter } from './LevelMeter';

const meter = (props: Parameters<typeof LevelMeter>[0]) => renderToStaticMarkup(<LevelMeter {...props} />);
const lit = (html: string) => (html.match(/<i class="on"><\/i>/g) ?? []).length;
const segments = (html: string) => (html.match(/<i[ >]/g) ?? []).length;

describe('a level meter', () => {
  it('is a meter a screen reader can read: its name, its range and its value', () => {
    const html = meter({ percent: 42, label: 'Context 42% of its window' });
    expect(html).toContain('role="meter"'); expect(html).toContain('aria-label="Context 42% of its window"');
    expect(html).toContain('aria-valuemin="0"'); expect(html).toContain('aria-valuemax="100"'); expect(html).toContain('aria-valuenow="42"'); expect(html).toContain('aria-valuetext="42%"');
  });
  it('lights the segments the level reaches into, so it never reads lower than its number', () => {
    expect(lit(meter({ percent: 0 }))).toBe(0);
    expect(lit(meter({ percent: 1 }))).toBe(1);
    expect(lit(meter({ percent: 10 }))).toBe(1);
    expect(lit(meter({ percent: 41 }))).toBe(5);
    expect(lit(meter({ percent: 100 }))).toBe(10);
    expect(segments(meter({ percent: 50, segments: 6 }))).toBe(6); expect(lit(meter({ percent: 50, segments: 6 }))).toBe(3);
  });
  it('is green, orange from 75% and red from 90%', () => {
    expect(meter({ percent: 74.9 })).toContain('class="ui-level ok"');
    expect(meter({ percent: 75 })).toContain('class="ui-level warning"');
    expect(meter({ percent: 89 })).toContain('class="ui-level warning"');
    expect(meter({ percent: 90 })).toContain('class="ui-level critical"');
  });
  it('is full past its limit, keeps its value in range and says how far over it is', () => {
    const html = meter({ percent: 120, label: 'Context' });
    expect(lit(html)).toBe(10); expect(html).toContain('aria-valuenow="100"'); expect(html).toContain('aria-valuetext="120%"'); expect(html).toContain('ui-level critical');
  });
  it('is hidden from a screen reader where the words beside it say the level', () => {
    const html = meter({ percent: 30, decorative: true, className: 'tr-sb-meter' });
    expect(html).toContain('aria-hidden="true"'); expect(html).not.toContain('role='); expect(html).toContain('class="ui-level ok tr-sb-meter"');
  });
  it('reads a level that is not a number as empty', () => {
    expect(lit(meter({ percent: Number.NaN }))).toBe(0); expect(lit(meter({ percent: -5 }))).toBe(0);
  });
});
