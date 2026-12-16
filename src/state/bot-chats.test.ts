import { afterEach, describe, expect, it } from 'vitest';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotView } from '../../shared/bots';
import { applyChatEvent, forgetChatsExcept, useChatStore } from './chat-store';
import { applyBotChats, botChatEvent, botChatReplied, botChatSeen, botChatSession, lookingAt, useBotChats } from './bot-chats';
import { createSession, useWorkspaceStore } from './workspace-store';
import { needsYou } from './needs-you';

const view = (change: Partial<BotChatView> = {}): BotChatView => ({ botId: 'bot-1', name: 'Scout', sessionId: 'chat-1', team: 'project:c:/work/app', status: 'running', runId: 'run-1', config: { engine: 'claude', chat: true, permissions: 'edits', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cwd: 'C:\\Work\\App', resumed: false, busy: false, waiting: null, queued: 0, error: null, saved: false, ...change });
afterEach(() => { useBotChats.setState({ chats: {}, unread: {}, loaded: false }); useChatStore.setState({ threads: {} }); useWorkspaceStore.setState({ sessions: [] }); lookingAt(() => null); });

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
    // Started again after its idle stop: what it showed stays, with a line that it goes on.
    applyBotChats([view({ runId: 'run-2', resumed: true })]);
    const items = useChatStore.getState().threads['chat-1'].items; expect(items[0]).toMatchObject({ kind: 'user', text: 'hi' }); expect(items.at(-1)).toMatchObject({ kind: 'notice', text: 'Restarted. Claude continues this conversation.' });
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
