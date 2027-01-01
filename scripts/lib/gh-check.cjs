const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
/**
 * Runs what the started Trace wrote to hold its bots' routines to their repositories on GitHub (electron/services/bots/gh-check.ts),
 * as Claude Code starts a hook: Trace's own program, its built script, a request on stdin. The unit tests call the function; only
 * this shows that the launcher, the script's place in the build or the package, and its reading of stdin work on this system.
 */
exports.checkGh = (storage) => {
  const windows = process.platform === 'win32'; const file = path.join(storage, 'bots', 'bin', windows ? 'gh-check.cmd' : 'gh-check');
  const [command, args] = windows ? [path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', file]] : [file, []];
  const word = Buffer.from(JSON.stringify({ rules: ['Bash(gh pr view:*)'], repos: ['app/web'], folder: storage })).toString('base64url');
  const ask = (line, cwd = storage) => { const ran = spawnSync(command, [...args, word], { input: JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command: line } }), encoding: 'utf8', timeout: 20_000 }); assert.equal(ran.status, 0, `the gh check ran: ${ran.error ?? ran.stderr}`); return ran.stdout; };
  for (const line of ['gh pr view 12', 'gh pr view 12 -R app/web']) assert.equal(JSON.parse(ask(line)).hookSpecificOutput.permissionDecision, 'allow', line);
  for (const line of ['gh pr view 12 -R app/private', 'gh pr merge 12']) assert.equal(ask(line), '', line);
  assert.equal(ask('gh pr view 12', path.join(storage, 'bots')), '', 'in another folder than the run’s');
  console.log('PASS: the gh check of bots’ routines runs as Trace wrote it.');
};
