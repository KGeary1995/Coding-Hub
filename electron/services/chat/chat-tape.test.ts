import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { decodeJournal, Journal } from '../runner/journal';
import { ChatTape, SEED, seededIds, type ChatAction } from './chat-tape';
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
    if (action.do === 'start') stream.start(); else if (action.do === 'send') stream.send(action.text, action.images); else if (action.do === 'answer') stream.answer(action.requestId, action.allow, action.allowEdits, action.answers, action.reason);
    else if (action.do === 'interrupt') stream.interrupt(); else if (action.do === 'compact') stream.compact?.(); else if (action.do === 'permissions') stream.setPermissions(action.level); else if (action.do === 'read-only') stream.setReadOnly(action.value);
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
