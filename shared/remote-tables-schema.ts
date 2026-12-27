/** The checks of a Round Table's list and choice (shared/remote-tables.ts), for the host only: the phone and the window load no zod for them. */
import { z } from 'zod';
import { AGENT_ID } from './agent-definition';
import type { RemoteTableOpen, RemoteTables } from './remote-tables';
import { MAX_MODEL_LENGTH } from './schemas';
import { MAX_SEATS, MIN_SEATS, SEAT_DUTIES } from './table-seats';

const text = (max: number) => z.string().max(max);
const seatAgent = { engine: z.enum(['claude', 'codex', 'gemini', 'custom']), model: text(MAX_MODEL_LENGTH), agent: z.string().regex(AGENT_ID).optional() };
/** An agent a seat can have there, and the models it lists ([] when it lists none). */
const offeredAgent = z.object({ engine: seatAgent.engine, agent: seatAgent.agent, name: text(200), models: z.array(z.object({ id: text(200), name: text(200) })).max(500) });
const listedTable = z.object({ id: text(200), name: text(200), kind: z.enum(['discussion', 'hierarchy']), rounds: z.number().int().min(0).max(5), driver: z.number().int().min(0).max(63).optional(), work: z.literal('everyone').optional(),
  seats: z.array(z.object({ ...seatAgent, name: text(100).optional(), duties: z.array(z.enum(SEAT_DUTIES as [typeof SEAT_DUTIES[number]])).max(5).optional() })).min(1).max(64) });
export const remoteTablesSchema: z.ZodType<RemoteTables> = z.object({ tables: z.array(listedTable).max(50), agents: z.array(offeredAgent).max(100) });
/** `from`: the seat of the table it was, whose name, instructions and duties it keeps; a seat without it was added. */
export const remoteTableOpenSchema: z.ZodType<RemoteTableOpen> = z.object({ sessionId: z.string().min(1).max(100), table: z.string().min(1).max(200), rounds: z.number().int().min(0).max(5), driver: z.number().int().min(0).max(MAX_SEATS - 1).optional(),
  seats: z.array(z.object({ ...seatAgent, from: z.number().int().min(0).max(63).optional() }).strict().refine((seat) => (seat.engine === 'custom') === Boolean(seat.agent), 'A custom agent’s seat names its agent.')).min(MIN_SEATS).max(MAX_SEATS) }).strict();
