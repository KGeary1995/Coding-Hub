import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES, type HubPreferences } from './hub';
import { PHONE_SETTINGS, phoneSettings, withPhoneSettings, type PhoneSettingsChange } from './phone-settings';
import { SETTINGS_INDEX, SETTINGS_SECTIONS } from './settings-index';

describe('the phone\'s everyday settings', () => {
  it('are found by the search under the names the computer gives them, in the same sections', () => {
    for (const setting of PHONE_SETTINGS) expect(SETTINGS_INDEX.find((entry) => entry.name === setting.name), setting.name).toMatchObject({ section: setting.section });
    // Each is a preference its section saves on the computer, and none is advanced.
    for (const setting of PHONE_SETTINGS) { expect(SETTINGS_SECTIONS.find((section) => section.id === setting.section)!.fields, setting.field).toContain(setting.field); expect(SETTINGS_INDEX.find((entry) => entry.name === setting.name)!.advanced).toBeUndefined(); }
    expect(new Set(PHONE_SETTINGS.map((setting) => setting.field)).size).toBe(PHONE_SETTINGS.length);
  });
  it('hold only alerts, budgets and what agents may do: nothing that takes a path or a program, or reaches a device', () => {
    expect(PHONE_SETTINGS.map((setting) => setting.field).sort()).toEqual(['alerts', 'autoChecks', 'dailyCost', 'dailyTokens', 'limitWarning', 'safeActions', 'taskPullRequests', 'taskTools']);
    expect(PHONE_SETTINGS.filter((setting) => setting.run).map((setting) => setting.field).sort()).toEqual(['autoChecks', 'safeActions', 'taskPullRequests', 'taskTools']);
  });
  it('read a switch as on unless it was saved as off, and a budget as none until one is set', () => {
    expect(phoneSettings(DEFAULT_PREFERENCES)).toEqual({ safeActions: true, taskPullRequests: true, autoChecks: true, taskTools: true, alerts: true, dailyTokens: null, dailyCost: null, limitWarning: null });
    expect(phoneSettings({ ...DEFAULT_PREFERENCES, safeActions: false, alerts: false, dailyCost: 20, limitWarning: 75 })).toMatchObject({ safeActions: false, alerts: false, dailyCost: 20, limitWarning: 75 });
  });
  it('change only the fields sent, and never a preference outside the eight', () => {
    const saved: HubPreferences = { ...DEFAULT_PREFERENCES, driveDirectory: 'D:\\Drive', syncDevices: true, limitWarning: 90 };
    const next = withPhoneSettings(saved, { alerts: false, dailyTokens: 1000, limitWarning: null });
    expect(next).toEqual({ ...DEFAULT_PREFERENCES, driveDirectory: 'D:\\Drive', syncDevices: true, alerts: false, dailyTokens: 1000 }); expect(saved.limitWarning).toBe(90);
    // Whatever else an object holds (it is validated before it gets here), only the eight are read from it.
    const sneaky = { taskTools: false, driveDirectory: 'C:\\Elsewhere', syncDevices: false, channelTools: true } as PhoneSettingsChange;
    expect(withPhoneSettings(saved, sneaky)).toEqual({ ...saved, taskTools: false });
  });
});
