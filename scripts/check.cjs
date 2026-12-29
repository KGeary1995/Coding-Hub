#!/usr/bin/env node
// Everything CI's Linux job checks, on this computer (npm run check): run it on the exact commit before a merge, since a
// pull request by the repository's owner is not checked on GitHub (.github/workflows/ci.yml). Ends with lines for the pull request.
// The smoke tests open Trace's windows. --jobs=<n>: how many of them at once (3).
const { spawn, execFileSync } = require('node:child_process'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');

const root = path.resolve(__dirname, '..'); const relay = path.join(root, 'relay'); const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'; const python = process.platform === 'win32' ? 'python' : 'python3';
const jobs = Math.max(1, Number(process.argv.find((arg) => arg.startsWith('--jobs='))?.slice(7)) || 3); const LIMIT_MS = 10 * 60_000;
const smokes = ['desktop', 'design', 'profiles', 'workbench', 'enterprise', 'productivity', 'models-stability', 'remote', 'linked-bots', 'connector', 'table-seats', 'cloud', 'screen', 'phone-mac-screen', 'message-bots', 'runner-desktop', 'close-window'];
const node = (file) => [process.execPath, [`scripts/${file}.cjs`]]; const vitest = (index) => [process.execPath, ['node_modules/vitest/vitest.mjs', 'run', `--shard=${index}/3`, '--maxWorkers=2']];
/** Steps of one stage may run side by side; the next stage starts once all of them passed. The smokes reuse the build. */
const stages = [
  { at: 4, steps: [['build and types', npm, ['run', 'build']], ...[1, 2, 3].map((index) => [`units ${index}/3`, ...vitest(index)])] },
  { at: 4, steps: [['release paths', npm, ['run', 'test:release']], ['watch-and-listen skill', python, ['skills/watch-and-listen/tests/test_watch.py']], ['memory server', ...node('memory-smoke')], ['channel tools', ...node('channel-tools-smoke')], ['real PTY', ...node('run-pty-smoke')], ['background runner', ...node('runner-smoke')]] },
  { at: jobs, steps: smokes.map((name) => [`${name} smoke`, ...node(`${name}-smoke`)]) },
  { at: 1, steps: [['relay install', npm, ['ci'], relay], ['relay types', npm, ['run', 'typecheck'], relay], ['relay', npm, ['test'], relay], ['relay with Trace', npm, ['run', 'test:trace'], relay]] },
];

const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-check-')); const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; const results = [];
function run([name, command, args, cwd = root]) {
  return new Promise((resolve) => {
    const file = path.join(logs, name.replace(/[^a-z0-9]+/gi, '-') + '.txt'); const out = fs.openSync(file, 'w'); const start = Date.now();
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', out, out], shell: process.platform === 'win32' && command === npm, timeout: LIMIT_MS });
    child.on('error', (error) => fs.writeSync(out, String(error)));
    child.on('close', (code, signal) => {
      fs.closeSync(out); const text = fs.readFileSync(file, 'utf8').replace(/\u001b\[[0-9;]*m/g, ''); const seconds = Math.round((Date.now() - start) / 1000); const tests = /^\s*Tests\s+(.+?)(?: \(\d+\))?$/m.exec(text)?.[1] ?? ''; const skips = text.split('\n').filter((line) => /^SKIP\b/.test(line));
      results.push({ name, ok: code === 0, tests, skips }); console.log(`${code === 0 ? 'passed' : 'FAILED'}  ${name} (${seconds} s)${tests ? `: ${tests}` : ''}${signal ? `: stopped after ${LIMIT_MS / 60_000} minutes` : ''}`);
      if (code !== 0) console.log(text.trimEnd().split('\n').slice(-25).map((line) => '    ' + line).join('\n') + `\n    All of it: ${file}`);
      resolve(code === 0);
    });
  });
}
async function main() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); const commit = git('rev-parse', '--short', 'HEAD'); const dirty = Boolean(git('status', '--porcelain'));
  let ok = true; for (const { at, steps } of stages) { if (!ok) break; const waiting = [...steps]; await Promise.all(Array.from({ length: Math.min(at, steps.length) }, async () => { while (waiting.length) if (!await run(waiting.shift())) ok = false; })); }
  const passed = results.filter((item) => item.ok); const planned = stages.flatMap((stage) => stage.steps.map(([name]) => name)); const left = planned.filter((name) => !results.some((item) => item.name === name));
  console.log(`\nFor the pull request:\n\nChecked ${commit}${dirty ? ' with changes that are not committed' : ''} on ${process.platform === 'darwin' ? 'a Mac' : process.platform === 'win32' ? 'Windows' : process.platform} (\`npm run check\`).\n- Passed: ${passed.map((item) => item.name + (item.tests ? ` (${item.tests})` : '')).join(', ') || 'none'}`);
  for (const item of results.filter((each) => !each.ok)) console.log(`- FAILED: ${item.name}`); if (left.length) console.log(`- Not run: ${left.join(', ')}`);
  for (const item of results) for (const line of item.skips) console.log(`- Skipped in ${item.name}: ${line.replace(/^SKIP:?\s*/, '')}`);
  console.log('- Not covered here: Windows (label the pull request `windows`, or run Windows release candidate on the branch)'); if (ok) fs.rmSync(logs, { recursive: true, force: true }); process.exitCode = ok ? 0 : 1;
}
module.exports = { smokes, stages }; if (require.main === module) void main();
