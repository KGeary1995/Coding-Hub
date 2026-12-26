import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASK_MS, firstKey, KeyAsks, REFUSED_MS } from './key-asks';
import { keyIdOf } from './sealed-notes';

const PC = { id: 'pc', name: 'Desk' }; const open = () => new AbortController().signal;
/** A question that stands until its signal closes it, as the dialog does: the closed one answers with its cancel button. */
const standing = (_computer: string, signal: AbortSignal) => new Promise<boolean>((resolve) => signal.addEventListener('abort', () => resolve(false)));
afterEach(() => { vi.restoreAllMocks(); });

describe('asking before the notes’ key goes to a linked computer', () => {
  it('gives it only after a yes, and names the computer that asks', async () => {
    const show = vi.fn(async () => true); await new KeyAsks(show).ask(PC, 'Mac', open()); expect(show).toHaveBeenCalledWith('Desk', expect.any(AbortSignal));
  });
  it('holds a no for 10 minutes for that computer only, without asking again', async () => {
    let now = 1000; let yes = false; const show = vi.fn(async () => yes); const asks = new KeyAsks(show, () => now);
    await expect(asks.ask(PC, 'Mac', open())).rejects.toMatchObject({ code: 'MEMORY_KEY_REFUSED', message: 'Mac was told not to give the key.' });
    yes = true; now += REFUSED_MS - 60_000; await expect(asks.ask(PC, 'Mac', open())).rejects.toThrow('Ask again in 1 min.'); expect(show).toHaveBeenCalledTimes(1);
    await asks.ask({ id: 'other', name: 'Other' }, 'Mac', open()); now += 60_000; await asks.ask(PC, 'Mac', open()); expect(show).toHaveBeenCalledTimes(3);
  });
  it('shows one question at a time', async () => {
    const gone = new AbortController(); const asks = new KeyAsks(standing); const first = asks.ask(PC, 'Mac', gone.signal);
    await expect(asks.ask({ id: 'other', name: 'Other' }, 'Mac', open())).rejects.toMatchObject({ code: 'MEMORY_KEY_ASKING' });
    gone.abort(); await expect(first).rejects.toMatchObject({ code: 'MEMORY_KEY_UNANSWERED' });
  });
  it('closes after 2 minutes or when the other side hangs up; that is no answer, so it may ask again at once, and a yes pressed too late gives nothing', async () => {
    const late = new AbortController(); const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    const asks = new KeyAsks(standing); const asked = asks.ask(PC, 'Mac', open()); expect(timeout).toHaveBeenCalledWith(ASK_MS); late.abort(); await expect(asked).rejects.toThrow('Nobody answered on Mac within 2 minutes.');
    timeout.mockRestore(); const gone = new AbortController(); const pressed = new KeyAsks(async () => { gone.abort(); return true; });
    await expect(pressed.ask(PC, 'Mac', gone.signal)).rejects.toMatchObject({ code: 'MEMORY_KEY_UNANSWERED' }); await expect(pressed.ask(PC, 'Mac', open())).resolves.toBeUndefined();
  });
  it('can ask again after the question itself failed', async () => {
    let fail = true; const asks = new KeyAsks(async () => { if (fail) throw new Error('no window'); return true; }); await expect(asks.ask(PC, 'Mac', open())).rejects.toThrow('no window'); fail = false; await asks.ask(PC, 'Mac', open());
  });
});

describe('getting the key from the linked computers', () => {
  const key = Buffer.alloc(32, 5); const id = keyIdOf(key); const LAPTOP = { id: 'laptop', name: 'Laptop' };
  it('asks all of them at once, takes the first right key and closes the other questions', async () => {
    let closed = false;
    const got = await firstKey([PC, LAPTOP], id, async (computer, signal) => { if (computer === 'laptop') return key; await new Promise<void>((resolve) => signal.addEventListener('abort', () => { closed = true; resolve(); })); throw new Error('closed'); });
    expect(got.equals(key)).toBe(true); expect(closed).toBe(true);
  });
  it('passes over a computer that sends another key', async () => {
    expect((await firstKey([PC, LAPTOP], id, async (computer) => computer === 'pc' ? Buffer.alloc(32, 6) : key)).equals(key)).toBe(true);
    await expect(firstKey([PC], id, async () => Buffer.alloc(32, 6))).rejects.toThrow('Desk sent another key');
  });
  it('says what each computer answered when none gives it', async () => {
    const { HubError } = await import('../cli/engine-adapter');
    await expect(firstKey([PC, LAPTOP], id, async (computer) => { if (computer === 'pc') throw new HubError('LINK_FAILED', 'Desk was told not to give the key.'); throw new Error('socket'); })).rejects.toThrow('Desk was told not to give the key. Laptop did not answer. You can also enter the recovery code.');
    await expect(firstKey([], id, async () => key)).rejects.toThrow('No other computer is linked here.');
  });
});
