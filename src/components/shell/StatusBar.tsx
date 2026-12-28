import { useEffect, useState } from 'react';
import { limitLevel, refreshPlanLimits, resetText, setPlanLimits, usePlanLimits } from '../../state/plan-limits-store';
import { leadOf, useWorkspaceStore } from '../../state/workspace-store';
import { openChannel, stageNow, toggleSidebar, useSidebar } from '../../state/sidebar';
import { useHubStore, formatNumber } from '../../state/hub-store';
import { todayTotals } from '../../state/channel-state';
import { useStartScreen } from '../../state/start-screen';
import { focusTerminal } from '../../runtime/terminals';
import { PLAN_NAME, distinctAccounts, readingTime, sameLogin, type LimitWindow, type PlanLimits } from '../../../shared/plan-limits';
import { dayTotal, refreshDayUsage, useDayUsage } from '../../state/day-usage-store';
import { NeedsYouCell } from './NeedsYou';
import { askConnector, connectorNote, useConnector } from '../../state/connector-store';
import { openSettings } from '../../state/settings-section';
import { Bot, CircleAlert, PanelLeft, TriangleAlert } from 'lucide-react';
import { useAccountStore } from '../../state/account-store';
import { LevelMeter } from '../LevelMeter';
import { ENGINE_ICONS } from '../tile/engine-icons';
import { BUILT_IN_ENGINES, type EngineUse } from '../../../shared/engine-use';
import { useEngineUse } from '../../state/engine-use';

import { compact } from './compact';
export { compact };

/**
 * A channel's tile in the workspace, or null where it is not drawn: another one is large, it is marked finished, or its
 * drawing failed. Found by its channel, not its place: the grid draws only the open channels.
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
 * Shows a channel and focuses its terminal or message box (as Alt+1–9 does): in the grid, while that is what the workspace
 * shows and the channel is in it, scrolled to its tile, since a terminal takes the focus without scrolling to it; else large.
 */
export function jumpToChannel(id: string) {
  const state = useWorkspaceStore.getState();
  // A Round Table's hidden seat is answered in its lead's tile.
  id = leadOf(state.sessions, id)?.id ?? id;
  if (stageNow().kind === 'grid' && !useSidebar.getState().finished.includes(id)) { useSidebar.setState({ drawer: false }); state.setView('workspace'); } else openChannel(id);
  requestAnimationFrame(() => {
    focusTerminal(id);
    const tile = channelTile(id); const grid = tile?.closest('.session-grid-container');
    if (tile && grid) grid.scrollTop += scrollToTile(tile.getBoundingClientRect(), grid.getBoundingClientRect());
  });
}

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
 * is ever out of sight, the default login included while the cell is pinned on another (audit-all A1). `kept`: an earlier reading's.
 */
export function accountWarnings(all: PlanLimits[], inUse: ReadonlySet<string>, shown: PlanLimits | undefined = all.find((item) => item.account === 'Default') ?? all[0]): { account: string; window: LimitWindow; kept?: true }[] {
  return applyingReadings(all, inUse).filter((item) => item !== shown && !(shown && sameLogin(item, shown)))
    .map((item) => ({ account: accountName(item), window: item.windows.reduce((fullest, window) => window.usedPercent > fullest.usedPercent ? window : fullest), ...(item.kept ? { kept: true as const } : {}) }))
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
export function PlanLimitCells() {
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
    // Read by the host on its own: a failed check tried again (PlanLimitsService), Hermes' plan once a Hermes chat's gateway is up (main.ts watchHermes).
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
    const bar = cell?.closest('.app-statusbar, .tr-side-status'); if (!bar) { setHeld(false); return; }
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
  // The bar's reading is an earlier one, kept while the check cannot read it (keptReading): dimmed as a stale one is, without the failure mark.
  const older = Boolean((current ?? all.find((item) => item.account === 'Default') ?? all[0]).kept);
  // Every account near a cap that the cell does not show now. Turning, none is near one unless one is pinned, and then each other one is named, the default login too.
  const warnings = current ? accountWarnings(all, inUse, current) : accountWarnings(all, inUse);
  const EngineIcon = ENGINE_ICONS[engine === 'hermes' ? 'custom' : engine];
  // When each reading was taken, and first of all that the last check failed: the numbers then are that old.
  const title = (stale ? 'The last check failed, so these are earlier readings.\n\n' : '') + (turning.length && !all.some((item) => item.account === 'Default' && item.windows.length) ? 'Default login limits unavailable. Showing named accounts with readings, prioritizing accounts in use.\n\n' : turning.length ? `The bar shows each account in use in turn${reduced ? ' (press it for the next)' : ''}, and keeps one near a limit in view.\n\n` : all.length > 1 ? 'The bar shows the default login, and any account in use that is near a limit.\n\n' : '') + all.map((item) => `${PLAN_NAME[engine]}${all.length > 1 || item.account !== 'Default' ? ` · ${item.account}` : ''}${item.plan ? ` (${item.plan})` : ''} · ${item.kept ? 'as of' : 'checked'} ${readingTime(item.checkedAt)}\n${item.kept ? `  The last reading, shown until a check reads it again: ${item.kept}\n` : ''}${item.error ?? item.windows.map((window) => `  ${window.label}: ${window.usedPercent}% used${resetText(window) ? `, resets ${resetText(window)}` : ''}`).join('\n')}${item.credit ? `\n  ${item.credit} credit left` : ''}${item.note ? `\n  ${item.note}` : ''}`).join('\n\n');
  // Turning, the cell has one name that lists every account and does not change, so a screen reader is not told each turn.
  const press = () => { if (turning.length > 1 && reduced && !pinned) setStep((at) => at + 1); else useWorkspaceStore.getState().setView('usage'); };
  return <button ref={setCell} className={`tr-sb-cell tr-sb-plan ${stale || older ? 'stale' : ''} ${older ? 'kept' : ''}`} data-held={held || undefined} title={title} onClick={press}>
    {/* The engine's own mark, as on its tiles: a shape as well as a colour, so the chip still says whose limits these are when its name has left. */}
    <EngineIcon className={`tr-sb-engine tr-state ${engine}`} size={12} aria-hidden="true" /><span className="tr-sb-plan-name">{PLAN_NAME[engine]}</span>
    {turning.length > 0 && <span className="tr-sr-only">{turningName(turning)}</span>}
    <span key={current?.account ?? 'one'} className={`tr-sb-plan-reading ${turning.length ? 'turning' : ''}`} aria-hidden={turning.length > 0 || undefined}>
      {current && <span className="tr-sb-plan-account">{accountName(current)}</span>}
      {shown.length ? shown.map((window, index) => <span key={window.label} className={`tr-sb-window ${limitLevel(window.usedPercent)} ${index === kept ? 'worst' : ''}`}><small><Words short={SHORT[window.label] ?? window.label} long={LONG[window.label] ?? window.label} /></small><LevelMeter className="tr-sb-meter" percent={window.usedPercent} segments={5} decorative /> {Math.round(window.usedPercent)}%</span>) : <span className="tr-sb-window worst"><span className="tr-sb-long">limits </span>unknown</span>}
    </span>
    {warnings.map(({ account, window, kept }) => <span key={account} className={`tr-sb-account ${limitLevel(window.usedPercent)}${kept ? ' kept' : ''}`}>{account} {Math.round(window.usedPercent)}%</span>)}
    {stale && <TriangleAlert className="tr-sb-stale" size={12} aria-label="Last check failed" />}
  </button>;
}

/** The saved state in words. */
const SAVED = { saved: 'Workspace saved locally', saving: 'Saving workspace…', error: 'Storage needs attention', loading: 'Loading workspace…' } as const;
const savedWords = (status: string) => status in SAVED ? SAVED[status as keyof typeof SAVED] : 'Browser preview';
/** An assistant in the cloud can read or act on channels here (the Trace connector): said for as long as it can, wherever the person is. */
export function AssistantsCell() {
  const note = useConnector((state) => connectorNote(state.status)); const preview = useConnector((state) => state.status?.preview);
  useEffect(() => { void askConnector().catch(() => {}); }, []);
  // Asked again only where the feature is there at all; the relay connects and drops by itself.
  useEffect(() => { if (!preview) return; const timer = setInterval(() => void askConnector().catch(() => {}), 5000); return () => clearInterval(timer); }, [preview]);
  return note ? <button type="button" className="tr-sb-cell tr-sb-assistants" title={note} aria-label={note} onClick={() => openSettings('devices')}><Bot size={12} aria-hidden="true" /></button> : null;
}

/** Today's new tokens against the daily budgets in Settings (amber from the warning share, red once one is used up), read again while it is drawn. */
export function useToday() {
  const usage = useHubStore((state) => state.usage);
  const logs = useDayUsage((state) => state.usage);
  const today = dayTotal(logs, todayTotals(usage));
  const preferences = useHubStore((state) => state.preferences); const share = Math.max(preferences.dailyTokens ? today.tokens / preferences.dailyTokens : 0, preferences.dailyCost && today.cost !== null ? today.cost / preferences.dailyCost : 0);
  const level = share >= 1 ? 'critical' : share >= (preferences.limitWarning ?? 80) / 100 ? 'warning' : '';
  // The CLIs' logs are read every 15 s while the window shows (each read blocks the host briefly), at once when it shows
  // again, and soon after Trace's own channels report usage.
  useEffect(() => {
    void refreshDayUsage(); const timer = setInterval(() => { if (!document.hidden) void refreshDayUsage(); }, 15000);
    const shown = () => { if (!document.hidden) void refreshDayUsage(); }; document.addEventListener('visibilitychange', shown);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', shown); };
  }, []);
  useEffect(() => { const timer = setTimeout(() => void refreshDayUsage(), 2000); return () => clearTimeout(timer); }, [usage]);
  const title = `${share > 0 ? `${Math.round(share * 100)}% of today's budget. ` : ''}New tokens today ${today.others.length ? 'on all your computers' : 'on this computer'} (input outside the cache, plus output)${today.others.length ? `: this computer ${today.here.toLocaleString()}, ${today.others.map((item) => `${item.machine} ${item.tokens.toLocaleString()}`).join(', ')}. This computer's` : ''}${today.logs ? `${today.others.length ? '' : ','} from the agents' own records, in Trace or not: Claude ${today.logs.claude.toLocaleString()}, Codex ${today.logs.codex.toLocaleString()}${today.logs.gemini ? `, Gemini ${today.logs.gemini.toLocaleString()}` : ''}${today.logs.hermes ? `, Hermes ${today.logs.hermes.toLocaleString()}` : ''}` : `${today.others.length ? '' : ','} in Trace channels`}. Click for Usage.`;
  return { today, level, title };
}

/** Saving goes on unseen (read out only); a failure is shown, in the place its bar gives it (`shown`). */
export function SaveState({ shown }: { shown: string }) {
  const status = useWorkspaceStore((state) => state.persistenceStatus); const failed = status === 'error';
  return <span className={`storage-status ${status} ${failed ? shown : 'tr-sr-only'}`} data-testid="persistence-status" title={failed ? savedWords(status) : undefined}>{failed && <CircleAlert size={12} aria-hidden="true" />}<span className="tr-sb-error-words">{status === 'saved' ? 'Saved' : savedWords(status)}</span></span>;
}

/**
 * The status bar, drawn only while the sidebar is hidden, with only what must stay in sight then (the owner, 2026-12-24:
 * "the footer feels very cluttered"): the way back to the sidebar, plan limits, an assistant that can read or act, Needs
 * you, and a save that failed. Channels, the project and today's usage are the sidebar's.
 */
export function StatusBar() {
  // The start screen names no plan limits until its channels are drawn.
  const startShown = useStartScreen((state) => state.shown);
  return <footer className="app-statusbar tr-statusbar">
    <button type="button" className="icon-button small tr-sb-show" aria-label="Show the sidebar" title="Show the sidebar" onClick={toggleSidebar}><PanelLeft size={14} aria-hidden="true" /></button>
    <span className="tr-spacer" />
    <SaveState shown="tr-sb-cell" />
    {!startShown && <PlanLimitCells />}
    <AssistantsCell />
    <NeedsYouCell />
  </footer>;
}

export { formatNumber };
