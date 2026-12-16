import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotRun, BotView } from '../../../shared/bots';
import { roomHead } from '../../../shared/bot-room';
import { useChatStore, type ChatItem, type ChatThread } from '../../state/chat-store';
import type { ThreadEntry } from '../chat/ChatParts';
import { runMessage } from './BotTalk';
import { foldRoomTurns, roomTurnParts } from './RoomTurns';
import { ThreadItems } from '../chat/ChatParts';
import { readFileSync } from 'node:fs';

/** A Team room turn in the bot's own chat (docs/bots.md, section 23): folded into one line there. */
const ROOM = '11111111-2222-4333-8444-555555555555'; const RUN = 'abcdef12-0000-4000-8000-000000000000';
const view = (id: string, name: string, change: Partial<BotView> = {}) => ({ id, name, title: '', avatar: { kind: 'initial', color: '#4f8cff' }, engine: { engine: 'claude', model: '' }, folder: { kind: 'project', directory: 'C:\\Work\\App' }, instructions: 'Lead.', facts: [], skills: [], apps: [],
  permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 }, chatSessionId: `chat-${id}`, paused: false, routines: [], createdAt: '2026-12-01T00:00:00.000Z', memoryKey: 'bot-x', directory: 'C:\\Work\\App', nextAt: null, state: 'idle', lastRun: null, routineNext: {}, learning: { on: true, pending: 0, offers: [] }, roomRoutine: ROOM, ...change }) as unknown as BotView;
const vera = view('b', 'Vera', { title: 'Reviewer', role: 'reviewer' });
const head = roomHead(RUN); const asked = `${head}\n\nThe person asks you, in the team room:\nreview the latest change`;
const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text, images: [], at: '' });
const said = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, blocks: [{ type: 'text', text }], streaming: '' });
const thread = (items: ChatItem[], busy = false): ChatThread => ({ runId: 'run-1', items, results: {}, busy, model: null });
const entries = (items: ChatItem[], busy = false): ThreadEntry[] => { const whole = thread(items, busy); return items.map((item) => ({ item, thread: whole, seat: { id: 'chat-b', engine: 'claude', lead: true, name: 'Vera', working: 'Vera', duties: [], driver: false, colour: 'claude' } })); };
const drawItems = (part: ThreadEntry[]) => <ThreadItems entries={part} table={false} answerFor={() => () => () => {}} view={() => {}} />;
const fold = (items: ChatItem[], busy = false) => renderToStaticMarkup(<div>{foldRoomTurns(entries(items, busy), drawItems)}</div>);
afterEach(() => { useChatStore.setState({ threads: {} }); });

describe('a Team room turn in the bot’s own chat', () => {
  it('splits the thread into ordinary messages and room turns, each turn ending at the next message', () => {
    const parts = roomTurnParts(entries([user('u1', 'hello'), said('a1', 'Hi.'), user('u2', asked), said('a2', 'It reads well.'), user('u3', 'thanks'), said('a3', 'Any time.')]));
    expect(parts.map((part) => [part.room, part.key, part.entries.map((entry) => entry.item.id)])).toEqual([[false, 'u1', ['u1', 'a1']], [true, 'u2', ['u2', 'a2']], [false, 'u3', ['u3', 'a3']]]);
    // A message that only talks about the room is the person's own.
    expect(roomTurnParts(entries([user('u1', 'what did the [Team room say?')])).every((part) => !part.room)).toBe(true);
    // A custom agent's turn carries its instructions above the head.
    expect(roomTurnParts(entries([user('u1', `Your instructions as Vera:\nReview.\n\n\n${asked}`)]))[0].room).toBe(true);
  });
  it('keeps an approval that still waits outside the fold, and says the turn is under way while it is', () => {
    const waiting: ChatItem = { kind: 'permission', id: 'p1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true, answer: null };
    const [part] = roomTurnParts(entries([user('u2', asked), said('a2', 'Writing.'), waiting], true));
    expect(part).toMatchObject({ room: true, live: true }); if (part.room) { expect(part.entries.map((entry) => entry.item.id)).toEqual(['u2', 'a2']); expect(part.waiting.map((entry) => entry.item.id)).toEqual(['p1']); }
    const [answered] = roomTurnParts(entries([user('u2', asked), { ...waiting, answer: 'allowed' }])); if (answered.room) expect(answered.waiting).toEqual([]);
  });
  it('shows in the conversation as “Worked on a team room request”, closed, with all of it inside and the bot’s own messages as they were', () => {
    const html = fold([user('u1', 'hello'), said('a1', 'Hi.'), user('u2', asked), said('a2', 'It reads well.')]);
    expect(html).toMatch(/<details class="bot-room-turn" data-chat-item="u2"><summary><svg[^>]*>.*?<\/svg><span>Worked on a team room request<\/span><small>Its result is in the team room<\/small><\/summary><div class="bot-room-turn-body">/);
    expect(html).not.toMatch(/<details class="bot-room-turn"[^>]* open/);
    // Expandable: the room's message and the reply are inside the fold, the bot's own conversation outside it.
    const inside = html.slice(html.indexOf('<details class="bot-room-turn"'), html.indexOf('</details>', html.indexOf('<details class="bot-room-turn"')));
    expect(inside).toContain('The person asks you, in the team room:'); expect(inside).toContain('It reads well.'); expect(inside).not.toContain('Hi.');
    expect(html).toContain('<p class="chat-user-text">hello</p>');
    // Under way: said so; an approval that waits is drawn after the fold, not in it.
    const waiting: ChatItem = { kind: 'permission', id: 'p1', toolName: 'Write', description: 'notes.txt', input: {}, canAllowEdits: true, answer: null };
    const live = fold([user('u2', asked), waiting], true); expect(live).toContain('<span>Working on a team room request</span>');
    expect(live.indexOf('>Allow</button>')).toBeGreaterThan(live.indexOf('</details>'));
  });
  it('leaves a conversation with no room turn exactly as it was, and a bot’s chat is drawn through the fold', () => {
    const items = [user('u1', 'hello'), said('a1', 'Hi.')];
    expect(fold(items)).toBe(renderToStaticMarkup(<div>{drawItems(entries(items))}</div>)); expect(fold(items)).not.toContain('bot-turn-plain');
    expect(readFileSync(new URL('./BotTalk.tsx', import.meta.url), 'utf8')).toContain('fold: foldRoomTurns,');
  });
  it('finds a room run’s turn from Work by its head, so Show in its chat goes to the fold', () => {
    useChatStore.setState({ threads: { 'chat-b': thread([user('u1', 'hello'), user('u2', asked), said('a2', 'It reads well.')]) } });
    const run = { id: RUN, botId: 'b', routineId: ROOM, trigger: 'team room', at: '2026-12-15T09:00:00.000Z', startedAt: '2026-12-15T09:00:01.000Z', where: 'chat', result: 'done', note: 'Replied in the bot’s chat.' } as BotRun;
    expect(runMessage(vera, run, [run])).toBe('u2');
  });
});
