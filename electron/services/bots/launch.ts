import fs from 'node:fs';
import path from 'node:path';
import type { BotApp } from '../../../shared/bots';
import { MAX_PROMPT } from './fresh';

/**
 * A bot's chat launch (docs/bots.md, section 3): its system prompt joins the one the launch already has, as one value,
 * since whether a CLI takes two of the same flag was not checked. Claude Code: `--append-system-prompt` (shared memory's
 * context, auto-memory.ts), or one added before `--mcp-config`, which takes a list and must stay last. Codex:
 * `--config developer_instructions=…` (a TOML string written as JSON, as auto-memory writes it), or one built by
 * `instructions` (which keeps the person's own first) when there is none.
 */
export function withBotPrompt(engine: 'claude' | 'codex', args: string[], text: string, instructions: (text: string) => string): string[] {
  const prompt = text.slice(0, MAX_PROMPT); const next = [...args];
  if (engine === 'claude') {
    const at = next.indexOf('--append-system-prompt');
    if (at >= 0 && at + 1 < next.length) { next[at + 1] = `${prompt}\n\n${next[at + 1]}`; return next; }
    const list = next.indexOf('--mcp-config'); next.splice(list >= 0 ? list : next.length, 0, '--append-system-prompt', prompt); return next;
  }
  const at = next.findIndex((arg, index) => index > 0 && next[index - 1] === '--config' && arg.startsWith('developer_instructions='));
  if (at >= 0) {
    let value: string; try { value = JSON.parse(next[at].slice('developer_instructions='.length)) as string; } catch { value = ''; }
    next[at] = `developer_instructions=${JSON.stringify(`${prompt}\n\n${value}`.trim())}`; return next;
  }
  next.push('--config', `developer_instructions=${JSON.stringify(instructions(prompt))}`); return next;
}

/** A server name Claude Code and Codex take as a key. */
const serverName = (name: string, taken: Set<string>) => { let base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app'; if (base === 'coding-hub-memory' || base === 'trace-channels') base = `bot-${base}`; let key = base; for (let i = 2; taken.has(key); i++) key = `${base}-${i}`; taken.add(key); return key; };
/**
 * A Claude Code bot's apps (remote MCP servers, https) as one more `--mcp-config` file: written to the bot's folder in
 * Trace's storage and added to the list, which stays last. Null when the bot has none.
 */
export function withBotApps(args: string[], apps: BotApp[], folder: string): string[] {
  if (!apps.length) return args;
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); const file = path.join(folder, 'apps.mcp.json'); const taken = new Set<string>();
  fs.writeFileSync(file, JSON.stringify({ mcpServers: Object.fromEntries(apps.map((app) => [serverName(app.name, taken), { type: 'http', url: app.url }])) }), { mode: 0o600 });
  return args.includes('--mcp-config') ? [...args, file] : [...args, '--mcp-config', file];
}
