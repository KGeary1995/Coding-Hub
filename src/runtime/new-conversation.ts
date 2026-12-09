import { isAgentConfig } from '../../shared/types';
import { useWorkspaceStore } from '../state/workspace-store';
import { useSideChats } from '../state/side-chats';
import { closeAside } from './side-chat';
import { settled, startSession, stopSession } from './use-native-host';

/**
 * `/clear` in a Claude Code or Codex chat (docs/reference.md "Chat commands"): the chat starts again on a new
 * conversation, as "Start a fresh conversation next time" and Restart would. Claude Code's own /clear is not sent: it
 * starts another conversation inside the same run (2.1.339: `conversation_reset`), which the chat's thread, its resume
 * and its usage would not follow. The old conversation stays in the agent's history. Null when started, else why not.
 */
export async function newConversation(sessionId: string): Promise<string | null> {
  const find = () => useWorkspaceStore.getState().sessions.find((item) => item.id === sessionId);
  if (!find() || !isAgentConfig(find()!.config)) return 'This channel cannot start a new conversation.';
  if (useSideChats.getState().sides[sessionId]) await closeAside(sessionId);
  if (!(await stopSession(sessionId))) return 'Trace could not stop this chat to start a new conversation. Try /clear again.';
  await settled([sessionId]);
  const stopped = find(); if (!stopped) return null;
  if (stopped.status === 'running' || stopped.status === 'starting') return 'This chat is still stopping. Try /clear again in a moment.';
  // Taken off and started in one go, so nothing in between can give it back its old conversation.
  const was = isAgentConfig(stopped.config) ? stopped.config.resumeId : undefined;
  if (isAgentConfig(stopped.config) && was) { const config = { ...stopped.config }; delete config.resumeId; useWorkspaceStore.getState().updateConfig(sessionId, config); }
  await startSession(sessionId);
  // It did not start: the old conversation is put back, so starting the channel again goes on with it rather than losing it.
  const after = find(); if (!after || after.status === 'running' || after.status === 'starting') return null;
  if (was && isAgentConfig(after.config) && !after.config.resumeId) useWorkspaceStore.getState().updateConfig(sessionId, { ...after.config, resumeId: was });
  return 'The chat did not start again, so it keeps its conversation. Start it again to go on with it, or try /clear once it runs.';
}
