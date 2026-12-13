import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PricingEditor } from './HubPanels';

describe('Model pricing', () => {
  // Its last column holds each rate's Remove: its heading was empty (axe empty-table-header, the 1.72 audit's A4).
  it('names every column, Remove too, for a screen reader', () => {
    const html = renderToStaticMarkup(<PricingEditor rates={[{ model: 'm', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }]} onChange={() => {}} />);
    expect(html).not.toContain('<th></th>'); expect(html).toContain('<th><span class="tr-sr-only">Remove</span></th>');
  });
});
