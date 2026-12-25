import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHANNELS } from '../../shared/schemas';
import type { Session } from '../../shared/types';
import { usePageNotices } from '../state/page-notice';
import { openChannel, showGrid, stageNow, useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(), settled: vi.fn(async () => {}), startSession: vi.fn(async () => {}), stopSession: vi.fn() }));
vi.mock('./use-native-host', () => host);
import { closable, finishChannel, hasRoom, makeRoom } from './finish-channel';

const channel = (id: string, patch: Partial<Session> = {}): Session => ({ id, title: id, config: { engine: 'claude' }, binding: { mode: 'workspace' }, status: 'exited', pid: null, runId: null, error: null, attention: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);
const patch = (id: string, change: Partial<Session>) => useWorkspaceStore.setState((state) => ({ sessions: state.sessions.map((session) => session.id === id ? { ...session, ...change } : session) }));

beforeEach(() => {
  vi.clearAllMocks(); useWorkspaceStore.setState({ persistenceReady: true, activeView: 'workspace', focusedSessionId: null, sessions: [channel('a', { status: 'running' }), channel('b')] }); useSidebar.setState({ finished: [], grid: false });
  host.stopSession.mockImplementation(async (id: string) => { patch(id, { status: 'exited' }); return true; });
  host.closeChannel.mockImplementation(async (id: string) => { useWorkspaceStore.setState((state) => ({ sessions: state.sessions.filter((session) => session.id !== id) })); return true; });
});

describe('Mark finished', () => {
  it('stops the channel, puts it away, and shows the start of the next one', async () => {
    openChannel('a'); expect(await finishChannel('a', 'Fix it')).toBe(true);
    expect(host.stopSession).toHaveBeenCalledWith('a'); expect(useSidebar.getState().finished).toEqual(['a']); expect(stageNow().kind).toBe('new');
  });
  it('goes back to the grid when that is where the channel was opened from', async () => { showGrid(); openChannel('a'); await finishChannel('a', 'Fix it'); expect(stageNow().kind).toBe('grid'); });
  it('leaves it open when it could not be stopped, or is still starting', async () => {
    host.stopSession.mockResolvedValue(false); expect(await finishChannel('a', 'Fix it')).toBe(false); expect(useSidebar.getState().finished).toEqual([]);
    patch('b', { status: 'starting' }); expect(await finishChannel('b', 'b')).toBe(false); expect(host.stopSession).toHaveBeenCalledTimes(1);
  });
  it('is undone at once: open again, large again, and running again only if it ran', async () => {
    openChannel('a'); await finishChannel('a', 'Fix it'); usePageNotices.getState().items.at(-1)!.undo!();
    expect(useSidebar.getState().finished).toEqual([]); expect(stageNow()).toEqual({ kind: 'channel', id: 'a' }); expect(host.startSession).toHaveBeenCalledWith('a');
    host.startSession.mockClear(); await finishChannel('b', 'b'); usePageNotices.getState().items.at(-1)!.undo!(); expect(host.startSession).not.toHaveBeenCalled();
  });
});

describe('a place for a new channel', () => {
  const full = () => useWorkspaceStore.setState({ sessions: Array.from({ length: MAX_CHANNELS }, (_, index) => channel(`c${index}`)) });
  it('is made by closing the channel finished longest ago, never one that runs or leads a Round Table', async () => {
    full(); useSidebar.setState({ finished: ['c3', 'c1', 'c2'] }); patch('c3', { roundTable: {} } as unknown as Partial<Session>);
    expect(closable(useWorkspaceStore.getState().sessions, ['c3', 'c1', 'c2'])).toEqual(['c1', 'c2']); expect(await makeRoom()).toBe(true); expect(host.closeChannel.mock.calls).toEqual([['c1']]);
  });
  it('is not made from channels the person has not finished', async () => { full(); expect(hasRoom(useWorkspaceStore.getState().sessions, [])).toBe(false); expect(await makeRoom()).toBe(false); expect(host.closeChannel).not.toHaveBeenCalled(); });
  it('needs nothing closed while one is free', async () => { useSidebar.setState({ finished: ['b'] }); expect(await makeRoom()).toBe(true); expect(host.closeChannel).not.toHaveBeenCalled(); });
});
