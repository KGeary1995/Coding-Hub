import type { ChannelEngine } from './types';

/**
 * Whether a Codex notification asks for an approval. Its approval notices have three wordings (codex-rs/tui chatwidget
 * notifications.rs): "Approval requested: …" (a command), "Approval requested by …" (an MCP server) and "Codex wants to
 * edit …". The end of a turn shows the reply's first words instead, or "Agent turn complete", so anything else is that.
 * Only a reply that itself began with one of those wordings would be taken for an approval.
 */
export const codexApproval = (message: string) => /^(Approval requested(: | by )|Codex wants to edit )/.test(message);

/** What Allow and Deny send to a terminal channel's CLI, and whether that is the CLI's own answer or the y/n fallback. */
export interface ApprovalKeys { allow: string; deny: string; known: boolean }

/**
 * The keys that answer a terminal channel's approval prompt, when its waiting message is one (not a question it asks):
 * - Claude Code ("Claude needs your permission to use Bash", its permission_prompt notice) and Codex (codexApproval)
 *   draw a list whose first choice, highlighted when it opens, is Yes; Enter takes it, and Esc is the list's own "No,
 *   and tell it what to do differently (esc)". A single key, so no stray Enter reaches the next prompt or the input.
 * - Gemini CLI (agy, "Approve Bash: git status") and custom agents: their prompt keys are not known here, so y or n and
 *   Enter, the usual answer (`known: false`).
 * Null for a question (Claude's elicitation, Gemini's "has a question"), a plain terminal, or no message.
 */
export function approvalKeys(engine: ChannelEngine, message: string | null | undefined): ApprovalKeys | null {
  if (!message) return null;
  if (engine === 'claude') return /permission|approv/i.test(message) ? { allow: '\r', deny: '\x1b', known: true } : null;
  if (engine === 'codex') return codexApproval(message) ? { allow: '\r', deny: '\x1b', known: true } : null;
  if (engine === 'gemini' || engine === 'custom') return /^approve\b|permission|approv(al|e) requested/i.test(message) ? { allow: 'y\r', deny: 'n\r', known: false } : null;
  return null;
}
