import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatProcess } from './chat-process';
import { readSuggestion, suggest, suggestArgs, suggestionPrompt, SUGGEST_MODEL } from './suggest';
import type { Suggestion } from './suggest';
import type { GatewayEventListener } from './hermes-gateway';
import { ATTACH, CREATED, DESCRIBE, SUBMITTED, SUGGESTION_COMPLETE, SUGGESTION_USAGE } from './fixtures/hermes-gateway-0.23.6';

/** What the one-shot runs printed, recorded 2026-12-06 (codex-cli 0.171.0 `exec --json`, agy 1.5.25 `-p --output-format json`). */
const CODEX_OUTPUT = [
  '{"type":"thread.started","thread_id":"01a24ce7-ea9b-75b3-b955-af3f6a809217"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"Now commit it and push the branch."}}',
  '{"type":"turn.completed","usage":{"input_tokens":24107,"cached_input_tokens":11776,"cache_write_input_tokens":0,"output_tokens":12,"reasoning_output_tokens":0}}',
].join('\n');
const AGY_OUTPUT = '{"conversation_id":"7d32e1f9-5d1f-49ca-93b8-90d9201f695c","status":"SUCCESS","response":"Add a test for --verbose.\\n","duration_seconds":2.1517026,"num_turns":1,"usage":{"input_tokens":16478,"output_tokens":194,"thinking_tokens":186,"cache_read_tokens":0,"total_tokens":16672}}';

describe('suggested replies Trace asks for (Codex, Gemini)', () => {
  it('gives the model the last message and the end of a long reply, never the conversation', () => {
    const prompt = suggestionPrompt('Add a --verbose flag.', `${'x'.repeat(5000)}THE END`);
    expect(prompt).toContain('The person wrote:\nAdd a --verbose flag.'); expect(prompt).toContain('THE END');
    expect(prompt.length).toBeLessThan(5000); expect(suggestionPrompt('', 'Done.')).toContain('(an image)');
  });
  it('runs Codex ephemeral, read-only and without the person\'s config (so none of their MCP servers start) on the small model, with the prompt on stdin; agy with slash commands off', () => {
    expect(suggestArgs('codex', 'P')).toEqual({ args: ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '-s', 'read-only', '-m', 'gpt-6-luna', '--json', '-'], stdin: 'P' });
    expect(suggestArgs('gemini', 'P').args.slice(0, 7)).toEqual(['-p', 'P', '--output-format', 'json', '--model', 'gemini-4-hydrogen-low', '--disable-slash-commands']);
  });
  it('keeps agy\'s run from acting: plan mode, the terminal sandbox, every tool but a read asking, and none of the person\'s allow rules', () => {
    const { args } = suggestArgs('gemini', 'P', { allow: ['command(npm test)', 'mcp(github/create_issue)'], deny: ['read_file(.env)'], ask: [7] });
    expect(args.slice(7, 11)).toEqual(['--mode', 'plan', '--sandbox', '--settings']);
    expect(JSON.parse(args[11])).toEqual({ toolPermission: 'strict', permissions: { allow: [], deny: ['read_file(.env)'] } });
    expect(JSON.parse(suggestArgs('gemini', 'P').args[11])).toEqual({ toolPermission: 'strict', permissions: { allow: [] } });
  });
  it('gives the run the chat\'s environment without Trace\'s own variables, so Trace\'s agy plugin offers it no channel or memory tools', () => {
    const run = fakeRun(); const spawn = vi.fn(() => run.child); const permissions = vi.fn(() => ({ deny: ['read_file(.env)'] }));
    suggest('gemini', executable, { PATH: '/bin', CODING_HUB_CHANNEL_TOOLS_URL: 'http://127.0.0.1:1/t', CODING_HUB_MEMORY_KEY: 'k', coding_hub_memory_root: '/m' }, 'p', vi.fn(), { spawn, permissions });
    expect(spawn).toHaveBeenCalledWith('/bin/cli', ['entry.js', ...suggestArgs('gemini', 'p', { deny: ['read_file(.env)'] }).args], expect.objectContaining({ env: { PATH: '/bin', EXTRA: '1' } }));
  });
  it('reads the suggestion and its tokens from what each CLI printed', () => {
    expect(readSuggestion('codex', CODEX_OUTPUT)).toEqual({ text: 'Now commit it and push the branch.', usage: { model: 'gpt-6-luna', input: 24107, output: 12, cached: 11776, reasoning: 0 }, conversation: null });
    expect(readSuggestion('gemini', AGY_OUTPUT)).toEqual({ text: 'Add a test for --verbose.', usage: { model: SUGGEST_MODEL.gemini.priced, input: 16478, output: 194, cached: 0, reasoning: 186 }, conversation: '7d32e1f9-5d1f-49ca-93b8-90d9201f695c' });
    expect(readSuggestion('gemini', '{"status":"ERROR","usage":{"input_tokens":5,"output_tokens":0}}')).toMatchObject({ text: null, usage: { input: 5 } });
    expect(readSuggestion('codex', 'not json')).toEqual({ text: null, usage: null, conversation: null });
  });

  /** A one-shot process: what it was given, and a way to end it with output. */
  function fakeRun() {
    let data: (text: string) => void = () => {}; let exit: (event: { exitCode: number }) => void = () => {};
    const child = { pid: 4242, write: vi.fn(), end: vi.fn(), onData: (listener: typeof data) => { data = listener; return { dispose() {} }; }, onExit: (listener: typeof exit) => { exit = listener; return { dispose() {} }; } } as unknown as ChatProcess & { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
    return { child, print: (text: string) => data(text), exit: () => exit({ exitCode: 0 }) };
  }
  const executable = { file: '/bin/cli', prefixArgs: ['entry.js'], extraEnv: { EXTRA: '1' }, displayPath: '/bin/cli' };

  it('writes Codex its prompt and closes stdin, then reports the suggestion with its usage', () => {
    const run = fakeRun(); const spawn = vi.fn(() => run.child); const done = vi.fn();
    suggest('codex', executable, { PATH: '/bin' }, 'the prompt', done, { spawn });
    expect(spawn).toHaveBeenCalledWith('/bin/cli', ['entry.js', ...suggestArgs('codex', 'x').args], expect.objectContaining({ env: { PATH: '/bin', EXTRA: '1' } }));
    expect(run.child.write).toHaveBeenCalledWith('the prompt'); expect(run.child.end).toHaveBeenCalled();
    run.print(CODEX_OUTPUT.slice(0, 100)); run.print(CODEX_OUTPUT.slice(100)); run.exit();
    expect(done).toHaveBeenCalledWith({ text: 'Now commit it and push the branch.', usage: expect.objectContaining({ input: 24107 }), conversation: null });
  });
  it('deletes the conversation agy saved for a suggestion, also one no longer wanted', () => {
    const run = fakeRun(); const clean = vi.fn(); const done = vi.fn();
    suggest('gemini', executable, {}, 'p', done, { spawn: () => run.child, clean }); run.print(AGY_OUTPUT); run.exit();
    expect(clean).toHaveBeenCalledWith(executable, {}, '7d32e1f9-5d1f-49ca-93b8-90d9201f695c'); expect(done.mock.calls[0][0]).toMatchObject({ text: 'Add a test for --verbose.' });
    const late = fakeRun(); const cleanLate = vi.fn(); const stop = vi.fn(async () => {}); const doneLate = vi.fn();
    const handle = suggest('gemini', executable, {}, 'p', doneLate, { spawn: () => late.child, clean: cleanLate, stop });
    handle.cancel(); expect(stop).toHaveBeenCalled(); expect(doneLate).toHaveBeenCalledWith(null);
    // Its answer came before it was stopped: the tokens it used are reported, the suggestion is not.
    late.print(AGY_OUTPUT); late.exit(); expect(cleanLate).toHaveBeenCalled(); expect(doneLate).toHaveBeenCalledTimes(2);
    expect(doneLate.mock.calls[1][0]).toEqual({ text: null, usage: expect.objectContaining({ input: 16478 }), conversation: '7d32e1f9-5d1f-49ca-93b8-90d9201f695c' });
  });
  it('deletes the conversation of a Gemini run stopped before its answer, found by the run\'s own folder, and only that folder\'s', () => {
    const folders: string[] = []; const spawn = vi.fn((_file: string, _args: string[], options: { cwd: string }) => { folders.push(options.cwd); return runs[folders.length - 1].child; });
    const runs = [fakeRun(), fakeRun()]; const clean = vi.fn(); const find = vi.fn((folder: string) => folder === folders[0] ? ['0b9f5a52-2c4e-4d7e-9b0a-3f1e2d4c5b6a'] : []);
    const first = suggest('gemini', executable, {}, 'p', vi.fn(), { spawn, clean, find, stop: vi.fn(async () => {}), permissions: () => undefined });
    suggest('gemini', executable, {}, 'p', vi.fn(), { spawn, clean, find, stop: vi.fn(async () => {}), permissions: () => undefined });
    // Each run works in a folder of its own inside Trace's, made for it and removed once it ends.
    expect(folders[0]).not.toBe(folders[1]); for (const folder of folders) { expect(path.basename(path.dirname(folder))).toBe('trace-suggest'); expect(fs.existsSync(folder)).toBe(true); }
    first.cancel(); runs[0].exit();
    expect(find).toHaveBeenCalledWith(folders[0]); expect(clean.mock.calls).toEqual([[executable, {}, '0b9f5a52-2c4e-4d7e-9b0a-3f1e2d4c5b6a']]); expect(fs.existsSync(folders[0])).toBe(false);
    // One that printed its answer names its conversation: the folder is not searched.
    runs[1].print(AGY_OUTPUT); runs[1].exit(); expect(find).toHaveBeenCalledTimes(1); expect(clean).toHaveBeenLastCalledWith(executable, {}, '7d32e1f9-5d1f-49ca-93b8-90d9201f695c');
  });
  it('leaves a run stopped before it reported its usage uncounted: its tokens are not known', () => {
    const run = fakeRun(); const done = vi.fn(); const handle = suggest('codex', executable, {}, 'p', done, { spawn: () => run.child, stop: vi.fn(async () => {}) });
    // Stopped mid-turn: no `turn.completed`, so no usage line.
    run.print(CODEX_OUTPUT.split('\n').slice(0, 2).join('\n')); handle.cancel(); run.exit();
    expect(done.mock.calls).toEqual([[null]]);
  });
  it('gives up after its time limit, stopping the run', () => {
    vi.useFakeTimers();
    try {
      const run = fakeRun(); const stop = vi.fn(async () => {}); const done = vi.fn();
      suggest('codex', executable, {}, 'p', done, { spawn: () => run.child, stop, timeoutMs: 1000 });
      vi.advanceTimersByTime(1001); expect(done).toHaveBeenCalledWith(null); expect(stop).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('reports nothing when the CLI cannot be started', () => {
    const done = vi.fn(); suggest('codex', executable, {}, 'p', done, { spawn: () => { throw new Error('gone'); } }); expect(done).toHaveBeenCalledWith(null);
  });
});

/** The usage report `hermes -z … --usage-file` wrote (Hermes Agent 0.23.6, 2026-12-06), shortened. */
const HERMES_REPORT = JSON.stringify({ estimated_cost_usd: 0, input_tokens: 9202, output_tokens: 374, cache_read_tokens: 3328, cache_write_tokens: 0, reasoning_tokens: 165, total_tokens: 9576, api_calls: 4, model: 'upstage/solar-mini-4-5:free', provider: 'nous', session_id: 'local-da874aef', completed: true, failed: false });
describe('a Hermes chat’s suggested reply, from its one-shot mode (docs/hermes.md)', () => {
  it('runs -z on the free model with only its todo toolset and no rules or memory, and reads its usage report', () => {
    expect(suggestArgs('hermes', 'PROMPT', undefined, '/tmp/run/usage.json')).toEqual({ args: ['-z', 'PROMPT', '-m', 'upstage/solar-mini-4-5:free', '--provider', 'nous', '-t', 'todo', '--ignore-rules', '--usage-file', '/tmp/run/usage.json'], stdin: null });
    expect(SUGGEST_MODEL.hermes).toEqual({ run: 'upstage/solar-mini-4-5:free', priced: 'nous:upstage/solar-mini-4-5:free' });
    expect(readSuggestion('hermes', 'Run the parser tests next.\n', HERMES_REPORT)).toEqual({ text: 'Run the parser tests next.', usage: { model: 'nous:upstage/solar-mini-4-5:free', input: 9202, output: 374, cached: 3328, reasoning: 165 }, conversation: null });
    expect(readSuggestion('hermes', 'Partial', JSON.stringify({ input_tokens: 5, output_tokens: 0, failed: true }))).toMatchObject({ text: null, usage: { input: 5 } }); expect(readSuggestion('hermes', 'x', '')).toMatchObject({ usage: null });
  });
  it('runs in an empty folder of its own, and archives the session Hermes saved for it', async () => {
    const script = "const a = process.argv; const f = a[a.indexOf('--usage-file') + 1]; require('fs').writeFileSync(f, " + JSON.stringify(HERMES_REPORT) + "); console.log('Commit it next.')";
    const archived: string[] = [];
    const result = await new Promise<Suggestion | null>((resolve) => { suggest('hermes', { file: process.execPath, prefixArgs: ['-e', script, '--'], extraEnv: {}, displayPath: 'node' }, process.env as Record<string, string>, 'PROMPT', resolve, { gateway: false, archive: (_executable, _env, folder) => archived.push(folder) }); });
    expect(result).toEqual({ text: 'Commit it next.', usage: expect.objectContaining({ input: 9202, model: 'nous:upstage/solar-mini-4-5:free' }), conversation: null });
    expect(archived).toHaveLength(1); expect(archived[0]).toMatch(/trace-suggest/); expect(fs.existsSync(archived[0])).toBe(false);
  });
});

/** A gateway that answers as Hermes 0.23.6's did for a suggestion (checked live 2026-12-07), and records the calls. */
function suggestionGateway(describe: Record<string, unknown> = DESCRIBE, answer = true) {
  const calls: [string, Record<string, unknown>][] = []; let listener: GatewayEventListener | undefined; let closed = false;
  const open = async (_url: string, _protocols: string[], onEvent?: GatewayEventListener) => { listener = onEvent; return { close: () => { closed = true; }, rpc: async (method: string, params: Record<string, unknown>) => {
    calls.push([method, params]);
    if (method === 'runtime.describe') return describe;
    if (method === 'session.create') return CREATED;
    if (method === 'prompt.submit') { if (answer) queueMicrotask(() => { listener!('session.usage', CREATED.session_id, SUGGESTION_USAGE); listener!('message.complete', CREATED.session_id, SUGGESTION_COMPLETE); }); return SUBMITTED; }
    if (method === 'session.resume') return { running: true, execution_generation: 3 };
    return {};
  } }; };
  return { calls, closed: () => closed, gateway: { attach: async () => JSON.stringify(ATTACH), open } };
}
const program = { file: 'hermes', prefixArgs: [], extraEnv: {}, displayPath: 'hermes' };
describe('a Hermes chat’s suggested reply through its gateway (docs/hermes.md)', () => {
  it('asks in a session made with no tools, one turn, no rules, hidden and on the free model, and counts its usage', async () => {
    const fake = suggestionGateway(); const archived: string[] = [];
    const result = await new Promise<Suggestion | null>((resolve) => { suggest('hermes', program, { CODING_HUB_MEMORY_KEY: 'k', PATH: 'p' }, 'PROMPT', resolve, { gateway: fake.gateway, archive: (_executable, _env, folder) => archived.push(folder) }); });
    expect(result).toEqual({ text: 'Did you update all the callers?', usage: { model: 'nous:upstage/solar-mini-4-5:free', input: 1062, output: 153, cached: 0, reasoning: 144 } });
    const create = fake.calls.find(([method]) => method === 'session.create')![1];
    expect(create).toEqual({ source: 'oneshot', cwd: expect.stringContaining('trace-suggest'), model: 'upstage/solar-mini-4-5:free', provider: 'nous', toolsets: [], max_turns: 1, ignore_rules: true, hidden: true, run_budget: 60 });
    expect(fake.calls.find(([method]) => method === 'prompt.submit')![1]).toMatchObject({ session_id: CREATED.session_id, text: 'PROMPT', finite: true, submission_id: expect.stringMatching(/^trace-suggest-/) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fake.calls.at(-1)).toEqual(['session.detach', { session_id: CREATED.session_id, subscription_id: CREATED.subscription_id, end_reason: 'trace_suggestion' }]); expect(fake.closed()).toBe(true);
    expect(archived).toEqual([create.cwd]); expect(fs.existsSync(String(create.cwd))).toBe(false);
  });
  it('runs -z instead when the gateway does not offer a locked-down session, or none runs', async () => {
    const older = suggestionGateway({ ...DESCRIBE, session_create: { sources: ['cli', 'tui'], parameters: ['model', 'provider'] } }); const spawned: string[][] = [];
    const spawn = (_file: string, args: string[]) => { spawned.push(args); return { onData: () => {}, onExit: (listener: () => void) => queueMicrotask(listener), write: () => {}, kill: () => {} } as unknown as ChatProcess; };
    await new Promise<Suggestion | null>((resolve) => { suggest('hermes', program, {}, 'PROMPT', resolve, { gateway: older.gateway, spawn, archive: () => {} }); });
    expect(spawned[0][0]).toBe('-z'); expect(older.calls.map(([method]) => method)).toEqual(['runtime.describe']);
    await new Promise<Suggestion | null>((resolve) => { suggest('hermes', program, {}, 'PROMPT', resolve, { gateway: { attach: async () => JSON.stringify({ state: 'absent' }) }, spawn, archive: () => {} }); });
    expect(spawned).toHaveLength(2);
  });
  it('stops its turn by id when cancelled', async () => {
    const fake = suggestionGateway(DESCRIBE, false); let result: Suggestion | null | undefined;
    const handle = suggest('hermes', program, {}, 'PROMPT', (value) => { result = value; }, { gateway: fake.gateway, archive: () => {} });
    await new Promise((resolve) => setTimeout(resolve, 10)); handle.cancel(); await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result).toBeNull();
    expect(fake.calls.map(([method]) => method)).toEqual(['runtime.describe', 'session.create', 'prompt.submit', 'session.resume', 'session.interrupt', 'session.detach']);
    expect(fake.calls[4][1]).toEqual({ session_id: CREATED.session_id, execution_generation: 3 });
  });
});
