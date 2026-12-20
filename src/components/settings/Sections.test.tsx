import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SectionContent, saveQuietHours } from './Sections';
import { useSettingChanges } from '../../state/settings-section';
import type { QuietHours } from '../../../shared/bot-notify';

afterEach(() => { vi.unstubAllGlobals(); });

describe('a section opened by an old view name', () => {
  // Advanced tools are off by default (simple mode): G R or a link to Shared rules still shows the rules.
  it('shows the panel the view asked for while advanced tools are hidden', () => {
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} />)).not.toContain('Your shared instructions');
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} asked="rules" />)).toContain('Your shared instructions');
    // Applying the rules by themselves is everyone's to turn off: its switch is there in simple mode too.
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} />)).toContain('Apply shared rules automatically when a channel starts');
    // With the Shared rules panel shown, the switch is in it, and the section has one Shared rules heading.
    const shown = renderToStaticMarkup(<SectionContent section="memory" page={null} asked="rules" />);
    expect(shown.match(/Apply shared rules automatically when a channel starts/g)).toHaveLength(2 /* its label and its row's name */);
    expect(shown.match(/>Shared rules</g)).toHaveLength(1);
  });
  // Settings → Tools is only what the agents load (one grid, Add, no Project context paragraph); Trace's own plugins,
  // VS Code and event hooks are in Extend Trace (owner, 2026-12-12).
  it('shows what the agents get on Tools, and Trace plugins and VS Code on Extend Trace', () => {
    const tools = renderToStaticMarkup(<SectionContent section="tools" page={null} />);
    expect(tools).toContain('aria-label="What your agents get"'); expect(tools).toContain('Filter tools'); expect(tools).toContain('>Add<');
    expect(tools).not.toContain('Trace plugins'); expect(tools).not.toContain('Project context');
    const extend = renderToStaticMarkup(<SectionContent section="extend" page={null} />);
    expect(extend).toContain('Trace plugins'); expect(extend).toContain('VS Code');
  });
});

describe('quiet hours for bots (Alerts and budget)', () => {
  it('shows the switch in the Alerts card, off until the bots are read', () => {
    const html = renderToStaticMarkup(<SectionContent section="alerts" page={null} />);
    expect(html).toContain('data-setting="Quiet hours for bots"'); expect(html).toContain('phone alerts wait and come as one when quiet hours end');
  });
  it('saves at once and lists the change with an Undo that puts back what was there', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('window', { codingHub: { workbench: async (request: { quiet: QuietHours | null }) => { sent.push(request); return { ok: true, value: { bots: [], pausedAll: false, runnerRoutines: false, quiet: request.quiet } }; } } });
    const before = { from: '22:00', to: '07:00', timezone: 'Europe/London' }; const next = { ...before, to: '06:30' };
    expect(await saveQuietHours(next, before)).toEqual(next);
    const change = useSettingChanges.getState().changes[0]; expect(change).toMatchObject({ label: 'Quiet hours for bots', value: '22:00 to 06:30' });
    await change.undo(); expect(sent).toEqual([{ action: 'bot-quiet-hours', quiet: next }, { action: 'bot-quiet-hours', quiet: before }]);
    expect(await saveQuietHours(null, before)).toBeNull(); expect(useSettingChanges.getState().changes[0]).toMatchObject({ label: 'Quiet hours for bots', value: 'Off' });
    // One entry for the setting: the latest change replaces the earlier one in the list.
    expect(useSettingChanges.getState().changes.filter((item) => item.label === 'Quiet hours for bots')).toHaveLength(1);
  });
  it('says why the host refused a change, and lists nothing then', async () => {
    vi.stubGlobal('window', { codingHub: { workbench: async () => ({ ok: false, error: { code: 'LOCAL_DATA', message: 'bots-extra.json could not be read. Existing data was preserved.' } }) } });
    const listed = useSettingChanges.getState().changes.length;
    await expect(saveQuietHours({ from: '22:00', to: '07:00', timezone: 'UTC' }, null)).rejects.toThrow(/bots-extra.json could not be read/);
    expect(useSettingChanges.getState().changes).toHaveLength(listed);
  });
});

describe('Memory and rules, Alerts and budget', () => {
  // With the Shared rules panel (a wide card), Shared memory spans the row too, so two columns leave no empty half (A11).
  it('lays Shared memory across the section beside the Shared rules panel', () => {
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} asked="rules" />)).toMatch(/<article class="ui-card tr-settings-card tr-wide"[^>]*aria-label="Shared memory"/);
    expect(renderToStaticMarkup(<SectionContent section="memory" page={null} />)).toMatch(/<article class="ui-card tr-settings-card"[^>]*aria-label="Shared memory"/);
  });
  // The panel's cards are h3 under the section's h2, as every other card in Settings (A6).
  it('titles the Shared rules cards one level under the section', () => {
    const html = renderToStaticMarkup(<SectionContent section="memory" page={null} asked="rules" />);
    expect(html).toContain('<h3>Your shared instructions</h3>'); expect(html).toContain('<h3>Apply to projects</h3>'); expect(html).not.toMatch(/<h2>/);
  });
});

