import { chatAnswered, useChatStore, type ChatThread } from '../../state/chat-store';
import { useSideChats, type SideChat as SideChatState } from '../../state/side-chats';
import { closeAside, sendAside, sideAgent, stopAside } from '../../runtime/side-chat';
import { EMPTY } from './ChatParts';
import { SideQuestion } from './SideQuestion';

/**
 * A chat's side chat (T3 Code's side chats): a small panel over the message box where a quick question is asked on a copy
 * of the conversation. Nothing here reaches the chat unless the person presses Add to chat, which sends the latest answer
 * as their message. Closing the panel stops its Claude or Codex.
 */
export function SideChat({ leadId, onAdd }: { leadId: string; onAdd: (message: string) => void }) {
  const side = useSideChats((state) => state.sides[leadId] ?? null);
  const thread = useChatStore((state) => side ? state.threads[side.id] ?? EMPTY : EMPTY);
  return side ? <SidePanel key={side.id} leadId={leadId} side={side} thread={thread} onAdd={onAdd} /> : null;
}
/** The panel itself, for one side chat and its thread. */
export function SidePanel({ leadId, side, thread, onAdd }: { leadId: string; side: SideChatState; thread: ChatThread; onAdd: (message: string) => void }) {
  return <SideQuestion side={side} agent={sideAgent(side)} thread={thread} onAdd={onAdd} actions={{
    ask: (question) => sendAside(leadId, question), stop: () => stopAside(leadId), close: () => void closeAside(leadId),
    answer: async (requestId, allow, answers) => {
      if (!side.runId || !window.codingHub) return null;
      const result = await window.codingHub.chat({ action: 'answer', sessionId: side.id, runId: side.runId, requestId, allow, ...(answers ? { answers } : {}) }).catch(() => null);
      if (!result?.ok) return result?.error.message ?? 'The answer could not be delivered.';
      chatAnswered(side.id, requestId, allow); return null;
    },
  }} />;
}
