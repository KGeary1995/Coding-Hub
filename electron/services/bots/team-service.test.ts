import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveTitles } from '../../../shared/bot-learning';
import { MAX_BOTS, REMOVE_UNDO_MS, type BotData, type BotInput, type BotSaved, type RoutineInput } from '../../../shared/bots';
import { botTeams } from '../../../shared/bot-teams';
import type { EngineInfo } from '../../../shared/ipc';
import { HubError } from '../cli/engine-adapter';
import type { RunnerRoutine } from '../runner/routines';
import { remoteBots } from '../remote/phone-data';
import { BotService, HELD_PURGE_MS, type BotChatRequest, type BotHost } from './service';

/** Bot teams, stage 2 (docs/bots.md, section 21): teams' records, roles and the lead, copies, the new pause, and removal with Undo. */
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const botInput = (change: Partial<BotInput> = {}): BotInput => ({ name: 'Ops', title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: 'Keep releases moving.', facts: [], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, ...change });
const routineInput = (change: Partial<RoutineInput> = {}): RoutineInput => ({ name: 'Morning check', instruction: 'Check the board.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'chat', paused: false, ...change });
const info = { engine: 'claude', available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true } as EngineInfo;
interface Note { id: string; key: string; title: string; content: string; createdAt: string; supersedes?: string }
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const refused = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error instanceof HubError ? error : null; } return null; };

function setup(start = '2026-12-15T12:00:00Z') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-team-service-'))); roots.push(root);
  // Project folders that are really there (the host takes a bot's folder as its real path), and the host's own list of the projects it knows.
  const folder = (name: string) => { const made = path.join(root, 'projects', name); fs.mkdirSync(made, { recursive: true }); return made; };
  const app = folder('App'); const academy = folder('Academy'); const unknown = folder('Elsewhere'); const projects = new Set([app, academy]);
  const clock = { now: new Date(start) }; const storage = path.join(root, 'storage');
  const delivered: BotChatRequest[] = []; const notices: { sessionId: string; text: string }[] = []; const notes: Note[] = []; const interrupted: string[] = []; const stoppedBy: string[] = []; const stopped: string[] = []; const alerts: string[] = [];
  // A fresh run that goes on until it is stopped or the test ends it.
  const fresh = { stops: 0, end: (_output: string) => {} };
  const runner = { table: null as RunnerRoutine[] | null }; let useRunner = false;
  const host: BotHost = {
    ready: () => true, held: () => null,
    deliver: async (request) => { delivered.push(request); return 'sent'; },
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args(info), cwd: '/bots/home', env: {}, stdin }),
    run: () => { let finish!: (value: { exitCode: number; output: string; stderr: string; timedOut: boolean }) => void; const done = new Promise<{ exitCode: number; output: string; stderr: string; timedOut: boolean }>((resolve) => { finish = resolve; });
      fresh.end = (output) => finish({ exitCode: 0, output, stderr: '', timedOut: false });
      return { done, stop: () => { fresh.stops += 1; finish({ exitCode: 143, output: '{"type":"result","result":"Half an answer.\\nLesson: learned from a stopped run","is_error":false}', stderr: '', timedOut: false }); } }; },
    runner: () => useRunner ? { setRoutines: async (table: RunnerRoutine[]) => { runner.table = table; return true; }, firedRoutines: async () => ({ runs: [], forget: () => {} }) } : null,
    memoryTitles: (key) => liveTitles(notes.filter((note) => note.key === key)),
    writeMemory: (key, title, content, supersedes) => { const id = randomUUID(); notes.push({ id, key, title, content, createdAt: clock.now.toISOString(), ...(supersedes ? { supersedes } : {}) }); return id; },
    notify: (title, body) => { alerts.push(`${title}: ${body}`); }, notice: (sessionId, text) => { notices.push({ sessionId, text }); }, changed: () => {},
    interruptChat: (sessionId, by) => { interrupted.push(sessionId); stoppedBy.push(by ?? 'discord'); }, stopChat: (sessionId) => { stopped.push(sessionId); },
    knownProject: (directory) => projects.has(directory),
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, add: async () => { throw new HubError('TASKS', 'No board in this test.'); }, note: () => {}, open: async () => {}, changed: () => {} },
  };
  const service = new BotService(storage, host, () => clock.now);
  const ask = async (request: Record<string, unknown>) => await service.execute(request) as BotData & Partial<BotSaved>;
  /** A bot in a project folder (as the wizard and All settings make one), with a routine when asked. */
  const bot = async (directory: string | null, change: Partial<BotInput> = {}, routine?: Partial<RoutineInput>) => {
    const before = new Set(service.data().bots.map((item) => item.id));
    const saved = (await ask({ action: 'bot-save', bot: botInput({ ...(directory ? { folder: { kind: 'project', directory } } : {}), ...change }) })).bots.find((item) => !before.has(item.id))!;
    if (routine) await ask({ action: 'bot-routine-save', botId: saved.id, routine: routineInput(routine) });
    return service.data().bots.find((item) => item.id === saved.id)!;
  };
  const view = (id: string) => service.data().bots.find((item) => item.id === id);
  const runs = (id: string) => service.store.runs(id);
  return { service, host, clock, storage, app, academy, unknown, delivered, notices, notes, interrupted, stoppedBy, stopped, alerts, fresh, runner, runnerOn: () => { useRunner = true; }, ask, bot, view, runs };
}

describe('adding a team', () => {
  it('takes only a folder the host knows as a project, that is there, and that has no team yet', async () => {
    const { service, ask, app, academy, unknown, bot } = setup();
    expect(await refused(ask({ action: 'bot-team-add', directory: unknown, start: 'empty' }))).toMatchObject({ code: 'PROJECT_UNKNOWN', message: expect.stringContaining('Open it as a project in Trace first') });
    expect(await refused(ask({ action: 'bot-team-add', directory: path.join(app, 'gone'), start: 'empty' }))).toMatchObject({ code: 'PROJECT_PATH' });
    expect(await refused(ask({ action: 'bot-team-add', directory: 'relative/app', start: 'empty' }))).toMatchObject({ code: 'PROJECT_PATH' });
    expect(service.data().teams).toEqual([]);
    // A team worked out from a bot already there is a team: not added twice.
    await bot(app); expect(await refused(ask({ action: 'bot-team-add', directory: app, start: 'lead' }))).toMatchObject({ code: 'TEAM_EXISTS' });
    const made = await ask({ action: 'bot-team-add', directory: academy, start: 'empty' });
    expect(made.teams).toEqual([expect.objectContaining({ directory: academy, paused: false, lead: null })]); expect(made.bots).toHaveLength(1);
    expect(botTeams(made.bots, made.teams).map((team) => [team.name, team.bots.length])).toEqual([['Academy', 0], ['App', 1]]);
    expect(await refused(ask({ action: 'bot-team-add', directory: academy, start: 'empty' }))).toMatchObject({ code: 'TEAM_EXISTS' });
    // A host that knows no projects (none is given) adds no team at all.
    const bare = setup(); (bare.host as { knownProject?: unknown }).knownProject = undefined; expect(await refused(bare.ask({ action: 'bot-team-add', directory: bare.app, start: 'empty' }))).toMatchObject({ code: 'PROJECT_UNKNOWN' });
  });
  it('begins with a team lead, with nobody, or with the same roles as another team (their jobs and skills, none of their lessons, routines or chats)', async () => {
    const { ask, app, academy, bot, service, notes } = setup();
    const led = await ask({ action: 'bot-team-add', directory: app, start: 'lead', engine: 'codex' });
    expect(led.bots).toEqual([expect.objectContaining({ name: 'Scout', title: 'Team lead', role: 'lead', lead: true, engine: { engine: 'codex', model: '' }, folder: { kind: 'project', directory: app }, permissions: 'ask', routineLevel: 'ask', instructions: expect.stringContaining('You lead this team.') })]);
    expect(led.teams).toEqual([expect.objectContaining({ directory: app, lead: led.bots[0].id })]);
    const vera = (await ask({ action: 'bot-add', directory: app, name: 'Vera', role: 'reviewer', engine: 'codex' })).bots[1];
    await ask({ action: 'bot-save', bot: { ...botInput({ name: 'Vera', title: 'Reviewer', engine: { engine: 'codex', model: 'gpt-x' }, folder: { kind: 'project', directory: app }, permissions: 'full', routineLevel: 'edits', skills: [{ name: 'Review a change', description: '', instructions: 'Read each part whole.' }], facts: ['Works on Windows.'] }), id: vera.id } });
    await ask({ action: 'bot-routine-save', botId: vera.id, routine: routineInput() });
    // A lesson in effect on the source: not brought by "the same roles".
    await ask({ action: 'bot-run-now', botId: vera.id, routineId: service.store.bot(vera.id).routines[0].id }); service.chatEvent(service.store.bot(vera.id).chatSessionId, 'assistant', false, 'Done.\nLesson: check the release note'); service.chatEvent(service.store.bot(vera.id).chatSessionId, 'done', false); await flush();
    expect(notes).toHaveLength(1);
    const copy = await ask({ action: 'bot-team-add', directory: academy, start: { like: app } });
    const there = copy.bots.filter((item) => item.folder.kind === 'project' && item.folder.directory === academy);
    expect(there.map((item) => [item.name, item.title, item.role, Boolean(item.lead)])).toEqual([['Scout', 'Team lead', 'lead', true], ['Vera', 'Reviewer', 'reviewer', false]]);
    expect(there[1]).toMatchObject({ engine: { engine: 'codex', model: 'gpt-x' }, permissions: 'full', routineLevel: 'edits', skills: [{ name: 'Review a change', description: '', instructions: 'Read each part whole.' }], routines: [], facts: [], lastRun: null });
    expect(there[1].id).not.toBe(vera.id); expect(there[1].chatSessionId).not.toBe(service.store.bot(vera.id).chatSessionId); expect(notes).toHaveLength(1);
    expect((await ask({ action: 'bot-learning', botId: there[1].id }) as unknown as { items: unknown[] }).items).toEqual([]);
    void bot;
  });
});

describe('adding a bot by role', () => {
  it('makes a bot of the role in the team’s folder, its title the role’s name, and keeps its role', async () => {
    const { ask, app, service } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'empty' });
    const made = (await ask({ action: 'bot-add', directory: app, name: ' Tess ', role: 'tester', engine: 'claude' })).bots[0];
    expect(made).toMatchObject({ name: 'Tess', title: 'Tester', role: 'tester', folder: { kind: 'project', directory: app }, engine: { engine: 'claude', model: '' }, instructions: expect.stringContaining('Run the build'), state: 'idle', paused: false });
    expect(made.lead).toBeUndefined(); expect(service.teams.member(made.id)).toEqual({ role: 'tester' });
    // No role given: a Teammate, on the role's own agent.
    expect((await ask({ action: 'bot-add', directory: app, name: 'Nova' })).bots[1]).toMatchObject({ title: 'Teammate', role: 'teammate', engine: { engine: 'claude', model: '' } });
    // A folder that is no team's is never taken on the window's word.
    expect(await refused(ask({ action: 'bot-add', directory: path.join(app, '..', 'Elsewhere'), name: 'X', role: 'tester' }))).toMatchObject({ code: 'TEAM_MISSING' });
  });
  it('keeps a name the bot’s own within its team, case and spaces aside, and free for another team', async () => {
    const { ask, app, academy } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'empty' }); await ask({ action: 'bot-team-add', directory: academy, start: 'empty' });
    await ask({ action: 'bot-add', directory: app, name: 'Quill', role: 'writer' });
    for (const name of ['Quill', ' quill ', 'QUILL']) expect(await refused(ask({ action: 'bot-add', directory: app, name, role: 'tester' }))).toMatchObject({ code: 'BOT_NAME_TAKEN', message: `There is already a ${name.trim()} in this team. Pick another name.` });
    expect((await ask({ action: 'bot-add', directory: academy, name: 'Quill', role: 'writer' })).bots.map((item) => item.name)).toEqual(['Quill', 'Quill']);
    expect(await refused(ask({ action: 'bot-add', directory: app, name: '   ', role: 'tester' }))).toBeNull(); await expect(ask({ action: 'bot-add', directory: app, name: '   ', role: 'tester' })).rejects.toThrow();
  });
  it('has one lead to a team: a second Team lead is refused, and the lead is set, changed and taken off from a bot', async () => {
    const { ask, app, academy, service } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'lead' }); const scout = service.data().bots[0];
    expect(await refused(ask({ action: 'bot-add', directory: app, name: 'Second', role: 'lead' }))).toMatchObject({ code: 'TEAM_LEAD', message: expect.stringContaining('already has a lead, Scout') });
    const vera = (await ask({ action: 'bot-add', directory: app, name: 'Vera', role: 'reviewer' })).bots[1];
    // Vera leads: Scout has its role's name back (it was made as the lead, so it is a Teammate), and Vera's own title is kept for later.
    const led = await ask({ action: 'bot-team-lead', directory: app, botId: vera.id });
    expect(led.bots.map((item) => [item.name, item.title, item.role, Boolean(item.lead)])).toEqual([['Scout', 'Teammate', 'teammate', false], ['Vera', 'Team lead', 'lead', true]]); expect(led.teams![0].lead).toBe(vera.id);
    expect(service.teams.member(vera.id)).toEqual({ role: 'reviewer', was: 'Reviewer' });
    // Nobody leads: Vera is the reviewer again, by its title too.
    const none = await ask({ action: 'bot-team-lead', directory: app, botId: null });
    expect(none.bots.map((item) => [item.title, item.role, Boolean(item.lead)])).toEqual([['Teammate', 'teammate', false], ['Reviewer', 'reviewer', false]]); expect(none.teams![0].lead).toBeNull(); expect(service.teams.member(vera.id)).toEqual({ role: 'reviewer' });
    // A bot of another team cannot lead this one; a bot with its own title gets it back.
    await ask({ action: 'bot-team-add', directory: academy, start: 'empty' }); const other = (await ask({ action: 'bot-add', directory: academy, name: 'Rhea', role: 'researcher' })).bots[2];
    expect(await refused(ask({ action: 'bot-team-lead', directory: app, botId: other.id }))).toMatchObject({ code: 'TEAM_LEAD', message: expect.stringContaining('not in this team') });
    await ask({ action: 'bot-save', bot: { ...botInput({ name: 'Scout', title: 'Release manager', folder: { kind: 'project', directory: app } }), id: scout.id } });
    expect((await ask({ action: 'bot-team-lead', directory: app, botId: scout.id })).bots[0]).toMatchObject({ title: 'Team lead', lead: true });
    expect((await ask({ action: 'bot-team-lead', directory: app, botId: vera.id })).bots[0]).toMatchObject({ title: 'Release manager', role: 'teammate' });
    // A lead whose folder is changed in All settings leads nothing: its old team has no lead, and it has its title back.
    const moved = await ask({ action: 'bot-save', bot: { ...botInput({ name: 'Vera', title: 'Team lead', folder: { kind: 'project', directory: academy } }), id: vera.id } });
    expect(moved.teams!.find((team) => team.directory === app)!.lead).toBeNull(); expect(moved.bots.find((item) => item.id === vera.id)).toMatchObject({ title: 'Reviewer', role: 'reviewer' }); expect(moved.bots.find((item) => item.id === vera.id)!.lead).toBeUndefined();
  });
  it('keeps up to 50 bots, and says so when one more is asked for', async () => {
    const { ask, app, academy, service, storage } = setup(); expect(MAX_BOTS).toBe(50);
    await ask({ action: 'bot-team-add', directory: app, start: 'empty' });
    for (let index = 0; index < MAX_BOTS; index++) await ask({ action: 'bot-add', directory: app, name: `Bot ${index}`, role: 'teammate' });
    expect(service.data().bots).toHaveLength(50); expect(JSON.parse(fs.readFileSync(path.join(storage, 'bots.json'), 'utf8')).bots).toHaveLength(50);
    expect(await refused(ask({ action: 'bot-add', directory: app, name: 'One more', role: 'teammate' }))).toMatchObject({ code: 'BOT_LIMIT', message: expect.stringContaining('Up to 50 bots') });
    expect(await refused(ask({ action: 'bot-save', bot: botInput({ name: 'One more' }) }))).toMatchObject({ code: 'BOT_LIMIT' });
    // A team that would begin with a bot is refused before anything is made; one with nobody is fine.
    expect(await refused(ask({ action: 'bot-team-add', directory: academy, start: 'lead' }))).toMatchObject({ code: 'BOT_LIMIT', message: expect.stringContaining('There is room for 0') }); expect(service.data().teams).toHaveLength(1);
    expect((await ask({ action: 'bot-team-add', directory: academy, start: 'empty' })).teams).toHaveLength(2);
  });
});

describe('a copy of a bot', () => {
  it('is a new bot in this team’s folder that brings its job, skills, levels, agent, model and approved lessons, and leaves the rest', async () => {
    const { ask, app, academy, bot, service, notes, runs } = setup(); await ask({ action: 'bot-team-add', directory: academy, start: 'empty' });
    const source = await bot(app, { name: 'Vera', title: 'Reviewer', engine: { engine: 'codex', model: 'gpt-x' }, instructions: 'Review every pull request.', permissions: 'full', routineLevel: 'edits', facts: ['Prefers short notes.'], apps: [{ name: 'Linear', url: 'https://mcp.linear.app/mcp' }], budgets: { runsPerDay: 5, minutesPerRun: 9 },
      skills: [{ name: 'Review a change', description: 'How', instructions: 'Read each part whole.' }] }, { trigger: { kind: 'webhook' } });
    const routine = source.routines[0]; const chat = source.chatSessionId; const reply = (text: string) => { service.chatEvent(chat, 'assistant', false, text); service.chatEvent(chat, 'done', false); };
    // Three lessons on the source: one it keeps, one undone (retired), and one that waits for approval (its routine reads outside text).
    await ask({ action: 'bot-routine-save', botId: source.id, routine: routineInput({ name: 'Weekly' }) }); const weekly = service.store.bot(source.id).routines[1];
    await ask({ action: 'bot-run-now', botId: source.id, routineId: weekly.id }); reply('Done.\nLesson: name the pull request'); await flush();
    await ask({ action: 'bot-run-now', botId: source.id, routineId: weekly.id }); reply('Done.\nLesson: a lesson taken back'); await flush();
    const learned = await ask({ action: 'bot-learning', botId: source.id }) as unknown as { items: { id: string; text: string; status: string }[] };
    await ask({ action: 'bot-learning-undo', botId: source.id, id: learned.items.find((item) => item.text === 'a lesson taken back')!.id });
    await ask({ action: 'bot-run-now', botId: source.id, routineId: routine.id }); reply('Done.\nLesson: from outside text'); await flush();
    const before = notes.length; expect(notes.map((note) => note.key)).toEqual(Array(before).fill(source.memoryKey));
    const made = (await ask({ action: 'bot-add', directory: academy, name: 'Vera', copyOf: source.id })).bots.find((item) => item.id !== source.id)!;
    // A new bot: its own id, chat and memory key, in the other team's folder.
    expect(made.id).not.toBe(source.id); expect(made.chatSessionId).not.toBe(chat); expect(made.memoryKey).not.toBe(source.memoryKey); expect(made.folder).toEqual({ kind: 'project', directory: academy });
    expect(made).toMatchObject({ name: 'Vera', title: 'Reviewer', instructions: 'Review every pull request.', permissions: 'full', routineLevel: 'edits', engine: { engine: 'codex', model: 'gpt-x' }, skills: [{ name: 'Review a change', description: 'How', instructions: 'Read each part whole.' }] });
    // Left behind: its routines, its runs, its facts, apps and limits.
    expect(made).toMatchObject({ routines: [], lastRun: null, facts: [], apps: [], budgets: { runsPerDay: 24, minutesPerRun: 30 }, paused: false }); expect(runs(made.id)).toEqual([]);
    // Its lessons in effect, as new notes under the copy's own key; the retired one and the waiting one stay behind.
    const brought = notes.slice(before); expect(brought).toEqual([expect.objectContaining({ key: made.memoryKey, title: expect.stringMatching(/^Lesson: Weekly /), content: expect.stringContaining('- name the pull request') })]);
    expect(notes.slice(0, before).some((note) => note.id === brought[0].id)).toBe(false); expect(brought[0].supersedes).toBeUndefined();
    const copied = await ask({ action: 'bot-learning', botId: made.id }) as unknown as { on: boolean; items: { text: string; status: string; kind: string }[] };
    expect(copied.items).toEqual([expect.objectContaining({ kind: 'lesson', status: 'saved', text: 'name the pull request', routine: 'Weekly' })]); expect(made.learning).toMatchObject({ on: true, pending: 0 });
    // The source is as it was: its lessons, its waiting one, its routines.
    const still = await ask({ action: 'bot-learning', botId: source.id }) as unknown as { items: { status: string }[] };
    expect(still.items.map((item) => item.status).sort()).toEqual(['pending', 'saved', 'undone']); expect(service.store.bot(source.id).routines).toHaveLength(2);
    // The copy's lesson can be undone by itself, with a note that retires the copy's own note.
    const mine = (await ask({ action: 'bot-learning', botId: made.id }) as unknown as { items: { id: string }[] }).items[0];
    await ask({ action: 'bot-learning-undo', botId: made.id, id: mine.id }); expect(notes.at(-1)).toMatchObject({ key: made.memoryKey, supersedes: brought[0].id });
  });
  it('takes another agent when asked (with that agent’s default model), and a lead joins a team that has one as a teammate', async () => {
    const { ask, app, academy, service } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'lead' }); await ask({ action: 'bot-team-add', directory: academy, start: 'lead' });
    const scout = service.data().bots[0];
    const copy = (await ask({ action: 'bot-add', directory: academy, name: 'Scout Two', copyOf: scout.id, engine: 'codex' })).bots.at(-1)!;
    expect(copy).toMatchObject({ title: 'Teammate', role: 'teammate', engine: { engine: 'codex', model: '' } }); expect(copy.lead).toBeUndefined();
    // Into a team with no lead, a lead's copy leads.
    await ask({ action: 'bot-team-lead', directory: academy, botId: null });
    expect((await ask({ action: 'bot-add', directory: academy, name: 'Scout Three', copyOf: scout.id })).bots.at(-1)).toMatchObject({ title: 'Team lead', role: 'lead', lead: true, engine: { engine: 'claude', model: '' } });
    // A bot not in a project is copied to a team the same way, and stays where it is.
    const own = (await ask({ action: 'bot-save', bot: botInput({ name: 'Solo' }) })).bots.at(-1)!;
    const joined = await ask({ action: 'bot-add', directory: app, name: 'Solo', copyOf: own.id });
    expect(joined.bots.find((item) => item.id === own.id)!.folder).toEqual({ kind: 'own' }); expect(joined.bots.at(-1)).toMatchObject({ name: 'Solo', folder: { kind: 'project', directory: app }, instructions: 'Keep releases moving.', permissions: 'edits' });
    expect(await refused(ask({ action: 'bot-add', directory: app, name: 'Solo', copyOf: own.id }))).toMatchObject({ code: 'BOT_NAME_TAKEN' });
    expect(await refused(ask({ action: 'bot-add', directory: app, name: 'Ghost', copyOf: randomUUID() }))).toMatchObject({ code: 'BOT_MISSING' });
  });
});

describe('pausing a bot', () => {
  it('stops a fresh run under way, drops what waits (a Run now too), and reads nothing from the stopped run', async () => {
    const { ask, bot, service, fresh, notes, runs, alerts, clock } = setup();
    const ops = await bot(null, {}, { target: 'fresh' }); const second = (await ask({ action: 'bot-routine-save', botId: ops.id, routine: routineInput({ name: 'Second', target: 'fresh' }) })).bots[0].routines[1];
    await ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id }); await flush(); await ask({ action: 'bot-run-now', botId: ops.id, routineId: second.id });
    expect(service.data().bots[0]).toMatchObject({ state: 'running', doing: { routine: 'Morning check' } }); expect(runs(ops.id).map((run) => run.result)).toEqual(['running', 'queued']); expect(service.running).toBe(true);
    clock.now = new Date('2026-12-15T12:01:00Z'); const paused = await ask({ action: 'bot-pause', id: ops.id, paused: true });
    expect(fresh.stops).toBe(1); expect(paused.bots[0]).toMatchObject({ state: 'paused', paused: true }); expect(paused.bots[0].doing).toBeUndefined(); expect(service.running).toBe(false);
    expect(runs(ops.id).map((run) => [run.result, run.note])).toEqual([['failed', 'Stopped: the bot was paused.'], ['skipped', 'Skipped: the bot was paused.']]); expect(runs(ops.id)[0].endedAt).toBe('2026-12-15T12:01:00.000Z');
    // The stopped process ends with half an answer and a Lesson line: neither is read, and nothing is told.
    await flush(); await flush(); expect(runs(ops.id)[0]).toMatchObject({ result: 'failed', note: 'Stopped: the bot was paused.' }); expect(runs(ops.id)[0].summary).toBeUndefined(); expect(notes).toEqual([]); expect(alerts).toEqual([]);
  });
  it('stops the reply in its chat, a routine’s or the person’s own, and no lesson or hand-off is read from it', async () => {
    const { ask, bot, service, interrupted, notes, notices, runs } = setup();
    const ops = await bot(null, {}, {}); await ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id });
    expect(service.routineIn(ops.chatSessionId)).toBe(true); service.chatEvent(ops.chatSessionId, 'assistant', false, 'Half.\nLesson: from half an answer');
    await ask({ action: 'bot-pause', id: ops.id, paused: true });
    expect(interrupted).toEqual([ops.chatSessionId]); expect(service.routineIn(ops.chatSessionId)).toBe(false); expect(runs(ops.id).at(-1)).toMatchObject({ result: 'failed', note: 'Stopped: the bot was paused.' });
    expect(notices.at(-1)).toEqual({ sessionId: ops.chatSessionId, text: expect.stringContaining('Ops is paused. It does nothing, and messages here are not sent to it') });
    // The chat's turn ends as stopped a moment later: it closes no run and teaches nothing.
    service.chatEvent(ops.chatSessionId, 'done', true); await flush(); expect(runs(ops.id).at(-1)).toMatchObject({ note: 'Stopped: the bot was paused.' }); expect(notes).toEqual([]);
    // With no routine in it, the person's own turn is stopped all the same (the chat is interrupted whenever it is paused).
    await ask({ action: 'bot-pause', id: ops.id, paused: false }); await ask({ action: 'bot-pause', id: ops.id, paused: true }); expect(interrupted).toEqual([ops.chatSessionId, ops.chatSessionId]);
  });
  it('makes no run of a message that was on its way to the chat as the bot was paused, and leaves the rest of the queue alone', async () => {
    const { ask, bot, service, host, runs, stoppedBy } = setup(); const ops = await bot(null, { name: 'Ops' }, {}); const other = await bot(null, { name: 'Other' }, {});
    // Other's run waits (its chat is busy); then Ops is paused while the window is still taking its message.
    host.deliver = async (request) => { if (request.botId === other.id) return 'held'; await ask({ action: 'bot-pause', id: ops.id, paused: true }); return 'sent'; };
    await ask({ action: 'bot-run-now', botId: other.id, routineId: other.routines[0].id }); await ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id });
    expect(service.routineIn(ops.chatSessionId)).toBe(false); expect(service.view(service.store.bot(ops.id))).toMatchObject({ state: 'paused' }); expect(runs(ops.id).map((run) => [run.result, run.note])).toEqual([['skipped', 'Skipped: the bot was paused.']]);
    expect(runs(other.id).map((run) => run.result)).toEqual(['queued']); expect(service.view(service.store.bot(other.id)).state).toBe('held');
    // A pause stops the chat as Trace, not as Discord's stop does (the thread says who).
    expect(stoppedBy).toEqual(['trace']); service.stopAll('Kim'); expect(stoppedBy.slice(1).every((by) => by === 'discord')).toBe(true); expect(stoppedBy.length).toBeGreaterThan(1);
  });
  it('refuses Run now, a routine’s time, an event, a hand-off, a Discord turn and a chat message, each with what to do', async () => {
    const { ask, bot, service, clock, delivered } = setup('2026-12-15T07:00:00Z');
    const ops = await bot(null, {}, {}); const hook = (await ask({ action: 'bot-routine-save', botId: ops.id, routine: routineInput({ name: 'Hook', trigger: { kind: 'webhook' } }) })).bots[0].routines[1];
    expect(service.chatRefusal(ops.chatSessionId)).toBeNull(); expect(service.chatRefusal(randomUUID())).toBeNull();
    await ask({ action: 'bot-pause', id: ops.id, paused: true });
    expect(await refused(ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id }))).toMatchObject({ code: 'BOT_PAUSED', message: 'Ops is paused, so nothing runs. Resume it, then run this.' });
    clock.now = new Date('2026-12-15T08:00:20Z'); await service.tick(); expect(delivered).toEqual([]); expect(service.fire(ops.id, hook.id, 'webhook', '{}')).toBe(false);
    expect(service.chatRefusal(ops.chatSessionId)).toBe('Ops is paused, so this was not sent. Resume it on the Bots page, then send it again.');
    expect(service.discordPaused(ops.id)).toBe('bot'); expect(await refused(service.discordRun(ops.id, 'Morning check'))).toMatchObject({ code: 'BOT_PAUSED' });
    expect(await refused(service.discordTurn(ops.id, 'hello', [], 'ask', '[Discord]'))).toMatchObject({ code: 'BOT_PAUSED', message: 'Ops is paused; send resume.' });
    expect(service.discordStatus(ops.id)).toContain('**Ops** is paused.'); expect(service.receiversOf(service.store.bot(ops.id))).toEqual([]);
    // Resumed: the time that passed while it was paused is not owed (checkedAt is now), and it takes messages again.
    clock.now = new Date('2026-12-15T09:00:00Z'); const resumed = await ask({ action: 'bot-pause', id: ops.id, paused: false });
    expect(resumed.bots[0]).toMatchObject({ state: 'idle', paused: false }); expect(service.store.bot(ops.id).routines[0].checkedAt).toBe('2026-12-15T09:00:00.000Z'); await service.tick(); expect(delivered).toEqual([]);
    expect(service.chatRefusal(ops.chatSessionId)).toBeNull(); await ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id }); expect(delivered).toHaveLength(1);
  });
  it('refuses a hand-off to a paused bot, and to a bot of a paused team', async () => {
    const { ask, bot, service, app, runs } = setup();
    const giver = await bot(null, { name: 'Giver' }, {}); const taker = await bot(app, { name: 'Taker' });
    await ask({ action: 'bot-save', bot: { ...botInput({ name: 'Taker', folder: { kind: 'project', directory: app } }), id: taker.id }, handoff: { acceptsFrom: [giver.id], instruction: 'Do the job.', target: 'chat', paused: false } });
    expect(service.receiversOf(service.store.bot(giver.id)).map((item) => item.name)).toEqual(['Taker']);
    await ask({ action: 'bot-team-pause', directory: app, paused: true }); expect(service.receiversOf(service.store.bot(giver.id))).toEqual([]);
    await ask({ action: 'bot-run-now', botId: giver.id, routineId: giver.routines[0].id }); service.chatEvent(giver.chatSessionId, 'assistant', false, 'Done.\nHandoff: Taker: check the build'); service.chatEvent(giver.chatSessionId, 'done', false); await flush();
    expect(runs(giver.id).at(-1)!.note).toContain('Hand-off to Taker refused: Taker is paused, or its jobs from other bots are.'); expect(runs(taker.id)).toEqual([]);
  });
});

describe('pausing a team', () => {
  it('stops its bots’ work, a fresh run and a chat turn, drops what waits, and leaves other teams alone', async () => {
    const { ask, bot, service, app, academy, fresh, interrupted, runs, notices } = setup();
    const tess = await bot(app, { name: 'Tess' }, { target: 'fresh' }); const vera = await bot(app, { name: 'Vera' }, {}); const rhea = await bot(academy, { name: 'Rhea' }, {});
    await ask({ action: 'bot-run-now', botId: tess.id, routineId: tess.routines[0].id }); await flush(); await ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id }); await ask({ action: 'bot-run-now', botId: rhea.id, routineId: rhea.routines[0].id });
    await ask({ action: 'bot-routine-save', botId: vera.id, routine: routineInput({ name: 'Queued' }) }); await ask({ action: 'bot-run-now', botId: vera.id, routineId: service.store.bot(vera.id).routines[1].id });
    expect(service.data().bots.map((item) => item.state)).toEqual(['running', 'running', 'running']);
    const paused = await ask({ action: 'bot-team-pause', directory: app, paused: true });
    expect(paused.teams).toEqual([expect.objectContaining({ directory: app, paused: true })]);
    expect(paused.bots.map((item) => [item.name, item.state, item.paused, Boolean(item.teamPaused)])).toEqual([['Tess', 'paused', false, true], ['Vera', 'paused', false, true], ['Rhea', 'running', false, false]]);
    expect(fresh.stops).toBe(1); expect(interrupted.sort()).toEqual([tess.chatSessionId, vera.chatSessionId].sort());
    expect(runs(tess.id).map((run) => [run.result, run.note])).toEqual([['failed', 'Stopped: its team was paused.']]); expect(runs(vera.id).map((run) => [run.result, run.note])).toEqual([['failed', 'Stopped: its team was paused.'], ['skipped', 'Skipped: its team was paused.']]);
    expect(runs(rhea.id).map((run) => run.result)).toEqual(['running']); expect(notices.filter((notice) => notice.text.startsWith('The App team is paused.')).map((notice) => notice.sessionId).sort()).toEqual([tess.chatSessionId, vera.chatSessionId].sort());
    // The roster says it in words, on the computer and on the phone.
    expect(botTeams(paused.bots, paused.teams).map((team) => [team.name, team.paused])).toEqual([['Academy', false], ['App', true]]);
    expect(remoteBots(paused, (id) => id).bots.map((item) => [item.state, Boolean(item.teamPaused)])).toEqual([['paused', true], ['paused', true], ['running', false]]);
  });
  it('refuses Run now and chat for each of its bots, and reaches the runner’s table, the GitHub watch, webhooks and Discord', async () => {
    const { ask, bot, service, app, clock, delivered, runner, runnerOn } = setup('2026-12-15T07:00:00Z'); runnerOn();
    const tess = await bot(app, { name: 'Tess' }, { target: 'fresh' }); const solo = await bot(null, { name: 'Solo' }, { target: 'fresh' });
    const watch = (await ask({ action: 'bot-routine-save', botId: tess.id, routine: routineInput({ name: 'Watch', trigger: { kind: 'github', repos: ['octo/app'], events: ['pr-opened'] } }) })).bots[0].routines[1];
    await service.tick(); expect(runner.table!.map((row) => [row.botId, row.paused])).toEqual([[tess.id, false], [solo.id, false]]); expect(service.githubRoutines().map((item) => item.routineId)).toEqual([watch.id]); expect(service.runnerArmed()).toBe(true);
    await ask({ action: 'bot-team-pause', directory: app, paused: true }); await flush(); await flush();
    // The background runner gets the team's pause as each of its routines' own: it runs none of them while Trace is away.
    expect(runner.table!.map((row) => [row.botId, row.paused])).toEqual([[tess.id, true], [solo.id, false]]); expect(service.githubRoutines()).toEqual([]); expect(service.fire(tess.id, watch.id, 'github', 'x')).toBe(false);
    expect(await refused(ask({ action: 'bot-run-now', botId: tess.id, routineId: tess.routines[0].id }))).toMatchObject({ code: 'TEAM_PAUSED', message: 'Tess’s team is paused, so nothing runs. Resume the team, then run this.' });
    expect(service.chatRefusal(tess.chatSessionId)).toBe('Tess’s team is paused, so this was not sent. Resume the team on the Bots page, then send it again.'); expect(service.chatRefusal(solo.chatSessionId)).toBeNull();
    expect(service.discordPaused(tess.id)).toBe('team'); expect(service.discordPaused(solo.id)).toBeNull(); expect(service.discordStatus(tess.id)).toContain('paused, as its team is (resume the team in Trace)');
    expect(await refused(service.discordTurn(tess.id, 'hi', [], 'ask', '[Discord]'))).toMatchObject({ code: 'TEAM_PAUSED' });
    clock.now = new Date('2026-12-15T08:00:20Z'); await service.tick(); await flush(); expect(service.store.runs(tess.id)).toEqual([]); expect(service.store.runs(solo.id)).toHaveLength(1); void delivered;
    // Every bot of the team paused by the team alone leaves nothing armed in it.
    await ask({ action: 'bot-pause', id: solo.id, paused: true }); expect(service.runnerArmed()).toBe(false);
  });
  it('resumes from now: what fell due while the team was paused is not owed, and a bot paused by its own switch stays paused', async () => {
    const { ask, bot, service, app, clock, delivered } = setup('2026-12-15T07:00:00Z');
    const tess = await bot(app, { name: 'Tess' }, {}); const vera = await bot(app, { name: 'Vera' }, {}); await ask({ action: 'bot-pause', id: vera.id, paused: true });
    await ask({ action: 'bot-team-pause', directory: app, paused: true });
    clock.now = new Date('2026-12-15T08:30:00Z'); await service.tick(); expect(delivered).toEqual([]); expect(service.store.bot(tess.id).routines[0].checkedAt).toBe('2026-12-15T07:00:00.000Z');
    // The bot's own Resume inside a paused team resumes only its own switch: it still does nothing.
    expect((await ask({ action: 'bot-pause', id: vera.id, paused: false })).bots[1]).toMatchObject({ paused: false, state: 'paused', teamPaused: true }); await ask({ action: 'bot-pause', id: vera.id, paused: true });
    clock.now = new Date('2026-12-15T09:00:00Z'); const resumed = await ask({ action: 'bot-team-pause', directory: app, paused: false });
    expect(resumed.teams![0].paused).toBe(false); expect(resumed.bots.map((item) => [item.state, Boolean(item.teamPaused)])).toEqual([['idle', false], ['paused', false]]);
    expect(service.store.bot(tess.id).routines[0].checkedAt).toBe('2026-12-15T09:00:00.000Z'); expect(service.store.bot(vera.id).routines[0].checkedAt).not.toBe('2026-12-15T09:00:00.000Z');
    await service.tick(); expect(delivered).toEqual([]); expect(resumed.bots[0].routineNext[tess.routines[0].id]).toBe('2026-12-16T08:00:00.000Z');
    // Every bot's switch is still the master: with it on, a resumed team runs nothing.
    await ask({ action: 'bot-pause-all', paused: true }); expect(service.data().bots[0].state).toBe('paused'); expect(await refused(ask({ action: 'bot-run-now', botId: tess.id, routineId: tess.routines[0].id }))).toMatchObject({ code: 'BOTS_PAUSED' });
    expect(await refused(ask({ action: 'bot-team-pause', directory: path.join(app, 'nowhere'), paused: true }))).toMatchObject({ code: 'TEAM_MISSING' });
  });
});

describe('removing with Undo', () => {
  it('removes a bot at once, holds it for a few seconds, and Undo puts it back where it was with everything of it', async () => {
    const { ask, bot, service, app, clock, storage, interrupted, runs } = setup('2026-12-15T07:00:00Z');
    const first = await bot(app, { name: 'First' }); const vera = await bot(app, { name: 'Vera' }, {}); const last = await bot(app, { name: 'Last' });
    await ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id });
    const gone = await ask({ action: 'bot-remove', id: vera.id });
    expect(gone.removal).toEqual({ id: expect.any(String), until: new Date(clock.now.getTime() + REMOVE_UNDO_MS).toISOString(), bots: 1 }); expect(REMOVE_UNDO_MS).toBe(8000);
    // Out of bots.json at once: nothing lists it, nothing of it runs, and its chat takes no message.
    expect(gone.bots.map((item) => item.name)).toEqual(['First', 'Last']); expect(JSON.parse(fs.readFileSync(path.join(storage, 'bots.json'), 'utf8')).bots).toHaveLength(2);
    expect(interrupted).toEqual([vera.chatSessionId]); expect(service.chatRefusal(vera.chatSessionId)).toBe('Vera was removed, so this was not sent. Undo on the Bots page brings it back for a few seconds.');
    expect(await refused(ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id }))).toMatchObject({ code: 'BOT_MISSING' });
    clock.now = new Date('2026-12-15T08:00:20Z'); await service.tick(); expect(remoteBots(service.data(), (id) => id).bots.map((item) => item.name)).toEqual(['First', 'Last']);
    // What else is kept of it is still there, for Undo.
    expect(fs.existsSync(path.join(storage, 'bots', 'runs', `${vera.id}.json`))).toBe(true);
    const back = await ask({ action: 'bot-undo', id: gone.removal!.id });
    expect(back.bots.map((item) => item.name)).toEqual(['First', 'Vera', 'Last']); expect(back.bots[1]).toMatchObject({ id: vera.id, chatSessionId: vera.chatSessionId, routines: [expect.objectContaining({ id: vera.routines[0].id })] });
    expect(runs(vera.id).map((run) => [run.result, run.note])).toEqual([['failed', 'Stopped: its bot was removed.']]); expect(service.chatRefusal(vera.chatSessionId)).toBeNull();
    // Brought back, its schedule continues from now: the time that passed while it was gone is not owed.
    expect(service.store.bot(vera.id).routines[0].checkedAt).toBe('2026-12-15T08:00:20.000Z');
    expect(await refused(ask({ action: 'bot-undo', id: gone.removal!.id }))).toMatchObject({ code: 'UNDO_GONE' }); void first; void last;
  });
  it('removes it for good once Undo has passed: its lessons are retired with new notes, never deleted, and its chat stops', async () => {
    const { ask, bot, service, app, storage, notes, stopped } = setup(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const vera = await bot(app, { name: 'Vera' }, {});
    await ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id }); service.chatEvent(vera.chatSessionId, 'assistant', false, 'Done.\nLesson: wait for the checks'); service.chatEvent(vera.chatSessionId, 'done', false); await vi.advanceTimersByTimeAsync(0);
    await ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id }); service.chatEvent(vera.chatSessionId, 'assistant', false, 'Done.\nLesson: taken back before'); service.chatEvent(vera.chatSessionId, 'done', false); await vi.advanceTimersByTimeAsync(0);
    const list = await ask({ action: 'bot-learning', botId: vera.id }) as unknown as { items: { id: string; text: string }[] };
    await ask({ action: 'bot-learning-undo', botId: vera.id, id: list.items.find((item) => item.text === 'taken back before')!.id });
    service.teams.setMember(vera.id, { role: 'reviewer' }); expect(notes).toHaveLength(3); const lesson = notes.find((note) => note.content.includes('wait for the checks'))!;
    const gone = await ask({ action: 'bot-remove', id: vera.id });
    await vi.advanceTimersByTimeAsync(REMOVE_UNDO_MS - 1); expect(service.trash.list()).toHaveLength(1); expect(notes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    // Retired: a new note that supersedes the lesson in effect (the one already undone has its own); no note is gone.
    expect(service.trash.list()).toEqual([]); expect(notes).toHaveLength(4); expect(notes[3]).toMatchObject({ key: vera.memoryKey, title: expect.stringMatching(/^Retired lesson: Lesson: Morning check /), supersedes: lesson.id, content: expect.stringContaining('Vera was removed') });
    expect(liveTitles(notes.filter((note) => note.key === vera.memoryKey)).filter((title) => title.startsWith('Lesson:'))).toEqual([]);
    expect(fs.existsSync(path.join(storage, 'bots', 'learning', `${vera.id}.json`))).toBe(false); expect(fs.existsSync(path.join(storage, 'bots', 'runs', `${vera.id}.json`))).toBe(false);
    expect(stopped).toEqual([vera.chatSessionId]); expect(service.teams.member(vera.id)).toBeUndefined(); expect(service.chatRefusal(vera.chatSessionId)).toBeNull();
    expect(await refused(ask({ action: 'bot-undo', id: gone.removal!.id }))).toMatchObject({ code: 'UNDO_GONE', message: 'It is too late to undo this: it was already removed for good.' });
  });
  it('waits to remove for good while Trace holds every run (a backup, an update), so its lessons are retired and not lost', async () => {
    const { ask, bot, service, host, notes } = setup(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); const vera = await bot(null, { name: 'Vera' }, {});
    await ask({ action: 'bot-run-now', botId: vera.id, routineId: vera.routines[0].id }); service.chatEvent(vera.chatSessionId, 'assistant', false, 'Done.\nLesson: wait for the checks'); service.chatEvent(vera.chatSessionId, 'done', false); await vi.advanceTimersByTimeAsync(0);
    let held: string | null = 'A backup or restore is running.'; host.held = () => held; const gone = await ask({ action: 'bot-remove', id: vera.id });
    await vi.advanceTimersByTimeAsync(REMOVE_UNDO_MS + HELD_PURGE_MS); expect(service.trash.list()).toHaveLength(1); expect(notes).toHaveLength(1);
    // Still held, it can still be brought back; once Trace lets go, it goes, its lesson retired.
    held = null; await vi.advanceTimersByTimeAsync(HELD_PURGE_MS); expect(service.trash.list()).toEqual([]); expect(notes.at(-1)).toMatchObject({ title: expect.stringMatching(/^Retired lesson: /), supersedes: notes[0].id });
    expect(await refused(ask({ action: 'bot-undo', id: gone.removal!.id }))).toMatchObject({ code: 'UNDO_GONE' });
  });
  it('asks who leads next when the lead goes, and Undo gives the lead back', async () => {
    const { ask, app, academy, service } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'lead' }); const scout = service.data().bots[0];
    const vera = (await ask({ action: 'bot-add', directory: app, name: 'Vera', role: 'reviewer' })).bots[1]; await ask({ action: 'bot-team-add', directory: academy, start: 'lead' }); const other = service.data().bots[2];
    expect(await refused(ask({ action: 'bot-remove', id: scout.id, lead: other.id }))).toMatchObject({ code: 'TEAM_LEAD' }); expect(service.data().bots).toHaveLength(3);
    const gone = await ask({ action: 'bot-remove', id: scout.id, lead: vera.id });
    expect(gone.bots.find((item) => item.id === vera.id)).toMatchObject({ title: 'Team lead', role: 'lead', lead: true }); expect(gone.teams!.find((team) => team.directory === app)!.lead).toBe(vera.id);
    const back = await ask({ action: 'bot-undo', id: gone.removal!.id });
    expect(back.bots.map((item) => [item.name, item.title, Boolean(item.lead)])).toEqual([['Scout', 'Team lead', true], ['Vera', 'Reviewer', false], ['Scout', 'Team lead', true]]); expect(back.teams!.find((team) => team.directory === app)!.lead).toBe(scout.id);
    expect(service.teams.member(vera.id)).toEqual({ role: 'reviewer' });
    // With nobody chosen, the team has no lead.
    const alone = await ask({ action: 'bot-remove', id: scout.id, lead: null }); expect(alone.teams!.find((team) => team.directory === app)!.lead).toBeNull(); expect(alone.bots.find((item) => item.id === vera.id)).toMatchObject({ title: 'Reviewer', role: 'reviewer' });
  });
  it('removes a team and every bot in it, says how many, and Undo brings the team back as it was', async () => {
    const { ask, bot, service, app, academy, fresh, interrupted } = setup(); await ask({ action: 'bot-team-add', directory: app, start: 'lead' });
    const tess = (await ask({ action: 'bot-add', directory: app, name: 'Tess', role: 'tester' })).bots[1]; const rhea = await bot(academy, { name: 'Rhea' }); const solo = await bot(null, { name: 'Solo' });
    await ask({ action: 'bot-routine-save', botId: tess.id, routine: routineInput({ target: 'fresh' }) }); await ask({ action: 'bot-run-now', botId: tess.id, routineId: service.store.bot(tess.id).routines[0].id }); await flush();
    await ask({ action: 'bot-team-pause', directory: app, paused: true }); await ask({ action: 'bot-team-pause', directory: app, paused: false });
    await ask({ action: 'bot-run-now', botId: tess.id, routineId: service.store.bot(tess.id).routines[0].id }); await flush(); const stops = fresh.stops;
    const before = service.data(); const gone = await ask({ action: 'bot-team-remove', directory: app });
    expect(gone.removal).toMatchObject({ bots: 2 }); expect(gone.bots.map((item) => item.name)).toEqual(['Rhea', 'Solo']); expect(gone.teams).toEqual([]); expect(fresh.stops).toBe(stops + 1); expect(interrupted.length).toBeGreaterThanOrEqual(2);
    expect(botTeams(gone.bots, gone.teams).map((team) => team.name)).toEqual(['Academy', 'Not in a project']);
    const back = await ask({ action: 'bot-undo', id: gone.removal!.id });
    expect(back.bots.map((item) => [item.name, item.role, Boolean(item.lead)])).toEqual([['Scout', 'lead', true], ['Tess', 'tester', false], ['Rhea', 'teammate', false], ['Solo', 'teammate', false]]); expect(back.teams).toEqual(before.teams);
    // For good: both bots go, and the team with them. A team with no bots is removed the same way; the bots not in a project are no team to remove.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); const again = await ask({ action: 'bot-team-remove', directory: app }); await vi.advanceTimersByTimeAsync(REMOVE_UNDO_MS);
    expect(service.data().bots.map((item) => item.name)).toEqual(['Rhea', 'Solo']); expect(service.trash.list()).toEqual([]); expect(await refused(ask({ action: 'bot-undo', id: again.removal!.id }))).toMatchObject({ code: 'UNDO_GONE' });
    expect(await refused(ask({ action: 'bot-team-remove', directory: app }))).toMatchObject({ code: 'TEAM_MISSING' }); void rhea; void solo;
  });
  it('removes a routine with Undo: it cannot fire meanwhile, comes back in its place, and its secret goes only for good', async () => {
    const { ask, bot, service, clock } = setup('2026-12-15T07:00:00Z'); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ops = await bot(null, {}, { name: 'One' }); await ask({ action: 'bot-routine-save', botId: ops.id, routine: routineInput({ name: 'Hook', trigger: { kind: 'webhook' } }) }); await ask({ action: 'bot-routine-save', botId: ops.id, routine: routineInput({ name: 'Three' }) });
    const hook = service.store.bot(ops.id).routines[1]; expect(service.store.secretOf(hook.id)).not.toBeNull();
    const gone = await ask({ action: 'bot-routine-remove', botId: ops.id, routineId: hook.id });
    expect(gone.removal).toMatchObject({ bots: 0 }); expect(gone.bots[0].routines.map((item) => item.name)).toEqual(['One', 'Three']); expect(service.fire(ops.id, hook.id, 'webhook', '{}')).toBe(false); expect(service.store.secretOf(hook.id)).not.toBeNull();
    clock.now = new Date('2026-12-15T07:00:05Z'); const back = await ask({ action: 'bot-undo', id: gone.removal!.id });
    expect(back.bots[0].routines.map((item) => item.name)).toEqual(['One', 'Hook', 'Three']); expect(back.bots[0].routines[1].id).toBe(hook.id); expect(service.store.secretOf(hook.id)).not.toBeNull();
    const again = await ask({ action: 'bot-routine-remove', botId: ops.id, routineId: hook.id }); await vi.advanceTimersByTimeAsync(REMOVE_UNDO_MS);
    expect(service.store.secretOf(hook.id)).toBeNull(); expect(service.trash.list()).toEqual([]); expect(await refused(ask({ action: 'bot-undo', id: again.removal!.id }))).toMatchObject({ code: 'UNDO_GONE' });
    expect(await refused(ask({ action: 'bot-routine-remove', botId: ops.id, routineId: hook.id }))).toMatchObject({ code: 'ROUTINE_MISSING' });
  });
  it('finishes a removal an earlier Trace left when it quit, as the next one starts, and keeps a bot an Undo had already put back', async () => {
    const first = setup(); const vera = await first.bot(first.app, { name: 'Vera' }, {}); const kept = await first.bot(first.app, { name: 'Kept' });
    const gone = await first.ask({ action: 'bot-remove', id: vera.id }); const other = await first.ask({ action: 'bot-remove', id: kept.id });
    // Trace quit between an Undo's putting Kept back and its taking the removal off the list: Kept stays, with all that is kept of it.
    first.service.store.restoreBots(first.service.trash.list().find((item) => item.id === other.removal!.id)!.bots); first.service.close();
    const next = new BotService(first.storage, first.host, () => first.clock.now); expect(next.trash.list()).toHaveLength(2);
    next.start(); next.stop();
    expect(next.trash.list()).toEqual([]); expect(next.data().bots.map((item) => item.name)).toEqual(['Kept']); expect(first.stopped).toEqual([vera.chatSessionId]);
    expect(await refused(next.execute({ action: 'bot-undo', id: gone.removal!.id }))).toMatchObject({ code: 'UNDO_GONE' });
  });
  it('still deletes at once from All settings, with the bot’s work stopped and its lessons retired', async () => {
    const { ask, bot, service, notes, stopped, interrupted } = setup(); const ops = await bot(null, {}, {});
    await ask({ action: 'bot-run-now', botId: ops.id, routineId: ops.routines[0].id }); service.chatEvent(ops.chatSessionId, 'assistant', false, 'Done.\nLesson: keep it short'); service.chatEvent(ops.chatSessionId, 'done', false); await flush();
    const after = await ask({ action: 'bot-delete', id: ops.id });
    expect(after.bots).toEqual([]); expect(after.removal).toBeUndefined(); expect(service.trash.list()).toEqual([]); expect(notes.at(-1)).toMatchObject({ title: expect.stringMatching(/^Retired lesson: /), supersedes: notes[0].id });
    expect(stopped).toEqual([ops.chatSessionId]); expect(interrupted).toEqual([ops.chatSessionId]); expect(await refused(ask({ action: 'bot-delete', id: ops.id }))).toMatchObject({ code: 'BOT_MISSING' });
  });
});

describe('teams when their file cannot be read', () => {
  it('still shows every team from its bots, says the file is unread, and refuses what would need it', async () => {
    const { ask, bot, service, app, academy, storage } = setup(); const tess = await bot(app, { name: 'Tess' }, {}); await ask({ action: 'bot-team-pause', directory: app, paused: true });
    fs.writeFileSync(path.join(storage, 'bot-teams.json'), '{ broken');
    const data = service.data(); expect(data.teamsUnread).toBe(true); expect(data.teams).toEqual([]); expect(botTeams(data.bots, data.teams).map((team) => [team.name, team.bots.length, team.paused])).toEqual([['App', 1, false]]);
    expect(data.bots[0]).toMatchObject({ role: 'teammate', state: 'idle' }); expect(data.bots[0].teamPaused).toBeUndefined();
    expect(await refused(ask({ action: 'bot-team-pause', directory: app, paused: true }))).toMatchObject({ code: 'LOCAL_DATA', message: expect.stringContaining('bot-teams.json could not be read') });
    expect(await refused(ask({ action: 'bot-team-add', directory: academy, start: 'empty' }))).toMatchObject({ code: 'LOCAL_DATA' });
    // A bot is still added (its role is not kept, and the answer says so), run, paused and removed.
    const added = await ask({ action: 'bot-add', directory: app, name: 'Vera', role: 'reviewer' }); expect(added.bots).toHaveLength(2); expect(added.warning).toMatch(/Vera was added, but its role was not kept/);
    await ask({ action: 'bot-run-now', botId: tess.id, routineId: tess.routines[0].id }); expect((await ask({ action: 'bot-remove', id: tess.id })).bots.map((item) => item.name)).toEqual(['Vera']);
  });
});
