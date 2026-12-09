import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineInfo } from '../../../shared/ipc';
import TOML from '@iarna/toml';
import { HubError } from '../cli/engine-adapter';
import { written } from '../hub/auto-memory';

/**
 * A bot uses only its own skills and apps (docs/bots.md, section 15): what Claude Code and Codex would otherwise load
 * from this computer, the project and the person's Claude.ai or ChatGPT account is turned off for its runs, unless its
 * "Use my Claude.ai connectors and plugins too" switch is on. Each choice below was checked against the CLI (Claude Code
 * 2.1.339, codex-cli 0.174.0): its help, its documentation and one live run each (section 15.3).
 */
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
const codexHome = () => process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
/**
 * How many skills a bot's run turns off, at most, and the largest settings file read. Past either, the run is refused
 * with why rather than started half kept to its own (a skill or plugin not turned off would still load).
 */
export const MAX_SKILLS = 2000; const MAX_SETTINGS_BYTES = 16 * 1024 * 1024;
/**
 * Windows' command line holds 32,767 characters with the program's path: a bot's run whose arguments would pass this many
 * is refused (the margin is for the program, which can be a long path, and the spaces between arguments).
 */
export const MAX_COMMAND_LINE = 32_000;
/**
 * How long arguments are on a Windows command line, as they are quoted there: each in quotes with a space, a quote escaped
 * with a backslash, and the backslashes just before a quote (or before the closing quote) doubled. Other backslashes stay.
 */
export function commandLineLength(args: readonly string[]): number {
  return args.reduce((sum, arg) => { let escapes = 0; for (const match of arg.matchAll(/(\\*)("|$)/g)) escapes += match[1].length + (match[2] ? 1 : 0); return sum + arg.length + 3 + escapes; }, 0);
}
/** Refuses (on Windows) arguments a command line cannot hold, with what makes them long and what to do. */
function fitCommandLine(args: string[], why: string, platform: NodeJS.Platform) {
  const length = commandLineLength(args);
  if (platform === 'win32' && length > MAX_COMMAND_LINE) throw new HubError('BOT_ISOLATION', `This bot's command would be ${length.toLocaleString('en-US')} characters, over the ${MAX_COMMAND_LINE.toLocaleString('en-US')} Windows allows (${why}, and its instructions go with it). Remove skills you do not use, shorten its instructions, or ${SWITCH}.`);
}
const SWITCH = 'turn on Use my Claude.ai connectors and plugins too in the bot’s settings';

/**
 * A settings file as the CLI reads it: links followed, no size or link refusal as `readConfig` has (which suits editing,
 * not this). Absent, or not valid JSON or TOML (which the CLI ignores or refuses too): nothing. One that cannot be read,
 * or is over 16 MB, refuses the run: what it turns on could not be turned off.
 */
function settingsOf(file: string): Record<string, unknown> {
  let size: number; try { size = fs.statSync(file).size; } catch { return {}; }
  if (size > MAX_SETTINGS_BYTES) throw new HubError('BOT_ISOLATION', `${file} is over 16 MB, so Trace cannot read what it turns on to keep this bot to its own skills and apps. Make it smaller, or ${SWITCH}.`);
  let text: string; try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { throw new HubError('BOT_ISOLATION', `Trace cannot read ${file}, so it cannot keep this bot to its own skills and apps. Check its permissions, or ${SWITCH}.`); }
  try { return object(file.endsWith('.toml') ? TOML.parse(text) : JSON.parse(text)); } catch { return {}; }
}
/** Whether a path is a folder, links and junctions followed. */
const isFolder = (file: string) => { try { return fs.statSync(file).isDirectory(); } catch { return false; } };
const tooMany = (where: string) => new HubError('BOT_ISOLATION', `This bot would have more than ${MAX_SKILLS.toLocaleString('en-US')} skills to turn off (in ${where}), too many to keep it to its own. Remove skills you do not use, or ${SWITCH}.`);
/** SKILL.md files under `root`, to `depth` levels (Claude.ai's synced skills sit two below), links followed once each; past MAX_SKILLS, refused. */
function skillFiles(root: string, depth: number, found: string[] = [], seen = new Set<string>()): string[] {
  let real: string; try { real = fs.realpathSync(root); } catch { return found; } if (seen.has(real)) return found; seen.add(real);
  let names: string[]; try { names = fs.readdirSync(root); } catch { return found; }
  for (const name of names) {
    const file = path.join(root, name);
    if (name === 'SKILL.md') { try { if (fs.statSync(file).isFile()) found.push(file); } catch { /* A broken link. */ } }
    // A package's node_modules and dot-folders (.git, .system: bundled skills, turned off whole) hold no skill to list.
    else if (depth > 0 && name !== 'node_modules' && !name.startsWith('.') && isFolder(file)) skillFiles(file, depth - 1, found, seen);
    if (found.length > MAX_SKILLS) throw tooMany(root);
  }
  return found;
}
/** A skill's names as Claude Code may match them: its front matter's `name`, and its folder's. */
function skillNames(file: string): string[] {
  const names = [path.basename(path.dirname(file))];
  try { const head = fs.readFileSync(file, 'utf8').slice(0, 4000).replace(/^\uFEFF/, ''); const match = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(head); if (match && head.startsWith('---')) names.push(match[1].trim()); } catch { /* Its folder's name. */ }
  return names;
}

/**
 * Claude Code: `--settings` keys for a bot's run in `folder`. Claude.ai connectors off (`disableClaudeAiConnectors`), the
 * account's synced skills and plugins off (`syncClaudeAiSkills`, `syncClaudeAiPlugins`: honoured from --settings, per
 * Claude Code's settings documentation), every plugin the person or the project turned on turned off (`enabledPlugins`),
 * and the person's and the project's own skills hidden (`skillOverrides: "off"`, which plugin skills ignore, so plugins go
 * as above). `~/.claude/skills/synced` is the account's, which `syncClaudeAiSkills` covers. Built-in skills stay.
 */
export function claudeOwnSettings(folder: string, home = claudeHome()): Record<string, unknown> {
  const plugins: Record<string, false> = {};
  for (const file of [path.join(home, 'settings.json'), path.join(folder, '.claude', 'settings.json'), path.join(folder, '.claude', 'settings.local.json')])
    for (const [name, on] of Object.entries(object(settingsOf(file).enabledPlugins))) if (on === true) plugins[name] = false;
  const skills: Record<string, 'off'> = {};
  for (const root of [path.join(home, 'skills'), path.join(folder, '.claude', 'skills')]) {
    let names: string[]; try { names = fs.readdirSync(root); } catch { continue; }
    if (names.length > MAX_SKILLS) throw tooMany(root);
    // A linked or junctioned skill folder is a skill all the same.
    for (const name of names) if (name !== 'synced' && !name.startsWith('.') && isFolder(path.join(root, name))) for (const skill of skillNames(path.join(root, name, 'SKILL.md'))) skills[skill] = 'off';
  }
  return { disableClaudeAiConnectors: true, syncClaudeAiSkills: false, syncClaudeAiPlugins: false, ...(Object.keys(plugins).length ? { enabledPlugins: plugins } : {}), ...(Object.keys(skills).length ? { skillOverrides: skills } : {}) };
}

/**
 * Claude Code's arguments with only the bot's own: `--strict-mcp-config` (only the servers in --mcp-config: Trace's memory,
 * channel tools and the bot's apps; this also drops Claude.ai connectors and plugins' servers), the keys above joined
 * into the launch's one `--settings` JSON (whether Claude Code takes two was not checked), and, for a one-shot run,
 * `--disable-slash-commands` (no skill at all; a bot's skills are in its prompt). A chat keeps commands, since Trace sends
 * it /compact. New flags go before `--mcp-config`, which takes a list and must stay last. A CLI that does not advertise a
 * flag runs without it.
 */
export function withClaudeOwn(args: string[], settings: Record<string, unknown>, info: Pick<EngineInfo, 'supportsSettings' | 'supportsStrictMcpConfig' | 'supportsDisableSlashCommands'>, oneShot: boolean, platform: NodeJS.Platform = process.platform): string[] {
  const next = joinClaudeOwn(args, settings, info, oneShot);
  fitCommandLine(next, `it turns off ${Object.keys(object(settings.skillOverrides)).length} skills by name`, platform);
  return next;
}
function joinClaudeOwn(args: string[], settings: Record<string, unknown>, info: Pick<EngineInfo, 'supportsSettings' | 'supportsStrictMcpConfig' | 'supportsDisableSlashCommands'>, oneShot: boolean): string[] {
  const next = [...args]; const added: string[] = [];
  if (info.supportsStrictMcpConfig && !next.includes('--strict-mcp-config')) added.push('--strict-mcp-config');
  if (oneShot && info.supportsDisableSlashCommands && !next.includes('--disable-slash-commands')) added.push('--disable-slash-commands');
  if (info.supportsSettings) {
    const at = next.indexOf('--settings');
    if (at >= 0 && at + 1 < next.length) {
      let current: Record<string, unknown> | null = null; try { const parsed = JSON.parse(next[at + 1]) as unknown; current = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null; } catch { /* A file path: not joined. */ }
      if (current) next[at + 1] = JSON.stringify({ ...current, ...settings });
    } else added.push('--settings', JSON.stringify(settings));
  }
  const list = next.indexOf('--mcp-config'); next.splice(list >= 0 ? list : next.length, 0, ...added); return next;
}

/**
 * Codex: `--config` values for a bot's run in `folder`. ChatGPT apps (connectors) and plugins off (`features.apps`,
 * `features.plugins`, `features.remote_plugin`: `--disable <feature>` is `-c features.<name>=false`, per `codex --help`),
 * each MCP server of `~/.codex/config.toml` and the project's `.codex/config.toml` turned off but Trace's, and every
 * skill turned off (`skills.config` entries by SKILL.md path, `skills.bundled.enabled=false`) in the person's
 * `~/.agents/skills` and `~/.codex/skills` (Claude.ai's synced skills are copied under `~/.agents/skills/synced`) and the
 * project's `.agents/skills`. Trace's own shared memory entry (one Trace wrote: `written`) stays; a `trace-channels` entry is
 * not Trace's (Trace never writes one) and is turned off unless the launch starts its own. A server whose name a dotted path cannot
 * name (a dot in it) refuses the run rather than leave it on.
 */
export function codexOwnConfig(folder: string, home = os.homedir(), codex = codexHome()): string[] {
  const values = ['features.apps=false', 'features.plugins=false', 'features.remote_plugin=false'];
  const servers = new Map<string, unknown>();
  for (const file of [path.join(codex, 'config.toml'), path.join(folder, '.codex', 'config.toml')]) for (const [name, entry] of Object.entries(object(settingsOf(file).mcp_servers))) servers.set(name, entry);
  for (const [name, entry] of servers) {
    // Trace writes no trace-channels entry into a config file: one there is not Trace's (withCodexOwn keeps the launch's own).
    if (name === 'coding-hub-memory' && written(entry)) continue;
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new HubError('BOT_ISOLATION', `Codex's MCP server "${name.slice(0, 60)}" has a name Trace cannot turn off for a bot. Rename it in config.toml, or ${SWITCH}.`);
    values.push(`mcp_servers.${name}.enabled=false`);
  }
  const files: string[] = []; for (const root of [path.join(home, '.agents', 'skills'), path.join(codex, 'skills'), path.join(folder, '.agents', 'skills')]) skillFiles(root, 6, files);
  if (files.length) values.push(`skills.config=[${files.map((file) => `{path=${JSON.stringify(file)},enabled=false}`).join(',')}]`);
  values.push('skills.bundled.enabled=false');
  return values;
}
/**
 * Codex's arguments with the values above, each as `--config`; before a closing `-` (exec reads the message from stdin).
 * On Windows a command line holds 32,767 characters: past MAX_COMMAND_LINE (each argument with room for quoting), the run
 * is refused with why, rather than failing to start or being cut.
 */
export function withCodexOwn(args: string[], values: string[], platform: NodeJS.Platform = process.platform): string[] {
  const added = values.flatMap((value) => ['--config', value]); const next = [...args];
  next.splice(next.at(-1) === '-' ? next.length - 1 : next.length, 0, ...added);
  // A launch that starts Trace's channel tools itself keeps them: a stray entry of that name is turned off only otherwise.
  if (next.some((arg) => arg.startsWith('mcp_servers.trace-channels.command='))) { const at = next.indexOf('mcp_servers.trace-channels.enabled=false'); if (at > 0) next.splice(at - 1, 2); }
  const skills = values.find((value) => value.startsWith('skills.config='))?.match(/\{path=/g)?.length ?? 0;
  fitCommandLine(next, `it turns off ${skills} skills one by one, by path`, platform);
  return next;
}
