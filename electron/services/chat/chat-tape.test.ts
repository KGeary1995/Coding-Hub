import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { decodeJournal, Journal, JOURNAL_BYTES } from '../runner/journal';
import { ChatTape, CHECKPOINT_BYTES, CHECKPOINT_SETTLES_MS, SEED, seededIds, type ChatAction } from './chat-tape';
import { ClaudeStream, type ChatStream } from './claude-stream';
import { CodexStream } from './codex-stream';

/**
 * A kept chat (docs/background-runner.md, section 10) recorded as the runner keeps it: what Trace writes and notes, and
 * what the program writes, in the order the runner gets them. `cli` is output Trace sees at once; `unseen` is output
 * the runner has read and Trace has not yet (it is still on its way when Trace acts), given to Trace by `deliver`.
 */
const SEED_ID = '6f1c2a3b-4d5e-4f60-8a7b-8c9d0e1f2a3b';
type Build = (write: (line: string) => void, emit: (event: ChatEvent) => void, tape: ChatTape) => ChatStream;
const claude: Build = (write, emit, tape) => new ClaudeStream(write, emit, 'ask', 'ask', seededIds(SEED_ID), tape.timers);
const codex: Build = (write, emit) => new CodexStream(write, emit, { cwd: '/p', model: '', reasoningEffort: null, ids: seededIds(SEED_ID) });

function live(build: Build) {
  const journal = new Journal(); const events: ChatEvent[] = []; const written: string[] = []; const waiting: string[] = [];
  const tape = new ChatTape((bytes) => journal.add('note', bytes));
  const stream = tape.wrap(build((line) => { if (tape.captured(line)) return; written.push(line); journal.add('in', Buffer.from(line)); }, (event) => events.push(event), tape));
  const cli = (message: unknown) => { const line = JSON.stringify(message) + '\n'; journal.add('out', Buffer.from(line)); stream.push(line); };
  const unseen = (message: unknown) => { const line = JSON.stringify(message) + '\n'; journal.add('out', Buffer.from(line)); waiting.push(line); };
  const deliver = () => { for (const line of waiting.splice(0)) stream.push(line); };
  return { journal, events, written, stream, cli, unseen, deliver };
}
/** A Trace that opens again: the same stream built again and the journal replayed into it, its writes muted. */
function reopen(build: Build, journal: Journal) {
  const events: ChatEvent[] = []; const written: string[] = [];
  const tape = new ChatTape(() => { throw new Error('A replay notes nothing.'); });
  const stream = tape.wrap(build((line) => { if (!tape.captured(line)) written.push(line); }, (event) => events.push(event), tape));
  const act = (action: ChatAction) => {
    if (action.do === 'start') stream.start(); else if (action.do === 'send') stream.send(action.text, action.images); else if (action.do === 'answer') stream.answer(action.requestId, action.allow, action.allowEdits, action.answers, action.reason, action.by);
    else if (action.do === 'interrupt') stream.interrupt(); else if (action.do === 'model') stream.setModel?.({ model: action.model, effort: action.effort }); else if (action.do === 'compact') stream.compact?.(); else if (action.do === 'permissions') stream.setPermissions(action.level); else if (action.do === 'read-only') stream.setReadOnly(action.value); else if (action.do === 'title') stream.title?.(action.id, action.context);
  };
  const failure = tape.replay(decodeJournal(journal.encode()).entries, stream, act);
  return { failure, events, written, stream, tape };
}
const kinds = (events: ChatEvent[]) => events.filter((event) => event.type !== 'delta').map((event) => event.type);
const uuidOf = (line: string) => (JSON.parse(line) as { uuid: string }).uuid;

afterEach(() => { vi.useRealTimers(); });

describe('ids a replay makes again', () => {
  it('are UUIDs from the seed, in order, the same each time', () => {
    const one = seededIds(SEED_ID); const two = seededIds(SEED_ID);
    const made = [one(), one(), one()]; expect([two(), two(), two()]).toEqual(made);
    for (const id of made) expect(id).toMatch(SEED); expect(made[2]).toBe('6f1c2a3b-4d5e-4f60-8a7b-000000000003');
  });
});

describe('a Claude Code chat kept in the runner, taken up again', () => {
  it('follows an answer Trace gave by itself, which says so and not that the person declined', () => {
    const first = live(claude); first.stream.start(); first.cli({ type: 'control_response', response: { subtype: 'success', request_id: JSON.parse(first.written[0]).request_id, response: { commands: [] } } }); first.stream.send('push it', []);
    first.cli({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'git push' } } }); const asked = first.events.find((event) => event.type === 'permission') as { requestId: string };
    first.stream.answer(asked.requestId, false, false, undefined, 'Nobody is asked.', 'trace'); expect(first.written.at(-1)).toContain('Trace declined this.');
    const again = reopen(claude, first.journal); expect(again.failure).toBeNull(); expect(again.written).toEqual([]); expect(again.events.some((event) => event.type === 'permission-done')).toBe(true);
  });
  it('comes back with its approval still open, and the answer reaches Claude under the id it asked with', () => {
    const first = live(claude);
    first.stream.start(); first.cli({ type: 'control_response', response: { subtype: 'success', request_id: JSON.parse(first.written[0]).request_id, response: { commands: [] } } });
    first.stream.send('write a file', []);
    first.cli({ type: 'system', subtype: 'init', session_id: 'conv-1', model: 'm' }); first.cli({ type: 'user', isReplay: true, uuid: uuidOf(first.written[1]), message: { role: 'user', content: [] } });
    first.cli({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' }, permission_suggestions: [] } });
    const again = reopen(claude, first.journal);
    expect(again.failure).toBeNull(); expect(again.written).toEqual([]);
    expect(kinds(again.events)).toEqual(kinds(first.events)); expect(again.events.find((event) => event.type === 'ready')).toEqual({ type: 'ready', conversationId: 'conv-1', model: 'm' });
    expect(again.stream.awaiting?.()).toBe(true);
    expect(again.stream.answer('perm-1', true)).toBe(true);
    expect(JSON.parse(again.written[0])).toMatchObject({ type: 'control_response', response: { request_id: 'perm-1', response: { behavior: 'allow' } } });
  });

  it('follows the order Trace saw, not the runner\'s: a message sent as a reply ended joins the next reply, not the one ended', () => {
    const first = live(claude); first.stream.start(); first.stream.send('one', []);
    first.cli({ type: 'user', isReplay: true, uuid: uuidOf(first.written[1]), message: { role: 'user', content: [] } });
    // Claude ends the first reply; the runner reads that before Trace's second message reaches it, but Trace sends it first.
    first.unseen({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    first.stream.send('two', []); first.deliver();
    // Trace knew the second message was waiting, so that result did not end its reply.
    expect(first.events.filter((event) => event.type === 'done')).toHaveLength(0);
    // In the runner's journal the result comes first; the notes put the message before it, as Trace had it.
    const order = decodeJournal(first.journal.encode()).entries.map((entry) => entry.dir); expect(order.lastIndexOf('out')).toBeLessThan(order.lastIndexOf('in'));
    const again = reopen(claude, first.journal);
    expect(again.failure).toBeNull(); expect(again.events.filter((event) => event.type === 'done')).toHaveLength(0);
    // Live: Claude takes the second message in and ends the reply, which is one reply's end.
    again.stream.push(JSON.stringify({ type: 'user', isReplay: true, uuid: uuidOf(first.written[2]), message: { role: 'user', content: [] } }) + '\n');
    again.stream.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    expect(again.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('says whether Claude is in a turn, one it began by itself too, while Trace is open and after it opens again', () => {
    const first = live(claude); first.stream.start(); expect(first.stream.atWork?.()).toBe(false); first.cli({ type: 'system', subtype: 'init', session_id: 'conv', model: 'm' }); expect(first.stream.atWork?.()).toBe(true); expect(reopen(claude, first.journal).stream.atWork?.()).toBe(true);
    first.cli({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }); expect(first.stream.atWork?.()).toBe(false); expect(reopen(claude, first.journal).stream.atWork?.()).toBe(false);
  });

  it('fires its timer where the first run did (a reply held for a subagent), and sets one still waiting for real', () => {
    vi.useFakeTimers();
    const held = (first: ReturnType<typeof live>) => {
      first.stream.start(); first.stream.send('go', []);
      first.cli({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_type: 'local_agent' }] });
      first.cli({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
      first.cli({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    };
    const fired = live(claude); held(fired); vi.advanceTimersByTime(15_000);
    expect(fired.events.filter((event) => event.type === 'done')).toHaveLength(1);
    const again = reopen(claude, fired.journal); expect(again.failure).toBeNull();
    // Its end came once, in the replay, and no timer is left to end it a second time.
    expect(again.events.filter((event) => event.type === 'done')).toHaveLength(1); vi.advanceTimersByTime(60_000); expect(again.events.filter((event) => event.type === 'done')).toHaveLength(1);
    // Closed before the timer went off: the taken-up chat waits for it itself.
    const waiting = live(claude); held(waiting);
    const later = reopen(claude, waiting.journal); expect(later.failure).toBeNull(); expect(later.events.filter((event) => event.type === 'done')).toHaveLength(0);
    vi.advanceTimersByTime(15_000); expect(later.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('replays a title that was asked for, and what came of it, without a difference', () => {
    const first = live(claude); first.stream.start(); first.cli({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
    first.stream.title!('trace-title-1', 'The person wrote: hi'); first.cli({ type: 'control_response', response: { subtype: 'success', request_id: 'trace-title-1', response: { title: 'Greeting' } } });
    expect(first.events).toContainEqual({ type: 'title', text: 'Greeting' });
    const again = reopen(claude, first.journal); expect(again.failure).toBeNull(); expect(again.events).toContainEqual({ type: 'title', text: 'Greeting' });
  });
  it('numbers the held reply’s timer as before the watch, so a journal from an earlier version is still taken up after an update', () => {
    vi.useFakeTimers();
    const first = live(claude); first.stream.start(); first.stream.send('go', []);
    first.cli({ type: 'system', subtype: 'init', session_id: 'conv-1', model: 'm' }); first.cli({ type: 'user', isReplay: true, uuid: uuidOf(first.written[1]), message: { role: 'user', content: [] } });
    // A message never taken in: the result sets the watch (a timer an earlier version never set) before the held reply's timer.
    first.stream.send('lost', []); first.cli({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    first.cli({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'An agent reported.' }] } });
    first.cli({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_type: 'local_agent' }] });
    first.cli({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }); first.cli({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    vi.advanceTimersByTime(15_000); expect(first.events.filter((event) => event.type === 'done')).toHaveLength(1);
    // Its note is timer 1, the number an earlier version gave it: such a journal finds it.
    const notes = decodeJournal(first.journal.encode()).entries.filter((entry) => entry.dir === 'note').map((entry) => JSON.parse(entry.data.subarray(6).toString('utf8')) as ChatAction);
    expect(notes.filter((note) => note.do === 'timer')).toEqual([{ do: 'timer', n: 1 }]);
    const again = reopen(claude, first.journal); expect(again.failure).toBeNull(); expect(again.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('is not taken up when the replay does not write what the journal says Trace wrote', () => {
    const first = live(claude); first.stream.start(); first.stream.send('hi', []);
    // A write the replay cannot make (a different stream, a lost note): the chat is stopped and resumed instead.
    first.journal.add('in', Buffer.from('{"type":"user"}\n'));
    expect(reopen(claude, first.journal).failure).toBe('drift');
  });

  it('is not taken up once it sat at a Round Table', () => {
    const first = live(claude); first.stream.start();
    first.journal.add('note', Buffer.concat([Buffer.alloc(6), Buffer.from(JSON.stringify({ do: 'table' }))]));
    expect(reopen(claude, first.journal).failure).toBe('table');
  });
});

describe('a Codex chat kept in the runner, taken up again', () => {
  it('knows its thread, its turn and a message joining it, and answers the approval left open', () => {
    const first = live(codex); first.stream.start();
    first.cli({ id: 1, result: {} }); first.cli({ id: 2, result: { thread: { id: 't1' }, model: 'gpt-x' } });
    first.stream.send('list the files', []); first.cli({ id: 3, result: { turn: { id: 'u1', status: 'inProgress' } } });
    // A message during the turn joins it (turn/steer, with an id from the seed).
    first.stream.send('and their sizes', []); expect(JSON.parse(first.written.at(-1)!)).toMatchObject({ method: 'turn/steer', params: { clientUserMessageId: '6f1c2a3b-4d5e-4f60-8a7b-000000000001' } });
    first.cli({ id: 4, result: { turnId: 'u1' } });
    first.cli({ id: 40, method: 'item/commandExecution/requestApproval', params: { threadId: 't1', turnId: 'u1', itemId: 'c1', command: 'ls -l', reason: null } });
    const again = reopen(codex, first.journal);
    expect(again.failure).toBeNull(); expect(kinds(again.events)).toEqual(kinds(first.events));
    expect(again.stream.answer('codex-40', true)).toBe(true); expect(JSON.parse(again.written[0])).toEqual({ id: 40, result: { decision: 'accept' } });
    again.stream.interrupt(); expect(JSON.parse(again.written[1])).toMatchObject({ id: 5, method: 'turn/interrupt', params: { threadId: 't1', turnId: 'u1' } });
  });
});

describe('a checkpoint: a long chat\'s state in place of its record', () => {
  /** As live() and reopen(), with the runner taking checkpoints; `raw` is the stream itself, whose fields are compared. */
  function keep(engine: 'claude' | 'codex', journal = new Journal(), again = false) {
    const events: ChatEvent[] = []; const written: string[] = []; const ids = seededIds(SEED_ID); let taken = 0; const sent: ChatAction[] = [];
    const tape = new ChatTape((bytes) => journal.add('note', bytes), { ids, shown: () => ({ mark: 'window' }), checkpoint: (bytes) => { journal.checkpoint(bytes); taken++; return true; } });
    const write = (line: string) => { if (tape.captured(line)) return; written.push(line); journal.add('in', Buffer.from(line)); }; const emit = (event: ChatEvent) => { events.push(event); };
    const raw: ChatStream = engine === 'claude' ? new ClaudeStream(write, emit, 'ask', 'ask', ids, tape.timers) : new CodexStream(write, emit, { cwd: '/p', model: '', reasoningEffort: null, approvalScope: 'scope', ids });
    const stream = tape.wrap(raw); const cli = (...messages: unknown[]) => { for (const message of messages) { const line = JSON.stringify(message) + '\n'; journal.add('out', Buffer.from(line)); stream.push(line); } };
    /** Lines the runner had all read before Trace read the first. */
    const together = (...messages: unknown[]) => { const lines = messages.map((message) => JSON.stringify(message) + '\n'); for (const line of lines) journal.add('out', Buffer.from(line)); for (const line of lines) stream.push(line); };
    const failure = again ? tape.replay(decodeJournal(journal.encode()).entries, stream, (action) => { sent.push(action); if (action.do === 'start') stream.start(); else if (action.do === 'send') stream.send(action.text, action.images); else if (action.do === 'model') stream.setModel?.({ model: action.model, effort: action.effort }); }) : null;
    return { journal, events, written, stream, raw, cli, together, tape, ids, failure, sent, taken: () => taken };
  }
  /** Every field of a stream but what it was built with: what a checkpoint must carry, or find empty. */
  const fields = (stream: ChatStream) => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(stream).filter(([key]) => !['write', 'emit', 'ids', 'timers', 'options', 'launchLevel', 'showEffort'].includes(key))), (_key, value: unknown) => value instanceof Map ? ['map', ...value] : value instanceof Set ? ['set', ...value] : value)) as Record<string, unknown>;
  const big = 'x'.repeat(CHECKPOINT_BYTES);
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'ok' };
  const echo = (line: string) => ({ type: 'user', isReplay: true, uuid: uuidOf(line), message: { role: 'user', content: [] } });

  function claudeChat() {
    const first = keep('claude'); first.stream.start(); first.stream.send('one', []);
    first.cli({ type: 'system', subtype: 'init', session_id: 'conv-1', model: 'm', permissionMode: 'acceptEdits' }, echo(first.written[1]), { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', resetsAt: 1 } });
    return first;
  }

  it('keeps a short chat\'s record whole', () => { const first = claudeChat(); first.cli(result); expect(first.taken()).toBe(0); });

  it('is made for Claude Code once a reply has ended, not during it, and the chat goes on from it exactly', () => {
    const first = claudeChat();
    first.cli({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: big }] } }); expect(first.taken()).toBe(0); expect(first.journal.length).toBeGreaterThan(CHECKPOINT_BYTES);
    first.stream.setPermissions('edits'); first.cli(result); expect(first.taken()).toBe(0);
    first.cli({ type: 'control_response', response: { subtype: 'success', request_id: JSON.parse(first.written.at(-1)!).request_id } }); expect(first.taken()).toBe(1); expect(first.journal.length).toBeLessThan(5000);
    // A quit while the next reply is under way.
    first.stream.send('two', []); first.cli(echo(first.written.at(-1)!));
    const again = keep('claude', first.journal, true); expect(again.failure).toBeNull(); expect(again.sent[0]).toMatchObject({ do: 'checkpoint', state: { shown: { mark: 'window' } } });
    expect(fields(again.raw)).toEqual(fields(first.raw)); expect(again.ids()).toBe(first.ids()); expect(again.stream.permissions()).toBe('edits');
    again.cli(result); expect(again.events.filter((event) => event.type === 'done')).toHaveLength(1);
  });

  it('is not made while a subagent or an approval is open, and is once they are done', () => {
    const first = claudeChat();
    first.cli({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_type: 'local_agent' }] }, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: big }] } }, result);
    first.cli({ type: 'control_request', request_id: 'perm', request: { subtype: 'can_use_tool', tool_name: 'Write', input: {} } }, { type: 'system', subtype: 'background_tasks_changed', tasks: [] }, result); expect(first.taken()).toBe(0);
    first.stream.answer('perm', true); first.cli(result); expect(first.taken()).toBe(1);
    const again = keep('claude', first.journal, true); expect(again.failure).toBeNull(); expect(fields(again.raw)).toEqual(fields(first.raw));
  });

  it('is made for Codex too, and its thread, its numbering and its next turn go on from it', () => {
    const first = keep('codex'); first.stream.start(); first.cli({ id: 1, result: {} }, { id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt', approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite', own: true } } });
    first.stream.send('one', []); first.cli({ id: 3, result: { turn: { id: 'turn-1' } } }, { id: 'ask-1', method: 'item/commandExecution/requestApproval', params: { command: 'ls' } }); first.stream.answer('codex-scope-1', true);
    first.cli({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', aggregatedOutput: big, exitCode: 0 } } }); expect(first.taken()).toBe(0);
    first.stream.setPermissions('edits'); first.cli({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } }); expect(first.taken()).toBe(1); expect(first.journal.length).toBeLessThan(5000);
    const quiet = keep('codex', first.journal, true); expect(quiet.failure).toBeNull(); expect(fields(quiet.raw)).toEqual(fields(first.raw));
    first.stream.send('two', []);
    const again = keep('codex', first.journal, true); expect(again.failure).toBeNull(); expect(JSON.parse(first.written.at(-1)!)).toMatchObject({ id: 4, method: 'turn/start', params: { threadId: 'thread-1', sandboxPolicy: { type: 'workspaceWrite' } } });
    again.cli({ id: 4, result: { turn: { id: 'turn-2' } } }, { id: 'ask-2', method: 'item/commandExecution/requestApproval', params: { command: 'ls' } });
    expect(again.events.at(-1)).toMatchObject({ type: 'permission', requestId: 'codex-scope-2' });
  });

  describe('after a stretch longer than the runner keeps', () => {
    afterEach(() => vi.useRealTimers());
    const huge = 'x'.repeat(JOURNAL_BYTES + 1); const settle = () => { vi.advanceTimersByTime(CHECKPOINT_SETTLES_MS); vi.runAllTimers(); };
    const lifecycle = { type: 'system', subtype: 'command_lifecycle', state: 'completed' };
    const toolResult = (content: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] } });

    it('takes Claude Code\'s record up again at the last line after the reply, though the runner refused it at the reply\'s end', () => {
      vi.useFakeTimers(); const first = claudeChat(); first.cli(toolResult(huge)); expect(first.journal.overflowed).toBe(true); expect(first.tape.lost).toBe(true);
      // The runner has read the line after the end before Trace's checkpoint reaches it: that one is refused, the next is not.
      first.together(result, lifecycle); expect(first.taken()).toBe(2); expect(first.journal.overflowed).toBe(false);
      expect(first.tape.lost).toBe(true); settle(); expect(first.tape.lost).toBe(false);
      first.stream.send('two', []); first.cli(echo(first.written.at(-1)!));
      const again = keep('claude', first.journal, true); expect(again.failure).toBeNull(); expect(fields(again.raw)).toEqual(fields(first.raw));
      // Counted from the checkpoint on: the next is made once the record has grown by as much again.
      first.together(result, lifecycle); expect(first.taken()).toBe(2); first.cli(toolResult(big), result); expect(first.taken()).toBe(3);
    });

    it('does so for Codex too', () => {
      vi.useFakeTimers(); const first = keep('codex'); first.stream.start(); first.cli({ id: 1, result: {} }, { id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt' } });
      first.stream.send('one', []); first.cli({ id: 3, result: { turn: { id: 'turn-1' } } }, { method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c', aggregatedOutput: huge, exitCode: 0 } } }); expect(first.tape.lost).toBe(true);
      first.together({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } }, { method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'idle' } } });
      expect(first.journal.overflowed).toBe(false); settle(); expect(first.tape.lost).toBe(false);
      const again = keep('codex', first.journal, true); expect(again.failure).toBeNull(); expect(fields(again.raw)).toEqual(fields(first.raw));
    });

    it('stays lost while the runner has refused every checkpoint, and tries again at the next reply\'s end', () => {
      vi.useFakeTimers(); const first = claudeChat(); first.cli(toolResult(huge));
      // The output after the end begins a reply of its own, so no later line is a quiet one.
      const agent = { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't', task_type: 'local_agent' }] };
      first.together(result, agent); expect(first.taken()).toBe(1); settle(); expect(first.tape.lost).toBe(true); expect(first.journal.overflowed).toBe(true);
      first.cli({ ...agent, tasks: [] }); first.cli(result); expect(first.journal.overflowed).toBe(false); settle(); expect(first.tape.lost).toBe(false);
    });
  });

  it('replays a change of model and effort, for Claude Code and Codex, from a whole record and from a checkpoint', () => {
    const first = claudeChat(); first.stream.setModel!({ model: 'claude-sonnet-5-6', effort: 'low' }); const [model, effort] = first.written.slice(-2).map((line) => (JSON.parse(line) as { request_id: string }).request_id);
    const answers = [{ type: 'control_response', response: { subtype: 'success', request_id: model, response: { model: 'claude-sonnet-5-6' } } }, { type: 'control_response', response: { subtype: 'success', request_id: effort } }];
    // Not at rest until Claude has answered both.
    first.cli({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: big }] } }, result); expect(first.taken()).toBe(0);
    first.cli(answers[0]); expect(first.taken()).toBe(0); first.cli(answers[1]); expect(first.taken()).toBe(1); expect(first.events.slice(-2)).toEqual([{ type: 'model', model: 'claude-sonnet-5-6' }, { type: 'model', effort: 'low' }]);
    const again = keep('claude', first.journal, true); expect(again.failure).toBeNull(); expect(fields(again.raw)).toEqual(fields(first.raw));
    const other = keep('codex'); other.stream.start(); other.cli({ id: 1, result: {} }, { id: 2, result: { thread: { id: 'thread-1' }, model: 'gpt' } });
    other.stream.setModel!({ model: 'gpt-next', effort: 'high' }); const whole = keep('codex', other.journal, true); expect(whole.failure).toBeNull(); expect(whole.sent.at(-1)).toEqual({ do: 'model', model: 'gpt-next', effort: 'high' });
  });

  it('has every field of a stream: saved, or empty at a checkpoint', () => {
    // A field added to a stream fails here until it is saved (ClaudeStream.save, CodexStream.save) or checked there to be empty.
    const built = ['write', 'emit', 'ids', 'timers', 'options', 'launchLevel', 'showEffort', 'onward'];
    const claudeEmpty = ['lines', 'pending', 'modeRequests', 'choices', 'settings', 'owed', 'waiting', 'lost', 'stopping', 'ending', 'agents', 'held', 'timer'];
    const codexEmpty = ['lines', 'calls', 'questions', 'followUps', 'approvals', 'edits', 'changing', 'turnId', 'queued', 'failed', 'turning', 'steered', 'quiet'];
    const first = claudeChat(); first.cli(result); const names = (stream: ChatStream) => Object.keys(stream).filter((name) => !built.includes(name)).sort();
    expect(names(first.raw)).toEqual([...Object.keys(first.raw.save!()!), ...claudeEmpty].sort());
    const other = keep('codex'); other.stream.start(); other.cli({ id: 1, result: {} }, { id: 2, result: { thread: { id: 'thread-1' } } });
    expect(names(other.raw)).toEqual([...Object.keys(other.raw.save!()!), ...codexEmpty].sort());
  });

  it('from another version is not taken up', () => {
    const first = claudeChat(); first.cli({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: big }] } }, result); expect(first.taken()).toBe(1);
    const entry = decodeJournal(first.journal.encode()).entries[0]; const other = new Journal(); other.add('note', Buffer.concat([entry.data.subarray(0, 6), Buffer.from(entry.data.subarray(6).toString().replace('"v":1', '"v":2'))]));
    expect(keep('claude', other, true).failure).toBe('drift');
  });
});
