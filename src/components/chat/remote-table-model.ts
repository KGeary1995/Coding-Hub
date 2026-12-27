import { leadSeat, type RemoteTable, type RemoteTableAgent, type RemoteTableOpen, type RemoteTables } from '../../../shared/remote-tables';
import { DUTY_LABEL, MAX_SEATS, MIN_SEATS } from '../../../shared/table-seats';
import type { SeatEngine } from '../../../shared/types';

/** A Round Table as it is being chosen on a phone or in a linked computer's tab: the seats, each remembering which of the table's it was. */
export type RemoteSeatDraft = RemoteTableOpen['seats'][number];
export interface RemoteTableDraft { table: RemoteTable; rounds: number; driver: number; seats: RemoteSeatDraft[] }
/** The chat the table is opened on: it leads, with its own agent and model. */
export interface TableLead { engine: SeatEngine; agent?: string }

export const agentValue = (seat: { engine: string; agent?: string }) => seat.engine === 'custom' ? `custom:${seat.agent ?? ''}` : seat.engine;
export const agentFor = (agents: readonly RemoteTableAgent[], seat: { engine: string; agent?: string }) => agents.find((agent) => agentValue(agent) === agentValue(seat));
/** An agent for an added seat: one not at the table yet, else the first the computer has. */
const nextAgent = (agents: readonly RemoteTableAgent[], seats: readonly RemoteSeatDraft[]) => agents.find((agent) => !seats.some((seat) => agentValue(seat) === agentValue(agent))) ?? agents[0];
const plain = (agent: { engine: SeatEngine; agent?: string }) => ({ engine: agent.engine, model: '', ...(agent.agent ? { agent: agent.agent } : {}) });

/**
 * A table to change before it opens. The leading seat is this chat; at a discussion table that saves the same agent twice
 * only because the lead differs from the saved one (Claude Code and Codex, opened on a Codex chat), the other seat takes the agent the lead displaced.
 */
export function draftTable(table: RemoteTable, lead: TableLead): RemoteTableDraft {
  const at = leadSeat(table.kind, table.seats); const was = table.seats[at];
  const seats = table.seats.map((seat, from): RemoteSeatDraft => from === at ? { from, ...plain(lead) } : { from, engine: seat.engine, model: seat.model, ...(seat.agent ? { agent: seat.agent } : {}) });
  if (table.kind === 'discussion' && seats.length === 2 && agentValue(was) !== agentValue(lead) && agentValue(seats[1]) === agentValue(lead)) seats[1] = { from: 1, ...plain(was) };
  return { table, rounds: table.rounds, driver: table.driver ?? 0, seats };
}
export const isLead = (draft: RemoteTableDraft, index: number) => index === leadSeat(draft.table.kind, draft.table.seats);
/** A new agent starts on its own default model: another agent's model means nothing to it. */
export const withAgent = (draft: RemoteTableDraft, index: number, agent: RemoteTableAgent): RemoteTableDraft => ({ ...draft, seats: draft.seats.map((seat, at) => at === index ? { ...(seat.from !== undefined ? { from: seat.from } : {}), ...plain(agent) } : seat) });
export const withModel = (draft: RemoteTableDraft, index: number, model: string): RemoteTableDraft => ({ ...draft, seats: draft.seats.map((seat, at) => at === index ? { ...seat, model } : seat) });
export const canAdd = (draft: RemoteTableDraft, agents: readonly RemoteTableAgent[]) => draft.table.kind === 'discussion' && draft.seats.length < MAX_SEATS && agents.length > 0;
export const canRemove = (draft: RemoteTableDraft, index: number) => draft.table.kind === 'discussion' && draft.seats.length > MIN_SEATS && !isLead(draft, index);
export const withSeat = (draft: RemoteTableDraft, agents: readonly RemoteTableAgent[]): RemoteTableDraft => canAdd(draft, agents) ? { ...draft, seats: [...draft.seats, plain(nextAgent(agents, draft.seats))] } : draft;
/** Without a seat; when it was the one that edits, this chat does. */
export const withoutSeat = (draft: RemoteTableDraft, index: number): RemoteTableDraft => canRemove(draft, index) ? { ...draft, seats: draft.seats.filter((_, at) => at !== index), driver: draft.driver === index ? 0 : draft.driver > index ? draft.driver - 1 : draft.driver } : draft;

/** A seat as the panel heads it: its name on the table, else what it does, else its agent. */
export function seatTitle(draft: RemoteTableDraft, index: number, agents: readonly RemoteTableAgent[], leadName: string): string {
  const seat = draft.seats[index]; const saved = seat.from === undefined ? undefined : draft.table.seats[seat.from]; const agent = isLead(draft, index) ? leadName : agentFor(agents, seat)?.name ?? seat.agent ?? seat.engine;
  return saved?.name || (saved?.duties?.length ? saved.duties.map((duty) => DUTY_LABEL[duty]).join(', ') : agent);
}
/** Why the table cannot be opened as it stands, or null: a seat on an agent the computer does not have on. */
export function remoteTableProblem(draft: RemoteTableDraft, agents: RemoteTables['agents']): string | null {
  const missing = draft.seats.findIndex((seat, index) => !isLead(draft, index) && !agentFor(agents, seat)); return missing < 0 ? null : `Seat ${missing + 1}’s agent is not turned on on that computer. Choose another.`;
}
export const openRequest = (draft: RemoteTableDraft, sessionId: string): RemoteTableOpen => ({ sessionId, table: draft.table.id, rounds: draft.rounds, ...(draft.table.kind === 'discussion' ? { driver: draft.driver } : {}), seats: draft.seats });
