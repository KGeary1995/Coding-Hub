// Manual check, not part of CI: a discussion Round Table where everyone does their part (1.95) with the real Claude Code,
// Codex and Gemini CLIs on your own logins, in the built app, on a scratch project and scratch Trace data. Uses a little
// of each plan (the Claude seat runs Haiku and leads). Each makes one small file and adds a line to the same README; the
// lead combines them. It checks that every seat worked in a folder of its own, that the result runs, that uncommitted
// work and your branch stay as they were, and that the copies go once the table is closed.
// Usage: npm run build && node scripts/real-shared-work-check.cjs <outDir>
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const { _electron } = require(path.join(repo, 'node_modules/playwright-core'));
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { startTable } = require('./lib/navigate.cjs');
const out = path.resolve(process.argv[2] ?? 'real-shared-work'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-shared-work-'))); const project = path.join(root, 'project'); fs.mkdirSync(project);
const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project, stdio: 'pipe' }).toString().trim();
git('init', '-q'); fs.writeFileSync(path.join(project, 'README.md'), '# Scratch\n\nSmall number helpers.\n'); git('add', '.'); git('commit', '-qm', 'base');
fs.writeFileSync(path.join(project, 'notes.txt'), 'not committed\n'); const head = git('rev-parse', 'HEAD');
// The real Gemini CLI and its own data folder, which NO_DRIVE hides from ordinary tests.
const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODING_HUB_GEMINI_HOME', 'CODING_HUB_TEST_NO_GEMINI']) delete env[key];
const args = ['--user-data-dir=' + path.join(root, 'profile'), repo, '--production'];
const log = []; const note = (step, data) => { log.push({ step, at: new Date().toISOString(), ...data }); console.log(step, JSON.stringify(data).slice(0, 1500)); };
const failures = []; const check = (label, good, detail) => { note(good ? 'ok' : 'FAILED', { label, ...(good ? {} : { detail }) }); if (!good) failures.push(label); };
const shot = async (page, name) => { await page.screenshot({ path: path.join(out, `${name}.png`) }).catch(() => {}); };
const copies = () => git('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9)).filter((folder) => folder !== project);
/** Allows what the agents ask, noting each: they were told to work only on this scratch project. */
const allowAll = async (page) => { for (const button of await page.locator('button.button.primary', { hasText: /^Allow$/ }).all()) if (await button.isVisible().catch(() => false)) { note('allowed', { card: (await button.locator('xpath=ancestor::*[3]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300) }); await button.click().catch(() => {}); } };
(async () => {
  const app = await _electron.launch({ executablePath: require(path.join(repo, 'node_modules/electron')), args, env });
  const page = await app.firstWindow(); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 1000));
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
  page.setDefaultTimeout(60000); const errors = []; page.on('pageerror', (error) => errors.push(String(error).slice(0, 300)));
  try {
    await page.waitForSelector('.tr-empty, .session-tile'); await page.getByRole('button', { name: 'Open project', exact: true }).click(); await page.waitForSelector('.session-tile');
    await startTable(page, 'Round Table', async (panel) => {
      await panel.getByLabel('Seat 1 model', { exact: true }).selectOption('claude-haiku-5-5'); await panel.getByLabel('Seat 2 agent', { exact: true }).selectOption('codex');
      await panel.getByRole('button', { name: 'Add seat', exact: true }).click(); await panel.getByLabel('Seat 3 agent', { exact: true }).selectOption('gemini');
      await panel.getByLabel('Rounds', { exact: true }).selectOption('1'); await panel.getByLabel('After the discussion', { exact: true }).selectOption('everyone'); await shot(page, '01-setup');
    });
    await page.waitForFunction(() => document.querySelector('.table-bar')?.textContent?.includes('Everyone does their part'), null, { timeout: 240000 });
    const seats = copies(); note('open', { bar: (await page.locator('.table-bar').innerText()).replace(/\s+/g, ' '), copies: seats.length }); check('a copy for each seat but the lead', seats.length === 2, seats);
    check('uncommitted work is in each copy', seats.every((folder) => fs.existsSync(path.join(folder, 'notes.txt'))), seats);
    const box = page.getByRole('textbox', { name: 'Message to the Round Table' }); await box.waitFor();
    await box.fill('Share this small job between the three of you, one file each: add.js exports a function add(a, b); subtract.js exports subtract(a, b); multiply.js exports multiply(a, b). Plain CommonJS, a few lines each, with module.exports = { name }. Whoever writes a file also adds one line about it at the end of README.md. The one who combines the work also writes test.js, which checks all three with node:assert and prints OK. Keep the discussion to who does what. Work only in the folder you run in, install nothing and do not commit.');
    await box.press('Enter'); const end = Date.now() + 12 * 60000; let seen = ''; let worked = false; let quiet = 0;
    while (Date.now() < end && quiet < 3) {
      await allowAll(page); const status = (await page.locator('.table-bar .table-status').last().innerText().catch(() => '')).trim();
      if (status !== seen) { seen = status; note('status', { status }); if (!/Your turn/i.test(status)) worked = true; await shot(page, `02-${log.length}`); }
      quiet = worked && /Your turn/i.test(status) ? quiet + 1 : 0; await page.waitForTimeout(1500);
    }
    check('the table finished', quiet >= 3, seen); const text = await page.locator('.chat-view.at-table .chat-thread').last().innerText().catch(() => ''); fs.writeFileSync(path.join(out, 'thread.txt'), text); await shot(page, '03-done');
    const parts = git('for-each-ref', '--format=%(refname) %(objectname:short)', 'refs/trace/table').split('\n').filter((line) => line && !line.includes('/base ')).map((line) => { const [ref, commit] = line.split(' '); return { ref: ref.slice(17), files: git('show', '--format=', '--name-only', commit).split('\n') }; });
    note('parts', { parts }); check('each seat but the lead handed over a part', new Set(parts.map((part) => part.ref.split('/')[0])).size === 2, parts);
    check('all three files are in the project folder', ['add.js', 'subtract.js', 'multiply.js', 'test.js'].every((name) => fs.existsSync(path.join(project, name))), fs.readdirSync(project));
    let ran = ''; try { ran = execFileSync('node', ['-e', "const assert=require('node:assert');const {add}=require('./add.js'),{subtract}=require('./subtract.js'),{multiply}=require('./multiply.js');assert.equal(add(2,3),5);assert.equal(subtract(5,3),2);assert.equal(multiply(2,3),6);console.log('OK')"], { cwd: project, stdio: 'pipe' }).toString().trim(); } catch (error) { ran = String(error.stderr ?? error).slice(0, 600); }
    check('what they wrote works together', ran === 'OK', ran);
    const readme = fs.readFileSync(path.join(project, 'README.md'), 'utf8'); check('README.md has every line, once', ['add.js', 'subtract.js', 'multiply.js'].every((name) => readme.split('\n').filter((line) => line.includes(name)).length === 1), readme);
    check('the branch is as it was', git('rev-parse', 'HEAD') === head, git('log', '--oneline', '-5')); check('uncommitted work is as it was', fs.readFileSync(path.join(project, 'notes.txt'), 'utf8') === 'not committed\n');
    await page.getByRole('button', { name: 'Close the Round Table', exact: true }).click(); await page.getByRole('button', { name: 'Close table', exact: true }).click();
    const gone = Date.now() + 60000; while (copies().length && Date.now() < gone) await page.waitForTimeout(500); check('the copies go once the table is closed', copies().length === 0, copies()); await shot(page, '04-closed');
    check('no page errors', errors.length === 0, errors);
  } catch (error) { failures.push('error'); note('error', { error: String(error).slice(0, 900), errors }); await shot(page, '99-error'); }
  finally {
    fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 2));
    const child = app.process(); const timer = setTimeout(() => { note('FAILED', { label: 'Trace ends when it is closed' }); process.exitCode = 1; child.kill('SIGKILL'); }, 60000); await app.close().catch(() => {}); clearTimeout(timer); await removeFolder(root);
  }
  console.log(failures.length ? `FAILED: ${failures.join('; ')}` : 'PASS'); if (failures.length) process.exitCode = 1;
})();
