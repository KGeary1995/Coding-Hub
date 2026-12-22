import { create } from 'zustand';
import type { BotData, BotRun, BotSaved, BotView } from '../../shared/bots';
import type { BotLearningRequest, BotLearningView } from '../../shared/bot-learning';
import type { BotChatView } from '../../shared/bot-chat';
import type { Session } from '../../shared/types';
import { botProblem, botWaiting, botTeams, teamKey, type BotTeam } from '../../shared/bot-teams';
import { workbench, workbenchAsk } from '../runtime/workbench';
import { botChatSeen, useBotChats } from './bot-chats';
import { useWorkspaceStore } from './workspace-store';

/**
 * The Bots page's state (docs/bots.md, section 20): the bots as the host last gave them (`bot-list`, and each action's
 * answer), what each bot learned and ran as far as the page has read them, and what the page shows: which team, which
 * bot or the team's overview, which tab of the details, and whether the details lie over a narrow page. Which team and
 * bot are chosen is the window's own: nothing of it is saved, and teams are worked out from the bots (shared/bot-teams.ts).
 */
export type BotTab = 'about' | 'routines' | 'memory' | 'work';
export const BOT_TABS: readonly (readonly [BotTab, string])[] = [['about', 'About'], ['routines', 'Routines'], ['memory', 'Memory'], ['work', 'Work']];
/** The roster's first row: the team as a whole, not one bot. */
export const TEAM_OVERVIEW = 'team';
export interface BotStore {
  data: BotData; /** The first `bot-list` has answered. */ loaded: boolean; busy: boolean; error: string;
  /** A word after Run now, beside the routine it started. */ started: { routineId: string; text: string } | null;
  /** What each bot learned (`bot-learning`) and its runs, newest first (`bot-runs`), by bot id, once read. */
  learned: Record<string, BotLearningView>; runs: Record<string, BotRun[]>;
  /** The team shown (its key; none: the first), the bot shown or TEAM_OVERVIEW, the details' tab, and the details laid over a narrow page. */
  team: string | null; member: string; tab: BotTab; panelOpen: boolean;
  /** A bot's job being rewritten under About, by bot id: kept while the person looks at another bot or tab. */
  jobDrafts: Record<string, string>;
}
const EMPTY: BotData = { bots: [], pausedAll: false, runnerRoutines: false };
export const useBotStore = create<BotStore>(() => ({ data: EMPTY, loaded: false, busy: false, error: '', started: null, learned: {}, runs: {}, team: null, member: TEAM_OVERVIEW, tab: 'about', panelOpen: false, jobDrafts: {} }));

/** A warning kept for the page: an action's warning, then a later action's error beside it (Save and run now). */
export const besideWarning = (warning: string, message: string) => [warning, message].filter(Boolean).join(' ');
/** Only what is still a bot's: a deleted bot's lessons, runs and draft go with it. */
const kept = <T,>(record: Record<string, T>, ids: Set<string>) => Object.keys(record).every((id) => ids.has(id)) ? record : Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)));
/** Each answer that carries the bots is numbered, so a `bot-list` asked before an action never overwrites that action's answer. */
let asked = 0;
/** The bots as the host just gave them. A chosen bot that is gone gives way to its team's overview (`shownBots`). */
export function setBotData(data: BotData) {
  asked += 1; const ids = new Set(data.bots.map((bot) => bot.id));
  useBotStore.setState((state) => ({ data, loaded: true, learned: kept(state.learned, ids), runs: kept(state.runs, ids), jobDrafts: kept(state.jobDrafts, ids) }));
}
/** Reads the bots again; null (and the reason, on the page) when the host did not answer. */
export async function refreshBots(): Promise<BotData | null> {
  const mine = ++asked;
  try { const value = await workbench<BotData>({ action: 'bot-list' }); if (mine === asked) setBotData(value); return value; }
  catch (error) { useBotStore.setState({ error: (error as Error).message }); return null; }
}
/**
 * One of the page's actions (pause, save, run now, delete): its answer is the bots as they are now. One at a time: a
 * second press while the first is under way does nothing (the controls stay focusable, so the keyboard keeps its place).
 * `keep`: a warning already shown stays, and an error is said beside it. `force`: an Undo, which is never dropped
 * because another action is under way (it has only seconds).
 */
export async function botAct(request: Parameters<typeof workbench>[0], keep = false, force = false): Promise<(BotData & Partial<BotSaved>) | null> {
  if (useBotStore.getState().busy && !force) return null;
  useBotStore.setState(keep ? { busy: true } : { busy: true, error: '' });
  try { const value = await workbench<BotData & Partial<BotSaved>>(request); setBotData(value); return value; }
  catch (error) { const message = (error as Error).message; useBotStore.setState((state) => ({ error: keep ? besideWarning(state.error, message) : message })); return null; }
  finally { useBotStore.setState({ busy: false }); }
}
/**
 * A dialog's request (Add a bot, Add a team, Copy to a team): what the host refused, with its code, is the dialog's to say
 * (a name's problem under the name); null once it is done, with the bots as they are now. One at a time, as botAct.
 */
export async function botAsk(request: Parameters<typeof workbench>[0], done?: (value: BotData & Partial<BotSaved>) => void): Promise<{ code: string; message: string } | null> {
  if (useBotStore.getState().busy) return { code: 'BUSY', message: 'Trace is still doing the last thing you asked. Try again in a moment.' };
  useBotStore.setState({ busy: true, error: '' });
  try { const result = await workbenchAsk<BotData & Partial<BotSaved>>(request); if (!result.ok) return result.error; setBotData(result.value); done?.(result.value); return null; }
  finally { useBotStore.setState({ busy: false }); }
}
/** Run now, then a word beside the routine that it started (the bot's state follows as the run goes). */
export async function botRunNow(botId: string, routineId: string, keep = false, docker = false): Promise<boolean> {
  if (!await botAct({ action: 'bot-run-now', botId, routineId, ...(docker ? { docker: true as const } : {}) }, keep)) return false;
  useBotStore.setState({ started: { routineId, text: docker ? 'Check Work for the Docker run and any startup errors.' : 'Started. Its result will be under Work.' } }); void loadBotRuns(botId); return true;
}
export async function loadBotLearned(botId: string) {
  try { const view = await workbench<BotLearningView>({ action: 'bot-learning', botId }); useBotStore.setState((state) => ({ learned: { ...state.learned, [botId]: view } })); }
  catch (error) { useBotStore.setState({ error: (error as Error).message }); }
}
export async function loadBotRuns(botId: string) {
  try { const runs = await workbench<BotRun[]>({ action: 'bot-runs', botId }); useBotStore.setState((state) => ({ runs: { ...state.runs, [botId]: runs } })); return runs; }
  catch (error) { useBotStore.setState({ error: (error as Error).message }); return null; }
}
/**
 * A choice about what a bot learned (approve, dismiss, undo, a skill saved or set aside): its answer is the bot's list, and
 * the bots are read again. Gives the bots that read answered with (the store's own may be older: a list answered out of
 * turn is not kept), or as the store has them when it did not answer; null when the choice itself failed.
 */
export async function botLearn(request: BotLearningRequest, force = false): Promise<BotData | null> {
  if (useBotStore.getState().busy && !force) return null;
  useBotStore.setState({ busy: true, error: '' });
  try { const view = await workbench<BotLearningView>(request); useBotStore.setState((state) => ({ learned: { ...state.learned, [request.botId]: view } })); return await refreshBots() ?? useBotStore.getState().data; }
  catch (error) { useBotStore.setState({ error: (error as Error).message }); return null; }
  finally { useBotStore.setState({ busy: false }); }
}

/** What the page shows of these teams: the chosen team, or the first while none is chosen or the chosen one is gone; and the chosen bot while it is in that team, else the overview. */
export function shownBots<B extends BotView>(teams: readonly BotTeam<B>[], chosen: Pick<BotStore, 'team' | 'member'>): { team: BotTeam<B> | null; bot: B | null } {
  const team = teams.find((item) => item.key === chosen.team) ?? teams[0] ?? null;
  return { team, bot: team?.bots.find((item) => item.id === chosen.member) ?? null };
}
/** Another team: its overview, the details' first tab, and no details over the page. */
export function selectTeam(key: string) { useBotStore.setState({ team: key, member: TEAM_OVERVIEW, tab: 'about', panelOpen: false }); }
/** A bot of the team shown, or its overview (TEAM_OVERVIEW); `tab`: with that tab of its details. */
export function selectMember(member: string, tab?: BotTab) { useBotStore.setState(tab ? { member, tab } : { member }); }
/** A bot wherever it is: its team, then the bot (a bot just made, or one named by a link from another team). */
export function selectBot(bot: Pick<BotView, 'id' | 'folder'>, tab?: BotTab) { useBotStore.setState({ team: teamKey(bot.folder), member: bot.id, ...(tab ? { tab } : {}) }); }
/** Count each teammate once. Unread replies and work waiting in the queue need no decision. */
export function botAttention(bots: readonly BotView[], chats: readonly BotChatView[], sessions: readonly Session[]) {
  const waiting = new Map<string, string>();
  for (const chat of chats) if (chat.status !== 'stopped' && chat.waiting) waiting.set(chat.botId, chat.name);
  const channels = new Set(sessions.filter((s) => s.status === 'running' && s.attention).map((s) => s.id));
  for (const bot of bots) if (channels.has(bot.chatSessionId) || bot.routines.some((r) => r.active && channels.has(r.active.sessionId)) || botWaiting(bot) || botProblem(bot)) waiting.set(bot.id, bot.name);
  return [...waiting.values()];
}

/** The Bots page at a bot (a desktop alert or Needs you about its chat): found in the list, or by the team its chat says, read before the page's list. */
export function openBotPage(botId: string) {
  const view = useBotStore.getState().data.bots.find((bot) => bot.id === botId); const chat = Object.values(useBotChats.getState().chats).find((item) => item.botId === botId);
  if (view) selectBot(view); else if (chat?.team) useBotStore.setState({ team: chat.team, member: botId });
  useWorkspaceStore.getState().setView('bots'); botChatSeen(botId);
}

/**
 * Reads what the page shows beyond the list: the chosen bot's lessons and runs; for a team's overview, the lessons of
 * each bot that has some waiting (its Needs you list). A team's Latest work is each bot's last run, which the list
 * already carries: twenty bots' whole run records are not read for it. `runs: false` leaves the runs as they are.
 */
export async function loadShown(runs = true) {
  const state = useBotStore.getState(); const { team, bot } = shownBots(botTeams(state.data.bots, state.data.teams), state);
  if (bot) await Promise.all([loadBotLearned(bot.id), ...(runs ? [loadBotRuns(bot.id)] : [])]);
  else if (team) await Promise.all(team.bots.filter((item) => item.learning?.pending).map((item) => loadBotLearned(item.id)));
}
/**
 * Keeps the bots current while the page is open: read now, again when the host says they changed (with what the page
 * shows), and every 30 seconds for what no event tells (a next time that passed). Returns what stops it, as the page goes.
 */
export function watchBots(): () => void {
  void refreshBots().then(() => loadShown());
  const timer = setInterval(() => void refreshBots(), 30_000);
  const unsubscribe = window.codingHub?.onBotsChanged?.(() => void refreshBots().then(() => loadShown()));
  // What was said on the page (an error, the word after Run now) and details left open over it do not wait for the next visit.
  return () => { clearInterval(timer); unsubscribe?.(); useBotStore.setState({ error: '', started: null, panelOpen: false }); };
}
