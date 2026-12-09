/**
 * What the bot editor offers to choose from (docs/bots.md, section 6): the skills Trace already lists in
 * Settings → Tools (the hub's `inventory`), each turned into a bot's skill, or the reason it cannot be one. The
 * host's checks are the same limits (electron/services/bots/store.ts); these only say so before a save would.
 */
import type { BotSkill } from './bots';
import type { CLIEngine, LocalExtension } from './types';

export const MAX_BOT_SKILLS = 20;
/** A bot skill's text, at most; the inventory reads the first 32,000 characters of a SKILL.md, so a longer file is too long anyway. */
export const MAX_SKILL_TEXT = 20_000;
const MAX_SKILL_NAME = 80; const MAX_SKILL_USE = 500; const INVENTORY_PREVIEW = 32_000;

/** One to choose: `value` when it can be added, `added` when the bot has it, `problem` (why not) otherwise. */
export interface Choice<T> { key: string; name: string; detail: string; where: string; value?: T; added?: true; problem?: string }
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
 * characters, or empty, is listed with why; one the bot has by that name already is listed as added.
 */
export function skillChoices(extensions: readonly (LocalExtension & { preview: string })[], have: readonly BotSkill[]): Choice<BotSkill>[] {
  const names = new Set(have.map((skill) => skill.name.trim().toLowerCase()));
  return ordered(extensions.filter((item) => item.kind === 'skill').map((item): Choice<BotSkill> => {
    const file = readSkillFile(item.preview); const name = cut((file.name || item.name).trim(), MAX_SKILL_NAME); const description = cut(file.description.replace(/\s+/g, ' ').trim(), MAX_SKILL_USE);
    const base = { key: item.id, name, detail: description, where: skillPlace(item) };
    if (names.has(name.toLowerCase())) return { ...base, added: true as const };
    if (item.preview.length >= INVENTORY_PREVIEW || file.body.length > MAX_SKILL_TEXT) return { ...base, problem: `Too long for a bot: its instructions are over ${MAX_SKILL_TEXT.toLocaleString('en-US')} characters.` };
    if (!file.body) return { ...base, problem: 'Its SKILL.md has no instructions.' };
    return { ...base, value: { name, description, instructions: file.body } };
  }));
}

/** The choices whose name, description, address or place hold every word typed. */
export function findChoices<T>(choices: readonly Choice<T>[], query: string): Choice<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter((choice) => { const text = `${choice.name} ${choice.detail} ${choice.where}`.toLowerCase(); return words.every((word) => text.includes(word)); });
}
