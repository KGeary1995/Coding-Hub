const { execFileSync } = require('node:child_process');

/**
 * Quits a Trace a smoke test started, through Trace's own Quit (before-quit and its clean-up), and waits until its
 * process is gone: Playwright's app.close() never returns once the background runner is on. A Trace that has not gone
 * within `timeout` is not left behind (it, and the stand-in CLIs it started, would keep their ports and files for the
 * next test): its process tree is stopped, and this throws, so the test FAILS instead of printing PASS over it.
 */
const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** Stops a process and everything it started: taskkill's tree on Windows, the process group (else the process) elsewhere. Never throws. */
function stopTree(pid) {
  try { if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); else { try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); } } }
  catch { /* Gone meanwhile, or not ours to stop: the error below still says it did not quit. */ }
}
async function quitTrace(app, { timeout = 30_000, alive = isAlive, stop = stopTree, sleep = sleepFor } = {}) {
  const pid = await app.evaluate(() => process.pid); app.process().removeAllListeners();
  await app.evaluate(({ app: electron }) => { setTimeout(() => electron.quit(), 50); }).catch(() => {});
  for (let waited = 0; waited < timeout && alive(pid); waited += 100) await sleep(100);
  if (!alive(pid)) return;
  stop(pid);
  throw new Error(`Trace (pid ${pid}) did not quit within ${Math.round(timeout / 1000)} seconds. Its process tree was stopped, so nothing of it is left running.`);
}

/**
 * Closes a Trace at the end of a test, also after a failure, when it may be asking about a running channel or a draft and
 * app.close() then never returns: GitHub's Windows machine waited out its whole 12 minutes so (Dec 28 2026), and the
 * test's own error, printed after this, was never seen. Past `timeout` its process tree is stopped. Whether it closed by itself.
 * One the test closed already has no process to ask for (Playwright throws), and nothing left to close.
 */
async function closeOrStop(app, { timeout = 30_000, stop = stopTree } = {}) {
  if (!app) return true; let pid; let timer; try { ({ pid } = app.process()); } catch { return true; }
  const closed = await Promise.race([app.close().then(() => true, () => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeout); })]);
  clearTimeout(timer); if (!closed) { console.error(`Trace (pid ${pid}) did not close within ${Math.round(timeout / 1000)} seconds, so it was stopped.`); stop(pid); }
  return closed;
}

module.exports = { quitTrace, stopTree, closeOrStop };
