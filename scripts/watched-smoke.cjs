const { spawn } = require('node:child_process');
const { closeSync, mkdtempSync, openSync, readSync, fstatSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Runs a smoke test on GitHub's Windows machine and tells GitHub how far it is while it runs (a commit status, every
 * 20 seconds). Three times (Dec 26 and 27 2026) the machine stopped answering during the desktop smoke, not even to a
 * cancel: the log is kept on that machine until the job ends, so it went with it, and the smoke's own time limit never
 * came. The last status says what the test was doing (Playwright's own log of its actions) and how much memory was left.
 * Read it with `gh api repos/<owner>/<repo>/commits/<sha>/statuses`.
 */
const EVERY = 20_000;
/** GitHub's limit for a status's words. */
const LIMIT = 140;

/** The last whole line of a file still being written ('' when there is none): its last 4 KB are enough. */
function lastLine(file) {
  let handle; try { handle = openSync(file, 'r'); } catch { return ''; }
  try { const size = fstatSync(handle).size; const bytes = Buffer.alloc(Math.min(size, 4096)); readSync(handle, bytes, 0, bytes.length, size - bytes.length); return bytes.toString('utf8').split('\n').slice(0, -1).filter((line) => line.trim()).at(-1)?.trim() ?? ''; }
  finally { closeSync(handle); }
}
/** What the status says: time, free memory, and the last action without Playwright's own prefix, cut to fit. */
function progress({ seconds, freeMb, action }) {
  const said = `${seconds} s, ${freeMb} MB free: ${action.replace(/^\S+T\S+Z\s+/, '').replace(/^pw:api\s+/, '') || 'starting'}`; return said.length > LIMIT ? said.slice(0, LIMIT - 1) + '…' : said;
}
module.exports = { lastLine, progress, LIMIT };

if (require.main === module) {
  const name = process.argv[2]; if (!/^[a-z-]+$/.test(name ?? '')) throw new Error('Usage: node scripts/watched-smoke.cjs <smoke>');
  // The token stays here: the test and the app it starts never get it.
  const { GH_TOKEN: token, ...env } = process.env; const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, GITHUB_SHA: sha } = env;
  const folder = mkdtempSync(path.join(os.tmpdir(), 'watched-smoke-')); const file = path.join(folder, 'actions.log'); const began = Date.now();
  const child = spawn(process.execPath, [path.join(__dirname, `${name}-smoke.cjs`)], { stdio: 'inherit', env: { ...env, DEBUG: 'pw:api', DEBUG_FILE: file } });
  const tell = async (state, description) => {
    if (!token || !api || !repository || !sha) return;
    // Never the test's own result: a status that cannot be posted is let go.
    try { await fetch(`${api}/repos/${repository}/statuses/${sha}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, body: JSON.stringify({ state, context: `${name} smoke on Windows, progress`, description }), signal: AbortSignal.timeout(10_000) }); } catch { /* The next one may go. */ }
  };
  const now = () => progress({ seconds: Math.round((Date.now() - began) / 1000), freeMb: Math.round(os.freemem() / 1048576), action: lastLine(file) });
  const timer = setInterval(() => void tell('pending', now()), EVERY);
  child.on('error', (error) => { console.error(error); process.exitCode = 1; clearInterval(timer); });
  child.on('exit', async (code, signal) => {
    clearInterval(timer); process.exitCode = code ?? 1; if (signal) console.error(`${name}-smoke ended by ${signal}.`);
    if (process.exitCode) console.error(`The last action: ${lastLine(file)}`);
    await tell(process.exitCode ? 'failure' : 'success', process.exitCode ? now() : `Passed in ${Math.round((Date.now() - began) / 1000)} s.`); rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
}
