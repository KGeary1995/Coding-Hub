/**
 * Where each tool Settings → Tools lists comes from (docs/reference.md, Tools): the groups it is shown in, in this order,
 * with a heading, one plain line about the group and the small badge each item in it carries. The bot editor's Choose a
 * skill and Choose an app use the same groups, so what is listed matches what Claude Code and Codex load.
 */
import type { CLIEngine } from './types';

export const TOOL_ORIGINS = ['trace', 'claude-project', 'claude-computer', 'claude-plugins', 'claude-account', 'codex-project', 'codex-computer', 'codex-account', 'gemini-project', 'gemini-computer'] as const;
export type ToolOrigin = (typeof TOOL_ORIGINS)[number];
export const TOOL_SOURCES: Record<ToolOrigin, { title: string; about: string; badge: string; engine: CLIEngine | null }> = {
  trace: { title: 'Added in Trace', about: 'What Trace sets up for your agents itself, such as shared memory. You can turn these off here.', badge: 'Trace', engine: null },
  'claude-project': { title: 'This project', about: 'Claude Code’s servers and skills saved with this project (.mcp.json and .claude), for everyone who opens it.', badge: 'Project', engine: 'claude' },
  'claude-computer': { title: 'This computer (Claude Code)', about: 'Claude Code’s own servers and skills on this computer (~/.claude.json and ~/.claude/skills), in every project.', badge: 'This computer', engine: 'claude' },
  'claude-plugins': { title: 'Installed plugins', about: 'Plugins you installed in Claude Code, each with the skills it brings.', badge: 'Installed', engine: 'claude' },
  'claude-account': { title: 'From your Claude.ai account', about: 'Plugins, skills and connectors you turned on at claude.ai. Claude Code loads them when you sign in with that account.', badge: 'Claude.ai', engine: 'claude' },
  'codex-project': { title: 'Codex: this project', about: 'Codex’s servers and skills saved with this project (.codex/config.toml and .agents/skills).', badge: 'Project', engine: 'codex' },
  'codex-computer': { title: 'Codex: this computer', about: 'Codex’s own servers, skills and plugins on this computer (~/.codex and ~/.agents), in every project.', badge: 'This computer', engine: 'codex' },
  'codex-account': { title: 'Codex: from your ChatGPT account', about: 'Apps you connect in ChatGPT, which Codex can use when it is signed in with ChatGPT.', badge: 'ChatGPT', engine: 'codex' },
  'gemini-project': { title: 'Gemini CLI: this project', about: 'Gemini CLI’s skills saved with this project (.agents/skills).', badge: 'Project', engine: 'gemini' },
  'gemini-computer': { title: 'Gemini CLI: this computer', about: 'Gemini CLI’s own servers, skills and plugins on this computer (~/.gemini/config and ~/.agents/skills), in every project.', badge: 'This computer', engine: 'gemini' },
};
/** A line about a group that is not one item: the connectors that live on claude.ai or in ChatGPT, with where to see them. */
export interface ToolNote { origin: ToolOrigin; text: string; link?: { label: string; url: string }; names?: string[] }

/** The groups that hold an item, in the order above, each with its items in the order given. */
export function groupByOrigin<T>(items: readonly T[], originOf: (item: T) => ToolOrigin): { origin: ToolOrigin; items: T[] }[] {
  const groups = new Map<ToolOrigin, T[]>(); for (const item of items) { const origin = originOf(item); groups.set(origin, [...(groups.get(origin) ?? []), item]); }
  return TOOL_ORIGINS.filter((origin) => groups.has(origin)).map((origin) => ({ origin, items: groups.get(origin)! }));
}
/** Whether every word typed is in the text (no words: all match). */
export const matchesWords = (text: string, query: string) => { const lower = text.toLowerCase(); return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => lower.includes(word)); };
