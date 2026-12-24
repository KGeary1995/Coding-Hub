import { useShallow } from 'zustand/react/shallow';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { channelNameNow } from '../../state/channel-names';
import { limitLevel, refreshPlanLimits, resetText, setPlanLimits, usePlanLimits } from '../../state/plan-limits-store';
import { channelsOf, leadOf, placesUsed, useWorkspaceStore } from '../../state/workspace-store';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { useHubStore, formatNumber, dollars } from '../../state/hub-store';
import { CHANNEL_STATES, channelState, channelTokensToday, chatTurnOf, todayTotals, usageFor } from '../../state/channel-state';
import { useChatStore } from '../../state/chat-store';
import { useStartScreen } from '../../state/start-screen';
import { focusTerminal } from '../../runtime/terminals';
import { PLAN_NAME, distinctAccounts, readingTime, sameLogin, type LimitWindow, type PlanLimits } from '../../../shared/plan-limits';
import { dayTotal, refreshDayUsage, useDayUsage } from '../../state/day-usage-store';
import { NeedsYouCell } from './NeedsYou';
import { askConnector, connectorNote, useConnector } from '../../state/connector-store';
import { openSettings } from '../../state/settings-section';
import { Bot, Check, CircleAlert, Coins, Folder, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useAccountStore } from '../../state/account-store';
import { LevelMeter } from '../LevelMeter';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { channelProject, folderName, inActiveProject, useAllProjects, useWorktrees } from '../../state/projects';
import { BUILT_IN_ENGINES, type EngineUse } from '../../../shared/engine-use';
import { useEngineUse } from '../../state/engine-use';

import { compact } from './compact';
export { compact };

/**
 * A channel's tile in the workspace's grid, or null where it is not drawn: another project's, behind a maximised one, or
 * its drawing failed. Found by its channel, not its place: the grid draws only the open project's channels (1.46.0).
 */
export function channelTile(id: string): Element | null {
  return document.querySelector('.session-grid-container')?.querySelector(`.session-tile[data-session="${CSS.escape(id)}"]`) ?? null;
}

/**
 * How far a grid scrolls so a tile shows whole, or from its top edge where it is taller than what the grid shows: 0
 * for one that already does. In the window's pixels, down positive.
 */
export function scrollToTile(tile: { top: number; bottom: number }, view: { top: number; bottom: number }) {
  const down = Math.max(0, tile.bottom - view.bottom);
  return down + Math.min(0, tile.top - down - view.top);
}

/**
 * Shows a channel in the workspace and focuses its terminal, isolating it if another channel is isolated (as Alt+1–9
 * does), and scrolls its grid to the tile: a terminal takes the focus without scrolling to it.
 */
export function jumpToChannel(id: string) {
  const state = useWorkspaceStore.getState();
  // A Round Table's hidden seat is answered in its lead's tile.
  id = leadOf(state.sessions, id)?.id ?? id;
  // A channel of another project: that project opens first, so its tile is in the grid (several projects, step 6). With
  // All projects on, its tile already is: the open project (where new channels go) stays.
  const target = state.sessions.find((session) => session.id === id); const worktrees = useWorktrees.getState().list;
  if (target && !useAllProjects.getState().on && !inActiveProject(target, state.rootDirectory, worktrees)) { const project = channelProject(target, state.rootDirectory, worktrees); if (project) state.setRootDirectory(project); }
  // Only the isolated tile's terminal is mounted; isolate the requested one instead.
  if (state.focusedSessionId && state.focusedSessionId !== id) state.toggleFocus(id);
  state.setView('workspace'); requestAnimationFrame(() => {
    focusTerminal(id);
    const tile = channelTile(id); const grid = tile?.closest('.session-grid-container');
    if (tile && grid) grid.scrollTop += scrollToTile(tile.getBoundingClientRect(), grid.getBoundingClientRect());
  });
}

/**
 * The status bar's project. Under All projects the project button names none, so this says it is where new channels
 * start (the owner's choice of 2026-12-07: a folder name alone read as the project every channel was in).
 */
export const statusProject = (rootDirectory: string | null, all: boolean) => !rootDirectory ? 'No project' : all ? `New channels: ${folderName(rootDirectory)}` : folderName(rootDirectory);

/** Nous Portal's usage windows (docs/hermes.md) include a day's: shown in the bar as Claude's 5-hour one is. */
const SHORT: Record<string, string> = { Session: '5h', Day: 'day', Week: 'wk' };
/** The same limits in words, drawn instead where the bar has room to spare (shell.css --sb-roomy; audit 1.72, F8). */
const LONG: Record<string, string> = { Session: '5-hour', Day: 'Day', Week: 'Week' };
/** A short form for the eye, and its words, which show where the bar has room and are what a screen reader always reads. */
const Words = ({ short, long }: { short: string; long: string }) => short === long ? <>{short}</> : <><span className="tr-sb-short" aria-hidden="true">{short}</span><span className="tr-sb-long">{long}</span></>;
/**
 * The engines with a plan cell: those used on this computer (Settings → Agents; one switched off is not checked, and a
 * reading kept from before is not shown), then Hermes once it has limits (docs/hermes.md). Hermes' readings are in the
 * store only while its agent is on (setPlanLimits), so it leaves at once when switched off.
 */
export const planEngines = (use: EngineUse, limits: PlanLimits[]): PlanLimits['engine'][] => [...BUILT_IN_ENGINES.filter((engine) => use[engine]), ...(limits.some((item) => item.engine === 'hermes' && item.windows.length) ? ['hermes' as const] : [])];
/**
 * The limits an engine's plan cell shows, from all its accounts' readings: the default login's 5-hour and weekly limits,
 * or with neither its fullest other limit, under its own name. An empty list when that login's reading holds only an
 * error (or only another account has limits): the cell says "unknown" ("no data" until 1.72) and its tooltip says why. Null when no account
 * has a limit or an error: a check that returned nothing has nothing to say, so the cell leaves whole.
 */
export function planReading(all: PlanLimits[]): LimitWindow[] | null {
  if (!all.some((item) => item.windows.length > 0 || item.error)) return null;
  const main = all.find((item) => item.account === 'Default') ?? all[0];
  const known = main.windows.filter((window) => window.label in SHORT);
  if (known.length || !main.windows.length) return known;
  return [main.windows.reduce((fullest, window) => window.usedPercent > fullest.usedPercent ? window : fullest)];
}
/**
 * The readings with limits that apply here: the default login, and each account a channel runs on (`inUse`, by the name
 * their readings carry; a bot's chat is a channel). Each login once (distinctAccounts): the default login signed in to a
 * profile in use is that profile's reading, which showed twice.
 */
export const applyingReadings = (all: PlanLimits[], inUse: ReadonlySet<string>) => distinctAccounts(all.filter((item) => item.windows.length > 0 && (item.account === 'Default' || inUse.has(item.account))));
/**
 * The accounts that apply whose limits are nearing their cap (75% or more), each with its fullest limit, besides the one
 * the cell shows (`shown`, the default login unless the Claude cell turns): every one is named, so no account near its cap
 * is ever out of sight, the default login included while the cell is pinned on another (audit-all A1).
 */
export function accountWarnings(all: PlanLimits[], inUse: ReadonlySet<string>, shown: PlanLimits | undefined = all.find((item) => item.account === 'Default') ?? all[0]): { account: string; window: LimitWindow }[] {
  return applyingReadings(all, inUse).filter((item) => item !== shown && !(shown && sameLogin(item, shown)))
    .map((item) => ({ account: accountName(item), window: item.windows.reduce((fullest, window) => window.usedPercent > fullest.usedPercent ? window : fullest) }))
    .filter(({ window }) => limitLevel(window.usedPercent) !== 'ok');
}
/** How long the Claude cell shows one account before the next (the owner's request of 2026-12-13: "every 6 s or so"). */
export const ROTATE_MS = 6000;
/**
 * The Claude accounts the plan cell shows in turn: each with limits that the default login is, or that a channel runs on
 * (a bot's chat is a channel), the default login first. Keep a lone named account labelled when Default is unavailable.
 */
export function rotatingReadings(all: PlanLimits[], inUse: ReadonlySet<string>): PlanLimits[] {
  const available = all.filter((item) => item.engine === all[0]?.engine && item.engine !== 'hermes' && item.windows.length);
  const applies = applyingReadings(available, inUse);
  if (!available.some((item) => item.account === 'Default')) return applies.length ? applies : distinctAccounts(available);
  return applies.length > 1 ? [...applies].sort((a, b) => Number(b.account === 'Default') - Number(a.account === 'Default')) : [];
}
/** An account as the cell names it: a profile's own name, or for the CLI's own login the profile it is signed in as, else "Default" (an email is too long for the bar). */
export const accountName = (item: PlanLimits) => item.account !== 'Default' ? item.account : item.signedInAs && !item.signedInAs.includes('@') ? item.signedInAs : 'Default';
const fullestOf = (item: PlanLimits) => Math.max(0, ...(planReading([item]) ?? []).map((window) => window.usedPercent));
/** The turning account that is near a cap (orange or red), the fullest of them: it stays in view until it drops, so turning never hides a warning. */
export function pinnedReading(turning: PlanLimits[]): PlanLimits | null {
  return turning.filter((item) => limitLevel(fullestOf(item)) !== 'ok').sort((a, b) => fullestOf(b) - fullestOf(a))[0] ?? null;
}
/** The account the cell shows at turn `step`: a pinned one, else the next in order; with less motion asked for, the fullest first (presses step on). */
export function shownReading(turning: PlanLimits[], step: number, reduced: boolean): PlanLimits {
  const pinned = pinnedReading(turning); if (pinned) return pinned;
  const order = reduced ? [...turning].sort((a, b) => fullestOf(b) - fullestOf(a)) : turning;
  return order[step % order.length];
}
/** The turning cell's one unchanging name: every account and its limits ("Claude limits: Default, Week 23%, 5-hour 40%; Work, Week 61%"). */
export function turningName(turning: PlanLimits[]) {
  return `limits: ${turning.map((item) => `${accountName(item)}, ${(planReading([item]) ?? []).map((window) => `${LONG[window.label] ?? window.label} ${Math.round(window.usedPercent)}%`).join(', ') || 'unknown'}`).join('; ')}`;
}
/**
 * Each agent's subscription limits, always in view: the 5-hour session and the week, each a small level meter and its used
 * percentage, which turn orange from 75% and red from 90%. The words say each limit, so the meters are not read out. Hover for every limit, account and reset; click for Usage.
 */
function PlanLimitCells() {
  const limits = usePlanLimits((state) => state.limits); const stale = usePlanLimits((state) => state.stale); const use = useEngineUse();
  // The accounts this computer's channels run on, by the name their readings carry.
  const profiles = useAccountStore((state) => state.profiles); const sessions = useWorkspaceStore((state) => state.sessions);
  const inUse = (engine: PlanLimits['engine']) => new Set(sessions.flatMap((session) => { const id = session.config.engine === engine ? session.config.accountProfileId : undefined; const name = id ? profiles.find((profile) => profile.id === id)?.name : undefined; return name ? [name] : []; }));
  useEffect(() => {
    if (!window.codingHub) return;
    void refreshPlanLimits();
    const timer = setInterval(() => void refreshPlanLimits(), 5 * 60000);
    const focus = () => void refreshPlanLimits();
    window.addEventListener('focus', focus);
    // Read by the host on its own: Hermes' plan once a Hermes chat's gateway is up (main.ts watchHermes).
    const unsubscribe = window.codingHub.onPlanLimitsChanged?.(setPlanLimits);
    return () => { clearInterval(timer); window.removeEventListener('focus', focus); unsubscribe?.(); };
  }, []);
  return <>{planEngines(use, limits).map((engine) => <PlanCell key={engine} engine={engine} all={limits.filter((item) => item.engine === engine)} stale={stale} inUse={inUse(engine)} />)}</>;
}

/** Whether the person asked for less motion: the Claude cell then turns only when pressed. Kept current, from one query (a new one each draw subscribed again each draw). */
function useReducedMotion() {
  const [query] = useState(() => typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null);
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => { if (!query) return; const change = () => setReduced(query.matches); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, [query]);
  return reduced;
}
/** Whether Trace's window is hidden or minimised: the Claude cell does not turn where no one can see it. */
function usePageHidden() {
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  useEffect(() => { const change = () => setHidden(document.hidden); document.addEventListener('visibilitychange', change); return () => document.removeEventListener('visibilitychange', change); }, []);
  return hidden;
}
/**
 * Whether the pointer or the focus is in the status bar, where the Claude cell holds still so it can be read. `cell` is the
 * button itself, set by a callback ref: the cell draws nothing until limits arrive, so a ref read once on mount was empty
 * and the bar was never watched (audit-all A3).
 */
function useBarHeld(cell: HTMLElement | null) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const bar = cell?.closest('.app-statusbar'); if (!bar) { setHeld(false); return; }
    const update = () => setHeld(bar.matches(':hover') || bar.contains(document.activeElement));
    const events = ['pointerenter', 'pointerleave', 'focusin', 'focusout'] as const;
    // After the event, so the focus has moved and :hover is current.
    let timer: ReturnType<typeof setTimeout> | undefined; const later = () => { clearTimeout(timer); timer = setTimeout(update, 0); };
    for (const type of events) bar.addEventListener(type, later); update();
    return () => { clearTimeout(timer); for (const type of events) bar.removeEventListener(type, later); };
  }, [cell]);
  return held;
}

/** One engine's plan cell: its limits, and for Claude with several accounts in use, each account in turn. */
export function PlanCell({ engine, all, stale, inUse }: { engine: PlanLimits['engine']; all: PlanLimits[]; stale: boolean; inUse: ReadonlySet<string> }) {
  const turning = rotatingReadings(all, inUse);
  const reduced = useReducedMotion(); const hidden = usePageHidden(); const [cell, setCell] = useState<HTMLButtonElement | null>(null); const held = useBarHeld(cell);
  const [step, setStep] = useState(0);
  const pinned = pinnedReading(turning);
  const current = turning.length ? shownReading(turning, step, reduced) : null;
  // Every ROTATE_MS, unless one is pinned, the bar is held, the window is hidden, or less motion was asked for (then a press turns it).
  useEffect(() => { if (turning.length < 2 || pinned || held || hidden || reduced) return; const timer = setInterval(() => setStep((at) => at + 1), ROTATE_MS); return () => clearInterval(timer); }, [turning.length, pinned, held, hidden, reduced]);
  const shown = current ? planReading([current]) : planReading(all);
  if (!shown) return null;
  const worst = Math.max(0, ...shown.map((window) => window.usedPercent));
  // The one window that stays when the bar is short (shell.css): the fullest, and of equals the first.
  const kept = shown.findIndex((window) => window.usedPercent === worst);
  // The bar's reading is an earlier one, kept while the check cannot read it (keptHermes): dimmed as a stale one is, without the failure mark.
  const older = Boolean((current ?? all.find((item) => item.account === 'Default') ?? all[0]).kept);
  // Every account near a cap that the cell does not show now. Turning, none is near one unless one is pinned, and then each other one is named, the default login too.
  const warnings = current ? accountWarnings(all, inUse, current) : accountWarnings(all, inUse);
  const EngineIcon = ENGINE_ICONS[engine === 'hermes' ? 'custom' : engine];
  // When each reading was taken, and first of all that the last check failed: the numbers then are that old.
  const title = (stale ? 'The last check failed, so these are earlier readings.\n\n' : '') + (turning.length && !all.some((item) => item.account === 'Default' && item.windows.length) ? 'Default login limits unavailable. Showing named accounts with readings, prioritizing accounts in use.\n\n' : turning.length ? `The bar shows each account in use in turn${reduced ? ' (press it for the next)' : ''}, and keeps one near a limit in view.\n\n` : all.length > 1 ? 'The bar shows the default login, and any account in use that is near a limit.\n\n' : '') + all.map((item) => `${PLAN_NAME[engine]}${all.length > 1 || item.account !== 'Default' ? ` · ${item.account}` : ''}${item.plan ? ` (${item.plan})` : ''} · ${item.kept ? 'as of' : 'checked'} ${readingTime(item.checkedAt)}\n${item.kept ? `  The last reading, shown until a check reads it again: ${item.kept}\n` : ''}${item.error ?? item.windows.map((window) => `  ${window.label}: ${window.usedPercent}% used${resetText(window) ? `, resets ${resetText(window)}` : ''}`).join('\n')}${item.credit ? `\n  ${item.credit} credit left` : ''}${item.note ? `\n  ${item.note}` : ''}`).join('\n\n');
  // Turning, the cell has one name that lists every account and does not change, so a screen reader is not told each turn.
  const press = () => { if (turning.length > 1 && reduced && !pinned) setStep((at) => at + 1); else useWorkspaceStore.getState().setView('usage'); };
  return <button ref={setCell} className={`tr-sb-cell tr-sb-plan ${stale || older ? 'stale' : ''}`} data-held={held || undefined} title={title} onClick={press}>
    {/* The engine's own mark, as on its tiles: a shape as well as a colour, so the chip still says whose limits these are when its name has left. */}
    <EngineIcon className={`tr-sb-engine tr-state ${engine}`} size={12} aria-hidden="true" /><span className="tr-sb-plan-name">{PLAN_NAME[engine]}</span>
    {turning.length > 0 && <span className="tr-sr-only">{turningName(turning)}</span>}
    <span key={current?.account ?? 'one'} className={`tr-sb-plan-reading ${turning.length ? 'turning' : ''}`} aria-hidden={turning.length > 0 || undefined}>
      {current && <span className="tr-sb-plan-account">{' · '}{accountName(current)}</span>}
      {shown.length ? shown.map((window, index) => <span key={window.label} className={`tr-sb-window ${limitLevel(window.usedPercent)} ${index === kept ? 'worst' : ''}`}><small><Words short={SHORT[window.label] ?? window.label} long={LONG[window.label] ?? window.label} /></small><LevelMeter className="tr-sb-meter" percent={window.usedPercent} segments={5} decorative /> {Math.round(window.usedPercent)}%</span>) : <span className="tr-sb-window worst"><span className="tr-sb-long">limits </span>unknown</span>}
    </span>
    {warnings.map(({ account, window }) => <span key={account} className={`tr-sb-account ${limitLevel(window.usedPercent)}`}>{account} {Math.round(window.usedPercent)}%</span>)}
    {stale && <TriangleAlert className="tr-sb-stale" size={12} aria-label="Last check failed" />}
  </button>;
}

/** The saved state's sentence: the tooltip of the word the bar shows, and the words themselves for a failure. */
const SAVED = { saved: 'Workspace saved locally', saving: 'Saving workspace…', error: 'Storage needs attention', loading: 'Loading workspace…' } as const;
/**
 * The one global status layer: every channel's state and the project at the left; at the right the saved state, today's
 * usage, plan limits and Needs you. What can be pressed is a chip (a channel, a plan, Needs you); what
 * only informs is a mark and its words.
 */
/** An assistant in the cloud can read or act on channels here (the Trace connector): said for as long as it can, wherever the person is. */
export function AssistantsCell() {
  const note = useConnector((state) => connectorNote(state.status)); const preview = useConnector((state) => state.status?.preview);
  useEffect(() => { void askConnector().catch(() => {}); }, []);
  // Asked again only where the feature is there at all; the relay connects and drops by itself.
  useEffect(() => { if (!preview) return; const timer = setInterval(() => void askConnector().catch(() => {}), 5000); return () => clearInterval(timer); }, [preview]);
  return note ? <button type="button" className="tr-sb-cell tr-sb-assistants" title={note} aria-label={note} onClick={() => openSettings('devices')}><Bot size={12} aria-hidden="true" /></button> : null;
}

export function StatusBar() {
  const { sessions, rootDirectory, persistenceStatus } = useWorkspaceStore(useShallow((s) => ({ sessions: s.sessions, rootDirectory: s.rootDirectory, persistenceStatus: s.persistenceStatus })));
  const usage = useHubStore((state) => state.usage);
  const logs = useDayUsage((state) => state.usage);
  const today = dayTotal(logs, todayTotals(usage));
  // Against the daily budgets in Settings: amber from the warning share, red once one is used up.
  const preferences = useHubStore((state) => state.preferences); const share = Math.max(preferences.dailyTokens ? today.tokens / preferences.dailyTokens : 0, preferences.dailyCost && today.cost !== null ? today.cost / preferences.dailyCost : 0);
  const budgetLevel = share >= 1 ? 'critical' : share >= (preferences.limitWarning ?? 80) / 100 ? 'warning' : '';
  const budgetNote = share > 0 ? `${Math.round(share * 100)}% of today's budget. ` : '';
  // When the bar is short the Today chip leaves it whole: it wraps to a second line, which its box clips (shell.css). It is
  // then still a button in the page, so it is taken out of the tab order and of what is read out: the focus never lands
  // on something that is not drawn. Measured, since the stylesheet decides when it leaves.
  const todayBox = useRef<HTMLSpanElement>(null); const [todayGone, setTodayGone] = useState(false);
  useEffect(() => {
    const box = todayBox.current; const chip = box?.querySelector('button'); const bar = box?.parentElement; if (!box || !chip || !bar) return;
    const measure = () => setTodayGone(chip.getBoundingClientRect().top - box.getBoundingClientRect().top > box.getBoundingClientRect().height / 2);
    const observer = new ResizeObserver(measure); observer.observe(bar); observer.observe(box); measure();
    return () => observer.disconnect();
  }, []);
  // The CLIs' logs are read every 15 s while the window shows (each read blocks the host briefly), at once when it shows
  // again, and soon after Trace's own channels report usage.
  useEffect(() => {
    void refreshDayUsage(); const timer = setInterval(() => { if (!document.hidden) void refreshDayUsage(); }, 15000);
    const shown = () => { if (!document.hidden) void refreshDayUsage(); }; document.addEventListener('visibilitychange', shown);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', shown); };
  }, []);
  useEffect(() => { const timer = setTimeout(() => void refreshDayUsage(), 2000); return () => clearTimeout(timer); }, [usage]);
  const allProjects = useAllProjects((state) => state.on); const project = statusProject(rootDirectory, allProjects);
  // The start screen draws no tiles yet: the bar names no channels and no plan limits until it does.
  const startShown = useStartScreen((state) => state.shown);
  const channels = startShown ? [] : channelsOf(sessions); const places = placesUsed(sessions);
  // Each chat channel's turn, as one string so a reply streaming in does not draw the bar again.
  const turns = useChatStore((state) => channels.map((session) => chatTurnOf(session, sessions, state.threads) ?? '').join(' ')).split(' ');
  const jump = jumpToChannel;
  // shell.css counts the room the bar needs from the number of channels. An item with tr-sb-drop leaves whole when the bar
  // is short, instead of being cut off; those sit beside the spacer, in the order they leave, so no gap shows where one was.
  // Its mark and words are one tr-sb-inner, so they leave together.
  const savedWords = persistenceStatus in SAVED ? SAVED[persistenceStatus as keyof typeof SAVED] : 'Browser preview';
  return <footer className="app-statusbar tr-statusbar" style={{ '--sb-channels': channels.length } as CSSProperties}>
    {channels.map((session, index) => {
      const record = usageFor(session, usage); const state = channelState(session, record, (turns[index] || null) as Parameters<typeof channelState>[2]); const meta = CHANNEL_STATES[state];
      const tokens = channelTokensToday(sessions, session.id, usage);
      return <button key={session.id} className="tr-sb-cell tr-sb-channel" title={`${channelNameNow(session)}: ${meta.word.toLowerCase()}${session.attention ? ` · ${session.attention.message}` : ''}`} onClick={() => jump(session.id)}>
        <i className={`tr-sb-dot ${session.config.engine}`} aria-hidden="true" /><span className="tr-sb-number"><span className="tr-sb-ch">CH</span>{index + 1}</span>
        {/* The word, or only its glyph where the bar has no room for words; working takes the engine's colour. */}
        <span className={`tr-sb-state tr-state ${state === 'working' ? session.config.engine : state}`}><span className="tr-sb-glyph" aria-hidden="true">{meta.glyph}</span><span className="tr-sb-word">{meta.word}</span></span>
        {tokens > 0 && <span className="tr-sb-tokens" title="New tokens in this channel today (input outside the cache, plus output), across restarts, with every agent of a Round Table; cache reads not counted">{compact(tokens)} tok<span className="tr-sb-long">ens</span></span>}
      </button>;
    })}
    {/* How many of Trace's places are taken: a Round Table's agents take some without a tile, so the tiles alone do not say. */}
    {!startShown && <span className={`tr-sb-cell tr-sb-places ${places.full ? 'full' : ''}`} title={places.note}><span aria-hidden="true">{places.used}/{MAX_CHANNELS}<span className="tr-sb-word"> in use</span>{places.seated > 0 && <span className="tr-sb-seated"> · {places.seated} inside a Round Table</span>}</span><span className="tr-sr-only">{places.note}</span></span>}
    <span className="tr-sb-cell tr-sb-project tr-sb-drop" title={rootDirectory ?? undefined}><span className="tr-sb-inner"><Folder size={12} aria-hidden="true" /><span className="tr-sb-text">{project}</span></span></span>
    <span className="tr-spacer" />
    {/* The saved state in a word, with its sentence as the tooltip. Only a failure is spelled out. */}
    <span className={`tr-sb-cell storage-status tr-sb-drop ${persistenceStatus}`} data-testid="persistence-status" title={savedWords}>
      <span className="tr-sb-inner">{persistenceStatus === 'saved' ? <><Check size={12} aria-hidden="true" />Saved</> : persistenceStatus === 'saving' || persistenceStatus === 'loading' ? <><LoaderCircle size={12} className="spin" aria-hidden="true" />{persistenceStatus === 'saving' ? 'Saving…' : 'Loading…'}</> : persistenceStatus === 'error' ? <><CircleAlert size={12} aria-hidden="true" /><span className="tr-sb-error-words">{savedWords}</span></> : savedWords}</span>
    </span>
    {/* A chip that opens Usage, as the plan limits beside it do. The item that leaves a short bar whole is still the box
        around it (tr-sb-drop), so the chip is drawn inside it and leaves with it. */}
    <span ref={todayBox} className={`tr-sb-cell tr-sb-today tr-sb-drop ${budgetLevel} ${todayGone ? 'gone' : ''}`}>
      <button type="button" className="tr-sb-cell tr-sb-today-button" tabIndex={todayGone ? -1 : undefined} aria-hidden={todayGone || undefined} onClick={() => useWorkspaceStore.getState().setView('usage')}
        title={`${budgetNote}New tokens today ${today.others.length ? 'on all your computers' : 'on this computer'} (input outside the cache, plus output)${today.others.length ? `: this computer ${today.here.toLocaleString()}, ${today.others.map((item) => `${item.machine} ${item.tokens.toLocaleString()}`).join(', ')}. This computer's` : ''}${today.logs ? `${today.others.length ? '' : ','} from the agents' own records, in Trace or not: Claude ${today.logs.claude.toLocaleString()}, Codex ${today.logs.codex.toLocaleString()}${today.logs.gemini ? `, Gemini ${today.logs.gemini.toLocaleString()}` : ''}${today.logs.hermes ? `, Hermes ${today.logs.hermes.toLocaleString()}` : ''}` : `${today.others.length ? '' : ','} in Trace channels`}. Click for Usage.`}>
        <span className="tr-sb-inner"><Coins size={12} aria-hidden="true" />Today <b>{compact(today.tokens)} tok<span className="tr-sb-long">ens</span></b></span>{today.cost === null ? null : <span className="tr-sb-cost">{dollars(today.cost)}</span>}
      </button>
    </span>
    {!startShown && <PlanLimitCells />}
    <AssistantsCell />
    <NeedsYouCell />
  </footer>;
}

export { formatNumber };
