const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { tileControl, openProject, showGrid } = require('./lib/navigate.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// The background runner end to end (docs/background-runner.md): a channel started in Trace keeps running when Trace's
// main process is killed (a crash), and the Trace opened next takes it up, with what it wrote before, and types into it.
(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-runner-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'project');
  await Promise.all([bin, project].map((folder) => fs.mkdir(folder)));
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  for (const engine of ['claude', 'codex']) {
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...(engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex').split('/'));
      await fs.mkdir(packageRoot, { recursive: true }); await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } }));
      await fs.writeFile(path.join(packageRoot, 'fixture.cjs'), fixture); await fs.writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await fs.writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  }
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_RUNNER: '1', CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_GEMINI_HOME: path.join(root, 'gemini') }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const open = async () => { const app = await _electron.launch({ executablePath: require('electron'), args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(30000); return { app, page }; };
  const channel = (page) => page.locator('.session-tile').filter({ has: page.getByRole('status', { name: /^Channel 2 / }) });
  const type = async (page, text) => { await channel(page).locator('.xterm-helper-textarea').focus(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  // Gemini's plugin as an earlier Trace left it, naming a runner's kit that is about to be removed (gemini-plugin.ts).
  const plugin = path.join(root, 'gemini', 'config', 'plugins', 'trace', 'mcp_config.json'); const gone = path.join(root, 'storage', 'runner', 'kits', 'kit-0000000000000000'); await Promise.all([gone, path.dirname(plugin)].map((folder) => fs.mkdir(folder, { recursive: true })));
  await fs.writeFile(plugin, JSON.stringify({ mcpServers: Object.fromEntries([['memory', 'memory-server.js'], ['channels', 'channel-server.js']].map(([name, script]) => [name, { command: path.join(gone, 'Trace Runner.exe'), args: [path.join(gone, 'servers', script)], env: { ELECTRON_RUN_AS_NODE: '1' } }])) }));
  let app;
  try {
    ({ app } = await open()); let page = await app.firstWindow();
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    await openProject(page); await page.waitForSelector('.session-tile');
    // As a Trace from before 1.102.0 would start it: the version is kept with the run, for the notice after the update (below).
    await app.evaluate(({ app: trace }) => { trace.getVersion = () => '1.101.0'; });
    await channel(page).getByRole('button', { name: 'Start channel', exact: true }).click();
    await channel(page).locator('.xterm-rows').filter({ hasText: 'READY' }).waitFor();
    await type(page, 'before-crash'); await channel(page).locator('.xterm-rows').filter({ hasText: 'ECHO:before-crash' }).waitFor();
    console.log('a channel runs in the background runner');
    // Gemini's servers are named in one lasting file, not by the launch: it names programs that are there, on Windows the
    // new kit's, once the old kit is gone (the same rule as Claude Code's and Codex's launches below).
    for (let i = 0; i < 100 && require('node:fs').existsSync(gone); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const servers = Object.values(JSON.parse(await fs.readFile(plugin, 'utf8')).mcpServers); assert.equal(require('node:fs').existsSync(gone), false, 'the old kit is removed'); assert.equal(servers.length, 2);
    for (const file of servers.flatMap((server) => [server.command, ...server.args])) { assert.ok(require('node:fs').existsSync(file), 'Gemini\'s plugin names a file that is not there: ' + file); if (process.platform === 'win32') assert.match(file, /\\runner\\kits\\kit-[0-9a-f]{16}\\/, 'outside the kit: ' + file); }
    console.log('Gemini\'s plugin no longer names the kit that was removed');
    // On Windows its launch names Trace's MCP servers in the runner's kit, with the kit's program: never this app's own
    // folder, which an update removes and writes again (kit.ts ensureServers; a CLI starting its servers just then lost them).
    if (process.platform === 'win32') {
      const lines = require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*${path.basename(root)}*' } | % { $_.CommandLine }`]).toString();
      const named = lines.match(/[^"'\s=\[,]*-server\.js/g) ?? []; const kits = path.join(root, 'storage', 'runner', 'kits');
      assert.ok(named.some((script) => script.endsWith('memory-server.js')), 'the launch names the memory server: ' + lines);
      for (const script of named) assert.match(script.replace(/\\+/g, '\\'), /\\runner\\kits\\kit-[0-9a-f]{16}\\servers\\[0-9a-f]{16}\\app\\dist-electron\\electron\\services\\hub\\(memory|channel)-server\.js$/, 'a server script outside the kit: ' + script);
      const copies = (await fs.readdir(kits, { recursive: true })).filter((name) => /servers.*-server\.js$/.test(name)); assert.equal(copies.length, 2, 'the kit holds both servers: ' + copies);
      console.log('its launch names the MCP servers in the runner\'s kit, not the app folder');
    }

    // Trace's main process is killed, as in a crash: nothing of Trace's shutdown runs.
    // Only the main process, by its id (not its tree, which a crash would not take either). Playwright's kill() was
    // seen to report an exit while the main process ran on, holding the single-instance lock.
    const mainPid = await app.evaluate(() => process.pid); app.process().removeAllListeners(); try { process.kill(mainPid, 'SIGKILL'); } catch { /* Gone. */ }
    for (let i = 0; i < 100 && alive(mainPid); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(alive(mainPid), false, 'the main process was killed'); app = null;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (process.env.RUNNER_SMOKE_DEBUG) console.log(require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*${path.basename(root)}*' -or $_.Name -like 'Trace Runner*' } | % { "$($_.ProcessId) $($_.Name) $($_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)))" }`]).toString());

    ({ app, page } = await open());
    await showGrid(page);
    // The channel is taken up, not started again: what it wrote before is on screen, and it answers.
    await channel(page).locator('.xterm-rows').filter({ hasText: 'ECHO:before-crash' }).waitFor();
    await type(page, 'after-reopen'); await channel(page).locator('.xterm-rows').filter({ hasText: 'ECHO:after-reopen' }).waitFor();
    assert.equal(await channel(page).getByRole('button', { name: 'Start channel', exact: true }).count(), 0, 'the channel shows as running');
    console.log('the Trace opened next took the channel up, with its screen, and typed into it');

    // It was started by an older Trace, so it lacks what came since: said once, and restarted only when asked to.
    const notice = page.getByRole('article', { name: 'Restart to get what is new' }); await notice.filter({ hasText: 'watching and listening to videos' }).waitFor();
    if (process.env.RUNNER_SMOKE_SHOT) await page.screenshot({ path: process.env.RUNNER_SMOKE_SHOT });
    await notice.getByRole('button', { name: 'Restart it', exact: true }).click(); await notice.getByText('It stops and starts again on its conversation.').waitFor();
    await notice.getByRole('button', { name: 'Restart it', exact: true }).click(); await notice.waitFor({ state: 'detached' });
    // The new run's screen: the old one, with what was typed before, is gone.
    await channel(page).locator('.xterm-rows').filter({ hasText: 'READY', hasNotText: 'before-crash' }).waitFor(); await type(page, 'after-restart'); await channel(page).locator('.xterm-rows').filter({ hasText: 'ECHO:after-restart' }).waitFor();
    assert.equal(await notice.count(), 0, 'started by this Trace, it lacks nothing');
    console.log('it says the channel is from before the update, and restarts it');

    await (await tileControl(channel(page), 'Stop')).click();
    // Stopped from Trace, it ends: the runner holds nothing more.
    await page.getByRole('status', { name: /^Channel 2 finished/ }).waitFor();
    console.log('runner desktop smoke passed');
  } catch (error) {
    console.error(error); process.exitCode = 1;
  } finally {
    await app?.close().catch(() => {});
    // The runner, and anything a failed run left in it: found by the pid it logged when it began listening.
    const log = await fs.readFile(path.join(root, 'storage', 'runner', 'runner.log'), 'utf8').catch(() => '');
    for (const [, pid] of log.matchAll(/listening, pid (\d+)/g)) try { if (process.platform === 'win32') require('node:child_process').execFileSync('taskkill.exe', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' }); else process.kill(Number(pid), 'SIGKILL'); } catch { /* Gone. */ }
    await removeFolder(root).catch(() => {});
  }
})();
