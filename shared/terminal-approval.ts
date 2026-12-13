import type { ChannelEngine } from './types';

/**
 * Whether a Codex notification asks for an approval. Its approval notices have three wordings (codex-rs/tui chatwidget
 * notifications.rs): "Approval requested: …" (a command), "Approval requested by …" (an MCP server) and "Codex wants to
 * edit …". The end of a turn shows the reply's first words instead, or "Agent turn complete", so anything else is that.
 * Only a reply that itself began with one of those wordings would be taken for an approval.
 */
export const codexApproval = (message: string) => /^(Approval requested(: | by )|Codex wants to edit )/.test(message);

/**
 * What a channel waits for, as its CLI said it (attention.ts, pty-manager.ts), never guessed from the message's words:
 * - `permission`: an approval prompt (Claude Code's permission_prompt notification, Codex's approval notices, agy's
 *   blocked kind=permission, a chat's tool request);
 * - `question`: a question it asks (Claude's elicitation_dialog, AskUserQuestion, agy's kind=question);
 * - `plan`: a plan to approve (ExitPlanMode);
 * - `screen`: read from its screen (a "?" line, a custom agent's waiting rule), so what it asks is not known.
 */
export type AttentionKind = 'permission' | 'question' | 'plan' | 'screen';
/** What Allow and Deny send to a terminal channel's CLI. */
export interface ApprovalKeys { allow: string; deny: string }

/**
 * The keys that answer a terminal channel's approval prompt, offered only for a `permission` (a question, a plan and a
 * screen-read line get none, to be safe). Claude Code and Codex draw a list whose first choice, highlighted when it
 * opens, is Yes; Enter takes it, and Esc is the list's own "No, and tell it what to do differently (esc)". A single
 * key, so no stray Enter reaches the next prompt or the input. Gemini CLI (agy) and custom agents: their prompt's keys
 * are not known here, so none: the person answers with the keys, as before.
 */
export function approvalKeys(engine: ChannelEngine, kind: AttentionKind | null | undefined): ApprovalKeys | null {
  if (kind !== 'permission') return null;
  return engine === 'claude' || engine === 'codex' ? { allow: '\r', deny: '\x1b' } : null;
}
/**
 * Claude Code's notification types that need the person, in Trace's words: a permission prompt that names a plan is a
 * plan (no Allow and Deny for it, to be safe); other types are not waits (null).
 */
export function claudeAttentionKind(notificationType: unknown, message: string): AttentionKind | null {
  if (notificationType === 'elicitation_dialog') return 'question';
  if (notificationType === 'permission_prompt') return /\bplan\b/i.test(message) ? 'plan' : 'permission';
  return null;
}
/** What a phone is told, and says, when Allow or Deny reaches a request that was answered meanwhile (remote-server.ts). */
export const ANSWERED = 'That request was already answered.';
