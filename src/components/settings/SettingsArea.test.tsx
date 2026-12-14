import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { dockEscape, groupId, nextAbout, savingNote, settingInHand, SettingsArea } from './SettingsArea';
import { SETTINGS_GROUPS } from '../../state/settings-section';

afterEach(() => { vi.unstubAllGlobals(); });

describe('Settings’ list of sections', () => {
  // aria-labelledby reads a space as two ids: "This computer" named nothing (the 1.72 audit's A1).
  it('names each group of sections by an id without spaces', () => {
    for (const group of SETTINGS_GROUPS) expect(groupId(group)).toMatch(/^settings-group-[a-z-]+$/);
    expect(groupId('This computer')).toBe('settings-group-this-computer');
    vi.stubGlobal('window', {});
    const html = renderToStaticMarkup(<SettingsArea />);
    for (const group of SETTINGS_GROUPS) expect(html).toContain(`<p id="${groupId(group)}">${group}</p><ul aria-labelledby="${groupId(group)}">`);
  });
  // The panel beside says how a section saves from 1600 px; narrower, the line under the heading says it (CSS shows one).
  it('says how the section saves under its heading too', () => {
    vi.stubGlobal('window', {});
    expect(renderToStaticMarkup(<SettingsArea />)).toContain(`<p class="tr-section-saving">${savingNote('agents', null, false)}</p>`);
  });
});

describe('the panel about the setting in hand', () => {
  const about = { label: 'Desktop notifications', help: 'When a channel needs you.', applies: 'At once' };
  // Each mouseover set a new object, so all of Settings was drawn again on every move (A12).
  it('keeps what it shows for the same setting, and while it is hidden', () => {
    expect(nextAbout(about, { ...about }, true)).toBe(about);
    expect(nextAbout(about, { ...about, label: 'Quiet hours for bots' }, true)).toEqual({ ...about, label: 'Quiet hours for bots' });
    expect(nextAbout(null, about, false)).toBeNull();
    expect(nextAbout(null, about, true)).toBe(about);
  });
  it('as it comes into view, shows the setting in focus, else the one under the pointer, not one from before (B5)', () => {
    const row = (name: string) => ({ name }) as unknown as HTMLElement; const hovered = [row('outer'), row('inner')]; const focusedRow = row('focused');
    const content = (hover: HTMLElement[], inside = true) => ({ querySelectorAll: (selector: string) => { expect(selector).toBe('[data-setting]:hover'); return hover; }, contains: () => inside }) as never;
    const active = { closest: (selector: string) => { expect(selector).toBe('[data-setting]'); return focusedRow; } };
    expect(settingInHand(content(hovered), active)).toBe(focusedRow);
    // Focus outside the section (the search box): the pointer decides, the innermost row under it.
    expect(settingInHand(content(hovered, false), active)).toBe(hovered[1]);
    expect(settingInHand(content(hovered), null)).toBe(hovered[1]);
    expect(settingInHand(content([]), { closest: () => null })).toBeNull(); expect(settingInHand(null, active)).toBeNull();
  });
});

describe('Escape in the dock under a section', () => {
  it('answers Keep editing to "Leave without saving?", and otherwise closes the list of changes', () => {
    expect(dockEscape('Escape', { leaving: true, list: true })).toBe('keep');
    expect(dockEscape('Escape', { leaving: false, list: true })).toBe('close-list');
    expect(dockEscape('Escape', { leaving: false, list: false })).toBeNull();
    expect(dockEscape('Enter', { leaving: true, list: false })).toBeNull();
  });
});
