// Cloud sessions end to end, against stand-in CLIs (scripts/fixtures/cloud-cli.cjs): a Claude Code session started from the
// start screen, read, written to, given another model and effort, and continued here in its own copy with the shared rules
// applied only once Claude Code has begun; a Codex task whose changes are applied; and Gemini's remote agent as a terminal.
// Set CLOUD_SMOKE_SHOTS to a folder to keep a screenshot of each stage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');
const { openProject } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');

const FIXTURE = path.join(__dirname, 'fixtures', 'cloud-cli.cjs'); const SHOTS = process.env.CLOUD_SMOKE_SHOTS;
const PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-cloud-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'website'); const logFile = path.join(root, 'cloud.log'); const home = path.join(root, 'home');
  await Promise.all([bin, project, home].map((folder) => fs.mkdir(folder))); await fs.writeFile(logFile, ''); if (SHOTS) await fs.mkdir(SHOTS, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, stdio: 'pipe' });
  await fs.writeFile(path.join(project, 'contact.html'), '  <label>Msg</label>\n'); await fs.writeFile(path.join(project, 'CLAUDE.md'), '# Website\n'); git('init', '-b', 'main'); git('add', '.'); git('commit', '-m', 'Fixture');
  // On Windows agy is a program of its own, which a script cannot stand in for: Gemini's part is left out there.
  for (const [engine, command] of [['claude', 'claude'], ['codex', 'codex'], ...(process.platform === 'win32' ? [] : [['gemini', 'agy']])]) {
    const wrapper = `process.env.CLOUD_SMOKE_ENGINE = ${JSON.stringify(engine)}; require(${JSON.stringify(FIXTURE)});`;
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...PACKAGES[engine].split('/')); await fs.mkdir(packageRoot, { recursive: true });
      await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } })); await fs.writeFile(path.join(packageRoot, 'fixture.cjs'), wrapper); await fs.writeFile(path.join(bin, command + '.cmd'), '@echo off\r\n');
    } else await fs.writeFile(path.join(bin, command), '#!/usr/bin/env node\n' + wrapper, { mode: 0o755 });
  }
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_TEST_NO_GEMINI: '', HOME: home, USERPROFILE: home, CLOUD_SMOKE_LOG: logFile, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production']; if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const runs = async (kind) => (await fs.readFile(logFile, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => !kind || entry.kind === kind);
  const until = async (check, message, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { const last = await check(); if (last) return last; await sleep(150); } throw new Error('Timed out: ' + message); };
  let app; let page; const errors = []; const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
  const watchdog = setTimeout(() => { console.error('cloud-smoke: no result after 4 minutes; stopping.'); app?.process().kill('SIGKILL'); process.exit(1); }, 240000);
  const start = () => page.getByRole('button', { name: 'Start', exact: true }); const row = (title) => page.locator('.tr-side-row[data-cloud]').filter({ hasText: title });
  const newInCloud = async (agent, text) => {
    await page.locator('.tr-side-start').click(); await page.locator('.tr-new textarea').fill(text); await page.getByRole('combobox', { name: 'Agent and account', exact: true }).selectOption({ label: agent }); await page.getByRole('combobox', { name: 'Where it works', exact: true }).selectOption('cloud');
  };
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await app.evaluate(({ dialog, shell }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); globalThis.asked = []; dialog.showMessageBox = async (...given) => { globalThis.asked.push(given.at(-1).detail); return { response: 1 }; }; globalThis.opened = []; shell.openExternal = async (url) => { globalThis.opened.push(url); }; }, project);
    await openProject(page);
    // Shared rules that every channel's folder must have: a cloud session that goes on here must not meet them too early.
    const saved = await page.evaluate(async (directory) => { const read = await window.codingHub.hub({ action: 'rules-read', directories: [directory] }); return window.codingHub.hub({ action: 'rules-save', content: 'Say so when unsure.', revision: read.value.revision, targets: [] }); }, project); assert.equal(saved.ok, true, JSON.stringify(saved));

    await newInCloud('Claude Code', '- Find out why the Windows test stops.\nChange nothing yet.'); await page.getByRole('combobox', { name: 'What it may do', exact: true }).selectOption('plan'); await page.getByText('It works on a copy from GitHub', { exact: false }).waitFor(); await shot('1-start-claude'); await start().click();
    await page.getByRole('heading', { name: 'Find why the test stops', exact: true }).waitFor(); const [began] = await runs('start'); const claudeAsked = await app.evaluate(() => globalThis.asked); assert.equal(claudeAsked.length, 1); assert.match(claudeAsked[0], /Claude Code[^]*Find out why the Windows test stops[^]*may upload/); assert.equal(began.terminal, true); assert.deepEqual(began.args, ['--permission-mode', 'plan', '--cloud=- Find out why the Windows test stops.\nChange nothing yet.']);
    await page.getByRole('button', { name: 'Check now', exact: true }).click(); await page.getByText('Three of the last twelve runs', { exact: false }).waitFor(); await page.locator('.chat-tool.error').waitFor(); await until(async () => !/Working/.test(await row('Find why').innerText()), 'its line says it no longer works'); await shot('2-claude');

    const model = page.locator('.cloud-view .chat-model:not(.cloud-level)'); await model.click(); await page.locator('[role="menuitemradio"]').first().waitFor(); await shot('3-model-menu'); await page.getByRole('menuitemradio', { name: 'High effort', exact: true }).click();
    await until(async () => (await runs('send')).some((run) => run.text === '/effort high'), 'the effort is asked for'); await page.locator('.cloud-view .chat-model.asked').waitFor(); await page.getByText('Set effort level to high', { exact: false }).waitFor({ timeout: 30000 }); assert.equal(await page.locator('.cloud-view .chat-model.asked').count(), 0); assert.match(await model.innerText(), /High/);
    const box = page.getByRole('textbox', { name: 'Message to the session in the cloud', exact: true }); await box.fill('Compare a good and a bad run'); await box.press('Enter'); await until(async () => (await box.inputValue()) === '', 'the message left the box'); assert.equal((await runs('send')).at(-1).text, 'Compare a good and a bad run');
    await page.getByText('The bad runs never report', { exact: false }).waitFor({ timeout: 30000 }); assert.equal(await page.locator('.chat-message.user').filter({ hasText: 'Compare a good' }).count(), 1); await shot('4-answered'); if (SHOTS) { await page.setViewportSize({ width: 700, height: 700 }); await shot('4-narrow'); await page.setViewportSize({ width: 1520, height: 948 }); }
    await page.getByRole('button', { name: /^Access: Plan only/ }).click(); await until(async () => (await app.evaluate(() => globalThis.opened)).includes('https://claude.ai/code/session_01FixtureFixture'), 'its page opens');

    await page.getByRole('button', { name: /^Continue on/ }).click(); await page.locator('.session-tile .chat-view').waitFor({ timeout: 60000 }); const here = await until(async () => (await runs('teleport'))[0], 'Claude Code goes on here'); assert.equal(here.changed, ''); assert.notEqual(here.cwd, project); await page.getByText('Goes on from the cloud', { exact: true }).waitFor();
    await until(async () => (await fs.readFile(path.join(here.cwd, 'CLAUDE.md'), 'utf8')).includes('Say so when unsure.'), 'the shared rules are applied once it has begun'); await page.locator('.session-tile textarea').fill('Go on'); await page.locator('.session-tile textarea').press('Enter'); await page.getByText('Going on from the cloud.', { exact: false }).waitFor(); await shot('5-continued');

    await newInCloud('Codex', 'Tidy up the contact page'); assert.equal(await start().isDisabled(), true); await page.getByRole('textbox', { name: 'Codex environment', exact: true }).fill('website'); await shot('6-start-codex'); await start().click();
    await page.getByRole('heading', { name: 'Tidy up the contact page', exact: true }).waitFor(); assert.match((await app.evaluate(() => globalThis.asked)).at(-1), /Codex[^]*Environment website\nTidy up the contact page/); await page.getByRole('button', { name: 'Check now', exact: true }).click(); await page.getByText('1 file, 1 line added, 1 removed', { exact: false }).waitFor(); await shot('7-codex'); await page.getByRole('button', { name: /^Apply to website/ }).click(); await page.getByText('Applied task locally', { exact: false }).waitFor(); assert.match(await fs.readFile(path.join(project, 'contact.html'), 'utf8'), /Your message/);

    if (process.platform !== 'win32') {
      await newInCloud('Gemini', '- Look around'); await page.getByRole('combobox', { name: 'What it may do', exact: true }).selectOption('edits'); await shot('8-start-gemini'); await start().click(); const agent = await until(async () => (await runs('other')).find((run) => run.engine === 'gemini'), 'Gemini starts');
      assert.equal(agent.terminal, true); assert.deepEqual(agent.args, ['--remote-agent', '--mode', 'accept-edits', '--prompt-interactive=- Look around']); assert.match((await app.evaluate(() => globalThis.asked)).join('\n'), /Look around/); await page.locator('.session-tile .xterm').waitFor(); await shot('9-gemini');
    }
    // Kept over a restart of the window, and only taken off Trace's list when removed.
    await page.reload(); await row('Find why').waitFor(); await row('Find why').click({ button: 'right' }); await page.getByRole('menuitem', { name: /^Remove from Trace/ }).click(); await page.getByRole('button', { name: 'Remove', exact: true }).click(); await row('Find why').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []); console.log('Cloud sessions: Claude Code, Codex' + (process.platform === 'win32' ? '' : ' and Gemini') + ' passed.');
  } catch (error) { console.error(error); console.error('On screen:\n' + await page?.evaluate(() => document.body.innerText.slice(0, 3000)).catch(() => '')); console.error(JSON.stringify(await runs(), null, 1).slice(-3000)); await shot('failed').catch(() => {}); process.exitCode = 1; }
  finally { clearTimeout(watchdog); const child = app?.process(); const late = setTimeout(() => child?.kill('SIGKILL'), 20000); await app?.close().catch(() => {}); clearTimeout(late); await removeFolder(root); }
})();
