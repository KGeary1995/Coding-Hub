import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentPage, AgentsSection, KeptNote, NotInstalled, onButMissing } from './AgentsSection';
import { savingNote } from './SettingsArea';
import { AccessibilityControls } from '../AccessibilityControls';
import type { AccountConnection } from '../../../shared/accounts';
import type { PlanLimits } from '../../../shared/plan-limits';

const reading = (extra: Partial<PlanLimits> = {}): PlanLimits => ({ engine: 'hermes', account: 'Default', windows: [{ label: 'Day', usedPercent: 8, resets: null }], plan: null, checkedAt: new Date().toISOString(), error: null, ...extra });

describe('an agent’s plan limits in Settings → Agents', () => {
  it('says when a kept reading was read, with why on hover, as Usage does', () => {
    expect(renderToStaticMarkup(<KeptNote limits={reading({ kept: 'No gateway.' })} />)).toMatch(/^<small class="tr-agent-kept" title="No gateway\.">as of .+<\/small>$/);
  });
  it('says nothing for a reading the last check read', () => {
    expect(renderToStaticMarkup(<KeptNote limits={reading()} />)).toBe('');
  });
});

const gemini = { provider: 'gemini', installed: false, state: 'not-authenticated', canLogin: false, message: 'Gemini (agy) was not found on PATH.' } as AccountConnection;
describe('Settings → Agents', () => {
  it('stands the agents’ cards on the section, not in a card, with one Add an agent', () => {
    const html = renderToStaticMarkup(<AgentsSection />);
    expect(html).toContain('<section class="tr-agent-group tr-wide" aria-labelledby="your-agents-title">');
    expect(html).not.toMatch(/<article class="ui-card[^"]*"[^>]*aria-label="Your agents"/);
    expect(html.match(/>Add an agent</g)).toHaveLength(1);
  });
  it('says a switched-on agent is not installed, with where to install it, and keeps its switch as it is', () => {
    expect(onButMissing(true, gemini)).toBe(true); expect(onButMissing(false, gemini)).toBe(false); expect(onButMissing(true, { ...gemini, installed: true })).toBe(false); expect(onButMissing(true, undefined)).toBe(false);
    const html = renderToStaticMarkup(<NotInstalled engine="gemini" />);
    expect(html).toContain('New channels can use Gemini CLI once it is.'); expect(html).not.toContain('ui-banner warning tr-agent-missing'); expect(html).toContain('>How to install</button>'); expect(html).toContain('role="note"');
  });
  it('has the agents’ tabs in the page’s title card, and Change for every agent going forward', () => {
    vi.stubGlobal('window', {});
    const html = renderToStaticMarkup(<AgentPage id="claude" />);
    expect(/<header class="tr-agent-title"[\s\S]*<\/header>/.exec(html)![0]).toContain('<nav class="tr-agent-tabs" aria-label="Agents">');
    expect(html).toMatch(/Change for every agent<svg[^>]*lucide-chevron-right/);
    vi.unstubAllGlobals();
  });
});
describe('the panel beside a section', () => {
  it('says how a section saves where it is not only settings that save themselves', () => {
    expect(savingNote('appearance', null, false)).toMatch(/^Every setting here saves as soon as you change it/);
    expect(savingNote('memory', null, true)).toContain('Shared rules are a draft until you press Save and apply');
    expect(savingNote('memory', null, false)).toMatch(/^Every setting/);
    expect(savingNote('memory', 'notes', true)).toContain('Save handoff');
    expect(savingNote('agents', 'agent:claude', false)).toContain('changed once, in the Agents section');
  });
});
describe('Display and keyboard', () => {
  it('is one setting per row, each switch with its words, and keeps the technical words one step away', () => {
    const html = renderToStaticMarkup(<AccessibilityControls />);
    for (const name of ['Interface scale', 'Information density', 'Higher contrast', 'Screen reader support in terminals', 'Keyboard shortcuts']) expect(html).toContain(`data-setting="${name}"`);
    expect(html).toContain('aria-describedby="screen-reader-terminals-hint"'); expect(html).toContain('id="screen-reader-terminals-hint"');
    expect(html).not.toMatch(/stay in this Electron profile/); expect(html).toContain('Electron profile on this computer');
  });
});
