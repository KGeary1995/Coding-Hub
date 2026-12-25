import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { crampedFor, foldsNow, GettingStarted, guideOpen, guideSaw, guideShown, guideSteps, stepAction } from './GettingStarted';
import { unfoldGuide, useGuideStore } from '../state/guide-store';

describe('the getting started guide', () => {
  it('shows nothing before the saved settings have arrived', () => { expect(renderToStaticMarkup(<GettingStarted />)).toBe(''); });
  it('ticks the steps that have happened and offers to do the next ones', () => {
    const steps = guideSteps({ root: 'C:/code/app', running: false, turned: false, checked: false, phoneSeen: false });
    expect(steps.map((step) => step.done)).toEqual([true, false, false, false, false]);
    expect(steps[0].action).toBeNull(); expect(steps[1].action?.label).toBe('New channel');
    expect(steps[1].text).toContain('say what you want done and press Enter');
    expect(guideSteps({ root: 'x', running: true, turned: true, checked: true, phoneSeen: true }).every((step) => step.done)).toBe(true);
  });
  it('stands in the start screen’s layout while it shows, and floats only once a project is open', () => {
    const base = { loaded: true, seen: false, view: 'workspace' };
    expect(guideShown({ ...base, startShown: true, inline: true })).toBe(true); expect(guideShown({ ...base, startShown: true, inline: false })).toBe(false);
    expect(guideShown({ ...base, startShown: false, inline: false })).toBe(true); expect(guideShown({ ...base, startShown: false, inline: true })).toBe(false);
    // The first step's button is the start screen's own main action, so the inline guide does not repeat it.
    const steps = guideSteps({ root: null, running: false, turned: false, checked: false, phoneSeen: false });
    expect(steps[0].action?.label).toBe('Open project'); expect(stepAction(steps[0], 0, true)).toBe(false); expect(stepAction(steps[0], 0, false)).toBe(true); expect(stepAction(steps[1], 1, true)).toBe(true);
  });
  it('folds by itself as a channel comes to need you or the window gets too small, and stays open once unfolded (audit 1.72 A2)', () => {
    const calm = { waiting: false, cramped: false };
    // The first look is not a change: a window small from the start does not fold it (audit-all A5).
    expect(foldsNow(null, calm)).toBe(false); expect(foldsNow(null, { waiting: false, cramped: true })).toBe(false); expect(foldsNow(null, { waiting: true, cramped: true })).toBe(false);
    expect(foldsNow(calm, { waiting: true, cramped: false })).toBe(true); expect(foldsNow(calm, { waiting: false, cramped: true })).toBe(true);
    // Unfolded again while a channel still waits: no fold until something new starts.
    expect(foldsNow({ waiting: true, cramped: false }, { waiting: true, cramped: false })).toBe(false);
    expect(foldsNow({ waiting: true, cramped: true }, { waiting: false, cramped: true })).toBe(false);
  });
  it('folds only on a change while Trace is open, and a drawing again does not fold one the person unfolded (audit-all A5)', () => {
    useGuideStore.setState({ open: true, autoFolded: false, last: null });
    guideSaw({ waiting: false, cramped: true }); expect(useGuideStore.getState().autoFolded).toBe(false);
    guideSaw({ waiting: true, cramped: true }); expect(useGuideStore.getState().autoFolded).toBe(true);
    unfoldGuide(); expect(useGuideStore.getState()).toMatchObject({ open: true, autoFolded: false });
    // Unmounted and drawn again (another view and back) with nothing new: it stays open.
    guideSaw({ waiting: true, cramped: true }); guideSaw({ waiting: true, cramped: true }); expect(useGuideStore.getState().autoFolded).toBe(false);
    // Something new starts: it folds again.
    guideSaw({ waiting: false, cramped: true }); guideSaw({ waiting: true, cramped: true }); expect(useGuideStore.getState().autoFolded).toBe(true);
  });
  it('does not fold the start screen’s guide by itself, only by the person’s own fold (audit-all A5)', () => {
    expect(guideOpen({ open: true, autoFolded: true }, true)).toBe(true); expect(guideOpen({ open: true, autoFolded: true }, false)).toBe(false);
    expect(guideOpen({ open: false, autoFolded: false }, true)).toBe(false); expect(guideOpen({ open: true, autoFolded: false }, false)).toBe(true);
  });
  it('counts a window too small beside the channels from its page size, Interface scale included', () => {
    expect(crampedFor(1920, 1080, 1)).toBe(false); expect(crampedFor(1280, 720, 1)).toBe(false);
    expect(crampedFor(1280, 720, 1.25)).toBe(true); expect(crampedFor(1024, 900, 1)).toBe(true); expect(crampedFor(1600, 600, 1)).toBe(true);
  });
});
