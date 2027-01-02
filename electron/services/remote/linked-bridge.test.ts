import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RemoteBotAction } from '../../../shared/remote';
import type { PhoneSettings } from '../../../shared/phone-settings';
import { RemoteServer, type RemoteHost } from './remote-server';
import { LinkedComputers } from './linked-computers';

/** What a linked computer's tab asks of another computer's phone routes (usage, tasks, memory, bots, a bot's chat, a picture of an app, settings), through the real routes of a real remote. */
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
beforeEach(() => { LinkedComputers.loopback = true; });
const temporary = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-bridge-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const PC = '11111111-1111-4111-8111-111111111111'; const MAC = '22222222-2222-4222-8222-222222222222';
const BOT = '33333333-3333-4333-8333-333333333333'; const ROUTINE = '44444444-4444-4444-8444-444444444444'; const TASK = '55555555-5555-4555-8555-555555555555';

async function linked() {
  const host: RemoteHost = { sessions: () => [{ id: 'pc-1', title: 'Claude Code', engine: 'claude', directory: '/work/site' }], running: () => [{ sessionId: 'pc-1', runId: 'run-1', pid: 1, cwd: '/p', engine: 'claude', cols: 100, rows: 30 }], resize: () => {}, write: () => {} };
  const server = new RemoteServer(temporary(), host, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
  server.identity = { id: PC, name: 'Obsidian-Halo' }; await server.setEnabled(true);
  const mac = new LinkedComputers(temporary(), () => ({ id: MAC, name: 'MacBook' }), () => [{ id: PC, name: 'Obsidian-Halo', url: `http://127.0.0.1:${server.address}/` }], () => {}, { output: () => {}, resize: () => {}, changed: () => {} });
  cleanup.push(() => mac.stop()); await mac.link(PC, server.pair('computer').pairing!.code);
  const fetcher = mac as unknown as { fetcher: typeof fetch }; const real = fetcher.fetcher;
  /** What the other computer's Trace answers from now on, in place of its real routes: an older Trace, or a newer one that sends something else. */
  const answer = (status: number, body: unknown) => { fetcher.fetcher = async () => new Response(JSON.stringify(body), { status }); };
  return { host, server, mac, answer, restore: () => { fetcher.fetcher = real; } };
}
const OLD = { error: 'Not found.' };

describe('a linked computer’s tab reads and changes what its phones’ screens use', () => {
  it('reads its usage, checked and cut, and says an older Trace needs updating', async () => {
    const { host, mac, answer } = await linked();
    host.usage = async () => ({ today: { day: '2026-12-19', claude: 1500, codex: 500, cost: 1.5, complete: true, others: [{ machine: 'MacBook', tokens: 70, cost: null }] }, limits: [{ engine: 'claude', account: 'Default', windows: [{ label: 'Session', usedPercent: 40, resets: null }], plan: 'Max', checkedAt: '2026-12-19T09:00:00.000Z', error: 'e'.repeat(2000) }], budget: { dailyTokens: 10000, dailyCost: 0, limitWarning: 90 } } as never);
    const usage = await mac.usage(PC);
    expect(usage).toMatchObject({ day: '2026-12-19', tokens: { claude: 1500, codex: 500 }, cost: 1.5, others: [{ machine: 'MacBook', tokens: 70, cost: null }], budget: { tokens: 10000, dollars: null, warnAt: 0.9 } });
    expect(usage.limits[0].windows).toEqual([{ label: 'Session', usedPercent: 40, resets: null }]); expect(usage.limits[0].error).toHaveLength(400);
    answer(200, { day: 'x', tokens: { claude: -5, codex: 'many' } }); await expect(mac.usage(PC)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent a usage reading Trace could not read.' });
    answer(404, OLD); await expect(mac.usage(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to see its usage from here.' });
  });

  it('reads its tasks board and moves a card, and passes its refusal on in its own words', async () => {
    const { host, mac, answer } = await linked(); const moved: string[] = [];
    host.sessions = () => [{ id: 'pc-1', title: 'Claude Code', engine: 'claude' }];
    host.tasks = () => [{ id: TASK, title: 'Fix the build', status: 'review', sessionId: 'pc-1', scope: ['src/**'], createdAt: '2026-12-19T08:00:00.000Z', sentAt: null }, { id: 'bad' }] as never;
    host.taskStatus = async (id, status) => { moved.push(`${id}:${status}`); };
    const tasks = await mac.tasks(PC);
    // The card that is not one is left out, not the board.
    expect(tasks).toEqual([{ id: TASK, title: 'Fix the build', status: 'review', sessionId: 'pc-1', channel: 1, files: ['src/**'], updatedAt: '2026-12-19T08:00:00.000Z' }]);
    await mac.moveTask(PC, TASK, 'done'); expect(moved).toEqual([`${TASK}:done`]);
    await expect(mac.moveTask(PC, '66666666-6666-4666-8666-666666666666', 'done')).rejects.toMatchObject({ message: 'Unknown task.' });
    answer(404, OLD); await expect(mac.moveTask(PC, TASK, 'done')).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to move its tasks from here.' });
    await expect(mac.tasks(PC)).rejects.toMatchObject({ code: 'LINK_OLD' });
    answer(200, { nope: true }); await expect(mac.tasks(PC)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent a task list Trace could not read.' });
  });

  it('reads its handoff notes and leaves one, and says what it refuses in its own words', async () => {
    const { host, mac, answer } = await linked(); const written: string[] = [];
    host.memoryProjects = () => [{ project: 'p1', directory: '/work/app' }]; host.memoryNotes = () => [{ id: 'n1', title: 'Notes', author: 'claude', createdAt: '2026-12-19T08:00:00.000Z', content: 'c'.repeat(30000) }] as never;
    host.writeMemory = (project, title, content) => { written.push(`${project}|${title}|${content}`); };
    const memory = await mac.memory(PC); expect(memory).toMatchObject([{ project: 'p1', name: 'app', notes: [{ id: 'n1', title: 'Notes', author: 'claude' }] }]); expect(memory[0].notes[0].content).toHaveLength(20000);
    await mac.handoff(PC, 'p1', 'Hand over', 'Read the diff.'); expect(written).toEqual(['p1|Hand over|Read the diff.']);
    await expect(mac.handoff(PC, 'p1', 'Again', 'Too soon.')).rejects.toMatchObject({ message: 'A handoff was just saved from here. Wait a few seconds before saving another.' });
    await expect(mac.handoff(PC, 'other', 'No', 'No.')).rejects.toMatchObject({ message: 'Unknown project.' });
    answer(404, OLD); await expect(mac.memory(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to read its memory from here.' }); await expect(mac.handoff(PC, 'p1', 'a', 'b')).rejects.toMatchObject({ code: 'LINK_OLD' });
  });

  it('reads its bots with their runs, routines and lessons, and acts on them', async () => {
    const { host, mac, answer } = await linked(); const done: RemoteBotAction[] = [];
    host.bots = () => ({ pausedAll: false, teams: [{ key: 'tabcdefabcdefabcdefab', name: 'app', paused: false, lead: BOT }], bots: [{ id: BOT, name: 'Scout', title: 'Lead', avatar: { initial: 'S', color: '#fff' }, agent: 'Claude Code', state: 'idle', paused: false, lastRun: { at: '2026-12-19T08:00:00.000Z', result: 'done', note: 'ok' }, nextAt: '2026-12-20T08:00:00.000Z', chatSessionId: 's', routines: [{ id: ROUTINE, name: 'Morning', trigger: 'Every day', paused: false }],
      teamKey: 'tabcdefabcdefabcdefab', doing: 'Ready', needs: 1, waiting: [{ kind: 'lesson', id: ROUTINE, routine: 'Morning', at: '2026-12-19T08:00:00.000Z', text: 'l'.repeat(3000) }], learned: [{ kind: 'lesson', status: 'pending', routine: 'Morning', at: '2026-12-19T08:00:00.000Z', text: 'Keep it short.' }] }] } as never);
    host.botAction = async (action) => { done.push(action); return action.action === 'pause' ? 'Scout paused.' : undefined; };
    const teams = await mac.botTeams(PC); const bot = teams.teams[0].bots[0];
    expect(bot).toMatchObject({ id: BOT, name: 'Scout', state: 'idle', agent: 'Claude Code', doing: 'Ready', needs: 1, routines: [{ id: ROUTINE, name: 'Morning', trigger: 'Every day', paused: false }], lastRun: { result: 'done' }, nextAt: '2026-12-20T08:00:00.000Z' });
    expect(bot.waiting![0].text).toHaveLength(1000); expect(bot.learned![0]).toMatchObject({ kind: 'lesson', status: 'pending', text: 'Keep it short.' }); expect(JSON.stringify(bot)).not.toContain('avatar');
    expect(await mac.botAction(PC, { action: 'run', botId: BOT, routineId: ROUTINE })).toEqual({}); expect(await mac.botAction(PC, { action: 'pause', botId: BOT })).toEqual({ said: 'Scout paused.' });
    await mac.botAction(PC, { action: 'lesson-approve', botId: BOT, id: ROUTINE }); await mac.botAction(PC, { action: 'lesson-dismiss', botId: BOT, id: ROUTINE }); await mac.botAction(PC, { action: 'lesson-undismiss', botId: BOT, id: ROUTINE }); await mac.botAction(PC, { action: 'team-pause', team: 'tabcdefabcdefabcdefab' }); await mac.botAction(PC, { action: 'pause-all' });
    expect(done.map((item) => item.action)).toEqual(['run', 'pause', 'lesson-approve', 'lesson-dismiss', 'lesson-undismiss', 'team-pause', 'pause-all']);
    answer(404, OLD); await expect(mac.botAction(PC, { action: 'pause-all' })).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to change its bots from here.' });
    answer(403, { error: 'This needs Can start and stop agents.' }); await expect(mac.botAction(PC, { action: 'pause-all' })).rejects.toMatchObject({ message: 'This needs Can start and stop agents.' });
  });

  it('reads a bot’s skills there with their text and what it offers, adds, edits, removes and approves them, and says an older Trace needs updating (docs/bots.md, section 24.9)', async () => {
    const { host, mac, answer } = await linked(); const managed: unknown[] = []; const acted: unknown[] = [];
    const settings = { id: BOT, name: 'Scout', title: 'Lead', permissions: 'edits', instructions: 'Never in the answer.', skills: [{ name: 'Triage', description: 'Sorts issues', instructions: 'Label each issue.' }, { name: 'Long', description: 'd'.repeat(900), instructions: 'a'.repeat(40_000) }], offered: [{ routineId: ROUTINE, routine: 'Morning', skill: { name: 'Morning', description: '', instructions: 'Check the board.' } }] };
    host.botSettings = () => settings as never; host.botManage = async (request) => { managed.push(request); return { ok: true }; }; host.botAction = async (action) => { acted.push(action); };
    const read = await mac.botSkills(PC, BOT); expect(read).toMatchObject({ id: BOT, name: 'Scout', offered: [{ routineId: ROUTINE, routine: 'Morning', skill: { instructions: 'Check the board.' } }] }); expect(read.skills[0]).toEqual({ name: 'Triage', description: 'Sorts issues', instructions: 'Label each issue.' });
    // Bounded as the Bots page bounds a skill, and nothing else of the settings is kept.
    expect(read.skills[1].instructions).toHaveLength(20_000); expect(read.skills[1].description).toHaveLength(500); expect(JSON.stringify(read)).not.toContain('Never in the answer'); expect(read).not.toHaveProperty('instructions');
    const skill = { name: 'Nova', description: '', instructions: 'Steps.' };
    expect(await mac.botManage(PC, { action: 'skill-save', botId: BOT, skill })).toEqual({ ok: true }); await mac.botManage(PC, { action: 'skill-save', botId: BOT, replaces: 'Nova', skill: { ...skill, instructions: 'More.' } }); await mac.botManage(PC, { action: 'skill-remove', botId: BOT, name: 'Nova' });
    expect(managed.map((item) => (item as { action: string }).action)).toEqual(['skill-save', 'skill-save', 'skill-remove']);
    await mac.botAction(PC, { action: 'skill-approve', botId: BOT, routineId: ROUTINE, skill: { name: 'Morning', description: '', instructions: 'a'.repeat(20_000) } }); expect(acted).toEqual([{ action: 'skill-approve', botId: BOT, routineId: ROUTINE, skill: { name: 'Morning', description: '', instructions: 'a'.repeat(20_000) } }]);
    // The other computer's own words come back when it refuses; a Trace before 1.86.0 (names only, no route, or a request it does not know) is asked to update.
    answer(409, { error: 'A bot keeps up to 20 skills. Remove one first.' }); await expect(mac.botManage(PC, { action: 'skill-save', botId: BOT, skill })).rejects.toMatchObject({ message: 'A bot keeps up to 20 skills. Remove one first.' });
    answer(403, { error: 'This needs Can start and stop agents.' }); await expect(mac.botManage(PC, { action: 'skill-remove', botId: BOT, name: 'x' })).rejects.toMatchObject({ message: 'This needs Can start and stop agents.' });
    answer(200, { ...settings, skills: ['Triage'] }); await expect(mac.botSkills(PC, BOT)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to read its bots’ skills from here.' });
    answer(404, OLD); await expect(mac.botSkills(PC, BOT)).rejects.toMatchObject({ code: 'LINK_OLD' });
    answer(400, { error: 'Invalid bot request.' }); await expect(mac.botManage(PC, { action: 'skill-save', botId: BOT, skill })).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to change its bots’ skills from here.' });
    answer(200, { id: BOT, name: 'Scout', skills: [{ name: '', instructions: 1 }] }); await expect(mac.botSkills(PC, BOT)).rejects.toMatchObject({ code: 'LINK_FAILED' });
  });

  it('opens a bot’s chat there, with its saved conversation while it is stopped, and writes to it', async () => {
    const { host, mac, answer } = await linked(); const said: string[] = [];
    const chat = (fields: object) => ({ botId: BOT, sessionId: 'bot-chat-1', running: false, runId: null, busy: false, waiting: null, workspace: false, queued: 0, engine: 'claude', ...fields });
    host.botChats = () => ['bot-chat-1']; host.botChatList = () => [chat({}) as never]; host.transcript = () => ({ type: 'history', messages: [{ role: 'user', text: 'Hello' }], results: {} }) as never;
    host.botChatSay = async (botId, text) => { said.push(`${botId}:${text}`); return { queued: true }; };
    const stopped = await mac.botChatOpen(PC, BOT); expect(stopped).toMatchObject({ sessionId: 'bot-chat-1', runId: null, engine: 'claude', running: false, workspace: false, saved: { type: 'history' } });
    expect((await mac.botChatOpen(PC, BOT, false)).saved).toBeNull();
    host.botChatList = () => [chat({ running: true, runId: 'r9' }) as never]; expect(await mac.botChatOpen(PC, BOT)).toMatchObject({ running: true, runId: 'r9' });
    host.botChatList = () => [chat({ engine: 'gemini' }) as never]; expect(await mac.botChatOpen(PC, BOT)).toMatchObject({ engine: 'gemini' });
    host.botChatList = () => [chat({ botId: '77777777-7777-4777-8777-777777777777' }) as never]; await expect(mac.botChatOpen(PC, BOT)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo has no chat for that bot now.' });
    expect(await mac.botChatSay(PC, BOT, 'Hi there')).toEqual({ queued: true }); expect(said).toEqual([`${BOT}:Hi there`]);
    answer(404, OLD); await expect(mac.botChatOpen(PC, BOT)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to open its bots’ chats from here.' }); await expect(mac.botChatSay(PC, BOT, 'x')).rejects.toMatchObject({ code: 'LINK_OLD' });
    answer(200, [{ botId: BOT }]); await expect(mac.botChatOpen(PC, BOT)).rejects.toMatchObject({ code: 'LINK_FAILED' });
  });

  it('keeps a bot chat’s events when the channel list changes, and shows the app a channel serves as a checked picture', async () => {
    const { host, mac, answer } = await linked();
    host.preview = () => 'http://localhost:5173'; host.previewPicture = async () => Buffer.from('jpeg-bytes');
    const picture = await mac.preview(PC, 'pc-1'); expect(picture).toEqual({ image: `data:image/jpeg;base64,${Buffer.from('jpeg-bytes').toString('base64')}`, url: 'http://localhost:5173' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The channel's address reaches its own tab, and not this computer's phones (whose preview route is for this computer's channels).
    for (let i = 0; i < 100 && !mac.status()[0]?.channels.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mac.status()[0].channels[0].preview).toBe('http://localhost:5173'); expect(mac.channels()[0]).not.toHaveProperty('preview');
    // So does the folder a channel there works in, which a watch-only phone may not see.
    expect(mac.status()[0].channels[0].directory).toBe('/work/site'); expect(mac.channels()[0]).not.toHaveProperty('directory');
    host.previewPicture = async () => { throw new Error('boom'); }; await expect(mac.preview(PC, 'pc-1')).rejects.toMatchObject({ message: 'The app could not be pictured.' });
    answer(200, { image: 'javascript:alert(1)', url: null }); await expect(mac.preview(PC, 'pc-1')).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent a picture Trace could not read.' });
    answer(404, OLD); await expect(mac.preview(PC, 'pc-1')).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to see its apps from here.' });
  });

  it('reads and changes its everyday settings, and an older Trace that refuses a computer says to update', async () => {
    const { host, mac, answer } = await linked();
    let now: PhoneSettings = { useClaude: true, useCodex: true, useGemini: true, updateAgents: true, suggestReplies: true, suggestRepliesOthers: false, channelTools: true, automaticMemory: true, autoApplyRules: true, safeActions: true, taskPullRequests: true, watchPullRequests: true, autoCleanup: true, autoChecks: true, taskTools: true, alerts: true, dailyTokens: null, dailyCost: null, limitWarning: null };
    host.settings = () => now; host.changeSettings = (change) => { now = { ...now, ...change } as PhoneSettings; };
    expect(await mac.prefs(PC)).toEqual(now); expect(await mac.changePrefs(PC, { alerts: false, dailyCost: 12.5 })).toMatchObject({ alerts: false, dailyCost: 12.5 });
    // Only the everyday ones: a field that takes a path is refused by that computer, in its words, and changes nothing.
    await expect(mac.changePrefs(PC, { driveDirectory: 'C:\\x' } as never)).rejects.toMatchObject({ message: 'That setting can’t be changed from another computer. Change it in Settings on the computer.' }); expect(now.alerts).toBe(false);
    answer(403, { error: 'Only a paired phone can read or change these settings. Change them in Settings on this computer.' }); await expect(mac.prefs(PC)).rejects.toMatchObject({ code: 'LINK_OLD', message: 'Update Trace on Obsidian-Halo to change its settings from here.' });
    answer(200, { alerts: 'yes' }); await expect(mac.prefs(PC)).rejects.toMatchObject({ code: 'LINK_FAILED', message: 'Obsidian-Halo sent its settings Trace could not read.' });
  });

  it('adds a chat channel there, Gemini’s too, as its phones do', async () => {
    const { host, mac } = await linked(); const adds: string[] = [];
    host.add = async (engine, chat) => { adds.push(`${engine}${chat ? ' chat' : ''}`); };
    await mac.add(PC, 'claude', true); await mac.add(PC, 'codex', true); await mac.add(PC, 'gemini', true); await mac.add(PC, 'gemini'); await mac.add(PC, 'shell');
    expect(adds).toEqual(['claude chat', 'codex chat', 'gemini chat', 'gemini', 'shell']);
  });
});
