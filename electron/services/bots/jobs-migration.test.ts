import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { nextCron, parseCron } from '../../../shared/cron';
import { dueRun } from '../../../shared/routine-clock';
import { backupFolder, setBackupRoot } from '../hub/file-backups';
import { jobCron, JOBS_FILE, migrateScheduledJobs, type OldJob } from './jobs-migration';
import { BotStore } from './store';

// Jobs ran on the computer's local clock: these tests run in a zone with daylight saving (2026: forward on 8 March, back on 1 November).
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/New_York'; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
const roots: string[] = [];
afterEach(() => { setBackupRoot(null); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
/** Writes the jobs file as Trace wrote it, with the two project folders in place of <project> and <other>. */
const writeJobs = (root: string, jobs: unknown[]) => fs.writeFileSync(path.join(root, JOBS_FILE), JSON.stringify({ jobs: jobs.map((job) => ({ ...(job as object), directory: path.join(root, (job as { directory: string }).directory === '<project>' ? 'Coding-Hub' : 'site') })) }, null, 2));
function fixture(jobs: unknown[] | string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-jobs-move-')); roots.push(root); setBackupRoot(root);
  const project = path.join(root, 'Coding-Hub'); const other = path.join(root, 'site'); fs.mkdirSync(project); fs.mkdirSync(other);
  if (typeof jobs === 'string') fs.writeFileSync(path.join(root, JOBS_FILE), jobs); else writeJobs(root, jobs);
  return { root, project, other, store: new BotStore(root, () => new Date('2026-12-07T10:00:00Z')) };
}
// As 1.39.0 to 1.61.0 saved them (scheduled-jobs.ts): one of each schedule, engine and state.
const JOBS = [
  { id: '0b6f8b8e-6a43-4b0e-9a55-2f6d7f6b3a01', name: 'Update dependencies and run the tests', directory: '<project>', engine: 'claude', prompt: 'Update the dependencies, then run the tests.', schedule: { kind: 'daily', time: '08:00' }, paused: false, createdAt: '2026-11-02T09:00:00.000Z', checkedAt: '2026-12-06T13:00:05.000Z',
    lastRun: { at: '2026-12-06T13:00:00.000Z', result: 'started', note: 'Started.', taskId: '5d0c8a4e-1a1b-4c7e-8f0a-0c1d2e3f4a50', sessionId: '6e1d9b5f-2b2c-4d8f-9a1b-1d2e3f4a5b61' }, active: { taskId: '5d0c8a4e-1a1b-4c7e-8f0a-0c1d2e3f4a50', sessionId: '6e1d9b5f-2b2c-4d8f-9a1b-1d2e3f4a5b61' } },
  { id: '1c7a9c9f-7b54-4c1f-8b66-3a7e8a7c4b12', name: 'Review the code for bugs', directory: '<project>', engine: 'claude', prompt: 'Review the code for bugs.', schedule: { kind: 'weekdays', time: '17:30', days: [5, 1, 3] }, paused: true, createdAt: '2026-11-03T09:00:00.000Z', checkedAt: '2026-12-01T10:00:00.000Z',
    lastRun: { at: '2026-11-30T22:30:00.000Z', result: 'skipped', note: 'Skipped: all 8 channels were in use.', taskId: '7f2eac60-3c3d-4e9a-8b2c-2e3f4a5b6c72' } },
  { id: '2d8bad0a-8c65-4d2a-9c77-4b8f9b8d5c23', name: 'Check the build', directory: '<project>', engine: 'codex', prompt: 'Run the build and say what broke.', schedule: { kind: 'hours', every: 6, time: '08:15' }, paused: false, createdAt: '2026-11-04T09:00:00.000Z', checkedAt: '2026-12-07T07:15:03.000Z',
    lastRun: { at: '2026-12-05T13:15:00.000Z', result: 'missed', note: 'Trace was not running then, and it was more than 12 hours ago, so this run was skipped.' } },
  { id: '3e9cbe1b-9d76-4e3b-8d88-5c9a0c9e6d34', name: 'Tidy the docs', directory: '<other>', engine: 'gemini', prompt: 'Tidy the docs folder.', schedule: { kind: 'hours', every: 1, time: '00:30' }, paused: false, createdAt: '2026-11-05T09:00:00.000Z', checkedAt: '2026-12-07T09:30:02.000Z' },
  { id: '4fadcf2c-ae87-4f4c-9e99-6dab1daf7e45', name: 'Hermes summary', directory: '<other>', engine: 'custom', agent: 'hermes', prompt: 'Summarise what changed this week.', schedule: { kind: 'weekdays', time: '02:30', days: [0] }, paused: false, createdAt: '2026-11-06T09:00:00.000Z', checkedAt: '2026-12-06T07:30:00.000Z',
    lastRun: { at: '2026-12-06T07:30:00.000Z', result: 'failed', note: 'Did not start: The agent is turned off.', taskId: '8a3fbd71-4d4e-4fab-9c3d-3f4a5b6c7d83' } },
];

/** The old scheduler's next time (scheduled-jobs.ts nextRun, as it was), in the process's local zone. */
function oldNext(plan: OldJob['schedule'], after: Date): Date {
  const [hour, minute] = plan.time.split(':').map(Number);
  const timesOn = (day: Date) => { const at = (h: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, minute);
    const hours = plan.kind === 'hours' ? Array.from({ length: 24 / plan.every }, (_, index) => (hour % plan.every) + index * plan.every) : plan.kind === 'weekdays' && !plan.days.includes(day.getDay()) ? [] : [hour];
    return [...new Map(hours.map(at).filter((date) => date.getDate() === day.getDate()).map((date) => [date.getTime(), date])).values()].sort((a, b) => a.getTime() - b.getTime()); };
  for (let step = 0; step <= 8; step++) { const found = timesOn(new Date(after.getFullYear(), after.getMonth(), after.getDate() + step)).find((date) => date > after); if (found) return found; }
  throw new Error('none');
}

describe('scheduled jobs become bot routines', () => {
  it('makes one bot per agent and folder, named after the folder, with each job as a task routine that keeps its id, schedule, state and clock', () => {
    const { root, project, other, store } = fixture(JOBS);
    expect(migrateScheduledJobs(root, store, 'America/New_York')).toEqual({ moved: 5, bots: 4 });
    const bots = store.bots(); expect(bots.map((bot) => bot.name).sort()).toEqual(['Coding-Hub (Claude Code)', 'Coding-Hub (Codex)', 'site (Gemini CLI)', 'site (hermes)']);
    const claude = bots.find((bot) => bot.name === 'Coding-Hub (Claude Code)')!;
    expect(claude).toMatchObject({ title: 'Scheduled jobs', engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: project }, permissions: 'edits', routineLevel: 'edits', paused: false, createdAt: '2026-11-02T09:00:00.000Z' });
    expect(claude.routines).toEqual([
      { id: JOBS[0].id, name: 'Update dependencies and run the tests', instruction: 'Update the dependencies, then run the tests.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'America/New_York' }, target: 'task', paused: false, checkedAt: '2026-12-06T13:00:05.000Z', active: JOBS[0].active },
      { id: JOBS[1].id, name: 'Review the code for bugs', instruction: 'Review the code for bugs.', trigger: { kind: 'schedule', cron: '30 17 * * 1,3,5', timezone: 'America/New_York' }, target: 'task', paused: true, checkedAt: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(bots.find((bot) => bot.name === 'Coding-Hub (Codex)')!.routines[0].trigger).toEqual({ kind: 'schedule', cron: '15 2,8,14,20 * * *', timezone: 'America/New_York' });
    // 24 runs a day for the hourly job: its budget covers them.
    const gemini = bots.find((bot) => bot.name === 'site (Gemini CLI)')!; expect(gemini).toMatchObject({ engine: { engine: 'gemini' }, folder: { directory: other }, budgets: { runsPerDay: 24 } }); expect(gemini.routines[0].trigger).toMatchObject({ cron: '30 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23 * * *' });
    expect(bots.find((bot) => bot.name === 'site (hermes)')!.engine).toEqual({ engine: 'custom', agent: 'hermes', model: '' });
    // The old file is gone from its place, and kept where Trace keeps every file it replaces.
    expect(fs.existsSync(path.join(root, JOBS_FILE))).toBe(false);
    const kept = fs.readdirSync(backupFolder(path.join(root, JOBS_FILE))).filter((name) => name.endsWith('.json'));
    expect(kept).toHaveLength(1); expect(JSON.parse(fs.readFileSync(path.join(backupFolder(path.join(root, JOBS_FILE)), kept[0]), 'utf8')).jobs).toHaveLength(5);
  });

  it('keeps each job’s last run as the routine’s first run record', () => {
    const { root, store } = fixture(JOBS); migrateScheduledJobs(root, store, 'America/New_York');
    const claude = store.bots().find((bot) => bot.name === 'Coding-Hub (Claude Code)')!; const runs = store.runs(claude.id);
    expect(runs.map((run) => [run.routineId, run.result, run.where, run.note])).toEqual([
      [JOBS[1].id, 'skipped', 'task', 'Skipped: all 8 channels were in use.'], [JOBS[0].id, 'done', 'task', 'Started.']]);
    expect(runs[1]).toMatchObject({ at: '2026-12-06T13:00:00.000Z', startedAt: '2026-12-06T13:00:00.000Z', taskId: JOBS[0].lastRun!.taskId, sessionId: JOBS[0].lastRun!.sessionId });
    expect(store.runs(store.bots().find((bot) => bot.name === 'Coding-Hub (Codex)')!.id)[0]).toMatchObject({ result: 'missed' });
    expect(store.runs(store.bots().find((bot) => bot.name === 'site (Gemini CLI)')!.id)).toEqual([]);
  });

  it('runs at the same times as the job did, across both daylight-saving nights, and owes nothing it had already dealt with', () => {
    const { root, store } = fixture(JOBS); migrateScheduledJobs(root, store, 'America/New_York');
    const routines = store.bots().flatMap((bot) => bot.routines);
    for (const job of JOBS as OldJob[]) {
      const trigger = routines.find((routine) => routine.id === job.id)!.trigger as { cron: string; timezone: string }; const cron = parseCron(trigger.cron)!;
      for (let at = new Date(2026, 2, 6), count = 0; count < 60; count++) { const before = oldNext(job.schedule, at); expect(nextCron(cron, trigger.timezone, at), `${job.name} after ${at.toISOString()}`).toEqual(before); at = before; }
      for (let at = new Date(2026, 9, 30), count = 0; count < 60; count++) { const before = oldNext(job.schedule, at); expect(nextCron(cron, trigger.timezone, at), `${job.name} after ${at.toISOString()}`).toEqual(before); at = before; }
    }
    // Checked at 08:00 New York on 6 December: nothing is owed again for that time.
    const daily = routines.find((routine) => routine.id === JOBS[0].id)!;
    expect(dueRun({ ...(daily.trigger as { cron: string; timezone: string }), checkedAt: daily.checkedAt }, new Date('2026-12-06T20:00:00Z'))).toBeNull();
  });

  it('moves each job once: a second start, or one after an older Trace saved a new job, adds only what is new', () => {
    const { root, store } = fixture(JOBS); migrateScheduledJobs(root, store, 'America/New_York');
    const before = JSON.stringify(store.data());
    expect(migrateScheduledJobs(root, store, 'America/New_York')).toBeNull(); expect(JSON.stringify(store.data())).toBe(before);
    // The file back with the old jobs and one more (a move cut short before the file went, or an older Trace in between).
    const { lastRun: _run, active: _active, ...first } = JOBS[0]; const added = { ...first, id: '5abede3d-bf98-4a5d-8faa-7ebc2ebf8f56', name: 'Another' };
    writeJobs(root, [...JOBS, added]);
    expect(migrateScheduledJobs(root, store, 'America/New_York')).toEqual({ moved: 1, bots: 1 });
    const claude = store.bots().find((bot) => bot.name === 'Coding-Hub (Claude Code)')!;
    expect(store.bots()).toHaveLength(4); expect(claude.routines.map((routine) => routine.name)).toEqual(['Update dependencies and run the tests', 'Review the code for bugs', 'Another']);
    expect(store.runs(claude.id)).toHaveLength(2);
  });

  it('leaves an unreadable jobs file as it is and says so, and does nothing without one', () => {
    const { root, store } = fixture('{"jobs": [ {"id": "not a job"} ]}');
    expect(migrateScheduledJobs(root, store)).toEqual({ error: expect.stringContaining('could not be read') });
    expect(fs.readFileSync(path.join(root, JOBS_FILE), 'utf8')).toBe('{"jobs": [ {"id": "not a job"} ]}'); expect(store.bots()).toEqual([]);
    fs.rmSync(path.join(root, JOBS_FILE)); expect(migrateScheduledJobs(root, store)).toBeNull();
  });

  it('writes each schedule kind as a cron', () => {
    expect(jobCron({ kind: 'daily', time: '00:05' })).toBe('5 0 * * *');
    expect(jobCron({ kind: 'weekdays', time: '09:00', days: [6, 0] })).toBe('0 9 * * 0,6');
    expect(jobCron({ kind: 'hours', every: 12, time: '13:45' })).toBe('45 1,13 * * *');
  });
});
