import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlanLimits } from '../../../shared/plan-limits';
import { PlanLimitsService } from './plan-limits';
/** Each check starts a real process standing in for its CLI: a busy computer can take longer than the 5 s default. */
vi.setConfig({ testTimeout: 60_000 });

/**
 * Claude Code, Codex and Gemini CLI, each a Node script: it says what `answers.json` holds for its agent and account (the
 * WHO its environment gives): a week's share used, 'fail', or 'none' (an account without limits). `runs.log` has a line as
 * each check starts and ends.
 */
const CLI = `const fs = require('fs'); const [engine, dir, ...args] = process.argv.slice(1).filter((arg) => arg !== '--'); const key = engine + ':' + (process.env.WHO || 'Default');
const answers = JSON.parse(fs.readFileSync(dir + '/answers.json', 'utf8')); const answer = answers[key]; const log = (word) => fs.appendFileSync(dir + '/runs.log', word + ' ' + key + '\\n');
const checked = (say) => { log('start'); setTimeout(() => { log('end'); say(); }, 40); }; const print = (value) => console.log(JSON.stringify(value));
if (args[0] === '--version') console.log('1.6.5');
else if (engine === 'claude') checked(() => answer === 'fail' ? process.exit(1) : print({ result: answer === 'none' ? 'You are billed by API usage.' : 'Current session: 5% used · resets 11am\\nCurrent week (all models): ' + answer + '% used' }));
else if (engine === 'gemini') checked(() => answer === 'fail' ? process.exit(1) : print({ command: { name: 'usage', data: { groups: answer === 'none' ? [] : [{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.95, reset_time: answers.resets }, { window: 'weekly', remaining_fraction: 1 - answer / 100 }] }] } } }));
else require('readline').createInterface({ input: process.stdin }).on('line', (line) => { const { id } = JSON.parse(line); if (id === 1) print({ id, result: {} }); if (id === 2) checked(() => print(answer === 'fail' ? { id, error: { message: 'Codex is busy.' } } : { id, result: { rateLimits: answer === 'none' ? {} : { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: Date.parse(answers.resets) / 1000 }, secondary: { usedPercent: answer, windowDurationMins: 10080, resetsAt: null } } } })); });`;
let dir = '';
vi.mock('../cli/discovery', async (original) => ({ ...await original<typeof import('../cli/discovery')>(), findExecutable: async (engine: string) => ({ file: process.execPath, prefixArgs: ['-e', CLI, '--', engine, dir], extraEnv: {}, displayPath: engine }) }));

const START = new Date(2026, 11, 28, 10).getTime(); const MINUTE = 60_000; const ENGINES = ['claude', 'codex', 'gemini'] as const; type Engine = typeof ENGINES[number];
const answer = (answers: Record<string, number | 'fail' | 'none'>) => fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify({ resets: new Date(2026, 11, 28, 11).toISOString(), ...answers }));
const runs = () => { const file = path.join(dir, 'runs.log'); const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []; fs.rmSync(file, { force: true }); return lines; };
const only = (...on: Engine[]) => () => ({ claude: on.includes('claude'), codex: on.includes('codex'), gemini: on.includes('gemini') });
let profiles: { id: string; name: string; createdAt: string; provider?: Engine }[] = []; let login: string | null = null;
/** The service, and `pushed()`: the readings it next sends by itself. */
const setup = (...on: Engine[]) => {
  const waiting: ((limits: PlanLimits[]) => void)[] = [];
  const service = new PlanLimitsService(() => profiles, (base, id) => id ? { ...base, WHO: id } : base, () => ({ ...process.env as Record<string, string> }), 2, () => login, only(...on), undefined, undefined, undefined, undefined, (limits) => { for (const done of waiting.splice(0)) done(limits); });
  return { service, pushed: () => new Promise<PlanLimits[]>((done) => { waiting.push(done); }) };
};
const week = (item?: PlanLimits) => item?.windows.find((window) => window.label === 'Week')?.usedPercent;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-kept-')); profiles = []; login = null; vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(START); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

describe.each(ENGINES)('a failed %s check after a good one', (engine) => {
  it('shows the last good reading, with when it was read and why, without a window that has reset, for a day', async () => {
    const { service } = setup(engine); answer({ [`${engine}:Default`]: 40 });
    const [good] = await service.refresh(true); expect(good.windows.map((window) => window.label)).toEqual(['Session', 'Week']); expect(good.kept).toBeUndefined();
    answer({ [`${engine}:Default`]: 'fail' }); vi.setSystemTime(START + MINUTE);
    const [kept] = await service.refresh(true); expect(kept).toEqual({ ...good, kept: expect.any(String) }); expect(kept.kept).not.toBe(''); expect(kept.checkedAt).toBe(new Date(START).toISOString());
    // The session reset at 11:00: gone from what the window and the phone read, without another check.
    vi.setSystemTime(START + 60 * MINUTE); expect(service.current()[0].windows.map((window) => window.label)).toEqual(['Week']);
    vi.setSystemTime(START + 24 * 60 * MINUTE); expect(service.current()[0]).toMatchObject({ windows: [], failed: true, error: kept.kept }); expect(service.current()[0].kept).toBeUndefined();
  });
  it('is replaced by an answer without limits, which a later failure does not undo', async () => {
    const { service } = setup(engine); answer({ [`${engine}:Default`]: 40 }); await service.refresh(true);
    answer({ [`${engine}:Default`]: 'none' }); const [none] = await service.refresh(true); expect(none.windows).toEqual([]); expect(none.kept).toBeUndefined(); expect(none.failed).not.toBe(true);
    answer({ [`${engine}:Default`]: 'fail' }); expect((await service.refresh(true))[0]).toMatchObject({ windows: [], failed: true });
  });
  it('keeps two accounts apart, also from a new profile with an old one’s name and after a new sign-in', async () => {
    const work = (id: string) => [{ id, name: 'Work', createdAt: '', provider: engine }]; profiles = work('w1');
    const { service } = setup(engine); answer({ [`${engine}:Default`]: 40, [`${engine}:w1`]: 70 }); await service.refresh(true);
    const shown = async () => { const limits = await service.refresh(true); return ['Default', 'Work'].map((name) => { const item = limits.find((entry) => entry.account === name); return [week(item), Boolean(item?.kept)]; }); };
    answer({ [`${engine}:Default`]: 'fail', [`${engine}:w1`]: 71 }); expect(await shown()).toEqual([[40, true], [71, false]]);
    answer({ [`${engine}:Default`]: 'fail', [`${engine}:w1`]: 'fail' }); expect(await shown()).toEqual([[40, true], [71, true]]);
    service.forget(engine); expect(await shown()).toEqual([[undefined, false], [71, true]]);
    profiles = work('w2'); answer({ [`${engine}:Default`]: 'fail', [`${engine}:w2`]: 'fail' }); expect(await shown()).toEqual([[undefined, false], [undefined, false]]);
  });
});

it('never shows the default Claude login’s last reading for another login', async () => {
  login = 'one@example.com'; const { service } = setup('claude'); answer({ 'claude:Default': 40 }); await service.refresh(true);
  answer({ 'claude:Default': 'fail' }); expect(week((await service.refresh(true))[0])).toBe(40);
  login = 'two@example.com'; expect((await service.refresh(true))[0]).toMatchObject({ windows: [], failed: true, signedInAs: 'two@example.com' });
});

describe('trying a failed check again', () => {
  it('waits 1, 2, 4, then 5 minutes, checks one account at a time, sends what it read, and stops once it is read', async () => {
    const { service, pushed } = setup(...ENGINES); const all = (value: number | 'fail') => answer(Object.fromEntries(ENGINES.map((engine) => [`${engine}:Default`, value])));
    all(40); await service.refresh(true); all('fail'); await service.refresh(true); runs();
    const once = ENGINES.flatMap((engine) => [`start ${engine}:Default`, `end ${engine}:Default`]);
    for (const minutes of [1, 2, 4, 5]) {
      const next = pushed(); await vi.advanceTimersByTimeAsync(minutes * MINUTE - 1); expect(runs()).toEqual([]);
      // The usual read, asked for meanwhile by the window, leaves these accounts to their own next try.
      if (minutes === 4) { await service.refresh(); expect(runs()).toEqual([]); }
      await vi.advanceTimersByTimeAsync(1); const limits = await next;
      expect(limits.map((item) => [item.engine, week(item), Boolean(item.kept)])).toEqual(ENGINES.map((engine) => [engine, 40, true])); expect(runs()).toEqual(once);
    }
    all(50); const read = pushed(); await vi.advanceTimersByTimeAsync(5 * MINUTE); expect((await read).map((item) => [week(item), Boolean(item.kept)])).toEqual([[50, false], [50, false], [50, false]]);
    runs(); expect(vi.getTimerCount()).toBe(0);
  });
  it('tries only the account that failed, and none of an agent switched off since', async () => {
    let on = only('claude', 'codex'); const waiting: (() => void)[] = [];
    const service = new PlanLimitsService(() => [], (base) => base, () => ({ ...process.env as Record<string, string> }), 2, () => null, () => on(), undefined, undefined, undefined, undefined, () => { for (const done of waiting.splice(0)) done(); });
    // To the minute: any further and Codex's own 30 s for an answer would run out on the same clock.
    const turn = async (minutes: number) => { const done = new Promise<void>((resolve) => { waiting.push(resolve); }); await vi.advanceTimersByTimeAsync(minutes * MINUTE); await done; };
    answer({ 'claude:Default': 40, 'codex:Default': 'fail' }); await service.refresh(true); runs();
    await turn(1); expect(runs()).toEqual(['start codex:Default', 'end codex:Default']);
    on = only('claude'); await turn(2); expect(runs()).toEqual([]); expect(vi.getTimerCount()).toBe(0);
  });
  it('sends the readings again when a kept window resets', async () => {
    const { service, pushed } = setup('codex'); answer({ 'codex:Default': 40 }); vi.setSystemTime(START + 59.5 * MINUTE); await service.refresh(true);
    answer({ 'codex:Default': 'fail' }); expect((await service.refresh(true))[0].windows).toHaveLength(2); runs();
    const next = pushed(); await vi.advanceTimersByTimeAsync(0.5 * MINUTE); expect((await next)[0].windows.map((window) => window.label)).toEqual(['Week']); expect(runs()).toEqual([]);
  });
});
