import { SIDE_CHAT_PREFIX, isSideChat } from '../../shared/chat';
import type { SessionEvent } from '../../shared/ipc';
import type { ClaudeCLIEngineConfig, Session } from '../../shared/types';
import { chatEnded, chatFailed, chatSent, chatStarted, forgetChat } from '../state/chat-store';
import { useHubStore } from '../state/hub-store';
import { leadOfSide, setSide, sideOf, updateSide, useSideChats } from '../state/side-chats';
import { useWorkspaceStore } from '../state/workspace-store';

/**
 * Side chats (T3 Code's `/btw`, docs/reference.md "Side questions"): a quick question about a Claude chat, asked on a copy
 * of its conversation (Claude Code's --fork-session), so the chat's own conversation never sees it. The copy runs as a
 * chat of its own, in plan mode, and stops when its panel closes; Add to chat sends an answer to the chat as the person's message.
 */

/**
 * Whether a channel can ask a side question: a running Claude chat (Codex's app server can fork a thread too, but how its
 * usage would be counted is unchecked), not at a Round Table, on a Claude Code that can copy a conversation (or one not
 * checked yet: the host refuses a version that cannot).
 */
export function canAskAside(session: Session, seated: boolean): boolean {
  if (session.config.engine !== 'claude' || session.config.chat !== true || session.config.forkOf || session.roundTable || seated) return false;
  return useWorkspaceStore.getState().engines.find((engine) => engine.engine === 'claude')?.supportsFork !== false;
}
/** The conversation a Claude chat is in: as its usage last named it, else the one it resumed, else its run (Trace's --session-id). */
export function conversationOf(session: Session): string | null {
  if (!session.runId) return null;
  const usage = useHubStore.getState().usage.find((record) => record.runId === session.runId)?.conversationId;
  return usage ?? (session.config.engine === 'claude' ? session.config.resumeId : undefined) ?? session.runId;
}
/** The side chat's settings: the channel's account, model and memory, on a copy of its conversation, asking about anything it would do. */
function sideConfig(config: ClaudeCLIEngineConfig, conversation: string): ClaudeCLIEngineConfig {
  return { engine: 'claude', chat: true, forkOf: conversation, permissions: 'ask', model: config.model, thinking: config.thinking, tokenLimits: config.tokenLimits, ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}), ...(config.memoryKey ? { memoryKey: config.memoryKey } : {}) };
}

/**
 * Opens a channel's side chat, or uses the one open, and asks `question` there when one is given. Returns why it could
 * not, or null.
 */
export async function askAside(leadId: string, question = ''): Promise<string | null> {
  const open = sideOf(leadId);
  if (open && open.status !== 'exited') return question ? sendAside(leadId, question) : null;
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId);
  if (!lead || lead.config.engine !== 'claude' || lead.status !== 'running' || !lead.runId || !lead.runningCwd) return 'Start this chat first.';
  if (!window.codingHub) return 'Side questions need the Trace desktop app.';
  const conversation = conversationOf(lead); if (!conversation) return 'Start this chat first.';
  if (open) await closeAside(leadId);
  const id = `${SIDE_CHAT_PREFIX}${crypto.randomUUID()}`;
  setSide(leadId, { id, runId: null, status: 'starting', leadRunId: lead.runId, error: null });
  const result = await window.codingHub.startSession({ sessionId: id, cwd: lead.runningCwd, config: sideConfig(lead.config, conversation), cols: 80, rows: 24 }).catch(() => null);
  // Closed while it started: a question for it was not asked, and saying so lets the box keep it (it was cleared as sent).
  if (sideOf(leadId)?.id !== id) { if (result?.ok) void window.codingHub.stopSession({ sessionId: id, runId: result.value.runId }).catch(() => {}); return question.trim() ? NOT_ASKED : null; }
  if (!result?.ok) { updateSide(leadId, { status: 'exited', error: result?.error.message ?? 'The side chat could not start.' }); return result?.error.message ?? 'The side chat could not start.'; }
  // The started event usually comes first; if not, the run is taken up here.
  if (sideOf(leadId)?.status === 'starting') sideEvent({ type: 'started', ...result.value });
  return question ? sendAside(leadId, question) : null;
}
/** Why a question was not asked: its side chat closed (or stopped) first. */
const NOT_ASKED = 'The side chat closed before the question was asked. Ask it again.';
/** Asks the open side chat a question; shown at once, and as failed if Claude did not take it. */
export async function sendAside(leadId: string, text: string): Promise<string | null> {
  const side = sideOf(leadId); const message = text.trim();
  if (!message) return null;
  if (!side?.runId || side.status !== 'running' || !window.codingHub) return side?.status === 'starting' ? 'The side chat is still starting.' : NOT_ASKED;
  chatSent(side.id, message, []);
  const result = await window.codingHub.chat({ action: 'send', sessionId: side.id, runId: side.runId, text: message, images: [] }).catch(() => null);
  if (result?.ok) return null;
  const why = result?.error.message ?? 'The question could not be delivered.'; chatFailed(side.id, why); return why;
}
/** Stops the side chat's reply (it keeps what it has done). */
export function stopAside(leadId: string) { const side = sideOf(leadId); if (side?.runId) void window.codingHub?.chat({ action: 'interrupt', sessionId: side.id, runId: side.runId }).catch(() => {}); }
/** Closes the panel: the side chat's process stops, and its thread is let go. */
export async function closeAside(leadId: string) {
  const side = sideOf(leadId); if (!side) return; setSide(leadId, null);
  if (side.runId && side.status !== 'exited') await window.codingHub?.stopSession({ sessionId: side.id, runId: side.runId }).catch(() => null);
  forgetChat(side.id);
}
/** A side chat's run started or ended (its events come as any run's). True when the event was a side chat's. */
export function sideEvent(event: SessionEvent): boolean {
  if (!isSideChat(event.sessionId)) return false;
  const leadId = leadOfSide(event.sessionId); const side = leadId ? sideOf(leadId) : null;
  if (!leadId || !side) return true;
  if (event.type === 'started' && side.status === 'starting') { updateSide(leadId, { runId: event.runId, status: 'running' }); chatStarted(side.id, event.runId, false, 'Claude'); }
  else if (event.type === 'exit' && event.runId === side.runId) { updateSide(leadId, { status: 'exited', ...(event.diagnostic ? { error: event.diagnostic.split('\n')[0] } : {}) }); chatEnded(side.id); }
  return true;
}
/**
 * Closes the side chat of a channel that was removed, or whose run stopped or started again: it was a copy of that
 * run's conversation. Returns the unsubscribe.
 */
export function watchSideChats(): () => void {
  const check = () => {
    const sessions = useWorkspaceStore.getState().sessions;
    for (const [leadId, side] of Object.entries(useSideChats.getState().sides)) {
      const lead = sessions.find((session) => session.id === leadId);
      if (!lead || lead.status !== 'running' || lead.runId !== side.leadRunId) void closeAside(leadId);
    }
  };
  return useWorkspaceStore.subscribe(check);
}
