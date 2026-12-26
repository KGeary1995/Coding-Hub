const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView, addChannel, tileControl, showGrid } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-workbench-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'project');
  await Promise.all([bin, project].map((folder) => fs.mkdir(folder)));
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  for (const engine of ['claude', 'codex']) {
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...(engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex').split('/'));
      await fs.mkdir(packageRoot, { recursive: true }); await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } }));
      await fs.writeFile(path.join(packageRoot, 'fixture.cjs'), fixture); await fs.writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await fs.writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  }
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  const native = async (page, method, request) => { const result = await page.evaluate(({ method, request }) => window.codingHub[method](request), { method, request }); assert.equal(result.ok, true, result.error?.message); return result.value; };
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); let page = await app.firstWindow(); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await page.getByRole('button', { name: 'Use channels without a project', exact: true }).click(); assert.equal(await page.locator('.tr-empty').count(), 0); await showGrid(page);
    await (await tileControl(page, 'Engine settings for channel 1')).click();
    await page.locator('.session-tile').first().getByLabel('Working folder', { exact: true }).selectOption('independent');
    await page.locator('.session-tile').first().getByLabel('Repository path', { exact: true }).fill(project);
    await (await tileControl(page, 'Engine settings for channel 1')).click();
    assert.equal(await page.locator('.tr-empty').count(), 0);
    await page.evaluate(() => localStorage.removeItem('coding-hub-setup-complete'));
    await openView(page, 'Projects');
    await openView(page, 'Workspace');
    await page.waitForFunction(() => localStorage.getItem('coding-hub-setup-complete') === 'true');
    assert.equal(await page.locator('.tr-empty').count(), 0, 'An independent repository also completes project setup');
    await openView(page, 'AI coaching');
    await page.getByLabel('Prompt wording', { exact: true }).fill('Just fix the component'); await page.getByLabel('Prompt outcome notes', { exact: true }).fill('Needed two retries');
    await page.getByRole('button', { name: 'Save prompt example', exact: true }).click(); await page.getByRole('checkbox', { name: 'Include prompt Just fix the component', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Review coaching report', exact: true }).click();
    assert.equal((await page.getByLabel('Reviewed coaching report', { exact: true }).textContent()).includes('Just fix the component'), false);
    await page.getByRole('checkbox', { name: 'Include prompt Just fix the component', exact: true }).check();
    assert.equal((await page.getByLabel('Reviewed coaching report', { exact: true }).textContent()).includes('Just fix the component'), true);
    assert.equal(await page.getByRole('button', { name: 'Prepare Codex coaching', exact: true }).isDisabled(), true);
    if (process.env.CODING_HUB_COACHING_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_COACHING_SCREENSHOT });
    await page.getByRole('checkbox', { name: 'Approve sharing coaching report through my CLI', exact: true }).check();
    await page.getByRole('button', { name: 'Prepare Codex coaching', exact: true }).click(); await page.locator('.session-tile').nth(2).waitFor();
    assert.equal(await page.locator('.session-tile[data-status="running"]').count(), 0, 'Preparing a report must not launch a provider CLI');
    await page.evaluate(() => { window.events = []; window.codingHub.onSessionEvent((event) => window.events.push(event)); });
    const tile = page.locator('.session-tile').nth(2); await tile.getByRole('button', { name: 'Start channel', exact: true }).click();
    // READY can be in scrollback in a short software-rendered tile. Verify the
    // received startup event and the latest rendered size line independently.
    await page.waitForFunction(() => window.events.some((event) => event.type === 'data' && event.data.includes('READY')));
    await page.waitForFunction(() => document.querySelectorAll('.session-tile')[2].querySelector('.xterm').textContent.includes('SIZE:'));
    assert.equal(await page.evaluate(() => window.events.filter((event) => event.type === 'data').some((event) => event.data.includes('ECHO:'))), false, 'Start must not auto-answer trust prompts or send coaching');
    await tile.getByRole('button', { name: 'Send coaching request', exact: true }).click();
    await page.waitForFunction(() => window.events.some((event) => event.type === 'data' && event.data.includes('ECHO:Read COACHING_REPORT.md')));
    // The channel tile: state badge, an output trace drawn from real output, and a detail row that waits for the header.
    // Working is only a turn under way (1.72): the fixture CLI echoes and never shows a turn (no screen or OSC 7501 signal), so it is Ready.
    assert.equal(await tile.getByRole('status', { name: 'Channel 3 ready', exact: true }).textContent(), 'Ready');
    await page.waitForFunction(() => { const ys = [...document.querySelectorAll('.session-tile')[2].querySelector('.tr-scope-trace').getAttribute('d').matchAll(/ (-?[\d.]+)/g)].map((match) => Number(match[1])); return new Set(ys).size > 1; });
    await page.mouse.move(1, 1);
    const detail = tile.locator('.tr-tile-detail'); const more = tile.getByRole('button', { name: 'Controls of channel 3', exact: true });
    // The controls row is closed until its button opens it. Pointing at the header does not show it: it once floated over
    // the terminal's first lines for as long as the pointer was there.
    await tile.locator('.tr-tile-head').hover({ position: { x: 12, y: 12 } }); await page.waitForTimeout(300);
    assert.equal(await detail.isVisible(), false, 'Pointing at the header opened the controls row');
    // Opened, the row has its own place: clear of the header's state badge and action buttons, and above the terminal, not on it.
    const detailShown = async () => {
      if (await more.getAttribute('aria-expanded') === 'false') await more.click();
      await detail.waitFor();
      const { row, others, well } = await tile.evaluate((element) => { const box = (node) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; }; return { row: box(element.querySelector('.tr-tile-detail')), others: [...element.querySelectorAll('.tr-state-chip, .tr-tile-head .tr-action')].map(box), well: box(element.querySelector('.terminal-frame')) }; });
      assert.ok(row.bottom - row.top >= 22, `The controls row is ${row.bottom - row.top} px high`);
      for (const other of others) assert.ok(other.right <= row.left || other.left >= row.right || other.bottom <= row.top || other.top >= row.bottom, 'The controls row lies over the header');
      assert.ok(row.bottom <= well.top + 1, `The controls row lies over the terminal: it ends at ${row.bottom} and the terminal starts at ${well.top}`);
    };
    await detailShown();
    // In plain words; the process ID is in the facts' tooltip, with the folder's whole path.
    assert.match(await detail.textContent(), /^Running · Folder /); assert.match(await detail.locator('.tr-detail-facts').getAttribute('title'), / · Process ID \d+$/);
    await more.click(); assert.equal(await detail.isVisible(), false, 'The controls button did not close the row');
    // Held open by the settings it opened, the row closes with them at one press: the button never does nothing.
    await (await tileControl(tile, 'Engine settings for channel 3')).click(); await tile.locator('.session-config').waitFor();
    await more.click(); assert.equal(await detail.isVisible(), false, 'The controls button did not close a row its settings held open'); assert.equal(await tile.locator('.session-config').count(), 0, 'The controls button left the settings open');
    await page.mouse.move(1, 1);
    // Enter on the tile itself moves into its terminal.
    await tile.focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea') && document.activeElement.closest('.session-tile') === document.querySelectorAll('.session-tile')[2]);
    // Ctrl+Shift+P opens the command menu from a terminal that has the keyboard (checked in 1.31.5: it does).
    await tile.locator('.xterm-helper-textarea').focus(); await page.keyboard.press('Control+Shift+P'); await page.getByRole('dialog', { name: 'Workspace commands' }).waitFor();
    await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: 'Workspace commands' }).waitFor({ state: 'detached' });
    // An approval request shows on the tile until the person answers in the terminal.
    await tile.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('need-approval'); await page.keyboard.press('Enter');
    await tile.locator('.session-attention').getByText('Approval requested: npm test', { exact: true }).waitFor();
    assert.equal(await tile.getByRole('status', { name: 'Channel 3 needs you', exact: true }).textContent(), 'Needs you');
    assert.equal(await tile.getAttribute('data-state'), 'waiting');
    const toast = page.locator('.tr-toast.waiting');
    // The sidebar lists it under Needs you, on every page; while its tile is not on screen a notice says it too.
    await openView(page, 'Changes'); assert.match(await page.locator('.tr-side-needing .tr-side-row').getAttribute('title'), /CH3 .*\nApproval requested: npm test/s); await toast.waitFor(); assert.match(await toast.textContent(), /Approval requested: npm test/);
    await openView(page, 'Workspace'); await toast.waitFor({ state: 'detached' });
    // With the sidebar hidden its tile says so itself (the strip, the badge), so no notice is drawn; the status bar always
    // says it, in Needs you, its only alert (the chip's tooltip names what waits).
    await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
    assert.match(await page.locator('.needs-you-cell').getAttribute('title'), /CH3 needs approval/);
    assert.equal(await page.locator('.tr-sb-alert').count(), 0, 'The status bar has one alert, Needs you');
    assert.equal(await toast.count(), 0, 'A channel whose tile is on screen raises no notice');
    // On another page its tile is not on screen: the notice is drawn there, and leaves again back on the workspace.
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('g'); await page.keyboard.press('c');
    assert.match(await toast.textContent(), /CH3 needs approval.*Approval requested: npm test/);
    await page.keyboard.press('g'); await page.keyboard.press('w');
    await tile.locator('.session-attention').waitFor(); await toast.waitFor({ state: 'detached' });
    // With another channel isolated, Needs you's Answer reveals the waiting channel and focuses its terminal.
    await (await tileControl(page, 'Isolate channel 1')).click();
    await page.waitForFunction(() => document.querySelectorAll('.session-tile').length === 1);
    // Hidden behind the isolated channel, CH3 has its notice.
    assert.match(await toast.textContent(), /CH3 needs approval.*Approval requested: npm test/);
    await page.locator('.needs-you-cell').click(); await page.locator('.needs-you-list li', { hasText: 'CH3 needs approval' }).getByRole('button', { name: 'Answer', exact: true }).click();
    await page.locator('.session-tile .session-attention').getByText('Approval requested: npm test', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea') && document.activeElement.closest('.session-tile')?.textContent.includes('Approval requested'));
    // Its tile is on screen again, so the notice has left.
    await toast.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Show the sidebar', exact: true }).click(); await showGrid(page);
    await page.waitForFunction(() => document.querySelectorAll('.session-tile').length === 3);
    await tile.getByRole('button', { name: 'Answer in terminal', exact: true }).click(); await page.keyboard.type('y'); await page.keyboard.press('Enter');
    await tile.locator('.session-attention').waitFor({ state: 'detached' });
    await toast.waitFor({ state: 'detached' });
    // The command menu: a leading @ limits results to channels, and Enter jumps into that channel's terminal.
    await page.mouse.click(2, 300); await page.keyboard.press('Control+Shift+P');
    await page.getByLabel('Search commands', { exact: true }).fill('@CH3');
    assert.equal(await page.getByRole('button', { name: 'Channels', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await page.getByRole('option').allTextContents(), [await page.getByRole('option').first().textContent()]);
    assert.match(await page.getByRole('option').first().textContent(), /^›CH3 · /, 'its state glyph: Ready (›), as the fixture shows no turn under way');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea') && document.activeElement.closest('.session-tile') === document.querySelectorAll('.session-tile')[2]);
    await tile.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('fail-launch'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.session-tile')[2].querySelector('.session-error')?.textContent.includes('fixture invalid model'));
    // The failed tile is on screen: Retry is in its header, and no notice is drawn.
    await tile.getByRole('button', { name: 'Retry', exact: true }).waitFor(); assert.equal(await page.locator('.tr-toast.failed').count(), 0, 'A failed channel whose tile is on screen raises no notice');
    // With an error line under the header the row, opened, stands over the line: it never covers the line or its button.
    await detailShown(); await page.mouse.move(1, 1);
    assert.equal(await tile.locator('.session-error button').first().evaluate((button) => { const { left, top, width, height } = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(left + width / 2, top + height / 2)); }), true, 'The failed channel’s error button is covered');
    // A short tile can push the repeated error into scrollback (the Windows console repaints the main screen
    // first), so scroll back a line at a time until it is in view, as a user would.
    await tile.locator('.xterm-screen').hover();
    for (let attempt = 0; !(await tile.locator('.xterm').textContent()).includes('fixture invalid model'); attempt++) { assert.ok(attempt < 60, 'The CLI error never appeared in the terminal'); if (attempt >= 20) await page.mouse.wheel(0, -20); await page.waitForTimeout(100); }
    await tile.getByRole('button', { name: 'Use Codex CLI defaults', exact: true }).click();
    assert.ok((await tile.textContent()).includes('Model and reasoning overrides cleared'));
    await app.close(); app = null;
    app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    assert.equal(await page.locator('.tr-empty').count(), 0); assert.equal((await native(page, 'coaching', { action: 'list' })).length, 1);
    console.log('PASS: coding tiles, curated coaching selection/review/consent, separate idle report channel, explicit request delivery, approval requests answered in the terminal, visible alternate-screen Codex failures, default-settings recovery, and persistent setup dismissal. Fixture CLIs; provider outcomes are not measured.');
  } catch (error) {
    // Print what each tile showed, so a CI failure includes the CLI's own output and the app's diagnostic.
    try { for (const window of app ? app.windows() : []) console.error('Visible state at failure:\n' + await window.evaluate(() => [...document.querySelectorAll('.session-tile')].map((tile, index) => `tile ${index}: error=${JSON.stringify(tile.querySelector('.session-error')?.textContent ?? null)} terminal=${JSON.stringify((tile.querySelector('.xterm-rows')?.textContent ?? '').slice(-600))}`).join('\n') + '\nevents=' + JSON.stringify((window.events ?? []).filter((event) => event.type !== 'data' || /Error|fixture/.test(event.data)).slice(-12)))); } catch { /* The window may be gone. */ }
    throw error;
  } finally { await app?.close().catch(() => {}); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
