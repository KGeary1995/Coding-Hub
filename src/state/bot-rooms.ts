import { useBotWindow } from './bot-window';
import { create } from 'zustand';
import type { BotRoomRequest, BotRoomView } from '../../shared/bot-room';
import { chatAnswered, useChatStore } from './chat-store';
import { workbenchAsk } from '../runtime/workbench';
import { useWorkspaceStore } from './workspace-store';

/**
 * Teams' rooms as the window draws them (docs/bots.md, section 23). The host keeps each room (its log, routing, the
 * queue); the window reads the one shown (`bot-room`), again whenever the host says bots changed, and keeps here what it
 * read, by team (the team's key, shared/bot-teams.ts). Unread, per team, is counted in memory as a bot's chat's is
 * (state/bot-chats.ts): a room reply that ended while the person was not looking at that room.
 */
export interface RoomState { /** The room as last read; null until the first answer. */ view: BotRoomView | null; /** Why the last read failed (the host did not answer, or refused). */ error: string; loaded: boolean }
/** A message the host did not take, for the room's message box to show when that room is next on the page: its text (when the send had emptied the box), why, and whether it found no lead (the message, to send on to a bot). */
export interface RoomRefused { text: string; error: string; noLead: string | null }
export interface BotRoomsState { rooms: Record<string, RoomState>; /** Room replies the person has not looked at, by team key. */ unread: Record<string, number>; /** Refused sends not shown yet, by team key. */ refused: Record<string, RoomRefused> }
export const useBotRooms = create<BotRoomsState>(() => ({ rooms: {}, unread: {}, refused: {} }));
/** How many rooms are kept as read: the one shown and the few looked at before it. A room's whole log can be megabytes. */
export const ROOMS_KEPT = 3;
/** What the host refused, with its code (ROOM_NO_LEAD offers the bots) and its sentence. */
export interface RoomRefusal { code: string; message: string }

/** Each answer for a team is numbered: a read asked before a send never overwrites that send's answer. */
const asked = new Map<string, number>();
/** The room just read or changed goes last; past ROOMS_KEPT the one read longest ago is let go of (it is read again when shown). */
const put = (key: string, change: Partial<RoomState>) => useBotRooms.setState((state) => {
  const { [key]: was, ...others } = state.rooms; const rooms = { ...others, [key]: { ...(was ?? { view: null, error: '', loaded: false }), ...change } };
  for (const old of Object.keys(rooms).slice(0, Math.max(0, Object.keys(rooms).length - ROOMS_KEPT))) delete rooms[old];
  return { rooms };
});
async function ask(key: string, request: BotRoomRequest, answered?: (view: BotRoomView) => void): Promise<RoomRefusal | null> {
  const mine = (asked.get(key) ?? 0) + 1; asked.set(key, mine);
  const result = await workbenchAsk<BotRoomView>(request);
  if (!result.ok) return result.error;
  // What this request was answered, whether or not a later answer is the room shown.
  answered?.(result.value);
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
/**
 * The message a send took from the room's box, by team key, until the host has answered: kept apart from the draft, so it
 * is neither lost when the room is left meanwhile nor shown as still unsent when the room is opened again.
 */
export const roomSending = new Map<string, string>();
/**
 * Sends a message for the room's box. `written`: what the send took out of the box (null: the box was left as it was).
 * Accepted: true. Refused: the text goes back to the room's draft (unless something else was written meanwhile) and what
 * the host said is kept for the box (`refused`), whether or not that room is still on the page; false.
 */
export async function roomSendKept(key: string, directory: string, message: string, written: string | null): Promise<boolean> {
  if (written) roomSending.set(key, written);
  let error: RoomRefusal | null; try { error = await roomSend(key, directory, message); } catch (failed) { error = { code: 'HOST_ERROR', message: (failed as Error).message || 'The message could not be sent.' }; }
  roomSending.delete(key); if (!error) return true;
  const said = error; if (written && !roomDrafts.get(key)?.trim()) roomDrafts.set(key, written);
  useBotRooms.setState((state) => ({ refused: { ...state.refused, [key]: { text: written ?? '', error: said.message, noLead: said.code === 'ROOM_NO_LEAD' ? message : null } } }));
  return false;
}
/** The room's box took what was refused: it is said once. */
export function takeRefused(key: string) { if (useBotRooms.getState().refused[key]) useBotRooms.setState((state) => { const { [key]: _taken, ...rest } = state.refused; return { refused: rest }; }); }
/**
 * Stop for one work message of the room (`work`; none: all of that bot's room work). What the host stopped (a turn under
 * way, requests taken off the bot's list; neither when it had ended already), or why it refused.
 */
export async function roomStop(key: string, directory: string, botId: string, work?: string): Promise<{ refused: RoomRefusal } | { stopped: { running: boolean; waiting: number } }> {
  let stopped: { running: boolean; waiting: number } | undefined;
  const refused = await ask(key, { action: 'bot-room-stop', directory, botId, ...(work ? { work } : {}) }, (view) => { stopped = view.stopped; }); if (refused) return { refused };
  // A host from before a card's own Stop says nothing of what it stopped: taken as stopped.
  return { stopped: stopped ?? { running: true, waiting: 0 } };
}
/** An approval or a question a bot asked during its room turn, answered from the room through the chat's own request. Why not, or null. */
export async function roomAnswer(sessionId: string, requestId: string, allow: boolean, allowEdits?: boolean, answers?: Record<string, string>): Promise<string | null> {
  const runId = useChatStore.getState().threads[sessionId]?.runId; if (!runId || !window.codingHub) return 'The answer could not be delivered: that bot’s chat is not running in this window.';
  const result = await window.codingHub.chat({ action: 'answer', sessionId, runId, requestId, allow, ...(allowEdits ? { allowEdits } : {}), ...(answers ? { answers } : {}) }).catch(() => null);
  if (!result?.ok) return result?.error.message ?? 'The answer could not be delivered.';
  chatAnswered(sessionId, requestId, allow); return null;
}

/** The page as the "is it seen" checks read it (a stand-in in tests). */
export type ShownPage = Pick<Document, 'hasFocus' | 'querySelector'>;
const thisPage = (): ShownPage | undefined => typeof document === 'undefined' ? undefined : document;
/**
 * Whether the person can see a conversation of the Bots page now (a bot's chat, a team's room): Trace is in front, the
 * Bots page is the page shown, the conversation `find` picks is drawn, and nothing covers it (the details laid over the
 * page at a narrow size make what is under them `inert`). Only then are its replies read.
 */
export function shownOnBots(page: ShownPage | undefined, find: (page: ShownPage) => Element | null): boolean {
  const child = useBotWindow.getState().child;
  if (child && !child.closed) page = child.document;
  if (!page?.hasFocus() || (!child && useWorkspaceStore.getState().activeView !== 'bots')) return false;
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
