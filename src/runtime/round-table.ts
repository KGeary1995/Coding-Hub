import { MAX_CHANNELS } from '../../shared/schemas';
import type { ChatImage, RoundTableState } from '../../shared/chat';
import type { AgentConfig, SeatEngine, Session } from '../../shared/types';
import { BUILT_IN_PRESETS, checkSeats, leadingMentions, MAX_SEATS, mentionedEngine, mentionedSeats, numberedMentions, savedSeats, seatNames, type SavedSeat, type SeatReference, type SeatSettings, type TablePreset, type TablePresetSeat } from '../../shared/table-seats';
import { createSession, fitTiles, hiddenSeats, seatsOf, useWorkspaceStore } from '../state/workspace-store';
import { tableOpenFailed } from '../state/hierarchy-state';
import { agentModels, lookOf, mentionedAgent, useAgentModels, useAgentStore } from '../state/agent-store';
import { addIn } from '../state/sidebar';
/** Kept in agent-store so the terminal's @name note (state/terminal-mentions.ts) reads it without loading this module. */
export { mentionedAgent } from '../state/agent-store';
import { matchModel, modelMatchProblem, modelSeatName } from '../../shared/hermes';
export { hierarchyDetached, tableDetached } from '../state/hierarchy-state';
import { checkPreset, leadIndex } from '../state/table-presets';
import { useChatStore } from '../state/chat-store';
import { presentSeats } from '../state/table-address';
export { leadAnswers } from '../state/table-address';
import { hubCall } from '../state/hub-store';
import { itemTitle } from '../../shared/memory-items';
import type { Finding } from '../../shared/findings';
import { settled, startSession, stopSession } from './use-native-host';
import type { TableCopy } from '../../shared/project-tools';
import { isAgentConfig, isChatRun, seatEngineOf } from '../../shared/types';
import { channelDirectory } from '../state/channel-names';

const NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', custom: 'Agent' } as const;
/** A preset seat's agent by name: a custom agent's own (phase 2). */
const agentLabel = (seat: TablePresetSeat) => seat.engine === 'custom' && seat.agent ? lookOf(useAgentStore.getState().agents, seat.agent).name : NAME[seat.engine];
/** The custom agent a preset seat names, as a new channel takes it. */
const agentOf = (seat: TablePresetSeat) => seat.engine === 'custom' && seat.agent ? { id: seat.agent, name: agentLabel(seat) } : undefined;
/** The person sees one channel for a Round Table, but each seat is a CLI process of its own, so each counts toward the limit. */
export const TABLE_FULL = `Close a channel first: a Round Table runs several agents in one channel, and Trace runs at most ${MAX_CHANNELS} agents and terminals at once.`;
const tableFull = (seats: number) => seats <= 2 ? TABLE_FULL : `A Round Table of ${seats} agents runs ${seats} CLIs, and Trace runs at most ${MAX_CHANNELS} agents and terminals at once. Close a channel first, or take a seat away.`;
/** One of the two tables Trace comes with (shared/table-seats.ts). */
const builtIn = (id: string) => BUILT_IN_PRESETS.find((preset) => preset.id === id)!;

/** The Round Table a chat channel leads, if any. */
export const tableOf = (sessionId: string): RoundTableState | null => useChatStore.getState().threads[sessionId]?.table ?? null;

/** Leads whose seats are being added and started here, so restoreTables does not seat it a second time meanwhile. */
const opening = new Set<string>();
/** Leads whose seats changeSeats is changing: the host's table events do not replace the seats it saves (rememberTable). */
const changing = new Set<string>();
const live = (session: Session | null | undefined) => session?.status === 'running' || session?.status === 'starting';

/** What the person set for a seat, as saved with the table: nothing is written for an empty field (the schema refuses an empty string). */
const seatRecord = (session: string, seat: SeatSettings, hierarchy: boolean): SavedSeat => ({ session, ...(seat.name?.trim() ? { name: seat.name.trim() } : {}), ...(seat.instructions?.trim() ? { instructions: seat.instructions.trim() } : {}), ...(hierarchy && seat.duties?.length ? { duties: [...seat.duties] } : {}) });
/** A seat as a request names it: its saved settings and its run. */
const seatReference = (seat: SavedSeat, session: Session): SeatReference => ({ sessionId: seat.session, runId: session.runId!, ...(seat.name ? { name: seat.name } : {}), ...(seat.instructions ? { instructions: seat.instructions } : {}), ...(seat.duties ? { duties: seat.duties } : {}) });
/** Model discovery and the seat launch must use the same provider's sign-in. */
export function seatProfile(lead: Session | null, engine: SeatEngine): string | undefined {
  return lead && lead.config.engine === engine && engine !== 'custom' ? lead.config.accountProfileId : undefined;
}
/** Presets have one effort field. Live channels use each CLI's native setting. */
export function seatEffort(config: Session['config']) {
  return config.engine === 'claude' ? config.effort : config.engine === 'codex' ? config.reasoningEffort ?? undefined : undefined;
}
function withEffort(config: AgentConfig, effort?: string): AgentConfig {
  if (config.engine === 'codex') return { ...config, reasoningEffort: effort || null };
  if (config.engine !== 'claude') return config;
  const { effort: _old, ...rest } = config;
  return effort ? { ...rest, effort } : rest;
}

/** A hidden seat's chat: this agent and model, in the lead's folder, with the lead's permissions and memory project (one table, one setting). */
function seatSession(lead: Session, seat: TablePresetSeat, cwd: string): Session {
  const added = createSession(seat.engine, { mode: 'independent', cwd }, agentOf(seat)); const from = lead.config;
  // A custom agent's seat (phase 2): its ACP chat, with the lead's permissions; Trace's memory tools go to it in its protocol.
  if (added.config.engine === 'custom') { added.config = { ...added.config, chat: true, model: seat.model ?? '', ...('permissions' in from && from.permissions ? { permissions: from.permissions } : {}) }; return added; }
  const profileId = seatProfile(lead, seat.engine);
  const account = profileId ? { accountProfileId: profileId } : {};
  // A Gemini seat: its agent protocol server (plan mode while read-only), with its own model; its memory tools come from Trace's agy plugin, and what a reviewer may do is the table's to decline.
  // It takes the lead's permissions like every seat: at Full access the table answers its commands for it. Up to 1.29.0
  // it was seated without them, so it asked before every command whatever the table was set to.
  if (added.config.engine === 'gemini') { added.config = { engine: 'gemini', chat: true, ...account, model: seat.model ?? '', ...('permissions' in from && from.permissions ? { permissions: from.permissions } : {}) }; return added; }
  if (!('model' in added.config)) return added;
  const shared = { chat: true, ...(seat.model ? { model: seat.model } : {}), ...('permissions' in from && from.permissions ? { permissions: from.permissions } : {}), ...('memoryKey' in from && from.memoryKey ? { memoryKey: from.memoryKey } : {}) };
  added.config = withEffort({ ...added.config, ...shared, ...account }, seat.effort);
  return added;
}
/**
 * A copy of the table's folder for each of these seats, where everyone does their part (made by the host,
 * table-copies.ts), with the shared rules applied. Their dependencies install meanwhile: the discussion comes first.
 */
async function seatCopies(seats: number, folder: string): Promise<string[]> {
  // Loaded here, not at the top: it pulls in the task store and the terminals, which this module does not otherwise need.
  const { installWorktree, setUpWorktree } = await import('./task-worktree');
  // One after another, as the host makes them: after a refusal no other is still being made while its reason shows.
  const copies: string[] = [];
  while (copies.length < seats) {
    const made = await window.codingHub!.projectTools({ action: 'table-copy', directory: folder }); if (!made.ok) throw new Error(made.error.message);
    const copy = made.value as TableCopy; await setUpWorktree(copy.folder); void installWorktree(copy.id); copies.push(copy.folder);
  }
  void import('../state/projects').then(({ refreshWorktrees }) => refreshWorktrees()).catch(() => {}); return copies;
}
const reasonOf = (error: unknown) => error instanceof Error ? error.message : 'The agents’ copies of the project could not be made.';
/** Whether a seat's session is up: running, with a run to name in a request. */
const up = (session: Session | undefined): session is Session & { runId: string } => session?.status === 'running' && Boolean(session.runId);
const engineOf = (session: Session | undefined): SeatEngine => session ? seatEngineOf(session.config) : 'claude';

/** How many seats a table led by this channel (or, with no channel, a new table) can have now, from the CLIs Trace runs at most and the channels that exist. */
export function seatRoom(leadId?: string): number {
  const sessions = useWorkspaceStore.getState().sessions; const free = Math.max(0, MAX_CHANNELS - sessions.length);
  return Math.min(MAX_SEATS, (leadId ? 1 + hiddenSeats(sessions, leadId).length : 0) + free);
}

/**
 * Seats a table at a running chat channel: one hidden chat per other seat of the preset (its agent and model, in the folder
 * the lead runs in, no tile of its own: the lead saves them as its `roundTable` at once, which hides them), all started,
 * then joined to the lead's table. The channel it was opened from leads, with its own agent and model (the preset's lead
 * seat gives only its name, instructions and duties). If any seat cannot be seated, every one is stopped and removed.
 */
export async function openTable(leadId: string, preset: TablePreset): Promise<string | null> {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId);
  if (!lead || !isChatRun(lead.config) || lead.status !== 'running' || !lead.runId || !lead.runningCwd) return 'Start this chat first.';
  if (tableOf(leadId) || opening.has(leadId)) return null;
  const refused = checkPreset(preset); if (refused) return refused;
  // A table saved earlier whose seats did not come back: replaced by a new one.
  if (lead.roundTable) { const why = await retire(leadId); if (why) return why; }
  const hierarchy = preset.kind === 'hierarchy'; const at = Math.max(0, leadIndex(preset)); const others = preset.seats.filter((_, index) => index !== at);
  if (useWorkspaceStore.getState().sessions.length + others.length > MAX_CHANNELS) return tableFull(preset.seats.length);
  // The same folder the leading chat runs in, whatever the workspace root is now; or a copy of it each (work).
  const work = hierarchy ? undefined : preset.work; const folder = lead.runningCwd; let folders = others.map(() => folder);
  if (work) { opening.add(leadId); try { folders = await seatCopies(others.length, folder); } catch (error) { return reasonOf(error); } finally { opening.delete(leadId); } }
  if (work && useWorkspaceStore.getState().sessions.length + others.length > MAX_CHANNELS) return tableFull(preset.seats.length);
  const added = others.map((seat, index) => seatSession(lead, seat, folders[index]));
  // Each seat of the preset by its session, in the preset's order; the saved seats and the request list the lead first.
  let next = 0; const ids = preset.seats.map((_, index) => index === at ? leadId : added[next++].id);
  const records = [seatRecord(leadId, preset.seats[at], hierarchy), ...others.map((seat, index) => seatRecord(added[index].id, seat, hierarchy))];
  const planner = hierarchy ? records.find((seat) => seat.duties?.includes('plan'))?.session : undefined;
  // At a discussion table the seat that edits: the preset's, the first when it names none.
  const driverId = hierarchy ? undefined : work ? leadId : ids[preset.driver ?? 0];
  const driver = driverId === leadId || !driverId ? engineOf(lead) : engineOf(added.find((session) => session.id === driverId));
  useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, ...added].map((session) => session.id === leadId ? { ...session, roundTable: { partner: added[0].id, driver, rounds: preset.rounds, ...(hierarchy ? { kind: 'hierarchy' as const, ...(planner ? { planner } : {}) } : {}), seats: records, ...(driverId ? { driverSeat: driverId } : {}), ...(work ? { work, folder } : {}) } } : session) }));
  opening.add(leadId);
  try {
    await Promise.all(added.map((seat) => startSession(seat.id)));
    const now = useWorkspaceStore.getState().sessions; const seat = (id: string) => now.find((session) => session.id === id);
    for (const [index, item] of added.entries()) { const started = seat(item.id); if (!up(started)) { const why = started?.error ?? `${others[index].name?.trim() || agentLabel(others[index])} could not be started.`; await retire(leadId); return why; } }
    const l = seat(leadId); if (!up(l)) { await retire(leadId); return 'This chat stopped before the Round Table opened.'; }
    const references = records.map((record) => seatReference(record, seat(record.session)!));
    const partner = references[1]; const plan = references.find((reference) => reference.sessionId === planner);
    const result = await window.codingHub?.chat({ action: 'table-open', sessionId: leadId, runId: l.runId, partner: { sessionId: partner.sessionId, runId: partner.runId }, driver, rounds: preset.rounds, ...(hierarchy ? { kind: 'hierarchy' as const, ...(plan ? { planner: { sessionId: plan.sessionId, runId: plan.runId } } : {}) } : {}), seats: references, ...(driverId ? { driverSeat: driverId } : {}), ...(work ? { work } : {}) }).catch(() => null);
    if (result?.ok) return null;
    await retire(leadId); return result?.error.message ?? 'The Round Table could not be opened.';
  } finally { opening.delete(leadId); }
}
/** The discussion table with Claude Code and Codex at a running chat channel: the other agent seats at it (Claude Code at a Gemini chat), this channel's own agent driving first. */
export const openRoundTable = (leadId: string): Promise<string | null> => {
  const engine = engineOf(useWorkspaceStore.getState().sessions.find((session) => session.id === leadId));
  return openTable(leadId, { ...builtIn('discussion'), seats: [{ engine, model: '' }, { engine: engine === 'claude' ? 'codex' : 'claude', model: '' }] });
};

/**
 * What a message's leading @names call: the seats to add, the first reason one cannot be (a model the agent does not
 * offer, or one that could be several), and the agents whose model lists are needed and not yet known (`needs`).
 * `called`: how many @names call an agent not at the chat, seated or not.
 */
function plannedSeats(leadId: string, text: string, models: Record<string, string[]>): { seats: TablePresetSeat[]; problem: string | null; needs: string[]; called: number } {
  const none = { seats: [], problem: null, needs: [], called: 0 };
  const tokens = leadingMentions(text); if (!tokens.length) return none;
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId); if (!lead || !isAgentConfig(lead.config)) return none;
  const agents = useAgentStore.getState().agents;
  const seated = presentSeats(lead); const names = seatNames(seated, 'discussion'); const wanted: TablePresetSeat[] = []; const needs = new Set<string>(); let problem: string | null = null; let called = 0;
  for (const token of tokens) {
    const found = mentionedSeats(`@${token}`, seated, names); if (found && 'seats' in found) continue;
    const engine = mentionedEngine(token); const custom = engine ? null : mentionedAgent(token, agents); if (!engine && !custom) continue;
    called++; let seat: TablePresetSeat;
    if (engine) seat = { engine, model: '' };
    else if (!custom!.model) seat = { engine: 'custom', agent: custom!.entry.id, model: '' };
    else {
      // @Hermes-Opus-5.5: the model its name means among those the agent offers, the seat named after it ("Hermes · Opus 5.5"), which later @Hermes-Opus-5.5 messages reach.
      const offered = models[custom!.entry.id]; if (!offered) { needs.add(custom!.entry.id); continue; }
      const match = matchModel(custom!.model, offered);
      if (!('model' in match)) { problem ??= modelMatchProblem(custom!.agent, custom!.model, match); continue; }
      seat = { engine: 'custom', agent: custom!.entry.id, model: match.model, name: modelSeatName(custom!.agent, custom!.model) };
    }
    if (!wanted.some((each) => each.engine === seat.engine && each.agent === seat.agent && each.model === seat.model)) wanted.push(seat);
  }
  return { seats: wanted, problem, needs: [...needs], called };
}
/**
 * The agents a message's leading @names call that are not at this chat yet (from 1.59.1): Claude Code, Codex or Gemini by
 * name, or an added agent that is turned on and can chat, by its name or id, and from 1.61 on a model ("@Hermes-Opus-5.5",
 * once its models are known: agentsToSeatChecked asks for them). A name that is already at the chat (its own agent, or a
 * seat of its table) adds nothing; one that is neither stays for the table to refuse.
 */
export function agentsToSeat(leadId: string, text: string): TablePresetSeat[] { return plannedSeats(leadId, text, useAgentModels.getState()).seats; }
/** agentsToSeat once the models of every agent an @name gives a model are known (asked for here), or why it cannot seat them. */
export async function agentsToSeatChecked(leadId: string, text: string): Promise<{ seats: TablePresetSeat[]; problem: string | null }> {
  let planned = plannedSeats(leadId, text, useAgentModels.getState());
  if (planned.needs.length) {
    try { await Promise.all(planned.needs.map(agentModels)); }
    catch (error) { return { seats: [], problem: `Trace could not ask ${lookOf(useAgentStore.getState().agents, planned.needs[0]).name} for its models: ${(error as Error).message}` }; }
    planned = plannedSeats(leadId, text, useAgentModels.getState());
    // Still not known: the agent gave no list (it did not answer in time, or failed), which is not "offers no model called …".
    const unread = planned.needs[0]; if (unread) return { seats: [], problem: `Trace couldn't read ${lookOf(useAgentStore.getState().agents, unread).name}'s models (it did not answer in time). Send again to ask once more.` };
  }
  return { seats: planned.seats, problem: planned.problem };
}
const REOPEN_FIRST = 'Reopen the Round Table first: it is not open while one of its agents is stopped, so a message to another agent cannot reach it. Without an @name, a message goes to this agent alone.';
/**
 * Why a message cannot be sent from a chat whose saved discussion table is not open, or null: one whose @names call
 * another seat, or an agent to seat, would otherwise go to the lead alone, or start a seat no table takes.
 */
export function tableClosedFor(leadId: string, text: string): string | null {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId);
  const tokens = numberedMentions(text); if (!lead?.roundTable || lead.roundTable.kind === 'hierarchy' || tableOf(leadId) || !tokens.length) return null;
  const seats = presentSeats(lead); const names = seatNames(seats, 'discussion');
  const others = tokens.some((token) => { const found = mentionedSeats(`@${token}`, seats, names); return found !== null && 'seats' in found && found.seats.some((index) => index > 0); });
  return others || plannedSeats(leadId, text, useAgentModels.getState()).called ? REOPEN_FIRST : null;
}
/**
 * Seats the agents a message called (agentsToSeat) at this chat: a table opened from it, the chat's own agent driving, or
 * new seats at its open discussion table. The new agents are given the conversation so far: at a new table the leading
 * agent sums it up for them (RoundTables.open), at an open one they get its latest messages. The error message, or null.
 */
export async function seatAgents(leadId: string, seats: TablePresetSeat[]): Promise<string | null> {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId); if (!lead) return 'This chat is gone.';
  // A saved table that is not open (a seat stopped) has nothing to send the message to: a seat started for it would run unseen.
  if (lead.roundTable && lead.roundTable.kind !== 'hierarchy' && !tableOf(leadId)) return REOPEN_FIRST;
  if (!lead.roundTable) {
    const own = isAgentConfig(lead.config) ? { engine: engineOf(lead), model: lead.config.model, ...(lead.config.engine === 'custom' ? { agent: lead.config.agentId } : {}) } : { engine: engineOf(lead), model: '' };
    return openTable(leadId, { ...builtIn('discussion'), seats: [own, ...seats], driver: 0 });
  }
  if (lead.roundTable.kind === 'hierarchy') return 'A hierarchy Round Table keeps its seats: change them with Seats.';
  const current = tableSeats(leadId);
  return changeSeats(leadId, { seats: [...current.map(({ session, lead: _lead, driver: _driver, status: _status, ...seat }) => ({ ...seat, session })), ...seats] });
}

/**
 * The lead forgets its table, and its hidden partner is stopped and removed. A partner that would not stop is kept,
 * and as the table is forgotten it gets a tile of its own, so a running agent is never left out of sight.
 */
/** One line of the review record for a finding: what, where, and what became of it. */
const findingLine = (finding: Finding) => [`${finding.id} (${finding.severity}), ${finding.status}${finding.evidence ? `, at ${finding.evidence}` : ''}: ${finding.text}`, finding.response && `Driver: ${finding.response}`, finding.check && `Reviewer: ${finding.check}`, finding.reviewedAt && `Reviewed on files ${finding.reviewedAt}${finding.filesChanged ? ' (files changed while it was reviewed)' : ''}${finding.changedAt ? `, answered on ${finding.changedAt}` : ''}.`].filter(Boolean).join(' · ');

/**
 * A table's findings outlive it, in the project's shared memory (the channel's chosen memory project, or its folder's):
 * the whole review record as one note, verified findings included, and each finding not yet verified as an open item, so
 * later sessions see it until someone resolves it. Throws when memory cannot be written; nothing is dropped then.
 */
export async function keepFindings(lead: Session): Promise<number> {
  const findings = lead.roundTable?.findings ?? []; const open = findings.filter((finding) => finding.status !== 'verified');
  const directory = channelDirectory(lead, useWorkspaceStore.getState().rootDirectory);
  // A Gemini lead has no memory project of its own: its folder's is used.
  if (!findings.length || !isAgentConfig(lead.config)) return 0;
  const memoryKey = 'memoryKey' in lead.config ? lead.config.memoryKey : undefined;
  if (!memoryKey && !directory) throw new Error('This channel has no folder to find its memory project from.');
  const project = memoryKey ?? await hubCall<string>({ action: 'memory-key', directory: directory! });
  const notes = [{ title: `Round Table review record: ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}, ${findings.length - open.length} verified`, content: ['Saved by Trace when the Round Table closed.', ...findings.map((finding) => `- ${findingLine(finding)}`)].join('\n') },
    ...open.map((finding) => ({ title: itemTitle(`Round Table ${finding.id} (${finding.severity}, ${finding.status}): ${finding.text}`), content: [`Round Table finding ${finding.id} (${finding.severity}), ${finding.status}${finding.evidence ? `, at ${finding.evidence}` : ''}: ${finding.text}`, finding.response && `Driver: ${finding.response}`, finding.check && `Reviewer: ${finding.check}`, finding.reviewedAt && `Reviewed on files ${finding.reviewedAt}${finding.filesChanged ? ' (files changed while it was reviewed)' : ''}.`, 'Saved by Trace when the Round Table closed, because it was not verified.'].filter(Boolean).join('\n') }))]
    .map((note) => ({ ...note, project, author: 'human' as const, key: `${project}\n${note.title}\n${note.content}` }));
  const missing = notes.filter((note) => !written.has(note.key));
  // One call, so the project's Drive copy syncs once rather than once a note.
  if (missing.length) try { await hubCall({ action: 'memory-write-many', notes: missing.map(({ key: _key, ...note }) => note) }); }
  catch (error) {
    const { code, message } = error as Error & { code?: string };
    // Notes are saved in order: the first N of them are, and a retry must not write them again.
    if (code === 'MEMORY_PARTIAL') { const saved = Number(/^(\d+) of /.exec(message)?.[1]); if (Number.isInteger(saved)) for (const note of missing.slice(0, saved)) written.add(note.key); throw error; }
    // A host that refuses the request (an older one has no memory-write-many): one note at a time, as before.
    if (code !== 'INVALID_HUB_REQUEST') throw error;
    for (const { key, ...note } of missing) { await hubCall({ action: 'memory-write', ...note }); written.add(key); }
  }
  for (const note of notes) written.delete(note.key);
  return findings.length;
}
/** Notes written by a save that failed part way. Memory notes cannot be changed or removed, so a retry writes only the rest. */
const written = new Set<string>();

/**
 * Saves a table's findings to shared memory and takes them off its saved record, so they are saved once. The error
 * message when memory cannot be written (the findings stay on the record then), or null.
 */
export async function archiveFindings(leadId: string): Promise<string | null> {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId); if (!lead?.roundTable?.findings?.length) return null;
  try { await keepFindings(lead); } catch (error) { return `The Round Table's findings could not be saved to shared memory (${(error as Error).message}). They are kept with the channel; Needs you can try again.`; }
  useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === leadId && session.roundTable ? { ...session, roundTable: { ...session.roundTable, findings: undefined } } : session) }));
  return null;
}

/** Returns an error message when the findings could not be saved: the table's record then stays with the lead, findings and all. */
async function retire(leadId: string): Promise<string | null> {
  if (retiring.has(leadId)) return null; retiring.add(leadId);
  try {
    const failure = await archiveFindings(leadId);
    // Tasks from Tasks still waiting at the table go back to To do before it is forgotten (also a table closed while not
    // open, which the host never hears of).
    const saved = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId)?.roundTable?.chain;
    // Loaded here, not at the top: the task store pulls in the terminals, which this module does not otherwise need.
    if (!failure && saved?.nextTasks?.length) { const { nextTasks, task } = saved; void import('../state/task-store').then(({ returnTasks }) => returnTasks(leadId, nextTasks, task)); }
    const seats = hiddenSeats(useWorkspaceStore.getState().sessions, leadId); const ids = new Set(seats.map((seat) => seat.id));
    for (const seat of seats) if (live(seat)) { await settled([seat.id], 'starting'); await stopSession(seat.id); await settled([seat.id]); }
    useWorkspaceStore.setState((state) => {
      const sessions = state.sessions
        .filter((session) => !ids.has(session.id) || live(session))
        .map((session) => session.id === leadId && session.roundTable && !failure ? { ...session, roundTable: undefined } : session);
      // A seat removed, or one that would not stop (now a channel of its own, so it stays in sight): tiles to match.
      return { sessions, tiles: fitTiles(sessions, state.tiles, state.layoutMode) };
    });
    return failure;
  } finally { retiring.delete(leadId); }
}
/** Leads whose table is being closed, so a close from the window and the host's `closed` event stop the partner once. */
const retiring = new Set<string>();

type TableRequest = { action: 'table-plan'; approve: boolean; note: string } | { action: 'table-continue'; skipChallenge?: boolean } | { action: 'table-review-again' } | { action: 'table-waiting'; send: boolean } | { action: 'table-send'; text: string; images: ChatImage[] } | { action: 'table-driver'; driver: SeatEngine; seat?: string } | { action: 'table-rounds'; rounds: number } | { action: 'table-stop' } | { action: 'table-close' } | { action: 'table-next-drop'; index: number; head: string };
/** A request to the table a running chat channel leads; the error message, or null. */
export async function tableRequest(leadId: string, request: TableRequest): Promise<string | null> {
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId);
  if (!lead?.runId || !window.codingHub) return 'This chat is not running.';
  const result = await window.codingHub.chat({ ...request, sessionId: lead.id, runId: lead.runId }).catch(() => null);
  return result?.ok ? null : result?.error.message ?? 'Trace could not reach the Round Table.';
}

type TableRecord = NonNullable<Session['roundTable']>;
/** Whether two saved tables are the same; waiting images (up to 6 MB of base64) are compared as they are, not serialized. */
type Images = readonly { mediaType: string; data: string }[];
const sameImages = (left: Images = [], right: Images = []) => left.length === right.length && left.every((image, index) => image.mediaType === right[index].mediaType && image.data === right[index].data);
/** Images (a waiting message's, and a hierarchy task's once the host keeps them) are compared field by field, not serialized twice on every table event. */
function sameRecord(a: TableRecord, b: TableRecord) {
  const { waitingImages: left, chain: chainA, ...restA } = a; const { waitingImages: right, chain: chainB, ...restB } = b;
  const { images: imagesA, ...stepsA } = (chainA ?? {}) as { images?: Images }; const { images: imagesB, ...stepsB } = (chainB ?? {}) as { images?: Images };
  return sameImages(left, right) && sameImages(imagesA, imagesB) && !chainA === !chainB && JSON.stringify(stepsA) === JSON.stringify(stepsB) && JSON.stringify(restA) === JSON.stringify(restB);
}
/** The leading channel remembers its table (seats, driver, rounds) whenever the table changes. */
export function rememberTable(leadId: string, table: RoundTableState) {
  // The review record, a waiting message and the seats' catch-up notes are kept with it, so a restart loses none.
  const seats = table.seats?.map(({ sessionId, name, instructions, duties }) => ({ session: sessionId, ...(name ? { name } : {}), ...(instructions ? { instructions } : {}), ...(duties?.length ? { duties } : {}) }));
  const saved = { partner: table.partner.sessionId, driver: table.driver, rounds: table.rounds, ...(seats?.length ? { seats } : {}), ...(table.driverSeat ? { driverSeat: table.driverSeat } : {}), ...(table.kind === 'hierarchy' ? { kind: 'hierarchy' as const, ...(table.planner ? { planner: table.planner.sessionId } : {}), ...(table.chain ? { chain: table.chain } : {}) } : {}), ...(table.findings?.length ? { findings: table.findings } : {}), ...(table.waiting !== undefined ? { waiting: table.waiting } : {}), ...(table.waitingImages?.length ? { waitingImages: table.waitingImages } : {}), ...(table.missed?.length ? { missed: table.missed } : {}), ...(table.work ? { work: table.work } : {}) };
  useWorkspaceStore.setState((state) => {
    const lead = state.sessions.find((session) => session.id === leadId); const was = lead?.roundTable;
    // While changeSeats is under way the host publishes the new seats before it replies: the seats stay as that change
    // keeps them until it saves them itself, so a removed seat still running stays hidden and no tile moves meanwhile.
    const record: TableRecord = was && changing.has(leadId) ? { ...saved, partner: was.partner, seats: was.seats, driverSeat: was.driverSeat, planner: was.planner, work: was.work, folder: was.folder } : { ...saved, ...(saved.work && was?.folder ? { folder: was.folder } : {}) };
    for (const key of ['seats', 'driverSeat', 'planner', 'work', 'folder'] as const) if (record[key] === undefined) delete record[key];
    if (!lead || (was && sameRecord(was, record))) return state;
    const sessions = state.sessions.map((session) => session.id === leadId ? { ...session, roundTable: record } : session);
    // A seat added as a channel (a table opened from a phone) is hidden now: its tile goes.
    return { sessions, tiles: fitTiles(sessions, state.tiles, state.layoutMode) };
  });
}
/** Closing the table (the person's choice, not Trace quitting) forgets it, so it is not opened again, and stops its seats. */
export function forgetTable(leadId: string) { return retire(leadId); }
/** Pairs of runs already seated again, so a table that fails to open is not tried over and over. */
const reopened = new Set<string>();
/**
 * After a restart (or after the chats were stopped and started again), a leading chat whose saved seats all run again is
 * seated at the table again, with the same seats, driver and rounds. The conversations resumed, so no seat is briefed
 * again. A table with a seat missing or stopped waits: it opens once every seat runs.
 */
export function restoreTables() {
  const { sessions } = useWorkspaceStore.getState();
  for (const lead of sessions) {
    const record = lead.roundTable;
    if (!record || lead.status !== 'running' || !lead.runId || tableOf(lead.id) || opening.has(lead.id)) continue;
    const hierarchy = record.kind === 'hierarchy';
    // A table saved before 1.26 has no seats: its partner (and at a hierarchy, its planner) are the others, as then.
    const others = savedSeats(record, lead.id).filter((seat) => seat.session !== lead.id).map((seat) => ({ seat, session: sessions.find((session) => session.id === seat.session) }));
    const partner = sessions.find((session) => session.id === record.partner);
    if (!partner || !up(partner) || others.some(({ session }) => !up(session))) continue;
    // A hierarchy table opens again once its planner runs too, picking up where its work stood.
    const planner = hierarchy ? sessions.find((session) => session.id === record.planner) : null;
    if (hierarchy && !up(planner ?? undefined)) continue;
    const pair = [lead.runId, ...others.map(({ session }) => session!.runId)].join(':'); if (reopened.has(pair)) continue; reopened.add(pair);
    // A table that will not open (seats in different folders, say) is tried once per set of runs: the thread and the
    // channel say why, instead of the table silently staying closed.
    const leadId = lead.id; const runId = lead.runId;
    const failed = (why: string) => tableOpenFailed(leadId, runId, why);
    const seats = record.seats?.length ? savedSeats(record, lead.id).map((seat) => seatReference(seat, seat.session === lead.id ? lead : sessions.find((session) => session.id === seat.session)!)) : null;
    void window.codingHub?.chat({ action: 'table-open', rejoin: true, sessionId: lead.id, runId: lead.runId, partner: { sessionId: partner.id, runId: partner.runId! }, driver: record.driver, rounds: record.rounds, ...(hierarchy && planner?.runId ? { kind: 'hierarchy' as const, planner: { sessionId: planner.id, runId: planner.runId }, ...(record.chain ? { chain: record.chain } : {}) } : {}), ...(seats ? { seats, ...(record.driverSeat ? { driverSeat: record.driverSeat } : {}) } : {}), ...(record.work ? { work: record.work } : {}), ...(record.findings?.length ? { findings: record.findings } : {}), ...(record.waiting !== undefined ? { waiting: record.waiting } : {}), ...(record.waitingImages?.length ? { waitingImages: record.waitingImages } : {}), ...(record.missed?.length ? { missed: record.missed } : {}) })
      .then((result) => { if (result && !result.ok) failed(result.error.message); }, (error: unknown) => failed(error instanceof Error ? error.message : 'Trace could not reach the Round Table.'));
  }
}

/**
 * New channel's menu → Round Table: a chat channel of the lead seat's agent and model in the project, started, with the preset's
 * other seats seated at it in the background (openTable), all in one tile. The error message, or null.
 */
export async function startTable(preset: TablePreset, directory?: string | null): Promise<string | null> {
  const before = new Set(useWorkspaceStore.getState().sessions.map((session) => session.id));
  const refused = checkPreset(preset); if (refused) return refused;
  if (before.size + preset.seats.length > MAX_CHANNELS) return tableFull(preset.seats.length);
  // A Gemini lead is a Gemini chat channel (from 1.39), as Claude Code's and Codex's are theirs.
  const seat = preset.seats[Math.max(0, leadIndex(preset))];
  addIn(directory, () => useWorkspaceStore.getState().addChatSession(seat.engine, agentOf(seat)));
  const lead = useWorkspaceStore.getState().sessions.find((session) => !before.has(session.id));
  if (!lead || lead.config.engine !== seat.engine) return 'The Round Table could not be added.';
  if (seat.model || seat.effort) useWorkspaceStore.getState().updateConfig(lead.id, withEffort({ ...lead.config, ...(seat.model ? { model: seat.model } : {}) }, seat.effort));
  await startSession(lead.id);
  const started = useWorkspaceStore.getState().sessions.find((session) => session.id === lead.id);
  if (started?.status !== 'running') return started?.error ?? `${agentLabel(seat)} could not be started.`;
  return openTable(lead.id, preset);
}
/** Seats the planner and the reviewer of the built-in hierarchy table at a running chat channel (the builder). */
export const openHierarchy = (leadId: string): Promise<string | null> => openTable(leadId, builtIn('hierarchy'));

/** Starts a table's stopped seats; restoreTables then seats them again, and a hierarchy's work waits for Continue. */
export async function reopenTable(leadId: string): Promise<string | null> {
  const sessions = useWorkspaceStore.getState().sessions; const lead = sessions.find((session) => session.id === leadId);
  if (!lead || lead.status !== 'running') return 'Start this channel first.';
  const hidden = seatsOf(sessions, leadId).filter(({ seat }) => seat.session !== leadId);
  if (hidden.some(({ session }) => !session)) return lead.roundTable?.kind === 'hierarchy' ? 'This Round Table lost one of its seats. Close the table to chat with the builder alone.' : 'This Round Table lost one of its seats. Close the table to chat with this agent alone.';
  await Promise.all(hidden.map(({ session }) => live(session) ? undefined : startSession(session!.id)));
  const failed = hidden.map(({ seat }) => useWorkspaceStore.getState().sessions.find((session) => session.id === seat.session)).find((seat) => !live(seat));
  return failed ? failed.error ?? 'A seat of the Round Table could not be started.' : null;
}

/** A seat of an open or saved table as an editor shows it: what the person set, its agent and model, and who it is. */
export type EditableSeat = TablePresetSeat & { session: string; lead: boolean; driver: boolean; status: Session['status'] };
/** The seats of the table a channel leads, the lead first, as the person set them (the saved table) with each seat's agent and model from its channel. */
export function tableSeats(leadId: string): EditableSeat[] {
  const sessions = useWorkspaceStore.getState().sessions; const table = sessions.find((session) => session.id === leadId)?.roundTable; if (!table) return [];
  const seats = seatsOf(sessions, leadId).flatMap(({ seat, session }) => session && isAgentConfig(session.config) ? [{ seat, session, model: session.config.model }] : []);
  // A table saved before seats were named has no driverSeat: the seat of the driver's agent.
  const driverId = table.kind === 'hierarchy' ? undefined : table.driverSeat ?? seats.find(({ session }) => session.config.engine === table.driver)?.seat.session;
  return seats.map(({ seat, session, model }) => ({ engine: engineOf(session), model, ...(seatEffort(session.config) ? { effort: seatEffort(session.config) } : {}), ...(session.config.engine === 'custom' ? { agent: session.config.agentId } : {}), ...(seat.name ? { name: seat.name } : {}), ...(seat.instructions ? { instructions: seat.instructions } : {}), ...(seat.duties ? { duties: [...seat.duties] } : {}), session: session.id, lead: session.id === leadId, driver: session.id === driverId, status: session.status }));
}

/** A plan for the seats of a table that is already open or saved: `session` names a seat that stays (with what the person now set), none a seat to add; seats not listed go. */
/** `work`: what happens after a discussion from now on (`driver`: one agent does the work); absent, as it is. */
export interface SeatPlan { seats: (TablePresetSeat & { session?: string })[]; driver?: number; rounds?: number; work?: 'driver' | 'everyone' }
/**
 * Changes the seats of the table a channel leads. New seats are created and started first; the host is then told
 * (table-seats, with table-rounds and table-driver when those changed), and only once it accepted are the removed seats
 * stopped and removed and the new table saved: if it refuses, the seats just added are stopped and removed again and its
 * message is returned. A table that is saved but not open is changed on record only. A seat whose model changed is
 * stopped and started again last: its CLI cannot change model while it runs, and the table then closes for the moment
 * and is seated again by restoreTables once everyone runs, each conversation resumed. Between one agent doing the work and
 * everyone doing their part, every seat but the lead works in another folder, which no CLI changes for a running chat: new
 * chats take those seats, and are given the latest messages. The error message, or null.
 */
export async function changeSeats(leadId: string, asked: SeatPlan): Promise<string | null> {
  const sessions = useWorkspaceStore.getState().sessions; const lead = sessions.find((session) => session.id === leadId); const table = lead?.roundTable;
  if (!lead || !table || !isChatRun(lead.config)) return 'This channel has no Round Table to change.';
  if (opening.has(leadId) || retiring.has(leadId)) return 'The Round Table is opening or closing. Try again in a moment.';
  const hierarchy = table.kind === 'hierarchy'; const kind = hierarchy ? 'hierarchy' as const : 'discussion' as const;
  const work = hierarchy ? undefined : asked.work === undefined ? table.work : asked.work === 'everyone' ? asked.work : undefined; const moved = work !== table.work;
  const plan: SeatPlan = { ...asked, ...(work ? { driver: asked.seats.findIndex((seat) => seat.session === leadId), ...(asked.rounds !== undefined ? { rounds: Math.max(1, asked.rounds) } : {}) } : {}), seats: moved ? asked.seats.map(({ session, ...seat }) => session === leadId ? { ...seat, session } : seat) : asked.seats };
  const current = seatsOf(sessions, leadId); const known = new Map(current.map(({ seat, session }) => [seat.session, session]));
  // The lead first, then the others in the order given; each seat once, and only seats of this table.
  const at = plan.seats.findIndex((seat) => seat.session === leadId); if (at < 0) return 'The channel that leads the Round Table stays at it.';
  const order = [at, ...plan.seats.map((_, index) => index).filter((index) => index !== at)]; const seats = order.map((index) => plan.seats[index]);
  const named = seats.flatMap((seat) => seat.session ? [seat.session] : []);
  if (new Set(named).size !== named.length || named.some((id) => !known.get(id))) return 'A seat in this change is not at the Round Table.';
  for (const seat of seats) { const session = seat.session ? known.get(seat.session) : null; if (session && (session.config.engine !== seat.engine || (session.config.engine === 'custom' && session.config.agentId !== seat.agent))) return 'A seat keeps its agent. Take it away and add another to change it.'; }
  const why = checkSeats(kind, seats, 0, !hierarchy && plan.driver !== undefined ? order.indexOf(plan.driver) : undefined); if (why) return why;
  if (!hierarchy && plan.driver !== undefined && !plan.seats[plan.driver]) return 'The seat that edits is not at the table.';
  if (plan.rounds !== undefined && (!Number.isInteger(plan.rounds) || plan.rounds < (hierarchy ? 1 : 0) || plan.rounds > 5)) return hierarchy ? 'A hierarchy Round Table reviews between 1 and 5 rounds.' : 'A Round Table discusses between 0 and 5 rounds.';
  const fresh = seats.filter((seat) => !seat.session); const removed = current.filter(({ seat }) => seat.session !== leadId && !named.includes(seat.session)).map(({ seat }) => seat.session);
  if (sessions.length + fresh.length > MAX_CHANNELS) return tableFull(seats.length);
  const cwd = table.folder ?? channelDirectory(lead, useWorkspaceStore.getState().rootDirectory);
  if (fresh.length && !cwd) return 'Choose a workspace root or an independent repository folder first.';
  const open = tableOf(leadId); const leadRun = lead.status === 'running' ? lead.runId : null; const previousDriver = tableSeats(leadId).find((seat) => seat.driver)?.session;
  if (open && !leadRun) return 'This chat is not running.';
  let folders = fresh.map(() => cwd!);
  if (work && fresh.length) { opening.add(leadId); try { folders = await seatCopies(fresh.length, cwd!); } catch (error) { return reasonOf(error); } finally { opening.delete(leadId); } }
  if (work && useWorkspaceStore.getState().sessions.length + fresh.length > MAX_CHANNELS) return tableFull(seats.length);

  // New seats: created hidden (the lead's record lists them at once) and started.
  const added = fresh.map((seat, index) => seatSession(lead, seat, folders[index])); const addedFor = new Map(fresh.map((seat, index) => [seat, added[index].id]));
  const idOf = (seat: (typeof seats)[number]) => seat.session ?? addedFor.get(seat)!;
  const records = seats.map((seat) => seatRecord(idOf(seat), seat, hierarchy));
  const planner = hierarchy ? records.find((seat) => seat.duties?.includes('plan'))?.session : undefined;
  const driverId = hierarchy ? undefined : plan.driver !== undefined ? idOf(plan.seats[plan.driver]) : previousDriver && (previousDriver === leadId || named.includes(previousDriver)) ? previousDriver : leadId;
  const driverSession = driverId === leadId ? lead : added.find((session) => session.id === driverId) ?? sessions.find((session) => session.id === driverId);
  // Only what this change sets: the rest of the record (the work, the review record) is kept as it is when it is saved.
  const before = table; const next: Partial<NonNullable<Session['roundTable']>> = { partner: records[1].session, driver: driverSession && isAgentConfig(driverSession.config) ? engineOf(driverSession) : table.driver, rounds: plan.rounds ?? table.rounds, ...(planner ? { planner } : {}), seats: records, ...(driverId ? { driverSeat: driverId } : {}), work, folder: work ? cwd ?? undefined : undefined };
  const undo = async () => {
    const gone = new Set(added.map((session) => session.id));
    for (const session of added) { const now = useWorkspaceStore.getState().sessions.find((item) => item.id === session.id); if (live(now)) { await settled([session.id], 'starting'); await stopSession(session.id); await settled([session.id]); } }
    useWorkspaceStore.setState((state) => { const rest = state.sessions.filter((session) => !gone.has(session.id) || live(session)).map((session) => session.id === leadId && session.roundTable ? { ...session, roundTable: { ...session.roundTable, seats: before.seats, driverSeat: before.driverSeat } } : session); return { sessions: rest, tiles: fitTiles(rest, state.tiles, state.layoutMode) }; });
  };
  if (added.length) {
    useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, ...added].map((session) => session.id === leadId && session.roundTable ? { ...session, roundTable: { ...session.roundTable, seats: [...savedSeats(session.roundTable, leadId), ...added.map((seat) => ({ session: seat.id }))] } } : session) }));
    opening.add(leadId);
  }
  changing.add(leadId);
  try {
    if (added.length) {
      await Promise.all(added.map((session) => startSession(session.id)));
      for (const session of added) { const started = useWorkspaceStore.getState().sessions.find((item) => item.id === session.id); if (!up(started)) { const message = started?.error ?? 'A new seat could not be started.'; await undo(); return message; } }
    }
    // The host first: it refuses a change while the table works, and nothing is stopped or removed before it accepts.
    if (open && leadRun) {
      const state = useWorkspaceStore.getState().sessions; const find = (id: string) => state.find((session) => session.id === id);
      const missing = records.find((record) => !up(find(record.session))); if (missing) { await undo(); return 'A seat of this table is not running. Press Reopen first.'; }
      const request = { sessionId: leadId, runId: leadRun };
      const seated = await window.codingHub?.chat({ action: 'table-seats', ...request, seats: records.map((record) => seatReference(record, find(record.session)!)), ...(driverId ? { driverSeat: driverId } : {}), ...(work ? { work } : {}) }).catch(() => null);
      if (!seated?.ok) { await undo(); return seated?.error.message ?? 'Trace could not reach the Round Table.'; }
    }
    // Saved now, under the new seats; the removed seats are stopped while the old record still hides them.
    for (const id of removed) { const seat = useWorkspaceStore.getState().sessions.find((session) => session.id === id); if (live(seat)) { await settled([id], 'starting'); await stopSession(id); await settled([id]); } }
    const gone = new Set(removed);
    useWorkspaceStore.setState((state) => {
      const rest = state.sessions.filter((session) => !gone.has(session.id) || live(session)).map((session) => session.id === leadId && session.roundTable ? { ...session, roundTable: { ...session.roundTable, ...next } } : session);
      return { sessions: rest, tiles: fitTiles(rest, state.tiles, state.layoutMode) };
    });
    let problem: string | null = null;
    // Rounds and the editing seat go to the table as their own requests; the seats are already changed whatever they say.
    if (open && leadRun) {
      if (plan.rounds !== undefined && plan.rounds !== before.rounds) problem = await tableRequest(leadId, { action: 'table-rounds', rounds: plan.rounds });
      if (!problem && driverId && driverId !== previousDriver) problem = await tableRequest(leadId, { action: 'table-driver', driver: next.driver!, seat: driverId });
    }
    // A seat whose model or effort changed starts again with it, last: the table closes for the moment, and restoreTables seats it again.
    const restart = seats.flatMap((seat) => { const session = seat.session ? known.get(seat.session) : null; return session && isAgentConfig(session.config) && (session.config.model !== seat.model || seatEffort(session.config) !== seat.effort) ? [{ session, model: seat.model, effort: seat.effort }] : []; });
    if (!problem && restart.length) problem = await restartWithModels(leadId, restart);
    return problem;
  } finally { changing.delete(leadId); if (added.length) { opening.delete(leadId); restoreTables(); } }
}

/** Stops each of these seats, sets its model and starts it again (the lead's restart takes every hidden seat with it). The error message, or null. */
async function restartWithModels(leadId: string, changes: { session: Session; model: string; effort?: string }[]): Promise<string | null> {
  const ordered = [...changes.filter(({ session }) => session.id !== leadId), ...changes.filter(({ session }) => session.id === leadId)];
  for (const { session, model, effort } of ordered) {
    const now = () => useWorkspaceStore.getState().sessions.find((item) => item.id === session.id);
    if (live(now())) { await settled([session.id], 'starting'); await stopSession(session.id); await settled([session.id]); }
    const stopped = now(); if (!stopped || live(stopped)) return 'A seat would not stop, so its settings were not changed.';
    if (isAgentConfig(stopped.config)) useWorkspaceStore.getState().updateConfig(session.id, withEffort({ ...stopped.config, model }, effort));
    await startSession(session.id);
  }
  const failed = useWorkspaceStore.getState().sessions.find((item) => changes.some(({ session }) => session.id === item.id) && !live(item));
  return failed ? failed.error ?? 'A seat could not be started again.' : null;
}
