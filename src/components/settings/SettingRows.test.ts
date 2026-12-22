import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state/hub-store', async (original) => {
  const actual = await original<typeof import('../../state/hub-store')>();
  return { ...actual, updatePreferences: vi.fn(async (changes: object) => ({ ...actual.useHubStore.getState().preferences, ...changes })), hubCall: vi.fn(async () => { throw new Error('the host is busy'); }) };
});
vi.mock('../../runtime/use-native-host', () => ({ refreshSynced: vi.fn() }));
const { FollowUpError, savePreferences, undoChange, useSyncKey } = await import('./SettingRows');
const { recordChange, useSettingChanges } = await import('../../state/settings-section');

describe('a setting saved at once', () => {
  it('is listed with its Undo as soon as it is saved, and what it sets going fails on its own', async () => {
    const error = await savePreferences({ dailyTokens: 5000 }, 'Daily token budget', '5000').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FollowUpError); expect((error as Error).message).toMatch(/^Today’s use could not be measured again: the host is busy/);
    expect(useSettingChanges.getState().changes[0]).toMatchObject({ label: 'Daily token budget', value: '5000' });
  });
  it('has Sync between computers read its state again even when the sync could not run', async () => {
    const before = useSyncKey.getState().key;
    await expect(savePreferences({ syncDevices: true }, 'Sync', 'On')).rejects.toBeInstanceOf(FollowUpError);
    expect(useSyncKey.getState().key).toBe(before + 1); expect(useSettingChanges.getState().changes[0].label).toBe('Sync');
  });
  it('leaves the list once undone, also when only what it sets going failed; one that was not put back stays', async () => {
    const change = (label: string) => useSettingChanges.getState().changes.find((item) => item.label === label);
    await savePreferences({ dailyTokens: 6000 }, 'Daily token budget', '6000').catch(() => {});
    expect(await undoChange(change('Daily token budget')!)).toMatch(/^Today’s use could not be measured again/); expect(change('Daily token budget')).toBeUndefined();
    recordChange('Theme', 'Dark', async () => { throw new Error('the config changed on disk'); });
    expect(await undoChange(change('Theme')!)).toBe('the config changed on disk'); expect(change('Theme')).toBeDefined();
  });
});
