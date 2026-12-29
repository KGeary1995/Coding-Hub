import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_BOTS, MAX_ROUTINES, type Bot, type BotTeamRecord, type Routine } from '../../../shared/bots';
import { BOT_ROLE_IDS, DEFAULT_ROLE, type BotRoleId } from '../../../shared/bot-roles';
import { folderName, sameFolder } from '../../../shared/channel-name';
import { HubError } from '../cli/engine-adapter';
import fs from 'node:fs';
import path from 'node:path';
import { keepBackup } from '../hub/file-backups';
import { load, save } from '../workbench/local-store';
import { FolderOrigins } from './team-folder';

/**
 * Teams' records (docs/bots.md, section 21), in `bot-teams.json`: what a bot's folder cannot say. Who is in a team is
 * still each bot's `folder` in bots.json (shared/bot-teams.ts), a Git worktree counting as its main checkout
 * (team-folder.ts); this file adds a team that has no bots yet, a team's
 * pause, its lead, and each bot's role. Apart from bots.json, whose schema is strict, so a Trace before this one still
 * reads its bots; Trace's own data, written as bots.json is (local-store.ts: a temp file renamed, links refused).
 * A file that is missing reads as no records, and one that cannot be read as none too (`read`): teams are then still
 * worked out from the bots, without pauses, leads or roles, and the Bots page says so.
 */
const FILE = 'bot-teams.json'; const TRASH = 'bot-removed.json';
/** Every bot could be a team of its own, and as many more with no bots yet. */
export const MAX_TEAMS = MAX_BOTS * 2;
const daily = z.object({
  id: z.uuid(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), lead: z.uuid(), to: z.array(z.uuid()).min(2).max(6),
  ask: z.string().min(1).max(3600), lastDay: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional(),
}).strict();
/** `inbox`: the folder the person chose for this team's inbox (section 23.14), an absolute path; none: off. */
const teamSchema = z.object({ fileReviewer: z.uuid().optional(), projectChecks: z.boolean().optional(), daily: daily.optional(), inbox: z.string().min(1).max(4096).optional(), id: z.uuid(), directory: z.string().min(1).max(4096), paused: z.boolean(), lead: z.uuid().nullable(), createdAt: z.iso.datetime() }).strip();
/** `was`: the title a bot had before it became its team's lead, given back when it no longer leads. */
const memberSchema = z.object({ role: z.string().max(40), was: z.string().max(120).optional() }).strip();
/** Keys a later Trace adds are dropped on read, not a reason to refuse the file (as bots-extra.json). */
const fileSchema = z.object({ teams: z.array(teamSchema).max(MAX_TEAMS).default([]), bots: z.record(z.uuid(), memberSchema).refine((value) => Object.keys(value).length <= MAX_BOTS * 4, 'Too many bots.').default({}) }).strip();
type TeamsFile = z.infer<typeof fileSchema>; export type TeamMember = z.infer<typeof memberSchema>;
const EMPTY = (): TeamsFile => ({ teams: [], bots: {} });
/**
 * Starts one of Trace's own record files again, empty, when it cannot be read (the person's choice, on the Bots page): the
 * file as it is goes to Trace's backups first (`config-backups/`, as every file Trace replaces; nothing is thrown away),
 * then an empty valid file takes its place. Where the old file was kept, or null when there was none to keep.
 */
function startAgain(root: string, name: string, empty: unknown): string | null {
  const file = path.join(root, name); let kept: string | null = null;
  if (fs.existsSync(file)) {
    if (fs.lstatSync(file).isSymbolicLink() || !fs.statSync(file).isFile()) throw new HubError('LOCAL_DATA', `${name} is not a file Trace can replace. Remove it from Trace’s storage folder yourself.`);
    // At most 8 MB of it is kept as text; a larger file is not one Trace wrote.
    if (fs.statSync(file).size > 8 * 1024 * 1024) throw new HubError('LOCAL_DATA', `${name} is too large to keep a copy of. Move it out of Trace’s storage folder yourself.`);
    kept = keepBackup(file, fs.readFileSync(file, 'utf8')); fs.unlinkSync(file);
  }
  save(root, name, empty); return kept;
}
const known = (role: string | undefined): BotRoleId => (BOT_ROLE_IDS as readonly string[]).includes(role ?? '') && role !== 'lead' ? role as BotRoleId : DEFAULT_ROLE;

export class BotTeams {
  /** `unfinished`: what a team has under way that its record does not say (an objective, room work), in words: the service's to say. */
  constructor(private root: string, private now = () => new Date(), private unfinished: (record: BotTeamRecord) => string[] = () => [], readonly origins = new FolderOrigins()) {}
  /** Throws (LOCAL_DATA) when the file cannot be read; it is then left as it is. */
  data(): TeamsFile { return load(this.root, FILE, fileSchema, EMPTY()); }
  /** The records, or none while the file cannot be read: nothing depends on this file to find a team's bots. */
  read(): TeamsFile { try { return this.data(); } catch { return EMPTY(); } }
  /** Whether the file is there but cannot be read (the page says teams show without their pauses, leads and roles). */
  unreadable(): boolean { try { this.data(); return false; } catch { return true; } }
  /** Empty records in place of a file that cannot be read, which is kept in Trace's backups: every team's pause, lead and roles are lost. */
  startAgain(): string | null { return startAgain(this.root, FILE, EMPTY()); }
  private write(data: TeamsFile) {
    const checked = fileSchema.safeParse(data);
    if (!checked.success) throw new HubError('LOCAL_DATA', `The teams could not be saved: ${checked.error.issues[0]?.message ?? 'a value does not fit'}.`);
    save(this.root, FILE, checked.data);
  }
  records(): BotTeamRecord[] { return this.read().teams; }
  /** A team's record by its project folder, compared as teams are (case and slashes aside); none when it has none. */
  record(directory: string, data = this.read()): BotTeamRecord | undefined { return data.teams.find((team) => sameFolder(team.directory, directory)); }
  /** What is set in a record, in words, that joining another team would lose: while there is any, a copy's team stays its own. */
  private setIn(record: BotTeamRecord): string[] { return [...(record.paused ? ['it is paused'] : []), ...(record.lead ? ['it has a team lead'] : []), ...(record.inbox ? ['it has an inbox folder'] : []), ...(record.daily ? ['it has a daily review'] : []), ...this.unfinished(record)]; }
  /**
   * The project folder whose team a folder's bots are in (docs/bots.md, section 21.1): the main checkout for a Git worktree
   * its repository lists, unless the worktree has a team record of its own with something set; else the folder itself.
   */
  home(directory: string, data = this.read()): string {
    const origin = this.origins.of(directory); if (origin?.kind !== 'copy') return directory;
    const own = this.record(directory, data); return own && this.setIn(own).length ? directory : origin.main;
  }
  /** Whether a folder has no team of its own to add: it is a copy, whose bots are in its main checkout's team. */
  inAnother(directory: string, data = this.read()): boolean { return !sameFolder(this.home(directory, data), directory); }
  /**
   * As `home`, with a claim that cannot be confirmed just now (the main checkout is away) counted as a copy: the team the
   * folder's bots are in again once it can. Only for what an Undo puts back or leaves: it lets no folder into a team.
   */
  private returning(directory: string, data: TeamsFile): string {
    const origin = this.origins.of(directory); if (!origin) return directory;
    const own = this.record(directory, data); return own && this.setIn(own).length ? directory : origin.main;
  }
  /** The main project whose team a copy's bots are in, or are in again once its claim is confirmed; null when the folder's team is its own. */
  joinedMain(directory: string, data = this.read()): string | null { const main = this.returning(directory, data); return sameFolder(main, directory) ? null : main; }
  /** Whether a bot is in the team of this project folder, or is again once its folder's claim is confirmed. */
  belongs(bot: Pick<Bot, 'folder'>, directory: string, data = this.read()): boolean { return this.isIn(bot, directory, data) || bot.folder.kind === 'project' && sameFolder(this.returning(bot.folder.directory, data), directory); }
  /** Whether a record names the bot as its team's lead, also while its copy cannot be confirmed: such a lead is kept (section 21.1), though it reads as none (`leads`). */
  keepsLead(bot: Pick<Bot, 'id' | 'folder'>, data = this.read()): boolean { return data.teams.some((team) => team.lead === bot.id && this.belongs(bot, team.directory, data)); }
  /** The project folder of a bot's team; null for a bot in a folder of its own. */
  teamFolder(bot: Pick<Bot, 'folder'>, data = this.read()): string | null { return bot.folder.kind === 'project' ? this.home(bot.folder.directory, data) : null; }
  /** Whether a bot is in the team of this project folder. */
  isIn(bot: Pick<Bot, 'folder'>, directory: string, data = this.read()): boolean { const folder = this.teamFolder(bot, data); return folder !== null && sameFolder(folder, directory); }
  /** Whether a bot works in a copy of its team's project, not in the main checkout. */
  inCopy(bot: Pick<Bot, 'folder'>, data = this.read()): boolean { return bot.folder.kind === 'project' && !this.isIn(bot, bot.folder.directory, data); }
  /** The record of the team a bot's folder puts it in. */
  recordOf(bot: Pick<Bot, 'folder'>, data = this.read()): BotTeamRecord | undefined { const folder = this.teamFolder(bot, data); return folder === null ? undefined : this.record(folder, data); }
  /** The main project a bot's folder names without it being confirmed: its team's pause holds the bot, and nothing else of that team reaches it. */
  claimed(bot: Pick<Bot, 'folder'>): string | null { const origin = bot.folder.kind === 'project' ? this.origins.of(bot.folder.directory) : null; return origin?.kind === 'claim' ? origin.main : null; }
  /** The project folder of a paused team that holds a bot only by its folder's unconfirmed claim, or null. */
  heldBy(bot: Pick<Bot, 'folder'>, data = this.read()): string | null { const main = this.claimed(bot); return main !== null && this.record(main, data)?.paused === true ? main : null; }
  /** Whether the bot's team is paused, or the team its folder claims without proof. */
  paused(bot: Pick<Bot, 'folder'>, data = this.read()): boolean { return this.recordOf(bot, data)?.paused === true || this.heldBy(bot, data) !== null; }
  /** What the Bots page says of a bot in a copy that is not in the main project's team, and why; none for any other bot. */
  copyNote(bot: Pick<Bot, 'folder'>, data = this.read()): string | undefined {
    if (bot.folder.kind !== 'project') return undefined; const { directory } = bot.folder; const origin = this.origins.of(directory); if (!origin) return undefined;
    const main = folderName(origin.main);
    if (origin.kind === 'claim') return `Its folder says it is a copy of ${main}, but Trace could not confirm that with ${main}’s own Git files, so it is not in that team. ${this.heldBy(bot, data) ? `It is held because the ${main} team is paused: resume that team to let it work.` : `It is held while the ${main} team is paused.`}`;
    const own = this.record(directory, data); const set = own ? this.setIn(own) : []; if (!set.length) return undefined;
    return `Its folder is a copy of ${main}. This team stays its own because ${set.length > 1 ? `${set.slice(0, -1).join(', ')} and ${set.at(-1)}` : set[0]}. Once that is cleared, its bots join the ${main} team.`;
  }
  /** The records of copies whose bots are in the main project's team now, with nothing set in them: left out of what is shown, and dropped by the service. */
  joined(data = this.read()): { record: BotTeamRecord; main: string }[] { return data.teams.flatMap((record) => { const main = this.home(record.directory, data); return sameFolder(main, record.directory) ? [] : [{ record, main }]; }); }
  /** Drops a joined copy's record, once the file as it is has been kept in Trace's backups. Throws, with nothing dropped, when it cannot be kept. */
  drop(id: string) { const data = this.data(); if (!data.teams.some((team) => team.id === id)) return; const file = path.join(this.root, FILE); keepBackup(file, fs.readFileSync(file, 'utf8')); this.write({ ...data, teams: data.teams.filter((team) => team.id !== id) }); }
  /** Whether the bot leads its team (the record points at it, and it is still in that team's folder). */
  leads(bot: Pick<Bot, 'id' | 'folder'>, data = this.read()): boolean { return this.recordOf(bot, data)?.lead === bot.id; }
  /** A bot's role: the one it was given, else Teammate (every bot made before teams). Team lead is not kept here: the team's record points at its lead. */
  role(botId: string, data = this.read()): BotRoleId { return known(data.bots[botId]?.role); }
  member(botId: string, data = this.read()): TeamMember | undefined { return data.bots[botId]; }

  /** The team's record, made when it has none (a team worked out from its bots gets one the first time something is kept of it). */
  ensure(directory: string): BotTeamRecord {
    const data = this.data(); const found = this.record(directory, data); if (found) return found;
    if (data.teams.length >= MAX_TEAMS) throw new HubError('TEAM_LIMIT', `Up to ${MAX_TEAMS} teams are kept. Remove one to add another.`);
    const made: BotTeamRecord = { id: randomUUID(), directory, paused: false, lead: null, createdAt: this.now().toISOString() };
    this.write({ ...data, teams: [...data.teams, made] }); return made;
  }
  /** Changes a team's record (made when it has none). */
  change(directory: string, edit: (team: BotTeamRecord) => BotTeamRecord): BotTeamRecord {
    const id = this.ensure(directory).id; const data = this.data(); let changed!: BotTeamRecord;
    this.write({ ...data, teams: data.teams.map((team) => { if (team.id !== id) return team; changed = edit(team); if (changed.lead !== team.lead) { delete changed.fileReviewer; delete changed.projectChecks; } return changed; }) }); return changed;
  }
  /** Takes a team's record out and gives it back (none when it had none): its bots are removed by the caller. */
  remove(directory: string): BotTeamRecord | null { const data = this.data(); const found = this.record(directory, data); if (!found) return null; this.write({ ...data, teams: data.teams.filter((team) => team.id !== found.id) }); return found; }
  /** Puts a record back as it was (a removal undone, a lead given back): in place of the one for that folder, if any. */
  restore(record: BotTeamRecord) { const data = this.data(); this.write({ ...data, teams: [...data.teams.filter((team) => team.id !== record.id && !sameFolder(team.directory, record.directory)), record] }); }
  /** A bot's role, and the title it had before it led its team (`was`: null takes it off; left as it was when absent). */
  setMember(botId: string, change: { role?: BotRoleId; was?: string | null }) {
    const data = this.data(); const before = data.bots[botId]; const role = known(change.role ?? before?.role);
    const was = change.was === undefined ? before?.was : change.was ?? undefined;
    this.write({ ...data, bots: { ...data.bots, [botId]: { role, ...(was !== undefined ? { was } : {}) } } });
  }
  /** Puts members' entries back as they were (null: none). */
  restoreMembers(members: Record<string, TeamMember | null>) { const data = this.data(); const bots = { ...data.bots }; for (const [id, entry] of Object.entries(members)) { if (entry) bots[id] = entry; else delete bots[id]; } this.write({ ...data, bots }); }
  /** A bot removed for good: its role goes, and no team is led by it. Never throws: a stray entry is never read. */
  forgetBot(botId: string) {
    try { const data = this.data(); if (!(botId in data.bots) && !data.teams.some((team) => team.lead === botId)) return; const bots = { ...data.bots }; delete bots[botId]; this.write({ teams: data.teams.map((team) => team.lead === botId ? { ...team, lead: null } : team), bots }); } catch { /* Left as it is. */ }
  }
}

/**
 * What was removed and can still be brought back (docs/bots.md, section 21), in `bot-removed.json`: a removed bot is out
 * of bots.json at once, so it runs nothing and nothing lists it, and is kept here whole, with its place, for
 * REMOVE_UNDO_MS. Undo puts it back; otherwise what else is kept of it (its runs, lessons, secrets) goes then, or when
 * Trace next starts if it quit meanwhile. A removed routine likewise.
 */
const takenBot = z.object({ bot: z.looseObject({ id: z.uuid(), chatSessionId: z.uuid(), name: z.string() }), index: z.number().int().min(0) }).strict();
const takenRoutine = z.object({ botId: z.uuid(), routine: z.looseObject({ id: z.uuid() }), index: z.number().int().min(0) }).strict();
const removalSchema = z.object({ id: z.uuid(), at: z.iso.datetime(), kind: z.enum(['bot', 'team', 'routine']), bots: z.array(takenBot).max(MAX_BOTS).default([]), routine: takenRoutine.optional(),
  /** As they were before the removal: the team's record (null: it had none), members' entries and bots' titles it changed (a lead handed on). */
  team: teamSchema.nullable().optional(), directory: z.string().max(4096).optional(), members: z.record(z.uuid(), memberSchema.nullable()).optional(), titles: z.record(z.uuid(), z.string().max(120)).optional(),
  /** How many times a team had been paused since Trace started (`BotService.pauses`): a pause with a higher number was pressed after this removal. */
  pauses: z.number().int().min(0).optional() }).strip();
const trashSchema = z.object({ removals: z.array(removalSchema).max(MAX_BOTS + MAX_ROUTINES) }).strip();
export interface Removal { id: string; at: string; kind: 'bot' | 'team' | 'routine'; bots: { bot: Bot; index: number }[]; routine?: { botId: string; routine: Routine; index: number };
  team?: BotTeamRecord | null; directory?: string; members?: Record<string, TeamMember | null>; titles?: Record<string, string>; pauses?: number }

export class BotTrash {
  constructor(private root: string) {}
  /** The removed bots' ids and chats, kept in memory between writes: whether a chat or a bot is held here is asked often (every message sent, every run the runner made), and reads no file. */
  private held: { bots: Set<string>; chats: Set<string> } | null = null;
  private known() { if (!this.held) { const all = this.list(); this.held = { bots: new Set(all.flatMap((item) => item.bots.map(({ bot }) => bot.id))), chats: new Set(all.flatMap((item) => item.bots.map(({ bot }) => bot.chatSessionId))) }; } return this.held; }
  private write(removals: Removal[]) { try { save(this.root, TRASH, trashSchema.parse({ removals })); } finally { this.held = null; } }
  /** Throws (LOCAL_DATA) when the file cannot be read: nothing is then removed with Undo, so nothing is lost. */
  list(): Removal[] { return load(this.root, TRASH, trashSchema, { removals: [] }).removals as unknown as Removal[]; }
  /** Whether the file is there but cannot be read: nothing can be removed with Undo until it is started again (the Bots page offers that). */
  unreadable(): boolean { try { this.list(); return false; } catch { return true; } }
  /** An empty list in place of a file that cannot be read, which is kept in Trace's backups: what was removed and could still be brought back stays removed. */
  startAgain(): string | null { try { return startAgain(this.root, TRASH, { removals: [] }); } finally { this.held = null; } }
  /** Kept before anything is taken out of bots.json: a removal the file cannot hold is refused, with everything as it was. */
  add(removal: Removal) { this.write([...this.list(), removal]); }
  /** Takes a removal off the list (undone, or gone for good) and gives it back; null when it is not there. */
  take(id: string): Removal | null { const all = this.list(); const found = all.find((item) => item.id === id) ?? null; if (found) this.write(all.filter((item) => item.id !== id)); return found; }
  /** Whether a chat is a removed bot's that can still be brought back; false while the file cannot be read. */
  hasChat(sessionId: string): boolean { try { return this.known().chats.has(sessionId); } catch { return false; } }
  /** Whether a bot is held here. True while the file cannot be read too: what is asked for it (may its runs be forgotten?) must wait. */
  holds(botId: string): boolean { try { return this.known().bots.has(botId); } catch { return true; } }
  /** The chat of a bot that was removed and can still be brought back: its name, for the reason a message there is refused. */
  chatOf(sessionId: string): string | null { try { for (const removal of this.list()) for (const { bot } of removal.bots) if (bot.chatSessionId === sessionId) return bot.name; } catch { /* Unreadable: no chat is known. */ } return null; }
}
