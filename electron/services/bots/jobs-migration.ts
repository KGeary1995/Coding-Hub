import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { MAX_ROUTINES, type Bot, type BotEngine, type BotRun, type Routine } from '../../../shared/bots';
import { validZone } from '../../../shared/cron';
import { AGENT_ID } from '../../../shared/agent-definition';
import { keepBackup } from '../hub/file-backups';
import type { BotStore } from './store';

/**
 * Scheduled jobs (1.39.0) became bot routines (docs/bots.md, section 10). Once, at start: each job in
 * `scheduled-jobs.json` becomes a `task` routine (a new channel and a task per run, as the job ran) of a bot for its
 * agent and folder, called after the folder, and the file is backed up (config-backups, as updateConfig does) and
 * removed. A routine keeps its job's id, so a job already moved is never moved twice; the bot's id comes from its agent
 * and folder, so a move cut short and done again adds to the same bot.
 */
export const JOBS_FILE = 'scheduled-jobs.json';
/** The level a job's channel started at (DEFAULT_PERMISSIONS in shared/schemas.ts): its routine keeps it. */
const JOB_LEVEL = 'edits' as const;
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];

// The jobs file as 1.39.0 to 1.61.0 wrote it (electron/services/workbench/scheduled-jobs.ts), read as it was.
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const schedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily'), time }).strict(),
  z.object({ kind: z.literal('weekdays'), time, days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }).strict(),
  z.object({ kind: z.literal('hours'), every: z.number().int().refine((value) => HOUR_STEPS.includes(value)), time }).strict(),
]);
const lastRun = z.object({ at: z.iso.datetime(), result: z.enum(['started', 'skipped', 'missed', 'failed']), note: z.string().max(500), taskId: z.uuid().optional(), sessionId: z.uuid().optional() }).strict();
const job = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(150), directory: z.string().min(1).max(4096), engine: z.enum(['claude', 'codex', 'gemini', 'custom']), agent: z.string().regex(AGENT_ID).optional(), prompt: z.string().trim().min(1).max(2000), schedule, paused: z.boolean(), createdAt: z.iso.datetime(), checkedAt: z.iso.datetime(), lastRun: lastRun.optional(), active: z.object({ taskId: z.uuid(), sessionId: z.uuid() }).strict().optional() }).strict();
const jobsSchema = z.object({ jobs: z.array(job).max(20) }).strict();
export type OldJob = z.infer<typeof job>;

/** A job's schedule as a cron, in the computer's own zone (a job ran on its local clock). */
export function jobCron(plan: OldJob['schedule']): string {
  const [hour, minute] = plan.time.split(':').map(Number);
  if (plan.kind === 'daily') return `${minute} ${hour} * * *`;
  if (plan.kind === 'weekdays') return `${minute} ${hour} * * ${[...new Set(plan.days)].sort((a, b) => a - b).join(',')}`;
  // Every N hours of each day, counted from its time (scheduled-jobs.ts timesOn).
  return `${minute} ${Array.from({ length: 24 / plan.every }, (_, index) => (hour % plan.every) + index * plan.every).join(',')} * * *`;
}
const perDay = (plan: OldJob['schedule']) => plan.kind === 'hours' ? 24 / plan.every : 1;
/** A UUID made from text, so the same agent and folder always give the same bot. */
function stableId(text: string): string {
  const hex = createHash('sha256').update(text).digest('hex').slice(0, 32).split('');
  hex[12] = '4'; hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join(''); return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', custom: 'custom agent' } as const;
const COLORS = ['#4f8cff', '#7c5cff', '#2bb673', '#e0a526', '#e05a4f', '#d4a64a', '#3aa7c9'];
/** A job's last run as a run record: started is done (its channel opened and took its task). */
function runOf(botId: string, item: OldJob): BotRun | null {
  const last = item.lastRun; if (!last) return null;
  const result = last.result === 'started' ? 'done' : last.result;
  return { id: stableId(`trace-job-run:${item.id}:${last.at}`), botId, routineId: item.id, trigger: 'schedule (a scheduled job before it became a routine)', at: last.at, ...(last.result === 'started' ? { startedAt: last.at } : {}), endedAt: last.at, where: 'task', result, note: last.note, ...(last.taskId ? { taskId: last.taskId } : {}), ...(last.sessionId ? { sessionId: last.sessionId } : {}) };
}

export type JobsMigration = { moved: number; bots: number } | { error: string } | null;
/**
 * Moves the jobs, if there is a jobs file. Null when there is none; `{ error }` when it could not be read or the bots do
 * not fit (the file is then kept as it is, and tried again at the next start).
 */
export function migrateScheduledJobs(root: string, store: BotStore, zone = localZone(), now = () => new Date()): JobsMigration {
  const file = path.join(root, JOBS_FILE); if (!fs.existsSync(file)) return null;
  let text: string; let jobs: OldJob[];
  try { if (fs.lstatSync(file).isSymbolicLink()) throw new Error('link'); text = fs.readFileSync(file, 'utf8'); jobs = jobsSchema.parse(JSON.parse(text)).jobs; }
  catch { return { error: `${JOBS_FILE} could not be read, so its scheduled jobs were not moved to Bots. It was kept as it is.` }; }
  let existing: Bot[]; try { existing = store.bots(); } catch { return { error: 'bots.json could not be read, so the scheduled jobs were not moved to Bots yet.' }; }
  const moved = new Set(existing.flatMap((bot) => bot.routines.map((routine) => routine.id)));
  const waiting = jobs.filter((item) => !moved.has(item.id));
  const timezone = validZone(zone) ? zone : 'UTC';
  // One bot per agent and folder.
  const groups = new Map<string, OldJob[]>();
  for (const item of waiting) { const key = `${item.engine}\u0000${item.agent ?? ''}\u0000${item.directory}`; groups.set(key, [...(groups.get(key) ?? []), item]); }
  const folders = new Map<string, number>(); for (const list of groups.values()) { const name = path.basename(list[0].directory) || list[0].directory; folders.set(name, (folders.get(name) ?? 0) + 1); }
  const bots: Bot[] = []; let color = 0;
  for (const list of groups.values()) {
    const first = list[0]; const id = stableId(`trace-jobs:${first.engine}:${first.agent ?? ''}:${first.directory}`); const kept = existing.find((bot) => bot.id === id);
    if ((kept?.routines.length ?? 0) + list.length > MAX_ROUTINES) return { error: `A bot keeps up to ${MAX_ROUTINES} routines, so the scheduled jobs were not moved to Bots yet.` };
    const folder = path.basename(first.directory) || first.directory;
    const engine: BotEngine = first.engine === 'custom' ? { engine: 'custom', agent: first.agent ?? '', model: '' } : { engine: first.engine, model: '' };
    const name = (folders.get(folder)! > 1 ? `${folder} (${first.engine === 'custom' ? first.agent : ENGINE_NAMES[first.engine]})` : folder).slice(0, 80);
    const routines: Routine[] = list.map((item) => ({ id: item.id, name: item.name.slice(0, 80), instruction: item.prompt, trigger: { kind: 'schedule', cron: jobCron(item.schedule), timezone }, target: 'task', paused: item.paused, checkedAt: item.checkedAt, ...(item.active ? { active: item.active } : {}) }));
    const runs = list.reduce((sum, item) => sum + perDay(item.schedule), 0);
    bots.push({ id, name, title: 'Scheduled jobs', avatar: { kind: 'initial', color: COLORS[color++ % COLORS.length] }, engine, folder: { kind: 'project', directory: first.directory }, instructions: '', facts: [], skills: [], apps: [],
      permissions: JOB_LEVEL, routineLevel: JOB_LEVEL, budgets: { runsPerDay: Math.min(200, Math.max(24, runs)), minutesPerRun: 30 }, chatSessionId: kept?.chatSessionId ?? randomUUID(), paused: false, routines, createdAt: kept?.createdAt ?? list.map((item) => item.createdAt).sort()[0] ?? now().toISOString() });
  }
  try {
    // The old file first, kept where Trace keeps every file it replaces; nothing else is written without that copy.
    keepBackup(file, text);
    // Run records before the bots: a move cut short leaves records under ids the next try uses again.
    for (const bot of bots) { const records = list(bot, jobs); if (records.length) store.importRuns(bot.id, records); }
    if (bots.length) store.importBots(bots);
    fs.rmSync(file, { force: true });
  } catch (error) { return { error: `The scheduled jobs were not moved to Bots yet (${error instanceof Error ? error.message.replace(/\.$/, '') : 'storage could not be written'}). They are kept and tried again when Trace next starts.` }; }
  return { moved: waiting.length, bots: bots.length };
}
const list = (bot: Bot, jobs: OldJob[]) => bot.routines.flatMap((routine) => { const item = jobs.find((entry) => entry.id === routine.id); const record = item && runOf(bot.id, item); return record ? [record] : []; });
function localZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } }
