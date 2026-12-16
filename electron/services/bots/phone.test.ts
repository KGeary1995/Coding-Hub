import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotData } from '../../../shared/bots';
import type { RemoteBotAction, RemoteBots } from '../../../shared/remote';
import type { RemoteBotChat } from '../../../shared/bot-chat';
import type { ChatRequest } from '../../../shared/chat';
import { RemoteServer } from '../remote/remote-server';
import { remoteBots } from '../remote/phone-data';

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
const data: BotData = { pausedAll: false, runnerRoutines: true, bots: [{
  id: '11111111-1111-4111-8111-111111111111', name: 'ops', title: 'Release manager', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'custom', agent: 'hermes', model: '' }, folder: { kind: 'project', directory: 'C:\\Users\\me\\secret-project' },
  instructions: 'Private instructions', facts: ['Private fact'], skills: [], apps: [{ name: 'Linear', url: 'https://mcp.linear.app/mcp' }], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 },
  chatSessionId: '22222222-2222-4222-8222-222222222222', paused: false, createdAt: '2026-12-07T00:00:00.000Z', memoryKey: 'bot-11111111', directory: 'C:\\Users\\me\\secret-project', nextAt: '2026-12-08T08:00:00.000Z', state: 'idle', routineNext: {},
  lastRun: { id: '33333333-3333-4333-8333-333333333333', botId: '11111111-1111-4111-8111-111111111111', routineId: '44444444-4444-4444-8444-444444444444', trigger: 'schedule', at: '2026-12-07T08:00:00.000Z', endedAt: '2026-12-07T08:01:00.000Z', result: 'done', note: 'Replied in the bot’s chat.' },
  routines: [{ id: '44444444-4444-4444-8444-444444444444', name: 'Morning check', instruction: 'Private routine text', trigger: { kind: 'schedule', cron: '0 8 * * 1-5', timezone: 'Europe/London' }, target: 'chat', paused: false, checkedAt: '2026-12-07T00:00:00.000Z' }],
}] };

describe('bots on the phone', () => {
  it('shows what the Bots page shows, without settings, instructions, folders or apps', () => {
    const bots = remoteBots(data, (id) => id === 'hermes' ? 'Hermes Agent' : id);
    expect(bots).toEqual({ pausedAll: false, bots: [{ id: data.bots[0].id, name: 'ops', title: 'Release manager', avatar: { initial: 'O', color: '#4f8cff' }, agent: 'Hermes Agent', state: 'idle', paused: false, lastRun: { at: '2026-12-07T08:01:00.000Z', result: 'done', note: 'Replied in the bot’s chat.' }, nextAt: '2026-12-08T08:00:00.000Z', chatSessionId: data.bots[0].chatSessionId, routines: [{ id: data.bots[0].routines[0].id, name: 'Morning check', trigger: 'Weekdays at 08:00 (Europe/London)', paused: false }] }] });
    expect(JSON.stringify(bots)).not.toMatch(/Private|secret-project|linear/);
    // A Gemini CLI bot (a scheduled job moved to Bots) has no chat to open.
    const gemini = remoteBots({ ...data, bots: [{ ...data.bots[0], engine: { engine: 'gemini', model: '' } }] }, (id) => id).bots[0];
    expect(gemini).toMatchObject({ agent: 'Gemini CLI', chat: false });
  });

  it('tells two bots of one name apart by their team, and says when a bot is paused with its team', () => {
    // Names are a team's own (docs/bots.md, section 21): only a bot whose name another has carries its team's name; no other folder reaches a phone.
    const twin = { ...data.bots[0], id: '55555555-5555-4555-8555-555555555555', name: 'Ops', folder: { kind: 'project' as const, directory: 'D:\\Sites\\Academy' }, state: 'paused' as const, teamPaused: true as const };
    const alone = { ...data.bots[0], id: '66666666-6666-4666-8666-666666666666', name: 'Vera', folder: { kind: 'project' as const, directory: 'C:\\Users\\me\\hidden-work' } };
    const bots = remoteBots({ ...data, bots: [data.bots[0], twin, alone], teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: 'D:\\Sites\\Academy', paused: true, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] }, (id) => id).bots;
    expect(bots.map((bot) => [bot.name, bot.team, bot.teamPaused, bot.state])).toEqual([['ops', 'secret-project', undefined, 'idle'], ['Ops', 'Academy', true, 'paused'], ['Vera', undefined, undefined, 'idle']]);
    expect(JSON.stringify(bots)).not.toMatch(/hidden-work|Sites|Users/);
    // Two folders that end alike (the rail tells them apart by their parents, or their whole paths): the phone gets the last part and the start of the id, never a path.
    const dev = { ...data.bots[0], id: '88888888-8888-4888-8888-888888888888', name: 'Quill', folder: { kind: 'project' as const, directory: 'C:\\Clients\\acme-dev\\app' } }; const prod = { ...dev, id: '99999999-9999-4999-8999-999999999999', folder: { kind: 'project' as const, directory: 'D:\\Clients\\acme-prod\\app' } };
    const root = { ...dev, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', folder: { kind: 'project' as const, directory: 'E:\\' } };
    const alike = remoteBots({ ...data, bots: [dev, prod, root] }, (id) => id).bots; expect(alike.map((bot) => bot.team)).toEqual(['app 8888', 'app 9999', 'E']);
    for (const bot of alike) { expect(bot.team).not.toMatch(/[\\/:]/); expect(JSON.stringify(bot)).not.toMatch(/Clients|acme/); }
  });

  it('shows what a bot learned to read, the newest 20, each at most 600 characters', () => {
    const items = Array.from({ length: 25 }, (_, index) => ({ id: `${index}`, kind: 'lesson' as const, status: 'saved' as const, routineId: 'r', routine: 'Morning check', run: null, at: '2026-12-07T08:00:00.000Z', text: index === 0 ? 'x'.repeat(700) : `Lesson ${index}` }));
    const bot = remoteBots(data, (id) => id, () => items).bots[0];
    expect(bot.learned).toHaveLength(20); expect(bot.learned![0]).toEqual({ kind: 'lesson', status: 'saved', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: 'x'.repeat(600) });
    expect(remoteBots(data, (id) => id, () => []).bots[0].learned).toBeUndefined();
    // A skill's text is instructions (an offered one's drafted from its routine's): the phone gets its kind, status and routine.
    const skills = [{ ...items[1], kind: 'skill' as const, status: 'offered' as const, text: 'Check the board.' }, { ...items[2], kind: 'skill' as const, text: 'Check the board.' }, { ...items[3], status: 'pending' as const, text: 'Use the branch name.' }];
    expect(remoteBots(data, (id) => id, () => skills).bots[0].learned).toEqual([{ kind: 'skill', status: 'offered', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z' }, { kind: 'skill', status: 'saved', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z' }, { kind: 'lesson', status: 'pending', routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: 'Use the branch name.' }]);
  });

  it('lets every paired phone see bots, and only one that may start agents run or pause them', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const actions: RemoteBotAction[] = [];
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, bots: () => remoteBots(data, (id) => id), botAction: async (action) => { actions.push(action); } }, 0, '', async () => 'sent');
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    expect((await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots).bots[0].name).toBe('ops');
    const run = { action: 'run', botId: data.bots[0].id, routineId: data.bots[0].routines[0].id };
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(run) })).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(run) })).status).toBe(200);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify({ action: 'pause-all' }) })).status).toBe(200);
    expect((await fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify({ action: 'delete', botId: data.bots[0].id }) })).status).toBe(400);
    expect(actions).toEqual([run, { action: 'pause-all' }]);
    expect((await fetch(`${base}/api/bots`)).status).toBe(401);
  });

  it('lets every paired phone read bots’ chats, and only one that may start agents write to one; a bot’s chat the host runs is followed and answered as a channel’s chat (docs/bots.md, section 22)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const said: { botId: string; text: string; images: number }[] = []; const chats: ChatRequest[] = []; const pushes: { title: string; botId?: string | null }[] = [];
    const chatSession = data.bots[0].chatSessionId; const list: RemoteBotChat[] = [{ botId: data.bots[0].id, sessionId: chatSession, running: true, runId: '12121212-1212-4121-8121-121212121212', busy: false, waiting: 'Approve Write: notes.txt', workspace: false, queued: 0, engine: 'custom', agentName: 'Hermes Agent' }];
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, chat: (request) => { chats.push(request); },
      botChats: () => [chatSession], botChatList: () => list, botChatSay: async (botId, text, images) => { said.push({ botId, text, images: images.length }); return {}; }, botChatName: (sessionId) => sessionId === chatSession ? { botId: data.bots[0].id, name: 'ops' } : null,
    }, 0, '', async (_push, payload) => { pushes.push(payload as { title: string; botId?: string | null }); return 'sent'; });
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    // Reading: every paired phone.
    expect(await (await fetch(`${base}/api/bot-chats`, { headers })).json()).toEqual(list);
    // Writing, from a watch-only phone: refused by the computer, before anything reaches the bot.
    const message = { botId: data.bots[0].id, text: 'What needs me?' };
    const refused = await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify(message) }); expect(refused.status).toBe(403);
    const answer = { action: 'answer', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', requestId: 'perm-1', allow: true };
    expect((await fetch(`${base}/api/chat`, { method: 'POST', headers, body: JSON.stringify(answer) })).status).toBe(403);
    expect(said).toEqual([]); expect(chats).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect(await (await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify(message) })).json()).toEqual({ ok: true });
    expect(said).toEqual([{ botId: data.bots[0].id, text: 'What needs me?', images: 0 }]);
    // A running one: answered through /api/chat with its session id, though it is no channel.
    expect((await fetch(`${base}/api/chat`, { method: 'POST', headers, body: JSON.stringify(answer) })).status).toBe(200); expect(chats).toEqual([answer]);
    expect((await fetch(`${base}/api/bot-chat`, { method: 'POST', headers, body: JSON.stringify({ botId: 'nope', text: 'x' }) })).status).toBe(400);
    // Its approval's alert names the bot and opens the phone's Bots at it.
    await fetch(`${base}/api/alerts`, { method: 'POST', headers, body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }) });
    server.onSessionEvent({ type: 'attention', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00Z' });
    for (let i = 0; i < 50 && !pushes.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pushes[0]).toMatchObject({ title: 'ops needs you', view: 'bots', botId: data.bots[0].id });
    // Its failure too: named by its bot, opening the phone's Bots at it (the phone has no channel for it).
    server.onSessionEvent({ type: 'exit', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', exitCode: 1, diagnostic: 'CLI exited with code 1.\nNot signed in' });
    for (let i = 0; i < 50 && pushes.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pushes[1]).toMatchObject({ title: 'ops’s chat stopped with an error', body: 'Not signed in (CLI exited with code 1.)', view: 'bots', botId: data.bots[0].id });
  });
});
