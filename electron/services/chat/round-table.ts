import path from 'node:path';
import { askedQuestions, type ChatEnvelope, type ChatEvent, type ChatImage, MISSED_NOTE_LENGTH, MISSED_NOTES, type MissedNotes, type RoundTableState, type StopBy } from '../../../shared/chat';
import { atNoted, othersText } from '../../../shared/at-file';
import { HubError } from '../cli/engine-adapter';
import type { PermissionLevel, SeatEngine } from '../../../shared/types';
import { apply, type Finding, findingsFor, makeRoomForFinding, MAX_FINDINGS, parseAnswers, parseFindings, unreadLines, unreadNotice } from '../../../shared/findings';
import { checkSeats, mentionedSeats, seatNames, type SeatSettings, type TableKind } from '../../../shared/table-seats';

type Engine = SeatEngine;
/** What the coordinator needs from the run manager: chat runs it can read about and write to on the person's behalf. */
export interface TableHost {
  /** `permissions`: the level the person set for the run; at Full a read-only seat runs its commands without asking. */
  /** `busy`: the run is still in a turn it was given before (by an earlier table, say): its `done` has not come yet. */
  /** `agentName`: a custom agent's name (its seat's default name); `agentId`: its id, which @names reach too. */
  run(runId: string): { sessionId: string; engine: Engine; agentName?: string; agentId?: string; cwd: string; owner: number; permissions?: PermissionLevel; busy?: boolean } | null;
  send(runId: string, text: string, images: ChatImage[]): void;
  setReadOnly(runId: string, readOnly: boolean): void;
  answer(runId: string, requestId: string, allow: boolean): void;
  /** `by`: the person's Stop at the table, or Trace's own (a seat busy from before, a seat whose process ended). */
  interrupt(runId: string, by: StopBy): void;
  /** Compacts the run's conversation as a turn of its own (its `done` ends it); false when its agent cannot from Trace. */
  compact?(runId: string): boolean;
  emit(owner: number, envelope: ChatEnvelope): void;
  /** The files in a folder now, as a hash (repositoryState); null outside Git. Findings record it. */
  stateOf?(cwd: string): Promise<string | null>;
  /**
   * The seats' own copies of the project, for a table where everyone does their part (repository/table-copies.ts).
   * `projectOf`: the folder a seat's folder copies, null when it is no copy. `refresh`: makes the copy the same as the
   * project now, and returns work found there that nobody was given. `collect`: what the seat changed there.
   */
  copies?: { projectOf(cwd: string): string | null; refresh(cwd: string): Promise<Part | null>; collect(cwd: string): Promise<Part | null> };
}
/** A seat's changes: a commit on no branch, readable in the project folder, and the files in it. */
interface Part { commit: string; files: string[] }
/** A seat named for a table (table-open, table-seats): a running chat, with what the person set for it. Its session is read from the run (pty-manager checks a request's pair). */
export interface SeatInput extends SeatSettings { runId: string; sessionId?: string }

export const NAME: Record<Engine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent' };
/** What an agent is called: a custom agent by its own name. */
export const agentName = (seat: { engine: Engine; agentName?: string }) => (seat.engine === 'custom' && seat.agentName) || NAME[seat.engine];
/** Names in a sentence: "A", "A and B", "A, B and C". */
export const list = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
/**
 * Checks the seats of a table before anything changes: each chat once, seats that make a table of this kind
 * (checkSeats), every chat running, in one folder and in this window. `everyone`: each seat but the lead (the first) runs
 * in a copy of the lead's folder of its own instead. Returns their runs, in order.
 */
export function checkTable(host: TableHost, owner: number, kind: TableKind, seats: readonly SeatInput[], lead = 0, everyone = false) {
  if (new Set(seats.map((seat) => seat.runId)).size !== seats.length) throw new HubError('TABLE_SEATS', 'The same chat is seated twice. Seat each chat once.');
  const problem = checkSeats(kind, seats, lead); if (problem) throw new HubError('TABLE_SEATS', problem);
  const runs = seats.map((seat) => { const run = host.run(seat.runId); if (!run) throw new HubError('TABLE_RUN', 'That chat is not running.'); return run; });
  if (new Set(runs.map((run) => run.sessionId)).size !== runs.length) throw new HubError('TABLE_SEATS', 'The same chat is seated twice. Seat each chat once.');
  const both = runs.length === 2;
  if (everyone) { if (new Set(runs.map((run) => run.cwd)).size !== runs.length || runs.slice(1).some((run) => host.copies?.projectOf(run.cwd) !== runs[0].cwd)) throw new HubError('TABLE_COPIES', 'When everyone does their part, each agent but the lead works in its own copy of the lead’s folder. Close the table and start it again, so Trace makes the copies.'); }
  else if (runs.some((run) => run.cwd !== runs[0].cwd)) throw new HubError('TABLE_FOLDER', both ? 'Both agents must work in the same folder.' : 'All the agents must work in the same folder.');
  if (runs.some((run) => run.owner !== owner)) throw new HubError('TABLE_OWNER', both ? 'Both chats must be open in this window.' : 'All the chats must be open in this window.');
  return runs;
}
/** The lead's own entry first (from the list, or bare), then the other seats in the order given. */
export function leadFirst(leadRunId: string, seats: readonly SeatInput[], lead: Partial<SeatInput> = {}): SeatInput[] {
  return [{ ...lead, ...seats.find((seat) => seat.runId === leadRunId), runId: leadRunId }, ...seats.filter((seat) => seat.runId !== leadRunId)];
}
/** The longest answer passed to the other agent; more is cut, and the agent is told so. */
const RELAY_LIMIT = 12_000;
/** Keeps the END of a long answer (a seat's closing report: files changed, checks run, is what the next seat needs), with a marker where the start was left out. */
export const cut = (text: string) => text.length > RELAY_LIMIT ? `[… earlier part shortened by Trace]\n${text.slice(-RELAY_LIMIT)}` : text;
/** Messages kept per chat run, so a newcomer gets the recent ones word for word. */
const RECENT = 8;
/** The messages to other seats a seat keeps to catch up on (the newest; each is cut like a relayed answer). */
const MISSED = MISSED_NOTES;
/** A catch-up note as kept, short enough to save with the table (MISSED_NOTE_LENGTH): its start, the person's message, stays. */
const keepNote = (note: string) => note.length > MISSED_NOTE_LENGTH ? `${note.slice(0, MISSED_NOTE_LENGTH - 40)}\n[… the rest shortened by Trace]` : note;
/** Whether two messages are for the same seats (null: every seat). */
const sameSeats = (a: readonly object[] | null, b: readonly object[] | null) => a === b || (a !== null && b !== null && a.length === b.length && a.every((seat) => b.includes(seat)));
/** Images in one message (chatRequestSchema). */
const MAX_IMAGES = 10;
/** The most image data (base64 characters) a waiting message keeps through a restart; the saved workspace carries it. */
export const KEEP_IMAGES = 6_000_000;
/** The longest waiting message a saved workspace holds (savedWorkspaceSchema `waiting`): messages joined past it are refused, not saved unsaveable. */
export const KEEP_WAITING = 200_000;
/** Refuses a message that would make the waiting ones longer than a workspace can save. */
export function checkWaiting(queued: { text: string } | null, text: string) {
  if (queued && queued.text.length + 2 + text.length > KEEP_WAITING) throw new HubError('TABLE_WAITING_LONG', `The messages waiting for the agents would be longer than ${KEEP_WAITING.toLocaleString('en-US')} characters. Send this one after they finish.`);
}
/** Said on reopen when the message kept through a restart was only images, too large to keep (KEEP_IMAGES). */
export const KEPT_IMAGES_LOST = 'The message waiting before Trace restarted had only images, and they were too large to keep. Send them again.';
/**
 * The message a saved table kept (open): with text or images. A saved '' with no images was a message of images too
 * large to keep: held, it would be an empty kept message that blocks the table and sends nothing.
 */
export function keptWaiting(saved: { waiting?: string; waitingImages?: ChatImage[] }) {
  return saved.waiting || saved.waitingImages?.length ? { text: saved.waiting ?? '', images: (saved.waitingImages ?? []).slice(0, MAX_IMAGES) } : null;
}
/** Tools a reviewer never gets to use: file edits, and leaving Claude's plan mode. */
export const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'ExitPlanMode', 'File changes']);
/** Whether a permission request is an edit, by the name shown or the tool's own name (Claude may show a display name). */
export const isEdit = (event: { toolName: string; tool?: string }) => EDITS.has(event.toolName) || (event.tool !== undefined && EDITS.has(event.tool));
/**
 * A read-only seat's request that is not an edit (a command, a web fetch) at Full access: allowed at once, as the
 * person's level says, instead of an approval card. Returns whether it was. Edits are declined before this. Claude's
 * questions (AskUserQuestion) are the person's to answer: allowed unanswered, Claude was told nobody answered.
 */
export function allowAtFull(host: TableHost, runId: string, event: { requestId: string; toolName: string; input: Record<string, unknown> }): boolean {
  if (host.run(runId)?.permissions !== 'full' || askedQuestions(event.toolName, event.input)) return false;
  host.answer(runId, event.requestId, true); return true;
}
/** The paths a permission request names for an edit (Claude's tools), or none. */
const editedPaths = (input: Record<string, unknown>) => [input.file_path, input.notebook_path].filter((value): value is string => typeof value === 'string' && path.isAbsolute(value));
/** A seat's reply when the discussion gave it nothing to do. */
const NO_PART = /^\s*\**NO PART\**\s*[.!]?\s*$/i;
/** Files named when a seat's part is handed over; the commit has them all. */
const FILES_NAMED = 40;
/** An answer saying the agent agrees and has nothing to add. */
const AGREES = /^\s*\**AGREE\**\s*[.!]?\s*$/i;

interface Seat { runId: string; sessionId: string; engine: Engine; cwd: string; agentName?: string; agentId?: string; name?: string; instructions?: string; busy: boolean; text: string; answer: string | null; briefed: boolean;
  /** Seated after the table opened (setSeats): its first brief carries the latest messages, word for word. */
  newcomer?: boolean;
  /** Still in a turn from before this table opened: its `done` ends that old turn and is never taken as an answer. */
  stale?: boolean;
  /** In a turn Trace gave it alone (`aside`: its handoff, or compacting): its `done` frees it and is never an answer. */
  aside?: boolean;
  /** Its part of the work ended in an error (everyone does their part): what it did is handed over all the same. */
  failed?: boolean;
  /** Messages the person sent to other seats only (@names) and their answers, given to this seat with its next message. */
  missed?: string[] }
interface Table {
  /** Every seat, the lead first; `driver` is the one that edits files. */
  owner: number; lead: Seat; seats: Seat[]; driver: Seat; rounds: number; round: number;
  phase: RoundTableState['phase']; agreed: boolean;
  /** A message the person sent while the agents were still busy: sent once all have stopped. */
  queued: { text: string; images: ChatImage[] } | null;
  /** The queued message came back from before a restart: it is not sent until the person says so. */
  kept: boolean;
  /** The newest messages of the leading conversation, for the newcomers' brief. */
  recent: string[];
  /** The folder the agents work in, and the review record. */
  cwd: string; findings: Finding[];
  /** The files when the current turns were sent; and whether the answers are being read into the record (the next round waits for it). */
  turnStart: Promise<string | null> | null; reviewing: boolean;
  /** Stop was pressed: the turns it ends are expected, not failures. Cleared with the person's next message. */
  halted: boolean;
  /**
   * The person's message is being discussed and is still to be carried out: until the discussion is over nobody edits,
   * the driver included, and then the driver gets one more turn to do the work (`carryOut`). False with no rounds.
   */
  act: boolean;
  /** The person's message went to these seats only (it began with their @names): they answer, with no discussion. */
  direct?: { seats: Seat[]; text: string } | null;
  /**
   * The current message's discussion ended before its rounds ran out (an @name turn, Stop, a failed turn, a joining
   * summary): raising Rounds meanwhile does not start it again. Cleared by the person's next message.
   */
  over?: boolean;
  /**
   * After the discussion every seat does the part it was given, at the same time, the lead in the project folder and each
   * other seat in its own copy of it; then the lead combines the work (from 1.95). False: the driver works alone.
   */
  everyone: boolean;
  /** With `everyone`: the seats are doing their parts, or the lead is combining them. */
  stage?: 'parts' | 'combining';
  /** With `everyone`: a copy could not be brought up to date for this message, so the lead does the work alone. */
  alone?: boolean;
  /** The seats' copies are being brought up to date or read: nobody is started, and a message waits, as while they work. */
  copying?: boolean;
  /** The lead's joining summary ended in an error: it is not passed on as a summary (noSummary). */
  summaryFailed?: boolean;
  /** The lead's joining summary ended complete before any Stop: a Stop after it (a newcomer's old turn still ending) does not lose it. */
  summarized?: boolean;
}

/**
 * Round Tables: the person and two or more agents (Claude Code, Codex or Gemini chats, in any mix) in one conversation. Each
 * table is led by the chat run it was opened on and seats the other chat runs in the same folder. Trace passes messages
 * between them: the person's go to every seat; when all have answered, each gets the others' answers, for up to
 * `rounds` rounds or until all say AGREE. Then the driver carries out what the person asked, with the whole discussion
 * in view (from 1.29; before, it started on the person's message at once, beside the others and before it had heard
 * them, and nothing told it to act on what was said). Only the driver edits files, and only in that last turn: every
 * other turn is read-only, and Trace declines any edit asked for in one. With no rounds there is no discussion: the
 * driver starts at once. A table can instead have everyone do their part (Table.everyone).
 */
export class RoundTables {
  private tables = new Map<string, Table>();
  /** Recent messages of every chat run, by run id; a table's newcomer is briefed from them. */
  private recent = new Map<string, string[]>();
  constructor(private host: TableHost) {}

  /** Whether a run sits at a discussion table (as its lead or another seat). */
  isSeated(runId: string) { return this.tableOf(runId) !== null; }
  /** Whether a run leads an open discussion table. */
  leads(runId: string) { return this.tables.has(runId); }
  /** The run ids of a table's seats, its lead's included (none when it leads no table). */
  seats(leadRunId: string) { return this.tables.get(leadRunId)?.seats.map((seat) => seat.runId) ?? []; }
  /** The table a run sits at, as its leading run id. */
  private tableOf(runId: string): Table | null {
    const own = this.tables.get(runId); if (own) return own;
    for (const table of this.tables.values()) if (table.seats.some((seat) => seat.runId === runId)) return table;
    return null;
  }
  private leading(runId: string): Table {
    const table = this.tables.get(runId);
    if (!table) throw new HubError('TABLE_NONE', 'This channel has no Round Table open.');
    return table;
  }
  private seat(input: SeatInput): Seat {
    const run = this.host.run(input.runId); if (!run) throw new HubError('TABLE_RUN', 'That chat is not running.');
    return { runId: input.runId, sessionId: run.sessionId, engine: run.engine, cwd: run.cwd, ...(run.agentName ? { agentName: run.agentName } : {}), ...(run.agentId ? { agentId: run.agentId } : {}), ...settings(input), busy: run.busy === true, text: '', answer: null, briefed: false, ...(run.busy ? { stale: true } : {}) };
  }
  private busy(table: Table) { return table.copying === true || table.seats.some((seat) => seat.busy); }
  /** Each seat's name (its own, or its agent's; numbered when two would share one). */
  private names(table: Table) { const names = seatNames(table.seats, 'discussion'); return new Map(table.seats.map((seat, index) => [seat, names[index]])); }
  private nameOf(table: Table, seat: Seat) { return this.names(table).get(seat)!; }
  /** The seat that edits: a seat's session id, or (as before 1.26) an engine, meaning the first seat of that agent. */
  private driverOf(seats: Seat[], driver: string): Seat {
    // Any agent may drive, a Gemini seat too (from 1.39): GeminiStream lets it edit once it is no longer read-only.
    const seat = seats.find((each) => each.sessionId === driver) ?? seats.find((each) => each.engine === driver);
    if (seat) return seat;
    // An engine no seat has (a table of two Claudes asked for Codex): the lead drives, as the table's own channel.
    if (driver === 'claude' || driver === 'codex' || driver === 'gemini' || driver === 'custom') return seats[0];
    throw new HubError('TABLE_DRIVER', 'The seat that edits files must sit at this Round Table. Choose one of its seats.');
  }
  private state(table: Table): RoundTableState {
    const partner = table.seats[1];
    return { seats: table.seats.map((seat) => ({ sessionId: seat.sessionId, runId: seat.runId, engine: seat.engine, ...(seat.agentName ? { agentName: seat.agentName } : {}), ...(seat.agentId ? { agentId: seat.agentId } : {}), ...settings(seat) })), driverSeat: table.driver.sessionId,
      partner: { sessionId: partner.sessionId, runId: partner.runId, engine: partner.engine }, driver: table.driver.engine, ...(table.everyone ? { work: 'everyone' as const } : {}), ...(table.stage ? { stage: table.stage } : {}), rounds: table.rounds, round: table.round, phase: table.phase, agreed: table.agreed, findings: table.findings.map((finding) => ({ ...finding })), ...(table.queued ? { waiting: table.queued.text, ...this.keptImages(table.queued.images), ...(table.kept ? { waitingKept: true } : {}) } : {}), ...this.missedState(table) };
  }
  /** The seats' catch-up notes not yet given, so the window saves them with the table and a restart keeps them. */
  private missedState(table: Table): { missed?: MissedNotes[] } {
    const missed = table.seats.flatMap((seat) => seat.missed?.length ? [{ session: seat.sessionId, notes: [...seat.missed] }] : []);
    return missed.length ? { missed } : {};
  }
  /** A waiting message's images go with the saved table up to KEEP_IMAGES of base64; beyond that they are counted as dropped. */
  private keptImages(images: ChatImage[]) {
    if (!images.length) return {};
    return images.reduce((sum, image) => sum + image.data.length, 0) <= KEEP_IMAGES ? { waitingImages: images } : { waitingImagesDropped: images.length };
  }
  private publish(table: Table) { this.host.emit(table.owner, { sessionId: table.lead.sessionId, runId: table.lead.runId, event: { type: 'table', table: this.state(table) } }); }
  private notice(table: Table, text: string) { this.host.emit(table.owner, { sessionId: table.lead.sessionId, runId: table.lead.runId, event: { type: 'notice', text } }); }
  /** Whether a seat may change files now: the driver, once the discussion of the person's message is over; every seat, each in its own folder, while all do their parts. */
  private edits(table: Table, seat: Seat) { return (seat === table.driver || table.stage === 'parts') && !table.act; }
  /** After this message's discussion everyone does their part, rather than the driver alone. */
  private shares(table: Table) { return table.everyone && !table.alone; }
  private roles(table: Table) {
    for (const seat of table.seats) { try { this.host.setReadOnly(seat.runId, !this.edits(table, seat)); } catch { /* Ended. */ } }
  }

  /** What an agent is told about the table, once, before its first message here. With two seats it reads as before 1.26. */
  private brief(table: Table, seat: Seat) {
    const names = this.names(table); const name = names.get(seat)!; const two = table.seats.length === 2;
    const otherNames = table.seats.filter((other) => other !== seat).map((other) => names.get(other)!); const others = list(otherNames);
    // A seat whose name is not simply its agent's (two Claudes, a name the person gave) is told what the others call it.
    const self = !two || name !== agentName(seat) ? ` The others call you ${name}.` : '';
    const role = table.everyone ? this.shareRole(table, seat, others) : seat === table.driver
      ? `You are the driver: you make the file changes, once the discussion is over. While Trace says to discuss, say how you would do it and change nothing (Trace keeps you read-only until then). When Trace tells you the discussion is over, carry out what the person asked without asking again whether to proceed; ask only about choices that are theirs to make, or before anything that publishes, deletes or cannot be undone.`
      : two ? `You are the reviewer: read files, give your own view of what the person asked and check the driver's plan and work, but do not edit files (Trace keeps you read-only).`
        : `You are a reviewer: read files, give your own view of what the person asked and check the plan and work of the driver, ${names.get(table.driver)}, but do not edit files (Trace keeps you read-only).`;
    // Without this the seats shared the work out, and the parts given to the reviewers were never done (owner's report, 2026-12-23).
    const alone = table.everyone ? '' : seat === table.driver
      ? `Only you work once the discussion is over: ${others} ${two ? 'gets' : 'get'} no turn then until the person writes again, so plan no part of the work for ${two ? 'it' : 'them'}.`
      : `Once the discussion is over ${names.get(table.driver)} works alone, and you get no turn until the person writes again: take on no part of the work and offer none. Say now what you know, what to check and how.`;
    // The fixed forms Trace reads into the review record (shared/findings.ts).
    const record = seat === table.driver
      ? `When Trace lists open findings, answer each on its own line as "FIXED F<n>: what you changed" or "DECLINED F<n>: why".`
      : `Report each problem on its own line as "FINDING high|medium|low path:line — the problem" (Trace numbers them F1, F2, …). When the driver answers one, check it, then write "VERIFIED F<n>" or "REOPENED F<n>: why".`;
    const shown = two ? `${others}'s answer, reply to it` : `the others' answers, reply to them`;
    return `[Trace Round Table] You are in one conversation with ${list(['the person', ...otherNames])}.${self} Trace passes each of you what the ${two ? 'other says' : 'others say'}. ${role}${alone && ` ${alone}`} When Trace shows you ${shown} briefly: agree, disagree or add what is missing. If you fully agree and have nothing to add, reply with exactly AGREE. ${record}${instructionsFor(seat)}`;
  }
  /** A seat's role where everyone does their part: discuss first, then each its own part, then the lead combines them. */
  private shareRole(table: Table, seat: Seat, others: string) {
    const lead = this.nameOf(table, table.driver); const discuss = `While Trace says to discuss, agree on who does what and change nothing (Trace keeps you read-only until then). Give each agent files of its own where you can, so the parts fit together.`;
    return seat === table.driver
      ? `You lead the table. ${discuss} Once the discussion is over, each of you does its own part at the same time: you in the project folder, ${others} in ${table.seats.length === 2 ? 'its own copy' : 'copies of their own'}. When all have finished, Trace gives you their work and you combine it into the project folder. Then act without asking again whether to proceed; ask only about choices that are the person's to make, or before anything that publishes, deletes or cannot be undone.`
      : `${discuss} Once the discussion is over, each of you does its own part at the same time. You work in your own copy of the project, ${seat.cwd}, which Trace makes the same as the project folder, ${table.cwd}, before each message: change files only in your copy, with paths inside it. Files Git ignores (.env, build output) are not copied, and dependencies may still be installing there. When all have finished, ${lead} combines the work into the project folder: Trace gives it your reply and every change you made that Git does not ignore. Do not commit, push or publish.`;
  }
  /** The brief a seat gets with its next message, if it has not had it; a newcomer's carries the latest messages too. */
  private intro(table: Table, seat: Seat) {
    if (seat.briefed) return '';
    seat.briefed = true; const recent = seat.newcomer ? othersText((this.recent.get(table.lead.runId) ?? []).slice(-RECENT).join('\n\n')) : ''; seat.newcomer = false;
    return `${this.brief(table, seat)}\n\n${recent ? `You are joining a conversation already under way. The latest messages:\n\n${recent}\n\n` : ''}`;
  }

  /**
   * Seats the other chats at a table led by `leadRunId`: one run id (a partner, as before 1.26) or the seats with what
   * the person set for each (the lead's own entry may be among them). `driver`: the seat that edits, by session id, or
   * an engine for the first seat of that agent.
   */
  open(owner: number, leadRunId: string, seats: string | readonly SeatInput[], driver: string, rounds: number, saved: { findings?: Finding[]; waiting?: string; waitingImages?: ChatImage[]; missed?: MissedNotes[]; rejoin?: boolean; everyone?: boolean } = {}): RoundTableState {
    const inputs = leadFirst(leadRunId, typeof seats === 'string' ? [{ runId: seats }] : seats);
    if (inputs.some((input) => this.tableOf(input.runId))) throw new HubError('TABLE_TAKEN', 'One of these chats is already at a Round Table.');
    const everyone = saved.everyone === true; const runs = checkTable(this.host, owner, 'discussion', inputs, 0, everyone);
    const made = inputs.map((input) => this.seat(input)); const lead = made[0];
    const table: Table = { owner, lead, seats: made, driver: everyone ? lead : this.driverOf(made, driver), everyone, rounds: roundsOf(rounds, everyone), round: 0, phase: 'idle', agreed: false, act: false, queued: null, recent: [...(this.recent.get(leadRunId) ?? [])], cwd: runs[0].cwd, findings: (saved.findings ?? []).slice(0, MAX_FINDINGS).map((finding) => ({ ...finding })), turnStart: null, reviewing: false, kept: false, halted: false };
    table.queued = keptWaiting(saved); table.kept = Boolean(table.queued);
    if (saved.waiting !== undefined && !table.queued) this.notice(table, KEPT_IMAGES_LOST);
    // Catch-up notes kept through a restart go to their seats again, for their next message.
    for (const { session, notes } of saved.missed ?? []) { const seat = made.find((each) => each.sessionId === session); if (seat && notes.length) seat.missed = notes.slice(-MISSED).map(keepNote); }
    this.tables.set(leadRunId, table); this.roles(table);
    // A seat still at work from before (a table closed while it worked) is stopped; nothing is sent to it until that
    // turn has ended.
    for (const seat of made) if (seat.stale) { try { this.host.interrupt(seat.runId, 'trace'); } catch { /* Ended. */ } }
    // Seated again (every conversation resumed): they know each other already, so no summary and no new brief.
    if (saved.rejoin) for (const seat of made) seat.briefed = true;
    // A conversation already under way: the leading agent sums it up, and the newcomers get that plus the latest messages.
    else if (table.recent.length && !lead.busy) {
      table.phase = 'joining'; lead.busy = true; lead.text = '';
      const joining = made.slice(1);
      this.host.send(lead.runId, `${this.brief(table, lead)}\n\n${list(joining.map((seat) => this.nameOf(table, seat)))} ${joining.length === 1 ? 'is' : 'are'} joining now. Write a short summary of this conversation for ${joining.length === 1 ? 'it' : 'them'}: the goal, what was decided, the current state and open questions. Reply with only the summary.`, []);
      lead.briefed = true;
    }
    this.publish(table);
    return this.state(table);
  }

  /**
   * The person's message: to every seat. If any is still busy, their work is not stopped (Stop does that): the message
   * waits until all finish their turn and goes next, in place of further discussion rounds. Several waiting messages go
   * together.
   */
  send(leadRunId: string, text: string, images: ChatImage[]) {
    const table = this.leading(leadRunId);
    // Checked now, while the person is there to fix it: a message meant for one agent must never go to all.
    const to = this.to(table, text, true);
    // A message kept from before a restart is the person's to send or drop; a new one is not mixed into it.
    if (table.kept) throw new HubError('TABLE_KEPT', 'A message from before Trace restarted is waiting. Send it or drop it first (on the Round Table bar).');
    if (this.busy(table) || table.reviewing) {
      // Waiting messages go as one, and a message carries at most ten images: refused rather than dropped.
      if (table.queued && table.queued.images.length + images.length > MAX_IMAGES) throw new HubError('TABLE_IMAGES', `The waiting messages already have ${table.queued.images.length} images and a message carries at most ${MAX_IMAGES}. Send this one after the agents finish.`);
      checkWaiting(table.queued, text);
      // Waiting messages go as one: only if they are for the same seats (an @name starts the first).
      if (table.queued && !sameSeats(this.to(table, table.queued.text, false), to)) throw new HubError('TABLE_WAITING_OTHER', `A message for ${this.whom(table, this.to(table, table.queued.text, false))} is already waiting. Send this one, for ${this.whom(table, to)}, once the agents have finished.`);
      table.queued = table.queued ? { text: [table.queued.text, text].filter(Boolean).join('\n\n'), images: [...table.queued.images, ...images] } : { text, images };
      // Published at once, so the window saves it: a restart before the agents finish keeps the message.
      this.publish(table); return;
    }
    this.ask(table, text, images);
  }
  private ask(table: Table, text: string, images: ChatImage[]) {
    const to = this.to(table, text, false); if (to) { this.askDirect(table, to, text, images); return; }
    table.round = 0; table.over = false; table.agreed = false; table.halted = false; table.phase = 'answering'; table.stage = undefined; table.alone = false; this.snapshot(table);
    // With rounds to discuss in, nobody changes files yet: the driver does once the discussion is over.
    table.act = table.rounds > 0; this.roles(table);
    this.refreshed(table, table.seats, () => {
      const after = this.shares(table) ? 'each of you does its own part at the same time, so agree on who does what, by files where you can' : `${this.nameOf(table, table.driver)} carries it out alone, so do not share the work out between you`;
      const first = table.act ? `\n\n[Trace Round Table] Discuss this first: say how you would handle it and what to watch for, and change no files yet. You will see what the ${table.seats.length === 2 ? 'other says' : 'others say'}; once the discussion is over, ${after}.` : '';
      // Before this message is remembered: a newcomer's latest messages are those before it.
      const intros = new Map(table.seats.map((seat) => [seat, this.intro(table, seat)]));
      // The person's messages reach the agents from here, not from the window, so they are remembered here.
      for (const seat of table.seats) this.remember(seat.runId, { type: 'user', text, images: images.length });
      // Every seat is busy before any is sent to: a seat whose chat already failed ends its turn inside send(), and the
      // table must not settle (and lift the driver's read-only) while the seats after it are still to start.
      for (const seat of table.seats) { seat.busy = true; seat.text = ''; seat.answer = null; }
      for (const seat of table.seats) this.host.send(seat.runId, `${intros.get(seat)}${this.catchUp(seat)}${text}${first}`, images);
      this.publish(table);
    }, 'the agents were given your message. Send it again when you are ready.');
  }

  /**
   * Runs `go` once these seats' copies are the same as the project folder (at once for a table without copies). Until then
   * the table counts as busy. Stop meanwhile starts nobody. A copy that cannot be brought up to date is said, and the lead
   * then does this message's work alone: a seat never changes files it has an old version of.
   */
  private refreshed(table: Table, seats: Seat[], go: () => void, stopped: string) {
    const copies = this.host.copies; const own = table.everyone ? seats.filter((seat) => seat !== table.lead) : [];
    if (!own.length || !copies) { go(); return; }
    this.copying(table, own, (seat) => copies.refresh(seat.cwd), (results) => {
      for (const [seat, result] of results) {
        if (result.error !== undefined) { table.alone = true; this.notice(table, `${this.nameOf(table, seat)}’s copy of the project could not be brought up to date: ${result.error} ${this.nameOf(table, table.driver)} does the work for this message alone.`); }
        else if (result.part) this.leftover(table, seat, result.part, 'and nobody was given it (Trace closed, or the work was stopped)');
      }
      if (table.halted) { this.notice(table, `Stopped before ${stopped}`); this.rest(table); return; }
      go();
    });
  }
  /** Reads or refreshes the copies of these seats together, with the table busy meanwhile; `then` only while the table is still open. */
  private copying(table: Table, seats: Seat[], work: (seat: Seat) => Promise<Part | null>, then: (results: Map<Seat, { part: Part | null; error?: string }>) => void) {
    table.copying = true; this.publish(table);
    void Promise.all(seats.map(async (seat) => [seat, await work(seat).then((part) => ({ part }), (error: unknown) => ({ part: null, error: error instanceof HubError ? error.message : 'Git could not read or write it.' }))] as const)).then((results) => {
      table.copying = false; if (this.tables.get(table.lead.runId) === table) then(new Map(results));
    });
  }
  /** Work in a seat's copy that was not combined: the lead hears of it with its next message, and the person now. */
  private leftover(table: Table, seat: Seat, part: Part, why: string) {
    const text = `${this.nameOf(table, seat)} had changed ${files(part)} in its copy of the project, ${why}. The changes are kept as commit ${part.commit.slice(0, 12)} in this repository, on no branch: git show ${part.commit.slice(0, 12)}`;
    table.driver.missed = [...(table.driver.missed ?? []), keepNote(`[Trace Round Table] ${text}`)].slice(-MISSED); this.notice(table, `${text}.`);
  }
  /** Nobody works any more: the message waiting goes now, or it is the person's turn. */
  private rest(table: Table) {
    table.act = false; table.stage = undefined; table.direct = null; table.phase = 'idle'; this.roles(table);
    if (table.queued && !table.kept) { const { text, images } = table.queued; table.queued = null; this.ask(table, text, images); return; }
    this.publish(table);
  }

  /** The seats a message's leading @names pick (shared/table-seats.ts), or null for every seat (none named, or all). */
  private to(table: Table, text: string, strict: boolean): Seat[] | null {
    const names = seatNames(table.seats, 'discussion'); const found = mentionedSeats(text, table.seats, names);
    if (!found) return null;
    if ('unknown' in found) {
      if (strict) throw new HubError('TABLE_NAME', `No seat at this Round Table is called @${found.unknown}. Its seats are ${list(names.map((name) => `@${name.replace(/\s+/g, '')}`))}; start without an @name to write to all of them.`);
      return null;
    }
    return found.seats.length === table.seats.length ? null : found.seats.map((index) => table.seats[index]);
  }
  private whom(table: Table, seats: Seat[] | null) { return seats ? list(seats.map((seat) => this.nameOf(table, seat))) : 'everyone'; }
  /**
   * A message for some seats only (owner's choice of 2026-12-05): they answer it, and nobody else is asked anything; no
   * rounds follow. The driver may edit if it is among them, as with no rounds. The others see the message and the answers
   * with their next message (endDirect), so they are not left without what was said.
   */
  private askDirect(table: Table, to: Seat[], text: string, images: ChatImage[]) {
    table.round = table.rounds; table.over = true; table.agreed = false; table.halted = false; table.phase = 'answering'; table.act = false; table.stage = undefined; this.snapshot(table);
    table.direct = { seats: to, text }; this.roles(table); const others = table.seats.filter((seat) => !to.includes(seat));
    this.refreshed(table, to, () => {
      for (const seat of table.seats) { seat.answer = null; seat.text = ''; this.remember(seat.runId, { type: 'user', text, images: images.length }); }
      // All busy before any is sent to (as in ask).
      for (const seat of to) seat.busy = true;
      for (const seat of to) {
        const also = to.filter((other) => other !== seat);
        const intro = this.intro(table, seat);
        this.host.send(seat.runId, `${intro}${this.catchUp(seat)}${text}\n\n[Trace Round Table] The person wrote this to you${also.length ? ` and ${this.whom(table, also)}` : ''} only: answer it. ${this.whom(table, others)} ${others.length === 1 ? 'does' : 'do'} not answer this one, and there is no discussion round after it.`, images);
      }
      this.notice(table, `Sent to ${this.whom(table, to)} only. ${others.length === 1 ? 'The other seat sees' : 'The others see'} it, and the answer, with ${others.length === 1 ? 'its' : 'their'} next message.`);
      this.publish(table);
    }, `${this.whom(table, to)} got your message. Send it again when you are ready.`);
  }
  /** A message for some seats only has its answers: each other seat keeps a note of both for its next message. */
  private endDirect(table: Table) {
    const direct = table.direct; if (!direct) return; table.direct = null;
    const answers = direct.seats.map((seat) => `${this.nameOf(table, seat)} answered:\n\n${cut(seat.answer || '(no answer)')}`).join('\n\n');
    const note = `[Trace Round Table · while you waited] The person wrote to ${this.whom(table, direct.seats)} only:\n\n${cut(direct.text)}\n\n${othersText(answers)}`;
    for (const seat of table.seats) if (!direct.seats.includes(seat)) seat.missed = [...(seat.missed ?? []), keepNote(note)].slice(-MISSED);
  }
  /** The newcomers' summary of a conversation under way, given with their first message (catchUp). */
  private joinNote(table: Table, summary: string) {
    const recent = othersText(table.recent.slice(-RECENT).join('\n\n'));
    for (const seat of table.seats) if (seat !== table.lead && !seat.briefed) seat.missed = [keepNote(`You are joining a conversation already under way. ${this.nameOf(table, table.lead)}'s summary:\n\n${othersText(summary)}${recent ? `\n\nThe latest messages:\n\n${recent}` : ''}`)];
  }
  /**
   * The lead's summary failed or was stopped: what it wrote is no summary and is not passed on. The newcomers get the
   * latest messages from before it with their next message, and are told the summary could not be written.
   */
  private noSummary(table: Table) {
    table.summaryFailed = false; const recent = othersText(table.recent.slice(-RECENT).join('\n\n'));
    for (const seat of table.seats) if (seat !== table.lead && !seat.briefed) seat.missed = [keepNote(`You are joining a conversation already under way. ${this.nameOf(table, table.lead)} could not write a summary of it for you${table.halted ? ' (it was stopped)' : ''}.${recent ? ` The latest messages:\n\n${recent}` : ''}`)];
  }
  /** What a seat missed (endDirect), given once, before its next message. */
  private catchUp(seat: Seat) {
    if (!seat.missed?.length) return ''; const notes = seat.missed.join('\n\n'); seat.missed = [];
    return `${notes}\n\n[That was for your information only; the person's message to you follows.]\n\n`;
  }

  /**
   * A turn for one seat alone, while the table rests (from 1.47): the automatic handoff's request (`text`), or (null)
   * compacting its conversation once that handoff is saved. Nothing goes to the other seats, its reply is no answer and
   * is not read into the record, and no round starts; the person's message meanwhile waits, as while the seats work.
   *
   * The window decides when (src/runtime/auto-handoff.ts): it has every run's usage and the project's memory, as it does
   * for a channel's handoff. The table only lends the turn, since only it knows whether its seats are free, and a message
   * sent to a seat past it would end as that seat's answer.
   */
  aside(leadRunId: string, seatRunId: string, text: string | null) {
    const table = this.leading(leadRunId); const seat = table.seats.find((each) => each.runId === seatRunId);
    if (!seat) throw new HubError('TABLE_SEAT', 'That chat does not sit at this Round Table.');
    if (this.busy(table) || table.reviewing || table.phase !== 'idle' || table.queued) throw new HubError('TABLE_BUSY', 'The Round Table is at work: Trace asks for the handoff once its agents have finished.');
    seat.busy = true; seat.aside = true; seat.text = '';
    if (text === null) {
      if (!this.host.compact?.(seat.runId)) { seat.busy = false; seat.aside = false; throw new HubError('COMPACT_UNAVAILABLE', `${this.nameOf(table, seat)} cannot compact its conversation from Trace.`); }
      this.notice(table, `${this.nameOf(table, seat)}'s handoff is saved in shared memory, so Trace compacts its conversation.`);
    } else { this.notice(table, `${this.nameOf(table, seat)}'s context is nearly full, so Trace asked it alone to save a handoff.`); this.host.send(seat.runId, text, []); }
  }

  /** A message kept from before a restart: sent now (to every seat, once they are free), or dropped. */
  waiting(leadRunId: string, send: boolean) {
    const table = this.leading(leadRunId); if (!table.queued) return this.state(table);
    // Its @names were checked against the seats before the restart: a seat since removed or renamed refuses it (it stays
    // kept, to drop), rather than it going to everyone.
    if (send) { const found = mentionedSeats(table.queued.text, table.seats, seatNames(table.seats, 'discussion')); if (found && 'unknown' in found) throw new HubError('TABLE_NAME', `The waiting message is for @${found.unknown}, and no seat at this Round Table is called that now. Drop it, and write it again to the seats there are.`); }
    table.kept = false;
    if (!send) { table.queued = null; this.publish(table); return this.state(table); }
    if (!this.busy(table) && !table.reviewing) { const { text, images } = table.queued; table.queued = null; this.ask(table, text, images); }
    else this.publish(table);
    return this.state(table);
  }

  /** The seat that edits from now on: a seat's session id, or an engine (the first seat of that agent). */
  setDriver(leadRunId: string, driver: string) {
    const table = this.leading(leadRunId); const seat = this.driverOf(table.seats, driver); if (table.driver === seat) return this.state(table);
    if (table.everyone) throw new HubError('TABLE_EVERYONE', 'Everyone does their part at this Round Table, and the agent whose channel shows it combines the work. Choose “One agent does the work” under Seats to have another agent edit the files.');
    table.driver = seat; this.roles(table);
    // Each agent hears about the change with its next message.
    for (const each of table.seats) each.briefed = false;
    this.publish(table); return this.state(table);
  }
  setRounds(leadRunId: string, rounds: number) { const table = this.leading(leadRunId); table.rounds = roundsOf(rounds, table.everyone); this.publish(table); return this.state(table); }
  /**
   * The table's seats from now on, while it is idle: seats not listed leave (read-only lifted; their window stops them),
   * new ones are checked as at open, names and instructions change. The lead stays. `driverSeat`: the seat that edits
   * (by session id); without it the driver stays, or the lead drives if the driver left. Everyone is briefed again
   * with their next message; a newcomer's brief carries the latest messages. `everyone`: whether all do their part after
   * a discussion from now on (each seat but the lead then runs in its own copy: the window seats new chats for it).
   */
  setSeats(leadRunId: string, seats: readonly SeatInput[], driverSeat?: string, everyone = false) {
    const table = this.leading(leadRunId);
    if (this.busy(table) || table.reviewing || table.phase !== 'idle') throw new HubError('TABLE_BUSY', 'Change the seats once the agents have finished: wait for them, or press Stop.');
    if (!seats.some((seat) => seat.runId === leadRunId)) throw new HubError('TABLE_LEAD', 'The channel that shows the Round Table keeps its seat. Keep it in the list.');
    const inputs = leadFirst(leadRunId, seats);
    const current = new Map(table.seats.map((seat) => [seat.runId, seat]));
    if (inputs.some((input) => !current.has(input.runId) && this.tableOf(input.runId))) throw new HubError('TABLE_TAKEN', 'One of these chats is already at a Round Table.');
    // The lead's run is checked with the rest, so every seat works in the table's folder.
    checkTable(this.host, table.owner, 'discussion', inputs, 0, everyone);
    const made = inputs.map((input) => current.get(input.runId) ?? { ...this.seat(input), newcomer: true });
    const driver = everyone ? made[0] : driverSeat !== undefined ? this.driverOf(made, driverSeat) : made.includes(table.driver) ? table.driver : made[0];
    // Every check is done: from here nothing throws.
    made.forEach((seat, index) => { delete seat.name; delete seat.instructions; Object.assign(seat, settings(inputs[index])); });
    const left = table.seats.filter((seat) => !made.includes(seat));
    for (const seat of left) { try { this.host.setReadOnly(seat.runId, false); } catch { /* Ended. */ } }
    table.seats = made; table.driver = driver; table.everyone = everyone; table.rounds = roundsOf(table.rounds, everyone); this.roles(table);
    for (const seat of made) { seat.briefed = false; if (seat.stale) { try { this.host.interrupt(seat.runId, 'trace'); } catch { /* Ended. */ } } }
    this.publish(table); return this.state(table);
  }

  /**
   * Stops every agent and ends the discussion; the table stays. A message the person already sent is kept: it goes to
   * all as soon as they have stopped (it was shown as sent, so it is not dropped).
   */
  stop(leadRunId: string) {
    const table = this.leading(leadRunId); table.round = table.rounds; table.over = true; table.halted = true; table.act = false;
    for (const seat of table.seats) if (seat.busy) this.host.interrupt(seat.runId, 'you');
    table.phase = this.busy(table) ? table.phase : 'idle'; this.publish(table);
  }

  /** `byPerson`: closed on request (not because a run ended), which the window takes as forgetting the table. */
  close(leadRunId: string, byPerson = true) {
    const table = this.tables.get(leadRunId); if (!table) return;
    this.tables.delete(leadRunId);
    // All may edit again, as ordinary chats.
    for (const seat of table.seats) { try { this.host.setReadOnly(seat.runId, false); } catch { /* Ended. */ } }
    this.host.emit(table.owner, { sessionId: table.lead.sessionId, runId: table.lead.runId, event: { type: 'table', table: null, ...(byPerson ? { closed: true as const } : {}) } });
  }
  /**
   * A chat run ended: its table closes for now (the window seats them again once all run). The other seats, if still at
   * work, are stopped first (as at a hierarchy table): none is left working, with its read-only lifted, for a table that
   * is gone.
   */
  ended(runId: string) {
    this.recent.delete(runId);
    const table = this.tableOf(runId); if (!table) return;
    // Stopped before its read-only is lifted: the interrupt reaches the CLI ahead of the change of mode.
    for (const seat of table.seats) if (seat.busy && seat.runId !== runId) { try { this.host.interrupt(seat.runId, 'trace'); } catch { /* Ended. */ } }
    this.close(table.lead.runId, false);
  }

  /**
   * Every chat event passes here before it reaches the window. Returns a notice to show in place of an approval a
   * reviewer asked for and Trace declined (an edit, or leaving plan mode), so no approval card or alert appears for it;
   * or '' for one Trace allowed (a command, at Full access), which shows nothing.
   */
  observe(envelope: ChatEnvelope): string | null {
    const { runId, event } = envelope;
    const table = this.tableOf(runId); const seat = table?.seats.find((each) => each.runId === runId);
    // A turn aside (a handoff) is not part of the conversation a newcomer is briefed from.
    if (!seat?.aside) this.remember(runId, event);
    if (!table || !seat) return null;
    if (event.type === 'assistant') { const words = event.blocks.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text).join('\n'); if (words) seat.text = seat.text ? `${seat.text}\n${words}` : words; return null; }
    if (event.type === 'permission' && !this.edits(table, seat) && isEdit(event)) {
      this.host.answer(runId, event.requestId, false);
      return seat === table.driver || table.everyone ? `Trace declined ${event.toolName} for ${this.nameOf(table, seat)}: files change once the discussion is over.`
        : `Trace declined ${event.toolName} for ${this.nameOf(table, seat)}: the reviewer does not edit files. Swap the driver to let it.`;
    }
    // In its own copy a seat may edit; the project folder is the lead's, and another seat's copy that seat's.
    if (event.type === 'permission' && table.everyone && seat !== table.driver && isEdit(event)) {
      const outside = editedPaths(event.input).find((file) => { const inside = path.relative(seat.cwd, file); return inside.startsWith('..') || path.isAbsolute(inside); });
      if (outside) { this.host.answer(runId, event.requestId, false); return `Trace declined ${event.toolName} for ${this.nameOf(table, seat)}: ${outside} is outside its own copy of the project.`; }
    }
    if (event.type === 'permission' && !this.edits(table, seat) && allowAtFull(this.host, runId, event)) return '';
    if (event.type !== 'done' || !seat.busy) return null;
    // The end of a turn from before this table opened, or of one aside: the seat is free, and a message waiting for it goes now.
    if (seat.stale || seat.aside) {
      seat.busy = false; seat.stale = false; seat.aside = false; seat.text = '';
      // The newcomer's old turn ended after the lead's summary came in: the summary goes to it now (with a message
      // waiting, as the note before it: settle's joining branches).
      if (!this.busy(table) && table.phase === 'joining') this.settle(table, table.lead);
      else if (!this.busy(table) && !table.reviewing && table.queued && !table.kept) { const { text, images } = table.queued; table.queued = null; this.ask(table, text, images); }
      else { if (!this.busy(table) && table.phase !== 'joining') table.phase = 'idle'; this.publish(table); }
      return null;
    }
    seat.busy = false; seat.answer = seat.text.trim(); seat.text = '';
    // A turn that failed (a usage limit, an API error) or was interrupted from the tile, not one the table's Stop ended,
    // ends the discussion: the others are not sent "(no answer)" for every round left. Worded to fit either cause.
    // The lead's joining summary failed: remembered, since a newcomer's old turn may settle the table later (stale branch).
    if (event.isError && table.phase === 'joining' && seat === table.lead) table.summaryFailed = true;
    else if (table.phase === 'joining' && seat === table.lead && !table.halted) table.summarized = true;
    // While all do their parts, one that fails does not stop the others: the lead is told, and gets what it had done.
    if (event.isError && !table.halted && table.stage === 'parts') {
      seat.failed = true; this.notice(table, `${this.nameOf(table, seat)} ended its turn before its part was done${event.error ? `: ${event.error}` : '.'}`);
    } else if (event.isError && !table.halted) {
      table.round = table.rounds; table.over = true; table.act = false;
      this.notice(table, `${this.nameOf(table, seat)} ended its turn early, so the Round Table discussion ends here${event.error ? `: ${event.error}` : '.'}`);
    }
    this.settle(table, seat, event.isError);
    return null;
  }

  /** `failed`: the seat's turn ended in an error. */
  private settle(table: Table, seat: Seat, failed = false) {
    if (this.busy(table)) { this.publish(table); return; }
    // A message waited while the lead summed up (an @name that seated an agent, from 1.59.1): the newcomers get the
    // summary and the latest messages with it, as they would have before their first message.
    // A Stop pressed after the summary was complete stops no summary: only one it cut short is not passed on.
    const unsummed = table.phase === 'joining' && ((table.halted && !table.summarized) || failed || table.summaryFailed === true);
    if (table.phase === 'joining' && table.queued && !table.kept) {
      if (unsummed) this.noSummary(table); else this.joinNote(table, seat.answer || '(no summary)');
      const { text, images } = table.queued; table.queued = null; this.ask(table, text, images); return;
    }
    if (table.phase === 'joining') {
      // Stop, or a failed summary, does not start the newcomers: their next message brings the latest messages instead.
      if (unsummed) { this.noSummary(table); table.phase = 'idle'; this.publish(table); return; }
      const summary = seat.answer || '(no summary)';
      // Stopped after the summary was complete: it goes with their next message, and nobody is started.
      if (table.halted) { this.joinNote(table, summary); table.lead.answer = null; table.phase = 'idle'; this.publish(table); return; }
      const recent = othersText(table.recent.slice(-RECENT).join('\n\n'));
      table.phase = 'answering'; table.round = table.rounds; table.over = true;
      // The summary is no answer: the review record must not read it (a FINDING line in it would become a finding).
      table.lead.answer = null;
      // All busy before any is sent to (as in ask).
      const joining = table.seats.filter((each) => each !== table.lead && !each.briefed);
      for (const each of joining) { each.briefed = true; each.newcomer = false; each.busy = true; }
      for (const each of joining) {
        this.host.send(each.runId, `${this.brief(table, each)}\n\nYou are joining a conversation already under way. ${this.nameOf(table, table.lead)}'s summary:\n\n${othersText(summary)}\n\nThe latest messages:\n\n${recent}\n\nSay briefly that you are caught up and anything you would add. Wait for the person's next message before changing anything.`, []);
      }
      this.publish(table); return;
    }
    // The record is read, and the files' state taken, before anyone starts another turn that could change them.
    if (this.host.stateOf) {
      table.reviewing = true;
      void this.review(table).catch(() => { /* Recorded without the files' state. */ }).finally(() => { table.reviewing = false; if (this.tables.get(table.lead.runId) === table) this.next(table); });
      return;
    }
    void this.review(table); this.next(table);
  }
  /** A message the person sent meanwhile goes next, in place of further rounds; otherwise the discussion goes on. */
  private next(table: Table) {
    // Before a message that waits: bringing the copies up to date for it would take away work not combined yet.
    if (table.stage === 'parts') { this.gather(table); return; }
    this.endDirect(table);
    if (table.queued && !table.kept) { const { text, images } = table.queued; table.queued = null; this.ask(table, text, images); return; }
    this.discuss(table);
  }

  /** What the other seats last said, as one seat is shown it. */
  private relayed(table: Table, to: Seat, given: Map<Seat, string | null>) {
    const names = this.names(table);
    return othersText(table.seats.filter((other) => other !== to).map((other) => {
      let answer = cut(given.get(other) || '(no answer)'); if (AGREES.test(answer)) answer = 'AGREE (nothing to add)';
      return `${names.get(other)} answered:\n\n${answer}`;
    }).join('\n\n'));
  }
  /** After all answered: pass each the others' answers for the next round; or, the discussion over, have the driver do the work; or stop. */
  private discuss(table: Table) {
    const answers = table.seats.map((seat) => seat.answer ?? '');
    // The driver's own last turn is not part of the discussion: whether they agreed stays as the discussion left it.
    if (table.phase !== 'acting') table.agreed = table.round > 0 && answers.every((answer) => AGREES.test(answer));
    if (table.phase === 'acting' || table.agreed || table.over || table.round >= table.rounds || answers.every((answer) => !answer)) {
      // Stop, a failed turn or no answer at all ends it without the work; so does a table that lost its rounds meanwhile.
      if (table.act && !table.halted && answers.some(Boolean)) { if (this.shares(table)) this.shareOut(table); else this.carryOut(table); return; }
      table.act = false; table.stage = undefined; this.roles(table); table.phase = 'idle'; this.publish(table); return;
    }
    table.round++; table.phase = 'discussing'; this.snapshot(table);
    // Every answer is read before any seat starts its next turn (which clears its answer).
    const given = new Map(table.seats.map((seat) => [seat, seat.answer]));
    // All busy before any is sent to (as in ask).
    for (const each of table.seats) { each.busy = true; each.answer = null; each.text = ''; }
    for (const each of table.seats) {
      const relayed = this.relayed(table, each, given);
      const intro = this.intro(table, each);
      const waiting = atNoted(findingsFor(table.findings, each === table.driver ? 'driver' : 'reviewer'));
      this.host.send(each.runId, `${intro}${this.catchUp(each)}[Trace Round Table · round ${table.round} of ${table.rounds}] ${relayed}\n\n${waiting ? `${waiting}\n\n` : ''}Reply briefly: agree, disagree or add what is missing. If you fully agree and have nothing to add, reply with exactly AGREE.`, []);
    }
    this.publish(table);
  }

  /**
   * The discussion is over (all agree, or the rounds are used up): the driver, now free to edit, is shown what the others
   * said last (it has not seen that yet) and carries out what the person asked. The others wait; their answers are
   * cleared, so the record does not read them a second time when the driver is done.
   */
  private carryOut(table: Table) {
    const driver = table.driver; const given = new Map(table.seats.map((seat) => [seat, seat.answer]));
    const how = this.how(table);
    const relayed = table.agreed ? '' : `${this.relayed(table, driver, given)}\n\n`; const intro = this.intro(table, driver);
    table.act = false; table.phase = 'acting'; this.roles(table); this.snapshot(table);
    for (const seat of table.seats) { seat.answer = null; seat.text = ''; }
    driver.busy = true;
    const waiting = atNoted(findingsFor(table.findings, 'driver'));
    this.host.send(driver.runId, `${intro}${this.catchUp(driver)}[Trace Round Table · the discussion is over: ${how}] ${relayed}${waiting ? `${waiting}\n\n` : ''}Now carry out what the person asked. You may change files again. You do this alone: ${this.whom(table, table.seats.filter((seat) => seat !== driver))} ${table.seats.length === 2 ? 'has' : 'have'} no turn now, so do any part the discussion gave to ${table.seats.length === 2 ? 'it' : 'them'} yourself, or say plainly that it was not done. Go by the whole conversation: use what the others said where they are right, and say in a line where you chose otherwise and why. If nothing is left to do (the person only asked a question, say), give the answer you reached in a few lines instead. End with a short summary of what you changed.`, []);
    this.publish(table);
  }

  /** How the discussion ended, for the seats. */
  private how(table: Table) { return table.agreed ? (table.seats.length === 2 ? 'you both agree' : 'you all agree') : `after ${table.round} of ${table.rounds} ${table.rounds === 1 ? 'round' : 'rounds'}`; }
  /**
   * The discussion is over and everyone does their part: each seat gets a turn of its own at the same time, the lead in the
   * project folder and the others in their copies, which are made the same as it first (before the lead changes anything).
   */
  private shareOut(table: Table) {
    const how = this.how(table); const given = new Map(table.seats.map((seat) => [seat, seat.answer]));
    this.refreshed(table, table.seats, () => {
      // A copy could not be brought up to date: the lead does it alone after all (its answers are still there).
      if (table.alone) { this.carryOut(table); return; }
      table.act = false; table.phase = 'acting'; table.stage = 'parts'; this.roles(table); this.snapshot(table);
      for (const seat of table.seats) { seat.answer = null; seat.text = ''; seat.failed = false; seat.busy = true; }
      for (const seat of table.seats) {
        const relayed = table.agreed ? '' : `${this.relayed(table, seat, given)}\n\n`; const waiting = atNoted(findingsFor(table.findings, seat === table.driver ? 'driver' : 'reviewer')); const lead = seat === table.driver;
        this.host.send(seat.runId, `${this.intro(table, seat)}${this.catchUp(seat)}[Trace Round Table · the discussion is over: ${how}] ${relayed}${waiting ? `${waiting}\n\n` : ''}Now do the part of the work that is yours by the discussion, and only that. You may change files again${lead ? ', in the project folder' : `, only in your own copy of the project: ${seat.cwd}`}. ${this.whom(table, table.seats.filter((other) => other !== seat))} ${table.seats.length === 2 ? 'does its part' : 'do theirs'} at the same time, and you do not see each other's changes yet. ${lead
          ? `When everyone has finished, Trace gives you their work to combine, so leave their parts to them; if you were asked for a closing line about the whole task, keep it for then. If there is nothing to do (the person only asked a question, say), give the answer you reached in a few lines instead.`
          : `Put what matters in files Git does not ignore or in your reply: only those reach ${this.nameOf(table, table.driver)}, who combines the work. Do not commit. If no part is yours, change nothing and reply with exactly NO PART.`} End with a short summary: what you did, what you found, the files you changed and anything left undone.`, []);
      }
      this.publish(table);
    }, 'the work was started.');
  }
  /**
   * Everyone has finished their part: what each seat changed is saved as a commit, and the lead is given it with their
   * replies, to combine into the project folder. Nothing to combine (no other seat had a part): it is the person's turn.
   * After Stop, or when the lead's own turn failed, nothing is started; the lead hears of the work with its next message.
   */
  private gather(table: Table) {
    const others = table.seats.filter((seat) => seat !== table.driver); const driver = table.driver; const given = new Map(table.seats.map((seat) => [seat, seat.answer]));
    this.copying(table, others, (seat) => this.host.copies!.collect(seat.cwd), (results) => {
      const nothing = others.every((seat) => { const result = results.get(seat)!; return !result.part && result.error === undefined && !seat.failed && NO_PART.test(given.get(seat) ?? ''); });
      if (table.halted || driver.failed || nothing) {
        for (const seat of others) { const { part, error } = results.get(seat)!; if (part) this.leftover(table, seat, part, 'and it was not combined'); else if (error) this.notice(table, `${this.nameOf(table, seat)}’s changes could not be read: ${error} They are still in its copy, ${seat.cwd}.`); }
        this.rest(table); return;
      }
      const parts = others.map((seat) => {
        const { part, error } = results.get(seat)!; const said = given.get(seat) ?? '';
        const changed = part ? `Its changes are commit ${part.commit.slice(0, 12)}, ${files(part)}: ${part.files.slice(0, FILES_NAMED).join(', ')}${part.files.length > FILES_NAMED ? ', …' : ''}` : error ? `Its changes could not be read (${error}). Look in its copy, ${seat.cwd}` : 'It changed no files';
        return `${this.nameOf(table, seat)}${seat.failed ? ', whose turn ended early,' : ''} answered:\n\n${NO_PART.test(said) ? '(it had no part)' : cut(said || '(no answer)')}\n\n[${changed}.]`;
      }).join('\n\n');
      const counts = new Map<string, number>(); for (const { part } of results.values()) for (const file of part?.files ?? []) counts.set(file, (counts.get(file) ?? 0) + 1);
      const shared = [...counts].filter(([, count]) => count > 1).map(([file]) => file); const any = [...results.values()].some(({ part }) => part);
      table.stage = 'combining'; this.roles(table); this.snapshot(table);
      for (const seat of table.seats) { seat.answer = null; seat.text = ''; }
      driver.busy = true;
      this.host.send(driver.runId, `[Trace Round Table · everyone has finished their part] ${othersText(parts)}\n\nNow combine the work: bring what the others did into the project folder with your own, and make one result of it. ${any ? `Each commit is in this repository but on no branch, and holds only that agent's changes: git show <commit> shows them, git show <commit>:<path> one file. Bring the changes over yourself; leave the branches as they are. ` : ''}${shared.length ? `More than one agent changed ${shared.slice(0, FILES_NAMED).join(', ')}: keep what each meant. ` : ''}Check that it works together, do what was left undone or say plainly that it was not done, and say in a line where you left something out and why. The others have no turn now. End with a short summary for the person of what everyone did.`, []);
      this.publish(table);
    });
  }

  /** The files as the coming turns start, to compare with how they are when the answers are in. */
  private snapshot(table: Table) { table.turnStart = this.host.stateOf ? this.host.stateOf(table.cwd).catch(() => null) : null; }
  /**
   * Reads the answers into the review record: every reviewer's new findings and checks, and the driver's answers. Each
   * change notes the files as they are now, so a finding shows which version was reviewed and which was answered.
   */
  private async review(table: Table) {
    const driver = table.driver; const reviewers = table.seats.filter((seat) => seat !== driver);
    const changed: Finding[] = []; const at = new Date().toISOString();
    let full = 0;
    for (const reviewer of reviewers) for (const found of parseFindings(reviewer.answer ?? '')) {
      const id = makeRoomForFinding(table.findings); if (!id) { full++; continue; }
      const finding: Finding = { id, ...found, status: 'open', response: '', check: '', reviewedAt: null, changedAt: null, round: table.round, at };
      table.findings.push(finding); changed.push(finding);
    }
    for (const [seat, role] of [...reviewers.map((reviewer) => [reviewer, 'reviewer'] as const), [driver, 'driver'] as const]) for (const { id, verb, note } of parseAnswers(seat.answer ?? '', role)) {
      const finding = table.findings.find((item) => item.id === id); if (finding && apply(finding, verb, note) && !changed.includes(finding)) changed.push(finding);
    }
    // A full record (MAX_FINDINGS, none verified to make room) says so, rather than dropping findings without a word.
    if (full) this.notice(table, `The review record is full (${MAX_FINDINGS} findings, none verified), so ${full} new ${full === 1 ? 'finding was' : 'findings were'} not recorded. Close the table to save the record to shared memory, then open it again.`);
    // So is a line that looks like a review line but could not be read.
    const unread = unreadNotice([...reviewers.flatMap((reviewer) => unreadLines(reviewer.answer ?? '', 'reviewer')), ...unreadLines(driver.answer ?? '', 'driver')]); if (unread) this.notice(table, unread);
    if (!changed.length || !this.host.stateOf) { if (changed.length) this.publish(table); return; }
    const [before, after] = await Promise.all([table.turnStart ?? Promise.resolve(null), this.host.stateOf(table.cwd).catch(() => null)]);
    const short = after ? after.slice(0, 12) : null; const moved = before !== null && after !== null && before !== after;
    for (const finding of changed) {
      if (finding.status === 'open' && !finding.reviewedAt) { finding.reviewedAt = short; if (moved) finding.filesChanged = true; }
      else finding.changedAt = short;
    }
    if (this.tables.get(table.lead.runId) === table) this.publish(table);
  }

  private remember(runId: string, event: ChatEvent) {
    const line = event.type === 'user' ? `The person: ${event.text}` : event.type === 'assistant' ? event.blocks.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text).join('\n') : '';
    if (!line.trim()) return;
    const run = this.host.run(runId); const who = event.type === 'user' ? '' : `${run ? agentName(run) : 'Agent'}: `;
    const lines = this.recent.get(runId) ?? []; lines.push(`${who}${line.slice(0, 2000)}`); if (lines.length > RECENT * 2) lines.splice(0, lines.length - RECENT * 2);
    this.recent.set(runId, lines);
  }
}

/** Discussion rounds, 0 to 5; at least 1 where everyone does their part, since they agree there on who does what. */
const roundsOf = (rounds: number, everyone: boolean) => Math.max(everyone ? 1 : 0, Math.min(5, rounds));
const files = (part: Part) => `${part.files.length} ${part.files.length === 1 ? 'file' : 'files'}`;
/** The name and instructions the person set for a seat, only those given. */
export function settings(seat: SeatSettings): SeatSettings {
  const name = seat.name?.trim(); const instructions = seat.instructions?.trim();
  return { ...(name ? { name } : {}), ...(instructions ? { instructions } : {}) };
}
/** The person's own instructions for a seat, marked as theirs, for the end of its brief; '' when there are none. */
export function instructionsFor(seat: SeatSettings) { return seat.instructions ? `\n\n[The person's own instructions for you at this table]\n${seat.instructions}` : ''; }
