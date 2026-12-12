import type { CLIEngine } from '../../../shared/types';
import type { ToolCheck, ToolHealth } from '../../../shared/hub';
import { findExecutable, hostEnvironment, PROBE_ENVIRONMENT, probeDirectory, withoutAgentSession } from '../cli/discovery';
import { execFileTree, type TreeError } from '../repository/process-tree';

/** The longest a check may take: Claude Code starts every server it checks, and a server's npx can download first. */
const CHECK_TIMEOUT = 90_000;
/** A status's reason, as a person reads it: one line, no markup, short (an HTTP error can carry a whole web page). */
const reason = (text: string) => text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

/**
 * `claude mcp list` (Claude Code 2.1.332, checked 2026-12-12): "Checking MCP server health…", then one line per server,
 * `<name>: <command or address> - <mark> <status>[ — <reason>]`, e.g. "good: node x.js - ✔ Connected" and "bad: false - ✘
 * Failed to connect — CONNECTION_CLOSED: Connection closed". Only the name, the state and the reason are kept: the command
 * can hold a token in its arguments.
 */
export function parseClaudeList(stdout: string): Record<string, ToolHealth> {
  const out: Record<string, ToolHealth> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const named = /^([^:\s][^:]*):\s/.exec(line); const status = / - ([^\p{L}\p{N}\s][️]?\s+.+)$/u.exec(line); if (!named || !status) continue;
    const [said, why = ''] = status[1].replace(/^[^\p{L}\p{N}\s][️]?\s+/u, '').split(/\s+—\s+/, 2);
    const state: ToolHealth['state'] = /failed/i.test(said) ? 'failed' : /auth|sign.?in|log.?in/i.test(said) ? 'signin' : /pending|approv/i.test(said) ? 'pending' : /disabled/i.test(said) ? 'off' : /connected/i.test(said) ? 'ok' : 'unknown';
    out[named[1].trim()] = { state, text: reason(why ? `${said}: ${why}` : said) };
  }
  return out;
}
/**
 * `codex mcp list --json` (codex-cli 0.172): the configured servers, with `auth_status`. Codex does not start a server to
 * list it, so a server is only "configured", or needs a sign-in when Codex says it is not logged in to it.
 */
export function parseCodexList(stdout: string): Record<string, ToolHealth> {
  const out: Record<string, ToolHealth> = {}; let list: unknown; try { list = JSON.parse(stdout); } catch { return out; }
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof (item as { name?: unknown }).name !== 'string') continue;
    const { name, auth_status: auth, enabled } = item as { name: string; auth_status?: unknown; enabled?: unknown };
    out[name] = enabled === false ? { state: 'off', text: 'Off' } : auth === 'not_logged_in' ? { state: 'signin', text: 'Codex is not signed in to this server. Run codex mcp login in a terminal.' } : { state: 'configured', text: 'Codex does not check servers before a channel starts it.' };
  }
  return out;
}

/**
 * Runs a CLI's list, ending its whole tree at the limit (execFileTree: on Windows taskkill /T), since Claude Code starts
 * every server it checks and an npx server can hang while it downloads. `timedOut` is the limit only, not too much output.
 */
async function run(file: string, args: string[], env: Record<string, string>, cwd: string): Promise<{ stdout: string; failed: boolean; timedOut: boolean }> {
  try { return { stdout: (await execFileTree(file, args, { cwd, env, timeout: CHECK_TIMEOUT, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.toString(), failed: false, timedOut: false }; }
  catch (error) { const failure = error as TreeError; return { stdout: failure.stdout?.toString() ?? '', failed: true, timedOut: failure.killed === true }; }
}
/** One agent's answer: its servers' states, or why it could not be asked. Never the CLI's own output. */
async function checkEngine(engine: CLIEngine, cwd: string): Promise<ToolCheck['engines'][CLIEngine]> {
  const env = withoutAgentSession(hostEnvironment()); let executable;
  try { executable = await findExecutable(engine, env); } catch { return { state: 'unavailable', message: 'Not installed on this computer.', servers: {} }; }
  const args = engine === 'claude' ? ['mcp', 'list'] : ['mcp', 'list', '--json'];
  const result = await run(executable.file, [...executable.prefixArgs, ...args], { ...env, ...executable.extraEnv, ...PROBE_ENVIRONMENT }, cwd);
  if (result.timedOut) return { state: 'unavailable', message: 'The check took longer than 90 seconds. Try again.', servers: {} };
  const servers = engine === 'claude' ? parseClaudeList(result.stdout) : parseCodexList(result.stdout);
  if (result.failed && !Object.keys(servers).length) return { state: 'unavailable', message: `${engine === 'claude' ? 'Claude Code' : 'Codex'} could not list its servers.`, servers: {} };
  return { state: 'checked', servers };
}
/**
 * Settings → Tools' Check: asks Claude Code (which starts each approved server to see that it connects) and Codex (which
 * says only whether it needs a sign-in) about their servers, in the project's folder so its servers are included. Gemini
 * CLI's `agy mcp list` says only enabled or disabled, which the grid already shows, so it is not asked.
 */
export async function checkTools(directory: string | null): Promise<ToolCheck> {
  const cwd = directory ?? probeDirectory();
  const [claude, codex] = await Promise.all([checkEngine('claude', cwd), checkEngine('codex', cwd)]);
  return { checkedAt: new Date().toISOString(), engines: { claude, codex } };
}
