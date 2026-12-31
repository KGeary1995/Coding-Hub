import { afterEach, describe, expect, it, vi } from 'vitest';
import { sleepFor } from '../../../shared/asleep.fixture';
import type { ChatProcess, spawnChatProcess } from '../chat/chat-process';
import { sealedRun } from './sealed-run';

afterEach(() => { vi.useRealTimers(); });
const spawn = { file: 'claude', args: ['-p'], cwd: '/bot', env: { PATH: '/bin' }, stdin: 'Check the board.' };
/** A run of a stand-in process: what it was given, and the ways it speaks and ends. */
function run(minutes: number, idleSeconds?: number) {
  vi.useFakeTimers(); const on = { data: [] as ((text: string) => void)[], error: [] as ((text: string) => void)[], exit: [] as ((event: { exitCode: number }) => void)[] }; const seen = { stops: 0, written: '', ended: false };
  const child = { pid: 7, onData: (listener: (text: string) => void) => { on.data.push(listener); }, onStderr: (listener: (text: string) => void) => { on.error.push(listener); }, onExit: (listener: (event: { exitCode: number }) => void) => { on.exit.push(listener); }, write: (text: string) => { seen.written += text; }, end: () => { seen.ended = true; } } as unknown as ChatProcess;
  const exit = (exitCode: number) => { for (const listener of on.exit) listener({ exitCode }); }; const made = sealedRun(spawn, minutes, idleSeconds, (() => child) as typeof spawnChatProcess, async () => { seen.stops++; exit(143); return true; });
  return { ...made, seen, exit, say: (text: string) => { for (const listener of on.data) listener(text); }, fail: (text: string) => { for (const listener of on.error) listener(text); } };
}

describe('sealedRun: a bot’s run on its own in Trace', () => {
  it('gives its prompt on stdin and its output when it ends, and leaves no timer behind', async () => {
    const one = run(10, 60); expect(one.pid).toBe(7); expect(one.seen).toMatchObject({ written: 'Check the board.', ended: true }); one.say('All '); one.say('green.'); one.fail('a warning'); one.exit(0);
    expect(await one.done).toEqual({ exitCode: 0, output: 'All green.', stderr: 'a warning', timedOut: false }); expect(vi.getTimerCount()).toBe(0); expect(one.seen.stops).toBe(0);
  });
  it('keeps the end of a long output, where the answer is, and of its errors', async () => {
    const one = run(10); one.say('first'); one.say('x'.repeat(300 * 1024)); one.say('the answer'); one.fail('early'); one.fail('y'.repeat(20 * 1024)); one.fail('why'); one.exit(0); const { output, stderr } = await one.done;
    expect([output.length, output.startsWith('x'), output.endsWith('xthe answer')]).toEqual([256 * 1024, true, true]); expect([stderr.length, stderr.startsWith('y'), stderr.endsWith('ywhy')]).toEqual([16 * 1024, true, true]);
  });
  it('is stopped once its minutes awake are over, not by a sleep', async () => {
    const one = run(10); await vi.advanceTimersByTimeAsync(2000); sleepFor(16 * 60_000); await vi.advanceTimersByTimeAsync(9 * 60_000); expect(one.seen.stops).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000); expect(one.seen.stops).toBe(1); expect(await one.done).toMatchObject({ timedOut: true, exitCode: 143 });
  });
  it('is stopped once it says nothing for its idle time awake; any output starts that again', async () => {
    const one = run(30, 60); await vi.advanceTimersByTimeAsync(50_000); one.say('.'); await vi.advanceTimersByTimeAsync(50_000); one.fail('.'); sleepFor(16 * 60_000); await vi.advanceTimersByTimeAsync(50_000); expect(one.seen.stops).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000); expect(one.seen.stops).toBe(1); expect((await one.done).timedOut).toBe(true);
  });
});
