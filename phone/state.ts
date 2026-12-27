import type { RemoteChannel, RemoteChannelFacts, RemoteHistoryItem, RemoteProject, RemoteTask, RemoteTaskSave, RemoteTaskStatus } from '../shared/remote';
import { modelLabel } from '../shared/model-name';
import { remoteChannelState, STATE_WORDS, type RemoteChannelState } from '../shared/channel-state';
import { approvalKeys } from '../shared/terminal-approval';
import type { PermissionLevel, SeatEngine } from '../shared/types';
import { permissionHelp } from '../shared/permission-help';

/**
 * A channel's state on the phone: the computer's tiles' own state and words (shared/channel-state.ts), so a phone, a
 * linked computer's tab and the tile show one state for one channel.
 */
export type PhoneChannelState = RemoteChannelState;
export const channelState = remoteChannelState;
export const STATE_WORD: Record<PhoneChannelState, string> = STATE_WORDS;
/** The word's colour class (phone.css tones): working in its engine's colour, as on the computer's tiles; Ready the same, quieter (the card's edge stays the engine's). */
export function stateTone(channel: Pick<RemoteChannel, 'attention' | 'review' | 'running' | 'done' | 'ready' | 'failed' | 'finished' | 'engine'>) {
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

/** Full access asks once more, as the computer's chat does (FullAccessConfirm): only when a channel is switched to it, not when it already has it. */
export const needsFullAccessConfirm = (chosen: PermissionLevel | undefined, current: PermissionLevel | undefined) => chosen === 'full' && current !== 'full';
/** What the question says: the computer's own words for what Full access lets this agent do. */
export const fullAccessWords = (engine: SeatEngine, chat: boolean, agent?: string) => permissionHelp(engine, 'full', chat, agent);

/** Tokens as the tiles say them: 840, 12k, 1.20M. */
export const compactTokens = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
/**
 * A channel's context as its tile says it: a share only where the agent reports a window (`limit` above 0, Codex's), else
 * the amount in use (Claude's: its window is never guessed). Null when there is none. `ratio`: the meter's fill, only with a window.
 */
export function contextOf(context: RemoteChannelFacts['context'] | null | undefined): { text: string; ratio: number | null } | null {
  if (!context || !(context.used > 0)) return null;
  return context.limit > 0 ? { text: `Context ${Math.min(999, Math.round(context.used / context.limit * 100))}%`, ratio: Math.min(1, context.used / context.limit) } : { text: `Context ${compactTokens(context.used)}`, ratio: null };
}
/** What a channel's card says beyond its name: the model in use, the context, and today's tokens and cost (what the computer knows of it; nothing for none). */
export function factWords(channel: Pick<RemoteChannel, 'model'>, facts: RemoteChannelFacts | undefined): string[] {
  const model = facts?.model || channel.model; const context = contextOf(facts?.context);
  return [model ? modelLabel(model) : '', context?.text ?? '', facts && facts.tokens > 0 ? `${compactTokens(facts.tokens)} tok today` : '', facts && facts.cost !== null && facts.cost > 0 ? `$${facts.cost.toFixed(2)}` : ''].filter(Boolean);
}
/** A picture from the phone goes into a terminal channel of Claude Code or Codex on this computer that is running, for a phone that may start and stop agents. */
export const pastesPicture = (channel: Pick<RemoteChannel, 'engine' | 'chat' | 'running' | 'computer'>, phone: { canRun?: boolean; computer?: string | null } | null) =>
  Boolean(phone?.canRun && channel.running && !channel.chat && (channel.engine === 'claude' || channel.engine === 'codex') && (!channel.computer || channel.computer.id === phone.computer));
/** The most the computer takes of a pasted picture, and its types (remote-server.ts IMAGE_LIMIT). */
export const PICTURE_LIMIT = 15 * 1024 * 1024;
export const pictureProblem = (type: string, size: number) => type !== 'image/png' && type !== 'image/jpeg' ? 'Only PNG and JPEG pictures can be pasted.' : size > PICTURE_LIMIT ? 'That picture is larger than 15 MB.' : size === 0 ? 'That picture is empty.' : null;
/** This phone may start, stop and change a channel: one of this computer's, or a linked computer's when this one passes that on (`manages`, absent from an older Trace). */
export const changeable = (channel: Pick<RemoteChannel, 'computer'>, phone: { canRun?: boolean; computer?: string | null; manages?: true } | null) =>
  Boolean(phone?.canRun && (!channel.computer || channel.computer.id === phone.computer || phone.manages));
/** A channel may be duplicated when its computer can add a channel of its kind: a custom agent's by its id. */
export const duplicates = (channel: Pick<RemoteChannel, 'engine' | 'agent' | 'computer'>, phone: Parameters<typeof changeable>[1]) =>
  Boolean(changeable(channel, phone) && (channel.engine !== 'custom' || channel.agent?.id));

/** The conversations whose title, folder or agent holds every word typed (any case); all of them for none. */
export function filterHistory(items: readonly RemoteHistoryItem[], query: string): RemoteHistoryItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return [...items];
  return items.filter((item) => { const text = `${item.title} ${item.folder} ${item.engine === 'claude' ? 'Claude Code' : item.engine}`.toLowerCase(); return words.every((word) => text.includes(word)); });
}

/** The board's columns in the person's words, and the moves a task has from where it is: every other column (the route takes all four). */
export const TASK_COLUMNS: { status: RemoteTaskStatus; label: string }[] = [{ status: 'todo', label: 'To do' }, { status: 'working', label: 'Working' }, { status: 'review', label: 'Ready for review' }, { status: 'done', label: 'Done' }];
export const taskMoves = (status: RemoteTaskStatus) => TASK_COLUMNS.filter((column) => column.status !== status);
/** Moving a task to Ready for review pushes a branch and opens a pull request when that setting is on: said before it is done. */
export const REVIEW_NOTE = 'Ready for review pushes a branch and opens a pull request on GitHub if Open a pull request when a task is ready for review is on (Settings). Move it?';
/** What a task's form holds, and the request it makes, or why it cannot be made yet. */
export interface TaskForm { id?: string; title: string; details: string; notes: string; directory: string; sessionId: string }
export const taskForm = (task?: Pick<RemoteTask, 'id' | 'title' | 'details' | 'notes' | 'directory' | 'sessionId'>, fallbackFolder = ''): TaskForm => ({ ...(task ? { id: task.id } : {}), title: task?.title ?? '', details: task?.details ?? '', notes: task?.notes ?? '', directory: task?.directory ?? fallbackFolder, sessionId: task?.sessionId ?? '' });
export function taskRequest(form: TaskForm, projects: readonly RemoteProject[]): RemoteTaskSave | string {
  const title = form.title.trim(); if (!title) return 'Give the task a title.'; if (title.length > 150) return 'A title can be at most 150 characters.';
  if (form.details.length > 2000 || form.notes.length > 2000) return 'Details and notes can be at most 2,000 characters each.';
  if (!projects.some((project) => project.directory === form.directory)) return 'Choose one of the computer’s projects for the task.';
  return { ...(form.id ? { id: form.id } : {}), title, ...(form.details.trim() ? { details: form.details.trim() } : {}), notes: form.notes.trim(), directory: form.directory, sessionId: form.sessionId || null };
}
