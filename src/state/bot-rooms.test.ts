import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotRoomView } from '../../shared/bot-room';
import { roomHead } from '../../shared/bot-room';
import { applyChatEvent, useChatStore } from './chat-store';
import { applyBotChats, botChatReplied, useBotChats } from './bot-chats';
import { loadRoom, roomAnswer, roomDrafts, roomReplied, ROOMS_KEPT, roomSeen, roomSend, roomSending, roomSendKept, roomShown, roomStop, takeRefused, useBotRooms } from './bot-rooms';
import { useWorkspaceStore } from './workspace-store';

/** Teams' rooms in the window (docs/bots.md, section 23): what was read, and unread. */
const TEAM = 'project:c:/work/app';
const chat = (change: Partial<BotChatView> = {}): BotChatView => ({ botId: 'bot-1', name: 'Vera', sessionId: 'chat-1', team: TEAM, status: 'running', runId: 'run-1', config: { engine: 'claude', chat: true, permissions: 'edits', model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } }, cwd: 'C:\\Work\\App', resumed: false, busy: false, waiting: null, queued: 0, error: null, saved: false, ...change });
const room = (count: number): BotRoomView => ({ team: { id: 'team-1', directory: 'C:\\Work\\App', lead: null }, messages: Array.from({ length: count }, (_, index) => ({ id: `n${index}`, at: '2026-12-15T09:00:00.000Z', kind: 'note' as const, text: `note ${index}` })), working: [] });
/** The page as the window has it: Trace in front or not, and the room drawn (`shown`: its team's key; null: a bot or another team is shown), under details laid over it or hidden. */
const page = (focused: boolean, shown: string | null = null, change: { covered?: boolean; hidden?: boolean } = {}) => ({ hasFocus: () => focused, querySelector: (selector: string) => selector === '.bot-room[data-room]' && shown ? { getAttribute: (name: string) => name === 'data-room' ? shown : null, closest: (inside: string) => change.covered && inside === '[inert]' ? {} : null, checkVisibility: () => !change.hidden } : null }) as unknown as Document;
const look = (focused: boolean, shown: string | null = null) => vi.stubGlobal('document', page(focused, shown));
/** A stand-in bridge: each request answered by `answer`, in the order asked. */
function bridge(answer: (request: { action: string; text?: string }) => Promise<unknown> | unknown) {
  const asked: { action: string; text?: string }[] = [];
  vi.stubGlobal('window', { codingHub: { workbench: async (request: { action: string; text?: string }) => { asked.push(request); const value = await answer(request); return value instanceof Error ? { ok: false, error: { code: (value as Error & { code?: string }).code ?? 'HOST_ERROR', message: value.message } } : { ok: true, value }; } } });
  return asked;
}
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });
afterEach(() => { vi.unstubAllGlobals(); useBotRooms.setState({ rooms: {}, unread: {}, refused: {} }); roomDrafts.clear(); roomSending.clear(); useBotChats.setState({ chats: {}, unread: {}, loaded: false }); useChatStore.setState({ threads: {} }); useWorkspaceStore.setState({ sessions: [], activeView: 'workspace' }); });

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
    expect(await roomStop(TEAM, 'C:\\Work\\App', 'bot-1')).toMatchObject({ refused: { code: 'ROOM_NO_LEAD' } });
    expect(asked.map((request) => request.action)).toEqual(['bot-room', 'bot-room-send', 'bot-room-stop']); expect(useBotRooms.getState().rooms[TEAM]).toMatchObject({ error: '' }); expect(useBotRooms.getState().rooms[TEAM].view?.messages).toHaveLength(1);
  });
  it('keeps only the room shown and the few read before it: an older room’s whole log is let go of, and read again when shown', async () => {
    bridge(() => room(2)); const keys = ['a', 'b', 'c', 'd', 'e'].map((name) => `project:c:/work/${name}`);
    for (const key of keys) await loadRoom(key, 'C:\\Work\\App');
    expect(ROOMS_KEPT).toBe(3); expect(Object.keys(useBotRooms.getState().rooms)).toEqual(keys.slice(-3));
    // Looked at again, a kept room goes last, so it is not the next to go.
    await loadRoom(keys[2], 'C:\\Work\\App'); await loadRoom(keys[0], 'C:\\Work\\App'); expect(Object.keys(useBotRooms.getState().rooms)).toEqual([keys[4], keys[2], keys[0]]);
  });
});

describe('a message sent from the room’s box', () => {
  it('is kept until the host has taken it, then let go of', async () => {
    let release!: (value: BotRoomView) => void; bridge(() => new Promise<BotRoomView>((resolve) => { release = resolve; }));
    const sending = roomSendKept(TEAM, 'C:\\Work\\App', '@Vera review it', '@Vera review it'); await Promise.resolve();
    expect(roomSending.get(TEAM)).toBe('@Vera review it'); release(room(2));
    expect(await sending).toBe(true); expect(roomSending.has(TEAM)).toBe(false); expect(roomDrafts.has(TEAM)).toBe(false); expect(useBotRooms.getState().refused).toEqual({});
  });
  it('refused after the room was left, the text is back in that room’s draft with why, for when the room is next shown', async () => {
    bridge(() => refusal('TEAM_PAUSED', 'The App team is paused, so nobody would see this. Resume the team first.'));
    // No room is on the page: nothing but the store is there to take the answer.
    expect(await roomSendKept(TEAM, 'C:\\Work\\App', 'review it', 'review it')).toBe(false);
    expect(roomDrafts.get(TEAM)).toBe('review it'); expect(roomSending.has(TEAM)).toBe(false);
    expect(useBotRooms.getState().refused[TEAM]).toEqual({ text: 'review it', error: 'The App team is paused, so nobody would see this. Resume the team first.', noLead: null });
    takeRefused(TEAM); expect(useBotRooms.getState().refused).toEqual({});
  });
  it('never writes over what was written meanwhile, keeps a message that found no lead to send on, and says so when the host did not answer', async () => {
    bridge(() => refusal('ROOM_NO_LEAD', 'This team has no lead. Name the bot you want, or choose a team lead.'));
    const sending = roomSendKept(TEAM, 'C:\\Work\\App', 'review it', 'review it'); roomDrafts.set(TEAM, 'something else'); await sending;
    expect(roomDrafts.get(TEAM)).toBe('something else'); expect(useBotRooms.getState().refused[TEAM]).toMatchObject({ text: 'review it', noLead: 'review it' });
    // One of the questions, or a message sent on to a bot: the box was left as it was, so nothing is put back in it.
    takeRefused(TEAM); roomDrafts.clear(); await roomSendKept(TEAM, 'C:\\Work\\App', 'What needs me today?', null);
    expect(roomDrafts.has(TEAM)).toBe(false); expect(useBotRooms.getState().refused[TEAM]).toMatchObject({ text: '', noLead: 'What needs me today?' });
    vi.stubGlobal('window', { codingHub: { workbench: async () => { throw new Error('The window lost the host.'); } } }); takeRefused(TEAM);
    expect(await roomSendKept(TEAM, 'C:\\Work\\App', 'again', 'again')).toBe(false); expect(useBotRooms.getState().refused[TEAM]).toMatchObject({ text: 'again', error: 'The window lost the host.' });
  });
});

describe('Stop and an answer from the room', () => {
  it('asks to stop one work message only, and gives what the host stopped', async () => {
    const asked = bridge((request) => ({ ...room(1), ...(request.action === 'bot-room-stop' ? { stopped: { running: false, waiting: 1 } } : {}) }));
    expect(await roomStop(TEAM, 'C:\\Work\\App', 'bot-1', 'work-9')).toEqual({ stopped: { running: false, waiting: 1 } });
    expect(asked.at(-1)).toEqual({ action: 'bot-room-stop', directory: 'C:\\Work\\App', botId: 'bot-1', work: 'work-9' });
    await roomStop(TEAM, 'C:\\Work\\App', 'bot-1'); expect(asked.at(-1)).toEqual({ action: 'bot-room-stop', directory: 'C:\\Work\\App', botId: 'bot-1' });
  });
  it('answers an approval a bot asked during its room turn through that chat’s own request, and says why when it cannot', async () => {
    applyBotChats([chat()]); applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'permission', requestId: 'req-1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true } });
    const sent: unknown[] = []; let fail = false;
    vi.stubGlobal('window', { codingHub: { chat: async (request: unknown) => { sent.push(request); return fail ? { ok: false, error: { code: 'CHAT_GONE', message: 'That chat stopped.' } } : { ok: true, value: null }; } } });
    expect(await roomAnswer('chat-1', 'req-1', true, true)).toBeNull();
    expect(sent).toEqual([{ action: 'answer', sessionId: 'chat-1', runId: 'run-1', requestId: 'req-1', allow: true, allowEdits: true }]);
    expect(useChatStore.getState().threads['chat-1'].items.find((item) => item.kind === 'permission')).toMatchObject({ answer: 'allowed' });
    fail = true; expect(await roomAnswer('chat-1', 'req-1', false)).toBe('That chat stopped.');
    // A chat this window has no run of: nothing to answer through.
    expect(await roomAnswer('chat-none', 'req-1', true)).toMatch(/^The answer could not be delivered/);
  });
});

describe('unread in a team’s room', () => {
  it('counts a room reply that ended while the person looked elsewhere, and reads it when they look', () => {
    useWorkspaceStore.setState({ activeView: 'bots' }); look(true);
    roomReplied(TEAM); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 2 });
    roomSeen(TEAM); expect(useBotRooms.getState().unread).toEqual({});
    // That room seen, with Trace in front: nothing is unread. Trace behind another window: it is.
    look(true, TEAM); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({});
    look(false, TEAM); roomReplied(TEAM); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
    // Another team's room is its own.
    look(true, TEAM); roomReplied('project:d:/sites/academy'); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1, 'project:d:/sites/academy': 1 });
  });
  it('reads a room’s replies only while the room is really seen: Trace in front, the Bots page shown, that room drawn, nothing over it', () => {
    useWorkspaceStore.setState({ activeView: 'bots' });
    expect(roomShown(TEAM, page(true, TEAM))).toBe(true);
    expect(roomShown(TEAM, page(false, TEAM))).toBe(false); // Trace is not in front
    expect(roomShown(TEAM, page(true, TEAM, { covered: true }))).toBe(false);
    expect(roomShown(TEAM, page(true, TEAM, { hidden: true }))).toBe(false);
    expect(roomShown(TEAM, page(true))).toBe(false); // a bot of that team is shown instead
    expect(roomShown(TEAM, page(true, 'project:d:/sites/academy'))).toBe(false); // another team's room
    useWorkspaceStore.setState({ activeView: 'workspace' }); expect(roomShown(TEAM, page(true, TEAM))).toBe(false); // another page, the Bots page still drawn behind it
    expect(roomShown(TEAM, undefined)).toBe(false);
  });
  it('a room turn’s reply in a bot’s chat is the room’s: counted there, not as a reply in the bot’s own chat', () => {
    look(true); applyBotChats([chat()]);
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: `${roomHead('abcdef12-0000-4000-8000-000000000000')}\n\nThe person asks you, in the team room:\nreview it`, images: 0, remote: true } });
    botChatReplied('chat-1');
    expect(useBotChats.getState().unread).toEqual({}); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
    // The person's own message there is still the chat's.
    applyChatEvent({ sessionId: 'chat-1', runId: 'run-1', event: { type: 'user', text: 'and the docs?', images: 0, remote: true } });
    botChatReplied('chat-1');
    expect(useBotChats.getState().unread).toEqual({ 'bot-1': 1 }); expect(useBotRooms.getState().unread).toEqual({ [TEAM]: 1 });
  });
});
