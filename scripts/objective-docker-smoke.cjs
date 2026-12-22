/** Run after npm run build:host, with Docker Desktop and node:22-bookworm installed. Only fixture data leaves Git. */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dockerCheck, dockerEndpoint, requireImage } = require('../dist-electron/electron/services/bots/objective-checks.js');

const { randomUUID } = require('node:crypto');
const { Objectives } = require('../dist-electron/electron/services/bots/objectives.js');
const { WorktreeService } = require('../dist-electron/electron/services/repository/worktrees.js');

/** Stand-in Codex turns, real worktree and Docker. Only the repair makes the test pass. */
const remote = process.argv.includes('--remote');
async function objective(root) {
  const directory = path.join(root, 'app');
  fs.mkdirSync(directory);
  const git = (...args) => execFileSync('git', args, { cwd: directory, windowsHide: true, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js' } }));
  fs.writeFileSync(path.join(directory, 'test.js'), 'require("node:assert").equal(require("./answer"),42)');
  git('add', 'package.json', 'test.js');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Base');
  const trees = new WorktreeService(root, () => false);
  const bots = ['Lead', 'Writer'].map(name => ({ name, id: randomUUID(), title: name, instructions: '', engine: { engine: 'codex', model: 'test' },
    permissions: 'edits', folder: { kind: 'project', directory }, budgets: { minutesPerRun: 1 } }));
  const team = { id: randomUUID(), directory, lead: bots[0].id, bots, busy: new Set(), paused: false };
  const accept = { decision: 'approve', reason: 'Reviewed' }, finish = { complete: 'Complete' };
  const replies = [{ jobs: [{ title: 'Implement', assignment: 'Answer', candidates: ['Writer'], after: [], edit: true }] },
    { result: 'Added', changes: [{ path: 'answer.js', before: '', after: 'module.exports=41\n' }] }, accept, finish,
    { check: { kind: 'read', path: 'answer.js' }, reason: 'Inspect' }, accept,
    { result: 'Corrected', changes: [{ path: 'answer.js', before: '41', after: '42' }] }, accept, finish, accept];
  const ops = new Objectives(root, {
    ready: () => true, held: () => null, prepare: async () => ({}),
    objectives: {
      confirm: async () => true, accounts: () => [], occupied: () => 0,
      tree: folder => trees.execute({ action: 'worktree-create', directory: folder }, undefined, true),
      owns: (_, tree) => trees.list().some(t => t.id === tree.id && t.directory === tree.directory),
      diagnostics: async () => ({ resources: [], stalls: [], holds: [] }),
    },
    run: () => {
      const output = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(replies.shift()) } }) + '\n' +
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 10 } });
      return { stop() {}, done: Promise.resolve({ output, stderr: '', exitCode: 0, timedOut: false }) };
    },
  }, { team: () => team, profile: () => null, queue: () => [], reserve: () => true, post() {}, alert() {} });
  try {
    await ops.execute({ action: 'bot-ops-start', directory, options: { objective: 'Add the correct answer', edits: true, mode: remote ? 'remote' : 'docker',
      repairs: 1, minutes: 2, accounts: [], draft: false, maxJobs: 2, maxCalls: 10, maxTokens: 10000 } });
    while (ops.running) await new Promise(resolve => setTimeout(resolve, 100));
    const { goal } = await ops.execute({ action: 'bot-ops', directory });
    assert.equal(goal.state, 'done', goal.status);
    assert.deepEqual(goal.verification.map(c => c.passed), [false, true]);
    assert.equal(goal.finalReview.tree, goal.verification[1].tree);
    assert.equal(git('status', '--porcelain'), '');
    console.log('Objective repaired a failed Docker test and reviewed the passing tree. Original checkout clean.');
  } finally { ops.close(); }
}

async function run() {
  const endpoint = await dockerEndpoint(remote);
  await requireImage(endpoint);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-docker-test-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'node --check test.js', test: 'node test.js' } }));
    fs.writeFileSync(path.join(dir, 'test.js'), 'throw new Error("fixture failed")');
    git('add', 'package.json', 'test.js');
    const check = () => dockerCheck(dir, git('write-tree'), endpoint, remote, false, new AbortController().signal);
    const failed = await check();
    assert.equal(failed.passed, false);
    assert.match(failed.summary, /fixture failed/);
    fs.writeFileSync(path.join(dir, 'test.js'), `
      const assert = require('node:assert/strict');
      assert.equal(process.getuid(), 1000);
      assert.deepEqual(Object.keys(require('node:os').networkInterfaces()), ['lo']);
      assert.equal(require('node:fs').existsSync('local-only'), false);
      require('node:fs').writeFileSync('container-only', 'temporary');
    `);
    git('add', 'test.js');
    fs.writeFileSync(path.join(dir, 'local-only'), 'do not send');
    fs.writeFileSync(path.join(dir, 'test.js'), 'throw new Error("unstaged")');
    const passed = await check();
    assert.equal(passed.passed, true, passed.summary);
    assert.equal(fs.existsSync(path.join(dir, 'container-only')), false);
    console.log('Docker passed isolation, staged snapshot and failed-test checks.');
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-docker-run-')));
    try { await objective(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
