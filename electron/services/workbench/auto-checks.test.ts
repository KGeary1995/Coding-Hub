import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AT_FILE, AT_NOTE } from '../../../shared/at-file';
import type { AutoCheckStatus } from '../../../shared/auto-checks';
const files = vi.hoisted(() => ({ state: null as string | null }));
/** What the folder's files are (repositoryState): null, as outside Git, unless a test sets it. */
vi.mock('./repository-state', () => ({ repositoryState: async () => files.state }));
const { AutoChecks, detectChecks, failureText, MAX_FIXES } = await import('./auto-checks');
type AutoCheck = import('./auto-checks').AutoCheck; type DueCheck = import('./due-checks').DueCheck;

const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); files.state = null; for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
function project(files: Record<string, string>) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-auto-checks-')); roots.push(root); for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text); return root; }
const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: 'x', scripts });

describe('the checks a project defines', () => {
  it('runs typecheck before test, and only scripts the project has', () => {
    expect(detectChecks(project({ 'package.json': pkg({ test: 'vitest', typecheck: 'tsc', build: 'vite build' }) })).map((check) => check.label)).toEqual(['npm run typecheck', 'npm test']);
    expect(detectChecks(project({ 'package.json': pkg({ 'type-check': 'tsc' }) })).map((check) => check.args)).toEqual([['run', 'type-check']]);
  });
  it('skips npm’s placeholder test, and guesses nothing for a project without checks', () => {
    expect(detectChecks(project({ 'package.json': pkg({ test: 'echo "Error: no test specified" && exit 1' }) }))).toEqual([]);
    expect(detectChecks(project({ 'README.md': '# hi' }))).toEqual([]);
    expect(detectChecks(project({ 'package.json': '{ not json' }))).toEqual([]);
  });
  it('uses cargo test and go test for Rust and Go projects', () => {
    expect(detectChecks(project({ 'Cargo.toml': '[package]' }))[0].label).toBe('cargo test');
    expect(detectChecks(project({ 'go.mod': 'module x' }))[0].label).toBe('go test ./...');
  });
  it('gives the agent the end of the output without colours', () => {
    expect(failureText('\x1b[31merror\x1b[0m TS2345\r\n\n\n\nline')).toBe('error TS2345\n\nline');
    expect(failureText('a'.repeat(5000), 100)).toBe(`…${'a'.repeat(100)}`);
  });
});

describe('automatic checks after a turn', () => {
  /** `changed`: what each channel's snapshots say its last turn did to the files (TurnSnapshots.turnChanged). */
  function setup(results: boolean[], options: { canMessage?: boolean; enabled?: boolean; changed?: Record<string, boolean | null>; output?: string } = {}) {
    const folder = project({ 'package.json': pkg({ typecheck: 'tsc', test: 'vitest' }) });
    const statuses: AutoCheckStatus[] = []; const sent: string[] = []; const ran: string[] = []; const to: string[] = [];
    const changed = options.changed;
    const checks = new AutoChecks({ enabled: () => options.enabled !== false, canMessage: () => options.canMessage !== false, send: async (id, text) => { to.push(id); sent.push(text); }, publish: (status) => statuses.push(status),
      ...(changed ? { turnChanged: async (id: string) => changed[id] ?? null } : {}),
      run: async (check: AutoCheck) => { ran.push(check.label); return { passed: results.shift() ?? true, output: options.output ?? `${check.label} output` }; } });
    return { folder, checks, statuses, sent, ran, to };
  }
  const settle = () => vi.advanceTimersByTimeAsync(6000);

  it('points out changed installation scripts before asking for a source fix', async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, sent } = setup([false]); files.state = 'before';
    await checks.started(folder);
    fs.writeFileSync(path.join(folder, 'package.json'), pkg({ postinstall: 'do-not-run', test: 'vitest' }));
    fs.writeFileSync(path.join(folder, 'package-lock.json'), '{}'); files.state = 'after';
    checks.turnEnded('s1', folder); await settle();
    expect(sent[0]).toContain('Project setup changed'); expect(sent[0]).toContain('npm ci');
    expect(statuses.at(-1)?.output).toContain('Project setup changed');
    expect(sent[0]).not.toContain('do-not-run');
  });
  it('runs every check and says they passed', async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, sent, ran } = setup([true, true]);
    checks.turnEnded('s1', folder); await settle();
    expect(ran).toEqual(['npm run typecheck', 'npm test']); expect(sent).toEqual([]);
    expect(statuses.at(-1)).toMatchObject({ sessionId: 's1', state: 'passed', summary: 'Checks passed: npm run typecheck, npm test' });
  });
  it('names no file with @ from a check’s output to the agent, and shows the person the output as it is', async () => {
    vi.useFakeTimers(); const output = "Error: Cannot find module '@/etc/hosts' (me@example.com)"; const { folder, checks, statuses, sent } = setup([false], { output }); checks.turnEnded('s1', folder); await settle();
    expect(sent[0]).toContain("Cannot find module '&#64;/etc/hosts' (me@example.com)"); expect(sent[0]).toContain(AT_NOTE); expect(sent[0]).not.toMatch(AT_FILE); expect(statuses.at(-1)?.output).toContain("'@/etc/hosts'");
  });
  it('sends a failure to the agent and stops at the first failing check', async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, sent, ran } = setup([false]);
    checks.turnEnded('s1', folder); await settle();
    expect(ran).toEqual(['npm run typecheck']);
    expect(sent[0]).toMatch(/^\[Trace checks\] `npm run typecheck` failed after your changes\./); expect(sent[0]).toContain('npm run typecheck output');
    expect(statuses.at(-1)).toMatchObject({ state: 'failed', summary: 'npm run typecheck failed: sent to the agent to fix.' });
  });
  it(`hands over to the person after ${MAX_FIXES} fixes in a row, or when the agent is waiting for them`, async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, sent } = setup(Array(MAX_FIXES + 1).fill(false));
    for (let i = 0; i <= MAX_FIXES; i++) { checks.turnEnded('s1', folder); await settle(); }
    expect(sent).toHaveLength(MAX_FIXES); expect(statuses.at(-1)?.summary).toBe(`npm run typecheck failed after ${MAX_FIXES} fixes by the agent: over to you.`);
    const waiting = setup([false], { canMessage: false }); waiting.checks.turnEnded('s2', waiting.folder); await settle();
    expect(waiting.sent).toEqual([]); expect(waiting.statuses.at(-1)?.summary).toBe('npm run typecheck failed: over to you.');
  });
  it('runs once for turns that end close together, and not at all when turned off', async () => {
    vi.useFakeTimers(); const { folder, checks, ran } = setup([true, true]);
    checks.turnEnded('s1', folder); await vi.advanceTimersByTimeAsync(2000); checks.turnEnded('s2', folder); await settle();
    expect(ran).toEqual(['npm run typecheck', 'npm test']);
    const off = setup([], { enabled: false }); off.checks.turnEnded('s1', off.folder); await settle(); expect(off.ran).toEqual([]);
  });
  it('does not run when the turn changed no files since the channel started or the last check', async () => {
    vi.useFakeTimers(); const { folder, checks, ran } = setup([true, true, true, true]);
    files.state = 'a'; await checks.started(folder); checks.turnEnded('s1', folder); await settle(); expect(ran).toEqual([]);
    files.state = 'b'; checks.turnEnded('s1', folder); await settle(); expect(ran).toHaveLength(2);
    checks.turnEnded('s1', folder); await settle(); expect(ran).toHaveLength(2);
  });
  it('sends a failure only to the channel whose turn changed the files, where channels share the folder', async () => {
    vi.useFakeTimers();
    // s1 changed the files; s2 only answered, and its turn ended last.
    const one = setup([false], { changed: { s1: true, s2: false } });
    one.checks.turnEnded('s1', one.folder); await vi.advanceTimersByTimeAsync(2000); one.checks.turnEnded('s2', one.folder); await settle();
    expect(one.to).toEqual(['s1']); expect(one.statuses.at(-1)).toMatchObject({ sessionId: 's1', state: 'failed', summary: 'npm run typecheck failed: sent to the agent to fix.' });
    expect(one.statuses.every((status) => status.sessionId === 's1')).toBe(true);
    // No agent's turn here changed them (the person did, or another program): shown, sent to none.
    const none = setup([false], { changed: { s1: false } }); none.checks.turnEnded('s1', none.folder); await settle();
    expect(none.to).toEqual([]); expect(none.statuses.at(-1)).toMatchObject({ sessionId: 's1', state: 'failed', summary: 'npm run typecheck failed, and no agent\'s turn here changed the files: over to you.' });
  });
  it('sends it as before, to the channel whose turn ended last, when it cannot be told which one changed the files', async () => {
    vi.useFakeTimers();
    for (const changed of [{ s1: true, s2: true }, { s1: true, s2: null }, { s1: false, s2: null }]) {
      const both = setup([false], { changed }); both.checks.turnEnded('s1', both.folder); await vi.advanceTimersByTimeAsync(2000); both.checks.turnEnded('s2', both.folder); await settle();
      expect(both.to).toEqual(['s2']);
    }
    // Snapshots that cannot say (no Git, Undo off): as before.
    const plain = setup([false]); plain.checks.turnEnded('s1', plain.folder); await vi.advanceTimersByTimeAsync(2000); plain.checks.turnEnded('s2', plain.folder); await settle();
    expect(plain.to).toEqual(['s2']);
  });
  it('asks about the turns that ended since the last run only, those during a run counted for the next', async () => {
    vi.useFakeTimers(); let release = () => {}; const asked: string[] = [];
    const folder = project({ 'package.json': pkg({ test: 'vitest' }) }); const to: string[] = []; let runs = 0;
    const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async (id) => { to.push(id); }, publish: () => {},
      turnChanged: async (id) => { asked.push(id); return id === 's2'; },
      run: async () => { runs++; if (runs === 1) await new Promise<void>((resolve) => { release = resolve; }); return { passed: false, output: '' }; } });
    files.state = 'a'; checks.turnEnded('s1', folder); await settle();
    // s2's turn ends while s1's run is going: it is the next run's.
    checks.turnEnded('s2', folder); await settle(); expect(asked).toEqual(['s1']);
    release(); await vi.advanceTimersByTimeAsync(0); files.state = 'b'; await settle();
    expect(asked).toEqual(['s1', 's2']); expect(to).toEqual(['s2']);
  });
  it('asks about every turn since the last run began, not only each channel’s last', async () => {
    vi.useFakeTimers(); const since: number[] = []; const folder = project({ 'package.json': pkg({ test: 'vitest' }) });
    const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: () => {}, turnChanged: async (_id, _folder, from) => { since.push(from); return true; }, run: async () => ({ passed: false, output: '' }) });
    files.state = 'a'; checks.turnEnded('s1', folder); await settle(); const began = Date.now() - 1000;
    files.state = 'b'; checks.turnEnded('s1', folder); await settle();
    expect(since).toEqual([0, began]);
  });
  // What a task's pull request waits for (settled, 1.39.0).
  it('waits for a due run and reuses its result while the files are as it checked them', async () => {
    vi.useFakeTimers(); const { folder, checks, ran } = setup([true, true]);
    files.state = 'a'; checks.turnEnded('s1', folder);
    const result = checks.settled(folder, 's1'); await settle(); await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toMatchObject({ passed: true, summary: 'Checks passed: npm run typecheck, npm test' }); expect(ran).toHaveLength(2);
  });
  it('runs the checks itself on files they have not run on, and does not send a failure to the agent', async () => {
    const { folder, checks, ran, sent, statuses } = setup([true, false]);
    files.state = 'b';
    expect(await checks.settled(folder, 's1')).toMatchObject({ passed: false, summary: 'npm test failed.' });
    expect(ran).toEqual(['npm run typecheck', 'npm test']); expect(sent).toEqual([]); expect(statuses.at(-1)).toMatchObject({ state: 'failed', summary: 'npm test failed: over to you.' });
  });
  it('checks once more files changed while the checks ran, and reuses that result only for them', async () => {
    const { folder, checks, ran } = setup([]); const deps = (checks as unknown as { deps: { run: (check: AutoCheck) => Promise<unknown> } }).deps;
    const original = deps.run; deps.run = async (check) => { const result = await original(check); if (ran.length === 1) files.state = 'edited during the checks'; return result; };
    files.state = 'a'; expect(await checks.settled(folder, 's1')).toMatchObject({ passed: true }); expect(ran).toHaveLength(4);
    expect(await checks.settled(folder, 's1')).toMatchObject({ passed: true }); expect(ran).toHaveLength(4);
    files.state = 'edited after'; expect(await checks.settled(folder, 's1')).toMatchObject({ passed: true }); expect(ran).toHaveLength(6);
  });
  it('after a turn, a second pass covers what the checks write themselves, and a turn that only answered runs none', async () => {
    vi.useFakeTimers(); const { folder, checks, ran, sent } = setup([false, false, false, false, false, false]);
    const deps = (checks as unknown as { deps: { run: (check: AutoCheck) => Promise<unknown> } }).deps; const original = deps.run;
    // A failing test run that writes the same file each time (a report Git does not ignore).
    deps.run = async (check) => { const result = await original(check); files.state = `${files.state?.replace(/ \+ report$/, '')} + report`; return result; };
    files.state = 'a'; await checks.started(folder); files.state = 'edited'; checks.turnEnded('s1', folder); await settle();
    expect(ran).toHaveLength(2); expect(sent).toHaveLength(1);
    checks.turnEnded('s1', folder); await settle(); checks.turnEnded('s1', folder); await settle();
    expect(ran).toHaveLength(2); expect(sent).toHaveLength(1);
    // An edit made while the checks ran is checked, even when its turn ends after them.
    deps.run = async (check) => { const result = await original(check); if (ran.length === 3) files.state = 'edited again + report'; return result; };
    files.state = 'edited twice'; checks.turnEnded('s1', folder); await settle(); expect(ran).toHaveLength(4);
    checks.turnEnded('s1', folder); await settle(); expect(ran).toHaveLength(4);
  });
  it('files that change during the second pass too are not a pass: held for the person, never sent to the agent', async () => {
    vi.useFakeTimers(); const { folder, checks, ran, sent, statuses } = setup([]); const deps = (checks as unknown as { deps: { run: (check: AutoCheck) => Promise<unknown> } }).deps;
    // A check that writes something new every time it runs (v0, then v1, then v2…).
    const original = deps.run; let version = 0; deps.run = async (check) => { const result = await original(check); files.state = `v${++version}`; return result; };
    files.state = 'v0'; const result = await checks.settled(folder, 's1');
    expect(result).toMatchObject({ passed: false, unsettled: true, tested: 'v2' }); expect(result!.summary).toMatch(/^The files kept changing while the checks ran \(npm run typecheck, npm test\), so Trace cannot tell whether they pass\./);
    expect(ran).toHaveLength(4); expect(statuses.at(-1)).toMatchObject({ state: 'failed', command: null });
    // Asked again with the files as they are now (v4): checked again, never reused as a pass.
    expect(await checks.settled(folder, 's1')).toMatchObject({ passed: false, unsettled: true });
    files.state = 'turn'; checks.turnEnded('s1', folder); await settle();
    expect(sent).toEqual([]); expect(statuses.at(-1)).toMatchObject({ state: 'failed', command: null, summary: result!.summary });
  });
  it('a turn’s run and a pull request’s never overlap', async () => {
    vi.useFakeTimers(); const { folder, checks, ran } = setup([true, true, true, true]); let at = 0; let most = 0;
    const deps = (checks as unknown as { deps: { run: (check: AutoCheck) => Promise<unknown> } }).deps; const original = deps.run;
    deps.run = async (check) => { most = Math.max(most, ++at); await new Promise((resolve) => setTimeout(resolve, 100)); try { return await original(check); } finally { at--; } };
    // The turn's run starting (its settle time over) in the same moment as the pull request asks.
    files.state = 'a'; const turn = (checks as unknown as { check(sessionId: string, folder: string): Promise<void> }).check('s1', folder); const result = checks.settled(folder, 's2');
    await vi.advanceTimersByTimeAsync(5000); await turn;
    expect(await result).toMatchObject({ passed: true }); expect(most).toBe(1); expect(ran).toHaveLength(2);
  });
  it('runs one set of checks at a time per folder, however many ask at once', async () => {
    vi.useFakeTimers(); const { folder, checks, ran } = setup([true, true, true, true]); let at = 0; let most = 0;
    const deps = (checks as unknown as { deps: { run: (check: AutoCheck) => Promise<unknown> } }).deps; const original = deps.run;
    deps.run = async (check) => { most = Math.max(most, ++at); await new Promise((resolve) => setTimeout(resolve, 100)); try { return await original(check); } finally { at--; } };
    files.state = 'a'; const both = Promise.all([checks.settled(folder, 's1'), checks.settled(folder, 's2')]); await vi.advanceTimersByTimeAsync(5000);
    expect(await both).toMatchObject([{ passed: true }, { passed: true }]); expect(most).toBe(1); expect(ran).toHaveLength(2);
  });
  it('says there are none for a project without checks, or when they are off', async () => {
    const none = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: () => {} });
    expect(await none.settled(project({ 'README.md': '# hi' }), 's1')).toBeNull();
    const off = setup([], { enabled: false }); expect(await off.checks.settled(off.folder, 's1')).toBeNull(); expect(off.ran).toEqual([]);
  });
});

describe('automatic checks when Trace restarts or quits', () => {
  /** Checks that run until released or stopped (the signal), and what is saved for the next start. */
  function held(options: { enabled?: () => boolean; changed?: Record<string, boolean | null>; answer?: (id: string, landed?: boolean) => Promise<boolean | null> } = {}) {
    const folder = project({ 'package.json': pkg({ test: 'vitest' }) }); const statuses: AutoCheckStatus[] = []; const sent: string[] = []; const to: string[] = []; const saves: DueCheck[][] = []; const runs: { end(passed: boolean): void; stopped: boolean }[] = []; const asked: string[] = []; const since: number[] = [];
    const make = () => new AutoChecks({ enabled: options.enabled ?? (() => true), canMessage: () => true, send: async (id, text) => { to.push(id); sent.push(text); }, publish: (status) => { statuses.push(status); }, save: (due) => { saves.push(structuredClone(due)); },
      turnChanged: async (id, _folder, from, landed) => { asked.push(id); since.push(from); return options.answer ? options.answer(id, landed) : options.changed ? options.changed[id] ?? null : id === 's1'; },
      run: (_check, _folder, signal) => new Promise((resolve) => { const run = { stopped: false, end: (passed: boolean) => resolve({ passed, output: 'output' }) }; runs.push(run); signal.addEventListener('abort', () => { run.stopped = true; setTimeout(() => run.end(false), 1000); }); }) });
    return { folder, checks: make(), again: make, statuses, sent, to, saves, runs, asked, since };
  }
  const settle = () => vi.advanceTimersByTimeAsync(6000);
  const due = (folder: string, more: Partial<DueCheck> = {}): DueCheck => ({ folder, sessions: ['s1'], baseline: 'before', fixes: 0, ...more });

  it('a turn’s run holds no update, and one a task’s pull request waits for does', async () => {
    vi.useFakeTimers(); const { folder, checks, runs } = held(); files.state = 'after'; checks.turnEnded('s1', folder); await settle();
    expect(checks.running).toBe(true); expect(checks.holding).toBe(false);
    const result = checks.settled(folder, 's1'); expect(checks.holding).toBe(true);
    runs[0].end(true); await vi.advanceTimersByTimeAsync(2000); expect(await result).toMatchObject({ passed: true }); expect(checks.holding).toBe(false); expect(runs).toHaveLength(1);
  });
  it('is stopped and waited for, shown as no failure, sent to no agent, and saved before the wait', async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, sent, saves, runs } = held(); files.state = 'before'; await checks.started(folder);
    files.state = 'after'; checks.turnEnded('s1', folder); await settle(); let paused = false;
    const pausing = checks.pause().then(() => { paused = true; }); expect(saves).toEqual([[due(folder)]]); expect(runs[0].stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(900); expect(paused).toBe(false); await vi.advanceTimersByTimeAsync(200); await pausing;
    expect(checks.running).toBe(false); expect(statuses.map((status) => status.state)).toEqual(['running']); expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000); expect(runs).toHaveLength(1);
  });
  it('runs once after the restart, though the files are already changed when the channel starts again, and a failure still goes to its agent', async () => {
    vi.useFakeTimers(); const { folder, again, to, runs, asked } = held(); files.state = 'after'; const next = again();
    next.restore([due(folder, { fixes: 1 })]); await next.started(folder);
    // Channels start again first: none at 29 seconds, one at 31.
    await vi.advanceTimersByTimeAsync(29_000); expect(runs).toHaveLength(0); await vi.advanceTimersByTimeAsync(2000); expect(runs).toHaveLength(1);
    // The snapshots of the turns before the restart are gone, so the saved channel is taken at its word.
    runs[0].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']); expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(120_000); expect(runs).toHaveLength(1);
    // The fixes before the restart count towards the most in a row: this was the second, the next is the last.
    for (const state of ['b', 'c']) { files.state = state; next.turnEnded('s1', folder); await settle(); runs.at(-1)!.end(false); await vi.advanceTimersByTimeAsync(0); }
    expect(to).toHaveLength(MAX_FIXES - 1);
  });
  it('runs nothing after the restart when the files are as they were at the last check, or the project or the setting is gone', async () => {
    vi.useFakeTimers(); const same = held(); files.state = 'before'; same.checks.restore([due(same.folder)]); await vi.advanceTimersByTimeAsync(31_000); expect(same.runs).toHaveLength(0);
    files.state = 'after'; const gone = held(); gone.checks.restore([due(path.join(gone.folder, 'gone'))]); await vi.advanceTimersByTimeAsync(31_000); expect(gone.statuses).toEqual([]);
    const off = held({ enabled: () => false }); off.checks.restore([due(off.folder)]); await vi.advanceTimersByTimeAsync(31_000); expect(off.runs).toHaveLength(0);
    // Removed between the start and the run: no empty list of checks said to have passed.
    const late = held(); late.checks.restore([due(late.folder)]); fs.rmSync(path.join(late.folder, 'package.json')); await vi.advanceTimersByTimeAsync(31_000); expect(late.statuses).toEqual([]);
  });
  it('one turn that ends after the restart and the saved run are one run', async () => {
    vi.useFakeTimers(); const { folder, checks, runs } = held(); files.state = 'after'; checks.restore([due(folder)]);
    checks.turnEnded('s1', folder); await settle(); expect(runs).toHaveLength(1); runs[0].end(true); await vi.advanceTimersByTimeAsync(60_000); expect(runs).toHaveLength(1);
  });
  it('with a turn of another channel since the restart, a failure goes to that one only when it changed the files, or when that cannot be told', async () => {
    for (const [changed, goesTo] of [[{ s2: true }, 's2'], [{ s2: false }, 's1'], [{ s2: null }, 's2']] as const) {
      vi.useFakeTimers(); const { folder, checks, to, runs, asked } = held({ changed }); files.state = 'after'; checks.restore([due(folder)]); checks.turnEnded('s2', folder); await settle();
      expect(asked).toEqual(['s2']); runs[0].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual([goesTo]);
    }
  });
  it('the saved channel’s own quick answer since the restart does not take the failure from it', async () => {
    vi.useFakeTimers(); const { folder, checks, to, runs } = held({ changed: { s1: false, s2: false } }); files.state = 'after'; checks.restore([due(folder, { sessions: ['s3', 's1'] })]);
    checks.turnEnded('s2', folder); checks.turnEnded('s1', folder); await settle(); runs[0].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']);
  });
  it('a saved check stopped once more, and run again here, still goes to the saved channel', async () => {
    vi.useFakeTimers(); const { folder, checks, to, saves, runs, asked } = held({ changed: { s2: false } }); files.state = 'after'; checks.restore([due(folder)]); checks.turnEnded('s2', folder); await settle();
    const pausing = checks.pause(); await vi.advanceTimersByTimeAsync(1000); await pausing; expect(saves.at(-1)).toEqual([due(folder, { sessions: ['s2', 's1'] })]);
    checks.resume(); await settle(); expect(asked).toEqual(['s2', 's2']); runs[1].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']);
    // That run is over: the next turn is asked about as any other.
    files.state = 'later'; checks.turnEnded('s2', folder); await settle(); runs[2].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']);
  });
  it('after a start nobody saw it waits for the window to be opened, then runs once', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, runs } = held(); files.state = 'after'; checks.restore([due(folder)], true);
    // Written back at once: Windows may end Trace without a quit.
    expect(saves).toEqual([[due(folder)]]); await checks.started(folder); await vi.advanceTimersByTimeAsync(3_600_000); expect(runs).toHaveLength(0);
    checks.release(); expect(saves.at(-1)).toEqual([]); await vi.advanceTimersByTimeAsync(29_000); expect(runs).toHaveLength(0); await vi.advanceTimersByTimeAsync(2000); expect(runs).toHaveLength(1);
    runs[0].end(true); await vi.advanceTimersByTimeAsync(0); checks.release(); await vi.advanceTimersByTimeAsync(120_000); expect(runs).toHaveLength(1);
  });
  it('a quit before that keeps the list, and one called off leaves it waiting', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, runs } = held(); files.state = 'after'; checks.restore([due(folder)], true);
    await checks.pause(); expect(saves.at(-1)).toEqual([due(folder)]);
    checks.resume(); expect(saves.at(-1)).toEqual([due(folder)]); await vi.advanceTimersByTimeAsync(3_600_000); expect(runs).toHaveLength(0);
    checks.release(); await vi.advanceTimersByTimeAsync(31_000); expect(runs).toHaveLength(1);
  });
  it('a window opened while Trace is closing starts none, and it runs if Trace stays open', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, runs } = held(); files.state = 'after'; checks.restore([due(folder)], true);
    await checks.pause(); checks.release(); expect(saves.at(-1)).toEqual([due(folder)]); await vi.advanceTimersByTimeAsync(60_000); expect(runs).toHaveLength(0);
    checks.resume(); expect(saves.at(-1)).toEqual([]); await vi.advanceTimersByTimeAsync(31_000); expect(runs).toHaveLength(1);
  });
  it('a turn that ends there before the window is opened runs it with its own, and it is not run again', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, runs } = held(); files.state = 'after'; checks.restore([due(folder)], true); checks.turnEnded('s1', folder); expect(saves.at(-1)).toEqual([]);
    await settle(); expect(runs).toHaveLength(1); runs[0].end(true); await vi.advanceTimersByTimeAsync(0); checks.release(); await vi.advanceTimersByTimeAsync(60_000); expect(runs).toHaveLength(1);
  });
  it('runs again here when the restart does not come, its channel still the one a failure goes to, and the saved list goes', async () => {
    vi.useFakeTimers(); const { folder, checks, to, saves, runs, asked, since } = held(); files.state = 'before'; await checks.started(folder); files.state = 'after';
    checks.turnEnded('s1', folder); await vi.advanceTimersByTimeAsync(1000); checks.turnEnded('s2', folder); await settle();
    const pausing = checks.pause(); await vi.advanceTimersByTimeAsync(1000); await pausing; checks.resume(); expect(saves.at(-1)).toEqual([]);
    await settle(); expect(runs).toHaveLength(2); runs[1].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']);
    // Both times about the same turns: every one since the last run that gave a result.
    expect(asked).toEqual(['s1', 's2', 's2', 's1']); expect(new Set(since)).toEqual(new Set([0]));
    // Not paused: nothing to take back, so a list saved by another quit is left alone.
    const before = saves.length; checks.resume(); expect(saves).toHaveLength(before);
  });
  it('saves a run that is due but not started, and a turn that ends while Trace is closing', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, runs } = held(); files.state = 'before'; await checks.started(folder); files.state = 'after'; checks.turnEnded('s1', folder);
    await checks.pause(); expect(saves.at(-1)).toEqual([due(folder)]); checks.turnEnded('s2', folder); expect(saves.at(-1)).toEqual([due(folder, { sessions: ['s1', 's2'] })]);
    await vi.advanceTimersByTimeAsync(60_000); expect(runs).toHaveLength(0); checks.resume(); await settle(); expect(runs).toHaveLength(1);
  });
  it('saves nothing when nothing is due, or checks were turned off meanwhile', async () => {
    vi.useFakeTimers(); let on = true; const { folder, checks, saves } = held({ enabled: () => on }); await checks.pause(); expect(saves.at(-1)).toEqual([]); checks.resume();
    files.state = 'after'; checks.turnEnded('s1', folder); on = false; await checks.pause(); expect(saves.at(-1)).toEqual([]);
  });
  it('a pull request’s run that a quit stops is no failure: it waits, and runs again if Trace stays open', async () => {
    vi.useFakeTimers(); const { folder, checks, statuses, saves, runs } = held(); files.state = 'after'; let answer: unknown; void checks.settled(folder, 's1').then((result) => { answer = result; }); await vi.advanceTimersByTimeAsync(0);
    const pausing = checks.pause(); await vi.advanceTimersByTimeAsync(1000); await pausing; await vi.advanceTimersByTimeAsync(20_000);
    expect(answer).toBeUndefined(); expect(checks.holding).toBe(true); expect(runs).toHaveLength(1); expect(saves.at(-1)).toEqual([]);
    checks.resume(); await vi.advanceTimersByTimeAsync(2000); expect(runs).toHaveLength(2); runs[1].end(true); await vi.advanceTimersByTimeAsync(0);
    expect(answer).toMatchObject({ passed: true }); expect(statuses.map((status) => status.state)).toEqual(['running', 'running', 'passed']);
  });
  it('one that ends only after Trace stayed open runs again then', async () => {
    vi.useFakeTimers(); const folder = project({ 'package.json': pkg({ test: 'vitest' }) }); const ends: (() => void)[] = []; const statuses: AutoCheckStatus[] = [];
    const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: (status) => { statuses.push(status); }, run: () => new Promise((resolve) => { ends.push(() => resolve({ passed: true, output: '' })); }) });
    checks.turnEnded('s1', folder); await settle(); const pausing = checks.pause(); await vi.advanceTimersByTimeAsync(10_000); await pausing; checks.resume();
    await settle(); expect(ends).toHaveLength(1); ends[0](); await settle(); expect(ends).toHaveLength(2); ends[1](); await vi.advanceTimersByTimeAsync(0); expect(statuses.map((status) => status.state)).toEqual(['running', 'running', 'passed']);
  });
  /** The next start with what was saved, its check failing: who is sent the failure, and what is shown. */
  async function afterRestart(list: DueCheck[], changed: Record<string, boolean | null> = {}, turns: string[] = []) {
    const next = held({ changed }); const at = list.map((check) => ({ ...check, folder: next.folder })); next.checks.restore(at); for (const id of turns) next.checks.turnEnded(id, next.folder);
    await vi.advanceTimersByTimeAsync(31_000); expect(next.runs).toHaveLength(1); next.runs[0].end(false); await vi.advanceTimersByTimeAsync(0); return { to: next.to, shown: next.statuses.at(-1) };
  }
  it('saves at once, then whose change it was, for a turn that has not settled', async () => {
    vi.useFakeTimers(); const landed: unknown[] = []; const { folder, checks, saves, asked } = held({ answer: async (id, wait) => { landed.push(wait); return id === 's1'; } }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder);
    const pausing = checks.pause(); const first = { folder, sessions: ['s1', 's2'], baseline: null, fixes: 0 }; expect(saves).toEqual([[first]]); expect(asked).toEqual(['s1', 's2']); expect(landed).toEqual([true, true]);
    await pausing; expect(saves.at(-1)).toEqual([{ ...first, owner: 's1' }]); expect((await afterRestart(saves.at(-1)!)).to).toEqual(['s1']);
  });
  it('asks about a run stopped before its answer and the turns that ended while it ran, all since the last result', async () => {
    vi.useFakeTimers(); let quit = false; const { folder, checks, saves, runs, asked, since } = held({ answer: async (id) => quit ? id === 's1' : null }); files.state = 'after'; checks.turnEnded('s1', folder); await settle(); expect(runs).toHaveLength(1);
    checks.turnEnded('s2', folder); quit = true; asked.length = 0; since.length = 0; const pausing = checks.pause(); expect(asked).toEqual(['s1', 's2']); expect(since).toEqual([0, 0]);
    await vi.advanceTimersByTimeAsync(1000); await pausing; expect(saves.at(-1)).toMatchObject([{ sessions: ['s1', 's2'], owner: 's1' }]);
  });
  it('saves that no agent changed the files, and after the restart a failure is over to the person, whatever the next quits and quick answers', async () => {
    vi.useFakeTimers(); const { folder, checks, saves } = held({ changed: { s1: false } }); files.state = 'after'; checks.turnEnded('s1', folder); await checks.pause(); expect(saves.at(-1)).toMatchObject([{ owner: null }]);
    const { to, shown } = await afterRestart(saves.at(-1)!); expect(to).toEqual([]); expect(shown).toMatchObject({ state: 'failed', sessionId: 's1', summary: expect.stringContaining('over to you') });
    // A turn since the restart that changed nothing leaves it so; one that did is the one to fix it.
    expect((await afterRestart(saves.at(-1)!, { s2: false }, ['s2'])).to).toEqual([]); expect((await afterRestart(saves.at(-1)!, { s2: true }, ['s2'])).to).toEqual(['s2']);
    // Held, quit, called off, opened and quit again: still no one's.
    const again = held({ changed: {} }); again.checks.restore([{ ...saves.at(-1)![0], folder: again.folder }], true); expect(again.saves.at(-1)).toMatchObject([{ owner: null }]);
    await again.checks.pause(); expect(again.saves.at(-1)).toMatchObject([{ owner: null }]); again.checks.resume(); expect(again.saves.at(-1)).toMatchObject([{ owner: null }]);
    again.checks.release(); await again.checks.pause(); expect(again.saves.at(-1)).toMatchObject([{ owner: null }]); expect(again.asked).toEqual([]);
  });
  it('keeps in the first save what a run had already found out, and asks no more', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, asked } = held({ changed: { s1: false } }); files.state = 'after'; checks.turnEnded('s1', folder); await settle(); expect(asked).toEqual(['s1']);
    const pausing = checks.pause(); expect(saves).toMatchObject([[{ owner: null }]]); await vi.advanceTimersByTimeAsync(1000); await pausing; expect(saves.at(-1)).toMatchObject([{ owner: null }]); expect(asked).toEqual(['s1']);
  });
  it('keeps the answer through a second quit without a turn between, and asks again after one', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, asked } = held({ changed: { s1: true, s2: false } }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder);
    await checks.pause(); await checks.pause(); expect(saves.at(-1)).toMatchObject([{ owner: 's1' }]); expect(asked).toEqual(['s1', 's2']);
    checks.turnEnded('s3', folder); expect(saves.at(-1)![0]).toEqual({ folder, sessions: ['s1', 's2', 's3'], baseline: null, fixes: 0 }); await checks.pause(); expect(asked).toEqual(['s1', 's2', 's1', 's2', 's3']);
  });
  it('does not ask a quit’s question again once its channels are stopped: what could not be told, or not in time, stays so until a turn ends or Trace stays open', async () => {
    for (const first of [async () => null, () => new Promise<boolean | null>(() => {})]) {
      vi.useFakeTimers(); let stopped = false; const { folder, checks, saves, asked } = held({ answer: (id) => stopped ? Promise.resolve(id === 's1') : first() }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder);
      const pausing = checks.pause(); await vi.advanceTimersByTimeAsync(10_100); await pausing; stopped = true; asked.length = 0;
      // Try again, or an update's restart and then its quit.
      await checks.pause(); expect(asked).toEqual([]); expect(saves.at(-1)).toEqual([{ folder, sessions: ['s1', 's2'], baseline: null, fixes: 0 }]);
      checks.turnEnded('s2', folder); await checks.pause(); expect(asked).toEqual(['s1', 's2']); expect(saves.at(-1)).toMatchObject([{ owner: 's1' }]);
      checks.resume(); asked.length = 0; await checks.pause(); expect(asked).toEqual(['s1', 's2']);
    }
  });
  it('a second quit while the first still asks waits for that answer', async () => {
    vi.useFakeTimers(); const { folder, checks, saves, asked } = held({ answer: (id) => new Promise((resolve) => { setTimeout(() => resolve(id === 's1'), 3000); }) }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder);
    void checks.pause(); await vi.advanceTimersByTimeAsync(1000); let done = false; void checks.pause().then(() => { done = true; }); await vi.advanceTimersByTimeAsync(1000); expect(done).toBe(false); await vi.advanceTimersByTimeAsync(1100); expect(done).toBe(true);
    expect(asked).toEqual(['s1', 's2']); expect(saves.at(-1)).toMatchObject([{ owner: 's1' }]);
  });
  it('leaves the first save when it cannot be told, the question fails, or the answer is later than ten seconds', async () => {
    for (const answer of [async () => null, async () => { throw new Error('git'); }, () => new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 10_500); })]) {
      vi.useFakeTimers(); const { folder, checks, saves } = held({ answer }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder); let paused = false; void checks.pause().then(() => { paused = true; });
      await vi.advanceTimersByTimeAsync(10_100); expect(paused).toBe(true); await vi.advanceTimersByTimeAsync(5000); expect(saves).toEqual([[{ folder, sessions: ['s1', 's2'], baseline: null, fixes: 0 }]]);
    }
  });
  it('an answer that comes after Trace stayed open, or after another turn ended, writes nothing', async () => {
    vi.useFakeTimers(); const slow = () => held({ answer: () => new Promise((resolve) => { setTimeout(() => resolve(false), 3000); }) }); files.state = 'after';
    const open = slow(); open.checks.turnEnded('s1', open.folder); void open.checks.pause(); open.checks.resume(); await vi.advanceTimersByTimeAsync(4000); expect(open.saves.at(-1)).toEqual([]);
    const turn = slow(); turn.checks.turnEnded('s1', turn.folder); void turn.checks.pause(); turn.checks.turnEnded('s2', turn.folder); const count = turn.saves.length; await vi.advanceTimersByTimeAsync(4000);
    expect(turn.saves).toHaveLength(count); expect(turn.saves.at(-1)).toEqual([{ folder: turn.folder, sessions: ['s1', 's2'], baseline: null, fixes: 0 }]);
  });
  it('asks anew when Trace stayed open: what the quit found out is not taken for the run here', async () => {
    vi.useFakeTimers(); let by = 's2'; const { folder, checks, to, runs } = held({ answer: async (id) => id === by }); files.state = 'after'; checks.turnEnded('s1', folder); checks.turnEnded('s2', folder); await checks.pause(); by = 's1';
    checks.resume(); await settle(); runs[0].end(false); await vi.advanceTimersByTimeAsync(0); expect(to).toEqual(['s1']);
  });
  it('waits at most ten seconds for a run that does not end', async () => {
    vi.useFakeTimers(); const folder = project({ 'package.json': pkg({ test: 'vitest' }) }); const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: () => {}, run: () => new Promise(() => {}) });
    checks.turnEnded('s1', folder); await settle(); let paused = false; void checks.pause().then(() => { paused = true; }); await vi.advanceTimersByTimeAsync(9_900); expect(paused).toBe(false); await vi.advanceTimersByTimeAsync(200); expect(paused).toBe(true);
  });
});

describe('running a project’s real check', () => {
  it('ends the npm script and what it started when Trace restarts, and shows no failure', async () => {
    const folder = project({ 'package.json': pkg({ test: 'node run.cjs' }), 'run.cjs': "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 60000);" });
    const statuses: AutoCheckStatus[] = []; const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async () => {}, publish: (status) => statuses.push(status) }); checks.turnEnded('s1', folder);
    const pid = () => { try { return Number(fs.readFileSync(path.join(folder, 'pid'), 'utf8')); } catch { return 0; } };
    for (let i = 0; i < 600 && !pid(); i++) await new Promise((resolve) => setTimeout(resolve, 50)); const script = pid(); expect(script).toBeGreaterThan(1); expect(() => process.kill(script, 0)).not.toThrow();
    await checks.pause();
    // On Windows an ended process can still be found for a moment.
    for (let i = 0; process.platform === 'win32' && i < 40; i++) { try { process.kill(script, 0); } catch { break; } await new Promise((resolve) => setTimeout(resolve, 50)); }
    expect(() => process.kill(script, 0)).toThrow(); expect(statuses.map((status) => status.state)).toEqual(['running']);
  }, 60_000);
  it('runs the npm scripts in the folder and passes the failing one’s output to the agent', async () => {
    const folder = project({ 'package.json': pkg({ typecheck: 'node -e "console.log(42)"', test: 'node -e "console.error(\'2 tests failed\'); process.exit(1)"' }) });
    const statuses: AutoCheckStatus[] = []; const sent: string[] = [];
    const checks = new AutoChecks({ enabled: () => true, canMessage: () => true, send: async (_id, text) => { sent.push(text); }, publish: (status) => statuses.push(status) });
    checks.turnEnded('s1', folder);
    for (let i = 0; i < 600 && !sent.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(statuses.map((status) => status.state)).toEqual(['running', 'running', 'failed']);
    expect(sent[0]).toContain('`npm test` failed'); expect(sent[0]).toContain('2 tests failed');
  }, 60_000);
});
