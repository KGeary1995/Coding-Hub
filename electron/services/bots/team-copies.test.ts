import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotRoomView, RoomWork } from '../../../shared/bot-room';
import type { BotData, BotEngine, BotInput, BotLevel, BotSaved, BotTeamRecord, RoutineInput } from '../../../shared/bots';
import { botTeams, teamKey } from '../../../shared/bot-teams';
import { sameFolder } from '../../../shared/channel-name';
import type { EngineInfo } from '../../../shared/ipc';
import type { Task } from '../../../shared/workbench';
import { HubError } from '../cli/engine-adapter';
import { backupFolder } from '../hub/file-backups';
import { phoneTeams } from '../remote/phone-data';
import type { RunnerRoutine } from '../runner/routines';
import { BotRooms } from './room';
import { BotService, type BotChatRequest, type BotHost } from './service';

/** Bots that work in a copy (a Git worktree) of a project are in that project's team (docs/bots.md, section 21.1). */
const roots: string[] = []; const services: BotService[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const service of services.splice(0)) service.stop(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const info = { engine: 'claude', available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true } as EngineInfo;
const ENGINES: BotEngine[] = [{ engine: 'claude', model: '' }, { engine: 'codex', model: '' }, { engine: 'gemini', model: '' }, { engine: 'custom', agent: 'hermes', model: '' }] as BotEngine[];
const input = (change: Partial<BotInput> = {}): BotInput => ({ name: 'Ops', title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: 'Keep releases moving.', facts: [], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, ...change });
const routine: RoutineInput = { name: 'Morning check', instruction: 'Check the board.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'fresh', paused: false };
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const refused = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error instanceof HubError ? error : null; } return null; };

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-copies-'))); roots.push(root);
  const app = path.join(root, 'App'); const copy = path.join(root, 'App-copy'); fs.mkdirSync(app);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args], { cwd: app, windowsHide: true, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); fs.writeFileSync(path.join(app, 'study.md'), 'evidence\n'); git('add', '.'); git('commit', '-qm', 'Start'); git('worktree', 'add', '-q', '-b', 'copy', copy);
  const storage = path.join(root, 'storage'); const clock = { now: new Date('2026-12-15T12:00:00Z') };
  const delivered: BotChatRequest[] = []; const levels: BotLevel[] = []; const interrupted: string[] = []; const table: { value: RunnerRoutine[] } = { value: [] };
  const host: BotHost = {
    ready: () => true, held: () => null, deliver: async (request, turn) => { delivered.push(request); levels.push(turn.level); return 'sent'; },
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args(info), cwd: '/bots/home', env: {}, stdin }), run: () => ({ done: new Promise(() => {}), stop: () => {} }),
    runner: () => ({ setRoutines: async (value: RunnerRoutine[]) => { table.value = value; return true; }, firedRoutines: async () => ({ runs: [], forget: () => {} }) }), memoryTitles: () => [], writeMemory: () => randomUUID(),
    notify: () => {}, notice: () => {}, changed: () => {}, usage: () => null, interruptChat: (sessionId) => { interrupted.push(sessionId); return undefined; }, stopChat: () => {}, knownProject: () => true,
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, list: () => [], add: async (fields) => ({ id: randomUUID(), ...fields, scope: ['**'], status: 'queued', verificationId: null, createdAt: clock.now.toISOString() }) as Task, note: () => {}, open: async () => {}, changed: () => {} },
    objectives: { accounts: () => [], confirm: async () => true, occupied: () => 8, owns: () => false, tree: async () => { throw new Error('Not here.'); }, diagnostics: async () => ({ resources: [], stalls: [], holds: [] }) },
  };
  const env = { service: new BotService(storage, host, () => clock.now) };
  const ask = async (request: Record<string, unknown>) => await env.service.execute(request) as BotData & Partial<BotSaved>;
  const bot = async (directory: string, name: string, change: Partial<BotInput> = {}) => { await ask({ action: 'bot-save', bot: input({ name, folder: { kind: 'project', directory }, ...change }) }); return env.service.store.bots().at(-1)!; };
  const send = async (text: string, directory = app) => { const view = await env.service.execute({ action: 'bot-room-send', directory, text }) as BotRoomView; await flush(); return view; };
  const room = async (directory = app) => await env.service.execute({ action: 'bot-room', directory }) as BotRoomView;
  const reply = async (sessionId: string, text: string) => { env.service.chatEvent(sessionId, 'assistant', false, text); env.service.chatEvent(sessionId, 'done', false); await flush(); };
  const view = (id: string) => env.service.data().bots.find((item) => item.id === id)!;
  const teams = () => { const data = env.service.data(); return botTeams(data.bots, data.teams).map((team) => ({ directory: team.directory, bots: team.bots.map((item) => item.name), paused: team.paused })); };
  const lead = (directory: string, botId: string | null) => ask({ action: 'bot-team-lead', directory, botId });
  const pause = (directory: string, paused: boolean) => ask({ action: 'bot-team-pause', directory, paused });
  /** Trace quit and opened again: a new service on the same storage, with nothing in memory. */
  const restart = () => { env.service.stop(); env.service = new BotService(storage, host, () => clock.now); env.service.start(); services.push(env.service); };
  /** Team records as an earlier Trace left them. */
  const records = (...set: (Partial<BotTeamRecord> & { directory: string })[]) => { const made = set.map((item) => ({ id: randomUUID(), paused: false, lead: null, createdAt: clock.now.toISOString(), ...item })); fs.mkdirSync(storage, { recursive: true }); fs.writeFileSync(path.join(storage, 'bot-teams.json'), JSON.stringify({ teams: made, bots: {} })); return made; };
  const saved = () => (JSON.parse(fs.readFileSync(path.join(storage, 'bot-teams.json'), 'utf8')) as { teams: BotTeamRecord[] }).teams;
  const away = () => { fs.renameSync(app, path.join(root, 'away')); env.service.teams.origins.forget(); }; const back = () => { fs.renameSync(path.join(root, 'away'), app); env.service.teams.origins.forget(); };
  return { root, app, copy, git, storage, clock, host, env, delivered, levels, interrupted, table, ask, bot, send, room, reply, view, teams, lead, pause, restart, records, saved, away, back };
}

describe('a bot in a copy of a project', () => {
  it('is in the main project’s team, whichever agent it is, and still works in its own folder; bots saved before join by themselves', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); for (const engine of ENGINES) await t.bot(t.copy, engine.engine, { engine });
    expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'claude', 'codex', 'gemini', 'custom'], paused: false }]);
    t.restart(); expect(t.teams()).toHaveLength(1);
    for (const name of ['claude', 'codex', 'gemini', 'custom']) { const item = t.env.service.data().bots.find((one) => one.name === name)!; expect(item).toMatchObject({ directory: t.copy, teamDirectory: t.app, folder: { directory: t.copy } }); expect(t.env.service.discordTeam(item)).toEqual({ key: teamKey(t.app), name: 'App' }); }
    expect(phoneTeams(t.env.service.data()).map((team) => [team.name, team.team.bots.length])).toEqual([['App', 5]]);
    // Worked out each time, never saved.
    expect(fs.readFileSync(path.join(t.storage, 'bots.json'), 'utf8')).not.toContain('teamDirectory');
  });
  it('is in the main project’s team when that has no bots and no record', async () => {
    const t = setup(); const bram = await t.bot(t.copy, 'Bram'); expect(t.teams()).toEqual([{ directory: t.app, bots: ['Bram'], paused: false }]);
    await t.lead(t.app, bram.id); expect(t.saved()).toEqual([expect.objectContaining({ directory: t.app, lead: bram.id })]);
    expect(await refused(t.ask({ action: 'bot-team-add', directory: t.copy, start: 'empty' }))).toMatchObject({ code: 'TEAM_COPY', message: expect.stringContaining('copy of App') });
  });
  it('is not offered a team by Add a team, with no bot in it too; only projects Trace knows are answered for, and a copy with a team of its own is no such copy', async () => {
    const t = setup(); const plain = path.join(t.root, 'plain'); fs.mkdirSync(plain); const asked = (...directories: string[]) => t.env.service.execute({ action: 'bot-team-copies', directories });
    expect(await asked(t.app, t.copy, plain, path.join(t.root, 'gone'))).toEqual({ copies: [t.copy] });
    t.records({ directory: t.copy, paused: true }); expect(await asked(t.copy)).toEqual({ copies: [] });
    t.records(); t.host.knownProject = (directory) => directory === t.app; expect(await asked(t.app, t.copy)).toEqual({ copies: [] });
  });
  it('is stopped and held by the team’s pause, whichever agent it is, in Trace and in the background runner, and goes on when it is resumed', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); const bots = []; for (const engine of ENGINES.slice(0, 3)) { const made = await t.bot(t.copy, engine.engine, { engine }); await t.ask({ action: 'bot-routine-save', botId: made.id, routine: engine.engine === 'gemini' ? { ...routine, target: 'task' } : routine }); bots.push(made); }
    await t.env.service.tick(); await t.pause(t.app, true); await t.env.service.tick();
    for (const made of bots) { expect(t.view(made.id)).toMatchObject({ state: 'paused', teamPaused: true }); expect(t.interrupted).toContain(made.chatSessionId); expect(t.env.service.chatRefusal(made.chatSessionId)).toContain('team is paused'); expect(await refused(t.ask({ action: 'bot-run-now', botId: made.id, routineId: t.view(made.id).routines[0].id }))).toMatchObject({ code: 'TEAM_PAUSED' }); }
    expect(t.table.value.length).toBeGreaterThan(0); expect(t.table.value.every((item) => item.paused)).toBe(true);
    await t.pause(t.app, false); await t.env.service.tick(); expect(bots.every((made) => t.view(made.id).state === 'idle')).toBe(true); expect(t.table.value.every((item) => !item.paused)).toBe(true);
  });
  it('leads the team and gives jobs, and takes one in its own folder, for Claude Code and Codex', async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram', { engine: { engine: 'codex', model: '' } }); await t.lead(t.app, scout.id);
    await t.send('Fix the title'); expect(t.delivered.at(-1)).toMatchObject({ sessionId: scout.chatSessionId, message: expect.stringContaining('Bram') });
    await t.reply(scout.chatSessionId, 'Handoff: Bram: change the title'); expect(t.delivered.at(-1)).toMatchObject({ sessionId: bram.chatSessionId, directory: t.copy });
    await t.reply(bram.chatSessionId, 'Done.'); await t.lead(t.app, bram.id); expect(t.view(bram.id)).toMatchObject({ lead: true, title: 'Team lead' });
    await t.reply(scout.chatSessionId, 'Good.'); await t.send('Look again'); expect(t.delivered.at(-1)).toMatchObject({ sessionId: bram.chatSessionId, directory: t.copy });
  });
  it('works on a handed job at the lowest of its permissions, its routine level and the lead’s level', async () => {
    for (const [permissions, routineLevel, leadLevel, expected] of [['full', 'edits', 'full', 'edits'], ['edits', 'edits', 'full', 'edits'], ['full', 'full', 'ask', 'ask'], ['edits', 'ask', 'full', 'ask'], ['full', 'full', 'full', 'full']] as BotLevel[][]) {
      const t = setup(); const scout = await t.bot(t.app, 'Scout', { permissions: leadLevel }); const bram = await t.bot(t.copy, 'Bram', { permissions, routineLevel }); await t.lead(t.app, scout.id);
      await t.send('Fix the title'); await t.reply(scout.chatSessionId, 'Handoff: Bram: change the title');
      expect(t.delivered.at(-1)!.sessionId).toBe(bram.chatSessionId); expect(t.levels.at(-1), [permissions, routineLevel, leadLevel].join()).toBe(expected);
    }
  });
  it('works beside a bot of the same name: the plain name is the main checkout’s bot, and the copy’s goes by its folder too', async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const twin = await t.bot(t.copy, 'Vera'); const vera = await t.bot(t.app, 'Vera'); await t.lead(t.app, scout.id);
    await t.send('@Vera look'); expect(t.delivered.at(-1)!.sessionId).toBe(vera.chatSessionId); await t.reply(vera.chatSessionId, 'Seen.');
    await t.send('@Vera (App-copy) look'); expect(t.delivered.at(-1)!.sessionId).toBe(twin.chatSessionId); await t.reply(twin.chatSessionId, 'Seen.');
    await t.send('Check both'); expect(t.delivered.at(-1)!.message).toContain('Vera (App-copy)'); await t.reply(scout.chatSessionId, 'Handoff: Vera (App-copy): read the copy\nHandoff: Vera: read the main one');
    expect(t.delivered.slice(-2).map((item) => item.sessionId).sort()).toEqual([twin.chatSessionId, vera.chatSessionId].sort());
    expect((await t.room()).messages.filter((item): item is RoomWork => item.kind === 'work').slice(-2).map((item) => item.name)).toEqual(['Vera (App-copy)', 'Vera']);
    // The older hand-off line (section 16) reads names within the team the same way.
    const lab = path.join(t.root, 'Lab'); fs.mkdirSync(lab); const nova = await t.bot(lab, 'Nova');
    for (const made of [twin, vera, nova]) { const { id, routines: _r, createdAt: _c, chatSessionId: _s, paused: _p, ...rest } = t.env.service.store.bot(made.id); await t.ask({ action: 'bot-save', bot: { ...rest, id }, handoff: { acceptsFrom: [scout.id], instruction: '', target: 'chat', paused: false } }); }
    for (const made of [twin, vera]) await t.reply(made.chatSessionId, 'Done.'); await t.reply(scout.chatSessionId, 'Good.'); await t.reply(scout.chatSessionId, 'Good.');
    await t.ask({ action: 'bot-routine-save', botId: scout.id, routine: { ...routine, target: 'chat' } }); const count = t.delivered.length; await t.ask({ action: 'bot-run-now', botId: scout.id, routineId: t.view(scout.id).routines[0].id }); await flush();
    // Told both names, each as its reply is read; a bot of another team that takes its jobs goes by its own name.
    expect(t.delivered).toHaveLength(count + 1); expect(t.delivered.at(-1)!.message).toContain('only to "Vera (App-copy)", "Vera", "Nova"'); await t.reply(scout.chatSessionId, 'Handoff: Vera (App-copy): read it'); expect(t.delivered.at(-1)!.sessionId).toBe(twin.chatSessionId);
  });
  it('is offered under its new name in what the background runner holds as soon as a bot of its name is saved in the main checkout, or renamed', async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const twin = await t.bot(t.copy, 'Vera'); await t.ask({ action: 'bot-routine-save', botId: scout.id, routine });
    const save = async (id: string, change: Partial<BotInput>, extra = {}) => { const { id: _id, routines: _r, createdAt: _c, chatSessionId: _s, paused: _p, ...rest } = t.env.service.store.bot(id); await t.ask({ action: 'bot-save', bot: { ...rest, id, ...change }, ...extra }); };
    const offered = async () => { await t.env.service.tick(); return /only to ([^.]*)\./.exec(t.table.value[0].spawn.stdin!)?.[1]; };
    await save(twin.id, {}, { handoff: { acceptsFrom: [scout.id], instruction: '', target: 'chat', paused: false } }); expect(await offered()).toBe('"Vera"');
    const vera = await t.bot(t.app, 'Vera'); expect(await offered()).toBe('"Vera (App-copy)"'); await save(vera.id, { name: 'Nova' }); expect(await offered()).toBe('"Vera"');
  });
  it('is offered to the lead under the name the lead’s reply is read by, also while the main checkout’s bot of its name is paused or leads', async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const twin = await t.bot(t.copy, 'Vera'); const vera = await t.bot(t.app, 'Vera'); await t.lead(t.app, scout.id); await t.ask({ action: 'bot-pause', id: vera.id, paused: true });
    await t.send('Check it'); expect(t.delivered.at(-1)!.message).toContain('Vera (App-copy)'); await t.reply(scout.chatSessionId, 'Handoff: Vera (App-copy): read it'); expect(t.delivered.at(-1)!.sessionId).toBe(twin.chatSessionId);
    await t.reply(twin.chatSessionId, 'Read.'); await t.reply(scout.chatSessionId, 'Good.'); await t.ask({ action: 'bot-pause', id: vera.id, paused: false }); await t.lead(t.app, vera.id);
    await t.send('Check again'); expect(t.delivered.at(-1)).toMatchObject({ sessionId: vera.chatSessionId, message: expect.stringContaining('Vera (App-copy)') }); await t.reply(vera.chatSessionId, 'Handoff: Vera (App-copy): read it again'); expect(t.delivered.at(-1)!.sessionId).toBe(twin.chatSessionId);
  });
  it('takes no part in a panel or a daily review, which says why', async () => {
    const t = setup(); const bots = [await t.bot(t.app, 'Scout', { permissions: 'ask' }), await t.bot(t.app, 'Vera', { permissions: 'ask' }), await t.bot(t.copy, 'Bram', { permissions: 'ask' })]; await t.lead(t.app, bots[0].id);
    for (const text of ['/panel @Vera @Bram is study.md:1 right?', '/daily 09:00 @Vera @Bram check study.md:1']) expect(await refused(t.send(text)), text).toMatchObject({ code: 'PANEL_COPY', message: expect.stringMatching(/^Bram works in a copy of the project \(App-copy\).*main checkout/) });
    expect(t.delivered).toEqual([]); expect(t.saved()[0].daily).toBeUndefined();
  });
  it('is in its own folder’s team again when the copy is gone from Git, and a lead keeps the lead only while its folder is as it was', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram'); await t.lead(t.app, bram.id); t.away();
    expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout'], paused: false }, { directory: t.copy, bots: ['Bram'], paused: false }]); expect(t.view(bram.id).lead).toBeUndefined();
    const { id, routines: _r, createdAt: _c, chatSessionId: _s, paused: _p, ...rest } = t.env.service.store.bot(bram.id); await t.ask({ action: 'bot-save', bot: { ...rest, id, instructions: 'Edited meanwhile.' } });
    t.back(); expect(t.view(bram.id).lead).toBe(true);
    t.git('worktree', 'remove', '--force', t.copy); t.env.service.teams.origins.forget(); expect(fs.existsSync(t.copy)).toBe(false);
    expect(t.teams().map((team) => team.bots)).toEqual([['Scout'], ['Bram']]); expect(t.view(bram.id)).not.toHaveProperty('copyNote');
  });
});

describe('a folder that only says it is a copy', () => {
  const claim = async () => { const t = setup(); const thief = path.join(t.root, 'thief'); fs.mkdirSync(thief); fs.copyFileSync(path.join(t.copy, '.git'), path.join(thief, '.git')); const scout = await t.bot(t.app, 'Scout'); const mole = await t.bot(thief, 'Mole'); return { ...t, thief, scout, mole }; };
  it('gives its bot no membership, no lead and no messages, and says why', async () => {
    const t = await claim(); expect(t.teams().map((team) => team.bots)).toEqual([['Scout'], ['Mole']]); expect(t.view(t.mole.id).copyNote).toMatch(/could not confirm.*held while the App team is paused/);
    expect(await refused(t.lead(t.app, t.mole.id))).toMatchObject({ code: 'TEAM_LEAD' }); expect(await refused(t.send('@Mole hello'))).toMatchObject({ code: 'ROOM_UNKNOWN_NAME' });
    await t.lead(t.app, t.scout.id); await t.send('Do it'); expect(t.delivered.every((item) => item.sessionId === t.scout.chatSessionId && !item.message.includes('Mole'))).toBe(true);
  });
  it('is held while that team is paused: stopped, after a restart too, and free when it is resumed', async () => {
    const t = await claim(); await t.pause(t.app, true); expect(t.interrupted).toContain(t.mole.chatSessionId); t.restart();
    expect(t.view(t.mole.id)).toMatchObject({ state: 'paused', teamPaused: true, copyNote: expect.stringContaining('It is held because the App team is paused') }); expect(t.env.service.chatRefusal(t.mole.chatSessionId)).toMatch(/^The App team, whose project Mole’s folder says it is a copy of, is paused/);
    expect(t.teams()).toContainEqual({ directory: t.thief, bots: ['Mole'], paused: false }); await t.pause(t.app, false); expect(t.view(t.mole.id).state).toBe('idle');
  });
  it('holds a true copy’s bot while the main checkout is missing and its team is paused, after a restart too', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram'); await t.pause(t.app, true); t.away(); t.restart();
    expect(t.view(bram.id)).toMatchObject({ state: 'paused', teamPaused: true }); expect(t.view(bram.id)).not.toHaveProperty('teamDirectory');
    await t.pause(t.app, false); expect(t.view(bram.id).state).toBe('idle'); t.back(); expect(t.view(bram.id).teamDirectory).toBe(t.app);
  });
});

describe('a copy that had a team of its own', () => {
  it('joins when nothing is set in its record: the record goes once it is backed up, and the main team’s room says where old messages are', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); await t.bot(t.copy, 'Bram'); const [old] = t.records({ directory: t.copy }); const text = fs.readFileSync(path.join(t.storage, 'bot-teams.json'), 'utf8');
    t.env.service.rooms.post(old.id, { kind: 'note', text: 'Said here before.' }); expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'Bram'], paused: false }]);
    t.restart(); expect(t.saved().map((item) => item.directory)).toEqual([t.app]);
    const kept = backupFolder(path.join(t.storage, 'bot-teams.json')); expect(fs.readdirSync(kept).some((name) => { const at = fs.readFileSync(path.join(kept, name), 'utf8'); return at === text || at.includes(old.id); })).toBe(true);
    expect((await t.room()).messages).toEqual([expect.objectContaining({ kind: 'note', text: expect.stringContaining(`bots/rooms/${old.id}.json`) })]); expect(fs.existsSync(path.join(t.storage, 'bots', 'rooms', `${old.id}.json`))).toBe(true);
    // Said once, also when the record could not be dropped the first time.
    t.records({ id: (await t.room()).team.id!, directory: t.app }, old);
    t.restart(); await t.env.service.tick(); expect((await t.room()).messages).toHaveLength(1);
  });
  it('drops an empty record without a word when its room had no messages, also with no bots in the copy', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); t.records({ directory: t.copy }); t.restart(); expect(t.saved()).toEqual([]); expect((await t.room()).messages).toEqual([]);
  });
  it('stays its own team while anything is set, says what, and joins once it is cleared', async () => {
    const cases: [string, (t: ReturnType<typeof setup>, bot: string) => Partial<BotTeamRecord>, (t: ReturnType<typeof setup>) => Promise<unknown>][] = [
      ['it is paused', () => ({ paused: true }), (t) => t.pause(t.copy, false)], ['it has a team lead', (_t, id) => ({ lead: id }), (t) => t.lead(t.copy, null)],
      ['it has an inbox folder', (t) => ({ inbox: path.join(t.root, 'inbox') }), (t) => t.ask({ action: 'bot-team-inbox', directory: t.copy, folder: null })],
      ['it has a daily review', (_t, id) => ({ daily: { id: randomUUID(), time: '09:00', lead: id, to: [randomUUID(), randomUUID()], ask: 'study.md' } }), (t) => t.send('/daily off', t.copy)]];
    for (const [why, set, clear] of cases) {
      const t = setup(); await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram'); t.records({ directory: t.copy, ...set(t, bram.id) }); t.restart();
      expect(t.teams().map((team) => team.bots), why).toEqual([['Scout'], ['Bram']]); expect(t.view(bram.id).copyNote).toBe(`Its folder is a copy of App. This team stays its own because ${why}. Once that is cleared, its bots join the App team.`);
      await clear(t); await t.env.service.tick(); expect(t.teams(), why).toEqual([{ directory: t.app, bots: ['Scout', 'Bram'], paused: false }]); expect(t.saved().some((item) => sameFolder(item.directory, t.copy))).toBe(false);
    }
  });
  it('stays its own team while its objective is unfinished, and never disturbs one running in the main team as it joins', async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); await t.bot(t.app, 'Vera'); const bram = await t.bot(t.copy, 'Bram'); await t.bot(t.copy, 'Tess'); await t.lead(t.app, scout.id);
    const [main] = t.saved(); const own: BotTeamRecord = { ...main, id: randomUUID(), directory: t.copy, lead: bram.id }; t.records(main, own); t.restart();
    const options = { objective: 'Check the source', edits: false, draft: false, maxCalls: 15, maxJobs: 3, maxTokens: 10000, accounts: [] }; const goals = t.env.service.objectives;
    const goal = (await goals.execute({ action: 'bot-ops-start', directory: t.app, options })).goal!; const copys = (await goals.execute({ action: 'bot-ops-start', directory: t.copy, options })).goal!;
    const file = () => JSON.parse(fs.readFileSync(path.join(t.storage, `objective-${main.id}.json`), 'utf8')) as { state: string; roster: Record<string, string> }; const roster = file().roster; expect(Object.keys(roster)).toHaveLength(2);
    await t.lead(t.copy, null); expect(t.view(bram.id).copyNote).toContain('it has an unfinished objective'); expect(t.teams()).toHaveLength(2);
    // Read from its file after a restart, before any objective is taken up.
    t.restart(); expect(t.view(bram.id).copyNote).toContain('unfinished objective'); const again = t.env.service.objectives;
    await t.lead(t.copy, bram.id); await again.execute({ action: 'bot-ops-control', directory: t.copy, id: copys.id, command: 'cancel' }); await t.lead(t.copy, null); await t.env.service.tick();
    expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'Vera', 'Bram', 'Tess'], paused: false }]); expect(again.progress(main.id)).toMatchObject({ id: goal.id, state: 'running' }); expect(file()).toMatchObject({ state: 'running', roster });
  });
  it('stops a bot that joins a paused team, and nothing pressed in a window drawn before the join reaches the whole team', async () => {
    const t = setup(); await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram'); t.records({ directory: t.app, paused: true }, { directory: t.copy, lead: bram.id }); t.restart();
    await t.send('Do it', t.copy); expect(t.view(bram.id).state).toBe('running'); await t.lead(t.copy, null);
    // Its room work goes on to its end first, in the team it was asked in.
    expect(t.view(bram.id)).toMatchObject({ state: 'running', copyNote: expect.stringContaining('its Team room has work under way') });
    await t.reply(bram.chatSessionId, 'Done.'); await t.env.service.tick(); expect(t.view(bram.id)).toMatchObject({ state: 'paused', teamDirectory: t.app }); expect(t.interrupted).toContain(bram.chatSessionId);
    for (const request of [{ action: 'bot-team-pause', directory: t.copy, paused: false }, { action: 'bot-team-remove', directory: t.copy }]) expect(await refused(t.ask(request))).toMatchObject({ code: 'TEAM_COPY' });
    expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'Bram'], paused: true }]);
  });
});

describe('Undo of removing the lead of a copy’s own team, the last thing set in it', () => {
  /** Bram leads the copy's team, with Tess in it; Scout is in the main one. Its record as given, with the lead always. */
  const led = async (change: Partial<BotTeamRecord> = {}) => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const bram = await t.bot(t.copy, 'Bram', { title: 'Builder' }); const tess = await t.bot(t.copy, 'Tess'); const [own] = t.records({ directory: t.copy, ...change });
    // A record with nothing set has joined already: written with its lead, as setLead leaves it.
    t.records({ ...own, lead: bram.id }); t.env.service.teams.setMember(bram.id, { was: 'Builder' }); t.env.service.store.change(bram.id, (item) => ({ ...item, title: 'Team lead' })); t.restart();
    const remove = async (id = bram.id, lead?: string) => (await t.ask({ action: 'bot-remove', id, ...(lead ? { lead } : {}) }) as unknown as { removal: { id: string } }).removal.id; const undo = (id: string) => t.ask({ action: 'bot-undo', id });
    const copys = () => t.saved().find((item) => sameFolder(item.directory, t.copy));
    return { ...t, scout, bram, tess, own, remove, undo, copys };
  };
  it('makes the copy a team of its own again with its lead, its record still there or already dropped, and its room as it was', async () => {
    for (const dropped of [false, true]) {
      const t = await led(); t.env.service.rooms.post(t.own.id, { kind: 'note', text: 'Said here before.' }); const id = await t.remove(); expect(t.teams().map((team) => team.bots)).toEqual([['Scout', 'Tess']]);
      if (dropped) await t.env.service.tick(); expect(Boolean(t.copys())).toBe(!dropped);
      await t.undo(id); await t.env.service.tick(); expect(t.teams(), String(dropped)).toEqual([{ directory: t.app, bots: ['Scout'], paused: false }, { directory: t.copy, bots: ['Bram', 'Tess'], paused: false }]);
      expect(t.view(t.bram.id)).toMatchObject({ lead: true, title: 'Team lead' }); expect(t.copys()).toMatchObject({ id: t.own.id, lead: t.bram.id, paused: false });
      expect((await t.room(t.copy)).messages.map((item) => item.kind === 'note' && item.text)).toEqual(['Said here before.', 'Bram left the team.', 'Bram is back in the team.']);
      // Off again later, it has its own title back.
      await t.lead(t.copy, null); expect(t.view(t.bram.id).title).toBe('Builder');
    }
  });
  it('gives back the lead only: a pause and an inbox cleared since stay cleared', async () => {
    const t = await led({ paused: true, inbox: path.join(os.tmpdir(), 'none') }); const id = await t.remove(); expect(t.teams()).toHaveLength(2);
    await t.pause(t.copy, false); await t.ask({ action: 'bot-team-inbox', directory: t.copy, folder: null }); await t.env.service.tick(); expect(t.copys()).toBeUndefined();
    await t.undo(id); expect(t.copys()).toMatchObject({ lead: t.bram.id, paused: false }); expect(t.copys()).not.toHaveProperty('inbox');
  });
  it('keeps a pause, or a lead chosen, in the copy’s own team since', async () => {
    const t = await led({ paused: true }); const id = await t.remove(); await t.undo(id); expect(t.copys()).toMatchObject({ lead: t.bram.id, paused: true });
    const again = await t.remove(); await t.lead(t.copy, t.tess.id); await t.undo(again); expect(t.copys()).toMatchObject({ lead: t.tess.id, paused: true }); expect(t.view(t.bram.id).title).toBe('Builder');
  });
  it('keeps the main team’s lead chosen since when it is a bot of the copy, and leaves another main lead as it is', async () => {
    const t = await led(); const id = await t.remove(); await t.lead(t.app, t.tess.id); await t.undo(id);
    expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'Bram', 'Tess'], paused: false }]); expect(t.view(t.tess.id).lead).toBe(true); expect(t.view(t.bram.id)).toMatchObject({ title: 'Builder' }); expect(t.view(t.bram.id).lead).toBeUndefined();
    const other = await led(); const gone = await other.remove(); await other.lead(other.app, other.scout.id); await other.undo(gone); expect(other.view(other.scout.id).lead).toBe(true); expect(other.view(other.bram.id).lead).toBe(true);
  });
  it('comes back paused while the main team is paused, so nothing that pause held starts', async () => {
    const t = await led(); const id = await t.remove(); await t.pause(t.app, true); await t.undo(id); expect(t.teams().map((team) => [team.bots.length, team.paused])).toEqual([[1, true], [2, true]]);
    await t.pause(t.app, false); expect(t.view(t.tess.id).state).toBe('paused'); await t.pause(t.copy, false); expect(t.view(t.tess.id).state).toBe('idle'); expect(t.view(t.bram.id).lead).toBe(true);
  });
  it('keeps a routine of the copy paused in the background runner’s table while the main team is paused', async () => {
    const t = await led(); await t.ask({ action: 'bot-routine-save', botId: t.tess.id, routine }); await flush(); const entry = () => t.table.value.find((item) => item.botId === t.tess.id)?.paused; expect(entry()).toBe(false);
    const id = await t.remove(); await t.pause(t.app, true); await flush(); expect(entry()).toBe(true);
    await t.undo(id); await flush(); expect(t.teams()).toHaveLength(2); expect(entry()).toBe(true);
    await t.pause(t.app, false); await flush(); expect(entry()).toBe(true); await t.pause(t.copy, false); await flush(); expect(entry()).toBe(false);
  });
  it('leaves the copy in the main team when the lead was handed to another bot and taken off it since', async () => {
    const t = await led(); const id = await t.remove(t.bram.id, t.tess.id); expect(t.teams().map((team) => team.bots)).toEqual([['Scout'], ['Tess']]);
    await t.lead(t.copy, null); expect(t.teams().map((team) => team.bots)).toEqual([['Scout', 'Tess']]);
    await t.undo(id); expect(t.teams()).toEqual([{ directory: t.app, bots: ['Scout', 'Bram', 'Tess'], paused: false }]);
    expect(t.view(t.bram.id).title).toBe('Builder'); expect(t.view(t.bram.id).lead).toBeUndefined(); expect(t.view(t.tess.id).lead).toBeUndefined();
  });
  /** Bram removed, then Tess made the main team's lead and removed too, that lead handed to nobody or to Scout. */
  const both = async (next?: 'scout') => { const t = await led(); t.env.service.store.change(t.tess.id, (item) => ({ ...item, title: 'Tester' })); const first = await t.remove(); await t.lead(t.app, t.tess.id); const second = await t.remove(t.tess.id, next && t[next].id); return { ...t, first, second }; };
  it('gives a bot that led the main team since its own title when the copy is a team of its own again before it is back', async () => {
    for (const next of [undefined, 'scout'] as const) {
      const t = await both(next); await t.undo(t.first); await t.undo(t.second);
      expect(t.teams().map((team) => [...team.bots].sort())).toEqual([['Scout'], ['Bram', 'Tess']]); expect(t.view(t.bram.id)).toMatchObject({ lead: true, title: 'Team lead' });
      expect(t.view(t.tess.id).title).toBe('Tester'); expect(t.view(t.tess.id).lead).toBeUndefined(); expect(t.view(t.scout.id).lead).toBe(next ? true : undefined);
    }
  });
  it('gives that bot the main team’s lead again when it is back first, and the copy stays in the main team', async () => {
    const t = await both(); await t.undo(t.second); await t.undo(t.first);
    expect(t.teams().map((team) => [...team.bots].sort())).toEqual([['Bram', 'Scout', 'Tess']]); expect(t.view(t.tess.id)).toMatchObject({ lead: true, title: 'Team lead' });
    expect(t.view(t.bram.id).title).toBe('Builder'); expect(t.view(t.bram.id).lead).toBeUndefined();
  });
});
describe('after any Undo a bot Trace titled Team lead leads its team, or has its own title back', () => {
  /** Scout and Vera in the main team, Bram and Tess in the copy, whose own team Bram leads (kept its own by a pause, taken off again). */
  const make = async () => {
    const t = setup(); const add = (directory: string, name: string, title: string) => t.bot(directory, name, { title });
    const scout = await add(t.app, 'Scout', 'Planner'); const vera = await add(t.app, 'Vera', 'Reviewer'); const bram = await add(t.copy, 'Bram', 'Builder'); const tess = await add(t.copy, 'Tess', 'Tester');
    t.records({ directory: t.copy, paused: true }); t.restart(); await t.lead(t.copy, bram.id); await t.pause(t.copy, false);
    const removed = async (request: Record<string, unknown>) => (await t.ask(request) as unknown as { removal: { id: string } }).removal.id;
    const remove = (id: string, lead?: string) => removed({ action: 'bot-remove', id, ...(lead ? { lead } : {}) }); const removeTeam = (directory: string) => removed({ action: 'bot-team-remove', directory });
    const undo = (id: string) => t.ask({ action: 'bot-undo', id }); const own: Record<string, string> = { Scout: 'Planner', Vera: 'Reviewer', Bram: 'Builder', Tess: 'Tester' };
    /** The bots with a title that is neither their own nor true, and the leads with no title for it. */
    const wrong = () => t.env.service.data().bots.filter((bot) => own[bot.name] && bot.title !== (bot.lead ? 'Team lead' : own[bot.name])).map((bot) => `${bot.name}: ${bot.title}${bot.lead ? ', leads' : ''}`);
    const leads = () => t.env.service.data().bots.filter((bot) => bot.lead).map((bot) => bot.name).sort();
    return { ...t, scout, vera, bram, tess, remove, removeTeam, undo, wrong, leads };
  };
  /** The teams' file refuses its nth write while `work` runs, and with `rest` every one after it; how many it refused. */
  const unwritable = async (t: Awaited<ReturnType<typeof make>>, work: () => Promise<unknown>, from = 1, rest = true) => {
    const teams = t.env.service.teams as unknown as { write(data: unknown): void }; const write = teams.write.bind(teams); let count = 0; let refusals = 0;
    const spy = vi.spyOn(teams, 'write').mockImplementation((data) => { if (++count === from || rest && count > from) { refusals++; throw new HubError('LOCAL_DATA', 'bot-teams.json could not be written.'); } write(data); });
    await work(); spy.mockRestore(); return refusals;
  };
  it('the lead removed, then the whole team, undone in that order: it leads again', async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); const lead = await t.remove(t.scout.id); const team = await t.removeTeam(t.app);
    await t.undo(lead); expect(t.wrong()).toEqual([]); await t.undo(team); expect(t.wrong()).toEqual([]); expect(t.leads()).toEqual(['Bram', 'Scout']);
  });
  it('the main team removed, and a bot of a copy that joined it since made its lead: that choice stays', async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); t.env.service.teams.change(t.app, (record) => ({ ...record, fileReviewer: t.scout.id, projectChecks: true })); const team = await t.removeTeam(t.app);
    await t.lead(t.copy, null); await t.lead(t.app, t.bram.id); await t.undo(team); expect(t.wrong()).toEqual([]); expect(t.leads()).toEqual(['Bram']);
    // What was bound to the lead before is not the new one's.
    const record = t.env.service.teams.record(t.app); expect(record).toMatchObject({ lead: t.bram.id }); expect(record).not.toHaveProperty('fileReviewer'); expect(record).not.toHaveProperty('projectChecks');
  });
  it('a bot that led the main team is back after its copy split off and that team was removed', async () => {
    const t = await make(); const bram = await t.remove(t.bram.id); await t.lead(t.app, t.tess.id); const tess = await t.remove(t.tess.id); await t.undo(bram); await t.removeTeam(t.app);
    await t.undo(tess); expect(t.wrong()).toEqual([]); expect(t.leads()).toEqual(['Bram']);
  });
  it('a team’s record that cannot be written, at any of its writes: the bots are back, with titles that say who leads', async () => {
    const orders: ((t: Awaited<ReturnType<typeof make>>) => Promise<string>)[] = [
      async (t) => { await t.lead(t.app, t.scout.id); return t.removeTeam(t.app); }, async (t) => { await t.lead(t.app, t.scout.id); return t.remove(t.scout.id); },
      async (t) => { await t.lead(t.app, t.scout.id); return t.remove(t.scout.id, t.vera.id); }, (t) => t.remove(t.bram.id),
    ];
    const seen: string[] = [];
    for (const [index, order] of orders.entries()) for (const rest of [true, false]) for (let from = 1; ; from++) {
      const t = await make(); const id = await order(t); if (!await unwritable(t, () => t.undo(id), from, rest)) break;
      const label = `order ${index}, write ${from}${rest ? ' on' : ''}`; expect(t.env.service.data().bots, label).toHaveLength(4); expect(t.wrong(), label).toEqual([]); seen.push(`${label}: ${t.leads().join(', ') || 'nobody'}`);
      // Whoever leads and stops later has its own title back, whichever write had failed.
      for (const directory of [t.app, t.copy]) if (t.teams().some((team) => team.directory === directory)) await t.lead(directory, null); expect(t.leads(), label).toEqual([]); expect(t.wrong(), label).toEqual([]);
    }
    // Refused: who led before the Undo leads still. Handed to Vera, only the last of its two writes (her kept title, taken off) comes after the lead's.
    const table = [['order 0, write 1', 'Bram'], ['order 1, write 1', 'Bram'], ['order 2, write 1', 'Bram, Vera'], ['order 2, write 2', 'Bram, Scout'], ['order 3, write 1', 'nobody']];
    expect(seen.sort()).toEqual(table.flatMap(([label, leads]) => [`${label} on: ${leads}`, `${label}: ${leads}`]).sort());
    // The removal itself could not write the new lead: she was given no title, and Undo has the lead as it was.
    for (const from of [1, 2]) for (const rest of [true, false]) {
      const t = await make(); await t.lead(t.app, t.scout.id); let id = ''; expect(await unwritable(t, async () => { id = await t.remove(t.scout.id, t.vera.id); }, from, rest)).toBe(1); expect(t.view(t.vera.id).title).toBe('Reviewer');
      await t.undo(id); expect(t.leads()).toEqual(['Bram', 'Scout']); expect(t.wrong()).toEqual([]);
    }
  }, 60_000);
  /** Bram, in the copy, leads the main team: the copy is in it, with no lead of its own. */
  const joined = async () => { const t = await make(); await t.lead(t.copy, null); await t.lead(t.app, t.bram.id); expect(t.leads()).toEqual(['Bram']); return t; };
  /** The main checkout is back: who leads, with no title wrong. */
  const home = (t: Awaited<ReturnType<typeof make>>, leads: string[]) => { t.back(); expect(t.leads()).toEqual(leads); expect(t.wrong()).toEqual([]); };
  for (const when of ['before', 'after'] as const) it(`keeps a lead in a copy whose main checkout went away ${when} the main team was removed`, async () => {
    const t = await joined(); if (when === 'before') t.away(); const team = await t.removeTeam(t.app); if (when === 'after') t.away();
    await t.undo(team); expect(t.view(t.bram.id)).toMatchObject({ title: 'Team lead' }); expect(t.env.service.teams.record(t.app)?.lead).toBe(t.bram.id); home(t, ['Bram']);
  });
  it('gives a lead in a copy its lead back while the main checkout is away', async () => {
    const t = await joined(); const bram = await t.remove(t.bram.id); t.away(); await t.undo(bram); home(t, ['Bram']);
  });
  it('keeps the lead given since to a bot of a copy, whatever is undone while the main checkout is away', async () => {
    // The lead before it, removed alone.
    const alone = await make(); await alone.lead(alone.copy, null); await alone.lead(alone.app, alone.scout.id); const scout = await alone.remove(alone.scout.id); await alone.lead(alone.app, alone.bram.id); alone.away(); await alone.undo(scout); home(alone, ['Bram']);
    // The team it led, removed whole.
    const whole = await make(); await whole.lead(whole.app, whole.scout.id); const team = await whole.removeTeam(whole.app); await whole.lead(whole.copy, null); await whole.lead(whole.app, whole.bram.id); whole.away(); await whole.undo(team); home(whole, ['Bram']);
    // The lead of the copy's own team, before the copy joined.
    const own = await make(); const bram = await own.remove(own.bram.id); await own.lead(own.app, own.tess.id); own.away(); await own.undo(bram); home(own, ['Tess']);
  });
  it('keeps no lead for a bot whose copy is a team of its own by now, the main checkout away or not', async () => {
    const t = await make(); const bram = await t.remove(t.bram.id); await t.lead(t.app, t.tess.id); const team = await t.removeTeam(t.app); await t.undo(bram); t.away(); await t.undo(team);
    expect(t.view(t.tess.id).title).toBe('Tester'); expect(t.env.service.teams.record(t.app)?.lead).toBeNull(); home(t, ['Bram']);
  });
  it('leaves titles while bot-teams.json cannot be read, and puts who leads right once it can be', async () => {
    const orders: [string[], (t: Awaited<ReturnType<typeof make>>) => Promise<string>][] = [
      [['Bram', 'Scout'], async (t) => { await t.lead(t.app, t.scout.id); await t.pause(t.app, true); return t.removeTeam(t.app); }], [['Bram', 'Scout'], async (t) => { await t.lead(t.app, t.scout.id); return t.remove(t.scout.id); }],
      [['Bram', 'Scout'], async (t) => { await t.lead(t.app, t.scout.id); return t.remove(t.scout.id, t.vera.id); }], [['Bram'], (t) => t.remove(t.bram.id)],
    ];
    for (const [index, [leads, order]] of orders.entries()) for (const look of ['list', 'tick'] as const) {
      const t = await make(); const id = await order(t); const titles = () => t.env.service.store.bots().map((bot) => `${bot.name}: ${bot.title}`).sort(); const removed = t.env.service.trash.list()[0].bots.map(({ bot }) => `${bot.name}: ${bot.title}`); const expected = [...titles(), ...removed].sort();
      const file = path.join(t.storage, 'bot-teams.json'); const good = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, '{'); await t.undo(id); await t.ask({ action: 'bot-list' }); await t.env.service.tick(); expect(t.env.service.teams.unreadable()).toBe(true); expect(titles(), String(index)).toEqual(expected);
      fs.writeFileSync(file, good); if (look === 'list') await t.ask({ action: 'bot-list' }); else await t.env.service.tick();
      expect(t.leads(), `${index}, ${look}`).toEqual(leads); expect(t.wrong(), `${index}, ${look}`).toEqual([]); if (index === 0) expect(t.env.service.teams.record(t.app)).toMatchObject({ paused: true });
    }
  }, 60_000);
  /** Whether the runner holds a bot's routine; undefined: it has no entry for it. */
  const held = (t: Awaited<ReturnType<typeof make>>, id: string) => t.table.value.find((item) => item.botId === id)?.paused;
  const scheduled = async (t: Awaited<ReturnType<typeof make>>, ...ids: string[]) => { for (const botId of ids) await t.ask({ action: 'bot-routine-save', botId, routine }); await flush(); };
  /** The main team has a record (its lead), so Undo has one to put back over the pause. */
  for (const joined of [false, true]) it(`a removed team is back paused when it was paused since, with ${joined ? 'a copy that joined it' : 'a bot added there'}, and so is the runner’s entry`, async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); await scheduled(t, t.vera.id, t.tess.id); const team = await t.removeTeam(t.app);
    if (joined) await t.lead(t.copy, null); else await t.bot(t.app, 'Mia'); await t.pause(t.app, true); await t.undo(team); await flush();
    expect([held(t, t.vera.id), held(t, t.tess.id)]).toEqual([true, joined]); expect(t.view(t.vera.id).state).toBe('paused'); expect(t.leads()).toEqual(joined ? ['Scout'] : ['Bram', 'Scout']);
    await t.pause(t.app, false); await flush(); expect(held(t, t.vera.id)).toBe(false);
  });
  it('a copy’s removed team is back paused when the main team, which its new bot joined, is paused since, and that bot no longer leads the main team', async () => {
    const t = await make(); await scheduled(t, t.tess.id); const team = await t.removeTeam(t.copy); const mia = await t.bot(t.copy, 'Mia', { title: 'Helper' }); await t.lead(t.app, mia.id); await scheduled(t, mia.id); await t.pause(t.app, true); await flush(); expect(held(t, mia.id)).toBe(true);
    await t.undo(team); await flush(); expect(t.teams().map((item) => [item.bots.length, item.paused])).toEqual([[2, true], [3, true]]); expect([held(t, t.tess.id), held(t, mia.id)]).toEqual([true, true]);
    expect(t.leads()).toEqual(['Bram']); expect(t.view(mia.id).title).toBe('Helper'); expect(t.env.service.teams.record(t.app)).toMatchObject({ lead: null, paused: true });
  });
  it('a removed team is back as paused or not as it was when no pause was pressed since', async () => {
    for (const paused of [false, true]) { const t = await make(); await scheduled(t, t.vera.id); await t.pause(t.app, paused); const team = await t.removeTeam(t.app); await t.bot(t.app, 'Mia'); await t.undo(team); await flush(); expect(held(t, t.vera.id)).toBe(paused); }
  });
  it('leaves a title the person typed, on a bot that does not lead', async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); const typed = (id: string) => t.env.service.store.change(id, (item) => ({ ...item, title: 'Team lead' }));
    // Vera got the lead by the removal and lost it since: what is typed after that is the person's.
    const lead = await t.remove(t.scout.id, t.vera.id); await t.lead(t.app, null); typed(t.vera.id); await t.undo(lead); expect(t.view(t.vera.id).title).toBe('Team lead'); expect(t.view(t.scout.id).title).toBe('Planner');
    const team = await t.removeTeam(t.app); await t.undo(team); expect(t.view(t.vera.id).title).toBe('Team lead'); expect(t.view(t.vera.id).lead).toBeUndefined();
  });
  it('a pause of the main team from before the removal is not the copy’s: undone, its team or its lead’s runs as it did', async () => {
    for (const what of ['team', 'lead'] as const) for (const again of [false, true]) {
      const t = await make(); await t.lead(t.app, t.scout.id); await t.pause(t.app, true); const id = what === 'team' ? await t.removeTeam(t.copy) : await t.remove(t.bram.id);
      // Resumed and paused again since: that pause is one pressed after the removal.
      if (again) { await t.pause(t.app, false); await t.pause(t.app, true); }
      await t.undo(id); expect(t.teams().map((team) => [team.bots.length, team.paused]), `${what}, ${again}`).toEqual([[2, true], [2, again]]);
    }
    // The main team removed and brought back in between, its pause from before with it.
    const t = await make(); await t.lead(t.app, t.scout.id); await t.pause(t.app, true); const main = await t.removeTeam(t.app); const copy = await t.removeTeam(t.copy); await t.undo(main); await t.undo(copy); expect(t.teams().map((team) => team.paused)).toEqual([true, false]);
  });
  it('a pause pressed since is kept while the main checkout is away', async () => {
    const main = await make(); await main.lead(main.app, main.scout.id); await scheduled(main, main.vera.id); const team = await main.removeTeam(main.app); await main.bot(main.app, 'Mia'); await main.pause(main.app, true); main.away(); await main.undo(team); await flush();
    expect(held(main, main.vera.id)).toBe(true); main.back(); expect(main.teams().map((item) => item.paused)).toEqual([true, false]);
    for (const what of ['team', 'lead'] as const) {
      const t = await make(); await t.lead(t.app, t.scout.id); await scheduled(t, t.tess.id); const id = what === 'team' ? await t.removeTeam(t.copy) : await t.remove(t.bram.id); if (what === 'team') await t.bot(t.copy, 'Mia');
      await t.pause(t.app, true); t.away(); await t.undo(id); await flush(); expect(held(t, t.tess.id), what).toBe(true); t.back(); expect(t.teams().map((item) => item.paused), what).toEqual([true, true]);
    }
  });
  it('a lead chosen while bots.json cannot be saved: choosing it again puts the titles right', async () => {
    for (const made of [false, true]) {
      const t = await make(); await t.lead(t.app, t.scout.id); const store = t.env.service.store as unknown as { write(data: unknown): void };
      // `made`: a lead that was made as one has no title kept.
      if (made) { t.env.service.teams.setMember(t.scout.id, { role: 'planner' as never, was: null }); }
      const spy = vi.spyOn(store, 'write').mockImplementation(() => { throw new HubError('LOCAL_DATA', 'bots.json could not be written.'); }); expect(await refused(t.lead(t.app, t.vera.id))).toMatchObject({ code: 'LOCAL_DATA' }); expect(spy).toHaveBeenCalled(); spy.mockRestore();
      await t.lead(t.app, t.vera.id); expect(t.leads()).toEqual(['Bram', 'Vera']); expect(t.view(t.vera.id).title).toBe('Team lead'); expect(t.view(t.scout.id).title).toBe(made ? 'Teammate' : 'Planner');
      await t.lead(t.app, null); expect(t.view(t.vera.id).title).toBe('Reviewer');
      // A title the person gives the lead is theirs: nothing takes it off.
      await t.lead(t.app, t.vera.id); t.env.service.store.change(t.vera.id, (item) => ({ ...item, title: 'Boss' })); await t.lead(t.app, t.vera.id); expect(t.view(t.vera.id).title).toBe('Boss');
    }
  });
  it('another lead chosen, or nobody, while the main checkout is away: the bot in the copy that led has its own title back', async () => {
    for (const next of ['scout', null] as const) { const t = await joined(); t.away(); await t.lead(t.app, next && t[next].id); expect(t.view(t.bram.id).title).toBe('Builder'); home(t, next ? ['Scout'] : []); }
    // Nothing is taken from it by a change in its own folder's team that leaves it the main team's lead.
    const t = await joined(); t.away(); await t.lead(t.copy, null); expect(t.view(t.bram.id).title).toBe('Team lead'); home(t, ['Bram']);
  });
  it('several Undos wait for bot-teams.json, in their order, also one whose bot is removed again and brought back later', async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); await t.pause(t.app, true); const scout = await t.remove(t.scout.id); const team = await t.removeTeam(t.app); const bram = await t.remove(t.bram.id);
    const file = path.join(t.storage, 'bot-teams.json'); const good = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, '{');
    await t.undo(scout); await t.undo(team); await t.undo(bram); const again = await t.remove(t.bram.id); fs.writeFileSync(file, good); await t.ask({ action: 'bot-list' });
    expect(t.leads()).toEqual(['Scout']); expect(t.wrong()).toEqual([]); expect(t.env.service.teams.record(t.app)).toMatchObject({ lead: t.scout.id, paused: true });
    await t.undo(again); expect(t.wrong()).toEqual([]); expect(t.leads()).toEqual(['Bram', 'Scout']);
  });
  it('the records started again while an Undo waits: what it brings back is there at once, the rest is lost', async () => {
    const t = await make(); await t.lead(t.app, t.scout.id); await t.pause(t.app, true); const team = await t.removeTeam(t.app); const file = path.join(t.storage, 'bot-teams.json'); fs.writeFileSync(file, '{'); await t.undo(team); expect(t.leads()).toEqual([]);
    const answer = await t.ask({ action: 'bot-records-reset', file: 'teams' }); expect(answer.bots.filter((bot) => bot.lead).map((bot) => [bot.name, bot.title])).toEqual([['Scout', 'Team lead']]); expect(t.env.service.teams.record(t.app)).toMatchObject({ lead: t.scout.id, paused: true }); expect(t.env.service.teams.record(t.copy)?.lead ?? null).toBeNull();
  });
  it('holds after each Undo in many orders of removing bots and teams, pausing, changing leads and undoing', async () => {
    // Trace's own clocks stand still, so no removal is for good on a slow computer.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); let undone = 0; let whileAway = 0; let pausedBack = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const t = await make(); await t.bot(t.app, 'Tilly', { title: 'Team lead' }); let state = seed * 7919; const pick = (count: number) => { state = (state * 48271) % 2147483647; return state % count; };
      const log: string[] = []; const folder = () => pick(2) ? t.app : t.copy;
      // What the person did, by the rules of docs/bots.md 21.6, kept apart from the service: each folder's lead and pause (with when it was pressed), and who is there.
      type Side = 'app' | 'copy'; const at: Record<string, Side> = { Scout: 'app', Vera: 'app', Bram: 'copy', Tess: 'copy' }; const here = new Set(Object.keys(at)); let now = 0;
      const lead: Record<Side, string | null> = { app: null, copy: 'Bram' }; const pause: Record<Side, number> = { app: 0, copy: 0 }; const side = (directory: string): Side => directory === t.app ? 'app' : 'copy';
      const apart = () => Boolean(lead.copy || pause.copy); const teamOf = (name: string): Side => at[name] === 'copy' && apart() ? 'copy' : 'app';
      type Gone = { id: string; when: number; bots: string[]; team?: Side; lead: string | null; pause: number; handed: string | null; bot: boolean }; const pending: Gone[] = [];
      const back = (gone: Gone) => {
        const joinedNow = !apart(); for (const name of gone.bots) here.add(name); const team = gone.team; if (!team) return; const since = team === 'copy' && joinedNow && pause.app > gone.when ? pause.app : 0;
        if (gone.bot) { const name = gone.bots[0]; if (team === 'copy' && joinedNow) { if (gone.handed || lead.app && at[lead.app] === 'copy') return; lead.copy = name; pause.copy = since; } else if (lead[team] === gone.handed && teamOf(name) === team) lead[team] = name; }
        else { const leads = lead[team] && here.has(lead[team]!) ? lead[team] : gone.lead; pause[team] ||= gone.pause || since; lead[team] = leads; }
        for (const each of ['copy', 'app'] as const) if (lead[each] && (!here.has(lead[each]!) || teamOf(lead[each]!) !== each)) lead[each] = null;
      };
      for (let step = 0; step < 60; step++) {
        const bots = t.env.service.store.bots().filter((bot) => bot.name !== 'Tilly'); const some = () => bots.length ? bots[pick(bots.length)] : undefined; const kind = pick(12); let undo = false; now++;
        try {
          if (kind < 2) {
            const bot = some(); const next = pick(2) ? some() : undefined;
            if (bot) { log.push(`remove ${bot.name}, lead to ${next?.name ?? 'nobody'}`); const id = await t.remove(bot.id, next?.id); const team = teamOf(bot.name); const led = lead[team] === bot.name; const handed = led ? next?.name ?? null : null; pending.push({ id, when: now, bots: [bot.name], ...(led ? { team } : {}), lead: null, pause: 0, handed, bot: true }); here.delete(bot.name); if (led) lead[team] = handed; }
          } else if (kind < 4) {
            const directory = folder(); log.push(`remove team ${path.basename(directory)}`); const kept = t.env.service.teams.record(directory) !== undefined; const id = await t.removeTeam(directory); const team = side(directory); const names = [...here].filter((name) => teamOf(name) === team);
            pending.push({ id, when: now, bots: names, ...(kept ? { team } : {}), lead: lead[team], pause: pause[team], handed: null, bot: false }); for (const name of names) here.delete(name); lead[team] = null; pause[team] = 0;
          } else if (kind < 7) { const directory = folder(); const bot = pick(4) ? some() : undefined; log.push(`lead of ${path.basename(directory)}: ${bot?.name ?? 'nobody'}`); await t.lead(directory, bot?.id ?? null); lead[side(directory)] = bot?.name ?? null; }
          else if (kind < 9) { const directory = folder(); const on = pick(2) === 0; log.push(`${on ? 'pause' : 'resume'} ${path.basename(directory)}`); await t.pause(directory, on); const team = side(directory); pause[team] = on ? pause[team] || now : 0; }
          else if (pending.length) { const [gone] = pending.splice(pick(pending.length), 1); log.push(`undo ${gone.bot ? gone.bots[0] : gone.team ?? 'a team'}`); undo = true; const far = pick(3) === 0; if (far) { log.push('with the main checkout away'); t.away(); whileAway++; } await t.undo(gone.id); if (far) t.back(); undone++; back(gone); }
        } catch (error) { if (!(error instanceof HubError) || undo) throw error; log[log.length - 1] += ` (${error.code})`; }
        if (!undo) continue; const label = `seed ${seed}: ${log.join('; ')}`; const tilly = t.env.service.data().bots.find((bot) => bot.name === 'Tilly'); expect([t.wrong(), tilly?.title ?? 'Team lead'], label).toEqual([[], 'Team lead']);
        expect(t.leads(), label).toEqual([lead.app, lead.copy].filter(Boolean).sort()); const shown = Object.fromEntries(t.teams().map((team) => [side(team.directory!), team.paused])); if (pause.app || pause.copy) pausedBack++;
        expect(shown, label).toEqual(Object.fromEntries(Object.keys(shown).map((team) => [team, pause[team as Side] > 0])));
      }
    }
    expect(undone).toBeGreaterThan(80); expect(whileAway).toBeGreaterThan(20); expect(pausedBack).toBeGreaterThan(20);
  }, 60_000);
});
describe('a Team room job whose bot is in another team by now stays in the room it was asked in', () => {
  /** Scout leads the main team, with Vera in it; Tess is in the copy, whose own team Bram led until it was removed: the copy joined. */
  const make = async () => {
    const t = setup(); const scout = await t.bot(t.app, 'Scout'); const vera = await t.bot(t.app, 'Vera'); const bram = await t.bot(t.copy, 'Bram'); const tess = await t.bot(t.copy, 'Tess', { permissions: 'edits', routineLevel: 'ask' });
    t.records({ directory: t.copy, paused: true }); t.restart(); await t.lead(t.copy, bram.id); await t.pause(t.copy, false); await t.lead(t.app, scout.id);
    const removal = (await t.ask({ action: 'bot-remove', id: bram.id }) as unknown as { removal: { id: string } }).removal.id; await t.env.service.tick();
    /** Tess is in another team: its copy split off by Undo, or its folder changed. */
    const leave = async (how: 'split' | 'moved') => {
      if (how === 'split') await t.ask({ action: 'bot-undo', id: removal });
      else { const folder = path.join(t.root, 'Other'); fs.mkdirSync(folder, { recursive: true }); const { name, title, avatar, engine, instructions, facts, skills, apps, permissions, routineLevel, budgets } = t.env.service.store.bot(tess.id); await t.ask({ action: 'bot-save', bot: { id: tess.id, name, title, avatar, engine, instructions, facts, skills, apps, permissions, routineLevel, budgets, folder: { kind: 'project', directory: folder } } }); }
      expect(t.teams().find((team) => team.directory === t.app)!.bots).not.toContain('Tess');
    };
    const quit = async () => { t.restart(); await flush(); await t.env.service.tick(); await flush(); };
    /** Tess's work messages in a room, oldest first. */
    const works = (directory = t.app) => { const id = t.env.service.teams.record(directory)?.id; return id ? t.env.service.rooms.read(id).messages.filter((item): item is RoomWork => item.kind === 'work' && item.botId === tess.id) : []; };
    /** The lead hands Tess a job, which it works on; `waiting`: another request to it waits behind that one. */
    const job = async (waiting = false) => { await t.send('Fix the title'); await t.reply(scout.chatSessionId, 'Handoff: Tess: change the title'); if (waiting) await t.send('@Tess read the notes'); expect(works().map((item) => item.state)).toEqual(waiting ? ['working', 'waiting'] : ['working']); };
    const sent = () => t.delivered.filter((item) => item.sessionId === tess.chatSessionId).length;
    return { ...t, scout, vera, bram, tess, leave, quit, works, job, sent };
  };
  for (const how of ['split', 'moved'] as const) {
    const who = how === 'split' ? 'a copy split off by Undo' : 'a bot moved to another folder';
    it(`${who}, working: its reply is in that room, and the lead checks it by its name`, async () => {
      const t = await make(); await t.job(); await t.leave(how); await t.reply(t.tess.chatSessionId, 'Title changed.');
      expect(t.works()).toMatchObject([{ state: 'done', text: 'Title changed.' }]); expect(t.delivered.at(-1)!.sessionId).toBe(t.scout.chatSessionId); expect(t.delivered.at(-1)!.message).toContain('You handed this to Tess.');
    });
    it(`${who}, working when Trace quits: it ends as interrupted there, and is not sent again`, async () => {
      const t = await make(); await t.job(); await t.leave(how); const sent = t.sent(); await t.quit();
      expect(t.works()).toMatchObject([{ state: 'failed', text: expect.stringMatching(/^Interrupted: Trace quit while it/) }]); expect(t.sent()).toBe(sent);
    });
    it(`${who}, waiting: ${how === 'split' ? 'it goes when its turn comes, and is answered there' : 'it is closed there, as nothing asked in one folder runs in another'}`, async () => {
      const t = await make(); await t.job(true); await t.leave(how); const sent = t.sent(); await t.reply(t.tess.chatSessionId, 'Title changed.'); await flush();
      if (how === 'moved') { expect(t.works()[1]).toMatchObject({ state: 'stopped', text: expect.stringContaining('moved to another folder') }); expect(t.sent()).toBe(sent); return; }
      expect(t.sent()).toBe(sent + 1); await t.reply(t.tess.chatSessionId, 'Notes read.'); expect(t.works()[1]).toMatchObject({ state: 'done', text: 'Notes read.' });
    });
    it(`${who}, waiting when Trace quits: ${how === 'split' ? 'it is taken up again there, once' : 'it is closed there'}`, async () => {
      const t = await make(); await t.job(true); await t.leave(how); const sent = t.sent(); await t.quit(); expect(t.works()[0]).toMatchObject({ state: 'failed' });
      if (how === 'moved') { expect(t.works()[1]).toMatchObject({ state: 'stopped', text: expect.stringContaining('works in another folder now') }); expect(t.sent()).toBe(sent); return; }
      expect(t.works()).toHaveLength(2); expect(t.works()[1].state).toBe('working'); expect(t.sent()).toBe(sent + 1); await t.reply(t.tess.chatSessionId, 'Notes read.'); expect(t.works()[1]).toMatchObject({ state: 'done', text: 'Notes read.' }); expect(t.works(t.copy)).toEqual([]);
    });
  }
  it('a job the lead handed on, waiting when Trace quits: it goes at the same level, at its place in its chain', async () => {
    const t = await make(); await t.send('@Tess read the notes'); await t.send('Fix the title'); await t.reply(t.scout.chatSessionId, 'Handoff: Tess: change the title'); const before = t.works()[1]; expect(before).toMatchObject({ state: 'waiting', from: { botId: t.scout.id }, chain: { step: 1 } });
    await t.leave('split'); await t.quit(); expect(t.works()[1]).toMatchObject({ id: before.id, state: 'working', from: before.from, chain: before.chain }); expect(t.delivered.at(-1)!.sessionId).toBe(t.tess.chatSessionId); expect(t.levels.at(-1)).toBe('ask');
    await t.reply(t.tess.chatSessionId, 'Title changed.'); expect(t.delivered.at(-1)!.sessionId).toBe(t.scout.chatSessionId); expect(t.env.service.rooms.read(t.env.service.teams.record(t.app)!.id).messages.at(-1)).toMatchObject({ kind: 'work', botId: t.scout.id, review: before.id, chain: before.chain });
  });
  it('starts nothing that waits while the room’s team or the bot’s own team is paused, with or without a restart', async () => {
    for (const team of ['app', 'copy'] as const) for (const restart of [false, true]) {
      const t = await make(); await t.job(true); await t.leave('split'); const sent = t.sent(); const label = `${team}, ${restart}`;
      if (restart) { t.env.service.teams.change(t[team], (record) => ({ ...record, paused: true })); await t.quit(); } else { await t.pause(t[team], true); expect(t.works()[1], label).toMatchObject({ state: 'stopped' }); await t.reply(t.tess.chatSessionId, 'Title changed.'); await flush(); }
      expect(t.sent(), label).toBe(sent); expect(t.works()[1], label).toMatchObject({ state: 'stopped', text: expect.stringMatching(restart ? /^Interrupted: Trace quit before it ran\.$/ : /^Skipped: .*was paused\.$/) });
      // Resumed: what was dropped is not owed.
      await t.pause(t[team], false); await t.env.service.tick(); await flush(); expect(t.sent(), label).toBe(sent);
    }
    // Paused with no pause pressed (its record put back by an Undo): looked at as the job would start, too.
    const t = await make(); await t.job(true); await t.leave('split'); const sent = t.sent(); t.env.service.teams.change(t.app, (record) => ({ ...record, paused: true })); await t.reply(t.tess.chatSessionId, 'Title changed.'); await flush();
    expect(t.sent()).toBe(sent); expect(t.works()[1]).toMatchObject({ state: 'stopped', text: 'Skipped: the team that asked for this was paused.' });
  });
  it('ends in its room also when that room could not be read as Trace opened', async () => {
    const t = await make(); await t.job(); await t.leave('split'); const read = BotRooms.prototype.read; const main = t.env.service.teams.record(t.app)!.id; let refuse = true;
    vi.spyOn(BotRooms.prototype, 'read').mockImplementation(function (this: BotRooms, id: string) { return refuse && id === main ? { messages: [], unreadable: true } : read.call(this, id); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); t.restart(); refuse = false; expect(t.works()[0].state).toBe('working'); await vi.advanceTimersByTimeAsync(60_000); expect(t.works()[0]).toMatchObject({ state: 'failed' });
  });
  it('Stop on its card in that room stops that job only, working or waiting, and nothing of its other work', async () => {
    const stop = (t: Awaited<ReturnType<typeof make>>, work?: string) => t.ask({ action: 'bot-room-stop', directory: t.app, botId: t.tess.id, ...(work ? { work } : {}) }) as unknown as Promise<BotRoomView>;
    for (const how of ['split', 'moved'] as const) {
      const t = await make(); await t.job(true); await t.leave(how); const [working, waiting] = t.works(); if (how === 'split') await t.send('@Tess for the copy', t.copy);
      // Without a job named, or with one that is not of this room, it is refused as before.
      expect(await refused(stop(t))).toMatchObject({ code: 'BOT_MISSING' }); const other = t.works(t.copy)[0]; if (other) expect(await refused(stop(t, other.id))).toMatchObject({ code: 'BOT_MISSING' });
      expect((await stop(t, waiting.id)).stopped).toEqual({ running: false, waiting: 1 }); expect(t.works()).toMatchObject([{ state: 'working' }, { state: 'stopped', text: 'Stopped by you.' }]);
      expect((await stop(t, working.id)).stopped).toEqual({ running: true, waiting: 0 }); expect(t.works()[0]).toMatchObject({ state: 'stopped', text: 'Stopped by you.' }); expect((await stop(t, working.id)).stopped).toEqual({ running: false, waiting: 0 });
      if (how === 'split') { await flush(); expect(t.works(t.copy)).toMatchObject([{ state: 'working' }]); }
    }
  });
  it('a team removed drops what waits from its room for a bot that is in another team, and nothing else of that bot', async () => {
    const t = await make(); await t.job(true); await t.leave('split'); await t.send('@Tess for the copy', t.copy); const sent = t.sent(); const room = t.env.service.teams.record(t.app)!.id;
    const id = (await t.ask({ action: 'bot-team-remove', directory: t.app }) as unknown as { removal: { id: string } }).removal.id; const works = () => t.env.service.rooms.read(room).messages.filter((item): item is RoomWork => item.kind === 'work' && item.botId === t.tess.id);
    expect(works()[1]).toMatchObject({ state: 'stopped', text: 'Skipped: the team that asked for this was removed.' }); await t.reply(t.tess.chatSessionId, 'Title changed.'); await flush();
    expect(t.sent()).toBe(sent + 1); expect(t.delivered.at(-1)!.message).toContain('for the copy'); expect(t.works(t.copy)).toMatchObject([{ state: 'working' }]);
    // Brought back, the team's room says what became of each.
    await t.ask({ action: 'bot-undo', id }); expect(t.works().map((item) => item.state)).toEqual(['done', 'stopped']);
  });
});

describe('project checks a lead reviews', () => {
  const offers = async (leadIn: 'app' | 'copy', mateIn: 'app' | 'copy', engine: BotEngine = { engine: 'claude', model: '' }) => {
    const t = setup(); const edits = { permissions: 'edits', routineLevel: 'edits' } as const; const scout = await t.bot(t[leadIn], 'Scout', edits); const vera = await t.bot(t[mateIn], 'Vera', { ...edits, engine }); await t.lead(t.app, scout.id);
    t.env.service.teams.change(t.app, (record) => ({ ...record, fileReviewer: scout.id, projectChecks: true }));
    await t.send('Fix a heading'); await t.reply(scout.chatSessionId, 'Handoff: Vera: fix that heading'); expect(t.delivered.at(-1)).toMatchObject({ sessionId: vera.chatSessionId, message: expect.stringContaining('fix that heading') }); return t.delivered.at(-1)!.message.includes('Project check: status');
  };
  it('are offered only while both work in the main checkout: from a copy, the request would be kept as the bot’s answer', async () => {
    // Claude Code and Codex: a Gemini bot takes no handed job in the Team room.
    for (const engine of ENGINES.slice(0, 2)) { expect(await offers('app', 'app', engine)).toBe(true); expect(await offers('app', 'copy', engine)).toBe(false); expect(await offers('copy', 'app', engine)).toBe(false); }
  });
});
