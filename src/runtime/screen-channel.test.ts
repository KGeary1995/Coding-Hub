import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScreenEvent, ScreenRequest } from '../../shared/screen';

// The renderer has CloseEvent; Node 22 does not.
if (!('CloseEvent' in globalThis)) (globalThis as Record<string, unknown>).CloseEvent = class extends Event { code: number; reason: string; wasClean: boolean; constructor(type: string, init: { code?: number; reason?: string; wasClean?: boolean } = {}) { super(type); this.code = init.code ?? 0; this.reason = init.reason ?? ''; this.wasClean = init.wasClean ?? false; } };

/** A host whose answer to open waits, so the server's first bytes can arrive before it (as they do). */
function host() {
  const requests: ScreenRequest[] = []; let listener: ((event: ScreenEvent) => void) | null = null; let answerOpen: (ok: boolean) => void = () => {};
  (globalThis as Record<string, unknown>).window = { codingHub: {
    onScreenEvent: (next: (event: ScreenEvent) => void) => { listener = next; return () => {}; },
    screen: (request: ScreenRequest) => { requests.push(request); return request.action === 'screen-open' ? new Promise((resolve) => { answerOpen = (ok) => resolve(ok ? { ok: true, value: null } : { ok: false, error: { code: 'SCREEN_CONNECT', message: 'Screen Sharing is off on Mac.' } }); }) : Promise.resolve({ ok: true, value: null }); },
  } };
  return { requests, emit: (event: ScreenEvent) => listener?.(event), answerOpen: (ok = true) => answerOpen(ok) };
}
afterEach(() => { delete (globalThis as Record<string, unknown>).window; });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a linked screen as noVNC sees it', async () => {
  const { ScreenChannel } = await import('./screen-channel');

  it('has every property noVNC checks a raw channel for', () => {
    host(); const channel = new ScreenChannel('mac');
    const names = [...Object.keys(channel), ...Object.getOwnPropertyNames(Object.getPrototypeOf(channel))];
    for (const prop of ['send', 'close', 'binaryType', 'onerror', 'onmessage', 'onopen', 'protocol', 'readyState']) expect(names).toContain(prop);
  });

  it('opens before delivering bytes the server sent first, and copies what it sends', async () => {
    const fake = host(); const channel = new ScreenChannel('mac'); const seen: string[] = [];
    channel.onopen = () => seen.push('open'); channel.onmessage = (event) => seen.push(new TextDecoder().decode(event.data as ArrayBuffer));
    const open = fake.requests[0] as Extract<ScreenRequest, { action: 'screen-open' }>;
    fake.emit({ type: 'data', streamId: open.streamId, data: new TextEncoder().encode('RFB 003.889\n') });
    expect(seen).toEqual([]);
    fake.answerOpen(); await flush();
    expect(seen).toEqual(['open', 'RFB 003.889\n']); expect(channel.readyState).toBe('open');
    const buffer = new Uint8Array([1, 2, 3]); channel.send(buffer); buffer[0] = 9;
    expect((fake.requests[1] as Extract<ScreenRequest, { action: 'screen-send' }>).data).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('closes with the reason the host gave', async () => {
    const fake = host(); const channel = new ScreenChannel('mac'); let closed: CloseEvent | null = null; let failed = false;
    channel.onclose = (event) => { closed = event; }; channel.onerror = () => { failed = true; };
    fake.answerOpen(false); await flush();
    expect(channel.readyState).toBe('closed'); expect(channel.error).toBe('Screen Sharing is off on Mac.'); expect(failed).toBe(true); expect(closed!.wasClean).toBe(false);
  });

  it('a close the window asks for ends cleanly once the host confirms', async () => {
    const fake = host(); const channel = new ScreenChannel('mac'); let closed: CloseEvent | null = null; channel.onclose = (event) => { closed = event; };
    fake.answerOpen(); await flush();
    channel.close(); expect(fake.requests.at(-1)).toMatchObject({ action: 'screen-close' }); expect(channel.readyState).toBe('closing');
    fake.emit({ type: 'closed', streamId: (fake.requests[0] as { streamId: string }).streamId });
    expect(channel.readyState).toBe('closed'); expect(closed!.wasClean).toBe(true); expect(channel.error).toBeNull();
  });
});

describe('typing a password at a locked Mac', async () => {
  const { unlockKeys, WAKE_KEYS } = await import('./screen-channel');
  const typed = (password: string) => unlockKeys(password).map((key) => `${key.down ? '+' : '-'}${key.keysym.toString(16)}`).join(' ');

  it('holds Shift around capitals and shifted symbols, and ends with Return', () => {
    expect(typed('aB!')).toBe('+61 -61 +ffe1 +42 -42 -ffe1 +ffe1 +21 -21 -ffe1 +ff0d -ff0d');
  });
  it('sends Latin-1 as itself and other characters as Unicode keysyms', () => {
    expect(typed('é€')).toBe('+e9 -e9 +10020ac -10020ac +ff0d -ff0d');
  });
  it('tells Unlock the newest answer, when a slower question is answered after it', async () => {
    const { lockChecker, unlockScreen } = await import('./screen-channel'); vi.useFakeTimers();
    try {
      const answers: ((value: boolean | null | Error) => void)[] = []; const shown: (boolean | null)[] = []; const sent: number[] = [];
      const check = lockChecker(() => new Promise((resolve, reject) => answers.push((value) => value instanceof Error ? reject(value) : resolve(value))), (now) => shown.push(now));
      // Unlock asks and its answer stalls; someone unlocks the Mac, the regular check says so, then the old "locked" arrives.
      const unlock = unlockScreen('a', { send: (keys) => sent.push(...keys.filter((key) => key.down).map((key) => key.keysym)), check, open: () => true, sure: true });
      await vi.advanceTimersByTimeAsync(1000); const regular = check(); answers[1](false); expect(await regular).toBe(false); answers[0](true);
      expect(await unlock).toBe(false); expect(sent).toEqual([0xffe1]); expect(shown).toEqual([false]);
      // No answer changes nothing shown, and is not taken for the one before it.
      const none = check(); answers[2](new Error('no signal')); expect(await none).toBeUndefined(); expect(shown).toEqual([false]);
      const next = check(); answers[3](true); expect(await next).toBe(true); expect(shown).toEqual([false, true]);
      // Unlock's own question gets no answer while a newer one said "locked": someone may have unlocked it since, so no password.
      sent.length = 0; const again = unlockScreen('a', { send: (keys) => sent.push(...keys.filter((key) => key.down).map((key) => key.keysym)), check, open: () => true, sure: true });
      await vi.advanceTimersByTimeAsync(1000); const locked = check(); answers[5](true); expect(await locked).toBe(true); answers[4](new Error('no signal')); expect(await again).toBeUndefined(); expect(sent).toEqual([0xffe1]);
      // The same while a newer one said "unlocked": it is unlocked, also for the computer's viewer, which types on "cannot say".
      const lost = check(); const open = check(); answers[7](false); await open; answers[6](new Error('no signal')); expect(await lost).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('unlocks by waking, typing the password and asking again, and stops once the screen is closed', async () => {
    const { unlockScreen } = await import('./screen-channel'); vi.useFakeTimers();
    try {
      const run = async (answers: (boolean | null | undefined)[], openFor = 99, sure = false, anyway = false) => { const sent: number[] = []; let asked = 0; let looks = 0;
        const done = unlockScreen('a', { send: (keys) => sent.push(...keys.filter((key) => key.down).map((key) => key.keysym)), check: async () => answers[asked++], open: () => looks++ < openFor, sure, anyway });
        await vi.runAllTimersAsync(); return { result: await done, sent, asked }; };
      const typed = [0xffe1, 0x61, 0xff0d];
      expect(await run([true, true, false])).toEqual({ result: false, sent: typed, asked: 3 });
      expect(await run([true, true, true, true, true])).toMatchObject({ result: true, asked: 5 });
      expect(await run([null, null])).toEqual({ result: null, sent: typed, asked: 2 });
      // The phone types it only at a Mac that says it is locked.
      expect(await run([null], 99, true)).toEqual({ result: undefined, sent: [0xffe1], asked: 1 });
      // No answer types nothing, sure or not: only Type it anyway does, and not at a Mac that says it is unlocked.
      for (const sure of [true, false]) {
        expect(await run([undefined], 99, sure)).toEqual({ result: undefined, sent: [0xffe1], asked: 1 }); expect(await run([undefined, undefined], 99, sure, true)).toEqual({ result: null, sent: typed, asked: 2 });
        expect(await run([false], 99, sure, true)).toEqual({ result: false, sent: [0xffe1], asked: 1 });
      }
      // Unlocked by someone there while it woke: the password goes into no chat or document.
      expect(await run([false])).toEqual({ result: false, sent: [0xffe1], asked: 1 });
      // Closed while it woke: the password is typed nowhere. Closed after: nothing more is asked.
      expect(await run([true], 0)).toEqual({ result: null, sent: [0xffe1], asked: 1 });
      expect(await run([true], 1)).toEqual({ result: null, sent: typed, asked: 1 });
    } finally { vi.useRealTimers(); }
  });
  it('wakes with a Shift tap that types nothing', () => {
    expect(WAKE_KEYS.map((key) => key.keysym)).toEqual([0xffe1, 0xffe1]);
  });
});
