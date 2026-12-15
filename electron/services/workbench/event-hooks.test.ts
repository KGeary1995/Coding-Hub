import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventHooks } from './event-hooks';
/** A hook's process the test ends itself (`exit` with no code and a signal), as a kill from outside Trace would on a Mac or Linux. */
const faked = vi.hoisted(() => ({ exit: null as null | [number | null, string | null], /** spawn throws this at once, as it does for a file the system cannot run as a program. */ throws: null as null | Error }));
vi.mock('node:child_process', async (original) => { const real = await original<typeof import('node:child_process')>(); return { ...real, spawn: ((...args: Parameters<typeof real.spawn>) => {
  if (faked.throws) throw faked.throws; if (!faked.exit) return real.spawn(...args); const [code, signal] = faked.exit; const child = Object.assign(new EventEmitter(), { pid: undefined }); setTimeout(() => child.emit('exit', code, signal), 10); return child; }) as typeof real.spawn }; });

const roots: string[] = [];
const fixture = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-hooks-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
/** A hook that writes what it was given (its event, channel and message) to `out`. */
const writer = (out: string) => ['-e', `require('fs').appendFileSync(${JSON.stringify(out)}, [process.env.TRACE_EVENT, process.env.TRACE_CHANNEL, process.env.TRACE_CHANNEL_NAME, process.env.TRACE_MESSAGE].join('|') + '\\n')`];
const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 50)); };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('event hooks', () => {
  it('saves a hook only once the person confirms it, and only a program named by its full path', async () => {
    const root = fixture(); let answer = false; const asked: unknown[] = [];
    const hooks = new EventHooks(root, async (hook) => { asked.push(hook); return answer; });
    await expect(hooks.execute({ action: 'hook-save', event: 'needs-you', program: process.execPath, args: ['-v'] })).rejects.toMatchObject({ code: 'HOOK_DECLINED' });
    expect((await hooks.execute({ action: 'hook-list' }) as { hooks: unknown[] }).hooks).toHaveLength(0);
    await expect(hooks.execute({ action: 'hook-save', event: 'needs-you', program: 'node', args: [] })).rejects.toMatchObject({ code: 'HOOK_PROGRAM' });
    await expect(hooks.execute({ action: 'hook-save', event: 'needs-you', program: path.join(root, 'missing.exe'), args: [] })).rejects.toMatchObject({ code: 'HOOK_PROGRAM' });
    answer = true; await hooks.execute({ action: 'hook-save', event: 'needs-you', program: process.execPath, args: ['-v'] });
    expect(asked).toHaveLength(2); expect((await hooks.execute({ action: 'hook-list' }) as { hooks: unknown[] }).hooks).toHaveLength(1);
  });
  it('runs the hooks for an event with what happened in their environment, once per channel in ten seconds', async () => {
    const root = fixture(); const out = path.join(root, 'out.txt'); const hooks = new EventHooks(root, async () => true);
    await hooks.execute({ action: 'hook-save', event: 'needs-you', program: process.execPath, args: writer(out) });
    await hooks.execute({ action: 'hook-save', event: 'failed', program: process.execPath, args: writer(out) });
    hooks.fire('needs-you', 's1', { channel: 2, name: 'Builder', message: 'Allow rm?', folder: '/p' });
    hooks.fire('needs-you', 's1', { channel: 2, name: 'Builder', message: 'Again', folder: '/p' });
    hooks.fire('turn-ended', 's1', { channel: 2, name: 'Builder', message: 'Done', folder: '/p' });
    await until(() => fs.existsSync(out)); await new Promise((resolve) => setTimeout(resolve, 500));
    expect(fs.readFileSync(out, 'utf8')).toBe('needs-you|2|Builder|Allow rm?\n');
    const { hooks: listed } = await hooks.execute({ action: 'hook-list' }) as { hooks: { event: string; lastRun?: { ok: boolean } }[] };
    expect(listed.find((item) => item.event === 'needs-you')?.lastRun?.ok).toBe(true);
  });
  it('tests a hook on request, and deletes it', async () => {
    const root = fixture(); const out = path.join(root, 'out.txt'); const hooks = new EventHooks(root, async () => true);
    const saved = await hooks.execute({ action: 'hook-save', event: 'turn-ended', program: process.execPath, args: writer(out) }) as { id: string };
    const tested = await hooks.execute({ action: 'hook-test', id: saved.id }) as { hooks: { lastRun?: { note: string } }[] };
    expect(fs.readFileSync(out, 'utf8')).toBe('test|0|Test from Trace|This is a test of the event hook.\n'); expect(tested.hooks[0].lastRun?.note).toBe('Test: Ran');
    await hooks.execute({ action: 'hook-delete', id: saved.id }); expect((await hooks.execute({ action: 'hook-list' }) as { hooks: unknown[] }).hooks).toHaveLength(0);
  });
  it('says a hook ended by a signal was stopped by it, not that it exited with code null', async () => {
    const root = fixture(); const hooks = new EventHooks(root, async () => true);
    const saved = await hooks.execute({ action: 'hook-save', event: 'turn-ended', program: process.execPath, args: ['-v'] }) as { id: string };
    faked.exit = [null, 'SIGTERM'];
    try { const tested = await hooks.execute({ action: 'hook-test', id: saved.id }) as { hooks: { lastRun?: { ok: boolean; note: string } }[] }; expect(tested.hooks[0].lastRun).toEqual(expect.objectContaining({ ok: false, note: 'Test: Stopped by SIGTERM' })); }
    finally { faked.exit = null; }
  });
  it('says a program that cannot be started could not start, and still runs the other hooks after it', async () => {
    const root = fixture(); const out = path.join(root, 'out.txt'); const hooks = new EventHooks(root, async () => true);
    const saved = await hooks.execute({ action: 'hook-save', event: 'needs-you', program: process.execPath, args: writer(out) }) as { id: string };
    faked.throws = Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' });
    try {
      const tested = await hooks.execute({ action: 'hook-test', id: saved.id }) as { hooks: { lastRun?: { ok: boolean; note: string } }[] };
      expect(tested.hooks[0].lastRun).toMatchObject({ ok: false, note: 'Test: It could not start: spawn EINVAL' });
      // More failed starts than hooks may run at once: none of them counts as still running.
      for (let i = 0; i < 6; i++) hooks.fire('needs-you', `failed-${i}`, { channel: 1, name: 'Builder', message: 'x', folder: null });
    } finally { faked.throws = null; }
    hooks.fire('needs-you', 's1', { channel: 2, name: 'Builder', message: 'Allow?', folder: null });
    await until(() => fs.existsSync(out)); expect(fs.readFileSync(out, 'utf8')).toBe('needs-you|2|Builder|Allow?\n');
  });
  it.runIf(process.platform === 'win32')('on Windows, refuses a script as the program and says to name what runs it', async () => {
    const root = fixture(); const script = path.join(root, 'notify.cmd'); fs.writeFileSync(script, '@echo off\r\n'); const hooks = new EventHooks(root, async () => true);
    await expect(hooks.execute({ action: 'hook-save', event: 'needs-you', program: script, args: [] })).rejects.toMatchObject({ code: 'HOOK_PROGRAM', message: expect.stringContaining('cmd.exe with /c') });
  });
  it('stops a hook at its time limit with the program it started', async () => {
    // A hook that starts a long-lived program and waits; that program is detached on Windows, so a kill of the hook alone leaves it running.
    const root = fixture(); const pidFile = path.join(root, 'child.pid'); const hooks = new EventHooks(root, async () => true, 1500);
    const script = `const kid = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform === 'win32' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid)); setInterval(() => {}, 1000);`;
    const saved = await hooks.execute({ action: 'hook-save', event: 'turn-ended', program: process.execPath, args: ['-e', script] }) as { id: string };
    const tested = await hooks.execute({ action: 'hook-test', id: saved.id }) as { hooks: { lastRun?: { ok: boolean; note: string } }[] };
    const child = Number(fs.readFileSync(pidFile, 'utf8'));
    try { expect(tested.hooks[0].lastRun).toMatchObject({ ok: false, note: 'Test: Stopped after 2 seconds' }); await until(() => !alive(child)); expect(alive(child)).toBe(false); } finally { try { process.kill(child); } catch { /* Gone. */ } }
  }, 30_000);
});
