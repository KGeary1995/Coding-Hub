import { describe, expect, it } from 'vitest';
import type { BotChatView } from '../../shared/bot-chat';
import type { BotView } from '../../shared/bots';
import type { RemoteChannel } from '../../shared/remote';
import type { Session } from '../../shared/types';
import type { Task } from '../../shared/workbench';
import { createSession } from './workspace-store';
import { botsWaiting, needsYou, waited } from './needs-you';

const running = (extra: Partial<Session> = {}): Session => ({ ...createSession('claude'), status: 'running', runId: crypto.randomUUID(), ...extra });
const task = (extra: Partial<Task>): Task => ({ id: crypto.randomUUID(), title: 'Fix it', directory: '/p', sessionId: null, scope: ['**'], status: 'active', notes: '', verificationId: null, createdAt: '2026-11-10T00:00:00.000Z', sentAt: '2026-11-10T00:00:00.000Z', ...extra });

describe('Needs you', () => {
  it('lists approvals first, with the exact request, the task and since when; then failures, stopped, quiet and review tasks', () => {
    const asking = running({ attention: { message: 'Allow Bash: rm -rf build?', at: '2026-11-10T01:00:00.000Z' } });
    const failed = { ...createSession('codex'), status: 'error' as const, error: 'codex exited with code 1', endedAt: '2026-11-10T02:00:00.000Z' };
    const tasks = [task({ title: 'Clean build', sessionId: asking.id }), task({ title: 'Ship docs', sessionId: failed.id }), task({ title: 'Old work', sessionId: 'gone', outcome: 'stopped' }), task({ title: 'Maybe done', sessionId: 'x', outcome: 'quiet' }), task({ title: 'Ready', status: 'review' }), task({ title: 'Plain', sessionId: 'y' })];
    const items = needsYou([asking, failed], [], tasks);
    expect(items.map((item) => item.kind)).toEqual(['approval', 'failed', 'task-stopped', 'task-quiet', 'task-review']);
    expect(items[0]).toMatchObject({ detail: 'Allow Bash: rm -rf build? · task: Clean build', since: '2026-11-10T01:00:00.000Z', action: 'answer' });
    expect(items[1]).toMatchObject({ detail: 'codex exited with code 1 · task: Ship docs', action: 'retry' });
    expect(items.filter((item) => item.title.includes('Ship docs'))).toHaveLength(0);
  });
  it('lists a bot with something to look at or put right, once, after what is asked; not one that is well', () => {
    const bot = (id: string, more: object) => ({ id, name: id, ...more }) as unknown as BotView; const chat = { sessionId: 'c', botId: 'Vera', name: 'Vera', status: 'running', waiting: { message: 'Allow?', at: null } } as unknown as BotChatView;
    const items = needsYou([], [], [], {}, [], { phases: {} }, [chat], [bot('Scout', { learning: { pending: 2, offers: [] } }), bot('Vera', { learning: { pending: 1, offers: [] } }), bot('Otto', { secretLost: ['r'] }), bot('Ivy', {})]);
    expect(items.map((item) => [item.botId, item.kind, item.detail])).toEqual([['Vera', 'approval', 'Allow?'], ['Scout', 'bot', 'Wants to keep 2 lessons.'], ['Otto', 'bot', 'A routine needs a new secret.']]);
  });
  it('leaves out another computer’s failed channel once it is marked finished there', () => {
    const channel = { sessionId: 's', channel: 2, title: 'x', engine: 'claude', runId: null, running: false, attention: null, cols: null, rows: null, failed: 'exited' } as RemoteChannel; const pc = (item: RemoteChannel) => [{ id: 'pc', name: 'PC', url: null, linked: true, connected: true, error: null, channels: [item] }];
    expect(needsYou([], [], [], {}, pc(channel))).toMatchObject([{ kind: 'failed', computerId: 'pc', sessionId: 's' }]); expect(needsYou([], [], [], {}, pc({ ...channel, finished: true }))).toEqual([]);
  });
  it('lists a channel whose turn ended unseen last, as Done, and not once it asks something or has stopped', () => {
    const done = running({ unseen: true }); const asking = running({ unseen: true, attention: { message: 'Allow?', at: '2026-11-10T01:00:00.000Z' } }); const stopped = { ...running({ unseen: true }), status: 'exited' as const };
    const items = needsYou([done, asking, stopped], [], [task({ title: 'Ready', status: 'review' })]);
    expect(items.map((item) => item.kind)).toEqual(['approval', 'task-review', 'done']);
    expect(items[2]).toMatchObject({ title: 'CH1 replied', sessionId: done.id, action: 'open' });
  });
  it('lists a Round Table message kept from before a restart, but not one simply waiting for the agents', () => {
    const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false };
    expect(needsYou([], [], [], { lead: { ...table, waiting: 'Also update the docs.', waitingKept: true }, other: { ...table, waiting: 'In flight' } })).toMatchObject([{ kind: 'table-waiting', sessionId: 'lead', detail: 'Also update the docs.', action: 'answer' }]);
  });
  it('counts a kept message’s images on a linked computer, which gets how many, not their data', () => {
    const table = { partner: { sessionId: 'p', runId: 'r', engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false, waiting: '', waitingKept: true };
    expect(needsYou([], [], [], { linked: { ...table, waitingImageCount: 2 } })[0]?.detail).toBe('2 images');
  });
  it('lists a linked computer’s channels that wait or failed, with the computer to open, and none from one not connected', () => {
    const channel = { title: '', engine: 'claude' as const, runId: 'r', cols: null, rows: null };
    const computer = (id: string, connected: boolean) => ({ id, name: id === 'mac' ? 'Mac' : 'Laptop', url: null, linked: true, connected, error: null, channels: [
      { ...channel, sessionId: `${id}-1`, channel: 1, running: true, attention: 'Allow Bash: npm test?' },
      { ...channel, sessionId: `${id}-2`, channel: 2, running: false, attention: null, failed: 'claude exited with code 1' },
      { ...channel, sessionId: `${id}-3`, channel: 3, running: true, attention: null }] });
    expect(needsYou([], [], [], {}, [computer('mac', true), computer('laptop', false)])).toMatchObject([
      { kind: 'approval', title: 'Mac CH1 needs approval', detail: 'Allow Bash: npm test?', sessionId: 'mac-1', computerId: 'mac', action: 'answer' },
      { kind: 'failed', title: 'Mac CH2 failed', detail: 'claude exited with code 1', sessionId: 'mac-2', computerId: 'mac', action: 'retry' }]);
  });
  it('says how long something has waited', () => {
    const now = Date.parse('2026-11-10T12:00:00.000Z');
    expect(waited('2026-11-10T11:56:00.000Z', now)).toBe('4 min'); expect(waited('2026-11-10T09:00:00.000Z', now)).toBe('3 h'); expect(waited('2026-11-07T12:00:00.000Z', now)).toBe('3 d'); expect(waited(null)).toBe('');
  });
});

describe('another computer’s bots', () => {
  const pc = (connected = true) => [{ id: 'pc', name: 'Mini', url: null, linked: true, connected, error: null, channels: [] }]; const news = { bots: 3, running: [{ botId: 'tess', name: 'Tess', busy: false, waiting: 'Approve Bash: npm test' }, { botId: 'scout', name: 'Scout', busy: true, waiting: null }], asks: [{ botId: 'tess', name: 'Tess', asks: 'Wants to keep a lesson' }, { botId: 'vera', name: 'Vera', asks: 'Wants to keep 2 lessons' }] };
  it('are listed once each, a chat that asks before what there is to look at, with the computer and the bot to open', () => {
    expect(needsYou([], [], [], {}, pc(), undefined, [], [], { pc: news })).toMatchObject([
      { kind: 'approval', title: 'Tess on Mini needs you', detail: 'Approve Bash: npm test', computerId: 'pc', botId: 'tess', sessionId: null, action: 'answer' }, { kind: 'bot', title: 'Vera on Mini', detail: 'Wants to keep 2 lessons.', computerId: 'pc', botId: 'vera', action: 'bot' }]);
    expect(botsWaiting(news)).toHaveLength(2); expect(botsWaiting(undefined)).toEqual([]);
  });
  it('are left out while that computer is not connected', () => { expect(needsYou([], [], [], {}, pc(false), undefined, [], [], { pc: news })).toEqual([]); });
});
