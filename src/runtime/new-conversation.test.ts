import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../shared/types';
import { arrangeTiles, createSession, useWorkspaceStore } from '../state/workspace-store';

const host = vi.hoisted(() => ({ calls: [] as string[], stops: true, startedWith: null as unknown }));
vi.mock('./use-native-host', async () => {
  const { useWorkspaceStore: store } = await import('../state/workspace-store');
  const status = (id: string, next: Session['status']) => store.setState((state) => ({ sessions: state.sessions.map((item) => item.id === id ? { ...item, status: next } : item) }));
  return {
    stopSession: vi.fn(async (id: string) => { host.calls.push('stop'); if (host.stops) status(id, 'idle'); return host.stops; }),
    settled: vi.fn(async () => { host.calls.push('settled'); }),
    startSession: vi.fn(async (id: string) => { host.calls.push('start'); host.startedWith = store.getState().sessions.find((item) => item.id === id)?.config; status(id, 'running'); return false; }),
  };
});
vi.mock('./side-chat', () => ({ closeAside: vi.fn(async () => { host.calls.push('close side'); }) }));
const { newConversation } = await import('./new-conversation');

function chat(resumeId?: string) {
  const session: Session = { ...createSession('claude'), status: 'running', runId: '11111111-1111-4111-8111-111111111111', config: { engine: 'claude', chat: true, model: 'haiku', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null }, permissions: 'ask', ...(resumeId ? { resumeId } : {}) } };
  useWorkspaceStore.setState({ sessions: [session], tiles: arrangeTiles([session], 'grid') }); return session;
}
beforeEach(() => { host.calls = []; host.stops = true; host.startedWith = null; });

describe('/clear: a new conversation in the chat', () => {
  it('stops the chat, forgets the conversation it would resume and starts it again, its settings otherwise kept', async () => {
    const session = chat('22222222-2222-4222-8222-222222222222');
    expect(await newConversation(session.id)).toBeNull();
    expect(host.calls).toEqual(['stop', 'settled', 'start']);
    expect(host.startedWith).toEqual({ engine: 'claude', chat: true, model: 'haiku', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null }, permissions: 'ask' });
  });
  it('says why when the chat could not be stopped, and starts nothing', async () => {
    const session = chat(); host.stops = false;
    expect(await newConversation(session.id)).toBe('Trace could not stop this chat to start a new conversation. Try /clear again.');
    expect(host.calls).toEqual(['stop']);
  });
  it('keeps the old conversation when the chat does not start again, so it can resume it', async () => {
    const session = chat('22222222-2222-4222-8222-222222222222');
    const { startSession } = await import('./use-native-host');
    vi.mocked(startSession).mockImplementationOnce(async () => { host.calls.push('start'); return false; });
    expect(await newConversation(session.id)).toMatch(/did not start again, so it keeps its conversation/);
    const config = useWorkspaceStore.getState().sessions[0].config; expect(config).toMatchObject({ resumeId: '22222222-2222-4222-8222-222222222222' });
  });
  it('refuses a channel that is gone', async () => {
    chat(); expect(await newConversation('nope')).toBe('This channel cannot start a new conversation.'); expect(host.calls).toEqual([]);
  });
});
