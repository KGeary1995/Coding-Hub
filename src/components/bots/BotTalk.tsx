import { useBotWindow } from '../../state/bot-window';
import { useEffect, useMemo, type ReactNode } from 'react';
import { MessageSquare, Play } from 'lucide-react';
import { botHasChat, routineHead, type BotRun, type BotView } from '../../../shared/bots';
import { channelHeadOf } from '../../../shared/bot-channel';
import { handoffHead } from '../../../shared/bot-handoff';
import { roomHead } from '../../../shared/bot-room';
import { foldRoomTurns } from './RoomTurns';
import { botRole, DEFAULT_ROLE } from '../../../shared/bot-roles';
import { BOT_CHAT_LIMIT, type BotChatView } from '../../../shared/bot-chat';
import { ChatView, type BotChatOptions } from '../chat/ChatView';
import { botChatSeen, botChatSession, botChatShown, reportWriting, showSavedConversation, wakeBotChat } from '../../state/bot-chats';
import { useWorkspaceStore } from '../../state/workspace-store';
import { forgetChat, keptChats, useChatStore } from '../../state/chat-store';
import { workbench } from '../../runtime/workbench';
import { jumpToChannel } from '../shell/StatusBar';
import { lookOf, useAgentStore } from '../../state/agent-store';
import { AGENT_NAME } from '../chat/seat-view';

/**
 * A bot's conversation in the middle of the Bots page (docs/bots.md, section 22; the approved mock-up): its intro (who it
 * is, its three facts and questions to ask it for its role), then its chat, drawn by the chat components every chat uses
 * (ChatView: tool cards, approvals, Markdown, images, questions), with Stop on a reply under way and the message box. The
 * host runs the chat (electron/services/bots/chats.ts): a message to it while it is stopped starts it on its conversation.
 * A bot whose chat is a channel in the workspace keeps it there, and the page says so with the way to it.
 */
export interface BotTalkProps {
  bot: BotView; /** Its chat as the host runs it (none: never started in this Trace). */ chat: BotChatView | undefined; /** Its chat is still a channel in the workspace. */ tile: boolean; /** Its replies not read yet. */ unread: number;
  /** The intro, drawn at the top of the conversation; `ask` sends a question as it is pressed (none: no chat to ask in). */ intro: (ask?: (text: string) => void) => ReactNode;
  /** Why nothing may be sent (the bot or its team is paused), and what resumes it. */ held?: { reason: string; action?: ReactNode };
  /** The details lie over the page (a narrow size): the conversation is not seen, so its replies are not read. */ covered?: boolean;
}
/** The agent's name as the chat says it. */
export const agentWord = (bot: Pick<BotView, 'engine'>) => bot.engine.engine === 'custom' ? lookOf(useAgentStore.getState().agents, bot.engine.agent).name : AGENT_NAME[bot.engine.engine];
/** The questions offered for the bot's role (shared/bot-roles.ts), a bot with none as a Teammate. */
export const roleAsks = (bot: Pick<BotView, 'role'>) => botRole(bot.role ?? DEFAULT_ROLE).asks;

/** The first line Trace sent a chat run's message with: its routine's head, a hand-off's or a channel's message's, rebuilt from the run's trigger. Null for a routine since deleted. */
function runHead(bot: Pick<BotView, 'routines' | 'roomRoutine'>, run: Pick<BotRun, 'id' | 'routineId' | 'trigger'>): string | null {
  // A Team room request's turn is headed by its run (docs/bots.md, section 23); it shows folded in the conversation.
  if (bot.roomRoutine && run.routineId === bot.roomRoutine) return roomHead(run.id);
  const handoff = /^handoff from (.+), chain ([0-9a-f]{8}) · step (\d+)\/\d+$/.exec(run.trigger);
  const channel = channelHeadOf(run.trigger); if (channel) return channel;
  const routine = bot.routines.find((item) => item.id === run.routineId);
  return handoff ? handoffHead(handoff[1], handoff[2], Number(handoff[3])) : routine ? routineHead(routine.name, run.trigger) : null;
}
/**
 * Where a chat run's message is in the bot's conversation: found by its first line among the person's side of the
 * thread. A routine that ran several times sent that line each time (a saved conversation's messages carry no time), so
 * the runs are counted back from the newest: the run with `n` later runs of the same line that reached the chat (`runs`,
 * the bot's own) is the message with `n` later ones. Null when it is not there (a new conversation since, or before what is shown).
 */
export function runMessage(bot: Pick<BotView, 'routines' | 'chatSessionId' | 'roomRoutine'>, run: Pick<BotRun, 'id' | 'routineId' | 'trigger' | 'at' | 'startedAt'>, runs: readonly BotRun[] = []): string | null {
  const head = runHead(bot, run); if (!head) return null;
  const said = (useChatStore.getState().threads[bot.chatSessionId]?.items ?? []).filter((item) => item.kind === 'user' && item.text.includes(head));
  const time = (item: Pick<BotRun, 'at' | 'startedAt'>) => Date.parse(item.startedAt ?? item.at);
  const later = runs.filter((other) => other.id !== run.id && other.where === 'chat' && Boolean(other.startedAt) && runHead(bot, other) === head && time(other) > time(run)).length;
  return said[said.length - 1 - later]?.id ?? null;
}

export function BotTalk({ bot, chat, tile, unread, intro, held, covered = false }: BotTalkProps) {
  const child = useBotWindow((state) => state.child);
  const chats = botHasChat(bot.engine.engine); const running = Boolean(chat && chat.status !== 'stopped');
  // Looking at it reads its replies.
  // Only while its conversation is really seen (botChatShown): not under the details laid over the page, nor while another page is shown.
  const view = useWorkspaceStore((state) => state.activeView);
  useEffect(() => { if (unread && botChatShown(bot.chatSessionId)) botChatSeen(bot.id); }, [bot.id, bot.chatSessionId, unread, covered, view]);
  useEffect(() => { const seen = () => { if (botChatShown(bot.chatSessionId)) botChatSeen(bot.id); }; const host = child ?? window; host.addEventListener('focus', seen); return () => host.removeEventListener('focus', seen); }, [bot.id, bot.chatSessionId, child]);
  // Its thread and the message being written in it are no workspace channel's: kept when the workspace forgets its closed channels' (forgetChatsExcept).
  useEffect(() => { if (chats && !tile) keptChats.add(bot.chatSessionId); }, [bot.chatSessionId, chats, tile]);
  // Stopped: its conversation as its CLI saved it, read while it is not running.
  useEffect(() => { if (chats && !tile && !running) void showSavedConversation(bot.chatSessionId, agentWord(bot)); }, [bot.chatSessionId, chats, tile, running]);
  const options = useMemo<BotChatOptions>(() => ({
    name: bot.name, busy: Boolean(chat?.busy),
    lead: (ask) => <div className="bot-col bot-lead">{intro(ask)}</div>,
    wake: async (text, images) => { const answer = await wakeBotChat(bot.id, text, images); return typeof answer === 'string' ? { error: answer } : { queued: Boolean(answer.queued) }; },
    newConversation: async () => { try { await workbench({ action: 'bot-chat-new', botId: bot.id }); forgetChat(bot.chatSessionId); return null; } catch (error) { return (error as Error).message; } },
    onWriting: (writing) => reportWriting(bot.chatSessionId, writing),
    // A turn that came from the Team room is folded into one line here: its result is the room's.
    fold: foldRoomTurns,
    ...(held ? { held } : {}),
  }), [bot.id, bot.name, bot.chatSessionId, chat?.busy, intro, held?.reason, held?.action]);
  if (!chats) return <div className="bot-main-scroll"><div className="bot-col">{intro()}
    <p className="bot-none">{bot.name} has no chat: Trace runs no chat for a Gemini CLI bot. It works through its routines, each as a task in a new channel.</p></div></div>;
  // Its chat is still a channel (opened before this page had chats): it stays there until that channel is closed, then lives here, on the same conversation.
  if (tile) return <div className="bot-main-scroll"><div className="bot-col">{intro()}
    <div className="ui-banner bot-chat-tile" role="status"><p>{bot.name}’s chat is open as a channel in the workspace. Write to it there. Once you close that channel, its chat is here, on the same conversation.</p>
      <p><button type="button" className="button secondary small" onClick={() => jumpToChannel(bot.chatSessionId)}><MessageSquare aria-hidden="true" />Go to its channel</button></p></div></div></div>;
  return <div className="bot-talk" data-bot-chat={bot.chatSessionId}>
    {(chat?.queued ?? 0) > 0 && <p className="ui-banner bot-queued" role="status">Your message waits: all {BOT_CHAT_LIMIT} bots’ chats are busy. It goes as soon as one is free.</p>}
    {chat?.status === 'stopped' && chat.error && <p className="error-message bot-chat-error" role="alert">{chat.error}</p>}
    <ChatView key={bot.chatSessionId} session={botChatSession(bot, chat)} bot={options} />
  </div>;
}

/** Run now for each routine, as stage 1 had it in the middle (docs/bots.md, section 20). */
export function RunNowRow({ bot, held, busyProps, title, onRun }: { bot: BotView; held: boolean; busyProps: object; title?: string; onRun: (routine: BotView['routines'][number]) => void }) {
  if (!bot.routines.length) return null;
  return <div className="bot-asks"><span className="bot-asks-lead">Run now</span>
    {bot.routines.map((item) => <button key={item.id} type="button" className="button secondary small" aria-label={`Run now, ${item.name}`} disabled={held} title={title} {...busyProps} onClick={() => onRun(item)}><Play aria-hidden="true" />{item.name}</button>)}</div>;
}
