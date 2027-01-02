import { codexFile, fileApproval, type FileRequest } from './file-request';
import { asyncQuestions, codexQuestions, QuestionRequests } from './questions';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { STOPPED, TOOL_RESULT_LIMIT, type ChatEvent, type ChatImage, type ModelChange, type StopBy } from '../../../shared/chat';
import type { ChatStream, StreamState } from './claude-stream';
import type { BasicLevel, PermissionLevel } from '../../../shared/types';
import { effortLabel } from '../../../shared/model-name';
import { ModelUse } from './model-use';
import { basicLevel } from '../../../shared/schemas';
import { Lines, readLines } from './lines';

const text = (value: unknown) => typeof value === 'string' ? value : '';
// Windows Codex displays PowerShell with single or doubled path separators.
// Recognize only the complete wrapper. Keep the original command visible alongside each reviewer.
const WINDOWS_SHELL = /^"C:\\{1,2}Windows\\{1,2}System32\\{1,2}WindowsPowerShell\\{1,2}v1\.0\\{1,2}powershell\.exe" (?:-NoProfile )?-Command '([^']+)'$/;
/** What Trace calls Codex's own requests, and a question: a server's tool of such a name is not taken for one (a command Trace may accept by itself). */
const TRACE_NAMES = ['Shell', 'Bash', 'File changes', 'AskUserQuestion'];
/** What of a request to run a command says only which command, where and why; anything else asks for more. */
const COMMAND_KEYS = ['threadId', 'turnId', 'itemId', 'command', 'cwd', 'reason', 'commandActions', 'approvalId', 'kind', 'startedAtMs', 'environmentId', 'availableDecisions', 'proposedExecpolicyAmendment'];
/** Whether a folder an agent names is the chat's own, however it writes the path (Windows: either slash, any case), or really one in it: a link may lead out. */
export function withinFolder(given: string, folder: string) {
  const windows = /^(?:[A-Za-z]:|\\\\)/.test(folder); const plain = (value: string) => (windows ? value.replace(/\\/g, '/').toLowerCase() : value).replace(/\/+$/, '');
  if (plain(given) === plain(folder)) return true;
  try { return realpathSync.native(given).startsWith(`${realpathSync.native(folder)}${sep}`); } catch { return false; }
}
/** Whether a folder's text climbs (`link/..`): read as text it is one place, and where the link is followed first another, so Trace takes it for neither. */
export const climbs = (given: string) => given.split(/[\\/]/).includes('..');
function panelRead(command: string) {
  const git = WINDOWS_SHELL.exec(command)?.[1] ?? command;
  return /^git (?:show HEAD(?::[a-zA-Z0-9_./-]+)?|status(?: --short)?|rev-parse HEAD)$/.test(git) && !git.includes('..') ? git : undefined;
}

const shorten = (value: string) => value.length > TOOL_RESULT_LIMIT ? value.slice(0, TOOL_RESULT_LIMIT) + `\n… ${(value.length - TOOL_RESULT_LIMIT).toLocaleString('en-US')} more characters` : value;
const record = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;

/** How a Codex thread starts: the model and reasoning chosen for the channel, and a saved thread to resume. */
export interface CodexThreadOptions { /** Saved with the runner protocol so replay uses the same approval IDs. */ approvalScope?: string; cwd: string; model: string; reasoningEffort: string | null; resumeId?: string; /** A side chat: the thread to copy (thread/fork), read-only. */ forkOf?: string; permissions?: PermissionLevel; /** Where a steered message's id comes from (random); a replay gives the same ones (runner step 2). */ ids?: () => string }
/** Codex's approval policy and sandbox per level (the app server's names); `ask` keeps what Codex started with. */
const APPROVAL = { edits: 'on-request', full: 'never' } as const;
const SANDBOX = { edits: 'workspace-write', full: 'danger-full-access' } as const;
const SANDBOX_POLICY = { edits: { type: 'workspaceWrite' }, full: { type: 'dangerFullAccess' } } as const;
/** A side chat's: Codex's read-only sandbox, asking before anything it does not count as safe (`untrusted`). */
const FORK_POLICY = { approvalPolicy: 'untrusted', sandbox: { type: 'readOnly' } } as const;

/**
 * One chat run's conversation with Codex's app server (`codex app-server`, the protocol its IDE extension uses):
 * JSON-RPC over stdin/stdout, one message per line. Trace starts (or resumes) a thread, sends each message as a
 * turn whose input holds the images as data URLs, and turns Codex's notifications into the same ChatEvents as
 * Claude's: streamed text, commands and file changes as tool cards with their output, and Codex's approval requests
 * (server requests) as approvals answered accept / accept for session / decline.
 */
export class CodexStream implements ChatStream {
  private lines = new Lines(); private nextId = 1;
  private calls = new Map<number, (message: Record<string, unknown>) => void>();
  private approvalNumber = 0;
  private questions = new QuestionRequests('codex', (reply) => this.line(reply), (event) => this.emit(event));
  private asyncNumber = 0;
  // A nonblocking question has no RPC to resolve. A reply joins the current turn or starts the next one.
  // Only send the person's choices. Never copy agent-supplied question text into a user instruction.
  private followUps = new QuestionRequests('codex', () => {}, (event) => this.emit(event), (answers) => {
    const text = 'My answers in order\n' + answers.map((value, index) => (index + 1) + '. ' + value).join('\n');
    this.emit({ type: 'user', text, images: 0, remote: true });
    this.send(text, []);
  });
  private approvals = new Map<string, { id: number | string; method: string; file?: FileRequest; item?: string }>();
  private edits = new Map<string, FileRequest>();
  /** The files of each edit under way, by its item: Codex's request to approve one names only the item. */
  private changing = new Map<string, string[]>();
  pendingFile(id: string) {
    const pending = this.approvals.get(id);
    return this.active && !this.stopAsked && !this.strict && !this.readOnly && !this.options.forkOf && pending?.item && this.edits.get(pending.item) === pending.file ? pending.file : undefined;
  }
  private threadId: string | null = null; private turnId: string | null = null;
  /**
   * False from turn/completed until the next turn (sent, or turn/started): text and items Codex reports in between are not
   * shown (T3 Code: work reported after a turn settled must not reopen it; the window would say working with no turn to end).
   * True before the first turn, so a replayed journal (docs/plans/runner-chat-channels.md) is read as it came.
   */
  private active = true;
  /** Messages written before the thread exists wait for it. */
  private queued: (() => void)[] = [];
  /** Why the thread could not start: later messages fail at once instead of waiting for a thread that never comes. */
  private failed: string | null = null;
  /** Stop was pressed before Codex named the turn; it is interrupted as soon as it has an id. */
  private interruptWanted = false;
  /** Stop was pressed during this turn, and by whom: its end, interrupted, says Stopped. A new turn starts without it. */
  private stopAsked: StopBy | null = null;
  /** A turn of Trace's is under way: from turn/start (or a compaction) until it ends. */
  private turning = false;
  /** Also one Codex began by itself, which opens no reply of Trace's. */
  atWork() { return this.turning; }
  onward?: () => void;
  /**
   * Messages sent while a turn runs, by the id Trace gives each. Checked against codex-cli 0.171 (2026-12-05): turn/steer
   * (threadId, expectedTurnId, clientUserMessageId, input) answers `{ turnId }` and the message joins that turn; Codex
   * echoes it as a `userMessage` item whose `clientId` is that id when it takes it in. With no turn running, or another
   * one, it answers an error (-32600). An accepted message the turn ended without taking in (Stop) is dropped by Codex,
   * so Trace sends it as the next turn (as Claude answers a message waiting at Stop, 1.56.0).
   * `waiting`: not sent yet; `steering`: its answer not come; `joined`: accepted, not yet taken in.
   * A turn that ends with any left does not end the reply: they start the next turn (next), as with Claude.
   */
  private steered = new Map<string, { input: unknown[]; state: 'waiting' | 'steering' | 'joined' }>();
  private readOnly = false; private policyChanged = false;
  private level: BasicLevel;
  /**
   * The approval policy and sandbox Codex reported for the person's own settings (a thread started at Ask), which Ask
   * returns to. A thread started at another level never saw them: Ask then means on-request in the workspace.
   */
  private own: { approvalPolicy: unknown; sandbox: unknown } = { approvalPolicy: 'on-request', sandbox: SANDBOX_POLICY.edits };
  /** The level Codex last accepted (at thread start, or with a turn): what a rejected change goes back to. */
  private applied: BasicLevel;
  constructor(private write: (line: string) => void, private emit: (event: ChatEvent) => void, private options: CodexThreadOptions) { this.level = basicLevel(options.permissions ?? 'ask'); this.applied = this.level; }
  /** Applies from the next turn: Codex takes its sandbox and approval policy with each turn. */
  setReadOnly(readOnly: boolean) { if (readOnly !== this.readOnly) { this.readOnly = readOnly; this.policyChanged = true; } }
  permissions() { return this.level; }
  /**
   * The model and effort chosen since the last turn began: Codex takes both with a turn, for it and the ones after
   * (turn/start, checked with codex-cli 0.172, 2026-12-25). It cannot be told to go back to its own effort, so none is sent then.
   */
  private choice: { model?: string; effort?: string } = {}; private use = new ModelUse();
  /** `effort: null` takes back one not sent yet: a turn has no way to say the default (chat-model.ts sends its level instead). */
  setModel({ model, effort }: ModelChange) { this.choice = { ...this.choice, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }; if (effort === null) delete this.choice.effort; this.use.choose({ ...(model ? { model } : {}), ...(effort ? { effort } : {}) }); this.emit({ type: 'model', ...(model ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(this.turning ? { next: true } : {}) }); }
  awaiting() { return this.followUps.waiting || this.questions.waiting || this.approvals.size > 0; }
  setPermissions(next: PermissionLevel) {
    const level = basicLevel(next); if (level !== this.level) { this.level = level; this.policyChanged = true; }
    // Raised to Full access while a turn runs: what Codex is already waiting to be allowed is allowed now (allowsAll).
    if (this.allowsAll()) for (const requestId of [...this.approvals.keys()]) this.answer(requestId, true);
  }
  /**
   * Full access never asks. Codex takes its approval policy and sandbox only as a turn starts (turn/start), and a message
   * sent while it works joins the turn under way (turn/steer), which carries neither: so a chat started at Ask and
   * raised to Full access mid-turn kept asking until that turn ended, however many messages were sent (seen 2026-12-19;
   * codex-cli 0.179 does take the new level with the next turn). Until then Trace answers what Codex asks itself, as it
   * does for a Gemini or custom chat at Full access. Never for a capped or strict turn (their level is not Full), a
   * Round Table's read-only reviewer, or a side chat's copy.
   */
  private allowsAll() { return this.level === 'full' && !this.strict && !this.readOnly && !this.options.forkOf; }
  private strict = false;
  /** A capped review, or a turn from Discord, must not inherit a permissive Codex profile, even if the level already says Ask. Its requests offer no "for this session" (canAllowEdits): Codex would keep that past the turn. */
  strictAsk(on: boolean) { this.strict = on; this.policyChanged = true; }
  private asking = false;
  /** At Ask only: read-only, asking for the rest, instead of the person's own settings (or, for a thread started at another level, editing the project unasked). */
  realAsk(on: boolean) { if (on === this.asking) return; this.asking = on; if (this.level === 'ask') this.policyChanged = true; }
  private policy() {
    if (this.strict || this.asking && this.level === 'ask') return { approvalPolicy: FORK_POLICY.approvalPolicy, sandboxPolicy: FORK_POLICY.sandbox };
    // A side chat's copy asks about anything not safe at every level (Trace declines it): none lets it act unasked.
    const approvalPolicy = this.level === 'ask' || this.options.forkOf ? this.own.approvalPolicy : APPROVAL[this.level];
    const sandboxPolicy = this.readOnly || this.options.forkOf ? { type: 'readOnly' } : this.level === 'ask' ? this.own.sandbox : SANDBOX_POLICY[this.level];
    return { approvalPolicy, sandboxPolicy };
  }

  start() {
    this.request('initialize', { clientInfo: { name: 'trace', title: 'Trace', version: '1' }, capabilities: null }, () => {
      this.line({ method: 'initialized' });
      const { cwd, model, reasoningEffort, resumeId, forkOf } = this.options;
      const level = this.level;
      const settings = { cwd, ...(model ? { model } : {}), ...(reasoningEffort ? { config: { model_reasoning_effort: reasoningEffort } } : {}), ...(level !== 'ask' && !forkOf ? { approvalPolicy: APPROVAL[level], sandbox: SANDBOX[level] } : {}) };
      // A side chat's copy (checked with codex-cli 0.171, 2026-12-06): thread/fork writes a new rollout and leaves the thread's
      // own as it was. It is read-only, and asks about anything Codex does not count as safe (Trace declines all of it,
      // pty-manager); its turns keep both (FORK_POLICY). The parent's turns are not sent back (excludeTurns): Trace has them.
      if (forkOf) this.own = FORK_POLICY;
      const [method, params] = forkOf ? ['thread/fork', { threadId: forkOf, ...settings, approvalPolicy: FORK_POLICY.approvalPolicy, sandbox: 'read-only', excludeTurns: true }] : resumeId ? ['thread/resume', { threadId: resumeId, ...settings, excludeTurns: true }] : ['thread/start', settings];
      this.request(method, params, (response) => {
        const result = record(response.result); const thread = record(result.thread);
        if (level === 'ask' && !forkOf && result.approvalPolicy !== undefined && result.sandbox && typeof result.sandbox === 'object') this.own = { approvalPolicy: result.approvalPolicy, sandbox: result.sandbox };
        if (response.error || !text(thread.id)) {
          this.failed = text(record(response.error).message) || (forkOf ? 'Codex could not copy the conversation.' : 'Codex could not start the conversation.'); this.emit({ type: 'done', isError: true, error: this.failed });
          // Anything already written fails too, so the window is not left "working" on it.
          this.queued.splice(0); return;
        }
        this.threadId = text(thread.id);
        this.use.is({ model: text(result.model), effort: result.reasoningEffort }); const effort = effortLabel(this.choice.effort ?? result.reasoningEffort);
        this.emit({ type: 'ready', conversationId: this.threadId, model: this.choice.model ?? (text(result.model) || null), ...(effort ? { effort } : {}) });
        for (const run of this.queued.splice(0)) run();
      });
    });
  }
  /** Codex compacts a thread as a turn of its own (thread/compact/start, then turn/started and turn/completed: `done`). */
  compact() {
    const go = () => { this.turnId = null; this.interruptWanted = false; this.stopAsked = null; this.active = true; this.turning = true; this.request('thread/compact/start', { threadId: this.threadId }, (response) => { if (response.error) { this.active = false; this.turning = false; this.end(true, text(record(response.error).message) || 'Codex did not compact the conversation.'); } }); };
    if (this.failed) { this.emit({ type: 'done', isError: true, error: `${this.failed} Restart the channel to try again.` }); return; }
    if (this.threadId) go(); else this.queued.push(go);
  }
  send(message: string, images: ChatImage[]) {
    const input = [...images.map((image) => ({ type: 'image', url: `data:${image.mediaType};base64,${image.data}` })), ...(message ? [{ type: 'text', text: message, text_elements: [] }] : [])];
    // A turn under way: the message joins it (turn/steer), as a message sent during Claude's reply does.
    // Between turns while an earlier message's steer has no answer yet, it waits behind that one (next), keeping their order.
    const go = () => { if (this.turning || this.steered.size) { this.steered.set((this.options.ids ?? randomUUID)(), { input, state: 'waiting' }); this.steer(); } else this.begin(input); };
    if (this.failed) { this.emit({ type: 'done', isError: true, error: `${this.failed} Restart the channel to try again.` }); return; }
    if (this.threadId) go(); else this.queued.push(go);
  }
  private begin(input: unknown[]) {
    // A Stop that ended no turn (pressed between turns) is not this turn's: Codex interrupting it itself keeps its own word.
    this.turnId = null; this.interruptWanted = false; this.stopAsked = null; this.active = true; this.turning = true;
    // The sandbox and approval policy carry over to later turns, so they are sent whenever they changed
    // (read-only for a Round Table reviewer, or the person's permission level).
    const sentLevel = this.policyChanged ? this.level : null; const policy = this.policyChanged ? this.policy() : {}; this.policyChanged = false;
    const choice = this.choice; this.choice = {};
    this.request('turn/start', { threadId: this.threadId, input, ...policy, ...choice }, (response) => {
      const turn = record(record(response.result).turn);
      if (response.error) {
        this.choice = { ...choice, ...this.choice };
        if (sentLevel !== null) {
          // The turn (and the policy with it) was refused: Codex is still on what it last accepted. The next turn sends
          // the policy again, and a level changed for this turn goes back, unless the person chose another meanwhile.
          this.policyChanged = true;
          if (sentLevel !== this.applied && this.level === sentLevel) { this.level = this.applied; this.emit({ type: 'notice', text: `Codex did not take the new permissions: ${text(record(response.error).message) || 'it refused them'}.` }); this.emit({ type: 'permissions', level: this.applied }); }
        }
        this.active = false; this.turning = false; this.end(true, text(record(response.error).message) || 'Codex did not accept the message.');
      }
      else {
        // The turn took them: said once, and the window no longer says they wait (unless another was chosen since).
        const said = this.use.begins({ model: choice.model, ...(choice.effort ? { effort: effortLabel(choice.effort) } : {}) }); this.use.choose(this.choice);
        if (choice.model || choice.effort) this.emit({ type: 'model', ...choice, ...this.choice, next: Object.keys(this.choice).length > 0 }); if (said) this.emit({ type: 'notice', text: said });
        if (sentLevel !== null) this.applied = sentLevel; if (text(turn.id)) this.started(text(turn.id)); }
    });
  }
  /** Sends the messages waiting to join the running turn, once Codex has named it. */
  private steer() {
    const turnId = this.turnId; if (!turnId) return;
    for (const [id, message] of this.steered) {
      if (message.state !== 'waiting') continue; message.state = 'steering';
      this.request('turn/steer', { threadId: this.threadId, expectedTurnId: turnId, clientUserMessageId: id, input: message.input }, (response) => {
        if (this.steered.get(id) !== message) return;
        // Refused (the turn ended first, a compaction, or a Codex without turn/steer) or accepted by a turn that has ended
        // since: it starts the next turn instead.
        message.state = response.error || this.turnId !== turnId ? 'waiting' : 'joined';
        if (!this.turning) this.next();
      });
    }
  }
  /** Messages no turn took in start the next one, together, once every steer has its answer. */
  private next() {
    const left = [...this.steered.values()]; if (left.some((message) => message.state === 'steering')) return;
    this.steered.clear(); if (left.length) this.begin(left.flatMap((message) => message.input));
  }
  /** A turn ended. With a message it did not take in, the reply goes on with that message (after Stop or an error too, and the thread says so). */
  private end(isError: boolean, error: string | null) {
    // A turn the person's Stop interrupted says Stopped, as every chat stream does (the thread says it plainly, not as an
    // error); one Codex interrupted itself (after a declined request) keeps its own word.
    const stopped = error === 'Interrupted.' ? this.stopAsked : null; this.stopAsked = null;
    if (!this.steered.size) { const open = this.followUps.open; this.emit(stopped ? { type: 'done', isError, error: STOPPED, stopped } : { type: 'done', isError, error, ...(open.length ? { open } : {}) }); return; }
    this.onward?.(); for (const message of this.steered.values()) if (message.state === 'joined') message.state = 'waiting';
    if (isError) this.emit({ type: 'notice', text: `${error === 'Interrupted.' ? 'Stopped.' : error} Codex goes on with the message you sent since.` });
    this.next();
  }
  /** The turn has an id (from turn/start's reply or the turn/started notification): a Stop pressed meanwhile applies, and messages sent meanwhile join it. */
  private started(turnId: string) {
    if (this.turnId === turnId) return; this.edits.clear(); this.changing.clear(); this.turnId = turnId;
    if (this.interruptWanted) { this.interruptWanted = false; this.interrupt(this.stopAsked ?? 'you'); }
    else this.steer();
  }
  /** While set, an answer closes no card: none was shown for a request Trace answers itself (allowsAll). */
  private quiet = false;
  answer(requestId: string, allow: boolean, allowEdits = false, answers?: Record<string, string>) {
    if (this.followUps.answer(requestId, allow, answers) || this.questions.answer(requestId, allow, answers)) return true;
    const quiet = this.quiet;
    const approval = this.approvals.get(requestId); if (!approval) return false;
    this.approvals.delete(requestId);
    // Current requests take accept / acceptForSession / decline; the older ones approved / approved_for_session / denied.
    if (approval.method === 'mcpServer/elicitation/request') { this.line({ id: approval.id, result: allow ? { action: 'accept', content: {} } : { action: 'decline', content: null } }); if (!quiet) this.emit({ type: 'permission-done', requestId }); return true; }
    const legacy = approval.method === 'execCommandApproval' || approval.method === 'applyPatchApproval';
    const decision = allow ? (allowEdits ? (legacy ? 'approved_for_session' : 'acceptForSession') : (legacy ? 'approved' : 'accept')) : (legacy ? 'denied' : 'decline');
    this.line({ id: approval.id, result: { decision } });
    if (!quiet) this.emit({ type: 'permission-done', requestId });
    return true;
  }
  interrupt(by: StopBy = 'you') {
    this.followUps.close(); this.questions.close(); this.stopAsked = by;
    if (this.threadId && this.turnId) this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }, () => {});
    else if (this.threadId) this.interruptWanted = true;
    // Still opening the conversation: the waiting message is dropped and its turn ends here, so Stop is never left waiting
    // (nor marks a turn after it).
    else { this.stopAsked = null; if (this.queued.length) { this.queued.splice(0); this.emit({ type: 'done', isError: true, error: 'Stopped before Codex had opened the conversation.' }); } }
  }
  close() { this.followUps.close(); this.closeTurn(); }
  private closeTurn() { this.edits.clear(); this.changing.clear(); this.questions.close(); for (const requestId of this.approvals.keys()) this.emit({ type: 'permission-done', requestId }); this.approvals.clear(); }

  /** As ClaudeStream.save: every field is here or must be empty (chat-tape.test.ts compares them all). */
  save(): StreamState | null {
    if (!this.threadId || this.failed || this.turning || this.turnId || this.calls.size || this.queued.length || this.steered.size || this.edits.size || this.changing.size || this.awaiting()) return null;
    const { nextId, approvalNumber, asyncNumber, threadId, active, interruptWanted, stopAsked, readOnly, policyChanged, level, own, applied, strict, asking, choice } = this;
    return { nextId, approvalNumber, asyncNumber, threadId, active, interruptWanted, stopAsked, readOnly, policyChanged, level, own, applied, strict, asking, choice, use: this.use.save() };
  }
  restore({ use, ...state }: StreamState) { Object.assign(this, state); this.use.restore(use); }

  push(data: string) {
    // Trace already has the transcript. Older servers may still send it and lose the opening RPC to the line cap.
    const dropped = readLines(this.lines, data, 'Codex', this.emit, (message) => this.read(message));
    if (dropped && !this.threadId && !this.failed) {
      this.calls.clear(); this.queued.splice(0);
      this.failed = 'Codex sent too much data while opening this conversation. Update the Codex CLI or start a new chat. Your saved history is unchanged.';
      this.emit({ type: 'done', isError: true, error: this.failed });
    }
  }

  private line(value: unknown) { this.write(JSON.stringify(value) + '\n'); }
  private request(method: string, params: unknown, done: (response: Record<string, unknown>) => void) { const id = this.nextId++; this.calls.set(id, done); this.line({ id, method, params }); }

  private read(message: Record<string, unknown>) {
    const method = text(message.method); const params = record(message.params);
    // A response to one of Trace's requests.
    if (!method && typeof message.id === 'number' && this.calls.has(message.id)) { const done = this.calls.get(message.id)!; this.calls.delete(message.id); done(message); return; }
    // A request from Codex: approvals become cards; anything else is declined so Codex does not wait.
    if (method && message.id !== undefined) {
      // A resumed chat retains earlier cards, but a new app server starts its RPC IDs over.
      // Keep the original wire ID for answers and the old card format for pre-scope tapes.
      // At Full access Trace answers it itself, with no card and no alert for the person (allowsAll).
      const auto = this.allowsAll();
      const requestId = this.options.approvalScope ? `codex-${this.options.approvalScope}-${++this.approvalNumber}` : `codex-${String(message.id)}`;
      if (method === 'item/tool/requestUserInput' && Array.isArray(params.questions)) {
        const fields = this.active && !this.stopAsked && (!params.threadId || params.threadId === this.threadId) && (!params.turnId || !this.turnId || params.turnId === this.turnId) ? codexQuestions(params.questions) : [];
        return this.questions.ask(requestId, message.id as number | string, fields);
      }
      if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
        const command = text(params.command) || (Array.isArray(params.command) ? (params.command as unknown[]).map(text).join(' ') : '');
        this.approvals.set(requestId, { id: message.id as number | string, method });
        // Only mark plain, scoped Git reads for a shared one-time button. Never infer an
        // executable command from flattened argv, or group extra capabilities with a read.
        const groupable = this.strict && this.options.approvalScope && method === 'item/commandExecution/requestApproval' &&
          typeof params.command === 'string' && (!params.cwd || params.cwd === this.options.cwd) &&
          (params.kind == null || params.kind === 'command') && (params.environmentId == null || params.environmentId === 'local') &&
          (params.availableDecisions == null || (Array.isArray(params.availableDecisions) && params.availableDecisions.includes('accept'))) &&
          Object.entries(params).every(([key, value]) => value == null || COMMAND_KEYS.includes(key)) && panelRead(command);
        const beyond = Boolean(params.cwd && (climbs(text(params.cwd)) || !withinFolder(text(params.cwd), this.options.cwd))) || (params.kind != null && params.kind !== 'command') || (params.environmentId != null && params.environmentId !== 'local') || Object.entries(params).some(([key, value]) => value != null && !COMMAND_KEYS.includes(key));
        if (!auto) this.emit({ type: 'permission', requestId, toolName: 'Shell', description: text(params.reason) || command, input: { command, ...(groupable ? { panelReadDirectory: this.options.cwd, panelGitRead: groupable } : {}) }, canAllowEdits: !this.strict, ...(beyond ? { beyond: true as const } : {}), ...(text(params.cwd) && params.cwd !== this.options.cwd ? { folders: [text(params.cwd)] } : {}) });
      } else if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
        const exact = method === 'item/fileChange/requestApproval' && this.options.approvalScope && fileApproval.safeParse(params).success &&
          params.threadId === this.threadId && params.turnId === this.turnId;
        const item = exact ? text(params.itemId) : undefined;
        this.approvals.set(requestId, { id: message.id as number | string, method, item, file: item ? this.edits.get(item) : undefined });
        const named = Object.keys(record(params.fileChanges ?? params.changes)); const files = named.length ? named : this.changing.get(text(params.itemId)) ?? [];
        if (!auto) this.emit({ type: 'permission', requestId, toolName: 'File changes', description: text(params.reason) || (files.length ? files.map((file) => file.split(/[\\/]/).pop()).join(', ') : 'Edit files in this project'), input: { files }, canAllowEdits: !this.strict, ...(params.grantRoot != null ? { beyond: true as const } : {}) });
      } else if (method === 'mcpServer/elicitation/request' && record(params._meta).codex_approval_kind === 'mcp_tool_call') {
        // An MCP tool call to approve (Codex 0.172): answered as an elicitation. Declining it with an error read as "user rejected".
        const meta = record(params._meta); this.approvals.set(requestId, { id: message.id as number | string, method });
        if (!auto) this.emit({ type: 'permission', requestId, toolName: TRACE_NAMES.includes(text(meta.tool_name)) ? 'MCP tool' : text(meta.tool_name) || 'MCP tool', description: text(params.message), input: record(meta.tool_params), canAllowEdits: false });
      } else this.line({ id: message.id, error: { code: -32601, message: `Trace does not handle ${method}.` } });
      if (auto && this.approvals.has(requestId)) { this.quiet = true; try { this.answer(requestId, true); } finally { this.quiet = false; } }
      return;
    }
    if (method === 'serverRequest/resolved' && params.requestId != null && (!params.threadId || params.threadId === this.threadId)) {
      this.questions.close(params.requestId);
      for (const [requestId, pending] of this.approvals) if (pending.id === params.requestId) {
        this.approvals.delete(requestId); this.emit({ type: 'permission-done', requestId });
      }
      return;
    }
    if (method === 'turn/started') { this.active = true; this.turning = true; const id = text(record(params.turn).id); if (id) this.started(id); return; }
    if (!this.active && (method === 'item/agentMessage/delta' || method === 'item/started' || method === 'item/completed')) return;
    if (method === 'item/agentMessage/delta') { this.emit({ type: 'delta', messageId: text(params.itemId), text: text(params.delta) }); return; }
    if (method === 'item/completed' && !this.stopAsked && (!params.threadId || params.threadId === this.threadId) && (!params.turnId || !this.turnId || params.turnId === this.turnId)) {
      const item = record(params.item);
      if (item.type === 'agentMessage' && item.delivery === 'async' && Array.isArray(item.questions) && item.questions.length) {
        const requestId = 'codex-async-' + (this.options.approvalScope ?? 'chat') + '-' + (++this.asyncNumber);
        this.followUps.ask(requestId, requestId, asyncQuestions(item.questions)); return;
      }
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item = record(params.item); const id = text(item.id);
      this.edits.delete(id); this.changing.delete(id);
      if (method === 'item/started' && item.type === 'fileChange' && id && Array.isArray(item.changes)) this.changing.set(id, item.changes.map(record).flatMap((change) => { const kind = record(change.kind); return [text(change.path), text(kind.movePath) || text(kind.move_path)]; }).filter(Boolean));
      if (method === 'item/started' && item.type === 'fileChange' && id && this.turnId && params.turnId === this.turnId && params.threadId === this.threadId) {
        const file = codexFile(item.changes); if (file) this.edits.set(id, file);
      }
      this.item(item, method === 'item/completed'); return;
    }
    if (method === 'turn/completed') {
      const turn = record(params.turn); const failed = turn.status === 'failed';
      this.turnId = null; this.interruptWanted = false; this.active = false; this.turning = false;
      // Approvals belong to their turn: one that ended (an interruption, say) leaves nothing to approve.
      if (failed || turn.status === 'interrupted') this.followUps.close();
      this.closeTurn();
      this.end(failed || turn.status === 'interrupted', failed ? text(record(turn.error).message) || 'Codex ended the turn with an error.' : turn.status === 'interrupted' ? 'Interrupted.' : null);
      return;
    }
    if (method === 'error') { const error = record(params.error); if (text(error.message)) this.emit({ type: 'notice', text: text(error.message) }); }
  }

  /** Codex's items: its messages, its reasoning, and the commands, edits and tools it runs (shown as cards). */
  private item(item: Record<string, unknown>, completed: boolean) {
    const id = text(item.id);
    switch (item.type) {
      // A message of Trace's taken into the turn: a steered one (its clientId) is answered by this turn.
      case 'userMessage': this.steered.delete(text(item.clientId)); return;
      case 'agentMessage': if (completed && text(item.text)) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'text', text: text(item.text) }] }); return;
      case 'reasoning': {
        const summary = (Array.isArray(item.summary) ? item.summary : []).map(text).filter(Boolean).join('\n\n');
        if (completed && summary) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'thinking', text: summary }] });
        return;
      }
      case 'commandExecution':
        if (!completed) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'tool', id, name: 'Bash', input: { command: text(item.command) } }] });
        else this.emit({ type: 'tool-result', toolUseId: id, text: shorten(text(item.aggregatedOutput)), isError: typeof item.exitCode === 'number' && item.exitCode !== 0 || item.status === 'failed' || item.status === 'declined', image: false });
        return;
      case 'fileChange': {
        const changes = Array.isArray(item.changes) ? item.changes.map(record) : [];
        if (!completed) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'tool', id, name: 'Edit', input: { file_path: changes.map((change) => text(change.path)).join(', ') } }] });
        else this.emit({ type: 'tool-result', toolUseId: id, text: shorten(changes.map((change) => `${text(record(change.kind).type) || text(change.kind) || 'update'} ${text(change.path)}\n${text(change.diff)}`).join('\n')), isError: item.status === 'failed' || item.status === 'declined', image: false });
        return;
      }
      case 'mcpToolCall': case 'dynamicToolCall': {
        const name = item.type === 'mcpToolCall' ? `${text(item.server)}.${text(item.tool)}` : text(item.tool);
        if (!completed) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'tool', id, name, input: record(item.arguments) }] });
        else this.emit({ type: 'tool-result', toolUseId: id, text: shorten(JSON.stringify(item.result ?? item.error ?? item.contentItems ?? '', null, 2) ?? ''), isError: Boolean(item.error) || item.status === 'failed', image: false });
        return;
      }
      case 'webSearch':
        if (!completed) this.emit({ type: 'assistant', messageId: id, blocks: [{ type: 'tool', id, name: 'WebSearch', input: { query: text(item.query) } }] });
        else this.emit({ type: 'tool-result', toolUseId: id, text: '', isError: false, image: false });
    }
  }
}
