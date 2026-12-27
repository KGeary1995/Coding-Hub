/**
 * A Round Table opened from a phone or a linked computer (GET /api/tables, POST /api/table-open; from 1.113.0): the
 * computer's own tables, and what the person changed on one. The computer opens it as its own window does (openTable), so
 * the phone sends what was chosen, never a seat's instructions. Pure logic and shapes, used by the host, the window and the phone; the host's checks are in remote-tables-schema.ts.
 */
import type { SeatDuty, TableKind, TablePreset } from './table-seats';
import type { SeatEngine } from './types';

/** An agent a seat can have there, and the models it lists ([] when it lists none). */
export interface RemoteTableAgent { engine: SeatEngine; agent?: string; name: string; models: { id: string; name: string }[] }
export interface RemoteTable { id: string; name: string; kind: TableKind; rounds: number; driver?: number; work?: 'everyone'; seats: { engine: SeatEngine; model: string; agent?: string; name?: string; duties?: SeatDuty[] }[] }
export interface RemoteTables { tables: RemoteTable[]; agents: RemoteTableAgent[] }
/** `from`: the seat of the table it was, whose name, instructions and duties it keeps; a seat without it was added. */
export interface RemoteTableOpen { sessionId: string; table: string; rounds: number; driver?: number; seats: { from?: number; engine: SeatEngine; model: string; agent?: string }[] }

/** The table as another device lists it: without the seats' instructions, which stay on this computer. */
export const listTable = (preset: TablePreset): RemoteTable => ({ id: preset.id, name: preset.name, kind: preset.kind, rounds: preset.rounds, ...(preset.driver !== undefined ? { driver: preset.driver } : {}), ...(preset.work ? { work: preset.work } : {}),
  seats: preset.seats.map(({ engine, model, agent, name, duties }) => ({ engine, model, ...(agent ? { agent } : {}), ...(name ? { name } : {}), ...(duties ? { duties: [...duties] } : {}) })) });
/** The seat that leads: the chat the table is opened on, which keeps its own agent and model. */
export const leadSeat = (kind: TableKind, seats: readonly { duties?: readonly string[] }[]) => kind === 'hierarchy' ? Math.max(0, seats.findIndex((seat) => seat.duties?.includes('build'))) : 0;
/** The seats opening it starts: all but the one that leads, a chat already open, which keeps working when its agent is switched off. All of them when the table is not known here (it is then refused by name: chosenTable). */
export function startedSeats(presets: readonly TablePreset[], open: RemoteTableOpen): RemoteTableOpen['seats'] {
  const saved = presets.find((preset) => preset.id === open.table); if (!saved) return open.seats;
  const lead = leadSeat(saved.kind, saved.seats); return open.seats.filter((_, index) => index !== lead);
}

/** The saved table with the person's changes on it, ready for openTable; or why it cannot be opened so. */
export function chosenTable(presets: readonly TablePreset[], open: RemoteTableOpen): TablePreset | string {
  const saved = presets.find((preset) => preset.id === open.table); if (!saved) return 'That table is no longer on this computer. Choose another.';
  const from = open.seats.map((seat) => seat.from); const named = from.filter((index): index is number => index !== undefined);
  if (new Set(named).size !== named.length || named.some((index) => !saved.seats[index])) return 'That table has changed on this computer. Open it again to choose its agents.';
  // A hierarchy's seats each have work to do, set on the computer: their agents change here, not which seats there are.
  if (saved.kind === 'hierarchy' && (open.seats.length !== saved.seats.length || from.some((index, at) => index !== at))) return 'A hierarchy’s seats are added and removed on the computer.';
  const seats = open.seats.map(({ from: index, engine, model, agent }) => {
    const before = index === undefined ? undefined : saved.seats[index]; const same = before?.engine === engine && before.agent === agent && before.model === model;
    const { effort: _effort, engine: _engine, model: _model, agent: _agent, ...kept } = before ?? { engine, model };
    return { ...kept, engine, model, ...(agent ? { agent } : {}), ...(same && before.effort ? { effort: before.effort } : {}) };
  });
  const { driver: _driver, ...rest } = saved;
  return { ...rest, seats, rounds: saved.kind === 'hierarchy' ? Math.max(1, open.rounds) : open.rounds, ...(saved.kind === 'discussion' ? { driver: Math.min(open.driver ?? 0, seats.length - 1) } : {}) };
}
