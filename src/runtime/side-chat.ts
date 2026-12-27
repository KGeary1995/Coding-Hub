import { SIDE_CHAT_PREFIX, isSideChat } from '../../shared/chat';
import type { SessionEvent } from '../../shared/ipc';
import type { RemoteSide } from '../../shared/remote';
import type { ChatEngineConfig, CustomChannelConfig, Session } from '../../shared/types';
import { isHermesChat } from '../../shared/hermes';
import { lookOf, useAgentStore } from '../state/agent-store';
import { chatBusy, chatEnded, chatFailed, chatSent, chatStarted, forgetChat, useChatStore } from '../state/chat-store';
import { useHubStore } from '../state/hub-store';
import { leadOfSide, setSide, sideOf, updateSide, useSideChats } from '../state/side-chats';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { rulesApplied, rulesOfFailure } from '../state/rules-notice';

/**
 * Side chats (T3 Code's `/btw`, docs/reference.md "Side questions"): a quick question about a Claude or Codex chat, asked
 * on a copy of its conversation (Claude Code's --fork-session, Codex's thread/fork), so the chat's own conversation never
 * sees it. The copy runs as a chat of its own, read-only (Claude's plan mode, Codex's read-only sandbox), and stops when
 * its panel closes; Add to chat sends an answer to the chat as the person's message.
 */

/**
 * Whether a channel can ask a side question: a running Claude or Codex chat, not at a Round Table; for Claude, on a Claude
 * Code that can copy a conversation (or one not checked yet: the host refuses a version that cannot). Codex's copy is its
 * app server's thread/fork, whose usage goes on from the thread's (telemetry counts only what the copy adds).
 */
export function canAskAside(session: Session, seated: boolean): boolean {
  const config = session.config; if (session.roundTable || seated) return false;
  // Hermes Agent's chat (docs/hermes.md): its ACP session is copied with session/fork.
  if (isHermesChat(config)) return config.engine === 'custom' && !config.forkOf;
  if ((config.engine !== 'claude' && config.engine !== 'codex') || config.chat !== true || config.forkOf) return false;
  return config.engine === 'codex' || useWorkspaceStore.getState().engines.find((engine) => engine.engine === 'claude')?.supportsFork !== false;
}
/**
 * The conversation a chat is in: as its usage last named it, else the one it resumed; a Claude chat's is else its run
 * (Trace's --session-id). A Codex chat's thread is named only once its usage is read (after its first reply).
 */
export function conversationOf(session: Session): string | null {
  // Hermes keeps its ACP session as the chat's resumeId once it is open (keepAcpSession).
  if (session.runId && isHermesChat(session.config) && session.config.engine === 'custom') return session.config.resumeId ?? null;
  if (!session.runId || (session.config.engine !== 'claude' && session.config.engine !== 'codex')) return null;
  const usage = useHubStore.getState().usage.find((record) => record.runId === session.runId)?.conversationId;
  return usage ?? session.config.resumeId ?? (session.config.engine === 'claude' ? session.runId : null);
}
/** The side chat's settings: the channel's account, model and memory, on a copy of its conversation, asking about anything it would do. */
function sideConfig(config: ChatEngineConfig | CustomChannelConfig, conversation: string): ChatEngineConfig | CustomChannelConfig {
  if (config.engine === 'custom') return { engine: 'custom', agentId: config.agentId, chat: true, forkOf: conversation, permissions: 'ask', model: config.model, ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}) };
  const memory = config.memoryKey ? { memoryKey: config.memoryKey } : {};
  if (config.engine === 'codex') return { engine: 'codex', chat: true, forkOf: conversation, permissions: 'ask', model: config.model, reasoningEffort: config.reasoningEffort, ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}), ...memory };
  return { engine: 'claude', chat: true, forkOf: conversation, permissions: 'ask', model: config.model, ...(config.effort ? { effort: config.effort } : {}), thinking: config.thinking, tokenLimits: config.tokenLimits, ...(config.accountProfileId ? { accountProfileId: config.accountProfileId } : {}), ...memory };
}
/** Whether its agent has replied, so there is a conversation to ask about (ChatView's own rule). */
const replied = (session: Session) => Boolean(useChatStore.getState().threads[session.id]?.items.some((item) => item.kind === 'assistant')) || ((session.config.engine === 'claude' || session.config.engine === 'codex') && Boolean(session.config.resumeId));
/** What phones and linked computers are told: the chats a side question can be asked of, and the side chats open. */
export function remoteSides(sessions: Session[]): { asides: string[]; sides: Record<string, RemoteSide> } {
  const { threads } = useChatStore.getState();
  return { asides: channelsOf(sessions).filter((session) => session.status === 'running' && !threads[session.id]?.table && canAskAside(session, false) && replied(session)).map((session) => session.id),
    sides: Object.fromEntries(Object.entries(useSideChats.getState().sides).map(([leadId, side]) => [leadId, { id: side.id, engine: side.engine, agent: sideAgent(side), runId: side.runId, status: side.status, error: side.error?.slice(0, 500) ?? null, ...(side.waiting ? { waiting: true } : {}) }])) };
}
/** A phone or linked computer opens or closes a chat's side chat; why it could not, or nothing. One that is starting is answered at once: the channel list says how it goes on. */
export async function remoteAside(leadId: string, open: boolean): Promise<string | undefined> {
  if (!open) { await closeAside(leadId); return undefined; }
  const sessions = useWorkspaceStore.getState().sessions; const lead = sessions.find((session) => session.id === leadId);
  if (!lead || !remoteSides(sessions).asides.includes(leadId)) return 'A side question cannot be asked of this chat now.';
  const asked = askAside(leadId); if (sideOf(leadId)) { void asked.catch(() => {}); return undefined; }
  return await asked ?? undefined;
}
/** The agent's name, as the panel and its thread say it. */
export const sideAgent = (side: { engine: 'claude' | 'codex' | 'custom'; agent?: string; agentId?: string }) => side.engine === 'custom' ? side.agent ?? (side.agentId ? lookOf(useAgentStore.getState().agents, side.agentId).name : 'Agent') : side.engine === 'codex' ? 'Codex' : 'Claude';

/**
 * Opens a channel's side chat, or uses the one open, and asks `question` there when one is given. Returns why it could
 * not, or null.
 */
export async function askAside(leadId: string, question = ''): Promise<string | null> {
  const open = sideOf(leadId);
  if (open && open.status !== 'exited') return question ? sendAside(leadId, question) : null;
  const lead = useWorkspaceStore.getState().sessions.find((session) => session.id === leadId);
  if (!lead || (lead.config.engine !== 'claude' && lead.config.engine !== 'codex' && !isHermesChat(lead.config)) || lead.config.engine === 'shell' || lead.config.engine === 'gemini' || lead.status !== 'running' || !lead.runId || !lead.runningCwd) return 'Start this chat first.';
  if (!window.codingHub) return 'Side questions need the Trace desktop app.';
  const conversation = conversationOf(lead); if (!conversation) return `Ask a side question once ${sideAgent(lead.config)} has replied: it starts from the conversation so far.`;
  if (open) await closeAside(leadId);
  const id = `${SIDE_CHAT_PREFIX}${crypto.randomUUID()}`;
  // Hermes' gateway copies a session only when no turn runs or waits there (docs/hermes.md "Side questions"): asked while the chat answers, the copy waits for that reply to end.
  const waiting = isHermesChat(lead.config) && chatBusy(leadId);
  setSide(leadId, { id, engine: lead.config.engine, ...(lead.config.engine === 'custom' ? { agent: sideAgent(lead.config) } : {}), runId: null, status: 'starting', leadRunId: lead.runId, error: null, ...(waiting ? { waiting } : {}) });
  if (waiting) { await settled(leadId, id); if (sideOf(leadId)?.id !== id) return question.trim() ? NOT_ASKED : null; updateSide(leadId, { waiting: false }); }
  const result = await window.codingHub.startSession({ sessionId: id, cwd: lead.runningCwd, config: sideConfig(lead.config, conversation), cols: 80, rows: 24 }).catch(() => null);
  // Closed while it started: a question for it was not asked, and saying so lets the box keep it (it was cleared as sent).
  if (sideOf(leadId)?.id !== id) { if (result?.ok) void window.codingHub.stopSession({ sessionId: id, runId: result.value.runId }).catch(() => {}); return question.trim() ? NOT_ASKED : null; }
  // Trace applied the shared rules to the folder as it started (launch-rules.ts): said as for a channel, also when it then failed.
  if (result && !result.ok) rulesOfFailure(result.error);
  if (!result?.ok) { updateSide(leadId, { status: 'exited', error: result?.error.message ?? 'The side chat could not start.' }); return result?.error.message ?? 'The side chat could not start.'; }
  const { rulesApplied: applied, ...started } = result.value; if (applied) rulesApplied(applied);
  // The started event usually comes first; if not, the run is taken up here.
  if (sideOf(leadId)?.status === 'starting') sideEvent({ type: 'started', ...started });
  return question ? sendAside(leadId, question) : null;
}
/** Once the chat is not answering, or its side chat `id` was closed or replaced (its channel stopped: watchSideChats). */
function settled(leadId: string, id: string): Promise<void> {
  return new Promise((resolve) => {
    const stops: (() => void)[] = [];
    const check = () => { if (chatBusy(leadId) && sideOf(leadId)?.id === id) return; stops.splice(0).forEach((stop) => stop()); resolve(); };
    stops.push(useChatStore.subscribe(check), useSideChats.subscribe(check)); check();
  });
}
/** Why a question was not asked: its side chat closed (or stopped) first. */
const NOT_ASKED = 'The side chat closed before the question was asked. Ask it again.';
/** Asks the open side chat a question; shown at once, and as failed if the agent did not take it. */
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
  if (event.type === 'started' && side.status === 'starting') { updateSide(leadId, { runId: event.runId, status: 'running' }); chatStarted(side.id, event.runId, false, sideAgent(side)); }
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
