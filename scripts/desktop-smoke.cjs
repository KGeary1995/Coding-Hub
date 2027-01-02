const assert = require('node:assert/strict');
const { realpath, mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');
const { waitForPage } = require('./lib/wait.cjs');
/** Run in the main process: a stand-in for the system's encryption. */
const keychain = ({ safeStorage }) => { safeStorage.isEncryptionAvailable = () => true; safeStorage.encryptString = (text) => Buffer.from(text).reverse(); safeStorage.decryptString = (data) => Buffer.from(data).reverse().toString(); };
const { openView, openSettings, addChannel, tileControl, setCodexModel, showAdvanced, arrange, toggleExplorer, openProject, showGrid, newChannel } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { closeOrStop } = require('./lib/quit.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { botChatSmoke } = require('./lib/bot-chat-smoke.cjs');
const { botRoomSmoke } = require('./lib/bot-room-smoke.cjs');

/** The longest the whole run may take before it fails on its own. */
const WATCHDOG_MS = 8 * 60000;
(async () => {
  // Canonical long form: Windows temp paths can use 8.3 short names (RUNNER~1) that the app resolves.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'coding-hub-desktop-')));
  const bin = path.join(root, 'bin');
  const projects = [path.join(root, 'claude-project'), path.join(root, 'codex-project')];
  await Promise.all([bin, ...projects].map((directory) => mkdir(directory)));
  const git = (directory, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory, stdio: 'pipe' });
  for (const directory of projects) git(directory, 'init', '-b', 'main');
  await mkdir(path.join(projects[0], 'src'));
  await writeFile(path.join(projects[0], 'src/main.ts'), 'export const message = "baseline";\nexport const steady = true;\n');
  await writeFile(path.join(projects[0], 'binary.bin'), Buffer.from([0, 1, 2]));
  await writeFile(path.join(projects[1], 'README.md'), 'Second repository independent.\n');
  for (const directory of projects) { git(directory, 'config', 'core.autocrlf', 'false'); git(directory, 'add', '.'); git(directory, 'commit', '-m', 'Desktop fixture baseline'); }
  await writeFile(path.join(projects[0], 'src/main.ts'), 'export const message = "staged";\nexport const steady = true;\n');
  git(projects[0], 'add', 'src/main.ts');
  await writeFile(path.join(projects[0], 'src/main.ts'), 'export const message = "working";\nexport const steady = true;\n');
  await writeFile(path.join(projects[0], 'scratch.md'), 'An untracked note.\n');
  await writeFile(path.join(projects[0], 'binary.bin'), Buffer.from([0, 3, 4]));
  const indexBeforeReview = await readFile(path.join(projects[0], '.git/index'));
  const fixture = await readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  for (const engine of ['claude', 'codex']) {
    if (process.platform === 'win32') {
      const packageName = engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex';
      const packageRoot = path.join(bin, 'node_modules', ...packageName.split('/'));
      await mkdir(packageRoot, { recursive: true });
      await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ name: packageName, bin: { [engine]: 'fixture.cjs' } }));
      await writeFile(path.join(packageRoot, 'fixture.cjs'), fixture);
      await writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  }
  const env = { ...process.env, ...NO_DRIVE };
  env.CODING_HUB_STORAGE_DIR = path.join(root, 'storage');
  env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config');
  env.CODEX_HOME = path.join(root, 'codex-config');
  const driveFolder = path.join(root, 'drive-folder');
  await mkdir(driveFolder);
  // Electron must start in desktop mode; fixture npm shims set their own Node mode later.
  delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = bin + path.delimiter + (env[pathKey] ?? '');
  // The app's home folder too: Skills & plugins also lists ~/.agents, and a developer's own skills there come before
  // the rows this test checks (on a clean CI runner there are none). os.homedir() reads USERPROFILE on Windows and HOME
  // elsewhere.
  env.USERPROFILE = env.HOME = path.join(root, 'home'); await mkdir(env.HOME);
  if (process.platform === 'linux') {
    env.XDG_CONFIG_HOME = path.join(root, 'xdg-config');
    env.XDG_CACHE_HOME = path.join(root, 'xdg-cache');
    await Promise.all([env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME].map((directory) => mkdir(directory)));
  }
  const args = [path.resolve(__dirname, '..'), '--production'];
  args.unshift('--user-data-dir=' + path.join(root, 'electron-profile'));
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  // Two minutes on the Windows runner. It once stopped answering there until the job was cancelled, and the log went with
  // it: past this it says what the window shows, closes the app and fails.
  const watchdog = setTimeout(() => {
    console.error(`desktop-smoke: no result after ${WATCHDOG_MS / 60000} minutes; stopping.`); process.exitCode = 1;
    const within = (work) => Promise.race([Promise.resolve(work).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 10000))]);
    void (async () => {
      const text = await within(app?.windows()[0]?.evaluate(() => document.body.innerText.slice(0, 4000)));
      console.error('On screen when it stopped:\n' + (text ?? '(the window did not answer)'));
      await within(app?.close()); process.exit(1);
    })();
  }, WATCHDOG_MS);
  const pids = [];
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.stack));
    // With no project the workspace shows the empty screen instead of channels.
    await page.waitForFunction(() => window.codingHub && document.querySelector('.tr-empty'));
    await page.getByRole('heading', { name: 'Open a project', exact: true }).waitFor();
    await page.locator('.tr-engine-row').first().waitFor();
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    // The sandboxed preload reads the Windows build for xterm's ConPTY handling (windowsPty); nothing elsewhere.
    const build = await page.evaluate(() => window.codingHub.windowsBuild);
    if (process.platform === 'win32') assert.ok(Number.isInteger(build) && build > 10000, `Windows build ${build}`); else assert.equal(build, null);
    // NO_DRIVE: until the Drive folder is chosen below, notes written here must not reach the person's real Drive.
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'preferences' }))).value.driveDirectory, '');
    await page.evaluate(() => {
      window.testEvents = [];
      window.codingHub.onSessionEvent((event) => window.testEvents.push(event));
    });
    // Account login works before selecting a project; fixture output is never saved as a coding run.
    await openView(page, 'Accounts & connections');
    await page.waitForFunction(() => document.querySelectorAll('.account-card button.button.primary:not(:disabled)').length >= 2);
    await page.locator('#settings-section-title').filter({ hasText: /^Accounts$/ }).waitFor();
    const initialAccounts = await page.evaluate(() => window.codingHub.accounts({ action: 'status' }));
    assert.equal(initialAccounts.ok, true); assert.equal(initialAccounts.value.find((item) => item.provider === 'claude').state, 'not-authenticated');
    for (const provider of ['claude', 'codex']) {
      await page.getByRole('button', { name: provider === 'claude' ? 'Connect Claude Code' : 'Connect Codex', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.account-terminal')?.textContent.includes('READY'));
      await page.locator('.account-terminal .xterm-helper-textarea').focus();
      await page.keyboard.type('complete-login'); await page.keyboard.press('Enter');
      // One name per agent and one word for its state across Settings (2026-12-12): Codex, Signed in.
      await page.waitForFunction((name) => [...document.querySelectorAll('.account-card')].some((card) => card.querySelector('.ui-row-main strong')?.textContent === name && card.querySelector('.account-state')?.textContent === 'Signed in'), provider === 'claude' ? 'Claude Code' : 'Codex');
    }
    assert.equal((await page.evaluate(() => window.codingHub.listHistory())).value.length, 0);
    assert.equal((await page.evaluate(() => window.codingHub.loadWorkspace())).value.workspace, null);
    await openView(page, 'Workspace');
    // Mock only the OS dialog selection. Everything after it uses actual native IPC and PTYs.
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, projects[0]);
    await openProject(page);
    const second = page.locator('.session-tile').nth(1);
    await (await tileControl(page, 'Engine settings for channel 2')).click();
    await second.getByLabel('Working folder', { exact: true }).selectOption('independent');
    await second.getByLabel('Repository path', { exact: true }).fill(projects[1]);
    await setCodexModel(second, 'fixture-model');
    await (await tileControl(page, 'Engine settings for channel 2')).click();
    // Channel tools on (1.33.0, off by default) for the channels started next; checked below from CH2.
    const tools = await page.evaluate(async () => { const current = await window.codingHub.hub({ action: 'preferences' }); return window.codingHub.hub({ action: 'save-preferences', preferences: { ...current.value, channelTools: true } }); });
    assert.equal(tools.ok, true);
    await page.locator('.session-tile').nth(0).getByRole('button', { name: 'Start channel', exact: true }).click();
    await second.getByRole('button', { name: 'Start channel', exact: true }).click();
    await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'started').length === 2);
    pids.push(...await page.evaluate(() => window.testEvents.filter((event) => event.type === 'started').map((event) => event.pid)));
    // The Claude plan cell holds still while the pointer is on the sidebar's foot, also when its limits arrive after it was
    // drawn empty (audit-all A3: the bar was watched only if the cell existed on mount). Empty first, then limits, then hover.
    const pushLimits = (limits) => app.evaluate(({ BrowserWindow }, value) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('coding-hub:plan-limits-changed', value); }, limits);
    await pushLimits([]); await page.waitForFunction(() => !document.querySelector('.tr-sb-plan'));
    const smokeLimits = [{ engine: 'claude', account: 'Default', windows: [{ label: 'Session', usedPercent: 12, resets: null }, { label: 'Week', usedPercent: 30, resets: null }], plan: null, checkedAt: new Date().toISOString(), error: null }];
    // The app's own check may answer meanwhile and replace them: sent again until the cell shows them.
    for (let tries = 0; tries < 20 && !(await page.evaluate(() => /30%/.test(document.querySelector('.tr-sb-plan')?.textContent ?? ''))); tries++) { await pushLimits(smokeLimits); await page.waitForTimeout(250); }
    await page.locator('.tr-side-status').hover({ position: { x: 4, y: 4 } });
    await page.waitForFunction(() => document.querySelector('.tr-sb-plan')?.dataset.held === 'true', null, { timeout: 5000 });
    await page.mouse.move(400, 300);
    await page.waitForFunction(() => document.querySelector('.tr-sb-plan') && !document.querySelector('.tr-sb-plan').dataset.held, null, { timeout: 5000 });
    await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').includes('READY'));
    const first = page.locator('.session-tile').nth(0);
    await first.locator('.xterm').evaluate((element) => { window.firstTerminalElement = element; });
    await first.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('desktop-first');
    await page.keyboard.press('Enter');
    await second.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('desktop-second');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const data = window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('');
      return data.includes('ECHO:desktop-first') && data.includes('ECHO:desktop-second');
    });
    // Text a full-screen CLI copies (OSC 52) reaches the clipboard, lines and all, just after the person used the channel;
    // a CLI copying on its own later does not change it. This is the computer's own clipboard, so only on CI runners or
    // when asked for (CODING_HUB_TEST_CLIPBOARD=1): never by default on a person's computer, whose clipboard it replaces.
    const copyChecks = process.env.CI === 'true' || process.env.CODING_HUB_TEST_CLIPBOARD === '1';
    const clipboardText = () => app.evaluate(({ clipboard }) => clipboard.readText());
    if (copyChecks) {
      await app.evaluate(({ clipboard }) => clipboard.writeText('before'));
      await first.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('copy-lines'); await page.keyboard.press('Enter');
      for (let i = 0; i < 50 && (await clipboardText()) === 'before'; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(await clipboardText(), 'first line\nsecond line');
      await page.keyboard.type('copy-later'); await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').includes('COPIED LATER'));
    } else console.log('SKIP: clipboard copy checks (set CODING_HUB_TEST_CLIPBOARD=1, or run on CI)');
    // An agent in CH2 lists the channels and messages CH1 through Trace's channel tools (1.33.0), marked as from CH2.
    const typed = () => page.evaluate(() => window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join(''));
    await second.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('channel-list'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => /TOOL:\{"channels"/.test(window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('')));
    const listed = JSON.parse(/TOOL:(\{"channels".*?\})\s*$/m.exec((await typed()).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))[1]);
    assert.deepEqual(listed.channels.map((channel) => [channel.channel, channel.running, channel.you]), [[1, true, false], [2, true, true]]);
    await page.keyboard.type('channel-send 1 Hello from the other channel'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => { const data = window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join(''); return data.includes('ECHO:[Message from CH2') && data.includes('ECHO:Hello from the other channel'); });
    // An approval Claude Code shows without its hook is read from the screen (1.35.3, herdr's rules), and the agent working
    // again clears it.
    await first.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('screen-ask'); await page.keyboard.press('Enter');
    await first.locator('.session-attention').filter({ hasText: 'Do you want to run the build?' }).waitFor({ timeout: 15000 });
    await page.keyboard.type('screen-work'); await page.keyboard.press('Enter');
    await first.locator('.session-attention').waitFor({ state: 'detached', timeout: 15000 });
    // Closing the window hides Trace (1.34.0): its channels keep running, and it comes back with them as they were.
    const mainWindow = (method) => app.evaluate(({ BrowserWindow }, name) => { const win = BrowserWindow.getAllWindows().find((item) => item.getTitle() === 'Trace'); return name === 'close' ? (win.close(), true) : name === 'show' ? (process.env.CODING_HUB_TEST_HIDDEN === '1' || win.show(), true) : win.isVisible(); }, method);
    await mainWindow('close'); await page.waitForTimeout(1000);
    assert.equal(await mainWindow('visible'), false, 'closing the window hides it'); assert.equal(await page.evaluate(() => document.querySelectorAll('.session-tile[data-status="running"]').length), 2, 'its channels keep running');
    await mainWindow('show'); await first.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('after-hiding'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').includes('ECHO:after-hiding'));
    // The window is told whether it can be seen (electron/window-shown.ts). By a locked computer, not by hiding it, as a check's hidden window counts as seen; this fails without the power monitor's events and without the window.
    await page.evaluate(() => { window.testShown = []; window.codingHub.onWindowShown((shown) => window.testShown.push(shown)); });
    for (const [event, shown] of [['lock-screen', false], ['unlock-screen', true]]) { await app.evaluate(({ powerMonitor }, name) => { powerMonitor.emit(name); }, event); await page.waitForFunction((want) => window.testShown.at(-1) === want, shown); }
    // App preview (1.39.0): an address a channel prints is offered on its tile and opens beside the channels by itself, in a
    // page of its own that stays on that address; a port no channel printed is refused; a stopped app says so.
    const appServer = require('node:http').createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Fixture app</title><h1>Fixture app</h1>'); });
    await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve)); const appPort = appServer.address().port;
    await first.locator('.xterm-helper-textarea').focus(); await page.keyboard.type(`serve-at http://127.0.0.1:${appPort}/`); await page.keyboard.press('Enter');
    await first.getByRole('button', { name: `Preview: open the app at 127.0.0.1:${appPort} from channel 1`, exact: true }).waitFor();
    await page.locator('.app-preview-page[data-status="ready"]').waitFor({ timeout: 15000 });
    const previewPage = (script) => app.evaluate(async ({ webContents }, [port, code]) => { const found = webContents.getAllWebContents().find((item) => item.getURL().startsWith(`http://127.0.0.1:${port}/`)); if (!found) return null; if (code) { await found.executeJavaScript(code).catch(() => {}); await new Promise((resolve) => setTimeout(resolve, 500)); } return { url: found.getURL(), title: found.getTitle(), node: await found.executeJavaScript('typeof require + typeof process') }; }, [appPort, script ?? null]);
    assert.deepEqual(await previewPage(), { url: `http://127.0.0.1:${appPort}/`, title: 'Fixture app', node: 'undefinedundefined' });
    assert.deepEqual(await previewPage('location.href = "file:///"'), { url: `http://127.0.0.1:${appPort}/`, title: 'Fixture app', node: 'undefinedundefined' }, 'the preview stays on its address');
    const firstSession = await first.getAttribute('data-session');
    const unknownPort = await page.evaluate(([sessionId, port]) => window.codingHub.workbench({ action: 'preview-show', sessionId, port }), [firstSession, appPort === 65535 ? 65534 : appPort + 1]);
    assert.equal(unknownPort.ok, false); assert.equal(unknownPort.error.code, 'PREVIEW_UNKNOWN');
    await new Promise((resolve) => { appServer.close(resolve); appServer.closeAllConnections(); });
    await page.locator('.app-preview-page[data-status="stopped"]').filter({ hasText: 'The app stopped.' }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Close the app preview', exact: true }).click();
    await page.locator('.app-preview').waitFor({ state: 'detached' });
    // A turn that ends while the person is in another channel shows Replied (Done until 1.72) until they look at it (1.32.1).
    const turns = () => page.evaluate(() => (window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').match(/TURN:ended/g) ?? []).length);
    await first.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('end-turn-later'); await page.keyboard.press('Enter');
    await second.locator('.xterm-helper-textarea').focus();
    await page.waitForFunction(() => document.querySelector('.session-tile')?.getAttribute('data-state') === 'done');
    assert.equal(await first.getAttribute('data-state'), 'done'); assert.equal(await first.getByRole('status', { name: 'Channel 1 replied', exact: true }).textContent(), 'Replied');
    await page.locator('.tr-side-row[data-state="done"]').filter({ hasText: 'Replied' }).waitFor();
    // Looking at it (a click, or moving into its terminal) clears it.
    await first.locator('.xterm-helper-textarea').focus(); await page.waitForFunction(() => document.querySelector('.session-tile')?.getAttribute('data-state') !== 'done');
    // A turn that ends while the person is in that channel, with Trace in front, does not.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    if (await page.evaluate(() => document.hasFocus())) {
      const before = await turns(); await page.keyboard.type('end-turn'); await page.keyboard.press('Enter');
      await page.waitForFunction((count) => (window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').match(/TURN:ended/g) ?? []).length > count, before);
      await page.waitForTimeout(300); assert.notEqual(await first.getAttribute('data-state'), 'done', 'a turn the person watched end is not Done');
    } else console.log('desktop smoke: the window could not be brought to the front, so the watched-turn check was skipped');
    // A Codex terminal says Done too (1.33.2): the end of its turn is an OSC 9 notice with the reply's first words.
    await second.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('end-turn-later'); await page.keyboard.press('Enter');
    await first.locator('.xterm-helper-textarea').focus();
    await page.waitForFunction(() => document.querySelectorAll('.session-tile')[1]?.getAttribute('data-state') === 'done');
    assert.equal(await second.locator('.session-attention').count(), 0, 'the end of a Codex turn is not an approval request');
    await second.locator('.xterm-helper-textarea').focus(); await page.waitForFunction(() => document.querySelectorAll('.session-tile')[1]?.getAttribute('data-state') !== 'done');
    if (copyChecks) { await new Promise((resolve) => setTimeout(resolve, 300)); assert.equal(await clipboardText(), 'first line\nsecond line'); }
    // Trace's own menu has no Reload, Force Reload or Close Window, so Ctrl+R and Ctrl+W (Cmd on a Mac) cannot stop every
    // channel. Checked on the menu itself: Playwright's synthetic keys may never reach Electron's menu accelerators.
    const menuItems = await app.evaluate(({ Menu }) => {
      const all = []; const walk = (menu) => { for (const item of menu?.items ?? []) { all.push({ role: String(item.role ?? '').toLowerCase(), accelerator: String(item.accelerator ?? '') }); walk(item.submenu); } };
      walk(Menu.getApplicationMenu()); return all;
    });
    assert.ok(menuItems.length > 0, 'Trace sets its own application menu');
    for (const role of ['reload', 'forcereload', 'close']) assert.equal(menuItems.some((item) => item.role === role), false, `menu has no ${role} item`);
    assert.equal(menuItems.some((item) => /^(CmdOrCtrl|CommandOrControl|Ctrl|Control|Cmd|Command)\+(Shift\+)?[RW]$/i.test(item.accelerator)), false);
    // The keys as well, with focus outside the terminals: the window stays open and both channels keep running. A reload
    // would also drop window.testEvents.
    await page.evaluate(() => document.activeElement?.blur());
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    for (const key of ['KeyR', 'KeyW']) await page.keyboard.press(`${modifier}+${key}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(page.isClosed(), false);
    assert.equal(await page.evaluate(() => window.testEvents.some((event) => event.type === 'exit')), false);
    assert.equal(await page.locator('.session-tile').count(), 2);
    const starts = await page.evaluate(() => window.testEvents.filter((event) => event.type === 'started'));
    assert.deepEqual(starts.map((event) => event.cwd).sort(), projects.sort());
    await (await tileControl(page, 'Engine settings for channel 1')).click();
    assert.equal(await first.getByLabel('claude model', { exact: true }).isDisabled(), true);
    await (await tileControl(page, 'Engine settings for channel 1')).click();
    // A file found through the command menu opens selected in Files.
    await page.keyboard.press('Control+Shift+P');
    await page.getByLabel('Search commands', { exact: true }).fill('/steady');
    await page.getByRole('option').filter({ hasText: 'main.ts' }).first().waitFor();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[aria-label="File contents"]')?.textContent.includes('"working"'));
    assert.match(await page.locator('.file-preview .code-heading h2').textContent(), /src\/main\.ts$/);
    // A memory note under another project key opens selected in Shared memory, also on a slow computer: with the
    // renderer throttled, the panel's first load can answer before React discards it, and must not take the pick.
    const throttle = await page.context().newCDPSession(page); await throttle.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    for (const round of [1, 2, 3, 4]) {
      if (round > 1) await openView(page, 'Files');
      const title = round === 1 ? 'Menu handoff' : `Menu handoff ${round}`;
      assert.equal((await page.evaluate((note) => window.codingHub.hub({ action: 'memory-write', project: 'other-key', title: note.title, content: `quokka${note.round} decision`, author: 'human' }), { title, round })).ok, true);
      await page.keyboard.press('Control+Shift+P');
      await page.getByLabel('Search commands', { exact: true }).fill(`#quokka${round}`);
      await page.getByRole('option').filter({ hasText: title }).first().waitFor();
      await page.keyboard.press('Enter');
      await page.locator('.memory-history .hub-preview').getByRole('heading', { name: title, exact: true }).waitFor();
    }
    await throttle.send('Emulation.setCPUThrottlingRate', { rate: 1 }); await throttle.detach();
    assert.equal(await page.locator('.project-key input').inputValue(), 'other-key');
    await openView(page, 'Files');
    await page.getByRole('treeitem', { name: 'Folder src', exact: true }).click();
    await page.getByRole('treeitem', { name: 'File src/main.ts', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="File contents"]')?.textContent.includes('"working"'));
    assert.equal(await page.getByRole('treeitem', { name: 'Folder .git', exact: true }).count(), 0);
    await writeFile(path.join(projects[0], 'src/main.ts'), 'export const message = "working desktop edit";\nexport const steady = true;\n');
    await page.getByRole('button', { name: 'Refresh files', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="File contents"]')?.textContent.includes('working desktop edit'));
    if (process.env.CODING_HUB_TEST_FILES_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_FILES_SCREENSHOT, fullPage: true });
    const context = await page.evaluate((directory) => window.codingHub.openRepository({ directory }), projects[0]);
    assert.equal(context.ok, true);
    const traversal = await page.evaluate((repositoryId) => window.codingHub.readFile({ repositoryId, path: '../outside' }), context.value.id);
    assert.equal(traversal.ok, false); assert.equal(traversal.error.code, 'INVALID_PATH');
    const metadata = await page.evaluate((repositoryId) => window.codingHub.readFile({ repositoryId, path: '.git/config' }), context.value.id);
    assert.equal(metadata.ok, false);
    await page.evaluate((repositoryId) => window.codingHub.closeRepository({ repositoryId }), context.value.id);
    await openView(page, 'Changes');
    await page.getByRole('button', { name: /^src\/main\.ts, .+, Not included$/ }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Git diff"] .addition')?.textContent.includes('working desktop edit'));
    // A comment on a diff line goes to the agent working in this repository, in one message, typed in (1.32.2).
    const commented = page.locator('[aria-label="Git diff"] .diff-line.addition').filter({ hasText: 'working desktop edit' }).first();
    await commented.hover(); await commented.locator('.diff-comment-add').click();
    await page.getByRole('textbox', { name: /^Comment on src\/main\.ts line \d+$/ }).fill('Use the saved value here.');
    await page.getByRole('button', { name: 'Add comment', exact: true }).click();
    await page.locator('.diff-comment').filter({ hasText: 'Use the saved value here.' }).waitFor();
    assert.match(await page.getByLabel('Channel to send the comments to', { exact: true }).locator('option:checked').textContent(), /^CH1 · /);
    await page.getByRole('button', { name: 'Send to channel', exact: true }).click();
    await page.getByText('Sent the comment to CH1.', { exact: true }).waitFor();
    // Compared without escapes or spacing: on Windows, ConPTY wraps a line longer than the channel is wide (a window fitted
    // to a small screen, 1.71.0), so the echo arrives broken across lines with cursor moves between.
    await page.waitForFunction(() => {
      const flat = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/\s+/g, '');
      const data = flat(window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join(''));
      return data.includes(flat('ECHO:Review comments on your changes (one comment, from Changes in Trace):')) && data.includes(flat('Use the saved value here.'));
    });
    assert.equal(await page.locator('.diff-comment').count(), 0, 'sent comments are cleared');
    await page.getByRole('button', { name: /^src\/main\.ts, .+, Included$/ }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Git diff"] .addition')?.textContent.includes('"staged"'));
    assert.ok(await page.locator('.diff-line.deletion').count());
    if (process.env.CODING_HUB_TEST_DIFF_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_DIFF_SCREENSHOT, fullPage: true });
    await page.getByRole('button', { name: /^scratch\.md, New file$/ }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Git diff"]')?.textContent.includes('An untracked note.'));
    await page.getByRole('button', { name: /^binary\.bin, .+, Not included$/ }).click();
    await page.getByRole('heading', { name: 'Binary file changed', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Binary file changed', exact: true }).isVisible(), true);
    await writeFile(path.join(projects[0], 'later.md'), 'Added while the view was open.\n');
    await page.getByRole('button', { name: 'Refresh changes', exact: true }).click();
    await page.getByRole('button', { name: /^later\.md, New file$/ }).waitFor();
    // The page's Refresh reaches the delivery reading too (before 1.30.3 it kept the files it had read before): the list offers to stage the new file.
    await page.getByRole('button', { name: 'Include later.md', exact: true }).waitFor({ timeout: 15000 });
    // History reads the commits and the chosen one's files, and only reads (the index is checked below).
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByRole('button', { name: /^Current, main: Desktop fixture baseline, [0-9a-f]{7} · Fixture · / }).waitFor({ timeout: 15000 });
    await page.locator('.commit-files li').first().waitFor();
    await page.getByRole('button', { name: 'Uncommitted', exact: true }).click();
    await page.getByRole('button', { name: /^later\.md, New file$/ }).waitFor();
    // A file opened from the command menu shows in the Files tree, its folder opened to it (1.31.1).
    await page.keyboard.press('Control+Shift+P'); await page.getByLabel('Search commands', { exact: true }).fill('/working desktop edit');
    await page.getByRole('option').filter({ hasText: 'main.ts' }).first().click();
    await page.getByRole('treeitem', { name: 'File src/main.ts', exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await page.getByRole('treeitem', { name: 'Folder src', exact: true }).getAttribute('aria-expanded'), 'true');
    await openView(page, 'Changes');
    const codexSession = starts.find((run) => run.engine === 'codex').sessionId;
    await page.getByLabel('Repository context', { exact: true }).selectOption(codexSession);
    await page.getByRole('heading', { name: 'Nothing has changed', exact: true }).waitFor();
    await openView(page, 'Files');
    await page.getByRole('treeitem', { name: 'File README.md', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="File contents"]')?.textContent.includes('Second repository independent.'));
    assert.deepEqual(await readFile(path.join(projects[0], '.git/index')), indexBeforeReview);
    await openView(page, 'Workspace');
    assert.equal(await first.locator('.xterm').evaluate((element) => element === window.firstTerminalElement), true);
    await (await tileControl(page, 'Isolate channel 1')).click();
    assert.equal(await page.locator('.session-tile').count(), 1);
    assert.equal(await page.locator('.xterm').evaluate((element) => element === window.firstTerminalElement), true);
    await (await tileControl(page, 'Restore grid')).click();
    // Resize handles belong to the grid wrapper; use its first visible grip.
    const grip = await page.locator('.react-resizable-handle').first().boundingBox();
    await page.mouse.move(grip.x + 12, grip.y + 12);
    await page.mouse.down();
    await page.mouse.move(grip.x + 112, grip.y + 58, { steps: 10 });
    await page.mouse.up();
    await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'data' && event.data.includes('SIZE:')).length >= 3);
    await arrange(page, 'Columns');
    await page.keyboard.press('Control+Shift+P');
    await page.getByLabel('Search commands', { exact: true }).fill('settings');
    await page.keyboard.press('Enter');
    await page.locator('.tr-settings').waitFor();
    // Settings shows one section at a time: each card is looked for in its section.
    await openSettings(page, 'Updates and support', false); await page.getByRole('heading', { name: 'Application updates', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.codingHub.updates({ action: 'status' }))).value.phase, 'disabled');
    // Model pricing and the other advanced settings show with Show advanced tools (simple mode, 1.38.0).
    await showAdvanced(page);
    assert.equal((await page.evaluate(() => window.codingHub.updates({ action: 'check' }))).error.code, 'UPDATES_DISABLED');
    assert.equal((await page.evaluate(() => window.codingHub.updates({ action: 'check', url: 'https://untrusted.invalid' }))).error.code, 'INVALID_UPDATE_REQUEST');
    // Every setting saves as it is changed (1.65): your own rate once the table is left with the row filled in.
    await openSettings(page, 'Alerts and budget', false);
    await page.getByRole('button', { name: 'Add my own rate', exact: true }).click();
    await page.getByLabel('Rate model 1', { exact: true }).fill('fixture-model');
    await page.getByLabel('input price 1', { exact: true }).fill('2');
    await page.getByLabel('output price 1', { exact: true }).fill('10');
    await page.getByLabel('cacheRead price 1', { exact: true }).fill('1');
    await page.getByLabel('cacheWrite price 1', { exact: true }).fill('2');
    await page.locator('#settings-section-title').focus();
    await waitForPage(page, async () => (await window.codingHub.hub({ action: 'preferences' })).value.prices.some((rate) => rate.model === 'fixture-model'), undefined, 'Your own rate was not saved when the table was left.');
    // Remove agent, in words in an added agent's title and on its card: its question belongs to that agent's page (another
    // agent's tab closes it), Remove sends agent-remove for that agent and goes back to Agents, and a failed removal says why
    // until another agent is opened. stuck-agent is a folder where its definition should be: listed, and it can't be removed.
    const agentsFolder = path.join(env.CODING_HUB_STORAGE_DIR, 'agents'); await mkdir(path.join(agentsFolder, 'stuck-agent.json'), { recursive: true });
    for (const [id, name] of [['alpha-agent', 'Alpha Agent'], ['beta-agent', 'Beta Agent']]) await writeFile(path.join(agentsFolder, `${id}.json`), JSON.stringify({ schema: 1, id, name, program: { command: 'node' }, status: { quietSeconds: 4 } }));
    await openSettings(page, 'Agents', false); await page.getByRole('button', { name: 'Alpha Agent settings', exact: true }).click();
    const agentTitle = page.locator('header.tr-agent-title'); const question = (name) => agentTitle.getByRole('group', { name: `Remove ${name}? Its channels can no longer start.`, exact: true });
    await agentTitle.getByRole('button', { name: 'Remove agent Alpha Agent', exact: true }).click(); await question('Alpha Agent').waitFor();
    assert.equal(await question('Alpha Agent').getByRole('button', { name: 'Keep', exact: true }).evaluate((button) => button === document.activeElement), true, 'Keep has focus in Remove agent’s question.');
    await page.getByRole('navigation', { name: 'Agents', exact: true }).getByRole('button', { name: 'Beta Agent', exact: false }).click(); await agentTitle.getByRole('heading', { name: /^Beta Agent/ }).waitFor();
    assert.equal(await agentTitle.locator('.confirm-step').count(), 0, 'Remove agent’s question for Alpha Agent stayed open on Beta Agent’s page.');
    await agentTitle.getByRole('button', { name: 'Remove agent Beta Agent', exact: true }).click(); await question('Beta Agent').getByRole('button', { name: 'Remove agent', exact: true }).click();
    await page.locator('#settings-section-title').filter({ hasText: /^Agents$/ }).waitFor();
    await page.locator('.tr-agent-card').filter({ hasText: 'Beta Agent' }).waitFor({ state: 'detached' });
    assert.deepEqual([existsSync(path.join(agentsFolder, 'alpha-agent.json')), existsSync(path.join(agentsFolder, 'beta-agent.json'))], [true, false], 'Remove agent removed another agent than the one asked.');
    await page.getByRole('button', { name: 'stuck-agent settings', exact: true }).click();
    await agentTitle.getByRole('button', { name: 'Remove agent stuck-agent', exact: true }).click(); await question('stuck-agent').getByRole('button', { name: 'Remove agent', exact: true }).click();
    await agentTitle.getByRole('alert').filter({ hasText: 'The agent could not be removed.' }).waitFor();
    await page.getByRole('navigation', { name: 'Agents', exact: true }).getByRole('button', { name: 'Alpha Agent', exact: false }).click(); await agentTitle.getByRole('heading', { name: /^Alpha Agent/ }).waitFor();
    assert.equal(await agentTitle.getByRole('alert').count(), 0, 'stuck-agent’s removal error stayed on Alpha Agent’s page.');
    await openSettings(page, 'Agents', false); const alphaCard = page.locator('.tr-agent-card').filter({ hasText: 'Alpha Agent' });
    await alphaCard.getByRole('button', { name: 'Remove agent Alpha Agent', exact: true }).click(); await alphaCard.getByRole('button', { name: 'Remove agent', exact: true }).click(); await alphaCard.waitFor({ state: 'detached' });
    assert.equal(existsSync(path.join(agentsFolder, 'alpha-agent.json')), false); await rm(path.join(agentsFolder, 'stuck-agent.json'), { recursive: true });
    await openSettings(page, 'Phone and computers', false); const folderField = page.getByLabel('Local Drive folder', { exact: true }); await folderField.fill(driveFolder); await folderField.press('Enter');
    await waitForPage(page, async (folder) => (await window.codingHub.hub({ action: 'preferences' })).value.driveDirectory === folder, driveFolder, 'The Local Drive folder was not saved on Enter.');
    // The projects with notes here wait for a yes or no from now on, and the notice asks each minute: closed unanswered, so it cannot
    // come up over a button (it lay on Save and apply on Windows, 2026-12-28). The Memory page still asks, and the notice has its own part below.
    await page.evaluate(async () => { const waiting = (await window.codingHub.hub({ action: 'memory-undecided' })).value.map((item) => item.project); if (!waiting.includes('other-key')) throw Error('other-key is not asked about: ' + waiting); localStorage.setItem('trace-sync-ask-closed', JSON.stringify(waiting)); });
    await page.getByRole('switch', { name: 'Sync settings, rules, templates and usage between computers', exact: true }).click();
    await page.locator('.tr-setting').filter({ hasText: 'Sync settings, rules, templates and usage between computers' }).getByText('Saved', { exact: true }).waitFor();
    // Sync between computers publishes this computer's settings to the Drive folder and shows the card as on.
    await page.locator('.device-sync .storage-status').filter({ hasText: 'On' }).waitFor();
    const syncedSettings = JSON.parse(await readFile(path.join(driveFolder, 'AI-Coding-Hub-Sync', 'settings.json'), 'utf8'));
    assert.equal(syncedSettings.value.prices[0].model, 'fixture-model'); assert.equal(syncedSettings.value.driveDirectory, undefined);
    await openView(page, 'Usage');
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.usage-table tbody tr').length === 2);
    const usage = await page.evaluate(() => window.codingHub.hub({ action: 'usage' }));
    assert.equal(usage.ok, true);
    assert.equal(usage.value.length, 2);
    assert.equal(usage.value.every((u) => u.input > 0 && u.output > 0 && u.cost > 0), true);
    assert.equal(usage.value.find((u) => u.engine === 'codex').context.limit, 1000);
    // Usage another computer wrote to the Drive folder appears labelled with that computer, and stays out of today's total here.
    const other = { id: '6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f', name: 'laptop' };
    // A synced record as Trace writes it: usage by day stays on the computer that recorded it.
    const synced = ({ days: _days, ...record }) => record;
    await writeFile(path.join(driveFolder, 'AI-Coding-Hub-Sync', 'usage', other.id + '.json'), JSON.stringify({ version: 1, machine: other, updatedAt: new Date().toISOString(), value: [{ ...synced(usage.value[0]), runId: 'laptop-run', sessionId: 'laptop-session', source: usage.value[0].source, confidence: 'reported' }] }));
    const today = page.locator('.tr-sb-today'); const todayBefore = await today.textContent();
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'device-sync-now' }))).value.computers[0].name, 'laptop');
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.usage-table tbody tr').length === 3);
    assert.equal(await page.locator('.tr-cell-machine').filter({ hasText: 'laptop' }).count(), 1);
    assert.equal(await today.textContent(), todayBefore);
    await page.evaluate(() => window.codingHub.hub({ action: 'usage' })).then((all) => assert.equal(all.value.filter((u) => u.machine === 'laptop').length, 1));
    if (process.env.CODING_HUB_TEST_USAGE_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_USAGE_SCREENSHOT, fullPage: true });
    await openView(page, 'Shared memory');
    // The panel opens on the folder's automatic key (the notes sessions there use), once it has loaded.
    await page.getByText('Automatic memory key for this project', { exact: false }).waitFor();
    const memoryKey = await page.getByLabel('Shared project key', { exact: true }).inputValue(); assert.notEqual(memoryKey, 'coding-hub');
    await page.getByLabel('Title', { exact: true }).fill('Desktop handoff');
    await page.getByLabel('Notes', { exact: true }).fill('Validation passed; continue from the saved task.');
    await page.getByRole('button', { name: 'Save handoff', exact: true }).click();
    await page.getByRole('heading', { name: 'Desktop handoff', exact: true }).waitFor();
    // Nobody has said yes to this project yet: nothing of it goes to Drive, by itself or by a sync, until Sync it.
    const memoryShot = (name) => process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT ? page.screenshot({ path: process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT.replace('.png', `-${name}.png`) }) : null;
    const projectOnDrive = path.join(driveFolder, 'AI-Coding-Hub-Memory', memoryKey); const firstSync = page.locator('.memory-first'); await firstSync.getByText('Sync this project’s memory with Google Drive?', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sync now', exact: true }).isDisabled(), true); assert.equal((await page.evaluate((project) => window.codingHub.hub({ action: 'drive-sync', project }), memoryKey)).error.code, 'MEMORY_UNDECIDED'); assert.equal(existsSync(projectOnDrive), false, 'Nothing goes to Drive before the yes'); await firstSync.scrollIntoViewIfNeeded(); await memoryShot('first');
    await firstSync.getByRole('button', { name: 'Sync it', exact: true }).click(); await page.getByRole('status').filter({ hasText: 'sync with Google Drive from now on' }).waitFor(); await firstSync.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Folder sync complete' }).waitFor();
    const notes = await page.evaluate((project) => window.codingHub.hub({ action: 'memory-list', project }), memoryKey);
    assert.equal(notes.ok, true); assert.equal(notes.value.length, 1);
    const syncedNote = JSON.parse(await readFile(path.join(driveFolder, 'AI-Coding-Hub-Memory', memoryKey, notes.value[0].id + '.json'), 'utf8'));
    assert.equal(syncedNote.content, 'Validation passed; continue from the saved task.');
    // Kept on this computer: asked first, then the copy comes off Drive and the note stays here; and it can sync again.
    const onDrive = () => existsSync(path.join(driveFolder, 'AI-Coding-Hub-Memory', memoryKey, notes.value[0].id + '.json')); const keepHere = page.getByRole('switch', { name: 'Keep this project’s memory on this computer', exact: true });
    await keepHere.click(); await page.getByText('Keep this project’s notes out of Google Drive?', { exact: false }).waitFor(); if (process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT }); await page.getByRole('button', { name: 'Go on syncing', exact: true }).click(); assert.equal(onDrive(), true, 'Nothing changes before the yes');
    await keepHere.click(); await page.getByRole('button', { name: 'Keep them here', exact: true }).click(); await page.getByRole('status').filter({ hasText: 'their copies are off Google Drive' }).waitFor(); assert.equal(onDrive(), false); await page.getByText('Nothing of this project goes to Google Drive', { exact: false }).waitFor();
    if (process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT.replace('.png', '-on.png') });
    assert.equal((await page.evaluate((project) => window.codingHub.hub({ action: 'memory-list', project }), memoryKey)).value.length, 1); assert.equal(await page.getByRole('button', { name: 'Sync now', exact: true }).isDisabled(), true); assert.deepEqual((await page.evaluate((project) => window.codingHub.hub({ action: 'drive-sync', project }), memoryKey)).value, { uploaded: 0, downloaded: 0 }); assert.equal(onDrive(), false, 'A sync sends nothing');
    await keepHere.click(); await page.getByRole('status').filter({ hasText: 'sync with Google Drive again' }).waitFor(); await page.getByRole('button', { name: 'Sync now', exact: true }).click(); await page.getByRole('status').filter({ hasText: 'Folder sync complete' }).waitFor(); assert.equal(onDrive(), true);
    // Encrypted notes: asked first with the computers to update, then the copy on Drive cannot be read there. The key is
    // kept with a stand-in for the system's encryption, so no keychain is asked for on any computer;
    // the page is opened again to read it, since CI's Linux has none of its own.
    await app.evaluate(keychain); await openView(page, 'Usage'); await openView(page, 'Shared memory'); await app.evaluate(({ dialog }) => { const original = dialog.showMessageBox; dialog.showMessageBox = async (...args) => { globalThis.shownDetail = args.at(-1).detail; dialog.showMessageBox = original; return { response: 0 }; }; });
    const lockCard = page.locator('.memory-lock'); await lockCard.getByRole('switch', { name: 'Encrypt notes on Google Drive', exact: true }).click(); await lockCard.getByText('Update Trace on laptop and any other computer first', { exact: false }).waitFor(); await lockCard.getByText('the copies on Google Drive cannot be read again', { exact: false }).waitFor(); await lockCard.scrollIntoViewIfNeeded(); await memoryShot('encrypt'); assert.equal(onDrive(), true, 'Nothing changes before the yes');
    await lockCard.getByRole('button', { name: 'Encrypt them', exact: true }).click(); await lockCard.getByRole('status').filter({ hasText: 'Notes are encrypted from now on' }).waitFor();
    const sealedNote = path.join(projectOnDrive, notes.value[0].id + '.sealed'); for (let i = 0; i < 100 && (onDrive() || !existsSync(sealedNote)); i++) await new Promise((resolve) => setTimeout(resolve, 100)); assert.equal(onDrive(), false, 'The plain copy is off Drive');
    const sealedBytes = await readFile(sealedNote); for (const words of ['Desktop handoff', 'Validation passed', 'author']) assert.equal(sealedBytes.includes(words), false, `“${words}” can be read on Drive`);
    await lockCard.getByRole('button', { name: 'Show recovery code', exact: true }).click(); await waitForPage(page, () => !document.querySelector('.memory-lock-code button')?.disabled, null, 'The recovery code was not shown.');
    const code = (await app.evaluate(() => globalThis.shownDetail)).split('\n')[0]; assert.match(code, /^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/); assert.equal((await page.content()).includes(code), false, 'The recovery code is in the window');
    await memoryShot('encrypted');
    // A plain note on Drive that this computer does not have is named, not brought in by itself.
    const stranger = path.join(projectOnDrive, '5b7d0f3e-6a1c-4d2b-9e8f-0a1b2c3d4e5f.json'); await writeFile(stranger, JSON.stringify({ id: path.basename(stranger, '.json'), project: memoryKey, title: 'From an older Trace', content: 'Made up.', author: 'human', createdAt: new Date().toISOString() }) + '\n');
    await page.getByRole('button', { name: 'Sync now', exact: true }).click(); await page.getByRole('status').filter({ hasText: 'Folder sync complete' }).waitFor(); await openView(page, 'Usage'); await openView(page, 'Shared memory');
    await page.locator('.memory-strangers').getByText('From an older Trace', { exact: true }).waitFor(); await memoryShot('stranger'); assert.equal((await page.evaluate((project) => window.codingHub.hub({ action: 'memory-list', project }), memoryKey)).value.length, 1); await rm(stranger);
    await page.getByRole('button', { name: 'Enable memory for both CLIs', exact: false }).click();
    await page.getByRole('button', { name: 'Install local memory server', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Memory configured for both CLIs.' }).waitFor();
    // Settings → Tools is one grid (option B, 2026-12-12): a tool per row, each agent's own switch in its column. A
    // server is turned off from what the grid read, with no Refresh first (each read used to void the other's handles).
    await openView(page, 'MCP servers');
    await page.waitForFunction(() => document.querySelectorAll('.tools-row [role="switch"]').length >= 2);
    await page.locator('.tools-row').filter({ has: page.locator('strong', { hasText: /^coding-hub-memory$/ }) }).first().getByRole('switch').first().click();
    await page.getByRole('status').filter({ hasText: 'Saved: coding-hub-memory off' }).waitFor();
    const inventory = await page.evaluate((directory) => window.codingHub.hub({ action: 'inventory', directory }), projects[0]);
    assert.equal(inventory.ok, true);
    assert.equal(inventory.value.servers.filter((s) => !s.enabled).length, 1);
    await openView(page, 'Skills & plugins');
    // The project's CLAUDE.md is an Instructions row from This project; its text is read when it is chosen.
    await page.locator('.tools-row').filter({ has: page.locator('strong', { hasText: /^CLAUDE\.md$/ }) }).filter({ hasText: 'Project' }).first().locator('.tools-name').click();
    await page.waitForFunction(() => document.querySelector('.tools-details pre')?.textContent.includes('coding-hub-memory'));
    // A long file path wraps in the details: it used to widen them past the window's edge, and the switches went with it.
    const wide = await page.locator('.tools-details').evaluate((panel) => { const code = panel.querySelector('.ui-hint code'); code.textContent = '/' + 'a'.repeat(120); return [...panel.children].map((child) => Math.round(child.getBoundingClientRect().right - panel.getBoundingClientRect().right)).filter((past) => past > 0); });
    assert.deepEqual(wide, [], 'Nothing in the details reaches past their edge');
    assert.deepEqual(await readFile(path.join(projects[0], '.git/index')), indexBeforeReview);
    await openView(page, 'Help & AI guide');
    await page.getByRole('heading', { name: 'How Trace works', exact: true }).waitFor();
    await page.getByLabel('Search help topics', { exact: true }).fill('model context protocol');
    await page.getByRole('heading', { name: 'Model Context Protocol (MCP)', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Open MCP servers', exact: true }).click();
    await openView(page, 'Shared rules');
    await page.getByRole('heading', { name: 'Your shared instructions', exact: true }).waitFor();
    await page.getByLabel('Rules for both engines', { exact: true }).fill('Run relevant tests. Preserve public APIs.');
    const ruleTargets = page.locator('.rules-target input[type="checkbox"]');
    assert.equal(await ruleTargets.count(), 2);
    for (const checkbox of await ruleTargets.all()) await checkbox.uncheck();
    await page.getByRole('button', { name: 'Save and apply', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Shared rules saved locally.' }).waitFor();
    // With Apply shared rules automatically off (on unless off), a start in a folder without the rules is refused as before.
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: { autoApplyRules: false } }))).ok, true);
    const blockedRules = await page.evaluate((cwd) => window.codingHub.startSession({ sessionId: 'rules-unapplied', cwd, config: { engine: 'codex', model: '', reasoningEffort: null }, cols: 80, rows: 24 }), projects[0]);
    assert.equal(blockedRules.ok, false); assert.equal(blockedRules.error.code, 'RULES_NOT_APPLIED');
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: {}, unset: ['autoApplyRules'] }))).ok, true);
    for (const checkbox of await ruleTargets.all()) await checkbox.check();
    await page.getByRole('button', { name: 'Save and apply', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'applied to both engines in 2 projects' }).waitFor();
    const savedRules = await page.evaluate((directories) => window.codingHub.hub({ action: 'rules-read', directories }), projects);
    assert.equal(savedRules.ok, true); assert.equal(savedRules.value.targets.every((t) => t.applied), true);
    for (const directory of projects) for (const name of ['CLAUDE.md', 'AGENTS.md']) assert.match(await readFile(path.join(directory, name), 'utf8'), /Run relevant tests. Preserve public APIs./);
    assert.match(await readFile(path.join(projects[0], 'AGENTS.md'), 'utf8'), /coding-hub-memory:start/);
    await page.getByLabel('Rules for both engines', { exact: true }).fill('Run relevant tests. Preserve public APIs. Save a handoff.');
    await page.getByRole('button', { name: 'Save and apply', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'applied to both engines in 2 projects' }).waitFor();
    assert.equal((await readFile(path.join(projects[0], 'CLAUDE.md'), 'utf8')).match(/coding-hub-rules:start/g).length, 1);
    if (process.env.CODING_HUB_TEST_RULES_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_RULES_SCREENSHOT, fullPage: true });
    await page.getByRole('button', { name: 'Read the rules guide', exact: true }).click();
    await page.getByRole('heading', { name: 'Shared rules for both engines', exact: true }).waitFor();
    if (process.env.CODING_HUB_TEST_HELP_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_HELP_SCREENSHOT, fullPage: true });
    await page.getByRole('button', { name: 'Open Shared rules', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#shared-rules-editor')?.value === 'Run relevant tests. Preserve public APIs. Save a handoff.');
    await openView(page, 'Workspace');
    await toggleExplorer(page);
    await page.getByRole('treeitem', { name: 'Folder src', exact: true }).click();
    await page.getByRole('treeitem', { name: 'File src/main.ts', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.explorer-preview')?.textContent.includes('working desktop edit'));
    await page.getByRole('button', { name: 'Close workspace explorer', exact: true }).click();





    const invalid = await page.evaluate(() => window.codingHub.startSession({ sessionId: 'invalid', cwd: '/', executable: 'shell', config: { engine: 'codex', model: '', reasoningEffort: null }, cols: 80, rows: 24 }));
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, 'INVALID_REQUEST');
    const stale = await page.evaluate((run) => window.codingHub.writeSession({ sessionId: run.sessionId, runId: '00000000-0000-4000-8000-000000000000', data: 'bad' }), starts[0]);
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, 'STALE_SESSION');
    // Wait for grid transitions and assert the restored two-column layout does not overlap.
    await page.waitForFunction(() => {
      const tiles = [...document.querySelectorAll('.session-tile')].map((tile) => tile.getBoundingClientRect());
      return tiles.length === 2 && tiles[0].right <= tiles[1].left && Math.abs(tiles[0].top - tiles[1].top) < 2;
    });
    if (process.env.CODING_HUB_TEST_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_TEST_SCREENSHOT, fullPage: true });
    await first.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('spawn-child'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => /CHILD:\d+/.test(window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('')));
    const childPid = await page.evaluate(() => Number(window.testEvents.filter((event) => event.type === 'data').map((event) => event.data).join('').match(/CHILD:(\d+)/)[1]));
    await (await tileControl(first, 'Stop')).click();
    const stoppedRun = starts.find((run) => run.engine === 'claude');
    await page.waitForFunction((runId) => window.testEvents.some((event) => event.type === 'exit' && event.runId === runId), stoppedRun.runId);
    assert.throws(() => process.kill(stoppedRun.pid, 0));
    assert.throws(() => process.kill(childPid, 0));
    // A stopped channel's Review changes opens Changes on that channel's own repository context.
    await first.getByRole('button', { name: /^Review changes/ }).click();
    await page.getByLabel('Repository context', { exact: true }).waitFor();
    assert.match(await page.getByLabel('Repository context', { exact: true }).locator('option:checked').textContent(), /^Channel 1 · /);
    await openView(page, 'Workspace');
    await (await tileControl(first, 'Restart')).click();
    await page.waitForFunction(() => window.testEvents.filter((event) => event.type === 'started').length === 3);
    pids.push(...await page.evaluate(() => window.testEvents.filter((event) => event.type === 'started').slice(2).map((event) => event.pid)));
    await openView(page, 'Session history');
    await page.getByRole('button', { name: 'Refresh history', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.history-run').length === 3);
    const recorded = await page.evaluate(() => window.codingHub.listHistory());
    assert.equal(recorded.ok, true);
    const ended = recorded.value.find((run) => run.status === 'completed');
    assert.ok(ended);
    const output = await page.evaluate((runId) => window.codingHub.readRunLog({ runId }), ended.runId);
    assert.equal(output.ok, true);
    assert.match(output.value.text, /ECHO:desktop-first/);
    if (process.platform !== 'win32') assert.match(output.value.text, /FINAL:fixture shutdown/);
    else assert.match(output.value.text, /ECHO:desktop-first/);
    assert.equal(output.value.text.includes('\x1b'), false);
    const invalidLog = await page.evaluate(() => window.codingHub.readRunLog({ runId: '../../other' }));
    assert.equal(invalidLog.ok, false);
    await openView(page, 'Workspace');
    // One New channel button (1.116.0; until then a menu beside it held the rest): Chat, Terminal with a row for a shell and each agent, and
    // Round Table with Discuss and Plan and build (two channels are open, so a table fits). It opens on Chat each time.
    assert.equal(await page.getByRole('button', { name: 'Other ways to start a channel' }).count(), 0); const ways = () => page.locator('.tr-new-ways strong').allTextContents();
    await newChannel(page, 'Terminal'); assert.deepEqual(await ways(), ['Plain terminal', 'Claude Code', 'Codex', 'Gemini']);
    await newChannel(page, 'Round Table'); assert.deepEqual(await ways(), ['Discuss', 'Plan and build']); assert.equal(await page.locator('.tr-new-ways > button:disabled').count(), 0);
    await page.locator('.tr-sidebar').getByRole('button', { name: 'New channel', exact: true }).click(); assert.equal(await page.getByRole('button', { name: 'Chat', exact: true }).getAttribute('aria-pressed'), 'true'); assert.equal(await page.locator('.tr-new textarea').evaluate((box) => box === document.activeElement), true, 'the box takes what is typed');
    // The model of a chat before it starts, as each agent lists them (chosen, then the default again: nothing is started). Gemini CLI counts as not installed in these tests: it offers its default alone.
    for (const agent of ['Claude Code', 'Codex']) {
      await page.getByRole('combobox', { name: 'Agent and account', exact: true }).selectOption({ label: agent }); const model = page.locator('.tr-new .chat-model'); await model.click(); const offered = page.getByRole('menuitemradio'); await offered.nth(1).waitFor(); assert.match(await offered.first().innerText(), /^Default model/); assert.equal(await offered.first().getAttribute('aria-checked'), 'true');
      const before = await model.getAttribute('aria-label'); await offered.nth(1).click(); await model.click(); await offered.nth(1).waitFor(); assert.equal(await offered.nth(1).getAttribute('aria-checked'), 'true', `${agent}'s first model is chosen`); await offered.first().click(); assert.equal(await model.getAttribute('aria-label'), before);
    }
    await page.getByRole('combobox', { name: 'Agent and account', exact: true }).selectOption({ label: 'Gemini' }); await page.locator('.tr-new .chat-model').click(); await page.getByRole('menuitemradio', { name: 'Default model' }).waitFor(); await page.keyboard.press('Escape');
    await page.getByRole('combobox', { name: 'Agent and account', exact: true }).selectOption({ label: 'Claude Code' }); await showGrid(page);
    // Deliberately close immediately after a layout change; the host requests a final snapshot.
    await arrange(page, 'Rows');
    assert.deepEqual(errors, []);
    // With Start channels again when Trace opens off (1.32.0), every channel comes back stopped, as before it. The
    // productivity smoke test checks it on.
    const off = await page.evaluate(async () => { const current = await window.codingHub.hub({ action: 'preferences' }); return window.codingHub.hub({ action: 'save-preferences', preferences: { ...current.value, resumeOnStart: false } }); });
    assert.equal(off.ok, true);
    await app.close();
    for (const pid of pids) assert.throws(() => process.kill(pid, 0));
    // An automatic check the last quit stopped (AutoChecks.pause): this start runs it once, and the quit below stops and saves it again.
    const checked = path.join(root, 'checked-project'); const dueList = path.join(env.CODING_HUB_STORAGE_DIR, 'due-checks.json'); await mkdir(checked);
    await writeFile(path.join(checked, 'package.json'), JSON.stringify({ name: 'checked', scripts: { test: 'node check.cjs' } })); await writeFile(path.join(checked, 'check.cjs'), "require('fs').appendFileSync('runs', process.pid + '\\n'); setTimeout(() => {}, 9 * 60000);\n");
    await writeFile(dueList, JSON.stringify({ checks: [{ folder: checked, sessions: ['smoke'], baseline: null, fixes: 1 }], savedAt: new Date().toISOString() }));
    app = await _electron.launch({ executablePath: require('electron'), args, env }); await app.evaluate(keychain);
    const restored = await app.firstWindow();
    restored.on('pageerror', (error) => errors.push(error.stack));
    // Channel 2 works in the second project: the grid shows both channels, and the sidebar each under its own project.
    await showGrid(restored); await restored.waitForFunction(() => document.querySelectorAll('.session-tile').length === 2);
    assert.deepEqual(await restored.locator('.tr-side-group[data-project]').evaluateAll((groups) => groups.map((group) => [group.dataset.project, group.querySelectorAll('.tr-side-row').length])), projects.slice(0, 2).map((folder) => [path.basename(folder), 1]));
    assert.equal(await restored.getByRole('button', { name: 'Start channel', exact: true }).count(), 2);
    const saved = await restored.evaluate(() => window.codingHub.loadWorkspace());
    assert.equal(saved.ok, true);
    assert.equal(saved.value.workspace.rootDirectory, projects[0]);
    assert.equal(saved.value.workspace.layoutMode, 'rows');
    assert.equal(saved.value.workspace.sessions[1].config.model, 'fixture-model');
    assert.deepEqual(saved.value.workspace.sessions[1].binding, { mode: 'independent', cwd: projects[1] });
    assert.equal(saved.value.workspace.sessions.some((item) => 'pid' in item || 'runId' in item), false);
    // A Round Table's partner runs inside its lead's tile and has none of its own; the host saves and loads that workspace.
    {
      const original = saved.value.workspace; const [lead, partner] = original.sessions;
      const table = { ...original, sessions: [{ ...lead, roundTable: { partner: partner.id, driver: 'claude', rounds: 2 } }, { ...partner, config: { ...partner.config, chat: true } }], tiles: [{ sessionId: lead.id, x: 0, y: 0, w: 12, h: 12, minW: 3, minH: 10 }], focusedSessionId: null };
      const savedTable = await restored.evaluate((workspace) => window.codingHub.saveWorkspace(workspace), table);
      assert.equal(savedTable.ok, true, savedTable.error?.message);
      const loadedTable = await restored.evaluate(() => window.codingHub.loadWorkspace());
      assert.equal(loadedTable.ok, true); assert.equal(loadedTable.value.workspace.sessions[0].roundTable.partner, partner.id); assert.equal(loadedTable.value.workspace.tiles.length, 1);
      // A channel without a tile that is nobody's partner is still refused.
      const orphan = await restored.evaluate((workspace) => window.codingHub.saveWorkspace(workspace), { ...table, sessions: [lead, partner] });
      assert.equal(orphan.ok, false);
      assert.equal((await restored.evaluate((workspace) => window.codingHub.saveWorkspace(workspace), original)).ok, true);
    }
    const restoredRules = await restored.evaluate((directories) => window.codingHub.hub({ action: 'rules-read', directories }), projects);
    assert.equal(restoredRules.ok, true); assert.equal(restoredRules.value.content, 'Run relevant tests. Preserve public APIs. Save a handoff.'); assert.equal(restoredRules.value.targets.every((t) => t.applied), true);
    const restoredNotes = await restored.evaluate((project) => window.codingHub.hub({ action: 'memory-list', project }), memoryKey);
    assert.equal(restoredNotes.ok, true); assert.equal(restoredNotes.value.length, 1);
    const restoredUsage = await restored.evaluate(() => window.codingHub.hub({ action: 'usage' }));
    assert.equal(restoredUsage.ok, true); assert.ok(restoredUsage.value.length >= 2);
    const restoredPreferences = await restored.evaluate(() => window.codingHub.hub({ action: 'preferences' }));
    assert.equal(restoredPreferences.ok, true); assert.equal(restoredPreferences.value.driveDirectory, driveFolder);
    const history = await restored.evaluate(() => window.codingHub.listHistory());
    assert.equal(history.ok, true);
    assert.equal(history.value.length, 3);
    assert.equal(history.value.every((run) => run.status === 'completed'), true);
    await openView(restored, 'Session history');
    await restored.waitForFunction(() => document.querySelectorAll('.history-run').length === 3);
    // Concurrent engine discovery can change start order. Select the original
    // Claude run by identity rather than assuming it is the oldest list entry.
    const originalClaudeIndex = history.value.findIndex((run) => run.runId === starts.find((run) => run.engine === 'claude').runId);
    assert.ok(originalClaudeIndex >= 0);
    await restored.locator('.history-run').nth(originalClaudeIndex).click();
    await restored.waitForFunction(() => document.querySelector('pre[aria-label="Saved terminal output"]')?.textContent.includes('ECHO:desktop-first'));
    // Exercise v1.2 workflows against the production bridge and visible UI.
    await restored.getByRole('button', { name: 'Restore launch settings to a channel', exact: true }).click();
    await restored.getByRole('button', { name: 'Confirm restore', exact: true }).click();
    assert.equal(await restored.locator('.session-tile').count(), 3);
    assert.equal(await restored.getByRole('button', { name: 'Start channel', exact: true }).count(), 3);
    await restored.keyboard.press('F1');
    await restored.getByRole('heading', { name: 'Help & AI guide', exact: true }).waitFor();
    await openSettings(restored, 'Appearance and keyboard');
    await restored.getByLabel('Interface scale', { exact: true }).selectOption('110');
    await restored.getByLabel('Information density', { exact: true }).selectOption('compact');
    await restored.getByRole('switch', { name: 'Higher contrast', exact: true }).click();
    assert.equal(await restored.evaluate(() => document.documentElement.dataset.density), 'compact');
    assert.equal(await restored.evaluate(() => document.documentElement.dataset.contrast), 'high');
    await restored.getByLabel('Interface scale', { exact: true }).selectOption('100');
    await restored.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Alt+1');
    await restored.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
    const tree = await restored.evaluate((directory) => window.codingHub.projectTools({ action: 'worktree-create', directory }), projects[0]);
    assert.equal(tree.ok, true); assert.ok(tree.value.branch.startsWith('coding-hub/'));
    assert.equal(await readFile(path.join(tree.value.directory, 'src/main.ts'), 'utf8'), 'export const message = "baseline";\nexport const steady = true;\n');
    const removed = await restored.evaluate((id) => window.codingHub.projectTools({ action: 'worktree-remove', id }), tree.value.id); assert.equal(removed.ok, true);
    await writeFile(path.join(projects[0], 'package.json'), JSON.stringify({ scripts: { test: 'node -e "console.log(456)"' } }));
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    const check = await restored.evaluate((directory) => window.codingHub.projectChecks({ action: 'run', directory, script: 'test' }), projects[0]);
    assert.equal(check.ok, true); assert.equal(check.value.exitCode, 0); assert.ok(check.value.output.includes('456'));
    const audit = await restored.evaluate((directory) => window.codingHub.projectChecks({ action: 'inspect', directory }), projects[0]);
    assert.equal(audit.ok, true); assert.equal(audit.value.rulesApplied, true);
    // Apply shared rules automatically (on): a start in a folder without them applies them there and says so in its reply.
    // Here, after the counts of runs in history: its run is one more.
    const autoRules = path.join(root, 'auto-rules-project'); await mkdir(autoRules);
    const autoStart = await restored.evaluate((cwd) => window.codingHub.startSession({ sessionId: 'rules-auto', cwd, config: { engine: 'codex', model: '', reasoningEffort: null }, cols: 80, rows: 24 }), autoRules);
    assert.equal(autoStart.ok, true, JSON.stringify(autoStart.error)); assert.equal(path.basename(autoStart.value.rulesApplied.directory), 'auto-rules-project'); assert.equal(autoStart.value.rulesApplied.removed, undefined);
    for (const name of ['CLAUDE.md', 'AGENTS.md']) assert.match(await readFile(path.join(autoRules, name), 'utf8'), /Save a handoff\./);
    assert.equal((await restored.evaluate((runId) => window.codingHub.stopSession({ sessionId: 'rules-auto', runId }), autoStart.value.runId)).ok, true);
    await openView(restored, 'Shared memory');
    await restored.getByLabel('Search handoffs', { exact: true }).fill('no-such-handoff');
    // The list filters as the person types; wait for that render rather than checking at once.
    await restored.getByRole('heading', { name: 'No matching handoffs', exact: true }).waitFor();
    await restored.getByLabel('Search handoffs', { exact: true }).fill('');
    await restored.locator('.memory-history .extension-row').first().click();
    await restored.getByRole('button', { name: 'Revise as a new handoff', exact: true }).click();
    await restored.getByLabel('Notes', { exact: true }).fill('Revised handoff from desktop smoke.');
    await restored.getByRole('button', { name: 'Save handoff', exact: true }).click();
    await restored.waitForFunction(() => document.querySelectorAll('.memory-history .extension-row').length === 2);
    const revisions = await restored.evaluate((project) => window.codingHub.hub({ action: 'memory-list', project }), memoryKey);
    assert.equal(revisions.ok, true); assert.ok(revisions.value.some((note) => note.supersedes));
    // A note under the default key, opened from another view, stays selected once Shared memory loads.
    await openView(restored, 'Files');
    await restored.keyboard.press('Control+Shift+P');
    await restored.getByLabel('Search commands', { exact: true }).fill('#Revised handoff from desktop');
    await restored.locator('.tr-command-row').first().waitFor();
    await restored.keyboard.press('Enter');
    await restored.waitForFunction(() => document.querySelector('.memory-history .hub-preview pre')?.textContent === 'Revised handoff from desktop smoke.');
    assert.ok(restoredUsage.value.every((usage) => usage.source && usage.confidence === 'reported'));
    await openView(restored, 'Projects');
    // The page lists the projects first (here, from the channels' folders); the forms are behind Add project.
    await restored.getByRole('article', { name: `Project ${path.basename(projects[0])}`, exact: true }).waitFor();
    await restored.getByRole('button', { name: 'Add project', exact: true }).click();
    await restored.getByLabel('Existing folder path', { exact: true }).fill(projects[0]);
    await restored.getByRole('button', { name: 'Add this path', exact: true }).click();
    // Adding a project (here the open one) lists it and opens nothing (2026-12-07), and the channels stay as they are.
    await restored.getByRole('status').filter({ hasText: `${path.basename(projects[0])} is the open project, and on your list.` }).waitFor();
    await openView(restored, 'Workspace');
    // Every project's channels are in the grid.
    await restored.waitForFunction(() => document.querySelectorAll('.session-tile').length === 3);
    await openView(restored, 'Projects');
    await restored.getByRole('button', { name: 'Add project', exact: true }).click();
    // One way to add at a time (2026-12 audit): New project's form shows once it is chosen.
    await restored.getByRole('group', { name: 'How to add a project' }).getByRole('button', { name: 'New project', exact: true }).click();
    await restored.getByLabel('Project parent folder', { exact: true }).fill(root);
    await restored.getByLabel('New project name', { exact: true }).fill('new-desktop-project');
    await restored.getByLabel('Initialize a Git repository (requires Git)', { exact: true }).uncheck();
    await restored.getByRole('button', { name: 'Create project', exact: true }).click();
    // It is listed, and the open project stays open; its card's Open opens it (1.46.0: the channels already open stay with
    // their own project instead of moving to it).
    const created = restored.getByRole('article', { name: 'Project new-desktop-project', exact: true });
    await created.waitFor();
    assert.equal(path.basename(await restored.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace.rootDirectory)), path.basename(projects[0]));
    await created.getByRole('button', { name: 'Open', exact: true }).click();
    // The workspace is saved once changes settle.
    await waitForPage(restored, async (expected) => (await window.codingHub.loadWorkspace()).value.workspace.rootDirectory === expected, path.join(root, 'new-desktop-project'), 'The new project was not saved as the workspace root.');
    if (process.env.CODING_HUB_TEST_SCREENSHOT) await restored.screenshot({ path: process.env.CODING_HUB_TEST_SCREENSHOT, fullPage: true });
    // The notice asks about a project with notes nobody has said yes or no to, one at a time (read as the window opens and
    // each minute). Keep it here sends nothing; Sync it sends its notes, encrypted as chosen before the restart.
    const undecided = ['garden-plan', 'recipe-box']; const folderOf = (project) => path.join(driveFolder, 'AI-Coding-Hub-Memory', project); const askedNote = [];
    for (const project of undecided) askedNote.push((await restored.evaluate((name) => window.codingHub.hub({ action: 'memory-write', project: name, title: 'First note', content: 'Made up.', author: 'human' }), project)).value.id);
    await restored.reload(); const ask = restored.locator('.sync-ask'); await ask.getByText('Sync garden-plan’s memory?', { exact: true }).waitFor(); assert.equal(await ask.count(), 1); for (const project of undecided) assert.equal(existsSync(folderOf(project)), false);
    if (process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT) await restored.screenshot({ path: process.env.CODING_HUB_TEST_MEMORY_SCREENSHOT.replace('.png', '-notice.png') });
    await ask.getByRole('button', { name: 'Keep it here', exact: true }).click(); await ask.getByText('Sync recipe-box’s memory?', { exact: true }).waitFor(); await ask.getByRole('button', { name: 'Sync it', exact: true }).click(); await ask.waitFor({ state: 'detached' });
    const sent = path.join(folderOf('recipe-box'), askedNote[1] + '.sealed'); for (let i = 0; i < 100 && !existsSync(sent); i++) await new Promise((resolve) => setTimeout(resolve, 100)); assert.equal(existsSync(sent), true, 'Sync it sent the note, encrypted');
    for (const extension of ['.json', '.sealed']) assert.equal(existsSync(path.join(folderOf('garden-plan'), askedNote[0] + extension)), false, 'Keep it here sent a note');
    assert.deepEqual(errors, []);
    const runs = async () => (await readFile(path.join(checked, 'runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
    for (let i = 0; i < 600 && !(await runs()).length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const [checkPid, ...more] = await runs(); assert.ok(checkPid > 1, 'The automatic check saved by the last quit did not run'); assert.deepEqual(more, [], 'It ran more than once'); process.kill(checkPid, 0); assert.equal(existsSync(dueList), false, 'The list was not taken');
    await app.close();
    assert.throws(() => process.kill(checkPid, 0), 'The automatic check outlived Trace'); assert.deepEqual(await runs(), [checkPid], 'It ran again before Trace had quit'); assert.deepEqual(JSON.parse(await readFile(dueList, 'utf8')).checks, [{ folder: checked, sessions: ['smoke'], baseline: null, fixes: 1 }]);
    const blockedStorage = path.join(root, 'not-a-directory');
    await writeFile(blockedStorage, 'Preserve this existing file.');
    app = await _electron.launch({ executablePath: require('electron'), args, env: { ...env, CODING_HUB_STORAGE_DIR: blockedStorage } });
    const degraded = await app.firstWindow();
    degraded.on('pageerror', (error) => errors.push(error.stack));
    await showGrid(degraded); await degraded.waitForFunction(() => document.querySelectorAll('.session-tile').length === 2);
    assert.equal(await degraded.getByRole('alert').count(), 1);
    const unavailable = await degraded.evaluate(() => window.codingHub.loadWorkspace());
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.error.code, 'STORAGE_UNAVAILABLE');
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, projects[0]);
    await degraded.getByRole('button', { name: 'New channel', exact: true }).click(); await degraded.getByLabel('Project', { exact: true }).selectOption({ label: 'Other folder…' });
    await degraded.locator('.tr-side-head').filter({ hasText: path.basename(projects[0]) }).waitFor(); await showGrid(degraded);
    await degraded.locator('.session-tile').first().getByRole('button', { name: 'Start channel', exact: true }).click();
    await degraded.waitForFunction(() => document.querySelector('.session-tile[data-status="running"]'));
    await app.close();
    assert.equal(await readFile(blockedStorage, 'utf8'), 'Preserve this existing file.');
    assert.deepEqual(errors, []);
    // Bots' chats on the Bots page (docs/bots.md, section 22), in a Trace of their own with the stand-in chat CLI.
    await botChatSmoke();
    // A team's room (docs/bots.md, section 23), likewise: a named bot, the lead's hand-off, Stop, a busy bot's queue.
    await botRoomSmoke();
    console.log('PASS: desktop/preload, real PTYs, input/resize/retention/cleanup, SQLite restoration/history, unavailable storage, native file tree/preview/refresh, path rejection, staged/unstaged/untracked/binary Git review, independent repositories, an unchanged Git index, live structured usage/cost, MCP toggles, skill inspection, local handoffs, Drive folder sync, restored integration state, searchable AI help, shared rules for both engines, launch blocking for unapplied rules, update bridge/source edition status, isolated worktrees, recovery settings, project checks, memory revisions/search, usage provenance, accessibility controls, account login without a workspace, private login output excluded from history, typed folder selection, and new local project setup.');
  } catch (error) {
    // First of all: whatever follows may not come to an end.
    console.error('desktop-smoke failed:', error);
    // Print what the visible terminals and alerts said, so a CI failure shows the CLI's own error.
    try {
      const windows = app ? app.windows() : [];
      for (const window of windows) console.error('Visible state at failure:\n' + await window.evaluate(() => [...document.querySelectorAll('.account-terminal, .xterm-rows, [role="alert"], .session-error')].map((node) => `[${node.className || node.getAttribute('role')}] ${node.textContent.trim().slice(-1500)}`).join('\n')));
    } catch { /* The window may already be gone. */ }
    // The terminal output Trace received last, escapes shown, so a missing echo shows what came instead.
    try {
      const window = app && app.windows()[0];
      if (window) console.error('Last terminal output:', JSON.stringify(await window.evaluate(() => (window.testEvents ?? []).filter((event) => event.type === 'data').map((event) => event.data).join('').slice(-4000))));
    } catch { /* The window may already be gone. */ }
    // Resize diagnostics: size reports so far, then a direct resize of the first running session.
    try {
      const window = app && app.windows()[0];
      if (window) console.error('Resize probe:', JSON.stringify(await window.evaluate(async () => {
        const sizes = () => (window.testEvents ?? []).filter((event) => event.type === 'data' && event.data.includes('SIZE:')).map((event) => event.data.match(/SIZE:\d+x\d+/g)).flat();
        const before = sizes(); const started = (window.testEvents ?? []).filter((event) => event.type === 'started');
        const run = started[0]; if (!run) return { before, note: 'no started channel' };
        const result = await window.codingHub.resizeSession({ sessionId: run.sessionId, runId: run.runId, cols: 61, rows: 17 });
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return { before, resize: result.ok ? 'ok' : result.error, after: sizes() };
      })));
    } catch (resizeError) { console.error('Resize probe failed:', resizeError); }
    // Compare how Electron-as-Node behaves inside a pseudoconsole with and without the launch bootstrap.
    try {
      const probe = path.join(root, 'pty-probe.cjs'); await writeFile(probe, 'process.stdout.write("PROBE-READY " + (process.env.ELECTRON_RUN_AS_NODE ?? "cleared") + "\\n"); setTimeout(() => process.exit(0), 300);');
      console.error('PTY probe:', JSON.stringify(await app.evaluate(async (_electron, [file, appRoot]) => {
        const pty = process.getBuiltinModule('node:module').createRequire(appRoot + '/package.json')('node-pty');
        const run = (args) => new Promise((resolve) => { let out = ''; const term = pty.spawn(process.execPath, args, { cols: 80, rows: 24, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }); term.onData((data) => { out += data; }); const timer = setTimeout(() => { try { term.kill(); } catch { /* Gone. */ } resolve({ out: out.slice(-400), timedOut: true }); }, 8000); term.onExit((event) => { clearTimeout(timer); resolve({ out: out.slice(-400), exitCode: event.exitCode }); }); });
        return { plain: await run([file]), bootstrap: await run(['--import=data:text/javascript,delete%20process.env.ELECTRON_RUN_AS_NODE', file]) };
      }, [probe, path.resolve(__dirname, '..')])));
    } catch (probeError) { console.error('PTY probe failed:', probeError); }
    throw error;
  } finally {
    // The time limit stays until Trace has closed.
    await closeOrStop(app); clearTimeout(watchdog);
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
