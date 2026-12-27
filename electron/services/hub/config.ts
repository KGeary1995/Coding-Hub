import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import TOML from '@iarna/toml';
import { HubError } from '../cli/engine-adapter';
import type { ConfigInventory, HubRequest } from '../../../shared/hub';
import type { CLIEngine, MCPConfig } from '../../../shared/types';
import { keepBackup } from './file-backups';
import { readSkillFile } from '../../../shared/bot-pickers';
import type { ToolNote, ToolOrigin } from '../../../shared/tool-sources';

type ObjectMap = Record<string, any>;
interface Source { file: string; engine: CLIEngine; scope: 'user' | 'project'; directory: string | null; slot: string; hash: string; kind: 'server' | 'skill' | 'plugin'; local?: boolean }
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const object = (v: unknown): ObjectMap => v && typeof v === 'object' && !Array.isArray(v) ? v as ObjectMap : {};
/**
 * The key of a folder in `.claude.json`'s `projects`. Claude Code writes Windows folders with forward slashes
 * (`C:/Users/me/app`), while Trace's paths use backslashes; on Windows the case may differ too. An existing entry is
 * found whichever way it is written; a new one is written the way Claude Code writes it.
 */
export function claudeProjectKey(projects: unknown, directory: string): string {
  const windows = process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(directory);
  const normal = (value: string) => { const slashed = value.replace(/\\/g, '/').replace(/\/+$/, ''); return windows ? slashed.toLowerCase() : slashed; };
  const wanted = normal(directory);
  return Object.keys(object(projects)).find((key) => normal(key) === wanted) ?? (windows ? directory.replace(/\\/g, '/') : directory);
}
function checkFile(file: string) {
  let cursor = path.resolve(file);
  for (;;) {
    try { if (fs.lstatSync(cursor).isSymbolicLink()) throw new HubError('CONFIG_SYMLINK', 'Configuration paths containing symbolic links cannot be edited.'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent;
  }
}
export function readConfig(file: string): { data: ObjectMap; hash: string; text: string } {
  checkFile(file);
  let text = '';
  try { if (fs.statSync(file).size > 2 * 1024 * 1024) throw new HubError('CONFIG_SIZE', 'Configuration exceeds the 2 MiB inspection limit.'); text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  try { const data = text.trim() ? (file.endsWith('.toml') ? TOML.parse(text) : JSON.parse(text)) : {}; if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return { data, hash: digest(text), text }; }
  catch { throw new HubError('CONFIG_PARSE', `Cannot parse ${file}. Existing configuration was preserved.`); }
}
/** Compare before replacement; keep a private backup (in Trace's data, file-backups.ts) and unknown settings. TOML comments normalize. */
export function updateConfig(file: string, expectedHash: string | null, edit: (data: ObjectMap) => void) {
  const before = readConfig(file);
  if (expectedHash !== null && before.hash !== expectedHash) throw new HubError('CONFIG_CHANGED', 'Configuration changed since inspection. Refresh before editing.');
  edit(before.data);
  const next = file.endsWith('.toml') ? TOML.stringify(before.data as TOML.JsonMap) : JSON.stringify(before.data, null, 2) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); checkFile(file);
  if (before.text) keepBackup(file, before.text);
  const temp = file + '.coding-hub-' + randomUUID();
  try { fs.writeFileSync(temp, next, { flag: 'wx', mode: 0o600 }); if (readConfig(file).hash !== before.hash) throw new HubError('CONFIG_CHANGED', 'Configuration changed during save. Refresh and retry.'); fs.renameSync(temp, file); }
  finally { try { fs.unlinkSync(temp); } catch { /* Renamed or absent. */ } }
}
/** An address as the window may see it: no user or password, each query value `[redacted]` (written `%5Bredacted%5D`). */
export function publicURL(raw: string) { try { const url = new URL(raw); url.username = ''; url.password = ''; for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '[redacted]'); return url.href; } catch { return '[invalid URL]'; } }
const SECRET_ARGUMENT = /token|password|secret|api[_-]?key|authorization|(?:^|[-_])(?:key|pat|pwd|passwd|credentials?)(?:$|[-_=])/i;
/** The user and password in an address (`postgresql://user:pass@host/db`), wherever in an argument it is. */
const ADDRESS_LOGIN = /([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi;
/** `Name: value` and `name=value` in one argument: the name is kept. Not an address (`https://…`) or a drive (`C:\…`). */
const NAMED_VALUE = /^([^\s:=]{2,})([:=])(?!\/\/)/;
/** A file's path (`C:\…`, `/…`, `~/…`, `./…`): its folders may hold a space and a word like "token" without it being a key. */
const FILE_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.{1,2}[\\/])/;
/**
 * A server's arguments as the window may see them: the value of one that looks like a key is `[redacted]`, whether it
 * is the next argument (`--api-key v`), in the same one (`--token=v`, `Authorization: Bearer v`), or a header given to
 * `--header`/`-H` under any name. Before, `Authorization: Bearer v` was shown whole and the argument after it hidden.
 * An address never shows its user and password (`postgresql://[redacted]@host/db`), in any argument.
 */
export function publicArgs(args: unknown): string[] {
  if (!Array.isArray(args)) return []; let hidden = false; let header = false;
  const named = (s: string) => { const match = NAMED_VALUE.exec(s); return match ? `${match[1]}${match[2] === ':' ? ': ' : '='}[redacted]` : null; };
  return args.map((a) => {
    const s = String(a).replace(ADDRESS_LOGIN, '$1[redacted]@');
    if (hidden) { hidden = false; return '[redacted]'; }
    if (header) { header = false; const value = /^[^\s:=]+:/.test(s) ? named(s) : null; if (value) return value; }
    if (/^(-H|--header)$/.test(s)) { header = true; return s; }
    const inline = /^(--header=)([^\s:=]+:.*)$/s.exec(s); if (inline) return inline[1] + (named(inline[2]) ?? '[redacted]');
    if (!SECRET_ARGUMENT.test(s)) return s;
    const value = named(s); if (value) return value;
    if (s.includes('=')) return s.split('=')[0] + '=[redacted]';
    if (/\s/.test(s) && !FILE_PATH.test(s)) return '[redacted]';
    hidden = true; return s;
  }).slice(0, 100);
}

/** An entry Trace's own install wrote: a program, then memory-server.js, the memory folder and the key. */
export const written = (entry: any): entry is { command: string; args: [string, string, string] } => typeof entry?.command === 'string' && Array.isArray(entry.args) && entry.args.length === 3 && entry.args.every((arg: unknown) => typeof arg === 'string') && path.basename(entry.args[0]) === 'memory-server.js';
/** Trace's own server in a CLI's config (its shared memory, when Trace wrote the entry): listed under Added in Trace. */
const traceServer = (name: string, entry: unknown) => name === 'coding-hub-memory' && written(entry);
/**
 * A plugin.json as the window may see it: an inlined `mcpServers` keeps its names and transport, its addresses as
 * `publicURL` gives them, and each env and header value, and arguments that look like keys, as `[redacted]`.
 */
function publicPlugin(text: string): string {
  // The whole file is parsed (it is at most 256 KB) before it is cut; one that is not JSON shows nothing of itself.
  let value: ObjectMap; try { value = object(JSON.parse(text.replace(/^﻿/, ''))); } catch { return 'This plugin.json is not valid JSON, so its text is not shown.'; }
  if (!value.mcpServers || typeof value.mcpServers !== 'object') return text;
  const hidden = (map: unknown) => Object.fromEntries(Object.keys(object(map)).map((key) => [key, '[redacted]']));
  const servers = Object.fromEntries(Object.entries(object(value.mcpServers)).slice(0, 50).map(([name, raw]) => { const server = object(raw); return [name.slice(0, 60), { ...(server.type ? { type: server.type } : {}), ...(server.url ? { url: publicURL(String(server.url)) } : {}), ...(server.command ? { command: String(server.command), args: publicArgs(server.args) } : {}), ...(server.env ? { env: hidden(server.env) } : {}), ...(server.headers ? { headers: hidden(server.headers) } : {}) }]; }));
  return JSON.stringify({ ...value, mcpServers: servers }, null, 2);
}
/** The group a CLI's own entry is listed in (shared/tool-sources.ts). */
const placeOf = (engine: CLIEngine, scope: 'user' | 'project'): ToolOrigin => `${engine}-${scope === 'project' ? 'project' : 'computer'}`;
/** A plugin.json's or SKILL.md's description, on one line, at most 300 characters. */
function describe(kind: string, preview: string): string | undefined {
  let text = ''; if (kind === 'skill') text = readSkillFile(preview).description; else if (kind === 'plugin') { try { const value = JSON.parse(preview) as { description?: unknown }; text = typeof value.description === 'string' ? value.description : ''; } catch { /* Not JSON. */ } }
  text = text.replace(/\s+/g, ' ').trim(); return text ? text.slice(0, 300) : undefined;
}

/** How many inventories' handles are kept: the panels that read it at once, and a refresh or two. */
const KEPT_INVENTORIES = 4;
/** agy's global customization folder. With CODING_HUB_GEMINI_HOME (tests and smoke runs), a folder inside that one. */
export const geminiConfigRoot = () => process.env.CODING_HUB_GEMINI_HOME ? path.join(process.env.CODING_HUB_GEMINI_HOME, 'config') : path.join(homedir(), '.gemini', 'config');
/** A project's folders agy reads skills from (its own guide; `.gemini/skills` is not one). */
const AGY_PROJECT_ROOTS = ['.agents', '.agent', '_agents', '_agent'];
/** Trace's own agy plugin (gemini-plugin.ts GEMINI_PLUGIN; not imported here, as that module imports this one). */
const GEMINI_PLUGIN_NAME = 'trace';

export class ConfigService {
  /**
   * The handles of the last few inventories. Settings → Tools shows MCP servers and Skills & plugins together, and each
   * reads the inventory on its own: clearing every handle on each read voided the other's, so its first Disable or Remove
   * failed. Each handle still carries its file's hash, so one older than the file is refused all the same.
   */
  private generations: Map<string, Source>[] = [];
  private handles = new Map<string, Source>();
  /** Each listed file, by its id, for `preview` (the last few inventories, as the handles). */
  private files = new Map<string, { file: string; kind: string }>(); private fileGenerations: Map<string, { file: string; kind: string }>[] = [];
  /** A listed file's text (its first 32,000 characters; a plugin.json's servers as `publicPlugin` shows them). */
  preview(id: string): string {
    const found = this.fileGenerations.find((files) => files.has(id))?.get(id); if (!found) throw new HubError('CONFIG_REFERENCE', 'Refresh the list before opening this.');
    checkFile(found.file); if (fs.statSync(found.file).size > 256 * 1024) throw new HubError('CONFIG_SIZE', 'This file is over the 256 KB inspection limit.');
    const text = fs.readFileSync(found.file, 'utf8'); return (found.kind === 'plugin' ? publicPlugin(text) : text).slice(0, 32000);
  }
  private source(id: string) { return this.generations.find((handles) => handles.has(id))?.get(id); }
  constructor(readonly home = homedir(), readonly claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'), readonly codexHome = process.env.CODEX_HOME ?? path.join(home, '.codex')) {}
  private directory(directory: string | null) { if (directory !== null && (!path.isAbsolute(directory) || !fs.statSync(directory).isDirectory())) throw new HubError('PROJECT_PATH', 'Select an accessible absolute project folder.'); return directory === null ? null : fs.realpathSync(directory); }
  private file(engine: CLIEngine, scope: 'user' | 'project', directory: string | null) {
    if (scope === 'project' && !directory) throw new HubError('PROJECT_REQUIRED', 'Select a project first.');
    const claudeUser = process.env.CLAUDE_CONFIG_DIR && this.home === homedir() ? this.claudeHome : this.home;
    return engine === 'claude' ? scope === 'project' ? path.join(directory!, '.mcp.json') : fs.existsSync(path.join(this.claudeHome, '.config.json')) ? path.join(this.claudeHome, '.config.json') : path.join(claudeUser, '.claude.json') : scope === 'project' ? path.join(directory!, '.codex', 'config.toml') : path.join(this.codexHome, 'config.toml');
  }
  /**
   * `previews` false: each file's text is left out (Settings → Tools reads one when it is chosen: `preview`), as hundreds of
   * skills' text is megabytes to send; the bot editor's skill picker asks for them, as it copies the text in.
   * `own`: the skill Trace gives every agent (skills.ts), which is in none of their folders: its SKILL.md, whether its setting is on, and who gets it.
   */
  inventory(input: string | null, previews = true, own: { file: string; on: boolean; engines: readonly CLIEngine[] } | null = null): ConfigInventory {
    const directory = this.directory(input); const result: ConfigInventory = { servers: [], extensions: [], warnings: [] }; this.handles = new Map(); this.generations = [this.handles, ...this.generations].slice(0, KEPT_INVENTORIES);
    this.files = new Map(); this.fileGenerations = [this.files, ...this.fileGenerations].slice(0, KEPT_INVENTORIES);
    // Each config file is read once per inventory (a Codex skill's switch is in config.toml, read for every skill before).
    const configs = new Map<string, ReturnType<typeof readConfig>>(); const read = (file: string) => { let found = configs.get(file); if (!found) { found = readConfig(file); configs.set(file, found); } return found; };
    for (const engine of ['claude', 'codex'] as const) for (const scope of ['user', 'project'] as const) {
      if (scope === 'project' && !directory) continue;
      const file = this.file(engine, scope, directory);
      try {
        const { data, hash } = readConfig(file); const servers = object(engine === 'claude' ? data.mcpServers : data.mcp_servers);
        let disabled: string[] = [];
        if (engine === 'claude' && directory) {
          const user = read(this.file('claude', 'user', directory)).data;
          disabled = scope === 'user' ? object(object(user.projects)[claudeProjectKey(user.projects, directory)]).disabledMcpServers ?? [] : readConfig(path.join(directory, '.claude', 'settings.local.json')).data.disabledMcpjsonServers ?? [];
        }
        for (const [name, value] of Object.entries(servers)) {
          const raw = object(value); const id = randomUUID(); this.handles.set(id, { file, engine, scope, directory, slot: name, hash, kind: 'server' });
          const transport: MCPConfig['transport'] = raw.url ? { type: raw.type === 'sse' ? 'sse' : 'http', url: publicURL(String(raw.url)), headerSecretNames: Object.keys(object(raw.headers ?? raw.http_headers)).concat(Object.keys(object(raw.env_http_headers)), typeof raw.bearer_token_env_var === 'string' ? ['Authorization'] : []) } : { type: 'stdio', command: String(raw.command ?? ''), args: publicArgs(raw.args), envVariableNames: [...new Set([...Object.keys(object(raw.env)), ...(Array.isArray(raw.env_vars) ? raw.env_vars.filter((s: unknown) => typeof s === 'string') : [])])] };
          result.servers.push({ id, name, engine, enabled: engine === 'codex' ? raw.enabled !== false : !disabled.includes(name), transport, source: { path: file, scope, format: engine === 'codex' ? 'toml' : 'json' }, status: 'unknown', origin: traceServer(name, raw) ? 'trace' : placeOf(engine, scope) });
        }
        if (engine === 'claude' && scope === 'user' && directory) {
          for (const [name, rawValue] of Object.entries(object(object(object(data.projects)[claudeProjectKey(data.projects, directory)]).mcpServers))) {
            const raw = object(rawValue); const id = randomUUID(); this.handles.set(id, { file, engine, scope, directory, slot: name, hash, kind: 'server', local: true });
            result.servers.push({ id, name, engine, enabled: !disabled.includes(name), transport: raw.url ? { type: 'http', url: publicURL(String(raw.url)), headerSecretNames: Object.keys(object(raw.headers)) } : { type: 'stdio', command: String(raw.command ?? ''), args: publicArgs(raw.args), envVariableNames: Object.keys(object(raw.env)) }, source: { path: file, scope: 'project', format: 'json' }, status: 'unknown', origin: traceServer(name, raw) ? 'trace' : 'claude-project' });
          }
        }
        this.configExtensions(data, file, engine, scope, directory, hash, result);
      } catch (error) { result.warnings.push(error instanceof HubError ? error.message : `Cannot inspect ${file}.`); }
    }
    const roots: { root: string; engine: CLIEngine; scope: 'user' | 'project' }[] = [ { root: this.claudeHome, engine: 'claude', scope: 'user' }, { root: this.codexHome, engine: 'codex', scope: 'user' }, { root: path.join(this.home, '.agents'), engine: 'codex', scope: 'user' } ];
    if (directory) roots.push({ root: path.join(directory, '.claude'), engine: 'claude', scope: 'project' }, { root: path.join(directory, '.codex'), engine: 'codex', scope: 'project' }, { root: path.join(directory, '.agents'), engine: 'codex', scope: 'project' });
    /** `at`: its group, the plugin it came with, and where it came from when the group does not say. Its id, once listed. */
    const inspect = (file: string, engine: CLIEngine, scope: 'user' | 'project', kind: 'memory' | 'skill' | 'plugin', name?: string, at: { origin?: ToolOrigin; parent?: string; note?: string } = {}): string | null => {
      try { checkFile(file); if (!fs.statSync(file).isFile()) return null; const size = fs.statSync(file).size; if (size > 256 * 1024) { result.warnings.push(`Inspection limit: ${file}`); return null; } const whole = fs.readFileSync(file, 'utf8'); const text = whole.slice(0, 32000); const id = randomUUID();
        const preview = kind === 'plugin' ? publicPlugin(whole).slice(0, 32000) : text; this.files.set(id, { file, kind });
        let enabled: boolean | null = null;
        if (kind === 'skill' && engine === 'codex') { const target = this.file(engine, 'user', directory); const cfg = read(target); const skillPath = path.dirname(file); const entry = (Array.isArray(cfg.data.skills?.config) ? cfg.data.skills.config : []).find((s: ObjectMap) => s.path === skillPath); enabled = entry?.enabled !== false; this.handles.set(id, { file: target, engine, scope: 'user', directory, hash: cfg.hash, slot: skillPath, kind: 'skill' }); }
        const origin = at.origin ?? (kind === 'plugin' && engine === 'claude' ? 'claude-plugins' : placeOf(engine, scope)); const description = describe(kind, preview);
        result.extensions.push({ id, engine, scope, kind, name: name ?? path.basename(path.dirname(file)), path: file, preview: previews ? preview : '', enabled, origin, ...(description ? { description } : {}), ...(at.parent ? { parent: at.parent } : {}), ...(at.note ? { note: at.note } : {}) });
        return id;
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') result.warnings.push(`Cannot inspect ${file}.`); return null; }
    };
    /**
     * A plugin (its folder holds `.claude-plugin` or `.codex-plugin`) with the skills it brings nested under it, and the
     * MCP servers its `.mcp.json` names said in a line (their settings stay private). Once per folder. Named `name`, else
     * by its plugin.json (a cache folder is often its version), else by its folder.
     */
    const listed = new Set<string>();
    const plugin = (folder: string, marker: string, engine: CLIEngine, scope: 'user' | 'project', named?: string, origin?: ToolOrigin) => {
      const key = path.resolve(folder).toLowerCase(); if (listed.has(key)) return; listed.add(key);
      let name = named ?? path.basename(folder); if (!named) try { const value = readConfig(path.join(folder, marker, 'plugin.json')).data; if (typeof value.name === 'string' && value.name.trim()) name = value.name.trim().slice(0, 80); } catch { /* Its folder's name. */ }
      let servers: string[] = []; try { const data = readConfig(path.join(folder, '.mcp.json')).data; servers = Object.keys(object(data.mcpServers ?? data)).slice(0, 20).map((server) => server.slice(0, 60)); } catch { /* None. */ }
      const id = inspect(path.join(folder, marker, 'plugin.json'), engine, scope, 'plugin', name, { origin, ...(servers.length ? { note: `Its MCP servers: ${servers.join(', ')}` } : {}) }); if (!id) return;
      try { for (const child of fs.readdirSync(path.join(folder, 'skills'), { withFileTypes: true }).slice(0, 100)) if (child.isDirectory()) inspect(path.join(folder, 'skills', child.name, 'SKILL.md'), engine, scope, 'skill', child.name, { origin: result.extensions.find((item) => item.id === id)!.origin, parent: id }); } catch { /* No skills. */ }
    };
    for (const root of roots) {
      inspect(path.join(root.root, root.engine === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'), root.engine, root.scope, 'memory');
      try { for (const entry of fs.readdirSync(path.join(root.root, 'skills'), { withFileTypes: true }).slice(0, 200)) if (entry.isDirectory()) {
        inspect(path.join(root.root, 'skills', entry.name, 'SKILL.md'), root.engine, root.scope, 'skill', entry.name);
        if (entry.name === '.system') for (const child of fs.readdirSync(path.join(root.root, 'skills', entry.name), { withFileTypes: true }).slice(0, 100)) if (child.isDirectory()) inspect(path.join(root.root, 'skills', entry.name, child.name, 'SKILL.md'), root.engine, root.scope, 'skill', child.name);
        // Claude.ai's skills, which Claude Code syncs into ~/.claude/skills/synced/<account>/ (and which ~/.agents holds a copy of, for Codex).
        if (entry.name === 'synced' && root.scope === 'user') for (const account of fs.readdirSync(path.join(root.root, 'skills', 'synced'), { withFileTypes: true }).slice(0, 10)) if (account.isDirectory())
          for (const child of fs.readdirSync(path.join(root.root, 'skills', 'synced', account.name), { withFileTypes: true }).slice(0, 200)) if (child.isDirectory())
            inspect(path.join(root.root, 'skills', 'synced', account.name, child.name, 'SKILL.md'), root.engine, root.scope, 'skill', child.name, root.engine === 'claude' ? { origin: 'claude-account' } : { note: 'Copied from your Claude.ai account' });
      } } catch { /* No skills directory. */ }
      let inspected = 0;
      const plugins = (folder: string, depth: number) => { if (depth > 4 || inspected++ > 300) return; try { for (const child of fs.readdirSync(folder, { withFileTypes: true }).slice(0, 100)) if (child.isDirectory()) { if (['.claude-plugin', '.codex-plugin'].includes(child.name)) plugin(folder, child.name, root.engine, root.scope); else plugins(path.join(folder, child.name), depth + 1); } } catch { /* Optional cache. */ } };
      plugins(path.join(root.root, 'plugins', 'cache'), 0);
      // Claude.ai's plugins, synced into ~/.claude/plugins/synced/<account>/<plugin>/: named by their plugin.json.
      if (root.engine === 'claude' && root.scope === 'user') try { for (const account of fs.readdirSync(path.join(root.root, 'plugins', 'synced'), { withFileTypes: true }).slice(0, 10)) if (account.isDirectory()) for (const child of fs.readdirSync(path.join(root.root, 'plugins', 'synced', account.name), { withFileTypes: true }).slice(0, 200)) if (child.isDirectory()) {
        plugin(path.join(root.root, 'plugins', 'synced', account.name, child.name), '.claude-plugin', 'claude', 'user', undefined, 'claude-account');
      } } catch { /* None synced. */ }
      if (root.engine === 'claude') {
        for (const settings of ['settings.json', 'settings.local.json']) try { const file = path.join(root.root, settings); const cfg = readConfig(file); this.configExtensions(cfg.data, file, root.engine, root.scope, directory, cfg.hash, result); } catch { result.warnings.push(`Cannot inspect ${path.join(root.root, settings)}.`); }
        try { const plugins = readConfig(path.join(root.root, 'plugins', 'installed_plugins.json')).data; for (const [name, records] of Object.entries(object(plugins.plugins))) for (const entry of (Array.isArray(records) ? records : []).slice(0, 10)) if (typeof entry.installPath === 'string') plugin(entry.installPath, '.claude-plugin', 'claude', root.scope, name); } catch { /* Optional plugin registry. */ }
      }
    }
    if (directory) { inspect(path.join(directory, 'CLAUDE.md'), 'claude', 'project', 'memory', 'CLAUDE.md'); inspect(path.join(directory, 'CLAUDE.local.md'), 'claude', 'project', 'memory', 'CLAUDE.local.md'); inspect(path.join(directory, 'AGENTS.md'), 'codex', 'project', 'memory', 'AGENTS.md'); }
    this.geminiTools(directory, inspect, result);
    for (const engine of own?.engines ?? []) { const id = inspect(own!.file, engine, 'user', 'skill', undefined, { origin: 'trace' }); const listed = id && result.extensions.find((item) => item.id === id); if (listed) { listed.setting = 'watchVideos'; listed.enabled = own!.on; this.handles.delete(listed.id); } }
    // ~/.agents/skills is read for Codex and for Gemini CLI: what is wrong with a file there is said once.
    result.warnings = [...new Set(result.warnings)]; result.notes = this.notes(directory);
    if (fs.existsSync(path.join(this.claudeHome, 'mcp.json'))) result.warnings.push('A legacy ~/.claude/mcp.json was found. Current Claude Code uses .claude.json / project .mcp.json; the legacy file is not automatically activated.');
    return result;
  }
  /**
   * Gemini CLI's (agy's) own servers, plugins and skills. Servers and plugins are for every project (agy 1.5.18, checked 2026-12-12): servers in
   * ~/.gemini/config/mcp_config.json (`mcpServers`, each `command`/`args`/`env` or `serverUrl`/`headers`, and `disabled`),
   * plugins as folders in plugins/ with a plugin.json, switched in config.json (`plugins.<name>.enabled`). Trace's own
   * plugin, `trace` (gemini-plugin.ts), is listed as Trace's.
   */
  private geminiTools(directory: string | null, inspect: (file: string, engine: CLIEngine, scope: 'user' | 'project', kind: 'plugin' | 'skill', name: string, at?: { origin?: ToolOrigin; parent?: string; note?: string }) => string | null, result: ConfigInventory) {
    const root = geminiConfigRoot(); const file = path.join(root, 'mcp_config.json');
    try {
      const { data, hash } = readConfig(file);
      for (const [name, value] of Object.entries(object(data.mcpServers))) {
        const raw = object(value); const id = randomUUID(); this.handles.set(id, { file, engine: 'gemini', scope: 'user', directory, slot: name, hash, kind: 'server' });
        const transport: MCPConfig['transport'] = raw.serverUrl || raw.url ? { type: 'http', url: publicURL(String(raw.serverUrl ?? raw.url)), headerSecretNames: Object.keys(object(raw.headers)) } : { type: 'stdio', command: String(raw.command ?? ''), args: publicArgs(raw.args), envVariableNames: Object.keys(object(raw.env)) };
        result.servers.push({ id, name, engine: 'gemini', enabled: raw.disabled !== true, transport, source: { path: file, scope: 'user', format: 'json' }, status: 'unknown', origin: 'gemini-computer' });
      }
    } catch (error) { result.warnings.push(error instanceof HubError ? error.message : `Cannot inspect ${file}.`); }
    // Skills, one level deep; of two with one name, the first of these folders is listed. A project's skills.json can
    // leave out some by their folder's name (`exclude`), also of the computer's own. The computer's skills.json does so in
    // every project, plugins' and projects' skills too: that is each skill's switch here (`agy -p /skills`, agy 1.6.4, 2026-12-26).
    const chosen = path.join(root, 'skills.json'); let own: ReturnType<typeof readConfig> | null = null; try { own = readConfig(chosen); } catch (error) { result.warnings.push(error instanceof HubError ? error.message : `Cannot inspect ${chosen}.`); }
    const off = new Set<unknown>(Array.isArray(own?.data.exclude) ? own.data.exclude : []);
    const switched = (id: string | null, name: string) => { const skill = id && result.extensions.find((item) => item.id === id); if (!skill || !own) return; skill.enabled = !off.has(name); this.handles.set(id, { file: chosen, engine: 'gemini', scope: 'user', directory, hash: own.hash, slot: name, kind: 'skill' }); };
    const folders = [...(directory ? AGY_PROJECT_ROOTS.map((name) => ({ scope: 'project' as const, folder: path.join(directory, name, 'skills') })) : []),
      ...[path.join(root, 'skills'), path.join(root, '..', 'antigravity-cli', 'skills'), path.join(this.home, '.agents', 'skills')].map((folder) => ({ scope: 'user' as const, folder }))];
    const left = new Set<string>(); if (directory) for (const name of AGY_PROJECT_ROOTS) try { const { exclude } = readConfig(path.join(directory, name, 'skills.json')).data; if (Array.isArray(exclude)) for (const skill of exclude) if (typeof skill === 'string') left.add(skill); } catch { /* Not readable: agy reads nothing from it either. */ }
    for (const { scope, folder } of folders) try {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true }).slice(0, 200)) if (entry.isDirectory() && !left.has(entry.name)) { const id = inspect(path.join(folder, entry.name, 'SKILL.md'), 'gemini', scope, 'skill', entry.name); if (id) { left.add(entry.name); switched(id, entry.name); } }
    } catch { /* No skills there. */ }
    const switches = path.join(root, 'config.json'); let state: ReturnType<typeof readConfig> | null = null; try { state = readConfig(switches); } catch (error) { result.warnings.push(error instanceof HubError ? error.message : `Cannot inspect ${switches}.`); }
    let plugins: fs.Dirent[] = []; try { plugins = fs.readdirSync(path.join(root, 'plugins'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).slice(0, 100); } catch { /* No plugins. */ }
    for (const folder of plugins) {
      let servers: string[] = []; try { servers = Object.keys(object(readConfig(path.join(root, 'plugins', folder.name, 'mcp_config.json')).data.mcpServers)).slice(0, 20); } catch { /* No servers of its own. */ }
      const id = inspect(path.join(root, 'plugins', folder.name, 'plugin.json'), 'gemini', 'user', 'plugin', folder.name, { origin: folder.name === GEMINI_PLUGIN_NAME ? 'trace' : 'gemini-computer', ...(servers.length ? { note: `Its MCP servers: ${servers.join(', ')}` } : {}) });
      const listed = id && result.extensions.find((e) => e.id === id); if (!listed) continue;
      // Trace's own skill is listed once, as Trace's (`own`).
      if (folder.name !== GEMINI_PLUGIN_NAME) try { for (const child of fs.readdirSync(path.join(root, 'plugins', folder.name, 'skills'), { withFileTypes: true }).slice(0, 100)) if (child.isDirectory()) inspect(path.join(root, 'plugins', folder.name, 'skills', child.name, 'SKILL.md'), 'gemini', 'user', 'skill', child.name, { parent: id }); } catch { /* No skills. */ }
      if (!state) continue;
      listed.enabled = object(object(state.data.plugins)[folder.name]).enabled !== false; this.handles.set(id, { file: switches, engine: 'gemini', scope: 'user', directory, hash: state.hash, slot: folder.name, kind: 'plugin' });
    }
  }
  private configExtensions(data: ObjectMap, file: string, engine: CLIEngine, scope: 'user' | 'project', directory: string | null, hash: string, result: ConfigInventory) {
    const plugins = object(engine === 'claude' ? data.enabledPlugins : data.plugins);
    for (const [name, setting] of Object.entries(plugins)) { if (name === '_default') continue; const id = randomUUID(); this.handles.set(id, { file, engine, scope, directory, hash, slot: name, kind: 'plugin' }); result.extensions.push({ id, engine, scope, kind: 'plugin', name, path: file, enabled: engine === 'claude' ? setting === true : object(setting).enabled !== false, preview: `Configured plugin: ${name}\nActivation is read from ${file}.`, origin: engine === 'claude' ? 'claude-plugins' : placeOf(engine, scope) }); }
    for (const name of Object.keys(object(data.hooks))) result.extensions.push({ id: randomUUID(), engine, scope, kind: 'hook', name, path: file, enabled: null, preview: `Hook event: ${name}\nCommands are kept private and are never executed by discovery. Inspect the source file in your editor.`, origin: placeOf(engine, scope) });
  }
  /**
   * The lines for what lives on claude.ai and in ChatGPT, not on this computer. Claude.ai's connectors: the names Claude
   * Code wrote in `claudeAiMcpEverConnected` (~/.claude.json: connectors it connected to here before), only the names;
   * the full list is on claude.ai. Codex's ChatGPT apps: the apps its config.toml has settings for (`[apps.<id>]`), named
   * by their tools' prefix (`github.create_commit`: github), else not named. Only names are read, never a token.
   */
  private notes(directory: string | null): ToolNote[] {
    const notes: ToolNote[] = [{ origin: 'trace', text: 'Trace also gives each channel its channel tools while it runs, and each bot only the skills and apps you give it, unless its Use my Claude.ai connectors and plugins too switch is on.' }];
    let connectors: string[] = []; try { const user = readConfig(this.file('claude', 'user', directory)).data; connectors = (Array.isArray(user.claudeAiMcpEverConnected) ? user.claudeAiMcpEverConnected : []).filter((name: unknown): name is string => typeof name === 'string').map((name: string) => name.replace(/^claude\.ai /, '').slice(0, 80)).slice(0, 100); } catch { /* Not readable. */ }
    notes.push({ origin: 'claude-account', text: connectors.length ? 'Claude.ai connectors you set up on claude.ai are also available to Claude Code. These have connected on this computer before; claude.ai has the full list.' : 'Claude.ai connectors you set up on claude.ai are also available to Claude Code.', link: { label: 'Open connectors on claude.ai', url: 'https://claude.ai/customize/connectors' }, ...(connectors.length ? { names: connectors.sort((a, b) => a.localeCompare(b)) } : {}) });
    let apps: string[] = []; try { const codex = readConfig(this.file('codex', 'user', directory)).data; apps = [...new Set(Object.values(object(codex.apps)).map((app) => Object.keys(object(object(app).tools)).map((tool) => tool.split('.')[0]).find((prefix) => /^[a-z0-9_-]{1,40}$/i.test(prefix)) ?? '').filter(Boolean))].slice(0, 50); } catch { /* Not readable. */ }
    notes.push({ origin: 'codex-account', text: apps.length ? 'Apps you connect in ChatGPT are also available to Codex when it is signed in with ChatGPT. Codex has settings for these here; ChatGPT has the full list.' : 'Apps you connect in ChatGPT are also available to Codex when it is signed in with ChatGPT.', link: { label: 'Open ChatGPT settings', url: 'https://chatgpt.com/#settings' }, ...(apps.length ? { names: apps.sort((a, b) => a.localeCompare(b)) } : {}) });
    return notes;
  }
  mutate(request: Extract<HubRequest, { action: 'toggle-server' | 'remove-server' | 'toggle-extension' }>) {
    const source = this.source(request.id); if (!source) throw new HubError('CONFIG_REFERENCE', 'Refresh configuration before editing.');
    if (request.action === 'toggle-extension') {
      if (source.kind === 'server') throw new HubError('CONFIG_REFERENCE', 'Invalid extension reference.');
      updateConfig(source.file, source.hash, (data) => {
        if (source.kind === 'skill' && source.engine === 'gemini') { const others = (Array.isArray(data.exclude) ? data.exclude : []).filter((name: unknown) => name !== source.slot); data.exclude = request.enabled ? others : [...others, source.slot]; }
        else if (source.kind === 'skill') { data.skills ??= {}; data.skills.config ??= []; const match = data.skills.config.find((s: ObjectMap) => s.path === source.slot); if (match) match.enabled = request.enabled; else data.skills.config.push({ path: source.slot, enabled: request.enabled }); }
        else if (source.engine === 'claude') { data.enabledPlugins ??= {}; data.enabledPlugins[source.slot] = request.enabled; }
        else { data.plugins ??= {}; data.plugins[source.slot] ??= {}; data.plugins[source.slot].enabled = request.enabled; }
      }); return;
    }
    if (source.kind !== 'server') throw new HubError('CONFIG_REFERENCE', 'Invalid server reference.');
    // Verify the inspected server file even when Claude stores the toggle elsewhere.
    if (readConfig(source.file).hash !== source.hash) throw new HubError('CONFIG_CHANGED', 'Configuration changed. Refresh before editing.');
    if (request.action === 'toggle-server' && source.engine === 'claude') {
      if (!source.directory) throw new HubError('PROJECT_REQUIRED', 'Claude server enablement is scoped to a project. Select a project first.');
      const target = source.scope === 'project' ? path.join(source.directory, '.claude', 'settings.local.json') : this.file('claude', 'user', source.directory);
      updateConfig(target, target === source.file ? source.hash : null, (data) => { let config = data; let key = 'disabledMcpjsonServers'; if (source.scope === 'user') { data.projects ??= {}; const project = claudeProjectKey(data.projects, source.directory!); data.projects[project] ??= {}; config = data.projects[project]; key = 'disabledMcpServers'; } const names = new Set<string>(config[key] ?? []); request.enabled ? names.delete(source.slot) : names.add(source.slot); config[key] = [...names]; });
    } else updateConfig(source.file, source.hash, (data) => { const key = source.engine === 'codex' ? 'mcp_servers' : 'mcpServers'; const servers = source.local && source.directory ? object(object(object(data.projects)[claudeProjectKey(data.projects, source.directory)]).mcpServers) : object(data[key]); if (request.action === 'remove-server') delete servers[source.slot]; else if (source.engine === 'gemini') servers[source.slot].disabled = !request.enabled; else servers[source.slot].enabled = request.enabled; });
    for (const handles of this.generations) handles.delete(request.id);
  }
  add(request: Extract<HubRequest, { action: 'add-server' }>) {
    const directory = this.directory(request.directory);
    if (request.engine === 'gemini') {
      // agy keeps servers for every project only, and takes environment values, not names: Trace never writes a value.
      if (request.scope === 'project') throw new HubError('GEMINI_SCOPE', 'Gemini CLI keeps its servers for you, in every project. Choose Only me for it.');
      if (request.envNames.length) throw new HubError('GEMINI_ENV', 'Gemini CLI needs the values of environment variables in its own file. Add this server for Gemini CLI with agy mcp add -e in a terminal.');
      updateConfig(path.join(geminiConfigRoot(), 'mcp_config.json'), null, (data) => { data.mcpServers = object(data.mcpServers); if (Object.hasOwn(data.mcpServers, request.name)) throw new HubError('SERVER_EXISTS', 'A server with this name already exists. Remove it explicitly before replacing it.'); data.mcpServers[request.name] = request.url ? { serverUrl: request.url, disabled: false } : { command: request.command, args: request.args, disabled: false }; });
      return;
    }
    const file = this.file(request.engine, request.scope, directory);
    updateConfig(file, null, (data) => { const key = request.engine === 'claude' ? 'mcpServers' : 'mcp_servers'; data[key] ??= {}; if (Object.hasOwn(data[key], request.name)) throw new HubError('SERVER_EXISTS', 'A server with this name already exists. Remove it explicitly before replacing it.');
      data[key][request.name] = request.url ? { ...(request.engine === 'claude' ? { type: 'http' } : {}), url: request.url } : { command: request.command, args: request.args, ...(request.engine === 'claude' ? { env: Object.fromEntries(request.envNames.map((name) => [name, '${' + name + '}'])) } : { env_vars: request.envNames }) };
    });
  }
}
