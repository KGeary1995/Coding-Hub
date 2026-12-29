/**
 * Safe actions (1.39.0): commands a Claude Code channel at Allow edits may run without asking, as Claude Code permission
 * rules passed in its --settings (`Bash(prefix:*)` matches a command starting with prefix, whatever options follow). They
 * look at the repository or run the project's own checks and build, which Trace's automatic checks run anyway; edits were
 * already allowed at this level, and anything else (installing, deleting, pushing, the network) still asks. Not at Ask,
 * where the person chose to be asked; Full access needs none. Codex at Allow edits already runs commands in the project
 * without asking. No git diff, log or show: a prefix cannot leave out `--output=<file>`, which writes any file (a Git
 * hook, outside Undo); Claude Code itself runs the forms of git it judges read-only without asking.
 */
export const SAFE_COMMANDS: readonly string[] = [
  'git status', 'pwd', 'ls',
  'npm test', 'npm run test', 'npm run typecheck', 'npm run type-check', 'npm run lint', 'npm run build',
  'pnpm test', 'pnpm run test', 'pnpm run typecheck', 'pnpm run lint', 'pnpm run build',
  'yarn test', 'yarn typecheck', 'yarn lint', 'yarn build',
  'npx tsc --noEmit', 'npx vitest run', 'npx jest',
  'cargo test', 'cargo check', 'cargo build', 'go test', 'go vet', 'go build', 'pytest', 'python -m pytest', 'dotnet test', 'dotnet build',
];
/**
 * Gemini's (agy) rules match a command exactly: `command(git status)` lets `git status` run, not `git status --short`
 * (checked with agy 1.5.15, which also ignores a word prefix or `*`). So the everyday forms are listed as they are typed.
 */
export const GEMINI_SAFE_COMMANDS: readonly string[] = [
  'git status', 'git status --short', 'git diff', 'git diff --stat', 'git log --oneline', 'pwd', 'ls',
  'npm test', 'npm run test', 'npm run typecheck', 'npm run type-check', 'npm run lint', 'npm run build',
  'pnpm test', 'pnpm run typecheck', 'pnpm run lint', 'pnpm run build', 'yarn test', 'yarn typecheck', 'yarn lint', 'yarn build',
  'npx tsc --noEmit', 'npx vitest run', 'cargo test', 'cargo check', 'cargo build', 'go test ./...', 'go vet ./...', 'go build ./...', 'pytest', 'python -m pytest', 'dotnet test', 'dotnet build',
];
/**
 * Gemini's session settings at Allow edits: the safe commands (`safe`, unless the person turned them off) and `allow`
 * (Trace's own tools) allowed, and the person's own saved rules kept (`own`, the `permissions` of agy's settings.json):
 * agy 1.5.15 used the session's allow list instead of the saved one, so the saved allow, deny and ask lists are repeated.
 */
export function geminiSafeSettings(own: unknown, allow: readonly string[] = [], safe = true): string {
  const deny = savedRules(own, 'deny'); const ask = savedRules(own, 'ask');
  return JSON.stringify({ permissions: { allow: [...new Set([...savedRules(own, 'allow'), ...(safe ? GEMINI_SAFE_COMMANDS.map((command) => `command(${command})`) : []), ...allow])], ...(deny.length ? { deny } : {}), ...(ask.length ? { ask } : {}) } });
}
/** One list (`allow`, `deny`, `ask`) of the `permissions` in agy's settings.json; empty when it has none. */
function savedRules(own: unknown, name: string): string[] { const list = own && typeof own === 'object' ? (own as Record<string, unknown>)[name] : undefined; return Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : []; }
/**
 * Gemini's session settings for a run that must not act (a suggested reply, chat/suggest.ts): every tool but a read asks
 * (`toolPermission: strict`, which agy 1.5.25 puts above Auto mode), and the session's allow list is empty, so none of the
 * person's saved allow rules runs one either; print mode refuses what asks. Their deny and ask lists are kept, as above.
 */
export function geminiLockedSettings(own: unknown): string {
  const deny = savedRules(own, 'deny'); const ask = savedRules(own, 'ask');
  return JSON.stringify({ toolPermission: 'strict', permissions: { allow: [], ...(deny.length ? { deny } : {}), ...(ask.length ? { ask } : {}) } });
}
/**
 * Trace's channel and task tools that only look (1.33.2 for Codex): every agent runs them without asking, as reading a
 * file. Sending a message, adding or updating a task still asks.
 */
export const LOOK_ONLY_TOOLS: readonly string[] = ['list_channels', 'read_channel', 'wait_for_channel', 'list_bots', 'read_bot', 'wait_for_bot', 'list_tasks'];
/** Trace's shared memory tools: every agent runs them without asking (Claude Code from 1.44.1, the owner's decision of 2026-11-25). */
export const MEMORY_TOOLS: readonly string[] = ['memory_context', 'read_memory', 'write_handoff', 'list_decisions', 'retire_decision', 'list_open_items', 'resolve_open_item'];
/** Claude Code's permission rules for them (its MCP tools are named mcp__<server>__<tool>; Trace's servers are trace-channels and coding-hub-memory). */
export const claudeLookOnlyRules = () => LOOK_ONLY_TOOLS.map((tool) => `mcp__trace-channels__${tool}`);
export const claudeMemoryRules = () => MEMORY_TOOLS.map((tool) => `mcp__coding-hub-memory__${tool}`);
/** The Claude Code permission rules for those commands. */
export const safeActionRules = () => SAFE_COMMANDS.map((command) => `Bash(${command}:*)`);
/**
 * The safe commands a Claude Code launch allows unasked: at Allow edits with the person's setting on, and never in a bot's
 * chat that takes messages from Discord (docs/bots.md, section 19: from Discord a bot asks before commands; the chat is
 * shared by its routines and the desk, so the whole chat goes without them while Talk is on).
 */
export const claudeSafeRules = (level: string, safeOn: boolean, discordTalk: boolean) => level === 'edits' && safeOn && !discordTalk ? safeActionRules() : [];
