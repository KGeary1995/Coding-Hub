import type { ChatCommand, ChatCommandSource } from '../../../shared/chat-commands';
import type { SeatEngine } from '../../../shared/types';

/**
 * The slash commands a chat's message box lists (CommandMenu.tsx, docs/reference.md "Chat commands"): what the agent
 * itself listed (shared/chat-commands.ts), Trace's own, and the terminal commands a chat cannot run, greyed. Checked
 * live 2026-12-09 with Claude Code 2.1.339 in stream-json mode: /context, /usage, /model sonnet ("for this session
 * only"), /effort, /mcp, /config, /rename, /output-style and /reload-plugins answer as a reply; /focus answers "isn't
 * available here yet"; /color colours a terminal prompt bar; /clear starts another conversation under the same run
 * (conversation_reset), which the chat's thread, resume and usage would not follow, so Trace starts a new chat instead.
 * Codex's app server (0.174) takes no slash commands: they are its terminal's own.
 */

/** `send`: sent to the agent as written; `trace`: Trace does it (send() in ChatView); `terminal`: works only in the agent's terminal. */
export type CommandUse = 'send' | 'trace' | 'terminal';
export interface MenuCommand { name: string; description: string; use: CommandUse;
  /** Where it comes from (Trace's, terminal-only, or as its agent listed it), and that as the list says it. */
  source: ChatCommandSource | 'trace' | 'terminal'; from: string; hint?: string; aliases?: string[];
  /** A terminal-only command's line: why it is not run here, and what to do instead. */
  note?: string }

const FROM: Record<Exclude<ChatCommandSource, 'agent'>, string> = { claude: 'Claude Code', user: 'Your skill', project: 'Project skill', skill: 'Skill', plugin: 'Plugin', mcp: 'MCP prompt' };
/** The order of an empty search: Trace's, the agent's built-ins, then the person's skills, plugins and MCP prompts, terminal-only last. */
const RANK: Record<MenuCommand['source'], number> = { trace: 0, claude: 1, agent: 1, user: 2, project: 3, skill: 4, plugin: 5, mcp: 6, terminal: 9 };

/** Claude Code's own, as 2.1.339 describes them: listed until the chat's Claude lists its commands (a chat taken up after a restart may not again). */
const CLAUDE_BUILT_IN: ChatCommand[] = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', source: 'claude', hint: '<optional custom summarization instructions>' },
  { name: 'context', description: 'Show current context usage', source: 'claude' },
  { name: 'usage', description: 'Show session cost, plan usage, and what\'s contributing to your limits', source: 'claude', aliases: ['cost', 'stats'] },
  { name: 'model', description: 'Set the AI model for Claude Code', source: 'claude', hint: '<model>' },
  { name: 'effort', description: 'Set the model\'s effort level', source: 'claude', hint: '<low|medium|high|xhigh|max|auto>' },
  { name: 'rename', description: 'Rename the current conversation', source: 'claude', hint: '[name]' },
  { name: 'mcp', description: 'Manage MCP servers', source: 'claude' },
  { name: 'init', description: 'Initialize a new CLAUDE.md file with codebase documentation', source: 'claude' },
  { name: 'security-review', description: 'Complete a security review of the pending changes on the current branch', source: 'claude' },
];
/** Claude's commands that do nothing in a chat (checked live, above). */
const CLAUDE_TERMINAL: Record<string, string> = { focus: 'In a chat it answers that it is not available here.', color: 'It colours the terminal’s prompt bar, which a chat does not have.' };
/** Claude's /clear and its aliases, which Trace's /clear replaces. */
const CLAUDE_CLEAR = new Set(['clear', 'reset', 'new']);
/** Codex's terminal commands people reach for most, worded as codex-cli 0.174 words them. */
const CODEX_TERMINAL: { name: string; description: string; note?: string }[] = [
  { name: 'model', description: 'Choose what model and reasoning effort to use', note: 'Choose the model under Settings on this channel’s tile.' },
  { name: 'status', description: 'Show current session configuration and token usage', note: 'The tile’s footer shows this chat’s context and tokens.' },
  { name: 'diff', description: 'Show git diff (including untracked files)', note: 'Changes shows this project’s diff.' },
  { name: 'review', description: 'Review my current changes and find issues', note: 'Ask for a review in your own words instead.' },
  { name: 'init', description: 'Create an AGENTS.md file with instructions for Codex', note: 'Ask Codex to write AGENTS.md in your own words instead.' },
  { name: 'mcp', description: 'List MCP tools' },
];

/** What Trace's /clear says it does, for an agent. */
const clearText = (agent: string) => `Start a new conversation in this channel; the old one stays in ${agent}’s history`;
/** Why /clear (/new, /reset) is not run from a phone or another computer's tab: the host refuses it too (`clearRefused` in pty-manager.ts). */
const CLEAR_ON_COMPUTER = '/clear starts a new conversation only from this chat on the computer it runs on, sent on its own. Open the chat there, then send it.';

/**
 * The list for a chat. `reported`: what its agent listed (undefined until it does); `agent`: its name; `aside`: whether a
 * side question can be asked here (/btw). Claude's /clear becomes Trace's; Codex gets Trace's /compact and /clear, and
 * its common terminal commands greyed; an ACP agent's (Gemini, Hermes) are its own, as it listed them. `remote`: the list of a
 * phone or another computer's tab, where /clear is greyed with why (Trace starts a new conversation only from the chat on its own computer).
 */
export function chatCommands({ engine, agent, reported, aside, remote = false }: { engine: SeatEngine; agent: string; reported: ChatCommand[] | undefined; aside: boolean; remote?: boolean }): MenuCommand[] {
  const list: MenuCommand[] = []; const cli = engine === 'claude' ? 'Claude Code' : agent;
  const clear = (name: string, aliases: string[]): MenuCommand => remote ? { name: 'clear', description: clearText(name), source: 'terminal', from: 'On the computer', use: 'terminal', aliases, note: CLEAR_ON_COMPUTER } : { name: 'clear', description: clearText(name), source: 'trace', from: 'Trace', use: 'trace', aliases };
  const terminal = (name: string, description: string, note?: string): MenuCommand => ({ name, description, source: 'terminal', from: 'Terminal only', use: 'terminal', note: `/${name} works only in ${cli}’s terminal.${note ? ` ${note}` : ''}` });
  if (aside) list.push({ name: 'btw', description: 'Ask a side question about this conversation without adding it', source: 'trace', from: 'Trace', use: 'trace', hint: '<question>' });
  if (engine === 'claude') {
    list.push(clear('Claude Code', ['new', 'reset']));
    for (const command of reported ?? CLAUDE_BUILT_IN) {
      if (CLAUDE_CLEAR.has(command.name) || command.name === 'btw') continue;
      const aliases = command.aliases?.filter((alias) => !CLAUDE_CLEAR.has(alias));
      if (command.source === 'claude' && CLAUDE_TERMINAL[command.name]) { list.push(terminal(command.name, command.description, CLAUDE_TERMINAL[command.name])); continue; }
      list.push({ name: command.name, description: command.description, source: command.source, from: command.source === 'agent' ? agent : FROM[command.source], use: 'send', ...(command.hint ? { hint: command.hint } : {}), ...(aliases?.length ? { aliases } : {}) });
    }
  } else if (engine === 'codex') {
    list.push({ name: 'compact', description: 'Free up context by summarizing the conversation so far', source: 'trace', from: 'Trace', use: 'trace' });
    list.push(clear('Codex', ['new']));
    for (const command of CODEX_TERMINAL) list.push(terminal(command.name, command.description, command.note));
  } else for (const command of reported ?? []) if (command.name !== 'btw' || !aside) list.push({ name: command.name, description: command.description, source: 'agent', from: agent, use: 'send', ...(command.hint ? { hint: command.hint } : {}) });
  return list;
}

/** What follows the `/` while the whole message is one command being typed ('' for `/` alone); null otherwise. */
export function typedCommand(text: string): string | null { const match = /^\/([^\s/]*)$/.exec(text); return match ? match[1] : null; }

const groupOf = (command: MenuCommand) => RANK[command.source] ?? 4;
/** How well a command matches what was typed (lower is better), or null when it does not. */
function score(command: MenuCommand, query: string): number | null {
  const name = command.name.toLowerCase(); const aliases = (command.aliases ?? []).map((alias) => alias.toLowerCase());
  if (!query) return 0;
  if (name === query || aliases.includes(query)) return 0;
  if (name.startsWith(query)) return 1;
  if (aliases.some((alias) => alias.startsWith(query))) return 2;
  if (name.split(/[:_-]+/).some((part) => part.startsWith(query))) return 3;
  if (name.includes(query)) return 4;
  if (query.length >= 3 && command.description.toLowerCase().includes(query)) return 5;
  return null;
}
/** At most this many shown: a long list scrolls, and narrowing it is a letter away. */
export const MAX_SHOWN = 200;
/** The commands matching what was typed, best first: by name, then alias, then a word in the name, then the description. */
export function matchCommands(list: MenuCommand[], typed: string): MenuCommand[] {
  const query = typed.toLowerCase();
  return list.flatMap((command) => { const rank = score(command, query); return rank === null ? [] : [{ command, rank }]; })
    .sort((a, b) => a.rank - b.rank || groupOf(a.command) - groupOf(b.command) || a.command.name.localeCompare(b.command.name))
    .slice(0, MAX_SHOWN).map(({ command }) => command);
}

/** The listed command a message starts with (by name or alias), and what follows it; null when it starts with none. */
export function commandOf(message: string, list: MenuCommand[]): { command: MenuCommand; rest: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(message.trim()); if (!match) return null;
  const name = match[1].toLowerCase(); const command = list.find((item) => item.name.toLowerCase() === name || item.aliases?.some((alias) => alias.toLowerCase() === name));
  return command ? { command, rest: (match[2] ?? '').trim() } : null;
}

/**
 * What sending a message does with a command it starts with: `send` it as written (the agent's own, /btw, or no
 * command), `refuse` it with why (it stays in the box), or one of Trace's: `clear` (a new conversation) or `compact` (Codex's).
 */
export type CommandStep = { kind: 'send' } | { kind: 'refuse'; why: string } | { kind: 'clear' } | { kind: 'compact' };
/**
 * `images`: the message has pictures attached. Trace's commands take neither words nor pictures after them, so /clear
 * (/new, /reset) with either is refused, as /compact with words is: sent as a message, the agent's own /clear would start a
 * conversation the thread, its resume and its usage do not follow.
 */
export function commandStep(message: string, list: MenuCommand[], busy: boolean, images = false): CommandStep {
  const found = commandOf(message, list); if (!found || found.command.use === 'send') return { kind: 'send' };
  const { command, rest } = found; const typed = message.trim().split(/\s+/)[0];
  if (command.use === 'terminal') return { kind: 'refuse', why: command.note ?? `/${command.name} works only in the terminal.` };
  if (command.name === 'clear') return rest ? { kind: 'refuse', why: `${typed} starts a new conversation and takes no words: send it alone, then write your message once the chat has started again.` }
    : images ? { kind: 'refuse', why: `${typed} starts a new conversation and takes no pictures: send it alone, then attach them to your first message.` }
    : busy ? { kind: 'refuse', why: `Send ${typed} once the reply has ended, or stop it first.` } : { kind: 'clear' };
  if (command.name === 'compact') return rest ? { kind: 'refuse', why: 'Codex compacts without instructions: send /compact alone.' } : images ? { kind: 'refuse', why: 'Send /compact alone, without pictures.' } : busy ? { kind: 'refuse', why: 'Send /compact once the reply has ended.' } : { kind: 'compact' };
  return { kind: 'send' };
}
