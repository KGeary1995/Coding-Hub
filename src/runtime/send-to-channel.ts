import { isChatRun, type Session } from '../../shared/types';
import { chatBusy, chatFailed, chatSent, useChatStore } from '../state/chat-store';
import { undoNoteSent, withUndoNote } from '../state/undo-store';
import { submitTerminal } from './terminals';
import { leadAnswers } from '../state/table-address';

/**
 * Types a prompt into a running channel as the person would: a chat channel gets it as a message (one leading a Round
 * Table passes it to the table, as a message typed there does), a terminal gets it as a line ended with Enter. Whether
 * it was sent. Tasks (task-store) and review comments from Changes (1.32.2) send this way.
 */
export async function sendToChannel(session: Session, text: string): Promise<boolean> {
  const runId = session.runId;
  if (!isChatRun(session.config) || !window.codingHub || !runId) return submitTerminal(session.id, text);
  const table = useChatStore.getState().threads[session.id]?.table;
  // A hierarchy's lead is marked busy by its chain, not by this message; nor is a table's lead by a message for other seats only.
  const answering = leadAnswers(session.id, text); const settles = answering && !chatBusy(session.id);
  chatSent(session.id, text, [], answering);
  const result = await window.codingHub.chat(table ? { action: 'table-send', sessionId: session.id, runId, text, images: [] } : { action: 'send', sessionId: session.id, runId, text: withUndoNote(session.id, text), images: [] }).catch(() => null);
  if (!result?.ok) chatFailed(session.id, result && !result.ok ? result.error.message : 'The message could not be sent.', settles); else if (!table) undoNoteSent(session.id);
  return Boolean(result?.ok);
}
