import type { BotTeamRecord, BotView } from './bots';
import { folderKey, folderName } from './channel-name';
import { ROOM_ROUTINE } from './bot-room';

/**
 * Bot teams (docs/bots.md, sections 20 and 21): a team is every bot that works in one project, in its folder or in a
 * copy of it (a Git worktree: `teamDirectory`, which the host works out). Who is in a team is never saved: a bot moved to another folder changes team. A team's record
 * (bot-teams.json, `BotTeamRecord`) adds only what the folders cannot say: a team with no bots yet, its pause, its lead.
 */
/** The one group for bots that work in their own folder, each with its own memory. */
export const OWN_TEAM = 'own'; export const OWN_TEAM_NAME = 'Not in a project';
/** What of a bot says it needs the person: lessons waiting, skills offered, and what Trace could not do for it. */
export type BotNeeds = { learning?: { pending: number; offers?: readonly unknown[] } } & Partial<Pick<BotView, 'discord' | 'runnerProblem' | 'secretLost'>>;
/** What a team's bots must carry to be grouped and counted. */
export type TeamBot = Pick<BotView, 'id' | 'folder' | 'teamDirectory' | 'state'> & BotNeeds & { name?: string };
export interface BotTeam<B extends TeamBot = BotView> {
  /** `project:<folder as compared>` or OWN_TEAM: the same for two spellings of one folder (case, slashes). */ key: string;
  /** The folder's last part (with its parent folder when two teams' folders end alike), or OWN_TEAM_NAME. */ name: string;
  /** The project folder (never a copy of it) as its first bot has it; none for the own-folder group. */ directory: string | null;
  bots: B[];
  /** From its record: the whole team is paused, and the bot that leads it (none without a record, or when that bot is no longer in it). */ paused: boolean; lead: string | null; fileReviewer?: string; projectChecks?: boolean;
  /** Across its bots: lessons waiting for the person, skills offered, bots with something wrong, and bots running something now. */ pending: number; offers: number; problems: number; working: number;
}
/** The project folder of a bot's team: the main checkout when it works in a copy (the host's answer), else its own folder; null for a bot in no project. */
export const teamFolder = (bot: Pick<BotView, 'folder' | 'teamDirectory'>) => bot.folder.kind === 'project' ? bot.teamDirectory ?? bot.folder.directory : null;
/**
 * The key of the team a project folder is (null: no project): by whether there is one, never by its text, so a project at a drive's or
 * the disk's root (whose compared form is short or empty) is still a project's team. Folders are compared as text
 * (`folderKey`): a junction or link to a folder, a Windows 8.3 short name and a path with `..` in it are not resolved,
 * so each is a team of its own. The host saves a bot's folder as its real path, so this is rare.
 */
export const teamKey = (directory: string | null) => directory === null ? OWN_TEAM : `project:${folderKey(directory)}`;
/** The key of the team a bot is in. */
export const botTeamKey = (bot: Pick<BotView, 'folder' | 'teamDirectory'>) => teamKey(teamFolder(bot));

/**
 * A team's name as it may leave this computer (a phone, Discord, a linked computer): only the LAST part of its project
 * folder, with nothing of a drive or a separator. '' when the folder has no such part to give: a drive's or the disk's
 * root (D:, whose last part is the drive's letter) and a share's root (//server/share, whose last part is the
 * share's name) say where the project is, not what it is called.
 */
export function teamLabel(directory: string): string {
  if (/^[\\/]{2}[^\\/]+[\\/]+[^\\/]+[\\/]*$/.test(directory)) return '';
  const part = (directory.split(/[\\/]/).filter(Boolean).at(-1) ?? '').replace(/[\\/:]/g, '').trim();
  return /^[a-z]$/i.test(part) && /^[\\/]*[a-z]:?[\\/]*$/i.test(directory) ? '' : part;
}

/** What is wrong with a bot that only the person can put right, in a few words; none when nothing is. The whole note stays in its details. */
export function botProblem(bot: BotNeeds): string {
  if (bot.secretLost?.length) return 'A routine needs a new secret';
  if (bot.runnerProblem && Object.keys(bot.runnerProblem).length) return 'A routine won’t run while Trace is closed';
  return bot.discord?.note ? 'Post to Discord was turned off' : '';
}
const offersOf = (bot: BotNeeds) => bot.learning?.offers?.length ?? 0;
/** How many things of a bot wait for the person: lessons to approve and skills to review. */
export const botWaiting = (bot: BotNeeds) => (bot.learning?.pending ?? 0) + offersOf(bot);
const last = (directory: string, parts: number) => directory.split(/[\\/]/).filter(Boolean).slice(-parts).join('/');

/**
 * The teams of these bots: one for each project folder (paths compared as `sameFolder` does, so `C:\Work\App` and
 * `c:/work/app/` are one team), by name then folder, and last the own-folder group. Bots keep their saved order. Two
 * folders that end alike are told apart by their parent folder in the name ("one/app", "two/app"), and by the whole
 * folder when that is the same too.
 */
export function botTeams<B extends TeamBot>(bots: readonly B[], records: readonly BotTeamRecord[] = []): BotTeam<B>[] {
  const teams = new Map<string, BotTeam<B>>();
  const made = (key: string, directory: string | null): BotTeam<B> => { const team = teams.get(key) ?? { key, name: directory === null ? OWN_TEAM_NAME : folderName(directory) || 'Project folder', directory, bots: [], paused: false, lead: null, pending: 0, offers: 0, problems: 0, working: 0 }; teams.set(key, team); return team; };
  for (const bot of bots) {
    const team = made(botTeamKey(bot), teamFolder(bot));
    team.bots.push(bot); team.pending += bot.learning?.pending ?? 0; team.offers += offersOf(bot); if (botProblem(bot)) team.problems += 1; if (bot.state === 'running') team.working += 1;
  }
  // A record adds a team that has no bots yet, its pause, and its lead while that bot is in it.
  for (const record of records) { const team = made(teamKey(record.directory), record.directory); team.paused = record.paused; team.lead = team.bots.some((bot) => bot.id === record.lead) ? record.lead : null; if (team.lead && record.fileReviewer === team.lead) { team.fileReviewer = team.lead; if (record.projectChecks) team.projectChecks = true; } }
  const list = [...teams.values()]; const same = (name: string) => list.filter((team) => team.directory !== null && team.name.toLowerCase() === name.toLowerCase());
  for (const team of list.filter((item) => item.directory !== null && same(item.name).length > 1)) team.name = last(team.directory!, 2) || team.name;
  for (const team of list.filter((item) => item.directory !== null && same(item.name).length > 1)) team.name = team.directory!;
  const order = (a: BotTeam<B>, b: BotTeam<B>) => Number(a.key === OWN_TEAM) - Number(b.key === OWN_TEAM) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return list.sort(order);
}
/** The team a bot is in. */
export const teamOf = <B extends TeamBot>(teams: readonly BotTeam<B>[], botId: string) => teams.find((team) => team.bots.some((bot) => bot.id === botId)) ?? null;
/**
 * The name each of a team's bots answers to, by id. Two bots of one name can meet when one of them works in a copy of the
 * project: the one in the main checkout keeps the plain name, and the copy's is "Vera (App-copy)", by its folder (and the
 * first of its id when that is not enough). Two of one name in the main checkout stay as they are.
 */
export function teamNames(bots: readonly Pick<BotView, 'id' | 'name' | 'folder' | 'teamDirectory'>[], copy = (bot: Pick<BotView, 'folder' | 'teamDirectory'>) => bot.folder.kind === 'project' && folderKey(teamFolder(bot)!) !== folderKey(bot.folder.directory)): Map<string, string> {
  const key = (name: string) => name.trim().toLowerCase(); const names = new Map(bots.map((bot) => [bot.id, bot.name.trim()]));
  const away = bots.filter((bot) => bot.folder.kind === 'project' && copy(bot) && bots.some((other) => other.id !== bot.id && key(other.name) === key(bot.name)));
  for (const bot of away) names.set(bot.id, `${bot.name.trim()} (${(bot.folder.kind === 'project' && teamLabel(bot.folder.directory) || 'copy').slice(0, 60)})`);
  // Read whole before any is changed, so each of two that are alike gets its id.
  const given = [...names]; for (const { id } of away) { const name = names.get(id)!; if (given.some(([other, taken]) => other !== id && key(taken) === key(name))) names.set(id, `${name.slice(0, -1)} ${id.slice(0, 4)})`); }
  return names;
}
/** A team's bots under the names they answer to there (`teamNames`), for its room and roster: the same list while no name changes. */
export function calledBots<B extends Pick<BotView, 'id' | 'name' | 'folder' | 'teamDirectory'>>(bots: B[]): B[] { const names = teamNames(bots); return bots.every((bot) => names.get(bot.id) === bot.name.trim()) ? bots : bots.map((bot) => ({ ...bot, name: names.get(bot.id)! })); }
/** Why bots of a team that work in a copy are not in the main project's team (`BotView.copyNote`), each said once. */
export const copyNotes = (bots: readonly Pick<BotView, 'copyNote'>[]) => [...new Set(bots.flatMap((bot) => bot.copyNote ? [bot.copyNote] : []))];

/** "3 bots", "1 lesson", "no routines": a count in words. */
export const countWords = (count: number, one: string, many = `${one}s`) => `${count === 0 ? 'no' : count} ${count === 1 ? one : many}`;
/** Everything of a team that waits for the person, as its rail button counts it: lessons, skills offered, and bots with something wrong. */
export const teamNeeds = (team: Pick<BotTeam<TeamBot>, 'pending' | 'offers' | 'problems'>) => team.pending + team.offers + team.problems;
/** A team in one line, under its name and as its rail button's name: "3 bots, 1 working, 2 lessons waiting for approval, 1 skill to review, 1 bot needs you". */
export function teamWords(team: Pick<BotTeam<TeamBot>, 'bots' | 'pending' | 'offers' | 'problems' | 'working'> & { paused?: boolean }): string {
  return [countWords(team.bots.length, 'bot'), team.paused ? 'paused' : team.working ? `${team.working} working` : '', team.pending ? `${countWords(team.pending, 'lesson')} waiting for approval` : '', team.offers ? `${countWords(team.offers, 'skill')} to review` : '',
    team.problems ? `${team.problems} ${team.problems === 1 ? 'bot needs' : 'bots need'} you` : ''].filter(Boolean).join(', ');
}

/** A team in a few words, for its line in the sidebar: who is working, else paused, else how many bots. What waits for the person is under Needs you. `busy`: bots replying in their chats. */
export function teamDoing(team: { bots: readonly { id: string; name: string; state: BotView['state'] }[]; paused: boolean }, pausedAll = false, busy: readonly string[] = []): string {
  const at = team.bots.filter((bot) => bot.state === 'running' || busy.includes(bot.id));
  return at.length ? `${at.length > 2 ? at.length : at.map((bot) => bot.name).join(' and ')} working` : pausedAll || team.paused ? 'Paused' : countWords(team.bots.length, 'bot');
}

/** What a bot is doing, as the roster's mark draws it: never by colour alone, `botDoing` says it in words and each has its own shape. */
export type BotDoing = 'paused' | 'working' | 'waiting' | 'needs' | 'idle';
/** Working first (it passes); then something wrong, which only the person can put right; then paused, waiting, and what waits for approval. */
export const botDoingKind = (bot: Pick<BotView, 'state'> & BotNeeds): BotDoing =>
  bot.state === 'running' ? 'working' : botProblem(bot) ? 'needs' : bot.state === 'paused' ? 'paused' : bot.state === 'held' || bot.state === 'queued' ? 'waiting' : botWaiting(bot) ? 'needs' : 'idle';
/** Each kind in one word, under a bot's short name where the roster has no room for the sentence. */
export const DOING_WORD: Record<BotDoing, string> = { paused: 'Paused', working: 'Working', waiting: 'Waiting', needs: 'Needs you', idle: 'Ready' };
const keepWords = (bot: BotNeeds) => { const pending = bot.learning?.pending ?? 0; const offers = offersOf(bot); return [pending ? `keep ${pending === 1 ? 'a lesson' : `${pending} lessons`}` : '', offers ? `save ${offers === 1 ? 'a skill' : `${offers} skills`}` : ''].filter(Boolean).join(' and '); };
/** What a bot waits for the person with, in words: what is wrong with it, else the lessons it wants to keep and the skills it offers; none when nothing waits. */
export function botAsks(bot: BotNeeds): string { const keep = keepWords(bot); return botProblem(bot) || (keep ? `Wants to ${keep}` : ''); }
/**
 * What a bot is doing, in words: paused (by its own switch, with its team, or with every bot), the routine it is running, waiting for
 * its chat or to start, the lessons it wants to keep and the skills it offers, or Ready; and, after that, what is wrong
 * with it ("Paused. A routine needs a new secret").
 */
export function botDoing(bot: Pick<BotView, 'state' | 'paused' | 'doing' | 'teamPaused' | 'stopping' | 'finishing'> & BotNeeds, pausedAll = false): string {
  const problem = botProblem(bot); const keep = keepWords(bot);
  // Paused while the background runner has not yet said its run stopped: said as it is, never as stopped (docs/bots.md, section 21.5).
  const paused = `${pausedAll && !bot.paused ? 'Paused with every bot' : bot.teamPaused && !bot.paused ? 'Paused with the team' : 'Paused'}${bot.stopping ? ', stopping its background run' : bot.finishing ? ', its background run finishes first' : ''}`;
  const state = bot.state === 'paused' ? paused : bot.state === 'running' ? bot.doing ? bot.doing.routine === ROOM_ROUTINE ? 'Working on a team room request' : `Working on ${bot.doing.routine}` : 'Working'
    : bot.state === 'held' ? 'Waiting for its chat' : bot.state === 'queued' ? 'Waiting to start' : keep ? `Wants to ${keep}` : problem ? '' : 'Ready';
  return [state, problem].filter(Boolean).join('. ');
}
/**
 * A paused team, as its banner and its Pause confirmation say it: its work is said to be stopped only once no bot of it
 * is still stopping a run the background runner made while Trace was away (`BotView.stopping`, docs/bots.md section 21.5).
 */
export function teamPausedWords(team: { name: string; bots: readonly Pick<BotView, 'stopping' | 'finishing'>[] }, brief = false): string {
  const stopping = team.bots.some((bot) => bot.stopping);
  // An earlier background runner cannot stop one bot's run: it finishes within its time limit, and that is what is said.
  if (team.bots.some((bot) => bot.finishing)) return brief ? `The ${team.name} team is paused. A run its bots started while Trace was closed finishes first: this background runner cannot stop it.`
    : `The ${team.name} team is paused. A run its bots started while Trace was closed finishes first, within its time limit: this background runner cannot stop it. After that they do nothing, their chats included, until you resume the team.`;
  if (brief) return stopping ? `The ${team.name} team is paused. Stopping what its bots started while Trace was closed.` : `The ${team.name} team is paused. Nothing runs until you resume it.`;
  return stopping ? `The ${team.name} team is paused. Its bots are still stopping what they started while Trace was closed, and they do nothing more, their chats included, until you resume the team.`
    : `The ${team.name} team is paused. What its bots were doing was stopped, and they do nothing, their chats included, until you resume the team.`;
}
/** What a bot's pause did to its work, for a confirmation (the phone's, Discord's): stopped only once it is (`BotView.stopping`, `finishing`). */
export const pausedWorkWords = (bot: Pick<BotView, 'stopping' | 'finishing'> | undefined) => bot?.finishing ? 'the run it started while Trace was closed finishes first, within its time limit, because this background runner cannot stop it'
  : bot?.stopping ? 'the run it started while Trace was closed is still being stopped' : 'what it was doing was stopped';
/** A roster button's name: the bot's name, its title when it has one, and what it is doing ("Ops, Release manager, Ready"). */
export const memberLabel = (bot: Pick<BotView, 'name' | 'title'>, doing: string) => [bot.name, bot.title.trim(), doing].filter(Boolean).join(', ');

/**
 * What to say beside a bot's name where two bots share it (names are a team's own), for the phone and Discord: only the
 * LAST part of its project folder, never more of the path (the rail's longer names, "one/app" or a whole folder, stay on
 * the computer), with nothing of a drive or a separator in it; and the first of its id when that part alone does not
 * tell the twins apart (two folders that end alike, two of one team, or no project). '' for a name alone.
 */
export function botLabels(bots: readonly (Pick<BotView, 'id' | 'name' | 'folder'>)[]): Map<string, string> {
  const part = (bot: Pick<BotView, 'folder'>) => bot.folder.kind === 'project' ? teamLabel(bot.folder.directory) : ''; const labels = new Map<string, string>();
  for (const bot of bots) {
    const twins = bots.filter((other) => other.id !== bot.id && other.name.trim().toLowerCase() === bot.name.trim().toLowerCase()); if (!twins.length) { labels.set(bot.id, ''); continue; }
    const mine = part(bot); const alike = !mine || twins.some((other) => part(other).toLowerCase() === mine.toLowerCase());
    labels.set(bot.id, [mine, alike ? bot.id.slice(0, 4) : ''].filter(Boolean).join(' '));
  }
  return labels;
}
