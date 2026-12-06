import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorktree } from '../../shared/project-tools';
import { cleanUpWorktrees, hideProject, loadProjectGit, useProjectGit } from './project-actions';
import { useHubStore } from '../state/hub-store';

const tree = (id: string): ManagedWorktree => ({ id, repository: '/app', directory: `/trees/${id}`, branch: `coding-hub/${id}`, createdAt: '' });

describe('Projects page actions', () => {
  afterEach(() => { vi.unstubAllGlobals(); useProjectGit.setState({ byFolder: {}, missing: [] }); });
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
  it('reads Git for folders not read yet, a dozen a request, and marks unanswered ones as no Git', async () => {
    const asked: string[][] = [];
    vi.stubGlobal('window', { codingHub: { projects: async (request: { directories: string[] }) => { asked.push(request.directories); return { ok: true, value: { summaries: request.directories.filter((item) => item !== '/p3').map((directory) => ({ directory, git: true, branch: 'main', changed: 0, limited: false })) } }; } } });
    const folders = Array.from({ length: 14 }, (_, index) => `/p${index}`);
    await loadProjectGit(folders);
    expect(asked.map((list) => list.length)).toEqual([12, 2]); expect(useProjectGit.getState().byFolder['/p3']).toEqual({ directory: '/p3', git: false });
    await loadProjectGit(['/p1', '/p20']); expect(asked.at(-1)).toEqual(['/p20']);
    await loadProjectGit(['/p1'], true); expect(asked.at(-1)).toEqual(['/p1']);
  });
});
