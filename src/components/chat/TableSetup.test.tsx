import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MAX_CHANNELS } from '../../../shared/schemas';
import type { Session } from '../../../shared/types';
import { arrangeTiles, createSession, useWorkspaceStore } from '../../state/workspace-store';
import { useHubStore } from '../../state/hub-store';
import { useAgentModels, useAgentStore } from '../../state/agent-store';
import type { SetupMode } from './table-setup-model';

// Chat channels draw no terminal; the real module needs a DOM.
vi.mock('../../runtime/terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {} }));
// Server rendering reads a store's initial state, so these hooks read the store as it is now.
vi.mock('../../state/workspace-store', async (importOriginal) => { const actual = await importOriginal<typeof import('../../state/workspace-store')>(); return { ...actual, useWorkspaceStore: Object.assign((select: (state: ReturnType<typeof actual.useWorkspaceStore.getState>) => unknown) => select(actual.useWorkspaceStore.getState()), actual.useWorkspaceStore) }; });
vi.mock('../../state/hub-store', async (importOriginal) => { const actual = await importOriginal<typeof import('../../state/hub-store')>(); return { ...actual, useHubStore: Object.assign((select: (state: ReturnType<typeof actual.useHubStore.getState>) => unknown) => select(actual.useHubStore.getState()), actual.useHubStore) }; });
vi.mock('../../state/agent-store', async (importOriginal) => { const actual = await importOriginal<typeof import('../../state/agent-store')>(); const now = <S,>(store: { getState: () => S }) => Object.assign((select: (state: S) => unknown) => select(store.getState()), store); return { ...actual, useAgentStore: now(actual.useAgentStore), useAgentModels: now(actual.useAgentModels) }; });
const { TableSetup } = await import('./TableSetup');

afterEach(() => { useWorkspaceStore.setState({ sessions: [], tiles: [] }); });
const chat = (engine: 'claude' | 'codex', model = ''): Session => { const session = createSession(engine); return { ...session, config: engine === 'claude' ? { engine, chat: true, model, thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } } : { engine, chat: true, model, reasoningEffort: null } } as Session; };
const put = (sessions: Session[]) => useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, 'grid'), layoutMode: 'grid' });
const draw = (mode: SetupMode) => renderToStaticMarkup(<TableSetup mode={mode} onClose={() => {}} />);

describe('the Round Table setup panel', () => {
  it('opens a new table with the built-in preset of the kind chosen: seats with agent, model, name and instructions, and the duties of each', () => {
    const html = draw({ type: 'new', table: 'hierarchy' });
    expect(html).toContain('New Round Table'); expect(html).toContain('<dialog'); expect(html).toContain('aria-labelledby=');
    expect(html).toMatch(/<optgroup label="Trace&#x27;s own"><option value="discussion">Claude Code and Codex · discussion<\/option><option value="hierarchy" selected="">Planner, builder, reviewer · hierarchy<\/option>/);
    for (const label of ['Seat 1 agent', 'Seat 1 model', 'Seat 1 reasoning effort', 'Seat 2 reasoning effort', 'Seat 1 name', 'Seat 1 instructions', 'Seat 3 duties', 'Remove Seat 2', 'Review rounds', 'Kind of table', 'Name for a saved table']) expect(html, label).toContain(`aria-label="${label}"`);
    expect(html).toContain('placeholder="Builder"'); expect(html).toContain('placeholder="Planner"'); expect(html).toContain('placeholder="Reviewer"');
    // The lead builds and only that: its Build box is checked and locked, and so are its other boxes; the seat count and the room are said.
    expect(html).toContain('Seat 1 · leads the table'); expect(html).not.toContain('Remove Seat 1'); expect(html).toContain('0 of 4,000 characters'); expect(html).toContain('Add seat'); expect(html).toContain('Start Round Table');
    const lead = html.slice(html.indexOf('aria-label="Seat 1 duties"'), html.indexOf('aria-label="Seat 2 duties"'));
    expect(lead.match(/checked=""/g)).toHaveLength(1); expect(lead.match(/<input type="checkbox"[^>]*disabled=""/g)).toHaveLength(5); expect(lead).toMatch(/<input type="checkbox" disabled="" checked=""\/>Builds/);
    const planner = html.slice(html.indexOf('aria-label="Seat 2 duties"'), html.indexOf('aria-label="Seat 3 duties"')); expect(planner).toMatch(/Plans/); expect(planner.match(/checked=""/g)).toHaveLength(2);
    expect(html).not.toContain('Delete preset'); expect(html).not.toContain('Update preset'); expect(html).toContain('Save as preset');
  });
  it('a discussion has a radio for the seat that edits files, rounds from 0, and no duties', () => {
    const html = draw({ type: 'new', table: 'discussion' });
    expect(html.match(/type="radio"/g)).toHaveLength(2); expect(html).toMatch(/<input type="radio" name="[^"]*" checked=""\/>Edits files/); expect(html).not.toContain('duties'); expect(html).toContain('aria-label="Rounds"'); expect(html).toMatch(/<option value="0">0<\/option>/);
    expect(html).toContain('How many times each agent replies to the others.');
  });
  it('lists the person’s own tables after the built-in ones, and offers Update and Delete for one of them only', () => {
    useHubStore.setState((state) => ({ preferences: { ...state.preferences, tablePresets: [{ id: 'mine-1', name: 'Two reviewers', kind: 'discussion', rounds: 1, driver: 0, seats: [{ engine: 'claude', model: '' }, { engine: 'codex', model: '' }, { engine: 'codex', model: 'gpt-5' }] }] } }));
    try {
      const html = draw({ type: 'new', table: 'discussion' }); expect(html).toContain('<optgroup label="Yours"><option value="mine-1">Two reviewers · discussion</option>');
      expect(html).not.toContain('Delete preset'); expect(html).not.toContain('Update preset');
      const own = draw({ type: 'new', table: 'discussion' }); expect(own).toContain('Save as preset');
    } finally { useHubStore.setState((state) => ({ preferences: { ...state.preferences, tablePresets: [] } })); }
  });
  it('on a chat, the chat leads with its own agent and model, which are shown and cannot be changed', () => {
    const lead = chat('codex', 'gpt-5'); put([lead]);
    const html = draw({ type: 'chat', leadId: lead.id });
    expect(html).toContain('aria-label="Seat 1 reasoning effort" disabled=""');
    expect(html).toContain('Round Table on this chat'); expect(html).toContain('This chat leads the table with its own agent and model');
    expect(html).toMatch(/<select aria-label="Seat 1 agent" disabled=""[^>]*><option value="claude">Claude Code<\/option><option value="codex" selected="">Codex<\/option>/); // A model its agent does not list (here Codex has listed none yet) shows as its ID under "Another model…", both kept as they are.
    expect(html.match(/<select aria-label="Seat 1 model"[^>]*>/)![0]).toContain('disabled=""'); const model = html.match(/<input aria-label="Seat 1 model ID"[^>]*>/)![0]; expect(model).toContain('value="gpt-5"'); expect(model).toContain('disabled=""');
    // A new table's Claude Code seat: its models by name, the CLI's default first, and no ID field until "Another model…" is chosen.
    const fresh = draw({ type: 'new', table: 'discussion' });
    expect(fresh).toMatch(/<select aria-label="Seat 1 model"[^>]*><option value="" selected="">Default model<\/option><option value="claude-fable-5-2">Fable 5\.2<\/option><option value="claude-opus-5-6">Opus 5\.6<\/option><option value="claude-sonnet-5-6">Sonnet 5\.6<\/option><option value="claude-haiku-5-5">Haiku 5\.5<\/option><option value="claude-opus-5-5">Opus 5\.5<\/option><option value="claude-sonnet-5-5">Sonnet 5\.5<\/option><option value="other">Another model…<\/option><\/select>/); expect(fresh).not.toContain('aria-label="Seat 1 model ID"');
    expect(html).toContain('This chat keeps its model and effort. Change them in channel settings.'); expect(html).toMatch(/aria-label="Seat 2 agent"(?![^>]*disabled)/);
  });
  it('says no more seats fit when the agents and terminals already open leave no room, and disables Add seat and Start', () => {
    const lead = chat('claude'); put([lead, ...Array.from({ length: MAX_CHANNELS - 2 }, () => chat('claude'))]);
    const html = draw({ type: 'chat', leadId: lead.id });
    expect(html).toContain('2 seats. This table has all the 2 seats that fit'); expect(html).toMatch(/<button type="button" class="button secondary small" disabled=""><svg[^>]*><path[^>]*><\/path><path[^>]*><\/path><\/svg>Add seat/);
    // A hierarchy of three seats does not fit in that room: the panel says so and does not offer Start.
    useWorkspaceStore.setState({ sessions: useWorkspaceStore.getState().sessions });
    const crowded = renderToStaticMarkup(<TableSetup mode={{ type: 'new', table: 'hierarchy' }} onClose={() => {}} />); expect(crowded).toContain('but only 1 fit now'); expect(crowded).toMatch(/<button type="submit" class="button primary" disabled="">Start Round Table/); expect(crowded).toContain('role="alert"');
  });
  it('edits an open table: its seats, the agent of each fixed, a model change said to restart the agent, and Apply instead of Start', () => {
    const lead = chat('claude'); const other = chat('codex', 'gpt-5');
    put([{ ...lead, roundTable: { partner: other.id, driver: 'claude', rounds: 3, driverSeat: lead.id, seats: [{ session: lead.id }, { session: other.id, name: 'Skeptic', instructions: 'Check it.' }] } }, other]);
    const html = draw({ type: 'edit', leadId: lead.id });
    expect(html).toContain('Seats at this Round Table'); expect(html).toContain('Apply'); expect(html).not.toContain('Start Round Table'); expect(html).not.toContain('aria-label="Table"');
    expect(html).toContain('Seats can only be changed while the Round Table is not working'); expect(html).toContain('Changing the model or effort restarts this agent and resumes its conversation.');
    expect(html).toMatch(/aria-label="Seat 2 agent" disabled=""/); expect(html).toMatch(/aria-label="Seat 2 name" placeholder="Codex" maxLength="40" value="Skeptic"/); expect(html).toContain('>Check it.</textarea>');
    expect(html.match(/type="radio"/g)).toHaveLength(2); expect(html).toMatch(/<input type="radio" name="[^"]*" checked=""\/>Edits files/); expect(html).toMatch(/<option value="3" selected="">3<\/option>/);
    expect(html).toContain('Remove Seat 2'); expect(html).not.toContain('Remove Seat 1');
  });
  it('lists a custom seat’s models as its agent offers them (Hermes’ ACP list), not only its definition’s choices', () => {
    const hermes = { id: 'hermes', look: { id: 'hermes', name: 'Hermes Agent', color: '#d4a64a', initials: 'HA', chat: true }, active: true, definition: { acp: { args: ['acp'] }, models: {} } };
    const lead = { ...createSession('claude'), config: { engine: 'custom', agentId: 'hermes', chat: true, model: '' } } as Session; put([lead]);
    useAgentStore.setState({ agents: [hermes] as never, loaded: true, error: '' });
    try {
      expect(draw({ type: 'chat', leadId: lead.id }).match(/<select aria-label="Seat 1 model"[^>]*>.*?<\/select>/)![0]).not.toContain('nous:');
      useAgentModels.setState({ hermes: ['nous:openai/gpt-5.5', 'anthropic:claude-opus-5-5'] });
      expect(draw({ type: 'chat', leadId: lead.id }).match(/<select aria-label="Seat 1 model"[^>]*>.*?<\/select>/)![0]).toContain('<option value="" selected="">Default model</option><option value="nous:openai/gpt-5.5">nous:openai/gpt-5.5</option><option value="anthropic:claude-opus-5-5">anthropic:claude-opus-5-5</option><option value="other">');
    } finally { useAgentStore.setState({ agents: [], loaded: false, error: '' }); useAgentModels.setState({}, true); }
  });
  it('folds each seat’s empty instructions, and names the default model only where the model is left as the default', () => {
    const html = draw({ type: 'new', table: 'hierarchy' });
    // The built-in hierarchy's seats name their models, so no seat says what the default is; their instructions are folded (no open attribute).
    expect(html).not.toContain('Default model: the one the CLI uses'); expect(html.match(/<details class="table-setup-more">/g)).toHaveLength(3);
    expect(html).toContain('<summary>Instructions (optional)</summary>');
    const discussion = draw({ type: 'new', table: 'discussion' });
    expect(discussion).toContain('Default model: the one the CLI uses when none is named.'); expect(discussion).not.toContain('Blank is the CLI');
  });
});

describe('the setup panel after the 1.72 audit', () => {
  it('says what Default model means once, as the select\'s tooltip, not under every seat (F16)', () => {
    const html = draw({ type: 'new', table: 'discussion' });
    // Once per model select, as its title: no line under each seat.
    expect(html.match(/the one the CLI uses when none is named/g)).toHaveLength(html.match(/aria-label="Seat \d model"/g)!.length); expect(html).not.toContain("<small id=");
    expect(html).toMatch(/<select aria-label="Seat 1 model" title="Default model: the one the CLI uses when none is named\."/);
    expect(html).not.toMatch(/aria-label="Seat 1 model"[^>]*aria-describedby/);
  });
  it('puts a seat\'s Edits files and Remove seat on one line, and folds saving a preset (F17, R3)', () => {
    const html = draw({ type: 'new', table: 'discussion' });
    expect(html).toMatch(/<div class="table-setup-seat-foot"><label class="ui-check"><input type="radio"[^>]*\/>Edits files <span class="ui-hint">\(works alone after the discussion; the others only discuss and review\)<\/span><\/label><button type="button" class="quiet-button small" aria-label="Remove Seat 2"/);
    expect(html).toMatch(/<details class="table-setup-presets"><summary>Save as a preset<\/summary>/); expect(html).toContain('Save as preset');
  });
  it('keeps a folded section\'s open state its own: what it holds decides only as it first shows (B3)', async () => {
    const { Fold } = await import('./TableSetup');
    expect(renderToStaticMarkup(<Fold className="f" initial={false} summary="S"><input /></Fold>)).toBe('<details class="f"><summary>S</summary><input/></details>');
    expect(renderToStaticMarkup(<Fold className="f" initial summary="S">x</Fold>)).toBe('<details class="f" open=""><summary>S</summary>x</details>');
    // `force` opens it however it started (one of the person's own presets, Delete preset asked); typing in it is checked in table-seats-smoke.
    expect(renderToStaticMarkup(<Fold className="f" initial={false} force summary="S">x</Fold>)).toBe('<details class="f" open=""><summary>S</summary>x</details>');
  });
  it('has no landmarks in its header and footer (A7)', () => {
    const html = draw({ type: 'new', table: 'hierarchy' }); expect(html).toContain('<header role="none">'); expect(html).toContain('<footer role="none">');
  });
  it('closes on a click on the backdrop only when the press began there: a selection dragged out of a field keeps the panel and its seats', async () => {
    const { closesOnBackdrop } = await import('./TableSetup');
    const dialog = {}; const field = {};
    expect(closesOnBackdrop(true, { target: dialog, currentTarget: dialog })).toBe(true);
    // Pressed in a field and released on the backdrop: the click is the dialog's, but the press was not.
    expect(closesOnBackdrop(false, { target: dialog, currentTarget: dialog })).toBe(false);
    expect(closesOnBackdrop(true, { target: field, currentTarget: dialog })).toBe(false);
  });
  it('opens with the focus on its first field, not the Close button (A7)', async () => {
    const { firstField } = await import('./TableSetup');
    const field = { focus: () => {} }; const asked: string[] = []; const dialog = { querySelector: (selector: string) => { asked.push(selector); return field; } };
    expect(firstField(dialog as never)).toBe(field); expect(asked).toEqual(['.table-setup-body :is(select, input, textarea):not(:disabled)']); expect(firstField(null)).toBeNull();
  });
});
