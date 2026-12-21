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
  const alerts: string[] = [];
  const objectives: ObjectiveHost = {
    confirm: async () => true, accounts: () => accounts, occupied: () => 0,
    tree: async folder => await trees.execute({ action: 'worktree-create', directory: folder }, undefined, true) as NonNullable<ObjectiveJob['tree']>,
    owns: (folder, tree) => trees.list().some(t => t.id === tree.id && path.resolve(t.repository) === folder),
    diagnostics: async () => ({ resources: [], stalls: [], holds: [] }),
  };
  const host = {
    objectives, ready: () => true, held: () => null,
    prepare: async (bot, _args, text, profile) => {
      calls.push({ bot: bot.name, profile, text });
      return { file: 'fixture', env: {}, stdin: text, args: [], cwd: directory };
    },
    run: () => {
      const value = replies.shift();
      const output = value === 'quota' ? JSON.stringify({ type: 'error', message: 'rate limit' }) :
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(value) } }) + '\n' +
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 15, output_tokens: 12 } });
      return { stop: () => {}, done: Promise.resolve({ output, timedOut: value === 'timeout', exitCode: value === 'quota' ? 1 : 0, stderr: '' }) };
    },
  } satisfies Partial<BotHost>;
  const open = () => new Objectives(root, host, { team: () => team, queue: () => [], profile: () => null,
    reserve: () => true, post: () => {}, alert: (_b, text) => alerts.push(text) });
  const ops = open();
  const start = async (change = {}) => (await ops.execute({ action: 'bot-ops-start', directory, options: { ...options, ...change } })).goal!;
  const read = async (service = ops) => (await service.execute({ action: 'bot-ops', directory })).goal!;
  const wait = async (service = ops) => {
    for (let i = 0; i < 500 && service.running; i++) await new Promise(r => setTimeout(r, 30));
    const g = await read(service); expect(g.state, g.status).not.toBe('running'); return g;
  };
  return { ops, team, directory, start, wait, read, calls, alerts, accounts, objectives, open, root };
}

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

it('commits a verified tree and requests a create-only branch and draft, with network calls intercepted', async () => {
  const f = setup([{ jobs: [{ ...assignment, edit: true }] }, { result: 'Added file', changes: [{ path: 'new.ts', before: '', after: 'hello\n' }] }, accept, done]);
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
  await f.start({ edits: true, draft: true }); const g = await f.wait();
  expect(g.state, g.status).toBe('done');
  const branch = g.jobs[0].tree!.branch;
  expect(git('show', branch + ':new.ts')).toBe('hello');
  expect(git('rev-parse', 'HEAD')).toBe(base);
  expect(outgoing).toHaveLength(2);
  expect(outgoing[0]).toContain('--force-with-lease=refs/heads/' + branch + ':');
  expect(outgoing[1].slice(0, 7)).toEqual(['pr', 'create', '--repo', 'github.com/example/trace-fixture', '--head', branch, '--draft']);
  expect(g.jobs[0].link).toContain('/pull/2');
}, 45000);
