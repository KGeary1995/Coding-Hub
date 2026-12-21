import { freshInput, newTokens, todayTotals, type DayUsage, type HubPreferences, type MemoryNote, type UsageRecord } from '../../../shared/hub';
import { createHmac, randomBytes } from 'node:crypto';
import { botDoing, botLabels, botProblem, botTeams, OWN_TEAM, OWN_TEAM_NAME, pausedWorkWords, teamKey, teamLabel, teamPausedWords, type BotTeam } from '../../../shared/bot-teams';
import type { BotService } from '../bots/service';
import type { PlanLimits } from '../../../shared/plan-limits';
import type { NativeConversation, Task } from '../../../shared/workbench';
import type { RemoteBot, RemoteBotAction, RemoteBots, RemoteBotTeam, RemoteBotWaiting, RemoteChannelFactsMap, RemoteHistoryItem, RemoteMemory, RemoteTask, RemoteTaskSave, RemoteTaskStatus, RemoteUsage, RemoteUsagePeriod } from '../../../shared/remote';
import { botHasChat, type BotData, type BotRequest, type BotView } from '../../../shared/bots';
import type { LearnedItem } from '../../../shared/bot-learning';
import { describeCron } from '../../../shared/cron';
import { DEFAULT_WARNING } from '../alerts';
import { HubError } from '../cli/engine-adapter';
import type { BotRoomView } from '../../../shared/bot-room';
import type { RemoteObjectives, RemoteRoom, RemoteRoomRequest } from '../../../shared/remote';

/**
 * What phones see of Usage, tasks, CLI history and memory. These views still send only a folder's last part; from the
 * owner's decision of 2026-12-19 a full path may go to a paired phone or a linked computer where it is needed to choose
 * or show a channel's folder (GET /api/projects, a channel's settings).
 */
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
/**
 * Newest change first; `channel` from the channel's place in this computer's workspace. `folders`: the whole folder too, for a
 * phone that may start and stop agents (it is offered the computer's projects then; a watch-only phone is told the last part).
 */
export function remoteTasks(tasks: Task[], sessionIds: string[], folders = false): RemoteTask[] {
  return tasks.map((task): RemoteTask => { const index = task.sessionId ? sessionIds.indexOf(task.sessionId) : -1;
    return { id: task.id, title: task.title, status: TO_PHONE[task.status], sessionId: task.sessionId, channel: index >= 0 ? index + 1 : null, files: task.scope, updatedAt: task.sentAt ?? task.createdAt, ...(task.outcome ? { outcome: task.outcome } : {}),
      ...(task.details ? { details: task.details } : {}), ...(task.notes ? { notes: task.notes } : {}), ...(task.outcome === 'blocked' && task.outcomeNote ? { blocked: task.outcomeNote } : {}), ...(task.pullRequest ? { pullRequest: task.pullRequest } : {}),
      folder: lastSegment(task.directory), ...(folders ? { directory: task.directory } : {}) }; })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
/**
 * What task-save is given for a phone's new or edited task. A new one is To do with the whole project (`**`) and no check; an
 * edited one keeps its status, files, check (unless its folder changed: a check belongs to one folder), notes (unless the phone sent
 * them) and everything the host keeps. `directory` is already one of the computer's own projects (the route checked it).
 */
export function phoneTaskFields(save: RemoteTaskSave, existing: Task | undefined) {
  const details = save.details?.trim();
  return { ...(existing ? { id: existing.id } : {}), title: save.title.trim(), ...(details ? { details } : {}), directory: save.directory, sessionId: save.sessionId,
    scope: existing?.scope ?? ['**'], status: existing?.status ?? 'queued' as const, notes: save.notes ?? existing?.notes ?? '', verificationId: existing && existing.directory === save.directory ? existing.verificationId : null };
}
/** Each channel's usage facts, from the computer's own usage records (`channels`: each channel's id and its current run). */
export function remoteChannelFacts(records: UsageRecord[], channels: { id: string; runId: string | null }[], now = new Date()): RemoteChannelFactsMap {
  const facts: RemoteChannelFactsMap = {};
  // Grouped once: the records are every run the computer has kept, and each channel would otherwise read them all again.
  const byRun = new Map<string, UsageRecord>(); const bySession = new Map<string, UsageRecord[]>();
  for (const record of records) { if (!byRun.has(record.runId)) byRun.set(record.runId, record); const list = bySession.get(record.sessionId); if (list) list.push(record); else bySession.set(record.sessionId, [record]); }
  for (const { id, runId } of channels) {
    const run = runId ? byRun.get(runId) : undefined; const today = todayTotals(bySession.get(id) ?? [], now);
    facts[id] = { ...(run?.model ? { model: run.model } : {}), ...(run?.context ? { context: { used: run.context.used, limit: run.context.limit } } : {}), tokens: today.tokens, cost: today.cost };
  }
  return facts;
}
/**
 * remoteChannelFacts, kept while neither the records (the host reads them once in 15 seconds and hands the same list back), the channels
 * and their runs, nor the day have changed: a phone asking again and again then costs a comparison.
 */
export function channelFactsMemo() {
  let last: { records: UsageRecord[]; key: string; facts: RemoteChannelFactsMap } | null = null;
  return (records: UsageRecord[], channels: { id: string; runId: string | null }[], now = new Date()): RemoteChannelFactsMap => {
    const key = `${now.toDateString()}|${channels.map(({ id, runId }) => `${id}:${runId ?? ''}`).join(',')}`;
    if (last && last.records === records && last.key === key) return last.facts;
    const facts = remoteChannelFacts(records, channels, now); last = { records, key, facts }; return facts;
  };
}
/** The sessions the Usage page lists at most, newest first: the rest are counted (`more`). */
export const USAGE_ROWS = 100;
/** The first moment of a window of `days` local days ending today (the computer's own: usage-summary.ts windowStart). */
const windowStart = (days: number, now: Date) => { const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); start.setDate(start.getDate() - (days - 1)); return start; };
/** This computer's sessions that started in the last `days` days, as the Usage page totals and lists them (a custom agent's own sessions are listed, not counted: it reports no tokens of Trace's). */
export function remoteUsagePeriod(records: UsageRecord[], days: 7 | 14 | 30, channelOf: (sessionId: string) => number | null, now = new Date()): RemoteUsagePeriod {
  const from = windowStart(days, now).getTime();
  const inside = records.filter((record) => !record.machine && Date.parse(record.timestamp) >= from).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const tokens = { claude: 0, codex: 0, gemini: 0, hermes: 0 }; let cost: number | null = null; let overContext = 0;
  for (const record of inside) {
    if (record.context && record.context.limit > 0 && record.context.used / record.context.limit >= 0.8) overContext++;
    if (record.engine === 'custom') continue;
    tokens[record.engine] += newTokens(record); if (record.cost !== null) cost = (cost ?? 0) + record.cost;
  }
  return { days, tokens: { claude: tokens.claude, codex: tokens.codex, ...(tokens.gemini ? { gemini: tokens.gemini } : {}), ...(tokens.hermes ? { hermes: tokens.hermes } : {}) }, cost, sessions: inside.length, overContext,
    rows: inside.slice(0, USAGE_ROWS).map((record) => ({ at: record.timestamp, engine: record.engine, model: record.model, channel: channelOf(record.sessionId), folder: lastSegment(record.cwd), input: freshInput(record), output: record.output, cached: record.cached, context: record.context ? { used: record.context.used, limit: record.context.limit } : null, cost: record.cost })),
    more: Math.max(0, inside.length - USAGE_ROWS) };
}
/** What a phone shows of a bot's learning: the newest 20, a lesson's text at most 600 characters. */
export const LEARNED_ON_PHONE = 20;
/** A lesson that waits is approved from what the phone shows, so it is sent whole: at most 3 lines of 300 characters (shared/bot-learning.ts). */
const WAITING_TEXT = 1000;
/** Made once each time Trace starts, kept nowhere: what a team's key for a phone is keyed with. */
const TEAM_KEY_SECRET = randomBytes(32);
/**
 * A team's key for a phone or a linked computer: a team's own key holds its project folder (`project:<folder>`), which
 * never leaves this computer. A plain hash of it would let any paired device check a guessed path by hashing it too, so
 * the key is an HMAC with a secret only this run of Trace has: it says nothing of the folder, and changes when Trace
 * starts again (a device keeps none; one that sends an old key is told to refresh). The own-folder group's is as it is.
 */
export const phoneTeamKey = (key: string) => key === OWN_TEAM ? OWN_TEAM : `t${createHmac('sha256', TEAM_KEY_SECRET).update(key).digest('hex').slice(0, 20)}`;
/**
 * The teams as a phone names them (docs/bots.md, section 24), in the computer's order: only the LAST part of a project
 * folder (`teamLabel`: "Project" for a drive's or a share's root, which has none to give). The computer's rail tells two
 * folders that end alike apart by more of their path ("one/app"); a phone gets a number instead ("app", "app (2)").
 * The numbers go by the teams' own keys (their folders as compared), not by the order shown, and a number another
 * team's name already is ("app (2)" is a real folder too) is passed over, so no two names are alike. A team added or
 * removed whose folder sorts before another of the same name still moves that one's number.
 */
export function phoneTeams(data: Pick<BotData, 'bots' | 'teams'>): { team: BotTeam<BotView>; key: string; name: string }[] {
  const teams = botTeams(data.bots, data.teams ?? []); const part = (team: BotTeam<BotView>) => team.directory === null ? OWN_TEAM_NAME : teamLabel(team.directory) || 'Project';
  const names = new Map<string, string>(); const used = new Set<string>(); const lower = (text: string) => text.toLowerCase();
  const byKey = [...teams].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  // The first of each name (by key) keeps it plain, and the own-folder group keeps its own; then the rest are numbered around every name taken.
  for (const team of byKey) if (team.directory === null) { names.set(team.key, OWN_TEAM_NAME); used.add(lower(OWN_TEAM_NAME)); }
  for (const team of byKey) if (!names.has(team.key) && !used.has(lower(part(team)))) { names.set(team.key, part(team)); used.add(lower(part(team))); }
  for (const team of byKey) { if (names.has(team.key)) continue; let n = 2; while (used.has(lower(`${part(team)} (${n})`))) n++; names.set(team.key, `${part(team)} (${n})`); used.add(lower(`${part(team)} (${n})`)); }
  return teams.map((team) => ({ team, key: phoneTeamKey(team.key), name: names.get(team.key)! }));
}
/**
 * The Bots page for a phone (docs/bots.md, sections 8 and 24): no settings, instructions or secrets. `learned`: a bot's
 * "What it learned" list (section 12); this list is polled, so a skill's text is not in it (only its kind, status and
 * routine): an offered skill is read in full in the bot's settings (`remoteBotSettings`, section 24.9). `teams`, and each bot's `teamKey`, `doing`, `needs`, `waiting` and `problem`, are what the phone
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
  return { pausedAll: data.pausedAll, ...(data.quiet ? { quiet: data.quiet } : {}), teams: teams.map(({ team, key, name }): RemoteBotTeam => ({ key, name, paused: team.paused, lead: team.lead, ...(team.directory === null ? { own: true as const } : {}) })),
    bots: data.bots.map((bot): RemoteBot => { const extra = about(bot.id); const problem = botProblem(bot); const needs = (extra.waiting?.length ?? 0) + (problem ? 1 : 0); return { id: bot.id, name: bot.name, title: bot.title, ...(labels.get(bot.id) ? { team: labels.get(bot.id)! } : {}), ...(bot.teamPaused ? { teamPaused: true as const } : {}), avatar: bot.avatar.kind === 'image' ? { image: bot.avatar.data } : { initial: bot.name.trim().charAt(0).toUpperCase() || '?', color: bot.avatar.color },
    agent: bot.engine.engine === 'custom' ? agentName(bot.engine.agent) : bot.engine.engine === 'claude' ? 'Claude Code' : bot.engine.engine === 'gemini' ? 'Gemini CLI' : 'Codex', state: bot.state, paused: bot.paused, ...(botHasChat(bot.engine.engine) ? {} : { chat: false as const }),
    lastRun: bot.lastRun ? { at: bot.lastRun.endedAt ?? bot.lastRun.at, result: bot.lastRun.result, note: bot.lastRun.note } : null, nextAt: bot.nextAt, chatSessionId: bot.chatSessionId,
    routines: bot.routines.map((routine) => ({ id: routine.id, name: routine.name, trigger: trigger(routine), paused: routine.paused })), ...extra,
    ...(bot.discord?.on ? { discord: { linked: Boolean(bot.discord.channel), channel: bot.discord.channel } } : {}),
    teamKey: keyOf.get(bot.id) ?? OWN_TEAM, doing: botDoing(bot, data.pausedAll), ...(needs ? { needs } : {}), ...(problem ? { problem } : {}) }; }) };
}
/**
 * What a phone's or a linked computer's bot action asks of the bots (POST /api/bot-action, after the computer checked
 * that the device may start and stop agents). A team is found by the key the device was given, never by a folder it
 * names. A device approves an offered skill as the Bots page does (`bot-skill-save`: screened, within 20 skills): the
 * owner's decision of 2026-12-19 (docs/bots.md, section 24.9). The route checks the right and the text's limits first.
 */
export function botActionRequest(action: Exclude<RemoteBotAction, { action: 'objective-control' }>, data: Pick<BotData, 'bots' | 'teams'>): BotRequest {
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
  if (action.action === 'skill-approve') return { action: 'bot-skill-save', botId: action.botId, routineId: action.routineId, skill: { name: action.skill.name, description: action.skill.description, instructions: action.skill.instructions } };
  if (action.action === 'skill-dismiss') return { action: 'bot-skill-dismiss', botId: action.botId, routineId: action.routineId };
  throw new HubError('BOT_REQUEST', 'Trace on the computer does not know this bot request. Update Trace there.');
}
/**
 * A device's bot action, done: the one place it reaches the bots (main.ts gives the service), so what a phone may ask
 * is exactly what `botActionRequest` allows, under every rule of the Bots page (`BotService.execute`). A pause answers
 * with what to say, as the computer says it once the background runner answered (stopped, stopping, or finishing first:
 * docs/bots.md, section 21.5); other actions with nothing (the phone says its own words).
 */
export async function runBotAction(bots: Pick<BotService, 'data' | 'execute' | 'teams' | 'objectives'>, action: RemoteBotAction): Promise<string | undefined> {
  if (action.action === 'objective-control') {
    const team = bots.teams.records().find(t => projectKey(t.directory) === action.team);
    const goal = team && bots.objectives.progress(team.id);
    if (!team || !goal || action.id !== goal.id) throw new HubError('TEAM_OBJECTIVE', 'This objective changed. Refresh the list.');
    if (action.command === 'resume' && !goal.canResume) throw new HubError('TEAM_OBJECTIVE', 'Check this objective on the computer before resuming.');
    await bots.objectives.execute({ action: 'bot-ops-control', directory: team.directory, id: action.id, command: action.command });
    return;
  }
  const request = botActionRequest(action, bots.data()); await bots.execute(request);
  if (request.action === 'bot-pause' && request.paused) { const view = bots.data().bots.find((bot) => bot.id === request.id); return view ? `${view.name} paused: ${pausedWorkWords(view)}.` : undefined; }
  if (request.action === 'bot-team-pause' && request.paused && action.action === 'team-pause') { const found = phoneTeams(bots.data()).find((item) => item.key === action.team); return found ? teamPausedWords({ name: found.name, bots: found.team.bots }, true) : undefined; }
  return undefined;
}
const projectKey = (directory: string) => phoneTeamKey(teamKey({ kind: 'project', directory }));
/** A small poll, independent of avatars and chat. Only teams that still exist on this computer qualify. */
export function remoteObjectives(bots: Pick<BotService, 'teams' | 'objectives'>): RemoteObjectives {
  const progress: RemoteObjectives = {};
  for (const team of bots.teams.records()) {
    const goal = bots.objectives.progress(team.id);
    if (goal) progress[projectKey(team.directory)] = goal;
  }
  return progress;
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
/**
 * A team's room for a phone or a linked computer (docs/bots.md, section 23.9): the log's messages less what only this
 * computer needs (a turn's run, session and marker, a panel's evidence), and the team by its key, never its folder.
 */
export function remoteRoom(view: BotRoomView, team: { key: string; name: string; paused: boolean }): RemoteRoom {
  return { team: { key: team.key, name: team.name, paused: team.paused, lead: view.team.lead },
    messages: view.messages.map((message): RemoteRoom['messages'][number] => message.kind === 'person' && message.inbox ? { kind: 'note', id: message.id, at: message.at, text: `From the team’s inbox: ${message.inbox}. ${message.text}`.slice(0, 4000) }
      : message.kind === 'person' ? { kind: 'person', id: message.id, at: message.at, text: message.text, ask: message.ask }
      : message.kind === 'handoff' ? { kind: 'handoff', id: message.id, at: message.at, fromName: message.fromName, toName: message.toName, note: message.note }
      : message.kind === 'note' ? { kind: 'note', id: message.id, at: message.at, text: message.text }
      : { kind: 'work', id: message.id, at: message.at, botId: message.botId, name: message.name, request: message.request, state: message.state, ...(message.text ? { text: message.text } : {}), ...(message.routing ? { routing: true as const } : {}), ...(message.review ? { review: message.review } : {}), ...(message.from ? { from: { name: message.from.name } } : {}) }),
    working: view.working.map(({ botId, work, state }) => ({ botId, work, state })), ...(view.unreadable ? { unreadable: true as const } : {}), ...(view.teamsUnread ? { teamsUnread: true as const } : {}), ...(view.stopped ? { stopped: view.stopped } : {}) };
}
/**
 * A device's request for a team's room, done: the team is found by the key /api/bots gave it among this computer's own
 * (a folder is never taken from a device), then asked as the window asks (`bot-room`, `bot-room-send`, `bot-room-stop`),
 * under every rule of the room. The group of bots with their own folder is no team and has no room. The route decides who may send or stop.
 */
export async function runBotRoom(bots: { data(): Pick<BotData, 'bots' | 'teams'>; execute(request: BotRequest): Promise<unknown> }, request: RemoteRoomRequest): Promise<RemoteRoom> {
  const found = phoneTeams(bots.data()).find((item) => item.key === request.team);
  if (!found) throw new HubError('TEAM_MISSING', 'This team is no longer on the computer. Refresh the list.');
  const directory = found.team.directory; if (directory === null) throw new HubError('TEAM_OWN', 'Bots that are not in a project have no team room.');
  const asked = await bots.execute(request.action === 'read' ? { action: 'bot-room', directory } : request.action === 'send' ? { action: 'bot-room-send', directory, text: request.text } : { action: 'bot-room-stop', directory, botId: request.botId, ...(request.work ? { work: request.work } : {}) }) as BotRoomView;
  // A send or a stop may have changed the team (a pause, a lead): its name and pause are read again.
  const now = phoneTeams(bots.data()).find((item) => item.key === request.team) ?? found;
  return remoteRoom(asked, { key: now.key, name: now.name, paused: now.team.paused });
}
