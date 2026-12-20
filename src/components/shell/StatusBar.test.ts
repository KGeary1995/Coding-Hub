import { describe, expect, it, vi } from 'vitest';
import type { PlanLimits } from '../../../shared/plan-limits';
import type { Session } from '../../../shared/types';
import { useAllProjects, useWorktrees } from '../../state/projects';
import { useWorkspaceStore } from '../../state/workspace-store';
import { accountName, accountWarnings, jumpToChannel, pinnedReading, planEngines, planReading, rotatingReadings, scrollToTile, shownReading, statusProject, turningName } from './StatusBar';

const reading = (extra: Partial<PlanLimits> = {}): PlanLimits => ({ engine: 'claude', account: 'Default', windows: [], plan: null, checkedAt: '2026-11-18T10:00:00.000Z', error: null, ...extra });
const window = (label: string, usedPercent: number) => ({ label, usedPercent, resets: null });

describe('an engine’s plan cell in the status bar', () => {
  it('leaves whole when no account has a limit or an error', () => {
    expect(planReading([])).toBeNull();
    expect(planReading([reading(), reading({ account: 'Work' })])).toBeNull();
  });
  it('shows the default login’s 5-hour and weekly limits', () => {
    expect(planReading([reading({ account: 'Work', windows: [window('Session', 90)] }), reading({ windows: [window('Session', 12), window('Week', 40), window('Week (Fable)', 70)] })])).toEqual([window('Session', 12), window('Week', 40)]);
  });
  it('shows the fullest other limit when the login has neither of those', () => {
    expect(planReading([reading({ engine: 'codex', windows: [window('24 h', 20), window('Limit', 55)] })])).toEqual([window('Limit', 55)]);
  });
  it('keeps the cell, with nothing to count, for an error or when only another account has limits', () => {
    expect(planReading([reading({ error: 'Sign in to Claude Code to see its limits.' })])).toEqual([]);
    expect(planReading([reading(), reading({ account: 'Work', windows: [window('Week', 30)] })])).toEqual([]);
  });
});

describe('a named account in use that nears its cap', () => {
  const all = [reading({ windows: [window('Session', 12), window('Week', 40)] }), reading({ account: 'Work', windows: [window('Session', 30), window('Week', 92)] }), reading({ account: 'Side', windows: [window('Week', 80)] })];
  it('is named in the bar with its fullest limit, once a channel runs on it', () => {
    expect(accountWarnings(all, new Set(['Work']))).toEqual([{ account: 'Work', window: window('Week', 92) }]);
    expect(accountWarnings(all, new Set(['Work', 'Side']))).toEqual([{ account: 'Work', window: window('Week', 92) }, { account: 'Side', window: window('Week', 80) }]);
  });
  it('says nothing of an account no channel runs on, of one with room, or of the reading the cell already shows', () => {
    expect(accountWarnings(all, new Set())).toEqual([]);
    expect(accountWarnings([all[0], reading({ account: 'Work', windows: [window('Week', 74)] })], new Set(['Work']))).toEqual([]);
    expect(accountWarnings([reading({ windows: [window('Week', 95)] })], new Set(['Default']))).toEqual([]);
    expect(accountWarnings([reading(), reading({ account: 'Work', error: 'Sign in to Claude Code to see its limits.' })], new Set(['Work']))).toEqual([]);
  });
  it('names the default login near its cap while the cell shows another account, so no account at 75% or more is hidden (audit-all A1)', () => {
    const turning = [reading({ windows: [window('Week', 80)] }), reading({ account: 'Personal', windows: [window('Week', 95)] })];
    expect(accountWarnings(turning, new Set(['Personal']), turning[1])).toEqual([{ account: 'Default', window: window('Week', 80) }]);
    expect(accountWarnings(turning, new Set(['Personal']), turning[0])).toEqual([{ account: 'Personal', window: window('Week', 95) }]);
  });
  it('counts the default login once when it is signed in as a profile in use (audit-all A4)', () => {
    const same = [reading({ signedInAs: 'Work', windows: [window('Week', 92)] }), reading({ account: 'Work', windows: [window('Week', 92)] })];
    expect(accountWarnings(same, new Set(['Work']))).toEqual([]);
    expect(rotatingReadings(same, new Set(['Work']))).toEqual([]);
    // With a third account the two are still one turn.
    expect(rotatingReadings([...same, reading({ account: 'Personal', windows: [window('Week', 10)] })], new Set(['Work', 'Personal'])).map((item) => item.account)).toEqual(['Work', 'Personal']);
    // Signed in as a profile no channel uses: the default login stays.
    expect(rotatingReadings([...same, reading({ account: 'Personal', windows: [window('Week', 10)] })], new Set(['Personal'])).map((item) => item.account)).toEqual(['Default', 'Personal']);
  });
});

describe('how far a grid scrolls to show the channel a person jumps to', () => {
  // The grid shows 52 to 764 of the window.
  const view = { top: 52, bottom: 764 };
  it('does not move for a tile that shows whole', () => {
    expect(scrollToTile({ top: 52, bottom: 404 }, view)).toBe(0);
    expect(scrollToTile({ top: 412, bottom: 764 }, view)).toBe(0);
  });
  it('scrolls down until a tile below ends at the grid’s lower edge, and up until one above starts at its upper edge', () => {
    expect(scrollToTile({ top: 772, bottom: 1124 }, view)).toBe(360);
    expect(scrollToTile({ top: 600, bottom: 952 }, view)).toBe(188);
    expect(scrollToTile({ top: -308, bottom: 44 }, view)).toBe(-360);
    expect(scrollToTile({ top: 20, bottom: 372 }, view)).toBe(-32);
  });
  it('shows a tile taller than the grid from its top edge, where its header and request are', () => {
    expect(scrollToTile({ top: 772, bottom: 1672 }, view)).toBe(720);
    expect(scrollToTile({ top: 300, bottom: 1200 }, view)).toBe(248);
    expect(scrollToTile({ top: -100, bottom: 800 }, view)).toBe(-152);
  });
});

describe('the project in the status bar', () => {
  it('is the open project’s folder, and under All projects says it is where new channels start', () => {
    expect(statusProject(null, false)).toBe('No project'); expect(statusProject(null, true)).toBe('No project');
    expect(statusProject('C:\\Code\\SteelSeries-Claude-App', false)).toBe('SteelSeries-Claude-App');
    expect(statusProject('/code/alpha/', true)).toBe('New channels: alpha');
  });
});

describe('jumping to a channel of another project', () => {
  const channel = (id: string, cwd: string) => ({ id, title: id, config: { engine: 'shell' }, binding: { mode: 'independent', cwd }, status: 'idle', pid: null, runId: null, error: null, createdAt: '', endedAt: null, exitCode: null, logFile: null } as Session);
  const jump = (all: boolean) => {
    vi.stubGlobal('requestAnimationFrame', () => 0); useWorktrees.setState({ list: [], loaded: true });
    useWorkspaceStore.setState({ rootDirectory: '/code/alpha', sessions: [channel('a', '/code/alpha'), channel('b', '/code/beta')], focusedSessionId: null });
    useAllProjects.setState({ on: all }); jumpToChannel('b'); vi.unstubAllGlobals();
    return useWorkspaceStore.getState().rootDirectory;
  };
  it('opens that project, so its tile is in the grid', () => { expect(jump(false)).toBe('/code/beta'); });
  it('keeps the open project while All projects shows its tile already', () => { expect(jump(true)).toBe('/code/alpha'); expect(useAllProjects.getState().on).toBe(true); });
});

describe('which engines have a plan cell', () => {
  const on = { claude: true, codex: false, gemini: true };
  it('shows the engines used here, and Hermes once its readings have limits', () => {
    expect(planEngines(on, [])).toEqual(['claude', 'gemini']);
    expect(planEngines(on, [reading({ engine: 'hermes', error: 'no usage endpoint' })])).toEqual(['claude', 'gemini']);
    expect(planEngines(on, [reading({ engine: 'hermes', windows: [window('Day', 8)], kept: 'gateway gone' })])).toEqual(['claude', 'gemini', 'hermes']);
  });
});

describe('Claude’s plan cell with several accounts (the owner’s request of 2026-12-13)', () => {
  const claude = (account: string, week: number, extra: Partial<PlanLimits> = {}) => reading({ account, windows: [window('Week', week)], ...extra });
  it('labels available profiles when the default login has no reading', () => {
    const work = claude('Work', 22); const personal = claude('Personal', 32);
    const missing = reading({ error: 'Signed out' });
    expect(rotatingReadings([missing, work, personal], new Set(['Work']))).toEqual([work]);
    expect(rotatingReadings([missing, work, personal], new Set())).toEqual([work, personal]);
    expect(rotatingReadings([missing, claude('Other', 40, { engine: 'codex' })], new Set())).toEqual([]);
  });
  it.each(['codex', 'gemini'] as const)('rotates the default and active %s account together', (engine) => {
    const main = claude('Default', 12, { engine }); const work = claude('Work', 45, { engine });
    expect(rotatingReadings([main, work], new Set(['Work']))).toEqual([main, work]);
  });
  it('turns through the accounts that apply: the default login and each profile a channel runs on', () => {
    const all = [claude('Default', 23), claude('Personal', 10), claude('Work', 40)];
    expect(rotatingReadings(all, new Set(['Work'])).map((item) => item.account)).toEqual(['Default', 'Work']);
    expect(rotatingReadings(all, new Set(['Work', 'Personal'])).map((item) => item.account)).toEqual(['Default', 'Personal', 'Work']);
    // One that applies, or none: no turning, the cell is as before.
    expect(rotatingReadings(all, new Set())).toEqual([]); expect(rotatingReadings([claude('Default', 5)], new Set(['Default']))).toEqual([]);
    // An account with only an error has no limits to show.
    expect(rotatingReadings([claude('Default', 5), reading({ account: 'Work', error: 'Not signed in.' })], new Set(['Work']))).toEqual([]);
  });
  it('names each account by its profile, the default login by the profile it is signed in as, or Default', () => {
    expect(accountName(claude('Personal', 1))).toBe('Personal'); expect(accountName(claude('Default', 1))).toBe('Default');
    expect(accountName(claude('Default', 1, { signedInAs: 'Work' }))).toBe('Work'); expect(accountName(claude('Default', 1, { signedInAs: 'me@example.com' }))).toBe('Default');
  });
  it('keeps one near its cap in view until it drops, so turning never hides a warning', () => {
    const turning = [claude('Default', 23), claude('Work', 82), claude('Personal', 95)];
    expect(pinnedReading(turning)?.account).toBe('Personal');
    for (const step of [0, 1, 2, 3]) expect(shownReading(turning, step, false).account).toBe('Personal');
    const calm = [claude('Default', 23), claude('Work', 40)];
    expect(pinnedReading(calm)).toBeNull(); expect([0, 1, 2].map((step) => shownReading(calm, step, false).account)).toEqual(['Default', 'Work', 'Default']);
  });
  it('with less motion asked for, shows the fullest first and steps on only when pressed', () => {
    const calm = [claude('Default', 23), claude('Work', 40), claude('Personal', 10)];
    expect([0, 1, 2].map((step) => shownReading(calm, step, true).account)).toEqual(['Work', 'Default', 'Personal']);
  });
  it('has one name that lists every account, so a screen reader is not told each turn', () => {
    expect(turningName([claude('Default', 23), claude('Work', 40.4)])).toBe('limits: Default, Week 23%; Work, Week 40%');
  });
});

