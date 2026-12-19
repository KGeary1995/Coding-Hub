import { describe, expect, it } from 'vitest';
import { CONFIRM_TTL_MS, RemoteConfirmations } from './remote-confirm';

const words = { title: 'Review', detail: 'Push main', confirm: 'Push' };
const clock = () => { let at = 1_000_000; return { now: () => at, tick: (ms: number) => { at += ms; } }; };

describe('remote confirmations', () => {
  it('hands back a token that works once, for the same device, action and inputs', () => {
    const c = new RemoteConfirmations(); const ask = c.ask('phone-1', 'ship', { directory: '/a', step: 'push' }, words, 'rev-1');
    expect(ask).toMatchObject({ title: 'Review', detail: 'Push main', confirm: 'Push' }); expect(ask.token).toMatch(/^[0-9a-f]{64}$/);
    expect(c.take('phone-1', 'ship', { step: 'push', directory: '/a' }, ask.token)).toBe('rev-1');
    expect(() => c.take('phone-1', 'ship', { directory: '/a', step: 'push' }, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
  });
  it('refuses a token for another action, other inputs or another device, and uses it up', () => {
    const c = new RemoteConfirmations();
    for (const [device, action, inputs] of [['phone-1', 'checks', { directory: '/a', step: 'push' }], ['phone-1', 'ship', { directory: '/a', step: 'commit' }], ['phone-2', 'ship', { directory: '/a', step: 'push' }]] as const) {
      const ask = c.ask('phone-1', 'ship', { directory: '/a', step: 'push' }, words);
      expect(() => c.take(device, action, inputs, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_MISMATCH' }));
      expect(() => c.take('phone-1', 'ship', { directory: '/a', step: 'push' }, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
    }
  });
  it('refuses inputs changed between the question and the answer, including a path', () => {
    const c = new RemoteConfirmations(); const ask = c.ask('d', 'ship', { paths: ['a.txt'] }, words);
    expect(() => c.take('d', 'ship', { paths: ['a.txt', 'b.txt'] }, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_MISMATCH' }));
  });
  it('refuses a stale, forged or missing token', () => {
    const time = clock(); const c = new RemoteConfirmations(time.now); const ask = c.ask('d', 'ship', {}, words);
    time.tick(CONFIRM_TTL_MS + 1);
    expect(() => c.take('d', 'ship', {}, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_EXPIRED' }));
    expect(() => c.take('d', 'ship', {}, ask.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
    expect(() => c.take('d', 'ship', {}, 'f'.repeat(64))).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
    expect(() => c.take('d', 'ship', {}, undefined as unknown as string)).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
  });
  it('still accepts a token the instant before it expires', () => {
    const time = clock(); const c = new RemoteConfirmations(time.now, 1000); const ask = c.ask('d', 'ship', {}, words);
    time.tick(999); expect(c.take('d', 'ship', {}, ask.token)).toBe('');
  });
  it('keeps at most 8 questions outstanding for a device, dropping its own oldest, so one device that floods cannot void another\'s', () => {
    const c = new RemoteConfirmations(); const other = c.ask('phone-2', 'a', {}, words); const first = c.ask('phone-1', 'a', {}, words);
    for (let i = 0; i < 70; i++) c.ask('phone-1', 'a', { i }, words);
    expect(c.outstanding).toBe(9); expect(() => c.take('phone-1', 'a', {}, first.token)).toThrowError(expect.objectContaining({ code: 'CONFIRM_UNKNOWN' }));
    expect(c.take('phone-2', 'a', {}, other.token)).toBe('');
  });
  it('keeps at most 64 questions outstanding across devices, taking from the device with the most', () => {
    const c = new RemoteConfirmations(); const quiet = c.ask('quiet', 'a', {}, words);
    for (let d = 0; d < 10; d++) for (let i = 0; i < 8; i++) c.ask(`phone-${d}`, 'a', { i }, words);
    expect(c.outstanding).toBeLessThanOrEqual(64); expect(c.take('quiet', 'a', {}, quiet.token)).toBe('');
  });
});
