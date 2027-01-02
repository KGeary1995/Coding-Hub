import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../../shared/chat';
import { CodexStream } from './codex-stream';
import { canSymlink } from '../hub/symlink.fixture';

/** Codex's app server as seen in a probe of codex-cli 0.164: JSON-RPC lines, responses by id, server requests for approvals. */
function codex(options: import('./codex-stream').CodexThreadOptions = { cwd: '/p', model: '', reasoningEffort: null }) {
  const sent: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
  const stream = new CodexStream((line) => sent.push(JSON.parse(line)), (event) => events.push(event), options);
  const reply = (id: number, result: unknown) => stream.push(JSON.stringify({ id, result }) + '\n');
  const notify = (method: string, params: unknown) => stream.push(JSON.stringify({ method, params }) + '\n');
  return { stream, sent, events, reply, notify };
}

it('reports the active Codex model and effort, including when the channel uses CLI defaults', () => {
  const { stream, events, reply } = codex();
  stream.start(); reply(1, {}); reply(2, { thread: { id: 't' }, model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' });
  expect(events[0]).toEqual({ type: 'ready', conversationId: 't', model: 'gpt-6.3-astra', effort: 'Extra High' });
});

it('forces read-only and untrusted approvals for strict turns, then restores the thread policy', () => {
  const { stream, sent, reply, notify } = codex();
  stream.start(); reply(1, {}); reply(2, { thread: { id: 't' }, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } });
  stream.strictAsk(true); stream.send('panel', []);
  expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'untrusted' } });
  reply(Number(sent.at(-1)!.id), { turn: { id: 'a' } });
  notify('turn/completed', { turn: { id: 'a', status: 'completed' } });
  stream.strictAsk(false); stream.send('normal', []);
  expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { sandboxPolicy: { type: 'dangerFullAccess' }, approvalPolicy: 'never' } });
});

describe('a strict turn (a message from Discord: docs/bots.md, section 19)', () => {
  const ask = (run: ReturnType<typeof codex>, id: number, method = 'item/commandExecution/requestApproval') => { run.stream.push(JSON.stringify({ id, method, params: { command: 'npm test' } }) + '\n'); return run.events.at(-1); };
  const strict = { sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'untrusted' };
  it('is in the turn that carries the message, also one written before the thread is open, whatever the level', () => {
    for (const permissions of ['ask', 'edits', 'full'] as const) for (const early of [true, false]) {
      const run = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions }); const open = () => { run.reply(1, {}); run.reply(2, { thread: { id: 't' } }); }; run.stream.start(); if (!early) open();
      run.stream.strictAsk(true); run.stream.send('from Discord', []); if (early) open();
      const turns = run.sent.filter((line) => line.method === 'turn/start'); expect(turns).toHaveLength(1); expect(turns[0].params).toMatchObject(strict);
    }
  });
  it('offers no “for this session”, which would outlast the turn, and does again after it', () => {
    const run = codex(); run.stream.start(); run.reply(1, {}); run.reply(2, { thread: { id: 't' } }); run.stream.strictAsk(true);
    for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']) expect(ask(run, 80, method)).toMatchObject({ type: 'permission', canAllowEdits: false });
    run.stream.strictAsk(false); expect(ask(run, 81)).toMatchObject({ type: 'permission', canAllowEdits: true });
  });
  it('names the files of an edit to approve, which Codex says only as the edit begins, and marks a request for a whole folder', () => {
    const run = codex(); run.stream.start(); run.reply(1, {}); run.reply(2, { thread: { id: 't' } }); run.stream.strictAsk(true); run.stream.send('from Discord', []); run.reply(Number(run.sent.at(-1)!.id), { turn: { id: 'u' } });
    const edit = (id: number, extra = {}) => { run.stream.push(JSON.stringify({ id, method: 'item/fileChange/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'f', ...extra } }) + '\n'); return run.events.at(-1); };
    const item = { type: 'fileChange', id: 'f', changes: [{ path: '/p/a.ts', kind: { type: 'update', move_path: '/p/b.ts' }, diff: 'x' }, { path: '/p/c.ts', kind: { type: 'add' }, diff: 'y' }] };
    run.notify('item/started', { threadId: 't', turnId: 'u', item });
    expect(edit(90)).toMatchObject({ toolName: 'File changes', description: 'a.ts, b.ts, c.ts', input: { files: ['/p/a.ts', '/p/b.ts', '/p/c.ts'] } }); expect(edit(90)).not.toHaveProperty('beyond');
    expect(edit(91, { grantRoot: '/p' })).toMatchObject({ beyond: true });
    // Over, or another turn's: not taken for this one's.
    run.notify('item/completed', { threadId: 't', turnId: 'u', item }); expect(edit(92)).toMatchObject({ input: { files: [] } });
    run.notify('item/started', { threadId: 't', turnId: 'u', item }); run.notify('turn/completed', { turn: { id: 'u', status: 'completed' } }); expect(edit(93)).toMatchObject({ input: { files: [] } });
  });
  it('that Codex refuses ends with why, having run nothing, and the next one asks for it again', () => {
    const run = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'full' }); run.stream.start(); run.reply(1, {}); run.reply(2, { thread: { id: 't' } }); run.stream.strictAsk(true); run.stream.setPermissions('edits'); run.stream.send('from Discord', []);
    run.stream.push(JSON.stringify({ id: run.sent.at(-1)!.id, error: { code: -32600, message: 'approval policy is not allowed' } }) + '\n');
    expect(run.events.at(-1)).toMatchObject({ type: 'done', isError: true, error: 'approval policy is not allowed' }); expect(run.sent.filter((line) => line.method === 'turn/start')).toHaveLength(1);
    run.stream.send('again', []); expect(run.sent.at(-1)).toMatchObject({ method: 'turn/start', params: strict });
  });
});

describe('a bot at Ask really asks (docs/bots.md, section 7)', () => {
  const asks = { sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'untrusted' };
  const turns = (options: import('./codex-stream').CodexThreadOptions, own: Record<string, unknown> = {}) => {
    const { stream, sent, reply, notify } = codex(options); stream.start(); reply(1, {}); reply(2, { thread: { id: 't' }, ...own }); let n = 0;
    const turn = () => { stream.send('go', []); const last = sent.at(-1)! as { id: number; params: Record<string, unknown> }; reply(last.id, { turn: { id: `u${++n}` } }); notify('turn/completed', { turn: { id: `u${n}`, status: 'completed' } }); return { sandboxPolicy: last.params.sandboxPolicy, approvalPolicy: last.params.approvalPolicy }; };
    return { stream, turn };
  };
  it('at Ask, instead of the person’s own settings, which come back after', () => {
    const { stream, turn } = turns({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'ask' }, { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } });
    stream.realAsk(true); expect(turn()).toEqual(asks); stream.realAsk(false); expect(turn()).toEqual({ sandboxPolicy: { type: 'dangerFullAccess' }, approvalPolicy: 'never' });
  });
  it('a chat at Allow edits lowered to Ask for a routine does not edit the project unasked, and other levels are as they were', () => {
    const { stream, turn } = turns({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'edits' });
    stream.realAsk(true); stream.setPermissions('ask'); expect(turn()).toEqual(asks);
    stream.setPermissions('edits'); expect(turn()).toEqual({ sandboxPolicy: { type: 'workspaceWrite' }, approvalPolicy: 'on-request' });
  });
});

describe('Codex reports after a turn ended (T3 Code checklist: work outliving a turn)', () => {
  it('shows no text or items that arrive once the turn is over, so the chat is not left working', () => {
    const { stream, sent, events, reply, notify } = codex(); stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    stream.send('one', []); reply((sent.at(-1) as { id: number }).id, { turn: { id: 'u1' } });
    notify('item/agentMessage/delta', { itemId: 'm1', delta: 'Hi' }); notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    const before = events.length;
    notify('item/agentMessage/delta', { itemId: 'm2', delta: 'late' }); notify('item/started', { item: { id: 'c1', type: 'commandExecution', command: 'ls' } });
    expect(events.slice(before)).toEqual([]);
    // The next turn shows its text again.
    stream.send('two', []); notify('item/agentMessage/delta', { itemId: 'm3', delta: 'Back' });
    expect(events.at(-1)).toEqual({ type: 'delta', messageId: 'm3', text: 'Back' });
  });
});

/**
 * Messages sent while Codex works, as codex-cli 0.171 answered them in a live probe (2026-12-05): turn/steer answers
 * `{ turnId }`, the message comes back as a userMessage item with its clientUserMessageId as `clientId`, and a steer
 * with no turn running answers -32600 "no active turn to steer". Stop after an accepted steer ended the turn without it.
 */
describe('Codex messages sent during a reply (turn/steer)', () => {
  const open = () => { let n = 0; const codexChat = codex({ cwd: '/p', model: '', reasoningEffort: null, ids: () => `m-${++n}` }); const { stream, sent, reply } = codexChat; stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } }); stream.send('one', []); reply((sent.at(-1) as { id: number }).id, { turn: { id: 'u1' } }); return codexChat; };
  const last = (sent: Record<string, unknown>[]) => sent.at(-1) as { id: number; method: string; params: Record<string, unknown> };
  const fail = (stream: CodexStream, id: number, message: string) => stream.push(JSON.stringify({ id, error: { code: -32600, message } }) + '\n');
  const dones = (events: ChatEvent[]) => events.filter((event) => event.type === 'done');

  it('joins the running turn, and the reply ends once Codex has taken it in and the turn ends', () => {
    const { stream, sent, events, reply, notify } = open();
    stream.send('also this', []);
    expect(last(sent)).toMatchObject({ method: 'turn/steer', params: { threadId: 't', expectedTurnId: 'u1', clientUserMessageId: 'm-1', input: [{ type: 'text', text: 'also this', text_elements: [] }] } });
    reply(last(sent).id, { turnId: 'u1' });
    notify('item/started', { item: { type: 'userMessage', id: 'x', clientId: 'm-1', content: [] } });
    notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
    expect(sent.filter((line) => line.method === 'turn/start')).toHaveLength(1);
  });
  it('waits for Codex to name the turn before steering, then steers', () => {
    const { stream, sent, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, ids: () => 'm-1' }); stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    stream.send('one', []); const start = last(sent).id; stream.send('two', []);
    expect(last(sent).method).toBe('turn/start');
    reply(start, { turn: { id: 'u1' } });
    expect(last(sent)).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: 'u1', clientUserMessageId: 'm-1' } });
  });
  it('sends a refused steer (the turn ended first, or a Codex without turn/steer) as the next turn, and the reply goes on until it is answered', () => {
    const { stream, sent, events, reply, notify } = open();
    stream.send('late', []); const steer = last(sent).id;
    notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    // The turn ended with the steer unanswered: not the end of the reply.
    expect(dones(events)).toEqual([]);
    fail(stream, steer, 'no active turn to steer');
    expect(last(sent)).toMatchObject({ method: 'turn/start', params: { threadId: 't', input: [{ type: 'text', text: 'late', text_elements: [] }] } });
    reply(last(sent).id, { turn: { id: 'u2' } }); notify('turn/completed', { turn: { id: 'u2', status: 'completed' } });
    expect(dones(events)).toEqual([{ type: 'done', isError: false, error: null }]);
    // An old Codex: the method is unknown, and the message waits for the turn to end.
    stream.send('next', []); reply(last(sent).id, { turn: { id: 'u3' } });
    stream.send('during', []); stream.push(JSON.stringify({ id: last(sent).id, error: { code: -32601, message: 'Method not found' } }) + '\n');
    expect(last(sent).method).toBe('turn/steer');
    notify('turn/completed', { turn: { id: 'u3', status: 'completed' } });
    expect(last(sent)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: 'during', text_elements: [] }] } });
    expect(dones(events)).toHaveLength(1);
  });
  it('keeps the order when a message is sent between turns while an earlier steer has no answer yet', () => {
    const { stream, sent, notify } = open();
    stream.send('first', []); const steer = last(sent).id;
    notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    stream.send('second', []);
    // Not a turn of its own ahead of the first: both go together once the first steer is answered.
    expect(sent.filter((line) => line.method === 'turn/start')).toHaveLength(1);
    fail(stream, steer, 'no active turn to steer');
    expect(last(sent)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: 'first', text_elements: [] }, { type: 'text', text: 'second', text_elements: [] }] } });
  });
  it('after Stop, goes on with an accepted message the turn did not take in, and says so', () => {
    const { stream, sent, events, reply, notify } = open();
    stream.send('instead', []); reply(last(sent).id, { turnId: 'u1' });
    stream.interrupt(); expect(last(sent).method).toBe('turn/interrupt');
    notify('turn/completed', { turn: { id: 'u1', status: 'interrupted' } });
    expect(events.at(-1)).toEqual({ type: 'notice', text: 'Stopped. Codex goes on with the message you sent since.' });
    expect(last(sent)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: 'instead', text_elements: [] }] } });
    expect(dones(events)).toEqual([]);
  });
  it('does not send again a message the turn took in, even if its echo came before the steer’s answer', () => {
    const { stream, sent, events, reply, notify } = open();
    stream.send('two', []); const steer = last(sent).id;
    notify('item/completed', { item: { type: 'userMessage', id: 'x', clientId: 'm-1', content: [] } });
    reply(steer, { turnId: 'u1' }); notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    expect(sent.filter((line) => line.method === 'turn/start')).toHaveLength(1); expect(dones(events)).toHaveLength(1);
  });
  it('takes a model and effort chosen during the turn with the next one, once, and again if that turn was refused', () => {
    const { stream, sent, events, reply, notify } = open(); const params = () => last(sent).params as Record<string, unknown>; const end = () => notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    stream.setModel({ model: 'gpt-6.2-sol', effort: 'low' }); expect(events.at(-1)).toEqual({ type: 'model', model: 'gpt-6.2-sol', effort: 'low', next: true });
    end(); stream.send('two', []); expect(last(sent)).toMatchObject({ method: 'turn/start', params: { model: 'gpt-6.2-sol', effort: 'low' } });
    stream.setModel({ effort: 'high' }); stream.push(JSON.stringify({ id: last(sent).id, error: { message: 'Busy.' } }) + '\n');
    // Refused: the model goes again, with the effort chosen since.
    stream.send('three', []); expect(params()).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' }); reply(last(sent).id, { turn: { id: 'u1' } }); end();
    stream.send('four', []); expect(params()).not.toHaveProperty('model'); expect(params()).not.toHaveProperty('effort');
    // An effort chosen and taken back before the next message does not go with it.
    stream.setModel({ effort: 'high' }); stream.setModel({ effort: null }); reply(last(sent).id, { turn: { id: 'u2' } }); end(); stream.send('five', []); expect(params()).not.toHaveProperty('effort');
  });
  it('says once that a model and effort have begun, as the turn that takes them starts, and nothing for one changed back', () => {
    const { stream, sent, events, reply, notify } = open(); const end = () => notify('turn/completed', { turn: { id: 'u1', status: 'completed' } }); const said = () => events.filter((event) => event.type === 'notice').map((event) => event.type === 'notice' && event.text);
    const turn = () => { stream.send('next', []); reply(last(sent).id, { turn: { id: 'u1' } }); };
    stream.setModel({ model: 'gpt-6.2-sol', effort: 'low' }); expect(said()).toEqual([]); end(); turn();
    expect(said()).toEqual(['Now using GPT-6.2 Sol, Low.']); expect(events.filter((event) => event.type === 'model').at(-1)).toEqual({ type: 'model', model: 'gpt-6.2-sol', effort: 'low', next: false });
    stream.setModel({ model: 'gpt-6-luna' }); stream.setModel({ model: 'gpt-6.2-sol' }); end(); turn(); end(); turn(); expect(said()).toHaveLength(1);
    // Chosen between two replies: nothing waits, and it is said with the message that takes it.
    end(); stream.setModel({ effort: 'high' }); expect(events.at(-1)).toEqual({ type: 'model', effort: 'high' }); turn(); expect(said().at(-1)).toBe('Now using GPT-6.2 Sol, High.');
  });
  it('keeps a permission change made during the turn for the next turn: turn/steer carries no policy', () => {
    const { stream, sent, reply, notify } = open();
    stream.setPermissions('full'); stream.send('two', []);
    expect(last(sent).method).toBe('turn/steer'); expect(last(sent).params).not.toHaveProperty('approvalPolicy');
    reply(last(sent).id, { turnId: 'u1' }); notify('item/started', { item: { type: 'userMessage', clientId: 'm-1' } }); notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    stream.send('three', []); expect(last(sent)).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } } });
  });
});

describe('Codex chat compaction (1.43.0)', () => {
  it('compacts the thread with thread/compact/start, and its turn ends the way a message’s does', () => {
    const { stream, sent, events, reply, notify } = codex(); stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    stream.compact(); expect(sent.at(-1)).toMatchObject({ method: 'thread/compact/start', params: { threadId: 't' } });
    reply((sent.at(-1) as { id: number }).id, {}); notify('turn/started', { turn: { id: 'c1' } }); notify('turn/completed', { turn: { id: 'c1', status: 'completed' } });
    expect(events.filter((event) => event.type === 'done')).toEqual([{ type: 'done', isError: false, error: null }]);
    // Refused: the turn ends with Codex's reason.
    stream.compact(); stream.push(JSON.stringify({ id: (sent.at(-1) as { id: number }).id, error: { message: 'nothing to compact' } }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'nothing to compact' });
  });
});

describe('Codex chat permissions', () => {
  it('starts a thread at the channel’s level and sends a changed level with the next turn only', () => {
    const { stream, sent, reply, notify } = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'full' });
    stream.start(); reply(1, {});
    expect(sent[2]).toMatchObject({ method: 'thread/start', params: { approvalPolicy: 'never', sandbox: 'danger-full-access' } });
    reply(2, { thread: { id: 't' }, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } });
    stream.send('one', []); expect((sent.at(-1)!.params as Record<string, unknown>).approvalPolicy).toBeUndefined();
    notify('turn/completed', { turn: { id: 'u', status: 'completed' } }); stream.setPermissions('edits'); stream.send('two', []);
    expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' } } });
    notify('turn/completed', { turn: { id: 'u', status: 'completed' } }); stream.send('three', []); expect((sent.at(-1)!.params as Record<string, unknown>).sandboxPolicy).toBeUndefined();
  });
  it('takes Auto (Claude’s alone, set for every seat at a Round Table) as Ask, never as full access', () => {
    const { stream, sent, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'full' });
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' }, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } });
    stream.setPermissions('auto'); stream.send('one', []);
    expect(stream.permissions()).toBe('ask'); expect(sent.at(-1)).toMatchObject({ method: 'turn/start' });
    expect((sent.at(-1)!.params as { approvalPolicy?: unknown }).approvalPolicy).not.toBe('never');
    expect(new CodexStream(() => {}, () => {}, { cwd: '/p', model: '', reasoningEffort: null, permissions: 'auto' }).permissions()).toBe('ask');
  });
  it('puts back the level Codex last accepted when a turn refuses a new one, and sends the policy again', () => {
    const { stream, sent, events, reply, notify } = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'ask' });
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } });
    stream.setPermissions('edits'); stream.send('one', []); reply((sent.at(-1) as { id: number }).id, { turn: { id: 'turn-1' } });
    notify('turn/completed', { turn: { id: 'u', status: 'completed' } }); stream.setPermissions('full'); stream.send('two', []);
    stream.push(JSON.stringify({ id: (sent.at(-1) as { id: number }).id, error: { message: 'danger-full-access is not allowed' } }) + '\n');
    expect(events.filter((event) => event.type === 'permissions')).toEqual([{ type: 'permissions', level: 'edits' }]);
    expect(events.some((event) => event.type === 'notice' && event.text.includes('not allowed'))).toBe(true);
    // The next turn carries the accepted level's policy again.
    stream.send('three', []); expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite' } } });
  });
  it('keeps a level chosen while a refused turn was on its way', () => {
    const { stream, sent, events, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'edits' });
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    stream.setPermissions('full'); stream.send('one', []); const pending = (sent.at(-1) as { id: number }).id;
    stream.setPermissions('ask');
    stream.push(JSON.stringify({ id: pending, error: { message: 'no' } }) + '\n');
    expect(events.filter((event) => event.type === 'permissions')).toEqual([]);
    stream.send('two', []); expect((sent.at(-1)!.params as Record<string, unknown>).approvalPolicy).toBe('on-request');
  });
  it('returns Ask to what Codex reported for the person’s settings, and keeps a reviewer read-only', () => {
    const { stream, sent, reply, notify } = codex();
    stream.start(); reply(1, {});
    expect(sent[2].params).not.toHaveProperty('approvalPolicy');
    const own = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    reply(2, { thread: { id: 't' }, approvalPolicy: 'untrusted', sandbox: own });
    stream.setPermissions('full'); stream.setReadOnly(true); stream.send('review', []);
    expect(sent.at(-1)).toMatchObject({ params: { approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } } });
    notify('turn/completed', { turn: { id: 'u', status: 'completed' } }); stream.setReadOnly(false); stream.setPermissions('ask'); stream.send('back', []);
    expect(sent.at(-1)).toMatchObject({ params: { approvalPolicy: 'untrusted', sandboxPolicy: own } });
  });
});

describe('Codex chat protocol', () => {
  it('answers every message with an error once the thread could not start, instead of leaving it waiting', () => {
    const { stream, events, reply } = codex(); stream.start(); reply(1, {});
    stream.push(JSON.stringify({ id: 2, error: { message: 'Unknown model' } }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Unknown model' });
    stream.send('hello', []);
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Unknown model Restart the channel to try again.' });
  });
  it('applies a Stop pressed before Codex named the turn as soon as it does', () => {
    const { stream, sent, reply, notify } = codex(); stream.start(); reply(1, {}); reply(2, { thread: { id: 'thread-1' } });
    stream.send('long task', []); const start = sent.at(-1) as { id: number }; expect(start).toMatchObject({ method: 'turn/start' });
    stream.interrupt(); expect(sent.at(-1)).toBe(start);
    // The turn/started notification can come before turn/start's reply; either names the turn once.
    notify('turn/started', { turn: { id: 'turn-9' } });
    expect(sent.at(-1)).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-9' } });
    reply(start.id, { turn: { id: 'turn-9' } }); expect(sent.filter((message) => message.method === 'turn/interrupt')).toHaveLength(1);
  });
  it('starts a thread after initialize, sends images as data URLs, and turns items into chat events', () => {
    const { stream, sent, events, reply, notify } = codex({ cwd: '/p', model: 'gpt-x', reasoningEffort: 'high' });
    stream.start();
    expect(sent[0]).toMatchObject({ id: 1, method: 'initialize' });
    reply(1, { userAgent: 'codex' });
    expect(sent[1]).toEqual({ method: 'initialized' });
    expect(sent[2]).toMatchObject({ id: 2, method: 'thread/start', params: { cwd: '/p', model: 'gpt-x', config: { model_reasoning_effort: 'high' } } });
    // A message written before the thread exists waits for it.
    stream.send('what is this', [{ mediaType: 'image/png', data: 'AAAA' }]);
    expect(sent).toHaveLength(3);
    reply(2, { thread: { id: 'thread-1' }, model: 'gpt-x' });
    expect(events[0]).toEqual({ type: 'ready', conversationId: 'thread-1', model: 'gpt-x' });
    expect(sent[3]).toMatchObject({ method: 'turn/start', params: { threadId: 'thread-1', input: [{ type: 'image', url: 'data:image/png;base64,AAAA' }, { type: 'text', text: 'what is this' }] } });
    reply(3, { turn: { id: 'turn-1', status: 'inProgress' } });
    notify('item/agentMessage/delta', { itemId: 'm1', delta: 'Curly ' }); notify('item/agentMessage/delta', { itemId: 'm1', delta: 'braces.' });
    notify('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'Curly braces.' } });
    notify('item/started', { item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'inProgress' } });
    notify('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'completed', aggregatedOutput: 'a.txt\n', exitCode: 0 } });
    notify('item/started', { item: { type: 'fileChange', id: 'f1', changes: [{ path: '/p/notes.txt', kind: { type: 'add' }, diff: '+ok' }], status: 'inProgress' } });
    notify('item/completed', { item: { type: 'fileChange', id: 'f1', changes: [{ path: '/p/notes.txt', kind: { type: 'add' }, diff: '+ok' }], status: 'completed' } });
    stream.interrupt();
    expect(sent.at(-1)).toMatchObject({ method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } });
    notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', error: null } });
    expect(events.slice(1)).toEqual([
      { type: 'delta', messageId: 'm1', text: 'Curly ' }, { type: 'delta', messageId: 'm1', text: 'braces.' },
      { type: 'assistant', messageId: 'm1', blocks: [{ type: 'text', text: 'Curly braces.' }] },
      { type: 'assistant', messageId: 'c1', blocks: [{ type: 'tool', id: 'c1', name: 'Bash', input: { command: 'ls' } }] },
      { type: 'tool-result', toolUseId: 'c1', text: 'a.txt\n', isError: false, image: false },
      { type: 'assistant', messageId: 'f1', blocks: [{ type: 'tool', id: 'f1', name: 'Edit', input: { file_path: '/p/notes.txt' } }] },
      { type: 'tool-result', toolUseId: 'f1', text: 'add /p/notes.txt\n+ok', isError: false, image: false },
      { type: 'done', isError: false, error: null },
    ]);
  });
  it('says when a command asks for more than to run in the chat’s folder, so nothing allows it unseen', () => {
    const beyond = (extra: object, cwd = '/p') => { const { stream, events } = codex({ cwd, model: '', reasoningEffort: null }); stream.push(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'c', command: 'git commit -m x', ...extra } }) + '\n'); const event = events[0]; if (event.type !== 'permission') throw new Error('Expected a permission card'); return event.beyond; };
    for (const extra of [{}, { cwd: '/p' }, { cwd: '/p', kind: 'command', environmentId: 'local', reason: null, commandActions: [], proposedExecpolicyAmendment: ['git'] }]) expect(beyond(extra)).toBeUndefined();
    expect(beyond({ cwd: '/p/' }), 'the same folder').toBeUndefined();
    // One in it counts by where it really is: a link may lead out.
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-folder-'))); try { mkdirSync(join(root, 'copy/src'), { recursive: true }); mkdirSync(join(root, 'main')); const copy = join(root, 'copy'); expect(beyond({ cwd: join(copy, 'src') }, copy)).toBeUndefined(); expect(beyond({ cwd: join(root, 'main') }, copy)).toBe(true); expect(beyond({ cwd: join(copy, 'gone') }, copy)).toBe(true); if (canSymlink) { symlinkSync(join(root, 'main'), join(copy, 'link')); expect(beyond({ cwd: join(copy, 'link') }, copy)).toBe(true); } } finally { rmSync(root, { recursive: true, force: true }); }
    expect(beyond({ cwd: 'c:/work/app' }, 'C:\\Work\\App')).toBeUndefined(); expect(beyond({ cwd: 'C:\\Work\\App2' }, 'C:\\Work\\App')).toBe(true);
    for (const extra of [{ cwd: '/main' }, { cwd: '/p2' }, { cwd: '/P' }, { cwd: '/p/../main' }, { cwd: 7 }, { cwd: '/p/..' }, { networkApprovalContext: { host: 'example.com' } }, { environmentId: 'remote' }, { additionalPermissions: { network: true } }]) expect(beyond(extra), JSON.stringify(extra)).toBe(true);
  });
  it('marks only plain scoped Git reads for a shared panel decision', () => {
    const read = (command: unknown, extra = {}, strict = true) => {
      const { stream, events } = codex({ cwd: '/p', model: '', reasoningEffort: null, approvalScope: 'run' });
      stream.strictAsk(strict);
      stream.push(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { command, ...extra } }) + '\n');
      const event = events[0]; if (event.type !== 'permission') throw new Error('Expected a permission card');
      return event.input.panelReadDirectory;
    };
    for (const cmd of ['git show HEAD:README.md', 'git show HEAD', 'git status --short', 'git rev-parse HEAD']) expect(read(cmd)).toBe('/p');
    for (const cmd of ['git push', 'git show HEAD; echo hi', 'git show HEAD:../other', ['git', 'show', 'HEAD']]) expect(read(cmd)).toBeUndefined();
    const local = { kind: 'command', environmentId: 'local', startedAtMs: 123, proposedExecpolicyAmendment: ['git'], availableDecisions: ['accept', 'cancel'] };
    const shell = String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"`;
    const wrapped = shell + " -Command 'git show HEAD:README.md'";
    expect(read(wrapped, local)).toBe('/p');
    expect(read(wrapped.replaceAll('\\', '\\\\').replace('-Command', '-NoProfile -Command'), local)).toBe('/p');
    expect(read(wrapped + '; echo extra', local)).toBeUndefined();
    expect(read(wrapped.replace('README.md', 'README.md; echo extra'), local)).toBeUndefined();
    expect(read(wrapped, { ...local, environmentId: 'remote' })).toBeUndefined();
    expect(read(wrapped, { ...local, availableDecisions: ['cancel'] })).toBeUndefined();
    expect(read('git show HEAD', { cwd: '/other' })).toBeUndefined();
    expect(read('git show HEAD', { additionalPermissions: { network: true } })).toBeUndefined();
    expect(read('git show HEAD', {}, false)).toBeUndefined();
  });

  it('keeps repeated server IDs distinct across restarts and stable when replaying the same run', () => {
    const request = (approvalScope: string) => {
      const { stream, sent, events } = codex({ cwd: '/p', model: '', reasoningEffort: null, approvalScope });
      stream.push(JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { command: 'git show HEAD' } }) + '\n');
      const event = events[0]; if (event.type !== 'permission') throw new Error('Expected an approval');
      return { stream, sent, id: event.requestId };
    };
    const first = request('first'); const resumed = request('second');
    expect(resumed.id).not.toBe(first.id);
    expect(request('second').id).toBe(resumed.id);
    expect(resumed.stream.answer(first.id, true)).toBe(false);
    expect(resumed.stream.answer(resumed.id, false)).toBe(true);
    expect(resumed.sent).toEqual([{ id: 0, result: { decision: 'decline' } }]);
  });
  it('identifies only the exact pending in-place edit, never a root grant, unknown capability or command', () => {
    const { stream, events, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, approvalScope: 'run' });
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    const write = (method: string, params: Record<string, unknown>, id?: number) => stream.push(JSON.stringify({ method, params, id }) + '\n');
    const base = { threadId: 't', turnId: 'u' };
    write('turn/started', { threadId: 't', turn: { id: 'u' } });
    const item = { type: 'fileChange', id: 'f', changes: [{ path: '/p/a.ts', kind: { type: 'update', movePath: null }, diff: 'diff' }] };
    write('item/started', { ...base, item });
    const ask = (id: number, extra = {}, method = 'item/fileChange/requestApproval') => {
      write(method, { ...base, itemId: 'f', ...extra }, id);
      const last = events.at(-1); if (last?.type !== 'permission') throw Error('No request'); return last.requestId;
    };
    expect(stream.pendingFile(ask(50, { grantRoot: '/p' }))).toBeUndefined();
    expect(stream.pendingFile(ask(51, { turnId: 'other' }))).toBeUndefined();
    expect(stream.pendingFile(ask(52, { network: true }))).toBeUndefined();
    expect(stream.pendingFile(ask(53, { command: 'git status' }, 'item/commandExecution/requestApproval'))).toBeUndefined();
    const id = ask(54); expect(stream.pendingFile(id)).toEqual({ action: 'edit', path: '/p/a.ts', change: 'diff' });
    write('serverRequest/resolved', { threadId: 't', requestId: 54 }); expect(stream.pendingFile(id)).toBeUndefined();
    const later = ask(55); write('item/completed', { ...base, item }); expect(stream.pendingFile(later)).toBeUndefined();
  });
  it('turns Codex approval requests into approvals, answers them, and declines requests it does not handle', () => {
    const { stream, sent, events, reply } = codex();
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    stream.push(JSON.stringify({ id: 50, method: 'item/commandExecution/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'c', command: 'rm -rf build', reason: null } }) + '\n');
    stream.push(JSON.stringify({ id: 51, method: 'item/fileChange/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'f', reason: 'Write notes' } }) + '\n');
    stream.push(JSON.stringify({ id: 52, method: 'item/tool/requestUserInput', params: {} }) + '\n');
    expect(events.filter((event) => event.type === 'permission')).toEqual([
      { type: 'permission', requestId: 'codex-50', toolName: 'Shell', description: 'rm -rf build', input: { command: 'rm -rf build' }, canAllowEdits: true },
      { type: 'permission', requestId: 'codex-51', toolName: 'File changes', description: 'Write notes', input: { files: [] }, canAllowEdits: true },
    ]);
    expect(sent.at(-1)).toMatchObject({ id: 52, error: { code: -32601 } });
    expect(stream.answer('codex-50', false)).toBe(true); expect(sent.at(-1)).toEqual({ id: 50, result: { decision: 'decline' } });
    expect(stream.answer('codex-51', true, true)).toBe(true); expect(sent.at(-1)).toEqual({ id: 51, result: { decision: 'acceptForSession' } });
    expect(stream.answer('codex-51', true)).toBe(false);
    // An approval left open when its turn ends (interrupted) is closed and can no longer be answered.
    stream.push(JSON.stringify({ id: 53, method: 'item/commandExecution/requestApproval', params: { threadId: 't', turnId: 'u', itemId: 'd', command: 'npm test', reason: null } }) + '\n');
    stream.push(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'u', status: 'interrupted' } } }) + '\n');
    expect(events.slice(-2)).toEqual([{ type: 'permission-done', requestId: 'codex-53' }, { type: 'done', isError: true, error: 'Interrupted.' }]);
    expect(stream.answer('codex-53', true)).toBe(false);
    // A turn the person stopped says Stopped, as every chat stream does; the one above, which Codex interrupted itself, kept its word.
    stream.interrupt(); stream.push(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'u', status: 'interrupted' } } }) + '\n');
    expect(events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'you' });
    // A failed start says so.
    const failed = codex(); failed.stream.start(); failed.reply(1, {}); failed.stream.push(JSON.stringify({ id: 2, error: { message: 'Not signed in' } }) + '\n');
    expect(failed.events).toEqual([{ type: 'done', isError: true, error: 'Not signed in' }]);
  });
  it('asks about an MCP tool call (an elicitation, as codex-cli 0.172 sends it) and answers accept or decline; other elicitations are still declined', () => {
    const { stream, sent, events, reply } = codex();
    stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } });
    const ask = (id: number, tool: string) => stream.push(JSON.stringify({ id, method: 'mcpServer/elicitation/request', params: { threadId: 't', turnId: 'u', serverName: 'trace-channels', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_name: tool, tool_params: { title: 'Probe' } }, message: `Allow the trace-channels MCP server to run tool "${tool}"?`, requestedSchema: { type: 'object', properties: {} } } }) + '\n');
    ask(0, 'add_task'); ask(1, 'update_task');
    expect(events.filter((event) => event.type === 'permission')).toEqual([
      { type: 'permission', requestId: 'codex-0', toolName: 'add_task', description: 'Allow the trace-channels MCP server to run tool "add_task"?', input: { title: 'Probe' }, canAllowEdits: false },
      { type: 'permission', requestId: 'codex-1', toolName: 'update_task', description: 'Allow the trace-channels MCP server to run tool "update_task"?', input: { title: 'Probe' }, canAllowEdits: false },
    ]);
    // One named as Trace names Codex's own requests, or a question, is not read as one: a command Trace accepts by itself, files it names.
    for (const [index, name] of ['Shell', 'Bash', 'File changes', 'AskUserQuestion'].entries()) { ask(20 + index, name); expect(events.at(-1), name).toMatchObject({ type: 'permission', toolName: 'MCP tool', input: { title: 'Probe' } }); }
    expect(stream.answer('codex-0', true)).toBe(true); expect(sent.at(-1)).toEqual({ id: 0, result: { action: 'accept', content: {} } });
    expect(stream.answer('codex-1', false)).toBe(true); expect(sent.at(-1)).toEqual({ id: 1, result: { action: 'decline', content: null } });
    stream.push(JSON.stringify({ id: 9, method: 'mcpServer/elicitation/request', params: { threadId: 't', serverName: 'x', mode: 'form', message: 'Your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } }) + '\n');
    expect(sent.at(-1)).toMatchObject({ id: 9, error: { code: -32601 } });
  });
  it('skips lines that are not messages instead of throwing', () => {
    const { stream, events } = codex(); stream.start();
    expect(() => stream.push('null\n[1,2]\n"text"\n42\n{"method":"turn/completed","params":null}\n')).not.toThrow();
    expect(events.filter((event) => event.type !== 'done')).toEqual([]);
  });
});

describe('who stopped a Codex turn, and a Stop that ended no turn (B1, B2)', () => {
  const ready = () => { const chat = codex(); chat.stream.start(); chat.reply(1, {}); chat.reply(2, { thread: { id: 't' } }); return chat; };
  const turn = (chat: ReturnType<typeof codex>, id: string) => { chat.stream.send('go', []); chat.reply((chat.sent.at(-1) as { id: number }).id, { turn: { id } }); };
  it('says a Stop from Discord or Trace came from it', () => {
    const chat = ready(); turn(chat, 'u1'); chat.stream.interrupt('discord'); chat.notify('turn/completed', { turn: { id: 'u1', status: 'interrupted' } });
    expect(chat.events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'discord' });
    turn(chat, 'u2'); chat.stream.interrupt('trace'); chat.notify('turn/completed', { turn: { id: 'u2', status: 'interrupted' } });
    expect(chat.events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'trace' });
  });
  it('a Stop pressed between turns does not mark the next one: Codex interrupting it itself keeps its own word', () => {
    const chat = ready(); turn(chat, 'u1'); chat.notify('turn/completed', { turn: { id: 'u1', status: 'completed' } });
    chat.stream.interrupt(); turn(chat, 'u2');
    expect(chat.sent.some((line) => line.method === 'turn/interrupt')).toBe(false);
    chat.notify('turn/completed', { turn: { id: 'u2', status: 'interrupted' } });
    expect(chat.events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Interrupted.' });
  });
  it('a Stop before the turn is named still applies to it, with who stopped it', () => {
    const chat = ready(); chat.stream.send('go', []); const start = (chat.sent.at(-1) as { id: number }).id;
    chat.stream.interrupt('discord'); chat.reply(start, { turn: { id: 'u1' } }); expect(chat.sent.at(-1)).toMatchObject({ method: 'turn/interrupt' });
    chat.notify('turn/completed', { turn: { id: 'u1', status: 'interrupted' } });
    expect(chat.events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Stopped.', stopped: 'discord' });
  });
  it('a Stop while still opening, with nothing waiting, does not mark the first turn', () => {
    const chat = codex(); chat.stream.start(); chat.reply(1, {}); chat.stream.interrupt(); chat.reply(2, { thread: { id: 't' } });
    turn(chat, 'u1'); chat.notify('turn/completed', { turn: { id: 'u1', status: 'interrupted' } });
    expect(chat.events.at(-1)).toEqual({ type: 'done', isError: true, error: 'Interrupted.' });
  });
});

describe('Stop while Codex is still opening its conversation', () => {
  it('drops the waiting message and ends its turn, so Stop never waits for a turn that has not started', () => {
    const { stream, sent, events, reply } = codex();
    stream.start(); reply(1, {});
    stream.send('hello', []);
    stream.interrupt();
    expect(events.filter((event) => event.type === 'done')).toEqual([{ type: 'done', isError: true, error: 'Stopped before Codex had opened the conversation.' }]);
    // The thread opens later: the dropped message is not sent after all.
    reply(2, { thread: { id: 't' } });
    expect(sent.some((message) => message.method === 'turn/start')).toBe(false);
  });
});

/**
 * A side chat's copy, as codex-cli 0.171 answered thread/fork in a live probe (2026-12-06): a new thread (its own id,
 * `forkedFromId` the thread's) whose response reports `sandbox: { type: 'readOnly' }` and `approvalPolicy: 'untrusted'`.
 */
describe('Codex side chat (thread/fork)', () => {
  it('copies the thread read-only, asking about anything not safe, whatever the level, and keeps both with each turn', () => {
    const { stream, sent, events, reply } = codex({ cwd: '/p', model: 'gpt-6.2-sol', reasoningEffort: 'low', forkOf: 'parent', permissions: 'full' });
    stream.setReadOnly(true); stream.start(); reply(1, {});
    expect(sent.at(-1)).toEqual({ id: 2, method: 'thread/fork', params: { threadId: 'parent', cwd: '/p', model: 'gpt-6.2-sol', config: { model_reasoning_effort: 'low' }, approvalPolicy: 'untrusted', sandbox: 'read-only', excludeTurns: true } });
    reply(2, { thread: { id: 'copy', forkedFromId: 'parent' }, model: 'gpt-6.2-sol', approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } });
    expect(events).toEqual([{ type: 'ready', conversationId: 'copy', model: 'gpt-6.2-sol' }]);
    stream.send('what is this for?', []);
    expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId: 'copy', approvalPolicy: 'untrusted', sandboxPolicy: { type: 'readOnly' } } });
  });
  it('says Codex could not copy the conversation when thread/fork fails', () => {
    const { stream, events, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, forkOf: 'parent' }); stream.start(); reply(1, {});
    stream.push(JSON.stringify({ id: 2, error: { code: -32600, message: '' } }) + '\n');
    expect(events).toEqual([{ type: 'done', isError: true, error: 'Codex could not copy the conversation.' }]);
  });
});

describe('a chat started at Ask and raised to Full access while Codex works (1.85.1)', () => {
  const started = () => { const run = codex(); run.stream.start(); run.reply(1, {}); run.reply(2, { thread: { id: 't' }, approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } }); run.stream.send('go', []); run.reply(Number(run.sent.at(-1)!.id), { turn: { id: 'u' } }); return run; };
  const ask = (run: ReturnType<typeof codex>, id: number, method = 'item/commandExecution/requestApproval', params: Record<string, unknown> = { threadId: 't', turnId: 'u', itemId: `c${id}`, command: 'npm test', reason: null }) => run.stream.push(JSON.stringify({ id, method, params }) + '\n');
  it('allows what Codex is already waiting on, and what it asks for the rest of that turn, with no card left open', () => {
    const run = started(); ask(run, 60);
    expect(run.events.filter((event) => event.type === 'permission')).toHaveLength(1); expect(run.stream.awaiting()).toBe(true);
    run.stream.setPermissions('full');
    expect(run.sent.at(-1)).toEqual({ id: 60, result: { decision: 'accept' } }); expect(run.stream.awaiting()).toBe(false);
    // A message sent now joins the turn under way (turn/steer), which carries no level: Codex still asks, and Trace answers.
    run.stream.send('and the docs', []); expect(run.sent.at(-1)).toMatchObject({ method: 'turn/steer' });
    ask(run, 61); ask(run, 62, 'item/fileChange/requestApproval', { threadId: 't', turnId: 'u', itemId: 'f', reason: 'Write notes' });
    expect(run.sent.filter((line) => line.id === 61 || line.id === 62)).toEqual([{ id: 61, result: { decision: 'accept' } }, { id: 62, result: { decision: 'accept' } }]);
    expect(run.stream.awaiting()).toBe(false);
    // The one card shown before the level was raised is closed; what Trace answered itself never showed a card or raised an alert.
    expect(run.events.filter((event) => event.type === 'permission')).toHaveLength(1); expect(run.events.filter((event) => event.type === 'permission-done')).toHaveLength(1);
  });
  it('still asks at Allow edits, on a strict turn, and for a read-only reviewer', () => {
    const edits = started(); edits.stream.setPermissions('edits'); ask(edits, 70); expect(edits.stream.awaiting()).toBe(true);
    const strict = started(); strict.stream.setPermissions('full'); strict.stream.strictAsk(true); ask(strict, 71); expect(strict.stream.awaiting()).toBe(true);
    const reviewer = started(); reviewer.stream.setPermissions('full'); reviewer.stream.setReadOnly(true); ask(reviewer, 72); expect(reviewer.stream.awaiting()).toBe(true);
  });
});

describe('interactive Codex requests', () => {
  function active() {
    const c = codex({ cwd: '/p', model: '', reasoningEffort: null, permissions: 'full' });
    c.stream.start(); c.reply(1, {}); c.reply(2, { thread: { id: 'thread' } });
    c.stream.send('Choose', []); c.reply(Number(c.sent.at(-1)!.id), { turn: { id: 'turn' } });
    const ask = (questions: unknown[]) => c.stream.push(JSON.stringify({ id: 0, method: 'item/tool/requestUserInput', params: { threadId: 'thread', turnId: 'turn', questions } }) + '\n');
    return { ...c, ask };
  }
  it('waits even under Full access and returns each choice under the original question ID exactly once', () => {
    const { stream, events, sent, ask } = active(); const before = sent.length;
    ask([{ id: 'theme', question: 'Choose', options: [{ label: 'Blue', description: 'Cool' }], isOther: false }, { id: 'title', question: 'Choose' }]);
    expect(sent).toHaveLength(before); expect(stream.awaiting()).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'permission', toolName: 'AskUserQuestion', canAllowEdits: false });
    expect(stream.answer('codex-0', true, false, { '1. Choose': 'Red', '2. Choose': 'Test' })).toBe(false);
    expect(stream.answer('codex-0', true, false, { '1. Choose': 'Blue', '2. Choose': 'Test' })).toBe(true);
    expect(sent.at(-1)).toEqual({ id: 0, result: { answers: { theme: { answers: ['Blue'] }, title: { answers: ['Test'] } } } });
    expect(stream.answer('codex-0', false)).toBe(false); expect(stream.awaiting()).toBe(false);
  });
  it('skips secrets, allows a deliberate skip, and discards stale requests', () => {
    const { stream, ask, sent, notify, events } = active();
    ask([{ id: 'private', question: 'Private?', isSecret: true }]);
    expect(sent.at(-1)).toEqual({ id: 0, result: { answers: {} } }); expect(stream.awaiting()).toBe(false);
    expect(JSON.stringify(events)).not.toContain('Private?');
    ask([{ id: 'color', question: 'Color?' }]); expect(stream.answer('codex-0', false)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'permission-done', skipped: true });
    ask([{ id: 'color', question: 'Color?' }]); notify('serverRequest/resolved', { threadId: 'thread', requestId: 0 });
    expect(stream.answer('codex-0', false)).toBe(false);
    ask([{ id: 'color', question: 'Color?' }]); stream.interrupt(); expect(stream.awaiting()).toBe(false);
  });
});

it.each([true, false])('answers Codex asynchronous messages without interrupting (turn still active %s)', (working) => {
  const { stream, sent, events, reply, notify } = codex();
  stream.start(); reply(1, {}); reply(2, { thread: { id: 't' } }); stream.send('Work', []); reply(3, { turn: { id: 'a' } });
  const item = { type: 'agentMessage', delivery: 'async', id: 'call', questions: [{ title: 'Choose a theme', options: ['Light', 'Dark'] }], text: 'Choose a theme' };
  notify('item/started', { item }); notify('item/completed', { item, threadId: 't', turnId: 'a' });
  const event = events.at(-1); if (event?.type !== 'permission') throw Error('No question');
  expect(events.filter((event) => event.type === 'permission')).toHaveLength(1);
  if (!working) { notify('turn/completed', { turn: { id: 'a', status: 'completed' } }); expect(events.at(-1)).toMatchObject({ type: 'done', open: [event.requestId] }); }
  expect(stream.awaiting()).toBe(true);
  expect(stream.answer(event.requestId, true, false, { 'Choose a theme': 'Blue' })).toBe(true);
  expect(sent.at(-1)).toMatchObject({ method: working ? 'turn/steer' : 'turn/start', params: { threadId: 't', input: [{ text: 'My answers in order\n1. Blue' }] } });
  expect(stream.answer(event.requestId, true, false, { 'Choose a theme': 'Dark' })).toBe(false);
  expect(stream.awaiting()).toBe(false);
});

it('resumes a large thread without fetching its history and sends queued work once', () => {
  const { stream, sent, reply } = codex({ cwd: '/p', model: '', reasoningEffort: null, resumeId: 'saved' });
  stream.start(); stream.send('assignment', []); reply(1, {});
  expect(sent.at(-1)).toMatchObject({ method: 'thread/resume', params: { threadId: 'saved', excludeTurns: true } });
  reply(2, { thread: { id: 'saved' } });
  expect(sent.filter(s => s.method === 'turn/start')).toHaveLength(1);
});

it('ends a lost opening RPC immediately and never replays the assignment on a late response', () => {
  const { stream, sent, reply, events } = codex({ cwd: '/p', model: '', reasoningEffort: null, resumeId: 'saved' });
  stream.start(); stream.send('assignment', []); reply(1, {});
  const chunk = 'x'.repeat(1024 * 1024);
  for (let n = 0; n < 64; n++) stream.push(chunk);
  stream.push('x\n'); reply(2, { thread: { id: 'saved' } });
  expect(events.at(-1)).toMatchObject({ type: 'done', isError: true, error: expect.stringContaining('opening') });
  expect(sent.some(s => s.method === 'turn/start')).toBe(false);
});
