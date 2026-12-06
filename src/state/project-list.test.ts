import { describe, expect, it } from 'vitest';
import type { UsageRecord } from '../../shared/hub';
import type { ManagedWorktree } from '../../shared/project-tools';
import type { Session } from '../../shared/types';
import type { Task } from '../../shared/workbench';
import { buildProjects, finishedWorktrees, matchesProject, type ProjectSources } from './project-list';

const now = new Date(2026, 11, 6, 12);
const session = (id: string, cwd: string | null, status: Session['status'] = 'running') => ({ id, title: id, status, binding: cwd ? { mode: 'independent', cwd } : { mode: 'workspace' }, config: { engine: 'claude' } } as unknown as Session);
const task = (id: string, directory: string, status: Task['status']): Task => ({ id, title: id, directory, sessionId: null, scope: [], status, notes: '', verificationId: null, createdAt: now.toISOString() });
const run = (cwd: string, daysAgo: number, input: number, output: number, cost: number | null, machine?: string) => ({ runId: `${cwd}-${daysAgo}-${input}`, sessionId: '', engine: 'claude', model: 'm', cwd, timestamp: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), input, output, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost, ...(machine ? { machine } : {}) } as UsageRecord);
const tree: ManagedWorktree = { id: '00000000-0000-4000-8000-000000000001', repository: 'C:/code/app', directory: 'C:/Trace/worktrees/one', branch: 'coding-hub/one', createdAt: now.toISOString() };
const sources = (extra: Partial<ProjectSources> = {}): ProjectSources => ({ rootDirectory: null, recent: [], openedAt: {}, hidden: [], synced: [], worktrees: [], channels: [], tasks: [], usage: [], now, ...extra });

describe('the Projects page list', () => {
  it('puts every project Trace knows on one card each, the open one first', () => {
    const cards = buildProjects(sources({ rootDirectory: 'C:/code/app', recent: ['C:/code/app', 'C:/code/site'], channels: [session('a', null), session('b', 'C:/code/tool', 'exited')], tasks: [task('t', 'D:/other', 'queued')], usage: [run('E:/scripts', 1, 10, 5, 0.1)] }));
    // The one used lately next, then by name.
    expect(cards.map((card) => card.directory)).toEqual(['C:/code/app', 'E:/scripts', 'D:/other', 'C:/code/site', 'C:/code/tool']);
    expect(cards[0]).toMatchObject({ open: true, name: 'app', running: 1 }); expect(cards[0].channels.map((item) => item.id)).toEqual(['a']);
    expect(cards[4]).toMatchObject({ running: 0 }); expect(cards[4].channels).toHaveLength(1);
  });
  it('counts a folder inside a project, and a managed worktree, as that project', () => {
    const cards = buildProjects(sources({ recent: ['C:/code/app'], worktrees: [tree], channels: [session('w', 'C:/Trace/worktrees/one/src')], tasks: [task('in', 'C:/code/app/packages/ui', 'active'), task('tree', 'C:/Trace/worktrees/one', 'review'), task('old', 'C:/code/app', 'done')], usage: [run('c:\\code\\APP\\src', 2, 100, 50, 1)] }));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ directory: 'C:/code/app', running: 1, tasks: { open: 1, review: 1 }, week: { tokens: 150, cost: 1, runs: 1, unpriced: 0 } });
    expect(cards[0].worktrees).toEqual([{ tree, tasks: [expect.objectContaining({ id: 'tree' })], channels: 1 }]);
  });
  it('joins folders that are not projects of their own to the outermost one they share', () => {
    const cards = buildProjects(sources({ usage: [run('C:/code/lib/src', 1, 1, 1, 0), run('C:/code/lib', 1, 1, 1, 0)] }));
    expect(cards.map((card) => card.directory)).toEqual(['C:/code/lib']); expect(cards[0].week.runs).toBe(2);
  });
  it('counts the last 7 days of this computer’s runs as the Usage page does, and dates the last opening', () => {
    const cards = buildProjects(sources({ recent: ['C:/code/app'], openedAt: { 'C:/code/app': '2026-12-05T10:00:00.000Z' }, usage: [run('C:/code/app', 0, 1000, 500, 2), run('C:/code/app', 3, 100, 100, null), run('C:/code/app', 9, 5000, 5000, 9), run('C:/code/app', 1, 7, 7, 7, 'Laptop')] }));
    expect(cards[0].week).toEqual({ tokens: 1700, cost: 2, unpriced: 1, runs: 2 });
    expect(cards[0].openedAt).toBe('2026-12-05T10:00:00.000Z'); expect(cards[0].lastUsed).toBe(run('C:/code/app', 0, 0, 0, 0).timestamp);
  });
  it('leaves out removed projects unless open or with channels, and lists other computers’ projects last', () => {
    const synced = [{ name: 'api', repository: 'me/api', machine: 'Laptop' }, { name: 'api', repository: 'me/api', machine: 'Desktop' }, { name: 'gone', repository: 'me/gone', machine: 'Laptop' }];
    const cards = buildProjects(sources({ rootDirectory: 'C:/code/open', recent: ['C:/code/open', 'C:/code/hidden', 'C:/code/busy'], hidden: ['C:/code/open', 'c:\\code\\hidden', 'C:/code/busy', 'github:me/gone'], channels: [session('b', 'C:/code/busy', 'idle')], synced }));
    expect(cards.map((card) => card.key)).toEqual(['c:/code/open', 'c:/code/busy', 'github:me/api']);
    expect(cards[2]).toMatchObject({ directory: null, name: 'api', synced: synced[0] });
  });
  it('sorts by the latest activity after the open project and those with running channels', () => {
    const cards = buildProjects(sources({ recent: ['C:/a', 'C:/b', 'C:/c'], openedAt: { 'C:/a': '2026-12-01T00:00:00.000Z', 'C:/b': '2026-12-04T00:00:00.000Z' }, usage: [run('C:/a', 0, 1, 1, 0)], channels: [session('c', 'C:/c')] }));
    expect(cards.map((card) => card.name)).toEqual(['c', 'a', 'b']);
  });
  it('builds 60 projects with a long run history quickly', () => {
    const recent = Array.from({ length: 10 }, (_, index) => `C:/code/p${index}`); const usage = Array.from({ length: 2000 }, (_, index) => run(`C:/code/p${index % 60}/src`, index % 20, 10, 10, 0.01));
    const started = performance.now(); const cards = buildProjects(sources({ recent, usage })); const took = performance.now() - started;
    expect(cards).toHaveLength(60); expect(took).toBeLessThan(500);
  });
  it('finds a project by words of its name or folder, and offers to clean up only worktrees with nothing going on', () => {
    const [card] = buildProjects(sources({ recent: ['C:\\code\\my-app'], worktrees: [tree, { ...tree, id: '00000000-0000-4000-8000-000000000002', directory: 'C:/Trace/worktrees/two', branch: 'coding-hub/two' }, { ...tree, id: '00000000-0000-4000-8000-000000000003', directory: 'C:/Trace/worktrees/three', branch: 'coding-hub/three' }].map((item) => ({ ...item, repository: 'C:\\code\\my-app' })), tasks: [task('done', 'C:/Trace/worktrees/one', 'done'), task('open', 'C:/Trace/worktrees/two', 'active')], channels: [session('x', 'C:/Trace/worktrees/three')] }));
    expect(matchesProject(card, 'MY-APP')).toBe(true); expect(matchesProject(card, 'code/my')).toBe(true); expect(matchesProject(card, 'app other')).toBe(false);
    expect(finishedWorktrees(card).map((item) => item.branch)).toEqual(['coding-hub/one']);
  });
});
