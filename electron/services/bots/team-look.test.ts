import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotData, BotInput } from '../../../shared/bots';
import { localTime } from '../../../shared/bot-team-look';
import type { EngineInfo } from '../../../shared/ipc';
import { ALLOWANCE_ROOM, MAX_PROMPT } from './fresh';
import { BotService, type BotHost } from './service';

/** What a team's bots are doing (docs/bots.md, sections 19.2 and 21.4): for Discord's `team`, and for the team's lead. */
const roots: string[] = []; afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
type Now = ReturnType<NonNullable<BotHost['chatNow']>>;
async function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-team-look-'))); roots.push(root); const project = path.join(root, 'App'); const other = path.join(root, 'Other'); fs.mkdirSync(project); fs.mkdirSync(other);
  const clock = { now: new Date('2027-01-02T13:00:00Z') }; const chats = new Map<string, Partial<Now>>(); const inDiscord = new Map<string, number>();
  const host: BotHost = {
    ready: () => true, held: () => null, deliver: async () => 'sent',
    chatNow: (id) => ({ working: false, waiting: false, queued: 0, ...chats.get(id) }),
    discord: { alert: () => false, result: () => false, handoff: () => false, channelOf: () => ({ channel: null, note: null }), summary: () => ({ state: 'off', server: null }), botsChanged: () => {}, waiting: (id) => inDiscord.get(id) ?? 0 },
    prepare: async (_bot, args, stdin) => ({ file: 'claude', args: args({ engine: 'claude', available: true } as EngineInfo), cwd: root, env: {}, stdin }),
    run: () => ({ done: new Promise(() => {}), stop: () => {} }), runner: () => null, memoryTitles: () => [], writeMemory: () => {}, notify: () => {}, notice: () => {}, changed: () => {}, usage: () => null, knownProject: () => true,
    tasks: { channelsFull: () => false, channelRunning: () => false, task: () => undefined, list: () => [], add: async () => { throw new Error('no task'); }, note: () => {}, open: async () => {}, changed: () => {} },
  };
  const service = new BotService(path.join(root, 'storage'), host, () => clock.now);
  const input = (name: string, more: Partial<BotInput> = {}): BotInput => ({ name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: project }, instructions: '', facts: [], skills: [], apps: [], permissions: 'edits', routineLevel: 'ask', budgets: { minutesPerRun: 15, runsPerDay: 20 }, ...more });
  const make = async (name: string, more: Partial<BotInput> = {}, channels = false) => (await service.execute({ action: 'bot-save', bot: input(name, more), channels }) as BotData).bots.find((bot) => bot.name === name)!;
  const scout = await make('Scout', {}, true); const bram = await make('Bram', { title: 'Builder' }, true); const tess = await make('Tess');
  const lead = (botId: string | null, directory = project) => service.execute({ action: 'bot-team-lead', directory, botId }); await lead(scout.id);
  const message = (to: string, text: string, apart = false) => service.messageFromChannel(project, to, { sessionId: 'session-1', channel: 1, title: 'Ward', ...(apart ? { apart: true } : {}) }, text);
  const end = (bot: { chatSessionId: string }, text: string) => { service.chatEvent(bot.chatSessionId, 'assistant', false, text); service.chatEvent(bot.chatSessionId, 'done'); };
  const mates = () => service.teammates(scout.chatSessionId); const mate = (name: string) => mates().find((item) => item.name === name)!;
  return { service, host, project, other, clock, chats, inDiscord, input, make, scout, bram, tess, lead, message, end, mates, mate };
}

describe('Discord’s team', () => {
  it('has a line for each bot of that bot’s team, and of no other', async () => {
    const env = await setup(); await env.make('Elsewhere', { folder: { kind: 'project', directory: env.other } }); const solo = await env.make('Solo', { folder: { kind: 'own' } });
    const lines = env.service.discordTeamStatus(env.tess.id).split('\n'); expect(lines).toEqual(['The App team:', '**Scout** (Team lead) is idle. Nothing has run yet.', '**Bram** (Builder) is idle. Nothing has run yet.', '**Tess** is idle. Nothing has run yet.']);
    expect(env.service.discordTeamStatus(solo.id)).toBe('**Solo** works in a folder of its own, so it is in no team.'); expect(() => env.service.discordTeamStatus('gone')).toThrow();
    // Only the last part of the project's folder, as everywhere in Discord.
    expect(lines.join('\n')).not.toContain(path.dirname(env.project));
  });
  it('names what a bot works on and since when, counts what waits for it wherever it waits, and says how its last run ended', async () => {
    const env = await setup(); env.message('Bram', 'One'); await flush(); const started = localTime('2027-01-02T13:00:00Z'); env.clock.now = new Date('2027-01-02T13:20:00Z'); env.message('Bram', 'Two'); await flush();
    env.chats.set(env.bram.chatSessionId, { working: true, queued: 1 }); env.inDiscord.set(env.bram.id, 1); const line = () => env.service.discordTeamStatus(env.bram.id).split('\n')[2];
    expect(line()).toBe(`**Bram** (Builder) is working on a message from CH1 (Ward) since ${started}. 3 requests wait. Nothing has run yet.`);
    env.chats.set(env.bram.chatSessionId, { working: true, waiting: true }); expect(line()).toContain('is waiting for an approval in a message from CH1 (Ward) since');
    env.chats.clear(); env.inDiscord.clear(); env.end(env.bram, 'Done.'); await flush(); expect(line()).toContain(`Last: a message from CH1 (Ward), done (${localTime('2027-01-02T13:20:00Z')}).`);
  });
  it('knows a turn that is no run: the person’s own in its chat, or one from Discord', async () => {
    const env = await setup(); const at = '2027-01-02T12:30:00.000Z'; env.chats.set(env.bram.chatSessionId, { working: true, turn: { at, head: '[Discord · Kim]' } }); env.chats.set(env.tess.chatSessionId, { working: true });
    const text = env.service.discordTeamStatus(env.bram.id); expect(text).toContain(`**Bram** (Builder) is working on a message from Discord since ${localTime(at)}.`); expect(text).toContain('**Tess** is working. Nothing');
  });
  it('says a task routine’s work from its channel, and what waits there; its run, recorded as done once the channel opened, is not the last one yet', async () => {
    const env = await setup(); const { service, bram } = env; const saved = await service.execute({ action: 'bot-routine-save', botId: bram.id, routine: { name: 'Board', instruction: 'Do it.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'task', paused: false } }) as BotData; const routine = saved.bots.find((bot) => bot.id === bram.id)!.routines[0];
    const [taskId, sessionId, before, now] = ['a', 'b', 'c', 'd'].map((letter) => `${letter.repeat(8)}-${letter.repeat(4)}-4${letter.repeat(3)}-8${letter.repeat(3)}-${letter.repeat(12)}`); const at = '2027-01-02T12:00:00.000Z'; const earlier = '2027-01-01T12:00:00.000Z';
    service.store.putRun({ id: before, botId: bram.id, routineId: routine.id, trigger: 'schedule', at: earlier, endedAt: earlier, where: 'task', result: 'failed', note: 'n' }); service.store.putRun({ id: now, botId: bram.id, routineId: routine.id, trigger: 'schedule', at, endedAt: at, where: 'task', result: 'done', note: 'n', taskId, sessionId });
    service.store.changeRoutine(bram.id, routine.id, (current) => ({ ...current, active: { taskId, sessionId } })); let status = 'active'; Object.assign(env.host.tasks, { channelRunning: () => true, task: () => ({ id: taskId, status }) }); const line = () => service.discordTeamStatus(bram.id).split('\n')[2];
    expect(line()).toBe(`**Bram** (Builder) is working on Board since ${localTime(at)}. Last: Board, failed (${localTime(earlier)}).`); env.chats.set(sessionId, { working: true, waiting: true }); expect(line()).toContain('is waiting for an approval in Board since');
    status = 'done'; expect(line()).toBe(`**Bram** (Builder) is idle. Last: Board, done (${localTime(at)}).`);
  });
  it('says a pause, whoever pressed it, and what still goes on under Pause all', async () => {
    const env = await setup(); await env.service.execute({ action: 'bot-pause', id: env.tess.id, paused: true }); expect(env.service.discordTeamStatus(env.bram.id)).toContain('**Tess** is paused.');
    await env.service.execute({ action: 'bot-pause-all', paused: true }); env.chats.set(env.bram.chatSessionId, { working: true }); const text = env.service.discordTeamStatus(env.bram.id);
    expect(text).toContain('**Scout** (Team lead) is paused, as every bot is.'); expect(text).toContain('**Bram** (Builder) is working (paused, as every bot is).'); expect(text).toContain('**Tess** is paused.');
  });
});

describe('the lead’s look at its team', () => {
  it('is the lead’s alone, in its own chat, and only while it leads', async () => {
    const env = await setup(); const { service, scout, bram } = env;
    expect(service.leads(scout.chatSessionId)).toBe(true); expect(env.mates().map((item) => item.name)).toEqual(['Bram', 'Tess']);
    for (const chat of [bram.chatSessionId, 'session-1', '']) { expect(service.leads(chat)).toBe(false); expect(() => service.teammates(chat)).toThrow(/leads a team/); expect(() => service.teammate(chat, 'Tess')).toThrow(/leads a team/); }
    await env.lead(bram.id); expect(service.leads(scout.chatSessionId)).toBe(false); expect(() => env.mates()).toThrow(/leads a team/); expect(service.teammates(bram.chatSessionId).map((item) => item.name)).toEqual(['Scout', 'Tess']);
    await env.lead(null); expect(service.leads(bram.chatSessionId)).toBe(false);
  });
  it('follows a bot that moves: out of the team it is gone, and a lead that moved leads nobody', async () => {
    const env = await setup(); await env.service.execute({ action: 'bot-save', bot: { ...env.input('Bram', { folder: { kind: 'project', directory: env.other } }), id: env.bram.id } });
    expect(env.mates().map((item) => item.name)).toEqual(['Tess']); expect(() => env.service.teammate(env.scout.chatSessionId, 'Bram')).toThrow(/no bot of that name/);
    await env.service.execute({ action: 'bot-save', bot: { ...env.input('Scout', { folder: { kind: 'project', directory: env.other } }), id: env.scout.id } }); expect(env.service.leads(env.scout.chatSessionId)).toBe(false);
  });
  it('reads a teammate whether or not it takes messages from channels, but not itself', async () => {
    const env = await setup(); expect(env.service.teammate(env.scout.chatSessionId, ' tess ')).toMatchObject({ name: 'Tess', bot: { id: env.tess.id } }); expect(() => env.service.teammate(env.scout.chatSessionId, 'Scout')).toThrow(/no bot of that name/);
  });
  it('is no way round a bot’s own choice for an agent in a channel, nor for an assistant outside Trace', async () => {
    const env = await setup(); env.message('Scout', 'How is the team?'); await flush();
    expect(env.mate('Tess')).toMatchObject({ state: 'idle' }); expect(env.service.teammate(env.scout.chatSessionId, 'Bram').name).toBe('Bram'); expect(() => env.service.teammate(env.scout.chatSessionId, 'Tess')).toThrow(/has not let agents message it/);
    env.end(env.scout, 'Fine.'); await flush(); expect(env.service.teammate(env.scout.chatSessionId, 'Tess').name).toBe('Tess');
    env.message('Scout', 'And now?', true); await flush(); expect(() => env.mates()).toThrow(/assistant outside Trace/); expect(() => env.service.teammate(env.scout.chatSessionId, 'Bram')).toThrow(/assistant outside Trace/);
  });
  it('counts what it read as another bot’s words: a lesson from that run waits for the person', async () => {
    for (const reads of [false, true]) {
      const env = await setup(); const saved = await env.service.execute({ action: 'bot-routine-save', botId: env.scout.id, routine: { name: 'Look', instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'chat', paused: false } }) as BotData; const routine = saved.bots.find((bot) => bot.id === env.scout.id)!.routines[0];
      await env.service.execute({ action: 'bot-run-now', botId: env.scout.id, routineId: routine.id }); await flush(); env.mates(); if (reads) env.service.teammate(env.scout.chatSessionId, 'Bram');
      env.end(env.scout, 'Looked.\n\nLesson: Ask Bram first.'); await flush(); expect(env.service.data().bots.find((bot) => bot.id === env.scout.id)!.learning?.pending ?? 0, String(reads)).toBe(reads ? 1 : 0);
    }
  });
  it('is in the prompt together with the lead’s lessons, which give way to it where the prompt is nearly full', async () => {
    const env = await setup(); const { service } = env; const notes: { id: string; title: string }[] = []; Object.assign(env.host, { memoryTitles: () => notes, writeMemory: (_key: string, title: string) => { const id = randomUUID(); notes.unshift({ id, title }); return id; } });
    const saved = await service.execute({ action: 'bot-routine-save', botId: env.scout.id, routine: { name: 'Look', instruction: 'Look.', trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' }, target: 'chat', paused: false } }) as BotData; await service.execute({ action: 'bot-run-now', botId: env.scout.id, routineId: saved.bots.find((bot) => bot.id === env.scout.id)!.routines[0].id }); await flush();
    env.end(env.scout, 'Looked.\n\nLesson: Name the branch.'); await flush(); const prompt = (tools: boolean) => service.promptFor(service.store.bot(env.scout.id), tools); const both = prompt(true); expect(both).toContain('- Name the branch.'); expect(both).toContain('list_bots');
    // Room for the lesson without the lead's words, and none with them.
    const look = both.length - prompt(false).length; const filled = MAX_PROMPT - ALLOWANCE_ROOM - prompt(false).length - Math.floor(look / 2); service.store.change(env.scout.id, (bot) => ({ ...bot, instructions: 'i'.repeat(filled - 'Your instructions:\n\n\n'.length) }));
    expect(prompt(false)).toContain('- Name the branch.'); expect(prompt(true)).not.toContain('- Name the branch.'); expect(prompt(true)).toContain('list_bots'); expect(prompt(true).length).toBeLessThanOrEqual(MAX_PROMPT);
  });
  it('comes and goes with the lead: its chat starts again, as the tools are listed when a chat starts, and only its prompt names them', async () => {
    const env = await setup(); const { service } = env; const stamp = (id: string) => service.launchStamp(service.store.bot(id)); const [scout, bram, tess] = [env.scout.id, env.bram.id, env.tess.id].map(stamp);
    expect(scout).not.toBe(bram); expect(bram).toBe(tess); expect(service.promptFor(service.store.bot(env.scout.id), true)).toContain('list_bots'); expect(service.promptFor(service.store.bot(env.scout.id))).not.toContain('list_bots'); expect(service.promptFor(service.store.bot(env.bram.id), true)).not.toContain('list_bots');
    await env.lead(env.bram.id); expect(stamp(env.scout.id)).toBe(bram); expect(stamp(env.bram.id)).toBe(scout);
  });
});
