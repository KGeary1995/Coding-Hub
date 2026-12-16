import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotView } from '../../shared/bots';
import { applyChatEvent, chatDrafts, chatRested, chatSent, forgetChatsExcept, keptChats, useChatStore } from './chat-store';
import { applyBotChats, botChatEvent, botChatReplied, botChatSeen, botChatSession, botChatShown, loadBotChats, reportWriting, useBotChats, watchBotDrafts, watchBotTiles } from './bot-chats';
import { createSession, useWorkspaceStore } from './workspace-store';
import { needsYou } from './needs-you';

const view = (change: Partial<BotChatView> = {}): BotChatView => ({ botId: 'bot-1', name: 'Scout', sessionId: 'chat-1', team: 'project:c:/work/app', status: 'running', runId: 'run-1', config: { engine: 'claude', chat: true, permissions: 'edits', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cwd: 'C:\\Work\\App', resumed: false, busy: false, waiting: null, queued: 0, error: null, saved: false, ...change });
afterEach(() => { useBotChats.setState({ chats: {}, unread: {}, loaded: false }); useChatStore.setState({ threads: {} }); useWorkspaceStore.setState({ sessions: [] }); });

describe('bots’ chats in the window (docs/bots.md, section 22)', () => {
  it('starts a chat’s thread with each run from the host’s list, keeps it through a restart, closes its approvals when it stops, and keeps it when the workspace forgets its channels', () => {
    applyBotChats([view()]);
    expect(useChatStore.getState().threads['chat-1']).toMatchObject({ runId: 'run-1', items: [] });
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: 'hi', images: 0, remote: true } });
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'permission', requestId: 'p1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true } });
    // The same approval told again (a window that loaded again) is one card.
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'permission', requestId: 'p1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true } });
    expect(useChatStore.getState().threads['chat-1'].items.filter((item) => item.kind === 'permission')).toHaveLength(1);
    applyBotChats([view({ status: 'stopped', runId: null, config: null })]);
    expect(useChatStore.getState().threads['chat-1'].items.find((item) => item.kind === 'permission')).toMatchObject({ answer: 'closed' });
    forgetChatsExcept([]); expect(useChatStore.getState().threads['chat-1']).toBeDefined();
    // Started again after its idle stop: what it showed stays, and nothing is said of it (its runs start and stop by themselves).
    applyBotChats([view({ runId: 'run-2', resumed: true })]);
    const items = useChatStore.getState().threads['chat-1']; expect(items.runId).toBe('run-2'); expect(items.items[0]).toMatchObject({ kind: 'user', text: 'hi' }); expect(items.items.some((item) => item.kind === 'notice')).toBe(false);
  });
  it('keeps the person’s message shown, and working, while its chat starts for it; a new conversation starts an empty thread', () => {
    // Written while the chat was stopped: shown at once (ChatView), then the host starts its run.
    chatSent('chat-1', 'What needs me today?', []);
    applyBotChats([view({ status: 'starting', runId: null })]); applyBotChats([view({ runId: 'run-1' })]);
    expect(useChatStore.getState().threads['chat-1']).toMatchObject({ runId: 'run-1', busy: true, items: [{ kind: 'user', text: 'What needs me today?' }] });
    // The host sends it as the window's own, so its `user` event adds nothing; another device's is added.
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: 'What needs me today?', images: 0 } });
    expect(useChatStore.getState().threads['chat-1'].items).toHaveLength(1);
    // One that waits for a free chat is not being answered yet.
    chatRested('chat-1'); expect(useChatStore.getState().threads['chat-1'].busy).toBe(false);
    useChatStore.setState({ threads: {} }); applyBotChats([view({ status: 'stopped', runId: null })]); applyBotChats([view({ runId: 'run-9' })]);
    expect(useChatStore.getState().threads['chat-1']).toMatchObject({ runId: 'run-9', items: [] });
  });
  it('tells the host again of a message left unsent in a bot’s chat, so a routine stays out of it while the draft is there', async () => {
    vi.useFakeTimers(); const asked: unknown[] = []; vi.stubGlobal('window', { codingHub: { workbench: async (request: unknown) => { asked.push(request); return { ok: true, value: null }; } } });
    try {
      keptChats.add('chat-1'); keptChats.add('chat-2'); chatDrafts.set('chat-1', { text: 'half a thought', images: [] }); chatDrafts.set('chat-2', { text: '   ', images: [] });
      const stop = watchBotDrafts(); await vi.advanceTimersByTimeAsync(15_000);
      // Not typed just now: it holds routines out, and does not keep the chat from its idle stop.
      expect(asked).toEqual([{ action: 'bot-chat-writing', sessionId: 'chat-1', writing: true }]);
      // Typing says so; within 20 seconds it is not told again.
      reportWriting('chat-2', true); reportWriting('chat-2', true); expect(asked.at(-1)).toEqual({ action: 'bot-chat-writing', sessionId: 'chat-2', writing: true, typed: true }); expect(asked).toHaveLength(2);
      reportWriting('chat-2', false); expect(asked.at(-1)).toEqual({ action: 'bot-chat-writing', sessionId: 'chat-2', writing: false });
      stop(); await vi.advanceTimersByTimeAsync(60_000); expect(asked).toHaveLength(3);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); keptChats.clear(); chatDrafts.clear(); reportWriting('chat-1', false); }
  });
  it('routes a bot chat’s session events away from the workspace, unless its chat is a channel there', () => {
    applyBotChats([view()]);
    expect(botChatEvent({ sessionId: 'chat-1' })).toBe(true); expect(botChatEvent({ sessionId: 'other' })).toBe(false);
    useWorkspaceStore.setState({ sessions: [{ ...createSession('claude'), id: 'chat-1' }] }); expect(botChatEvent({ sessionId: 'chat-1' })).toBe(false);
  });
  it('counts a reply as unread unless the person is looking at that bot, and reads it when they do', () => {
    applyBotChats([view()]);
    botChatReplied('chat-1'); botChatReplied('chat-1'); botChatReplied('not-a-bot-chat');
    expect(useBotChats.getState().unread).toEqual({ 'bot-1': 2 });
    botChatSeen('bot-1'); expect(useBotChats.getState().unread).toEqual({});
  });
  it('asks for a running chat’s conversation as the window loads again, also when a push already started its thread empty', async () => {
    const asked: { action: string; sessionId?: string }[] = []; const list = [view(), view({ sessionId: 'chat-2', botId: 'bot-2', runId: 'run-7' }), view({ sessionId: 'chat-3', botId: 'bot-3', status: 'stopped', runId: null })];
    vi.stubGlobal('window', { codingHub: { workbench: async (request: { action: string; sessionId?: string }) => { asked.push(request); return { ok: true, value: request.action === 'bot-chat-list' ? list : true }; } } });
    try {
      // The host's push landed first: chat-1's thread is on its run already, with nothing in it. chat-2 shows its conversation.
      applyBotChats([list[0], list[1]]); applyChatEvent({ sessionId: 'chat-2', runId: 'run-7', event: { type: 'user', text: 'seen here', images: 0, remote: true } });
      await loadBotChats(); await Promise.resolve();
      expect(asked.filter((request) => request.action === 'bot-chat-resync')).toEqual([{ action: 'bot-chat-resync', sessionId: 'chat-1' }]);
    } finally { vi.unstubAllGlobals(); }
  });
  it('reads a bot’s replies only while its conversation is really seen: Trace in front, the Bots page shown, nothing laid over it', () => {
    const node = (change: { covered?: boolean; hidden?: boolean } = {}) => ({ closest: (selector: string) => change.covered && selector === '[inert]' ? {} : null, checkVisibility: () => !change.hidden });
    const page = (focused: boolean, found: ReturnType<typeof node> | null) => ({ hasFocus: () => focused, querySelector: (selector: string) => selector === '.bot-talk[data-bot-chat="chat-1"]' ? found : null }) as unknown as Document;
    useWorkspaceStore.setState({ activeView: 'bots' });
    expect(botChatShown('chat-1', page(true, node()))).toBe(true);
    expect(botChatShown('chat-1', page(false, node()))).toBe(false); // Trace is not in front
    expect(botChatShown('chat-1', page(true, node({ covered: true })))).toBe(false); // the details lie over it (a narrow page)
    expect(botChatShown('chat-1', page(true, node({ hidden: true })))).toBe(false);
    expect(botChatShown('chat-1', page(true, null))).toBe(false); // another bot, or the team's overview, is shown
    useWorkspaceStore.setState({ activeView: 'workspace' }); expect(botChatShown('chat-1', page(true, node()))).toBe(false); // another page
    expect(botChatShown('chat-1', undefined)).toBe(false);
  });
  it('tells the host at once which channels were closed, so a bot’s chat among them is the host’s before the workspace is saved', async () => {
    const asked: unknown[] = []; vi.stubGlobal('window', { codingHub: { workbench: async (request: unknown) => { asked.push(request); return { ok: true, value: null }; } } });
    try {
      useWorkspaceStore.setState({ sessions: [{ ...createSession('claude'), id: 'chat-1' }, { ...createSession('codex'), id: 'other' }] });
      const stop = watchBotTiles();
      useWorkspaceStore.setState({ sessions: [{ ...createSession('codex'), id: 'other' }, { ...createSession('claude'), id: 'new' }] }); await Promise.resolve();
      expect(asked).toEqual([{ action: 'bot-chat-untiled', sessionIds: ['chat-1'] }]);
      stop(); useWorkspaceStore.setState({ sessions: [] }); await Promise.resolve(); expect(asked).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it('lists a bot’s chat waiting for an approval in Needs you, by its bot, to open on the Bots page', () => {
    const waiting = view({ waiting: { message: 'Approve Write: notes.txt', at: '2026-12-15T10:00:00.000Z' } });
    expect(needsYou([], [], [], {}, [], { phases: {} }, [waiting, view({ sessionId: 'chat-2', botId: 'bot-2', name: 'Vera' })])).toEqual([{ key: 'b:chat-1', kind: 'approval', title: 'Scout needs you', detail: 'Approve Write: notes.txt', since: '2026-12-15T10:00:00.000Z', sessionId: 'chat-1', taskId: null, action: 'answer', botId: 'bot-1' }]);
    // Stopped, or a channel in the workspace (listed as one): not twice.
    expect(needsYou([], [], [], {}, [], { phases: {} }, [{ ...waiting, status: 'stopped' }])).toEqual([]);
  });
  it('draws a bot’s chat as the chat components take a channel: running from the host’s list, exited while stopped, on the bot’s settings', () => {
    const bot = { name: 'Scout', chatSessionId: 'chat-1', engine: { engine: 'codex', model: 'gpt-x' }, permissions: 'ask', directory: 'C:\\Work\\App' } as BotView;
    expect(botChatSession(bot, view({ waiting: { message: 'Allow?', at: 'now' } }))).toMatchObject({ id: 'chat-1', title: 'Scout', status: 'running', runId: 'run-1', runningCwd: 'C:\\Work\\App', attention: { message: 'Allow?', at: 'now' } });
    expect(botChatSession(bot, undefined)).toMatchObject({ status: 'exited', runId: null, config: { engine: 'codex', chat: true, permissions: 'ask', model: 'gpt-x' } });
  });
});
