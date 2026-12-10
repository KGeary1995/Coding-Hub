import { describe, expect, it } from 'vitest';
import { findSettings, SETTINGS_GROUPS, SETTINGS_INDEX, SETTINGS_SECTIONS } from './settings-index';

const names = (query: string) => findSettings(query).map((entry) => entry.name);

describe('Find a setting', () => {
  it('finds a setting by its name, whatever the case and the spaces around it', () => {
    expect(names('font')).toEqual(['Terminal font size', 'Smaller on a laptop\'s screen']);
    expect(names('  HIGHER   contrast ')).toEqual(['Higher contrast']);
    expect(names('daily budget')).toEqual(['Daily token budget', 'Daily cost budget in USD']);
  });
  it('finds a setting by another word for it', () => {
    expect(names('startup')).toEqual(['Open Trace when you sign in']);
    expect(names('theme')).toEqual(['Interface scale', 'Information density', 'Higher contrast']);
    expect(names('update')[0]).toBe('Application updates');
    expect(names('pair')).toEqual(['Phone access', 'Discord']);
    expect(names('crash')).toContain('Application stability & crash diagnostics');
  });
  it('finds every setting of a section by the section\'s name, after the settings named so themselves', () => {
    expect(names('backup')).toEqual(['Local backup and recovery', 'Local storage']);
    expect(names('phone')[0]).toBe('Phone access'); expect(names('phone')).toContain('Other computers');
    expect(findSettings('phone and computers').every((entry) => entry.section === 'devices')).toBe(true);
  });
  it('finds advanced settings too, marked as advanced', () => {
    expect(findSettings('event hooks')).toEqual([expect.objectContaining({ name: 'Event hooks', section: 'tools', advanced: true })]);
    expect(names('pricing')).toEqual(['Model pricing']);
    expect(names('advanced')).toEqual(['Show advanced tools']);
  });
  it('finds nothing for nothing typed, or for words no setting has', () => {
    expect(findSettings('')).toEqual([]); expect(findSettings('   ')).toEqual([]); expect(findSettings('no such thing')).toEqual([]);
    expect(findSettings('phone backup')).toEqual([]);
  });
  it('finds what Agent setup held, now in Settings', () => {
    expect(names('mcp')[0]).toBe('What your agents can use'); expect(names('sign in')).toContain('Accounts & connections');
    expect(findSettings('aider')).toEqual([expect.objectContaining({ name: 'Add an agent', section: 'agents' })]);
    expect(names('rules')).toContain('Shared rules');
  });
  it('names each setting once, in a section that exists, and each saved preference in one section', () => {
    const all = SETTINGS_INDEX.map((entry) => entry.name); expect(new Set(all).size).toBe(all.length);
    const ids: string[] = SETTINGS_SECTIONS.map((section) => section.id);
    for (const entry of SETTINGS_INDEX) if (entry.section) expect(ids).toContain(entry.section);
    for (const section of SETTINGS_SECTIONS) expect(SETTINGS_GROUPS).toContain(section.group);
    const fields: string[] = SETTINGS_SECTIONS.flatMap((section) => [...section.fields]); expect(new Set(fields).size).toBe(fields.length);
  });
});
