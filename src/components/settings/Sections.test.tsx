import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SectionContent } from './Sections';

describe('a section opened by an old view name', () => {
  // Advanced tools are off by default (simple mode): G R or a link to Shared rules still shows the rules.
  it('shows the panel the view asked for while advanced tools are hidden', () => {
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} />)).not.toContain('Shared rules');
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} asked="rules" />)).toContain('Shared rules');
    expect(renderToStaticMarkup(<SectionContent section="tools" page={null} />)).not.toContain('MCP servers');
    expect(renderToStaticMarkup(<SectionContent section="tools" page={null} asked="connectors" />)).toContain('MCP servers');
  });
});
