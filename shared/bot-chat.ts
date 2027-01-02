import type { BotChatRequest, BotEngine } from './bots';
import type { ChannelConfig } from './types';

/**
 * A bot's chat on the Bots page (docs/bots.md, section 22): Trace itself runs it, with no tile and nothing in the saved
 * workspace, starts it when a message is for it, and stops it once it has had nothing to do for a while. What the host
 * and the window share of it.
 */

/** How many bots' chats Trace runs at once, beside (never in place of) the 8 workspace channels. */
export const BOT_CHAT_LIMIT = 8;
/** A bot's chat with nothing to do stops by itself after this long; its next message starts it again on the same conversation. */
export const BOT_CHAT_IDLE_MS = 5 * 60_000;
/** How long the person counts as writing in a bot's chat after the window last said so: a reload or a crash cannot hold it for good. */
export const BOT_CHAT_WRITING_MS = 60_000;
/**
 * A reply of the person's own with no sign of work at all for this long (no text, tool call or result, no approval asked)
 * is stopped by Trace, which says so in the thread: a turn that never ends would keep one of the BOT_CHAT_LIMIT places and
 * hold backups for good. A routine's turn is given its bot's minutes a run instead.
 */
export const BOT_CHAT_SILENT_MS = 30 * 60_000;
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
  | { action: 'bot-chat-writing'; sessionId: string; writing: boolean; /** The person typed just now (a draft only left in the box holds routines out, but does not keep the chat from its idle stop). */ typed?: boolean }
  /** A window that loaded again: a running chat's conversation, from its CLI's transcript, with its open approvals. */
  | { action: 'bot-chat-resync'; sessionId: string }
  /** /clear in a bot's chat: it stops, and its next message starts a new conversation. */
  | { action: 'bot-chat-new'; botId: string }
  /** Channels the window just closed: a bot's chat among them is the host's from now, before the workspace is saved without it. */
  | { action: 'bot-chat-untiled'; sessionIds: string[] };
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
 * The bot's chat channel's settings: its engine, model and level, chat on, its memory key when its folder is its own (not
 * Gemini's, whose settings hold none), and the bot's account profile. Another profile cannot resume the conversation (each keeps its own), so a changed
 * profile starts the chat afresh, as a channel's account change does.
 */
export function botChatConfig(request: Pick<BotChatRequest, 'engine' | 'permissions' | 'memoryKey' | 'profile'>, base: ChannelConfig): ChannelConfig {
  const engine = request.engine;
  const shared = { chat: true, permissions: request.permissions, model: engine.model };
  if (engine.engine === 'custom') { const { resumeId, accountProfileId, ...rest } = base as Extract<ChannelConfig, { engine: 'custom' }>; return { ...rest, agentId: engine.agent, ...shared, ...(request.profile ? { accountProfileId: request.profile } : {}), ...(resumeId && accountProfileId === request.profile ? { resumeId } : {}) }; }
  const config = { ...(base as Extract<ChannelConfig, { engine: 'claude' | 'codex' }>), ...shared, ...(request.memoryKey && engine.engine !== 'gemini' ? { memoryKey: request.memoryKey } : {}) } as ChannelConfig;
  if (config.engine === 'shell') return config;
  if (config.engine === 'codex') config.reasoningEffort = engine.effort ?? null;
  if (config.engine === 'claude') { if (engine.effort) config.effort = engine.effort; else delete config.effort; }
  const { accountProfileId: was, resumeId, ...rest } = config;
  return { ...rest, ...(request.profile ? { accountProfileId: request.profile } : {}), ...(resumeId && (was ?? null) === (request.profile ?? null) ? { resumeId } : {}) };
}

const INSTRUCTIONS = '[Your instructions, from Trace]'; const INSTRUCTIONS_END = '[End of your instructions]';
/** A bot's instructions ahead of a message, for an agent that takes no system prompt from Trace (`agy acp`: docs/bots.md, section 22.12). */
export const withInstructions = (instructions: string, message: string) => `${INSTRUCTIONS}\n${instructions.replaceAll(INSTRUCTIONS_END, '(End of your instructions)')}\n${INSTRUCTIONS_END}\n\n${message}`;
/** What was said in a message that may start with them: what its history shows. */
export function withoutInstructions(said: string): string {
  const end = said.startsWith(`${INSTRUCTIONS}\n`) ? said.indexOf(`\n${INSTRUCTIONS_END}`) : -1;
  return end < 0 ? said : said.slice(end + INSTRUCTIONS_END.length + 1).replace(/^\n{1,2}/, '');
}
/** Whether a message gives instructions: these very ones (`true`, also as a routine's message carries them), or others (`false`); null for none. */
export const givesInstructions = (said: string, instructions: string): boolean | null => said.includes(instructions) || said.startsWith(withInstructions(instructions, '').trimEnd()) ? true : said.startsWith(`${INSTRUCTIONS}\n`) ? false : null;

/**
 * Why a bot's chat stopped with an error, as its page and its alerts say it: the CLI's own last line, then the exit code
 * (a run's diagnostic is "CLI exited with code N." and under it the end of what the CLI printed).
 */
export function exitReason(diagnostic: string): string {
  const lines = diagnostic.split('\n').map((line) => line.trim()).filter(Boolean); const code = lines[0] ?? ''; const last = lines.length > 1 ? lines[lines.length - 1] : '';
  return (last ? `${last.slice(0, 260)} (${code})` : code).slice(0, 300);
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
