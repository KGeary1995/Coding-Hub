import type { DayUsage, HubPreferences, MemoryNote } from '../../../shared/hub';
import { botLabels } from '../../../shared/bot-teams';
import type { PlanLimits } from '../../../shared/plan-limits';
import type { NativeConversation, Task } from '../../../shared/workbench';
import type { RemoteBot, RemoteBots, RemoteHistoryItem, RemoteMemory, RemoteTask, RemoteTaskStatus, RemoteUsage } from '../../../shared/remote';
import { botHasChat, type BotData, type BotView } from '../../../shared/bots';
import type { LearnedItem } from '../../../shared/bot-learning';
import { describeCron } from '../../../shared/cron';
import { DEFAULT_WARNING } from '../alerts';

/** What phones see of Usage, tasks, CLI history and memory: shaped here so no full path ever leaves this computer. */
/** The last part of a folder's path, Windows or POSIX ('' for none): a phone is told a project's name, never where it is. */
export function lastSegment(directory: string | null | undefined) { return (directory ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''; }

/** The board's stored statuses and the names phones use for its columns (To do, Working, Ready for review, Done). */
const TO_PHONE: Record<Task['status'], RemoteTaskStatus> = { queued: 'todo', active: 'working', review: 'review', done: 'done' };
export const FROM_PHONE: Record<RemoteTaskStatus, Task['status']> = { todo: 'queued', working: 'active', review: 'review', done: 'done' };

export function remoteUsage(today: DayUsage, limits: PlanLimits[], budget: Pick<HubPreferences, 'dailyTokens' | 'dailyCost' | 'limitWarning'> | null): RemoteUsage {
  const set = budget && (budget.dailyTokens || budget.dailyCost);
  return { day: today.day, tokens: { claude: today.claude, codex: today.codex, ...(today.gemini ? { gemini: today.gemini } : {}), ...(today.hermes ? { hermes: today.hermes } : {}) }, cost: today.cost, complete: today.complete, ...(today.others?.length ? { others: today.others.map(({ machine, tokens, cost }) => ({ machine, tokens, cost })) } : {}), limits,
    budget: set ? { tokens: budget.dailyTokens || null, dollars: budget.dailyCost || null, warnAt: (budget.limitWarning ?? DEFAULT_WARNING) / 100 } : null };
}
/** Newest change first; `channel` from the channel's place in this computer's workspace. */
export function remoteTasks(tasks: Task[], sessionIds: string[]): RemoteTask[] {
  return tasks.map((task): RemoteTask => { const index = task.sessionId ? sessionIds.indexOf(task.sessionId) : -1;
    return { id: task.id, title: task.title, status: TO_PHONE[task.status], sessionId: task.sessionId, channel: index >= 0 ? index + 1 : null, files: task.scope, updatedAt: task.sentAt ?? task.createdAt, ...(task.outcome ? { outcome: task.outcome } : {}) }; })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
/** What a phone shows of a bot's learning: the newest 20, a lesson's text at most 600 characters. */
export const LEARNED_ON_PHONE = 20;
/**
 * The Bots page for a phone (docs/bots.md, section 8): no settings, instructions or secrets. `learned`: a bot's "What it
 * learned" list (section 12), read only there; a skill's text is instructions (drafted from its routine's), so a phone
 * gets only its kind, status and routine.
 */
export function remoteBots(data: BotData, agentName: (id: string) => string, learned?: (botId: string) => LearnedItem[]): RemoteBots {
  const learnedOf = (botId: string) => { const items = learned?.(botId) ?? []; return items.length ? { learned: items.slice(0, LEARNED_ON_PHONE).map((item) => ({ kind: item.kind, status: item.status, routine: item.routine, at: item.at, ...(item.kind === 'lesson' ? { text: item.text.slice(0, 600) } : {}) })) } : {}; };
  const trigger = (routine: BotView['routines'][number]) => routine.trigger.kind === 'schedule' ? `${describeCron(routine.trigger.cron)} (${routine.trigger.timezone})` : routine.trigger.kind === 'github' ? `GitHub ${routine.trigger.repos.join(', ')}` : 'Signed webhook';
  // Names are a team's own: only a bot whose name another has is told apart, by its team's name (docs/bots.md, section 21).
  const labels = botLabels(data.bots, data.teams ?? []);
  return { pausedAll: data.pausedAll, bots: data.bots.map((bot): RemoteBot => ({ id: bot.id, name: bot.name, title: bot.title, ...(labels.get(bot.id) ? { team: labels.get(bot.id)! } : {}), ...(bot.teamPaused ? { teamPaused: true as const } : {}), avatar: bot.avatar.kind === 'image' ? { image: bot.avatar.data } : { initial: bot.name.trim().charAt(0).toUpperCase() || '?', color: bot.avatar.color },
    agent: bot.engine.engine === 'custom' ? agentName(bot.engine.agent) : bot.engine.engine === 'claude' ? 'Claude Code' : bot.engine.engine === 'gemini' ? 'Gemini CLI' : 'Codex', state: bot.state, paused: bot.paused, ...(botHasChat(bot.engine.engine) ? {} : { chat: false as const }),
    lastRun: bot.lastRun ? { at: bot.lastRun.endedAt ?? bot.lastRun.at, result: bot.lastRun.result, note: bot.lastRun.note } : null, nextAt: bot.nextAt, chatSessionId: bot.chatSessionId,
    routines: bot.routines.map((routine) => ({ id: routine.id, name: routine.name, trigger: trigger(routine), paused: routine.paused })), ...learnedOf(bot.id),
    ...(bot.discord?.on ? { discord: { linked: Boolean(bot.discord.channel), channel: bot.discord.channel } } : {}) })) };
}
export const HISTORY_LIMIT = 100;
/** The desktop's list (already newest first) under the names the person gave conversations there. */
export function remoteHistory(items: (NativeConversation & { label?: string })[]): RemoteHistoryItem[] {
  // Hermes Agent's sessions (docs/hermes.md) are resumed on the computer only: a phone's list is Claude Code's, Codex's and Gemini's.
  return items.flatMap((item) => item.engine === 'hermes' ? [] : [{ ...item, engine: item.engine }]).slice(0, HISTORY_LIMIT).map((item) => ({ key: item.key, engine: item.engine, title: item.label || item.title, folder: lastSegment(item.directory), modified: item.modifiedAt }));
}
export const MEMORY_NOTES = 30; export const MEMORY_CONTENT = 20000;
export function remoteMemory(project: { project: string; directory: string }, notes: MemoryNote[]): RemoteMemory {
  return { project: project.project, name: lastSegment(project.directory),
    notes: [...notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MEMORY_NOTES).map((note) => ({ id: note.id, title: note.title, author: note.author, createdAt: note.createdAt, content: note.content.slice(0, MEMORY_CONTENT) })) };
}
