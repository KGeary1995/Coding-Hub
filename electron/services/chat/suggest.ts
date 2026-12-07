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
import { HERMES_SUGGEST_MODEL } from '../../../shared/hermes';
import { offers, openGateway, type GatewayConnection, type HermesGatewayDependencies } from './hermes-gateway';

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
/** `hermes`: Hermes Agent's chat (docs/hermes.md), asked through its one-shot mode (`-z`). */
export type SuggestEngine = 'codex' | 'gemini' | 'hermes';
const [HERMES_PROVIDER, HERMES_MODEL] = [HERMES_SUGGEST_MODEL.slice(0, HERMES_SUGGEST_MODEL.indexOf(':')), HERMES_SUGGEST_MODEL.slice(HERMES_SUGGEST_MODEL.indexOf(':') + 1)];
/** The model each engine's suggestions use, and its name as usage prices it (agy's thinking level is not part of that). */
export const SUGGEST_MODEL = { codex: { run: 'gpt-6-luna', priced: 'gpt-6-luna' }, gemini: { run: 'gemini-4-hydrogen-low', priced: 'gemini-4-hydrogen' }, hermes: { run: HERMES_MODEL, priced: HERMES_SUGGEST_MODEL } } as const;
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
 * Hermes (docs/hermes.md): its one-shot mode (`-z`, the prompt an argument, the answer alone on stdout) on a model free
 * on Nous Portal, with only its `todo` toolset (an in-session list: no shell, files, web or MCP tools; `-z` passes no
 * approvals, so its tools are what keeps it from acting) and `--ignore-rules` (no AGENTS.md, memory or skills: its
 * memory once led it to the person's project). Its usage comes in `--usage-file`. Over ACP it could not be held so: its
 * toolsets come only from its config, and a suggestion run there listed the project's files (checked 2026-12-06).
 */
export function suggestArgs(engine: SuggestEngine, prompt: string, own?: unknown, usageFile = ''): { args: string[]; stdin: string | null } {
  if (engine === 'hermes') return { args: ['-z', prompt, '-m', HERMES_MODEL, '--provider', HERMES_PROVIDER, '-t', 'todo', '--ignore-rules', '--usage-file', usageFile], stdin: null };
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
export function readSuggestion(engine: SuggestEngine, output: string, usageFile = ''): Suggestion & { conversation: string | null } {
  // Hermes' `-z`: the answer alone on stdout; its `--usage-file` report (tokens, model, provider, its session).
  if (engine === 'hermes') {
    let report: Record<string, any> = {}; try { report = JSON.parse(usageFile) ?? {}; } catch { /* No report: unknown usage. */ }
    const used = typeof report.input_tokens === 'number' ? { model: typeof report.model === 'string' && typeof report.provider === 'string' ? `${report.provider}:${report.model}` : SUGGEST_MODEL.hermes.priced, input: count(report.input_tokens), output: count(report.output_tokens), cached: count(report.cache_read_tokens), reasoning: typeof report.reasoning_tokens === 'number' ? count(report.reasoning_tokens) : null } : null;
    return { text: report.failed === true ? null : cleanSuggestion(output), usage: used, conversation: null };
  }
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
/** `archive`: hides the session Hermes saved for a suggestion (archiveHermes). `gateway`: how Hermes' gateway is reached (tests replace it); false runs `-z` only. */
export interface SuggestDependencies { gateway?: HermesGatewayDependencies | false; archive?: (executable: Executable, env: Record<string, string>, folder: string) => void; spawn?: (file: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChatProcess; stop?: (child: ChatProcess, exit: Promise<void>) => Promise<unknown>; clean?: (executable: Executable, env: Record<string, string>, conversation: string) => void; timeoutMs?: number; permissions?: () => unknown; find?: (folder: string) => string[] }
/** Archives the session Hermes saved for a suggestion, by its folder, through Hermes itself (`sessions archive`: hidden from its lists, nothing deleted). */
function archiveHermes(executable: Executable, env: Record<string, string>, dir: string) {
  execFile(executable.file, [...executable.prefixArgs, 'sessions', 'archive', '--cwd', dir, '--yes', '--include-open'], { cwd: os.tmpdir(), env: suggestEnvironment(env), windowsHide: true, timeout: 30_000 }, () => {});
}
/** Deletes the conversation agy saved for a suggestion, through agy itself (`conversations clean`). */
function cleanGemini(executable: Executable, env: Record<string, string>, conversation: string) {
  execFile(executable.file, [...executable.prefixArgs, 'conversations', 'clean', '-y', conversation], { cwd: folder(), env, windowsHide: true, timeout: 20_000 }, () => {});
}

/**
 * A Hermes suggestion through its gateway (docs/hermes.md, Suggested replies), when one runs and offers what it needs
 * (runtime.describe: the `oneshot` source, `toolsets`, `max_turns`, `ignore_rules`): a session of its own, locked down when
 * it is made (gateway/session_policy.py): no toolsets (`toolsets: []`, so no shell, files, web or MCP tools, and nothing to
 * approve), one turn (`max_turns: 1`), no AGENTS.md, memory or skills (`ignore_rules`), the free model, `hidden` from its
 * lists, `finite` (a clarify gets no person). Its tokens and the model that answered come in its `session.usage` event,
 * and Stop interrupts its turn by id (`session.interrupt`), which `-z` cannot. `close_on_disconnect` is not sent: the
 * shared gateway's `session.create` takes no such field in 0.23.6 (it refuses unknown ones); the session is detached
 * and archived instead. Chosen over `llm.oneshot`, which takes no model (it borrows a session's, else the task backend)
 * and reports no usage. Checked live 2026-12-07: 2.6 s and 1,062 input tokens, against about 33 s and 2,000 for `-z`.
 * Resolves false when the gateway cannot be used, so the caller runs `-z` instead; never throws.
 */
export function suggestThroughGateway(executable: Executable, env: Record<string, string>, prompt: string, dir: string, done: (result: Suggestion | null) => void, cancelled: () => boolean, gateway: HermesGatewayDependencies = {}): { ready: Promise<boolean>; cancel(): void } {
  let session = ''; let subscription = ''; let finished = false; let used: SuggestionUsage | null = null; let connection: GatewayConnection | null = null;
  let settle!: (value: boolean) => void; const ready = new Promise<boolean>((resolve) => { settle = resolve; });
  const finish = (result: Suggestion | null) => { if (finished) return; finished = true; done(result); leave(); };
  const leave = () => { const open = connection; connection = null; if (!open) return; void (async () => { if (session && subscription) await open.rpc('session.detach', { session_id: session, subscription_id: subscription, end_reason: 'trace_suggestion' }).catch(() => {}); open.close(); })(); };
  const stop = () => { const open = connection; if (!open || !session) return; void (async () => { const snapshot = await open.rpc('session.resume', { session_id: session, omit_messages: true }).catch(() => ({} as Record<string, unknown>)); if (snapshot.running === true && typeof snapshot.execution_generation === 'number') await open.rpc('session.interrupt', { session_id: session, execution_generation: snapshot.execution_generation }).catch(() => {}); })().finally(leave); };
  void (async () => {
    const opened = await openGateway(executable, suggestEnvironment(env), gateway, (type, id, payload) => {
      if (!session || id !== session || finished) return;
      if (type === 'session.usage') { const name = typeof payload.model === 'string' && payload.model ? (typeof payload.provider === 'string' && payload.provider && !payload.model.startsWith(`${payload.provider}:`) ? `${payload.provider}:${payload.model}` : payload.model) : SUGGEST_MODEL.hermes.priced; used = { model: /^[\w.:/@+-]{1,200}$/.test(name) ? name : SUGGEST_MODEL.hermes.priced, input: count(payload.input_tokens), output: count(payload.output_tokens), cached: count(payload.cache_read_tokens), reasoning: typeof payload.reasoning_tokens === 'number' ? count(payload.reasoning_tokens) : null }; }
      if (type === 'message.complete') finish({ text: payload.status === 'complete' ? cleanSuggestion(typeof payload.text === 'string' ? payload.text : '') : null, usage: used });
    }).catch(() => null);
    if (!opened || opened === 'absent') return settle(false);
    const { offer } = opened; connection = opened.connection;
    if (!offer.sources.includes('oneshot') || !offers(offer, 'toolsets', 'max_turns', 'ignore_rules', 'model', 'provider')) { leave(); return settle(false); }
    const created = await opened.connection.rpc('session.create', { source: 'oneshot', cwd: dir, model: HERMES_MODEL, provider: HERMES_PROVIDER, toolsets: [], max_turns: 1, ignore_rules: true, hidden: true, ...(offers(offer, 'run_budget') ? { run_budget: SUGGEST_TIMEOUT_MS / 1000 } : {}) });
    session = typeof created.session_id === 'string' ? created.session_id : ''; subscription = typeof created.subscription_id === 'string' ? created.subscription_id : '';
    // Made with tools after all (an older gateway that ignored `toolsets`): not used.
    const tools = (created.info && typeof created.info === 'object' ? created.info as Record<string, unknown> : {}).tool_count;
    if (!session || (typeof tools === 'number' && tools > 0)) { leave(); return settle(false); }
    settle(true); if (cancelled()) return stop();
    await opened.connection.rpc('prompt.submit', { session_id: session, submission_id: `trace-suggest-${randomUUID()}`, text: prompt, finite: true });
  })().catch(() => { if (!session) { leave(); settle(false); } else { finish(null); } });
  return { ready, cancel() { if (finished) return; finished = true; stop(); } };
}

/**
 * Starts a suggestion run. `done` gets its result (null when it failed or was cancelled; usage is reported even when no
 * text came, as the tokens were used). `cancel` stops it, with its process tree (stopProcess). A run cancelled or timed
 * out has unknown tokens: only when what it printed before it ended holds its usage (Codex's `turn.completed`, agy's
 * answer) is `done` called once more, with that usage and no text.
 */
export function suggest(engine: SuggestEngine, executable: Executable, env: Record<string, string>, prompt: string, done: (result: Suggestion | null) => void, dependencies: SuggestDependencies = {}): { cancel(): void } {
  if (engine !== 'hermes' || dependencies.gateway === false) return suggestByProgram(engine, executable, env, prompt, done, dependencies);
  // Hermes: through its gateway in an empty folder of its own, else (no gateway, or an older one) its one-shot mode.
  let dir: string; try { dir = folder(randomUUID()); } catch { done(null); return { cancel() {} }; }
  let cancelled = false; let program: { cancel(): void } | null = null; let ended = false;
  const end = (result: Suggestion | null) => { if (ended) return; ended = true; clearTimeout(timer); (dependencies.archive ?? archiveHermes)(executable, env, dir); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Still in use. */ } done(result); };
  const gateway = suggestThroughGateway(executable, env, prompt, dir, end, () => cancelled, dependencies.gateway);
  const timer = setTimeout(() => { cancelled = true; gateway.cancel(); program?.cancel(); end(null); }, dependencies.timeoutMs ?? SUGGEST_TIMEOUT_MS); timer.unref?.();
  void gateway.ready.then((used) => { if (used || cancelled || ended) return; ended = true; clearTimeout(timer); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Still in use. */ } program = suggestByProgram(engine, executable, env, prompt, done, dependencies); });
  return { cancel() { if (cancelled) return; cancelled = true; gateway.cancel(); program?.cancel(); end(null); } };
}
/** A suggestion through the engine's one-shot program (`codex exec`, `agy -p`, `hermes -z`). */
function suggestByProgram(engine: SuggestEngine, executable: Executable, env: Record<string, string>, prompt: string, done: (result: Suggestion | null) => void, dependencies: SuggestDependencies = {}): { cancel(): void } {
  let finished = false; let dropped = false; let output = ''; let timer: ReturnType<typeof setTimeout> | undefined;
  const finish =(result: Suggestion | null) => { if (finished) return; finished = true; clearTimeout(timer); done(result); };
  let child: ChatProcess; let workspace: string | undefined; let args: string[] = []; let stdin: string | null = null;
  const leave = () => { if (workspace) try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* Still in use: left in the temporary folder. */ } };
  try { workspace = folder(randomUUID()); ({ args, stdin } = suggestArgs(engine, prompt, engine === 'gemini' ? (dependencies.permissions ?? geminiPermissions)() : undefined, path.join(workspace, 'usage.json'))); child = (dependencies.spawn ?? ((file, list, options) => spawnChatProcess(file, list, options)))(executable.file, [...executable.prefixArgs, ...args], { cwd: workspace, env: { ...suggestEnvironment(env), ...executable.extraEnv } }); }
  catch { leave(); finish(null); return { cancel() {} }; }
  let exited!: () => void; const exit = new Promise<void>((resolve) => { exited = resolve; });
  const stop = () => { void (dependencies.stop ?? ((process, ended) => stopProcess(process, ended)))(child, exit).catch(() => {}); };
  timer = setTimeout(() => { dropped = true; finish(null); stop(); }, dependencies.timeoutMs ?? SUGGEST_TIMEOUT_MS); timer.unref?.();
  child.onData((data) => { output = (output + data).slice(-200_000); });
  // A conversation agy reports is deleted even when the suggestion was no longer wanted. A run stopped before its answer
  // names none: those agy names with the run's own folder are its, and only those are deleted.
  child.onExit(() => {
    let report = ''; if (engine === 'hermes') try { report = fs.readFileSync(path.join(workspace!, 'usage.json'), 'utf8'); } catch { /* Not written. */ }
    exited(); const read = readSuggestion(engine, output, report);
    // Hermes saved the run as a session: archived (hidden from its lists, its usage kept for the day's totals).
    if (engine === 'hermes') (dependencies.archive ?? archiveHermes)(executable, env, workspace!);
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

