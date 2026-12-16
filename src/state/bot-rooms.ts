import { create } from 'zustand';
import type { BotRoomRequest, BotRoomView } from '../../shared/bot-room';
import { workbenchAsk } from '../runtime/workbench';
import { useWorkspaceStore } from './workspace-store';

/**
 * Teams' rooms as the window draws them (docs/bots.md, section 23). The host keeps each room (its log, routing, the
 * queue); the window reads the one shown (`bot-room`), again whenever the host says bots changed, and keeps here what it
 * read, by team (the team's key, shared/bot-teams.ts). Unread, per team, is counted in memory as a bot's chat's is
 * (state/bot-chats.ts): a room reply that ended while the person was not looking at that room.
 */
export interface RoomState { /** The room as last read; null until the first answer. */ view: BotRoomView | null; /** Why the last read failed (the host did not answer, or refused). */ error: string; loaded: boolean }
export interface BotRoomsState { rooms: Record<string, RoomState>; /** Room replies the person has not looked at, by team key. */ unread: Record<string, number> }
export const useBotRooms = create<BotRoomsState>(() => ({ rooms: {}, unread: {} }));
/** What the host refused, with its code (ROOM_NO_LEAD offers the bots) and its sentence. */
export interface RoomRefusal { code: string; message: string }

/** Each answer for a team is numbered: a read asked before a send never overwrites that send's answer. */
const asked = new Map<string, number>();
const put = (key: string, change: Partial<RoomState>) => useBotRooms.setState((state) => ({ rooms: { ...state.rooms, [key]: { ...(state.rooms[key] ?? { view: null, error: '', loaded: false }), ...change } } }));
async function ask(key: string, request: BotRoomRequest): Promise<RoomRefusal | null> {
  const mine = (asked.get(key) ?? 0) + 1; asked.set(key, mine);
  const result = await workbenchAsk<BotRoomView>(request);
  if (!result.ok) return result.error;
  if (asked.get(key) === mine) put(key, { view: result.value, error: '', loaded: true });
  return null;
}
/** Reads a team's room. One read at a time for a team: a change told meanwhile is read once that one has answered. */
const reading = new Map<string, { again: boolean }>();
export async function loadRoom(key: string, directory: string): Promise<void> {
  const going = reading.get(key); if (going) { going.again = true; return; }
  const mine = { again: false }; reading.set(key, mine);
  try { const refused = await ask(key, { action: 'bot-room', directory }); if (refused) put(key, { error: refused.message, loaded: true }); }
  finally { reading.delete(key); }
  if (mine.again) await loadRoom(key, directory);
}
/** The person's message to a team: null once the host took it (its answer is the room as it is now), else why not. */
export const roomSend = (key: string, directory: string, text: string) => ask(key, { action: 'bot-room-send', directory, text });
/** Stop for one bot's room work. */
export const roomStop = (key: string, directory: string, botId: string) => ask(key, { action: 'bot-room-stop', directory, botId });

/** The page as the "is it seen" checks read it (a stand-in in tests). */
export type ShownPage = Pick<Document, 'hasFocus' | 'querySelector'>;
const thisPage = (): ShownPage | undefined => typeof document === 'undefined' ? undefined : document;
/**
 * Whether the person can see a conversation of the Bots page now (a bot's chat, a team's room): Trace is in front, the
 * Bots page is the page shown, the conversation `find` picks is drawn, and nothing covers it (the details laid over the
 * page at a narrow size make what is under them `inert`). Only then are its replies read.
 */
export function shownOnBots(page: ShownPage | undefined, find: (page: ShownPage) => Element | null): boolean {
  if (!page?.hasFocus() || useWorkspaceStore.getState().activeView !== 'bots') return false;
  const node = find(page); if (!node || node.closest('[inert]')) return false;
  return typeof node.checkVisibility === 'function' ? node.checkVisibility() : true;
}
/** Whether the person can see a team's room now (TeamRoom marks it `data-room` with the team's key; one room is drawn at a time). */
export function roomShown(team: string, page: ShownPage | undefined = thisPage()): boolean {
  return shownOnBots(page, (drawn) => { const node = drawn.querySelector('.bot-room[data-room]'); return node?.getAttribute('data-room') === team ? node : null; });
}
/** A room turn's reply ended in a bot's chat: unread for its team's room, unless the person can see that room. */
export function roomReplied(team: string) {
  if (!team || roomShown(team)) return;
  useBotRooms.setState((state) => ({ unread: { ...state.unread, [team]: (state.unread[team] ?? 0) + 1 } }));
}
/** The person looked at the room: its replies are read. */
export function roomSeen(team: string) { if (useBotRooms.getState().unread[team]) useBotRooms.setState((state) => { const { [team]: _seen, ...rest } = state.unread; return { unread: rest }; }); }
/** The messages being written in rooms, by team key: kept while the person looks at a bot or another page. */
export const roomDrafts = new Map<string, string>();
