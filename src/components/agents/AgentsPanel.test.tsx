import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReadyAgents } from './AgentsPanel';

describe('Agents → Ready-made', () => {
  it('offers Hermes Agent with one Add button, and says Added once it is one of your agents', () => {
    const before = renderToStaticMarkup(<ReadyAgents added={[]} busy={false} onAdd={() => {}} />);
    expect(before).toContain('Ready-made'); expect(before).toContain('Hermes Agent'); expect(before).toContain('aria-label="Add Hermes Agent"');
    const after = renderToStaticMarkup(<ReadyAgents added={['hermes']} busy={false} onAdd={() => {}} />);
    expect(after).not.toContain('aria-label="Add Hermes Agent"'); expect(after).toContain('>Added<');
  });
});
