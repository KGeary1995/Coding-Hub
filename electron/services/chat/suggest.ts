import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanSuggestion } from '../../../shared/chat';
import { geminiLockedSettings } from '../../../shared/safe-actions';
import type { Executable } from '../cli/discovery';
import { geminiConversationsIn, geminiPermissions } from '../cli/gemini-conversations';
import { stopProcess } from '../cli/stop-process';
import { spawnChatProcess, type ChatProcess } from './chat-process';
import { AcpStream } from './acp-stream';
import { HERMES_SUGGEST_MODEL } from '../../../shared/hermes';

/**
 * Suggested replies for chats whose agent makes none itself (from 1.60). Claude Code sends its own (`prompt_suggestion`,
 * claude-stream.ts). Codex's app server has `thread/prediction/request`, but codex-cli 0.171 answers it "not implemented
 * yet" (checked 2026-12-06), and agy's ACP server sends nothing of the kind (1.5.25). So once a Codex or Gemini chat's
 * reply ends, Trace asks a small model through the same CLI, in a one-shot run of its own: it is given only the person's
 * last message and the reply (shortened), never the conversation, so the chat's history and context are untouched. The
 * run is in an empty folder of its own (no project instructions to read, nothing to change, and Trace never takes it for
 * a Gemini terminal's conversation), removed once it ends, and leaves nothing saved: Codex runs it --ephemeral, and
 * Gemini's conversation is deleted through agy once read, or found by that folder when the run was stopped first. Its tokens are counted in the chat's usage (telemetry addSuggestion) and in the day's totals
 * (DayUsage.addSuggestion): Codex's run leaves no rollout, and agy's conversation is gone before the totals read it.
 *
 * Measured 2026-12-06: Codex with gpt-6-luna took 24,107 input tokens (about half cached; Codex's own instructions and
 * tools) and 12 output, about $0.0014 at API prices; Gemini with Gemini 4 Hydrogen (low) 16,478 input and 194 output
 * (186 thinking), about $0.026. Each about 4 to 5 seconds.
 */
/** `hermes`: Hermes Agent's chat (docs/hermes.md), asked over its own ACP server (suggestOverAcp). */
export type SuggestEngine = 'codex' | 'gemini' | 'hermes';
/** The model each engine's suggestions use, and its name as usage prices it (agy's thinking level is not part of that). */
export const SUGGEST_MODEL = { codex: { run: 'gpt-6-luna', priced: 'gpt-6-luna' }, gemini: { run: 'gemini-4-hydrogen-low', priced: 'gemini-4-hydrogen' } } as const;
/** How much of the person's message and of the reply the model is given (the reply's end, where its next step is). */
const ASK_PART = 2000; const REPLY_PART = 4000;
/** A suggestion that takes longer is not waited for. */
export const SUGGEST_TIMEOUT_MS = 60_000;
export interface SuggestionUsage { model: string; input: number; output: number; cached: number; reasoning: number | null }
/** `conversation`: the conversation agy saved for it (Gemini), so the day's totals do not count it from agy's file too. */
export interface Suggestion { text: string | null; usage: SuggestionUsage | null; conversation?: string | null }

/** What the model is asked: one short next message in the person's own words, from the last exchange alone. */
export function suggestionPrompt(ask: string, reply: string): string {
  const askPart = ask.trim().length > ASK_PART ? `${ask.trim().slice(0, ASK_PART)} …` : ask.trim();
  const replyPart = reply.trim().length > REPLY_PART ? `… ${reply.trim().slice(-REPLY_PART)}` : reply.trim();
  return 'Predict the next message the person will send to their coding agent. Reply with that message only: one short line in the person\'s voice, at most 12 words, no quotes, no preamble. Do not use any tools. If there is no clear next step, reply with nothing.\n\n'
    + `The person wrote:\n${askPart || '(an image)'}\n\nThe agent replied:\n${replyPart}\n`;
}

/**
 * The one-shot run's arguments, and what goes to its stdin. Codex reads the prompt from stdin (`-`). agy takes it as an
 * argument: it is started without a shell (Executable is a program or node and its script), so the text is not parsed
 * as a command; slash commands and skills are turned off so it is read as a message.
 * Codex runs with --ignore-user-config (sign-in still comes from CODEX_HOME), so the person's MCP servers in config.toml
 * are not started for every suggestion. `-c mcp_servers={}` does not do it: it merges into config.toml's servers
 * (codex-cli 0.171, checked 2026-12-06 with `codex mcp list` and the run's process tree, without a model request).
 * agy has no such switch (1.5.25: `--settings` refuses `mcpServers` and `plugins`, and no flag turns them off), so its
 * run is kept from acting instead: plan mode (a headless run otherwise starts in Auto mode, which edits and runs
 * commands), the terminal sandbox (agy turns it off and asks instead where Windows or Linux has none), and
 * geminiLockedSettings (`own`: the person's saved permissions), so every tool but a read asks, which print mode refuses.
 */
export function suggestArgs(engine: SuggestEngine, prompt: string, own?: unknown): { args: string[]; stdin: string | null } {
  if (engine === 'codex') return { args: ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '-s', 'read-only', '-m', SUGGEST_MODEL.codex.run, '--json', '-'], stdin: prompt };
  return { args: ['-p', prompt, '--output-format', 'json', '--model', SUGGEST_MODEL.gemini.run, '--disable-slash-commands', '--mode', 'plan', '--sandbox', '--settings', geminiLockedSettings(own)], stdin: null };
}
/**
 * The chat's environment without Trace's own variables (its memory key, its channel tools' address): Trace's agy plugin,
 * which agy starts in every session, then offers no tools, so a suggestion run cannot reach the channel or its notes.
 */
export function suggestEnvironment(env: Record<string, string>): Record<string, string> { return Object.fromEntries(Object.entries(env).filter(([key]) => !key.toUpperCase().startsWith('CODING_HUB_'))); }

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The suggestion and its usage from the run's output. Codex `exec --json` (0.171): JSON lines, the reply an
 * `item.completed` whose item is an `agent_message`, its tokens in `turn.completed.usage` (input includes cached, as in
 * its rollouts). agy `-p --output-format json` (1.5.25): one object with `response`, `usage` (input outside the cache,
 * output with thinking) and the `conversation_id` it saved.
 */
export function readSuggestion(engine: SuggestEngine, output: string): Suggestion & { conversation: string | null } {
  if (engine === 'codex') {
    let text: string | null = null; let usage: SuggestionUsage | null = null;
    for (const line of output.split('\n')) {
      let event: Record<string, any>; try { event = JSON.parse(line); } catch { continue; }
      if (event?.type === 'item.completed' && event.item?.type === 'agent_message') text = cleanSuggestion(event.item.text);
      if (event?.type === 'turn.completed' && event.usage) { const u = event.usage; usage = { model: SUGGEST_MODEL.codex.priced, input: count(u.input_tokens), output: count(u.output_tokens), cached: count(u.cached_input_tokens), reasoning: typeof u.reasoning_output_tokens === 'number' ? count(u.reasoning_output_tokens) : null }; }
    }
    return { text, usage, conversation: null };
  }
  let result: Record<string, any> = {}; try { result = JSON.parse(output.trim()) ?? {}; } catch { /* Not the answer: nothing to show. */ }
  const u = result.usage; const conversation = typeof result.conversation_id === 'string' && UUID.test(result.conversation_id) ? result.conversation_id : null;
  const usage = u && typeof u === 'object' ? { model: SUGGEST_MODEL.gemini.priced, input: count(u.input_tokens), output: count(u.output_tokens), cached: count(u.cache_read_tokens), reasoning: typeof u.thinking_tokens === 'number' ? count(u.thinking_tokens) : null } : null;
  return { text: result.status === 'SUCCESS' ? cleanSuggestion(result.response) : null, usage, conversation };
}

/**
 * The empty folder the runs work in, Trace's own `trace-suggest` in the system's temporary folder; with `run`, a folder of
 * that run's own inside it, so the conversations agy names with it are that run's alone. Its real path (no short names),
 * as agy records it.
 */
function folder(run?: string) { const dir = path.join(os.tmpdir(), 'trace-suggest', ...(run ? [run] : [])); fs.mkdirSync(dir, { recursive: true }); try { return fs.realpathSync.native(dir); } catch { return dir; } }
/**
 * `permissions`: the person's saved agy permissions (geminiPermissions), for a Gemini run's locked settings. `find`: the
 * conversations agy names with a folder (geminiConversationsIn).
 */
export interface SuggestDependencies { spawn?: (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChatProcess; stop?: (child: ChatProcess, exit: Promise<void>) => Promise<unknown>; clean?: (executable: Executable, env: Record<string, string>, conversation: string) => void; timeoutMs?: number; permissions?: () => unknown; find?: (folder: string) => string[] }
/** Deletes the conversation agy saved for a suggestion, through agy itself (`conversations clean`). */
function cleanGemini(executable: Executable, env: Record<string, string>, conversation: string) {
  execFile(executable.file, [...executable.prefixArgs, 'conversations', 'clean', '-y', conversation], { cwd: folder(), env, windowsHide: true, timeout: 20_000 }, () => {});
}

/**
 * Starts a suggestion run. `done` gets its result (null when it failed or was cancelled; usage is reported even when no
 * text came, as the tokens were used). `cancel` stops it, with its process tree (stopProcess). A run cancelled or timed
 * out has unknown tokens: only when what it printed before it ended holds its usage (Codex's `turn.completed`, agy's
 * answer) is `done` called once more, with that usage and no text.
 */
export function suggest(engine: SuggestEngine, executable: Executable, env: Record<string, string>, prompt: string, done: (result: Suggestion | null) => void, dependencies: SuggestDependencies = {}): { cancel(): void } {
  if (engine === 'hermes') return suggestOverAcp(executable, env, prompt, done, dependencies);
  let finished = false; let dropped = false; let output = ''; let timer: ReturnType<typeof setTimeout> | undefined;
  const finish =(result: Suggestion | null) => { if (finished) return; finished = true; clearTimeout(timer); done(result); };
  const { args, stdin } = suggestArgs(engine as 'codex' | 'gemini', prompt, engine === 'gemini' ? (dependencies.permissions ?? geminiPermissions)() : undefined);
  let child: ChatProcess; let workspace: string | undefined;
  const leave = () => { if (workspace) try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* Still in use: left in the temporary folder. */ } };
  try { workspace = folder(randomUUID()); child = (dependencies.spawn ?? ((file, list, options) => spawnChatProcess(file, list, options)))(executable.file, [...executable.prefixArgs, ...args], { cwd: workspace, env: { ...suggestEnvironment(env), ...executable.extraEnv } }); }
  catch { leave(); finish(null); return { cancel() {} }; }
  let exited!: () => void; const exit = new Promise<void>((resolve) => { exited = resolve; });
  const stop = () => { void (dependencies.stop ?? ((process, ended) => stopProcess(process, ended)))(child, exit).catch(() => {}); };
  timer = setTimeout(() => { dropped = true; finish(null); stop(); }, dependencies.timeoutMs ?? SUGGEST_TIMEOUT_MS); timer.unref?.();
  child.onData((data) => { output = (output + data).slice(-200_000); });
  // A conversation agy reports is deleted even when the suggestion was no longer wanted. A run stopped before its answer
  // names none: those agy names with the run's own folder are its, and only those are deleted.
  child.onExit(() => {
    exited(); const read = readSuggestion(engine as 'codex' | 'gemini', output);
    const saved = read.conversation ? [read.conversation] : engine === 'gemini' ? (dependencies.find ?? geminiConversationsIn)(workspace!) : [];
    for (const conversation of saved) (dependencies.clean ?? cleanGemini)(executable, env, conversation);
    leave();
    // Stopped before it answered: its tokens count when its output already says them.
    if (dropped) { if (read.usage) done({ text: null, usage: read.usage, conversation: read.conversation }); return; }
    finish({ text: read.text, usage: read.usage, conversation: read.conversation });
  });
  if (stdin !== null) { child.write(stdin); child.end?.(); }
  return { cancel() { if (finished) return; dropped = true; finish(null); stop(); } };
}

/**
 * A Hermes chat's suggestion (docs/hermes.md): Hermes' own ACP server (`executable` is its chat's program with its `acp`
 * arguments), in an empty folder of the run's own, on a model free on Nous Portal (HERMES_SUGGEST_MODEL; a sign-in that
 * does not offer it gets none, and Trace never picks a paid one), in its `default` mode, read-only (setReadOnly), with no
 * MCP servers of Trace's, and every request it makes declined. Only the prompt goes in. Its tokens are the prompt
 * response's `usage`; Hermes also writes them to its state.db, which the day's totals read, so DayUsage is not told
 * again. The session Hermes saved is then archived (`hermes sessions archive --cwd <folder> --yes`: hidden from its
 * lists, its usage kept), so suggestions do not fill the person's Hermes history.
 */
export function suggestOverAcp(executable: Executable, env: Record<string, string>, prompt: string, done: (result: Suggestion | null) => void, dependencies: SuggestDependencies & { archive?: (folder: string) => void; model?: string } = {}): { cancel(): void } {
  let finished = false; let timer: ReturnType<typeof setTimeout> | undefined; let text = ''; let usage: SuggestionUsage | null = null; let model = dependencies.model ?? HERMES_SUGGEST_MODEL;
  const finish = (result: Suggestion | null) => { if (finished) return; finished = true; clearTimeout(timer); done(result); stop(); };
  let child: ChatProcess; let workspace: string;
  try { workspace = folder(randomUUID()); child = (dependencies.spawn ?? ((file, list, options) => spawnChatProcess(file, list, options)))(executable.file, executable.prefixArgs, { cwd: workspace, env: { ...suggestEnvironment(env), ...executable.extraEnv } }); }
  catch { finish(null); return { cancel() {} }; }
  let exited!: () => void; const exit = new Promise<void>((resolve) => { exited = resolve; }); let stopped = false;
  function stop() { if (stopped) return; stopped = true; void (dependencies.stop ?? ((process, ended) => stopProcess(process, ended)))(child, exit).catch(() => {}); }
  const stream = new AcpStream((line) => child.write(line), (event) => {
    if (event.type === 'permission') { stream.answer(event.requestId, false); return; }
    if (event.type === 'ready' && event.model) model = event.model;
    if (event.type === 'assistant') text += event.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('');
    if (event.type === 'agent-usage' && event.tokens) usage = { model: event.model ?? model, input: event.tokens.input, output: event.tokens.output, cached: event.tokens.cached, reasoning: event.tokens.reasoning };
    if (event.type === 'done') finish(event.isError ? (usage ? { text: null, usage } : null) : { text: cleanSuggestion(text), usage });
  }, { cwd: workspace, model, permissions: 'ask' }, { name: 'Hermes', prefix: 'suggest', modes: { ask: 'default' }, mcpServers: [] });
  stream.setReadOnly(true);
  child.onData((data) => stream.push(data));
  child.onExit(() => {
    exited(); stream.close(); finish(usage ? { text: null, usage } : null);
    // Its program without its ACP argument (Hermes' is `acp`, last): any other shape is not Hermes', and nothing is archived.
    const program = executable.prefixArgs.at(-1) === 'acp' ? executable.prefixArgs.slice(0, -1) : null;
    const leave = () => { try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* Left in the temporary folder. */ } };
    if (!program) { leave(); return; }
    (dependencies.archive ?? ((dir) => execFile(executable.file, [...program, 'sessions', 'archive', '--cwd', dir, '--yes', '--include-open'], { cwd: os.tmpdir(), env: suggestEnvironment(env), windowsHide: true, timeout: 30_000 }, leave)))(workspace);
  });
  timer = setTimeout(() => finish(usage ? { text: null, usage } : null), dependencies.timeoutMs ?? SUGGEST_TIMEOUT_MS); timer.unref?.();
  stream.start(); stream.send(prompt, []);
  return { cancel() { finish(null); } };
}
