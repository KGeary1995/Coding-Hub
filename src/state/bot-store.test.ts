import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotData, BotRun, BotView } from '../../shared/bots';
import type { BotLearningView } from '../../shared/bot-learning';
import { botTeams, OWN_TEAM } from '../../shared/bot-teams';
import { botAttention, besideWarning, botAct, botAsk, botLearn, botRunNow, loadShown, refreshBots, selectBot, selectMember, selectTeam, setBotData, shownBots, TEAM_OVERVIEW, useBotStore, watchBots } from './bot-store';

const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222'; const C = '33333333-3333-4333-8333-333333333333';
const bot = (id: string, name: string, folder: BotView['folder'], pending = 0) => ({ id, name, title: '', folder, state: 'idle', paused: false, routines: [], routineNext: {}, lastRun: null, nextAt: null, learning: { on: true, pending, offers: [] } }) as unknown as BotView;
const data = (bots: BotView[], pausedAll = false): BotData => ({ bots, pausedAll, runnerRoutines: false });
const app = [bot(A, 'Scout', { kind: 'project', directory: 'C:\\w\\app' }), bot(B, 'Vera', { kind: 'project', directory: 'c:/w/app' }, 2), bot(C, 'Solo', { kind: 'own' })];
const learnedView: BotLearningView = { on: true, items: [] };
/** The bridge, answering each request from `answers` (a function, a value, or an error to refuse with). */
function bridge(answers: Record<string, unknown>) {
  const asked: Record<string, unknown>[] = []; const listeners: (() => void)[] = [];
  const workbench = vi.fn(async (request: { action: string }) => { asked.push(request); const answer = answers[request.action]; const value = typeof answer === 'function' ? await (answer as (r: unknown) => unknown)(request) : answer; return value instanceof Error ? { ok: false, error: { code: 'X', message: value.message } } : { ok: true, value }; });
  vi.stubGlobal('window', { codingHub: { workbench, onBotsChanged: (listener: () => void) => { listeners.push(listener); return () => { listeners.splice(listeners.indexOf(listener), 1); }; } } });
  return { asked, listeners, actions: () => asked.map((request) => request.action) };
}
beforeEach(() => { useBotStore.setState(useBotStore.getInitialState(), true); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the bots in the window’s store', () => {
  it('counts one bell per bot and drops answered, queued and stopped chats', () => {
    const chat = { botId: B, name: 'Vera', status: 'running', waiting: { message: 'Choose' } } as import('../../shared/bot-chat').BotChatView;
    const queued = { ...chat, botId: C, name: 'Solo', waiting: null, queued: 2 };
    const stopped = { ...chat, botId: A, name: 'Scout', status: 'stopped' as const };
    expect(botAttention(app, [chat, queued, stopped], [])).toEqual(['Vera']);
    expect(botAttention([], [chat, queued], [])).toEqual(['Vera']);
    expect(botAttention([], [queued, stopped], [])).toEqual([]);
    const channel = { id: 'routine', status: 'running', attention: { message: 'Allow?' } } as import('../../shared/types').Session;
    const scout = { ...app[0], routines: [{ active: { sessionId: channel.id } }] } as BotView;
    expect(botAttention([scout], [chat], [channel])).toEqual(['Vera', 'Scout']);
  });
  it('starts empty and unread, on the first team’s overview and the details’ first tab', () => {
    expect(useBotStore.getState()).toMatchObject({ data: { bots: [], pausedAll: false }, loaded: false, busy: false, error: '', team: null, member: TEAM_OVERVIEW, tab: 'about', panelOpen: false });
  });
  it('reads the bots with bot-list, and says why when the host does not answer', async () => {
    const host = bridge({ 'bot-list': data(app) });
    expect(await refreshBots()).toEqual(data(app)); expect(useBotStore.getState()).toMatchObject({ loaded: true, data: data(app) }); expect(host.actions()).toEqual(['bot-list']);
    bridge({ 'bot-list': new Error('Trace could not read its bots.') });
    expect(await refreshBots()).toBeNull(); expect(useBotStore.getState().error).toBe('Trace could not read its bots.'); expect(useBotStore.getState().data).toEqual(data(app));
  });
  it('never lets a list asked before an action overwrite that action’s answer', async () => {
    let answerList: (value: BotData) => void = () => {}; const paused = data([{ ...app[0], paused: true } as BotView, app[1], app[2]]);
    bridge({ 'bot-list': () => new Promise<BotData>((resolve) => { answerList = resolve; }), 'bot-pause': paused });
    const listed = refreshBots(); await botAct({ action: 'bot-pause', id: A, paused: true }); answerList(data(app)); await listed;
    expect(useBotStore.getState().data).toEqual(paused);
  });
  it('runs one action at a time, keeps its answer as the bots, and says its error', async () => {
    let finish: (value: BotData) => void = () => {}; const host = bridge({ 'bot-pause': () => new Promise<BotData>((resolve) => { finish = resolve; }), 'bot-delete': new Error('This bot is no longer here.') });
    const first = botAct({ action: 'bot-pause', id: A, paused: true }); expect(useBotStore.getState().busy).toBe(true);
    // A second press while the first is under way does nothing: the controls stay focusable instead of being disabled.
    expect(await botAct({ action: 'bot-pause', id: B, paused: true })).toBeNull(); expect(host.asked).toHaveLength(1);
    finish(data(app, true)); expect(await first).toEqual(data(app, true)); expect(useBotStore.getState()).toMatchObject({ busy: false, data: { pausedAll: true }, error: '' });
    expect(await botAct({ action: 'bot-delete', id: A })).toBeNull(); expect(useBotStore.getState()).toMatchObject({ busy: false, error: 'This bot is no longer here.', data: { pausedAll: true } });
    // The next action clears it; `keep` leaves a warning in place and says the new error beside it.
    useBotStore.setState({ error: 'Saved, but GitHub is not signed in.' }); await botAct({ action: 'bot-delete', id: A }, true);
    expect(useBotStore.getState().error).toBe('Saved, but GitHub is not signed in. This bot is no longer here.'); expect(besideWarning('', 'x')).toBe('x');
  });
  it('says Started beside the routine Run now started, and reads the bot’s runs again', async () => {
    const runs = [{ id: 'r1', botId: A, routineId: 'x', result: 'queued' }] as unknown as BotRun[]; const host = bridge({ 'bot-run-now': data(app), 'bot-runs': runs });
    expect(await botRunNow(A, 'x')).toBe(true); expect(useBotStore.getState().started).toEqual({ routineId: 'x', text: 'Started. Its result will be under Work.' });
    await vi.waitFor(() => expect(useBotStore.getState().runs[A]).toEqual(runs)); expect(host.actions()).toEqual(['bot-run-now', 'bot-runs']);
    bridge({ 'bot-run-now': new Error('Every bot is paused. Turn bots back on first.') }); useBotStore.setState({ started: null });
    expect(await botRunNow(A, 'x')).toBe(false); expect(useBotStore.getState()).toMatchObject({ started: null, error: 'Every bot is paused. Turn bots back on first.' });
  });
  it('keeps a lesson choice’s answer as that bot’s list and reads the bots again', async () => {
    const after: BotLearningView = { on: true, items: [{ id: 'i', kind: 'lesson', status: 'saved', routineId: 'x', routine: 'Check', run: null, at: '2026-12-14T10:00:00.000Z', text: 'Wait for CI.' }] };
    const host = bridge({ 'bot-learning-approve': after, 'bot-list': data([app[0], bot(B, 'Vera', app[1].folder, 1), app[2]]) }); setBotData(data(app));
    // Its answer is the bots its own read answered with, for a form that must take the new skills.
    expect((await botLearn({ action: 'bot-learning-approve', botId: B, id: 'i' }))?.bots[1].learning?.pending).toBe(1);
    expect(useBotStore.getState().learned[B]).toEqual(after); expect(useBotStore.getState().data.bots[1].learning?.pending).toBe(1); expect(host.actions()).toEqual(['bot-learning-approve', 'bot-list']);
    bridge({ 'bot-learning-dismiss': new Error('This lesson is no longer waiting. Refresh the list.') });
    expect(await botLearn({ action: 'bot-learning-dismiss', botId: B, id: 'i' })).toBeNull(); expect(useBotStore.getState()).toMatchObject({ busy: false, error: 'This lesson is no longer waiting. Refresh the list.' });
  });
  it('gives a lesson choice the bots its own read answered with, even when the store kept an older list', async () => {
    // The read is answered after an action's answer took its turn, so the store does not keep it: the caller still gets what the host said.
    const skilled = data([{ ...app[0], skills: [{ name: 'Learned', description: '', instructions: 'Do.' }] } as BotView, app[1], app[2]]);
    bridge({ 'bot-skill-save': learnedView, 'bot-list': async () => { setBotData(data(app)); return skilled; } }); setBotData(data(app));
    const fresh = await botLearn({ action: 'bot-skill-save', botId: A, routineId: 'x', skill: { name: 'Learned', description: '', instructions: 'Do.' } });
    expect(fresh?.bots[0].skills).toHaveLength(1); expect(useBotStore.getState().data.bots[0].skills ?? []).toHaveLength(0);
    // The read not answered at all: the bots as the store has them, so the choice still counts as made.
    bridge({ 'bot-skill-dismiss': learnedView, 'bot-list': new Error('no') }); expect(await botLearn({ action: 'bot-skill-dismiss', botId: A, routineId: 'x' })).toEqual(data(app));
  });
  it('drops a deleted bot’s lessons, runs and draft with it', () => {
    setBotData(data(app)); useBotStore.setState({ learned: { [A]: learnedView, [B]: learnedView }, runs: { [B]: [] }, jobDrafts: { [B]: 'Review.', [C]: 'Alone.' } });
    setBotData(data([app[0], app[2]]));
    expect(useBotStore.getState()).toMatchObject({ learned: { [A]: learnedView }, runs: {}, jobDrafts: { [C]: 'Alone.' } }); expect(Object.keys(useBotStore.getState().learned)).toEqual([A]);
  });
});

describe('what the Bots page shows', () => {
  const teams = botTeams(app);
  it('shows the first team’s overview until one is chosen, and a chosen bot only while it is in the team shown', () => {
    expect(teams.map((team) => team.name)).toEqual(['app', 'Not in a project']);
    expect(shownBots(teams, { team: null, member: TEAM_OVERVIEW })).toMatchObject({ team: { name: 'app' }, bot: null });
    expect(shownBots(teams, { team: teams[0].key, member: B }).bot?.name).toBe('Vera');
    // A bot of another team, or one that is gone, gives way to the overview; a team that is gone, to the first.
    expect(shownBots(teams, { team: OWN_TEAM, member: B })).toMatchObject({ team: { key: OWN_TEAM }, bot: null });
    expect(shownBots(teams, { team: 'project:c:/gone', member: A })).toMatchObject({ team: { name: 'app' }, bot: { name: 'Scout' } });
    expect(shownBots([], { team: null, member: TEAM_OVERVIEW })).toEqual({ team: null, bot: null });
  });
  it('chooses a team (its overview, the first tab, no details over the page), a bot with a tab, and a bot wherever it is', () => {
    useBotStore.setState({ member: A, tab: 'work', panelOpen: true }); selectTeam(OWN_TEAM);
    expect(useBotStore.getState()).toMatchObject({ team: OWN_TEAM, member: TEAM_OVERVIEW, tab: 'about', panelOpen: false });
    selectMember(C); expect(useBotStore.getState()).toMatchObject({ member: C, tab: 'about' }); selectMember(C, 'memory'); expect(useBotStore.getState().tab).toBe('memory');
    selectBot(app[1], 'routines'); expect(useBotStore.getState()).toMatchObject({ team: 'project:c:/w/app', member: B, tab: 'routines' });
    selectBot(app[2]); expect(useBotStore.getState()).toMatchObject({ team: OWN_TEAM, member: C, tab: 'routines' });
  });
  it('reads a chosen bot’s lessons and runs, and for a team’s overview only the lessons of bots that have some waiting', async () => {
    const host = bridge({ 'bot-learning': learnedView, 'bot-runs': [] }); setBotData(data(app));
    await loadShown(); expect(host.asked).toEqual([{ action: 'bot-learning', botId: B }]); expect(useBotStore.getState().learned).toEqual({ [B]: learnedView });
    host.asked.length = 0; selectMember(A); await loadShown();
    expect(host.asked).toEqual([{ action: 'bot-learning', botId: A }, { action: 'bot-runs', botId: A }]); expect(useBotStore.getState().runs).toEqual({ [A]: [] });
    host.asked.length = 0; await loadShown(false); expect(host.actions()).toEqual(['bot-learning']);
    // A team with nothing waiting reads nothing more: its latest work is each bot's last run, which the list carries.
    host.asked.length = 0; selectTeam(OWN_TEAM); await loadShown(); expect(host.asked).toEqual([]);
  });
  it('reads the bots as the page opens, again when the host says they changed, and stops when the page goes', async () => {
    vi.useFakeTimers(); const host = bridge({ 'bot-list': data(app), 'bot-learning': learnedView });
    const stop = watchBots(); await vi.waitFor(() => expect(host.actions()).toEqual(['bot-list', 'bot-learning']));
    expect(host.listeners).toHaveLength(1); host.asked.length = 0; host.listeners[0](); await vi.waitFor(() => expect(host.actions()).toEqual(['bot-list', 'bot-learning']));
    // Every 30 seconds the list alone, for what no event tells.
    host.asked.length = 0; await vi.advanceTimersByTimeAsync(30_000); expect(host.actions()).toEqual(['bot-list']);
    // Leaving the page takes what was said on it and details left open with it: none of it is there on the next visit.
    useBotStore.setState({ error: 'The bot’s chat could not start.', started: { routineId: 'x', text: 'Started.' }, panelOpen: true });
    stop(); expect(host.listeners).toHaveLength(0); expect(useBotStore.getState()).toMatchObject({ error: '', started: null, panelOpen: false, loaded: true }); host.asked.length = 0; await vi.advanceTimersByTimeAsync(60_000); expect(host.asked).toEqual([]);
  });
});

describe('the store with teams’ records, dialogs and Undo (section 21)', () => {
  it('gives a dialog what the host refused, with its code, and takes the bots only when it is done', async () => {
    bridge({ 'bot-add': new Error('There is already a Vera in this team. Pick another name.'), 'bot-team-add': { ...data(app), teams: [] } }); setBotData(data([]));
    expect(await botAsk({ action: 'bot-add', directory: 'C:\\w\\app', name: 'Vera', role: 'reviewer' })).toEqual({ code: 'X', message: 'There is already a Vera in this team. Pick another name.' });
    // The refusal is the dialog's to say: the page keeps no error of it, and is not left busy.
    expect(useBotStore.getState()).toMatchObject({ busy: false, error: '', data: { bots: [] } });
    const done: number[] = []; expect(await botAsk({ action: 'bot-team-add', directory: 'C:\\w\\app', start: 'empty' }, (value) => done.push(value.bots.length))).toBeNull(); expect(done).toEqual([3]); expect(useBotStore.getState().data.bots).toHaveLength(3);
    // While another action is under way it is not sent, and says so.
    useBotStore.setState({ busy: true }); expect(await botAsk({ action: 'bot-add', directory: 'C:\\w\\app', name: 'X' })).toMatchObject({ code: 'BUSY' }); expect(useBotStore.getState().busy).toBe(true);
    vi.unstubAllGlobals(); vi.stubGlobal('window', {}); useBotStore.setState({ busy: false }); expect(await botAsk({ action: 'bot-add', directory: 'C:\\w\\app', name: 'X' })).toMatchObject({ code: 'NO_HOST' });
  });
  it('never drops an Undo because another action is under way', async () => {
    const host = bridge({ 'bot-undo': data(app), 'bot-learning-undismiss': learnedView, 'bot-list': data(app), 'bot-pause': data(app) }); useBotStore.setState({ busy: true });
    expect(await botAct({ action: 'bot-pause', id: A, paused: true })).toBeNull(); expect(await botLearn({ action: 'bot-learning-undismiss', botId: A, id: B })).toBeNull(); expect(host.actions()).toEqual([]);
    expect(await botAct({ action: 'bot-undo', id: C }, false, true)).toEqual(data(app)); expect(await botLearn({ action: 'bot-learning-undismiss', botId: A, id: B }, true)).toEqual(data(app));
    expect(host.actions()).toEqual(['bot-undo', 'bot-learning-undismiss', 'bot-list']);
  });
  it('shows a team that has only a record, and reads what a paused team shows as any other', async () => {
    const teams = [{ id: 't1', directory: 'D:\\new\\viewer', paused: false, lead: null, createdAt: '2026-12-01T00:00:00.000Z' }, { id: 't2', directory: 'C:\\w\\app', paused: true, lead: A, createdAt: '2026-12-01T00:00:00.000Z' }];
    const host = bridge({ 'bot-learning': learnedView, 'bot-runs': [] }); setBotData({ ...data(app), teams });
    const list = botTeams(app, teams); expect(list.map((team) => [team.name, team.bots.length, team.paused, team.lead])).toEqual([['app', 2, true, A], ['viewer', 0, false, null], ['Not in a project', 1, false, null]]);
    // The empty team chosen: its overview, with nothing to read for it.
    selectTeam('project:d:/new/viewer'); expect(shownBots(list, useBotStore.getState())).toMatchObject({ team: { name: 'viewer', bots: [] }, bot: null }); await loadShown(); expect(host.actions()).toEqual([]);
  });
});
