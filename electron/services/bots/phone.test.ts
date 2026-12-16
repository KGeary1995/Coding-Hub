import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BotData } from '../../../shared/bots';
import type { RemoteBotAction, RemoteBots } from '../../../shared/remote';
import type { RemoteBotChat } from '../../../shared/bot-chat';
import type { ChatRequest } from '../../../shared/chat';
import { RemoteServer } from '../remote/remote-server';
import { botActionRequest, phoneTeamKey, remoteBots } from '../remote/phone-data';
import { teamKey } from '../../../shared/bot-teams';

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
    // Its team (docs/bots.md, section 23): a key that is a hash, and a name that is only the project folder's last part.
    const key = phoneTeamKey(teamKey(data.bots[0].folder)); expect(key).toMatch(/^t[0-9a-f]{20}$/);
    expect(bots).toEqual({ pausedAll: false, teams: [{ key, name: 'secret-project', paused: false, lead: null }], bots: [{ id: data.bots[0].id, name: 'ops', title: 'Release manager', avatar: { initial: 'O', color: '#4f8cff' }, agent: 'Hermes Agent', state: 'idle', paused: false, lastRun: { at: '2026-12-07T08:01:00.000Z', result: 'done', note: 'Replied in the bot’s chat.' }, nextAt: '2026-12-08T08:00:00.000Z', chatSessionId: data.bots[0].chatSessionId, routines: [{ id: data.bots[0].routines[0].id, name: 'Morning check', trigger: 'Weekdays at 08:00 (Europe/London)', paused: false }], teamKey: key, doing: 'Ready' }] });
    // Nothing of the folder but its last part: no drive, no parent folder, no separator.
    const text = JSON.stringify(bots); expect(text).not.toMatch(/Private|linear|Users|C:|\\\\|\/me\b/); expect(text.match(/secret-project/g)).toHaveLength(1);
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

  it('groups the bots by team for a phone: each team’s name, pause and lead, never its folder (docs/bots.md, section 23)', () => {
    const bot = (id: string, name: string, directory: string | null, more: Partial<BotData['bots'][number]> = {}) => ({ ...data.bots[0], id, name, title: 'Reviewer', folder: directory ? { kind: 'project' as const, directory } : { kind: 'own' as const }, ...more });
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'; const E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const hub = 'C:\\Users\\k\\Claude\\Projects\\Coding-Hub';
    const all: BotData = { ...data, bots: [bot(A, 'Vera', hub, { state: 'paused', teamPaused: true, learning: { on: true, pending: 2, offers: [] } }), bot(B, 'Scout', 'c:/users/k/claude/projects/coding-hub/', { title: 'Team lead', state: 'paused', teamPaused: true }), bot(C, 'Quill', 'D:\\Clients\\acme-dev\\app', { state: 'running', doing: { routineId: data.bots[0].routines[0].id, routine: 'Morning check' } }), bot(D, 'Tess', 'E:\\Clients\\acme-prod\\app', { secretLost: ['44444444-4444-4444-8444-444444444444'] }), bot(E, 'Solo', null)],
      teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: hub, paused: true, lead: B, createdAt: '2026-12-07T00:00:00.000Z' }, { id: '78787878-7878-4787-8787-787878787878', directory: 'F:\\Work\\Empty-Site', paused: false, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] };
    const phone = remoteBots(all, (id) => id);
    // The computer's order (by name, Not in a project last); two folders that end alike get a number, never more of their path.
    expect(phone.teams!.map((team) => [team.name, team.paused, team.lead, team.own])).toEqual([['app', false, null, undefined], ['app (2)', false, null, undefined], ['Coding-Hub', true, B, undefined], ['Empty-Site', false, null, undefined], ['Not in a project', false, null, true]]);
    expect(new Set(phone.teams!.map((team) => team.key)).size).toBe(5); expect(phone.teams!.at(-1)!.key).toBe('own');
    const of = (id: string) => phone.bots.find((item) => item.id === id)!; const team = (name: string) => phone.teams!.find((item) => item.name === name)!.key;
    // One folder in two spellings is one team; each bot says its team, what it is doing in the computer's words, and what waits.
    expect([of(A).teamKey, of(B).teamKey, of(C).teamKey, of(D).teamKey, of(E).teamKey]).toEqual([team('Coding-Hub'), team('Coding-Hub'), team('app'), team('app (2)'), 'own']);
    expect([of(A).doing, of(B).doing, of(C).doing, of(D).doing, of(E).doing]).toEqual(['Paused with the team', 'Paused with the team', 'Working on Morning check', 'A routine needs a new secret', 'Ready']);
    expect([of(A).needs, of(B).needs, of(C).needs, of(D).needs, of(E).needs]).toEqual([2, undefined, undefined, 1, undefined]);
    expect(of(B).title).toBe('Team lead');
    // No folder reaches the phone: no drive, parent folder or separator, in the names, the keys or anywhere else.
    const text = JSON.stringify(phone); expect(text).not.toMatch(/Users|Claude|Projects|Clients|acme|\bWork\b|[A-Fa-f]:|\\\\|coding-hub\//);
    for (const item of phone.teams!) expect(`${item.key}${item.name}`).not.toMatch(/[\\/:]/);
  });

  it('sends the lessons and skills that wait, to approve or dismiss: a lesson whole, a skill without its text', () => {
    const lesson = { id: '10101010-1010-4101-8101-101010101010', kind: 'lesson' as const, status: 'pending' as const, routineId: data.bots[0].routines[0].id, routine: 'Morning check', run: null, at: '2026-12-07T08:00:00.000Z', text: `${'a'.repeat(299)}\n${'b'.repeat(299)}\n${'c'.repeat(299)}` };
    const skill = { id: `skill:${data.bots[0].routines[0].id}`, kind: 'skill' as const, status: 'offered' as const, routineId: data.bots[0].routines[0].id, routine: 'Morning check', run: null, at: '2026-12-07T09:00:00.000Z', text: 'Private routine text', skill: { name: 'Morning check', description: 'How ops does it.', instructions: 'Private routine text' } };
    const saved = { ...lesson, id: '20202020-2020-4202-8202-202020202020', status: 'saved' as const, text: 'Kept.' };
    const bot = remoteBots(data, (id) => id, () => [skill, lesson, saved]).bots[0];
    expect(bot.waiting).toEqual([{ kind: 'skill', id: data.bots[0].routines[0].id, routine: 'Morning check', at: '2026-12-07T09:00:00.000Z' }, { kind: 'lesson', id: lesson.id, routine: 'Morning check', at: '2026-12-07T08:00:00.000Z', text: lesson.text }]);
    expect(bot.needs).toBe(2); expect(JSON.stringify(bot)).not.toMatch(/Private/);
    expect(remoteBots(data, (id) => id, () => [saved]).bots[0].waiting).toBeUndefined();
  });

  it('turns a phone’s action into the bots’ own request: a team by its key, a skill as the computer drafted it', () => {
    const offer = (botId: string, routineId: string) => botId === data.bots[0].id && routineId === data.bots[0].routines[0].id ? { name: 'Morning check', description: 'How ops does it.', instructions: 'Check the board.' } : null;
    const key = phoneTeamKey(teamKey(data.bots[0].folder)); const own = { ...data.bots[0], id: '55555555-5555-4555-8555-555555555555', folder: { kind: 'own' as const } };
    expect(botActionRequest({ action: 'team-pause', team: key }, data, offer)).toEqual({ action: 'bot-team-pause', directory: 'C:\\Users\\me\\secret-project', paused: true });
    expect(botActionRequest({ action: 'team-resume', team: key }, data, offer)).toEqual({ action: 'bot-team-pause', directory: 'C:\\Users\\me\\secret-project', paused: false });
    // A team that has no bots yet is found by its record; one the computer does not have, and the own-folder group, are refused in words.
    const empty = { ...data, bots: [], teams: [{ id: '77777777-7777-4777-8777-777777777777', directory: 'D:\\Sites\\Academy', paused: false, lead: null, createdAt: '2026-12-07T00:00:00.000Z' }] };
    expect(botActionRequest({ action: 'team-pause', team: phoneTeamKey(teamKey({ kind: 'project', directory: 'd:/sites/academy/' })) }, empty, offer)).toEqual({ action: 'bot-team-pause', directory: 'D:\\Sites\\Academy', paused: true });
    expect(() => botActionRequest({ action: 'team-pause', team: 't00000000000000000000' }, data, offer)).toThrow(/no longer on the computer/);
    expect(() => botActionRequest({ action: 'team-pause', team: 'own' }, { ...data, bots: [own] }, offer)).toThrow(/paused one at a time/);
    const id = '10101010-1010-4101-8101-101010101010'; const botId = data.bots[0].id; const routineId = data.bots[0].routines[0].id;
    expect(botActionRequest({ action: 'lesson-approve', botId, id }, data, offer)).toEqual({ action: 'bot-learning-approve', botId, id });
    expect(botActionRequest({ action: 'lesson-dismiss', botId, id }, data, offer)).toEqual({ action: 'bot-learning-dismiss', botId, id });
    expect(botActionRequest({ action: 'lesson-undismiss', botId, id }, data, offer)).toEqual({ action: 'bot-learning-undismiss', botId, id });
    expect(botActionRequest({ action: 'skill-dismiss', botId, routineId }, data, offer)).toEqual({ action: 'bot-skill-dismiss', botId, routineId });
    expect(botActionRequest({ action: 'skill-approve', botId, routineId }, data, offer)).toEqual({ action: 'bot-skill-save', botId, routineId, skill: offer(botId, routineId) });
    expect(() => botActionRequest({ action: 'skill-approve', botId, routineId: id }, data, offer)).toThrow(/no longer offered/);
    // What the phone always could do is asked as before.
    expect(botActionRequest({ action: 'run', botId, routineId }, data, offer)).toEqual({ action: 'bot-run-now', botId, routineId });
    expect(botActionRequest({ action: 'pause', botId }, data, offer)).toEqual({ action: 'bot-pause', id: botId, paused: true });
    expect(botActionRequest({ action: 'resume-all' }, data, offer)).toEqual({ action: 'bot-pause-all', paused: false });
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

  it('refuses a watch-only phone every write to bots on the computer (403), the team’s pause and the lessons and skills too; a phone that may start agents does each (docs/bots.md, section 23)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-phone-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const actions: RemoteBotAction[] = []; const key = phoneTeamKey(teamKey(data.bots[0].folder)); const botId = data.bots[0].id; const routineId = data.bots[0].routines[0].id; const id = '10101010-1010-4101-8101-101010101010';
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {}, bots: () => remoteBots(data, (name) => name), botAction: async (action) => { actions.push(action); if (action.action === 'team-pause' && action.team !== key) throw new (await import('../cli/engine-adapter')).HubError('TEAM_MISSING', 'This team is no longer on the computer. Refresh the list.'); } }, 0, '', async () => 'sent');
    cleanup.push(() => server.stop()); await server.setEnabled(true);
    const base = `http://127.0.0.1:${server.address}`; const code = server.pair().pairing!.code;
    const { token } = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) })).json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }; const send = (body: unknown) => fetch(`${base}/api/bot-action`, { method: 'POST', headers, body: JSON.stringify(body) });
    const writes: RemoteBotAction[] = [{ action: 'run', botId, routineId }, { action: 'pause', botId }, { action: 'resume', botId }, { action: 'pause-all' }, { action: 'resume-all' }, { action: 'team-pause', team: key }, { action: 'team-resume', team: key },
      { action: 'lesson-approve', botId, id }, { action: 'lesson-dismiss', botId, id }, { action: 'lesson-undismiss', botId, id }, { action: 'skill-approve', botId, routineId }, { action: 'skill-dismiss', botId, routineId }];
    // Watch-only: it reads the teams, and every write is refused by the computer before anything reaches the bots.
    const seen = await (await fetch(`${base}/api/bots`, { headers })).json() as RemoteBots; expect(seen.teams).toEqual([{ key, name: 'secret-project', paused: false, lead: null }]); expect(seen.bots[0].teamKey).toBe(key);
    for (const write of writes) { const refused = await send(write); expect([write.action, refused.status]).toEqual([write.action, 403]); expect((await refused.json() as { error: string }).error).toMatch(/Can start and stop agents/); }
    expect(actions).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    for (const write of writes) expect([write.action, (await send(write)).status]).toEqual([write.action, 200]);
    expect(actions).toEqual(writes);
    // Checked on the computer: a team is named only by a key (never a folder), ids are ids, nothing more is taken.
    for (const bad of [{ action: 'team-pause', team: 'C:\\Users\\me\\secret-project' }, { action: 'team-pause', team: 'project:c:/users/me/secret-project' }, { action: 'team-pause' }, { action: 'team-pause', team: key, directory: 'C:\\' }, { action: 'lesson-approve', botId, id: 'nope' }, { action: 'skill-approve', botId, routineId, skill: { name: 'x', description: 'y', instructions: 'z' } }, { action: 'team-remove', team: key }])
      expect([JSON.stringify(bad), (await send(bad)).status]).toEqual([JSON.stringify(bad), 400]);
    // The computer's own refusal reaches the phone as a sentence.
    const gone = await send({ action: 'team-pause', team: 't00000000000000000000' }); expect(gone.status).toBe(409); expect((await gone.json() as { error: string }).error).toBe('This team is no longer on the computer. Refresh the list.');
    expect(actions).toHaveLength(writes.length + 1);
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
    // Replies that end in a bot's chat are counted for phones (a failed one, and a channel's, are not): what a phone has not read (docs/bots.md, section 23).
    const run = '12121212-1212-4121-8121-121212121212'; const done = (sessionId: string, isError = false) => server.onChat({ sessionId, runId: run, event: { type: 'done', isError, error: isError ? 'Failed.' : null } });
    done(chatSession); done(chatSession); done(chatSession, true); done('33333333-3333-4333-8333-333333333333');
    const counted = await (await fetch(`${base}/api/bot-chats`, { headers })).json() as RemoteBotChat[]; expect(counted[0].replies).toMatchObject({ count: 2 }); expect(Number.isNaN(Date.parse(counted[0].replies!.since))).toBe(false);
    // Its approval's alert names the bot and opens the phone's Bots at it.
    await fetch(`${base}/api/alerts`, { method: 'POST', headers, body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }) });
    server.onSessionEvent({ type: 'attention', sessionId: chatSession, runId: '12121212-1212-4121-8121-121212121212', message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00Z' });
    for (let i = 0; i < 50 && !pushes.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(pushes[0]).toMatchObject({ title: 'ops needs you', view: 'bots', botId: data.bots[0].id });
  });
});
