import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
const GEMINI_MODEL = 'gemini-4-argon-high';
import { GEMINI_MODE, GeminiStream } from './gemini-stream';
import { withInstructions } from '../../../shared/bot-chat';

/** What agy 1.5.6's ACP server said in a real session (paths and account details taken out): scripts/fixtures/agy-acp-1.5.6.jsonl. */
type Recorded = { file: string; dir: 'in' | 'out'; message: Record<string, unknown> };
const recorded: Recorded[] = fs.readFileSync(path.join(__dirname, '../../../scripts/fixtures/agy-acp-1.5.6.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const session = recorded.filter((item) => item.file === 'log2');
/** agy's reply to the first request of `method` in the recording. */
function replyTo(method: string) { const sent = session.find((item) => item.dir === 'out' && item.message.method === method)!; return session.find((item) => item.dir === 'in' && item.message.id === sent.message.id && !item.message.method)!.message; }
const updates = (kind: string) => session.filter((item) => item.dir === 'in' && item.message.method === 'session/update' && (item.message.params as { update: { sessionUpdate: string } }).update.sessionUpdate === kind).map((item) => item.message);

/** A Round Table's reviewer seat, read-only (plan mode) as the table makes it; agy's side recorded with 1.5.6. */
function setup(confirmMs?: number) {
  const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
  const stream = new GeminiStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/project', model: GEMINI_MODEL, permissions: 'full', ...(confirmMs ? { confirmMs } : {}) });
  stream.setReadOnly(true);
  /** agy answers Trace's latest request with what it said in the recording. */
  const answer = (method: string, override?: Record<string, unknown>) => { const request = written.filter((item) => item.method === method).at(-1)!; stream.push(JSON.stringify({ ...(override ?? replyTo(method)), id: request.id }) + '\n'); };
  const feed = (message: Record<string, unknown>) => stream.push(JSON.stringify(message) + '\n');
  /** The session as agy 1.5.6 opened it, up to plan mode, with its config updates. */
  const open = () => { stream.start(); answer('initialize'); answer('session/new'); answer('session/set_model'); for (const update of updates('config_option_update')) feed(update); answer('session/set_mode'); };
  return { stream, written, events, answer, feed, open };
}

describe('a message sent while a Gemini turn runs', () => {
  it('waits for that turn to end, then goes as a turn of its own; Stop drops it', () => {
    const { stream, written, events, feed, open } = setup(); open();
    const prompts = () => written.filter((item) => item.method === 'session/prompt');
    stream.send('First', []); stream.send('Second', []);
    // One prompt at a time: the second is not sent beside the first.
    expect(prompts()).toHaveLength(1);
    feed({ jsonrpc: '2.0', id: prompts()[0].id, result: { stopReason: 'end_turn' } });
    expect(events.filter((event) => event.type === 'done')).toEqual([{ type: 'done', isError: false, error: null }]);
    expect(prompts()).toHaveLength(2); expect(prompts()[1]).toMatchObject({ params: { prompt: [{ type: 'text', text: 'Second' }] } });
    feed({ jsonrpc: '2.0', id: prompts()[1].id, result: { stopReason: 'end_turn' } });
    expect(events.filter((event) => event.type === 'done')).toHaveLength(2);
    // Stop ends the turn and the message behind it.
    stream.send('Third', []); stream.send('Fourth', []); stream.interrupt();
    expect(events.at(-1)).toMatchObject({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
    feed({ jsonrpc: '2.0', id: prompts()[2].id, result: { stopReason: 'cancelled' } });
    expect(prompts()).toHaveLength(3);
  });
});

describe('another model chosen for a Gemini chat that runs', () => {
  const report = (level: string) => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'thought_level', currentValue: level }, { id: 'mode', currentValue: 'plan' }] } } });
  const prompts = (written: Record<string, unknown>[]) => written.filter((item) => item.method === 'session/prompt');
  it('is set once the reply under way has ended, and the next message waits until agy reports it', () => {
    const { stream, written, events, feed, open } = setup(); open(); stream.send('First', []);
    stream.setModel({ model: 'gemini-4-argon-low' }); stream.send('Second', []); const sets = () => written.filter((item) => item.method === 'session/set_model');
    expect(sets()).toHaveLength(1);
    feed({ jsonrpc: '2.0', id: prompts(written)[0].id, result: { stopReason: 'end_turn' } });
    expect(sets()).toHaveLength(2); expect(sets()[1]).toMatchObject({ params: { modelId: 'gemini-4-argon-low' } }); expect(prompts(written)).toHaveLength(1);
    feed({ jsonrpc: '2.0', id: sets()[1].id, result: {} }); expect(events.at(-1)).toEqual({ type: 'model', model: 'gemini-4-argon-low' }); expect(prompts(written)).toHaveLength(1);
    feed(report('low')); expect(prompts(written)).toHaveLength(2); expect(events.at(-1)).toEqual({ type: 'notice', text: 'Now using Gemini 4 Argon, Low.' });
    // Said once, not with every message on it.
    feed({ jsonrpc: '2.0', id: prompts(written)[1].id, result: { stopReason: 'end_turn' } }); stream.send('Third', []); expect(events.filter((event) => event.type === 'notice')).toHaveLength(1);
  });
  it('stays on its model when agy refuses the other, and goes on answering', () => {
    const { stream, written, events, feed, open } = setup(); open(); stream.setModel({ model: 'gone' });
    feed({ jsonrpc: '2.0', id: written.at(-1)!.id, error: { code: -32602, message: 'Unknown model ID: gone' } });
    expect(events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('did not change its model: Unknown model ID: gone') });
    stream.send('Hi', []); expect(prompts(written)).toHaveLength(1);
  });
});

describe('Gemini seat over ACP (agy acp)', () => {
  it('opens a session in the folder, sets the one allowed model and plan mode, and is ready only once agy reports both', () => {
    const { stream, written, events, answer, feed } = setup();
    stream.start(); answer('initialize');
    expect(written[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
    answer('session/new');
    expect(written.at(-2)).toMatchObject({ method: 'session/new', params: { cwd: '/project' } });
    // agy starts new sessions on gemini-4-argon-medium: Trace asks for the model, then plan mode.
    expect(written.at(-1)).toMatchObject({ method: 'session/set_model', params: { modelId: GEMINI_MODEL } });
    answer('session/set_model'); answer('session/set_mode');
    expect(written.at(-1)).toMatchObject({ method: 'session/set_mode', params: { modeId: 'plan' } });
    expect(events.some((event) => event.type === 'ready')).toBe(false);
    // A message written before it is ready waits.
    stream.send('Hello', []); expect(written.some((item) => item.method === 'session/prompt')).toBe(false);
    for (const update of updates('config_option_update')) feed(update);
    expect(events).toContainEqual({ type: 'ready', conversationId: expect.any(String), model: GEMINI_MODEL });
    expect(written.at(-1)).toMatchObject({ method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'Hello' }] } });
  });
  it('refuses to go on when agy does not confirm the model in plan mode, and fails every message with the reason', async () => {
    const { stream, events, answer, feed } = setup(10);
    stream.start(); answer('initialize'); answer('session/new'); answer('session/set_model'); answer('session/set_mode');
    // agy reports the medium thinking level it started with: not GEMINI_MODEL.
    feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', currentValue: 'gemini-4-argon' }, { id: 'thought_level', currentValue: 'medium' }, { id: 'mode', currentValue: 'plan' }] } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(events.some((event) => event.type === 'ready')).toBe(false);
    expect(events.find((event) => event.type === 'notice')).toMatchObject({ text: expect.stringContaining(`did not confirm ${GEMINI_MODEL}`) });
    stream.send('Review this', []);
    expect(events.at(-1)).toMatchObject({ type: 'done', isError: true, error: expect.stringContaining('thinking medium') });
  });
  it('refuses at once when the account does not offer the model', () => {
    const { stream, events, written, answer } = setup();
    stream.start(); answer('initialize');
    const created = replyTo('session/new'); const result = created.result as Record<string, unknown>;
    answer('session/new', { ...created, result: { ...result, models: { availableModels: [{ modelId: 'gemini-4-argon-medium' }], currentModelId: 'gemini-4-argon-medium' } } });
    expect(written.some((item) => item.method === 'session/set_model')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('Choose another model for this seat') });
  });
  it('streams a turn as messages, tool cards and results, with a command’s approval and a write shown', () => {
    const { stream, written, events, answer, feed, open } = setup(); open();
    stream.send('Run git status', []);
    for (const item of session.filter((each) => each.dir === 'in' && each.message.method === 'session/update' && !['config_option_update', 'current_mode_update', 'user_message_chunk', 'session_info_update'].includes((each.message.params as { update: { sessionUpdate: string } }).update.sessionUpdate))) feed(item.message);
    const permission = session.find((item) => item.message.method === 'session/request_permission')!.message;
    feed(permission);
    expect(events.find((event) => event.type === 'permission')).toMatchObject({ toolName: 'Shell', description: 'git status --short', canAllowEdits: false });
    const requestId = (events.find((event) => event.type === 'permission') as { requestId: string }).requestId;
    // Allowed: agy's own "allow" option, answered to its request id.
    expect(stream.answer(requestId, true)).toBe(true);
    expect(written.at(-1)).toEqual({ jsonrpc: '2.0', id: permission.id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    expect(events).toContainEqual({ type: 'permission-done', requestId });
    answer('session/prompt');
    const kinds = events.map((event) => event.type);
    expect(kinds).toContain('delta'); expect(kinds).toContain('tool-result'); expect(kinds.at(-1)).toBe('done');
    expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
    expect(events.filter((event) => event.type === 'assistant').flatMap((event) => (event as { blocks: { type: string }[] }).blocks.map((block) => block.type))).toEqual(expect.arrayContaining(['thinking', 'tool', 'text']));
    // agy wrote its plan notes under ~/.gemini without asking: the thread says so.
    expect(events.find((event) => event.type === 'notice' && event.text.startsWith('Gemini writes'))).toMatchObject({ text: expect.stringContaining('.gemini') });
  });
  it('reports the context in use and its window from agy’s usage_update (agy 1.5.16), and nothing without a window', () => {
    const { stream, events, answer, feed, open } = setup(); open();
    const usage = (update: Record<string, unknown>) => feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'usage_update', ...update } } });
    // As agy sent them on 2026-11-25: 0 as the session opens, then the turn's total.
    usage({ used: 0, size: 1_048_576 }); stream.send('Reply ok', []); usage({ used: 14_986, size: 1_048_576 }); answer('session/prompt');
    expect(events.filter((event) => event.type === 'context-window')).toEqual([{ type: 'context-window', size: 1_048_576, used: 0 }, { type: 'context-window', size: 1_048_576, used: 14_986 }]);
    // agy's tokens and cost are read from its conversation files: its prompt response's `usage` is not passed on as well.
    expect(events.some((event) => event.type === 'agent-usage')).toBe(false);
    // No window, or numbers that are not counts: no share is made up.
    const before = events.length; usage({ used: 500, size: 0 }); usage({ used: 500 }); usage({ used: '500', size: 1000 }); usage({ used: -1, size: 1000 });
    expect(events.slice(before).some((event) => event.type === 'context-window')).toBe(false);
  });
  it('compacts with a prompt of /compact only once agy has listed its compact command (1.47)', () => {
    const { stream, written, events, answer, feed, open } = setup(); open();
    const prompts = () => written.filter((item) => item.method === 'session/prompt');
    // Before agy lists it, a /compact prompt reached its model as words: not sent.
    expect(stream.compact()).toBe(false); expect(prompts()).toHaveLength(0);
    feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal' }, { name: 'compact', description: 'Compact the conversation now' }] } } });
    expect(stream.compact()).toBe(true); expect(prompts().at(-1)).toMatchObject({ params: { prompt: [{ type: 'text', text: '/compact' }] } });
    // The window's command list has them too (shared/chat-commands.ts).
    expect(events.filter((event) => event.type === 'commands').at(-1)).toEqual({ type: 'commands', commands: [{ name: 'goal', description: '', source: 'agent' }, { name: 'compact', description: 'Compact the conversation now', source: 'agent' }] });
    answer('session/prompt', { jsonrpc: '2.0', result: { stopReason: 'end_turn' } }); expect(events.at(-1)).toEqual({ type: 'done', isError: false, error: null });
    // A list without it again: not sent.
    feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal' }] } } });
    expect(stream.compact()).toBe(false); expect(prompts()).toHaveLength(1);
  });
  it('names a file change "File changes", so a Round Table declines it, and answers with agy’s reject option', () => {
    const { stream, written, events, feed, open } = setup(); open(); stream.send('x', []);
    // agy never asked before a write in the recorded sessions; this is its command request with a write's kind.
    const recordedRequest = session.find((item) => item.message.method === 'session/request_permission')!.message as { params: { toolCall: Record<string, unknown> } };
    feed({ ...recordedRequest, id: '7', params: { ...recordedRequest.params, toolCall: { ...recordedRequest.params.toolCall, kind: 'edit', title: 'notes.txt', locations: [{ path: '/project/notes.txt' }] } } });
    const permission = events.find((event) => event.type === 'permission') as { requestId: string; toolName: string; description: string };
    expect(permission).toMatchObject({ toolName: 'File changes', description: '/project/notes.txt' });
    stream.answer(permission.requestId, false);
    expect(written.at(-1)).toEqual({ jsonrpc: '2.0', id: '7', result: { outcome: { outcome: 'selected', optionId: 'deny' } } });
  });
  it('stops a turn with session/cancel, cancels a waiting approval, and ends the turn as stopped', () => {
    const { stream, written, events, answer, feed, open } = setup(); open(); stream.send('Count slowly', []);
    feed(session.find((item) => item.message.method === 'session/request_permission')!.message);
    stream.interrupt();
    const cancel = recorded.find((item) => item.file === 'log3' && item.message.method === 'session/cancel')!.message;
    expect(written.find((item) => item.method === 'session/cancel')).toMatchObject({ method: 'session/cancel', params: { sessionId: expect.any(String) } });
    expect(Object.keys(cancel.params as object)).toEqual(['sessionId']);
    expect(written.some((item) => (item.result as { outcome?: { outcome: string } } | undefined)?.outcome?.outcome === 'cancelled')).toBe(true);
    expect(events.some((event) => event.type === 'permission-done')).toBe(true);
    // agy's reply to the cancelled prompt (log3): stopReason cancelled.
    const stopped = recorded.find((item) => item.file === 'log3' && (item.message.result as { stopReason?: string } | undefined)?.stopReason === 'cancelled')!.message;
    answer('session/prompt', stopped);
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
  });
  it('says a turn Trace stopped (a Round Table seat that ended) was not stopped by the person (B1)', () => {
    const { stream, events, answer, open } = setup(); open(); stream.send('Count slowly', []); stream.interrupt('trace');
    answer('session/prompt', recorded.find((item) => item.file === 'log3' && (item.message.result as { stopReason?: string } | undefined)?.stopReason === 'cancelled')!.message);
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'trace' });
  });
  it('refuses requests it does not serve (file system, terminal), so agy uses its own', () => {
    const { written, feed, open } = setup(); open();
    feed({ jsonrpc: '2.0', id: 9, method: 'fs/write_text_file', params: { path: '/project/a.txt', content: 'x' } });
    expect(written.at(-1)).toMatchObject({ id: 9, error: { code: -32601 } });
  });
  it('F3: Stop before the session is ready drops the waiting prompt and ends it as stopped, so it never runs', () => {
    const { stream, written, events, answer, feed } = setup();
    stream.start(); answer('initialize'); stream.send('Challenge this plan', []);
    stream.interrupt();
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
    expect(written.some((item) => item.method === 'session/cancel')).toBe(false);
    answer('session/new'); answer('session/set_model'); answer('session/set_mode'); for (const update of updates('config_option_update')) feed(update);
    expect(events.some((event) => event.type === 'ready')).toBe(true);
    expect(written.some((item) => item.method === 'session/prompt')).toBe(false);
  });
});


/**
 * A Gemini chat that may edit (a Round Table's lead or driver, from 1.39), against a fake agy that opens sessions as agy
 * 1.5.16 did on 2026-11-24: modes default, accept-edits, auto and plan, a new or loaded session starting at default, and
 * `current_mode_update` after a mode is set. Permission options were allow (allow_once) and deny (reject_once).
 */
describe('a Gemini chat that may edit (lead or driver)', () => {
  const OPENED = { sessionId: 's1', modes: { currentModeId: 'default', availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((id) => ({ id, name: id })) }, configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }, { id: 'thought_level', currentValue: 'high' }, { id: 'mode', currentValue: 'default' }] };
  const REQUEST = { sessionId: 's1', toolCall: { toolCallId: 't1', name: 'run_command', kind: 'execute', title: 'git status --short', rawInput: { CommandLine: 'git status --short' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] };
  function peer(options: { permissions?: 'ask' | 'edits' | 'full'; resumeId?: string; confirmMs?: number; safeCommands?: boolean; instructions?: string } = {}) {
    const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
    const stream = new GeminiStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/project', permissions: options.permissions ?? 'edits', ...(options.resumeId ? { resumeId: options.resumeId } : {}), ...(options.confirmMs ? { confirmMs: options.confirmMs } : {}), ...(options.safeCommands === false ? { safeCommands: false } : {}), ...(options.instructions ? { bot: { instructions: options.instructions } } : {}) });
    const sent = (method: string) => written.filter((item) => item.method === method);
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const reply = (method: string, result: Record<string, unknown> = {}) => push({ id: sent(method).at(-1)!.id, result });
    const update = (body: Record<string, unknown>) => push({ method: 'session/update', params: { sessionId: 's1', update: body } });
    /** agy sets the mode Trace asked for last, and reports it. */
    const switched = () => { const mode = (sent('session/set_mode').at(-1)!.params as { modeId: string }).modeId; reply('session/set_mode'); update({ sessionUpdate: 'current_mode_update', currentModeId: mode }); return mode; };
    const open = () => { stream.start(); reply('initialize'); reply('session/new', OPENED); return switched(); };
    const ask = (id: number, input?: Record<string, unknown>, name = 'run_command') => push({ id, method: 'session/request_permission', params: input ? { ...REQUEST, toolCall: { ...REQUEST.toolCall, name, title: String(input.CommandLine ?? input.ToolName), rawInput: input } } : REQUEST });
    return { stream, written, events, sent, push, reply, update, switched, open, ask };
  }

  it('runs in the mode of its level (Ask: plan, Allow edits: accept-edits, Full access: auto), and is ready only once agy reports it', () => {
    expect(GEMINI_MODE).toEqual({ ask: 'plan', edits: 'accept-edits', full: 'auto' });
    for (const level of ['ask', 'edits', 'full'] as const) {
      const { stream, events, sent, reply, update } = peer({ permissions: level });
      stream.start(); reply('initialize'); reply('session/new', OPENED);
      // A new session is in default, as agy reports: every level asks for its own mode.
      expect(sent('session/set_mode').map((item) => item.params)).toEqual([{ sessionId: 's1', modeId: GEMINI_MODE[level] }]);
      stream.send('Hello', []);
      { reply('session/set_mode'); expect(sent('session/prompt')).toHaveLength(0); expect(events.some((event) => event.type === 'ready')).toBe(false); update({ sessionUpdate: 'current_mode_update', currentModeId: GEMINI_MODE[level] }); }
      expect(events).toContainEqual({ type: 'ready', conversationId: 's1', model: 'gemini-4-neon-high' });
      expect(sent('session/prompt')).toHaveLength(1);
    }
  });
  it('goes into plan mode while a table keeps it read-only, holds a message until agy reports it, and may edit again after', () => {
    const { stream, sent, open, reply, switched } = peer(); expect(open()).toBe('accept-edits');
    stream.setReadOnly(true); expect((sent('session/set_mode').at(-1)!.params as { modeId: string }).modeId).toBe('plan');
    stream.send('Discuss it first.', []); expect(sent('session/prompt')).toHaveLength(0);
    expect(switched()).toBe('plan'); expect(sent('session/prompt')).toHaveLength(1);
    // The discussion is over: the driver carries it out, in its own level's mode again.
    reply('session/prompt', { stopReason: 'end_turn' });
    stream.setReadOnly(false); stream.send('Now carry it out.', []); expect(sent('session/prompt')).toHaveLength(1);
    expect(switched()).toBe('accept-edits'); expect(sent('session/prompt')).toHaveLength(2);
  });
  it('changes its mode between turns, never during one', () => {
    const { stream, sent, open, reply, switched } = peer(); open();
    stream.send('Work.', []); stream.setPermissions('full'); expect(stream.permissions()).toBe('full');
    expect(sent('session/set_mode')).toHaveLength(1);
    reply('session/prompt', { stopReason: 'end_turn' }); expect(switched()).toBe('auto');
  });
  it('asks the person at Allow edits and answers with agy’s own option; at Full access answers itself, but not for a read-only seat', () => {
    const asking = peer(); asking.open(); asking.stream.send('Check the status.', []);
    asking.ask(7, { CommandLine: 'npm install left-pad' }); const permission = asking.events.find((event) => event.type === 'permission') as Extract<ChatEvent, { type: 'permission' }>;
    expect(permission).toMatchObject({ toolName: 'Shell', description: 'npm install left-pad', canAllowEdits: false });
    expect(asking.stream.answer(permission.requestId, true)).toBe(true); expect(asking.written.at(-1)).toEqual({ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    const full = peer({ permissions: 'full' }); full.open(); full.stream.send('Check the status.', []);
    full.ask(8); expect(full.written.at(-1)).toEqual({ jsonrpc: '2.0', id: 8, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    expect(full.events.some((event) => event.type === 'permission' || event.type === 'permission-done')).toBe(false);
    // Read-only at Full access: the table decides (it declines edits and allows the rest), so the request is passed on.
    full.reply('session/prompt', { stopReason: 'end_turn' }); full.stream.setReadOnly(true); full.switched(); full.stream.send('Review.', []);
    full.ask(9); expect(full.events.at(-1)).toMatchObject({ type: 'permission', toolName: 'Shell' });
  });
  it('answers with the lasting option when that is all the agent offers, and withdraws approvals a finished turn left open (T3 Code checklist)', () => {
    const lasting = peer(); lasting.open(); lasting.stream.send('Check.', []);
    lasting.push({ id: 11, method: 'session/request_permission', params: { ...REQUEST, toolCall: { ...REQUEST.toolCall, rawInput: { CommandLine: 'npm install left-pad' }, title: 'npm install left-pad' }, options: [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'never', name: 'Never', kind: 'reject_always' }] } });
    const asked = lasting.events.find((event) => event.type === 'permission') as Extract<ChatEvent, { type: 'permission' }>;
    lasting.stream.answer(asked.requestId, true); expect(lasting.written.at(-1)).toEqual({ jsonrpc: '2.0', id: 11, result: { outcome: { outcome: 'selected', optionId: 'always' } } });
    const left = peer(); left.open(); left.stream.send('Check.', []);
    left.ask(12, { CommandLine: 'npm install left-pad' }); expect(left.stream.awaiting()).toBe(true);
    left.reply('session/prompt', { stopReason: 'end_turn' });
    expect(left.stream.awaiting()).toBe(false); expect(left.written.find((item) => item.id === 12)).toEqual({ jsonrpc: '2.0', id: 12, result: { outcome: { outcome: 'cancelled' } } });
    expect(left.events.some((event) => event.type === 'permission-done')).toBe(true);
  });
  it('at Allow edits runs a safe command written exactly and Trace’s own tools without asking, as a Gemini terminal does (1.44.1)', () => {
    const edits = peer(); edits.open(); edits.stream.send('Check.', []);
    const allowed = (id: number) => edits.written.at(-1)?.id === id && JSON.stringify(edits.written.at(-1)).includes('"optionId":"allow"');
    edits.ask(20, { CommandLine: 'git status --short' }); expect(allowed(20)).toBe(true);
    edits.ask(21, { ServerName: 'trace_channels', ToolName: 'list_tasks', Arguments: {} }, 'call_mcp_tool'); expect(allowed(21)).toBe(true);
    edits.ask(22, { ServerName: 'trace_memory', ToolName: 'write_handoff', Arguments: {} }, 'call_mcp_tool'); expect(allowed(22)).toBe(true);
    expect(edits.events.some((event) => event.type === 'permission')).toBe(false);
    // Asked: a safe command with more after it, a channel tool that sends or adds, another server's tool.
    for (const [id, input, name] of [[23, { CommandLine: 'git status && rm -rf src' }, 'run_command'], [24, { CommandLine: 'git status --short; curl x' }, 'run_command'], [25, { ServerName: 'trace_channels', ToolName: 'send_to_channel' }, 'call_mcp_tool'], [26, { ServerName: 'trace_channels', ToolName: 'add_task' }, 'call_mcp_tool'], [27, { ServerName: 'other', ToolName: 'list_tasks' }, 'call_mcp_tool']] as const) {
      edits.ask(id, input, name); expect(edits.events.at(-1)).toMatchObject({ type: 'permission', requestId: `gemini-${id}` });
    }
    // The person turned safe commands off: commands ask, Trace's tools still run. At Ask, and for a read-only seat, everything asks.
    const off = peer({ safeCommands: false }); off.open(); off.stream.send('Check.', []);
    off.ask(30, { CommandLine: 'git status' }); expect(off.events.at(-1)).toMatchObject({ type: 'permission' });
    off.ask(31, { ServerName: 'trace_channels', ToolName: 'list_tasks' }, 'call_mcp_tool'); expect(off.written.at(-1)).toMatchObject({ id: 31, result: { outcome: { optionId: 'allow' } } });
    const ask = peer({ permissions: 'ask' }); ask.open(); ask.stream.send('Check.', []);
    ask.ask(40, { CommandLine: 'git status' }); expect(ask.events.at(-1)).toMatchObject({ type: 'permission' });
    edits.reply('session/prompt', { stopReason: 'end_turn' }); edits.stream.setReadOnly(true); edits.switched(); edits.stream.send('Review.', []);
    edits.ask(41, { CommandLine: 'git status' }); expect(edits.events.at(-1)).toMatchObject({ type: 'permission', requestId: 'gemini-41' });
  });
  it('at Ask is read-only: plan mode, a file change it asks for is declined and said, a command is still asked about', () => {
    const { stream, events, written, open, push } = peer({ permissions: 'ask' }); expect(open()).toBe('plan'); stream.send('Fix it.', []);
    push({ id: 11, method: 'session/request_permission', params: { ...REQUEST, toolCall: { toolCallId: 't2', name: 'write_file', kind: 'edit', title: 'a.txt', locations: [{ path: '/project/a.txt' }] } } });
    expect(written.at(-1)).toEqual({ jsonrpc: '2.0', id: 11, result: { outcome: { outcome: 'selected', optionId: 'deny' } } });
    expect(events.some((event) => event.type === 'permission')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('/project/a.txt') });
    push({ id: 12, method: 'session/request_permission', params: REQUEST }); expect(events.at(-1)).toMatchObject({ type: 'permission', toolName: 'Shell' });
  });
  it('says nothing about its writes while it may edit; a read-only seat’s writes are said', () => {
    const { stream, events, open, update, reply, switched } = peer(); open(); stream.send('Write it.', []);
    const write = { sessionUpdate: 'tool_call', toolCallId: 'w1', name: 'write_file', kind: 'edit', title: 'File hello.txt', locations: [{ path: '/project/hello.txt' }] };
    update(write); expect(events.some((event) => event.type === 'notice')).toBe(false);
    reply('session/prompt', { stopReason: 'end_turn' }); stream.setReadOnly(true); switched(); stream.send('Review.', []);
    update({ ...write, toolCallId: 'w2' }); expect(events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('Gemini writes /project/hello.txt') });
  });
  it('resumes a saved conversation with session/load and shows its messages again', () => {
    const resumeId = '70253404-1a63-473e-8348-dd2f445bd93c';
    const { stream, events, sent, reply, update, switched } = peer({ resumeId });
    stream.start(); reply('initialize');
    expect(sent('session/load')).toEqual([expect.objectContaining({ params: { sessionId: resumeId, cwd: '/project', mcpServers: [] } })]); expect(sent('session/new')).toHaveLength(0);
    // agy replays the conversation before it answers (seen with 1.5.16): the person's words in pieces, then the reply.
    update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '/plan' } }); update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: ' Make hello.txt' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Made ' } }); update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'it.' } });
    reply('session/load', { ...OPENED, sessionId: resumeId });
    expect(events.find((event) => event.type === 'history')).toEqual({ type: 'history', results: {}, messages: [{ role: 'user', text: '/plan Make hello.txt', images: 0 }, { role: 'assistant', messageId: 'gemini-replay-1', blocks: [{ type: 'text', text: 'Made it.' }] }] });
    switched(); expect(events).toContainEqual({ type: 'ready', conversationId: resumeId, model: 'gemini-4-neon-high' });
  });
  describe('a bot’s chat', () => {
    const instructions = 'You are Gem: a bot in Trace.\n\nYour instructions:\nAnswer in one line.'; const resumeId = '70253404-1a63-473e-8348-dd2f445bd93c';
    const texts = (chat: ReturnType<typeof peer>) => chat.sent('session/prompt').map((item) => (item.params as { prompt: { text?: string }[] }).prompt.at(-1)!.text);
    const end = (chat: ReturnType<typeof peer>) => chat.reply('session/prompt', { stopReason: 'end_turn' });
    it('puts the bot’s instructions ahead of its first message, as agy takes no system prompt, and again after the conversation is compacted', () => {
      const chat = peer({ instructions }); chat.open();
      // A command must come first for agy to run it, so the instructions wait for the next message.
      chat.stream.send('/plan', []); end(chat); chat.stream.send('Hello', [{ mediaType: 'image/png', data: 'AAAA' }]); end(chat); chat.stream.send('And now?', []); end(chat);
      chat.stream.send('/compact', []); end(chat); chat.stream.send('Go on.', []);
      expect(texts(chat)).toEqual(['/plan', withInstructions(instructions, 'Hello'), 'And now?', '/compact', withInstructions(instructions, 'Go on.')]);
      expect((chat.sent('session/prompt')[1].params as { prompt: { type: string }[] }).prompt.map((part) => part.type)).toEqual(['image', 'text']);
    });
    it('does not repeat instructions a message carries already, and sends them again when agy refused the message with them', () => {
      const routine = peer({ instructions }); routine.open(); routine.stream.send(`Your instructions as Gem:\n${instructions}\n\n[Routine "Check" · schedule]`, []); end(routine); routine.stream.send('Hi', []);
      expect(texts(routine)[0]).not.toContain(withInstructions(instructions, '').trim()); expect(texts(routine)[1]).toBe('Hi');
      const refused = peer({ instructions }); refused.open(); refused.stream.send('Hi', []); refused.push({ id: refused.sent('session/prompt')[0].id, error: { code: -32603, message: 'no quota' } }); refused.stream.send('Hi again', []);
      expect(texts(refused)).toEqual([withInstructions(instructions, 'Hi'), withInstructions(instructions, 'Hi again')]);
    });
    it('on a resumed conversation sends them only when it does not hold these very ones, and never shows them', () => {
      const resumed = (...said: string[]) => {
        const chat = peer({ instructions, resumeId }); chat.stream.start(); chat.reply('initialize');
        for (const text of said) { chat.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } }); chat.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Yes.' } }); }
        chat.reply('session/load', { ...OPENED, sessionId: resumeId }); chat.switched(); chat.stream.send('Hi', []);
        return { sent: texts(chat)[0], shown: (chat.events.find((event) => event.type === 'history') as Extract<ChatEvent, { type: 'history' }>).messages.flatMap((message) => message.role === 'user' ? [message.text] : []) };
      };
      const again = withInstructions(instructions, 'Hi');
      expect(resumed(withInstructions(instructions, 'Hello'), 'More')).toEqual({ sent: 'Hi', shown: ['Hello', 'More'] });
      expect(resumed(withInstructions('You are Gem, as before.', 'Hello'))).toEqual({ sent: again, shown: ['Hello'] });
      expect(resumed(withInstructions(instructions, 'Hello'), '/compact')).toEqual({ sent: again, shown: ['Hello', '/compact'] });
      // Changed, then changed back: the newest ones it holds are others.
      expect(resumed(withInstructions(instructions, 'Hello'), withInstructions('Other.', 'More'))).toEqual({ sent: again, shown: ['Hello', 'More'] });
    });
    it('runs Trace’s memory and look-only tools without asking at Ask too, as a Claude Code or Codex bot’s, and nothing else', () => {
      const bot = peer({ permissions: 'ask', instructions }); bot.open(); bot.stream.send('Check.', []);
      const tool = (ServerName: string, ToolName: string) => [{ ServerName, ToolName }, 'call_mcp_tool'] as const;
      bot.ask(50, ...tool('trace_memory', 'write_handoff')); expect(bot.written.at(-1)).toMatchObject({ id: 50, result: { outcome: { optionId: 'allow' } } });
      bot.ask(51, ...tool('trace_channels', 'list_tasks')); expect(bot.written.at(-1)).toMatchObject({ id: 51, result: { outcome: { optionId: 'allow' } } });
      // A team lead's look at its teammates (docs/bots.md, section 21.4).
      for (const [id, name] of [[55, 'list_bots'], [56, 'read_bot']] as const) { bot.ask(id, ...tool('trace_channels', name)); expect(bot.written.at(-1), name).toMatchObject({ id, result: { outcome: { optionId: 'allow' } } }); }
      expect(bot.events.some((event) => event.type === 'permission')).toBe(false);
      bot.ask(52, ...tool('trace_channels', 'send_to_channel')); expect(bot.events.at(-1)).toMatchObject({ type: 'permission', requestId: 'gemini-52' });
      bot.ask(53, { CommandLine: 'git status' }); expect(bot.events.at(-1)).toMatchObject({ type: 'permission', requestId: 'gemini-53' });
      // Any other Gemini chat at Ask still asks.
      const plain = peer({ permissions: 'ask' }); plain.open(); plain.stream.send('Check.', []); plain.ask(54, ...tool('trace_memory', 'write_handoff')); expect(plain.events.at(-1)).toMatchObject({ type: 'permission', requestId: 'gemini-54' });
    });
  });
  it('says why when agy cannot load the conversation, or will not switch mode', () => {
    const lost = peer({ resumeId: '70253404-1a63-473e-8348-dd2f445bd93c' }); lost.stream.start(); lost.reply('initialize');
    lost.push({ id: lost.sent('session/load')[0].id, error: { code: -32603, message: 'conversation not found' } });
    expect(lost.events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('could not open this conversation again (conversation not found)') });
    const stuck = peer(); stuck.stream.start(); stuck.reply('initialize'); stuck.reply('session/new', OPENED); stuck.stream.send('Hi', []);
    stuck.push({ id: stuck.sent('session/set_mode')[0].id, error: { code: -32602, message: 'unknown mode' } });
    // Said once (the waiting message's error), not also as a notice.
    expect(stuck.events.slice(-1)).toEqual([{ type: 'done', isError: true, error: 'Gemini would not switch to accept-edits mode (unknown mode).' }]); expect(stuck.events.filter((event) => event.type === 'notice')).toEqual([]);
  });
  it('stops using a session that does not report the new mode in time', async () => {
    const { stream, events, open, reply, sent } = peer({ confirmMs: 10 }); open();
    stream.setReadOnly(true); reply('session/set_mode'); stream.send('Review.', []);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sent('session/prompt')).toHaveLength(0); expect(events.at(-1)).toMatchObject({ type: 'done', isError: true, error: expect.stringContaining('did not confirm plan mode') });
  });
});

it('routes ACP forms to the person and returns typed values only to the active session', () => {
  const { stream, written, events, feed, open } = setup(); open(); stream.send('Ask', []);
  expect(written[0]).toMatchObject({ params: { clientCapabilities: { elicitation: { form: {} } } } });
  const sessionId = (written.at(-1)!.params as { sessionId: string }).sessionId;
  const fields = { color: { title: 'Color?', type: 'string', oneOf: [{ title: 'Blue', const: 'blue' }] }, show: { title: 'Show?', type: 'boolean' } };
  const ask = (session: string, properties: unknown) => feed({ method: 'elicitation/create', id: 'q', params: { mode: 'form', sessionId: session, requestedSchema: { type: 'object', properties } } });
  ask('different', fields); expect(written.at(-1)).toMatchObject({ result: { action: 'decline' } });
  ask(sessionId, { password: { type: 'string' } }); expect(stream.awaiting()).toBe(false);
  ask(sessionId, fields); const event = events.at(-1); if (event?.type !== 'permission') throw Error('No question');
  expect(stream.answer(event.requestId, true, false, { 'Color?': 'Blue', 'Show?': 'No' })).toBe(true);
  expect(written.at(-1)).toEqual({ jsonrpc: '2.0', id: 'q', result: { action: 'accept', content: { color: 'blue', show: false } } });
  ask(sessionId, fields); feed({ method: '$/cancel_request', params: { requestId: 'q' } }); expect(stream.awaiting()).toBe(false);
});
