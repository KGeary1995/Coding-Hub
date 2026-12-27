/**
 * What the bot editor offers to choose from (docs/bots.md, section 6): the skills and MCP servers Trace already lists in
 * Settings → Tools (the hub's `inventory`), each turned into a bot's skill or app, or the reason it cannot be one. The
 * host's checks are the same limits (electron/services/bots/store.ts); these only say so before a save would.
 */
import type { BotApp, BotEngine, BotSkill } from './bots';
import { validModel } from './agent-definition';
import { modelValue } from './schemas';
import type { CLIEngine, LocalExtension, MCPConfig } from './types';
import type { ToolOrigin } from './tool-sources';

export const MAX_BOT_SKILLS = 20; export const MAX_BOT_APPS = 10;
/** A bot skill's text, at most; the inventory reads the first 32,000 characters of a SKILL.md, so a longer file is too long anyway. */
export const MAX_SKILL_TEXT = 20_000;
const MAX_SKILL_NAME = 80; const MAX_SKILL_USE = 500; const INVENTORY_PREVIEW = 32_000;

/**
 * Whether a bot's model can be saved: blank (the agent's default), or a model ID as its channel takes it: a built-in
 * engine's as a channel's (`modelValue`, letters, digits and . _ : / [ ] -), a custom agent's as its definition's
 * (`validModel`, AGENT_MODEL: also @ and +, at most 120). Checked after trimming.
 */
export function validBotModel(engine: BotEngine['engine'], model: string): boolean {
  const value = model.trim(); return value === '' || (engine === 'custom' ? validModel(value) : modelValue(value) === value);
}
/** What to fix in a model that cannot be saved, in words. */
export const botModelRule = (engine: BotEngine['engine']) => engine === 'custom' ? 'Use the model’s name as the agent lists it (letters, digits and . _ : / @ + -, starting with a letter or digit, at most 120 characters), or leave it blank for the agent’s default.' : 'Use a model’s exact ID (letters, digits and . _ : / [ ] -, at most 160 characters), or leave it blank for the agent’s default.';
/** One to choose: `value` when it can be added, `added` when the bot has it, `problem` (why not) otherwise. */
export interface Choice<T> { key: string; name: string; detail: string; where: string; value?: T; added?: true; problem?: string;
  /** The Settings → Tools group it is listed in (shared/tool-sources.ts), so the picker groups the same way. */ origin?: ToolOrigin }
/** Those that can be added first, then those added, then those that cannot be; by name within each. */
const ordered = <T>(list: Choice<T>[]) => { const rank = (choice: Choice<T>) => choice.problem ? 2 : choice.added ? 1 : 0; return list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)); };

const ENGINE: Record<CLIEngine, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/**
 * A SKILL.md's front matter (`name`, `description`) and its instructions after it. Values may be quoted or folded over
 * indented lines (`description: >`); other keys are left out.
 */
export function readSkillFile(text: string): { name: string; description: string; body: string } {
  const source = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'); const head = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  if (!head) return { name: '', description: '', body: source.trim() };
  const fields: Record<string, string> = {}; const lines = head[1].split('\n');
  for (let at = 0; at < lines.length; at++) {
    const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[at]); if (!field) continue;
    let value = field[2].trim();
    if (/^[>|][-+]?$/.test(value) || value === '') { const more: string[] = []; while (at + 1 < lines.length && /^\s+\S/.test(lines[at + 1])) more.push(lines[++at].trim()); value = more.join(value.startsWith('|') ? '\n' : ' '); }
    fields[field[1]] = value.replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
  }
  return { name: fields.name ?? '', description: fields.description ?? '', body: source.slice(head[0].length).trim() };
}

/** Where a skill comes from, in words: the CLI's own folder, the shared ~/.agents one, or the project's. */
export function skillPlace(extension: Pick<LocalExtension, 'engine' | 'scope' | 'path'>): string {
  const shared = /[\\/]\.agents[\\/]/.test(extension.path); const project = extension.scope === 'project';
  if (shared) return project ? 'This project’s .agents folder' : 'Your .agents folder (~/.agents)';
  return `${ENGINE[extension.engine]}, ${project ? 'this project' : 'on this computer'}`;
}

/**
 * The inventory's skills as a bot's skills: the SKILL.md's name (or its folder's), its description and its instructions,
 * copied in, since a bot's skills are part of its prompt (docs/bots.md, section 2). One whose text is over 20,000
 * characters, or empty, is listed with why; one the bot has by that name already is listed as added. Trace's own skill
 * (`setting`) is left out: every bot has it already.
 */
export function skillChoices(extensions: readonly (LocalExtension & { preview: string })[], have: readonly BotSkill[]): Choice<BotSkill>[] {
  const names = new Set(have.map((skill) => skill.name.trim().toLowerCase()));
  // One in ~/.agents/skills is listed for Codex and for Gemini CLI: it is one file, offered once.
  const files = new Set<string>(); const skills = extensions.filter((item) => item.kind === 'skill' && !item.setting && !files.has(item.path) && Boolean(files.add(item.path)));
  return ordered(skills.map((item): Choice<BotSkill> => {
    const file = readSkillFile(item.preview); const name = cut((file.name || item.name).trim(), MAX_SKILL_NAME); const description = cut(file.description.replace(/\s+/g, ' ').trim(), MAX_SKILL_USE);
    const plugin = item.parent ? extensions.find((other) => other.id === item.parent)?.name : undefined;
    const base = { key: item.id, name, detail: description, where: plugin ? `${ENGINE[item.engine]}, plugin ${plugin}` : item.note ? `${skillPlace(item)} · ${item.note}` : skillPlace(item), ...(item.origin ? { origin: item.origin } : {}) };
    if (names.has(name.toLowerCase())) return { ...base, added: true as const };
    if (item.preview.length >= INVENTORY_PREVIEW || file.body.length > MAX_SKILL_TEXT) return { ...base, problem: `Too long for a bot: its instructions are over ${MAX_SKILL_TEXT.toLocaleString('en-US')} characters.` };
    if (!file.body) return { ...base, problem: 'Its SKILL.md has no instructions.' };
    return { ...base, value: { name, description, instructions: file.body } };
  }));
}

/**
 * The inventory's MCP servers as a bot's apps. A bot's app is a remote server at an https address, saved as its name and
 * address only (Claude Code bots connect with `type: http`, launch.ts), so only those can be one. A server that runs a
 * program, uses SSE, is not https, signs in with a header, or has a query in its address (where keys usually are; the
 * inventory writes each value as `[redacted]`, which its URL turns into `%5Bredacted%5D`) is listed with why. Trace
 * copies no secret it can see into bots.json; one in the address's path it cannot tell apart, so the picker says to
 * check. The same address is listed once.
 */
export function appChoices(servers: readonly MCPConfig[], have: readonly BotApp[]): Choice<BotApp>[] {
  const added = new Set(have.map((app) => app.url.trim())); const seen = new Set<string>();
  const list = servers.flatMap((server): Choice<BotApp>[] => {
    const transport = server.transport; const where = `${ENGINE[server.engine]}, ${server.source.scope === 'project' ? 'this project' : 'on this computer'}`;
    const address = transport.type === 'stdio' ? '' : transport.url; const name = cut(server.name.trim() || 'App', MAX_SKILL_NAME);
    if (address) { if (seen.has(address)) return []; seen.add(address); }
    const base = { key: server.id, name, detail: transport.type === 'stdio' ? 'Runs a program on this computer' : address, where, ...(server.origin ? { origin: server.origin } : {}) };
    if (transport.type === 'stdio') return [{ ...base, problem: 'Not for bots: it runs a program on this computer, and a bot connects only to a remote server at an https address.' }];
    if (added.has(address)) return [{ ...base, added: true }];
    if (!/^https:\/\//i.test(address) || address.length > 500) return [{ ...base, problem: 'Not for bots: its address is not https, and a bot connects only over https.' }];
    if (transport.type === 'sse') return [{ ...base, problem: 'Not for bots: it uses the older SSE connection, and a bot connects over HTTP only.' }];
    if (hasQuery(address)) return [{ ...base, problem: 'Not for bots: its address has a query (after ?), which usually carries a key, and Trace does not copy keys into a bot.' }];
    if (transport.headerSecretNames.length) return [{ ...base, problem: `Not for bots: it signs in with ${transport.headerSecretNames.length === 1 ? 'a header' : 'headers'} (${transport.headerSecretNames.join(', ')}), and Trace does not copy secrets into a bot.` }];
    return [{ ...base, value: { name, url: address } }];
  });
  return ordered(list);
}

/** Whether an address has a query string (an unreadable address counts). */
const hasQuery = (address: string) => { try { return new URL(address).search !== ''; } catch { return true; } };

/** The choices whose name, description, address or place hold every word typed. */
export function findChoices<T>(choices: readonly Choice<T>[], query: string): Choice<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter((choice) => { const text = `${choice.name} ${choice.detail} ${choice.where}`.toLowerCase(); return words.every((word) => text.includes(word)); });
}
