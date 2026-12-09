import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineInfo } from '../../../shared/ipc';
import { readConfig } from '../hub/config';

/**
 * A bot uses only its own skills and apps (docs/bots.md, section 15): what Claude Code and Codex would otherwise load
 * from this computer, the project and the person's Claude.ai or ChatGPT account is turned off for its runs, unless its
 * "Use my Claude.ai connectors and plugins too" switch is on. Each choice below was checked against the CLI (Claude Code
 * 2.1.339, codex-cli 0.174.0): its help, its documentation and one live run each (section 15.3).
 */
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
const codexHome = () => process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
/** Trace's own servers, which a bot keeps: shared memory (in the CLI's config when the person set it up there) and the channel tools. */
const TRACE_SERVERS = new Set(['coding-hub-memory', 'trace-channels']);
const MAX_SKILLS = 300;

function settingsOf(file: string): Record<string, unknown> { try { return readConfig(file).data; } catch { return {}; } }
/** Folders holding a SKILL.md under `root` (to `depth` levels: Claude.ai's synced skills sit two below), at most MAX_SKILLS. */
function skillFiles(root: string, depth: number, found: string[] = []): string[] {
  let entries: fs.Dirent[]; try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (found.length >= MAX_SKILLS) break;
    const file = path.join(root, entry.name);
    if (entry.isFile() && entry.name === 'SKILL.md') found.push(file);
    else if (entry.isDirectory() && depth > 0) skillFiles(file, depth - 1, found);
  }
  return found;
}
/** A skill's names as Claude Code may match them: its front matter's `name`, and its folder's. */
function skillNames(file: string): string[] {
  const names = [path.basename(path.dirname(file))];
  try { const head = fs.readFileSync(file, 'utf8').slice(0, 4000).replace(/^﻿/, ''); const match = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(head); if (match && head.startsWith('---')) names.push(match[1].trim()); } catch { /* Its folder's name. */ }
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
    let entries: fs.Dirent[]; try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries.slice(0, MAX_SKILLS)) if (entry.isDirectory() && entry.name !== 'synced' && !entry.name.startsWith('.')) for (const name of skillNames(path.join(root, entry.name, 'SKILL.md'))) skills[name] = 'off';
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
export function withClaudeOwn(args: string[], settings: Record<string, unknown>, info: Pick<EngineInfo, 'supportsSettings' | 'supportsStrictMcpConfig' | 'supportsDisableSlashCommands'>, oneShot: boolean): string[] {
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
 * project's `.agents/skills`. A server whose name has a dot is left as it is (a dotted path cannot name it).
 */
export function codexOwnConfig(folder: string, home = os.homedir(), codex = codexHome()): string[] {
  const values = ['features.apps=false', 'features.plugins=false', 'features.remote_plugin=false'];
  const servers = new Set<string>();
  for (const file of [path.join(codex, 'config.toml'), path.join(folder, '.codex', 'config.toml')]) for (const name of Object.keys(object(settingsOf(file).mcp_servers))) servers.add(name);
  for (const name of servers) if (!TRACE_SERVERS.has(name) && /^[A-Za-z0-9_-]+$/.test(name)) values.push(`mcp_servers.${name}.enabled=false`);
  const files: string[] = []; for (const root of [path.join(home, '.agents', 'skills'), path.join(codex, 'skills'), path.join(folder, '.agents', 'skills')]) skillFiles(root, 4, files);
  if (files.length) values.push(`skills.config=[${files.slice(0, MAX_SKILLS).map((file) => `{path=${JSON.stringify(file)},enabled=false}`).join(',')}]`);
  values.push('skills.bundled.enabled=false');
  return values;
}
/** Codex's arguments with the values above, each as `--config`; before a closing `-` (exec reads the message from stdin). */
export function withCodexOwn(args: string[], values: string[]): string[] {
  const added = values.flatMap((value) => ['--config', value]); const next = [...args];
  next.splice(next.at(-1) === '-' ? next.length - 1 : next.length, 0, ...added); return next;
}
