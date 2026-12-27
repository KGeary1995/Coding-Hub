import { describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { ClaudeStream, limitNotice, resetTime, STRICT_REFUSED } from './claude-stream';
import { Lines, readLines } from './lines';

describe('Claude chat protocol', () => {
  it('updates the header only for a confirmed effort change and ignores stale defaults', () => {
    for (const live of [false, true]) {
      const events: ChatEvent[] = [];
      const stream = new ClaudeStream(() => {}, e => events.push(e), 'ask', 'ask', () => 'id', undefined, live);
      const push = (data: object) => stream.push(JSON.stringify({ session_id: 'session', ...data }) + '\n');
      stream.send('/effort xhigh', []);
      push({ type: 'system', subtype: 'init', model: 'opus', per_turn_effort_active: true });
      push({ type: 'result', subtype: 'success', result: 'Set effort level to xhigh (this session only): More work' });
      push({ type: 'control_response', response: { request_id: 'id', subtype: 'success', response: { applied: { effort: 'low' } } } });
      stream.send('/effort high', []);
      push({ type: 'result', is_error: true, result: 'Set effort level to high' });
      expect(events.filter(e => e.type === 'ready').at(-1)).toMatchObject({ effort: 'Extra High' });
      stream.send('/effort auto', []);
      push({ type: 'result', subtype: 'success', result: 'Effort level set to auto (this session only)' });
      expect(events.filter(e => e.type === 'ready').at(-1)).toMatchObject({ effort: 'Auto' });
    }
  });
  it('reports only the applied effort, ignoring superseded settings and keeping them out of runner chats', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; let id = 0;
    const write = (line: string) => written.push(JSON.parse(line));
    const emit = (event: ChatEvent) => events.push(event);
    const stream = new ClaudeStream(write, emit, 'ask', 'ask', () => 'id-' + ++id, undefined, true);
    const init = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session', model: 'claude-opus-5-5', per_turn_effort_active: true }) + '\n';
    const settings = (request_id: string, effort: string) => stream.push(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { applied: { effort }, sources: ['private config'] } } }) + '\n');
    stream.push(init); stream.push(init);
    expect(written[0]).toMatchObject({ request: { subtype: 'get_settings' } });
    settings('id-1', 'low'); expect(events).toHaveLength(2);
    settings('id-2', 'high');
    expect(events.at(-1)).toEqual({ type: 'ready', conversationId: 'session', model: 'claude-opus-5-5', effort: 'High' });
    new ClaudeStream(write, emit).push(init);
    expect(written).toHaveLength(2);
  });
  it('skips lines that are not messages instead of throwing', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    expect(() => stream.push('null\n[1]\n"text"\n{"type":"assistant","message":null}\n{"type":"control_request","request":null}\n')).not.toThrow();
    expect(events.filter((event) => event.type === 'assistant' || event.type === 'permission')).toEqual([]);
  });
  it('lists the commands Claude answers initialize with, and again when they change (2.1.339)', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; let id = 0;
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'ask', 'ask', () => `id-${++id}`);
    stream.start(); expect(written[0]).toEqual({ type: 'control_request', request_id: 'id-1', request: { subtype: 'initialize', hooks: null } });
    const commands = [{ name: 'context', description: 'Show current context usage', argumentHint: '', builtin: true }];
    const push = (value: unknown) => stream.push(JSON.stringify(value) + '\n');
    push({ type: 'control_response', response: { subtype: 'success', request_id: 'id-1', response: { commands, models: [] } } });
    expect(events).toEqual([{ type: 'commands', commands: [{ name: 'context', description: 'Show current context usage', source: 'claude' }] }]);
    push({ type: 'system', subtype: 'commands_changed', commands: [...commands, { name: 'mcp__x__review', description: 'Review (MCP)', descriptionEnding: ' (MCP)' }] });
    expect(events.at(-1)).toEqual({ type: 'commands', commands: [{ name: 'context', description: 'Show current context usage', source: 'claude' }, { name: 'mcp__x__review', description: 'Review', source: 'mcp' }] });
    // An answer without commands, or another request's answer, lists nothing.
    push({ type: 'control_response', response: { subtype: 'error', request_id: 'id-1', error: 'no' } });
    push({ type: 'control_response', response: { subtype: 'success', request_id: 'other', response: { commands } } });
    expect(events).toHaveLength(2);
  });
  it('compacts by sending /compact as the message, which Claude Code takes as the command (1.43.0)', () => {
    const written: Record<string, unknown>[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {});
    stream.compact(); expect(JSON.stringify(written.at(-1))).toContain('"text":"/compact"');
  });
  it('answers Claude’s questions (AskUserQuestion) in the input it gets back, and a plain Allow leaves the input as it was', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event));
    const input = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }], multiSelect: false }] };
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, requires_user_interaction: true } }) + '\n');
    expect(stream.answer('q1', true, false, { 'Which colour?': 'Blue' })).toBe(true);
    expect(written.at(-1)).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: 'q1', response: { behavior: 'allow', updatedInput: { ...input, answers: { 'Which colour?': 'Blue' } } } } });
    // The thread carries the answers, so every window shows what was chosen; a Skip carries none.
    expect(events.at(-1)).toEqual({ type: 'permission-done', requestId: 'q1', answers: { 'Which colour?': 'Blue' } });
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'q2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, requires_user_interaction: true } }) + '\n');
    stream.answer('q2', false, false, { 'Which colour?': 'Blue' }); expect(events.at(-1)).toEqual({ type: 'permission-done', requestId: 'q2' });
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'b1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }) + '\n');
    stream.answer('b1', true); expect(written.at(-1)).toMatchObject({ response: { response: { behavior: 'allow', updatedInput: { command: 'ls' } } } });
  });
  it('names the tool call a request asks about, when Claude says it, so its card shows the answer', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'b1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1' } }) + '\n');
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'b2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }) + '\n');
    expect(events.map((event) => event.type === 'permission' ? event.toolUseId : null)).toEqual(['toolu_1', undefined]);
  });
  it('declines a request with what the person wrote instead, so Claude is told it (T3 Code)', () => {
    const written: Record<string, unknown>[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {});
    const ask = (id: string) => stream.push(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -r dist' } } }) + '\n');
    ask('b1'); stream.answer('b1', false, false, undefined, 'Keep dist; clean build/ instead.');
    expect(written.at(-1)).toEqual({ type: 'control_response', response: { subtype: 'success', request_id: 'b1', response: { behavior: 'deny', message: 'The person declined this in Trace and wrote instead: Keep dist; clean build/ instead.' } } });
    ask('b2'); stream.answer('b2', false); expect(written.at(-1)).toMatchObject({ response: { response: { behavior: 'deny', message: 'The person declined this in Trace.' } } });
  });
  it('takes a message during a reply: the reply ends only when Claude has taken in every message sent, Stop included (1.56.0)', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; let id = 0;
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'ask', 'ask', () => `id-${++id}`);
    const echo = (uuid: unknown) => stream.push(JSON.stringify({ type: 'user', isReplay: true, uuid, message: { role: 'user', content: [{ type: 'text', text: 'x' }] } }) + '\n');
    const result = (extra: Record<string, unknown> = {}) => stream.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', ...extra }) + '\n');
    const dones = () => events.filter((event) => event.type === 'done').length;
    stream.send('first', []); const first = written.at(-1)!.uuid; expect(first).toBe('id-1'); echo(first);
    // Sent during the reply and taken into it: one result answers both.
    stream.send('second', []); echo(written.at(-1)!.uuid); result(); expect(dones()).toBe(1);
    // Sent as the reply ends: its result is not yet the reply's end; the next one is.
    stream.send('third', []); stream.send('fourth', []); const third = written.at(-2)!.uuid; const fourth = written.at(-1)!.uuid;
    echo(third); result(); expect(dones()).toBe(1);
    echo(fourth); result(); expect(dones()).toBe(2);
    // Stop with a message waiting: Claude answers it next, and the thread says so.
    stream.send('fifth', []); echo(written.at(-1)!.uuid); stream.send('sixth', []); const sixth = written.at(-1)!.uuid;
    stream.interrupt(); result({ subtype: 'error_during_execution', is_error: true, result: '' });
    expect(events.at(-1)).toEqual({ type: 'notice', text: 'Stopped. Claude goes on with the message you sent since.' }); expect(dones()).toBe(2);
    echo(sixth); result(); expect(dones()).toBe(3);
    // Stop, then a message written at once: the stopped reply still says it was stopped, not that it failed.
    stream.send('seventh', []); echo(written.at(-1)!.uuid); stream.interrupt(); stream.send('eighth', []); const eighth = written.at(-1)!.uuid;
    result({ subtype: 'error_during_execution', is_error: true, result: '' });
    expect(events.at(-1)).toEqual({ type: 'notice', text: 'Stopped. Claude goes on with the message you sent since.' });
    echo(eighth); result(); expect(dones()).toBe(4); expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
  });
  describe('a message taken in without its echo (Claude Code 2.1.339, absorbed_mid_turn)', () => {
    const setup = () => {
      const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; let id = 0;
      const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'ask', 'ask', () => `id-${++id}`);
      const push = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n');
      const echo = (uuid: unknown) => push({ type: 'user', isReplay: true, uuid, message: { role: 'user', content: [{ type: 'text', text: 'x' }] } });
      const lifecycle = (uuid: unknown, state: string) => push({ type: 'command_lifecycle', command_uuid: uuid, state, uuid: 'l', session_id: 's' });
      const result = (extra: Record<string, unknown> = {}) => push({ type: 'result', subtype: 'success', is_error: false, result: 'ok', ...extra });
      const send = (text: string) => { stream.send(text, []); return written.at(-1)!.uuid as string; };
      const dones = () => events.filter((event) => event.type === 'done').length;
      return { events, stream, written, push, echo, lifecycle, result, send, dones };
    };
    it('Claude Code 2.1.353 (recorded 2026-12-19): a message sent mid-reply is answered as a reply of its own, or joins a tool wait; one done each time', () => {
      const a = setup(); const first = a.send('first'); a.lifecycle(first, 'queued'); a.lifecycle(first, 'started'); a.echo(first);
      const second = a.send('second'); a.lifecycle(second, 'queued');
      a.result({ user_message_uuids: [first] }); a.lifecycle(first, 'completed'); expect(a.dones()).toBe(0);
      a.lifecycle(second, 'started'); a.push({ type: 'system', subtype: 'init' }); a.echo(second); a.result({ user_message_uuids: [second] }); a.lifecycle(second, 'completed');
      expect(a.dones()).toBe(1);
      // Sent during a tool call, it is echoed once the tool returns and one result answers both.
      const b = setup(); const one = b.send('one'); b.lifecycle(one, 'started'); b.echo(one); b.push({ type: 'system', subtype: 'task_started' });
      const two = b.send('two'); b.lifecycle(two, 'queued'); b.push({ type: 'system', subtype: 'task_notification' }); b.echo(two); b.lifecycle(two, 'started');
      b.result({ user_message_uuids: [one, two] }); b.lifecycle(two, 'completed'); b.lifecycle(one, 'completed');
      expect(b.dones()).toBe(1); expect(b.events.at(-1)).toMatchObject({ type: 'done', isError: false });
    });
    it('counts a message Claude started (command_lifecycle) or answered (the result’s user_message_uuids) as taken in, but not one only queued', () => {
      const { echo, lifecycle, result, send, dones } = setup();
      const first = send('first'); echo(first); lifecycle(first, 'started');
      // Started mid-turn, echo or not: one result answers both.
      const second = send('second'); lifecycle(second, 'queued'); lifecycle(second, 'started'); result(); expect(dones()).toBe(1);
      // Listed by the result that answered it, with no other sign.
      const third = send('third'); echo(third); const fourth = send('fourth'); result({ user_message_uuids: [third, fourth] }); expect(dones()).toBe(2);
      // Only queued as the reply ends: it starts a reply of its own, so this result is not the end.
      const fifth = send('fifth'); echo(fifth); const sixth = send('sixth'); lifecycle(sixth, 'queued'); result({ user_message_uuids: [fifth] }); expect(dones()).toBe(2);
      lifecycle(sixth, 'started'); echo(sixth); result({ user_message_uuids: [sixth] }); expect(dones()).toBe(3);
    });
    it('ends the turn once Claude, with a message never echoed, shows no sign of work for 15 seconds; later replies end as usual', () => {
      vi.useFakeTimers();
      try {
        const { events, push, echo, result, send, dones } = setup();
        echo(send('first')); send('Fix everything'); result();
        // A line that is not work (a prompt suggestion, a limit) does not put the end off.
        vi.advanceTimersByTime(5000); push({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }); push({ type: 'command_lifecycle', command_uuid: 'id-1', state: 'completed' });
        vi.advanceTimersByTime(9999); expect(dones()).toBe(0); vi.advanceTimersByTime(1); expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
        echo(send('next')); result(); expect(dones()).toBe(2);
        vi.advanceTimersByTime(60000); expect(dones()).toBe(2); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('does not end a reply that a message sent as the last one ended starts, nor one the person starts meanwhile', () => {
      vi.useFakeTimers();
      try {
        const { push, echo, lifecycle, result, send, dones } = setup();
        echo(send('first')); const second = send('second'); result();
        // Its own reply starts: the watch stops, and that reply's tools may run in silence as long as they take.
        vi.advanceTimersByTime(1000); lifecycle(second, 'started'); echo(second); push({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } });
        vi.advanceTimersByTime(120000); expect(dones()).toBe(0); result(); expect(dones()).toBe(1);
        // A message never echoed, then one the person sends: Claude works on it, however long; its end then watches again.
        echo(send('third')); send('lost'); result(); vi.advanceTimersByTime(10000);
        const fifth = send('fifth'); vi.advanceTimersByTime(120000); expect(dones()).toBe(1);
        echo(fifth); result({ user_message_uuids: [fifth] }); expect(dones()).toBe(1); vi.advanceTimersByTime(15000); expect(dones()).toBe(2);
      } finally { vi.useRealTimers(); }
    });
    it('keeps the end of an error, waits while an approval is open, and leaves no timer after close', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, echo, result, send, dones } = setup();
        echo(send('first')); send('lost'); result({ subtype: 'error_during_execution', is_error: true, result: 'It broke.' });
        expect(events.at(-1)).toEqual({ type: 'notice', text: 'It broke.' });
        vi.advanceTimersByTime(15000); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'It broke.' });
        // An approval left open (a background subagent's) keeps it waiting for the person.
        echo(send('again')); send('lost'); push({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }); result();
        vi.advanceTimersByTime(60000); expect(dones()).toBe(1);
        stream.answer('r1', false); vi.advanceTimersByTime(15000); expect(dones()).toBe(2);
        echo(send('more')); send('lost'); result(); stream.close(); vi.advanceTimersByTime(60000); expect(dones()).toBe(2); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('watches again after a turn Claude started itself (a background command reported back) took the watch’s place', () => {
      vi.useFakeTimers();
      try {
        const { events, push, echo, result, send, dones } = setup();
        echo(send('first')); send('lost'); result();
        // Within the 15 seconds the notification's turn begins (its words stop the watch); its result starts it again.
        vi.advanceTimersByTime(5000); push({ type: 'assistant', message: { id: 'n', content: [{ type: 'text', text: 'The build finished.' }] } });
        vi.advanceTimersByTime(30000); expect(dones()).toBe(0);
        result({ origin: { kind: 'task-notification' } }); expect(events.some((event) => event.type === 'settled')).toBe(false);
        vi.advanceTimersByTime(14999); expect(dones()).toBe(0); vi.advanceTimersByTime(1); expect(dones()).toBe(1);
        // With no reply of Trace's owed, a notification's turn only settles, and nothing is watched.
        result({ origin: { kind: 'task-notification' } }); expect(events.at(-1)).toEqual({ type: 'settled' }); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('watches again when a held turn’s follow-up (a notification’s result) leaves a message never taken in', () => {
      vi.useFakeTimers();
      try {
        const { push, echo, result, send, dones } = setup();
        echo(send('use an agent')); push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't', task_type: 'local_agent' }] }); result(); send('lost');
        push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }); vi.advanceTimersByTime(5000);
        push({ type: 'assistant', message: { id: 'f', content: [{ type: 'text', text: 'The agent found it.' }] } }); result({ origin: { kind: 'task-notification' } });
        expect(dones()).toBe(0); vi.advanceTimersByTime(14999); expect(dones()).toBe(0); vi.advanceTimersByTime(1); expect(dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
    it('waits as long as it takes for a message Claude started, compacting first, with no line meanwhile', () => {
      vi.useFakeTimers();
      try {
        const { push, echo, lifecycle, result, send, dones } = setup();
        // As 2.1.339 sends it (checked 2026-12-10): queued at once, started and compacting 2 ms after the result before it.
        echo(send('first')); const second = send('/compact'); lifecycle(second, 'queued'); result();
        lifecycle(second, 'started'); push({ type: 'system', subtype: 'status', status: 'compacting' });
        vi.advanceTimersByTime(60000); expect(dones()).toBe(0);
        push({ type: 'system', subtype: 'compact_boundary' }); echo(second); result({ user_message_uuids: [second] }); expect(dones()).toBe(1);
        // A Claude that marks nothing: its turn's `init` is enough (a `status` alone is not: see the next test).
        echo(send('third')); const fourth = send('fourth'); result(); push({ type: 'system', subtype: 'init', session_id: 's', model: 'm' });
        vi.advanceTimersByTime(60000); expect(dones()).toBe(1); echo(fourth); result(); expect(dones()).toBe(2);
      } finally { vi.useRealTimers(); }
    });
    it('ends the stuck reply at Stop, though no turn is running to send a result; a late result ends nothing more', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, written, push, echo, result, send, dones } = setup();
        echo(send('first')); send('Fix everything'); result(); expect(dones()).toBe(0);
        stream.interrupt(); expect(written.at(-1)).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } });
        // Lines Claude sends while idle do not put it off.
        push({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });
        vi.advanceTimersByTime(2999); expect(dones()).toBe(0); vi.advanceTimersByTime(1);
        expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
        push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }); expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'settled' });
        echo(send('next')); result(); expect(dones()).toBe(2); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
        // A Stop Claude answers ends once, with its own result; Stop with nothing owed starts no wait.
        echo(send('again')); stream.interrupt(); push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }); expect(dones()).toBe(3);
        // Its end says Stopped, as the watch does, not the CLI's own words for it (1.72 audit: they read as an error).
        expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
        echo(send('once more')); stream.interrupt(); push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Interrupted by the person.' }); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
        // A turn that ends in an error with no Stop keeps the CLI's words.
        echo(send('last')); push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'The API returned 529.' }); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'The API returned 529.' });
        stream.interrupt(); vi.advanceTimersByTime(60000); expect(dones()).toBe(5); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('does not end at Stop a turn under way while it still answers: the message waiting is answered next', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, echo, lifecycle, result, send, dones } = setup();
        const first = send('first'); echo(first); push({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'Working.' }] } });
        const second = send('second'); lifecycle(second, 'queued'); stream.interrupt();
        // Each line of the stopped turn gives it STOP_QUIET_MS more; the stopped message is cancelled, not waiting.
        vi.advanceTimersByTime(9000); push({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }); vi.advanceTimersByTime(9000); expect(dones()).toBe(0);
        lifecycle(first, 'cancelled');
        result({ subtype: 'error_during_execution', is_error: true, result: '' });
        expect(events.at(-1)).toEqual({ type: 'notice', text: 'Stopped. Claude goes on with the message you sent since.' }); expect(dones()).toBe(0);
        lifecycle(second, 'started'); echo(second); vi.advanceTimersByTime(60000); result(); expect(dones()).toBe(1);
        expect(events.filter((event) => event.type === 'done')).toEqual([{ type: 'done', isError: false, error: null }]);
      } finally { vi.useRealTimers(); }
    });
    it('lets a message start after a Stop that came between two replies, and does not call it Stopped while Claude works', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, echo, lifecycle, result, send, dones } = setup();
        echo(send('first')); const second = send('second'); result(); stream.interrupt();
        // The message starts: Stop's wait gives way to that reply, whose tools may run in silence.
        vi.advanceTimersByTime(1000); lifecycle(second, 'started'); echo(second); vi.advanceTimersByTime(60000); expect(dones()).toBe(0);
        push({ type: 'assistant', message: { id: 'b', content: [{ type: 'text', text: 'Done.' }] } }); result(); expect(dones()).toBe(1); expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
      } finally { vi.useRealTimers(); }
    });
    it('still says Stopped for a late result once a message was sent right after Stop ended the reply itself', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, echo, result, send, dones } = setup();
        echo(send('first')); send('lost'); result(); stream.interrupt(); vi.advanceTimersByTime(3000); expect(dones()).toBe(1);
        const next = send('next'); result({ subtype: 'error_during_execution', is_error: true, result: '' });
        expect(events.at(-1)).toEqual({ type: 'notice', text: 'Stopped. Claude goes on with the message you sent since.' });
        echo(next); result(); expect(dones()).toBe(2); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
      } finally { vi.useRealTimers(); }
    });
    it('is not put off by a line Claude sends while idle (a mode change’s status, a request that is not an approval)', () => {
      vi.useFakeTimers();
      try {
        const { stream, push, echo, result, send, dones } = setup();
        echo(send('first')); send('lost'); result();
        // As 2.1.339 answers set_permission_mode while idle (checked 2026-12-10): its control_response, then a status.
        vi.advanceTimersByTime(1000); stream.setPermissions('edits'); push({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' });
        push({ type: 'control_request', request_id: 'x1', request: { subtype: 'mcp_message', server_name: 's' } });
        vi.advanceTimersByTime(13999); expect(dones()).toBe(0); vi.advanceTimersByTime(1); expect(dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
    it('makes Stop end a reply whose turn seemed to begin but never sent a result, and keeps waiting while it answers', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, echo, result, send, dones } = setup();
        echo(send('first')); send('lost'); result();
        push({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'Partial.' }] } }); vi.advanceTimersByTime(600000); expect(dones()).toBe(0);
        // Stop: nothing of a turn comes for STOP_QUIET_MS, and the reply ends as Stopped; pressed again meanwhile, it keeps its time.
        stream.interrupt(); vi.advanceTimersByTime(5000); stream.interrupt(); vi.advanceTimersByTime(4999); expect(dones()).toBe(0);
        vi.advanceTimersByTime(1); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' }); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('keeps the owed reply’s error when a notification’s turn comes before the watch ends it', () => {
      vi.useFakeTimers();
      try {
        const { events, push, echo, result, send } = setup();
        echo(send('first')); send('lost'); result({ subtype: 'error_during_execution', is_error: true, result: 'It broke.' });
        push({ type: 'assistant', message: { id: 'n', content: [{ type: 'text', text: 'The build finished.' }] } }); result({ origin: { kind: 'task-notification' } });
        vi.advanceTimersByTime(15000); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'It broke.' });
      } finally { vi.useRealTimers(); }
    });
    it('forgets that error once the reply ends, a held turn’s end included, so a later reply does not report it', () => {
      vi.useFakeTimers();
      try {
        const { events, push, echo, lifecycle, result, send, dones } = setup();
        echo(send('first')); const second = send('second'); result({ subtype: 'error_during_execution', is_error: true, result: 'It broke.' });
        // The message waiting starts its own reply, which a background subagent holds; the hold's timer ends it.
        lifecycle(second, 'started'); echo(second); push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't', task_type: 'local_agent' }] }); result();
        push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }); vi.advanceTimersByTime(15000);
        expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
        // Much later a reply goes well, with a message lost: it ends as it went.
        echo(send('third')); send('lost'); result(); vi.advanceTimersByTime(15000);
        expect(dones()).toBe(2); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
      } finally { vi.useRealTimers(); }
    });
    it('ends with how the reply since the last message went, whether a message was lost or not (the error was said already)', () => {
      vi.useFakeTimers();
      try {
        const { events, echo, result, send } = setup();
        // A message lost: an error, then the person writes again, and that goes well.
        echo(send('first')); send('lost'); result({ subtype: 'error_during_execution', is_error: true, result: 'It broke.' });
        expect(events.at(-1)).toEqual({ type: 'notice', text: 'It broke.' });
        echo(send('again')); result(); vi.advanceTimersByTime(15000); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
        // None lost: the same, at once.
        echo(send('one')); const two = send('two'); result({ subtype: 'error_during_execution', is_error: true, result: 'It broke.' });
        echo(two); result(); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
      } finally { vi.useRealTimers(); }
    });
    it('does not say Stopped for a later error once a reply Stop ended itself is behind a turn that began since', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, echo, lifecycle, result, send, dones } = setup();
        echo(send('first')); send('lost'); result(); stream.interrupt(); vi.advanceTimersByTime(3000); expect(dones()).toBe(1);
        const next = send('next'); lifecycle(next, 'started'); echo(next); send('more');
        result({ subtype: 'error_during_execution', is_error: true, result: 'It failed.' });
        expect(events.at(-1)).toEqual({ type: 'notice', text: 'It failed.' });
      } finally { vi.useRealTimers(); }
    });
    it('ends a turn held for a background subagent when a message sent meanwhile never shows up', () => {
      vi.useFakeTimers();
      try {
        const { push, echo, result, send, dones } = setup();
        echo(send('use an agent')); push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't', task_type: 'local_agent' }] }); result(); send('lost');
        push({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }); vi.advanceTimersByTime(14999); expect(dones()).toBe(0);
        vi.advanceTimersByTime(1); expect(dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
  });
  it('without echoes (an older Claude, the fixtures) ends the reply at each result, as before', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.send('one', []); stream.send('two', []); stream.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
  });
  it('closes an approval Claude withdraws, and then ignores an answer to it', () => {
    const events: ChatEvent[] = []; const written: string[] = []; const stream = new ClaudeStream((line) => written.push(line), (event) => events.push(event));
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }) + '\n');
    expect(events.at(-1)).toMatchObject({ type: 'permission', requestId: 'r1' });
    stream.push(JSON.stringify({ type: 'control_cancel_request', request_id: 'r1' }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'permission-done', requestId: 'r1' });
    expect(stream.answer('r1', true)).toBe(false); expect(written).toEqual([]);
  });
  it('changes its model and effort while running, says what Claude took, and keeps the old one when it refuses', () => {
    const events: ChatEvent[] = []; const written: { request_id: string; request: Record<string, unknown> }[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event));
    const answer = (index: number, response: Record<string, unknown>) => stream.push(JSON.stringify({ type: 'control_response', response: { request_id: written[index].request_id, ...response } }) + '\n');
    stream.setModel({ model: 'claude-haiku-5-5', effort: null }); stream.setModel({ effort: 'xhigh' });
    expect(written.map((line) => line.request)).toEqual([{ subtype: 'set_model', model: 'claude-haiku-5-5' }, { subtype: 'apply_flag_settings', settings: { effortLevel: null } }, { subtype: 'apply_flag_settings', settings: { effortLevel: 'xhigh' } }]);
    expect(events).toEqual([]);
    answer(0, { subtype: 'success', response: { model: 'claude-haiku-5-5' } }); answer(1, { subtype: 'success' }); answer(2, { subtype: 'success' });
    expect(events).toEqual([{ type: 'model', model: 'claude-haiku-5-5' }, { type: 'model', effort: null }, { type: 'model', effort: 'xhigh' }]);
    // The next turn's init names the model, and the effort chosen stays in the header with it.
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-haiku-5-5' }) + '\n'); expect(events.at(-1)).toEqual({ type: 'ready', conversationId: 's', model: 'claude-haiku-5-5', effort: 'Extra High' });
    stream.setModel({ model: 'no-such-model' }); answer(3, { subtype: 'error', error: "Model 'no-such-model' not found" });
    expect(events.at(-1)).toEqual({ type: 'notice', text: "Claude did not change its model: Model 'no-such-model' not found." });
  });
  it('says when a change begins: a model with the reply’s next step, an effort with the next message; nothing for one changed back', () => {
    const events: ChatEvent[] = []; const written: { request_id: string }[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event));
    const feed = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n'); const said = () => events.flatMap((event) => event.type === 'notice' ? [event.text] : []);
    const choose = (change: { model?: string; effort?: string }) => { const from = written.length; stream.setModel(change); for (const line of written.slice(from)) feed({ type: 'control_response', response: { request_id: line.request_id, subtype: 'success' } }); };
    const init = (model: string) => feed({ type: 'system', subtype: 'init', session_id: 's', model }); const step = (id: string, model: string) => feed({ type: 'stream_event', event: { type: 'message_start', message: { id, model } } }); const end = () => feed({ type: 'result', subtype: 'success', is_error: false });
    stream.send('one', []); init('claude-opus-5-6'); step('a', 'claude-opus-5-6'); expect(said()).toEqual([]);
    choose({ model: 'claude-haiku-5-5' }); expect(events.at(-1)).toEqual({ type: 'model', model: 'claude-haiku-5-5' }); choose({ effort: 'low' }); expect(events.at(-1)).toEqual({ type: 'model', effort: 'low', next: true });
    // A step asked for before the change came still runs on the old one.
    step('b', 'claude-opus-5-6'); expect(said()).toEqual([]); step('c', 'claude-haiku-5-5'); expect(said()).toEqual(['Now using Haiku 5.5.']); step('d', 'claude-haiku-5-5'); end();
    stream.send('two', []); init('claude-haiku-5-5'); expect(said().slice(1)).toEqual(['Now using Haiku 5.5, Low.']);
    choose({ model: 'claude-opus-5-6' }); choose({ model: 'claude-haiku-5-5' }); step('e', 'claude-haiku-5-5'); end(); stream.send('three', []); init('claude-haiku-5-5'); expect(said()).toHaveLength(2);
    // A subagent's own model is not the chat's.
    feed({ type: 'stream_event', parent_tool_use_id: 't', event: { type: 'message_start', message: { id: 'f', model: 'claude-sonnet-5-6' } } }); expect(said()).toHaveLength(2);
  });
  it.each([['reported by Claude', true], ['known from the launch (a kept chat is never asked)', false]])('says nothing for an effort changed and changed back to the one it started on, %s', (_how, asked) => {
    const events: ChatEvent[] = []; const written: { request_id: string; request?: { subtype?: string } }[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'ask', 'ask', undefined, undefined, asked, asked ? undefined : 'high');
    const feed = (message: Record<string, unknown>) => { const from = written.length; stream.push(JSON.stringify(message) + '\n'); for (const line of written.slice(from)) if (line.request?.subtype === 'get_settings') stream.push(JSON.stringify({ type: 'control_response', response: { request_id: line.request_id, subtype: 'success', response: { applied: { effort: now } } } }) + '\n'); };
    let now = 'high'; const said = () => events.flatMap((event) => event.type === 'notice' ? [event.text] : []);
    const choose = (effort: string) => { now = effort; const from = written.length; stream.setModel({ effort }); for (const line of written.slice(from)) feed({ type: 'control_response', response: { request_id: line.request_id, subtype: 'success' } }); };
    const turn = (text: string, during: () => void = () => {}) => { stream.send(text, []); feed({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5-6', per_turn_effort_active: true }); during(); feed({ type: 'result', subtype: 'success' }); };
    turn('one', () => { choose('low'); choose('high'); }); turn('two'); expect(said()).toEqual([]);
    turn('three', () => choose('low')); turn('four'); expect(said()).toEqual(['Now using Opus 5.6, Low.']);
  });
  it('changes permission mode while running, keeps a Round Table reviewer in plan mode, and returns Ask to the person’s own mode', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event));
    const modes = () => written.map((line) => (line.request as { mode?: string } | undefined)?.mode).filter(Boolean);
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'acceptEdits', session_id: 's' }) + '\n');
    stream.setPermissions('full'); stream.setPermissions('full');
    expect(modes()).toEqual(['bypassPermissions']);
    stream.setReadOnly(true); stream.setPermissions('edits');
    expect(modes()).toEqual(['bypassPermissions', 'plan']);
    stream.setReadOnly(false); stream.setPermissions('ask');
    // Ask is the mode Claude started in with the person's settings, not a fixed default.
    expect(modes()).toEqual(['bypassPermissions', 'plan', 'acceptEdits', 'acceptEdits']);
    const refused = written[0].request_id;
    stream.push(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: refused, error: 'not launched with it' } }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'notice', text: 'Claude did not change its permissions: not launched with it.' });
  });
  it('keeps the person’s own mode for Ask when a later turn’s init reports the mode Trace set', () => {
    const written: Record<string, unknown>[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {});
    const modes = () => written.map((line) => (line.request as { mode?: string } | undefined)?.mode).filter(Boolean);
    const init = (permissionMode: string) => stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode, session_id: 's' }) + '\n');
    init('default'); stream.setPermissions('full');
    init('bypassPermissions');
    stream.setPermissions('ask');
    expect(modes()).toEqual(['bypassPermissions', 'default']);
  });
  it('says when Claude reaches or nears a usage limit and when it resets, once each (rate_limit_event, Claude Code 2.1.335)', () => {
    const now = new Date(2026, 11, 3, 10, 0); const later = Math.floor(new Date(2026, 11, 3, 15, 0).getTime() / 1000); const friday = Math.floor(new Date(2026, 11, 5, 9, 30).getTime() / 1000);
    expect(limitNotice({ status: 'allowed', resetsAt: later, rateLimitType: 'seven_day' }, now)).toBeNull();
    expect(limitNotice({ status: 'rejected', resetsAt: later, rateLimitType: 'five_hour' }, now)?.text).toBe(`Claude has reached its 5-hour usage limit, so it cannot reply until then. It resets ${resetTime(later, now)}.`);
    expect(resetTime(later, now)).toMatch(/^at .+ today$/); expect(resetTime(friday, now)).toMatch(/^on .+ at /);
    expect(limitNotice({ status: 'allowed_warning', resetsAt: friday, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization: 0.912 } } }, now)?.text).toBe(`Claude has used 91% of its weekly usage limit. It resets ${resetTime(friday, now)}.`);
    expect(limitNotice({ status: 'rejected', rateLimitType: 'something_new' }, now)?.text).toBe('Claude has reached its something new usage limit, so it cannot reply until then. Try again later.');
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const event = (status: string) => stream.push(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status, resetsAt: later, rateLimitType: 'seven_day' } }) + '\n');
    event('allowed'); event('allowed_warning'); event('allowed_warning'); event('rejected'); event('rejected');
    expect(events.map((item) => item.type)).toEqual(['notice', 'notice']);
  });
  it('says Claude’s API is retrying once a reply, not once per retry, and again in the next reply', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n');
    // The fields Claude Code 2.1.337 sends with each retry.
    const retry = (attempt: number) => push({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 500 * attempt, error_status: 529, error: 'overloaded_error' });
    stream.send('hi', []); retry(1); retry(2); retry(3);
    expect(events).toEqual([{ type: 'notice', text: 'Claude’s API was busy; retrying (up to 10 times).' }]);
    push({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    stream.send('again', []); push({ type: 'system', subtype: 'api_retry', attempt: 1 }); retry(2);
    expect(events.filter((event) => event.type === 'notice').map((event) => event.type === 'notice' && event.text)).toEqual(['Claude’s API was busy; retrying (up to 10 times).', 'Claude’s API was busy; retrying.']);
  });
  it('switches a running chat to Auto, and says so when a chat started at Auto is not in it', () => {
    const written: Record<string, unknown>[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {}, 'edits');
    stream.setPermissions('auto');
    expect((written[0].request as { mode?: string }).mode).toBe('auto'); expect(stream.permissions()).toBe('auto');
    const events: ChatEvent[] = []; const started = new ClaudeStream(() => {}, (event) => events.push(event), 'auto');
    const init = (permissionMode: string) => started.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode, session_id: 's' }) + '\n');
    init('default'); init('default');
    expect(events.filter((event) => event.type === 'notice')).toEqual([{ type: 'notice', text: 'Claude did not start in Auto mode (it is in default mode): Claude’s own settings or this model leave Auto off, so it asks as usual.' }]);
    const quiet: ChatEvent[] = []; const fine = new ClaudeStream(() => {}, (event) => quiet.push(event), 'auto');
    fine.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'auto', session_id: 's' }) + '\n');
    expect(quiet.some((event) => event.type === 'notice')).toBe(false);
  });
  it('says which requests Claude still waits on when a reply ends, so their cards stay answerable (a background subagent)', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.send('go', []);
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'sub1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } }) + '\n');
    stream.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    expect(events.find((event) => event.type === 'done')).toEqual({ type: 'done', isError: false, error: null, open: ['sub1'] });
    stream.answer('sub1', true); stream.send('again', []);
    stream.push(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }) + '\n');
    expect(events.filter((event) => event.type === 'done').at(-1)).toEqual({ type: 'done', isError: false, error: null });
  });
  it('puts the level back and tells the window when Claude refuses a change', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'edits');
    stream.setPermissions('full');
    stream.push(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: written[0].request_id, error: 'bypass_not_launched' } }) + '\n');
    expect(events.slice(-2)).toEqual([{ type: 'notice', text: 'Claude did not change its permissions: bypass_not_launched.' }, { type: 'permissions', level: 'edits' }]);
    // Asking for the level again sends it again (the stream is back at edits).
    stream.setPermissions('full'); expect(written).toHaveLength(2);
  });
  it('does not let an older refused change undo a newer one, whichever answer comes first', () => {
    for (const newerFirst of [true, false]) {
      const events: ChatEvent[] = []; const written: Record<string, unknown>[] = [];
      const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'edits');
      stream.setPermissions('full'); stream.setPermissions('ask');
      const [older, newer] = written.map((line) => line.request_id);
      const answer = (id: unknown, ok: boolean) => stream.push(JSON.stringify({ type: 'control_response', response: ok ? { subtype: 'success', request_id: id, response: {} } : { subtype: 'error', request_id: id, error: 'bypass_not_launched' } }) + '\n');
      if (newerFirst) { answer(newer, true); answer(older, false); } else { answer(older, false); answer(newer, true); }
      expect(events.filter((event) => event.type === 'permissions')).toEqual([]);
      // Still at Ask: asking for Ask again sends nothing.
      stream.setPermissions('ask'); expect(written).toHaveLength(2);
    }
  });
  it('reports the context window of the model the chat runs, not a subagent’s', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's' }) + '\n');
    stream.push(JSON.stringify({ type: 'result', subtype: 'success', modelUsage: { 'claude-haiku-5-5': { contextWindow: 200000 }, 'claude-opus-5-5': { contextWindow: 1000000 } } }) + '\n');
    expect(events.filter((event) => event.type === 'context-window')).toEqual([{ type: 'context-window', size: 1000000 }]);
    expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
  });
  it('never derives a file request from a display name or grants an extra capability', () => {
    const stream = new ClaudeStream(() => {}, () => {});
    const ask = (tool: string, extra = {}) => stream.push(JSON.stringify({ type: 'control_request', request_id: 'read', request: {
      subtype: 'can_use_tool', tool_name: tool, display_name: 'Read', input: { file_path: '/p/a.ts', ...extra },
    } }) + '\n');
    ask('mcp__other__read'); expect(stream.pendingFile('read')).toBeUndefined();
    ask('Read', { command: 'untrusted' }); expect(stream.pendingFile('read')).toBeUndefined();
    ask('Read'); expect(stream.pendingFile('read')).toMatchObject({ path: '/p/a.ts', action: 'read' });
    stream.answer('read', false); expect(stream.pendingFile('read')).toBeUndefined();
  });
  it('passes back only the accept-edits mode and session folders on Allow edits, and names the tool’s own name when Claude shows another', () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event));
    const rule = { type: 'addRules', rules: [{ toolName: 'Edit' }], behavior: 'allow', destination: 'localSettings' }; const mode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Edit', display_name: 'Edit file', input: { file_path: 'a.ts' }, permission_suggestions: [rule, mode] } }) + '\n');
    expect(events.at(-1)).toMatchObject({ type: 'permission', toolName: 'Edit file', tool: 'Edit', canAllowEdits: true });
    stream.answer('r1', true, true);
    expect(written.at(-1)).toMatchObject({ response: { response: { behavior: 'allow', updatedPermissions: [mode] } } });
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n');
    expect(events.at(-1)).not.toHaveProperty('tool');
    // A write outside the project: the folder added for this session goes back with the mode; one saved to settings does not.
    const folder = { type: 'addDirectories', directories: ['C:/other'], destination: 'session' }; const saved = { ...folder, destination: 'projectSettings' };
    stream.push(JSON.stringify({ type: 'control_request', request_id: 'r3', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'C:/other/b.ts' }, permission_suggestions: [mode, folder, saved] } }) + '\n');
    stream.answer('r3', true, true);
    expect((written.at(-1) as { response: { response: { updatedPermissions: unknown[] } } }).response.response.updatedPermissions).toEqual([mode, folder]);
  });
  it('reads a line split over many chunks, and skips one past the limit with a notice', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const line = JSON.stringify({ type: 'result', subtype: 'success', result: 'x'.repeat(100_000) }) + '\n';
    for (let at = 0; at < line.length; at += 997) stream.push(line.slice(at, at + 997));
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    const read: Record<string, unknown>[] = []; const notices: ChatEvent[] = []; const lines = new Lines(10);
    for (const chunk of ['{"a":', '1}\n{"b":"long', 'er than ten"', '}\n{"c":3}', '\n']) readLines(lines, chunk, 'Codex', (event) => notices.push(event), (message) => read.push(message));
    // The long line is dropped whole, up to its line break; the lines around it are read.
    expect(read).toEqual([{ a: 1 }, { c: 3 }]); expect(notices).toEqual([{ type: 'notice', text: expect.stringContaining('Trace skipped a message from Codex') }]);
  });
  it('does not take a mode it was launched with for the person’s own', () => {
    const written: Record<string, unknown>[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {}, 'edits');
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'acceptEdits', session_id: 's' }) + '\n');
    stream.setPermissions('ask');
    expect(written.at(-1)).toMatchObject({ request: { subtype: 'set_permission_mode', mode: 'default' } });
  });
  describe('a turn with background subagents', () => {
    const setup = () => { const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event)); const push = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n'); const dones = () => events.filter((event) => event.type === 'done').length; return { events, stream, push, dones }; };
    const tasks = (...types: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: types.map((task_type, i) => ({ task_id: `t${i}`, task_type })) });
    const say = (text: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: text, content: [{ type: 'text', text }] } });
    const result = (extra: Record<string, unknown> = {}) => ({ type: 'result', subtype: 'success', is_error: false, ...extra });
    const notification = { origin: { kind: 'task-notification', producer: 'session-task' } };
    it('gives one done, after DONE, for the order Claude sends in a chat run', () => {
      vi.useFakeTimers();
      try {
        const { events, push, dones } = setup();
        push(tasks('local_agent')); push(say('STARTED')); push(result({ result: 'STARTED' }));
        expect(dones()).toBe(0);
        push(tasks()); push(say('DONE')); push(result({ result: 'DONE', ...notification }));
        expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
        expect(events.findIndex((event) => event.type === 'done')).toBeGreaterThan(events.findIndex((event) => event.type === 'assistant' && event.blocks[0]?.type === 'text' && event.blocks[0].text === 'DONE'));
        vi.advanceTimersByTime(60000); expect(dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
    it('ends a reply Claude started by itself, after a background command reported back, for the display only', () => {
      const { events, stream, push, dones } = setup();
      stream.send('watch the release in the background', []); push(tasks('local_bash')); push(say('Watching.')); push(result()); expect(dones()).toBe(1);
      // The command finishes and tells Claude, which writes a reply nobody asked for. Its end is no turn's end (no `done`,
      // which a task or a handoff would act on), but the conversation is told, or "Claude Code is working" stayed on.
      push(tasks()); push(say('It is published.')); push(result(notification));
      expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'settled' });
      // And again for the next one.
      push(say('One more thing.')); push(result(notification)); expect(dones()).toBe(1); expect(events.filter((event) => event.type === 'settled')).toHaveLength(2);
    });
    it('settles a turn Claude started by itself while a background subagent runs: no done nobody is waiting for', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, dones } = setup();
        stream.send('watch the release in the background', []); push(tasks('local_bash')); push(say('Watching.')); push(result()); expect(dones()).toBe(1);
        // The command reports back, and the turn Claude starts for it launches a background subagent before it ends.
        push(tasks('local_agent')); push(say('Published. Checking the notes.')); push(result(notification));
        expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'settled' });
        // The subagent ends and its own notification's turn too: still no turn of Trace's ended, now or later.
        push(tasks()); push(say('The notes are right.')); push(result(notification)); vi.advanceTimersByTime(60000);
        expect(dones()).toBe(1); expect(events.filter((event) => event.type === 'settled')).toHaveLength(2); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('leaves a reply the person is owed open when a notification’s turn ends before it', () => {
      const { events, stream, push, dones } = setup();
      stream.send('first', []); push(say('one')); push(result()); expect(dones()).toBe(1);
      // The person's next message is waiting behind a turn Claude started itself: that turn's end frees nothing.
      stream.send('second', []); push(say('The background task finished.')); push(result(notification));
      expect(dones()).toBe(1); expect(events.some((event) => event.type === 'settled')).toBe(false);
      push(say('two')); push(result()); expect(dones()).toBe(2); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
      // Nothing owed again: a later one settles.
      push(say('late')); push(result(notification)); expect(events.at(-1)).toEqual({ type: 'settled' });
    });
    it('settles a subagent’s notification that comes after its turn was already given up as ended', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, dones } = setup();
        stream.send('use an agent', []); push(tasks('local_agent')); push(say('STARTED')); push(result()); expect(dones()).toBe(0);
        // The agent ends, no result follows in time, and the held turn is ended.
        push(tasks()); vi.advanceTimersByTime(60000); expect(dones()).toBe(1);
        // Its notification's turn comes late: one more `done` would end a turn nobody has open.
        push(say('The agent reported.')); push(result(notification));
        expect(dones()).toBe(1); expect(events.at(-1)).toEqual({ type: 'settled' });
      } finally { vi.useRealTimers(); }
    });
    it('still ends a turn with an error or after Stop, whatever started it', () => {
      const { events, stream, push, dones } = setup();
      push(say('broken')); push(result({ ...notification, is_error: true, result: 'It failed.' }));
      expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'It failed.' });
      stream.interrupt(); push(result(notification)); expect(dones()).toBe(2);
    });
    it('waits while Claude still works on the result after its subagents end, and only then gives the done', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, dones } = setup();
        stream.send('use an agent', []); push(tasks('local_agent')); push(say('STARTED')); push(result()); push(tasks());
        // Claude's follow-up takes longer than the grace period, writing and using tools as it goes.
        for (let step = 0; step < 4; step++) { vi.advanceTimersByTime(10_000); push(say(`step ${step}`)); }
        vi.advanceTimersByTime(10_000); push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } });
        // An approval waiting for the person keeps the turn open past the grace period too.
        push({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
        vi.advanceTimersByTime(60_000); expect(dones()).toBe(0);
        stream.answer('r1', true); push(say('All done.')); push(result({ result: 'All done.', ...notification }));
        expect(dones()).toBe(1); expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
        // A result that never comes still ends the turn, once nothing more happens.
        const quiet = setup(); quiet.stream.send('go', []); quiet.push(tasks('local_agent')); quiet.push(result()); quiet.push(tasks());
        quiet.push(say('Checking.')); vi.advanceTimersByTime(15_000); expect(quiet.dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
    it('ends a plain turn at its result, and ignores a background shell command', () => {
      const { push, dones } = setup(); push(result()); expect(dones()).toBe(1);
      push(tasks('local_bash')); push(result()); expect(dones()).toBe(2);
    });
    it('ends no turn with a notification result when none is held', () => {
      const { push, dones } = setup(); push(result(notification)); expect(dones()).toBe(0);
    });
    it('does not hold an error result or a result after Stop, and clears the hold', () => {
      const { push, dones, stream } = setup();
      push(tasks('local_agent')); push({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' }); expect(dones()).toBe(1);
      stream.send('next', []); push(result()); expect(dones()).toBe(1); // Stop ends the held turn at once (Claude kills the subagent and sends no further result); a result that did come is not held either.
      stream.interrupt(); expect(dones()).toBe(2); push(result()); expect(dones()).toBe(3);
      push(tasks()); push(result(notification)); expect(dones()).toBe(3);
    });
    it('sends the held done after 15 seconds when no result follows, and not after close', () => {
      vi.useFakeTimers();
      try {
        const { push, dones, stream } = setup(); push(tasks('local_agent')); push(result()); push(tasks());
        vi.advanceTimersByTime(14999); expect(dones()).toBe(0); vi.advanceTimersByTime(1); expect(dones()).toBe(1);
        push(tasks('local_agent')); push(result()); push(tasks()); stream.close(); vi.advanceTimersByTime(60000); expect(dones()).toBe(1); expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it('shows a background subagent’s steps while its turn is held, and still gives one done', () => {
      vi.useFakeTimers();
      try {
        const { events, stream, push, dones } = setup();
        stream.send('use an agent', []); push(tasks('local_agent')); push(say('STARTED')); push(result());
        push({ type: 'assistant', parent_tool_use_id: 'toolu_bg', message: { id: 's1', content: [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'TODO' } }] } });
        expect(dones()).toBe(0); expect(events.at(-1)).toMatchObject({ type: 'subagent', parentId: 'toolu_bg', step: { kind: 'tool', summary: 'TODO' } });
        push(tasks()); vi.advanceTimersByTime(15_000); expect(dones()).toBe(1);
      } finally { vi.useRealTimers(); }
    });
    it('holds until the last of two subagents is gone', () => {
      const { push, dones } = setup();
      push(tasks('local_agent', 'local_agent')); push(result()); push(tasks('local_agent')); push(result(notification)); expect(dones()).toBe(0);
      push(tasks()); push(result(notification)); expect(dones()).toBe(1);
    });
  });
  it('does not show a subagent\'s messages as the agent\'s own: only those with no parent tool call', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const assistant = (parent: string | null, id: string, content: unknown[]) => JSON.stringify({ type: 'assistant', parent_tool_use_id: parent, message: { id, content } }) + '\n';
    stream.push(assistant(null, 'm1', [{ type: 'tool_use', id: 'toolu_1', name: 'Agent', input: {} }]));
    stream.push(assistant('toolu_1', 'm2', [{ type: 'thinking', thinking: 'hm' }])); stream.push(assistant('toolu_1', 'm3', [{ type: 'text', text: 'PINEAPPLE' }]));
    stream.push(JSON.stringify({ type: 'stream_event', parent_tool_use_id: 'toolu_1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'PINE' } } }) + '\n');
    stream.push(JSON.stringify({ type: 'user', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'sub result' }] } }) + '\n');
    stream.push(JSON.stringify({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'agent result' }] } }) + '\n');
    stream.push(JSON.stringify({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'DO' } } }) + '\n');
    stream.push(assistant(null, 'm4', [{ type: 'text', text: 'DONE' }]));
    // Its text and tool results are its steps, under the Agent call; its thinking and streamed pieces are not sent.
    expect(events).toEqual([
      { type: 'assistant', messageId: 'm1', blocks: [{ type: 'tool', id: 'toolu_1', name: 'Agent', input: {} }] },
      { type: 'subagent', parentId: 'toolu_1', index: 0, step: { kind: 'text', text: 'PINEAPPLE' } },
      { type: 'subagent', parentId: 'toolu_1', index: 1, step: { kind: 'result', toolUseId: 'toolu_2', text: 'sub result', isError: false } },
      { type: 'tool-result', toolUseId: 'toolu_1', text: 'agent result', isError: false, image: false },
      { type: 'delta', messageId: 'streaming', text: 'DO' },
      { type: 'assistant', messageId: 'm4', blocks: [{ type: 'text', text: 'DONE' }] },
    ]);
  });
  it('sends a subagent’s tool calls as a summary line and its long output cut short, counting each subagent’s steps', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const line = (value: unknown) => stream.push(JSON.stringify(value) + '\n');
    line({ type: 'assistant', parent_tool_use_id: 'toolu_a', message: { id: 'a1', content: [{ type: 'tool_use', id: 'r1', name: 'Write', input: { file_path: 'C:\\code\\app\\src\\app.ts', content: 'x'.repeat(50_000) } }] } });
    line({ type: 'assistant', parent_tool_use_id: 'toolu_b', message: { id: 'b1', content: [{ type: 'tool_use', id: 'r2', name: 'Bash', input: { command: 'echo ' + 'y'.repeat(1000) } }] } });
    line({ type: 'user', parent_tool_use_id: 'toolu_a', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', is_error: true, content: [{ type: 'text', text: 'z'.repeat(5000) }, { type: 'image' }] }] } });
    // The prompt a subagent is given (a user message's text) is not a step.
    line({ type: 'user', parent_tool_use_id: 'toolu_a', message: { content: [{ type: 'text', text: 'Look at the app' }] } });
    const steps = events.filter((event): event is Extract<ChatEvent, { type: 'subagent' }> => event.type === 'subagent');
    expect(steps.map(({ parentId, index }) => [parentId, index])).toEqual([['toolu_a', 0], ['toolu_b', 0], ['toolu_a', 1]]);
    expect(steps[0].step).toEqual({ kind: 'tool', id: 'r1', name: 'Write', summary: 'app/src/app.ts' });
    expect(steps[1].step).toMatchObject({ kind: 'tool', name: 'Bash' }); expect((steps[1].step as { summary: string }).summary).toHaveLength(300);
    expect(steps[2].step).toMatchObject({ kind: 'result', toolUseId: 'r1', isError: true }); expect((steps[2].step as { text: string }).text).toMatch(/^z{1000}\n… 4,000 more characters$/);
    expect(JSON.stringify(events).length).toBeLessThan(3000);
  });
  it('ends a held turn at once when Stop is pressed while its background subagent still runs', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    const line = (value: unknown) => stream.push(JSON.stringify(value) + '\n');
    stream.send('go', []); line({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_type: 'local_agent' }] }); line({ type: 'result', subtype: 'success', result: 'STARTED' });
    expect(events.filter((event) => event.type === 'done')).toHaveLength(0);
    stream.interrupt(); expect(events.filter((event) => event.type === 'done')).toHaveLength(1); stream.close();
  });
});

describe('Claude Code’s suggested next message (--prompt-suggestions, 1.60)', () => {
  /** As Claude Code 2.1.337 sent it, about a second after the second reply's result (recorded 2026-12-06; ids replaced). */
  const SUGGESTION = '{"type":"prompt_suggestion","suggestion":"What\'s the capital of Spain?","uuid":"00000000-0000-4000-8000-000000000001","session_id":"00000000-0000-4000-8000-000000000002","written_at":"2026-12-06T19:43:35.104Z"}\n';
  const RESULT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Paris' }) + '\n';
  it('shows it once the reply has ended', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.send('Now name the capital of France in one word.', []); stream.push(RESULT); stream.push(SUGGESTION);
    expect(events.filter((event) => event.type === 'suggestion')).toEqual([{ type: 'suggestion', text: 'What\'s the capital of Spain?' }]);
  });
  it('drops one that comes after the next message was sent, and an empty one', () => {
    const events: ChatEvent[] = []; const stream = new ClaudeStream(() => {}, (event) => events.push(event));
    stream.send('One.', []); stream.push(RESULT); stream.send('Two.', []); stream.push(SUGGESTION);
    stream.push(RESULT); stream.push('{"type":"prompt_suggestion","suggestion":"  "}\n');
    expect(events.filter((event) => event.type === 'suggestion')).toEqual([]);
  });
});

describe('a turn from Discord: Ask as Claude’s default mode (docs/bots.md, section 19)', () => {
  const setup = (level: 'ask' | 'edits' = 'ask', own = 'acceptEdits') => {
    const written: { request?: { subtype?: string; mode?: string }; request_id?: string }[] = []; const events: ChatEvent[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), level);
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: own, session_id: 's' }) + '\n');
    const modes = () => written.filter((line) => line.request?.subtype === 'set_permission_mode').map((line) => line.request!.mode);
    return { stream, written, events, modes };
  };
  it('sets default explicitly at Ask when the person’s own mode is not, and goes back to it after', () => {
    const { stream, modes } = setup('ask', 'acceptEdits');
    stream.strictAsk(true); expect(modes()).toEqual(['default']);
    stream.strictAsk(false); expect(modes()).toEqual(['default', 'acceptEdits']);
    // Lowered to Ask while strict: default, not the person's own mode.
    const edits = setup('edits', 'default'); edits.stream.strictAsk(true); edits.stream.setPermissions('ask'); expect(edits.modes()).toEqual(['default']);
  });
  it('sends nothing when the own mode is default already, or at Allow edits', () => {
    const plain = setup('ask', 'default'); plain.stream.strictAsk(true); expect(plain.modes()).toEqual([]);
    const edits = setup('edits', 'bypassPermissions'); edits.stream.strictAsk(true); expect(edits.modes()).toEqual([]);
  });
  it('a refused lowering stops the turn and says so; another refused change only says it', () => {
    const { stream, written, events } = setup('ask', 'bypassPermissions');
    stream.send('[Discord · Kim]\nclean up', []); stream.strictAsk(true);
    const id = written.find((line) => line.request?.subtype === 'set_permission_mode')!.request_id;
    stream.push(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'not allowed' } }) + '\n');
    expect(events).toContainEqual({ type: 'notice', text: STRICT_REFUSED }); expect(written.at(-1)).toMatchObject({ request: { subtype: 'interrupt' } });
    // Trace stopped it, not the person: its end says so (B1).
    stream.push(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'trace' });
  });
});

describe('a bot at Ask really asks, whatever the person’s own mode (docs/bots.md, section 7)', () => {
  const init = (push: (message: unknown) => void) => push({ type: 'system', subtype: 'init', permissionMode: 'auto', session_id: 's' });
  const setup = (level: 'ask' | 'edits' | 'full' = 'ask', own: string | null = 'auto') => {
    const written: { request?: { subtype?: string; mode?: string }; request_id?: string }[] = []; const events: ChatEvent[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), level);
    const push = (message: unknown) => stream.push(JSON.stringify(message) + '\n'); const init = (mode: string) => push({ type: 'system', subtype: 'init', permissionMode: mode, session_id: 's' }); if (own) init(own);
    const requests = () => written.filter((line) => line.request?.subtype === 'set_permission_mode'); const modes = () => requests().map((line) => line.request!.mode);
    return { stream, written, events, push, init, requests, modes };
  };
  it('at Ask, from the first message on; the person’s own mode only comes back when it no longer has to ask', () => {
    const { stream, modes } = setup(); stream.realAsk(true); stream.realAsk(true); expect(modes()).toEqual(['default']); stream.realAsk(false); expect(modes()).toEqual(['default', 'auto']);
    const fresh = setup('ask', null); fresh.stream.realAsk(true); fresh.stream.send('hello', []); fresh.init('auto'); expect(fresh.modes()).toEqual(['default']);
  });
  it('another level is as it was, and going back to Ask asks', () => {
    const { stream, modes } = setup(); stream.realAsk(true); stream.setPermissions('edits'); stream.setPermissions('ask'); expect(modes()).toEqual(['default', 'acceptEdits', 'default']);
    const full = setup('full', 'bypassPermissions'); full.stream.realAsk(true); expect(full.modes()).toEqual([]); full.stream.setPermissions('ask'); expect(full.modes()).toEqual(['default']);
  });
  it('a turn from Discord in it changes nothing twice', () => {
    const { stream, modes } = setup(); stream.realAsk(true); stream.strictAsk(true); stream.strictAsk(false); expect(modes()).toEqual(['default']);
  });
  it('Claude refusing to ask stops the turn; refusing a higher level the person picked does not, and Trace shows the level it kept', () => {
    const { stream, push, requests, events, written } = setup(); const refuse = () => push({ type: 'control_response', response: { subtype: 'error', request_id: requests().at(-1)!.request_id, error: 'no' } });
    stream.realAsk(true); push({ type: 'control_response', response: { subtype: 'success', request_id: requests().at(-1)!.request_id } }); stream.setPermissions('full'); refuse();
    expect(events).toContainEqual({ type: 'permissions', level: 'ask' }); expect(events).not.toContainEqual({ type: 'notice', text: STRICT_REFUSED });
    const other = setup(); other.stream.send('go', []); other.stream.realAsk(true); other.push({ type: 'control_response', response: { subtype: 'error', request_id: other.requests().at(-1)!.request_id, error: 'no' } });
    expect(other.events).toContainEqual({ type: 'notice', text: STRICT_REFUSED }); expect(other.written.at(-1)).toMatchObject({ request: { subtype: 'interrupt' } }); expect(written.length).toBeGreaterThan(0);
  });
  it('once refused, no later message goes unasked: each asks Claude again first, and one already waiting is stopped as it starts', () => {
    const { stream, push, requests, modes, events, written } = setup(); const answer = (subtype: string) => push({ type: 'control_response', response: { subtype, request_id: requests().at(-1)!.request_id, error: 'no' } });
    const kinds = () => written.slice(-2).map((line) => line.request?.subtype ?? (line as { type?: string }).type); const interrupts = () => written.filter((line) => line.request?.subtype === 'interrupt').length;
    stream.realAsk(true); stream.send('one', []); stream.send('two', []); answer('error'); expect(interrupts()).toBe(1);
    // The second was sent before the refusal: Claude starts it next.
    push({ type: 'result', subtype: 'error_during_execution', is_error: true }); init(push); expect(interrupts()).toBe(2); push({ type: 'result', subtype: 'error_during_execution', is_error: true });
    // The manager holds Ask already, so nothing else asks again: the next message does, before it is sent.
    stream.realAsk(true); stream.send('three', []); expect(modes()).toEqual(['default', 'default']); expect(kinds()).toEqual(['set_permission_mode', 'user']); answer('error'); expect(interrupts()).toBe(3);
    // Claude agrees: that message goes on, and later ones ask no more.
    stream.send('four', []); answer('success'); init(push); expect(interrupts()).toBe(3); stream.send('five', []); expect(modes()).toHaveLength(3); expect(events.filter((event) => event.type === 'notice' && event.text === STRICT_REFUSED).length).toBeGreaterThanOrEqual(2);
    // Set to another level by the person, it no longer has to ask.
    answer('success'); stream.setPermissions('edits'); answer('success'); init(push); expect(interrupts()).toBe(3);
  });
  it('leaves a lead its file reviews, which a turn from Discord does not', () => {
    const { stream, push } = setup('ask', 'default'); push({ type: 'control_request', request_id: 'read', request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: '/p/a.ts' } } });
    stream.realAsk(true); expect(stream.pendingFile('read')).toBeDefined(); stream.strictAsk(true); expect(stream.pendingFile('read')).toBeUndefined();
  });
});

describe('who stopped a reply, and Stop flags that outlive their Stop (B1, B2)', () => {
  const setup = () => {
    const events: ChatEvent[] = []; const written: Record<string, unknown>[] = []; let id = 0;
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'ask', 'ask', () => `id-${++id}`);
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n');
    const send = (text: string) => { stream.send(text, []); push({ type: 'user', isReplay: true, uuid: written.at(-1)!.uuid, message: { role: 'user', content: [] } }); };
    const failed = (result: string) => push({ type: 'result', subtype: 'error_during_execution', is_error: true, result });
    return { events, stream, push, send, failed };
  };
  it('says a Stop from Discord came from Discord, by its result or by the watch', () => {
    vi.useFakeTimers();
    try {
      const { events, stream, send, failed } = setup();
      send('one'); stream.interrupt('discord'); failed(''); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'discord' });
      send('two'); stream.interrupt('discord'); vi.advanceTimersByTime(10000); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'discord' });
      // The next Stop is the person's.
      send('three'); stream.interrupt(); failed(''); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
    } finally { vi.useRealTimers(); }
  });
  it('a Stop with nothing owed does not mark the next reply: its real error keeps its words', () => {
    const { events, stream, send, failed } = setup();
    stream.interrupt(); send('go'); failed('The API returned 529.'); expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'The API returned 529.' });
  });
  it('a turn beginning after a Stop decides by its own result: a turn Claude started itself that fails keeps its words', () => {
    const { events, stream, push, failed } = setup();
    stream.interrupt(); push({ type: 'system', subtype: 'init', session_id: 's', model: 'm' }); failed('It broke.');
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'It broke.' });
  });
});

describe('strict Ask on a fresh chat, and any lowering refused while it holds', () => {
  it('sends default for the first message, before Claude’s init; the person’s own mode is then not learned for that chat', () => {
    const written: { request?: { subtype?: string; mode?: string } }[] = []; const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), () => {}, 'ask');
    const modes = () => written.filter((line) => line.request?.subtype === 'set_permission_mode').map((line) => line.request!.mode);
    // As a fresh chat runs (fixtures/claude/reply.json): the message goes, and Claude's init comes after it.
    stream.strictAsk(true); stream.send('[Discord · Kim]\nhello', []); expect(modes()).toEqual(['default']);
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'bypassPermissions', session_id: 's' }) + '\n');
    // Ask stays Claude's default after the cap: stricter until the chat restarts, never looser.
    stream.strictAsk(false); stream.setPermissions('edits'); stream.setPermissions('ask'); expect(modes()).toEqual(['default', 'acceptEdits', 'default']);
  });
  it('a refused lowering to accept edits while strict holds also stops the turn', () => {
    const written: { request?: { subtype?: string; mode?: string }; request_id?: string }[] = []; const events: ChatEvent[] = [];
    const stream = new ClaudeStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), 'full');
    stream.push(JSON.stringify({ type: 'system', subtype: 'init', permissionMode: 'bypassPermissions', session_id: 's' }) + '\n');
    stream.strictAsk(true); stream.setPermissions('edits'); stream.send('[Discord · Kim]\ntidy', []);
    const id = written.find((line) => line.request?.mode === 'acceptEdits')!.request_id;
    stream.push(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'no' } }) + '\n');
    expect(events).toContainEqual({ type: 'notice', text: STRICT_REFUSED }); expect(written.at(-1)).toMatchObject({ request: { subtype: 'interrupt' } });
  });
});
