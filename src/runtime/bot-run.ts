import type { BotRunRequest, BotView } from '../../shared/bots';
import { jumpToChannel } from '../components/shell/StatusBar';
import type { ChannelConfig, Session } from '../../shared/types';
import { arrangeTiles, channelsFullNote, createSession, useWorkspaceStore } from '../state/workspace-store';
import { chatBusy, chatDrafts, useChatStore } from '../state/chat-store';
import { startSession } from './use-native-host';
import { sendWhenReady } from './start-order';
import { sendToChannel } from './send-to-channel';

const sessionOf = (id: string) => useWorkspaceStore.getState().sessions.find((item) => item.id === id);

/**
 * The bot's chat channel's settings: its engine, model and level, chat on, its memory key when its folder is its own, and
 * a Claude Code bot's account profile. Another profile cannot resume the conversation (each keeps its own), so a changed
 * profile starts the chat afresh, as a channel's account change does.
 */
export function botChatConfig(request: Pick<BotRunRequest, 'engine' | 'permissions' | 'memoryKey' | 'profile'>, base: ChannelConfig): ChannelConfig {
  const engine = request.engine;
  const shared = { chat: true, permissions: request.permissions, model: engine.model };
  if (engine.engine === 'custom') return { ...(base as Extract<ChannelConfig, { engine: 'custom' }>), agentId: engine.agent, ...shared };
  const config = { ...(base as Extract<ChannelConfig, { engine: 'claude' | 'codex' }>), ...shared, ...(request.memoryKey ? { memoryKey: request.memoryKey } : {}) } as ChannelConfig;
  if (config.engine !== 'claude') return config;
  const { accountProfileId: was, resumeId, ...rest } = config;
  return { ...rest, ...(request.profile ? { accountProfileId: request.profile } : {}), ...(resumeId && (was ?? null) === (request.profile ?? null) ? { resumeId } : {}) };
}

/** Whether the person is writing in that chat, it is replying, or it waits on an approval: a routine waits then (the hold). */
export function chatOccupied(sessionId: string) {
  const draft = chatDrafts.get(sessionId); if (draft && (draft.text.trim() || draft.images.length)) return true;
  if (chatBusy(sessionId)) return true;
  return Boolean(useChatStore.getState().threads[sessionId]?.items.some((item) => item.kind === 'permission' && !item.answer));
}

/** Opens a bot's chat from the Bots page: the channel is made and started on the bot's settings when it is not there. */
export async function openBotChat(bot: BotView): Promise<string | null> {
  const session = sessionOf(bot.chatSessionId);
  if (!session || session.status !== 'running' && session.status !== 'starting') {
    const result = await prepareChat({ sessionId: bot.chatSessionId, title: bot.name, engine: bot.engine, directory: bot.directory, permissions: bot.permissions, ...(bot.folder.kind === 'own' ? { memoryKey: bot.memoryKey } : {}), ...(bot.profile && bot.engine.engine === 'claude' ? { profile: bot.profile } : {}) });
    if (result) return result;
  }
  jumpToChannel(bot.chatSessionId); return null;
}

/** Makes the bot's chat channel when it is not there, or sets a stopped one to the bot's settings, and starts it; why not, or null. */
async function prepareChat(request: Pick<BotRunRequest, 'sessionId' | 'title' | 'engine' | 'directory' | 'permissions' | 'memoryKey' | 'profile'>): Promise<string | null> {
  const state = useWorkspaceStore.getState(); if (!state.persistenceReady) return 'Trace was still opening its workspace.';
  const session = sessionOf(request.sessionId);
  if (!session) {
    const full = channelsFullNote(state.sessions); if (full) return full;
    const made = createSession(request.engine.engine, { mode: 'independent', cwd: request.directory }, request.engine.engine === 'custom' ? { id: request.engine.agent, name: request.title } : undefined);
    made.id = request.sessionId; made.title = request.title; made.config = botChatConfig(request, made.config);
    const sessions = [...state.sessions, made]; useWorkspaceStore.setState({ sessions, tiles: arrangeTiles(sessions, state.layoutMode) });
  } else {
    // Stopped: it starts again on the bot's current settings and folder.
    const changed = { ...session, title: request.title, config: botChatConfig(request, session.config), binding: { mode: 'independent' as const, cwd: request.directory } };
    useWorkspaceStore.setState((current) => ({ sessions: current.sessions.map((item) => item.id === changed.id ? changed : item) }));
  }
  await startSession(request.sessionId);
  const started = sessionOf(request.sessionId); return started?.status === 'running' ? null : started?.error ?? 'The bot’s chat could not start.';
}

/**
 * A bot routine's message for the bot's chat (docs/bots.md, sections 3 and 4): the chat channel is made with the bot's
 * session id when it is not there, started when it is not running (on the bot's settings), and the message is sent once
 * it is ready. `held` while the person is writing there, it replies or it waits on an approval.
 */
export async function botRun(request: BotRunRequest): Promise<{ held?: true; error?: string }> {
  const state = useWorkspaceStore.getState(); if (!state.persistenceReady) return { error: 'Trace was still opening its workspace.' };
  const session: Session | undefined = sessionOf(request.sessionId);
  if (session?.status === 'running') {
    if (chatOccupied(session.id)) return { held: true };
    return await sendToChannel(session, request.message, request.images) ? {} : { error: 'The message could not be sent to the bot’s chat.' };
  }
  if (session?.status === 'starting') return { held: true };
  const why = await prepareChat(request); if (why) return { error: why };
  // Sent once the agent is ready; the host's run waits for the reply's end (or its minutes).
  void sendWhenReady(request.sessionId, request.message, (ready) => sendToChannel(ready, request.message, request.images)).catch(() => false);
  return {};
}
