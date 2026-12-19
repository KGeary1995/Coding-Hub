import type { RemoteChannel, RemoteProject } from '../shared/remote';
import { remoteChannelState, STATE_WORDS, type RemoteChannelState } from '../shared/channel-state';
import { approvalKeys } from '../shared/terminal-approval';

/**
 * A channel's state on the phone: the computer's tiles' own state and words (shared/channel-state.ts), so a phone, a
 * linked computer's tab and the tile show one state for one channel.
 */
export type PhoneChannelState = RemoteChannelState;
export const channelState = remoteChannelState;
export const STATE_WORD: Record<PhoneChannelState, string> = STATE_WORDS;
/** The word's colour class (phone.css tones): working in its engine's colour, as on the computer's tiles; Ready the same, quieter (the card's edge stays the engine's). */
export function stateTone(channel: Pick<RemoteChannel, 'attention' | 'review' | 'running' | 'done' | 'ready' | 'failed' | 'engine'>) {
  const now = channelState(channel);
  return now === 'waiting' ? 'waiting' : now === 'done' ? 'done' : now === 'working' ? channel.engine : now === 'ready' ? 'ready' : now === 'failed' ? 'danger' : 'neutral';
}

/**
 * Why a task needs the person, as Needs you and the task's own card say it, or null when it does not: ready for review,
 * or still Working while its channel stopped, failed, went quiet or says it is blocked.
 */
export function taskFlag(task: { status: string; outcome?: string }): string | null {
  if (task.status === 'review') return 'ready for review';
  if (task.status !== 'working' || !task.outcome || task.outcome === 'finished') return null;
  return ({ failed: 'channel failed', stopped: 'channel stopped', blocked: 'waiting for you', unconfirmed: 'not confirmed done' } as Record<string, string>)[task.outcome] ?? 'gone quiet';
}

/**
 * When a plan limit resets, in a few words: "resets in 40 min", "resets in 5 h", then a day and time ("resets Mon 09:00").
 * A time the CLI words itself ("Oct 31 at 7:59am") is kept as it says it; none says nothing.
 */
export function resetText(resets: string | null, now = Date.now()): string {
  if (!resets) return '';
  const at = /^\d{4}-\d{2}-\d{2}T/.test(resets) ? Date.parse(resets) : NaN;
  if (!Number.isFinite(at)) return `resets ${resets}`;
  const minutes = Math.round((at - now) / 60000);
  if (minutes <= 0) return 'resets now';
  if (minutes < 60) return `resets in ${minutes} min`;
  if (minutes < 24 * 60) return `resets in ${Math.round(minutes / 60)} h`;
  return `resets ${new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * What the waiting banner offers: Allow and Deny (`buttons`) only for a permission prompt of an engine whose keys Trace
 * knows, on a terminal channel of this computer, for a phone that may run agents; a hint to use the keys for another
 * engine's permission prompt; `answered` for one this phone heard was answered (`answered`: their attention ids); otherwise
 * the words alone (a question, a plan, a line read from the screen, a watch-only phone, a chat).
 */
export function waitingAnswer(channel: Pick<RemoteChannel, 'attention' | 'attentionId' | 'computer' | 'chat' | 'waitingFor' | 'engine'>, phone: { canRun?: boolean; computer?: string | null } | null, answered: ReadonlySet<string> = new Set()): 'buttons' | 'keys' | 'answered' | 'words' {
  if (!channel.attention) return 'words';
  if (channel.attentionId && answered.has(channel.attentionId)) return 'answered';
  if (!phone?.canRun || (channel.computer && channel.computer.id !== phone.computer) || channel.chat || channel.waitingFor !== 'permission') return 'words';
  return approvalKeys(channel.engine, channel.waitingFor) && channel.attentionId ? 'buttons' : approvalKeys(channel.engine, channel.waitingFor) ? 'words' : 'keys';
}
/** Forgets answered requests no channel waits on any more, so the set never hides a later one and does not grow. */
export function pruneAnswered(answered: Set<string>, channels: readonly Pick<RemoteChannel, 'attentionId'>[]) { for (const id of answered) if (!channels.some((channel) => channel.attentionId === id)) answered.delete(id); }
/**
 * Whether this phone may only watch (it lacks Can start and stop agents): it then gets no keys, no message box and no
 * Allow or Deny, only a line saying so (WATCH_ONLY), and the computer refuses its input anyway. Unknown (`null`, before
 * the computer said) is not taken for watch-only, so the controls do not blink away as the app opens.
 */
export const watchesOnly = (phone: { canRun?: boolean } | null) => phone !== null && phone.canRun !== true;
/**
 * Whether a tab's screen (Tasks, History, Memory, Bots, Settings) must be mounted again: it was mounted for a phone that
 * could, or could not, start agents (`mounted`; not, while the computer had not said), and the computer now says otherwise.
 */
export const tabOutdated = (mounted: boolean, phone: { canRun?: boolean } | null) => mounted !== (phone?.canRun ?? false);
/**
 * A bot's chat's replies as the computer counts them (GET /api/bot-chats `replies`: since Trace started there) and as this
 * phone last read them (docs/bots.md, section 24): what came since is unread here. A computer that started again counts
 * from nothing, so all it has counted since is unread; a phone that never opened the chat has read none.
 */
export interface BotReplies { since: string; count: number }
/** Sent on the window when the computer says bots' chats changed (the stream's `bot-chats`): the Bots screen reads its lists again. */
export const BOT_CHATS_EVENT = 'trace-bot-chats';
export const unreadReplies = (replies: BotReplies | undefined, seen: BotReplies | undefined) => !replies ? 0 : seen && seen.since === replies.since ? Math.max(0, replies.count - seen.count) : replies.count;
const REPLIES_SEEN = 'trace-bot-replies-seen';
/** What this phone has read of each bot's chat, kept on the phone (a count and when the count began, nothing of the chat). */
export const repliesSeen = {
  all: (): Record<string, BotReplies> => { try { const value = JSON.parse(localStorage.getItem(REPLIES_SEEN) ?? '{}') as Record<string, BotReplies>; return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } },
  /** The bot's chat is on the screen: its replies so far are read. */
  mark: (botId: string, replies: BotReplies | undefined) => { if (!replies) return; try { const all = repliesSeen.all(); if (all[botId]?.since === replies.since && all[botId].count === replies.count) return; localStorage.setItem(REPLIES_SEEN, JSON.stringify({ ...all, [botId]: { since: replies.since, count: replies.count } })); } catch { /* A phone that keeps nothing counts every reply as new. */ } },
};

/** A computer's project for a folder picker: its name with its full folder, the open project marked. */
export const folderOptions = (projects: readonly RemoteProject[]) => projects.map((project) => ({ value: project.directory, label: `${project.name} · ${project.directory}${project.open ? ' (open project)' : ''}` }));
/** The folder to send for a new channel: none while the open project is chosen, so the computer opens it as it always did. */
export const chosenFolder = (projects: readonly RemoteProject[], value: string) => value && !projects.some((project) => project.open && project.directory === value) ? value : undefined;
