import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOVE_UNDO_MS, type BotData, type BotView } from '../../shared/bots';

const closed: string[] = []; const sessions: { id: string }[] = [];
vi.mock('./use-native-host', () => ({ closeChannel: async (id: string) => { closed.push(id); return true; } }));
vi.mock('../state/workspace-store', () => ({ useWorkspaceStore: { getState: () => ({ sessions }) } }));
import { removeWithUndo, UNDO_MARGIN_MS } from './bot-remove';
import { useBotStore } from '../state/bot-store';
import { clearNotices, undoNotice, usePageNotices } from '../state/page-notice';

const bot = (id: string, name: string) => ({ id, name, title: '', folder: { kind: 'own' }, state: 'idle', paused: false, routines: [], routineNext: {}, lastRun: null, nextAt: null, chatSessionId: `chat-${id}` }) as unknown as BotView;
const data = (bots: BotView[]): BotData => ({ bots, pausedAll: false, runnerRoutines: false });
function bridge(answers: Record<string, unknown>) {
  const asked: { action: string }[] = [];
  vi.stubGlobal('window', { codingHub: { workbench: vi.fn(async (request: { action: string }) => { asked.push(request); const answer = answers[request.action]; return answer instanceof Error ? { ok: false, error: { code: (answer as Error & { code?: string }).code ?? 'UNDO_GONE', message: answer.message } } : { ok: true, value: answer }; }) } });
  return asked;
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-15T12:00:00Z')); closed.length = 0; sessions.length = 0; clearNotices(); useBotStore.setState(useBotStore.getInitialState(), true); });
afterEach(() => { clearNotices(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const until = () => new Date(Date.now() + REMOVE_UNDO_MS).toISOString();

describe('removing with Undo, in the window', () => {
  it('removes at once, says so with Undo a second less than the host holds it, and closes the bot’s chat once it is for good', async () => {
    const asked = bridge({ 'bot-remove': { ...data([bot('a', 'Scout')]), removal: { id: 'r1', until: until(), bots: 1 } } }); sessions.push({ id: 'chat-b' }, { id: 'other' });
    const value = await removeWithUndo({ action: 'bot-remove', id: 'b' }, 'Vera was removed.', ['chat-b', 'chat-not-open']);
    expect(value?.removal?.id).toBe('r1'); expect(useBotStore.getState().data.bots.map((item) => item.name)).toEqual(['Scout']); expect(asked.map((request) => request.action)).toEqual(['bot-remove']);
    const [notice] = usePageNotices.getState().items; expect(notice).toMatchObject({ text: 'Vera was removed.' }); expect(typeof notice.undo).toBe('function'); expect(notice.until - Date.now()).toBe(REMOVE_UNDO_MS - UNDO_MARGIN_MS);
    // The notice leaves a second before the host's time; the chat's tile closes just after it (only a channel that is there).
    vi.advanceTimersByTime(REMOVE_UNDO_MS - UNDO_MARGIN_MS); expect(usePageNotices.getState().items).toEqual([]); expect(closed).toEqual([]);
    vi.advanceTimersByTime(UNDO_MARGIN_MS + 500); expect(closed).toEqual(['chat-b']);
  });
  it('brings it back with Undo: the host is asked at once, the bots are as they were, and no chat is closed', async () => {
    const asked = bridge({ 'bot-team-remove': { ...data([]), removal: { id: 'r2', until: until(), bots: 2 } }, 'bot-undo': data([bot('a', 'Scout'), bot('b', 'Vera')]) }); sessions.push({ id: 'chat-a' }, { id: 'chat-b' });
    const back = vi.fn(); await removeWithUndo({ action: 'bot-team-remove', directory: 'C:\\w\\app' }, 'The App team was removed, with its 2 bots.', ['chat-a', 'chat-b'], back);
    // Another action is under way: an Undo is never dropped for that.
    useBotStore.setState({ busy: true }); expect(await undoNotice(usePageNotices.getState().items[0].id)).toBe(true);
    expect(asked.at(-1)).toEqual({ action: 'bot-undo', id: 'r2' }); expect(useBotStore.getState().data.bots.map((item) => item.name)).toEqual(['Scout', 'Vera']); expect(back).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(REMOVE_UNDO_MS * 2); expect(closed).toEqual([]); expect(usePageNotices.getState().items).toEqual([]);
  });
  it('says why when Undo came too late, and closes the chats as it would have', async () => {
    bridge({ 'bot-remove': { ...data([]), removal: { id: 'r3', until: until(), bots: 1 } }, 'bot-undo': new Error('It is too late to undo this: it was already removed for good.') }); sessions.push({ id: 'chat-b' });
    await removeWithUndo({ action: 'bot-remove', id: 'b' }, 'Vera was removed.', ['chat-b']); await undoNotice(usePageNotices.getState().items[0].id);
    expect(useBotStore.getState().error).toBe('It is too late to undo this: it was already removed for good.'); expect(closed).toEqual(['chat-b']); expect(usePageNotices.getState().items).toEqual([]);
  });
  it('keeps the notice with its Undo, the reason on the page and the bot’s chat open when the host refuses an Undo it can still do later', async () => {
    // No room for the bot (the limit): the host holds the removal for its whole time again, so nothing here treats it as gone.
    const answers: Record<string, unknown> = { 'bot-remove': { ...data([]), removal: { id: 'r4', until: until(), bots: 1 } }, 'bot-undo': Object.assign(new Error('Up to 50 bots are kept, so this cannot be brought back. Remove another bot first.'), { code: 'BOT_LIMIT' }) };
    const asked = bridge(answers); sessions.push({ id: 'chat-b' }); const back = vi.fn();
    await removeWithUndo({ action: 'bot-remove', id: 'b' }, 'Vera was removed.', ['chat-b'], back); vi.advanceTimersByTime(6000);
    expect(await undoNotice(usePageNotices.getState().items[0].id)).toBe(false);
    expect(useBotStore.getState().error).toBe('Up to 50 bots are kept, so this cannot be brought back. Remove another bot first.'); expect(back).not.toHaveBeenCalled();
    const [notice] = usePageNotices.getState().items; expect(notice).toMatchObject({ text: 'Vera was removed.', busy: false }); expect(typeof notice.undo).toBe('function'); expect(notice.until - Date.now()).toBe(REMOVE_UNDO_MS - UNDO_MARGIN_MS);
    // Past the first 8 seconds the tile is still open; room made, Undo brings the bot back and the tile is never closed.
    vi.advanceTimersByTime(5000); expect(closed).toEqual([]); expect(usePageNotices.getState().items).toHaveLength(1);
    answers['bot-undo'] = data([bot('b', 'Vera')]); expect(await undoNotice(notice.id)).toBe(true);
    expect(asked.filter((request) => request.action === 'bot-undo')).toHaveLength(2); expect(useBotStore.getState()).toMatchObject({ error: '', data: { bots: [{ name: 'Vera' }] } }); expect(back).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(REMOVE_UNDO_MS * 3); expect(closed).toEqual([]); expect(usePageNotices.getState().items).toEqual([]);
  });
  it('closes the chats when a refused Undo is then left until the host’s new time has passed', async () => {
    bridge({ 'bot-remove': { ...data([]), removal: { id: 'r5', until: until(), bots: 1 } }, 'bot-undo': Object.assign(new Error('No room.'), { code: 'BOT_LIMIT' }) }); sessions.push({ id: 'chat-b' });
    await removeWithUndo({ action: 'bot-remove', id: 'b' }, 'Vera was removed.', ['chat-b']); vi.advanceTimersByTime(7000 - 1); await undoNotice(usePageNotices.getState().items[0].id);
    vi.advanceTimersByTime(REMOVE_UNDO_MS); expect(closed).toEqual([]); vi.advanceTimersByTime(500); expect(closed).toEqual(['chat-b']);
  });
  it('shows nothing when the host refused the removal, and no Undo for an answer without one', async () => {
    bridge({ 'bot-remove': new Error('This bot is no longer here.'), 'bot-routine-remove': data([]) });
    expect(await removeWithUndo({ action: 'bot-remove', id: 'b' }, 'Vera was removed.', ['chat-b'])).toBeNull(); expect(usePageNotices.getState().items).toEqual([]); expect(useBotStore.getState().error).toBe('This bot is no longer here.');
    expect(await removeWithUndo({ action: 'bot-routine-remove', botId: 'b', routineId: 'r' }, '“Morning check” was deleted.')).toEqual(data([])); expect(usePageNotices.getState().items).toEqual([]);
  });
});
