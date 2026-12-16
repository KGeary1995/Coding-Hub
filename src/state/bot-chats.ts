import { create } from 'zustand';
import { botChatBase, botChatConfig, type BotChatView } from '../../shared/bot-chat';
import type { BotView } from '../../shared/bots';
import type { ChatImage } from '../../shared/chat';
import type { SessionEvent } from '../../shared/ipc';
import type { Session } from '../../shared/types';
import { AGENT_NAME } from '../components/chat/seat-view';
import { applyChatEvent, chatDrafts, chatEnded, chatStarted, keptChats, useChatStore } from './chat-store';
import { lookOf, useAgentStore } from './agent-store';
import { createSession, useWorkspaceStore } from './workspace-store';
import { workbench } from '../runtime/workbench';
import { roomTurnHead } from '../../shared/bot-room';
import { roomReplied, shownOnBots } from './bot-rooms';
import type { ChannelTranscript } from '../../shared/remote';

/**
 * Bots' chats on the Bots page (docs/bots.md, section 22), as the window draws them. The host runs each one
 * (electron/services/bots/chats.ts) and sends the whole list whenever one changes (`coding-hub:bot-chats`); this store
 * keeps it, starts and ends each chat's thread in the chat store as its runs start and stop, so the chat components draw
 * it as any chat, and counts the replies that arrived while the person looked elsewhere (unread, per bot, in memory).
 */
export interface BotChatsState { chats: Record<string, BotChatView>; /** Replies the person has not looked at, by bot id. */ unread: Record<string, number>; loaded: boolean }
export const useBotChats = create<BotChatsState>(() => ({ chats: {}, unread: {}, loaded: false }));
export const botChatOf = (sessionId: string): BotChatView | undefined => useBotChats.getState().chats[sessionId];
/** The agent's name as the thread says it ("Claude continues this conversation"). */
const agentOf = (chat: Pick<BotChatView, 'config'>) => { const config = chat.config; return !config ? 'The agent' : config.engine === 'custom' ? lookOf(useAgentStore.getState().agents, config.agentId).name : config.engine === 'shell' ? 'The agent' : AGENT_NAME[config.engine]; };

/** The host's list: each chat's thread starts with its run (a restart keeps what the thread shows) and its approvals close with it. */
export function applyBotChats(list: BotChatView[]) {
  const before = useBotChats.getState().chats; const next: Record<string, BotChatView> = {};
  for (const chat of list) {
    next[chat.sessionId] = chat; keptChats.add(chat.sessionId);
    const thread = useChatStore.getState().threads[chat.sessionId]; const was = before[chat.sessionId];
    // Its runs start and stop by themselves: the thread goes on through them with no line about it (chatStarted's `quiet`).
    if (chat.status !== 'stopped' && chat.runId && thread?.runId !== chat.runId) chatStarted(chat.sessionId, chat.runId, chat.resumed || Boolean(thread?.items.length), agentOf(chat), true);
    else if (chat.status === 'stopped' && was && was.status !== 'stopped') chatEnded(chat.sessionId);
  }
  useBotChats.setState({ chats: next, loaded: true });
}
/**
 * The list as the window opens (or loads again): a chat that runs already has nothing in this window, so the host is asked
 * for its conversation, a reply under way and its open approvals (PtyManager.replayChat). Only these: a chat started while
 * the window is open is drawn from its own events.
 */
export async function loadBotChats() {
  let list: BotChatView[]; try { list = await workbench<BotChatView[]>({ action: 'bot-chat-list' }); } catch { return; }
  // Also one whose thread is on this run but empty: a push that landed between this window loading and this answer
  // started the thread already, with nothing of the conversation or its open approvals in it.
  const fresh = list.filter((chat) => { const thread = useChatStore.getState().threads[chat.sessionId]; return chat.status === 'running' && chat.runId && (thread?.runId !== chat.runId || !thread.items.length); });
  applyBotChats(list);
  for (const chat of fresh) void workbench({ action: 'bot-chat-resync', sessionId: chat.sessionId }).catch(() => {});
}
/** A session event of a bot's chat the host runs (it is no channel): its state comes with the host's list. True when it was one. */
export const botChatEvent = (event: Pick<SessionEvent, 'sessionId'>) => Boolean(botChatOf(event.sessionId)) && !useWorkspaceStore.getState().sessions.some((session) => session.id === event.sessionId);

/**
 * Whether the person can see a bot's conversation now: Trace is in front, the Bots page is the page shown, that bot's
 * conversation is drawn (BotTalk marks it `data-bot-chat`) and nothing covers it (the details laid over the page at a
 * narrow size make what is under them `inert`). Only then are its replies read.
 */
export function botChatShown(sessionId: string, page: Pick<Document, 'hasFocus' | 'querySelector'> | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  return shownOnBots(page, (drawn) => drawn.querySelector(`.bot-talk[data-bot-chat="${sessionId}"]`));
}
/** A reply ended in a bot's chat: unread, unless the person can see that conversation. */
export function botChatReplied(sessionId: string) {
  const chat = botChatOf(sessionId); if (!chat) return;
  // A Team room turn's reply is the room's, where its result shows (docs/bots.md, section 23): counted for the room, not as a reply in the bot's own chat, where that turn is folded away.
  const asked = [...(useChatStore.getState().threads[sessionId]?.items ?? [])].reverse().find((item) => item.kind === 'user');
  if (asked?.kind === 'user' && roomTurnHead(asked.text)) { roomReplied(chat.team); return; }
  if (botChatShown(sessionId)) return;
  useBotChats.setState((state) => ({ unread: { ...state.unread, [chat.botId]: (state.unread[chat.botId] ?? 0) + 1 } }));
}
/** The person looked at the bot: its replies are read. */
export function botChatSeen(botId: string) { if (useBotChats.getState().unread[botId]) useBotChats.setState((state) => { const { [botId]: _seen, ...rest } = state.unread; return { unread: rest }; }); }

/** The bot's chat as the chat components take a channel: never in the workspace store. Stopped, it is shown as exited (its box wakes it: ChatView's `bot`). */
export function botChatSession(bot: Pick<BotView, 'name' | 'chatSessionId' | 'engine' | 'permissions' | 'directory'>, chat: BotChatView | undefined): Session {
  const config = chat?.config ?? botChatConfig({ engine: bot.engine, permissions: bot.permissions }, botChatBase(bot.engine));
  const live = chat && chat.status !== 'stopped';
  return { ...createSession(config.engine, { mode: 'independent', cwd: chat?.cwd ?? bot.directory }), id: bot.chatSessionId, title: bot.name, config,
    status: !live ? 'exited' : chat!.status === 'starting' ? 'starting' : 'running', pid: null, runId: live ? chat!.runId : null, runningCwd: live ? chat!.cwd : null, error: chat?.error ?? null, attention: chat?.waiting ? { message: chat.waiting.message, at: chat.waiting.at } : null };
}
/** A stopped chat's conversation, read from its CLI's transcript, shown in its thread (a later run keeps it: chatStarted). Once a session. */
const shown = new Set<string>();
export async function showSavedConversation(sessionId: string, agent: string) {
  if (shown.has(sessionId) || useChatStore.getState().threads[sessionId]?.items.length) return; shown.add(sessionId);
  let history: ChannelTranscript = null; try { history = await workbench<ChannelTranscript>({ action: 'channel-transcript', sessionId }); } catch { shown.delete(sessionId); return; }
  if (!history?.messages.length || useChatStore.getState().threads[sessionId]?.items.length) return;
  keptChats.add(sessionId); const saved = `saved:${sessionId}`; chatStarted(sessionId, saved, true, agent); applyChatEvent({ sessionId, runId: saved, event: history });
}
/** The person's message for a bot's chat that is not running: the host starts it and sends it (the thread shows it from the chat's own event). Why not, or null. */
export async function wakeBotChat(botId: string, text: string, images: ChatImage[]): Promise<{ queued?: true } | string> {
  try { return await workbench<{ queued?: true }>({ action: 'bot-chat-say', botId, text, images }); } catch (error) { return (error as Error).message; }
}
/**
 * Channels closed in this window are told to the host at once (docs/bots.md, section 22.6): a bot's chat among them is
 * the host's from then, though the workspace is saved without it only a moment later. In that gap a routine went to the
 * window (which made the tile again) and the page's own message was refused. Returns the function that stops it.
 */
export function watchBotTiles(): () => void {
  let before = new Set(useWorkspaceStore.getState().sessions.map((session) => session.id));
  return useWorkspaceStore.subscribe((state) => {
    const now = new Set(state.sessions.map((session) => session.id)); const closed = [...before].filter((id) => !now.has(id)); before = now;
    if (closed.length) void workbench({ action: 'bot-chat-untiled', sessionIds: closed.slice(0, 64) }).catch(() => {});
  });
}
/**
 * Whether a message is being written in a bot's chat (the hold that keeps routines out of it): told when it starts, at
 * most every 20 seconds while it goes on, and when it stops. `typed`: the person typed just now, which also keeps its
 * chat from stopping under them; a draft only left in the box is told again by watchBotDrafts, and holds routines alone.
 */
const told = new Map<string, number>();
export function reportWriting(sessionId: string, writing: boolean, typed = true) {
  const last = told.get(sessionId); const now = Date.now();
  if (writing ? last !== undefined && now - last < 20_000 : last === undefined) return;
  if (writing) told.set(sessionId, now); else told.delete(sessionId);
  void workbench({ action: 'bot-chat-writing', sessionId, writing, ...(writing && typed ? { typed: true } : {}) }).catch(() => { if (writing) told.delete(sessionId); });
}
/**
 * A message left unsent in a bot's chat holds routines out of it for as long as it is there, whichever page is shown, as
 * a draft in a chat channel does (chatOccupied): the host forgets a report after a minute (a window that crashed cannot
 * hold a chat for good), so each draft is told again here. Returns the function that stops it.
 */
export function watchBotDrafts(): () => void {
  const timer = setInterval(() => { for (const sessionId of keptChats) { const draft = chatDrafts.get(sessionId); if (draft && (draft.text.trim() || draft.images.length)) reportWriting(sessionId, true, false); } }, 15_000);
  return () => clearInterval(timer);
}
