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
type AutoCheck = import('./auto-checks').AutoCheck;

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

describe('running a project’s real check', () => {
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
