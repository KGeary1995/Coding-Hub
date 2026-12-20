import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Switch } from './Switch';

describe('the switch', () => {
  it('is a switch read as on or off', () => {
    const html = renderToStaticMarkup(<Switch checked onChange={() => {}} label="Higher contrast" />);
    expect(html).toContain('role="switch"'); expect(html).toContain('aria-checked="true"'); expect(html).toContain('aria-label="Higher contrast"');
  });
  it('stays focusable while its change saves, so the keyboard stays on it', () => {
    const html = renderToStaticMarkup(<Switch checked={false} onChange={() => {}} busy />);
    expect(html).toContain('aria-disabled="true"'); expect(html).not.toMatch(/\sdisabled=""/);
  });
});
