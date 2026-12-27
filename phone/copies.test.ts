import { describe, expect, it } from 'vitest';
import { OwnCopies } from './copies';

describe('the copies of projects a phone asked for', () => {
  it('go on with the copy of a try that failed, and give the next channel its own', () => {
    const copies = new OwnCopies(); const first = copies.take('site', 'a'); copies.keep(first); expect(copies.take('site', 'b')).toBe(first); expect(copies.take('site', 'b').id).not.toBe(first.id);
  });
  it('never give two channels one copy: not while one is being made, nor once a channel may be running in it', () => {
    const copies = new OwnCopies(); const making = copies.take('site', 'a'); expect(copies.take('site').id, 'an empty channel pressed meanwhile').not.toBe(making.id);
    making.channel = 'a'; copies.keep(making); expect(copies.take('site', 'a'), 'the same request sent again').toBe(making); copies.keep(making); expect(copies.take('site', 'edited').id).not.toBe(making.id);
  });
  it('keep each project’s apart', () => { const copies = new OwnCopies(); const site = copies.take('site', 'a'); copies.keep(site); expect(copies.take('shop', 'a').id).not.toBe(site.id); expect(copies.take('site', 'a')).toBe(site); });
});
