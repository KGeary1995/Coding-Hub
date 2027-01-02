import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotData, BotSaved, BotView } from '../../../shared/bots';
import type { EngineInfo } from '../../../shared/ipc';
import type { RemoteBotManaged, RemoteBotRun, RemoteBotSettings, RemoteBots } from '../../../shared/remote';
import type { Task } from '../../../shared/workbench';
import { BotService, type BotHost } from '../bots/service';
import { LinkedComputers } from './linked-computers';
import { remoteBots } from './phone-data';
import { remoteBotRuns, remoteBotSettings, runBotManage } from './bot-manage';
import { RemoteServer, type RemoteHost } from './remote-server';

/** What a phone or a linked computer may change of its bots (docs/bots.md, section 24.9), through to the real BotService over HTTP. */
const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const item of cleanup.splice(0).reverse()) await item(); });
beforeEach(() => { LinkedComputers.loopback = true; });
const info = { engine: 'claude', available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true } as EngineInfo;
const temporary = () => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-manage-'))); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const SKILL_TEXT = 'SKILL-INSTRUCTIONS-READ-BY-DEVICES';
const TRIAGE = { name: 'Triage', description: 'Sorts issues', instructions: SKILL_TEXT };
const quiet = { from: '22:00', to: '07:00', timezone: 'Europe/London' };

async function served() {
  const root = temporary(); const app = path.join(root, 'projects', 'App'); const lab = path.join(root, 'projects', 'Lab'); const hidden = path.join(root, 'projects', 'Hidden');
  for (const folder of [app, lab, hidden]) fs.mkdirSync(folder, { recursive: true }); const now = new Date('2026-12-15T12:00:00Z');
  const host: BotHost = {
    ready: () => true, held: () => null, deliver: async () => 'sent',
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args(info), cwd: '/bots/home', env: {}, stdin }), run: () => ({ done: new Promise(() => {}), stop: () => {} }),
    runner: () => null, memoryTitles: () => [], writeMemory: () => randomUUID(), notify: () => {}, notice: () => {}, changed: () => {}, usage: () => null,
    interruptChat: () => true, stopChat: () => {}, knownProject: (directory) => [app, lab, hidden].includes(directory),
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, list: () => [], add: async (fields) => ({ id: randomUUID(), ...fields, scope: ['**'], status: 'queued', verificationId: null, createdAt: now.toISOString() }) as Task, note: () => {}, open: async () => {}, changed: () => {} },
  };
  const service = new BotService(path.join(root, 'storage'), host, () => now);
  const ask = async (request: Record<string, unknown>) => await service.execute(request) as BotData & Partial<BotSaved>;
  await ask({ action: 'bot-team-add', directory: app, start: 'lead', engine: 'claude' });
  const scout = service.store.bots()[0];
  // A bot with a skill (a device reads its text), a picture, and a webhook routine whose secret must never be sent.
  const saved = await ask({ action: 'bot-save', bot: { name: 'Vera', title: 'Reviewer', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: app }, instructions: 'Review changes.', facts: ['Uses pnpm'], skills: [TRIAGE], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } } });
  const vera = saved.bots.find((bot) => bot.name === 'Vera')!;
  const hooked = await ask({ action: 'bot-routine-save', botId: vera.id, routine: { name: 'Incoming', instruction: 'Look at it.', trigger: { kind: 'webhook' }, target: 'fresh', paused: false } });
  const secret = hooked.secret!.secret; const hookRoutine = hooked.secret!.routineId;
  const hostRemote: RemoteHost = { sessions: () => [], running: () => [], write: () => {}, projects: () => [{ directory: app, name: 'App', open: true }, { directory: lab, name: 'Lab', open: false }],
    bots: () => remoteBots(service.data(), (id) => id), botSettings: (botId) => remoteBotSettings(service.data(), botId, (id) => id), botRuns: async (botId) => remoteBotRuns(await service.execute({ action: 'bot-runs', botId }) as never), botManage: (request) => runBotManage(service, request) };
  const server = new RemoteServer(path.join(root, 'remote'), hostRemote, 0, '', async () => 'sent'); cleanup.push(() => server.stop()); await server.setEnabled(true);
  const base = `http://127.0.0.1:${server.address}`;
  const device = async (kind: 'phone' | 'computer') => {
    const code = server.pair(kind).pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: kind, ...(kind === 'computer' ? { machineId: randomUUID() } : {}) }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const answer = async <T>(response: Response) => ({ status: response.status, text: '', body: await response.json().catch(() => ({})) as T & { error?: string } });
    return { manage: async (body: unknown) => answer<RemoteBotManaged>(await fetch(`${base}/api/bot-manage`, { method: 'POST', headers, body: JSON.stringify(body) })),
      settings: async (botId: string) => { const response = await fetch(`${base}/api/bot-settings?botId=${botId}`, { headers }); const text = await response.text(); return { status: response.status, text, body: JSON.parse(text) as RemoteBotSettings & { error?: string } }; },
      runs: async (botId: string) => answer<RemoteBotRun[]>(await fetch(`${base}/api/bot-runs?botId=${botId}`, { headers })), bots: async () => await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots };
  };
  const allow = (on = true) => server.setCanRun(server.status().devices.find((item) => item.name === 'phone')!.id, on);
  const view = (id: string) => service.data().bots.find((bot) => bot.id === id) as BotView;
  return { root, app, lab, hidden, service, scout, vera, secret, hookRoutine, server, device, allow, view, ask };
}

describe('changing bots from a phone: GET /api/bot-settings, GET /api/bot-runs, POST /api/bot-manage', () => {
  it('lets a watch-only phone read a bot’s settings, and refuses every change (403, before the request is read) with nothing changed', async () => {
    const { vera, scout, device, view, service } = await served(); const phone = await device('phone'); const before = JSON.stringify(service.data().bots); const key = (await phone.bots()).teams![0].key;
    const read = await phone.settings(vera.id); expect(read).toMatchObject({ status: 200, body: { name: 'Vera', title: 'Reviewer', permissions: 'edits', routineLevel: 'ask', runsPerDay: 24, minutesPerRun: 30, instructions: 'Review changes.', facts: ['Uses pnpm'], skills: [TRIAGE] } });
    const writes = [{ action: 'bot-update', botId: vera.id, name: 'Changed' }, { action: 'routine-save', botId: vera.id, name: 'x', instruction: 'y', target: 'fresh', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' } }, { action: 'routine-pause', botId: vera.id, routineId: randomUUID(), paused: true },
      { action: 'routine-delete', botId: vera.id, routineId: randomUUID() }, { action: 'learning', botId: vera.id, on: true }, { action: 'quiet-hours', quiet }, { action: 'skill-save', botId: vera.id, skill: { name: 'New', description: '', instructions: 'Steps.' } }, { action: 'skill-save', botId: vera.id, replaces: 'Triage', skill: { name: 'Triage', description: '', instructions: 'Changed.' } }, { action: 'skill-remove', botId: vera.id, name: 'Triage' }, { action: 'team-add', directory: '/anything', start: 'empty' }, { action: 'team-lead', team: key, botId: scout.id },
      { action: 'team-remove', team: key }, { action: 'bot-add', team: key, name: 'Nova' }, { action: 'bot-remove', botId: vera.id }, { action: 'undo', id: randomUUID() }, { action: 'bot-save', bot: {} }, 'nothing', { nonsense: true }];
    for (const body of writes) expect([JSON.stringify(body), (await phone.manage(body)).status]).toEqual([JSON.stringify(body), 403]);
    expect(JSON.stringify(service.data().bots)).toBe(before); expect(view(vera.id).name).toBe('Vera');
  });

  it('does each allowed action for a phone that may start and stop agents, and keeps what a phone cannot see (picture, folder, apps) and what it did not change (skills) as it was', async () => {
    const { vera, scout, device, view, allow, app, service } = await served(); const phone = await device('phone'); allow();
    const key = (await phone.bots()).teams!.find((team) => team.name === 'App')!.key;
    // Settings: name, role, agent and model, the levels, the day's limits, instructions and facts. The skills, the folder and the picture stay.
    const updated = await phone.manage({ action: 'bot-update', botId: vera.id, name: 'Verity', title: 'Lead reviewer', engine: 'codex', model: 'gpt-5.4', effort: 'xhigh', routineLevel: 'edits', runsPerDay: 5, minutesPerRun: 10, instructions: 'Review carefully.', facts: ['Uses npm', '  ', 'Ships Fridays'] });
    expect(updated).toMatchObject({ status: 200, body: { ok: true } }); const bot = view(vera.id);
    expect(bot).toMatchObject({ name: 'Verity', title: 'Lead reviewer', engine: { engine: 'codex', model: 'gpt-5.4', effort: 'xhigh' }, permissions: 'edits', routineLevel: 'edits', budgets: { runsPerDay: 5, minutesPerRun: 10 }, instructions: 'Review carefully.', facts: ['Uses npm', 'Ships Fridays'] });
    expect(bot.skills).toEqual([TRIAGE]); expect(bot.folder).toEqual({ kind: 'project', directory: app }); expect(bot.avatar).toEqual({ kind: 'initial', color: '#4f8cff' });
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, effort: null })).status).toBe(200);
    expect(view(vera.id).engine.effort).toBeUndefined();
    // The computer's own rules hold: a routine level above the bot's, a model that is none, a blank name.
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, routineLevel: 'full', confirmFull: true })).body.error).toContain('Routines cannot run with more permission');
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, model: 'not a model!' })).status).toBe(409); expect((await phone.manage({ action: 'bot-update', botId: vera.id, name: '   ' })).status).toBe(409);
    expect(view(vera.id).name).toBe('Verity');
    // Full access is asked for: refused without the person's confirmation, done with it, for either level.
    const full = await phone.manage({ action: 'bot-update', botId: vera.id, permissions: 'full' }); expect(full).toMatchObject({ status: 409, body: { error: expect.stringContaining('Full access') } }); expect(view(vera.id).permissions).toBe('edits');
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, permissions: 'full', confirmFull: true })).status).toBe(200); expect(view(vera.id).permissions).toBe('full');
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, routineLevel: 'full' })).status).toBe(409); expect((await phone.manage({ action: 'bot-update', botId: vera.id, routineLevel: 'full', confirmFull: true })).status).toBe(200);
    expect((await phone.manage({ action: 'bot-update', botId: vera.id, name: 'Vera again' })).status).toBe(200); expect(view(vera.id)).toMatchObject({ permissions: 'full', routineLevel: 'full' });
    // Routines: a schedule and a GitHub one, with Tell me; paused, edited, run history, deleted with Undo.
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, name: 'Morning check', instruction: 'Look at the project.', target: 'fresh', notify: 'always', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' } })).status).toBe(200);
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, name: 'On PRs', instruction: 'Review it.', target: 'task', trigger: { kind: 'github', repos: ['acme/app'], events: ['pr-opened'] } })).status).toBe(200);
    let settings = (await phone.settings(vera.id)).body; const morning = settings.routines.find((routine) => routine.name === 'Morning check')!; const prs = settings.routines.find((routine) => routine.name === 'On PRs')!;
    expect(morning).toMatchObject({ trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' }, notify: 'always', paused: false, target: 'fresh' }); expect(prs.trigger).toEqual({ kind: 'github', repos: ['acme/app'], events: ['pr-opened'] });
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, routineId: morning.id, name: 'Morning look', instruction: 'Look again.', target: 'fresh', notify: 'never', trigger: { kind: 'schedule', cron: '30 7 * * *', timezone: 'UTC' } })).status).toBe(200);
    expect((await phone.manage({ action: 'routine-pause', botId: vera.id, routineId: morning.id, paused: true })).status).toBe(200);
    expect((await phone.settings(vera.id)).body.routines.find((routine) => routine.id === morning.id)).toMatchObject({ name: 'Morning look', instruction: 'Look again.', notify: 'never', paused: true, trigger: { cron: '30 7 * * *' } });
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, name: 'Bad', instruction: 'x', target: 'fresh', trigger: { kind: 'schedule', cron: 'not a cron', timezone: 'UTC' } })).status).toBe(409);
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, name: 'Bad', instruction: 'x', target: 'fresh', trigger: { kind: 'github', repos: ['no-slash'], events: ['pr-opened'] } })).status).toBe(409);
    expect((await phone.runs(vera.id))).toMatchObject({ status: 200, body: [] });
    const removed = await phone.manage({ action: 'routine-delete', botId: vera.id, routineId: prs.id }); expect(removed.body.removal).toMatchObject({ bots: 0 }); expect(view(vera.id).routines.some((routine) => routine.id === prs.id)).toBe(false);
    expect((await phone.manage({ action: 'undo', id: removed.body.removal!.id })).status).toBe(200); expect(view(vera.id).routines.some((routine) => routine.id === prs.id)).toBe(true);
    // Learning, and quiet hours (a bots setting).
    expect((await phone.manage({ action: 'learning', botId: vera.id, on: true })).status).toBe(200); expect((await phone.settings(vera.id)).body.learning).toBe(true);
    expect((await phone.manage({ action: 'quiet-hours', quiet })).status).toBe(200); expect((await phone.bots()).quiet).toEqual(quiet); expect((await phone.manage({ action: 'quiet-hours', quiet: null })).status).toBe(200); expect((await phone.bots()).quiet).toBeUndefined();
    expect((await phone.manage({ action: 'quiet-hours', quiet: { from: '25:00', to: '07:00', timezone: 'UTC' } })).status).toBe(400);
    // Teams: a bot by role, a copy, the lead, a bot removed and brought back, a team removed and brought back.
    const nova = await phone.manage({ action: 'bot-add', team: key, name: 'Tess', role: 'tester' }); expect(nova.status).toBe(200); const tess = service.data().bots.find((item) => item.name === 'Tess')!; expect(tess).toMatchObject({ title: 'Tester' });
    // Vera works at Full access: a copy of her does too, so it is asked for as Full access is anywhere else (the same words), and nothing is made without it.
    const before = service.data().bots.length; const copy = await phone.manage({ action: 'bot-add', team: key, name: 'Vera again 2', copyOf: vera.id });
    expect(copy).toMatchObject({ status: 409, body: { error: expect.stringContaining('Full access') } }); expect(service.data().bots).toHaveLength(before);
    expect((await phone.manage({ action: 'bot-add', team: key, name: 'Vera again 2', copyOf: vera.id, confirmFull: true })).status).toBe(200); expect(view(service.data().bots.find((item) => item.name === 'Vera again 2')!.id)).toMatchObject({ permissions: 'full', routineLevel: 'full' }); expect(service.data().bots.find((item) => item.name === 'Vera again 2')!.skills).toHaveLength(1);
    expect((await phone.manage({ action: 'team-lead', team: key, botId: tess.id })).status).toBe(200); expect((await phone.bots()).teams!.find((team) => team.key === key)!.lead).toBe(tess.id);
    const gone = await phone.manage({ action: 'bot-remove', botId: tess.id, lead: scout.id }); expect(gone.body.removal).toMatchObject({ bots: 1 }); expect(service.data().bots.some((item) => item.id === tess.id)).toBe(false);
    expect((await phone.manage({ action: 'undo', id: gone.body.removal!.id })).status).toBe(200); expect(service.data().bots.some((item) => item.id === tess.id)).toBe(true);
    const team = await phone.manage({ action: 'team-remove', team: key }); expect(team.body.removal!.bots).toBeGreaterThan(1); expect(service.data().bots.filter((item) => item.folder.kind === 'project' && item.folder.directory === app)).toHaveLength(0);
    expect((await phone.manage({ action: 'undo', id: team.body.removal!.id })).status).toBe(200); expect(service.data().bots.filter((item) => item.folder.kind === 'project' && item.folder.directory === app).length).toBeGreaterThan(1);
  });

  it('reads, adds, edits and removes a bot’s skills for a phone that may start and stop agents (and a linked computer’s key), as the Bots page’s save would, and refuses the rest', async () => {
    const { vera, device, allow, view, app, secret, root } = await served(); const phone = await device('phone'); const computer = await device('computer'); allow();
    const names = () => view(vera.id).skills.map((skill) => skill.name); const before = JSON.stringify(view(vera.id)); const save = (skill: unknown, replaces?: string, who = phone) => who.manage({ action: 'skill-save', botId: vera.id, skill, ...(replaces !== undefined ? { replaces } : {}) });
    // Added: a new skill, as long as the 16 KB a request used to be (a 20,000-character skill), with the rest of the bot as it was.
    const long = { name: 'Long', description: 'Long steps', instructions: 'a'.repeat(20_000) }; expect(await save(long)).toMatchObject({ status: 200, body: { ok: true } }); expect(names()).toEqual(['Triage', 'Long']);
    const bot = view(vera.id); expect(bot.skills[1]).toEqual(long); expect(bot).toMatchObject({ name: 'Vera', instructions: 'Review changes.', facts: ['Uses pnpm'], permissions: 'edits', folder: { kind: 'project', directory: app }, avatar: { kind: 'initial', color: '#4f8cff' } }); expect(bot.routines).toHaveLength(1);
    // Read, whole, by the phone and by a watch-only phone alike.
    expect((await phone.settings(vera.id)).body.skills).toEqual([TRIAGE, long]);
    // Edited in place, and renamed (its place kept); the name is trimmed as the Bots page trims it.
    expect((await save({ name: ' Triage ', description: 'Sorts and labels', instructions: 'New steps.' }, 'Triage')).status).toBe(200); expect(view(vera.id).skills[0]).toEqual({ name: 'Triage', description: 'Sorts and labels', instructions: 'New steps.' });
    expect((await save({ name: 'Sorting', description: '', instructions: 'Steps.' }, 'Triage')).status).toBe(200); expect(names()).toEqual(['Sorting', 'Long']);
    // Refused in the computer's words: a name another skill has, a skill that is not there, and nothing changed by either.
    expect(await save({ name: 'Long', description: '', instructions: 'x' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('already has a skill of that name') } }); expect((await save({ name: 'Long', description: '', instructions: 'x' }, 'Sorting')).status).toBe(409);
    expect(await save({ name: 'Ghost', description: '', instructions: 'x' }, 'Nobody')).toMatchObject({ status: 409, body: { error: expect.stringContaining('no longer here') } }); expect((await phone.manage({ action: 'skill-remove', botId: vera.id, name: 'Nobody' })).status).toBe(409); expect(names()).toEqual(['Sorting', 'Long']);
    // The Bots page's limits: 20,000 characters of text, 500 of use, 80 of name, no field more (400 before anything is read of the bot).
    for (const bad of [{ ...long, instructions: 'a'.repeat(20_001) }, { ...long, name: 'N', description: 'd'.repeat(501) }, { ...long, name: 'n'.repeat(81) }, { name: 'N', description: '', instructions: '   ' }, { name: '  ', description: '', instructions: 'x' }, { name: 'N', description: '', instructions: 'x', folder: '/x' }, { name: 'N', description: '' }, 'text'])
      expect([JSON.stringify(bad).slice(0, 60), (await save(bad)).status]).toEqual([JSON.stringify(bad).slice(0, 60), 400]);
    expect((await phone.manage({ action: 'skill-save', botId: vera.id, skill: TRIAGE, replaces: '' })).status).toBe(400); expect((await phone.manage({ action: 'skill-save', botId: vera.id, skill: TRIAGE, extra: 1 })).status).toBe(400); expect((await phone.manage({ action: 'skill-remove', botId: vera.id })).status).toBe(400);
    // Up to 20 skills: the 20th is kept, the 21st refused, and an edit of one still goes through at 20.
    for (let at = 3; at <= 20; at++) expect((await save({ name: `Skill ${at}`, description: '', instructions: `Steps ${at}.` })).status).toBe(200); expect(view(vera.id).skills).toHaveLength(20);
    expect(await save({ name: 'One too many', description: '', instructions: 'x' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('up to 20 skills') } }); expect(view(vera.id).skills).toHaveLength(20);
    expect((await save({ name: 'Skill 20', description: 'edited', instructions: 'Steps.' }, 'Skill 20')).status).toBe(200);
    // Removed by name, and the rest stays; a linked computer's key does the same.
    expect((await phone.manage({ action: 'skill-remove', botId: vera.id, name: 'Long' })).status).toBe(200); expect(names()).not.toContain('Long'); expect(view(vera.id).skills).toHaveLength(19);
    expect((await save({ name: 'From a computer', description: '', instructions: 'Steps.' }, undefined, computer)).status).toBe(200); expect((await computer.manage({ action: 'skill-remove', botId: vera.id, name: 'From a computer' })).status).toBe(200); expect((await computer.settings(vera.id)).body.skills).toHaveLength(19);
    // Nothing else of the bot moved, and no secret, folder, picture or path is in anything a device was told of it.
    expect(JSON.parse(before)).toMatchObject({ folder: { directory: app } }); expect(view(vera.id)).toMatchObject({ name: 'Vera', instructions: 'Review changes.', permissions: 'edits', folder: { kind: 'project', directory: app } }); expect(view(vera.id).routines).toHaveLength(1);
    const told = (await phone.settings(vera.id)).text; for (const forbidden of [secret, app, root, 'data:image', 'bot-secrets', 'discord-secret']) expect(told).not.toContain(forbidden);
  });

  it('refuses a watch-only phone adding, editing or removing a skill (403, before the request is read), and lets it read the skills’ text', async () => {
    const { vera, device, view, allow, server } = await served(); const phone = await device('phone'); const before = JSON.stringify(view(vera.id));
    expect((await phone.settings(vera.id)).body.skills).toEqual([TRIAGE]);
    const writes = [{ action: 'skill-save', botId: vera.id, skill: { name: 'New', description: '', instructions: 'Steps.' } }, { action: 'skill-save', botId: vera.id, replaces: 'Triage', skill: { name: 'Triage', description: '', instructions: 'Changed.' } }, { action: 'skill-remove', botId: vera.id, name: 'Triage' },
      { action: 'skill-save', botId: vera.id, skill: { name: 'New', description: '', instructions: 'a'.repeat(30_000) } }, { action: 'skill-save' }];
    for (const body of writes) expect([JSON.stringify(body).slice(0, 60), (await phone.manage(body)).status]).toEqual([JSON.stringify(body).slice(0, 60), 403]);
    expect(JSON.stringify(view(vera.id))).toBe(before);
    // Made watch-only after it could: the same.
    allow(); expect((await phone.manage(writes[0])).status).toBe(200); server.setCanRun(server.status().devices.find((item) => item.name === 'phone')!.id, false); expect((await phone.manage(writes[2])).status).toBe(403); expect(view(vera.id).skills.map((skill) => skill.name)).toEqual(['Triage', 'New']);
  });

  it('sends a device no run’s usage or cost, in its chat or on its own', async () => {
    const { vera, device, service, allow } = await served(); const phone = await device('phone'); const computer = await device('computer'); allow(); const host = (service as unknown as { host: BotHost }).host;
    const routine = { name: 'Look', instruction: 'Look.', target: 'chat', paused: false, trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' } }; const saved = await service.execute({ action: 'bot-routine-save', botId: vera.id, routine }) as BotData; await service.execute({ action: 'bot-run-now', botId: vera.id, routineId: saved.bots.find((bot) => bot.id === vera.id)!.routines.at(-1)!.id });
    host.usage = () => ({ usageBetween: (_session, stretches) => stretches.map(() => ({ input: 1, output: 2, costUsd: 3 })), usageOf: () => new Map(), dayCosts: () => [], price: () => null });
    expect((await service.execute({ action: 'bot-runs', botId: vera.id }) as unknown as { usage?: object }[])[0].usage).toEqual({ input: 1, output: 2, costUsd: 3 });
    for (const who of [phone, computer]) { const [run] = (await who.runs(vera.id)).body; expect(Object.keys(run).sort()).toEqual(['at', 'id', 'note', 'result', 'routineId', 'startedAt', 'trigger', 'where']); }
  });

  it('tells a device the skills its bot offers, each in full, and nothing of one it has none of', () => {
    const data = { bots: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Vera', title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: '', facts: [], skills: [TRIAGE], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, routines: [] }], teams: [] } as unknown as BotData;
    const offer = { routineId: '22222222-2222-4222-8222-222222222222', routine: 'Morning check', skill: { name: 'Morning check', description: 'How ops does it.', instructions: 'Check the board.' } };
    expect(remoteBotSettings(data, data.bots[0].id, (id) => id, [offer]).offered).toEqual([offer]); expect(remoteBotSettings(data, data.bots[0].id, (id) => id, [offer]).skills).toEqual([TRIAGE]);
    expect(remoteBotSettings(data, data.bots[0].id, (id) => id)).not.toHaveProperty('offered');
  });

  it('adds a team only for a folder from the computer’s own list (GET /api/projects), and a team “like” another by its key', async () => {
    const { device, allow, lab, hidden, app, root, service } = await served(); const phone = await device('phone'); allow(); const key = (await phone.bots()).teams!.find((team) => team.name === 'App')!.key;
    // Not on the list: a project the computer knows but does not list, a path it has never heard of, a relative path, a `..`, a key in place of a folder.
    for (const bad of [hidden, path.join(root, 'elsewhere'), 'Lab', path.join(lab, '..', 'Hidden'), key, '']) { const answer = await phone.manage({ action: 'team-add', directory: bad, start: 'empty' }); expect([bad, answer.status]).toEqual([bad, 400]); }
    expect(service.data().teams ?? []).toEqual([expect.objectContaining({ directory: app })]);
    // A team with a bot at Full access is copied at Full access: asked for first, and nothing is made without it.
    const vera = service.data().bots.find((bot) => bot.name === 'Vera')!; expect((await phone.manage({ action: 'bot-update', botId: vera.id, permissions: 'full', confirmFull: true })).status).toBe(200);
    expect((await phone.manage({ action: 'team-add', directory: lab, start: { like: key } }))).toMatchObject({ status: 409, body: { error: expect.stringContaining('Full access') } }); expect(service.data().teams ?? []).toEqual([expect.objectContaining({ directory: app })]);
    expect((await phone.manage({ action: 'team-add', directory: lab, start: { like: key }, confirmFull: true })).status).toBe(200);
    expect(service.data().bots.filter((bot) => bot.folder.kind === 'project' && bot.folder.directory === lab).map((bot) => bot.title).sort()).toEqual(service.data().bots.filter((bot) => bot.folder.kind === 'project' && bot.folder.directory === app).map((bot) => bot.title).sort());
    // A team to copy is named by its key, never a folder.
    expect((await phone.manage({ action: 'team-add', directory: lab, start: { like: app } })).status).toBe(400); expect((await phone.manage({ action: 'team-add', directory: lab, start: { like: 't00000000000000000000' } })).status).toBe(409);
    expect((await phone.manage({ action: 'bot-add', team: 't00000000000000000000', name: 'X' })).body.error).toBe('This team is no longer on the computer. Refresh the list.'); expect((await phone.manage({ action: 'bot-add', team: 'own', name: 'X' })).status).toBe(400);
  });

  it('leaves webhook routines to the computer, and never sends a secret, a folder or a picture in anything it answers (a skill’s text is sent: the owner’s decision of 2026-12-19)', async () => {
    const { vera, device, allow, secret, hookRoutine, app, root, view, scout } = await served(); const phone = await device('phone'); allow();
    // A webhook routine cannot be made or edited from a phone (400 by the allowlist; 409 for the existing one), but it can be paused and deleted with Undo.
    expect((await phone.manage({ action: 'routine-save', botId: vera.id, name: 'Hook', instruction: 'x', target: 'fresh', trigger: { kind: 'webhook' } })).status).toBe(400);
    const edit = await phone.manage({ action: 'routine-save', botId: vera.id, routineId: hookRoutine, name: 'Hook', instruction: 'x', target: 'fresh', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' } }); expect(edit).toMatchObject({ status: 409, body: { error: expect.stringContaining('on the computer') } });
    expect((await phone.manage({ action: 'routine-pause', botId: vera.id, routineId: hookRoutine, paused: true })).status).toBe(200); expect(view(vera.id).routines.find((routine) => routine.id === hookRoutine)).toMatchObject({ paused: true, trigger: { kind: 'webhook' } });
    const everything: string[] = []; const read = async (promise: Promise<{ text?: string; body: unknown }>) => { const answer = await promise; everything.push(answer.text || JSON.stringify(answer.body)); return answer; };
    await read(phone.settings(vera.id)); await read(phone.runs(vera.id)); await read(phone.manage({ action: 'bot-update', botId: vera.id, facts: ['x'] })); await read(phone.manage({ action: 'learning', botId: vera.id, on: false })); everything.push(JSON.stringify(await phone.bots()));
    const removed = await read(phone.manage({ action: 'routine-delete', botId: vera.id, routineId: hookRoutine })); await read(phone.manage({ action: 'undo', id: (removed.body as RemoteBotManaged).removal!.id })); await read(phone.manage({ action: 'bot-remove', botId: scout.id })); await read(phone.manage({ action: 'bot-update', botId: 'nope' }));
    const joined = everything.join('\n'); for (const forbidden of [secret, app, path.dirname(app), root, 'data:image', 'bot-secrets', 'discord-secret']) expect(joined).not.toContain(forbidden);
    expect(JSON.parse(everything[0])).not.toHaveProperty('webhook'); expect(JSON.parse(everything[0]).skills).toEqual([TRIAGE]); expect(joined).toContain(SKILL_TEXT);
  });

  it('refuses an action that is not on the list, however well formed, for a device that may start agents', async () => {
    const { vera, device, allow, hookRoutine, view } = await served(); const phone = await device('phone'); allow(); const before = JSON.stringify(view(vera.id));
    const refused = [{ action: 'bot-save', bot: {} }, { action: 'bot-delete', id: vera.id }, { action: 'bot-routine-secret', botId: vera.id, routineId: hookRoutine }, { action: 'bot-webhook-secret', botId: vera.id }, { action: 'bot-webhook-test', botId: vera.id }, { action: 'bot-records-reset', file: 'teams' },
      { action: 'bot-skill-save', botId: vera.id, routineId: hookRoutine, skill: { name: 'x', description: '', instructions: 'y' } }, { action: 'skill-approve', botId: vera.id, routineId: hookRoutine, skill: { name: 'x', description: '', instructions: 'y' } }, { action: 'bot-routine-save', botId: vera.id }, { action: 'bot-stop', id: vera.id }];
    for (const body of refused) expect([body.action, (await phone.manage(body)).status]).toEqual([body.action, 400]);
    // An extra field on an allowed one (a folder, a web address, a skill) is refused too: the schemas are strict.
    for (const extra of [{ directory: '/x' }, { webhook: { url: 'https://x.test' } }, { skills: [] }, { discord: null }, { avatar: { kind: 'image', data: 'x' } }]) expect((await phone.manage({ action: 'bot-update', botId: vera.id, ...extra })).status).toBe(400);
    expect(JSON.stringify(view(vera.id))).toBe(before);
  });

  it('is refused (403) for a phone made watch-only after its request began, and is open to a linked computer’s key, which may always start agents', async () => {
    const { vera, device, allow, server, view } = await served(); const computer = await device('computer');
    expect((await computer.manage({ action: 'bot-update', botId: vera.id, title: 'From a computer' })).status).toBe(200); expect(view(vera.id).title).toBe('From a computer'); expect((await computer.settings(vera.id)).body.title).toBe('From a computer');
    const phone = await device('phone'); allow(); expect((await phone.manage({ action: 'learning', botId: vera.id, on: true })).status).toBe(200);
    server.setCanRun(server.status().devices.find((item) => item.name === 'phone')!.id, false); expect((await phone.manage({ action: 'learning', botId: vera.id, on: false })).status).toBe(403); expect(view(vera.id).learning?.on).toBe(true);
  });

  it('says so when the computer cannot show or change its bots, and when a bot is gone', async () => {
    const root = temporary(); const bare = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} }, 0, '', async () => 'sent'); cleanup.push(() => bare.stop()); await bare.setEnabled(true);
    const code = bare.pair('phone').pairing!.code; const { token } = await (await fetch(`http://127.0.0.1:${bare.address}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'p' }) })).json() as { token: string }; bare.setCanRun(bare.status().devices[0].id, true);
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }; const base = `http://127.0.0.1:${bare.address}`;
    expect((await fetch(`${base}/api/bot-settings?botId=${randomUUID()}`, { headers })).status).toBe(409); expect((await fetch(`${base}/api/bot-manage`, { method: 'POST', headers, body: JSON.stringify({ action: 'learning', botId: randomUUID(), on: true }) })).status).toBe(409);
    expect((await fetch(`${base}/api/bot-settings?botId=nope`, { headers })).status).toBe(400);
    const { device, allow } = await served(); const phone = await device('phone'); allow(); expect((await phone.settings(randomUUID())).status).toBe(409); expect((await phone.manage({ action: 'learning', botId: randomUUID(), on: true })).status).toBe(409);
  });
});
