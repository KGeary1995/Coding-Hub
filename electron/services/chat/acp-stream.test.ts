import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FOLDER_KEYS, toolRequest, type ChatEvent } from '../../../shared/chat';
import { HERMES_STEER } from '../../../shared/hermes';
import { AcpStream, type AcpAgent } from './acp-stream';
import { spawnChatProcess, type ChatProcess } from './chat-process';

/**
 * A custom agent's chat over ACP (custom agents, phase 2), against the stand-in server scripts/fixtures/acp-agent.cjs run
 * as a real child process, as pty-manager runs one: it answers set_mode and set_model with no update of its own, so the
 * protocol's answer is what confirms them (agy's reports are GeminiStream's, tested in gemini-stream.test.ts).
 */
const FIXTURE = path.join(__dirname, '../../../scripts/fixtures/acp-agent.cjs');
const AGENT: AcpAgent = { name: 'Fixture ACP', prefix: 'acp', modes: { ask: 'read-only', edits: 'edits', full: 'yolo' }, allowEdits: true, mcpServers: [{ name: 'coding-hub-memory', command: 'node', args: ['memory.js'], env: [{ name: 'A', value: '1' }] }] };
const children: ChatProcess[] = []; const folders: string[] = [];
// Each agent is stopped and waited for before its folder goes: Windows keeps a running process's folder.
afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => new Promise<void>((resolve) => { child.onExit(() => resolve()); child.kill(); })));
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function run(options: { permissions?: 'ask' | 'edits' | 'full'; model?: string; resumeId?: string; forkOf?: string; agent?: Partial<AcpAgent> } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-')); folders.push(cwd); const log = path.join(cwd, 'received.log');
  const child = spawnChatProcess(process.execPath, [FIXTURE], { cwd, env: { ...process.env, ACP_FIXTURE_LOG: log } as Record<string, string> }); children.push(child);
  const events: ChatEvent[] = [];
  const stream = new AcpStream((line) => child.write(line), (event) => events.push(event), { cwd, permissions: options.permissions ?? 'ask', ...(options.model ? { model: options.model } : {}), ...(options.resumeId ? { resumeId: options.resumeId } : {}), ...(options.forkOf ? { forkOf: options.forkOf } : {}) }, { ...AGENT, ...options.agent });
  child.onData((data) => stream.push(data)); stream.start();
  const received = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string | null; params: Record<string, unknown> | null }) : []);
  const until = async <T>(check: () => T | undefined | false, what: string) => { const end = Date.now() + 5000; while (Date.now() < end) { const value = check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 20)); } throw new Error(`Timed out: ${what} ${JSON.stringify(events)}`); };
  const reply = (count = 1) => until(() => events.filter((event) => event.type === 'done').length >= count && events.filter((event) => event.type === 'assistant').at(-1), 'a reply');
  const textOf = (event: ChatEvent | false | undefined) => event && event.type === 'assistant' ? event.blocks.map((block) => block.type === 'text' ? block.text : '').join('') : '';
  return { cwd, stream, events, received, until, reply, textOf };
}
const modes = (received: { method: string | null; params: Record<string, unknown> | null }[]) => received.filter((item) => item.method === 'session/set_mode').map((item) => item.params!.modeId);

describe('custom agent chat over ACP (AcpStream)', () => {
  it('gives the replies of a resumed run their own ids, so the first one after a restart is not taken for the first one before (1.43.0)', async () => {
    const first = run({ permissions: 'edits' }); const ready = await first.until(() => first.events.find((event) => event.type === 'ready'), 'ready');
    first.stream.send('PONG', []); const before = await first.reply();
    const again = run({ permissions: 'edits', resumeId: ready.type === 'ready' ? ready.conversationId ?? undefined : undefined }); await again.until(() => again.events.find((event) => event.type === 'ready'), 'ready again');
    again.stream.send('PONG', []); const after = await again.reply();
    expect(before && before.type === 'assistant' && after && after.type === 'assistant' && before.messageId !== after.messageId).toBe(true);
  });
  it('asks for its mode again when the agent changes it by itself between turns, so the next message is not left waiting (1.43.0)', async () => {
    const { events, received, reply, textOf, stream, until } = run({ permissions: 'edits' });
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    stream.send('drift read-only', []); await reply();
    // After the turn the agent went to read-only by itself; Trace asks for edits again, and the next message is answered there.
    await until(() => modes(received()).filter((mode) => mode === 'edits').length >= 2 && true, 'edits asked for again');
    stream.send('hello again', []); expect(textOf(await reply(2))).toContain('ACP edits fx-small got: hello again');
  });
  it('opens a session with Trace’s MCP servers, asks for Ask’s mode, and is ready once the agent answers', async () => {
    const { events, received, reply, textOf, stream, until } = run();
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    expect(received().find((item) => item.method === 'session/new')?.params).toMatchObject({ mcpServers: [{ name: 'coding-hub-memory', command: 'node', args: ['memory.js'], env: [{ name: 'A', value: '1' }] }] });
    expect(modes(received())).toEqual(['read-only']);
    expect(events.find((event) => event.type === 'ready')).toMatchObject({ conversationId: expect.stringMatching(/^fx-/), model: 'fx-small' });
    stream.send('hello there', []);
    expect(textOf(await reply())).toBe('ACP read-only fx-small got: hello there (mcp: coding-hub-memory)');
    // The streamed text arrived as deltas first, under the agent's own message ids.
    expect(events.filter((event) => event.type === 'delta').length).toBe(2);
    expect(events.find((event) => event.type === 'assistant')).toMatchObject({ messageId: expect.stringMatching(/^acp-fx-/) });
  });
  it('sets the chosen model with session/set_model, and refuses one the agent does not offer', async () => {
    const chosen = run({ model: 'fx-large', permissions: 'full' });
    await chosen.until(() => chosen.events.find((event) => event.type === 'ready'), 'ready');
    expect(chosen.received().filter((item) => item.method === 'session/set_model').map((item) => item.params!.modelId)).toEqual(['fx-large']);
    chosen.stream.send('which model', []); expect(chosen.textOf(await chosen.reply())).toContain('ACP yolo fx-large got');
    const missing = run({ model: 'fx-huge' });
    await missing.until(() => missing.events.find((event) => event.type === 'notice'), 'the refusal');
    expect(missing.events.find((event) => event.type === 'notice')).toMatchObject({ text: 'Fixture ACP does not offer fx-huge on this account. Choose another model for this seat.' });
    missing.stream.send('hello', []); expect(missing.events.at(-1)).toMatchObject({ type: 'done', isError: true });
  });
  it('at Ask is read-only: a file change it asks for is declined and said, and nothing is written', async () => {
    const { cwd, events, reply, textOf, stream, until } = run({ permissions: 'ask' });
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    stream.send('please write a.txt', []);
    expect(textOf(await reply())).toBe('Did not write a.txt.');
    expect(events.some((event) => event.type === 'permission')).toBe(false);
    // Its tool call is said first (a read-only run's write), then Trace's no.
    expect(events.filter((event) => event.type === 'notice').map((event) => event.type === 'notice' ? event.text : '')).toEqual([expect.stringContaining('Fixture ACP writes'), expect.stringMatching(/^Fixture ACP asked to change .*a\.txt\. At Ask it only reads/)]);
    expect(fs.existsSync(path.join(cwd, 'a.txt'))).toBe(false);
  });
  it('at Allow edits writes without an approval card (Trace answers its file change), in the edits mode', async () => {
    const { cwd, events, received, reply, textOf, stream, until } = run({ permissions: 'edits' });
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    expect(modes(received())).toEqual(['edits']);
    stream.send('write b.txt', []);
    expect(textOf(await reply())).toBe('Wrote b.txt.');
    expect(events.some((event) => event.type === 'permission')).toBe(false); expect(fs.existsSync(path.join(cwd, 'b.txt'))).toBe(true);
  });
  it('as a Round Table’s reviewer goes to Ask’s mode whatever its level, and leaves its file change to the table (an approval, not allowed)', async () => {
    const { events, received, stream, until } = run({ permissions: 'full' });
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    stream.setReadOnly(true);
    await until(() => modes(received()).length === 2, 'the read-only mode');
    expect(modes(received())).toEqual(['yolo', 'read-only']);
    stream.send('write c.txt', []);
    const asked = await until(() => events.find((event) => event.type === 'permission'), 'the approval');
    expect(asked).toMatchObject({ toolName: 'File changes', requestId: expect.stringMatching(/^acp-/) });
    // While it writes nothing, its write in a read-only run is said.
    expect(events.some((event) => event.type === 'notice' && event.text.startsWith('Fixture ACP writes'))).toBe(true);
    stream.setReadOnly(false); stream.interrupt();
    await until(() => events.find((event) => event.type === 'done'), 'stopped');
    expect(events.find((event) => event.type === 'done')).toMatchObject({ isError: true, error: 'Stopped.', stopped: 'you' });
    await until(() => modes(received()).length === 3, 'back to its level’s mode'); expect(modes(received()).at(-1)).toBe('yolo');
  });
  it('without a mode for a level keeps the mode it started in, and a seat never stays in a freer one', async () => {
    const { events, received, stream, until } = run({ permissions: 'full', agent: { modes: { full: 'yolo' } } });
    await until(() => events.find((event) => event.type === 'ready'), 'ready'); expect(modes(received())).toEqual(['yolo']);
    stream.setReadOnly(true); await until(() => modes(received()).length === 2, 'the start mode'); expect(modes(received())).toEqual(['yolo', 'default']);
    const plain = run({ permissions: 'edits', agent: { modes: {} } });
    await plain.until(() => plain.events.find((event) => event.type === 'ready'), 'ready'); expect(modes(plain.received())).toEqual([]);
  });
  it('loads a saved session and shows its messages again; images go only to an agent that takes them', async () => {
    const { events, received, stream, until, reply } = run({ resumeId: 'fx-saved-1' });
    await until(() => events.find((event) => event.type === 'ready'), 'ready');
    expect(received().find((item) => item.method === 'session/load')?.params).toMatchObject({ sessionId: 'fx-saved-1' });
    expect(events.find((event) => event.type === 'history')).toMatchObject({ messages: [{ role: 'user', text: 'Earlier question' }, { role: 'assistant', messageId: 'acp-replay-1', blocks: [{ type: 'text', text: 'Earlier answer' }] }] });
    expect(events.find((event) => event.type === 'ready')).toMatchObject({ conversationId: 'fx-saved-1' });
    stream.send('look', [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }]); await reply();
    expect(events.find((event) => event.type === 'notice')).toMatchObject({ text: 'Fixture ACP does not take images, so only the text was sent.' });
    expect(received().find((item) => item.method === 'session/prompt')?.params).toMatchObject({ prompt: [{ type: 'text', text: 'look' }] });
  });
  it('sets the model through the model config option when the agent has no models object (as some agents do), and refuses one it does not list', async () => {
    const agentWith = (model: string, confirmMs?: number) => {
      const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
      const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p', model, ...(confirmMs ? { confirmMs } : {}) }, { ...AGENT, name: 'Example', modes: { ask: 'plan', edits: 'build', full: 'build' } });
      const answer = (result: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', id: written.at(-1)!.id, result }) + '\n');
      const options = (current: string) => [{ id: 'model', category: 'model', type: 'select', currentValue: current, options: [{ value: 'bedrock/claude-a', name: 'A' }, { group: 'example', name: 'Example', options: [{ value: 'example/free-b', name: 'B' }] }] }, { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [] }];
      stream.start(); answer({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
      answer({ sessionId: 'ses_1', configOptions: options('bedrock/claude-a') });
      return { written, events, answer, options };
    };
    // A model in a group of options is offered too; set_model is never sent.
    const chosen = agentWith('example/free-b');
    expect(chosen.written.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 'ses_1', configId: 'model', value: 'example/free-b' } });
    chosen.answer({ configOptions: chosen.options('example/free-b') });
    expect(chosen.written.at(-1)).toMatchObject({ method: 'session/set_mode', params: { modeId: 'plan' } });
    chosen.answer({});
    expect(chosen.events.find((event) => event.type === 'ready')).toEqual({ type: 'ready', conversationId: 'ses_1', model: 'example/free-b' });
    expect(chosen.written.some((item) => item.method === 'session/set_model')).toBe(false);
    // Its own model already: nothing is set.
    const same = agentWith('bedrock/claude-a');
    expect(same.written.at(-1)).toMatchObject({ method: 'session/set_mode' });
    const missing = agentWith('other/model');
    expect(missing.events[0]).toEqual({ type: 'notice', text: 'Example does not offer other/model on this account. Choose another model for this seat.' });
    // An answer that reports another model is not taken as confirmation.
    const ignored = agentWith('example/free-b', 30);
    ignored.answer({ configOptions: ignored.options('bedrock/claude-a') }); ignored.answer({});
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(ignored.events.some((event) => event.type === 'ready')).toBe(false);
    expect(ignored.events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('Example did not confirm example/free-b') });
  });
  it('takes a folder inside the chat’s as the chat’s own, resolved from that folder, and no other (Trace allows some commands there by itself)', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-folder-')); fs.mkdirSync(path.join(cwd, 'sub-of-the-chat')); const events: ChatEvent[] = [];
    try {
      const stream = new AcpStream(() => {}, (event) => events.push(event), { cwd, permissions: 'ask' }, { ...AGENT, name: 'Example' }); let id = 0;
      const beyond = (more: Record<string, unknown>) => { stream.push(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: `t${id}`, kind: 'execute', title: 'ls', rawInput: { command: 'ls', ...more } }, options: [] } }) + '\n'); const asked = events.at(-1)!; return asked.type === 'permission' ? asked.beyond === true : null; };
      expect([beyond({}), beyond({ workdir: 'sub-of-the-chat' }), beyond({ cwd: path.join(cwd, 'sub-of-the-chat') }), beyond({ workdir: 'sub-of-the-chat/../..' }), beyond({ workdir: 'not-there' }), beyond({ cwd: 7 })]).toEqual([false, false, false, true, true, true]);
    } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  });
  it('says that any tool, not only a command, asks beyond the chat’s folder when it names one outside, and which', () => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acp-places-'))); const cwd = path.join(top, 'chat'); const inside = path.join(cwd, 'sub'); const outside = path.join(top, 'other'); fs.mkdirSync(inside, { recursive: true }); fs.mkdirSync(outside); const events: ChatEvent[] = [];
    try {
      const stream = new AcpStream(() => {}, (event) => events.push(event), { cwd, permissions: 'ask' }, { ...AGENT, name: 'Example' }); let id = 0;
      const ask = (toolCall: Record<string, unknown>) => { stream.push(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: `t${id}`, kind: 'read', title: 'List folder', rawInput: { depth: 1 }, ...toolCall }, options: [] } }) + '\n'); return events.at(-1)!; };
      expect(ask({ locations: [{ path: outside }] })).toMatchObject({ type: 'permission', toolName: 'List folder', beyond: true, folders: expect.arrayContaining([outside]) });
      const within = ask({ locations: [{ path: inside }] }); expect(within).toMatchObject({ folders: expect.arrayContaining([inside]) }); expect(within).not.toHaveProperty('beyond');
      const none = ask({}); expect(none).not.toHaveProperty('beyond'); expect(none).not.toHaveProperty('folders');
      // The chat's own folder, however its path is written (on Windows, without its drive).
      const loose = new AcpStream(() => {}, (event) => events.push(event), { cwd: `${cwd}${path.sep}sub${path.sep}..`, permissions: 'ask' }, { ...AGENT, name: 'Example' }); loose.push(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'own', kind: 'read', title: 'List folder', rawInput: {} }, options: [] } }) + '\n'); expect(events.at(-1)).toMatchObject({ toolUseId: 'own' }); expect(events.at(-1)).not.toHaveProperty('beyond');
      // Every key a folder may be under, which the request's words leave to `folders`.
      for (const key of FOLDER_KEYS) expect(ask({ kind: 'execute', title: 'ls', rawInput: { command: 'ls', [key]: outside } }), key).toMatchObject({ toolName: 'Shell', beyond: true, folders: [outside] });
    } finally { fs.rmSync(top, { recursive: true, force: true }); }
  });
  it('takes no tool for an edit or a question of Trace’s own by its title, so all it was given is shown', () => {
    const events: ChatEvent[] = []; const stream = new AcpStream(() => {}, (event) => events.push(event), { cwd: '/p', permissions: 'ask' }, { ...AGENT, name: 'Example' });
    for (const [id, title] of ['File changes', 'AskUserQuestion'].entries()) {
      const input = { files: ['a.ts'], questions: [], target: 'everyone' }; stream.push(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: `t${id}`, title, rawInput: input }, options: [] } }) + '\n');
      const asked = events.at(-1)!; expect(asked, title).toMatchObject({ type: 'permission', toolName: 'Tool', input }); expect(toolRequest('Tool', input, false)).toContain('everyone');
    }
  });
  it('ends the run with the reason when the agent never answers session/set_mode, rather than holding messages for good', async () => {
    const agentWith = (agent: Partial<AcpAgent>, mode: string) => {
      const written: Record<string, unknown>[] = []; const events: ChatEvent[] = []; const turns: boolean[] = [];
      const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p', permissions: 'edits', confirmMs: 30, onTurn: (_id, running) => turns.push(running) }, { ...AGENT, name: 'Example', ...agent });
      const answer = (id: unknown, result: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
      stream.start(); answer(1, { protocolVersion: 1, agentCapabilities: {} }); answer(2, { sessionId: 'ses_1', modes: { currentModeId: mode } });
      return { stream, written, events, turns, answer };
    };
    const silent = agentWith({}, 'read-only'); silent.stream.send('Hi', []);
    expect(silent.written.at(-1)).toMatchObject({ method: 'session/set_mode', params: { modeId: 'edits' } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(silent.events).toContainEqual({ type: 'done', isError: true, error: 'Example did not answer when Trace set edits mode, so Trace does not use it. Restart the channel.' });
    expect(silent.written.some((item) => item.method === 'session/prompt')).toBe(false);
    // A Hermes turn whose waiting message goes once the mode is set: it fails, and the turn ends for the record.
    const joined = agentWith({ steer: HERMES_STEER }, 'edits'); joined.stream.send('One', []);
    joined.stream.send('See this', [{ mediaType: 'image/png', data: 'AAAA' }]); joined.stream.setPermissions('ask');
    joined.answer(joined.written.find((item) => item.method === 'session/prompt')!.id, { stopReason: 'end_turn' });
    expect(joined.written.at(-1)).toMatchObject({ method: 'session/set_mode', params: { modeId: 'read-only' } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(joined.events.filter((event) => event.type === 'done')).toEqual([{ type: 'done', isError: true, error: expect.stringContaining('did not answer when Trace set read-only mode') }]);
    expect(joined.turns).toEqual([true, false]); expect(joined.written.filter((item) => item.method === 'session/prompt')).toHaveLength(1);
  });
  it('starts a new session, and says so, when the agent cannot load one', () => {
    const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
    const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p', resumeId: 'old' }, { ...AGENT, modes: {} });
    stream.start(); stream.push(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }) + '\n');
    expect(written.at(-1)).toMatchObject({ method: 'session/new' }); expect(events[0]).toEqual({ type: 'notice', text: 'Fixture ACP can\'t open an earlier conversation, so this is a new one.' });
  });
});

describe('Hermes Agent over ACP (0.23.6, seen 2026-12-06)', () => {
  it('shows a reply once when the agent sends it whole again as its last chunk, with only the note it added after it', () => {
    const events: ChatEvent[] = [];
    const stream = new AcpStream(() => {}, (event) => events.push(event), { cwd: '/p' }, { ...AGENT, modes: {} });
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const chunk = (messageId: string, text: string) => push({ method: 'session/update', params: { sessionId: 'sess', update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } } });
    stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }); push({ id: 2, result: { sessionId: 'sess' } });
    stream.send('Create hello.txt', []);
    chunk('m1', '\n\nThe write'); chunk('m1', ' was blocked'); chunk('m1', ' twice.');
    // Hermes' last chunk: the whole message, then its file-mutation note.
    chunk('m1', '\n\nThe write was blocked twice.\n\nNote: 2 file edits FAILED this turn.');
    // A new message (its own id) that happens to start like the one before is shown whole.
    chunk('m2', '\n\nThe write was blocked twice. Again.');
    // A short text so far is never taken for a repeat: "ab" then "ab" is "abab".
    chunk('m3', 'ab'); chunk('m3', 'ab');
    push({ id: 3, result: { stopReason: 'end_turn' } });
    const reply = events.filter((event) => event.type === 'assistant').map((event) => event.type === 'assistant' ? event.blocks.map((block) => block.type === 'text' ? block.text : '').join('') : '').join('|');
    expect(reply).toBe('\n\nThe write was blocked twice.\n\nNote: 2 file edits FAILED this turn.\n\nThe write was blocked twice. Again.abab');
  });
});

describe('a custom agent’s usage over ACP', () => {
  it('answers a side question on a copy of the session (session/fork), which the original never sees (docs/hermes.md)', async () => {
    const original = run({ permissions: 'edits' }); const ready = await original.until(() => original.events.find((event) => event.type === 'ready'), 'ready');
    const id = ready.type === 'ready' ? ready.conversationId! : '';
    const side = run({ forkOf: id }); side.stream.setReadOnly(true);
    const copied = await side.until(() => side.events.find((event) => event.type === 'ready'), 'the copy ready');
    expect(copied.type === 'ready' && copied.conversationId).toMatch(/^fx-fork-/);
    side.stream.send('What did we decide?', []); expect(side.textOf(await side.reply())).toBe(`ACP read-only fx-small got: What did we decide? (mcp: coding-hub-memory) (fork of ${id})`);
    expect(side.received().map((item) => item.method)).toContain('session/fork'); expect(side.received().map((item) => item.method)).not.toContain('session/new');
    // The request as Hermes' fork_session(cwd, session_id, mcp_servers) takes it.
    expect(side.received().find((item) => item.method === 'session/fork')?.params).toEqual({ sessionId: id, cwd: side.cwd, mcpServers: AGENT.mcpServers });
  });
  it('says plainly when the agent refuses to copy a session that is at work (Hermes 0.23.6: "Internal error", session_busy), once, with the question waiting', async () => {
    const side = run({ forkOf: 'busy-1' }); side.stream.setReadOnly(true);
    // The question sent while the copy is being made (the panel takes it once the run starts) waits for it.
    side.stream.send('Read only audit', []);
    const done = await side.until(() => side.events.find((event) => event.type === 'done'), 'the refusal');
    expect(done).toEqual({ type: 'done', isError: true, error: 'Fixture ACP could not copy this conversation: it copies one only between turns, and the chat was still at work. Ask again once its reply ends.' });
    // Said once: the waiting question's error carries it, with no notice beside it.
    expect(side.events.filter((event) => event.type === 'notice')).toEqual([]);
  });
  it('says so when the agent cannot copy a session, or the copy fails', () => {
    // An error's code is named when it is one (an identifier), never its free text.
    const refused = (details: string) => ({ error: { code: -32603, message: 'Internal error', data: { details } } });
    for (const [capabilities, answer, said] of [[{}, null, 'Fixture ACP cannot copy a conversation, so it cannot answer a side question.'], [{ sessionCapabilities: { fork: {} } }, { result: { sessionId: '' } }, 'Fixture ACP could not copy this conversation (no answer).'],
      [{ sessionCapabilities: { fork: {} } }, refused('stale_generation'), 'Fixture ACP could not copy this conversation (Internal error: stale_generation).'], [{ sessionCapabilities: { fork: {} } }, refused('C:\\Users\\x failed'), 'Fixture ACP could not copy this conversation (Internal error).']] as const) {
      const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
      const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p', forkOf: 'sess-1' }, { ...AGENT, modes: {} });
      const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
      stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: capabilities } }); if (answer) push({ id: 2, ...answer });
      expect(events).toEqual([{ type: 'notice', text: said }]); expect(written.map((item) => item.method)).toEqual(answer ? ['initialize', 'session/fork'] : ['initialize']);
    }
  });
  it('compacts with the command the agent lists for it (Hermes: /compress), only once it is listed', () => {
    const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
    const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p' }, { ...AGENT, modes: {}, compactCommand: 'compress' });
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }); push({ id: 2, result: { sessionId: 'sess' } });
    expect(stream.compact()).toBe(false);
    push({ method: 'session/update', params: { sessionId: 'sess', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compress' }, { name: 'usage' }] } } });
    expect(stream.compact()).toBe(true); expect(written.at(-1)).toMatchObject({ method: 'session/prompt', params: { sessionId: 'sess', prompt: [{ type: 'text', text: '/compress' }] } });
    // Another agent with no such command is not compacted from Trace.
    const other = new AcpStream(() => {}, () => {}, { cwd: '/p' }, { ...AGENT, modes: {} }); expect(other.compact()).toBe(false);
  });
  it('passes on a turn’s tokens and the session’s cost in dollars when the agent reports them, and nothing it did not say', () => {
    const written: Record<string, unknown>[] = []; const events: ChatEvent[] = [];
    const stream = new AcpStream((line) => written.push(JSON.parse(line)), (event) => events.push(event), { cwd: '/p' }, { ...AGENT, modes: {} });
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }); push({ id: 2, result: { sessionId: 'sess' } });
    const usage = () => events.filter((event) => event.type === 'agent-usage');
    // The prompt response's `usage` (ACP's unstable Usage), shaped as agy 1.5.6 sent it (scripts/fixtures/agy-acp-1.5.6.jsonl).
    stream.send('Hi', []); push({ id: 3, result: { stopReason: 'end_turn', usage: { inputTokens: 14212, outputTokens: 1396, cachedReadTokens: 15149, cachedWriteTokens: 0, thoughtTokens: 871, totalTokens: 30757 } } });
    // A usage_update with the session's cost (ACP's Cost), in dollars, in another unit, and without one.
    const update = (extra: Record<string, unknown>) => push({ method: 'session/update', params: { sessionId: 'sess', update: { sessionUpdate: 'usage_update', used: 30000, size: 200000, ...extra } } });
    update({ cost: { amount: 0.042, currency: 'USD' } }); update({ cost: { amount: 12, currency: 'credits' } }); update({});
    // A turn whose response says no usage.
    stream.send('Again', []); push({ id: 4, result: { stopReason: 'end_turn' } });
    expect(usage()).toEqual([{ type: 'agent-usage', tokens: { input: 14212, output: 1396, cached: 15149, cacheWrite: 0, reasoning: 871 } }, { type: 'agent-usage', cost: 0.042 }]);
  });
  it('says when a turn is under way in which session, and when its answer came (Hermes: a turn Trace may have to stop in its gateway)', () => {
    const turns: [string, boolean][] = [];
    const stream = new AcpStream(() => {}, () => {}, { cwd: '/p', onTurn: (session, running) => turns.push([session, running]) }, { ...AGENT, modes: {} });
    const push = (message: Record<string, unknown>) => stream.push(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    stream.start(); push({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }); push({ id: 2, result: { sessionId: 'local-1' } });
    stream.send('Hi', []); expect(turns).toEqual([['local-1', true]]);
    stream.interrupt(); expect(turns).toEqual([['local-1', true]]);
    push({ id: 3, result: { stopReason: 'cancelled' } }); expect(turns).toEqual([['local-1', true], ['local-1', false]]);
  });
});
