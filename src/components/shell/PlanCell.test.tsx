import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlanLimits } from '../../../shared/plan-limits';
import { PlanCell } from './StatusBar';

const reading = (account: string, week: number): PlanLimits => ({ engine: 'claude', account, windows: [{ label: 'Week', usedPercent: week, resets: null }], plan: null, checkedAt: '2026-12-13T10:00:00.000Z', error: null });
const cell = (all: PlanLimits[], inUse: string[]) => renderToStaticMarkup(<PlanCell engine="claude" all={all} stale={false} inUse={new Set(inUse)} />);

describe('Claude’s plan cell as drawn (the owner’s request of 2026-12-13)', () => {
  it('names the account it shows, and has one name for a screen reader that does not change with the turns', () => {
    const html = cell([reading('Default', 23), reading('Personal', 12)], ['Personal']);
    expect(html).toContain('<span class="tr-sb-plan-account">Default</span>');
    expect(html).toContain('<span class="tr-sr-only">limits: Default, Week 23%; Personal, Week 12%</span>');
    expect(html).toMatch(/class="tr-sb-plan-reading turning" aria-hidden="true"/);
  });
  it('shows an account near its cap first, and lists every account in its tooltip', () => {
    const html = cell([reading('Default', 23), reading('Work', 91)], ['Work']);
    expect(html).toContain('<span class="tr-sb-plan-account">Work</span>'); expect(html).toContain('Claude · Work · checked');
  });
  it('pinned on another account, still names the default login near its cap (audit-all A1)', () => {
    const html = cell([reading('Default', 80), reading('Personal', 95)], ['Personal']);
    expect(html).toMatch(/class="tr-sb-plan-account">[^<]*Personal<\/span>/); expect(html).toContain('<span class="tr-sb-account warning">Default 80%</span>');
  });
  it('is as before with one account that applies: no account name, nothing turning', () => {
    const html = cell([reading('Default', 23), reading('Personal', 12)], []);
    expect(html).toContain('tr-sb-plan'); expect(html).not.toContain('tr-sb-plan-account'); expect(html).not.toContain('turning'); expect(html).not.toContain('tr-sr-only');
  });
});

describe('a plan cell whose reading is an earlier one, kept while its check fails', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('keeps %s’s numbers, dimmed, with when they were read and why', (engine) => {
    const html = renderToStaticMarkup(<PlanCell engine={engine} all={[{ ...reading('Default', 40), engine, kept: 'It did not answer.' }]} stale={false} inUse={new Set()} />);
    expect(html).toContain('tr-sb-plan stale'); expect(html).toContain('40%'); expect(html).toContain('as of'); expect(html).toContain('It did not answer.'); expect(html).not.toContain('Last check failed');
  });
  it.each(['claude', 'codex', 'gemini'] as const)('marks a second %s account’s earlier number as old, and only that one', (engine) => {
    const draw = (own: string | null, work: string | null) => renderToStaticMarkup(<PlanCell engine={engine} all={[{ ...reading('Default', 95), engine, kept: own }, { ...reading('Work', 82), engine, kept: work }]} stale={false} inUse={new Set(['Work'])} />);
    const second = draw(null, 'It did not answer.'); expect(second).toContain('<span class="tr-sb-account warning kept">Work 82%</span>'); expect(second).not.toMatch(/tr-sb-plan [^"]*kept/);
    const own = draw('It did not answer.', null); expect(own).toContain('<span class="tr-sb-account warning">Work 82%</span>'); expect(own).toMatch(/tr-sb-plan stale kept/);
  });
});
