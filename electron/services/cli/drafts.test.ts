import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterInput, DRAFT_EXPIRY_MS, Drafts, heldNote } from './drafts';
import { HubError } from './engine-adapter';

const empty = { length: 0, pasting: false };
function setup() {
  const typed: [string, string][] = []; let ready = true; let fail = false;
  const drafts = new Drafts({ deliver: async (sessionId, text) => { if (fail) throw new HubError('CHANNEL_TOOLS_STOPPED', 'That channel is not running.'); typed.push([sessionId, text]); }, ready: () => ready, interruptClears: () => true });
  return { drafts, typed, waiting: (value: boolean) => { ready = !value; }, failing: () => { fail = true; } };
}
/** Lets the held messages' typing (a chain of promises) run. */
const settle = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
afterEach(() => { vi.useRealTimers(); });

describe('a person\'s draft', () => {
  it('is printable text since the last Enter or Ctrl+C, less what Backspace and Delete took back', () => {
    expect(afterInput(empty, 'fix the')).toEqual({ length: 7, pasting: false });
    expect(afterInput(afterInput(empty, 'fix the'), 'm\r').length).toBe(0);
    expect(afterInput(afterInput(empty, 'ab'), '\x03', true).length).toBe(0);
    // Gemini CLI keeps the line on Ctrl+C (and an unknown CLI may): the draft stays until Enter or the 60 s pass.
    expect(afterInput(afterInput(empty, 'ab'), '\x03').length).toBe(2);
    expect(afterInput(afterInput(empty, 'ab'), '\x7f\x7f').length).toBe(0);
    expect(afterInput(afterInput(empty, 'abc'), '\x1b[3~').length).toBe(2);
  });
  it('leaves out keys that type nothing: arrows, Alt with a key, focus and mouse reports, terminal replies', () => {
    expect(afterInput(empty, '\x1b[A\x1b[D\x1bOH\x1bb\x1b[I\x1b[O\x1b[<0;10;5M\x1b[12;40R\t').length).toBe(0);
  });
  it('counts a paste split over pieces as text, its line breaks too', () => {
    const first = afterInput(empty, '\x1b[200~one\r'); expect(first).toEqual({ length: 4, pasting: true });
    expect(afterInput(first, 'two\x1b[201~')).toEqual({ length: 7, pasting: false });
  });
});

describe('hold while typing', () => {
  it('sends at once while the person has no draft', async () => {
    const { drafts, typed } = setup();
    expect(await drafts.send('s1', 'hello')).toBe('sent'); expect(typed).toEqual([['s1', 'hello']]);
  });
  it('holds messages while the person types and sends them in order once the draft is sent', async () => {
    vi.useFakeTimers(); const { drafts, typed } = setup();
    drafts.input('s1', 'half a thought'); expect(drafts.typing('s1')).toBe(true);
    expect(await drafts.send('s1', 'one')).toBe('held'); expect(await drafts.send('s1', 'two')).toBe('held');
    expect(await drafts.send('s2', 'elsewhere')).toBe('sent');
    drafts.input('s1', ' more'); await settle(); expect(typed).toEqual([['s2', 'elsewhere']]);
    drafts.input('s1', '\r'); await settle();
    expect(typed).toEqual([['s2', 'elsewhere'], ['s1', 'one'], ['s1', 'two']]); expect(drafts.held('s1')).toBe(0);
  });
  it('lets them go when the draft is cleared', async () => {
    vi.useFakeTimers(); const { drafts, typed } = setup();
    drafts.input('s1', 'ab'); await drafts.send('s1', 'one'); drafts.input('s1', '\x7f'); await settle(); expect(typed).toEqual([]);
    drafts.input('s1', '\x7f'); await settle(); expect(typed).toEqual([['s1', 'one']]);
    drafts.input('s1', 'xyz'); await drafts.send('s1', 'two'); drafts.input('s1', '\x03'); await settle(); expect(typed).toEqual([['s1', 'one'], ['s1', 'two']]);
  });
  it('lets them go 60 s after the person\'s last key, any key counting', async () => {
    vi.useFakeTimers(); const { drafts, typed } = setup();
    drafts.input('s1', 'draft'); await drafts.send('s1', 'one');
    vi.advanceTimersByTime(DRAFT_EXPIRY_MS - 1000); drafts.input('s1', '\x1b[D'); vi.advanceTimersByTime(DRAFT_EXPIRY_MS - 1000); await settle(); expect(typed).toEqual([]);
    vi.advanceTimersByTime(1000); await settle(); expect(typed).toEqual([['s1', 'one']]); expect(drafts.typing('s1')).toBe(false);
  });
  it('holds a message sent while the channel waits for an approval, with no draft there, until it is answered', async () => {
    vi.useFakeTimers(); const { drafts, typed, waiting } = setup();
    waiting(true); expect(await drafts.send('s1', 'one')).toBe('held'); await settle(); expect(typed).toEqual([]);
    // The sender is told it waits on the approval, not on the person's typing.
    expect(drafts.reason('s1')).toBe('approval'); expect(heldNote(drafts.reason('s1'), 'CH1')).toMatch(/^CH1 is waiting for the person to answer an approval/);
    drafts.input('s1', 'x'); expect(drafts.reason('s1')).toBe('typing'); expect(heldNote('typing', 'CH1')).toMatch(/^The person is typing in CH1.*60 seconds/); drafts.input('s1', '\x7f');
    waiting(false); drafts.retry('s1'); await settle(); expect(typed).toEqual([['s1', 'one']]);
  });
  it('keeps them while the channel waits for an approval, and lets them go once it is answered', async () => {
    vi.useFakeTimers(); const { drafts, typed, waiting } = setup();
    drafts.input('s1', 'x'); await drafts.send('s1', 'one'); waiting(true); drafts.input('s1', '\r'); await settle(); expect(typed).toEqual([]);
    waiting(false); drafts.retry('s1'); await settle(); expect(typed).toEqual([['s1', 'one']]);
  });
  it('drops them when the channel stops, telling each sender', async () => {
    vi.useFakeTimers(); const { drafts, typed } = setup(); const told: string[] = [];
    drafts.input('s1', 'x'); await drafts.send('s1', 'one', (reason) => told.push(`one: ${reason}`)); await drafts.send('s1', 'two', (reason) => told.push(`two: ${reason}`));
    drafts.ended('s1'); expect(told).toEqual(['one: The channel stopped before the message could go in.', 'two: The channel stopped before the message could go in.']);
    expect(drafts.typing('s1')).toBe(false); vi.advanceTimersByTime(DRAFT_EXPIRY_MS); await settle(); expect(typed).toEqual([]);
  });
  it('tells the sender when a held message cannot be typed in after all', async () => {
    vi.useFakeTimers(); const { drafts, failing } = setup(); const told: string[] = [];
    drafts.input('s1', 'x'); await drafts.send('s1', 'one', (reason) => told.push(reason)); failing(); drafts.input('s1', '\r'); await settle();
    expect(told).toEqual(['That channel is not running.']);
  });
});

describe('Trace\'s own requests from the window', () => {
  it('wait behind the person\'s draft like an agent\'s message, and keep how the window\'s terminal said to type them', async () => {
    const typed: [string, string, boolean | undefined][] = [];
    const drafts = new Drafts({ deliver: async (sessionId, text, bracketed) => { typed.push([sessionId, text, bracketed]); }, ready: () => true });
    expect(await drafts.send('s1', 'a task', undefined, true)).toBe('sent');
    drafts.input('s1', 'half a line'); expect(await drafts.send('s1', 'the handoff request', undefined, false)).toBe('held');
    expect(await drafts.send('s1', 'an agent\'s message')).toBe('held'); await settle();
    expect(typed).toEqual([['s1', 'a task', true]]);
    drafts.input('s1', '\r'); await settle();
    expect(typed).toEqual([['s1', 'a task', true], ['s1', 'the handoff request', false], ['s1', 'an agent\'s message', undefined]]);
  });
});

describe('messages sent together', () => {
  it('are typed one after another, never into the same line, and a failed one does not hold the next', async () => {
    const steps: string[] = []; let failFirst = true;
    const drafts = new Drafts({ deliver: async (_sessionId, text) => { steps.push(`start ${text}`); await new Promise((resolve) => setTimeout(resolve, 20)); steps.push(`end ${text}`); if (failFirst) { failFirst = false; throw new Error('gone'); } }, ready: () => true });
    const first = drafts.send('s1', 'one'); const second = drafts.send('s1', 'two');
    await expect(first).rejects.toThrow('gone'); await expect(second).resolves.toBe('sent');
    expect(steps).toEqual(['start one', 'end one', 'start two', 'end two']);
  });
});
