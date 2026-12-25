const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { openProject } = require('./lib/navigate.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { quitTrace } = require('./lib/quit.cjs');
// Closing the window with "Keep running when the window is closed" off (closingQuits, electron/quit-plan.ts). On Windows and
// Linux that is Trace's own quit: Trace ends, and the next one starts the channel that ran again by itself (1.32.0 to 1.74
// it did not). On a Mac Trace stays in the Dock, only the window's channels stop, and nothing starts by itself later; there
// Quit Trace is what starts them again. Only a channel with a conversation to go back to does, so it gets a request first.
const mac = process.platform === 'darwin'; const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const until = async (what, check, timeout = 20_000) => { for (let waited = 0; waited < timeout; waited += 100) { if (await check()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-close-window-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'project');
  await Promise.all([bin, project].map((folder) => fs.mkdir(folder)));
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  for (const engine of ['claude', 'codex']) {
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...(engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex').split('/'));
      await fs.mkdir(packageRoot, { recursive: true }); await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } }));
      await fs.writeFile(path.join(packageRoot, 'fixture.cjs'), fixture); await fs.writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await fs.writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  }
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_NO_RUNNER: '1', CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE; delete env.CODING_HUB_RUNNER;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const open = async () => { const app = await _electron.launch({ executablePath: require('electron'), args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(30_000); await page.waitForSelector('.tr-empty, .session-tile, .tr-new'); return { app, page, pid: await app.evaluate(() => process.pid) }; };
  const channel = (page) => page.locator('.session-tile').filter({ has: page.getByRole('status', { name: /^Channel 2 / }) }); const start = (page) => channel(page).getByRole('button', { name: 'Start channel', exact: true });
  /** Whether the stand-in CLI runs (its path holds this test's folder); Windows has no pgrep, and there Trace itself ends. */
  const cliRuns = () => spawnSync('pgrep', ['-f', path.join(bin, '')], { encoding: 'utf8' }).stdout.trim() !== '';
  /** The channel was given a request, and Trace knows the conversation it is in (what a start by itself needs). */
  const talk = async (page) => {
    await page.evaluate(() => { window.known = []; window.codingHub.onUsage((usage) => window.known.push(usage.conversationId)); });
    await channel(page).locator('.xterm-helper-textarea').focus(); await page.keyboard.type('first task'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.known.some(Boolean)); await wait(500);
  };
  const startedAgain = async (page) => { await channel(page).locator('.xterm-rows').filter({ hasText: 'RESUMING:' }).waitFor(); assert.equal(await start(page).count(), 0, 'the channel started again by itself, on its conversation'); };
  let app;
  try {
    let page; let pid; ({ app, page, pid } = await open());
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    await openProject(page); await start(page).click(); await channel(page).locator('.xterm-rows').filter({ hasText: 'READY' }).waitFor(); await talk(page);
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: { closeToTray: false } }))).ok, true);
    if (process.platform !== 'win32') assert.equal(cliRuns(), true, 'the channel runs before the window closes');
    // As the window's own close button does; Playwright's close would end the app from outside.
    app.process().removeAllListeners(); await app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50); });
    if (mac) {
      await until('the channel stops with its window', () => !cliRuns()); await until('the window is gone', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 0));
      assert.equal(alive(pid), true, 'Trace stays in the Dock'); await quitTrace(app);
    } else { await until('Trace ends with its window', () => !alive(pid), 40_000); if (process.platform !== 'win32') assert.equal(cliRuns(), false, 'nothing of the channel is left'); }
    app = null;

    ({ app, page, pid } = await open()); await channel(page).waitFor();
    if (mac) {
      await start(page).waitFor(); await wait(3000); assert.equal(await start(page).isVisible(), true, 'a channel stopped with its window stays stopped');
      await start(page).click(); await channel(page).locator('.xterm-rows').filter({ hasText: 'RESUMING:' }).waitFor(); await quitTrace(app); app = null; ({ app, page, pid } = await open());
    }
    await startedAgain(page);
    await quitTrace(app); app = null;
    console.log(`PASS: closing the window with Keep running off ${mac ? 'stops its channels and leaves Trace in the Dock; nothing starts by itself later, until Quit Trace with one running' : 'ends Trace, and the next one starts its channel again'}.`);
  } finally { await app?.close().catch(() => {}); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
