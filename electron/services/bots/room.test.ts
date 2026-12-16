import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ROOM_MESSAGES } from '../../../shared/bot-room';
import { BotRooms } from './room';

/** The Team room's log (docs/bots.md, section 22). */
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-room-')); roots.push(root);
  const clock = { now: new Date('2026-12-15T12:00:00Z') }; const team = randomUUID();
  return { root, clock, team, rooms: new BotRooms(root, () => clock.now), file: path.join(root, 'bots', 'rooms', `${team}.json`) };
}

describe('BotRooms', () => {
  it('keeps messages in order with ids and ISO instants, and changes one in place', () => {
    const { rooms, team, clock, file } = setup(); expect(rooms.exists(team)).toBe(false); expect(rooms.read(team)).toEqual({ messages: [] });
    const [asked] = rooms.post(team, { kind: 'person', text: '@Vera look', ask: 'look', to: [] }); clock.now = new Date('2026-12-15T12:00:05Z');
    const runId = randomUUID(); const botId = randomUUID(); const sessionId = randomUUID();
    rooms.post(team, { kind: 'work', botId, name: 'Vera', request: asked, runId, sessionId, marker: '[Team room · request 12345678]', state: 'waiting' });
    expect(rooms.exists(team)).toBe(true); expect(fs.existsSync(file)).toBe(true);
    expect(rooms.read(team).messages.map((message) => [message.kind, message.at])).toEqual([['person', '2026-12-15T12:00:00.000Z'], ['work', '2026-12-15T12:00:05.000Z']]);
    expect(rooms.change(team, (message) => message.kind === 'work' && message.runId === runId, (message) => ({ ...message, state: 'done', text: 'All good.' } as never))).toBe(true);
    expect(rooms.read(team).messages[1]).toMatchObject({ state: 'done', text: 'All good.' });
    expect(rooms.change(team, () => false, (message) => message)).toBe(false);
  });

  it('keeps the newest 500, and drops the oldest when the file would pass 4 MB', () => {
    const { rooms, team } = setup();
    for (let i = 0; i < 52; i++) rooms.post(team, ...Array.from({ length: 10 }, (_, j) => ({ kind: 'note' as const, text: `line ${i * 10 + j}` })));
    const kept = rooms.read(team).messages; expect(kept).toHaveLength(MAX_ROOM_MESSAGES); expect(kept[0]).toMatchObject({ text: 'line 20' }); expect(kept.at(-1)).toMatchObject({ text: 'line 519' });
    // 500 long answers (4,000 characters, each written as 6 bytes in JSON) pass 4 MB: the oldest go until it fits.
    const big = setup(); const long = '\u0001'.repeat(4000);
    for (let i = 0; i < 25; i++) big.rooms.post(big.team, ...Array.from({ length: 20 }, () => ({ kind: 'person' as const, text: long, ask: '', to: [] })));
    const left = big.rooms.read(big.team).messages; expect(left.length).toBeGreaterThan(100); expect(left.length).toBeLessThan(MAX_ROOM_MESSAGES); expect(fs.statSync(big.file).size).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it('shows a file it cannot read as an empty room that says so, then keeps it aside with a note at the next write', () => {
    const { rooms, team, file, root } = setup(); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{ not json');
    expect(rooms.read(team)).toEqual({ messages: [], unreadable: true });
    // Nothing is changed in a file that cannot be read.
    expect(rooms.change(team, () => true, (message) => message)).toBe(false); expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
    rooms.post(team, { kind: 'person', text: 'hello', ask: 'hello', to: [] });
    const aside = path.join(root, 'bots', 'rooms', `${team}.unreadable.json`); expect(fs.readFileSync(aside, 'utf8')).toBe('{ not json');
    expect(rooms.read(team).messages.map((message) => message.kind === 'note' || message.kind === 'person' ? message.text : '')).toEqual([`Earlier messages in this room could not be read. They were kept aside in bots/rooms/${team}.unreadable.json.`, 'hello']);
    rooms.remove(team); expect(fs.existsSync(file)).toBe(false); expect(fs.existsSync(aside)).toBe(false);
  });

  it('reads the same room after a restart, and refuses a name that is not a team id', () => {
    const { rooms, team, root, clock } = setup(); rooms.post(team, { kind: 'note', text: 'Vera left the team.' });
    expect(new BotRooms(root, () => clock.now).read(team).messages).toEqual([expect.objectContaining({ kind: 'note', text: 'Vera left the team.' })]);
    expect(() => rooms.read('../bots')).toThrow(); expect(() => rooms.post('..\\x', { kind: 'note', text: 'x' })).toThrow();
  });
});
