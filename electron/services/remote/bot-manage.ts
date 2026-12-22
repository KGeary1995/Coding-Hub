import { z } from 'zod';
import { LEVEL_ORDER, MAX_BOT_SKILLS, type BotData, type BotInput, type BotLevel, type BotRequest, type BotRun, type BotSaved, type BotView, type RoutineInput } from '../../../shared/bots';
import { botSkillSchema } from '../../../shared/schemas';
import { BOT_ROLE_IDS } from '../../../shared/bot-roles';
import { DEFAULT_NOTIFY, NOTIFY_POLICIES } from '../../../shared/bot-notify';
import type { RemoteBotManage, RemoteBotManaged, RemoteBotRun, RemoteBotSettings, RemoteRoutineSettings, RemoteSkillOffer } from '../../../shared/remote';
import { GITHUB_EVENTS } from '../../../shared/bots';
import { HubError } from '../cli/engine-adapter';
import { phoneTeams } from './phone-data';

/**
 * What a phone or a linked computer may change of its bots, beyond running, pausing and learning (docs/bots.md, section
 * 24.9). One narrow route takes a fixed list of named actions; each becomes the bots' own request (`BotService.execute`),
 * so the Bots page's schemas and rules hold, and what is answered is never the bots (secrets and folders stay out of
 * every answer; a bot's skills, text and all, are read by `remoteBotSettings` and saved by `skill-save`: the owner's decision of 2026-12-19, section 24.9). A team is named by the key /api/bots gave it, a new team's folder only as the computer lists it.
 */
const key = z.string().regex(/^t[0-9a-f]{20}$/); const level = z.enum(['ask', 'edits', 'full']); const agent = z.enum(['claude', 'codex', 'gemini']);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/** A bot's skill added, edited (`replaces`: its name now) or removed from a device: the text is validated as the Bots page's save validates it (`botSkillSchema`). Shared with the linked computer's bridge (main.ts). */
export const skillManageSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('skill-save'), botId: z.uuid(), skill: botSkillSchema, replaces: z.string().min(1).max(200).optional() }).strict(),
  z.object({ action: z.literal('skill-remove'), botId: z.uuid(), name: z.string().min(1).max(200) }).strict()]);
/** The one list of what a device may ask: an action not here is refused (400) before anything is read. */
export const botManageSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bot-update'), botId: z.uuid(), name: z.string().max(200).optional(), title: z.string().max(200).optional(), engine: agent.optional(), model: z.string().max(200).optional(), effort: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).nullable().optional(), permissions: level.optional(), routineLevel: level.optional(),
    runsPerDay: z.number().int().optional(), minutesPerRun: z.number().int().optional(), instructions: z.string().max(40_000).optional(), facts: z.array(z.string().max(1000)).max(100).optional(), confirmFull: z.literal(true).optional() }).strict(),
  // A schedule or GitHub routine only: a webhook routine's secret is shown once when it is made, and never leaves the computer.
  z.object({ action: z.literal('routine-save'), botId: z.uuid(), routineId: z.uuid().optional(), name: z.string().max(200), instruction: z.string().max(10_000), target: z.enum(['chat', 'fresh', 'task']), notify: z.enum(NOTIFY_POLICIES as [string, ...string[]]).optional(),
    trigger: z.discriminatedUnion('kind', [z.object({ kind: z.literal('schedule'), cron: z.string().max(120), timezone: z.string().max(64) }).strict(), z.object({ kind: z.literal('github'), repos: z.array(z.string().max(140)).max(10), events: z.array(z.enum(GITHUB_EVENTS)).max(GITHUB_EVENTS.length) }).strict()]) }).strict(),
  z.object({ action: z.literal('routine-pause'), botId: z.uuid(), routineId: z.uuid(), paused: z.boolean() }).strict(),
  z.object({ action: z.literal('routine-delete'), botId: z.uuid(), routineId: z.uuid() }).strict(),
  z.object({ action: z.literal('learning'), botId: z.uuid(), on: z.boolean() }).strict(),
  z.object({ action: z.literal('quiet-hours'), quiet: z.object({ from: clock, to: clock, timezone: z.string().max(64) }).strict().nullable() }).strict(),
  z.object({ action: z.literal('team-add'), directory: z.string().min(1).max(4096), start: z.union([z.enum(['lead', 'empty']), z.object({ like: key }).strict()]), engine: agent.optional(), confirmFull: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal('team-lead'), team: key, botId: z.uuid().nullable() }).strict(),
  z.object({ action: z.literal('team-remove'), team: key }).strict(),
  z.object({ action: z.literal('bot-add'), team: key, name: z.string().max(200), role: z.enum(BOT_ROLE_IDS).optional(), engine: agent.optional(), copyOf: z.uuid().optional(), confirmFull: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal('bot-remove'), botId: z.uuid(), lead: z.uuid().nullable().optional() }).strict(),
  z.object({ action: z.literal('undo'), id: z.uuid() }).strict(),
  ...skillManageSchema.options,
]);

/** What a device is told of one bot's settings (GET /api/bot-settings): see `RemoteBotSettings` for what is left out. `offers`: the skills its runs offer, each read in full before it is approved. */
export function remoteBotSettings(data: Pick<BotData, 'bots' | 'teams'>, botId: string, agentName: (id: string) => string, offers: RemoteSkillOffer[] = []): RemoteBotSettings {
  const bot = data.bots.find((item) => item.id === botId); if (!bot) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
  const teamKey = phoneTeams(data).find((item) => item.team.bots.some((member) => member.id === bot.id))?.key ?? 'own';
  const routines = bot.routines.map((routine): RemoteRoutineSettings => ({ id: routine.id, name: routine.name, instruction: routine.instruction, target: routine.target, paused: routine.paused, notify: bot.notify?.[routine.id] ?? DEFAULT_NOTIFY,
    trigger: routine.trigger.kind === 'schedule' ? { kind: 'schedule', cron: routine.trigger.cron, timezone: routine.trigger.timezone } : routine.trigger.kind === 'github' ? { kind: 'github', repos: routine.trigger.repos, events: routine.trigger.events } : { kind: 'webhook' },
    ...(bot.secretLost?.includes(routine.id) ? { secretLost: true as const } : {}) }));
  return { id: bot.id, name: bot.name, title: bot.title, ...(bot.role ? { role: bot.role } : {}), ...(bot.lead ? { lead: true as const } : {}), engine: bot.engine.engine, agent: bot.engine.engine === 'custom' ? agentName(bot.engine.agent) : bot.engine.engine === 'claude' ? 'Claude Code' : bot.engine.engine === 'gemini' ? 'Gemini CLI' : 'Codex',
    model: bot.engine.model, ...(bot.engine.engine === 'claude' || bot.engine.engine === 'codex' ? { effort: bot.engine.effort ?? null } : {}), permissions: bot.permissions, routineLevel: bot.routineLevel, runsPerDay: bot.budgets.runsPerDay, minutesPerRun: bot.budgets.minutesPerRun, instructions: bot.instructions, facts: bot.facts, skills: bot.skills.map(({ name, description, instructions }) => ({ name, description, instructions })), ...(offers.length ? { offered: offers.map(({ routineId, routine, skill }) => ({ routineId, routine, skill: { name: skill.name, description: skill.description, instructions: skill.instructions } })) } : {}), routines, learning: bot.learning?.on === true, teamKey };
}
/** A bot's newest runs for a device (already newest first): how each ended, never an event's details, its folder mark or its channel. */
export const REMOTE_RUNS = 30;
export const remoteBotRuns = (runs: BotRun[]): RemoteBotRun[] => runs.slice(0, REMOTE_RUNS).map((run) => ({ id: run.id, routineId: run.routineId, trigger: run.trigger, at: run.at, ...(run.startedAt ? { startedAt: run.startedAt } : {}), ...(run.endedAt ? { endedAt: run.endedAt } : {}), ...(run.where ? { where: run.where } : {}), result: run.result, note: run.note, ...(run.summary ? { summary: run.summary } : {}) }));

const inputOf = (bot: BotView): BotInput => ({ id: bot.id, name: bot.name, title: bot.title, avatar: bot.avatar, engine: bot.engine, folder: bot.folder, instructions: bot.instructions, facts: bot.facts, skills: bot.skills, apps: bot.apps, permissions: bot.permissions, routineLevel: bot.routineLevel, budgets: bot.budgets });
const FULL_WORDS = 'Full access means the bot never asks: any command, any file. Confirm it to raise a level to Full access, or to copy a bot that has it.';
/** Whether a bot works at Full access, in its job or its routines: a copy of it does too. */
const atFull = (bot: Pick<BotView, 'permissions' | 'routineLevel'>) => bot.permissions === 'full' || bot.routineLevel === 'full';
type Host = { data(): Pick<BotData, 'bots' | 'teams'>; execute(request: BotRequest): Promise<unknown> };
/** The bot a request names, and its team found by the key a device was given (a folder is never taken from a device). */
const botOf = (host: Host, id: string) => host.data().bots.find((item) => item.id === id) ?? (() => { throw new HubError('BOT_MISSING', 'This bot is no longer here.'); })();
function teamOf(host: Host, teamKey: string) {
  const found = phoneTeams(host.data()).find((item) => item.key === teamKey); if (!found) throw new HubError('TEAM_MISSING', 'This team is no longer on the computer. Refresh the list.');
  if (found.team.directory === null) throw new HubError('TEAM_OWN', 'Bots that are not in a project have no team to change here. Change them on the computer.'); return found.team.directory;
}
/**
 * A device's request, done: the one place it reaches the bots, so what a phone may ask is exactly what the list above
 * allows. `action.directory` of a `team-add` must already be one of the computer's own projects (the route checks it
 * with `listedFolder`, and BotService checks it again). Answers a removal's Undo, never the bots.
 */
export async function runBotManage(host: Host, action: RemoteBotManage): Promise<RemoteBotManaged> {
  const done = async (request: BotRequest): Promise<RemoteBotManaged> => {
    try {
      const answer = await host.execute(request) as Partial<BotSaved>;
      return { ok: true, ...(answer.removal ? { removal: answer.removal } : {}), ...(typeof answer.warning === 'string' ? { warning: answer.warning } : {}) };
    } catch (error) { if (error instanceof z.ZodError) throw new HubError('BOT_REQUEST', error.issues[0]?.message ?? 'That is not something a bot can be given.'); throw error; }
  };
  if (action.action === 'bot-update') {
    const bot = botOf(host, action.botId); const next = inputOf(bot);
    if (action.name !== undefined) next.name = action.name; if (action.title !== undefined) next.title = action.title;
    if (action.engine && action.engine !== bot.engine.engine) next.engine = { engine: action.engine, model: action.model ?? '' };
    else if (action.model !== undefined) next.engine = { ...bot.engine, model: action.model } as BotInput['engine'];
    if (action.effort !== undefined) {
      if (next.engine.engine !== 'claude' && next.engine.engine !== 'codex') throw new HubError('BOT_ENGINE', 'Choose Claude Code or Codex to set effort.');
      next.engine = { ...next.engine };
      if (action.effort) next.engine.effort = action.effort; else delete next.engine.effort;
    }
    if (action.permissions) next.permissions = action.permissions; if (action.routineLevel) next.routineLevel = action.routineLevel;
    if (action.runsPerDay !== undefined || action.minutesPerRun !== undefined) next.budgets = { runsPerDay: action.runsPerDay ?? bot.budgets.runsPerDay, minutesPerRun: action.minutesPerRun ?? bot.budgets.minutesPerRun };
    if (action.instructions !== undefined) next.instructions = action.instructions; if (action.facts) next.facts = action.facts.map((fact) => fact.trim()).filter(Boolean);
    const raised = (now: BotLevel, was: BotLevel) => now === 'full' && LEVEL_ORDER[was] < LEVEL_ORDER.full;
    if ((raised(next.permissions, bot.permissions) || raised(next.routineLevel, bot.routineLevel)) && action.confirmFull !== true) throw new HubError('FULL_UNCONFIRMED', FULL_WORDS);
    return done({ action: 'bot-save', bot: next });
  }
  if (action.action === 'skill-save' || action.action === 'skill-remove') {
    // Merged onto the stored bot, so nothing else of it is round-tripped; the Bots page's own save (`bot-save`) then checks the whole bot again (up to 20 skills).
    const bot = botOf(host, action.botId); const skills = [...bot.skills]; const at = action.action === 'skill-remove' ? skills.findIndex((skill) => skill.name === action.name) : action.replaces === undefined ? -1 : skills.findIndex((skill) => skill.name === action.replaces);
    if (action.action === 'skill-remove' || action.replaces !== undefined) { if (at < 0) throw new HubError('SKILL_MISSING', 'This skill is no longer here. Refresh the list.'); }
    if (action.action === 'skill-remove') skills.splice(at, 1);
    else {
      if (skills.some((skill, index) => skill.name === action.skill.name && index !== at)) throw new HubError('SKILL_EXISTS', 'This bot already has a skill of that name. Edit that one, or choose another name.');
      if (at < 0 && skills.length >= MAX_BOT_SKILLS) throw new HubError('SKILL_LIMIT', `A bot keeps up to ${MAX_BOT_SKILLS} skills. Remove one first.`);
      if (at < 0) skills.push(action.skill); else skills[at] = action.skill;
    }
    return done({ action: 'bot-save', bot: { ...inputOf(bot), skills } });
  }
  if (action.action === 'routine-save') {
    const bot = botOf(host, action.botId); const was = action.routineId ? bot.routines.find((item) => item.id === action.routineId) : undefined;
    if (action.routineId && !was) throw new HubError('ROUTINE_MISSING', 'This routine is no longer here.');
    if (was?.trigger.kind === 'webhook') throw new HubError('WEBHOOK_ON_COMPUTER', 'A webhook routine is changed on the computer: its secret never leaves it. You can pause or delete it here.');
    const routine: RoutineInput = { ...(was ? { id: was.id } : {}), name: action.name, instruction: action.instruction, trigger: action.trigger, target: action.target, paused: was?.paused ?? false };
    return done({ action: 'bot-routine-save', botId: bot.id, routine, ...(action.notify ? { notify: action.notify as never } : {}) });
  }
  if (action.action === 'routine-pause') {
    const bot = botOf(host, action.botId); const was = bot.routines.find((item) => item.id === action.routineId); if (!was) throw new HubError('ROUTINE_MISSING', 'This routine is no longer here.');
    // A webhook routine whose secret cannot be read would be given a new one by a save, which no phone may see: that is made on the computer.
    if (was.trigger.kind === 'webhook' && bot.secretLost?.includes(was.id)) throw new HubError('WEBHOOK_ON_COMPUTER', 'This routine needs a new secret, which is made on the computer.');
    return done({ action: 'bot-routine-save', botId: bot.id, routine: { id: was.id, name: was.name, instruction: was.instruction, trigger: was.trigger, target: was.target, paused: action.paused } });
  }
  if (action.action === 'routine-delete') return done({ action: 'bot-routine-remove', botId: action.botId, routineId: action.routineId });
  if (action.action === 'learning') return done({ action: 'bot-learning-switch', botId: action.botId, on: action.on });
  if (action.action === 'quiet-hours') return done({ action: 'bot-quiet-hours', quiet: action.quiet });
  if (action.action === 'team-add') {
    const like = typeof action.start === 'object' ? teamOf(host, action.start.like) : null;
    // Each bot of the team copied brings its levels with it: a team with a bot at Full access makes bots at Full access.
    if (typeof action.start === 'object' && phoneTeams(host.data()).find((item) => item.key === (action.start as { like: string }).like)!.team.bots.some(atFull) && action.confirmFull !== true) throw new HubError('FULL_UNCONFIRMED', FULL_WORDS);
    return done({ action: 'bot-team-add', directory: action.directory, start: like ? { like } : action.start as 'lead' | 'empty', ...(action.engine ? { engine: action.engine } : {}) } as BotRequest);
  }
  if (action.action === 'team-lead') return done({ action: 'bot-team-lead', directory: teamOf(host, action.team), botId: action.botId } as BotRequest);
  if (action.action === 'team-remove') return done({ action: 'bot-team-remove', directory: teamOf(host, action.team) });
  if (action.action === 'bot-add') {
    if (action.copyOf && atFull(botOf(host, action.copyOf)) && action.confirmFull !== true) throw new HubError('FULL_UNCONFIRMED', FULL_WORDS);
    return done({ action: 'bot-add', directory: teamOf(host, action.team), name: action.name, ...(action.role ? { role: action.role as never } : {}), ...(action.engine ? { engine: action.engine } : {}), ...(action.copyOf ? { copyOf: action.copyOf } : {}) });
  }
  if (action.action === 'bot-remove') return done({ action: 'bot-remove', id: action.botId, ...(action.lead !== undefined ? { lead: action.lead } : {}) });
  if (action.action === 'undo') return done({ action: 'bot-undo', id: action.id });
  throw new HubError('BOT_REQUEST', 'Trace on the computer does not know this bot request. Update Trace there.');
}
