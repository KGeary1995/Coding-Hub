import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const { quitTrace } = createRequire(import.meta.url)('./quit.cjs') as { quitTrace: (app: unknown, options: { timeout?: number; alive: (pid: number) => boolean; stop: (pid: number) => void; sleep: (ms: number) => Promise<void> }) => Promise<void> };
const { closeOrStop } = createRequire(import.meta.url)('./quit.cjs') as { closeOrStop: (app: unknown, options?: { timeout?: number; stop: (pid: number) => void }) => Promise<boolean> };
/** A stand-in for Playwright's ElectronApplication: its pid, and whether it was asked to quit. */
const app = () => { const asked: string[] = []; let calls = 0; return { asked, evaluate: async () => { calls += 1; if (calls === 1) return 4242; asked.push('quit'); return undefined; }, process: () => ({ removeAllListeners: () => { asked.push('unlistened'); } }) }; };

describe('a smoke test quitting its Trace (lib/quit.cjs)', () => {
  it('asks Trace to quit and returns once its process is gone', async () => {
    const trace = app(); let checks = 0; const stopped: number[] = [];
    await quitTrace(trace, { alive: () => ++checks < 3, stop: (pid) => stopped.push(pid), sleep: async () => {} });
    expect(trace.asked).toEqual(['unlistened', 'quit']); expect(stopped).toEqual([]);
  });
  it('stops the process tree and FAILS when Trace has not gone in time, so a test never prints PASS over a Trace left running', async () => {
    const trace = app(); const stopped: number[] = [];
    await expect(quitTrace(trace, { timeout: 500, alive: () => true, stop: (pid) => stopped.push(pid), sleep: async () => {} })).rejects.toThrow('Trace (pid 4242) did not quit within 1 seconds. Its process tree was stopped, so nothing of it is left running.');
    expect(stopped).toEqual([4242]);
  });
  it('is what the bots’ smoke parts quit with: neither gives up on a Trace that is still running', () => {
    for (const file of ['bot-room-smoke.cjs', 'bot-chat-smoke.cjs']) { const source = fs.readFileSync(path.join(__dirname, file), 'utf8'); expect(source, file).toContain('quitTrace('); expect(source, file).not.toMatch(/alive\(pid\); i\+\+\) await sleep\(100\); app = null/); }
  });
  it('closes a Trace that answers, and stops one that never does instead of waiting for ever (the test’s own error came after that wait)', async () => {
    const stopped: number[] = []; const stop = (pid: number) => { stopped.push(pid); }; const trace = (close: () => Promise<void>) => ({ close, process: () => ({ pid: 4242 }) });
    expect(await closeOrStop(undefined)).toBe(true); expect(await closeOrStop(trace(async () => {}), { stop })).toBe(true); expect(stopped).toEqual([]);
    // Closed by the test itself, as at the end of the desktop smoke: Playwright then has no process to give.
    expect(await closeOrStop({ close: async () => {}, process: () => { throw new TypeError('Cannot read properties of undefined'); } }, { stop })).toBe(true); expect(stopped).toEqual([]);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    try { expect(await closeOrStop(trace(() => new Promise(() => {})), { timeout: 20, stop })).toBe(false); expect(said).toHaveBeenCalledOnce(); } finally { said.mockRestore(); }
    expect(stopped).toEqual([4242]);
  });
});
