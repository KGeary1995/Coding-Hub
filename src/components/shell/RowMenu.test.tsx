// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../shared/types';
import { useAccountStore } from '../../state/account-store';
import { useHubStore } from '../../state/hub-store';
import { useSidebar } from '../../state/sidebar';
import { useWorkspaceStore } from '../../state/workspace-store';

const host = vi.hoisted(() => ({ closeChannel: vi.fn(async () => true), startSession: vi.fn(async () => {}), stopSession: vi.fn(async () => true), removeChannel: vi.fn(), settled: vi.fn(async () => {}) }));
vi.mock('../../runtime/use-native-host', () => host);
import { ChannelRow } from './ChannelRow';
import { menuPlace } from './RowMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const channel = (id: string, patch: Partial<Session> = {}): Session => ({ id, title: 'Fix the login', config: { engine: 'claude', model: '' }, binding: { mode: 'workspace' }, status: 'exited', pid: null, runId: null, error: null, attention: null, createdAt: '', endedAt: null, exitCode: null, logFile: null, ...patch } as Session);
let root: Root; let page: HTMLElement;
const Rows = () => <>{useWorkspaceStore((state) => state.sessions).map((session) => <ChannelRow key={session.id} session={session} />)}</>;
const draw = (sessions: Session[]) => { useWorkspaceStore.setState({ sessions, focusedSessionId: null, rootDirectory: '/site' }); act(() => root.render(<Rows />)); };
const line = () => page.querySelector<HTMLButtonElement>('[data-channel="a"]')!;
const items = () => [...document.querySelectorAll<HTMLButtonElement>('.tr-row-menu [role="menuitem"]')]; const item = (name: string) => items().find((button) => button.querySelector('span')?.textContent === name)!;
const rightClick = () => act(() => { line().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 90 })); });
const key = (target: Element, name: string, more = {}) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more })); });
beforeEach(() => { vi.clearAllMocks(); useSidebar.setState({ finished: [] }); page = document.createElement('div'); document.body.append(page); root = createRoot(page); });
afterEach(() => { act(() => root.unmount()); page.remove(); });

describe('a channel’s line in the sidebar', () => {
  it('says when it last replied, its state only when that tells something, and the agent and account in its tooltip', () => {
    const run = (patch: Partial<Session> = {}) => channel('a', { status: 'running', runId: 'r', pid: 1, config: { engine: 'claude', chat: true, model: '', accountProfileId: 'w1' } as Session['config'], ...patch }); const end = () => page.querySelector('.tr-side-end')!;
    useAccountStore.setState({ profiles: [{ id: 'w1', name: 'Work', provider: 'claude' }] as never });
    useHubStore.setState({ usage: [{ runId: 'r', sessionId: 'a', lastReply: new Date(Date.now() - 5 * 60000).toISOString(), activity: 'idle' }] as never });
    draw([run()]); expect(end().querySelector('.tr-side-when')?.textContent).toBe('5 min'); expect(end().querySelector('.tr-side-word')).toBeNull(); expect(end().querySelector('.tr-side-who')?.textContent).toBe('Work'); expect(line().title).toContain('Claude Code, Work');
    draw([channel('a', { endedAt: new Date().toISOString() })]); expect(end().querySelector('.tr-side-word')?.textContent).toBe('Stopped'); expect(end().querySelector('.tr-side-when')).toBeNull();
    useHubStore.setState({ usage: [] }); useAccountStore.setState({ profiles: [] });
  });
  it('opens its actions by a right click, the ⋯ beside it, and Shift+F10', () => {
    draw([channel('a'), channel('b')]); rightClick(); expect(items().map((button) => button.querySelector('span')!.textContent)).toEqual(['Open', 'Rename', 'Duplicate', 'Start', 'Mark finished', 'Close']);
    key(document.activeElement!, 'Escape'); expect(items()).toEqual([]); expect(document.activeElement).toBe(line());
    act(() => page.querySelector<HTMLButtonElement>('.tr-side-dots')!.click()); expect(items()).toHaveLength(6); act(() => page.querySelector<HTMLButtonElement>('.tr-side-dots')!.click()); expect(items()).toEqual([]);
    key(line(), 'F10', { shiftKey: true }); expect(items()).toHaveLength(6); expect(document.activeElement).toBe(items()[0]);
  });
  const rename = (text: string, ending: string) => { rightClick(); act(() => item('Rename').click()); const field = page.querySelector<HTMLInputElement>('.renaming input')!; expect(document.activeElement).toBe(field); act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); }); key(field, ending); };
  const title = () => useWorkspaceStore.getState().sessions[0].title;
  it('renames in place; Escape and an empty name leave it as it was', () => {
    draw([channel('a'), channel('b')]); rename('  Fix the footer ', 'Enter'); expect(title()).toBe('Fix the footer'); expect(line().textContent).toContain('Fix the footer');
    rename('Something else', 'Escape'); expect(title()).toBe('Fix the footer'); rename('   ', 'Enter'); expect(title()).toBe('Fix the footer');
  });
  it('does not turn a name Trace worked out into one the person gave', () => { draw([channel('a', { title: 'Claude Code' }), channel('b')]); rightClick(); act(() => item('Rename').click()); key(page.querySelector('.renaming input')!, 'Enter'); expect(title()).toBe('Claude Code'); });
  it('closes a stopped channel at once, and asks before it stops one', async () => {
    draw([channel('a'), channel('b')]); rightClick(); await act(async () => item('Close').click()); expect(host.closeChannel).toHaveBeenCalledExactlyOnceWith('a');
    draw([channel('a', { status: 'running' }), channel('b')]); rightClick(); expect(item('Stop')).toBeTruthy(); await act(async () => item('Close').click()); expect(host.closeChannel).toHaveBeenCalledTimes(1);
    const ask = document.querySelector('.tr-row-menu .confirm-step')!; expect(ask.textContent).toContain('Stop Claude Code and close “Fix the login”?'); const [yes, keep] = ask.querySelectorAll('button');
    expect(document.activeElement).toBe(keep); await act(async () => yes.click()); expect(host.closeChannel).toHaveBeenCalledTimes(2); expect(document.querySelector('.tr-row-menu')).toBeNull();
  });
  it('keeps Trace’s only channel, and says so', () => { draw([channel('a')]); rightClick(); expect(item('Close').disabled).toBe(true); expect(item('Close').textContent).toContain('at least one channel'); });
  it('offers to bring back one marked finished', () => { useSidebar.setState({ finished: ['a'] }); draw([channel('a'), channel('b')]); rightClick(); expect(item('Mark finished')).toBeUndefined(); act(() => item('Bring back').click()); expect(useSidebar.getState().finished).toEqual([]); });
});
describe('where a menu stands', () => {
  const size = { width: 260, height: 240 }; const view = { width: 1000, height: 700 };
  it('is whole in the window: beside the pointer, up from it near the bottom, and away from the edges', () => {
    expect(menuPlace({ x: 40, y: 90 }, size, view)).toEqual({ left: 40, top: 90 }); expect(menuPlace({ x: 40, y: 600 }, size, view)).toEqual({ left: 40, top: 360 });
    expect(menuPlace({ x: 990, y: 0 }, size, view)).toEqual({ left: 732, top: 0 }); expect(menuPlace({ x: 0, y: 200 }, size, { width: 1000, height: 300 })).toEqual({ left: 8, top: 52 });
  });
});
