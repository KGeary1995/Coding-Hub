import { teamNames } from '../../../shared/bot-teams';
import * as worker from './objective-sandbox';
import * as checks from './objective-checks';
import * as delivery from '../workbench/delivery';
import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { Bot } from '../../../shared/bots';
import type { GoalOptions, Objective, ObjectiveJob } from '../../../shared/team-ops';
import { WorktreeService } from '../repository/worktrees';
import type { BotHost } from './service';
import { Objectives, type ObjectiveHost } from './objectives';
import { sleepFor, sleptBetween } from '../../../shared/asleep.fixture';
import { SleepWatch } from '../../../shared/awake-time';
import { ordinary, projectCheck, proposed, runCheck, deliverDraft } from './objective-project';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }); });
const assignment = { title: 'Read', assignment: 'Check the name', candidates: ['One', 'Two'], after: [], edit: false };
const accept = { decision: 'approve', reason: 'In scope' };
const finished = { result: 'Name checked', changes: [] };
const done = { complete: 'All checked' };
const options: GoalOptions = { objective: 'Check the source', edits: false, draft: false, maxCalls: 20, maxJobs: 4, maxTokens: 10000, accounts: [] };
function setup(replies: unknown[]) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-goal-')));
  roots.push(root);
  const directory = path.join(root, 'project'); fs.mkdirSync(directory);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, windowsHide: true });
  git('init', '-q'); git('config', 'core.autocrlf', 'false'); fs.writeFileSync(path.join(directory, 'file.ts'), 'old\n');
  git('add', 'file.ts'); git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Start');
  const trees = new WorktreeService(root, () => false);
  const accounts = ['Backup', 'Other'].map(name => ({ name, provider: 'codex', id: randomUUID() }));
  const bots = ['Lead', 'One', 'Two'].map(name => ({ id: randomUUID(), name, title: name, instructions: '', permissions: 'edits',
    folder: { kind: 'project', directory }, engine: { engine: 'codex', model: 'test' }, budgets: { minutesPerRun: 3 } } as Bot));
  const team = { id: randomUUID(), directory, bots, lead: bots[0].id, busy: new Set<string>(), paused: false };
  const calls: { bot: string; profile?: string | null; text: string }[] = [];
  const alerts: string[] = []; const runs: string[] = [];
  const objectives: ObjectiveHost = {
    confirm: async () => true, accounts: () => accounts, occupied: () => 0,
    tree: async folder => await trees.execute({ action: 'worktree-create', directory: folder }, undefined, true) as NonNullable<ObjectiveJob['tree']>,
    owns: (folder, tree) => trees.list().some(t => t.id === tree.id && path.resolve(t.repository) === folder),
    diagnostics: async () => ({ resources: [], stalls: [], holds: [] }),
  };
  const host = {
    objectives, ready: () => true, held: () => null, settled: () => true as boolean, slept: (_since: number) => 0,
    prepare: async (bot, _args, text, profile) => {
      calls.push({ bot: bot.name, profile, text });
      return { file: 'fixture', env: {}, stdin: text, args: [], cwd: directory };
    },
    run: (spawn) => {
      runs.push(spawn.cwd);
      const value = replies.shift();
      const output = value === 'quota' ? JSON.stringify({ type: 'error', message: 'rate limit' }) :
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(value) } }) + '\n' +
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 15, output_tokens: 12 } });
      return { stop: () => {}, done: Promise.resolve({ output, timedOut: value === 'timeout', exitCode: value === 'quota' ? 1 : 0, stderr: '' }) };
    },
  } satisfies Partial<BotHost>;
  const open = () => new Objectives(root, host, { team: () => team, queue: () => [], profile: () => null, names: bots => teamNames(bots),
    reserve: () => true, post: () => {}, alert: (_b, text) => alerts.push(text) });
  const ops = open();
  const start = async (change = {}) => (await ops.execute({ action: 'bot-ops-start', directory, options: { ...options, ...change } })).goal!;
  const read = async (service = ops) => (await service.execute({ action: 'bot-ops', directory })).goal!;
  const wait = async (service = ops) => {
    for (let i = 0; i < 1000 && service.running; i++) await new Promise(r => setTimeout(r, 30));
    const g = await read(service); expect(g.state, g.status).not.toBe('running'); return g;
  };
  return { host, ops, team, directory, git, runs, start, wait, read, calls, alerts, accounts, objectives, open, root };
}

it('has a bot that works in a copy of the project edit in the objective’s own worktree, never in its own folder, and tells two of one name apart', async () => {
  const f = setup([{ jobs: [{ ...assignment, candidates: ['One (project-copy)'], edit: true }] }, { check: { kind: 'read', path: 'file.ts' }, reason: 'Check text' }, accept,
    { result: 'Renamed', changes: [{ path: 'file.ts', before: 'old', after: 'new' }] }, accept, done]);
  const copy = path.join(f.root, 'project-copy'); f.git('worktree', 'add', '-q', '-b', 'copy', copy);
  Object.assign(f.team.bots[2], { name: 'One', folder: { kind: 'project', directory: copy }, teamDirectory: f.directory });
  await f.start({ edits: true }); const g = await f.wait();
  expect(g.state, g.status).toBe('done'); expect(g.jobs[0].worker).toBe(f.team.bots[2].id);
  expect(f.calls[0].text).toContain('One (project-copy)');
  const tree = g.jobs[0].tree!.directory; expect(tree).not.toBe(copy);
  expect(fs.readFileSync(path.join(tree, 'file.ts'), 'utf8')).toBe('new\n');
  for (const folder of [copy, f.directory]) expect(fs.readFileSync(path.join(folder, 'file.ts'), 'utf8')).toBe('old\n');
  expect(f.runs.some((cwd) => cwd.startsWith(copy))).toBe(false);
}, 30000);

it('rejects shell, linked files, hidden data, traversal and duplicate patches', async () => {
  const { directory } = setup([]);
  for (const name of ['../main.ts', 'C:/secret.md', '.env', 'a/.git/b.ts', 'password.txt', 'src/token.ts', 'NUL.txt', 'a.ts:more.ts', 'scripts/build.ts']) expect(ordinary(name)).toBe(false);
  expect(projectCheck.safeParse({ kind: 'status', command: 'anything' }).success).toBe(false);
  const edit = { path: 'file.ts', before: 'old', after: 'new' };
  expect(() => proposed(directory, [edit, edit])).toThrow();
  fs.linkSync(path.join(directory, 'file.ts'), path.join(directory, 'link.ts'));
  await expect(runCheck(directory, { kind: 'read', path: 'link.ts' })).rejects.toThrow();
});

it('balances dependent jobs, retries a timeout on another candidate and passes completed evidence', async () => {
  const f = setup([{ jobs: [assignment, { ...assignment, assignment: 'Summarize', after: [1] }] }, 'timeout', finished, accept, finished, accept, done]);
  await f.start(); const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  expect(f.calls.map(c => c.bot)).toEqual(['Lead', 'One', 'Two', 'Lead', 'One', 'Lead', 'Lead']);
  expect(f.calls[4].text).toContain(finished.result);
  expect(g.tokens).toBe(7 * 27); expect(g.jobs[0]).not.toHaveProperty('evidence');
}, 30000);

it('uses only approved fallback profiles and skips a busy specialist', async () => {
  const f = setup(['quota', { jobs: [assignment] }, finished, accept, done]);
  f.team.busy.add(f.team.bots[1].id);
  await f.start({ accounts: [f.accounts[0].id] }); const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  expect(f.calls[2].bot).toBe('Two');
  expect(f.calls.map(c => c.profile)).toEqual([null, f.accounts[0].id, null, f.accounts[0].id, f.accounts[0].id]);
}, 30000);

it('performs a reviewed edit only on a dedicated branch and refuses unapproved draft delivery', async () => {
  const f = setup([{ jobs: [{ ...assignment, edit: true }] }, { check: { kind: 'read', path: 'file.ts' }, reason: 'Check text' }, accept,
    { result: 'Renamed', changes: [{ path: 'file.ts', before: 'old', after: 'new' }] }, accept, done]);
  await f.start({ edits: true }); const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  const job = g.jobs[0]; expect(fs.readFileSync(path.join(job.tree!.directory, 'file.ts'), 'utf8').trim()).toBe('new');
  expect(fs.readFileSync(path.join(f.directory, 'file.ts'), 'utf8')).toBe('old\n');
  await expect(deliverDraft(g as Objective, job as ObjectiveJob, [], () => {})).rejects.toThrow(/explicit approval/);
}, 30000);

it('restores queued jobs after restart and blocks once on an owner decision', async () => {
  const f = setup([{ jobs: [assignment] }, finished, { decision: 'defer', reason: 'Needs input' }]);
  f.team.busy.add(f.team.bots[1].id); f.team.busy.add(f.team.bots[2].id);
  await f.start();
  for (let i = 0; i < 200 && !(await f.read()).jobs.length; i++) await new Promise(r => setTimeout(r, 30));
  expect((await f.read()).jobs).toHaveLength(1);
  f.ops.close(); f.team.busy.clear();
  const next = f.open(); next.start([f.team]); next.tick(); const g = await f.wait(next);
  expect(g.state).toBe('blocked'); expect(g.status).toContain('Needs input');
  next.tick(); expect(f.alerts).toHaveLength(1); expect(f.calls).toHaveLength(3);
}, 30000);

it('takes up one that waits for its quota only once the computer stays awake, and goes on with one under way in a brief wake', async () => {
  const going = setup([{ jobs: [assignment] }, finished, accept, done]); going.host.settled = () => false; await going.start(); expect((await going.wait()).state).toBe('done');
  const f = setup(['quota', { jobs: [assignment] }, finished, accept, done]); const steps = (f.ops as unknown as { active: Map<string, unknown> }).active; await f.start(); for (let i = 0; i < 200 && !((await f.read()).retryAt && !steps.size); i++) await new Promise(r => setTimeout(r, 30));
  const at = Date.now() + 16 * 60_000; vi.spyOn(Date, 'now').mockImplementation(() => at); f.host.settled = () => false; f.ops.tick(); expect(steps.size).toBe(0); expect(f.calls).toHaveLength(1);
  f.host.settled = () => true; f.ops.tick(); expect((await f.wait()).state).toBe('done'); expect(f.calls).toHaveLength(5);
}, 30000);

it('does not proceed past declined confirmation, quotas, cycles or call limits', async () => {
  const f = setup(['quota']); f.objectives.confirm = async () => false;
  await expect(f.start()).rejects.toThrow(); expect(f.calls).toHaveLength(0);
  f.objectives.confirm = async () => true;
  const g = await f.start();
  for (let i = 0; i < 200 && !(await f.read()).retryAt; i++) await new Promise(r => setTimeout(r, 30));
  expect((await f.read()).retryAt).toBeGreaterThan(Date.now()); f.ops.tick(); expect(f.calls).toHaveLength(1);
  await f.ops.execute({ action: 'bot-ops-control', id: g.id, directory: f.directory, command: 'pause' });
  expect((await f.wait()).state).toBe('paused');
  const cycle = setup([{ jobs: [{ ...assignment, after: [1] }] }]);
  await cycle.start(); expect((await cycle.wait()).state).toBe('blocked');
  const budget = setup([{ jobs: [assignment] }, finished, accept, { jobs: [{ ...assignment, assignment: 'More' }] }]);
  await budget.start({ maxCalls: 4 }); expect((await budget.wait()).state).toBe('blocked'); expect(budget.calls).toHaveLength(4);
}, 30000);

it.each(['separate', 'docker'])('commits the reviewed %s tree and requests a create-only branch and draft, with network calls intercepted', async mode => {
  if (mode === 'docker') docker([true]);
  const f = setup([{ jobs: [{ ...assignment, edit: true }] }, { result: 'Added file', changes: [{ path: 'new.ts', before: '', after: 'hello\n' }] }, accept, done, accept]);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: f.directory, windowsHide: true, encoding: 'utf8' }).trim();
  git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com');
  const base = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', 'https://github.com/example/trace-fixture.git');
  const real = delivery.deliveryCommand;
  const outgoing: string[][] = [];
  vi.spyOn(delivery, 'deliveryCommand').mockImplementation(async (cwd, tool, args, timeout) => {
    if (tool === 'gh') { outgoing.push(args); return Buffer.from('https://github.com/example/trace-fixture/pull/2'); }
    if (args.includes('push')) { outgoing.push(args); return Buffer.from(''); }
    if (args.includes('ls-remote')) return Buffer.from(args.includes('--get-url') ? 'https://github.com/example/trace-fixture.git' : base + '\tHEAD');
    return real(cwd, tool, args, timeout);
  });
  await f.start({ edits: true, draft: true, mode }); const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  const branch = g.jobs[0].tree!.branch;
  if (mode === 'docker') expect(git('rev-parse', branch + '^{tree}')).toBe(g.verification?.at(-1)?.tree);
  expect(git('show', branch + ':new.ts')).toBe('hello');
  expect(git('rev-parse', 'HEAD')).toBe(base);
  expect(outgoing).toHaveLength(2);
  expect(outgoing[0]).toContain('--force-with-lease=refs/heads/' + branch + ':');
  expect(outgoing[1].slice(0, 7)).toEqual(['pr', 'create', '--repo', 'github.com/example/trace-fixture', '--head', branch, '--draft']);
  expect(g.jobs[0].link).toContain('/pull/2');
}, 45000);

const add = { result: 'Added', changes: [{ path: 'added.ts', before: '', after: 'one\n' }] };
const readAdded = { check: { kind: 'read', path: 'added.ts' }, reason: 'Check the first edit' };
const revise = { result: 'Revised', changes: [{ path: 'added.ts', before: 'one', after: 'two' }] };
const writer = { ...assignment, edit: true };
function docker(passes: boolean[]) {
  vi.spyOn(checks, 'dockerEndpoint').mockResolvedValue('unix:///test.sock');
  vi.spyOn(checks, 'requireImage').mockResolvedValue();
  return vi.spyOn(checks, 'dockerCheck').mockImplementation(async (_, tree) => ({
    tree, at: Date.now(), duration: 5, passed: passes.shift() ?? false, summary: 'fixture check',
  }));
}

it('reviews sandbox exports before staging and charges the worker budget', async () => {
  const check = docker([]);
  const sandbox = vi.spyOn(worker, 'runSandbox').mockImplementation(async (_, endpoint, edit, signal, decide) => {
    expect(endpoint).toBe('unix:///test.sock'); expect(edit).toBe(true); expect(signal.aborted).toBe(false);
    expect(await decide('file.ts', '')).toEqual({ command: 'cat file.ts' });
    expect(await decide('file.ts', 'old')).toEqual({ result: 'Added', files: ['added.ts'] });
    return add;
  });
  const f = setup([{ jobs: [writer] }, { command: 'cat file.ts' }, { result: 'Added', files: ['added.ts'] }, accept, done, accept]);
  await expect(f.start({ mode: 'sandbox', edits: true, network: true })).rejects.toThrow();
  await f.start({ mode: 'sandbox', edits: true });
  const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  expect(g.jobs[0].review).toBe(accept.reason);
  expect(g.calls).toBe(6); expect(g.finalReview?.approved).toBe(true);
  expect(sandbox).toHaveBeenCalledOnce(); expect(check).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(f.directory, 'added.ts'))).toBe(false);
  expect(fs.existsSync(path.join(g.jobs[0].tree!.directory, 'added.ts'))).toBe(true);
}, 45000);

it('discards sandbox edits when the lead defers and leaves the worktree unchanged', async () => {
  docker([]);
  vi.spyOn(worker, 'runSandbox').mockResolvedValue(add);
  const f = setup([{ jobs: [writer] }, { decision: 'defer', reason: 'Needs owner review' }]);
  await f.start({ mode: 'sandbox', edits: true }); const g = await f.wait();
  expect(g.state).toBe('blocked'); expect(g.status).toContain('Needs owner review');
  expect(fs.existsSync(path.join(g.jobs[0].tree!.directory, 'added.ts'))).toBe(false);
}, 30000);

it('blocks without falling back to host operations on sandbox failure', async () => {
  docker([]);
  vi.spyOn(worker, 'runSandbox').mockRejectedValue(new Error('Docker unavailable'));
  const f = setup([{ jobs: [writer] }]);
  await f.start({ mode: 'sandbox', edits: true }); const g = await f.wait();
  expect(g.state).toBe('blocked'); expect(f.calls).toHaveLength(1);
  expect(g.snapshot).toBeUndefined();
}, 30000);

it('stacks reviewed edits, retains the original checkout and archives redacted reports across restart', async () => {
  const f = setup([{ jobs: [writer, { ...writer, assignment: 'Revise the addition', after: [1] }] }, add, accept, readAdded, accept, revise, accept, done, accept,
    { jobs: [assignment] }, finished, accept, done]);
  await f.start({ edits: true, mode: 'combined' });
  const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  expect(g.jobs[0].tree).toEqual(g.jobs[1].tree);
  expect(g.jobs[1]).toMatchObject({ files: ['added.ts'], checks: ['read added.ts'], review: accept.reason });
  expect(fs.readFileSync(path.join(g.jobs[0].tree!.directory, 'added.ts'), 'utf8')).toBe('two\n');
  expect(fs.existsSync(path.join(f.directory, 'added.ts'))).toBe(false);
  await f.start(); await f.wait();
  const page = await f.open().execute({ action: 'bot-ops', directory: f.directory, history: 0 });
  expect(page.history).toMatchObject({ count: 1, run: { id: g.id, snapshot: g.snapshot, finished: g.finished } });
  expect(page.history!.run!.jobs[1]).not.toHaveProperty('evidence');
  expect(page.history!.run).not.toHaveProperty('roster');
}, 45000);

it('requires fresh Docker success on the repaired revision and charges the extra job to the budget', async () => {
  const run = docker([false, true]);
  const f = setup([{ jobs: [writer] }, add, accept, done, readAdded, accept, revise, accept, done, accept]);
  await f.start({ mode: 'docker', edits: true, repairs: 1 });
  const g = await f.wait();
  expect(g.state, g.status).toBe('done'); expect(g.fixes).toBe(1);
  expect(g.verification?.map(c => c.passed)).toEqual([false, true]);
  expect(g.verification?.[0].tree).not.toBe(g.snapshot);
  expect(g.verification?.[1].tree).toBe(g.snapshot); expect(run).toHaveBeenCalledTimes(2);
  expect(g.jobs).toHaveLength(2); expect(g.calls).toBe(10); expect(g.finalReview).toMatchObject({ approved: true, tree: g.snapshot });
}, 45000);

it('blocks on failed checks at the repair limit and refuses unsafe settings before launching', async () => {
  docker([false]);
  const f = setup([{ jobs: [writer] }, add, accept, done]);
  await expect(f.start({ network: true })).rejects.toThrow();
  await expect(f.start({ mode: 'remote', edits: false })).rejects.toThrow();
  await expect(f.start({ mode: 'docker', edits: true, repairs: 4 })).rejects.toThrow();
  await expect(f.start({ mode: 'docker', edits: true, endpoint: 'ssh://other' })).rejects.toThrow();
  expect(f.calls).toHaveLength(0);
  await f.start({ mode: 'docker', edits: true, repairs: 0 });
  const g = await f.wait(); expect(g.state).toBe('blocked'); expect(g.status).toContain('Docker checks failed');
  expect(g.jobs[0].link).toBeUndefined();
}, 30000);

it('refuses unrelated index edits made during verification', async () => {
  docker([]).mockImplementation(async (dir, tree) => {
    fs.writeFileSync(path.join(dir, 'file.ts'), 'unreviewed');
    execFileSync('git', ['add', 'file.ts'], { cwd: dir, windowsHide: true });
    return { tree, at: Date.now(), duration: 2, passed: true, summary: 'Passed' };
  });
  const f = setup([{ jobs: [writer] }, add, accept, done]);
  await f.start({ mode: 'docker', edits: true });
  const g = await f.wait(); expect(g.state).toBe('blocked'); expect(g.status).toContain('outside this objective');
}, 30000);

it('stores team workflow profiles without privileges and rejects unpriced budgeted runs', async () => {
  const f = setup([{ jobs: [assignment] }]);
  const settings = { edits: true, mode: 'docker', maxJobs: 3, maxTokens: 12000, maxCalls: 10, repairs: 1 };
  const req = { action: 'bot-ops-profile', directory: f.directory, name: 'Test', settings };
  await f.ops.execute(req);
  expect((await f.open().execute({ action: 'bot-ops', directory: f.directory })).presets).toEqual([{ name: 'Test', settings }]);
  for (const key of ['network', 'draft', 'accounts', 'endpoint']) await expect(f.ops.execute({ ...req, settings: { ...settings, [key]: true } })).rejects.toThrow();
  expect((await f.ops.execute({ ...req, settings: null })).presets).toEqual([]);
  await f.start({ maxUsd: 2 });
  const g = await f.wait(); expect(g.state).toBe('blocked'); expect(g.status).toContain('priced');
});

it('blocks a combined run when the independent final review declines it', async () => {
  const f = setup([{ jobs: [writer] }, add, accept, done, { decision: 'decline', reason: 'Tests missing' }]);
  await f.start({ mode: 'combined', edits: true }); const g = await f.wait();
  expect(g.state).toBe('blocked'); expect(g.status).toContain('Tests missing'); expect(g.finalReview?.approved).toBe(false);
  expect(f.calls.at(-1)?.text).toContain('diff --git');
}, 30000);

/** An objective of 5 minutes whose first call does not end until it is stopped, on fake timers; `sleep` is the computer's, which the host then tells of. */
async function timed(more: ('setInterval' | 'clearInterval')[] = []) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', ...more] });
  const f = setup([]); let begun = 0; let release = () => {};
  f.host.run = () => { begun++; let end!: (value: { output: string; timedOut: boolean; exitCode: number; stderr: string }) => void; const done = new Promise<Parameters<typeof end>[0]>((resolve) => { end = resolve; });
    release = () => end({ output: '', timedOut: false, exitCode: 1, stderr: '' }); return { stop: release, done }; };
  // Git runs for real before a call, however slow the machine: a time that is not faked bounds the wait, not a number of turns.
  const until = async (check: () => boolean) => { const end = performance.now() + 20_000; while (!check() && performance.now() < end) await new Promise((r) => setImmediate(r)); };
  const idle = async (service = f.ops) => { await until(() => !service.seats); expect(service.seats).toBe(0); };
  const calling = async (count: number) => { await until(() => begun >= count); expect(begun).toBe(count); };
  // Told before the timers that come due as it wakes, as SleepWatch looks at the clock when it is asked.
  const sleep = (ms: number) => { const before = f.host.slept; const gap = sleptBetween(Date.now(), Date.now() + ms); f.host.slept = (since) => before(since) + gap(since); sleepFor(ms); };
  const goal = await f.start({ minutes: 5 }); await calling(1);
  const control = (command: 'pause' | 'resume', service = f.ops) => service.execute({ action: 'bot-ops-control', directory: f.directory, id: goal.id, command });
  return { ...f, goal, idle, calling, sleep, control, release: () => release() };
}
const MINUTE = 60_000; /** Several waits on Git, each up to 20 seconds on a slow machine. */ const SLOW = 90_000;

it('leaves the computer’s sleep out of an objective’s Minutes, and ends it after them awake', async () => {
  try {
    const f = await timed();
    await vi.advanceTimersByTimeAsync(MINUTE); f.sleep(120 * MINUTE);
    await vi.advanceTimersByTimeAsync(3 * MINUTE); f.ops.tick();
    expect((await f.read()).state).toBe('running');
    await vi.advanceTimersByTimeAsync(MINUTE + 5_000);
    const ended = await f.read(); expect(ended.state).toBe('blocked'); expect(ended.status).toContain('Time limit reached'); await f.idle();
  } finally { vi.useRealTimers(); }
}, SLOW);

it('counts a pause in an objective’s Minutes, but not the sleep in it', async () => {
  try {
    const f = await timed();
    await f.control('pause'); await f.idle(); f.sleep(120 * MINUTE);
    expect(f.ops.progress(f.team.id)?.canResume).toBe(true);
    await f.control('resume'); await f.calling(2);
    await f.control('pause'); await f.idle(); await vi.advanceTimersByTimeAsync(6 * MINUTE);
    expect(f.ops.progress(f.team.id)?.canResume).toBe(false);
    await expect(f.control('resume')).rejects.toThrow('Time limit reached');
  } finally { vi.useRealTimers(); }
}, SLOW);

it('keeps an objective’s sleep for the next Trace, which knows only its own, and counts none twice', async () => {
  try {
    const f = await timed();
    await f.control('pause'); await f.idle(); f.sleep(60 * MINUTE);
    // Nothing was saved since it slept but by closing. A blocked one can be resumed too.
    f.ops.close(); f.host.slept = () => 0;
    const second = f.open(); second.start([f.team]);
    expect(second.progress(f.team.id)?.canResume).toBe(true);
    f.sleep(60 * MINUTE); expect(second.progress(f.team.id)?.canResume).toBe(true);
    await f.control('resume', second); await f.calling(2); await f.control('pause', second); await f.idle(second);
    expect((await f.read(second)).slept).toBe(120 * MINUTE);
    second.close(); f.host.slept = () => 0;
    const third = f.open(); third.start([f.team]);
    expect((await f.read(third)).slept).toBe(120 * MINUTE); expect(third.progress(f.team.id)?.canResume).toBe(true);
    // Closed, a Trace sees no sleep: that time counts.
    third.close(); await vi.advanceTimersByTimeAsync(5 * MINUTE); const last = f.open(); last.start([f.team]); expect(last.progress(f.team.id)?.canResume).toBe(false);
    await expect(f.control('resume', last)).rejects.toThrow('Time limit reached');
  } finally { vi.useRealTimers(); }
}, SLOW);

it('does not end an objective early after many brief wakes', async () => {
  try {
    const f = await timed();
    // Each wake takes up to 5 seconds of the timer: 70 of them more than the 5 minutes.
    for (let i = 0; i < 70; i++) { await vi.advanceTimersByTimeAsync(100); f.sleep(16 * MINUTE); }
    expect((await f.read()).state).toBe('running');
    await vi.advanceTimersByTimeAsync(4 * MINUTE); expect((await f.read()).state).toBe('running');
    await vi.advanceTimersByTimeAsync(MINUTE + 5_000); expect((await f.read()).status).toContain('Time limit reached'); await f.idle();
  } finally { vi.useRealTimers(); }
}, SLOW);

it('goes on with a running objective after a restart, for the minutes awake it has left', async () => {
  try {
    const f = await timed();
    // Kept as it closes, not only once its call has ended: Trace is gone by then.
    f.sleep(60 * MINUTE); f.ops.close(); expect(JSON.parse(fs.readFileSync(path.join(f.root, `objective-${f.team.id}.json`), 'utf8')).slept).toBe(60 * MINUTE); await f.idle(); f.host.slept = () => 0;
    const next = f.open(); next.start([f.team]); next.tick(); await f.calling(2);
    expect(await f.read(next)).toMatchObject({ state: 'running', slept: 60 * MINUTE });
    await vi.advanceTimersByTimeAsync(5 * MINUTE + 5_000); expect((await f.read(next)).status).toContain('Time limit reached'); await f.idle(next);
  } finally { vi.useRealTimers(); }
}, SLOW);

it('keeps a blocked objective’s sleep as Trace closes, as it can be resumed', async () => {
  try {
    const f = await timed(); const lead = f.team.bots[0];
    lead.instructions = 'Changed'; f.release(); await f.idle(); expect((await f.read()).state).toBe('blocked'); lead.instructions = '';
    f.sleep(60 * MINUTE); f.ops.close(); f.host.slept = () => 0;
    const next = f.open(); next.start([f.team]);
    await f.control('resume', next); await f.calling(2); expect((await f.read(next)).state).toBe('running');
    await f.control('pause', next); await f.idle(next);
  } finally { vi.useRealTimers(); }
}, SLOW);

it('keeps a paused objective’s sleep though Trace never closes, and only the true sleep once a clock set ahead is set right', async () => {
  try {
    const f = await timed(); await f.control('pause'); await f.idle(); const kept = () => JSON.parse(fs.readFileSync(path.join(f.root, `objective-${f.team.id}.json`), 'utf8')).slept;
    f.sleep(24 * 60 * MINUTE); f.ops.tick(); expect(kept()).toBe(24 * 60 * MINUTE);
    f.host.slept = () => 5 * MINUTE; f.ops.tick(); expect(kept()).toBe(5 * MINUTE); f.host.slept = () => 0; f.ops.close(); expect(kept() ?? 0).toBe(0);
  } finally { vi.useRealTimers(); }
}, SLOW);

it('leaves out what the real SleepWatch saw, and keeps it once awake though Trace never closes', async () => {
  try {
    const f = await timed(['setInterval', 'clearInterval']); const watch = new SleepWatch().start(); f.host.slept = (since) => watch.slept(since);
    await vi.advanceTimersByTimeAsync(MINUTE); sleepFor(120 * MINUTE); await vi.advanceTimersByTimeAsync(3 * MINUTE);
    f.ops.tick(); const saved = JSON.parse(fs.readFileSync(path.join(f.root, `objective-${f.team.id}.json`), 'utf8')); expect(saved.state).toBe('running'); expect(Math.abs(saved.slept - 120 * MINUTE)).toBeLessThanOrEqual(5_000);
    await vi.advanceTimersByTimeAsync(MINUTE + 10_000); expect((await f.read()).status).toContain('Time limit reached'); await f.idle(); watch.stop();
  } finally { vi.useRealTimers(); }
}, SLOW);
