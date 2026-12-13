import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GettingStarted, guideShown, guideSteps, stepAction } from './GettingStarted';

describe('the getting started guide', () => {
  it('shows nothing before the saved settings have arrived', () => { expect(renderToStaticMarkup(<GettingStarted />)).toBe(''); });
  it('ticks the steps that have happened and offers to do the next ones', () => {
    const steps = guideSteps({ root: 'C:/code/app', running: false, turned: false, checked: false, phoneSeen: false });
    expect(steps.map((step) => step.done)).toEqual([true, false, false, false, false]);
    expect(steps[0].action).toBeNull(); expect(steps[1].action?.label).toBe('Add Claude Code');
    expect(steps[1].text).toContain('Claude Code, Codex or Gemini');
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
});
