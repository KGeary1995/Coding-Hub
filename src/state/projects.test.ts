import { describe, expect, it } from 'vitest';
import type { Session } from '../../shared/types';
import { mergeTiles, openProject, shownTiles, within } from './projects';
import { arrangeTiles, useWorkspaceStore } from './workspace-store';

const channel = (id: string, binding: Session['binding'] = { mode: 'workspace' }, patch: Partial<Session> = {}): Session => ({ id, title: id, config: { engine: 'shell' }, binding, status: 'idle', pid: null, runId: null, error: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);

describe('a project', () => {
  it('holds a folder inside it, however the path is written', () => {
    expect(within('/code/alpha/web', '/code/alpha')).toBe(true); expect(within('/code/alphabet', '/code/alpha')).toBe(false);
    expect(within('C:\\Code\\Alpha\\', 'c:/code/alpha')).toBe(true);
  });
  it('keeps the open project’s channels with it when another project opens', () => {
    useWorkspaceStore.setState({ rootDirectory: '/code/alpha', sessions: [channel('a'), channel('b', { mode: 'independent', cwd: '/code/beta' })] });
    useWorkspaceStore.getState().setRootDirectory('/code/beta');
    expect(useWorkspaceStore.getState().sessions.map((item) => item.binding)).toEqual([{ mode: 'independent', cwd: '/code/alpha' }, { mode: 'independent', cwd: '/code/beta' }]);
    // The first project opened: channels set to the workspace follow it, as before.
    useWorkspaceStore.setState({ rootDirectory: null, sessions: [channel('a')] }); useWorkspaceStore.getState().setRootDirectory('/code/alpha');
    expect(useWorkspaceStore.getState().sessions[0].binding).toEqual({ mode: 'workspace' });
  });
  it('leaves the channel shown large and the grid’s layout as they are when another opens: every project’s channels always show', () => {
    const dragged = [{ sessionId: 'a', x: 0, y: 0, w: 3, h: 10, minW: 3, minH: 10 }, { sessionId: 'b', x: 0, y: 40, w: 3, h: 10, minW: 3, minH: 10 }];
    useWorkspaceStore.setState({ rootDirectory: '/code/alpha', sessions: [channel('a'), channel('b', { mode: 'independent', cwd: '/code/beta' })], layoutMode: 'grid', tiles: dragged, focusedSessionId: 'a' });
    openProject('/code/beta'); expect(useWorkspaceStore.getState()).toMatchObject({ rootDirectory: '/code/beta', tiles: dragged, focusedSessionId: 'a' });
    useWorkspaceStore.setState({ focusedSessionId: null });
  });
  it('keeps the hidden channels\' tiles below the shown ones, so the saved grid never overlaps', () => {
    const tile = (sessionId: string, x: number, y: number) => ({ sessionId, x, y, w: 6, h: 12, minW: 3, minH: 10 });
    // c and d (finished) sat at the top; a and b were laid out afresh there too.
    const merged = mergeTiles([tile('a', 0, 12), tile('c', 0, 0), tile('d', 6, 0), tile('b', 6, 12)], [tile('a', 0, 0), tile('b', 6, 0)]);
    expect(merged).toEqual([tile('c', 0, 12), tile('d', 6, 12), tile('a', 0, 0), tile('b', 6, 0)]);
    const overlaps = merged.some((one, index) => merged.slice(index + 1).some((other) => one.x < other.x + other.w && one.x + one.w > other.x && one.y < other.y + other.h && one.y + one.h > other.y));
    expect(overlaps).toBe(false);
    // Nothing hidden: the grid's own layout.
    expect(mergeTiles([tile('a', 0, 5)], [tile('a', 0, 0)])).toEqual([tile('a', 0, 0)]);
  });
});

describe('the open channels’ tiles while the finished ones are hidden', () => {
  const tile = (sessionId: string, x: number, y: number, w = 6, h = 12) => ({ sessionId, x, y, w, h, minW: 3, minH: 10 });
  const shown = [channel('a'), channel('b')];
  it('keep a layout made while they were shown (above the hidden ones)', () => {
    const made = [tile('h', 0, 30), tile('a', 0, 0, 4), tile('b', 4, 0, 8, 20)];
    expect(shownTiles(made, shown, 'grid')).toEqual([tile('a', 0, 0, 4), tile('b', 4, 0, 8, 20)]);
  });
  it('are laid out afresh from every channel as Trace arranged them , not left at their share of the grid', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => channel(id)); const three = six.slice(0, 3);
    expect(shownTiles(arrangeTiles(six, 'grid'), three, 'grid')).toEqual(arrangeTiles(three, 'grid'));
  });
  it('are laid out afresh among the hidden ones, or when one has no tile', () => {
    expect(shownTiles([tile('a', 0, 0), tile('h', 6, 0), tile('b', 0, 12)], shown, 'grid')).toEqual(arrangeTiles(shown, 'grid'));
    expect(shownTiles([tile('a', 0, 0), tile('h', 0, 12)], shown, 'grid')).toEqual(arrangeTiles(shown, 'grid'));
  });
});
