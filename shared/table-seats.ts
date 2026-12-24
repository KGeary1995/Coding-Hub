/**
 * Round Table seats (from 1.26): who sits at a table, under what name, with what instructions of the person's own and,
 * at a hierarchy table, which steps each seat does. Before 1.26 a discussion table was always Claude Code with Codex and
 * a hierarchy always planner, builder and reviewer; a table saved then has no `seats` and is read as those (legacySeats).
 * Pure logic, shared by the host (round-table.ts, review-chain.ts), the window and the phone.
 */
import { HIERARCHY_MODELS } from './chat';
import type { SeatEngine } from './types';

/**
 * What a hierarchy seat does. plan: writes the plan (and answers the challenges to it). challenge: challenges the plan
 * before the person sees it. build: the one seat that edits files. review: reviews the builder's changes, as findings.
 * final: the final review, ending in APPROVED or CHANGES NEEDED.
 */
export type SeatDuty = 'plan' | 'challenge' | 'build' | 'review' | 'final';
export const SEAT_DUTIES: readonly SeatDuty[] = ['plan', 'challenge', 'build', 'review', 'final'];
export const DUTY_LABEL: Record<SeatDuty, string> = { plan: 'Plans', challenge: 'Challenges the plan', build: 'Builds', review: 'Reviews', final: 'Final review' };
/** A seat's default name at a hierarchy table, from the first of its duties in this order. */
const DUTY_NAME: [SeatDuty, string][] = [['build', 'Builder'], ['plan', 'Planner'], ['review', 'Reviewer'], ['challenge', 'Challenger'], ['final', 'Final reviewer']];
const ENGINE_NAME: Record<SeatEngine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent' };
/*
 * A Gemini seat takes any seat (from 1.39, the person's decision of 2026-11-24): before, 1.28 to 1.38 held it to reviewing
 * or planning (GEMINI_SEAT_RULE), as it ran only in plan mode and had no chat channel to lead from. GeminiStream now runs
 * it in plan mode only while it is read-only, and a Gemini chat channel can lead.
 */
export const MAX_SEAT_NAME = 40;
export const MAX_SEAT_INSTRUCTIONS = 4000;
export const MAX_TABLE_PRESETS = 20;
export const MAX_PRESET_NAME = 60;
/** A table is at least two agents. At most eight, though Trace runs more (MAX_CHANNELS): every seat reads every other's reply in each round. */
export const MIN_SEATS = 2;
export const MAX_SEATS = 8;

export type TableKind = 'discussion' | 'hierarchy';
/** What the person sets for a seat. `duties` only at a hierarchy table. Its engine and model are its chat channel's own. */
export interface SeatSettings { name?: string; instructions?: string; duties?: SeatDuty[] }
/** A seat as saved with its table (SavedRoundTable.seats): the lead's own entry too, by session id. */
export interface SavedSeat extends SeatSettings { session: string }
/** A seat of an open table (RoundTableState.seats), the lead first. */
/** `agentName`: a custom agent's name (phase 2), its seat's default name; `agentId`: its id, which @names also reach (@Hermes for Hermes Agent). */
export interface TableSeatState extends SeatSettings { sessionId: string; runId: string; engine: SeatEngine; agentName?: string; agentId?: string }
/** A seat named in a request (table-open, table-seats): a running chat, with what the person set for it. */
export interface SeatReference extends SeatSettings { sessionId: string; runId: string }
/** A seat of a preset: started as a chat channel of this engine and model ('' for the CLI's default). */
/** `agent`: a custom agent's id, for a seat of engine custom (its definition must have `acp`). */
export interface TablePresetSeat extends SeatSettings { engine: SeatEngine; model: string; effort?: string; agent?: string }
/**
 * A table the person can start again and again (HubPreferences.tablePresets, and the two built in). The lead, whose
 * channel shows the table, is the first seat at a discussion table and the builder at a hierarchy. `driver`: the index
 * of the discussion seat that edits files (0 when absent). `rounds`: discussion rounds (0 to 5), or a hierarchy's
 * review rounds (1 to 5). `work`: at a discussion table everyone does their part after the discussion, and the lead (its
 * driver) combines them; absent, the driver works alone.
 */
export interface TablePreset { id: string; name: string; kind: TableKind; rounds: number; driver?: number; work?: 'everyone'; seats: TablePresetSeat[] }

export const BUILT_IN_PRESETS: readonly TablePreset[] = [
  { id: 'discussion', name: 'Claude Code and Codex', kind: 'discussion', rounds: 2, driver: 0, seats: [{ engine: 'claude', model: '' }, { engine: 'codex', model: '' }] },
  { id: 'hierarchy', name: 'Planner, builder, reviewer', kind: 'hierarchy', rounds: 2, seats: [
    { engine: 'claude', model: HIERARCHY_MODELS.builder, duties: ['build'] },
    { engine: 'claude', model: HIERARCHY_MODELS.planner, duties: ['plan', 'final'] },
    { engine: 'codex', model: HIERARCHY_MODELS.reviewer, duties: ['challenge', 'review'] }] },
];
export const isBuiltInPreset = (id: string) => BUILT_IN_PRESETS.some((preset) => preset.id === id);

/** The duties of a hierarchy table saved before 1.26: the lead builds, `partner` challenges and reviews, `planner` plans and gives the final review. */
export const LEGACY_DUTIES = { lead: ['build'], partner: ['challenge', 'review'], planner: ['plan', 'final'] } as const satisfies Record<string, readonly SeatDuty[]>;

type SeatedTable = { partner: string; planner?: string; challenger?: string; seats?: { session: string }[] };
/** Every hidden seat of the table a channel leads (all but the lead itself), each once, in order. */
export function hiddenSeatIds(table: SeatedTable, leadId: string): string[] {
  const ids = table.seats?.length ? table.seats.map((seat) => seat.session) : [table.partner, table.planner, table.challenger];
  return [...new Set(ids.filter((id): id is string => Boolean(id) && id !== leadId))];
}
/**
 * The seats of a saved table, the lead first: as saved, or for a table from before 1.26 its partner (and planner) with
 * the duties they had then.
 */
export function savedSeats(table: { partner: string; planner?: string; kind?: 'hierarchy'; seats?: SavedSeat[] }, leadId: string): SavedSeat[] {
  if (table.seats?.length) { const lead = table.seats.find((seat) => seat.session === leadId) ?? { session: leadId, ...(table.kind === 'hierarchy' ? { duties: [...LEGACY_DUTIES.lead] } : {}) }; return [lead, ...table.seats.filter((seat) => seat.session !== leadId)]; }
  if (table.kind !== 'hierarchy') return [{ session: leadId }, { session: table.partner }];
  return [{ session: leadId, duties: [...LEGACY_DUTIES.lead] }, ...(table.planner ? [{ session: table.planner, duties: [...LEGACY_DUTIES.planner] }] : []), { session: table.partner, duties: [...LEGACY_DUTIES.partner] }];
}

/**
 * Why these seats cannot make a table, in words for the person; or null. The lead is `seats[lead]`. A hierarchy needs
 * exactly one builder (the lead, who does nothing else: it is the only seat that edits) and exactly one planner; at most
 * one seat gives the final review; challengers and reviewers are as many as the person likes, or none.
 */
/** `driver`: the index of the discussion seat that edits, when the caller knows it (any agent may: from 1.39 Gemini too). */
export function checkSeats(kind: TableKind, seats: readonly (SeatSettings & { engine?: SeatEngine })[], lead = 0, driver?: number): string | null {
  if (seats.length < MIN_SEATS) return 'A Round Table needs at least two agents.';
  if (kind === 'discussion' && driver !== undefined && !seats[driver]) return 'Choose the agent that edits files.';
  if (seats.length > MAX_SEATS) return `A Round Table seats at most ${MAX_SEATS} agents.`;
  for (const seat of seats) {
    if ((seat.name?.length ?? 0) > MAX_SEAT_NAME) return `A seat's name is at most ${MAX_SEAT_NAME} characters.`;
    if ((seat.instructions?.length ?? 0) > MAX_SEAT_INSTRUCTIONS) return `A seat's instructions are at most ${MAX_SEAT_INSTRUCTIONS.toLocaleString('en-US')} characters.`;
  }
  if (kind === 'discussion') return null;
  const having = (duty: SeatDuty) => seats.filter((seat) => seat.duties?.includes(duty));
  if (seats.some((seat) => !seat.duties?.length)) return 'Give every seat something to do: plan, challenge, build, review or the final review.';
  if (seats.some((seat) => seat.duties!.some((duty) => !SEAT_DUTIES.includes(duty)) || new Set(seat.duties).size !== seat.duties!.length)) return 'A seat has a step Trace does not know, or the same step twice.';
  if (having('build').length !== 1) return 'A hierarchy Round Table needs exactly one builder: the one seat that edits files.';
  if (having('build')[0] !== seats[lead]) return 'The builder leads a hierarchy Round Table: its channel is the one that shows the table.';
  if (seats[lead].duties!.length !== 1) return 'The builder only builds: give the plan, the reviews and the final review to other seats, which stay read-only.';
  if (having('plan').length !== 1) return 'A hierarchy Round Table needs exactly one planner.';
  if (having('final').length > 1) return 'Only one seat gives the final review.';
  return null;
}

/** A seat's name when the person gave none: what it does at a hierarchy table, its agent at a discussion table. */
export function defaultSeatName(seat: { engine: SeatEngine; duties?: readonly SeatDuty[]; agentName?: string }, kind: TableKind): string {
  if (kind === 'hierarchy') for (const [duty, name] of DUTY_NAME) if (seat.duties?.includes(duty)) return name;
  return (seat.engine === 'custom' && seat.agentName) || ENGINE_NAME[seat.engine];
}
/**
 * The name each seat goes by, in order: its own, or its default; two seats that would share a name are numbered
 * ("Reviewer", "Reviewer 2"), so a prompt or a label never leaves it open who is meant.
 */
export function seatNames(seats: readonly { name?: string; engine: SeatEngine; duties?: readonly SeatDuty[]; agentName?: string }[], kind: TableKind): string[] {
  const seen = new Map<string, number>();
  return seats.map((seat) => {
    const base = seat.name?.trim() || defaultSeatName(seat, kind); const count = (seen.get(base.toLowerCase()) ?? 0) + 1; seen.set(base.toLowerCase(), count);
    return count === 1 ? base : `${base} ${count}`;
  });
}

/** A name as it may follow @: letters and digits only, any case ("@claudecode", "@Claude-Code" and "@ClaudeCode" are one). */
export const mentionKey = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** The names each agent answers to besides its seat's own: Claude's seats to @Claude too, a custom agent's to its name and its id (@Hermes for Hermes Agent). */
const agentKeys = (seat: { engine: SeatEngine; agentName?: string; agentId?: string }) => seat.engine === 'claude' ? ['claude', 'claudecode'] : seat.engine === 'custom' ? [mentionKey(seat.agentName ?? 'agent'), ...(seat.agentId ? [mentionKey(seat.agentId)] : [])] : [seat.engine];
/**
 * The seats a discussion table message is for, from the @names it starts with ("@Codex is this safe?", "@Claude @Gemini
 * compare these"): by index, in seat order; null when it starts with none. A name matches a seat's own name, its
 * numbered name from seatNames (written "@ClaudeCode2", or "@Reviewer 2" as the window shows it, when the line ends or a
 * comma, colon, semicolon or another @name follows: numberedMentions) or its agent (@Claude reaches every Claude seat).
 * Only a message's start is read, so an address later in the text, or an e-mail address, is just text. `unknown`: a name
 * no seat answers to.
 */
export function mentionedSeats(text: string, seats: readonly { engine: SeatEngine; agentName?: string; agentId?: string; name?: string }[], names: readonly string[]): { seats: number[] } | { unknown: string } | null {
  const tokens = numberedMentions(text); if (!tokens.length) return null;
  const picked = new Set<number>();
  for (const numbered of tokens) {
    // "@Reviewer 2" is that seat when one is called so; otherwise the number is just text ("@Claude 3 tests fail").
    const [token, number] = numbered.split(' '); const key = number ? mentionKey(numbered) : '';
    const exact = key ? seats.flatMap((seat, index) => [mentionKey(names[index] ?? ''), mentionKey(seat.name ?? '')].includes(key) ? [index] : []) : [];
    if (exact.length) { for (const index of exact) picked.add(index); continue; }
    const wanted = mentionKey(token); let found = false;
    seats.forEach((seat, index) => { if ([mentionKey(names[index] ?? ''), mentionKey(seat.name ?? ''), ...agentKeys(seat)].includes(wanted)) { picked.add(index); found = true; } });
    if (!found) return { unknown: token };
  }
  return { seats: [...picked].sort((a, b) => a - b) };
}

/**
 * Whether a discussion table's message goes to its lead (`seats[0]`, as the host orders them): one with no leading @name
 * goes to every seat, one with @names only to the seats named (the host's RoundTables.to), and one naming a seat the table
 * does not have to none (the host refuses it). The window marks the lead busy only then: no reply ends a turn it never had.
 */
export function leadAddressed(text: string, seats: readonly { engine: SeatEngine; agentName?: string; agentId?: string; name?: string }[]): boolean {
  const found = mentionedSeats(text, seats, seatNames(seats, 'discussion'));
  return !found || ('seats' in found && found.seats.includes(0));
}

/**
 * The @names a message starts with, as written ("@Codex, @Gemini: …" → Codex, Gemini); none when it starts otherwise. A
 * seat's number after a name ("@Reviewer 2, @Codex") does not end them (numberedMentions keeps it).
 */
export function leadingMentions(text: string): string[] {
  const start = /^\s*(?:@[\p{L}\p{N}_.-]+(?:[ \t]+\d+(?![\p{L}\p{N}]))?(?:\s+and\s+|[\s,;:&]+|$))+/iu.exec(text); if (!start) return [];
  return [...start[0].matchAll(/@([\p{L}\p{N}_.-]+)/gu)].map((match) => match[1]);
}
/**
 * leadingMentions, each with the number that may follow it on the line, as seatNames numbers a seat ("@Reviewer 2" →
 * "Reviewer 2"). Only a number that ends the names counts (the line or text ends, a comma, colon or semicolon follows,
 * or another @name, after "and" or "&" too): in "@Codex 2 files changed" or "@Claude 3.5 is better" it is the message's text.
 */
export function numberedMentions(text: string): string[] {
  let rest = text;
  return leadingMentions(text).map((token) => { rest = rest.slice(rest.indexOf(`@${token}`) + token.length + 1); const number = /^[ \t]+(\d+)(?=[ \t]*(?:\r?\n|$)|\s*(?:[,;:]|(?:and\s+|&\s*)?@))/u.exec(rest)?.[1]; return number ? `${token} ${number}` : token; });
}
/** The built-in agent an @name calls (@Claude, @ClaudeCode, @Codex, @Gemini), or null. */
export function mentionedEngine(token: string): 'claude' | 'codex' | 'gemini' | null {
  const key = mentionKey(token); return key === 'claude' || key === 'claudecode' ? 'claude' : key === 'codex' ? 'codex' : key === 'gemini' ? 'gemini' : null;
}
