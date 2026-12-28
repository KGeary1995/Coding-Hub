import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../shared/types';
import { clearNotices, usePageNotices } from '../state/page-notice';
import { useSidebar } from '../state/sidebar';
import { useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(async () => true) }));
vi.mock('./use-native-host', () => host);
import { keptBy, removeProject } from './remove-project';

const channel = (id: string, patch: Partial<Session> = {}): Session => ({ id, title: id, config: { engine: 'claude' }, binding: { mode: 'independent', cwd: '/site' }, status: 'exited', pid: null, runId: null, error: null, attention: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);
const root = () => useWorkspaceStore.getState().rootDirectory;
beforeEach(() => { vi.clearAllMocks(); clearNotices(); host.closeChannel.mockResolvedValue(true); useWorkspaceStore.setState({ rootDirectory: '/site', sessions: [channel('a', { binding: { mode: 'independent', cwd: '/other' } })] }); useSidebar.setState({ project: '/site' }); });

describe('Remove from sidebar', () => {
  it('says why a project cannot go yet', () => {
    expect(keptBy([], false, 1)).toBeNull(); expect(keptBy([channel('a')], false, 2)).toBeNull();
    expect(keptBy([channel('a', { status: 'running' })], false, 2)).toBe('Stop its channels first'); expect(keptBy([channel('a', { status: 'starting' })], false, 2)).toBe('Stop its channels first');
    expect(keptBy([], true, 1)).toContain('bots'); expect(keptBy([], false, 1, true)).toContain('cloud sessions'); expect(keptBy([channel('a'), channel('b')], false, 2)).toContain('only channels');
  });
  it('closes the open project with no channels, the next one opening in its place, and Undo opens it again', async () => {
    expect(await removeProject({ name: 'site', directory: '/site', channels: [] }, '/other')).toBe(true); expect(root()).toBe('/other'); expect(useSidebar.getState().project).toBeNull(); expect(host.closeChannel).not.toHaveBeenCalled();
    void usePageNotices.getState().items.at(-1)!.undo!(); expect(root()).toBe('/site');
  });
  it('leaves none open when it is the last one', async () => { await removeProject({ name: 'site', directory: '/site', channels: [] }, null); expect(root()).toBeNull(); expect(useWorkspaceStore.getState().sessions[0].binding).toEqual({ mode: 'independent', cwd: '/other' }); });
  it('closes the stopped channels of another project, leaving the open one open, with no Undo', async () => {
    await removeProject({ name: 'other', directory: '/other', channels: [channel('a')] }, '/site'); expect(host.closeChannel.mock.calls).toEqual([['a']]); expect(root()).toBe('/site'); expect(usePageNotices.getState().items.at(-1)!.undo).toBeUndefined();
  });
  it('stays when a channel could not be closed, and says why', async () => {
    host.closeChannel.mockResolvedValue(false); useWorkspaceStore.setState({ sessions: [channel('a', { error: 'The findings could not be saved.' })] });
    expect(await removeProject({ name: 'site', directory: '/site', channels: [channel('a')] }, null)).toBe(false); expect(root()).toBe('/site'); expect(usePageNotices.getState().items.at(-1)!.text).toBe('The findings could not be saved.');
  });
});
