import { claudeFile, type FileRequest } from './file-request';
import { effortLabel } from '../../../shared/model-name';
import { ModelUse } from './model-use';
import { randomUUID } from 'node:crypto';
import { cleanTopic, TOPIC_ID } from './topic';
import { answersOf, cleanSuggestion, shortenText, SUBAGENT_SUMMARY_LIMIT, SUBAGENT_TEXT_LIMIT, TOOL_RESULT_LIMIT, toolSummary, type ChatBlock, type ChatEvent, type ChatImage, type ModelChange, type StopBy, type SubagentStep, STOPPED } from '../../../shared/chat';
import type { PermissionLevel } from '../../../shared/types';
import { CLAUDE_MODE } from '../cli/engine-adapter';
import { Lines, readLines } from './lines';
import { realTimers, type ChatTimers } from './chat-tape';
import { claudeCommands } from '../../../shared/chat-commands';

/**
 * The flags that run Claude Code in structured mode, answering its permission prompts here (see ClaudeStream).
 * `--replay-user-messages`: Claude echoes each message when it takes it in, so a message sent during a reply is known to
 * have joined that reply or to start the next one (ClaudeStream.waiting).
 */
export const CHAT_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--replay-user-messages'];

/** How long a held `done` waits, once the last background subagent has ended, for the result that would end the turn. */
const HELD_DONE_MS = 15000;
/** How long Stop, with no turn under way, waits for one to begin (a message waiting starts) before it ends the reply itself. */
const STOP_DONE_MS = 3000;
/**
 * How long Stop, with a turn under way, waits without a line of that turn before it ends the reply itself. Claude aborts
 * the request and its tools at once and sends the result 3 ms later (2.1.339, mid-Bash and mid-reply, checked 2026-12-10),
 * so this is only for a turn believed running that is not, never for a slow one.
 */
const STOP_QUIET_MS = 10000;
const text = (value: unknown) => typeof value === 'string' ? value : '';
/** Claude's suggestion to accept edits from now on: what offers "Allow edits". */
const acceptsEdits = (item: unknown) => (item as { mode?: unknown } | null)?.mode === 'acceptEdits';
/**
 * What "Allow edits" passes back: the accept-edits mode, and a folder outside the project added for this session only
 * (accept-edits mode covers only the working folders). Rules or folders saved to settings files are not what the person chose.
 */
const allowsEdits = (item: unknown) => { const entry = item as { type?: unknown; destination?: unknown } | null; return acceptsEdits(item) || (entry?.type === 'addDirectories' && entry.destination === 'session'); };
const shorten = (value: string, limit = TOOL_RESULT_LIMIT) => shortenText(value, limit);
/** A tool result's text parts, joined (its images are only counted). */
const resultText = (content: unknown) => (Array.isArray(content) ? content as { type?: string; text?: unknown }[] : [{ type: 'text', text: content }]).filter((part) => part?.type === 'text').map((part) => text(part.text)).join('\n');

/**
 * One chat run's conversation with Claude Code over stdin/stdout, one JSON object per line. Claude's messages become
 * ChatEvents; the window's messages and approvals become Claude's input. Approval requests arrive as
 * `control_request`/`can_use_tool` once the host has introduced itself (`initialize`), and are answered with a
 * `control_response` saying allow (with the input unchanged) or deny.
 */
/** What a chat run needs from the CLI's protocol, whichever CLI it is. */
export interface ChatStream {
  /** Host-only, while that exact one-shot request remains pending. */
  pendingFile?(requestId: string): FileRequest | undefined;
  start(): void; send(message: string, images: ChatImage[]): void;
  /** `answers`: an AskUserQuestion's answers (askedQuestions), including typed answers. */
  /** `reason`: what the person wrote instead of answering (Claude chats): the request is declined and Claude is told it. `by`: Trace declined it itself, for that reason. */
  answer(requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>, reason?: string, by?: 'trace'): boolean; close(): void; push(data: string): void;
  /** Stops the reply under way. `by`: who stopped it (the person when not said), which its `done` carries as `stopped`. */
  interrupt(by?: StopBy): void;
  /** A Round Table's reviewer reads but does not edit: Claude's plan mode, Codex's read-only sandbox. */
  setReadOnly(readOnly: boolean): void;
  /** What the agent may do without asking, from its next action (Claude) or next turn (Codex). */
  setPermissions(level: PermissionLevel): void;
  /** Another model or effort for the conversation that runs; taken, it says so with a `model` event, else with a notice. */
  setModel?(change: ModelChange): void;
  /** The level the person set for this channel (a Round Table's read-only seat keeps it, for what it may do without asking). */
  permissions(): PermissionLevel;
  /** Whether it waits for the person: an approval or a question not yet answered. A reply cut off then is not continued by itself. */
  awaiting?(): boolean;
  /** Whether the agent is in a turn, one it began by itself too (a command it left running ended). Claude chats only: no other begins one. */
  atWork?(): boolean;
  /** Set by PtyManager: the reply goes on, with no `done`, in another turn, for a message the turn before did not take in. Claude, Codex and Hermes chats; no other takes one during a reply. */
  onward?: () => void;
  /** Compacts the conversation as one turn, where the agent can (1.43.0): it ends with `done`, as a message's turn does. False: not now (Gemini before agy lists its command), and nothing was sent. */
  compact?(): void | boolean;
  /**
   * Ask as Claude's default mode, whatever mode the person's own settings start Claude in (a turn from Discord, docs/bots.md
   * section 19). Claude refusing that change stops the turn, with STRICT_REFUSED as a notice. Codex is read-only then,
   * and Gemini's Ask is always plan mode; an added agent's chat has none, so it is sent no such turn.
   */
  strictAsk?(on: boolean): void;
  /**
   * Ask really asks, whatever the person's own settings start the agent in: a bot's chat or task, and any turn held at Ask
   * for a routine (docs/bots.md section 7). Only what Ask means: unlike strictAsk, a lead may still answer file requests.
   * Claude and Codex chats; Gemini only reads at Ask, and another agent has its own Ask.
   */
  realAsk?(on: boolean): void;
  /** Asks what the chat is about (topic.ts), under an id of the caller's that starts with TOPIC_ID; the answer is a `title`. Claude chats only. */
  title?(id: string, context: string): void;
  /** Its state as plain values, for a checkpoint (chat-tape.ts); null while anything is under way that only a replay can rebuild. A chat kept in the runner only (Claude Code's, Codex's, a Gemini CLI bot's). */
  save?(): StreamState | null;
  /** Puts back what `save` gave, into a stream just built as the first one was. */
  restore?(state: StreamState): void;
}
export type StreamState = Record<string, unknown>;
/** The notice a chat gives when Claude refused a lowering sent during a turn from Discord (Ask's default mode, or accept edits): that turn is stopped. */
export const STRICT_REFUSED = 'Claude did not lower its permissions for this turn, so Trace stopped the turn.';

/** Claude's limit windows (rate_limit_event's rateLimitType), as a person says them. */
const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly', seven_day_opus: 'weekly Opus', seven_day_sonnet: 'weekly Sonnet' };
/** When a limit resets, on this computer's clock: the time today, or the day and time. */
export function resetTime(epochSeconds: number, now = new Date()) {
  const at = new Date(epochSeconds * 1000); const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === now.toDateString() ? `at ${time} today` : `on ${at.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`;
}
/**
 * What a chat says about Claude's usage limit, from the rate_limit_event Claude Code sends with each reply (2.1.335:
 * status allowed, allowed_warning or rejected; resetsAt in seconds; unifiedWindows[type].utilization 0 to 1), as T3 Code
 * does: a reached limit names its window and reset time, a warning how much is used. Nothing while it is allowed.
 * `key`: the same warning or limit is said once per reset.
 */
export function limitNotice(info: unknown, now = new Date()): { key: string; text: string } | null {
  const limit = info as { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown; unifiedWindows?: Record<string, { utilization?: unknown }> } | null;
  if (!limit || (limit.status !== 'rejected' && limit.status !== 'allowed_warning')) return null;
  const type = text(limit.rateLimitType); const name = LIMIT_NAME[type] ?? (type.replace(/_/g, ' ') || 'usage');
  const resets = typeof limit.resetsAt === 'number' && limit.resetsAt > 0 ? ` It resets ${resetTime(limit.resetsAt, now)}.` : '';
  const key = `${limit.status}:${type}:${typeof limit.resetsAt === 'number' ? limit.resetsAt : ''}`;
  if (limit.status === 'rejected') return { key, text: `Claude has reached its ${name} usage limit, so it cannot reply until then.${resets || ' Try again later.'}` };
  const used = limit.unifiedWindows?.[type]?.utilization; const share = typeof used === 'number' && used > 0 && used <= 1 ? ` ${Math.round(used * 100)}% of` : '';
  return { key, text: `Claude has used${share || ' most of'} its ${name} usage limit.${resets}` };
}

/** How a reply ends, when Trace ends it rather than its result (watch). */
type Ending = { isError: boolean; error: string | null; stopped?: StopBy };

export class ClaudeStream implements ChatStream {
  private lines = new Lines();
  pendingFile(id: string) { return this.strict || this.readOnly ? undefined : this.pending.get(id)?.file; }
  private pending = new Map<string, { file?: FileRequest; input: Record<string, unknown>; suggestions: unknown[] }>();
  /** The permission mode the person's settings started Claude in (from its init message): the mode for `ask`. */
  private ownMode = 'default'; private readOnly = false;
  /** The model this chat runs, from its init message: whose context window counts. */
  private model = '';
  /**
   * Mode changes sent, with the level in effect before each and their order, so Claude refusing one puts that level
   * back, but only if nothing was sent after it (a later change, already accepted or not, stands).
   */
  private modeRequests = new Map<string, { previous: PermissionLevel; seq: number; strict?: boolean }>(); private modeSeq = 0;
  /** Claude repeats its init with every turn, carrying the mode then in force: after Trace changed the mode, that is no longer the person's own. */
  /** Usage-limit notices already shown (limitNotice's key): each window's warning and its reset once. */
  private limitsSaid = new Set<string>();
  /** Whether this reply already said Claude's API is retrying: once per reply, until its result. */
  private retrySaid = false;
  private modeChanged = false;
  /** Whether a start at Auto has been checked against the mode Claude names in its first init. */
  private autoSaid = false;
  /** `ids`: where its request and message ids come from (random); a replay gives the same ones (runner step 2, docs/plans/runner-chat-channels.md). `timers`: its timer for a held reply's end, which a replay fires where the first run did (chat-tape.ts). */
  constructor(private write: (line: string) => void, private emit: (event: ChatEvent) => void, private level: PermissionLevel = 'ask', private readonly launchLevel: PermissionLevel = level, private readonly ids: () => string = randomUUID, private readonly timers: ChatTimers = realTimers, private readonly showEffort = false, effort?: string) { this.use.is({ effort }); }
  /** Ask means the person's own mode, or Claude's default mode while strictAsk or realAsk holds. */
  private strict = false; private asking = false;
  /** Claude refused to ask and has not agreed since: it is still in a mode that may act unasked, so each message asks it again first, and a turn begun meanwhile is stopped. */
  private refused = false;
  private mustAsk() { return !this.readOnly && (this.strict || this.asking && this.level === 'ask'); }
  private mode() { return this.level === 'ask' ? this.strict || this.asking ? 'default' : this.ownMode : CLAUDE_MODE[this.level]; }
  /** Any change sent while strictAsk holds (Ask's default mode, or a lowering to accept edits), and Ask's default mode under realAsk, is marked: refused, it stops the turn. */
  private setMode(mode: string, previous: PermissionLevel = this.level) { this.modeChanged = true; const id = this.ids(); this.modeRequests.set(id, { previous, seq: ++this.modeSeq, strict: this.strict || this.asking && mode === 'default' }); this.line({ type: 'control_request', request_id: id, request: { subtype: 'set_permission_mode', mode } }); }
  /** Whether Claude's init has come: before it, the person's own mode is not known yet. */
  private initSeen = false;
  /**
   * Sent when it may change the mode: at Ask, not read-only, with the person's own mode not Claude's default, or not known
   * yet. A fresh chat's init comes only after its first message, so a strict first turn sends default unasked; the
   * person's own mode is then never learned for that chat (a mode was set before its init), so its Ask stays Claude's
   * default until the chat restarts: stricter, never looser.
   */
  strictAsk(on: boolean) { this.holdAsk(on, this.asking); }
  realAsk(on: boolean) { this.holdAsk(this.strict, on); }
  private holdAsk(strict: boolean, asking: boolean) {
    const before = this.mode(); const held = this.strict || this.asking; this.strict = strict; this.asking = asking;
    if (this.level === 'ask' && !this.readOnly && ((strict || asking) && !held && !this.initSeen || this.mode() !== before)) this.setMode(this.mode());
  }

  /** A Round Table reviewer's plan mode wins over the channel's permissions until it drives again. */
  setReadOnly(readOnly: boolean) {
    if (readOnly === this.readOnly) return; this.readOnly = readOnly;
    this.setMode(readOnly ? 'plan' : this.mode());
  }
  permissions() { return this.level; }
  awaiting() { return this.pending.size > 0; }
  /**
   * Requests Claude still waits on as a reply ends: a background subagent's approval outlives the turn that started it
   * (T3 Code's "work outliving a turn"), so the window keeps its card answerable rather than closing it.
   */
  private stillOpen() { return this.pending.size ? { open: [...this.pending.keys()] } : {}; }
  setPermissions(level: PermissionLevel) {
    if (level === this.level) return; const previous = this.level; this.level = level;
    if (!this.readOnly) this.setMode(this.mode(), previous);
  }

  /** Says hello; Claude then sends approval requests here instead of refusing them, and answers with the commands it runs (`initialize`'s id kept for that). */
  start() { this.initialize = this.ids(); this.line({ type: 'control_request', request_id: this.initialize, request: { subtype: 'initialize', hooks: null } }); }
  private initialize = '';
  /**
   * Changes of model and effort sent and not yet answered. Checked with 2.1.358 (2026-12-25): both apply to this process
   * alone (the person's settings file is left as it was) and `--effort` does not hold the second back. Sent during a reply,
   * a model holds from the next request, an effort only from the next message (measured 2026-12-27: the reply's tokens stayed those of the old level). A model it does not know is refused, and the one before it stays.
   */
  private choices = new Map<string, ModelChange>();
  private use = new ModelUse();
  /** Said as the reply, or the step of it, that runs on another model or effort begins. */
  private using(now: { model?: string; effort?: string }) { const said = this.use.begins(now.model === '<synthetic>' ? { ...now, model: '' } : now); if (said) this.emit({ type: 'notice', text: said }); }
  setModel({ model, effort }: ModelChange) {
    const ask = (request: Record<string, unknown>, change: ModelChange) => { const id = this.ids(); this.choices.set(id, change); this.line({ type: 'control_request', request_id: id, request }); };
    if (model) ask({ subtype: 'set_model', model }, { model });
    if (effort !== undefined) ask({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } }, { effort });
  }
  private requestedEffort?: string;
  private sessionEffort?: string;
  private settings?: { id: string; conversationId: string };
  /** Claude Code reports the applied effort separately. Never forward its settings to the renderer. */
  private ready(message: Record<string, unknown>) {
    const conversationId = text(message.session_id);
    this.emit({ type: 'ready', conversationId, model: this.model || null, ...(this.sessionEffort ? { effort: this.sessionEffort } : {}) });
    if (!this.showEffort || !conversationId || typeof message.per_turn_effort_active !== 'boolean') return;
    this.settings = { id: this.ids(), conversationId };
    this.line({ type: 'control_request', request_id: this.settings.id, request: { subtype: 'get_settings' } });
  }
  /** The slash commands Claude lists (shared/chat-commands.ts), for the window's list; none when it lists none. */
  private commands(list: unknown) { const commands = claudeCommands(list); if (commands.length) this.emit({ type: 'commands', commands }); }
  /**
   * Replies Trace has asked for and not yet seen end. While it is 0, a turn that ends is one Claude started by itself
   * (a background task of its own finished): its end is `settled`, for the display only.
   */
  private owed = 0;
  /**
   * Messages sent that Claude has not yet taken in (by the uuid Trace gave each; Claude echoes it, CHAT_ARGS). Claude Code
   * 2.1.335 (checked 2026-12-03): a message sent during a reply joins that reply when Claude next reads its input (one
   * result answers both), or, sent as the reply ends, starts a reply of its own. A result while one still waits is not the
   * end: Trace's reply goes on until the message after it is answered. Stop does not drop one either: Claude answers it next.
   */
  private waiting = new Set<string>();
  /** Whether Claude echoes Trace's messages at all (it does from its first reply): until it has, a result ends the reply, as before 1.56.0. */
  private echoes = false;
  /** A message sent and not yet taken in, from a Claude known to echo them. */
  private queued() { return this.echoes && this.waiting.size > 0; }
  /**
   * The watch, for a reply Claude has nothing more under way for. Claude Code 2.1.339 once took a message in mid-turn
   * (absorbed_mid_turn, 2026-12-10) with no sign Trace read, and every later reply stayed "working". The rule:
   * - Any result that leaves Trace's reply owed starts it (a notification's too), unless that result is held for a
   *   running subagent (hold() has that).
   * - A line only a turn under way sends (`working`) or a message sent stops it; that turn's own result starts it again.
   *   Other lines leave it alone: Claude sends some while idle (a `status` answering a mode change, checked 2026-12-10).
   * - Gone off after HELD_DONE_MS, it ends the reply: Claude, idle that long, would have started any message still
   *   waiting. 2.1.339 marks one started 2 ms after the result before it, compacting or not (checked 2026-12-10). A
   *   message Claude starts later than that is answered after the reply ended, with a done of its own (accepted). So is a
   *   turn that ignores Stop for STOP_QUIET_MS and then sends its result: a message waiting behind it gets a second done.
   * - Stop always ends the reply (see interrupt): Stop's watch.
   */
  private lost: unknown = null;
  /** Whether the watch is Stop's (`watch`'s `stop`): an approval left open does not put it off. */
  private stopping = false;
  private watch(end: Ending | null, stop = false, ms = stop ? STOP_DONE_MS : HELD_DONE_MS) {
    this.timers.clear(this.lost); this.stopping = !!end && stop;
    this.lost = end ? this.timers.set(() => { this.lost = null; this.stopping = false; if (this.pending.size && !stop) this.watch(end); else { this.finish(end.isError, end.error, end.stopped); this.stopEnded = stop; } }, ms, 'watch') : null;
  }
  /**
   * How the owed reply ends if the watch ends it: the first error of Trace's turns since the last message sent (a
   * notification's success does not undo it). A message sent clears it, since that error was said as a notice already, as
   * the end of a message that starts its own reply says only how that reply went. Every end of the reply clears it.
   */
  private ending: Ending | null = null;
  /** A turn begins: a message started (`command_lifecycle`), or its `init`. Its result follows. */
  private begins(message: Record<string, unknown>) { return (message.type === 'command_lifecycle' && message.state === 'started') || (message.type === 'system' && message.subtype === 'init'); }
  /** Lines only a turn under way sends (not a background subagent's): its words, tools and approvals, or its start. */
  private working(message: Record<string, unknown>) {
    const type = message.type; if (text(message.parent_tool_use_id)) return false;
    return type === 'assistant' || type === 'stream_event' || type === 'user' || (type === 'control_request' && (message.request as { subtype?: unknown } | undefined)?.subtype === 'can_use_tool') || this.begins(message);
  }
  /** A turn is under way, Trace's or one Claude started itself: from its first line, before anything of it is shown, to its result. */
  private running = false;
  atWork() { return this.running || this.agents > 0; }
  onward?: () => void;
  /** Stop ended the reply itself (its watch went off): a result that still comes for the stopped turn ends nothing more. */
  private stopEnded = false;
  /** Ends Trace's reply: nothing is owed or waiting any more. */
  private finish(isError: boolean, error: string | null, stopped?: StopBy) {
    this.stopped = false; this.stopNotice = false; this.release(false); this.watch(null); this.ending = null; this.owed = 0; this.waiting.clear();
    this.emit({ type: 'done', isError, error, ...this.stillOpen(), ...(stopped ? { stopped } : {}) });
  }
  /** How a reply Stop ended ends: Stopped, saying who stopped it. */
  private stopEnd(): Ending { return { isError: true, error: STOPPED, stopped: this.stopBy }; }
  /** Claude Code takes /compact as a message in this mode too (seen with 2.1.332: a compact_boundary, then its result). */
  compact() { this.send('/compact', []); }
  send(message: string, images: ChatImage[]) {
    const level = /^\/effort\s+(low|medium|high|xhigh|max|auto)$/i.exec(message.trim())?.[1];
    if (level && !images.length) this.requestedEffort = level.toLowerCase();
    // The turn is over, or stopped, and only its reply's end is awaited: this message starts the next one.
    if (this.held || this.lost) this.onward?.();
    // Stop ended the reply itself just now: the stopped turn's result may still come, and say Stopped (stopNotice). A Stop
    // while nothing was owed stopped no reply of Trace's: it is not carried into the next one (1.72 review).
    this.watch(null); this.ending = null; this.stopNotice ||= (this.stopped && this.owed > 0) || this.stopEnded; this.stopEnded = false; this.stopped = false; if (this.refused && this.mustAsk()) this.setMode(this.mode()); this.owed++; const uuid = this.ids(); this.waiting.add(uuid);
    const content = [...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })), ...(message ? [{ type: 'text', text: message }] : [])];
    this.line({ type: 'user', uuid, message: { role: 'user', content } });
  }
  answer(requestId: string, allow: boolean, allowEdits = false, answers?: Record<string, string>, reason?: string, by?: 'trace') {
    const request = this.pending.get(requestId); if (!request) return false;
    this.pending.delete(requestId);
    // Questions are answered in the input Claude gets back (askedQuestions); allowed without them, Claude is told nobody answered.
    const response = allow
      ? { behavior: 'allow', updatedInput: answers ? { ...request.input, answers } : request.input, ...(allowEdits && request.suggestions.some(acceptsEdits) ? { updatedPermissions: request.suggestions.filter(allowsEdits) } : {}) }
      : { behavior: 'deny', message: reason && by ? `Trace declined this. ${reason}` : reason ? `The person declined this in Trace and wrote instead: ${reason}` : 'The person declined this in Trace.' };
    this.line({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    // The answers go with it, so a window that did not answer (the phone, another computer) shows what was chosen.
    const chosen = allow ? answersOf(answers) : undefined; this.emit({ type: 'permission-done', requestId, ...(chosen ? { answers: chosen } : {}) });
    return true;
  }
  /**
   * Stop while a turn's end is held for a background subagent ends the turn now: Claude may send no further result. Stop
   * never leaves a reply owed for good. With a turn under way, its result ends the reply, or STOP_QUIET_MS without a line
   * of it does. With none (the watch runs, or a held turn with a message still waiting), the reply ends STOP_DONE_MS later.
   * Either way as Stopped, unless a turn begins meanwhile (a message waiting starts): its result decides.
   */
  interrupt(by: StopBy = 'you') {
    const idle = (this.lost !== null && !this.stopping) || this.held; this.stopped = true; this.stopBy = by; this.control({ subtype: 'interrupt' }); this.release(true);
    // Pressed again while Stop's watch runs, it keeps that one; once a turn began since, it watches that turn.
    if (this.owed > 0 && !this.stopping) this.watch(this.stopEnd(), true, idle ? STOP_DONE_MS : STOP_QUIET_MS);
  }
  /** Requests still waiting when the run ends are closed in the window. */
  close() { this.release(false); this.watch(null); this.ending = null; this.owed = 0; this.waiting.clear(); for (const requestId of this.pending.keys()) this.emit({ type: 'permission-done', requestId }); this.pending.clear(); }

  /**
   * Every field that outlives a turn is here or must be empty (chat-tape.test.ts compares them all): a new one is
   * added to one of the two, and a changed meaning raises CHECKPOINT_VERSION (chat-tape.ts).
   */
  save(): StreamState | null {
    if (!this.initSeen || this.owed || this.waiting.size || this.pending.size || this.modeRequests.size || this.choices.size || this.settings || this.agents || this.held || this.timer || this.lost || this.ending) return null;
    const { ownMode, readOnly, model, modeSeq, retrySaid, modeChanged, autoSaid, level, strict, asking, refused, initSeen, initialize, requestedEffort, sessionEffort, echoes, stopEnded, stopped, stopBy, stopNotice, streaming, running } = this;
    return { ownMode, readOnly, model, modeSeq, retrySaid, modeChanged, autoSaid, level, strict, asking, refused, initSeen, initialize, requestedEffort, sessionEffort, echoes, stopEnded, stopped, stopBy, stopNotice, streaming, running, use: this.use.save(), limitsSaid: [...this.limitsSaid], subagentSteps: [...this.subagentSteps] };
  }
  restore({ limitsSaid, subagentSteps, use, ...plain }: StreamState) { Object.assign(this, plain); this.use.is({ model: this.model }); this.use.restore(use); this.limitsSaid = new Set(limitsSaid as string[]); this.subagentSteps = new Map(subagentSteps as [string, number][]); }

  /** Output from Claude: complete lines are parsed, a partial line waits for the rest. */
  push(data: string) { readLines(this.lines, data, 'Claude Code', this.emit, (message) => this.read(message)); }

  private line(value: unknown) { this.write(JSON.stringify(value) + '\n'); }
  title(id: string, context: string) { this.line({ type: 'control_request', request_id: id, request: { subtype: 'generate_session_title', description: context, persist: false } }); }
  private control(request: Record<string, unknown>) { this.line({ type: 'control_request', request_id: this.ids(), request }); }

  private read(message: Record<string, unknown>) {
    const type = message.type;
    // A turn beginning ends the stopped turn's notice and Stop's own end of it: any result of the stopped turn came before.
    // With nothing owed, so does a Stop pressed before it: a turn Claude started itself decides by its result, and a real
    // error in it says its own words. With a reply owed, the turn beginning may be the one Stop was pressed for (its init
    // can come after Stop).
    if (message.type === 'result') this.running = false; else if (this.working(message)) this.running = true;
    const begun = this.begins(message); if (begun) { this.stopNotice = false; this.stopEnded = false; if (this.owed === 0) this.stopped = false; }
    // Stop's watch: a turn beginning gives way to it; a line of the turn under way waits on (STOP_QUIET_MS from it).
    if (this.lost && this.stopping) { if (this.begins(message)) this.watch(null); else if (this.working(message)) this.watch(this.stopEnd(), true, STOP_QUIET_MS); }
    else if (this.lost && this.working(message)) this.watch(null);
    // A message already waiting when Claude refused to ask, or a turn Claude starts by itself: stopped too, unless Claude is being asked again (its answer decides).
    if (begun && this.refused && this.mustAsk() && !this.modeRequests.size) { if (!this.stopped) this.emit({ type: 'notice', text: STRICT_REFUSED }); this.interrupt('trace'); }
    // A subagent's messages carry its Agent call's id (the main agent's carry null): not the agent's own words, but its
    // subagent's steps, shown under that call's card. The Agent call and its result are the main agent's.
    if ((type === 'assistant' || type === 'user' || type === 'stream_event') && text(message.parent_tool_use_id)) { this.subagent(text(message.parent_tool_use_id), message); return; }
    if (type === 'control_response') {
      const named = message.response as { subtype?: string; request_id?: unknown; response?: { title?: unknown } } | undefined;
      if (text(named?.request_id).startsWith(TOPIC_ID)) { const title = named?.subtype === 'success' ? cleanTopic(named.response?.title) : null; if (title) this.emit({ type: 'title', text: title }); return; }
      const response = message.response as { subtype?: string; request_id?: unknown; error?: unknown; response?: { commands?: unknown; applied?: { effort?: unknown } } } | undefined; const id = text(response?.request_id);
      if (id && id === this.initialize) { if (response?.subtype === 'success') this.commands(response.response?.commands); return; }
      if (this.settings && id === this.settings.id) {
        const { conversationId } = this.settings; this.settings = undefined;
        const effort = response?.subtype === 'success' ? effortLabel(response.response?.applied?.effort) : '';
        // What this reply runs on, so an effort changed and changed back to it is not said to begin.
        if (effort) { this.use.is({ effort: response!.response!.applied!.effort }); this.emit({ type: 'ready', conversationId, model: this.model || null, effort }); }
        return;
      }
      const chosen = this.choices.get(id);
      if (chosen) {
        this.choices.delete(id);
        if (response?.subtype === 'error') { this.emit({ type: 'notice', text: `Claude did not change its ${chosen.model ? 'model' : 'effort'}: ${text(response.error) || 'it refused'}.` }); return; }
        // An effort set with /effort is no longer the one in effect.
        if (chosen.effort !== undefined) this.sessionEffort = effortLabel(chosen.effort);
        this.use.choose(chosen); this.emit({ type: 'model', ...chosen, ...(chosen.effort !== undefined && this.owed > 0 ? { next: true } : {}) }); return;
      }
      const sent = this.modeRequests.get(id); if (!sent) return; this.modeRequests.delete(id);
      if (response?.subtype !== 'error') { if (sent.seq === this.modeSeq) this.refused = false; return; }
      // Refused while a turn from Discord, or a bot at Ask, needs it to ask: that turn does not go on at the person's own mode.
      if (sent.strict && (this.strict || this.asking && this.level === 'ask')) { this.refused = true; this.emit({ type: 'notice', text: STRICT_REFUSED }); this.interrupt('trace'); return; }
      this.emit({ type: 'notice', text: `Claude did not change its permissions: ${text(response.error) || 'it refused'}.` });
      // Only a refused change of level (not a reviewer's plan mode) is undone, and only if it was the last one sent:
      // a later change, whether its answer came already or not, is what the person chose since.
      if (sent.seq === this.modeSeq && sent.previous !== this.level) { this.level = sent.previous; this.emit({ type: 'permissions', level: sent.previous }); }
      return;
    }
    // Started with the person's own settings (no mode flag): that mode is what Ask returns to.
    if (type === 'system' && message.subtype === 'init') { this.initSeen = true; this.model = text(message.model); this.using({ model: this.model, effort: this.sessionEffort }); if (this.launchLevel === 'ask' && !this.modeChanged && text(message.permissionMode) && text(message.permissionMode) !== 'plan') this.ownMode = text(message.permissionMode);
      // Started at Auto, Claude names the mode it took: its settings (or the model) can turn Auto off, and then it asks as usual.
      if (this.launchLevel === 'auto' && !this.modeChanged && !this.autoSaid && text(message.permissionMode)) { this.autoSaid = true; if (text(message.permissionMode) !== 'auto') this.emit({ type: 'notice', text: `Claude did not start in Auto mode (it is in ${text(message.permissionMode)} mode): Claude’s own settings or this model leave Auto off, so it asks as usual.` }); } this.ready(message); return; }
    // The whole list again once it changed (2.1.339: an MCP server's prompts arriving after the start).
    if (type === 'system' && message.subtype === 'commands_changed') { this.commands(message.commands); return; }
    // 2.1.339 says where each message is (`command_uuid`; state queued, started, completed, or cancelled by Stop). Started
    // (`begins`), completed or cancelled, it is taken in, as its echo says, or never will be. Queued is not taken in yet.
    if (type === 'command_lifecycle') { if (message.state === 'started' || message.state === 'completed' || message.state === 'cancelled') this.waiting.delete(text(message.command_uuid)); return; }
    if (type === 'system' && message.subtype === 'background_tasks_changed') {
      // Only subagents hold a turn open: a background shell command may run for ever.
      this.agents = (Array.isArray(message.tasks) ? message.tasks as { task_type?: unknown }[] : []).filter((task) => task?.task_type === 'local_agent').length;
      if (this.agents > 0) { this.timers.clear(this.timer); this.timer = null; }
      // The result that ended the turn may never be followed by another: emit the held done after a grace period.
      else if (this.held && !this.timer) this.hold();
      return;
    }
    // Claude at work on the turn that brings that result (writing, a tool, an approval asked): the grace period starts
    // again, so a follow-up longer than it is not ended in the middle (and a hierarchy step not cut off).
    if (this.timer && (type === 'assistant' || type === 'stream_event' || type === 'user' || type === 'control_request')) this.hold();
    // Claude Code's predicted next message (--prompt-suggestions; 2.1.337 sends `{ type, suggestion, uuid, session_id,
    // written_at }` about a second after the result, from the second reply on). One that comes after a message was sent is stale.
    if (type === 'prompt_suggestion') { const suggestion = cleanSuggestion(message.suggestion); if (suggestion && this.owed === 0) this.emit({ type: 'suggestion', text: suggestion }); return; }
    if (type === 'rate_limit_event') { const said = limitNotice(message.rate_limit_info); if (said && !this.limitsSaid.has(said.key)) { this.limitsSaid.add(said.key); this.emit({ type: 'notice', text: said.text }); } return; }
    if (type === 'system' && message.subtype === 'permission_denied') { this.emit({ type: 'notice', text: text(message.message) || `${text(message.tool_name)} was not allowed.` }); return; }
    // Said once a reply: Claude Code sends one for every retry (2.1.337: attempt, max_retries, retry_delay_ms, error_status), which filled the chat in an outage.
    if (type === 'system' && message.subtype === 'api_retry') { if (!this.retrySaid) { this.retrySaid = true; const most = message.max_retries; this.emit({ type: 'notice', text: `Claude’s API was busy; retrying${typeof most === 'number' && most > 0 ? ` (up to ${most} times)` : ''}.` }); } return; }
    if (type === 'stream_event') {
      const event = message.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      const id = text((message as { message_id?: unknown }).message_id) || text((message.event as { message?: { id?: unknown } } | undefined)?.message?.id);
      if (event?.type === 'message_start') { const begun = (event as { message?: { id?: unknown; model?: unknown } }).message; this.streaming = text(begun?.id) || this.ids(); this.using({ model: text(begun?.model) }); }
      if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) this.emit({ type: 'delta', messageId: id || this.streaming || 'streaming', text: event.delta.text });
      return;
    }
    if (type === 'assistant') {
      const body = message.message as { id?: unknown; model?: unknown; content?: unknown[] } | undefined; this.using({ model: text(body?.model) });
      const blocks: ChatBlock[] = [];
      for (const raw of body?.content ?? []) {
        const block = raw as { type?: string; text?: unknown; thinking?: unknown; id?: unknown; name?: unknown; input?: unknown };
        if (block.type === 'text' && text(block.text)) blocks.push({ type: 'text', text: text(block.text) });
        else if (block.type === 'thinking' && text(block.thinking)) blocks.push({ type: 'thinking', text: text(block.thinking) });
        else if (block.type === 'tool_use') blocks.push({ type: 'tool', id: text(block.id), name: text(block.name), input: (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown> });
      }
      if (blocks.length) this.emit({ type: 'assistant', messageId: text(body?.id) || this.ids(), blocks });
      return;
    }
    if (type === 'user') {
      // A message of Trace's, echoed as Claude takes it in: it is part of the reply under way.
      if (message.isReplay === true) { this.echoes = true; this.waiting.delete(text(message.uuid)); return; }
      // Tool results come back to Claude as user messages; the person's own messages are not echoed.
      for (const raw of ((message.message as { content?: unknown[] } | undefined)?.content ?? [])) {
        const block = raw as { type?: string; tool_use_id?: unknown; content?: unknown; is_error?: unknown };
        if (block.type !== 'tool_result') continue;
        const parts = Array.isArray(block.content) ? block.content as { type?: string; text?: unknown }[] : [{ type: 'text', text: block.content }];
        this.emit({ type: 'tool-result', toolUseId: text(block.tool_use_id), text: shorten(parts.filter((part) => part.type === 'text').map((part) => text(part.text)).join('\n')), isError: block.is_error === true, image: parts.some((part) => part.type === 'image') });
      }
      return;
    }
    if (type === 'control_request') {
      const request = message.request as { subtype?: string; tool_name?: unknown; display_name?: unknown; description?: unknown; input?: unknown; permission_suggestions?: unknown; tool_use_id?: unknown } | undefined;
      const requestId = text(message.request_id);
      if (request?.subtype === 'can_use_tool' && requestId) {
        const input = (request.input && typeof request.input === 'object' ? request.input : {}) as Record<string, unknown>;
        const suggestions = Array.isArray(request.permission_suggestions) ? request.permission_suggestions : [];
        this.pending.set(requestId, { input, suggestions, file: claudeFile(request.tool_name, request.input) });
        const shown = text(request.display_name) || text(request.tool_name); const tool = text(request.tool_name);
        this.emit({ type: 'permission', requestId, toolName: shown, description: text(request.description), input, canAllowEdits: suggestions.some(acceptsEdits), ...(tool && tool !== shown ? { tool } : {}), ...(text(request.tool_use_id) ? { toolUseId: text(request.tool_use_id) } : {}) });
      } else if (requestId) {
        // Requests the host does not handle are answered, so Claude does not wait on them.
        this.line({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: `Trace does not handle ${request?.subtype ?? 'this request'}.` } });
      }
      return;
    }
    if (type === 'control_cancel_request') {
      // Claude withdrew an approval it asked for (the turn was interrupted, or it moved on): close its card.
      const requestId = text(message.request_id); if (this.pending.delete(requestId)) this.emit({ type: 'permission-done', requestId });
      return;
    }
    if (type === 'result') {
      this.retrySaid = false;
      // The context window of the model this chat runs (its init message named it); subagents' models are not it.
      const usage = message.modelUsage && typeof message.modelUsage === 'object' ? message.modelUsage as Record<string, { contextWindow?: unknown }> : {};
      const own = usage[this.model] ?? (Object.keys(usage).length === 1 ? Object.values(usage)[0] : undefined);
      if (own && typeof own.contextWindow === 'number' && own.contextWindow > 0) this.emit({ type: 'context-window', size: own.contextWindow });
      const isError = message.is_error === true || (typeof message.subtype === 'string' && message.subtype.startsWith('error'));
      // A kept chat cannot request settings because its output is journaled. Use only Claude's own command acknowledgement.
      if (this.requestedEffort && (message.origin as { kind?: unknown } | undefined)?.kind !== 'task-notification') {
        const requested = this.requestedEffort; this.requestedEffort = undefined;
        const confirmed = /^(?:Set effort level to|Effort level set to) ([a-z]+)(?: \(this session only\))?(?::|$)/i.exec(text(message.result))?.[1].toLowerCase();
        if (!isError && !this.stopped && confirmed === requested && text(message.session_id)) {
          this.settings = undefined;
          this.sessionEffort = effortLabel(requested);
          this.emit({ type: 'ready', conversationId: text(message.session_id), model: this.model || null, effort: this.sessionEffort });
        }
      }
      // The messages this result answered (2.1.339 lists them) were taken in, echoed or not.
      if (Array.isArray(message.user_message_uuids)) for (const uuid of message.user_message_uuids) this.waiting.delete(text(uuid));
      // Whatever this turn's end means for the reply, one still waiting is answered in a later turn.
      if (this.waiting.size) this.onward?.();
      const notified = (message.origin as { kind?: unknown } | undefined)?.kind === 'task-notification';
      // The result of a turn Stop already ended (it came late): nothing more ends, the display is told it settled.
      if (this.stopEnded && this.owed === 0) { this.stopEnded = false; this.stopped = false; this.stopNotice = false; this.emit({ type: 'settled', ...this.stillOpen() }); return; }
      // A Stop or an error ends the turn at once. Otherwise a result while a background subagent runs is held until a later
      // one, and a result of a turn Claude started itself (a subagent's notification) ends no turn of Trace's.
      if (!isError && !this.stopped) {
        // Not a turn Claude started itself with nothing owed or held: held, it would end as a `done` nobody is waiting for.
        if (this.agents > 0 && !(notified && this.owed === 0 && !this.held)) { this.held = true; return; }
        if (notified && !this.held) {
          // It still wrote a reply, which the conversation shows as being written until it is told the reply ended:
          // dropped whole, "Claude Code is working" stayed on under a Round Table's "Your turn" (seen 2026-11-22, after
          // background commands reported back). With a reply of Trace's still owed, that reply's own end says so, or the watch.
          if (this.owed === 0) this.emit({ type: 'settled', ...this.stillOpen() }); else this.watch(this.ending ?? { isError: false, error: null });
          return;
        }
      }
      // The turn Stop ended says Stopped, as the watch does, not the CLI's own words for it ("Interrupted by the person." read as an error).
      const stop = isError && (this.stopped || this.stopNotice);
      const error = isError ? (stop ? STOPPED : text(message.result) || (Array.isArray(message.errors) ? (message.errors as unknown[]).map(text).join(' ') : '') || 'The reply ended with an error.') : null;
      // A message Claude has not taken in yet starts the next reply: the reply goes on (after Stop too, and the thread says so),
      // unless that message never shows up (watch).
      if (this.queued()) { if (isError) this.emit({ type: 'notice', text: this.stopped || this.stopNotice ? 'Stopped. Claude goes on with the message you sent since.' : text(message.result) || 'The reply ended with an error. Claude goes on with the message you sent since.' }); this.stopped = false; this.stopNotice = false; this.release(false); if (isError || !this.ending) this.ending = stop ? this.stopEnd() : { isError, error }; this.watch(this.ending); return; }
      this.finish(isError, error, stop ? this.stopBy : undefined);
    }
  }
  /**
   * A subagent's message, as steps under its Agent call: its text and tool calls (a summary line, not the input, which
   * can be a whole file) and its tool results, each cut short. Its thinking, its streamed pieces and the prompt it was
   * given (a user message's text) are left out: a subagent may take hundreds of steps, and each goes to every phone too.
   */
  private subagent(parentId: string, message: Record<string, unknown>) {
    const steps: SubagentStep[] = [];
    for (const raw of ((message.message as { content?: unknown[] } | undefined)?.content ?? [])) {
      const block = raw as { type?: string; text?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown; content?: unknown; is_error?: unknown };
      if (message.type === 'assistant' && block?.type === 'text' && text(block.text).trim()) steps.push({ kind: 'text', text: shorten(text(block.text), SUBAGENT_TEXT_LIMIT) });
      else if (message.type === 'assistant' && block?.type === 'tool_use') steps.push({ kind: 'tool', id: text(block.id), name: text(block.name), summary: toolSummary(text(block.name), block.input).slice(0, SUBAGENT_SUMMARY_LIMIT) });
      else if (message.type === 'user' && block?.type === 'tool_result') steps.push({ kind: 'result', toolUseId: text(block.tool_use_id), text: shorten(resultText(block.content), SUBAGENT_TEXT_LIMIT), isError: block.is_error === true });
    }
    for (const step of steps) { const index = this.subagentSteps.get(parentId) ?? 0; this.subagentSteps.set(parentId, index + 1); this.emit({ type: 'subagent', parentId, index, step }); }
  }
  /** How many steps each subagent has sent, by its Agent call's id. */
  private subagentSteps = new Map<string, number>();
  /**
   * (Re)starts the wait for the result a held `done` is for. It ends the turn only after HELD_DONE_MS without a sign of
   * work, and never while an approval waits for the person (that turn is still going).
   */
  private hold() {
    this.timers.clear(this.timer);
    // A message still waiting then is lost too (watch): Claude, idle that long, would have taken it in.
    this.timer = this.timers.set(() => { this.timer = null; if (this.pending.size) this.hold(); else if (this.held && this.queued()) this.finish(this.ending?.isError ?? false, this.ending?.error ?? null); else this.release(true); }, HELD_DONE_MS);
  }
  /** Drops the held `done` and its timer; with `emit`, sends it first. */
  private release(emit: boolean) {
    this.timers.clear(this.timer); this.timer = null;
    const held = this.held; this.held = false; if (emit && held && !this.queued()) { this.owed = 0; this.ending = null; this.emit({ type: 'done', isError: false, error: null, ...this.stillOpen() }); }
  }
  /** Background subagents running now, whether a `done` is held for them, the wait for a result after they end, and whether Stop was pressed since the last send. */
  private agents = 0; private held = false; private timer: unknown = null; private stopped = false;
  /** Who pressed the last Stop (interrupt's `by`): what a reply it ended says. */
  private stopBy: StopBy = 'you';
  /** Stop was pressed before a message sent since (which clears `stopped`, as that turn is the next one): the interrupted turn's end still says Stopped. */
  private stopNotice = false;
  private streaming: string | null = null;
}
