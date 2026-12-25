import { describe, expect, it } from 'vitest';
import { decodeJournal, Journal, JOURNAL_BYTES } from './journal';
import { MAX_FRAME_BYTES } from './protocol';

describe('a chat journal', () => {
  it('keeps both directions in order, joining a direction\'s run of pieces, and reads back what it encoded', () => {
    const journal = new Journal(); journal.add('in', Buffer.from('ask\n')); journal.add('out', Buffer.from('an')); journal.add('out', Buffer.from('swer\n')); journal.add('in', Buffer.from('é'));
    const read = decodeJournal(journal.encode());
    expect(read.overflowed).toBe(false); expect(read.entries.map((entry) => [entry.dir, entry.data.toString()])).toEqual([['in', 'ask\n'], ['out', 'answer\n'], ['in', 'é']]);
    // As its frame carries it: each entry's 5-byte head counts, so a full journal always fits in one frame.
    expect(journal.length).toBe(Buffer.byteLength('ask\nanswer\né') + 3 * 5); expect(journal.encode().length).toBe(journal.length + 1);
  });
  it('fits in one runner frame however full it is (MAX_FRAME_BYTES)', () => {
    expect(JOURNAL_BYTES + 1).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    // Many tiny entries: their heads count toward the cap, so even this is cut before its frame could pass it.
    const journal = new Journal(1000); for (let i = 0; i < 400 && !journal.overflowed; i++) journal.add('note', Buffer.from('x'));
    expect(journal.overflowed).toBe(true);
    const kept = new Journal(1000); for (let i = 0; i < 166; i++) kept.add('note', Buffer.from('x')); expect(kept.overflowed).toBe(false); expect(kept.encode().length).toBeLessThanOrEqual(1001);
  });
  it('keeps each of Trace\'s notes as an entry of its own, in order with the rest, and reads them back', () => {
    const journal = new Journal(); journal.add('note', Buffer.from('a')); journal.add('note', Buffer.from('b')); journal.add('in', Buffer.from('x\n')); journal.add('out', Buffer.from('y\n')); journal.add('note', Buffer.from('c'));
    expect(decodeJournal(journal.encode()).entries.map((entry) => [entry.dir, entry.data.toString()])).toEqual([['note', 'a'], ['note', 'b'], ['in', 'x\n'], ['out', 'y\n'], ['note', 'c']]);
  });
  it('drops everything once it would pass its capacity, and says so: a replay needs it from the start', () => {
    const journal = new Journal(10); journal.add('out', Buffer.from('12345')); journal.add('in', Buffer.from('678901'));
    expect(journal.overflowed).toBe(true); journal.add('out', Buffer.from('x'));
    expect(decodeJournal(journal.encode())).toEqual({ overflowed: true, entries: [] });
  });
  const checkpoint = (at: number, text = 'state') => { const head = Buffer.alloc(6); head.writeUIntBE(at, 0, 6); return Buffer.concat([head, Buffer.from(text)]); };
  const kept = (journal: Journal) => decodeJournal(journal.encode()).entries.map((entry) => [entry.dir, (entry.dir === 'note' ? entry.data.subarray(6) : entry.data).toString()]);

  it('starts again from a checkpoint: what came before it goes, output Trace had not read yet stays', () => {
    const journal = new Journal(); journal.add('note', checkpoint(0, 'start')); journal.add('in', Buffer.from('hello\n')); journal.add('out', Buffer.from('one\ntwo\n')); journal.add('note', checkpoint(8, 'send')); journal.add('out', Buffer.from('three\n'));
    journal.checkpoint(checkpoint(4)); expect(kept(journal)).toEqual([['note', 'state'], ['out', 'two\nthree\n']]);
    expect(journal.length).toBe(journal.encode().length - 1);
    // Counted from the chat's start, a later one too.
    journal.add('out', Buffer.from('four\n')); journal.checkpoint(checkpoint(14, 'later')); expect(kept(journal)).toEqual([['note', 'later'], ['out', 'four\n']]);
    // A place the program has not reached is no checkpoint of this chat.
    journal.checkpoint(checkpoint(99, 'wrong')); expect(kept(journal)[0]).toEqual(['note', 'later']);
  });

  it('takes a chat that passed its cap back in at a checkpoint, unless output after it was dropped too', () => {
    const journal = new Journal(40); journal.add('out', Buffer.alloc(100, 'x')); expect(journal.overflowed).toBe(true);
    journal.checkpoint(checkpoint(90)); expect(journal.overflowed).toBe(true);
    journal.checkpoint(checkpoint(100)); expect(journal.overflowed).toBe(false); journal.add('out', Buffer.from('next\n')); expect(kept(journal)).toEqual([['note', 'state'], ['out', 'next\n']]);
  });

  it('refuses bytes that are not a journal', () => {
    expect(() => decodeJournal(Buffer.alloc(0))).toThrow(); expect(() => decodeJournal(Buffer.from([0, 1, 0, 0, 0, 9, 65]))).toThrow(); expect(() => decodeJournal(Buffer.from([0, 7, 0, 0, 0, 0]))).toThrow();
  });
});
