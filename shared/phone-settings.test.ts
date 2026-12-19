import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES, type HubPreferences } from './hub';
import { PHONE_SETTINGS, phoneSettings, validQuietHours, withPhoneSettings, type PhoneSettingsChange } from './phone-settings';
import { SETTINGS_INDEX, SETTINGS_SECTIONS } from './settings-index';

describe('the phone\'s everyday settings', () => {
  it('are found by the search under the names the computer gives them, in the same sections', () => {
    for (const setting of PHONE_SETTINGS) expect(SETTINGS_INDEX.find((entry) => entry.name === setting.name), setting.name).toMatchObject({ section: setting.section });
    // Each is a preference its section saves on the computer (bots' quiet hours are kept with the bots), and none is advanced there but Let agents see and message other channels.
    for (const setting of PHONE_SETTINGS) { if (setting.field !== 'quietHours') expect(SETTINGS_SECTIONS.find((section) => section.id === setting.section)!.fields, setting.field).toContain(setting.field); if (setting.field !== 'channelTools') expect(SETTINGS_INDEX.find((entry) => entry.name === setting.name)!.advanced, setting.name).toBeUndefined(); }
    expect(new Set(PHONE_SETTINGS.map((setting) => setting.field)).size).toBe(PHONE_SETTINGS.length);
  });
  it('hold only switches, three budget numbers and quiet hours: nothing that takes a path, a program or a secret, or reaches a device', () => {
    expect(PHONE_SETTINGS.map((setting) => setting.field).sort()).toEqual(['alerts', 'autoApplyRules', 'autoChecks', 'autoCleanup', 'automaticMemory', 'channelTools', 'dailyCost', 'dailyTokens', 'limitWarning', 'quietHours', 'safeActions', 'suggestReplies', 'suggestRepliesOthers', 'taskPullRequests', 'taskTools', 'updateAgents', 'useClaude', 'useCodex', 'useGemini', 'watchPullRequests']);
    // Every one is a switch, a number or two clock times: no kind takes text.
    expect(new Set(PHONE_SETTINGS.map((setting) => setting.kind))).toEqual(new Set(['switch', 'tokens', 'dollars', 'percent', 'quiet']));
  });
  it('checks quiet hours as two different clock times', () => {
    expect(validQuietHours({ from: '22:00', to: '07:00' })).toBe(true); expect(validQuietHours({ from: '22:00', to: '22:00' })).toBe(false); expect(validQuietHours({ from: '24:00', to: '07:00' })).toBe(false); expect(validQuietHours({ from: '9:00', to: '17:00' })).toBe(false);
  });
  it('read a switch as on unless it was saved as off, and a budget as none until one is set', () => {
    expect(phoneSettings(DEFAULT_PREFERENCES)).toEqual({ useClaude: true, useCodex: true, useGemini: true, updateAgents: true, suggestReplies: true, suggestRepliesOthers: false, channelTools: false, automaticMemory: true, autoApplyRules: true, safeActions: true, taskPullRequests: true, watchPullRequests: true, autoCleanup: true, autoChecks: true, taskTools: true, alerts: true, dailyTokens: null, dailyCost: null, limitWarning: null });
    expect(phoneSettings({ ...DEFAULT_PREFERENCES, safeActions: false, alerts: false, dailyCost: 20, limitWarning: 75 })).toMatchObject({ safeActions: false, alerts: false, dailyCost: 20, limitWarning: 75 });
    expect(phoneSettings({ ...DEFAULT_PREFERENCES, watchPullRequests: false, autoCleanup: false })).toMatchObject({ watchPullRequests: false, autoCleanup: false, taskPullRequests: true });
  });
  it('change only the fields sent, and never a preference outside the list', () => {
    const saved: HubPreferences = { ...DEFAULT_PREFERENCES, driveDirectory: 'D:\\Drive', syncDevices: true, limitWarning: 90 };
    const next = withPhoneSettings(saved, { alerts: false, dailyTokens: 1000, limitWarning: null });
    expect(next).toEqual({ ...DEFAULT_PREFERENCES, driveDirectory: 'D:\\Drive', syncDevices: true, alerts: false, dailyTokens: 1000 }); expect(saved.limitWarning).toBe(90);
    // Whatever else an object holds (it is validated before it gets here), only the listed ones are read from it.
    const sneaky = { taskTools: false, driveDirectory: 'C:\\Elsewhere', syncDevices: false, quietHours: { from: '22:00', to: '07:00' } } as PhoneSettingsChange;
    expect(withPhoneSettings(saved, sneaky)).toEqual({ ...saved, taskTools: false });
    expect(withPhoneSettings(saved, { useGemini: false, suggestRepliesOthers: true, channelTools: true })).toEqual({ ...saved, useGemini: false, suggestRepliesOthers: true, channelTools: true });
    expect(withPhoneSettings(saved, { watchPullRequests: false, autoCleanup: false })).toEqual({ ...saved, watchPullRequests: false, autoCleanup: false });
  });
});
