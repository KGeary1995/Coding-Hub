import type { BotChatRequest, BotEngine } from './bots';
import type { ChannelConfig } from './types';

/**
 * A bot's chat on the Bots page (docs/bots.md, section 22): Trace itself runs it, with no tile and nothing in the saved
 * workspace, starts it when a message is for it, and stops it once it has had nothing to do for a while. What the host
 * and the window share of it.
 */

/** How many bots' chats Trace runs at once, beside (never in place of) the 8 channels: the owner's decision, 2026-12-15. */
export const BOT_CHAT_LIMIT = 4;
/** A bot's chat with nothing to do stops by itself after this long; its next message starts it again on the same conversation. */
export const BOT_CHAT_IDLE_MS = 5 * 60_000;
/** How long the person counts as writing in a bot's chat after the window last said so: a reload or a crash cannot hold it for good. */
export const BOT_CHAT_WRITING_MS = 60_000;
/** Messages the person sent while every bot chat was busy, kept for one bot until one is free. */
export const BOT_CHAT_QUEUE = 5;

/** A bot's chat as the host runs it (BotChats, electron/services/bots/chats.ts), for the window, the phone and Needs you. */
export interface BotChatView {
  botId: string; name: string; sessionId: string;
  /** Its team (shared/bot-teams.ts `teamKey`), so Needs you opens the Bots page at it. */ team: string;
  status: 'starting' | 'running' | 'stopped';
  runId: string | null;
  /** How this run was started: the window draws it with the chat components. Only while it runs. */ config: ChannelConfig | null; cwd: string;
  /** This run took up a saved conversation (its earlier messages come as its history). */ resumed: boolean;
  /** A reply is under way. */ busy: boolean;
  /** An approval or a question waits for the person. */ waiting: { message: string; at: string; kind?: string } | null;
  /** The person's messages waiting for a free chat (all BOT_CHAT_LIMIT are busy). */ queued: number;
  /** Why it last could not start, or stopped with an error; none once it runs again. */ error: string | null;
  /** A conversation is kept for it, so its history can be read while it is stopped. */ saved: boolean;
}

/** The window's requests about bots' chats (electron/services/bots/chats.ts checks each with its own schema). */
export type BotChatRequestOf =
  | { action: 'bot-chat-list' }
  /** The person's message for a bot's chat that is not running (it starts, then takes it), or that waits for a free chat. */
  | { action: 'bot-chat-say'; botId: string; text: string; images?: import('./chat').ChatImage[] }
  /** Whether the person is writing in a bot's chat on the page (the hold). */
  | { action: 'bot-chat-writing'; sessionId: string; writing: boolean }
  /** A window that loaded again: a running chat's conversation, from its CLI's transcript, with its open approvals. */
  | { action: 'bot-chat-resync'; sessionId: string }
  /** /clear in a bot's chat: it stops, and its next message starts a new conversation. */
  | { action: 'bot-chat-new'; botId: string };
/** What the phone gets of every bot's chat (GET /api/bot-chats): the same for a chat that is a channel in the workspace (`workspace`). */
export interface RemoteBotChat { botId: string; sessionId: string; running: boolean; runId: string | null; busy: boolean; waiting: string | null; workspace: boolean; queued: number; engine: 'claude' | 'codex' | 'custom'; agentName?: string;
  /** Its bot's name and its team's (a project folder's last part; none for a bot with its own folder), so a linked computer's tab can say which chats run without reading every bot (docs/bots.md, section 24.5). Absent from an earlier Trace. */ name?: string; team?: string;
  /** Replies that ended in it since Trace started on the computer (`since`), for a phone's count of those it has not read; absent for none. */ replies?: { since: string; count: number } }

/** A new channel's settings for a bot's agent, as a new tile of that agent starts with them (workspace-store createSession). */
export function botChatBase(engine: BotEngine): ChannelConfig {
  return engine.engine === 'claude' ? { engine: 'claude', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }
    : engine.engine === 'codex' ? { engine: 'codex', model: '', reasoningEffort: null } : engine.engine === 'custom' ? { engine: 'custom', agentId: engine.agent, model: '' } : { engine: 'gemini', model: '' };
}
/**
 * The bot's chat channel's settings: its engine, model and level, chat on, its memory key when its folder is its own, and
 * a Claude Code bot's account profile. Another profile cannot resume the conversation (each keeps its own), so a changed
 * profile starts the chat afresh, as a channel's account change does.
 */
export function botChatConfig(request: Pick<BotChatRequest, 'engine' | 'permissions' | 'memoryKey' | 'profile'>, base: ChannelConfig): ChannelConfig {
  const engine = request.engine;
  const shared = { chat: true, permissions: request.permissions, model: engine.model };
  if (engine.engine === 'custom') return { ...(base as Extract<ChannelConfig, { engine: 'custom' }>), agentId: engine.agent, ...shared };
  const config = { ...(base as Extract<ChannelConfig, { engine: 'claude' | 'codex' }>), ...shared, ...(request.memoryKey ? { memoryKey: request.memoryKey } : {}) } as ChannelConfig;
  if (config.engine !== 'claude') return config;
  const { accountProfileId: was, resumeId, ...rest } = config;
  return { ...rest, ...(request.profile ? { accountProfileId: request.profile } : {}), ...(resumeId && (was ?? null) === (request.profile ?? null) ? { resumeId } : {}) };
}

/** What a chat cut off mid-reply by Trace closing is sent once it is running again (T3 Code's restart continuation). */
export const CONTINUE_REQUEST = 'Trace closed while you were in the middle of your reply (an update or a restart), so that reply was cut off. Check what you had already done, then continue where you left off.';

/**
 * What a bot's chat adds to what the roster says the bot is doing (shared/bot-teams.ts botDoing): an approval or a
 * question waiting comes first, then a reply under way. Null when its chat adds nothing.
 */
export function chatDoing(chat: Pick<BotChatView, 'status' | 'busy' | 'waiting'> | null | undefined): { kind: 'needs' | 'working'; text: string } | null {
  if (!chat || chat.status === 'stopped') return null;
  if (chat.waiting) return { kind: 'needs', text: `Needs you: ${chat.waiting.message.length > 80 ? `${chat.waiting.message.slice(0, 79)}…` : chat.waiting.message}` };
  return chat.busy ? { kind: 'working', text: 'Replying in its chat' } : null;
}
