import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../../shared/workbench';

const saved: Record<string, unknown>[] = []; const sent: string[] = []; const notes: string[] = []; let startOk = true;
let setup: Record<string, unknown> = { state: 'done', command: 'npm ci', summary: 'npm ci finished.' }; const calls: Record<string, unknown>[] = [];
vi.mock('./use-native-host', () => ({ startSession: vi.fn(async (id: string) => { const { useWorkspaceStore } = await import('../state/workspace-store'); useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, status: startOk ? 'running' : 'error', error: startOk ? null : 'Apply shared rules first.', runId: crypto.randomUUID() } : session) })); }) }));
let rules = { content: '', revision: 'r1', directories: [], targets: [{ directory: '/worktrees/abc', claudeHash: 'c', codexHash: 'x', applied: false }] }; const rulesSaved: unknown[] = [];
vi.mock('../state/hub-store', () => ({ hubCall: vi.fn(async (request: Record<string, unknown>) => { if (request.action === 'rules-save') rulesSaved.push(request); return rules; }) }));
vi.mock('../state/task-store', async () => { const { create } = await import('zustand'); return { useTaskStore: create(() => ({ tasks: [] as Task[] })), saveTask: vi.fn(async (task: Record<string, unknown>) => { saved.push(task); return task; }), sendTask: vi.fn(async (id: string, note = '') => { sent.push(id); notes.push(note); }) }; });

const { startTaskInWorktree, tellWhenStarted, setupText } = await import('./task-worktree');
const { SETUP_NOTE_LABEL } = await import('../../shared/project-tools');
const { useTaskStore } = await import('../state/task-store');
const { useWorkspaceStore, createSession } = await import('../state/workspace-store');
const task: Task = { id: crypto.randomUUID(), title: 'Fix it', directory: '/project', sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null, createdAt: new Date().toISOString() };
const tree = { id: crypto.randomUUID(), repository: '/project', directory: '/worktrees/abc', branch: 'coding-hub/abc', createdAt: new Date().toISOString() };

describe('starting a task in its own worktree', () => {
  beforeEach(() => {
    saved.length = 0; sent.length = 0; notes.length = 0; calls.length = 0; setup = { state: 'done', command: 'npm ci', summary: 'npm ci finished.' }; startOk = true; rulesSaved.length = 0; rules = { ...rules, content: '' };
    useTaskStore.setState({ tasks: [task] }); const first = createSession('claude');
    useWorkspaceStore.setState({ sessions: [first], tiles: [{ i: first.id, x: 0, y: 0, w: 6, h: 6 }] } as never);
    (globalThis as { window?: unknown }).window = { codingHub: { projectTools: vi.fn(async (request: Record<string, unknown>) => { calls.push(request); return { ok: true, value: request.action === 'worktree-setup' ? setup : tree }; }) } };
  });
  it('creates the worktree, adds a chat channel there, moves the task to it and sends it', async () => {
    await expect(startTaskInWorktree(task.id, 'codex')).resolves.toEqual({ ...tree, rulesApplied: false, setup }); expect(rulesSaved).toEqual([]);
    const channel = useWorkspaceStore.getState().sessions.at(-1)!;
    expect(channel.config).toMatchObject({ engine: 'codex', chat: true }); expect(channel.binding).toEqual({ mode: 'independent', cwd: tree.directory });
    expect(saved[0]).toMatchObject({ id: task.id, sessionId: channel.id, directory: tree.directory, verificationId: null }); expect(sent).toEqual([task.id]);
  });
  it('applies the shared rules in the new worktree before its channel starts', async () => {
    rules = { ...rules, content: 'Never guess.' };
    await expect(startTaskInWorktree(task.id, 'claude')).resolves.toMatchObject({ rulesApplied: true });
    expect(rulesSaved).toEqual([{ action: 'rules-save', content: 'Never guess.', revision: 'r1', targets: [{ directory: '/worktrees/abc', claudeHash: 'c', codexHash: 'x' }] }]);
  });
  it('leaves rules synced from another computer waiting: nothing is written, and the start says so', async () => {
    const before = rules; rules = { ...rules, content: 'From the laptop.', pending: { from: 'Laptop', at: '2026-12-10T10:00:00.000Z' } } as typeof rules;
    try { await expect(startTaskInWorktree(task.id, 'claude')).resolves.toMatchObject({ rulesApplied: false }); expect(rulesSaved).toEqual([]); } finally { rules = before; }
  });
  it('applies the rules in the folder the host names, even when its spelling differs by more than letter case', async () => {
    rules = { ...rules, content: 'Never guess.', targets: [{ ...rules.targets[0], directory: 'D:\\WORKTR~1\\abc' }] };
    await expect(startTaskInWorktree(task.id, 'claude')).resolves.toMatchObject({ rulesApplied: true });
    expect(rulesSaved).toMatchObject([{ targets: [{ directory: 'D:\\WORKTR~1\\abc' }] }]);
    rules = { ...rules, targets: [{ ...rules.targets[0], directory: '/worktrees/abc' }] };
  });
  it('installs the worktree\'s dependencies before its channel starts, naming it by id, and sends the task alone', async () => {
    const heard: unknown[] = []; let channelsDuringSetup = -1;
    await startTaskInWorktree(task.id, 'claude', (value) => { heard.push(value); if (value) channelsDuringSetup = useWorkspaceStore.getState().sessions.length; });
    // worktree-list after: refreshWorktrees, once the channel is added.
    expect(calls.map((call) => call.action)).toEqual(['worktree-create', 'worktree-setup', 'worktree-list']); expect(calls[1]).toEqual({ action: 'worktree-setup', id: tree.id });
    expect(heard).toEqual([tree, null]); expect(channelsDuringSetup).toBe(1); expect(notes).toEqual(['']);
  });
  it('still starts the channel when setup fails, and tells the agent in one line after its task', async () => {
    setup = { state: 'failed', command: 'npm ci', summary: 'npm ci failed (exit code 1).', output: 'npm ERR!' };
    await expect(startTaskInWorktree(task.id, 'codex')).resolves.toMatchObject({ setup: { state: 'failed' } });
    expect(sent).toEqual([task.id]); expect(notes).toEqual(['[Trace setup] This worktree\'s dependencies were not installed: npm ci failed (exit code 1). Install them before building or testing.']);
  });
  it('counts a setup request the host refuses as a failed setup, not a failed start', async () => {
    (window as unknown as { codingHub: { projectTools: unknown } }).codingHub.projectTools = vi.fn(async (request: Record<string, unknown>) => request.action === 'worktree-setup' ? { ok: false, error: { code: 'HOST_CLOSING', message: 'The app is restarting.' } } : { ok: true, value: tree });
    await expect(startTaskInWorktree(task.id, 'claude')).resolves.toMatchObject({ setup: { state: 'failed', summary: 'The app is restarting.' } }); expect(sent).toEqual([task.id]);
  });
  it('says where it stopped when the channel does not start, and does not send', async () => {
    startOk = false;
    await expect(startTaskInWorktree(task.id, 'claude')).rejects.toThrow(/coding-hub\/abc and its channel are ready, but the channel did not start: Apply shared rules first/); expect(sent).toEqual([]);
  });
});

describe('a worktree made for a stopped channel (Create isolated worktree)', () => {
  const failed = { state: 'failed' as const, command: 'npm ci, then npm run build', summary: 'npm ci finished. npm run build failed (exit code 1).', project: true as const };
  const session = (id: string) => useWorkspaceStore.getState().sessions.find((item) => item.id === id)!;
  it('keeps a failed setup\'s note on the channel for its agent, and takes it away when a later setup finishes', () => {
    const agent = createSession('codex'); useWorkspaceStore.setState({ sessions: [agent] } as never);
    tellWhenStarted(agent.id, failed);
    expect(session(agent.id).preparedRequest).toEqual({ label: SETUP_NOTE_LABEL, prompt: '[Trace setup] This worktree\'s own setup did not finish: npm ci finished. npm run build failed (exit code 1). Finish it before building or testing.' });
    tellWhenStarted(agent.id, { state: 'done', command: 'npm ci', summary: 'npm ci finished.' }); expect(session(agent.id).preparedRequest).toBeUndefined();
    tellWhenStarted(agent.id, failed); tellWhenStarted(agent.id, null); expect(session(agent.id).preparedRequest).toBeUndefined();
  });
  it('leaves another prepared request alone, and tells nothing to a shell', () => {
    const agent = createSession('claude'); agent.preparedRequest = { prompt: 'Read the report.', label: 'Send coaching request' }; const shell = createSession('shell');
    useWorkspaceStore.setState({ sessions: [agent, shell] } as never);
    tellWhenStarted(agent.id, { state: 'skipped', command: null, summary: 'Nothing to do.' }); tellWhenStarted(shell.id, failed);
    expect(session(agent.id).preparedRequest).toEqual({ prompt: 'Read the report.', label: 'Send coaching request' }); expect(session(shell.id).preparedRequest).toBeUndefined();
  });
  it('keeps another prepared request with the note after it, so both go, and takes only the note away', () => {
    const agent = createSession('claude'); agent.preparedRequest = { prompt: 'Read the report.', label: 'Send coaching request' }; useWorkspaceStore.setState({ sessions: [agent] } as never);
    const note = '[Trace setup] This worktree\'s own setup did not finish: npm ci finished. npm run build failed (exit code 1). Finish it before building or testing.';
    tellWhenStarted(agent.id, failed); expect(session(agent.id).preparedRequest).toEqual({ prompt: `Read the report.\n\n${note}`, label: 'Send coaching request' });
    // A second failure replaces the note; a setup that finished takes it away and leaves the request.
    tellWhenStarted(agent.id, failed); expect(session(agent.id).preparedRequest!.prompt).toBe(`Read the report.\n\n${note}`);
    tellWhenStarted(agent.id, { state: 'done', command: 'npm ci', summary: 'npm ci finished.' }); expect(session(agent.id).preparedRequest).toEqual({ prompt: 'Read the report.', label: 'Send coaching request' });
    // A request with no room left stays whole.
    const full = 'x'.repeat(4000); useWorkspaceStore.setState({ sessions: [{ ...agent, preparedRequest: { prompt: full, label: 'Send first request' } }] } as never);
    tellWhenStarted(agent.id, failed); expect(session(agent.id).preparedRequest!.prompt).toBe(full);
  });
  it('tells the person what the project\'s own setup did, or that dependencies were installed', () => {
    expect(setupText({ state: 'done', command: 'npm ci', summary: 'npm ci finished.' })).toBe('Dependencies were installed (npm ci).');
    expect(setupText({ state: 'done', command: 'copy .env', summary: 'copy .env finished.', project: true })).toBe('copy .env finished.');
    expect(setupText(failed)).toBe('Setup failed: npm ci finished. npm run build failed (exit code 1).');
  });
});
