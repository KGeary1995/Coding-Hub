import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_ROOM_MESSAGES } from '../../../shared/bot-room';
import { BotRooms } from './room';

/** The Team room's log (docs/bots.md, section 23). */
const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
/** The next `times` reads of `file` fail as a file in use does on Windows; every other read is real. */
function busy(file: string, times: number, code = 'EBUSY') {
  const real = fs.readFileSync; let left = times;
  vi.spyOn(fs, 'readFileSync').mockImplementation(((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => { if (target === file && left > 0) { left--; throw Object.assign(new Error(`${code}: resource busy or locked, open '${file}'`), { code }); } return (real as (...args: unknown[]) => unknown)(target, ...rest); }) as typeof fs.readFileSync);
}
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
    const name = `${team}.unreadable-2026-12-15T12-00-00-000Z.json`; const aside = path.join(root, 'bots', 'rooms', name); expect(fs.readFileSync(aside, 'utf8')).toBe('{ not json');
    expect(rooms.read(team).messages.map((message) => message.kind === 'note' || message.kind === 'person' ? message.text : '')).toEqual([`Earlier messages in this room could not be read. They were kept aside in bots/rooms/${name}.`, 'hello']);
    // Damaged again, at the same instant and later: each is kept under a name of its own, and the first is still there.
    fs.writeFileSync(file, '{"messages":[{"kind":"other"}]}'); rooms.post(team, { kind: 'note', text: 'again' });
    const second = path.join(root, 'bots', 'rooms', `${team}.unreadable-2026-12-15T12-00-00-000Z-2.json`); expect(fs.readFileSync(second, 'utf8')).toBe('{"messages":[{"kind":"other"}]}'); expect(fs.readFileSync(aside, 'utf8')).toBe('{ not json');
    // A file aside under the name an earlier Trace used is left too, and all of them go with the team.
    const old = path.join(root, 'bots', 'rooms', `${team}.unreadable.json`); fs.writeFileSync(old, 'old'); const other = path.join(root, 'bots', 'rooms', `${randomUUID()}.json`); fs.writeFileSync(other, '{"messages":[]}');
    rooms.remove(team); for (const gone of [file, aside, second, old]) expect(fs.existsSync(gone)).toBe(false); expect(fs.existsSync(other)).toBe(true);
  });

  it('never takes a file it could not read just now for a damaged one: the write is refused and the file left alone', () => {
    const { rooms, team, file, root } = setup(); const [asked] = rooms.post(team, { kind: 'person', text: 'hello', ask: 'hello', to: [] }); const before = fs.readFileSync(file, 'utf8');
    const folder = path.join(root, 'bots', 'rooms'); const aside = () => fs.readdirSync(folder).filter((name) => name.includes('unreadable'));
    for (const code of ['EBUSY', 'EPERM', 'EACCES', 'EIO']) {
      busy(file, 3, code);
      // Shown as unreadable for now; a post, a change and an add-or-change are each refused, with why.
      expect(rooms.read(team)).toEqual({ messages: [], unreadable: true });
      expect(() => rooms.post(team, { kind: 'note', text: 'lost?' })).toThrow(expect.objectContaining({ code: 'ROOM_FILE', message: 'The team room’s messages could not be read just now, so nothing was changed. Try again in a moment.' }));
      expect(() => rooms.change(team, () => true, (message) => message)).toThrow(expect.objectContaining({ code: 'ROOM_FILE' }));
      vi.restoreAllMocks(); busy(file, 1, code);
      expect(() => rooms.put(team, (message) => message.id === asked, (message) => message, () => ({ kind: 'note', text: 'twice?' }))).toThrow(expect.objectContaining({ code: 'ROOM_FILE' }));
      vi.restoreAllMocks(); expect(fs.readFileSync(file, 'utf8')).toBe(before); expect(aside()).toEqual([]);
    }
    // Readable again: all of it is there, and the next write adds to it.
    rooms.post(team, { kind: 'note', text: 'after' }); expect(rooms.read(team).messages.map((message) => message.kind)).toEqual(['person', 'note']); expect(aside()).toEqual([]);
    // A file that is not Trace's to replace (a folder in its place) is refused the same way, and left.
    const odd = setup(); fs.mkdirSync(odd.file, { recursive: true }); expect(odd.rooms.read(odd.team)).toEqual({ messages: [], unreadable: true });
    expect(() => odd.rooms.post(odd.team, { kind: 'note', text: 'x' })).toThrow(expect.objectContaining({ code: 'ROOM_FILE' })); expect(fs.statSync(odd.file).isDirectory()).toBe(true);
  });

  it('changes a message or adds it from one read: never a second one of the same id', () => {
    const { rooms, team, file } = setup(); const work = randomUUID(); const ids = { botId: randomUUID(), request: randomUUID(), runId: randomUUID(), sessionId: randomUUID() };
    const put = (state: 'waiting' | 'working') => rooms.put(team, (message) => message.id === work, (message) => ({ ...message, state } as never), () => ({ id: work, kind: 'work', ...ids, name: 'Vera', marker: 'm', state }));
    put('waiting'); put('working'); expect(rooms.read(team).messages).toEqual([expect.objectContaining({ id: work, state: 'working' })]);
    // Nothing to add: nothing is written.
    const before = fs.statSync(file).mtimeMs; rooms.put(team, () => false, (message) => message, () => undefined); expect(fs.statSync(file).mtimeMs).toBe(before);
    // A damaged file has no such message: it is kept aside and the message added to the new log.
    fs.writeFileSync(file, 'x'); put('working'); expect(rooms.read(team).messages.map((message) => message.kind)).toEqual(['note', 'work']);
  });

  it('reads the same room after a restart, and refuses a name that is not a team id', () => {
    const { rooms, team, root, clock } = setup(); rooms.post(team, { kind: 'note', text: 'Vera left the team.' });
    expect(new BotRooms(root, () => clock.now).read(team).messages).toEqual([expect.objectContaining({ kind: 'note', text: 'Vera left the team.' })]);
    expect(() => rooms.read('../bots')).toThrow(); expect(() => rooms.post('..\\x', { kind: 'note', text: 'x' })).toThrow();
  });
});
