import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RESTING_SECONDS, ScopeStrip, traceState } from './ScopeStrip';

const strip = (props: Partial<Parameters<typeof ScopeStrip>[0]>) => renderToStaticMarkup(<ScopeStrip sessionId="s1" state="working" engine="codex" limit={null} limitLabel="Context 13% (near its limit from 80%)" {...props} />);

describe('a channel’s footer', () => {
  it('in the header, says the same in short: the meter and share, "today", the trace without its rate line', () => {
    const head = strip({ limit: 0.41, tokens: 1_700_000, engine: 'claude', place: 'head' });
    expect(head).toContain('in-head'); expect(head).toContain('<b class="tr-foot-value ok">41%</b>'); expect(head.match(/<i[ >]/g)).toHaveLength(6); expect(head).toContain('</b> today</span>'); expect(head).not.toContain('tr-foot-long');
    expect(head).toContain('tr-scope-trace'); expect(head).not.toContain('chars/s</span>'); expect(head).toContain('Terminal output over the last two minutes');
    expect(strip({ tokens: 5 })).toContain('in-foot');
    // An amount in context has no meter to name it: it says "in context" in words, drawn quieter than a share.
    expect(strip({ contextUsed: 145, tokens: 250, engine: 'claude', place: 'head' })).toContain('<b class="tr-foot-value amount">145</b><span class="tr-foot-ctx"> in context</span></span>');
  });
  it('draws a share as a level meter with its percentage, named by the meter', () => {
    const html = strip({ limit: 0.13, tokens: 105 });
    expect(html).toContain('role="meter" aria-label="Context 13% (near its limit from 80%)"'); expect(html).toContain('aria-valuenow="13"');
    // Ten segments in the footer, of which the 13% reaches into two.
    expect(html.match(/<i[ >]/g)).toHaveLength(10); expect(html.match(/<i class="on">/g)).toHaveLength(2);
    expect(html).toContain('<b class="tr-foot-value ok">13%</b>');
    expect(html).toContain('<b class="tr-foot-value">105</b> <span class="tr-foot-long">tokens </span>today');
  });
  it('turns the meter and its share orange from 75% and red from 90%, and never lights more than every segment', () => {
    expect(strip({ limit: 0.74 })).toContain('class="ui-level ok tr-scope-limit"');
    expect(strip({ limit: 0.8 })).toContain('<b class="tr-foot-value warning">80%</b>'); expect(strip({ limit: 0.8 })).toContain('class="ui-level warning tr-scope-limit"');
    const html = strip({ limit: 1.2 });
    expect(html).toContain('class="ui-level critical tr-scope-limit"'); expect(html.match(/<i class="on">/g)).toHaveLength(10); expect(html).toContain('aria-valuetext="120%"'); expect(html).toContain('<b class="tr-foot-value critical">120%</b>');
  });
  it('shows only the amount, with no meter, where the CLI reports no window: an empty track read as 0%', () => {
    const html = strip({ engine: 'claude', contextUsed: 145_000, tokens: 250 });
    expect(html).not.toContain('ui-level'); expect(html).not.toContain('role="meter"'); expect(html).not.toContain('%');
    // The label is read out here: no meter carries the name.
    expect(html).toContain('<b class="tr-foot-value amount">145k</b><span class="tr-foot-ctx"> in context</span>');
    expect(html).toContain('Claude Code does not report its context window');
  });
  it('says nothing of context before the first report, and still counts the tokens', () => {
    const html = strip({ engine: 'claude', tokens: 0 });
    expect(html).not.toContain('Context'); expect(html).toContain('<b class="tr-foot-value">0</b> <span class="tr-foot-long">tokens </span>today');
  });
  it('names the meter for what it measures when it falls back to the channel’s budget', () => {
    const html = strip({ limit: 0.4, limitName: 'Budget', limitLabel: 'Channel budget 40% used (near its limit from 80%)' });
    expect(html).toContain('<span class="tr-foot-label" aria-hidden="true">Budget</span>'); expect(html).not.toContain('>Context<');
  });
  it('draws no output trace for a chat channel, which has no terminal output to trace', () => {
    const html = strip({ chat: true, limit: 0.13, tokens: 105 });
    expect(html).not.toContain('tr-scope-plot'); expect(html).not.toContain('chars/s'); expect(html).toContain('<span class="tr-foot-long">tokens </span>today');
  });
  it('gives a Terminal channel only the output trace and its rate', () => {
    const html = strip({ engine: 'shell', limit: 0.5, tokens: 900 });
    expect(html).not.toContain('tr-foot-item'); expect(html).toContain('tr-scope-trace'); expect(html).toContain('0 chars/s');
  });
  it('shows a Gemini CLI channel’s <span class="tr-foot-long">tokens </span>today, a dash until they are measured, and no context: it reports no window', () => {
    const measured = strip({ engine: 'gemini', tokens: 525_509 });
    expect(measured).toContain('<b class="tr-foot-value">525.5k</b> <span class="tr-foot-long">tokens </span>today'); expect(measured).not.toContain('Context'); expect(measured).not.toContain('ui-level'); expect(measured).toContain('tr-scope-trace');
    // Not measured is a dash; a counted zero is 0.
    expect(strip({ engine: 'gemini', tokens: null })).toContain('<b class="tr-foot-value">—</b> <span class="tr-foot-long">tokens </span>today');
    expect(strip({ engine: 'gemini', tokens: 0 })).toContain('<b class="tr-foot-value">0</b> <span class="tr-foot-long">tokens </span>today');
  });
  it('draws a trace faint once its output is past, so an old burst is not read as work now (audit 1.72, F17)', () => {
    const quiet = Array(120).fill(0); expect(traceState(quiet)).toBe('quiet');
    const old = [...quiet]; old[10] = 400; expect(traceState(old)).toBe('resting');
    const now = [...quiet]; now[120 - RESTING_SECONDS] = 5; expect(traceState(now)).toBe('live');
  });
});
