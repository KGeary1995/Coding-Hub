import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetMissing, MAX_RECENT, withRecent } from './recent-projects';
import { useHubStore } from '../state/hub-store';

describe('recent projects', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('puts the folder opened first, once, and keeps the ten newest', () => {
    expect(withRecent(['/b', '/a'], '/a')).toEqual(['/a', '/b']);
    expect(withRecent([], '/a')).toEqual(['/a']);
    const many = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    expect(withRecent(many, '/new')).toHaveLength(MAX_RECENT); expect(withRecent(many, '/new')[0]).toBe('/new');
  });
  it('forgets the recent projects whose folders are gone, and saves only that list over the host’s newer settings', async () => {
    const saved: unknown[] = []; const asked: unknown[] = [];
    // The host's settings changed since the window read them (a size synced from another computer).
    const host = { ...useHubStore.getState().preferences, terminalFontSize: 17 };
    vi.stubGlobal('window', { codingHub: {
      projects: async (request: { directories: string[] }) => { asked.push(request); return { ok: true, value: { missing: ['/deleted'] } }; },
      hub: async (request: { action: string; changes: object }) => { saved.push(request); return { ok: true, value: { ...host, ...request.changes } }; },
    } });
    useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, terminalFontSize: 13, recentProjects: ['/kept', '/deleted', '/other'] });
    await forgetMissing();
    expect(asked).toEqual([{ action: 'missing', directories: ['/kept', '/deleted', '/other'] }]);
    expect(useHubStore.getState().preferences.recentProjects).toEqual(['/kept', '/other']);
    expect(saved).toEqual([{ action: 'update-preferences', changes: { recentProjects: ['/kept', '/other'] } }]);
    expect(useHubStore.getState().preferences.terminalFontSize).toBe(17);
    // Nothing gone: nothing is saved.
    window.codingHub!.projects = async () => ({ ok: true, value: { missing: [] } }) as never; await forgetMissing(); expect(saved).toHaveLength(1);
  });
});
