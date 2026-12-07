import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorktree } from '../../shared/project-tools';
import { addProject, cleanUpWorktrees, GIT_FRESH_MS, hideProject, loadProjectGit, showProject, useProjectGit } from './project-actions';
import { useHubStore } from '../state/hub-store';
import { useWorkspaceStore } from '../state/workspace-store';

const tree = (id: string): ManagedWorktree => ({ id, repository: '/app', directory: `/trees/${id}`, branch: `coding-hub/${id}`, createdAt: '' });

describe('Projects page actions', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); useProjectGit.setState({ byFolder: {}, readAt: {}, missing: [] }); });
  it('removes finished worktrees one at a time and says why each kept one was kept', async () => {
    const asked: unknown[] = [];
    vi.stubGlobal('window', { codingHub: { projectTools: async (request: { action: string; id?: string }) => { asked.push(request); if (request.action === 'worktree-list') return { ok: true, value: [] }; return request.id === 'b' ? { ok: false, error: { code: 'WORKTREE_DIRTY', message: 'This worktree has changes.' } } : { ok: true, value: null }; } } });
    const result = await cleanUpWorktrees([tree('a'), tree('b')]);
    expect(result).toEqual({ removed: [tree('a')], kept: [{ tree: tree('b'), reason: 'This worktree has changes.' }] });
    expect(asked).toEqual([{ action: 'worktree-remove', id: 'a' }, { action: 'worktree-remove', id: 'b' }, { action: 'worktree-list' }]);
  });
  it('takes a project off the list and the recent ones, files untouched', async () => {
    const saved: unknown[] = [];
    vi.stubGlobal('window', { codingHub: { hub: async (request: { changes: object }) => { saved.push(request); return { ok: true, value: { ...useHubStore.getState().preferences, ...request.changes } }; } } });
    useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, recentProjects: ['/a', '/b'], hiddenProjects: ['github:me/x'] });
    await hideProject('/b', '/b');
    expect(saved).toEqual([{ action: 'update-preferences', changes: { hiddenProjects: ['/b', 'github:me/x'], recentProjects: ['/a'] } }]);
  });
  it('shows a removed project again: a folder back first among the recent ones, another computer’s only off the hidden list', async () => {
    const saved: unknown[] = [];
    vi.stubGlobal('window', { codingHub: { hub: async (request: { changes: object }) => { saved.push(request); const preferences = { ...useHubStore.getState().preferences, ...request.changes }; return { ok: true, value: preferences }; } } });
    useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, recentProjects: ['/a'], hiddenProjects: ['/b', 'github:me/x'] });
    await showProject('/b'); expect(saved.at(-1)).toEqual({ action: 'update-preferences', changes: { hiddenProjects: ['github:me/x'], recentProjects: ['/b', '/a'] } });
    await showProject('github:me/x'); expect(saved.at(-1)).toEqual({ action: 'update-preferences', changes: { hiddenProjects: [] } });
  });
  it('adds a project first among the recent ones and off the hidden list, without opening it or marking it opened', async () => {
    const saved: unknown[] = [];
    vi.stubGlobal('window', { codingHub: { hub: async (request: { changes: object }) => { saved.push(request); return { ok: true, value: { ...useHubStore.getState().preferences, ...request.changes } }; } } });
    useWorkspaceStore.setState({ rootDirectory: '/open' }); useHubStore.getState().setPreferences({ ...useHubStore.getState().preferences, recentProjects: ['/open', '/b'], hiddenProjects: ['C:/Code/New', 'github:me/x'] });
    await addProject('c:\\code\\new'); expect(saved.at(-1)).toEqual({ action: 'update-preferences', changes: { recentProjects: ['c:\\code\\new', '/open', '/b'], hiddenProjects: ['github:me/x'] } });
    await addProject('/b'); expect(saved.at(-1)).toEqual({ action: 'update-preferences', changes: { recentProjects: ['/b', 'c:\\code\\new', '/open'] } });
    expect(useWorkspaceStore.getState().rootDirectory).toBe('/open');
  });
  it('reads Git for folders not read yet, a dozen a request, and marks unanswered ones as unavailable', async () => {
    const asked: string[][] = [];
    vi.stubGlobal('window', { codingHub: { projects: async (request: { directories: string[] }) => { asked.push(request.directories); return { ok: true, value: { summaries: request.directories.filter((item) => item !== '/p3').map((directory) => ({ directory, git: true, branch: 'main', changed: 0, limited: false })) } }; } } });
    const folders = Array.from({ length: 14 }, (_, index) => `/p${index}`);
    await loadProjectGit(folders);
    expect(asked.map((list) => list.length)).toEqual([12, 2]); expect(useProjectGit.getState().byFolder['/p3']).toEqual({ directory: '/p3', git: false, unavailable: true });
    await loadProjectGit(['/p1', '/p20']); expect(asked.at(-1)).toEqual(['/p20']);
    await loadProjectGit(['/p1'], true); expect(asked.at(-1)).toEqual(['/p1']);
  });
  it('reads a card’s Git again once it is a minute old, keeping its line meanwhile, and never the same folder twice at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 6, 12));
    const asked: string[][] = []; let answer: (() => void) | null = null; let branch = 'main';
    vi.stubGlobal('window', { codingHub: { projects: async (request: { directories: string[] }) => { asked.push(request.directories); if (branch === 'slow') await new Promise<void>((resolve) => { answer = resolve; }); return { ok: true, value: { summaries: request.directories.map((directory) => ({ directory, git: true, branch, changed: 0, limited: false })) } }; } } });
    await loadProjectGit(['/a']); expect(asked).toEqual([['/a']]);
    // The page opened again within the minute: nothing is read.
    vi.setSystemTime(Date.now() + GIT_FRESH_MS - 1); await loadProjectGit(['/a']); expect(asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1); branch = 'slow'; const read = loadProjectGit(['/a']); await Promise.resolve();
    expect(asked).toHaveLength(2); expect(useProjectGit.getState().byFolder['/a']).toMatchObject({ branch: 'main' });
    await loadProjectGit(['/a'], true); expect(asked).toHaveLength(2);
    await vi.waitFor(() => expect(answer).not.toBeNull()); answer!(); await read;
    expect(useProjectGit.getState().byFolder['/a']).toMatchObject({ branch: 'slow' }); expect(useProjectGit.getState().readAt['/a']).toBe(Date.now());
  });
});
