import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../shared/types';
import { useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ settled: vi.fn(), startSession: vi.fn() })); const send = vi.hoisted(() => ({ sendToChannel: vi.fn() }));
vi.mock('./use-native-host', () => host); vi.mock('./send-to-channel', () => send);
import { reviveChat } from './revive-chat';

const set = (change: Partial<Session>) => useWorkspaceStore.setState({ sessions: [{ id: 'a', status: 'exited', error: null, ...change } as Session] });
beforeEach(() => { vi.clearAllMocks(); set({}); host.startSession.mockImplementation(async () => set({ status: 'running' })); host.settled.mockImplementation(async () => set({ status: 'running' })); send.sendToChannel.mockResolvedValue(true); });

describe('a message to a chat that is not running', () => {
  it('starts it, then goes to it', async () => { expect(await reviveChat('a', 'hi', [])).toBeNull(); expect(send.sendToChannel).toHaveBeenCalledWith(expect.objectContaining({ status: 'running' }), 'hi', []); });
  it('waits for one that is starting already, rather than start it twice', async () => { set({ status: 'starting' }); await reviveChat('a', 'hi', []); expect(host.startSession).not.toHaveBeenCalled(); expect(send.sendToChannel).toHaveBeenCalled(); });
  it('says why it could not, and sends nothing', async () => { host.startSession.mockImplementation(async () => set({ error: 'Sign in first.' })); expect(await reviveChat('a', 'hi', [])).toBe('Sign in first.'); expect(send.sendToChannel).not.toHaveBeenCalled(); });
  it('says so when the message did not go', async () => { send.sendToChannel.mockResolvedValue(false); expect(await reviveChat('a', 'hi', [])).toBe('The message could not be sent.'); });
});
