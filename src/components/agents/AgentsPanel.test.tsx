import { afterEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentEntry } from '../../../shared/agents';
import { agentLook } from '../../../shared/agent-look';
import { readyAgent } from '../../../shared/agent-catalog';
import { ConfirmStep } from '../ConfirmStep';
import { AgentPage, AgentsSection } from '../settings/AgentsSection';
import { ReadyAgents, RemoveAgentStep } from './AgentsPanel';

/** A server render reads a zustand store's first state, so the pages are drawn here from a stand-in for the agents' store. */
const seeded = vi.hoisted(() => ({ agents: [] as AgentEntry[] }));
vi.mock('../../state/agent-store', async (load) => {
  const state = () => ({ agents: seeded.agents, loaded: true, error: '' });
  return { ...await load<object>(), useAgentStore: Object.assign((selector = (value: unknown) => value) => selector(state()), { getState: state, setState: () => {}, subscribe: () => () => {} }) };
});

describe('Agents → Ready-made', () => {
  it('offers Hermes Agent with one Add button, and says Added once it is one of your agents', () => {
    const before = renderToStaticMarkup(<ReadyAgents added={[]} busy={false} onAdd={() => {}} />);
    expect(before).toContain('Ready-made'); expect(before).toContain('Hermes Agent'); expect(before).toContain('aria-label="Add Hermes Agent"');
    const after = renderToStaticMarkup(<ReadyAgents added={['hermes']} busy={false} onAdd={() => {}} />);
    expect(after).not.toContain('aria-label="Add Hermes Agent"'); expect(after).toContain('>Added<');
  });
  it('offers Strata only where its app was found', () => {
    const page = (found?: string[]) => renderToStaticMarkup(<ReadyAgents added={[]} found={found} busy={false} onAdd={() => {}} />);
    expect(page()).not.toContain('Strata'); expect(page(['strata'])).toContain('aria-label="Add Strata"');
  });
});

describe('Remove agent', () => {
  const hermes = readyAgent('hermes')!.definition;
  const entry: AgentEntry = { id: 'hermes', look: agentLook(hermes), definition: hermes, active: true, program: 'C:\\hermes\\hermes.exe', problem: null };
  const seed = (agents: AgentEntry[]) => { seeded.agents = agents; };
  afterEach(() => { seeded.agents = []; });
  const step = (asking: boolean, calls: Record<string, () => void> = {}) => RemoveAgentStep({ name: 'Hermes Agent', asking, busy: false, error: '', onAsk: calls.ask ?? (() => {}), onCancel: calls.cancel ?? (() => {}), onConfirm: calls.confirm ?? (() => {}) });
  const parts = (element: ReactElement) => (element.props as { children: unknown[] }).children.filter(isValidElement) as ReactElement<Record<string, unknown>>[];

  // The owner could not find the trash icon at the end of the Definition row (1.70.1): the button says what it does.
  it('is a button that says Remove agent, and asks first: the question in place, the red Remove agent and Keep', () => {
    const ask = vi.fn(); const confirm = vi.fn(); const cancel = vi.fn();
    const [button] = parts(step(false, { ask }));
    expect(button.type).toBe('button'); expect(renderToStaticMarkup(button)).toMatch(/aria-label="Remove agent Hermes Agent"[^>]*>.*Remove agent<\/button>$/);
    (button.props.onClick as () => void)(); expect(ask).toHaveBeenCalledOnce(); expect(confirm).not.toHaveBeenCalled();
    const [question] = parts(step(true, { confirm, cancel }));
    expect(question.type).toBe(ConfirmStep); expect(question.props.question).toBe('Remove Hermes Agent? Its channels can no longer start.'); expect(question.props.action).toBe('Remove agent');
    (question.props.onConfirm as () => void)(); expect(confirm).toHaveBeenCalledOnce(); (question.props.onCancel as () => void)(); expect(cancel).toHaveBeenCalledOnce();
    const html = renderToStaticMarkup(question); expect(html).toContain('>Remove agent</button>'); expect(html).toContain('>Keep</button>');
  });
  it('can’t be pressed while the removal runs: the button, then the question’s Remove agent (Keep stays)', () => {
    const busy = (asking: boolean) => renderToStaticMarkup(RemoveAgentStep({ name: 'Hermes Agent', asking, busy: true, error: '', onAsk: () => {}, onCancel: () => {}, onConfirm: () => {} }));
    expect(busy(false)).toMatch(/<button type="button" class="button danger small" aria-label="Remove agent Hermes Agent" disabled="">/);
    expect(busy(true)).toMatch(/class="button small danger solid" disabled="">Remove agent<\/button><button type="button" class="button small" autofocus="">Keep<\/button>/);
  });
  it('shows what went wrong beside it', () => {
    expect(renderToStaticMarkup(RemoveAgentStep({ name: 'Hermes Agent', asking: false, busy: false, error: 'The agent could not be removed.', onAsk: () => {}, onCancel: () => {}, onConfirm: () => {} }))).toContain('role="alert">The agent could not be removed.');
  });

  it('is in an added agent’s page title, beside its state and Turn off, and no longer an icon in the Definition row', () => {
    seed([entry]);
    const html = renderToStaticMarkup(<AgentPage id="hermes" />);
    const title = /<header class="tr-agent-title"[\s\S]*?<\/header>/.exec(html)![0];
    expect(title).toMatch(/<span class="tr-agent-on"><span class="ui-badge dot success">On<\/span><button type="button" class="button secondary small">.*Turn off<\/button><button type="button" class="button danger small" aria-label="Remove agent Hermes Agent">.*Remove agent<\/button><\/span>/);
    expect(html.match(/Remove agent Hermes Agent/g)).toHaveLength(1);
    expect(html).toContain('class="ui-list agent-definition"');
  });
  it('is there for an agent whose definition can’t be read, so it can still be removed', () => {
    seed([{ ...entry, definition: null, active: false, program: null, problem: 'This definition is not valid.' }]);
    expect(/<header class="tr-agent-title"[\s\S]*?<\/header>/.exec(renderToStaticMarkup(<AgentPage id="hermes" />))![0]).toContain('>Remove agent</button>');
  });
  it('is on each added agent’s card under Your agents, beside its settings, and not on a built-in one’s', () => {
    seed([entry]);
    const html = renderToStaticMarkup(<AgentsSection />);
    expect(html).toMatch(/<div class="tr-agent-actions"><button[^>]*>Hermes Agent settings.*?<\/button><button type="button" class="button danger small" aria-label="Remove agent Hermes Agent">/);
    expect(html.match(/>Remove agent<\/button>/g)).toHaveLength(1);
  });
});
