import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentLook } from '../../shared/agent-look';
import { MAX_CHANNELS, permissionLevel } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { useAgentStore } from '../state/agent-store';
import { useWorktrees } from '../state/projects';
import { useSidebar } from '../state/sidebar';
import { createSession, useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(async () => false), settled: vi.fn(async () => {}), startSession: vi.fn(), stopSession: vi.fn(), removeChannel: vi.fn() })); vi.mock('./use-native-host', () => host);
const send = vi.hoisted(() => ({ sendToChannel: vi.fn(async () => true) })); vi.mock('./send-to-channel', () => send);
const order = vi.hoisted(() => ({ sendWhenReady: vi.fn(async () => true) })); vi.mock('./start-order', () => order);
vi.mock('./task-worktree', () => ({ installWorktree: vi.fn(), setUpWorktree: vi.fn(), stopWorktreeSetup: vi.fn() }));
import { remoteStart } from './remote-start';

const ID = '44444444-4444-4444-8444-444444444444'; const TEXT = 'Fix the login loop\nIt started today';
const run = (id: string, change: Partial<Session>) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, ...change } : session) }));
const sessions = () => useWorkspaceStore.getState().sessions;
const custom = (id: string, chat: boolean, firstRequest?: { args: string[] }) => ({ id, active: true, look: { ...agentLook({ id, name: 'Aider' } as never), ...(chat ? { chat: true } : {}) }, definition: { ...(firstRequest ? { firstRequest } : {}) } }) as never;
beforeEach(() => {
  vi.clearAllMocks(); send.sendToChannel.mockResolvedValue(true); useAgentStore.setState({ agents: [] }); useSidebar.setState({ finished: [] });
  useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/alpha', sessions: [], tiles: [] });
  host.startSession.mockImplementation(async (id: string) => { run(id, { status: 'running', runId: 'run-1' }); return false; }); host.removeChannel.mockImplementation((id: string) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.filter((session) => session.id !== id) })));
});

describe('work started from a phone in one step', () => {
  it.each(['claude', 'codex', 'gemini'] as const)('opens a %s chat in the project, on Allow edits and named after the request, starts it and sends the request whole', async (engine) => {
    expect(await remoteStart({ sessionId: ID, engine, directory: '/beta', text: TEXT })).toBeUndefined();
    expect(sessions()).toHaveLength(1); expect(sessions()[0]).toMatchObject({ id: ID, title: 'Fix the login loop', status: 'running', binding: { mode: 'independent', cwd: '/beta' }, config: { engine, chat: true } }); expect(permissionLevel(sessions()[0].config as { engine: string })).toBe('edits'); expect(sessions()[0].config).not.toHaveProperty('permissions');
    expect(send.sendToChannel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ID }), TEXT); expect(useWorkspaceStore.getState().tiles.map((tile) => tile.sessionId)).toEqual([ID]);
  });
  it.each(['claude', 'codex', 'gemini'] as const)('knows the copy made for a %s chat before the channel is there, so it is listed under its project', async (engine) => {
    const tree = { id: 't', repository: '/alpha', directory: '/trees/t', branch: 'b', createdAt: '' }; vi.stubGlobal('window', { codingHub: { projectTools: vi.fn(async () => { expect(sessions()).toEqual([]); return { ok: true, value: [tree] }; }) } });
    try { expect(await remoteStart({ sessionId: ID, engine, directory: '/trees/t', text: TEXT })).toBeUndefined(); } finally { vi.unstubAllGlobals(); }
    expect(useWorktrees.getState().list).toEqual([tree]); expect(sessions()[0]).toMatchObject({ binding: { mode: 'independent', cwd: '/trees/t' }, config: { engine } });
  });
  it.each([['claude', { model: 'claude-opus-5-6', effort: 'high' }, { model: 'claude-opus-5-6', effort: 'high' }], ['codex', { model: 'gpt-6.2-sol', effort: 'low' }, { model: 'gpt-6.2-sol', reasoningEffort: 'low' }], ['gemini', { model: 'Gemini 3.8 Flash (High)' }, { model: 'Gemini 3.8 Flash (High)' }]] as const)('gives a %s chat the model and effort chosen on the phone before it starts', async (engine, chosen, config) => {
    let started: unknown; host.startSession.mockImplementation(async (id: string) => { started = sessions()[0].config; run(id, { status: 'running', runId: 'run-1' }); return false; });
    expect(await remoteStart({ sessionId: ID, engine, text: TEXT, ...chosen })).toBeUndefined(); expect(started).toMatchObject(config);
  });
  it.each([['claude', { effort: 'high' }], ['codex', { reasoningEffort: 'high' }]] as const)('gives a %s chat an effort chosen with its default model', async (engine, config) => {
    let started: unknown; host.startSession.mockImplementation(async (id: string) => { started = sessions()[0].config; run(id, { status: 'running', runId: 'run-1' }); return false; });
    expect(await remoteStart({ sessionId: ID, engine, text: TEXT, effort: 'high' })).toBeUndefined(); expect(started).toMatchObject({ model: '', ...config });
  });
  it('is in the open project when none is named, and says so when none is open', async () => {
    await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT }); expect(sessions()[0].binding).toEqual({ mode: 'workspace' });
    useWorkspaceStore.setState({ sessions: [], rootDirectory: null }); expect(await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT })).toBe('No project is open on this computer.');
  });
  it('starts nothing twice when the phone sends the same request again', async () => {
    await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT }); expect(await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT })).toBeUndefined();
    expect(sessions()).toHaveLength(1); expect(host.startSession).toHaveBeenCalledOnce(); expect(send.sendToChannel).toHaveBeenCalledOnce();
  });
  it('leaves no channel behind when the agent cannot start, and says why', async () => {
    host.startSession.mockImplementation(async (id: string) => run(id, { status: 'exited', error: 'Sign in first.' }));
    expect(await remoteStart({ sessionId: ID, engine: 'codex', text: TEXT })).toBe('Sign in first.'); expect(sessions()).toEqual([]); expect(send.sendToChannel).not.toHaveBeenCalled();
  });
  it('says when the agent runs but did not get the request, and the same request again only sends it', async () => {
    const work = { sessionId: ID, engine: 'claude' as const, text: TEXT };
    send.sendToChannel.mockResolvedValue(false); expect(await remoteStart(work)).toBe('Fix the login loop is open, but your request did not reach it. Press Start again to send it there.'); expect(sessions()).toHaveLength(1);
    send.sendToChannel.mockResolvedValue(true); expect(await remoteStart(work)).toBeUndefined(); expect(await remoteStart(work)).toBeUndefined();
    expect(send.sendToChannel).toHaveBeenCalledTimes(2); expect(host.startSession).toHaveBeenCalledOnce(); expect(sessions()).toHaveLength(1);
  });
  it('answers the same request, sent again while it starts, with how the start went', async () => {
    let end = () => {}; host.startSession.mockImplementation((id: string) => new Promise<boolean>((resolve) => { end = () => { run(id, { status: 'exited', error: 'Sign in first.' }); resolve(false); }; }));
    const work = { sessionId: ID, engine: 'claude' as const, text: TEXT }; const both = [remoteStart(work), remoteStart(work)]; end();
    expect(await Promise.all(both)).toEqual(['Sign in first.', 'Sign in first.']); expect(host.startSession).toHaveBeenCalledOnce(); expect(sessions()).toEqual([]);
  });
  it('gives a custom agent its request as it takes one: a chat, a terminal once it is ready, or its arguments', async () => {
    useAgentStore.setState({ agents: [custom('chatty', true), custom('typed', false), custom('args', false, { args: ['{prompt}'] })] });
    await remoteStart({ sessionId: ID, engine: 'custom', agent: 'chatty', text: TEXT }); expect(sessions()[0].config).toMatchObject({ engine: 'custom', agentId: 'chatty', chat: true }); expect(send.sendToChannel).toHaveBeenCalledOnce();
    await remoteStart({ sessionId: 'b', engine: 'custom', agent: 'typed', text: TEXT }); expect(sessions()[1].config).not.toHaveProperty('chat'); expect(order.sendWhenReady).toHaveBeenCalledExactlyOnceWith('b', TEXT);
    host.startSession.mockImplementation(async (id: string) => { run(id, { status: 'running' }); return true; });
    await remoteStart({ sessionId: 'c', engine: 'custom', agent: 'args', text: TEXT }); expect(host.startSession).toHaveBeenLastCalledWith('c', { firstRequest: TEXT }); expect(order.sendWhenReady).toHaveBeenCalledOnce(); expect(send.sendToChannel).toHaveBeenCalledOnce();
    expect(await remoteStart({ sessionId: 'd', engine: 'custom', agent: 'gone', text: TEXT })).toBe('That agent is not turned on on this computer.');
    let started: unknown; host.startSession.mockImplementation(async (id: string) => { started = sessions().find((item) => item.id === id)!.config; run(id, { status: 'running', runId: 'run-1' }); return false; });
    await remoteStart({ sessionId: 'e', engine: 'custom', agent: 'chatty', text: TEXT, model: 'small' }); expect(started).toMatchObject({ engine: 'custom', agentId: 'chatty', model: 'small' });
  });
  it('waits for the saved workspace, and for a place', async () => {
    useWorkspaceStore.setState({ sessions: Array.from({ length: MAX_CHANNELS }, () => createSession('claude')) }); expect(await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT })).toContain(`already has ${MAX_CHANNELS} channels`);
    useWorkspaceStore.setState({ persistenceReady: false }); expect(await remoteStart({ sessionId: ID, engine: 'claude', text: TEXT })).toBe('Trace was still opening its workspace.'); expect(host.startSession).not.toHaveBeenCalled();
  });
});
