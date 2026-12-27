import { describe, expect, it } from 'vitest';
import { chosenTable, leadSeat, listTable, startedSeats, type RemoteTableOpen } from './remote-tables';
import { remoteTableOpenSchema, remoteTablesSchema } from './remote-tables-schema';
import { BUILT_IN_PRESETS, type TablePreset } from './table-seats';

const mine: TablePreset = { id: 'mine', name: 'Mine', kind: 'discussion', rounds: 3, driver: 1, seats: [{ engine: 'claude', model: '' }, { engine: 'codex', model: 'gpt-5.6', effort: 'high', name: 'Checker', instructions: 'Look for races.' }, { engine: 'custom', agent: 'hermes', model: '' }] };
const presets = [...BUILT_IN_PRESETS, mine];
const open = (change: Partial<RemoteTableOpen> = {}): RemoteTableOpen => ({ sessionId: 's1', table: 'mine', rounds: 2, driver: 0, seats: [{ from: 0, engine: 'claude', model: '' }, { from: 1, engine: 'codex', model: 'gpt-5.6' }, { from: 2, engine: 'custom', agent: 'hermes', model: '' }], ...change });

describe('a Round Table chosen on another device', () => {
  it('is listed without its seats’ instructions, in a shape the other device takes', () => {
    const listed = presets.map(listTable); expect(JSON.stringify(listed)).not.toContain('races'); expect(remoteTablesSchema.parse({ tables: listed, agents: [] }).tables).toEqual(listed);
    expect(listed[2]).toEqual({ id: 'mine', name: 'Mine', kind: 'discussion', rounds: 3, driver: 1, seats: [{ engine: 'claude', model: '' }, { engine: 'codex', model: 'gpt-5.6', name: 'Checker' }, { engine: 'custom', agent: 'hermes', model: '' }] });
    expect(leadSeat('discussion', mine.seats)).toBe(0); expect(leadSeat('hierarchy', BUILT_IN_PRESETS[1].seats)).toBe(0);
  });
  it('keeps each seat’s name, instructions and effort from the saved table, with the rounds and the agent that edits as chosen', () => {
    expect(chosenTable(presets, open())).toEqual({ ...mine, rounds: 2, driver: 0 });
  });
  it('gives a seat another agent or model, without the effort of the one it replaces; adds and drops seats', () => {
    const table = chosenTable(presets, open({ driver: 2, seats: [{ from: 0, engine: 'claude', model: '' }, { from: 1, engine: 'gemini', model: 'gemini-4-neon-high' }, { engine: 'codex', model: '' }] })) as TablePreset;
    expect(table.seats).toEqual([{ engine: 'claude', model: '' }, { engine: 'gemini', model: 'gemini-4-neon-high', name: 'Checker', instructions: 'Look for races.' }, { engine: 'codex', model: '' }]); expect(table.driver).toBe(2);
  });
  it('a hierarchy keeps its seats and duties, with at least one review round', () => {
    const hierarchy = BUILT_IN_PRESETS[1]; const seats = hierarchy.seats.map(({ engine, model }, from) => ({ from, engine, model }));
    const table = chosenTable(presets, open({ table: 'hierarchy', rounds: 0, driver: undefined, seats })) as TablePreset; expect(table).toEqual({ ...hierarchy, rounds: 1 });
    for (const other of [seats.slice(0, 2), [...seats, { engine: 'codex' as const, model: '' }], [seats[1], seats[0], seats[2]]]) expect(chosenTable(presets, open({ table: 'hierarchy', seats: other }))).toBe('A hierarchy’s seats are added and removed on the computer.');
  });
  it('starts every seat but the one that leads, whose chat already runs and may be of an agent switched off since', () => {
    expect(startedSeats(presets, open()).map((seat) => seat.engine)).toEqual(['codex', 'custom']);
    const builder: TablePreset = { ...BUILT_IN_PRESETS[1], id: 'builder', seats: [{ engine: 'codex', model: '', duties: ['plan'] }, { engine: 'claude', model: '', duties: ['build'] }] };
    expect(startedSeats([builder], open({ table: 'builder', seats: builder.seats.map(({ engine, model }, from) => ({ from, engine, model })) })).map((seat) => seat.engine)).toEqual(['codex']);
    expect(startedSeats(presets, open({ table: 'gone' }))).toHaveLength(3);
  });
  it('is refused when the table is gone or has changed since it was listed', () => {
    expect(chosenTable(presets, open({ table: 'gone' }))).toMatch(/no longer on this computer/);
    expect(chosenTable(presets, open({ seats: [{ from: 0, engine: 'claude', model: '' }, { from: 7, engine: 'codex', model: '' }] }))).toMatch(/has changed/);
    expect(chosenTable(presets, open({ seats: [{ from: 0, engine: 'claude', model: '' }, { from: 0, engine: 'codex', model: '' }] }))).toMatch(/has changed/);
    expect(remoteTableOpenSchema.safeParse(open()).success).toBe(true);
  });
});
