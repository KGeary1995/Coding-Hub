// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkedComputer } from '../../../shared/remote';

const asked = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../runtime/use-native-host', () => ({ startSession: async (id: string) => { asked.push(['start', id]); }, removeChannel: () => {} }));
vi.mock('../../runtime/workbench', () => ({ workbench: async () => ({ plugins: [{ id: 'fx', name: 'Sample', enabled: true, problem: null, tiles: [{ id: 'board', title: 'Sample board' }] }, { id: 'off', name: 'Off', enabled: false, tiles: [{ id: 'x', title: 'Hidden' }] }] }) }));
vi.mock('../chat/TableSetup', () => ({ TableSetup: ({ mode, directory, onFailure, onClose }: { mode: { table: string }; directory: string; onFailure: (error: string) => void; onClose: () => void }) => { asked.push(['setup', mode.table, directory]); return <button id="fail" onClick={() => { onClose(); onFailure('No room.'); }} />; } }));
vi.mock('../../state/linked-store', async (original) => ({ ...await original<typeof import('../../state/linked-store')>(), refreshLinkedAgents: async () => {}, addLinkedChannel: async (...args: unknown[]) => { asked.push(['there', ...args]); } }));
import { useNewChannel } from '../../runtime/new-channel';
import { useAgentStore } from '../../state/agent-store';
import { useLinkedStore } from '../../state/linked-store';
import { stageNow, useSidebar } from '../../state/sidebar';
import { useWorkspaceStore } from '../../state/workspace-store';
import { TableWays, TerminalWays } from './ChannelWays';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const PC: LinkedComputer = { id: 'pc', name: 'Desktop', url: null, linked: true, connected: true, error: null, channels: [] };
let root: Root; let page: HTMLElement;
const names = () => [...page.querySelectorAll('.tr-new-ways strong')].map((node) => node.textContent);
const press = async (name: string) => { await act(async () => { [...page.querySelectorAll<HTMLButtonElement>('.tr-new-ways > button')].find((button) => button.querySelector('strong')!.textContent === name)!.click(); }); };
const show = async (element: React.ReactNode) => { await act(async () => { root.render(element); }); };
const agent = (id: string, look: object) => ({ id, active: true, look: { name: id, color: '#7c9cff', initials: 'AA', chat: true, ...look } });
beforeEach(() => {
  asked.length = 0; page = document.createElement('div'); document.body.append(page); root = createRoot(page);
  useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/alpha', sessions: [], tiles: [], focusedSessionId: null, activeView: 'workspace' }); useSidebar.setState({ grid: false, finished: [], elsewhere: null, project: null, kind: 'terminal' }); useNewChannel.setState({ error: '' });
  useAgentStore.setState({ agents: [agent('Aider', {}), agent('Strata', { chatOnly: true }), { ...agent('Resting', {}), active: false }] as never });
});
afterEach(() => { act(() => root.unmount()); page.remove(); useAgentStore.setState({ agents: [] }); useLinkedStore.setState({ agents: {} }); });

describe('the start screen’s terminals', () => {
  it('are a shell, each agent, the added agents that have one, and plugins’ tiles that are on', async () => { await show(<TerminalWays directory="/beta">x</TerminalWays>); expect(names()).toEqual(['Plain terminal', 'Claude Code', 'Codex', 'Gemini', 'Aider', 'Sample board']); });
  it.each([['Claude Code', 'claude'], ['Codex', 'codex'], ['Gemini', 'gemini'], ['Aider', 'custom']])('opens %s in the project chosen, as a terminal, not started', async (name, engine) => {
    await show(<TerminalWays directory="/beta">x</TerminalWays>); await press(name); const [session] = useWorkspaceStore.getState().sessions;
    expect(session.config.engine).toBe(engine); expect('chat' in session.config && session.config.chat).toBeFalsy(); expect(session.binding).toEqual({ mode: 'independent', cwd: '/beta' }); expect(stageNow()).toEqual({ kind: 'channel', id: session.id }); expect(asked).toEqual([]);
  });
  it('starts a plain terminal at once', async () => { await show(<TerminalWays directory="/beta">x</TerminalWays>); await press('Plain terminal'); expect(asked).toEqual([['start', useWorkspaceStore.getState().sessions[0].id]]); });
  it('opens one on another computer, on its page, with that computer’s own agents', async () => {
    useLinkedStore.setState({ agents: { pc: [{ id: 'a1', name: 'Theirs', color: '#7c9cff', initials: 'TH' }, { id: 's', name: 'Strata', color: '#5fb3a1', initials: 'ST', chatOnly: true }] } });
    await show(<TerminalWays directory="/beta" there={PC}>x</TerminalWays>); expect(names()).toEqual(['Plain terminal', 'Claude Code', 'Codex', 'Gemini', 'Theirs']);
    await press('Codex'); await press('Theirs'); expect(asked).toEqual([['there', 'pc', 'codex'], ['there', 'pc', 'custom', 'a1']]); expect(useWorkspaceStore.getState()).toMatchObject({ activeView: 'computer', computerId: 'pc', sessions: [] });
    await show(<TerminalWays directory="/beta" there={{ ...PC, connected: false }}>x</TerminalWays>); expect(page.querySelectorAll('.tr-new-ways > button:not(:disabled)')).toHaveLength(0); expect(page.textContent).toContain('Desktop is not connected.');
  });
});
describe('the start screen’s Round Table', () => {
  it('opens the setup of the kind pressed, in the project chosen, and says why one could not start', async () => {
    await show(<TableWays directory="/beta">x</TableWays>); await press('Discuss'); expect(asked.at(-1)).toEqual(['setup', 'discussion', '/beta']);
    await act(async () => { page.querySelector<HTMLButtonElement>('#fail')!.click(); }); expect(useNewChannel.getState().error).toBe('No room.'); await press('Plan and build'); expect(asked.at(-1)).toEqual(['setup', 'hierarchy', '/beta']); expect(useNewChannel.getState().error).toBe('');
  });
  it('is this computer’s only', async () => { await show(<TableWays directory="/beta" there={PC}>x</TableWays>); expect(page.querySelectorAll('.tr-new-ways > button:not(:disabled)')).toHaveLength(0); expect(page.textContent).toContain('starts on this computer'); });
});
