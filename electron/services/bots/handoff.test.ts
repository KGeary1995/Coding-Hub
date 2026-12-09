import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { chainOf, handoffRoutineId, HandoffLog, jobHash, uuidV5, type HandoffEntry } from './handoff';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const from = randomUUID(); const to = randomUUID();
const entry = (change: Partial<HandoffEntry> = {}): HandoffEntry => ({ chain: 'abcd1234', step: 1, from, to, toName: 'Reviewer', job: jobHash('job'), runIds: [randomUUID(), randomUUID()], at: '2026-12-09T12:00:00.000Z', result: 'sent', untrusted: false, ...change });

describe('hand-off on the host', () => {
  it('gives a receiver’s jobs one stable UUIDv5 routine id, and a chain the first 8 hex of its first run', () => {
    // RFC 9562's example: the DNS namespace and www.example.com.
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
    const bot = randomUUID(); expect(handoffRoutineId(bot)).toBe(handoffRoutineId(bot)); expect(handoffRoutineId(bot)).not.toBe(handoffRoutineId(randomUUID()));
    expect(handoffRoutineId(bot)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(chainOf('ABCDEF12-3456-4789-8abc-def012345678')).toBe('abcdef12');
    expect(jobHash('Check  PR #12')).toBe(jobHash('check pr #12'));
  });

  it('refuses past 4 steps, the same job to the same bot in a chain, and past 20 in 300 s for 600 s', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-handoff-')); roots.push(root);
    let now = new Date('2026-12-09T12:00:00Z'); const log = new HandoffLog(root, () => now);
    expect(log.guard('abcd1234', 5, from, to, jobHash('job'))).toBe('chain'); expect(log.guard('abcd1234', 4, from, to, jobHash('job'))).toBeNull();
    log.add(entry()); expect(log.guard('abcd1234', 2, from, to, jobHash('job'))).toBe('loop');
    // Another chain, another job or another receiver is not a loop.
    expect(log.guard('ffff0000', 1, from, to, jobHash('job'))).toBeNull(); expect(log.guard('abcd1234', 2, from, to, jobHash('other'))).toBeNull(); expect(log.guard('abcd1234', 2, from, randomUUID(), jobHash('job'))).toBeNull();
    for (let index = 1; index < 20; index++) log.add(entry({ chain: index.toString(16).padStart(8, '0'), job: jobHash(`job ${index}`), at: new Date(now.getTime() - index * 1000).toISOString() }));
    expect(log.guard('99999999', 1, from, to, jobHash('new'))).toBe('rate');
    // Another sender is not held back by this one.
    expect(log.guard('99999999', 1, to, from, jobHash('new'))).toBeNull();
    log.add(entry({ chain: '99999999', job: jobHash('new'), result: 'refused', code: 'rate', refusedWhy: 'too many', runIds: [randomUUID()] }));
    // Past the 300 s the count is gone, but the 600 s wait from the refusal still holds; then it may hand off again.
    now = new Date('2026-12-09T12:06:00Z'); expect(log.guard('99999999', 1, from, to, jobHash('new'))).toBe('cooldown');
    now = new Date('2026-12-09T12:10:01Z'); expect(log.guard('99999999', 1, from, to, jobHash('new'))).toBeNull();
    expect(log.refusedBefore('99999999')).toBe(true); expect(log.refusedBefore('abcd1234')).toBe(false);
  });

  it('keeps the newest 500, follows a run queued again, and reads an unreadable log as empty', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-handoff-')); roots.push(root); const log = new HandoffLog(root);
    for (let index = 0; index < 505; index++) log.add(entry({ chain: index.toString(16).padStart(8, '0') }));
    expect(log.entries()).toHaveLength(500); expect(log.entries()[0].chain).toBe((5).toString(16).padStart(8, '0'));
    const sent = log.entries().at(-1)!; const next = randomUUID(); log.moved(sent.runIds[1], next); expect(log.byRun(next)?.chain).toBe(sent.chain); expect(log.byRun(sent.runIds[1])).toBeUndefined();
    // An unreadable file counts as empty, but the guards hold from what this Trace wrote; the next write replaces it.
    fs.writeFileSync(path.join(root, 'bots', 'handoffs.json'), '{ not json'); expect(log.entries()).toHaveLength(500);
    expect(new HandoffLog(root).entries()).toEqual([]);
  });

  it('fails closed: a hand-off the log cannot write throws, and an unreadable log still rate-limits from memory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-handoff-')); roots.push(root); const now = new Date('2026-12-09T12:00:00Z'); const log = new HandoffLog(root, () => now);
    for (let index = 0; index < 20; index++) log.add(entry({ chain: index.toString(16).padStart(8, '0'), job: jobHash(`job ${index}`), at: now.toISOString() }));
    fs.writeFileSync(path.join(root, 'bots', 'handoffs.json'), 'garbage');
    expect(log.guard('99999999', 1, from, to, jobHash('new'))).toBe('rate');
    // Not writable (a folder where the file goes): add throws, and nothing is remembered as sent.
    fs.rmSync(path.join(root, 'bots', 'handoffs.json')); fs.mkdirSync(path.join(root, 'bots', 'handoffs.json'));
    const before = log.entries().length; expect(() => log.add(entry({ chain: 'aaaaaaaa' }))).toThrow(); expect(log.entries()).toHaveLength(before);
  });
});
