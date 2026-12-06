import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetMissing, MAX_RECENT, rememberProjects, withOpenedAt, withRecent } from './recent-projects';
import { MAX_OPENED_AT } from '../../shared/hub';
import { useHubStore } from '../state/hub-store';
import { useWorkspaceStore } from '../state/workspace-store';

describe('recent projects', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('puts the folder opened first, once, and keeps the ten newest', () => {
    expect(withRecent(['/b', '/a'], '/a')).toEqual(['/a', '/b']);
    expect(withRecent([], '/a')).toEqual(['/a']);
    const many = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    expect(withRecent(many, '/new')).toHaveLength(MAX_RECENT); expect(withRecent(many, '/new')[0]).toBe('/new');
  });
  it('keeps when each project was opened, the newest fifty', () => {
    expect(withOpenedAt({ '/a': '2026-12-01T00:00:00.000Z', '/b': '2026-12-02T00:00:00.000Z' }, '/a', '2026-12-06T00:00:00.000Z')).toEqual({ '/a': '2026-12-06T00:00:00.000Z', '/b': '2026-12-02T00:00:00.000Z' });
    const many = Object.fromEntries(Array.from({ length: MAX_OPENED_AT }, (_, i) => [`/p${i}`, new Date(Date.UTC(2026, 0, 1 + i)).toISOString()]));
    const kept = withOpenedAt(many, '/new', '2026-12-06T00:00:00.000Z'); expect(Object.keys(kept)).toHaveLength(MAX_OPENED_AT); expect(kept['/new']).toBeDefined(); expect(kept['/p0']).toBeUndefined();
  });
  it('remembers the opened project with its time, and brings one removed from the Projects page back', async () => {
    const saved: { changes: Record<string, unknown> }[] = [];
    vi.stubGlobal('window', { codingHub: { hub: async (request: { action: string; changes: object }) => { if (request.action === 'update-preferences') saved.push(request as never); return { ok: true, value: request.action === 'update-preferences' ? { ...useHubStore.getState().preferences, ...request.changes } : [] }; }, projects: async () => ({ ok: true, value: { missing: [] } }) } });
    useWorkspaceStore.setState({ rootDirectory: '/app' });
    useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, recentProjects: ['/app'], projectOpenedAt: { '/app': '2026-12-01T00:00:00.000Z' }, hiddenProjects: ['/app', '/other'] });
    const stop = rememberProjects(); stop(); await Promise.resolve();
    expect(saved[0].changes).toMatchObject({ recentProjects: ['/app'], hiddenProjects: ['/other'] }); expect((saved[0].changes.projectOpenedAt as Record<string, string>)['/app'] > '2026-12-01').toBe(true);
    // Opened, dated and not hidden: nothing to save.
    saved.length = 0; useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, hiddenProjects: [] }); rememberProjects()(); await Promise.resolve(); expect(saved).toEqual([]);
    useWorkspaceStore.setState({ rootDirectory: null });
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
