import type { BotView } from './bots';
import { folderKey, folderName } from './channel-name';

/**
 * Bot teams (docs/bots.md, section 20): a team is every bot that works in one project folder. Teams are worked out from
 * the bots' own `folder`, never saved: nothing here writes bots.json, and a bot moved to another folder changes team.
 */
/** The one group for bots that work in their own folder, each with its own memory. */
export const OWN_TEAM = 'own'; export const OWN_TEAM_NAME = 'Not in a project';
/** What a team's bots must carry to be grouped and counted. */
export type TeamBot = Pick<BotView, 'id' | 'folder' | 'state'> & { learning?: Pick<NonNullable<BotView['learning']>, 'pending'> };
export interface BotTeam<B extends TeamBot = BotView> {
  /** `project:<folder as compared>` or OWN_TEAM: the same for two spellings of one folder (case, slashes). */ key: string;
  /** The folder's last part, or OWN_TEAM_NAME. */ name: string;
  /** The project folder as its first bot wrote it; none for the own-folder group. */ directory: string | null;
  bots: B[];
  /** Lessons waiting for the person across its bots, and how many bots are running something now. */ pending: number; working: number;
}
/** The key of the team a bot's folder puts it in. A project bot with no folder written is with the own-folder bots. */
export const teamKey = (folder: BotView['folder']) => folder.kind === 'project' && folderKey(folder.directory) ? `project:${folderKey(folder.directory)}` : OWN_TEAM;

/**
 * The teams of these bots: one for each project folder (paths compared as `sameFolder` does, so `C:\Work\App` and
 * `c:/work/app/` are one team), by name then folder, and last the own-folder group. Bots keep their saved order.
 */
export function botTeams<B extends TeamBot>(bots: readonly B[]): BotTeam<B>[] {
  const teams = new Map<string, BotTeam<B>>();
  for (const bot of bots) {
    const key = teamKey(bot.folder); const directory = key !== OWN_TEAM && bot.folder.kind === 'project' ? bot.folder.directory : null;
    const team = teams.get(key) ?? { key, name: directory ? folderName(directory) : OWN_TEAM_NAME, directory, bots: [], pending: 0, working: 0 };
    team.bots.push(bot); team.pending += bot.learning?.pending ?? 0; if (bot.state === 'running') team.working += 1; teams.set(key, team);
  }
  const order = (a: BotTeam<B>, b: BotTeam<B>) => Number(a.key === OWN_TEAM) - Number(b.key === OWN_TEAM) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return [...teams.values()].sort(order);
}
/** The team a bot is in. */
export const teamOf = <B extends TeamBot>(teams: readonly BotTeam<B>[], botId: string) => teams.find((team) => team.bots.some((bot) => bot.id === botId)) ?? null;

/** "3 bots", "1 lesson", "no routines": a count in words. */
export const countWords = (count: number, one: string, many = `${one}s`) => `${count === 0 ? 'no' : count} ${count === 1 ? one : many}`;
/** A team in one line, under its name and as its rail button's name: "3 bots, 1 working, 2 lessons waiting for approval". */
export function teamWords(team: Pick<BotTeam<TeamBot>, 'bots' | 'pending' | 'working'>): string {
  return [countWords(team.bots.length, 'bot'), team.working ? `${team.working} working` : '', team.pending ? `${countWords(team.pending, 'lesson')} waiting for approval` : ''].filter(Boolean).join(', ');
}

/** What a bot is doing, as the roster's dot draws it: never by colour alone, `botDoing` says it in words. */
export type BotDoing = 'paused' | 'working' | 'waiting' | 'needs' | 'idle';
export const botDoingKind = (bot: Pick<BotView, 'state'> & { learning?: Pick<NonNullable<BotView['learning']>, 'pending'> }): BotDoing =>
  bot.state === 'paused' ? 'paused' : bot.state === 'running' ? 'working' : bot.state === 'held' || bot.state === 'queued' ? 'waiting' : bot.learning?.pending ? 'needs' : 'idle';
/**
 * What a bot is doing, in words: paused (by its own switch, or with every bot), the routine it is running, waiting for
 * its chat or to start, lessons it wants to keep, or Ready.
 */
export function botDoing(bot: Pick<BotView, 'state' | 'paused' | 'doing'> & { learning?: Pick<NonNullable<BotView['learning']>, 'pending'> }, pausedAll = false): string {
  if (bot.state === 'paused') return pausedAll && !bot.paused ? 'Paused with every bot' : 'Paused';
  if (bot.state === 'running') return bot.doing ? `Working on ${bot.doing.routine}` : 'Working';
  if (bot.state === 'held') return 'Waiting for its chat'; if (bot.state === 'queued') return 'Waiting to start';
  const pending = bot.learning?.pending ?? 0; return pending ? `Wants to keep ${pending === 1 ? 'a lesson' : `${pending} lessons`}` : 'Ready';
}
/** A roster button's name: the bot's name, its title when it has one, and what it is doing ("Ops, Release manager, Ready"). */
export const memberLabel = (bot: Pick<BotView, 'name' | 'title'>, doing: string) => [bot.name, bot.title.trim(), doing].filter(Boolean).join(', ');
