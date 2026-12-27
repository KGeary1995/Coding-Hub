import { describe, expect, it } from 'vitest';
import { listTable, type RemoteTableAgent } from '../../../shared/remote-tables';
import { BUILT_IN_PRESETS } from '../../../shared/table-seats';
import { canAdd, canRemove, draftTable, openRequest, remoteTableProblem, seatTitle, withAgent, withModel, withoutSeat, withSeat } from './remote-table-model';

const [discussion, hierarchy] = BUILT_IN_PRESETS.map(listTable);
const agents: RemoteTableAgent[] = [{ engine: 'claude', name: 'Claude Code', models: [] }, { engine: 'codex', name: 'Codex', models: [] }, { engine: 'custom', agent: 'hermes', name: 'Hermes', models: [] }];

describe('choosing a Round Table on another device', () => {
  it('leads with the chat it is opened on; Claude Code and Codex on a Codex chat brings Claude Code in', () => {
    expect(draftTable(discussion, { engine: 'claude' }).seats.map((seat) => seat.engine)).toEqual(['claude', 'codex']);
    expect(draftTable(discussion, { engine: 'codex' }).seats.map((seat) => seat.engine)).toEqual(['codex', 'claude']);
    expect(draftTable(discussion, { engine: 'gemini' }).seats.map((seat) => seat.engine)).toEqual(['gemini', 'codex']);
  });
  it('adds an agent not there yet and removes any but the lead, moving who edits with it', () => {
    let draft = withSeat(draftTable(discussion, { engine: 'claude' }), agents); expect(draft.seats[2]).toEqual({ engine: 'custom', agent: 'hermes', model: '' }); draft = { ...draft, driver: 2 };
    expect(canRemove(draft, 0)).toBe(false); expect(withoutSeat(draft, 1)).toMatchObject({ driver: 1, seats: [{ from: 0 }, { agent: 'hermes' }] }); expect(withoutSeat(draft, 2).driver).toBe(0);
    expect(canRemove(withoutSeat(draft, 1), 1)).toBe(false); while (canAdd(draft, agents)) draft = withSeat(draft, agents); expect(draft.seats).toHaveLength(8);
  });
  it('a hierarchy’s seats stay, named by what they do; only their agents and models change', () => {
    const draft = draftTable(hierarchy, { engine: 'claude' }); expect(canAdd(draft, agents)).toBe(false); expect(canRemove(draft, 1)).toBe(false);
    expect(seatTitle(draft, 1, agents, 'Claude')).toBe('Plans, Final review'); expect(withAgent(draft, 2, agents[0]).seats[2]).toEqual({ from: 2, engine: 'claude', model: '' });
    expect(openRequest(draft, 's1')).not.toHaveProperty('driver');
  });
  it('a new agent starts on its default model, and one the computer does not have on stops the table from opening', () => {
    const draft = withModel(draftTable(discussion, { engine: 'claude' }), 1, 'gpt-5.6'); expect(openRequest(draft, 's1')).toEqual({ sessionId: 's1', table: 'discussion', rounds: 2, driver: 0, seats: [{ from: 0, engine: 'claude', model: '' }, { from: 1, engine: 'codex', model: 'gpt-5.6' }] });
    expect(withAgent(draft, 1, agents[2]).seats[1]).toEqual({ from: 1, engine: 'custom', agent: 'hermes', model: '' });
    expect(remoteTableProblem(draft, agents)).toBeNull(); expect(remoteTableProblem(draft, [agents[0]])).toMatch(/^Seat 2/);
    // The lead runs already: its agent need not be among those offered.
    expect(remoteTableProblem(draftTable(discussion, { engine: 'gemini' }), agents)).toBeNull();
  });
});
