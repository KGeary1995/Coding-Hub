import type { DayUsage, HubPreferences, MemoryNote } from '../../../shared/hub';
import { createHash } from 'node:crypto';
import { botDoing, botLabels, botProblem, botTeams, botWaiting, OWN_TEAM, OWN_TEAM_NAME, type BotTeam } from '../../../shared/bot-teams';
import { folderName } from '../../../shared/channel-name';
import type { PlanLimits } from '../../../shared/plan-limits';
import type { NativeConversation, Task } from '../../../shared/workbench';
import type { RemoteBot, RemoteBotAction, RemoteBots, RemoteBotTeam, RemoteBotWaiting, RemoteHistoryItem, RemoteMemory, RemoteTask, RemoteTaskStatus, RemoteUsage } from '../../../shared/remote';
import { botHasChat, type BotData, type BotRequest, type BotSkill, type BotView } from '../../../shared/bots';
import type { LearnedItem } from '../../../shared/bot-learning';
import { describeCron } from '../../../shared/cron';
import { DEFAULT_WARNING } from '../alerts';
import { HubError } from '../cli/engine-adapter';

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
/** A lesson that waits is approved from what the phone shows, so it is sent whole: at most 3 lines of 300 characters (shared/bot-learning.ts). */
const WAITING_TEXT = 1000;
/**
 * A team's key for a phone: a team's own key holds its project folder (`project:<folder>`), which never leaves this
 * computer, so the phone gets a short hash of it, and the group of bots with their own folder as it is.
 */
export const phoneTeamKey = (key: string) => key === OWN_TEAM ? OWN_TEAM : `t${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
/**
 * The teams as a phone names them (docs/bots.md, section 24), in the computer's order: only the LAST part of a project
 * folder, with nothing of a drive or a separator. The computer's rail tells two folders that end alike apart by more of
 * their path ("one/app"); a phone gets a number instead ("app", "app (2)").
 */
export function phoneTeams(data: Pick<BotData, 'bots' | 'teams'>): { team: BotTeam<BotView>; key: string; name: string }[] {
  const seen = new Map<string, number>();
  return botTeams(data.bots, data.teams ?? []).map((team) => {
    if (team.directory === null) return { team, key: OWN_TEAM, name: OWN_TEAM_NAME };
    const part = folderName(team.directory).replace(/[\\/:]/g, '').trim() || 'Project'; const count = (seen.get(part.toLowerCase()) ?? 0) + 1; seen.set(part.toLowerCase(), count);
    return { team, key: phoneTeamKey(team.key), name: count > 1 ? `${part} (${count})` : part };
  });
}
/**
 * The Bots page for a phone (docs/bots.md, sections 8 and 24): no settings, instructions or secrets. `learned`: a bot's
 * "What it learned" list (section 12); a skill's text is instructions (drafted from its routine's), so a phone gets only
 * its kind, status and routine. `teams`, and each bot's `teamKey`, `doing`, `needs` and `waiting`, are what the phone
 * groups its list by: a team is named by its folder's last part and keyed by a hash, so no folder reaches a phone.
 */
export function remoteBots(data: BotData, agentName: (id: string) => string, learned?: (botId: string) => LearnedItem[]): RemoteBots {
  const about = (botId: string) => {
    const items = learned?.(botId) ?? [];
    const waiting = items.flatMap((item): RemoteBotWaiting[] => item.status === 'pending' ? [{ kind: 'lesson', id: item.id, routine: item.routine, at: item.at, text: item.text.slice(0, WAITING_TEXT) }] : item.status === 'offered' ? [{ kind: 'skill', id: item.routineId, routine: item.routine, at: item.at }] : []);
    return { ...(items.length ? { learned: items.slice(0, LEARNED_ON_PHONE).map((item) => ({ kind: item.kind, status: item.status, routine: item.routine, at: item.at, ...(item.kind === 'lesson' ? { text: item.text.slice(0, 600) } : {}) })) } : {}), ...(waiting.length ? { waiting } : {}) };
  };
  const trigger = (routine: BotView['routines'][number]) => routine.trigger.kind === 'schedule' ? `${describeCron(routine.trigger.cron)} (${routine.trigger.timezone})` : routine.trigger.kind === 'github' ? `GitHub ${routine.trigger.repos.join(', ')}` : 'Signed webhook';
  // Names are a team's own: only a bot whose name another has is told apart, by its team's name (docs/bots.md, section 21).
  const labels = botLabels(data.bots);
  const teams = phoneTeams(data); const keyOf = new Map(teams.flatMap(({ team, key }) => team.bots.map((bot) => [bot.id, key] as const)));
  return { pausedAll: data.pausedAll, teams: teams.map(({ team, key, name }): RemoteBotTeam => ({ key, name, paused: team.paused, lead: team.lead, ...(team.directory === null ? { own: true as const } : {}) })),
    bots: data.bots.map((bot): RemoteBot => { const extra = about(bot.id); const needs = Math.max(botWaiting(bot), extra.waiting?.length ?? 0) + (botProblem(bot) ? 1 : 0); return { id: bot.id, name: bot.name, title: bot.title, ...(labels.get(bot.id) ? { team: labels.get(bot.id)! } : {}), ...(bot.teamPaused ? { teamPaused: true as const } : {}), avatar: bot.avatar.kind === 'image' ? { image: bot.avatar.data } : { initial: bot.name.trim().charAt(0).toUpperCase() || '?', color: bot.avatar.color },
    agent: bot.engine.engine === 'custom' ? agentName(bot.engine.agent) : bot.engine.engine === 'claude' ? 'Claude Code' : bot.engine.engine === 'gemini' ? 'Gemini CLI' : 'Codex', state: bot.state, paused: bot.paused, ...(botHasChat(bot.engine.engine) ? {} : { chat: false as const }),
    lastRun: bot.lastRun ? { at: bot.lastRun.endedAt ?? bot.lastRun.at, result: bot.lastRun.result, note: bot.lastRun.note } : null, nextAt: bot.nextAt, chatSessionId: bot.chatSessionId,
    routines: bot.routines.map((routine) => ({ id: routine.id, name: routine.name, trigger: trigger(routine), paused: routine.paused })), ...extra,
    ...(bot.discord?.on ? { discord: { linked: Boolean(bot.discord.channel), channel: bot.discord.channel } } : {}),
    teamKey: keyOf.get(bot.id) ?? OWN_TEAM, doing: botDoing(bot, data.pausedAll), ...(needs ? { needs } : {}) }; }) };
}
/**
 * What a phone's bot action asks of the bots (POST /api/bot-action, after the computer checked that the phone may start
 * and stop agents). A team is found by the key the phone was given, never by a folder the phone names; a skill is saved
 * as this computer drafted it (`offer`), since its text never went to the phone.
 */
export function botActionRequest(action: RemoteBotAction, data: Pick<BotData, 'bots' | 'teams'>, offer: (botId: string, routineId: string) => BotSkill | null): BotRequest {
  if (action.action === 'run') return { action: 'bot-run-now', botId: action.botId, routineId: action.routineId };
  if (action.action === 'pause' || action.action === 'resume') return { action: 'bot-pause', id: action.botId, paused: action.action === 'pause' };
  if (action.action === 'pause-all' || action.action === 'resume-all') return { action: 'bot-pause-all', paused: action.action === 'pause-all' };
  if (action.action === 'team-pause' || action.action === 'team-resume') {
    const found = phoneTeams(data).find((item) => item.key === action.team);
    if (!found) throw new HubError('TEAM_MISSING', 'This team is no longer on the computer. Refresh the list.');
    if (found.team.directory === null) throw new HubError('TEAM_OWN', 'Bots that are not in a project are paused one at a time, or with Pause all.');
    return { action: 'bot-team-pause', directory: found.team.directory, paused: action.action === 'team-pause' };
  }
  if (action.action === 'lesson-approve') return { action: 'bot-learning-approve', botId: action.botId, id: action.id };
  if (action.action === 'lesson-dismiss') return { action: 'bot-learning-dismiss', botId: action.botId, id: action.id };
  if (action.action === 'lesson-undismiss') return { action: 'bot-learning-undismiss', botId: action.botId, id: action.id };
  if (action.action === 'skill-dismiss') return { action: 'bot-skill-dismiss', botId: action.botId, routineId: action.routineId };
  if (action.action !== 'skill-approve') throw new HubError('BOT_REQUEST', 'Trace on the computer does not know this bot request. Update Trace there.');
  const skill = offer(action.botId, action.routineId);
  if (!skill) throw new HubError('LEARNING_MISSING', 'This skill is no longer offered. Refresh the list.');
  return { action: 'bot-skill-save', botId: action.botId, routineId: action.routineId, skill };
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
