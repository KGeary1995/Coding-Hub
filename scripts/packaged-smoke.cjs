// Launches a packaged app (the path to its executable is the argument) with a fixture Claude CLI, opens a project and
// starts a channel, and waits for the CLI's output. It proves the packaged terminal binding and helper really start a
// CLI, which is what failed on macOS when spawn-helper was not executable.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { openProject } = require('./lib/navigate.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { checkGh } = require('./lib/gh-check.cjs');
(async () => {
  const executable = process.argv[2]; if (!executable) throw new Error('Usage: node scripts/packaged-smoke.cjs <packaged app executable>');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-packaged-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'project');
  await Promise.all([bin, project].map((folder) => fs.mkdir(folder)));
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  for (const engine of ['claude', 'codex']) await fs.writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), PATH: bin + path.delimiter + process.env.PATH }; delete env.ELECTRON_RUN_AS_NODE;
  const args = ['--user-data-dir=' + path.join(root, 'profile')];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  try {
    app = await _electron.launch({ executablePath: executable, args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(30000);
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    assert.equal(await page.evaluate(async () => (await window.codingHub.workbench({ action: 'runtime' })).value.edition), 'installed');
    checkGh(env.CODING_HUB_STORAGE_DIR);
    // Check the installed host's width provider, including whether it silently fell back to Unicode 11.
    const unicode = await app.evaluate(({ app }) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      const { Terminal } = load('@xterm/headless');
      const terminal = new Terminal({ allowProposedApi: true });
      try {
        load('./dist-electron/shared/terminal-width.js').measureLikeTheCLIs(terminal);
        return terminal.unicode.activeVersion;
      } finally { terminal.dispose(); }
    });
    assert.equal(unicode, '15-graphemes');
    console.log(`PASS: packaged terminal uses ${unicode}.`);
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    await openProject(page); await page.waitForSelector('.session-tile');
    await page.evaluate(() => { window.events = []; window.codingHub.onSessionEvent((event) => window.events.push(event)); });
    await page.locator('.session-tile').first().getByRole('button', { name: 'Start channel', exact: true }).click();
    await page.waitForFunction(() => window.events.some((event) => event.type === 'data' && event.data.includes('READY')));
    assert.equal(await page.evaluate(() => window.events.some((event) => event.type === 'exit')), false, 'the CLI exited instead of running');
    // Stopped before closing: in the installed app the channel runs in the background runner, which quitting leaves running.
    const started = await page.evaluate(() => window.events.find((event) => event.type === 'started'));
    assert.equal((await page.evaluate((run) => window.codingHub.stopSession({ sessionId: run.sessionId, runId: run.runId }), started)).ok, true, 'the channel stopped');
    console.log(`PASS: packaged app (${path.basename(executable)}) starts a CLI in a real terminal.`);
  } finally {
    await app?.close().catch(() => {});
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
