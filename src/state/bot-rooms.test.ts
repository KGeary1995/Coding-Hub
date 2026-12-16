import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotRoomView } from '../../shared/bot-room';
import { roomHead } from '../../shared/bot-room';
import { applyChatEvent, useChatStore } from './chat-store';
import { applyBotChats, botChatReplied, lookingAt, useBotChats } from './bot-chats';
import { loadRoom, lookingAtRoom, roomReplied, roomSeen, roomSend, roomStop, useBotRooms } from './bot-rooms';
import { roomShown, selectMember, selectTeam, TEAM_OVERVIEW, useBotStore } from './bot-store';
import { useWorkspaceStore } from './workspace-store';

/** Teams' rooms in the window (docs/bots.md, section 23): what was read, and unread. */
const TEAM = 'project:c:/work/app';
const chat = (change: Partial<BotChatView> = {}): BotChatView => ({ botId: 'bot-1', name: 'Vera', sessionId: 'chat-1', team: TEAM, status: 'running', runId: 'run-1', config: { engine: 'claude', chat: true, permissions: 'edits', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cwd: 'C:\\Work\\App', resumed: false, busy: false, waiting: null, queued: 0, error: null, saved: false, ...change });
const room = (count: number): BotRoomView => ({ team: { id: 'team-1', directory: 'C:\\Work\\App', lead: null }, messages: Array.from({ length: count }, (_, index) => ({ id: `n${index}`, at: '2026-12-15T09:00:00.000Z', kind: 'note' as const, text: `note ${index}` })), working: [] });
const focus = (has: boolean) => vi.stubGlobal('document', { hasFocus: () => has });
/** A stand-in bridge: each request answered by `answer`, in the order asked. */
function bridge(answer: (request: { action: string; text?: string }) => Promise<unknown> | unknown) {
  const asked: { action: string; text?: string }[] = [];
  vi.stubGlobal('window', { codingHub: { workbench: async (request: { action: string; text?: string }) => { asked.push(request); const value = await answer(request); return value instanceof Error ? { ok: false, error: { code: (value as Error & { code?: string }).code ?? 'HOST_ERROR', message: value.message } } : { ok: true, value }; } } });
  return asked;
}
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });
afterEach(() => { vi.unstubAllGlobals(); useBotRooms.setState({ rooms: {}, unread: {} }); useBotChats.setState({ chats: {}, unread: {}, loaded: false }); useChatStore.setState({ threads: {} }); useWorkspaceStore.setState({ sessions: [], activeView: 'workspace' }); useBotStore.setState({ team: null, member: TEAM_OVERVIEW }); lookingAt(() => null); lookingAtRoom(() => null); });

describe('a room as the window reads it', () => {
  it('keeps what the host answered, and says why a read failed without losing what it showed', async () => {
    let fail = false; bridge(() => fail ? refusal('BOTS_STORAGE', 'Bots are unavailable: Trace’s storage could not be opened.') : room(2));
    await loadRoom(TEAM, 'C:\\Work\\App'); expect(useBotRooms.getState().rooms[TEAM]).toMatchObject({ loaded: true, error: '' }); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(2);
    fail = true; await loadRoom(TEAM, 'C:\\Work\\App');
    expect(useBotRooms.getState().rooms[TEAM].error).toBe('Bots are unavailable: Trace’s storage could not be opened.'); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(2);
  });
  it('reads once at a time: changes told while a read is under way are read once it has answered', async () => {
    let release!: (value: BotRoomView) => void; let count = 0;
    const asked = bridge(() => { count += 1; return count === 1 ? new Promise<BotRoomView>((resolve) => { release = resolve; }) : room(3); });
    const first = loadRoom(TEAM, 'C:\\Work\\App'); void loadRoom(TEAM, 'C:\\Work\\App'); void loadRoom(TEAM, 'C:\\Work\\App'); await Promise.resolve();
    expect(asked).toHaveLength(1); release(room(1)); await first;
    expect(asked).toHaveLength(2); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(3);
  });
  it('a send’s answer is the room as it is now, and a read asked before it never overwrites it', async () => {
    let release!: (value: BotRoomView) => void;
    bridge((request) => request.action === 'bot-room' ? new Promise<BotRoomView>((resolve) => { release = resolve; }) : room(5));
    const reading = loadRoom(TEAM, 'C:\\Work\\App'); await Promise.resolve();
    expect(await roomSend(TEAM, 'C:\\Work\\App', '@Vera hello')).toBeNull(); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(5);
    release(room(1)); await reading; expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(5);
  });
  it('gives back what the host refused, with its code, and leaves the room as it was', async () => {
    const asked = bridge((request) => request.action === 'bot-room' ? room(1) : refusal('ROOM_NO_LEAD', 'This team has no lead. Name the bot you want, or choose a team lead.'));
    await loadRoom(TEAM, 'C:\\Work\\App');
    expect(await roomSend(TEAM, 'C:\\Work\\App', 'Review it')).toEqual({ code: 'ROOM_NO_LEAD', message: 'This team has no lead. Name the bot you want, or choose a team lead.' });
    expect(await roomStop(TEAM, 'C:\\Work\\App', 'bot-1')).toMatchObject({ code: 'ROOM_NO_LEAD' });
    expect(asked.map((request) => request.action)).toEqual(['bot-room', 'bot-room-send', 'bot-room-stop']); expect(useBotRooms.getState().rooms[TEAM]).toMatchObject({ error: '' }); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(1);
  });
});

describe('unread in a team’s room', () => {
  it('counts a room reply that ended while the person looked elsewhere, and reads it when they look', () => {
    focus(true); lookingAtRoom(() => null);
    roomReplied(TEAM); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 2 });
    roomSeen(TEAM); expect(useBotRooms.getState().unread).toEqual({});
    // Looking at that room, with Trace in front: nothing is unread. Trace behind another window: it is.
    lookingAtRoom(() => TEAM); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({});
    focus(false); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
    // Another team's room is its own.
    focus(true); roomReplied('project:d:/sites/academy'); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1, 'project:d:/sites/academy': 1 });
  });
  it('is the room the Bots page shows: the team shown, at its first row', () => {
    focus(true); lookingAtRoom(roomShown); useWorkspaceStore.setState({ activeView: 'bots' }); selectTeam(TEAM);
    roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({});
    // A bot of that team shown instead, or another page: the room's reply is unread.
    selectMember('bot-1'); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
    selectMember(TEAM_OVERVIEW); useWorkspaceStore.setState({ activeView: 'workspace' }); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 2 });
  });
  it('a room turn’s reply in a bot’s chat is the room’s: counted there, not as a reply in the bot’s own chat', () => {
    focus(true); applyBotChats([chat()]);
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: `${roomHead('abcdef12-0000-4000-8000-000000000000')}\n\nThe person asks you, in the team room:\nreview it`, images: 0, remote: true } });
    botChatReplied('chat-1');
    expect(useBotChats.getState().unread).toEqual({}); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
    // The person's own message there is still the chat's.
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: 'and the docs?', images: 0, remote: true } });
    botChatReplied('chat-1');
    expect(useBotChats.getState().unread).toEqual({ 'bot-1': 1 }); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
  });
});
