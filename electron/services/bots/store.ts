import { isClaudeEffort } from '../../../shared/model-name';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { GITHUB_EVENTS, githubRepo, LEVEL_ORDER, MAX_BOT_SKILLS, MAX_BOTS, MAX_ROUTINES, MAX_RUNS, routineTargets, type Bot, type BotInput, type BotLevel, type BotRun, type Routine, type RoutineInput } from '../../../shared/bots';
import { parseCron, validZone } from '../../../shared/cron';
import { AGENT_ID } from '../../../shared/agent-definition';
import { botSkillSchema, MAX_MODEL_LENGTH } from '../../../shared/schemas';
import { botModelRule, validBotModel } from '../../../shared/bot-pickers';
import { HubError } from '../cli/engine-adapter';
import { directory, load, save } from '../workbench/local-store';
import type { SecretCipher } from '../remote/screen-sharing';
import { roomRoutineId } from './handoff';

/**
 * Bots' records (docs/bots.md, section 2): `bots.json` (the bots, their routines and the one switch), `bots/runs/<id>.json`
 * (each bot's newest 200 runs) and `bot-secrets.json` (webhook secrets, never sent to the window after they are shown
 * once). Trace's own data, written as scheduled jobs' is (local-store.ts: a temp file renamed, links refused).
 */
const FILE = 'bots.json'; const SECRETS = 'bot-secrets.json';
/**
 * `bot-starts.json`: each bot's runs started on this computer's day (`day`, local midnight to midnight), by run id, so the
 * day's count (`runsPerDay`) does not depend on the 200 run records kept for display, and a run counted by Trace and again
 * when the runner's record of it is collected counts once. A new day starts it empty.
 */
const STARTS = 'bot-starts.json'; const MAX_STARTS = 1000;
const startsSchema = z.object({ day: z.string().max(20), bots: z.record(z.uuid(), z.array(z.uuid()).max(MAX_STARTS)) });
/**
 * `bot-task-channels.json`: the channels bots' routines opened for their tasks, the newest last, where Ask always asks
 * (docs/bots.md, section 7). Kept apart from the routine, whose own note of its last one goes when it is deleted while
 * that channel is still open. Only ids.
 */
const TASK_CHANNELS = 'bot-task-channels.json'; const MAX_TASK_CHANNELS = 500;
const taskChannelsSchema = z.array(z.uuid()).max(MAX_TASK_CHANNELS);
/** This computer's day for a time, `YYYY-MM-DD` (local midnight to midnight, as `Date.toDateString` counts it). */
export const localDay = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
const level = z.enum(['ask', 'edits', 'full']);
const text = (max: number) => z.string().max(max);
const name = z.string().trim().min(1).max(80);
/** A small picture as a data URL; its first bytes must be the format it claims (checked in avatarImage). */
const IMAGE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
export const MAX_AVATAR_BYTES = 96 * 1024;
const avatar = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('initial'), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) }).strict(),
  z.object({ kind: z.literal('image'), data: z.string().max(Math.ceil(MAX_AVATAR_BYTES / 3) * 4 + 40).refine(avatarImage, 'Use a PNG, JPEG or WebP picture of at most 96 KB.') }).strict(),
]);
const engine = z.discriminatedUnion('engine', [
  z.object({ engine: z.enum(['claude', 'codex', 'gemini']), model: text(MAX_MODEL_LENGTH), effort: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional() }).strict()
    .refine(item => !item.effort || item.engine === 'codex' || (item.engine === 'claude' && isClaudeEffort(item.effort)), 'Choose a supported effort level.'),
  z.object({ engine: z.literal('custom'), agent: z.string().regex(AGENT_ID), model: text(200) }).strict(),
]);
const folder = z.discriminatedUnion('kind', [z.object({ kind: z.literal('project'), directory: z.string().min(1).max(4096) }).strict(), z.object({ kind: z.literal('own') }).strict()]);
/** A skill as saved, for skills a bot learns (learning.ts): the one schema (shared/schemas.ts) the Bots page, a phone and a linked computer keep to. */
export { botSkillSchema };
const skill = botSkillSchema;
const app = z.object({ name, url: z.url({ protocol: /^https$/ }).max(500) }).strict();
const budgets = z.object({ runsPerDay: z.number().int().min(1).max(200), minutesPerRun: z.number().int().min(1).max(120) }).strict();
/** Saved names keep the older, looser rule, so bots.json saved before still reads; a new save takes GitHub's (githubRepo), and the watch skips any other. */
const savedRepo = z.string().regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, 'Name each repository as owner/name.');
const repo = z.string().max(140).refine(githubRepo, 'Name each repository as owner/name, as GitHub writes it.');
const triggerOf = (repos: z.ZodType<string>) => z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule'), cron: z.string().max(120).refine((value) => Boolean(parseCron(value)), 'Use a five-field cron, such as 0 8 * * 1-5.'), timezone: z.string().max(64).refine(validZone, 'Choose a time zone such as Europe/London.') }).strict(),
  z.object({ kind: z.literal('github'), repos: z.array(repos).min(1, 'Name at least one repository.').max(10), events: z.array(z.enum(GITHUB_EVENTS)).min(1, 'Choose at least one event.').max(GITHUB_EVENTS.length) }).strict(),
  z.object({ kind: z.literal('webhook') }).strict(),
]);
const routineFields = { name, instruction: z.string().trim().min(1).max(4000), trigger: triggerOf(savedRepo), target: z.enum(['chat', 'fresh', 'task']), paused: z.boolean() };
const routine = z.object({ id: z.uuid(), ...routineFields, checkedAt: z.iso.datetime(), pausedUntil: z.iso.datetime().optional(), active: z.object({ taskId: z.uuid(), sessionId: z.uuid() }).strict().optional() }).strict();
const botFields = { name, title: text(120), avatar, engine, folder, instructions: text(20_000), facts: z.array(z.string().trim().min(1).max(500)).max(50), skills: z.array(skill).max(MAX_BOT_SKILLS), apps: z.array(app).max(10), permissions: level, routineLevel: level, budgets };
const bot = z.object({ id: z.uuid(), ...botFields, chatSessionId: z.uuid(), paused: z.boolean(), routines: z.array(routine).max(MAX_ROUTINES), createdAt: z.iso.datetime() }).strict();
const dataSchema = z.object({ pausedAll: z.boolean(), bots: z.array(bot).max(MAX_BOTS) }).strict();
const run = z.object({ id: z.uuid(), botId: z.uuid(), routineId: z.uuid(), trigger: text(500), at: z.iso.datetime(), startedAt: z.iso.datetime().optional(), endedAt: z.iso.datetime().optional(), where: z.enum(['chat', 'fresh', 'runner', 'task']).optional(), taskId: z.uuid().optional(), sessionId: z.uuid().optional(), result: z.enum(['queued', 'running', 'done', 'failed', 'skipped', 'missed', 'held', 'limited']), note: text(1000), summary: text(4000).optional(), usage: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), costUsd: z.number().nonnegative().optional() }).strict().optional(), details: z.string().max(8000).optional(), folderMark: z.string().regex(/^[0-9a-f]{32}$/).optional(), outside: z.literal(true).optional() }).strict();
const runsSchema = z.object({ runs: z.array(run).max(MAX_RUNS) }).strict();
/**
 * A webhook routine's secret: `sealed`, as the system encrypts it (safeStorage, 1.68.0), or `secret` in plain text where
 * this computer cannot encrypt (no keychain), and in a file an earlier Trace wrote, until it is sealed on load.
 */
const secretEntry = z.object({ botId: z.uuid(), secret: z.string().min(32).max(128).optional(), sealed: z.string().min(1).max(16384).optional() }).strict().refine((entry) => Boolean(entry.secret || entry.sealed), 'A secret is missing.');
const secretsSchema = z.object({ routines: z.record(z.uuid(), secretEntry) }).strict();
type SecretEntry = z.infer<typeof secretEntry>;
export const botInputSchema = z.object({ id: z.uuid().optional(), ...botFields }).strict();
export const routineInputSchema = z.object({ id: z.uuid().optional(), ...routineFields, trigger: triggerOf(repo) }).strict();
export type BotData = z.infer<typeof dataSchema>;

/** A data URL whose bytes start as the format it names says, within the size. */
export function avatarImage(value: string): boolean {
  const match = value.match(IMAGE); if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64'); if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) return false;
  if (match[1] === 'png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (match[1] === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

export class BotStore {
  constructor(private root: string, private now = () => new Date(), private cipher?: SecretCipher) {}
  data(): BotData { return load(this.root, FILE, dataSchema, { pausedAll: false, bots: [] }) as BotData; }
  /**
   * bots.json is one file of at most 4 MB (local-store.ts). Past it, the save is refused with what to do: with many bots
   * it is their pictures (up to 96 KB each) and long skills that fill it.
   */
  private write(data: BotData) {
    try { save(this.root, FILE, data); }
    catch (error) { throw error instanceof HubError && error.code === 'LOCAL_LIMIT' ? new HubError('BOTS_TOO_LARGE', 'Your bots take more room than Trace can save (4 MB in all). It is usually their pictures: use a smaller picture or an initial for some bots, or shorten long skills. Nothing was changed.') : error; }
    finally { this.chats = null; }
  }
  /** The bots' chat session ids, kept in memory between saves, so asking whether a chat is a bot's reads no file (every message sent in any chat asks). */
  private chats: Set<string> | null = null;
  hasChat(sessionId: string): boolean { if (!this.chats) { try { this.chats = new Set(this.bots().map((item) => item.chatSessionId)); } catch { return false; } } return this.chats.has(sessionId); }
  bots(): Bot[] { return this.data().bots as Bot[]; }
  bot(id: string): Bot { const found = this.bots().find((item) => item.id === id); if (!found) throw new HubError('BOT_MISSING', 'This bot is no longer here.'); return found; }
  /** Changes one bot as it is saved now; nothing when it was deleted meanwhile. */
  change(id: string, edit: (item: Bot) => Bot) { const data = this.data(); if (!data.bots.some((item) => item.id === id)) return; this.write({ ...data, bots: data.bots.map((item) => item.id === id ? dataSchema.shape.bots.element.parse(edit(item as Bot)) : item) }); }
  /** Gives bots their titles in one write, so all of them change or none does. */
  retitle(titles: ReadonlyMap<string, string>) { if (!titles.size) return; const data = this.data(); this.write({ ...data, bots: data.bots.map((item) => titles.has(item.id) ? dataSchema.shape.bots.element.parse({ ...item, title: titles.get(item.id) }) : item) }); }
  /** The bot's own folder, made on first use. */
  home(id: string) { const folder = path.join(this.root, 'bots', id, 'home'); fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); return folder; }
  folderOf(item: Pick<Bot, 'id' | 'folder'>) { return item.folder.kind === 'own' ? this.home(item.id) : item.folder.directory; }

  saveBot(input: BotInput): Bot {
    const given = botInputSchema.parse(input); const data = this.data(); const previous = given.id ? data.bots.find((item) => item.id === given.id) : undefined;
    if (given.id && !previous) throw new HubError('BOT_MISSING', 'This bot is no longer here.');
    // The bot's chat and task channels take its model as a channel's (shared/schemas.ts; a custom agent's as its
    // definition's), so a save takes the same IDs, trimmed. A model saved before this check that it fails is kept while
    // it is unchanged, so a rename or another edit still saves (the editor says to fix it).
    const model = given.engine.model.trim(); const kept = previous && previous.engine.engine === given.engine.engine && previous.engine.model === given.engine.model;
    if (validBotModel(given.engine.engine, model)) given.engine = { ...given.engine, model };
    else if (!kept) throw new HubError('BOT_MODEL', botModelRule(given.engine.engine));
    if (!previous && data.bots.length >= MAX_BOTS) throw new HubError('BOT_LIMIT', `Up to ${MAX_BOTS} bots are kept. Delete one to add another.`);
    // Unattended runs never get more than the bot itself (docs/bots.md, section 2).
    if (LEVEL_ORDER[given.routineLevel as BotLevel] > LEVEL_ORDER[given.permissions as BotLevel]) throw new HubError('BOT_LEVEL', 'Routines cannot run with more permission than the bot has. Lower the routines’ level, or raise the bot’s.');
    // A new agent may not take every routine where it runs now (a Gemini CLI bot has no chat, a custom agent no one-shot mode).
    if (previous?.routines.some((item) => !routineTargets(given.engine.engine).includes(item.target))) throw new HubError('ROUTINE_TARGET', 'This agent cannot run some of the bot’s routines where they run now. Change where they run first.');
    const { id: _id, ...fields } = given;
    const value: Bot = { ...(previous as Bot | undefined ?? { routines: [], paused: false, chatSessionId: randomUUID(), createdAt: this.now().toISOString() }), ...fields, folder: fields.folder.kind === 'project' ? { kind: 'project', directory: directory(fields.folder.directory) } : fields.folder, id: previous?.id ?? randomUUID() } as Bot;
    this.write({ ...data, bots: previous ? data.bots.map((item) => item.id === value.id ? value : item) : [...data.bots, value] }); return value;
  }
  deleteBot(id: string) { this.bot(id); this.takeBots([id]); this.purgeBot(id); }
  /**
   * Takes bots out of bots.json and gives them back with their places, leaving what else is kept of them (their runs,
   * their webhook secrets) as it is: a removal that can still be undone (docs/bots.md, section 21). Out of bots.json, a
   * bot runs nothing and no reader finds it.
   */
  takeBots(ids: readonly string[]): { bot: Bot; index: number }[] {
    const data = this.data(); const taken = (data.bots as Bot[]).flatMap((bot, index) => ids.includes(bot.id) ? [{ bot, index }] : []);
    if (taken.length) this.write({ ...data, bots: data.bots.filter((item) => !ids.includes(item.id)) }); return taken;
  }
  /** Puts taken bots back where they were (one already back is left alone), within the limit. */
  restoreBots(taken: readonly { bot: Bot; index: number }[]) {
    const data = this.data(); const bots = [...data.bots as Bot[]];
    for (const { bot, index } of [...taken].sort((a, b) => a.index - b.index)) if (!bots.some((item) => item.id === bot.id)) bots.splice(Math.min(index, bots.length), 0, bot);
    if (bots.length > MAX_BOTS) throw new HubError('BOT_LIMIT', `Up to ${MAX_BOTS} bots are kept, so this cannot be brought back. Remove another bot first.`);
    this.write(dataSchema.parse({ ...data, bots }) as BotData);
  }
  /** What is kept of a bot beside bots.json goes for good: its webhook secrets and its runs. */
  purgeBot(id: string) {
    this.dropSecrets((entry) => entry.botId === id);
    try { fs.rmSync(path.join(this.root, 'bots', 'runs', `${id}.json`), { force: true }); } catch { /* Kept: a stray record file reads as nothing once its bot is gone. */ }
  }
  /** The schedules of these bots continue from now (their team was resumed): what fell due meanwhile is not owed. A bot paused by its own switch is left, and resumed by it. */
  resumeBots(ids: readonly string[]) { const data = this.data(); if (!ids.length) return; this.write({ ...data, bots: (data.bots as Bot[]).map((item) => ids.includes(item.id) && !item.paused ? { ...item, routines: this.resumed(item.routines) } : item) }); }
  /**
   * A bot's switch. Runs that fell due while it was paused are not owed when it is resumed (as a paused scheduled job's
   * were not): a missed run catches up however late (routine-clock.ts), and pausing is not missing.
   */
  setPaused(id: string, paused: boolean) { const was = this.bot(id).paused; this.change(id, (item) => ({ ...item, paused, ...(was && !paused ? { routines: this.resumed(item.routines) } : {}) })); }
  /** The one switch (docs/bots.md, section 7); resumed, as a bot's own switch. */
  setPausedAll(paused: boolean) { const data = this.data(); this.write({ ...data, pausedAll: paused, ...(data.pausedAll && !paused ? { bots: (data.bots as Bot[]).map((item) => item.paused ? item : { ...item, routines: this.resumed(item.routines) }) } : {}) }); }
  /** Each routine's schedule continues from now. */
  private resumed(routines: Routine[]): Routine[] { const now = this.now().toISOString(); return routines.map((item) => item.paused ? item : { ...item, checkedAt: now }); }

  /** Saves a routine; a new webhook routine gets its secret, given back once. */
  saveRoutine(botId: string, input: RoutineInput): { routine: Routine; secret?: string } {
    const given = routineInputSchema.parse(input); const owner = this.bot(botId); const previous = given.id ? owner.routines.find((item) => item.id === given.id) : undefined;
    if (given.id && !previous) throw new HubError('ROUTINE_MISSING', 'This routine is no longer here.');
    if (!previous && owner.routines.length >= MAX_ROUTINES) throw new HubError('ROUTINE_LIMIT', `Up to ${MAX_ROUTINES} routines are kept per bot.`);
    if (!routineTargets(owner.engine.engine).includes(given.target)) throw new HubError('ROUTINE_TARGET', owner.engine.engine === 'gemini' ? 'A Gemini CLI bot’s routines each open a new channel with a task: Trace runs no chat for a Gemini CLI bot.' : 'A custom agent’s routines run in its chat or as a task: Trace has no one-shot mode for it.');
    const { id: _id, ...fields } = given;
    // Checked from now: a time already passed waits for its next turn, as a scheduled job's did; so does one resumed
    // (what fell due while it was paused is not owed).
    const value: Routine = { ...fields, id: previous?.id ?? randomUUID(), checkedAt: previous && !(previous.paused && !fields.paused) && JSON.stringify(previous.trigger) === JSON.stringify(fields.trigger) ? previous.checkedAt : this.now().toISOString(), ...(previous?.pausedUntil ? { pausedUntil: previous.pausedUntil } : {}), ...(previous?.active ? { active: previous.active } : {}) } as Routine;
    this.change(botId, (item) => ({ ...item, routines: previous ? item.routines.map((entry) => entry.id === value.id ? value : entry) : [...item.routines, value] }));
    if (value.trigger.kind !== 'webhook') { this.dropSecrets((_entry, routineId) => routineId === value.id); return { routine: value }; }
    if (this.secrets().routines[value.id]) return { routine: value };
    return { routine: value, secret: this.newSecret(botId, value.id) };
  }
  deleteRoutine(botId: string, routineId: string) { this.takeRoutine(botId, routineId); this.purgeRoutine(routineId); }
  /** Takes a routine out of its bot and gives it back with its place; its webhook secret stays until purgeRoutine (a removal that can still be undone). */
  takeRoutine(botId: string, routineId: string): { routine: Routine; index: number } | null {
    const owner = this.bot(botId); const index = owner.routines.findIndex((entry) => entry.id === routineId); if (index < 0) return null;
    this.change(botId, (item) => ({ ...item, routines: item.routines.filter((entry) => entry.id !== routineId) })); return { routine: owner.routines[index], index };
  }
  /** Puts a taken routine back where it was, its schedule continuing from now (what fell due meanwhile is not owed). */
  restoreRoutine(botId: string, taken: { routine: Routine; index: number }) {
    const owner = this.bot(botId); if (owner.routines.some((entry) => entry.id === taken.routine.id)) return;
    if (owner.routines.length >= MAX_ROUTINES) throw new HubError('ROUTINE_LIMIT', `Up to ${MAX_ROUTINES} routines are kept per bot, so this cannot be brought back.`);
    const routine = { ...taken.routine, checkedAt: this.now().toISOString() };
    this.change(botId, (item) => { const routines = [...item.routines]; routines.splice(Math.min(taken.index, routines.length), 0, routine); return { ...item, routines }; });
  }
  purgeRoutine(routineId: string) { this.dropSecrets((_entry, id) => id === routineId); }
  changeRoutine(botId: string, routineId: string, edit: (item: Routine) => Routine) { this.change(botId, (item) => ({ ...item, routines: item.routines.map((entry) => entry.id === routineId ? edit(entry) : entry) })); }

  /**
   * Adds bots made elsewhere (the scheduled jobs' move, jobs-migration.ts), or routines to bots already here, in one write.
   * Checked against the same schema and limits; throws, writing nothing, when they do not fit.
   */
  importBots(bots: Bot[]) {
    const data = this.data(); const byId = new Map((data.bots as Bot[]).map((item) => [item.id, item]));
    for (const item of bots) { const kept = byId.get(item.id); byId.set(item.id, kept ? { ...kept, routines: [...kept.routines, ...item.routines.filter((routine) => !kept.routines.some((entry) => entry.id === routine.id))] } : item); }
    if (byId.size > MAX_BOTS) throw new HubError('BOT_LIMIT', `Up to ${MAX_BOTS} bots are kept.`);
    this.write(dataSchema.parse({ ...data, bots: [...byId.values()] }) as BotData);
  }
  /** Adds run records for a bot that may not be saved yet (the jobs' move writes them first, so a crash keeps none half-done). */
  importRuns(botId: string, records: BotRun[]) {
    const runs = this.runs(botId); const kept = [...runs.filter((item) => !records.some((entry) => entry.id === item.id)), ...records.map((item) => run.parse(item) as BotRun)].sort((a, b) => a.at.localeCompare(b.at));
    this.keepStarts(botId, kept.slice(0, -MAX_RUNS));
    fs.mkdirSync(this.runsRoot(), { recursive: true, mode: 0o700 }); save(this.runsRoot(), `${botId}.json`, { runs: kept.slice(-MAX_RUNS) });
  }

  private canSeal() { try { return this.cipher?.available() === true; } catch { return false; } }
  /** A secret as it is kept: sealed where the system can encrypt, plain where it cannot (webhooks keep working). */
  private kept(botId: string, secret: string): SecretEntry { return this.canSeal() ? { botId, sealed: this.cipher!.encrypt(secret) } : { botId, secret }; }
  /** A new secret as it is kept; plain when encrypting it throws, so the webhook still works (Settings says secrets are plain). */
  private keptNew(botId: string, secret: string): SecretEntry { try { return this.kept(botId, secret); } catch { return { botId, secret }; } }
  /** The file, with any plain secret sealed as it is read (once the system can encrypt: one written before 1.68.0, or on a computer without a keychain then). */
  private secrets() {
    const file = load(this.root, SECRETS, secretsSchema, { routines: {} }); if (!this.canSeal() || !Object.values(file.routines).some((entry) => entry.secret)) return file;
    // The system says it can encrypt, but an encryption that throws leaves the file as read: plain secrets keep working.
    let routines: typeof file.routines; try { routines = Object.fromEntries(Object.entries(file.routines).map(([id, entry]) => [id, entry.secret ? this.kept(entry.botId, entry.secret) : entry])); } catch { return file; }
    try { save(this.root, SECRETS, { routines }); } catch { /* Sealed again at the next read. */ } return { routines };
  }
  private dropSecrets(match: (entry: { botId: string }, routineId: string) => boolean) { const all = this.secrets(); const kept = Object.fromEntries(Object.entries(all.routines).filter(([id, entry]) => !match(entry, id))); if (Object.keys(kept).length !== Object.keys(all.routines).length) save(this.root, SECRETS, { routines: kept }); }
  /** A new secret for a webhook routine, replacing its old one; the only time it is given out. */
  newSecret(botId: string, routineId: string): string {
    const found = this.bot(botId).routines.find((item) => item.id === routineId); if (!found || found.trigger.kind !== 'webhook') throw new HubError('ROUTINE_MISSING', 'This webhook routine is no longer here.');
    const secret = randomBytes(32).toString('base64url'); const all = this.secrets(); save(this.root, SECRETS, { routines: { ...all.routines, [routineId]: this.keptNew(botId, secret) } }); return secret;
  }
  /** The secret a webhook's signature is checked with, or null (none, or sealed and not readable here). */
  secretOf(routineId: string): { botId: string; secret: string } | null {
    try { const entry = this.secrets().routines[routineId]; if (!entry) return null; const secret = entry.sealed ? (this.canSeal() ? this.cipher!.decrypt(entry.sealed) : null) : entry.secret ?? null; return secret ? { botId: entry.botId, secret } : null; } catch { return null; }
  }
  /** A webhook routine whose secret is kept but cannot be read here (sealed on a keychain this computer no longer has): its bot, or null. */
  secretLost(routineId: string): { botId: string } | null { try { const entry = this.secrets().routines[routineId]; return entry && !this.secretOf(routineId) ? { botId: entry.botId } : null; } catch { return null; } }
  /** Whether some webhook secret is kept in plain text (this computer cannot encrypt): Settings says so. */
  plainSecrets(): boolean { try { return Object.values(this.secrets().routines).some((entry) => entry.secret); } catch { return false; } }

  private taskChannelIds: string[] | null = null;
  /** The channels bots' tasks opened; read once, as each message in a channel asks. Unreadable: those of this Trace alone, and the file is left as it is. */
  taskChannels(): readonly string[] { if (!this.taskChannelIds) try { this.taskChannelIds = load(this.root, TASK_CHANNELS, taskChannelsSchema, []); } catch { this.taskChannelIds = []; } return this.taskChannelIds; }
  /** Notes channels a task opens in, before they open. Not saved (a full disk, an unreadable file): it holds until Trace quits. */
  addTaskChannels(ids: readonly string[]) {
    const had = this.taskChannels(); const added = ids.filter((id) => !had.includes(id)); if (!added.length) return;
    this.taskChannelIds = [...had, ...added].slice(-MAX_TASK_CHANNELS);
    try { load(this.root, TASK_CHANNELS, taskChannelsSchema, []); save(this.root, TASK_CHANNELS, this.taskChannelIds); } catch { /* Kept in memory. */ }
  }
  /** The bot's runs started today as counted (`bot-starts.json`); empty on another day, or when the file cannot be read. */
  startsToday(botId: string): Set<string> {
    try { const file = load(this.root, STARTS, startsSchema, { day: '', bots: {} }); return new Set(file.day === localDay(this.now()) ? file.bots[botId] ?? [] : []); } catch { return new Set(); }
  }
  /** Counts a run's start (`at`) in its bot's day, once by its id; a start on another day than today is not today's. */
  countStart(botId: string, runId: string, at: string) {
    const day = localDay(this.now()); if (localDay(new Date(at)) !== day) return;
    // Missing: a new file. Unreadable (in use just now, or damaged): left as it is, never written over, so no other bot's
    // starts today are lost; the day's count reads the run records meanwhile, and the next start tries again.
    let file: z.infer<typeof startsSchema>; try { file = load(this.root, STARTS, startsSchema, { day, bots: {} }); } catch { return; }
    if (file.day !== day) file = { day, bots: {} };
    const ids = file.bots[botId] ?? []; if (ids.includes(runId)) return;
    save(this.root, STARTS, { day, bots: { ...file.bots, [botId]: [...ids, runId].slice(-MAX_STARTS) } });
  }
  /**
   * Records leaving the 200 kept stay in the day's count: one started today is counted before it goes. A record made
   * before `bot-starts.json` was kept (Trace 1.79 and earlier) is in no count yet, so 200 of them, pushed out one at a
   * time after the update, would have let a 201st run start. A Team room request never counts.
   */
  private keepStarts(botId: string, dropped: BotRun[]) {
    for (const item of dropped) if (item.startedAt && item.routineId !== roomRoutineId(botId)) { try { this.countStart(botId, item.id, item.startedAt); } catch { /* Not counted: the storage folder cannot be written. */ } }
  }
  private runsRoot() { return path.join(this.root, 'bots', 'runs'); }
  runs(botId: string): BotRun[] { try { return load(this.runsRoot(), `${botId}.json`, runsSchema, { runs: [] }).runs as BotRun[]; } catch { return []; } }
  /** Adds or replaces a run record (by id); the newest 200 are kept. */
  putRun(value: BotRun) {
    run.parse(value); if (!this.bots().some((item) => item.id === value.botId)) return;
    const runs = this.runs(value.botId); const kept = runs.some((item) => item.id === value.id) ? runs.map((item) => item.id === value.id ? value : item) : [...runs, value];
    this.keepStarts(value.botId, kept.slice(0, -MAX_RUNS));
    fs.mkdirSync(this.runsRoot(), { recursive: true, mode: 0o700 }); save(this.runsRoot(), `${value.botId}.json`, { runs: kept.slice(-MAX_RUNS) });
  }
}
