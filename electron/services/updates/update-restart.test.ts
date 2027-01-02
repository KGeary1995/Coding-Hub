import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESTART_LIMIT_MS, UpdateRestart } from './update-restart';

afterEach(() => { vi.useRealTimers(); });
/** What main.ts gives it, each step noted in the order it came. */
function fixture(more: { platform?: NodeJS.Platform; saved?: boolean | null } = {}) {
  const steps: string[] = []; const state = { quitting: false }; const note = (step: string) => () => { steps.push(step); };
  const host = { platform: more.platform ?? 'darwin', restarting: false, quitting: () => state.quitting, pause: vi.fn(async () => { steps.push('pause'); }), resume: vi.fn(note('resume')),
    saveWorkspace: vi.fn(async (): Promise<boolean | null> => { steps.push('save'); return more.saved === undefined ? true : more.saved; }), drain: vi.fn(async () => { steps.push('drain'); }),
    stopKept: vi.fn(note('stop kept')), clear: vi.fn(note('clear')), ready: vi.fn(note('ready')), record: vi.fn(note('record')) };
  return { host, state, steps, restart: new UpdateRestart(host) };
}
const free = () => {};

describe('getting ready to restart for an update', () => {
  it('reads what holds it, stops the checks, reads it again, then saves, and leaves the checks stopped for the installer', async () => {
    const { host, steps, restart } = fixture(); const seen: boolean[] = [];
    await restart.prepare(() => { seen.push(host.restarting); steps.push('refuse'); });
    expect(steps).toEqual(['refuse', 'pause', 'refuse', 'save', 'drain']); expect(seen).toEqual([true, true]); expect(host.restarting).toBe(true); expect(host.resume).not.toHaveBeenCalled();
  });
  it('has the kept channels stop only when that was agreed, and only once everything is saved', async () => {
    const agreed = fixture(); await agreed.restart.prepare(free, true); expect(agreed.steps.at(-1)).toBe('stop kept');
    const failed = fixture({ saved: false }); await expect(failed.restart.prepare(free, true)).rejects.toThrow(); expect(failed.host.stopKept).not.toHaveBeenCalled();
  });
  it('runs the checks again, once, when the workspace was not saved or never loaded', async () => {
    for (const [saved, message] of [[false, 'could not be saved'], [null, 'Load the local workspace']] as const) {
      const { host, restart } = fixture({ saved }); await expect(restart.prepare(free)).rejects.toMatchObject({ code: 'UPDATE_SAVE_FAILED', message: expect.stringContaining(message) });
      expect(host.restarting).toBe(false); expect(host.resume).toHaveBeenCalledOnce(); expect(host.drain).not.toHaveBeenCalled();
    }
  });
  it('runs them again, once, when something started while they were being stopped, and saves nothing', async () => {
    const { host, restart } = fixture(); let started = false; host.pause.mockImplementation(async () => { started = true; });
    await expect(restart.prepare(() => { if (started) throw new Error('The update waits for CH2.'); })).rejects.toThrow('The update waits for CH2.');
    expect(host.restarting).toBe(false); expect(host.resume).toHaveBeenCalledOnce(); expect(host.saveWorkspace).not.toHaveBeenCalled();
  });
  it('runs them again, once, when the install fails, and the restart’s own limit then finds nothing to end', async () => {
    vi.useFakeTimers(); const { host, steps, restart } = fixture(); await restart.prepare(free); steps.length = 0;
    restart.failed(); expect(host.restarting).toBe(false); expect(steps).toEqual(['clear', 'resume']);
    await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS); expect(host.resume).toHaveBeenCalledOnce(); expect(host.record).not.toHaveBeenCalled();
  });
  it('runs them again, once, when the restart never came: the update is ready again and it is recorded', async () => {
    vi.useFakeTimers(); const { host, steps, restart } = fixture({ platform: 'win32' }); await restart.prepare(free); steps.length = 0;
    await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS - 1); expect(host.restarting).toBe(true); expect(steps).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); expect(host.restarting).toBe(false); expect(steps).toEqual(['clear', 'ready', 'resume', 'record']);
  });
  it('leaves a quit under way alone when that time is up', async () => {
    vi.useFakeTimers(); const { host, state, restart } = fixture(); await restart.prepare(free); state.quitting = true;
    await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS); expect(host.restarting).toBe(true); expect(host.resume).not.toHaveBeenCalled();
  });
  it('is not cut short by the time limit of the try before it', async () => {
    vi.useFakeTimers(); const { host, restart } = fixture(); await restart.prepare(free); restart.failed(); host.resume.mockClear();
    let saved = (_value: boolean) => {}; host.saveWorkspace.mockImplementation(() => new Promise((resolve) => { saved = resolve; }));
    const second = restart.prepare(free); await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS); expect(host.restarting).toBe(true); expect(host.resume).not.toHaveBeenCalled();
    saved(true); await second; expect(host.restarting).toBe(true);
  });
  it('counts that time from the last try', async () => {
    vi.useFakeTimers(); const { host, restart } = fixture(); await restart.prepare(free); restart.failed(); await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS - 1000);
    await restart.prepare(free); await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS - 1); expect(host.restarting).toBe(true); await vi.advanceTimersByTimeAsync(1); expect(host.restarting).toBe(false);
  });
});

describe('Keep Trace open', () => {
  it('runs the checks again, once, and has the update ready again on a Mac', async () => {
    const { host, steps, restart } = fixture(); await restart.prepare(free); steps.length = 0;
    restart.quitCalledOff(); expect(host.restarting).toBe(false); expect(steps).toEqual(['ready', 'resume']);
  });
  it('leaves them stopped on Windows, where the installer is already about to end Trace, until the limit says it did not', async () => {
    vi.useFakeTimers(); const { host, restart } = fixture({ platform: 'win32' }); await restart.prepare(free);
    restart.quitCalledOff(); expect(host.restarting).toBe(true); expect(host.resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RESTART_LIMIT_MS); expect(host.resume).toHaveBeenCalledOnce();
  });
  it('runs them again after a plain quit too, on either, with no update to call ready', () => {
    for (const platform of ['darwin', 'win32'] as const) { const { steps, restart } = fixture({ platform }); restart.quitCalledOff(); expect(steps).toEqual(['resume']); }
  });
});
