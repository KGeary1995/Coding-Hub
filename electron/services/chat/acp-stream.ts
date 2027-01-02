import { ModelUse } from './model-use';
import { formQuestions, QuestionRequests } from './questions';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import path from 'node:path';
import { FOLDER_KEYS, STOPPED, SUBAGENT_SUMMARY_LIMIT, SUBAGENT_TEXT_LIMIT, TOOL_RESULT_LIMIT, shortenText, type ChatEvent, type ChatHistoryMessage, type ChatImage, type ModelChange, type StopBy, type SubagentStep } from '../../../shared/chat';
import { STALE_GATEWAY } from './hermes-gateway';
import { realTimers, type ChatTimers } from './chat-tape';
import type { ChatStream, StreamState } from './claude-stream';
import { climbs, withinFolder } from './codex-stream';
import type { BasicLevel, PermissionLevel } from '../../../shared/types';
import { basicLevel } from '../../../shared/schemas';
import { acpCommands } from '../../../shared/chat-commands';
import { givesInstructions, withInstructions, withoutInstructions } from '../../../shared/bot-chat';

const text = (value: unknown) => typeof value === 'string' ? value : '';
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const shorten = (value: string) => value.length > TOOL_RESULT_LIMIT ? value.slice(0, TOOL_RESULT_LIMIT) + `\n… ${(value.length - TOOL_RESULT_LIMIT).toLocaleString('en-US')} more characters` : value;
/** Tool kinds that change files (ACP's ToolKind). Their approval requests are named "File changes", which a read-only seat is always refused. */
const WRITES = new Set(['edit', 'delete', 'move']);
/** How long the session has to confirm the model and mode after Trace set them. */
export const CONFIRM_MS = 20_000;
/** The most messages of a loaded conversation the thread shows again. */
const REPLAYED = 40;
/**
 * A model as the session reports it: agy 1.5.6 takes `session/set_model` with `gemini-4-argon-high`, then reports
 * model `gemini-4-argon` and thinking level `high` in its config options (scripts/fixtures/agy-acp-1.5.6.jsonl).
 */
const modelParts = (model: string) => { const at = model.lastIndexOf('-'); return at > 0 ? { model: model.slice(0, at), level: model.slice(at + 1) } : { model, level: '' }; };
/**
 * The values of a session's `model` config option, its select's options flat (ACP lets them come in groups); null when
 * it has none. An agent may offer its models only so (no `models` object) and refuse `session/set_model` as "Method
 * not found": it then takes `session/set_config_option` with `configId: "model"`, and answers with the options it now has.
 */
const modelOption = (options: unknown) => {
  const option = (Array.isArray(options) ? options : []).map(record).find((item) => item.id === 'model'); if (!option) return null;
  return (Array.isArray(option.options) ? option.options : []).flatMap((item) => { const entry = record(item); return Array.isArray(entry.options) ? entry.options.map(record) : [entry]; }).map((item) => text(item.value)).filter(Boolean);
};
/** The models a new session offers (`session/new`'s answer): its `models` list, else, with no `models` object, its model config option's values. */
export function offeredModels(answer: unknown): string[] {
  const result = record(answer); const models = record(result.models);
  return Array.isArray(models.availableModels) ? models.availableModels.map((model) => text(record(model).modelId)) : !result.models ? modelOption(result.configOptions) ?? [] : [];
}

/** An error's code when the agent sends only one (a short identifier in `data.details`); never free text, which could carry anything. */
const errorCode = (message: Record<string, unknown>) => { const code = text(record(record(message.error).data).details); return /^[a-z][a-z_]{0,39}$/.test(code) ? code : ''; };
/**
 * A copy refused because the session was at work. Hermes 0.23.6's gateway branches a session only when it is idle (no turn
 * running or queued: `require_idle` in persistence/sqlite/authority/_mutation.py), and its ACP `fork_session` does not
 * catch the refusal, so it arrives as "Internal error" with `session_busy`.
 */
const busyCopy = (message: Record<string, unknown>) => errorCode(message) === 'session_busy';

/** An MCP server as ACP's `session/new` takes it (stdio): Trace's shared memory and channel tools for a custom agent. */
export interface AcpMcpServer { name: string; command: string; args: string[]; env: { name: string; value: string }[] }
/**
 * Which agent speaks the protocol, and how it is driven (docs/custom-agents.md, phase 2).
 * - `modes`: the session mode for each permission level; Ask's is also a read-only seat's. A level without one runs in
 *   the mode the session started in, so a seat is never left in a freer mode a level set earlier.
 * - `agy`: Gemini CLI's ways, kept as they were before this class was shared (1.40.1): a model or mode Trace set counts
 *   only once agy reports it in its own updates, a conversation is loaded without agy saying it can, and images are sent.
 *   Any other agent follows the protocol as written: the answer to `session/set_mode` or `session/set_model` confirms
 *   it, and what its `initialize` does not offer (loading, images) is not asked of it.
 * - `allowEdits`: at Allow edits Trace answers a file change's request itself (allow), as that level means; agy's own
 *   accept-edits mode does this for Gemini.
 * - `allows`: at Allow edits, the other requests Trace answers itself (allow): for Gemini the safe commands and Trace's
 *   own tools that a Gemini terminal's settings allow (gemini-stream.ts).
 * - `compactCommand`: the command (as the agent lists it) that compacts the conversation, sent as a prompt of `/<command>`
 *   once listed: agy's `compact`; Hermes Agent's `compress` (docs/hermes.md).
 * - `cumulativeUsage`: the prompt response's `usage` is the session's counters so far, not the turn's (as ACP has it), so a
 *   turn's tokens are what they gained. Hermes Agent 0.23.6 sends its agent's session counters there
 *   (acp_adapter/gateway_session_meta.py `turn_usage`); counted as each turn's, a chat's second turn counted the first again.
 * - `steer`: a message sent during a turn joins it as a prompt of `/<command> <text>`, which the agent answers with the
 *   line `taken` when it took it in (Hermes Agent, shared/hermes.ts HERMES_STEER); otherwise it goes as the next turn.
 * - `kinds`: what a tool does, by its name, for an agent that calls every tool `other` (Strata's).
 * - `model`: the model's name to show, for an agent whose own id for it is not one a person reads (Strata's: a route and a name as JSON).
 * - `strict`: the agent asks before every tool but `reads` only while Trace's own part runs in it (agents/strata.ts): no
 *   message goes before `ready` says it does, and a tool that finished without asking stops the chat.
 */
export interface AcpAgent { name: string; prefix: string; modes: Partial<Record<BasicLevel, string>>; agy?: boolean; allowEdits?: boolean; compactCommand?: string; cumulativeUsage?: boolean; steer?: { command: string; taken: string }; mcpServers?: AcpMcpServer[]; allows?: (call: Record<string, unknown>, safeCommands: boolean) => boolean; kinds?: Readonly<Record<string, string>>; model?: string; strict?: { reads: ReadonlySet<string>; ready: () => boolean } }
type Counters = { input: number; output: number; cached: number; cacheWrite: number; reasoning: number | null };
/** What a turn used, from the session's counters now and at the last report: their gain, or all of them when they went down (Hermes built its agent again: a restart, a model switch). */
export function turnGain(now: Counters, before: Counters | null): Counters {
  if (!before || now.input < before.input || now.output < before.output || now.cached < before.cached) return now;
  return { input: now.input - before.input, output: now.output - before.output, cached: now.cached - before.cached, cacheWrite: Math.max(0, now.cacheWrite - before.cacheWrite), reasoning: now.reasoning === null ? null : Math.max(0, now.reasoning - (before.reasoning ?? 0)) };
}
/**
 * A step of a Hermes subagent, from its gateway event (`subagent.*`, tui_gateway/contracts/events.py SubagentEventPayload):
 * its start (its goal), each tool it calls (name and Hermes' own one-line preview) and its end (status and summary). Its
 * thinking, the batched tool names (`subagent.progress`) and the request before it starts are left out, as a Claude
 * subagent's thinking is. Null for those, and for a payload that is not one.
 */
export function hermesSubagentStep(type: string, payload: Record<string, unknown>, index: number): SubagentStep | null {
  const words = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const count = typeof payload.task_count === 'number' && payload.task_count > 1 && typeof payload.task_index === 'number' ? `Task ${payload.task_index + 1} of ${payload.task_count}: ` : '';
  if (type === 'subagent.start') { const goal = words(payload.goal); return goal ? { kind: 'text', text: shortenText(`${count}${goal}`, SUBAGENT_TEXT_LIMIT) } : null; }
  if (type === 'subagent.tool') { const name = words(payload.tool_name); return name ? { kind: 'tool', id: `hermes-sub-${words(payload.subagent_id) || 'agent'}-${index}`, name, summary: (words(payload.tool_preview) || words(payload.text)).slice(0, SUBAGENT_SUMMARY_LIMIT) } : null; }
  if (type === 'subagent.complete') { const status = words(payload.status) || 'completed'; const summary = words(payload.summary); return { kind: 'text', text: shortenText(`${count}${status === 'completed' ? 'Finished' : `Ended (${status})`}${summary ? `: ${summary}` : '.'}`, SUBAGENT_TEXT_LIMIT) }; }
  return null;
}
/** What a command's request may hold besides the command (agy's: how long it waits for it, and a few words on it), and where it may say it runs. */
const COMMAND_KEYS = ['command', 'CommandLine', 'description', 'timeout', 'timeout_ms', 'run_in_background', 'WaitMsBeforeAsync', 'toolSummary'];
const isFolder = (place: string) => { try { return statSync(place).isDirectory(); } catch { return false; } };
/** Whether a command asks for more than to run in the chat's folder (`beyond`, as for Codex): it names another folder, two commands, or something Trace does not know, which could be a folder or the command's environment. */
function beyondCommand(input: Record<string, unknown>, places: readonly string[], folder: string) {
  const here = (given: unknown) => typeof given === 'string' && !climbs(given) && withinFolder(path.resolve(folder, given), folder);
  return !places.every(here) || (input.command != null && input.CommandLine != null && input.command !== input.CommandLine) || Object.entries(input).some(([key, value]) => value != null && value !== '' && (FOLDER_KEYS.includes(key) ? !here(value) : !COMMAND_KEYS.includes(key)));
}
/** `safeCommands`: the person's "Let agents run safe commands without asking" (on unless false). */
export interface AcpOptions { cwd: string; model?: string; resumeId?: string; /** A side question's copy: the session to fork (ACP `session/fork`, unstable in the spec; Hermes Agent offers it). */ forkOf?: string; permissions?: PermissionLevel; confirmMs?: number; safeCommands?: boolean; /** A bot's chat: its instructions go ahead of a message (agy takes no system prompt: `instruct`), and Trace's own tools that `allows` names run without asking at every level, as in a Claude Code or Codex bot's. */ bot?: { instructions: string }; /** Where its run tag comes from (random); a replay gives the same one (runner step 2). */ ids?: () => string; /** Its waits for a confirmation, which a replay ends where the first run did (chat-tape.ts). */ timers?: ChatTimers; /** A turn went out in this session (`running`), or its answer came (Hermes runs turns in its gateway, which outlive the program: hermes-gateway.ts). */ onTurn?: (sessionId: string, running: boolean) => void }

/**
 * A chat run over the Agent Client Protocol: JSON-RPC over the program's stdin and stdout, one message per line. Gemini
 * CLI's server (`agy acp`, GeminiStream) and, from phase 2 of custom agents, any agent whose definition has `acp`.
 * Trace opens a session in the folder (or loads the saved conversation, `session/load`), sets the model (when one is
 * named; otherwise the agent's own) and the mode of the run's level (Ask's while it is read-only at a table). It goes on
 * only once the session confirms them (otherwise every message fails with the reason); a later change of mode holds new
 * messages until it is confirmed. Each message is a `session/prompt` turn; its `session/update` notifications become the
 * same ChatEvents as Claude's and Codex's; its approval requests become approvals (a file change is named "File
 * changes", so a table declines it from a read-only seat, and a chat at Ask declines it). Stop is `session/cancel`.
 *
 * A mode does not make an agent read-only: seen with agy 1.5.6, plan mode writes its own notes under ~/.gemini without
 * asking. Each write a read-only run makes is said in the thread, and the Round Table records the project's files with
 * each finding.
 */
export class AcpStream implements ChatStream {
  private buffer = ''; private nextId = 1;
  private calls = new Map<number, (message: Record<string, unknown>) => void>();
  private questions = new QuestionRequests('acp', (reply) => this.line({ jsonrpc: '2.0', ...reply }), (event) => this.emit(event));
  private approvals = new Map<string, { id: number | string; options: { optionId: string; kind: string }[] }>();
  private sessionId: string | null = null;
  /** Set once the session confirmed the model and mode; messages written before, or while a new mode is not yet confirmed, wait. */
  private ready = false; private queued: (() => void)[] = [];
  /**
   * Messages sent while a turn runs: each goes once the turn before it has ended (after its `done`). ACP agents take one
   * message at a time; before, a second prompt started beside the first, whose reply and `done` were then lost.
   */
  private after: (() => void)[] = [];
  /**
   * `steer` agents (Hermes): messages sent while a turn runs, in order. Each joins the turn once it has said something
   * (`heard`): before, Hermes may not have taken the turn in yet and runs the message as the next turn instead, which a Stop
   * would then cancel in place of the running one (acp_adapter/gateway_server.py `cancel`). `waiting`: not sent (images,
   * a command, too early, refused, or one behind those), so it goes as the next turn; `steering`: no answer yet; `joined`:
   * the agent said it took it in. The reply ends once none is left (settle).
   */
  private joining: { message: string; images: ChatImage[]; state: 'waiting' | 'steering' | 'joined' }[] = [];
  onward?: () => void;
  /** The turn's own prompt has no answer yet; and why it ended, when an error or Stop ended it (said if the reply goes on). */
  private prompting = false; private ending: string | null = null;
  /** Who stopped this turn (interrupt's `by`), so its end says so; a new turn starts without it. */
  private stopBy: StopBy | null = null;
  /** Read-only at a Round Table: Ask's mode, whatever the level. The mode last asked for, while its answer is awaited. */
  private readOnly = false; private asked: string | null = null;
  /** A loaded conversation's messages as the agent replays them before it answers `session/load` (their text only), for the thread. */
  private replay: ChatHistoryMessage[] | null = null;
  /** Why the session cannot be used: later messages fail at once. */
  private failed: string | null = null;
  private config = { model: '', level: '', mode: '' };
  /** The mode the session started in (`modes.currentModeId`): a level the definition names no mode for runs in it. */
  private startMode: string | undefined;
  /** What the agent's `initialize` offers (agy: assumed). */
  private offers = { load: false, images: false };
  private confirmTimer: unknown; private readonly timers: ChatTimers;
  /** The turn under way: the message being streamed (text and thinking), and whether one is running. */
  private turn = { busy: false, count: 0, messageId: '', text: '', thinking: '', segment: 0, heard: false, joined: false };
  /** The agent's own id for the message it streams (ACP's `messageId`) and its text so far. */
  private said = { id: '', text: '' };
  /** The tool calls so far, for the agents whose approvals or checks look one up (`kinds`, `strict`). */
  private tools = new Map<string, { title: string; kind: string; input: Record<string, unknown>; paths: string[] }>();
  /**
   * What an agent said of each tool call before and while it asks for it: any of it may name another folder (approval). `turn`: the
   * turn it was said in. A stopped turn's call is never said to end, so one announced in a later turn under its ID is another.
   * It is not dropped as the turn ends: a request can still come after that, and would then look as if no folder had been named.
   */
  private told = new Map<string, { turn: number; input: Record<string, unknown>; paths: string[] }[]>();
  /**
   * `strict` agents: the tool calls that asked, with the turn each asked in, or null once the call ended. Kept until its ID is announced
   * again, as an end can be said twice; a call announced after that end, or in a later turn, needs a request of its own. One that
   * came before its announcement, in the same turn, is that call's.
   */
  private askedFor = new Map<string, number | null>();
  /** The commands the agent lists (`available_commands_update`): agy's `compact` is run by a prompt of `/compact`. */
  private commands = new Set<string>();
  /** `cumulativeUsage`: the session's counters at the last report (a turn's tokens are what they gained since). */
  private counters: Counters | null = null;
  /**
   * Whether `counters` is where this run's counting starts: so for a new session (its counters start at nothing), and
   * for a conversation taken up again only once the gateway said its counters (`trace.stats`) or a turn ended. A turn
   * that ends before then is not counted: its counters hold every earlier turn too.
   */
  private baseline: boolean;
  /** Hermes' model calls in this agent, from the gateway's `session.usage`: fewer than before means it built its agent again, whose counters start anew. */
  private modelCalls: number | null = null; private rebuilt = false;
  /**
   * The model that answered this turn (`provider:model`) and the one Hermes fell back to, from its gateway's
   * `session.usage` (gatewayEvent): what the turn's tokens are counted as, rather than the model the session was set to.
   */
  private answered: { model: string; fallback: boolean } | null = null;
  /** Hermes' `delegate_task` calls: the last one's card holds the subagents' steps (gatewayEvent), with how many each has. */
  private delegation = ''; private steps = new Map<string, number>();
  private level: BasicLevel;
  /** `model`: a model ID the agent offers ('' keeps its own). `resumeId`: the agent's session to load. */
  private model: string; private parts: { model: string; level: string };
  constructor(private write: (line: string) => void, private emit: (event: ChatEvent) => void, private options: AcpOptions, private agent: AcpAgent) { this.level = basicLevel(options.permissions ?? 'ask'); this.baseline = !options.resumeId; this.model = options.model ?? ''; this.parts = modelParts(this.model); this.run = (options.ids ?? randomUUID)().slice(0, 8); this.timers = options.timers ?? realTimers; }

  /** The mode the run should be in now; undefined leaves the session's mode as it is. */
  private mode() { return (this.readOnly ? this.agent.modes.ask : this.agent.modes[this.level]) ?? this.startMode; }
  /** Does not change the project: read-only at a table, or at Ask. */
  private readsOnly() { return this.readOnly || this.level === 'ask'; }
  /** A Round Table's reviewer reads but does not edit: Ask's mode (and its edits are declined there). */
  setReadOnly(readOnly: boolean) { if (readOnly === this.readOnly) return; this.readOnly = readOnly; this.applyMode(); }
  /** From the next turn: the agent is not switched in the middle of one. */
  setPermissions(next: PermissionLevel) { const level = basicLevel(next); if (level === this.level) return; this.level = level; this.applyMode(); }
  permissions() { return this.level; }
  /** A model chosen for the session that runs, not yet asked for; and whether one is being set, which messages wait for. */
  private wanted: string | null = null; private setting = false; private use = new ModelUse();
  /** From the next turn, as the mode is. The effort is part of agy's model ID. */
  setModel({ model }: ModelChange) {
    if (!model || this.failed) return;
    if (!this.sessionId) { this.model = model; this.parts = modelParts(model); this.emit({ type: 'model', model }); return; }
    this.wanted = model; this.applyMode();
  }
  private applyModel(wanted: string) {
    const name = this.agent.name; this.wanted = null; this.setting = true;
    const late = (why: string) => this.confirmBy(() => { if (!this.failed) this.fail(why); });
    late(`${name} did not answer when Trace set ${wanted}, so Trace does not use it. Restart the channel.`);
    this.request('session/set_model', { sessionId: this.sessionId, modelId: wanted }, (answer) => {
      if (this.failed) return; this.confirmBy(null); this.setting = false;
      if (answer.error) this.emit({ type: 'notice', text: `${name} did not change its model: ${this.errorText(answer)}.` });
      else {
        this.model = wanted; this.parts = modelParts(wanted); if (!this.agent.agy) this.config.model = wanted;
        this.use.choose({ model: wanted }); this.emit({ type: 'model', model: wanted });
        if (!this.confirmed()) late(`${name} did not confirm ${wanted} (it reports ${this.describe()}), so Trace does not use it. Restart the channel.`);
      }
      this.applyMode();
    });
  }
  awaiting() { return this.questions.waiting || this.approvals.size > 0; }
  /** What happens when the agent has not confirmed in time, in place of what was to happen before; null: it did. */
  private confirmBy(late: (() => void) | null) { this.timers.clear(this.confirmTimer); this.confirmTimer = late ? this.timers.set(late, this.options.confirmMs ?? CONFIRM_MS) : undefined; }
  /**
   * Asks the agent for the mode the run should be in, once the session is open and no turn runs (a turn's end asks
   * again). New messages wait until it is confirmed (check); one not confirmed in time, or refused, ends the run's use.
   */
  private applyMode() {
    const sessionId = this.sessionId; const mode = this.mode(); const name = this.agent.name;
    if (!sessionId || this.failed || this.turn.busy || this.asked !== null || this.setting) return;
    if (this.wanted && this.ready) { this.applyModel(this.wanted); return; }
    // Already in it (back to the mode it was in before the answer came), or no mode to ask for: the messages waiting go.
    if (mode === undefined || this.config.mode === mode) { this.check(); return; }
    this.asked = mode;
    // Armed as the request goes: an agent that never answers would otherwise hold every message (asked stays set) for good.
    this.confirmBy(() => { if (this.failed || this.asked !== mode) return; this.asked = null; this.fail(`${name} did not answer when Trace set ${mode} mode, so Trace does not use it. Restart the channel.`); });
    this.request('session/set_mode', { sessionId, modeId: mode }, (answer) => {
      this.asked = null;
      if (answer.error) return this.fail(`${name} would not switch to ${mode} mode (${this.errorText(answer)}).`);
      if (!this.agent.agy) this.config.mode = mode;
      this.confirmBy(this.confirmed() ? null : () => { if (!this.failed && !this.confirmed() && this.asked === null && this.mode() === mode) this.fail(`${name} did not confirm ${this.ready ? '' : `${this.model || 'its model'} in `}${mode} mode (it reports ${this.describe()}), so Trace does not use it.`); });
      // The run's mode changed meanwhile (a table made it read-only): asked again.
      if (this.mode() !== mode) this.applyMode(); else this.check();
    });
  }

  start() {
    const name = this.agent.name;
    this.request('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, (response) => {
      if (response.error) return this.fail(`${name} did not start its session (${this.errorText(response)}).`);
      const capabilities = record(record(response.result).agentCapabilities);
      const resumes = !this.agent.agy && capabilities.loadSession !== true && 'resume' in record(capabilities.sessionCapabilities);
      this.offers = this.agent.agy ? { load: true, images: true } : { load: capabilities.loadSession === true || resumes, images: record(capabilities.promptCapabilities).image === true };
      // A side question (docs/hermes.md): a copy of the session, which the agent must offer (`sessionCapabilities.fork`); its usage is the copy's own turns.
      const fork = this.options.forkOf; if (fork && (this.agent.agy || !('fork' in record(capabilities.sessionCapabilities)))) return this.fail(`${name} cannot copy a conversation, so it cannot answer a side question.`);
      // A saved conversation is loaded (the agent replays it as updates first, which no turn takes in), else a new one opened.
      let resume = fork ? undefined : this.options.resumeId;
      if (resume && !this.offers.load) { this.emit({ type: 'notice', text: `${name} can't open an earlier conversation, so this is a new one.` }); resume = undefined; }
      if (resume) this.replay = [];
      this.request(fork ? 'session/fork' : resume ? (resumes ? 'session/resume' : 'session/load') : 'session/new', { ...(fork ? { sessionId: fork } : resume ? { sessionId: resume } : {}), cwd: this.options.cwd, mcpServers: this.agent.mcpServers ?? [] }, (created) => {
        const result = record(created.result); const sessionId = created.error ? '' : text(result.sessionId) || resume || '';
        for (const message of this.replay ?? []) if (message.role === 'user') { this.heardInstructions(message.text); message.text = withoutInstructions(message.text); }
        const earlier = (this.replay ?? []).slice(-REPLAYED); this.replay = null;
        if (sessionId && earlier.length) this.emit({ type: 'history', messages: earlier, results: {} });
        if (!sessionId) return this.fail(fork ? (busyCopy(created) ? `${name} could not copy this conversation: it copies one only between turns, and the chat was still at work. Ask again once its reply ends.` : `${name} could not copy this conversation (${this.errorText(created)}).`) : resume ? `${name} could not open this conversation again (${this.errorText(created)}). Clear the resume in the channel's settings (in a bot's chat, send /clear) to start a new one.` : `${name} did not open a session (${this.errorText(created)}).`);
        if (this.agent.strict && !this.agent.strict.ready()) return this.fail(`${name} started without the part that asks before each change, so Trace does not use it. Update ${name}, or Trace, and start the channel again.`);
        this.sessionId = sessionId; this.readConfig(result.configOptions);
        const models = record(result.models);
        // An agent with no `models` object whose config options name the model is set through that option (not agy, held to set_model as before).
        const byOption = !this.agent.agy && !result.models ? modelOption(result.configOptions) : null;
        const offered = this.agent.agy ? (Array.isArray(models.availableModels) ? models.availableModels.map((model) => text(record(model).modelId)) : []) : offeredModels(result);
        // The protocol's own report of the mode and model (agy's config options say the same, and are what Gemini is held to).
        if (!this.agent.agy) { this.startMode = text(record(result.modes).currentModeId) || undefined; this.config.mode = this.startMode ?? this.config.mode; this.config.model = text(models.currentModelId) || this.config.model; }
        const wanted = this.model;
        if (wanted && offered.length && !offered.includes(wanted)) return this.fail(`${name} does not offer ${wanted} on this account. Choose another model for this seat.`);
        // A mode the session reports already (a new session's default, at Ask) is not asked for again: seen with agy 1.5.16,
        // setting the mode it is in brings no report, so the run would wait for one in vain.
        const setMode = () => this.applyMode();
        if (!wanted || (!this.agent.agy && this.config.model === wanted)) return setMode();
        const [method, params] = byOption ? ['session/set_config_option', { sessionId, configId: 'model', value: wanted }] : ['session/set_model', { sessionId, modelId: wanted }];
        this.request(method, params, (model) => {
          if (model.error) return this.fail(`${name} would not switch to ${wanted} (${this.errorText(model)}).`);
          // The answer confirms it (the protocol as written); a config option's answer also lists the options as they now are.
          if (!this.agent.agy) { this.config.model = wanted; if (byOption) this.readConfig(record(model.result).configOptions); }
          setMode();
        });
      });
    });
  }
  /** The error's message, with the agent's code when it sends one: Hermes' refusals reach ACP as "Internal error" with only their code (`data.details`, acp's connection.py). */
  private errorText(message: Record<string, unknown>) { const said = text(record(message.error).message) || 'no answer'; const code = errorCode(message); return code ? `${said}: ${code}` : said; }
  private describe() { return `model ${this.config.model || 'unknown'}, thinking ${this.config.level || 'unknown'}, mode ${this.config.mode || 'unknown'}`; }
  private confirmed() { const mode = this.mode(); return (mode === undefined || this.config.mode === mode) && (!this.model || (this.config.model === this.parts.model && this.config.level === this.parts.level) || this.config.model === this.model); }
  private readConfig(options: unknown) {
    if (!Array.isArray(options)) return;
    for (const option of options) { const item = record(option); const value = text(item.currentValue); if (item.id === 'model') this.config.model = value; else if (item.id === 'thought_level') this.config.level = value; else if (item.id === 'mode') this.config.mode = value; }
  }
  /** Mode changes the agent made by itself since the last turn, each answered by asking for the run's mode again. */
  private drifts = 0;
  /**
   * The agent changed its mode by itself (a resumed session's saved mode, or a plan it was let out of). Between turns the
   * run's mode is asked for again: before 1.43.0 nothing asked, and every later message waited for a mode that never came.
   * A turn's end asks anyway. At most three in a row before a turn; then the run says why it stopped. agy's reports are
   * the confirmations GeminiStream waits for, so for it they are only checked, as before.
   */
  private modeChanged() {
    if (this.agent.agy || this.turn.busy || this.asked !== null || this.confirmed()) { this.check(); return; }
    if (++this.drifts > 3) return this.fail(`${this.agent.name} keeps changing its mode by itself (now ${this.config.mode || 'unknown'}), so Trace does not use it. Restart the channel.`);
    this.applyMode();
  }
  /** Ready once the session confirms the model and mode (and again after each change of mode); then the messages written meanwhile go. */
  private check() {
    if (this.failed || !this.sessionId || this.asked !== null || this.setting || !this.confirmed()) return;
    this.confirmBy(null);
    // agy names a model's effort apart (its thought level); another agent's model ID is whole (agy's own, seen with 1.5.16 driven as a custom agent, already ends in it).
    if (!this.ready) { this.ready = true; const model = this.model || this.agent.model || (this.config.model ? (this.agent.agy ? [this.config.model, this.config.level].filter(Boolean).join('-') : this.config.model) : null); this.use.is({ model }); this.emit({ type: 'ready', conversationId: this.sessionId, model }); }
    // Chosen while the session was still opening: set before the first message goes.
    if (this.wanted && !this.turn.busy) { this.applyMode(); return; }
    for (const task of this.queued.splice(0)) task();
  }
  /** Whether a message can go now: the session is ready, and in the mode the run should be in. */
  private open() { return this.ready && this.asked === null && !this.setting && this.confirmed(); }
  private fail(reason: string) {
    if (this.failed) return; this.failed = reason; this.confirmBy(null);
    // A turn whose joined messages waited for the mode (settle) never starts: it ends for Hermes' record (a no-op if none is open).
    if (this.sessionId) this.options.onTurn?.(this.sessionId, false);
    // Messages already waiting end at once, with the reason; it is said once (a notice too showed it twice, grey and red).
    const waiting = this.queued.splice(0).length + this.after.splice(0).length;
    if (!waiting) this.emit({ type: 'notice', text: reason });
    for (let index = 0; index < waiting; index++) this.emit({ type: 'done', isError: true, error: reason });
  }

  send(message: string, images: ChatImage[]) {
    if (this.failed) { this.emit({ type: 'done', isError: true, error: this.failed }); return; }
    if (!this.open()) { this.queued.push(() => this.send(message, images)); return; }
    if (this.turn.busy && this.agent.steer) {
      if (!this.steerable(message, images)) this.emit({ type: 'notice', text: `${this.agent.name} takes this message once its reply ends${images.length ? ' (it adds only text to a reply under way)' : ''}.` });
      this.joining.push({ message, images, state: 'waiting' }); this.steer(); return;
    }
    if (this.turn.busy) { this.after.push(() => this.send(message, images)); return; }
    this.begin(message, images);
  }
  /** Whether the conversation holds the bot's instructions (`bot`) as they are now: not in a new one, nor once it is compacted (agy may have left them out). */
  private instructed = false;
  private heardInstructions(said: string) {
    const bot = this.options.bot; if (!bot) return;
    if (/^\s*\/compact\b/.test(said)) this.instructed = false; else this.instructed = givesInstructions(said, bot.instructions) ?? this.instructed;
  }
  /** The message as it goes: with the bot's instructions ahead of it while the conversation lacks them. A command goes as it is, as agy runs one only when it comes first. */
  private instruct(message: string) {
    const bot = this.options.bot; this.heardInstructions(message);
    if (!bot || this.instructed || /^\s*\//.test(message)) return message;
    this.instructed = true; return withInstructions(bot.instructions, message);
  }
  /** Whether a turn went out (an image-only message to an agent without images ends at once, with no turn). */
  private begin(message: string, images: ChatImage[]): boolean {
    // An agent that does not take images gets the text, and the thread says so.
    if (images.length && !this.offers.images) { this.emit({ type: 'notice', text: `${this.agent.name} does not take images, so only the text was sent.` }); images = []; if (!message) { this.emit({ type: 'done', isError: true, error: `${this.agent.name} does not take images.` }); return false; } }
    message = this.instruct(message);
    const prompt = [...images.map((image) => ({ type: 'image', mimeType: image.mediaType, data: image.data })), ...(message ? [{ type: 'text', text: message }] : [])];
    this.stopBy = null; this.turn = { busy: true, count: this.turn.count + 1, messageId: '', text: '', thinking: '', segment: 0, heard: false, joined: false }; this.prompting = true; this.said = { id: '', text: '' }; this.drifts = 0; this.answered = null;
    const count = this.turn.count; const sessionId = this.sessionId!; const said = this.use.begins({ model: this.model }); if (said) this.emit({ type: 'notice', text: said });
    this.request('session/prompt', { sessionId, prompt }, (response) => {
      // Refused: whether the agent kept the message is not known.
      if (response.error) this.instructed = false;
      if (count !== this.turn.count) { this.options.onTurn?.(sessionId, false); return; }
      this.prompting = false; this.ended(sessionId, response);
    });
    this.options.onTurn?.(sessionId, true); return true;
  }
  /** A prompt's answer: the turn's own, or a message's `/steer` the agent ran as a turn of its own (no turn was left to join). */
  private ended(sessionId: string, response: Record<string, unknown>) {
    this.flush();
    const result = record(response.result); const stop = text(result.stopReason);
    // The turn's tokens, when the agent reports them (the prompt response's `usage`; agy's are read from its files).
    const used = record(result.usage); const whole = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    if (!this.agent.agy && whole(used.inputTokens) !== null && whole(used.outputTokens) !== null) {
      const reported: Counters = { input: whole(used.inputTokens)!, output: whole(used.outputTokens)!, cached: whole(used.cachedReadTokens) ?? 0, cacheWrite: whole(used.cachedWriteTokens) ?? 0, reasoning: whole(used.thoughtTokens) };
      // Counters that went down, or an agent built again (its model calls counted anew), start the count again.
      const tokens = !this.agent.cumulativeUsage ? reported : this.baseline ? turnGain(reported, this.rebuilt ? null : this.counters) : null;
      if (this.agent.cumulativeUsage) { this.counters = reported; this.baseline = true; this.rebuilt = false; }
      // The model that answered (Hermes' gateway), else the one the session reports it is on.
      const model = this.answered?.model || this.config.model;
      if (tokens) this.emit({ type: 'agent-usage', tokens, ...(model ? { model } : {}) });
    }
    const error = response.error ? `${this.agent.name}: ${this.errorText(response)}` : stop === 'cancelled' ? STOPPED : stop === 'refusal' ? `${this.agent.name} refused to answer.` : null;
    // Hermes drops a stopped turn's steers it has not yet passed to its model (agent/interrupt_control.py `clear_interrupt`), and Trace cannot tell which.
    if (stop === 'cancelled' && this.turn.joined) this.emit({ type: 'notice', text: `${this.agent.name} may not have read the message you sent during its reply. Send it again if it is not answered.` });
    if (error) this.ending = error;
    this.settle(sessionId);
  }
  /** The reply ends once the turn and every message sent during it have their answers; messages no turn took go on as the next turn (as Codex's do). */
  private settle(sessionId: string) {
    // One not taken in is the next turn's, also where Hermes runs its `/steer` as that turn.
    if (!this.prompting && this.joining.some((entry) => entry.state !== 'joined')) this.onward?.();
    if (this.prompting || this.joining.some((entry) => entry.state !== 'waiting')) return;
    this.turn.busy = false;
    this.questions.close();
    // Approvals the turn left open no longer belong to anything: withdrawn (cancelled), so the person is not asked about a turn that is over.
    for (const requestId of [...this.approvals.keys()]) { const pending = this.approvals.get(requestId)!; this.approvals.delete(requestId); this.line({ jsonrpc: '2.0', id: pending.id, result: { outcome: { outcome: 'cancelled' } } }); this.emit({ type: 'permission-done', requestId }); }
    // A mode asked for during the turn (a table's roles, the person's level) is set before the next one.
    this.applyMode();
    const left = this.joining.splice(0); const error = this.ending; this.ending = null;
    if (left.length) {
      // The turn that ended stays open for Hermes' record (hermes-turns.json) only while a new one takes its place.
      if (this.failed) { this.options.onTurn?.(sessionId, false); this.emit({ type: 'done', isError: true, error: this.failed }); return; }
      if (error) this.emit({ type: 'notice', text: `${error} ${this.agent.name} goes on with the message you sent since.` });
      const go = () => { if (!this.begin(left.map((entry) => entry.message).filter(Boolean).join('\n\n'), left.flatMap((entry) => entry.images))) this.options.onTurn?.(sessionId, false); };
      if (this.open()) go(); else this.queued.push(go);
      return;
    }
    this.options.onTurn?.(sessionId, false);
    this.emit(error ? { type: 'done', isError: true, error, ...(error === STOPPED && this.stopBy ? { stopped: this.stopBy } : {}) } : { type: 'done', isError: false, error: null });
    // The next message sent during the turn goes now (one at a time: the rest wait behind it).
    this.after.shift()?.();
  }
  /** Whether a message can join a turn: text only (Hermes runs `/steer` only without images), not a command of its own. */
  private steerable(message: string, images: ChatImage[]) { return Boolean(this.agent.steer && this.commands.has(this.agent.steer.command) && !images.length && message.trim() && !message.trimStart().startsWith('/')); }
  /** Sends the messages waiting to join the running turn, in order, once it has said something; one that cannot join keeps those behind it for the next turn. */
  private steer() {
    const steer = this.agent.steer; const sessionId = this.sessionId;
    if (!steer || !sessionId || !this.prompting || !this.turn.heard) return;
    for (const entry of this.joining) {
      if (entry.state !== 'waiting') continue; if (!this.steerable(entry.message, entry.images)) break;
      entry.state = 'steering';
      this.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: `/${steer.command} ${entry.message.trim()}` }] }, (response) => {
        const joined = entry.state === 'joined';
        // Refused while the turn runs: it goes as the next turn. Taken: the turn answers it. Neither: Hermes found no turn of
        // Trace's to join and ran it as the next one, whose reply streamed as this one's (an error then is that turn's, never sent again).
        if (response.error && !joined && this.prompting) { entry.state = 'waiting'; this.settle(sessionId); return; }
        this.joining.splice(this.joining.indexOf(entry), 1);
        if (joined) this.settle(sessionId); else this.ended(sessionId, response);
      });
    }
  }
  /**
   * Compacts the conversation as a turn of its own (from 1.47, for a Round Table seat's handoff): agy runs a prompt of
   * `/compact` as its command once it has listed it (agy 1.5.16, checked 2026-11-25: no reply text, and the next turn's
   * input was smaller by the history). Sent before that list came, agy's model took it as a message, so only then; and
   * only for an agent with a command of its own (`compactCommand`: Hermes Agent's `compress`) or agy, the agents it was
   * checked with. Returns whether it was sent.
   */
  compact() { const command = this.agent.compactCommand ?? (this.agent.agy ? 'compact' : null); if (!command || !this.commands.has(command)) return false; this.send(`/${command}`, []); return true; }
  /** `shown`: the request was shown as an approval, so its end is said (one Trace answered itself never was). */
  answer(requestId: string, allow: boolean, _allowEdits = false, _answers?: Record<string, string>, _reason?: string, _by?: 'trace', shown = true) {
    if (this.questions.answer(requestId, allow, _answers)) return true;
    const pending = this.approvals.get(requestId); if (!pending) return false;
    this.approvals.delete(requestId);
    // An agent may offer only the lasting kind (ACP's allow_always / reject_always): that one, rather than cancelling, which refuses an allow.
    const option = pending.options.find((item) => item.kind === (allow ? 'allow_once' : 'reject_once')) ?? pending.options.find((item) => item.kind === (allow ? 'allow_always' : 'reject_always'));
    this.line({ jsonrpc: '2.0', id: pending.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } });
    if (shown) this.emit({ type: 'permission-done', requestId });
    return true;
  }
  /** Stops the turn: ACP's cancel, and any approval still open is answered "cancelled", as the protocol asks. */
  interrupt(by: StopBy = 'you') {
    // Messages still waiting for the session to be ready are dropped, each ending as stopped, so the table's Stop holds
    // (they would otherwise go once the session is ready) and Continue becomes available; so are those behind the turn.
    const waiting = this.queued.splice(0).length + this.after.splice(0).length;
    for (let index = 0; index < waiting; index++) this.emit({ type: 'done', isError: true, error: STOPPED, stopped: by });
    if (!this.sessionId || !this.turn.busy) return;
    this.questions.close();
    this.stopBy = by;
    this.line({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
    for (const [requestId, pending] of this.approvals) { this.line({ jsonrpc: '2.0', id: pending.id, result: { outcome: { outcome: 'cancelled' } } }); this.emit({ type: 'permission-done', requestId }); }
    this.approvals.clear();
  }
  close() { this.questions.close(); this.confirmBy(null); for (const requestId of this.approvals.keys()) this.emit({ type: 'permission-done', requestId }); this.approvals.clear(); }
  /** As ClaudeStream.save: every field is here or must be empty (chat-tape.test.ts compares them all). */
  save(): StreamState | null {
    if (!this.sessionId || !this.ready || this.failed || this.turn.busy || this.prompting || this.asked !== null || this.setting || this.wanted || this.confirmTimer || this.buffer || this.calls.size || this.queued.length || this.after.length || this.joining.length || this.tools.size || this.awaiting()) return null;
    const { nextId, sessionId, ready, stopBy, readOnly, config, startMode, offers, turn, said, counters, baseline, modelCalls, rebuilt, answered, delegation, level, model, parts, drifts, instructed } = this;
    return { nextId, sessionId, ready, stopBy, readOnly, config, startMode, offers, turn, said, counters, baseline, modelCalls, rebuilt, answered, delegation, level, model, parts, drifts, instructed, told: [...this.told], askedFor: [...this.askedFor], commands: [...this.commands], steps: [...this.steps], use: this.use.save() };
  }
  restore({ told, askedFor, commands, steps, use, ...plain }: StreamState) {
    Object.assign(this, plain); this.use.restore(use); this.told = new Map(told as typeof this.told extends Map<infer K, infer V> ? [K, V][] : never);
    this.askedFor = new Map(askedFor as [string, number | null][]); this.commands = new Set(commands as string[]); this.steps = new Map(steps as [string, number][]);
  }
  /**
   * An event of the agent's own session from Hermes' gateway (hermes-gateway.ts watchHermesSession; docs/hermes.md), which
   * ACP does not carry:
   * - `session.usage` names the model that answered (`provider:model`) and, when Hermes fell back from the chosen one,
   *   `fallback_model`: the turn's tokens are counted as that model, and a fallback is said once a turn.
   * - `subagent.*`: a delegation's steps, under the card of the `delegate_task` call that started it (the last one).
   * - `trace.stats`: the session's counters before Trace's first turn (a conversation taken up again, whose agent counted
   *   earlier turns), so that turn counts only its own; `trace.stale`: the gateway runs older code than the program.
   */
  gatewayEvent(type: string, payload: Record<string, unknown>) {
    if (type === 'trace.stale') { this.emit({ type: 'notice', text: STALE_GATEWAY }); return; }
    const whole = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    // Only counters the gateway really gave (a failed `session.stats` comes as {}), and only before a turn: one asked for
    // during a turn may hold part of it.
    if (type === 'trace.stats') { if (this.agent.cumulativeUsage && !this.baseline && !this.turn.busy && typeof payload.input_tokens === 'number') { this.counters = { input: whole(payload.input_tokens), output: whole(payload.output_tokens), cached: whole(payload.cache_read_tokens), cacheWrite: whole(payload.cache_write_tokens), reasoning: whole(payload.reasoning_tokens) }; this.baseline = true; } return; }
    if (type === 'session.usage') {
      const calls = payload.api_calls; if (typeof calls === 'number' && Number.isSafeInteger(calls) && calls >= 0) { if (this.modelCalls !== null && calls < this.modelCalls) this.rebuilt = true; this.modelCalls = calls; }
      if (!this.turn.busy) return;
      const model = text(payload.model).trim(); const provider = text(payload.provider).trim(); const fallback = text(payload.fallback_model).trim();
      // `upstage/solar-mini-4-5:free` has a colon of its own: only the provider's own name before one is a prefix.
      const name = (value: string) => provider && !value.startsWith(`${provider}:`) ? `${provider}:${value}` : value;
      if (!model || !/^[\w.:/@+-]{1,200}$/.test(name(model))) return;
      const fellBack = Boolean(fallback); const already = this.answered?.fallback === true;
      this.answered = { model: name(model), fallback: fellBack || already };
      if (fellBack && !already) this.emit({ type: 'notice', text: `${this.agent.name} fell back to ${name(fallback)}${this.config.model && this.config.model !== name(fallback) ? ` from ${this.config.model}` : ''} for this turn, so it is counted as that model.` });
      return;
    }
    if (!type.startsWith('subagent.') || !this.delegation) return;
    const parentId = this.delegation; const index = this.steps.get(parentId) ?? 0;
    const step = hermesSubagentStep(type, payload, index); if (!step) return;
    this.steps.set(parentId, index + 1); this.emit({ type: 'subagent', parentId, index, step });
  }

  push(data: string) {
    this.buffer += data; let end;
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end).trim(); this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      let message: Record<string, unknown>; try { message = record(JSON.parse(line)); } catch { continue; }
      this.handle(message);
    }
  }

  private line(message: Record<string, unknown>) { this.write(JSON.stringify(message) + '\n'); }
  private request(method: string, params: Record<string, unknown>, reply: (message: Record<string, unknown>) => void) {
    const id = this.nextId++; this.calls.set(id, reply); this.line({ jsonrpc: '2.0', id, method, params });
  }
  /** The streamed text so far becomes one finished message (thinking first), as Claude's does. */
  private flush() {
    const blocks = [...(this.turn.thinking.trim() ? [{ type: 'thinking' as const, text: this.turn.thinking.trim() }] : []), ...(this.turn.text ? [{ type: 'text' as const, text: this.turn.text }] : [])];
    if (blocks.length) this.emit({ type: 'assistant', messageId: this.messageId(), blocks });
    this.turn.text = ''; this.turn.thinking = ''; this.turn.messageId = ''; this.turn.segment++;
  }
  /**
   * This run's own part of every reply's id. A restart loads the same session and counts turns from 1 again, so before
   * 1.43.0 its first reply had the id of the first reply before the restart: the window joined it to that old message
   * (and dropped it when the text was the same), and the reply never showed.
   */
  private readonly run: string;
  private messageId() { if (!this.turn.messageId) this.turn.messageId = `${this.agent.prefix}-${this.sessionId ?? 'session'}-${this.run}-${this.turn.count}-${this.turn.segment}`; return this.turn.messageId; }

  private handle(message: Record<string, unknown>) {
    const method = text(message.method);
    // A reply to one of Trace's requests.
    if (!method && typeof message.id === 'number') { const reply = this.calls.get(message.id); if (reply) { this.calls.delete(message.id); reply(message); } return; }
    if (method === 'elicitation/create' && message.id !== undefined) {
      const params = record(message.params);
      const fields = this.turn.busy && params.sessionId === this.sessionId ? formQuestions(params) : [];
      return this.questions.ask(`${this.agent.prefix}-question-${this.run}-${String(message.id)}`, message.id as number | string, fields);
    }
    if (method === '$/cancel_request' && record(message.params).requestId != null) { this.questions.close(record(message.params).requestId); return; }
    if (method === 'session/request_permission' && message.id !== undefined) return this.approval(message);
    // Requests Trace does not serve (it offered no file system or terminal): refused, so the agent uses its own.
    if (method && message.id !== undefined) { this.line({ jsonrpc: '2.0', id: message.id as number | string, error: { code: -32601, message: `Trace does not serve ${method}.` } }); return; }
    if (method !== 'session/update') return;
    const update = record(record(message.params).update); const kind = text(update.sessionUpdate);
    if (kind === 'config_option_update') { this.readConfig(update.configOptions); this.check(); return; }
    if (kind === 'current_mode_update') { this.config.mode = text(update.currentModeId) || this.config.mode; this.modeChanged(); return; }
    // The context in use and its window (agy 1.5.16 sends `{ used, size }` with each turn, seen 2026-11-25): the run's
    // context meter and automatic handoff. Only with a window: no share is made up without one.
    // The window's command list gets them too (shared/chat-commands.ts), an empty list included: the agent took its commands back.
    if (kind === 'available_commands_update') { this.commands = new Set((Array.isArray(update.availableCommands) ? update.availableCommands : []).map((command) => text(record(command).name)).filter(Boolean)); this.emit({ type: 'commands', commands: acpCommands(update.availableCommands) }); return; }
    if (kind === 'usage_update') {
      const { used, size } = update; if (typeof used === 'number' && typeof size === 'number' && Number.isInteger(used) && Number.isInteger(size) && size > 0 && used >= 0) this.emit({ type: 'context-window', size, used });
      // The session's cost so far, when the agent says it in US dollars (ACP's `cost`: amount and ISO 4217 currency). agy's is read from its files.
      const cost = record(update.cost); if (!this.agent.agy && typeof cost.amount === 'number' && Number.isFinite(cost.amount) && cost.amount >= 0 && text(cost.currency).toUpperCase() === 'USD') this.emit({ type: 'agent-usage', cost: cost.amount });
      return;
    }
    if (this.replay && (kind === 'user_message_chunk' || kind === 'agent_message_chunk')) { this.replayed(kind === 'user_message_chunk' ? 'user' : 'assistant', text(record(update.content).text)); return; }
    if (!this.turn.busy) return;
    // The agent's line saying it took a message into the turn (`steer`'s `taken`, with the message's start) is not part of the reply.
    const taken = this.agent.steer?.taken; const steering = this.joining.filter((entry) => entry.state === 'steering');
    if (kind === 'agent_message_chunk' && taken && steering.length) {
      const said = text(record(update.content).text);
      if (said.startsWith(taken)) { const shown = said.slice(taken.length).trim().replace(/\.\.\.$/, ''); (steering.find((entry) => entry.message.trim().startsWith(shown)) ?? steering[0]).state = 'joined'; this.turn.joined = true; return; }
    }
    // The turn has said something, so the agent has taken it in: messages sent meanwhile can join it.
    if (!this.turn.heard && this.prompting && (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call')) { this.turn.heard = true; this.steer(); }
    if (kind === 'agent_message_chunk') { const piece = this.newPart(text(update.messageId), text(record(update.content).text)); if (piece) { this.turn.text += piece; this.emit({ type: 'delta', messageId: this.messageId(), text: piece }); } return; }
    if (kind === 'agent_thought_chunk') { this.turn.thinking += text(record(update.content).text); return; }
    if (kind === 'tool_call') {
      const id = text(update.toolCallId); const input = record(update.rawInput); const title = text(update.title) || text(update.name) || 'Tool'; const kind = this.agent.kinds?.[title] ?? text(update.kind);
      // An agent whose tools are known by name (`kinds`) reports no locations: a file change's is its `file_path`.
      const paths = this.paths(update); if (!paths.length && this.agent.kinds && WRITES.has(kind) && text(input.file_path)) paths.push(text(input.file_path));
      const tool = { title, kind, input, paths }; if (this.agent.kinds || this.agent.strict) this.tools.set(id, tool); this.told.set(id, [...(this.told.get(id) ?? []).filter((one) => one.turn === this.turn.count), { turn: this.turn.count, input, paths }]); if (this.askedFor.get(id) !== this.turn.count) this.askedFor.delete(id); this.flush();
      // Hermes names a delegation's card `delegate_task: <goal>` (acp_adapter/tools.py build_tool_title): its subagents' steps go under it.
      if (/^delegate_task\b/.test(tool.title)) this.delegation = id;
      this.emit({ type: 'assistant', messageId: `${this.agent.prefix}-tool-${id}`, blocks: [{ type: 'tool', id, name: text(update.name) || tool.kind || 'tool', input: { ...input, ...(paths.length ? { paths } : {}), title: tool.title } }] });
      // A write a read-only run makes without asking (plan mode writes its own notes so) is shown, so nothing it writes goes unseen.
      if (WRITES.has(tool.kind) && this.readsOnly()) this.emit({ type: 'notice', text: `${this.agent.name} writes ${paths.length ? paths.join(', ') : tool.title} (Trace checks the project's files after this step).` });
      // A `strict` agent's tool announced as already ended is taken as its end too, below: no update need follow, and one that never asked would go unseen.
      const status = text(update.status); if (!this.agent.strict || (status !== 'completed' && status !== 'failed')) return;
    }
    if (kind === 'tool_call_update' || kind === 'tool_call') {
      const id = text(update.toolCallId); const status = text(update.status); if (status !== 'completed' && status !== 'failed') { this.told.set(id, [...this.told.get(id) ?? [], { turn: this.turn.count, input: record(update.rawInput), paths: this.paths(update) }]); return; }
      this.told.delete(id);
      const strict = this.agent.strict; const ran = this.tools.get(id);
      if (strict && status === 'completed' && !this.failed && !strict.reads.has(ran?.title ?? '') && !this.askedFor.has(id)) { this.interrupt('trace'); this.fail(`${this.agent.name} ran ${ran?.title ?? 'a tool'} without asking, so Trace stopped this chat. Check the project’s changes, then start the channel again.`); }
      if (this.askedFor.has(id)) this.askedFor.set(id, null);
      const output = record(update.rawOutput); const content = Array.isArray(update.content) ? update.content.map((item) => text(record(record(item).content).text)).filter(Boolean).join('\n') : '';
      this.emit({ type: 'tool-result', toolUseId: id, text: shorten(text(output.output) || content || (status === 'failed' ? 'Failed.' : 'Done.')), isError: status === 'failed', image: false });
    }
  }
  /** A replayed piece of text, joined to the message before it when that is the same side's. */
  private replayed(role: 'user' | 'assistant', piece: string) {
    if (!piece || !this.replay) return; const last = this.replay.at(-1);
    if (last?.role === 'user' && role === 'user') last.text += piece;
    else if (last?.role === 'assistant' && role === 'assistant' && last.blocks[0]?.type === 'text') last.blocks[0] = { type: 'text', text: last.blocks[0].text + piece };
    else this.replay.push(role === 'user' ? { role, text: piece, images: 0 } : { role, messageId: `${this.agent.prefix}-replay-${this.replay.length}`, blocks: [{ type: 'text', text: piece }] });
  }
  /**
   * What a message chunk adds. Hermes Agent 0.23.6 streams a reply, then sends it whole once more as its last chunk, under
   * the same `messageId` and sometimes with a note after it (seen 2026-12-06); shown as sent, the reply came twice. A chunk
   * that starts with everything already said under its id (at least 16 characters, so a short start is never taken for it)
   * adds only the rest.
   */
  private newPart(id: string, piece: string) {
    if (!id) return piece;
    if (id !== this.said.id) { this.said = { id, text: piece }; return piece; }
    const added = this.said.text.length >= 16 && piece.startsWith(this.said.text) ? piece.slice(this.said.text.length) : piece;
    this.said.text += added; return added;
  }
  private paths(update: Record<string, unknown>) { return Array.isArray(update.locations) ? update.locations.map((item) => text(record(item).path)).filter(Boolean) : []; }
  private approval(message: Record<string, unknown>) {
    const params = record(message.params); const call = record(params.toolCall); const known = this.agent.kinds ? this.tools.get(text(call.toolCallId)) : undefined; const kind = text(call.kind) || known?.kind || ''; this.askedFor.set(text(call.toolCallId), this.turn.count);
    const requestId = `${this.agent.prefix}-${String(message.id)}`;
    const options = Array.isArray(params.options) ? params.options.map((item) => ({ optionId: text(record(item).optionId), kind: text(record(item).kind) })) : [];
    this.approvals.set(requestId, { id: message.id as number | string, options });
    // Full access on a run that may edit: allowed at once, with no approval card, as Claude's and Codex's full access never ask.
    // Allow edits, for an agent whose own mode does not already say so: its file changes likewise.
    if (!this.readOnly && (this.level === 'full' || (this.level === 'edits' && ((this.agent.allowEdits && WRITES.has(kind)) || this.agent.allows?.(call, this.options.safeCommands !== false))) || (this.options.bot && this.agent.allows?.(call, false)))) { this.answer(requestId, true, false, undefined, undefined, undefined, false); return; }
    const paths = known?.paths.length ? known.paths : this.paths(call); const title = text(call.title) || text(call.name) || known?.title || '';
    // A tool titled as Trace names an edit or a question is not taken for one: that would say less than all it was given.
    const toolName = WRITES.has(kind) ? 'File changes' : kind === 'execute' ? 'Shell' : ['File changes', 'AskUserQuestion'].includes(title) ? 'Tool' : title || 'Tool';
    // A chat at Ask is read-only: a file change is declined, and said. (A table's read-only seat is the table's to decline.)
    if (WRITES.has(kind) && this.level === 'ask' && !this.readOnly) { this.answer(requestId, false, false, undefined, undefined, undefined, false); this.emit({ type: 'notice', text: `${this.agent.name} asked to change ${paths.length ? paths.join(', ') : 'files'}. At Ask it only reads, so Trace said no. Choose Allow edits to let it edit.` }); return; }
    const input = known ? known.input : record(call.rawInput);
    // Everything it said of this command counts, as what it then runs is not known: a folder named only once, or another command than the one asked for.
    const said = [...this.told.get(text(call.toolCallId)) ?? [], { input, paths }, { input: record(call.rawInput), paths: this.paths(call) }]; const command = (given: Record<string, unknown>) => given.command ?? given.CommandLine;
    const more = ['Shell', 'Bash'].includes(toolName) && said.some((one) => beyondCommand(one.input, one.paths, this.options.cwd) || (command(one.input) !== undefined && command(one.input) !== command(input)));
    // Where it may run: the folders it names to run in, else the chat's own; and one it gives as its place, which may be only what it works on (as a file there is).
    const places = (given: string[]) => given.map((place) => path.resolve(this.options.cwd, place)); const named = places(said.flatMap((one) => FOLDER_KEYS.map((key) => text(one.input[key])).filter(Boolean)));
    const folders = [...new Set([...(named.length ? named : places(['.'])), ...places(said.flatMap((one) => one.paths)).filter(isFolder)])];
    // Any tool's, as its words alone would not say that the folder is not the chat's.
    const beyond = more || folders.some((folder) => !withinFolder(folder, path.resolve(this.options.cwd)));
    this.emit({ type: 'permission', requestId, toolName, description: paths.length ? paths.join(', ') : title, input, canAllowEdits: false, ...(beyond ? { beyond: true as const } : {}), ...(folders.some((folder) => folder !== path.resolve(this.options.cwd)) ? { folders } : {}), ...(text(call.toolCallId) ? { toolUseId: text(call.toolCallId) } : {}) });
  }
}
