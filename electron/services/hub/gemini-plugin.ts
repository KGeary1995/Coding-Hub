import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CHANNEL_TOOL_SECONDS } from './channel-address';
import { geminiConfigRoot, readConfig, updateConfig } from './config';
import { SKILL_FILES, WATCH_SKILL } from './skills';
import { LOOK_ONLY_TOOLS, MEMORY_TOOLS } from '../../../shared/safe-actions';

/**
 * Shared memory and the channel tools for Gemini (agy). agy takes MCP servers only from its own files, never from its
 * command line (`--settings` refuses `mcpServers`), so Trace keeps a plugin of its own, `trace`, in agy's global
 * customization folder (`~/.gemini/config/plugins/trace`): agy finds it there by itself and runs it unless the person
 * turns it off (`agy plugin disable trace`), and the person's own mcp_config.json is left alone. Its two servers are
 * fixed; what a run needs (notes folder, key, folder, launch context, the channel tools' address) Trace puts in that
 * agy's environment, which agy passes on to the servers it starts. An agy started elsewhere starts them too, and they
 * then offer no tools. All checked with agy 1.5.15 (2026-11-24): a server's working folder is the plugin's, the plugin's
 * rule is in every conversation's instructions, and a server's MCP `instructions` are only a file the model may read.
 */
export const GEMINI_PLUGIN = 'trace';
/** agy names a plugin's server `<plugin>_<server>`: the name the model sees and permission rules (`mcp(server/tool)`) use. */
export const GEMINI_MEMORY_SERVER = `${GEMINI_PLUGIN}_memory`;
export const GEMINI_CHANNELS_SERVER = `${GEMINI_PLUGIN}_channels`;
/**
 * Allowed at Allow edits (agy matches `mcp(server/tool)` exactly, checked with agy 1.5.15): every memory tool, as Codex
 * runs them without asking, and the channel and task tools that only look, as for Codex. Sending, adding or updating asks.
 */
export const GEMINI_TOOL_RULES: readonly string[] = [...MEMORY_TOOLS.map((tool) => `mcp(${GEMINI_MEMORY_SERVER}/${tool})`), ...LOOK_ONLY_TOOLS.map((tool) => `mcp(${GEMINI_CHANNELS_SERVER}/${tool})`)];
export { geminiConfigRoot };
export interface GeminiPluginPrograms { executable: string; memoryServer: string; channelServer: string }
/**
 * The plugin's rule, which agy puts in every conversation's instructions. It cannot carry a run's notes (one file for every
 * agy on the computer), so it sends the model to memory_context, which Trace's memory server answers for its own run.
 */
export const GEMINI_RULE = ['---', 'trigger: always_on', '---', '# Shared project memory (Trace)', `In a Gemini channel that Trace started, the ${GEMINI_MEMORY_SERVER} MCP tools hold this project's shared memory with Claude Code, Codex and the person. Call memory_context before you start work, and write_handoff before you finish (decisions, changed files, checks run, remaining work, blockers; never credentials or raw terminal logs). Without those tools, ignore this.`, ''].join('\n');

const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
/**
 * Writes Trace's agy plugin, or points it at this Trace (a reinstall, the app moved, another copy of Trace wrote it last).
 * Only the two servers' command, arguments and ELECTRON_RUN_AS_NODE are Trace's, and the channel tools' time limit where
 * none is set: anything else in the files is kept.
 * `skill`: the folder of the skill Trace gives every agent (skills.ts), copied into the plugin, where agy finds skills by
 * itself; null takes it out again. Returns whether a file changed. readConfig/updateConfig throw a HubError the person can act on.
 */
export function installGeminiPlugin(programs: GeminiPluginPrograms, root = geminiConfigRoot(), skill: string | null = null): boolean {
  const folder = path.join(root, 'plugins', GEMINI_PLUGIN); let changed = false;
  const manifest = path.join(folder, 'plugin.json'); const inspected = readConfig(manifest);
  if (inspected.data.name !== GEMINI_PLUGIN) { updateConfig(manifest, inspected.hash, (data) => { data.name = GEMINI_PLUGIN; }); changed = true; }
  const servers: Record<string, { command: string; args: string[]; timeoutSeconds?: number }> = { memory: { command: programs.executable, args: [programs.memoryServer] }, channels: { command: programs.executable, args: [programs.channelServer], timeoutSeconds: CHANNEL_TOOL_SECONDS } };
  const file = path.join(folder, 'mcp_config.json'); const config = readConfig(file); const present = object(config.data.mcpServers);
  const stale = Object.keys(servers).filter((name) => { const entry = object(present[name]); return entry.command !== servers[name].command || JSON.stringify(entry.args) !== JSON.stringify(servers[name].args) || entry.timeoutSeconds === undefined && servers[name].timeoutSeconds !== undefined || object(entry.env).ELECTRON_RUN_AS_NODE !== '1'; });
  // The rule and the skill are Trace's own files (no settings of the person's in them): replaced whole, through a temporary file.
  const own = (file: string, text: string) => { let written = ''; try { written = fs.readFileSync(file, 'utf8'); } catch { /* Not written yet. */ }
    if (written === text) return;
    fs.mkdirSync(path.dirname(file), { recursive: true }); const temp = `${file}.coding-hub-${randomUUID()}`; try { fs.writeFileSync(temp, text, { flag: 'wx' }); fs.renameSync(temp, file); } finally { try { fs.unlinkSync(temp); } catch { /* Renamed. */ } } changed = true; };
  own(path.join(folder, 'rules', 'AGENTS.md'), GEMINI_RULE);
  for (const name of SKILL_FILES) { const file = path.join(folder, 'skills', WATCH_SKILL, name); if (skill) own(file, fs.readFileSync(path.join(skill, name), 'utf8')); else if (fs.existsSync(file)) { fs.rmSync(file); changed = true; } }
  if (stale.length) {
    updateConfig(file, config.hash, (data) => { data.mcpServers = object(data.mcpServers); for (const name of stale) { const entry = object(data.mcpServers[name]); data.mcpServers[name] = { ...servers[name], ...entry, command: servers[name].command, args: servers[name].args, env: { ...object(entry.env), ELECTRON_RUN_AS_NODE: '1' } }; } });
    changed = true;
  }
  return changed;
}
/**
 * On Windows the plugin names Trace's servers in the runner's kit (runner/kit.ts `ensureServers`), and it stays when that
 * kit goes: the plugins (`roots`: agy's own folder and each Gemini account's) that name one in `kits` are pointed at
 * these programs before old kits are removed, or an agy started outside Trace would find no server. No other is touched
 * (none is made where there is none), and one that cannot be written is told of at the next Gemini launch.
 */
export function repointGeminiPlugins(programs: GeminiPluginPrograms, roots: string[], kits: string, skill: string | null = null): number {
  // The runner says where it runs from as its own path resolves, so the folder counts by that name too.
  const folders = [kits]; try { folders.push(fs.realpathSync(kits)); } catch { /* Not made yet. */ }
  const inKits = (file: unknown) => typeof file === 'string' && folders.some((folder) => { const inside = path.relative(folder, file); return Boolean(inside) && !inside.startsWith('..') && !path.isAbsolute(inside); });
  let changed = 0;
  for (const root of roots) try {
    const present = object(readConfig(path.join(root, 'plugins', GEMINI_PLUGIN, 'mcp_config.json')).data.mcpServers);
    if (['memory', 'channels'].some((name) => { const entry = object(present[name]); return inKits(entry.command) || Array.isArray(entry.args) && entry.args.some(inKits); }) && installGeminiPlugin(programs, root, skill)) changed += 1;
  } catch { /* The next Gemini launch says so. */ }
  return changed;
}
/** The person turned Trace's plugin off in agy (`plugins.trace.enabled: false` in agy's config.json); unreadable counts as on. */
export function geminiPluginOff(root = geminiConfigRoot()): boolean {
  try { return object(object(readConfig(path.join(root, 'config.json')).data.plugins)[GEMINI_PLUGIN]).enabled === false; } catch { return false; }
}
