import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotRunRequest } from '../../shared/bots';
import { arrangeTiles, createSession, useWorkspaceStore } from '../state/workspace-store';
import { chatDrafts, chatSent, useChatStore } from '../state/chat-store';
import { botChatConfig, botRun, chatOccupied } from './bot-run';

vi.mock('./terminals', () => ({ focusTerminal: () => {}, routeTerminalEvent: () => {}, terminalDimensions: () => ({ cols: 100, rows: 24 }), releaseRemovedTerminals: () => {}, watchOutput: () => () => {}, writeTerminal: async () => true, submitTerminal: async () => true }));
afterEach(() => { vi.unstubAllGlobals(); chatDrafts.clear(); useChatStore.setState({ threads: {} }); });

const CHAT = '55555555-5555-4555-8555-555555555555';
const find = (id: string) => useWorkspaceStore.getState().sessions.find((session) => session.id === id);
const request = (change: Partial<BotRunRequest> = {}): BotRunRequest => ({ requestId: 'r1', botId: '66666666-6666-4666-8666-666666666666', sessionId: CHAT, title: 'Ops', engine: { engine: 'claude', model: 'sonnet' }, directory: '/storage/bots/b/home', permissions: 'edits', memoryKey: 'bot-66666666', message: '[Routine "Morning check" · schedule]\n\nCheck the board.', ...change });
function host() {
  const chats: { action: string; text?: string }[] = [];
  const codingHub = {
    startSession: vi.fn(async ({ sessionId, cwd }: { sessionId: string; cwd: string }) => ({ ok: true, value: { sessionId, runId: '77777777-7777-4777-8777-777777777777', pid: 10, cwd, engine: find(sessionId)!.config.engine } })),
    chat: vi.fn(async (value: { action: string; text?: string }) => { chats.push(value); return { ok: true, value: null }; }),
  };
  vi.stubGlobal('window', { codingHub }); vi.stubGlobal('document', { querySelector: () => null }); vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
  const first = createSession('shell'); useWorkspaceStore.setState({ persistenceReady: true, rootDirectory: '/project', sessions: [first], tiles: arrangeTiles([first], 'grid'), layoutMode: 'grid' });
  return { codingHub, chats };
}

describe('a bot routine in the window', () => {
  it('opens the bot’s chat with its id, folder, model, level and memory key, and starts it', async () => {
    const { codingHub } = host();
    expect(await botRun(request())).toEqual({});
    const chat = find(CHAT)!;
    expect(chat).toMatchObject({ title: 'Ops', binding: { mode: 'independent', cwd: '/storage/bots/b/home' }, config: { engine: 'claude', chat: true, model: 'sonnet', permissions: 'edits', memoryKey: 'bot-66666666' } });
    expect(codingHub.startSession).toHaveBeenCalledTimes(1);
  });

  it('signs a Claude Code bot’s chat in as its account profile, and starts it afresh when the profile changed', () => {
    const profile = '88888888-8888-4888-8888-888888888888'; const base = createSession('claude').config;
    expect(botChatConfig(request({ profile }), base)).toMatchObject({ engine: 'claude', accountProfileId: profile });
    expect(botChatConfig(request(), base)).not.toHaveProperty('accountProfileId');
    const resumed = { ...base, resumeId: '99999999-9999-4999-8999-999999999999', accountProfileId: profile } as typeof base;
    expect(botChatConfig(request({ profile }), resumed)).toMatchObject({ resumeId: resumed.engine === 'claude' ? resumed.resumeId : '' });
    expect(botChatConfig(request(), resumed)).not.toHaveProperty('resumeId');
    for (const engine of ['claude', 'codex'] as const) {
      const selected = botChatConfig(request({ engine: { engine, model: '', effort: 'high' } }), createSession(engine).config);
      const key = engine === 'claude' ? 'effort' : 'reasoningEffort';
      expect(selected).toHaveProperty(key, 'high');
      expect(botChatConfig(request({ engine: { engine, model: '' } }), selected)).not.toHaveProperty(key, 'high');
    }
    expect(botChatConfig(request({ engine: { engine: 'codex', model: '' }, profile }), createSession('codex').config)).toHaveProperty('accountProfileId', profile);
  });

  it('sends into a running chat, and holds while the person writes there, it replies, or an approval waits', async () => {
    const { chats } = host();
    const chat = { ...createSession('claude', { mode: 'independent', cwd: '/storage/bots/b/home' }), id: CHAT, status: 'running' as const, runId: '77777777-7777-4777-8777-777777777777' }; chat.config = { ...chat.config, chat: true } as typeof chat.config;
    useWorkspaceStore.setState((state) => ({ sessions: [...state.sessions, chat] }));
    chatDrafts.set(CHAT, { text: 'half a thought', images: [] }); expect(await botRun(request())).toEqual({ held: true }); expect(chats).toEqual([]);
    chatDrafts.delete(CHAT); expect(chatOccupied(CHAT)).toBe(false);
    expect(await botRun(request())).toEqual({}); expect(chats[0]).toMatchObject({ action: 'send', text: expect.stringContaining('[Routine "Morning check"') });
    chatSent(CHAT, 'another', []); expect(await botRun(request())).toEqual({ held: true });
  });
});
