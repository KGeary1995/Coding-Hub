import type { BotLevel } from '../../../shared/bots';
import type { EngineInfo } from '../../../shared/ipc';
import { githubRepo } from '../../../shared/bots';
import { allowanceNote } from '../../../shared/bot-templates';
import { effortArgs, HubError } from '../cli/engine-adapter';
import { supportsSessionHook } from '../cli/attention';
import { rateLimited } from '../../../shared/routine-clock';
import { ghHooks, isGitHubRule, type RunGhCheck } from './gh-check';
import { withClaudeOwn, withCodexOwn } from './isolate';

/** Scheduled reviews run in an empty temporary folder. No chat, tools from the bot, or workspace permissions. */
export function dailyArgs(engine: 'claude' | 'codex', model: string, effort?: string, info?: EngineInfo) {
  const flags = effortArgs(engine, effort, info);
  if (engine === 'claude') return ['-p', '--output-format', 'json', '--no-session-persistence', '--permission-mode', 'dontAsk',
    '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--settings', JSON.stringify({ disableAllHooks: true }),
    ...(model ? ['--model', model] : []), ...flags];
  return ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only',
    ...['apps', 'plugins', 'hooks', 'shell_tool', 'unified_exec', 'multi_agent'].flatMap((feature) => ['--disable', feature]),
    '-c', 'web_search="disabled"', ...(model ? ['-m', model] : []), ...flags, '-'];
}

/**
 * A routine's fresh run (docs/bots.md, section 4.1): a one-shot run of the bot's CLI in its folder, at the routine level,
 * with the bot's system prompt and no conversation. The message goes on stdin, which is then closed (a pipe left open
 * would keep a CLI that reads stdin waiting). Claude Code and Codex only: custom agents have no one-shot mode Trace knows.
 */
export const MAX_PROMPT = 24_000;
/** Left free of lessons for `allowanceNote`, which takes its place from the prompt's end. */
export const ALLOWANCE_ROOM = 3_000;
/**
 * `allow`: Claude Code permission rules its run may use without asking (a template's read-only commands,
 * shared/bot-templates.ts `routineAllowance`), given in --settings as a chat's safe actions are; not at Full access, which
 * needs none, nor to a Claude Code that takes no --settings (as for a chat, main.ts). The run is told of it (`allowanceNote`), after its prompt is cut to length. Codex has no such list (its sandbox is the level).
 */
/** `own`: what keeps the run to the bot's own skills and apps (isolate.ts), unless its switch lets in the rest: Claude Code's settings or Codex's config values. */
export interface OwnOnly { settings?: Record<string, unknown>; config?: string[] }
/** `check`: what allows the `gh` ones of `allow`, for the project's own repository only and `watched`, those its routine watches (gh-check.ts); without it, or on a Claude Code that may start the check's program with no arguments (supportsSessionHook), they are left out, and so declined. */
/** `memory`: a Claude Code run's shared memory server file (AutoMemory.botServer), given as `--mcp-config`, which stays last. */
export function freshArgs(engine: 'claude' | 'codex', model: string, level: BotLevel, prompt: string, info: EngineInfo, allow: readonly string[] = [], own?: OwnOnly, memory?: string | null, effort?: string, check?: RunGhCheck | null, watched: readonly string[] = []): string[] {
  if (!info.available) throw new HubError('ENGINE_UNAVAILABLE', info.error ?? 'The bot’s CLI is unavailable.');
  const flags = effortArgs(engine, effort, info);
  if (!supportsSessionHook(info.version)) check = null;
  const gh = allow.filter(isGitHubRule); const repos = watched.filter(githubRepo); if (gh.length && !check) allow = allow.filter((rule) => !isGitHubRule(rule));
  const allowed = engine === 'claude' && allow.length > 0 && level !== 'full' && info.supportsSettings; const note = allowed ? `\n\n${allowanceNote(allow, repos)}` : '';
  const system = prompt.slice(0, MAX_PROMPT - note.length) + note;
  if (engine === 'claude') {
    // Ask is named too: with no mode, Claude starts in the person's own (`permissions.defaultMode`), and one set to auto made a file with no one asked (seen with 2.1.358). dontAsk declines whatever no rule allows.
    const levels = level === 'edits' ? ['--permission-mode', 'acceptEdits'] : level === 'full' ? ['--allow-dangerously-skip-permissions', '--permission-mode', 'bypassPermissions'] : info.supportsPermissions ? ['--permission-mode', 'dontAsk'] : [];
    const args = ['-p', '--output-format', 'json', ...(info.supportsAppendSystemPrompt ? ['--append-system-prompt', system] : []), ...(model && info.supportsModel ? ['--model', model] : []), ...flags, ...levels, ...(allowed ? ['--settings', JSON.stringify({ permissions: { allow: allow.filter((rule) => !isGitHubRule(rule)) }, ...(gh.length && check ? { hooks: ghHooks(check, gh, repos) } : {}) })] : []), ...(memory && info.supportsMcpConfig ? ['--mcp-config', memory] : [])];
    return own?.settings ? withClaudeOwn(args, own.settings, info, true) : args;
  }
  // codex exec never asks (it is not interactive): the sandbox is what holds it to the level.
  const sandbox = level === 'edits' ? 'workspace-write' : level === 'full' ? 'danger-full-access' : 'read-only';
  const args = ['exec', '--json', '--skip-git-repo-check', '-s', sandbox, ...flags, ...(model ? ['-m', model] : []), ...(info.supportsConfig ? ['--config', `developer_instructions=${JSON.stringify(system)}`] : []), '-'];
  return own?.config && info.supportsConfig ? withCodexOwn(args, own.config) : args;
}

/**
 * `ending`: the answer's last 4,000 characters when it is longer (its `Lesson:` lines are at its end: docs/bots.md,
 * section 12). `denied`: Claude Code's result listed `permission_denials` (Codex's exec never asks, so it has none).
 * `cached`: how much of a Codex run's input came from its cache, to price it (Claude Code says its cost itself).
 */
export interface FreshResult { text: string | null; error: string | null; limited: boolean; usage?: { input: number; output: number; costUsd?: number }; cached?: number; ending?: string; denied?: true }
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
/**
 * What a fresh run said. Claude Code's `--output-format json` prints one `result` object (`result`, `is_error`, `usage`,
 * `total_cost_usd`; the same shape as stream-json's `result`, claude-stream.ts). Codex's `exec --json` prints JSON lines:
 * the answer is the last `item.completed` whose item is an `agent_message`, its tokens in `turn.completed.usage` (as
 * chat/suggest.ts reads them), and `error` / `turn.failed` carry a failure.
 */
export function readFresh(engine: 'claude' | 'codex', output: string, stderr: string, exitCode: number, limit = 4000): FreshResult {
  let text: string | null = null; let error: string | null = null; let usage: FreshResult['usage']; let cached = 0; let denied = false;
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim(); if (!trimmed.startsWith('{')) continue;
    let event: Record<string, unknown>; try { event = JSON.parse(trimmed) as Record<string, unknown>; } catch { continue; }
    if (engine === 'claude' && event.type === 'result') {
      const result = typeof event.result === 'string' ? event.result : null;
      if (Array.isArray(event.permission_denials) && event.permission_denials.length) denied = true;
      if (event.is_error === true) error = result ?? (typeof event.subtype === 'string' ? event.subtype : 'The run ended with an error.'); else text = result;
      const u = event.usage as Record<string, unknown> | undefined;
      if (u) usage = { input: count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens), output: count(u.output_tokens), ...(typeof event.total_cost_usd === 'number' ? { costUsd: count(event.total_cost_usd) } : {}) };
    }
    if (engine === 'codex') {
      const item = event.item as Record<string, unknown> | undefined;
      if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') text = item.text;
      if (event.type === 'turn.completed' && event.usage) { const u = event.usage as Record<string, unknown>; usage = { input: count(u.input_tokens), output: count(u.output_tokens) }; cached = count(u.cached_input_tokens); }
      if (event.type === 'error' && typeof event.message === 'string') error = event.message;
      if (event.type === 'turn.failed') { const failed = event.error as Record<string, unknown> | undefined; error = typeof failed?.message === 'string' ? failed.message : 'The turn failed.'; }
    }
  }
  if (!text && !error && exitCode !== 0) error = stderr.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 500) || `The CLI exited with code ${exitCode}.`;
  if (error) error = error.slice(0, 1000);
  return { text: text?.slice(0, limit) ?? null, error, limited: Boolean(error) && rateLimited(error ?? ''), ...(usage ? { usage } : {}), ...(cached ? { cached } : {}), ...(text && text.length > limit ? { ending: text.slice(-4000) } : {}), ...(denied ? { denied: true as const } : {}) };
}
