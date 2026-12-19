/**
 * Slash commands a chat's agent reports, for the list under the message box (src/components/chat/command-menu-model.ts).
 * Claude Code (2.1.339, checked 2026-12-09) lists every command its structured mode runs in its answer to `initialize`
 * (`commands`: name, description, argumentHint, builtin, aliases, menuDescription, descriptionEnding) and the whole list
 * again as `system`/`commands_changed` when it changes (an MCP server's prompts arriving). ACP agents (agy, Hermes) send
 * `available_commands_update` (name, description, input.hint). Codex's app server lists none: its slash commands are its
 * terminal's own.
 */

/**
 * Where a command comes from. `claude`: built into Claude Code; `user`: the person's own skill (~/.claude/skills);
 * `project`: the project's; `skill`: another skill Claude lists (one synced from claude.ai, say); `plugin`; `mcp`: an MCP
 * server's prompt; `agent`: listed by an ACP agent.
 */
export type ChatCommandSource = 'claude' | 'user' | 'project' | 'skill' | 'plugin' | 'mcp' | 'agent';
export interface ChatCommand { name: string; description: string; source: ChatCommandSource; hint?: string; aliases?: string[] }

/** At most this many, each description this long: Claude lists over 250 with a few skills installed, some described in a page of text. */
export const MAX_COMMANDS = 400; export const COMMAND_DESCRIPTION = 140; const HINT = 80;
const NAME = /^[A-Za-z0-9][\w.:@-]{0,99}$/;
const text = (value: unknown) => typeof value === 'string' ? value : '';
/** One line, cut at a word near `limit`. */
export function oneLine(value: string, limit = COMMAND_DESCRIPTION) {
  const line = value.replace(/\s+/g, ' ').trim(); if (line.length <= limit) return line;
  const cut = line.slice(0, limit - 1); const space = cut.lastIndexOf(' '); return `${space > limit / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * Claude Code's list (its `initialize` answer's `commands`, or `commands_changed`). Names Claude marks internal (`__…`)
 * are left out; the short menu wording is preferred, and the source Claude appends to a description (" (user)") is
 * taken off it and read as the source.
 */
export function claudeCommands(list: unknown): ChatCommand[] {
  if (!Array.isArray(list)) return [];
  const found = new Map<string, ChatCommand>();
  for (const raw of list) {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>; const name = text(item.name);
    if (!NAME.test(name) || found.has(name) || found.size >= MAX_COMMANDS) continue;
    const ending = text(item.descriptionEnding); const full = text(item.description);
    const description = oneLine(text(item.menuDescription) || (ending && full.endsWith(ending) ? full.slice(0, -ending.length) : full));
    const source: ChatCommandSource = item.builtin === true ? 'claude' : name.startsWith('mcp__') || /\bMCP\b/.test(ending) ? 'mcp' : /\bproject\b/.test(ending) ? 'project' : name.includes(':') ? 'plugin' : /\buser\b/.test(ending) ? 'user' : 'skill';
    const hint = oneLine(text(item.argumentHint), HINT); const aliases = (Array.isArray(item.aliases) ? item.aliases : []).map(text).filter((alias) => NAME.test(alias) && alias !== name).slice(0, 5);
    found.set(name, { name, description, source, ...(hint ? { hint } : {}), ...(aliases.length ? { aliases } : {}) });
  }
  return [...found.values()];
}

/** An ACP agent's `availableCommands`. */
export function acpCommands(list: unknown): ChatCommand[] {
  if (!Array.isArray(list)) return [];
  const found = new Map<string, ChatCommand>();
  for (const raw of list) {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>; const name = text(item.name);
    if (!NAME.test(name) || found.has(name) || found.size >= MAX_COMMANDS) continue;
    const input = item.input && typeof item.input === 'object' ? item.input as Record<string, unknown> : {}; const hint = oneLine(text(input.hint), HINT);
    found.set(name, { name, description: oneLine(text(item.description)), source: 'agent', ...(hint ? { hint } : {}) });
  }
  return [...found.values()];
}

const SOURCES: ReadonlySet<unknown> = new Set<ChatCommandSource>(['claude', 'user', 'project', 'skill', 'plugin', 'mcp', 'agent']);
/**
 * A command list from another computer (a linked computer or the computer a phone follows, which may run another Trace):
 * only well-formed commands are kept, each cut to the limits above, so a malformed list cannot break the box that lists them.
 */
export function knownCommands(list: unknown): ChatCommand[] {
  if (!Array.isArray(list)) return [];
  const found: ChatCommand[] = [];
  for (const raw of list) {
    if (found.length >= MAX_COMMANDS) break;
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof item.name !== 'string' || !NAME.test(item.name) || !SOURCES.has(item.source) || found.some((command) => command.name === item.name)) continue;
    const hint = oneLine(text(item.hint), HINT); const aliases = (Array.isArray(item.aliases) ? item.aliases : []).filter((alias): alias is string => typeof alias === 'string' && NAME.test(alias) && alias !== item.name).slice(0, 5);
    found.push({ name: item.name, description: oneLine(text(item.description)), source: item.source as ChatCommandSource, ...(hint ? { hint } : {}), ...(aliases.length ? { aliases } : {}) });
  }
  return found;
}
