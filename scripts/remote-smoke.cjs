const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView, openSettings, startTable, tileControl, openProject } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { closeOrStop } = require('./lib/quit.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { openPhoneWindow } = require('./lib/phone-window.cjs');
const { chatBot } = require('./lib/bot-chat-fixture.cjs');
/** Not Trace's own port (47821), so the test also runs while an installed Trace is open. */
const PORT = 47831;
// Phone remote end to end: turn it on, pair a "phone" (a second window on the remote's page), watch a channel, answer
// its approval prompt from the phone, and remove the phone. Tailscale is not installed here; the page is reached on
// loopback, which the remote also accepts.
/** The longest the whole run may take before it fails on its own. */
const WATCHDOG_MS = 8 * 60000;
(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-remote-'))); const bin = path.join(root, 'bin'); const project = path.join(root, 'project');
  await Promise.all([bin, project].map((folder) => fs.mkdir(folder)));
  // A Git project, so Undo last turn keeps copies of its files.
  require('node:child_process').execFileSync('git', ['init', '-q', project]);
  const terminalFixture = await fs.readFile(path.join(__dirname, 'fixtures/interactive-cli.cjs'), 'utf8');
  // Claude's stand-in is the structured (chat) fixture when started as a chat channel, else the terminal one.
  const chatFixture = await fs.readFile(path.join(__dirname, 'fixtures/claude-stream-fixture.cjs'), 'utf8');
  const claudeFixture = `if (process.argv.includes('--input-format')) {
${chatFixture}
} else {
${terminalFixture.replace('--resume <uuid>', '--resume <uuid> --fork-session')}
}`;
  for (const engine of ['claude', 'codex']) {
    const fixture = engine === 'claude' ? claudeFixture : terminalFixture;
    if (process.platform === 'win32') {
      const packageRoot = path.join(bin, 'node_modules', ...(engine === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex').split('/'));
      await fs.mkdir(packageRoot, { recursive: true }); await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({ bin: { [engine]: 'fixture.cjs' } }));
      await fs.writeFile(path.join(packageRoot, 'fixture.cjs'), fixture); await fs.writeFile(path.join(bin, engine + '.cmd'), '@echo off\r\n');
    } else await fs.writeFile(path.join(bin, engine), '#!/usr/bin/env node\n' + fixture, { mode: 0o755 });
  }
  // The computer counts as in use (no idle time): opening a channel on the phone still draws it at the phone's size at
  // once. A phone's automatic request, which the desktop wins, is covered by linked-computers.test.ts.
  // Its Tailscale is only ever the fake written below (none until then), never the person's own.
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_TAILSCALE: path.join(bin, 'tailscale'), CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_DESKTOP_IDLE: '0', CODING_HUB_TEST_REMOTE_PORT: String(PORT) }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  // It takes under a minute on the Windows runner. An Electron error box once held it for the job's whole 60 minutes, so
  // past this it closes the app and fails, saying so (the workflow step has its own limit too).
  const watchdog = setTimeout(() => { console.error(`remote-smoke: no result after ${WATCHDOG_MS / 60000} minutes; stopping.`); process.exitCode = 1; void Promise.resolve(app?.close()).catch(() => {}).finally(() => process.exit(1)); }, WATCHDOG_MS);
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(20000);
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await app.evaluate(({ dialog }, project) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] }); }, project);
    await openProject(page); await page.waitForSelector('.session-tile');

    // Off by default: nothing listens until it is turned on.
    assert.equal(await fetch(`http://127.0.0.1:${PORT}/`).then(() => 'open', () => 'closed'), 'closed');
    await openSettings(page, 'Phone and computers');
    const card = page.locator('.phone-access'); await card.scrollIntoViewIfNeeded();
    await card.getByRole('switch', { name: 'Allow paired phones to read and type into channels', exact: true }).check();
    await card.locator('.storage-status').filter({ hasText: /Needs Tailscale|Ready/ }).waitFor();
    assert.match(await card.textContent(), /tailscale\.com\/download|Connected as/);
    await card.getByRole('button', { name: 'Pair a phone', exact: true }).click();
    const code = (await card.locator('p.phone-code').textContent()).replace(/\s/g, '');
    assert.match(code, /^[A-HJ-NP-Z2-9]{10}$/); assert.equal(await card.getByRole('img', { name: /QR code/ }).count(), 1);
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/api/channels`)).status, 401, 'The API needs a paired device key');

    // Trace keeps this computer awake while plugged in, only once something is paired with it.
    const held = () => app.evaluate(({ powerSaveBlocker }) => Array.from({ length: 20 }, (_, id) => powerSaveBlocker.isStarted(id)).includes(true)); assert.equal(await held(), false, 'Nothing is paired, so the computer may sleep');
    // The "phone": a separate window on the remote page, opened by the pairing link.
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#pair=${code}`);
    let phone; for (let i = 0; i < 50 && !phone; i++) { phone = app.windows().find((item) => item.url().startsWith(`http://127.0.0.1:${PORT}`)); if (!phone) await new Promise((resolve) => setTimeout(resolve, 100)); }
    phone.setDefaultTimeout(20000); await phone.waitForLoadState();
    /** Stop from the phone: the Channel sheet's Stop, then Stop now, as a person must (it asks once more). */
    const stopFromPhone = async (label) => {
      await phone.getByRole('button', { name: new RegExp(`^Channel ${label}:`) }).click(); const sheet = phone.getByRole('dialog', { name: 'Channel settings' });
      await sheet.getByRole('button', { name: `Stop ${label}`, exact: true }).click(); await sheet.getByRole('button', { name: 'Stop now', exact: true }).click(); await sheet.waitFor({ state: 'detached' });
    };
    const codexId = await page.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace.sessions[1].id);
    await phone.route('**/api/channel-usage', route => route.fulfill({ json: { [codexId]: { model: 'gpt-6.3-astra', tokens: 184000, cost: 2.06, context: { used: 68000, limit: 100000 } } } }), { times: 1 });
    assert.equal(await phone.locator('#code').inputValue(), code);
    await phone.getByRole('button', { name: 'Pair', exact: true }).click();
    await phone.locator('#channel-list button').first().waitFor();
    const facts = phone.locator('#channel-list .facts').filter({ hasText: 'tok today' });
    await facts.locator('.ctx-meter').waitFor();
    assert.equal(await facts.evaluate(el => [...el.querySelectorAll('small')].every(part => part.scrollWidth <= part.clientWidth + 1 && part.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1)), true, 'usage wraps without clipping tokens or cost');
    assert.match(await phone.locator('#channel-list').textContent(), /CH1.*Claude Code.*CH2.*Codex/);
    await card.getByRole('list', { name: 'Paired phones' }).getByText('Phone', { exact: true }).waitFor();
    // Alerts: the phone app installs its service worker and offers the switch (push services are not reachable here).
    await phone.locator('#alerts-switch').waitFor();
    assert.match(await phone.evaluate(async () => (await navigator.serviceWorker.ready).active.scriptURL), /\/sw\.js$/);
    // Tapping an alert opens the app at its channel (the service worker's /#channel= link) once the channel list arrives.
    const claudeId = await page.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace.sessions[0].id);
    await phone.evaluate((id) => { location.hash = 'channel=' + encodeURIComponent(id); location.reload(); }, codexId);
    await phone.locator('#channel-title').filter({ hasText: 'CH2' }).waitFor();
    assert.equal(new URL(phone.url()).hash, '', 'the alert link is cleared once used');
    // A watch-only phone (no Can start and stop agents) gets no keys and no message box, only the line saying how to allow it.
    await phone.locator('#watch-only').filter({ hasText: 'This phone can watch only.' }).waitFor();
    assert.equal(await phone.locator('.compose').isVisible(), false, 'no message box on a watch-only phone');
    assert.equal(await phone.getByRole('button', { name: 'Esc', exact: true }).isVisible(), false, 'no keys on a watch-only phone');
    const watching = await phone.evaluate(async () => (await fetch('/api/input', { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'x', runId: 'y', data: 'z' }) })).status);
    assert.equal(watching, 403, 'the computer refuses input from a watch-only phone');
    // Allowed to start and stop agents, it may type, press keys and answer.
    const allowTyping = card.getByRole('switch', { name: 'Can start and stop agents' }); await allowTyping.click();
    for (let i = 0; i < 100 && !(await allowTyping.isChecked()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    await phone.locator('.compose').waitFor({ state: 'visible' }); assert.equal(await phone.locator('#watch-only').isVisible(), false);
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').first().waitFor();

    // Start the Codex channel on the computer, follow it on the phone, and answer its approval prompt from the phone.
    const tile = page.locator('.session-tile').filter({ has: page.getByRole('status', { name: /^Channel 2 / }) }); // CH2, wherever it is drawn (alone while isolated below)
    await openView(page, 'Workspace');
    await tile.getByRole('button', { name: 'Start channel', exact: true }).click();
    // Running: Ready between turns (the stand-in Codex waits for its first message), Working during one (2026-12 critique).
    await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).filter({ hasText: /Working|Ready/ }).waitFor();
    assert.match(await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).textContent(), /Ready/, 'a CLI waiting for its first message is Ready, not Working');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-list.png') });
    // CH2 maximised on the computer for the size checks below, so the desktop's size is wider than the phone's (60 columns)
    // on any screen: in the grid on a smaller one (the Windows release candidate's) the tile was no wider than the phone.
    await (await tileControl(page, 'Isolate channel 2')).click();
    await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).click();
    await phone.locator('#output').filter({ hasText: 'READY' }).waitFor();
    // Opening a terminal channel takes it at the phone's size: the text is at the chosen size (13 px) from the start,
    // never shrunk to the desktop's width, and the CLI is redrawn at the phone's columns.
    const textSize = () => phone.locator('#output .xterm-rows').evaluate((element) => getComputedStyle(element).fontSize);
    const computerLine = () => phone.locator('#computer-size').isVisible();
    assert.equal(await textSize(), '13px', 'a channel opens with its text at the chosen size');
    assert.equal(await computerLine(), false, 'a channel opens at the phone\'s size');
    // One row of keys (1.36.0, after herdr): the rest and the channel's tools wait under More, so the terminal keeps the screen.
    assert.equal(await phone.getByRole('button', { name: 'y', exact: true }).isVisible(), false, 'the extra keys start under More');
    await phone.getByRole('button', { name: 'More keys and tools', exact: true }).click(); await phone.getByRole('button', { name: 'y', exact: true }).waitFor();
    assert.equal(await phone.evaluate(() => localStorage.getItem('trace-remote-more')), 'open', 'More stays as left on this phone');
    const width = () => phone.evaluate(async (id) => (await (await fetch('/api/channels', { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json()).find((channel) => channel.sessionId === id).cols, codexId);
    const reported = () => phone.evaluate(() => Number([...document.getElementById('output').textContent.matchAll(/SIZE:(\d+)x/g)].at(-1)?.[1]));
    for (let i = 0; i < 50 && (await reported()) > 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const opened = await reported(); assert.ok(opened >= 20 && opened <= 60, `the CLI reports the phone's columns on opening (${opened})`);
    assert.equal(await width(), opened, 'the computer draws the channel at the columns the CLI reports');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-open.png') });
    // Tapping the terminal opens the message box; the terminal itself takes no typing (a phone keyboard garbles it).
    await phone.locator('#output').click(); await phone.waitForFunction(() => document.activeElement?.id === 'text');
    await phone.locator('#output .xterm-helper-textarea').evaluate((element) => element.focus()); await phone.keyboard.type('stray'); await phone.waitForTimeout(300);
    await phone.locator('#text').fill('need-approval'); await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await phone.locator('#waiting').filter({ hasText: 'Approval requested: npm test' }).waitFor();
    await tile.locator('.session-attention').getByText('Approval requested: npm test', { exact: true }).waitFor();
    assert.equal(await page.locator('.tr-toast.waiting').count(), 0, 'A channel whose tile is on screen raises no desktop notice');
    // Needs you lists the approval with its exact request, on the computer and on the phone's channel list.
    const needing = page.getByRole('region', { name: 'Needs you', exact: true }).locator('.tr-side-row'); assert.match(await needing.getAttribute('title'), /^CH2 [^]*Approval requested: npm test$/);
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#needs-you-check`, 'phone-list');
    let listPage; for (let i = 0; i < 50 && !listPage; i++) { listPage = app.windows().find((item) => item.url().endsWith('#needs-you-check')); if (!listPage) await new Promise((resolve) => setTimeout(resolve, 100)); }
    listPage.setDefaultTimeout(20000); await listPage.locator('#needs-you').filter({ hasText: 'CH2 needs approval' }).filter({ hasText: 'Approval requested: npm test' }).waitFor(); await listPage.close();
    // On another page of the computer the channel's tile is not on screen: the sidebar names it, and one notice says so.
    await openView(page, 'Tasks'); await needing.waitFor(); await page.locator('.tr-toast.waiting').waitFor(); assert.equal(await page.locator('.tr-toast.waiting').count(), 1);
    await phone.getByRole('button', { name: 'y', exact: true }).click(); await phone.getByRole('button', { name: 'Enter', exact: true }).click();
    await phone.locator('#output').filter({ hasText: 'ECHO:y' }).waitFor();
    await phone.locator('#waiting').waitFor({ state: 'hidden' });
    // Answering on the phone clears it from the sidebar, and the request on the tile.
    await needing.waitFor({ state: 'detached' }); await openView(page, 'Workspace'); await (await tileControl(page, 'Isolate channel 2')).click();
    await tile.waitFor(); assert.equal(await tile.locator('.session-attention').count(), 0, 'Answering on the phone clears the request on the tile');
    // Restarting the channel on the computer starts the phone's view afresh, and typing reaches the new run.
    await (await tileControl(tile, 'Stop')).click();
    await (await tileControl(tile, 'Restart')).click();
    // The drawn rows only: the terminal's screen-reader copy (screenReaderMode) can still hold what the last run printed.
    await phone.waitForFunction(() => { const text = document.querySelector('#output .xterm-rows')?.textContent ?? ''; return text.includes('READY') && !text.includes('ECHO:y'); });
    // Restarted from the desktop tile, the channel is the desktop's (1.35.2: whoever last used a channel leads), until the
    // phone uses it: sending a message below takes it again.
    for (let i = 0; i < 50 && (await width()) <= 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) > 60, 'a channel restarted from the desktop tile is drawn at the desktop\'s size');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-channel.png') });
    await phone.locator('#text').fill('after-restart'); await phone.getByRole('button', { name: 'Send', exact: true }).click();
    // Missed once (2026-12-24) and not again in 91 tries: if it is, this says whether the phone refused to send it (its error
    // line, the text still in the field), the computer never typed it, or it arrived and the phone did not draw it.
    await phone.locator('#output').filter({ hasText: 'ECHO:after-restart' }).waitFor().catch(async (error) => {
      const onPhone = await phone.evaluate(() => ({ error: document.getElementById('send-error')?.textContent, field: document.getElementById('text')?.value, offline: document.body.classList.contains('offline'), screen: document.querySelector('#output .xterm-rows')?.textContent.trim().slice(-300) }));
      const onComputer = (await tile.locator('.xterm-rows').textContent({ timeout: 2000 }).catch(() => 'not drawn')).trim().slice(-300);
      throw new Error(`The phone did not show the reply to a message sent after a restart: ${JSON.stringify({ onPhone, onComputer })}`, { cause: error });
    });
    assert.equal(await phone.locator('#text').inputValue(), '', 'a delivered message leaves the field');
    // The phone shows the channel at its own size (the CLI redraws for it), so the text fills the phone.
    for (let i = 0; i < 50 && (await width()) > 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const phoneCols = await width(); assert.ok(phoneCols >= 20 && phoneCols <= 60, `the channel is drawn at the phone's width (${phoneCols} columns)`);
    // Typing at the desktop takes the channel back, and the phone does not take it again by itself (its screen changing
    // size, as when the address bar hides), only when it is used.
    await tile.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('z'); await page.keyboard.press('Backspace');
    for (let i = 0; i < 50 && (await width()) <= 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) > 60, `typing at the desktop gives the desktop its size back (${await width()} columns)`);
    // The phone then shows the computer's screen at its own text size, panned, never shrunk, and says how to take it back.
    await phone.locator('#computer-size').waitFor(); assert.equal(await textSize(), '13px', 'the computer\'s screen is shown at the chosen text size');
    await app.evaluate(({ BrowserWindow }, port) => BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().startsWith(`http://127.0.0.1:${port}`))?.setSize(390, 700), PORT); await phone.waitForTimeout(600);
    assert.ok((await width()) > 60, 'a phone screen change does not take the channel back');
    await phone.locator('#output').click();
    for (let i = 0; i < 50 && (await width()) > 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) <= 60, 'touching the channel on the phone draws it at the phone\'s size again');
    // Focusing that channel's tile on the desktop (without typing) gives it back, and touching it on the phone takes it
    // again (1.35.2). Before, the computer merely being used for ten seconds gave it back, whatever channel it was used on.
    await page.evaluate(() => document.activeElement?.blur()); await tile.locator('.xterm-helper-textarea').focus();
    for (let i = 0; i < 50 && (await width()) <= 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) > 60, 'focusing the channel\'s tile on the desktop gives it the size back');
    await phone.locator('#output').click();
    for (let i = 0; i < 50 && (await width()) > 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) <= 60, 'touching the channel again draws it at the phone\'s size');
    // A locked phone (or one showing another app) gives it back; coming back takes nothing until the phone is touched
    // (herdr: only use moves the size).
    const visibility = (state) => phone.evaluate((value) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }, state);
    await visibility('hidden');
    for (let i = 0; i < 50 && (await width()) <= 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) > 60, 'a locked phone gives the desktop its size back');
    await visibility('visible'); await phone.waitForTimeout(800);
    assert.ok((await width()) > 60, 'unlocking the phone takes nothing by itself');
    await phone.locator('#output').click();
    for (let i = 0; i < 50 && (await width()) > 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) <= 60, 'touching it after unlocking draws the channel at its size again');
    // The switcher (herdr's agents-first switch) lists every channel, one tap away, from inside a channel.
    await phone.getByRole('button', { name: /^Switch channel/ }).click();
    const switcher = phone.getByRole('dialog', { name: 'Switch channel' }); await switcher.waitFor();
    assert.match(await switcher.textContent(), /CH1.*CH2|CH2.*CH1/s, 'the switcher lists the channels');
    await switcher.getByRole('button', { name: 'Close', exact: true }).click(); await switcher.waitFor({ state: 'detached' });
    // With no computer answering, the last screen stays, dimmed, and typing waits.
    await phone.evaluate(() => document.body.classList.add('offline'));
    assert.ok(Number(await phone.locator('#output').evaluate((element) => getComputedStyle(element).opacity)) < 1, 'an offline phone dims the screen');
    await phone.evaluate(() => document.body.classList.remove('offline'));
    // A message that cannot be delivered stays in the field instead of being lost.
    const long = 'x'.repeat(5000); await phone.locator('#text').fill(long); await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await phone.locator('#send-error').filter({ hasText: 'at most 4,095 characters' }).waitFor();
    assert.equal(await phone.locator('#text').inputValue(), long, 'an undelivered message stays in the field');
    // So does a draft left while looking at another screen. Leaving the channel gives the desktop its size back.
    await phone.getByRole('button', { name: 'Back to channels' }).click();
    for (let i = 0; i < 50 && (await width()) <= 60; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok((await width()) > 60, 'leaving the channel on the phone gives the desktop its size back');
    await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).click();
    assert.equal(await phone.locator('#text').inputValue(), long, 'a draft survives going back to the channel list');
    await phone.locator('#text').fill('');
    await (await tileControl(page, 'Restore grid')).click();

    // Phones out of reach (Tailscale on another network): said on the main screen, and gone by itself once they reach it
    // again. The three checks a minute apart before it are unit-tested (phone-reach.test.ts); here the host's word is sent.
    const reach = (problem) => app.evaluate(({ BrowserWindow }, value) => { for (const item of BrowserWindow.getAllWindows()) item.webContents.send('coding-hub:phone-reach', value); }, problem);
    const away = page.getByRole('article', { name: 'Your phone can’t reach this computer' }); await reach({ kind: 'network', phones: true }); await away.filter({ hasText: 'signed in to a different network' }).waitFor();
    if (process.env.REMOTE_SMOKE_SHOT) await page.screenshot({ path: process.env.REMOTE_SMOKE_SHOT });
    await away.getByRole('button', { name: 'Dismiss the notice about phone access', exact: true }).click(); await away.waitFor({ state: 'detached' });
    await reach(null); await reach({ kind: 'network', phones: true }); await away.waitFor(); await reach(null); await away.waitFor({ state: 'detached' });

    // Tailscale HTTPS with certificates off for the tailnet: Trace shows the steps, opens the admin console's DNS page,
    // and tries again by itself once the person comes back. A fake tailscale stands in; it appears on PATH only now.
    if (process.platform !== 'win32') {
      const state = path.join(root, 'tailscale-state');
      await fs.writeFile(path.join(bin, 'tailscale'), `#!/usr/bin/env node
const fs = require('node:fs'); const state = ${JSON.stringify(state)}; const args = process.argv.slice(2).join(' ');
const serving = fs.existsSync(state + '.serving');
if (args === 'status --json') console.log(JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }));
else if (args === 'serve status --json') console.log(serving ? JSON.stringify({ Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:${PORT}' } } } } }) : '');
else if (args.startsWith('serve --bg --https=443')) {
  fs.appendFileSync(state + '.calls', 'serve\\n');
  if (!fs.existsSync(state + '.certificates')) { console.error('HTTPS certificates must be enabled for your tailnet in the Tailscale admin console.'); process.exit(1); }
  fs.writeFileSync(state + '.serving', '');
} else process.exit(2);
`, { mode: 0o755 });
      await app.evaluate(({ dialog, shell }) => {
        globalThis.smokeDialogs = 0; globalThis.smokeOpened = [];
        dialog.showMessageBox = async () => { globalThis.smokeDialogs++; return { response: 0, checkboxChecked: false }; };
        shell.openExternal = async (url) => { globalThis.smokeOpened.push(url); };
      });
      await openSettings(page, 'Phone and computers');
      await card.getByText('Connected as', { exact: false }).waitFor();
      await card.getByRole('button', { name: 'Set up Tailscale HTTPS', exact: true }).click();
      const guide = card.getByRole('group', { name: 'Finish Tailscale HTTPS' });
      await guide.getByText('Enable HTTPS', { exact: true }).waitFor();
      assert.deepEqual(await app.evaluate(() => [globalThis.smokeDialogs, globalThis.smokeOpened]), [1, ['https://login.tailscale.com/admin/dns']]);
      // Coming back without changing anything retries quietly: no second question, no page bounced open again.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      for (let i = 0; i < 100 && (await fs.readFile(state + '.calls', 'utf8')).split('\n').filter(Boolean).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      await guide.getByRole('button', { name: 'Try again', exact: true }).waitFor();
      assert.deepEqual(await app.evaluate(() => [globalThis.smokeDialogs, globalThis.smokeOpened.length]), [1, 1]);
      await guide.getByRole('button', { name: 'Open Tailscale DNS settings', exact: true }).click();
      for (let i = 0; i < 50 && await app.evaluate(() => globalThis.smokeOpened.length) < 2; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(await app.evaluate(() => globalThis.smokeOpened), ['https://login.tailscale.com/admin/dns', 'https://login.tailscale.com/admin/dns']);
      // The person turns certificates on and returns: HTTPS is set up without another click.
      await fs.writeFile(state + '.certificates', '');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      // Set up with a phone paired, the steps go; the address stays under How this works.
      await card.locator('.storage-status').filter({ hasText: 'Ready' }).waitFor(); assert.equal(await card.locator('.phone-steps').count(), 0); assert.equal(await card.getByRole('button', { name: 'Pair a phone', exact: true }).count(), 1);
      await card.getByText('How this works', { exact: true }).click(); await card.getByText('https://desk.example.ts.net/', { exact: true }).waitFor();
      assert.equal(await guide.count(), 0); assert.equal(await app.evaluate(() => globalThis.smokeDialogs), 1);
      await fs.rm(path.join(bin, 'tailscale'));
    }

    // A phone may not start agents until the computer allows it (Settings → Phone access); then it can add and start a
    // channel. A Claude chat's conversation, its approval and the reply work from the phone, and show on the desktop.
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').first().waitFor();
    await openSettings(page, 'Phone and computers'); await card.scrollIntoViewIfNeeded();
    // Allowed above so it could type; taken back here, so it may not start agents, then given again.
    // The box follows the computer's answer (it is checked once the permission is saved), so wait for it rather than check().
    const allow = card.getByRole('switch', { name: 'Can start and stop agents' }); await allow.click();
    for (let i = 0; i < 100 && (await allow.isChecked()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    await phone.locator('#add-channel').waitFor({ state: 'hidden' });
    assert.equal(await phone.locator('#add-channel').isVisible(), false, 'no + Channel on a phone that may not start agents');
    await allow.click();
    for (let i = 0; i < 100 && !(await allow.isChecked()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(await allow.isChecked(), 'the phone is allowed to start agents');
    await phone.locator('#add-channel').waitFor({ state: 'visible' });
    // Channel settings on the phone: the name, permissions and model of a stopped Claude Code channel, chosen by name.
    await phone.locator('#channel-list button').filter({ hasText: 'CH1' }).click();
    await phone.getByRole('button', { name: /^Channel CH1:/ }).click();
    const sheet = phone.getByRole('dialog', { name: 'Channel settings' }); await sheet.getByLabel('Channel name').waitFor();
    assert.deepEqual(await sheet.getByLabel('Model').locator('option').allTextContents(), ['Claude Code’s default', 'Fixture Opus', 'Haiku 5.5'], 'Claude Code\'s models by name');
    assert.equal(await sheet.getByLabel('Model').locator('option[value="claude-opus-fixture"]').textContent(), 'Fixture Opus', 'phone choices come from Claude Code');
    await sheet.getByLabel('Channel name').fill('From the phone'); await sheet.getByLabel('Permissions').selectOption('ask'); await sheet.getByLabel('Model').selectOption('claude-haiku-5-5');
    await sheet.getByRole('button', { name: 'Save', exact: true }).click(); await sheet.waitFor({ state: 'detached' });
    await phone.locator('#channel-title').filter({ hasText: 'From the phone' }).waitFor();
    // The computer has them, as its own settings now hold them (its window shows Settings here, not the tiles).
    const saved = await phone.evaluate(async (id) => (await fetch('/api/channel-settings?sessionId=' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json(), claudeId);
    assert.deepEqual([saved.title, saved.permissions, saved.model], ['From the phone', 'ask', 'claude-haiku-5-5'], 'the settings changed on the phone are saved on the computer');
    // A sheet is a modal dialog (2026-12-13 audit A1): Tab stays inside it, the page behind is inert, and Escape closes
    // it wherever the focus is, with the focus back on Channel.
    await phone.getByRole('button', { name: /^Channel CH1:/ }).click(); await sheet.getByLabel('Channel name').waitFor();
    for (let i = 0; i < 14; i++) { await phone.keyboard.press(i % 5 === 4 ? 'Shift+Tab' : 'Tab'); assert.ok(await phone.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), `Tab ${i + 1} stays in the Channel sheet`); }
    assert.equal(await phone.evaluate(() => document.getElementById('app').inert), true, 'the page behind the sheet is inert');
    await phone.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
    assert.match(await phone.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /^Channel CH1:/, 'Escape puts the focus back on Channel');
    assert.equal(await phone.evaluate(() => document.getElementById('app').inert), false, 'the page is usable again');
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').first().waitFor();
    // The list is redrawn in place (audit A2/A8): a card whose channel changes keeps the focus, and an update that changes
    // nothing on screen leaves every card as it was.
    { const card = phone.locator('#channel-list button').filter({ hasText: 'CH1' }); await card.focus();
      // The last card's own facts (its usage, say) may change meanwhile, and then it is rightly drawn again: so up to three rounds, until one leaves it as it looked.
      for (let round = 1, steady = false; !steady; round++) { const title = `Renamed here ${round}`;
        await phone.evaluate(() => { const last = document.querySelector('#channel-list li:last-child'); window.__kept = last; window.__looked = last.dataset.key + last.dataset.sig; });
        const renamed = await phone.evaluate(async ([sessionId, title]) => (await fetch('/api/channel-settings', { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, title }) })).status, [claudeId, title]);
        assert.equal(renamed, 200); await phone.locator('#channel-list button').filter({ hasText: title }).waitFor();
        assert.match(await phone.evaluate(() => document.activeElement?.textContent ?? ''), new RegExp(`CH1.*${title}`), 'the changed card keeps the focus');
        const last = await phone.evaluate(() => { const now = document.querySelector('#channel-list li:last-child'); return { same: now === window.__kept, was: window.__looked, now: now.dataset.key + now.dataset.sig }; }); steady = last.was === last.now;
        assert.ok(steady ? last.same : round < 3, `a card that did not change is the same element: ${JSON.stringify(last)}`); }
      await phone.evaluate(async (sessionId) => fetch('/api/channel-settings', { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, title: 'From the phone' }) }), claudeId);
      await phone.locator('#channel-list button').filter({ hasText: 'From the phone' }).waitFor(); }
    // The phone app's files go compressed to a browser that takes it (audit A7), and plain otherwise.
    { const script = await phone.evaluate(() => document.querySelector('script[type="module"]').getAttribute('src'));
      const head = (encoding) => new Promise((resolve, reject) => { require('node:http').get({ host: '127.0.0.1', port: PORT, path: script, headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (response) => { response.resume(); response.on('end', () => resolve(response.headers['content-encoding'] ?? null)); }).on('error', reject); });
      assert.equal(await head('gzip, deflate, br'), 'br', 'the app\'s script goes as brotli'); assert.equal(await head('gzip'), 'gzip'); assert.equal(await head(''), null); }
    // A terminal channel's buttons follow it (1.31.4; they stayed as first drawn): stopped, Start; started, none. Stop is
    // in the Channel sheet and asks once more (2026-12 critique: one stray tap on a header icon stopped an agent).
    await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).click(); await stopFromPhone('CH2');
    // Marked finished on the computer, it is put away on the phone too, a tap away; started there, it is open again.
    await page.locator(`.tr-sidebar [data-channel="${codexId}"]`).click(); await page.locator('.session-tile').getByRole('button', { name: 'Mark finished', exact: true }).click(); await phone.getByRole('button', { name: 'Back to channels' }).click();
    await phone.locator('#finished summary').getByText('1 finished', { exact: true }).click(); assert.equal(await phone.locator('#channel-list button').filter({ hasText: 'CH2' }).count(), 0, 'a finished channel leaves the list');
    await phone.locator('#finished-list button').filter({ hasText: 'CH2' }).getByText('Finished', { exact: true }).waitFor(); if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-finished.png') }); await phone.locator('#finished-list button').filter({ hasText: 'CH2' }).click(); await openSettings(page, 'Phone and computers');
    await phone.getByRole('button', { name: 'Start CH2', exact: true }).click(); await phone.getByRole('button', { name: 'Start CH2', exact: true }).waitFor({ state: 'detached' });
    // At 320 px wide (the narrowest phones) nothing on the channel screen runs past its edge, and the name keeps room
    // (checked in 1.31.6, after a review said its header and tool bar ran over at 360).
    const phoneSize = async (width) => { await app.evaluate(({ BrowserWindow }, [port, w]) => BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().startsWith(`http://127.0.0.1:${port}`) && !item.webContents.getURL().includes('#needs-you'))?.setContentSize(w, 780), [PORT, width]); await phone.waitForTimeout(400); };
    await phoneSize(320); const narrowNow = () => phone.evaluate(() => ({ page: document.documentElement.scrollWidth, width: innerWidth, title: Math.round(document.getElementById('channel-title')?.getBoundingClientRect().width ?? 0), past: [...document.querySelectorAll('.bar *, .tools *, main *')].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 0 && box.right > innerWidth + 1; }).map((item) => item.className || item.tagName).slice(0, 6) }));
    // The terminal fits itself to the new width a moment after the window: asked again for up to 5 s (400 ms was not always enough on a slow runner).
    let narrow = await narrowNow(); for (let i = 0; i < 20 && !(narrow.page <= narrow.width && !narrow.past.length && narrow.title >= 72); i++) { await phone.waitForTimeout(250); narrow = await narrowNow(); }
    assert.ok(narrow.page <= narrow.width && !narrow.past.length && narrow.title >= 72, `the channel screen at 320 px: ${JSON.stringify(narrow)}`); await phoneSize(390);
    // The phone's own Back (Android's Back button, the iPhone's swipe) leaves the channel for the list, not the app (1.31.6).
    await phone.goBack(); await phone.locator('#channel-list button').first().waitFor(); assert.ok(phone.url().startsWith(`http://127.0.0.1:${PORT}`), 'still in the app');
    // The app preview's picture for a phone (1.39.0; untested end to end before 1.44.0): an app address a channel prints is
    // pictured off screen and sent to the phone as a JPEG data URL, with the address; a channel that printed none says so.
    { const appServer = require('node:http').createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Phone app</title><h1 style="font:64px sans-serif">Phone app</h1>'); });
      await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve)); const appPort = appServer.address().port;
      try {
        // Typed by the phone (the computer's window shows Settings here), as its keys send text.
        const typed = await phone.evaluate(async ([sessionId, text]) => { const auth = { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }; const channel = (await (await fetch('/api/channels', { headers: auth })).json()).find((item) => item.sessionId === sessionId); return (await fetch('/api/input', { method: 'POST', headers: auth, body: JSON.stringify({ sessionId, runId: channel.runId, data: text + '\r' }) })).status; }, [codexId, `http://127.0.0.1:${appPort}/`]);
        assert.equal(typed, 200, 'the phone typed the app address into the channel');
        const picture = (id) => phone.evaluate(async (sessionId) => { const response = await fetch('/api/preview?sessionId=' + encodeURIComponent(sessionId), { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } }); return { status: response.status, body: await response.json() }; }, id);
        let shown = null; for (let i = 0; i < 60 && !(shown && shown.status === 200); i++) { shown = await picture(codexId); if (shown.status !== 200) await new Promise((resolve) => setTimeout(resolve, 250)); }
        assert.equal(shown.status, 200, `the phone's app picture: ${JSON.stringify(shown.body).slice(0, 200)}`);
        assert.ok(shown.body.image.startsWith('data:image/jpeg;base64,') && shown.body.image.length > 1000, 'a JPEG picture of the app'); assert.equal(shown.body.url, `http://127.0.0.1:${appPort}/`);
        const none = await picture(claudeId); assert.equal(none.status, 409, 'a channel that printed no address has no picture');
      } finally { appServer.close(); } }
    // + on the phone starts work in one step: what to do, then Start. What is written is kept through closing the sheet and the app.
    const shot = async (name) => { if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, `-${name}.png`) }); };
    const adding = phone.getByRole('dialog', { name: 'New channel' }); const request = adding.getByRole('textbox', { name: 'What should the agent do?' });
    await phone.locator('#add-channel').click(); await request.waitFor(); assert.equal(await adding.getByRole('button', { name: 'Start', exact: true }).isDisabled(), true, 'nothing to start without a request');
    assert.deepEqual(await adding.getByLabel('Agent').locator('option').allTextContents(), ['Claude Code', 'Codex', 'Gemini']);
    // The model and effort it starts with, before there is a chat: what each agent lists on the computer, and none kept from another agent.
    const model = adding.getByLabel('Model', { exact: true }); const effort = adding.getByLabel('Reasoning effort', { exact: true });
    // Gemini CLI counts as not installed in these tests, so it lists none and neither is asked.
    const who = adding.getByLabel('Agent', { exact: true }); let answered; const geminiHeld = new Promise((resolve) => { answered = resolve; }); const gemini = (url) => url.pathname === '/api/start-models' && url.searchParams.get('engine') === 'gemini'; await phone.route(gemini, async (route) => { await geminiHeld; await route.continue(); });
    const asked = phone.waitForResponse((response) => response.url().includes('/api/start-models?engine=gemini')); await who.selectOption({ label: 'Gemini' }); await phone.evaluate(() => { document.querySelector('.start-work select[aria-label="Model"] option').dataset.before = '1'; }); answered(); assert.deepEqual((await (await asked).json()).models, []);
    // Drawn again with the answer, not only hidden while it was on its way.
    await phone.waitForFunction(() => !document.querySelector('.start-work option[data-before]')); await phone.unroute(gemini); await model.waitFor({ state: 'hidden' }); assert.equal(await effort.isVisible(), false);
    for (const name of ['Codex', 'Claude Code']) { await who.selectOption({ label: name }); await phone.waitForFunction(() => { const list = document.querySelector('.start-work select[aria-label="Model"]'); return list && !list.closest('label').hidden && list.options.length > 1; }); assert.match((await model.locator('option').allTextContents())[0], /^Default/); assert.equal(await model.inputValue(), ''); assert.equal(await effort.isVisible(), true, `${name}: effort`); }
    // One agent's choice is not another's, and is there again when it is chosen again.
    const modelsThere = () => phone.waitForFunction(() => document.querySelector('.start-work select[aria-label="Model"]').options.length > 1); await who.selectOption({ label: 'Codex' }); await modelsThere(); const codexModel = await model.locator('option').nth(1).getAttribute('value'); await model.selectOption(codexModel); await effort.selectOption('high');
    await who.selectOption({ label: 'Claude Code' }); await modelsThere(); assert.deepEqual([await model.inputValue(), await effort.inputValue()], ['', ''], 'no model or effort of Codex'); await who.selectOption({ label: 'Codex' }); await modelsThere(); assert.deepEqual([await model.inputValue(), await effort.inputValue()], [codexModel, 'high']); await who.selectOption({ label: 'Claude Code' }); await modelsThere();
    const wanted = await model.locator('option').nth(1).getAttribute('value'); await model.selectOption(wanted); await effort.selectOption('high'); await shot('models');
    await request.fill('started from the phone'); await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' });
    assert.equal(await phone.evaluate(() => document.activeElement?.id), 'add-channel', 'Escape closes it and puts the focus back on +');
    await phone.reload(); await phone.locator('#channel-list button').first().waitFor(); await phone.locator('#add-channel').click(); await request.waitFor();
    assert.equal(await request.inputValue(), 'started from the phone', 'what was written is kept when the app is opened again');
    // Closed while a slow start is under way, then opened again: a newer request is kept, and the one that started is not offered again (stood in for; nothing starts).
    for (const [next, left] of [['a newer request', 'a newer request'], ['', '']]) {
      let begin; const held = new Promise((resolve) => { begin = resolve; }); const starting = (url) => url.pathname === '/api/channel-start';
      await phone.route(starting, async (route) => { await held; await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sessionId: route.request().postDataJSON().id }) }); });
      await request.fill('a slow request'); await adding.getByRole('button', { name: 'Start', exact: true }).click(); await adding.getByRole('button', { name: 'Starting…', exact: true }).waitFor();
      await adding.getByRole('button', { name: 'Close', exact: true }).click(); await adding.waitFor({ state: 'detached' }); await phone.locator('#add-channel').click(); await request.waitFor(); if (next) await request.fill(next);
      const answered = phone.waitForResponse((response) => response.url().endsWith('/api/channel-start')); begin(); await (await answered).finished(); await phone.waitForTimeout(300);
      assert.equal(await adding.count(), 1, 'the sheet opened again stays open'); assert.equal(await request.inputValue(), left);
      assert.deepEqual(await phone.evaluate(() => JSON.parse(localStorage.getItem('trace-remote-drafts') ?? '[]').map((item) => item.text)), left ? [left] : [], 'only a request not started yet is kept'); await phone.unroute(starting);
    }
    await request.fill('started from the phone');
    // Under it, the empty channels: a row each with Chat and Terminal, each button keeping its full name (audit A12).
    await adding.getByText('Add an empty channel instead', { exact: true }).click(); const ways = adding.locator('.add-way'); await shot('start');
    assert.deepEqual(await ways.evaluateAll((items) => items.map((item) => `${item.getAttribute('aria-label')}: ${item.textContent}`)), ['Plain terminal: Terminal', 'Claude Code chat: Chat', 'Claude Code terminal: Terminal', 'Codex chat: Chat', 'Codex terminal: Terminal', 'Gemini chat: Chat', 'Gemini terminal: Terminal'], 'the empty channels');
    await adding.getByText('Add an empty channel instead', { exact: true }).click(); await phone.waitForFunction((id) => [...document.querySelector('.start-work select[aria-label="Model"]').options].some((item) => item.value === id), wanted); await model.selectOption(wanted); await effort.selectOption('high'); await adding.getByRole('button', { name: 'Start', exact: true }).click();
    { let why = ''; for (let i = 0; i < 240 && !why && await adding.count(); i++) { why = await phone.locator('#start-error').textContent({ timeout: 1000 }).catch(() => ''); await phone.waitForTimeout(250); }
      assert.equal(why, '', 'the work starts'); assert.equal(await adding.count(), 0, 'the sheet closes once it has started'); }
    await phone.locator('.phone-chat').filter({ hasText: 'You said: started from the phone' }).waitFor();
    assert.match(await phone.locator('#channel-title').textContent(), /started from the phone/, 'it opens on the new channel, named after the request');
    // A message half written there is kept too; sent work is not.
    await phone.locator('.phone-chat textarea').fill('half a message'); const kept = await phone.evaluate(() => JSON.parse(localStorage.getItem('trace-remote-drafts') ?? '[]').map((item) => item.text)); assert.deepEqual(kept, ['half a message']);
    await phone.reload(); await phone.locator('#channel-list button').filter({ hasText: 'started from the phone' }).click(); await phone.waitForFunction(() => document.querySelector('.phone-chat textarea')?.value === 'half a message');
    await phone.locator('.phone-chat textarea').fill(''); assert.equal(await phone.evaluate(() => localStorage.getItem('trace-remote-drafts')), null, 'nothing unsent is left on the phone');
    // The same request sent again starts nothing twice; then the channel goes, so the checks below keep their numbers.
    { const again = await phone.evaluate(async () => { const headers = { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }; const list = async () => (await fetch('/api/channels', { headers })).json(); const before = await list(); const own = before.find((item) => item.title === 'started from the phone');
        const { model, effort } = await (await fetch('/api/channel-settings?sessionId=' + own.sessionId, { headers })).json(); const status = (await fetch('/api/channel-start', { method: 'POST', headers, body: JSON.stringify({ id: own.sessionId, engine: 'claude', text: 'started from the phone' }) })).status; const after = (await list()).length;
        return { status, model, effort, before: before.length, after, closed: (await fetch('/api/control', { method: 'POST', headers, body: JSON.stringify({ sessionId: own.sessionId, control: 'close' }) })).status }; });
      assert.deepEqual([again.model, again.effort], [wanted, 'high'], 'it runs with the model and effort chosen before it started'); assert.deepEqual(await phone.evaluate(() => Object.values(JSON.parse(localStorage.getItem('trace-remote-models')))), [{ model: wanted, effort: 'high' }], 'and the phone offers them the next time');
      assert.equal(again.status, 200); assert.equal(again.after, again.before, 'the same request again starts nothing twice'); assert.equal(again.closed, 200); }
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').filter({ hasText: 'started from the phone' }).waitFor({ state: 'detached' });
    // The next time it offers them again. Start pressed before the list is there still sends them, and with a Trace that has no such list (404) neither is sent (both stood in for; nothing starts).
    { await phone.locator('#add-channel').click(); await request.waitFor(); await model.waitFor(); assert.deepEqual([await model.inputValue(), await effort.inputValue()], [wanted, 'high'], 'the last ones are offered'); await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' });
      const listing = (url) => url.pathname === '/api/start-models'; const starting = (url) => url.pathname === '/api/channel-start';
      for (const old of [false, true]) {
        let sent; let give; const held = new Promise((resolve) => { give = resolve; }); await phone.route(starting, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 409, json: { error: 'Stood in for.' } }); });
        await phone.route(listing, async (route) => { await held; return old ? route.fulfill({ status: 404, json: { error: 'Not found.' } }) : route.continue(); });
        await phone.locator('#add-channel').click(); await request.fill('pressed early'); await adding.getByRole('button', { name: 'Start', exact: true }).click(); await phone.waitForTimeout(300); assert.equal(sent, undefined, 'it waits for the list'); give(); await phone.locator('#start-error').filter({ hasText: 'Stood in for.' }).waitFor();
        assert.deepEqual([sent.model, sent.effort], old ? [undefined, undefined] : [wanted, 'high']); assert.equal(await model.isVisible(), !old); await request.fill(''); await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' }); await phone.unroute(starting); await phone.unroute(listing);
      } }
    // A computer that never answers what + asks is waited for only until the time limits (10 and 15 s, made short here, the first only while it sleeps, so a slow computer's own answer is not cut off). Without its projects nothing starts, in words; once they are there the person looks at them first.
    // Without its models the start still sends the model and effort chosen last, one Trace does not know of too, and keeps them for the next time.
    { const names = ['trace-remote-models', 'trace-remote-agent']; const before = await phone.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), names); const last = { '|codex': { model: 'gpt-old', effort: 'max' } }; let sent = null; let asleep = true; const sleeps = (on) => { asleep = on; return phone.evaluate((held) => { globalThis.projectsHeld = held; }, on); }; let old = false; let slow = null; const [one, two] = [{ directory: '/one', name: 'one', open: true }, { directory: '/two', name: 'two', open: false }]; let has = [one, two];
      const listing = (url) => url.pathname === '/api/projects'; const models = (url) => url.pathname === '/api/start-models'; const start = (url) => ['/api/channel-start', '/api/channel-add'].includes(url.pathname); const saved = () => phone.evaluate(() => JSON.parse(localStorage.getItem('trace-remote-models')));
      await phone.route(listing, async (route) => { if (asleep) return new Promise(() => {}); await slow; return route.fulfill({ json: { projects: has } }); }); await phone.route(models, (route) => old ? route.fulfill({ status: 404, json: { error: 'Not found.' } }) : new Promise(() => {})); await phone.route(start, (route) => { sent = route.request().postDataJSON(); return route.fulfill({ json: { sessionId: sent.id } }); });
      await phone.evaluate((value) => { localStorage.setItem('trace-remote-models', JSON.stringify(value)); const limit = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = (ms) => limit(ms === 10000 && globalThis.projectsHeld || ms === 15000 && !globalThis.modelsHeld ? 700 : ms); }, last); await sleeps(true);
      const go = adding.getByRole('button', { name: 'Start', exact: true }); const problem = phone.locator('#start-error'); const project = adding.getByLabel('Project', { exact: true }); const open = async (words) => { await phone.locator('#add-channel').click(); await who.selectOption({ label: 'Codex' }); await request.fill(words); };
      await open('while it sleeps'); await go.click(); await problem.filter({ hasText: /did not say which projects it has, so nothing was started/ }).waitFor({ timeout: 8000 }); assert.equal(sent, null); assert.equal(await request.inputValue(), 'while it sleeps', 'the request is kept');
      await adding.getByText('Add an empty channel instead', { exact: true }).click(); await adding.getByRole('button', { name: 'Codex chat', exact: true }).click(); await adding.locator('.add-empty .error').filter({ hasText: /did not say which projects it has/ }).waitFor({ timeout: 8000 }); assert.equal(sent, null, 'nor is an empty channel added');
      await sleeps(false); await go.click(); await problem.filter({ hasText: 'Its projects are here now. Check the project, then try again.' }).waitFor({ timeout: 8000 }); assert.equal(sent, null); await project.selectOption('/two'); await go.click(); await adding.waitFor({ state: 'detached', timeout: 8000 });
      assert.deepEqual([sent.engine, sent.directory, sent.model, sent.effort], ['codex', '/two', 'gpt-old', 'max']); assert.deepEqual(await saved(), last, 'the last choice is kept');
      // Pressed while they are still on their way, Start and an empty channel ask first too, and then go where the person sees. With one project there is nothing to check: it starts there at once, also pressed again after no answer.
      const hold = () => { let give; slow = new Promise((resolve) => { give = resolve; }); return give; }; sent = null; let give = hold(); await open('before its projects'); await go.click(); await phone.waitForTimeout(200); assert.equal(sent, null); give(); await problem.filter({ hasText: 'Its projects are here now. Check the project, then try again.' }).waitFor({ timeout: 8000 }); assert.equal(sent, null); await go.click(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.equal(sent.engine, 'codex');
      sent = null; give = hold(); await open(''); await adding.getByText('Add an empty channel instead', { exact: true }).click(); await adding.getByRole('button', { name: 'Codex chat', exact: true }).click(); await phone.waitForTimeout(200); give(); await adding.locator('.add-empty .error').filter({ hasText: 'Its projects are here now.' }).waitFor({ timeout: 8000 }); assert.equal(sent, null); await project.selectOption('/two'); await adding.getByRole('button', { name: 'Codex chat', exact: true }).click(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.equal(sent.directory, '/two');
      has = [one]; sent = null; give = hold(); await open('its only project'); await go.click(); await phone.waitForTimeout(200); assert.equal(sent, null); give(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.deepEqual([sent.engine, sent.directory], ['codex', undefined], 'its open project');
      sent = null; await sleeps(true); await open('its only project again'); await go.click(); await problem.filter({ hasText: /did not say which projects it has/ }).waitFor({ timeout: 8000 }); await sleeps(false); await go.click(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.deepEqual([sent.engine, sent.directory], ['codex', undefined]);
      // An empty channel takes no model, so it does not wait for that list (held here for its whole 15 s).
      sent = null; await phone.evaluate(() => { globalThis.modelsHeld = true; }); await open(''); await adding.getByText('Add an empty channel instead', { exact: true }).click(); await adding.getByRole('button', { name: 'Codex chat', exact: true }).click(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.equal(sent.engine, 'codex'); await phone.evaluate(() => { globalThis.modelsHeld = false; }); has = [one, two];
      // A Trace that lists no models takes none, and what was chosen last is still there for the next time.
      old = true; sent = null; await open('on an older Trace'); await go.click(); await adding.waitFor({ state: 'detached', timeout: 8000 }); assert.deepEqual([sent.model, sent.effort], [undefined, undefined]); assert.deepEqual(await saved(), last);
      // Default takes the place of the one chosen last.
      old = false; await phone.unroute(models); await phone.route(models, (route) => route.fulfill({ json: { models: [{ id: 'gpt-old', name: 'Old', efforts: ['max'] }] } })); await open('with its default'); await phone.waitForFunction(() => document.querySelector('.start-work select[aria-label="Model"]').value === 'gpt-old'); await model.selectOption(''); assert.equal(await effort.inputValue(), ''); await go.click(); await adding.waitFor({ state: 'detached', timeout: 8000 });
      assert.deepEqual([sent.model, sent.effort], [undefined, undefined]); assert.deepEqual(await saved(), { '|codex': {} }); await open('again'); await phone.waitForFunction(() => document.querySelector('.start-work select[aria-label="Model"]').options.length > 1); assert.equal(await model.inputValue(), '', 'Default is offered the next time'); await request.fill(''); await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' });
      await phone.unroute(listing); await phone.unroute(models); await phone.unroute(start); await phone.evaluate(([keys, values]) => keys.forEach((key, index) => values[index] === null ? localStorage.removeItem(key) : localStorage.setItem(key, values[index])), [names, before]); await phone.reload(); await phone.locator('#channel-list button').first().waitFor(); }
    // An added agent's models as this computer lists them for a phone: its definition's, said to be not all of them while its program was not asked; none for one that takes no model.
    { const native = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, JSON.stringify(result)); return result.value; }; const save = (id, models) => native({ action: 'agent-save', definition: { schema: 1, id, name: id, program: { command: path.resolve(__dirname, 'fixtures/custom-agent.cjs') }, ...(models ? { models } : {}) } }); await app.evaluate(({ dialog }) => { globalThis.askedBefore = dialog.showMessageBox; dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); });
      await save('takes-models', { choices: ['own@1', 'own+fast'], listArgs: ['--models'], arg: ['--model', '{model}'] }); await save('takes-none'); await app.evaluate(({ dialog }) => { dialog.showMessageBox = globalThis.askedBefore; });
      const list = (agent) => phone.evaluate(async (id) => (await fetch(`/api/start-models?engine=custom&agent=${id}`, { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json(), agent);
      assert.deepEqual(await list('takes-models'), { models: [{ id: 'own@1', name: 'own@1' }, { id: 'own+fast', name: 'own+fast' }], unlisted: true }); assert.deepEqual(await list('takes-none'), { models: [] }); for (const id of ['takes-models', 'takes-none']) await native({ action: 'agent-remove', id }); }
    // The phone goes over to another computer by itself with + open (Mini, stood in for under /api/mini, which the page's own cache leaves alone, goes off as this one comes back). An agent chosen then changes nothing about it: Start sends nothing, lists this computer's projects and asks first.
    { let off = false; let silent = false; const starts = []; const queries = []; const projectsHere = await phone.evaluate(async () => (await (await fetch('/api/projects', { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json()).projects.map((item) => item.directory)); const key = await phone.evaluate(() => localStorage.getItem('trace-remote-token'));
      const mini = (url) => url.pathname.startsWith('/api/mini/'); const away = (url) => ['/api/stream', '/api/computers'].includes(url.pathname); const start = (url) => /\/api\/channel-(start|add)$/.test(url.pathname);
      await phone.route(mini, async (route) => { const url = new URL(route.request().url()); const asked = url.pathname.slice('/api/mini'.length); if (asked === '/api/start-models') queries.push(url.searchParams.get('directory')); if (asked === '/api/start-models' && silent) return new Promise(() => {}); if (off) return route.fulfill({ status: 502, body: '' });
        if (asked === '/api/stream') return route.fulfill({ contentType: 'text/event-stream', body: 'event: channels\ndata: []\n\n' }); if (asked === '/api/projects') return route.fulfill({ json: { projects: [{ directory: '/theirs', name: 'theirs', open: true }, { directory: '/other', name: 'other', open: false }] } });
        if (asked === '/api/start-models') return route.fulfill({ json: { models: [{ id: 'their-large', name: 'Their Large', efforts: ['low', 'high'] }, { id: 'their-small', name: 'Their Small', efforts: ['low'] }] } });
        return route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${PORT}${asked}${url.search}`, headers: { ...route.request().headers(), authorization: `Bearer ${key}` } }) }); });
      const goThere = async () => {
        off = false; await phone.route(away, (route) => route.abort()); await phone.evaluate(() => { localStorage.setItem('trace-remote-computers', JSON.stringify([{ id: 'mini', name: 'Mini', url: `${location.origin}/api/mini`, token: 'stand-in' }])); localStorage.setItem('trace-remote-last', ''); });
        await phone.reload(); await phone.waitForFunction(() => localStorage.getItem('trace-remote-last') === 'mini', null, { timeout: 30000 }); await phone.locator('#add-channel').click(); await request.fill('in their project'); await model.locator('option', { hasText: 'Their Large' }).waitFor({ state: 'attached' });
      };
      const comeBack = async () => { off = true; await phone.unroute(away); await phone.waitForFunction(() => localStorage.getItem('trace-remote-last') === '', null, { timeout: 30000 }); };
      const moved = /^This phone is on .+ now\. Check the project and the model, then try again\.$/;
      await phone.route(start, (route) => { starts.push(route.request().url()); return route.fulfill({ status: 409, json: { error: 'Stood in for.' } }); });
      await goThere();
      // An effort stays with the next model when that has it, else it is that model's own again.
      await model.selectOption('their-large'); await effort.selectOption('high'); await model.selectOption('their-small'); assert.equal(await effort.inputValue(), ''); await effort.selectOption('low'); await model.selectOption('their-large'); assert.equal(await effort.inputValue(), 'low');
      // Codex is asked again for another project's folder, and the model picked here stays.
      const project = adding.getByLabel('Project', { exact: true }); await who.selectOption({ label: 'Codex' }); await model.locator('option', { hasText: 'Their Large' }).waitFor({ state: 'attached' }); await model.selectOption('their-large'); await project.selectOption('/other'); await phone.waitForFunction(() => document.querySelector('.start-work select[aria-label="Model"]').value === 'their-large'); assert.deepEqual(queries.slice(-2), [null, '/other']);
      // Asleep, it answers nothing more: Start does not wait for it once the phone is here.
      silent = true; await project.selectOption('/theirs'); await comeBack(); await who.selectOption({ label: 'Claude Code' });
      await adding.getByRole('button', { name: 'Start', exact: true }).click(); await phone.locator('#start-error').filter({ hasText: moved }).waitFor({ timeout: 8000 }); assert.deepEqual(starts, [], 'nothing starts on a computer the sheet was not for'); assert.deepEqual((await adding.locator('select[aria-label="Project"] option').evaluateAll((items) => items.map((item) => item.value))).sort(), projectsHere.sort(), 'this computer’s projects are listed now');
      assert.equal(await request.inputValue(), 'in their project'); await adding.getByRole('button', { name: 'Start', exact: true }).click(); await phone.locator('#start-error').filter({ hasText: 'Stood in for.' }).waitFor(); assert.deepEqual(starts.map((url) => new URL(url).pathname), ['/api/channel-start'], 'checked, it starts here');
      await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' });
      // The empty channels ask first too.
      silent = false; starts.length = 0; await goThere(); await comeBack(); await adding.getByText('Add an empty channel instead', { exact: true }).click(); const empty = adding.getByRole('button', { name: 'Codex chat', exact: true }); await empty.click(); await adding.locator('.add-empty .error').filter({ hasText: moved }).waitFor(); assert.deepEqual(starts, []);
      await empty.click(); await adding.locator('.add-empty .error').filter({ hasText: 'Stood in for.' }).waitFor(); assert.deepEqual(starts.map((url) => new URL(url).pathname), ['/api/channel-add']);
      await request.fill(''); await phone.keyboard.press('Escape'); await adding.waitFor({ state: 'detached' }); await phone.unroute(mini); await phone.unroute(start); await phone.evaluate(() => { localStorage.removeItem('trace-remote-computers'); localStorage.removeItem('trace-remote-last'); }); await phone.reload(); await phone.locator('#channel-list button').first().waitFor(); }
    // In a copy of its own: refused in words while the project has no commit, then made on the computer, and the channel works there. Pressed again after the refusal, it makes one copy, not two.
    { const trees = path.join(root, 'storage', 'worktrees'); const made = async () => (await fs.readdir(trees).catch(() => [])).filter((name) => /^[0-9a-f-]{36}$/.test(name));
      await phone.locator('#add-channel').click(); await request.waitFor(); const place = adding.getByLabel('Where it works'); assert.equal(await place.inputValue(), 'here', 'the project folder until a copy is chosen');
      await place.selectOption('copy'); await adding.getByText('It starts from the last commit', { exact: false }).waitFor(); await shot('copy'); await request.fill('work in a copy');
      await adding.getByRole('button', { name: 'Start', exact: true }).click(); await phone.locator('#start-error').filter({ hasText: 'This repository has no commit yet' }).waitFor({ timeout: 30000 }); assert.deepEqual(await made(), []); assert.equal(await request.inputValue(), 'work in a copy');
      require('node:child_process').execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: project });
      await adding.getByRole('button', { name: 'Start', exact: true }).click(); await phone.locator('.phone-chat').filter({ hasText: 'You said: work in a copy' }).waitFor({ timeout: 60000 }); const [folder, ...others] = await made(); assert.ok(folder); assert.deepEqual(others, [], 'one copy');
      const there = await phone.evaluate(async () => { const headers = { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }; const own = (await (await fetch('/api/channels', { headers })).json()).find((item) => item.title === 'work in a copy'); const { projects } = await (await fetch('/api/projects', { headers })).json();
        const settings = await (await fetch('/api/channel-settings?sessionId=' + own.sessionId, { headers })).json();
        const look = async (directory) => { const answer = await fetch('/api/repository', { method: 'POST', headers, body: JSON.stringify({ action: 'status', directory }) }); return { status: answer.status, body: await answer.json() }; }; const changes = await look(settings.directory); const ship = (await fetch('/api/repository', { method: 'POST', headers, body: JSON.stringify({ action: 'ship-status', directory: settings.directory }) })).status; const above = await look(settings.directory.replace(/[\\/][^\\/]+$/, '')); const closed = (await fetch('/api/control', { method: 'POST', headers, body: JSON.stringify({ sessionId: own.sessionId, control: 'close' }) })).status; localStorage.removeItem('trace-remote-place'); return { directory: settings.directory, projects, closed, changes, ship, above }; });
      assert.equal(there.directory, path.join(trees, folder), 'the channel works in the copy'); assert.equal(there.closed, 200); assert.equal(there.projects.find((item) => item.directory === there.directory)?.name, `project (copy ${folder.slice(0, 4)})`, 'the copy goes by its project’s name');
      assert.equal(there.changes.status, 200, `its changes open on the phone: ${JSON.stringify(there.changes.body)}`); assert.equal(there.ship, 200, 'and its Ship'); assert.equal(there.above.status, 400, 'the folder the copies are in does not');
      await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').filter({ hasText: 'work in a copy' }).waitFor({ state: 'detached' }); }
    // Told when an agent finishes: the phone's own switch, there once its alerts are on (said here, as no push service is reachable).
    { await phone.route('**/api/alerts', async (route) => { const real = await route.fetch(); await route.fulfill({ json: { ...await real.json(), on: true } }); }); await phone.reload(); const replies = phone.getByRole('switch', { name: /Also when an agent finishes/ }); await replies.waitFor(); assert.equal(await replies.isChecked(), false, 'off until it is asked for');
      await replies.scrollIntoViewIfNeeded(); await replies.click(); await phone.waitForFunction(() => { const box = document.getElementById('alerts-replies'); return box?.checked && !box.disabled; }); await shot('alerts');
      await phone.reload(); await replies.waitFor(); assert.equal(await replies.isChecked(), true, 'the computer keeps the choice'); await phone.unroute('**/api/alerts'); }
    // Channels from before an update of Trace: the notice, asked once more, restarts those that are free (the update is said here).
    { const list = await phone.evaluate(async () => (await fetch('/api/channels', { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json()); const controls = [];
      const told = list.map((channel) => channel.channel === 2 ? { ...channel, running: true, runId: 'old-run', ready: true, attention: null, missing: ['watching and listening to videos'] } : channel);
      await phone.route('**/api/stream*', (route) => route.fulfill({ contentType: 'text/event-stream', body: `event: channels\ndata: ${JSON.stringify(told)}\n\n` })); await phone.route('**/api/control', (route) => { controls.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
      await phone.reload(); const notice = phone.locator('#updated'); await notice.getByText(/^CH2 · .* started before Trace was updated and does not have what the update brought: watching and listening to videos\.$/).waitFor();
      await notice.getByRole('button', { name: 'Restart it', exact: true }).click(); await notice.getByText('It stops and starts again on its conversation.', { exact: false }).waitFor(); await shot('restart'); assert.deepEqual(controls, [], 'nothing restarts before the second press');
      await notice.getByRole('button', { name: 'Restart it', exact: true }).click(); for (let i = 0; i < 50 && !controls.length; i++) await phone.waitForTimeout(100); assert.deepEqual(controls, [{ sessionId: codexId, control: 'restart' }]);
      await notice.getByRole('button', { name: 'Dismiss', exact: true }).click(); await notice.waitFor({ state: 'hidden' }); await phone.unroute('**/api/stream*'); await phone.unroute('**/api/control'); await phone.reload(); await phone.locator('#channel-list button').first().waitFor(); }
    assert.equal(await phone.evaluate(async () => (await fetch('/api/channel-add', { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: 'claude', chat: true }) })).status), 200);
    // The computer lists its projects with full folders for the folder choice, and refuses a folder it does not list.
    const projectList = await phone.evaluate(async () => { const headers = { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }; const projects = await fetch('/api/projects', { headers }); const refused = await fetch('/api/channel-add', { method: 'POST', headers, body: JSON.stringify({ engine: 'shell', directory: 'not/a/full/path' }) }); return { status: projects.status, projects: (await projects.json()).projects, refused: refused.status }; });
    assert.equal(projectList.status, 200); assert.ok(Array.isArray(projectList.projects)); assert.equal(projectList.refused, 400);
    await phone.locator('#channel-list button').filter({ hasText: 'CH3' }).waitFor();
    await phone.locator('#channel-list button').filter({ hasText: 'CH3' }).click();
    const idle = '**/api/run-context?*';
    await phone.route(idle, route => route.fulfill({ json: { context: { used: 310700, lastReply: new Date(Date.now() - 7200000).toISOString() } } }));
    await phone.getByRole('button', { name: 'Start CH3', exact: true }).click();
    const box = phone.getByRole('textbox', { name: 'Message to Claude', exact: true });
    await phone.waitForFunction(() => { const area = document.querySelector('.phone-chat textarea'); return area && !area.disabled; });
    const compact = phone.locator('.chat-idle-compact');
    await compact.waitFor();
    assert.equal(await compact.evaluate(el => {
      const [a, b] = [...el.querySelectorAll('button')].map(btn => btn.getBoundingClientRect());
      return a.height >= 44 && b.height >= 44 && (b.left - a.right >= 8 || b.top - a.bottom >= 8);
    }), true, 'Compact and Keep have separate touch targets');
    await phone.unroute(idle);
    await compact.getByRole('button', { name: 'Keep', exact: true }).click();
    await compact.waitFor({ state: 'detached' });
    // Simulate an overlay keyboard, including a dismissal without a final visual viewport resize.
    const sizes = await box.evaluate(area => {
      const view = window.visualViewport;
      const bottom = () => Math.round(area.closest('.chat-composer').getBoundingClientRect().bottom);
      const full = innerHeight; const reduced = full - 190;
      area.focus();
      try {
        Object.defineProperty(view, 'height', { configurable: true, value: reduced });
        view.dispatchEvent(new Event('resize')); const editing = bottom();
        area.blur(); return { full, reduced, editing, restored: bottom() };
      } finally { delete view.height; view.dispatchEvent(new Event('resize')); }
    });
    assert.equal(sizes.editing, sizes.reduced); assert.equal(sizes.restored, sizes.full);
    await box.fill('hello from the phone'); await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await phone.locator('.phone-chat').filter({ hasText: 'You said: hello from the phone' }).waitFor();
    await phone.locator('.phone-chat .chat-user-text').filter({ hasText: 'hello from the phone' }).waitFor();
    // Its reply over, Claude is asked what the chat is about: the sidebar's line says it, and the phone's list of channels.
    await page.locator('.tr-side-group .tr-side-row[data-channel] .tr-side-title').filter({ hasText: 'Fixture topic' }).waitFor({ state: 'attached' });
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#topic-check`, 'phone-list');
    let topicPage; for (let i = 0; i < 50 && !topicPage; i++) { topicPage = app.windows().find((item) => item.url().endsWith('#topic-check')); if (!topicPage) await new Promise((resolve) => setTimeout(resolve, 100)); }
    topicPage.setDefaultTimeout(20000); await topicPage.locator('.topic').filter({ hasText: 'Fixture topic' }).waitFor(); await topicPage.close();
    // However long the conversation (made long here), only it scrolls: the message box stays at the foot of the screen.
    const scrolled = await phone.locator('.phone-chat .chat-thread').evaluate((thread) => { const at = thread.scrollTop; thread.style.gap = '1500px'; try { const long = thread.scrollHeight > thread.clientHeight + 500; const moved = []; for (let box = thread.parentElement; box; box = box.parentElement) { const top = box.scrollTop; box.scrollTop = top + 400; if (box.scrollTop !== top) moved.push(box.className || box.tagName); box.scrollTop = top; } return { long, moved }; } finally { thread.style.gap = ''; thread.scrollTop = at; } });
    assert.deepEqual(scrolled, { long: true, moved: [] }, 'only the conversation scrolls on the phone');
    await openView(page, 'Workspace');
    await page.locator('[data-chat-session]').filter({ hasText: 'hello from the phone' }).filter({ hasText: 'You said: hello from the phone' }).waitFor();
    await page.locator('.session-tile').filter({ has: page.locator('[data-chat-session]') }).locator('.tr-tile-head .tr-tile-model').filter({ hasText: 'fixture-model | High' }).waitFor({ state: 'attached' });
    // The running chat's model and effort, changed from the phone's settings: the agent takes them, and the computer shows them. A default is not offered while it runs with a named model.
    await phone.getByRole('button', { name: /^Channel CH3:/ }).click(); await sheet.getByLabel('Model').waitFor(); assert.equal(await sheet.getByLabel('Model').isEnabled(), true, 'a running chat\u2019s model can change');
    await sheet.getByLabel('Model').selectOption('claude-opus-fixture'); await sheet.getByLabel('Reasoning effort').selectOption('low'); await sheet.getByText('The model changes at once, the effort with your next message.').waitFor();
    await sheet.getByRole('button', { name: 'Save', exact: true }).click(); await sheet.waitFor({ state: 'detached' });
    await page.locator('.session-tile').filter({ has: page.locator('[data-chat-session]') }).locator('.tr-tile-head .tr-tile-model').filter({ hasText: 'claude-opus-fixture | Low' }).waitFor({ state: 'attached' });
    // A message being written on the computer outlives its view: maximising the tile, restoring it, another page.
    const draft = page.getByRole('textbox', { name: 'Message to Claude', exact: true }); await draft.fill('kept while I look elsewhere');
    await (await tileControl(page, 'Isolate channel 3')).click(); assert.equal(await draft.inputValue(), 'kept while I look elsewhere', 'the draft is kept when the tile is maximised');
    await (await tileControl(page, 'Restore grid')).click(); await openView(page, 'Changes'); await openView(page, 'Workspace');
    assert.equal(await draft.inputValue(), 'kept while I look elsewhere', 'the draft is kept when the tile is restored and another page is opened'); await draft.fill('');
    // Claude's suggested next message, greyed inside the empty message box, on the computer and on the phone: Tab, or its button, puts it there to edit; it is never sent by itself.
    await draft.fill('suggest-fixture'); await draft.press('Enter');
    const suggested = async (where, field) => {
      await where.locator('.chat-suggestion-text').filter({ hasText: 'Now add a test for it.' }).waitFor();
      const at = await field.evaluate((area) => { const box = area.getBoundingClientRect(); const words = area.parentElement.querySelector('.chat-suggestion-text').getBoundingClientRect(); const middle = document.elementFromPoint(words.left + 20, words.top + words.height / 2); return { inside: words.left >= box.left && words.right <= box.right && words.top >= box.top && words.bottom <= box.bottom, clicks: middle === area || `${middle?.tagName}.${middle?.className?.baseVal ?? middle?.className} is over it`, value: area.value, hint: area.placeholder }; });
      assert.deepEqual(at, { inside: true, clicks: true, value: '', hint: '' }, 'the suggestion stands inside the empty box, and a click on it reaches the box');
    };
    await suggested(page, draft); await suggested(phone, box);
    // In narrow, short tiles too (a small window, as on the Windows runner): the box is not squeezed between its buttons.
    const small = await page.context().newCDPSession(page);
    for (const [width, height] of [[1100, 720], [1008, 680], [960, 680], [900, 640]]) {
      await small.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await page.waitForFunction((wide) => innerWidth === wide, width);
      // The tiles are laid out again after the window: measured once the box stands still inside it.
      await draft.evaluate(async (area) => { let last = ''; for (let i = 0, still = 0; i < 100 && still < 5; i++) { await new Promise((done) => setTimeout(done, 50)); const box = area.getBoundingClientRect(); const now = [box.left, box.top, box.width, box.height].join(); still = now === last && box.bottom <= innerHeight ? still + 1 : 0; last = now; } });
      if (process.env.CODING_HUB_SUGGESTION_SHOTS) { const tile = await page.locator('.session-tile').filter({ has: draft }).boundingBox(); const shot = await small.send('Page.captureScreenshot', { format: 'png', clip: { ...tile, scale: 2 } }); await fs.writeFile(path.join(process.env.CODING_HUB_SUGGESTION_SHOTS, `narrow-${width}.png`), Buffer.from(shot.data, 'base64')); }
      await suggested(page, draft); const wide = await draft.evaluate((area) => Math.round(area.getBoundingClientRect().width)); assert.ok(wide >= 150, `the message box is ${wide} px wide in a ${width} x ${height} window`);
      // Stop stands beside Send while the agent works and something is written: both keep the box's line (a stand-in Stop, for the measure only).
      assert.equal(await draft.evaluate((area) => { const send = area.closest('.chat-input-row').querySelector('.send'); const stop = send.cloneNode(true); send.before(stop); const middle = (item) => { const box = item.getBoundingClientRect(); return Math.round(box.top + box.height / 2); }; try { return Math.abs(middle(stop) - middle(send)) <= 1 && Math.abs(middle(area) - middle(send)) <= 1; } finally { stop.remove(); } }), true, `Stop and Send stand beside the box in a ${width} x ${height} window`);
    }
    await small.send('Emulation.clearDeviceMetricsOverride'); await small.detach();
    if (process.env.CODING_HUB_SUGGESTION_SHOTS) for (const [name, view, title] of [['computer', page, 'Trace'], ['phone', phone, 'phone']]) await view.screenshot({ path: path.join(process.env.CODING_HUB_SUGGESTION_SHOTS, `${name}.png`) }).catch(() => console.log(`no picture of ${title}`));
    await draft.click(); assert.equal(await draft.inputValue(), '', 'a click in the box does not take the suggestion');
    await draft.press('Tab'); assert.equal(await draft.inputValue(), 'Now add a test for it.'); assert.equal(await draft.evaluate((area) => area === document.activeElement), true, 'the cursor stays in the box');
    await phone.getByRole('button', { name: /^Suggested message: Now add a test for it\./ }).click(); assert.equal(await box.inputValue(), 'Now add a test for it.');
    assert.equal(await page.locator('.chat-user-text').filter({ hasText: 'Now add a test for it.' }).count(), 0, 'a suggestion is not sent by itself');
    assert.equal(await page.locator('.chat-suggestion').count() + await phone.locator('.chat-suggestion').count(), 0); await draft.fill(''); await box.fill('');
    // Full access asks once more; cancelled, the level in effect stays.
    const level = page.locator('[data-chat-session] select.chat-permissions').first(); const before = await level.inputValue();
    await level.selectOption('full'); const confirm = page.getByRole('alertdialog', { name: 'Turn on Full access?' });
    await confirm.getByRole('button', { name: 'Turn on Full access', exact: true }).waitFor(); assert.equal(await level.inputValue(), before, 'Full access waits to be confirmed'); if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-full-access.png') });
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click(); await confirm.waitFor({ state: 'detached' }); assert.equal(await level.inputValue(), before);
    // While a reply runs, Stop stays beside the box once the next message is being written, and Send joins it (1.31.2).
    const chatView = page.locator('[data-chat-session]').filter({ hasText: 'hello from the phone' });
    await draft.fill('slow-fixture-reply'); await draft.press('Enter'); const stopReply = chatView.getByRole('button', { name: "Stop Claude's reply", exact: true }); await stopReply.waitFor();
    await draft.fill('the next one'); assert.ok(await stopReply.isVisible(), 'Stop stays while writing'); assert.ok(await chatView.getByRole('button', { name: 'Send', exact: true }).isVisible(), 'Send is beside it');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-stop-send.png') });
    await stopReply.click(); await chatView.locator('.chat-working').waitFor({ state: 'detached' }); await draft.fill('');
    // A fenced block in a reply has its language and Copy above it.
    await draft.fill('a block\n```sh\nnpm test\n```'); await draft.press('Enter');
    const block = chatView.locator('.chat-code-block').filter({ hasText: 'npm test' }).last(); await block.locator('.chat-code-head').filter({ hasText: 'sh' }).waitFor();
    await block.getByRole('button', { name: 'Copy this sh', exact: true }).click(); await block.getByText('Copied', { exact: true }).waitFor();
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'npm test', 'Copy takes the code');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-code.png') });
    await box.fill('please write a note'); await phone.getByRole('button', { name: 'Send', exact: true }).click();
    // The approval shows what the new file holds, not only its name.
    await phone.locator('.phone-chat .chat-permission .chat-permission-changes pre.added').filter({ hasText: 'hi' }).waitFor();
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await page.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-approval.png') });
    await phone.locator('.phone-chat .chat-permission').getByRole('button', { name: 'Allow', exact: true }).click();
    await phone.locator('.phone-chat').filter({ hasText: 'Wrote notes.txt.' }).waitFor();
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-chat.png') });
    // A message on its way keeps what is written after it (audit #10): its answer held back, a follow-up is written and an
    // image attached; once it is taken only it leaves the box. The follow-up outlives the chat being drawn again.
    let letGo; const heldBack = new Promise((resolve) => { letGo = resolve; });
    await phone.route('**/api/chat', async (route) => { await heldBack; await route.continue(); }, { times: 1 });
    await box.fill('held back'); await phone.getByRole('button', { name: 'Send', exact: true }).click(); await box.fill('the follow-up');
    await phone.getByRole('button', { name: 'Attach or add an agent', exact: true }).click(); const chooser = phone.waitForEvent('filechooser');
    await phone.getByRole('menuitem', { name: 'Attach files', exact: true }).click(); await (await chooser).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await phone.getByRole('img', { name: 'Attached image 1', exact: true }).waitFor();
    letGo(); await phone.locator('.phone-chat .chat-user-text').filter({ hasText: 'held back' }).waitFor(); await phone.locator('.phone-chat').filter({ hasText: 'You said: held back' }).waitFor();
    assert.equal(await box.inputValue(), 'the follow-up', 'the follow-up stays once the first message is taken'); assert.equal(await phone.locator('.phone-chat .chat-attachments img').count(), 1, 'and so does its image');
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').filter({ hasText: 'CH3' }).click();
    await phone.locator('.phone-chat .chat-attachments img').waitFor(); assert.equal(await box.inputValue(), 'the follow-up', 'the draft is kept when the chat is drawn again');
    await phone.getByRole('button', { name: 'Remove image 1', exact: true }).click(); await box.fill('');
    // Any file from the phone: sent to the computer, kept there, named to the agent by its path and shown by its name.
    await phone.getByRole('button', { name: 'Attach or add an agent', exact: true }).click(); const files = phone.waitForEvent('filechooser');
    await phone.getByRole('menuitem', { name: 'Attach files', exact: true }).click(); await (await files).setFiles({ name: 'q3 totals.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') });
    await phone.getByRole('button', { name: 'Remove q3 totals.csv', exact: true }).waitFor(); assert.equal(await box.inputValue(), '', 'the box holds the words only');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-files.png') });
    await box.fill('check these'); await phone.getByRole('button', { name: 'Send', exact: true }).click(); await phone.locator('.phone-chat .chat-message.user .chat-files').filter({ hasText: 'q3 totals.csv' }).waitFor();
    // This turn's own change to the project, for Undo below: written while it is under way, before the snapshot of its end.
    const made = path.join(project, 'made-by-the-turn.txt'); await fs.writeFile(made, 'x');
    const named = (await phone.locator('.phone-chat .chat-message.user .chat-files li').last().getAttribute('title')); assert.equal(await fs.readFile(named, 'utf8'), 'a,b\n1,2\n', 'the computer kept the file'); assert.ok(named.includes('attachments'), named);
    await phone.locator('.phone-chat').filter({ hasText: 'You said: check these' }).waitFor();
    // Undo last turn, from the Channel sheet opened right after the reply (the computer finishes that turn's snapshot before it answers): asked first with what would change, and the agent is told with the next message from the phone.
    { await phone.locator('.phone-chat .chat-working').waitFor({ state: 'detached' });
      await phone.getByRole('button', { name: /^Channel CH3:/ }).click(); const last = sheet.locator('.undo-box'); await last.getByRole('button', { name: 'Undo last turn', exact: true }).click();
      await last.getByText(/^Put the files back as they were .* 1 file changes\. CH2 also works in this folder; its changes go back too\.$/).waitFor(); await shot('undo'); await fs.access(made); await last.getByRole('button', { name: 'Undo last turn', exact: true }).click();
      await last.getByText('Files restored. The agent is told with your next message.', { exact: true }).waitFor(); await assert.rejects(fs.access(made), 'the file is gone'); await last.getByRole('button', { name: 'Redo', exact: true }).waitFor();
      await sheet.getByRole('button', { name: 'Close', exact: true }).click(); await sheet.waitFor({ state: 'detached' });
      await box.fill('after the undo'); await phone.getByRole('button', { name: 'Send', exact: true }).click(); await phone.locator('.phone-chat').filter({ hasText: 'You said: Note from Trace: before this message, Undo last turn was used' }).waitFor();
      assert.equal(await phone.locator('.phone-chat .chat-user-text').last().textContent(), 'after the undo', 'the thread shows what was written'); }
    // A side question from the phone, as /btw: asked on a copy, answered in its panel on both screens, and added to the chat only when asked.
    { await phone.locator('.phone-chat .chat-working').waitFor({ state: 'detached' });
      // Not saved by its CLI yet (the stand-in saves none): the phone says so, and the question is back in the box.
      await box.fill('/btw too soon?'); await phone.getByRole('button', { name: 'Send', exact: true }).click(); await phone.getByRole('region', { name: 'Side question' }).getByText('Claude has not saved this conversation yet.', { exact: false }).waitFor();
      await phone.waitForFunction(() => document.querySelector('.phone-chat .chat-composer textarea')?.value === '/btw too soon?');
      const lead = await phone.evaluate(async () => (await (await fetch('/api/channels', { headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token') } })).json()).find((item) => item.channel === 3));
      const saved = path.join(root, 'claude', 'projects', 'project'); await fs.mkdir(saved, { recursive: true }); await fs.writeFile(path.join(saved, `${lead.runId}.jsonl`), JSON.stringify({ type: 'user', sessionId: lead.runId, cwd: project, uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello from the phone' } }) + '\n');
      await box.fill('/btw what is this for?'); await phone.getByRole('button', { name: 'Send', exact: true }).click();
      const aside = phone.getByRole('region', { name: 'Side question' }); await aside.getByText('You said: what is this for?', { exact: false }).waitFor(); await shot('side'); assert.equal(await box.inputValue(), '', 'the question left the box');
      await page.getByRole('region', { name: 'Side question' }).getByText('You said: what is this for?', { exact: false }).waitFor(); assert.equal(await phone.locator('.phone-chat .chat-user-text').filter({ hasText: '/btw' }).count(), 0, 'the chat did not get it');
      await aside.getByRole('textbox', { name: 'Side question' }).fill('and this?'); await aside.getByRole('button', { name: 'Ask', exact: true }).click(); await aside.getByText('You said: and this?', { exact: false }).waitFor();
      await aside.getByRole('button', { name: 'Add to chat', exact: true }).click(); await phone.locator('.phone-chat .chat-user-text').filter({ hasText: 'From a side question: and this?' }).waitFor();
      await aside.getByRole('button', { name: 'Close the side question', exact: true }).click(); await aside.waitFor({ state: 'detached' }); await page.getByRole('region', { name: 'Side question' }).waitFor({ state: 'detached' }); await phone.locator('.phone-chat .chat-working').waitFor({ state: 'detached' });
      await phone.getByRole('button', { name: 'Attach or add an agent', exact: true }).click(); await phone.getByRole('menuitem', { name: 'Side question', exact: true }).waitFor(); await phone.keyboard.press('Escape'); }
    // A Round Table from the phone: this computer's tables, one chosen with its agents, which the computer opens as its own panel does.
    // On the phone the Round Table is under the message box's + (2026-12 critique: three icons squeezed the box).
    // The chat's + is a menu as + Channel is (audit A3): Escape closes it back on +.
    await phone.getByRole('button', { name: 'Attach or add an agent', exact: true }).click(); await phone.getByRole('menuitem', { name: 'Attach files', exact: true }).waitFor();
    await phone.keyboard.press('Escape'); assert.equal(await phone.getByRole('menuitem', { name: 'Attach files', exact: true }).count(), 0, 'Escape closes the chat\'s +');
    assert.equal(await phone.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Attach or add an agent');
    await phone.getByRole('button', { name: 'Attach or add an agent', exact: true }).click(); await phone.getByRole('menuitem', { name: 'Round Table: add agents', exact: true }).click();
    const seats = phone.getByRole('dialog', { name: 'Round Table' }); await seats.getByLabel('Seat 2 agent', { exact: true }).waitFor(); assert.equal(await seats.getByLabel('Seat 2 agent', { exact: true }).inputValue(), 'codex');
    await seats.getByRole('button', { name: 'Add seat', exact: true }).click(); assert.equal(await seats.getByLabel(/^Seat \d agent$/).count(), 2); await seats.getByRole('button', { name: 'Remove seat 3', exact: true }).click();
    assert.ok(await seats.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().right <= innerWidth + 1), 'the Round Table panel fits the phone');
    await seats.getByLabel('Rounds', { exact: true }).selectOption('1'); if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-seats.png') });
    await seats.getByRole('button', { name: 'Start Round Table', exact: true }).click(); await seats.waitFor({ state: 'detached', timeout: 60000 });
    await phone.locator('.phone-chat .table-bar').filter({ hasText: 'Claude Code edits files' }).waitFor({ timeout: 90000 });
    await phone.locator('#channel-list, .phone-chat').first().waitFor();
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-table.png') });
    await stopFromPhone('CH3');
    await phone.getByRole('button', { name: 'Start CH3', exact: true }).waitFor();
    await openSettings(page, 'Phone and computers'); await card.scrollIntoViewIfNeeded();

    // The phone's other tabs: today's usage, the task board, conversation history and memory, from this computer.
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('.tabbar').waitFor();
    await phone.locator('.tabbar').getByRole('button', { name: 'Usage' }).click();
    await phone.locator('.phone-card').filter({ hasText: 'Today' }).filter({ hasText: 'tokens' }).waitFor();
    await phone.locator('.phone-card').filter({ hasText: 'Plan limits' }).waitFor();
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-usage.png') });
    await phone.locator('.tabbar').getByRole('button', { name: 'Tasks' }).click();
    await phone.locator('.empty').filter({ has: phone.getByText('No tasks', { exact: true }) }).getByText('Give a channel a task on the computer', { exact: false }).waitFor();
    await phone.locator('.tabbar').getByRole('button', { name: 'History' }).click();
    await phone.locator('.screen-host').filter({ hasNotText: 'Loading' }).waitFor();
    assert.equal(await phone.locator('.screen-host .error').count(), 0, 'history loads without an error');
    await phone.locator('.tabbar').getByRole('button', { name: 'More' }).click();
    await phone.getByRole('textbox', { name: 'Title' }).fill('From the phone'); await phone.getByRole('textbox', { name: 'Note' }).fill('Checked the build.');
    await phone.getByRole('button', { name: 'Save handoff', exact: true }).click();
    await phone.locator('.note').filter({ hasText: 'From the phone' }).waitFor();
    // Settings on the phone (More → Settings): the computer's everyday settings under its section names, each saved on
    // the computer as it is changed, and read again by the computer's window. The search finds a computer-only setting
    // too, and says where it is changed.
    {
    const saved = async () => (await page.evaluate(() => window.codingHub.hub({ action: 'preferences' }))).value;
    const before = await saved(); await phone.getByRole('button', { name: 'Settings', exact: true }).click();
    const safe = phone.getByRole('switch', { name: /^Let agents run safe commands without asking/ }); await safe.waitFor(); assert.equal(await safe.isChecked(), true);
    assert.deepEqual(await phone.locator('.phone-card h2').allTextContents(), ['Agents', 'Memory and rules', 'Tasks and checks', 'Alerts and budget']);
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-settings.png') });
    await safe.click(); await phone.getByText('Saved on the computer.', { exact: true }).waitFor(); assert.equal((await saved()).safeActions, false, 'the phone\'s change is saved in the computer\'s preferences');
    const tokens = phone.getByRole('spinbutton', { name: 'Daily token budget', exact: true }); await tokens.fill('250000'); await tokens.press('Enter');
    for (let i = 0; i < 50 && (await saved()).dailyTokens !== 250000; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const kept = await saved(); assert.equal(kept.dailyTokens, 250000); assert.equal(kept.driveDirectory, before.driveDirectory, 'the phone changed no other preference'); assert.equal(kept.terminalFontSize, before.terminalFontSize);
    // The computer's window shows the change without being asked to: its Settings would otherwise save an older copy over it.
    await openSettings(page, 'Agents'); await page.getByRole('switch', { name: 'Let agents run safe commands without asking', exact: true, checked: false }).waitFor();
    const find = phone.getByRole('searchbox', { name: 'Find a setting', exact: true }); await find.fill('backup');
    await phone.locator('.setting-result').filter({ hasText: 'Local backup and recovery' }).getByText('Change this on your computer: Settings → Backup and data', { exact: true }).waitFor();
    assert.equal(await phone.locator('button.setting-result').count(), 0, 'a computer-only setting is not a button on the phone');
    if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-settings-search.png') });
    await find.fill('budget'); if (process.env.CODING_HUB_REMOTE_SCREENSHOT) await phone.screenshot({ path: process.env.CODING_HUB_REMOTE_SCREENSHOT.replace(/\.png$/, '-settings-search-budget.png') });
    await phone.locator('button.setting-result').filter({ hasText: 'Daily cost budget in USD' }).click();
    await phone.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Daily cost budget in USD');
    // A computer-only preference sent by the phone's own key is refused, and nothing of it is saved.
    const refused = await phone.evaluate(async () => (await fetch('/api/settings', { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, body: JSON.stringify({ alerts: false, syncDevices: true, driveDirectory: 'C:\\Elsewhere' }) })).status);
    assert.equal(refused, 400); assert.equal((await saved()).driveDirectory, kept.driveDirectory); assert.notEqual((await saved()).alerts, false);
    // Back as they were, for the checks that follow.
    await tokens.fill(''); await tokens.press('Enter'); await safe.click(); for (let i = 0; i < 50 && ((await saved()).safeActions === false || (await saved()).dailyTokens); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.notEqual((await saved()).safeActions, false); assert.equal((await saved()).dailyTokens, null);
    }
    await phone.locator('.tabbar').getByRole('button', { name: 'Channels' }).click(); await phone.locator('#channel-list button').first().waitFor();
    // A hierarchy Round Table started on the computer: the planner's reply reaches the phone, labelled, under the steps bar.
    await openView(page, 'Workspace'); await startTable(page, 'Round Table (hierarchy)');
    await page.locator('.chain-bar').waitFor({ timeout: 90000 });
    const tableBox = page.getByRole('textbox', { name: 'Message to the Round Table' }); await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((area) => area.getAttribute('aria-label') === 'Message to the Round Table' && !area.disabled));
    await tableBox.fill('Plan a footer'); await tableBox.press('Enter');
    // Codex challenges the plan next; the stand-in Codex cannot answer, so the challenge stops and is left out.
    const leaveOut = page.locator('.chain-bar').getByRole('button', { name: 'Continue without the challenge', exact: true });
    await leaveOut.waitFor({ timeout: 60000 }); await leaveOut.click();
    await page.locator('.chain-bar').filter({ hasText: 'plan is ready' }).filter({ hasText: 'The challenge was left out at your request.' }).waitFor({ timeout: 60000 });
    // A revision the person asks for survives Stop: Continue asks the planner for it again (the stand-in planner answers
    // with the prompt it was given, after 4 s for this note, and an interrupt cancels that answer).
    await tableBox.fill('Make the footer smaller, slow-fixture-reply'); await tableBox.press('Enter');
    const chainBar = page.locator('.chain-bar');
    await chainBar.getByRole('button', { name: 'Stop', exact: true }).click({ timeout: 30000 });
    await chainBar.getByRole('button', { name: 'Continue', exact: true }).click({ timeout: 30000 });
    await chainBar.getByRole('button', { name: 'Approve plan', exact: true }).waitFor({ timeout: 60000 });
    const revised = page.locator('.table-planner').filter({ hasText: 'The person asks you to revise the plan' });
    assert.equal(await revised.count(), 1, 'one planner answer to the revision: the stopped turn left none');
    assert.match(await revised.innerText(), /Make the footer smaller, slow-fixture-reply/);
    await phone.locator('#channel-list button').filter({ hasText: 'Round Table' }).filter({ hasNotText: 'CH3' }).first().click();
    await phone.locator('.phone-chat .chain-bar').filter({ hasText: 'Round Table · hierarchy' }).filter({ hasText: 'Approve plan' }).waitFor({ timeout: 30000 });
    await phone.locator('.phone-chat .chat-author').filter({ hasText: 'Planner' }).first().waitFor({ timeout: 30000 });
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.locator('#channel-list button').first().waitFor();
    // A bot's chat (docs/bots.md, section 22): the computer runs it with no channel, so the phone opens it from Bots, by its bot.
    // A watch-only phone reads it and the computer refuses its message (403); allowed, its message starts the chat on the
    // computer, the reply comes back, and an approval asked there is answered from the phone.
    const botId = await page.evaluate(async (bot) => { const saved = await window.codingHub.workbench({ action: 'bot-save', bot }); if (!saved.ok) throw new Error(saved.error.message); return saved.value.bots.find((item) => item.name === 'Scout').id; }, chatBot('Scout'));
    const hostChats = () => page.evaluate(async () => (await window.codingHub.workbench({ action: 'bot-chat-list' })).value);
    const asPhone = (route, body) => phone.evaluate(async ([route, body]) => { const response = await fetch(route, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + localStorage.getItem('trace-remote-token'), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, body: await response.json().catch(() => null) }; }, [route, body]);
    const mayRun = card.getByRole('switch', { name: 'Can start and stop agents' });
    const setMayRun = async (on) => { await openSettings(page, 'Phone and computers'); await card.scrollIntoViewIfNeeded(); if ((await mayRun.isChecked()) !== on) await mayRun.click(); for (let i = 0; i < 100 && (await mayRun.isChecked()) !== on; i++) await new Promise((resolve) => setTimeout(resolve, 100)); assert.equal(await mayRun.isChecked(), on); };
    // A bot in the project's team beside Scout, who has a folder of its own (docs/bots.md, section 24): the phone's Bots screen is by team.
    const veraId = await page.evaluate(async (bot) => { const saved = await window.codingHub.workbench({ action: 'bot-save', bot }); if (!saved.ok) throw new Error(saved.error.message); return saved.value.bots.find((item) => item.name === 'Vera').id; }, { ...chatBot('Vera'), title: 'Reviewer', folder: { kind: 'project', directory: project } });
    const hostVera = () => page.evaluate(async (id) => (await window.codingHub.workbench({ action: 'bot-list' })).value.bots.find((item) => item.id === id), veraId);
    await setMayRun(false);
    // Render a running objective without starting an agent. The real server rejects stale and watch-only requests.
    const objectiveTeam = (await asPhone('/api/bots')).body.teams.find(t => !t.own).key;
    const goal = { id: require('node:crypto').randomUUID(), started: Date.now(), state: 'running', jobs: 4, done: 2, calls: 7, maxCalls: 25, tokens: 15000, repairs: 1, lastCheck: false, canResume: false, edits: true, draft: true, docker: 'remote', network: false };
    assert.deepEqual((await asPhone('/api/bot-objectives')).body, {});
    await phone.route('**/api/bot-objectives', route => route.fulfill({ json: { [objectiveTeam]: goal } }));
    await phone.locator('.tabbar').getByRole('button', { name: 'More' }).click(); await phone.getByRole('button', { name: 'Bots', exact: true }).click();
    // Grouped as the computer's Bots page: a heading for the project's team (its folder's last part) and one for Not in a project, each bot under its own, with its role and what it is doing in words.
    const teamName = path.basename(project); const team = phone.locator('section.bot-team').filter({ has: phone.getByRole('heading', { name: teamName, exact: true }) }); const loose = phone.locator('section.bot-team').filter({ has: phone.getByRole('heading', { name: 'Not in a project', exact: true }) });
    await team.locator(`#bot-${veraId}`).waitFor(); await loose.locator(`#bot-${botId}`).waitFor();
    const progress = team.locator('.bot-objective');
    await progress.getByText('Objective · Running').waitFor();
    assert.match(await progress.innerText(), /2 of 4 jobs done/); assert.equal(await progress.getByRole('button').count(), 0);
    const cancel = { action: 'objective-control', team: objectiveTeam, id: goal.id, command: 'cancel' };
    assert.equal((await asPhone('/api/bot-action', cancel)).status, 403);
    assert.equal(await team.locator(`#bot-${botId}`).count(), 0, 'a bot with its own folder is not under the project’s team'); assert.match(await team.locator(`#bot-${veraId}`).innerText(), /Vera\s*Ready[\s\S]*Reviewer · Claude Code/);
    assert.match(await team.locator('.bot-team-line').innerText(), /^1 bot$/);
    const search = phone.getByRole('searchbox', { name: 'Find a bot' });
    await search.fill('reviewer'); await loose.locator(`#bot-${botId}`).waitFor({ state: 'detached' });
    const info = team.locator('.bot-info'); await info.locator('summary').click(); assert.equal(await info.locator('.bot-detail').isVisible(), true);
    await search.fill(''); await loose.locator(`#bot-${botId}`).waitFor();
    // What the computer sends: the teams, by a key that is no folder; nothing of the project's path but its last part.
    const sent = await asPhone('/api/bots'); assert.equal(sent.status, 200); const sentTeam = sent.body.teams.find((item) => item.name === teamName); assert.match(sentTeam.key, /^t[0-9a-f]{20}$/);
    assert.deepEqual(sent.body.teams.map((item) => [item.name, item.paused, item.own === true]), [[teamName, false, false], ['Not in a project', false, true]]); assert.equal(sent.body.bots.find((item) => item.id === veraId).teamKey, sentTeam.key);
    // Nothing of where the project is, in the bots or in their chats: not the folder as it is, as JSON writes it or with the other slash, not the folder above it, no drive and no separator before the team's name. The key is no plain hash of the folder.
    const sentChats = await asPhone('/api/bot-chats'); const everything = JSON.stringify(sent.body) + JSON.stringify(sentChats.body); const plain = everything.replace(/\\\\/g, '\\');
    for (const part of [project, project.replace(/\\/g, '/'), path.dirname(project), path.dirname(project).replace(/\\/g, '/'), path.basename(root), path.basename(path.dirname(root)) + path.sep + path.basename(root)]) assert.ok(!plain.includes(part) && !plain.toLowerCase().includes(part.toLowerCase()), `no part of the project folder’s path reaches the phone (${part})`);
    assert.ok(!new RegExp(`[\\\\/:]\\s*${teamName}`).test(plain) && !/"[A-Za-z]:[\\/]/.test(plain), 'no drive or separator comes with the team’s name');
    const { createHash } = require('node:crypto'); for (const guess of [project, project.toLowerCase(), project.replace(/\\/g, '/').toLowerCase(), 'project:' + project.replace(/\\/g, '/').toLowerCase()]) assert.ok(!createHash('sha256').update(guess).digest('hex').includes(sentTeam.key.slice(1)), 'the team’s key is not a hash of its folder');
    // An offered skill cannot be approved, and a skill cannot be added or removed, by a phone that may not act (403, before the body is read).
    assert.equal((await asPhone('/api/bot-action', { action: 'skill-approve', botId: veraId, routineId: veraId, skill: { name: 'x', description: '', instructions: 'y' } })).status, 403);
    assert.equal((await asPhone('/api/bot-manage', { action: 'skill-save', botId: veraId, skill: { name: 'x', description: '', instructions: 'y' } })).status, 403);
    // Watch-only: no Pause the team, and the computer refuses the team's pause itself (403), whatever the screen shows.
    assert.equal(await phone.getByRole('button', { name: /the team/ }).count(), 0, 'a watch-only phone is offered no team pause');
    const refusedPause = await asPhone('/api/bot-action', { action: 'team-pause', team: sentTeam.key }); assert.equal(refusedPause.status, 403, 'the computer refuses a watch-only phone’s team pause'); assert.match(refusedPause.body.error, /Can start and stop agents/);
    assert.ok(!(await hostVera()).teamPaused, 'a refused team pause pauses nothing');
    await phone.locator(`#bot-${botId}`).getByRole('button', { name: 'Open chat', exact: true }).click();
    await phone.getByRole('heading', { name: 'Scout’s chat', exact: true }).waitFor(); await phone.locator('.chat-host .remote-chat').waitFor();
    // Watch-only: it reads the bot's chat, has no message box, and the computer refuses its message before anything starts.
    assert.equal(await phone.locator('.chat-host textarea').count(), 0, 'no message box on a watch-only phone');
    const listed = await asPhone('/api/bot-chats'); assert.equal(listed.status, 200); const scoutChat = listed.body.find((item) => item.botId === botId);
    assert.deepEqual({ running: scoutChat.running, workspace: scoutChat.workspace, engine: scoutChat.engine }, { running: false, workspace: false, engine: 'claude' });
    assert.equal((await asPhone(`/api/transcript?sessionId=${encodeURIComponent(scoutChat.sessionId)}`)).status, 200, 'a stopped bot chat’s conversation is read on the computer');
    assert.equal((await asPhone('/api/bot-chat', { botId, text: 'not from a watch-only phone' })).status, 403, 'the computer refuses a watch-only phone’s message to a bot');
    assert.deepEqual(await hostChats(), [], 'a refused message starts nothing');
    // Allowed: the message box comes (the chat is drawn again as itself, not as a channel), and a message starts the chat.
    await setMayRun(true);
    const botBox = phone.locator('.chat-host').getByRole('textbox', { name: 'Message to Claude', exact: true }); await botBox.waitFor();
    await botBox.fill('hello bot from the phone'); await phone.locator('.chat-host').getByRole('button', { name: 'Send', exact: true }).click();
    await phone.locator('.chat-host .chat-message.assistant').filter({ hasText: 'You said: hello bot from the phone' }).waitFor({ timeout: 30000 });
    await phone.locator('.chat-host .chat-user-text').filter({ hasText: 'hello bot from the phone' }).waitFor();
    const running = (await hostChats()).find((item) => item.botId === botId); assert.equal(running.status, 'running');
    const savedIds = await page.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace.sessions.map((session) => session.id)); assert.ok(!savedIds.includes(running.sessionId), 'the bot’s chat is no channel of the workspace');
    assert.ok(!(await asPhone('/api/channels')).body?.some?.((channel) => channel.sessionId === running.sessionId), 'nor a channel on the phone');
    // An approval asked in the bot's chat: Needs you under the bot on the computer's list, answered from the phone.
    await botBox.fill('please write a file'); await botBox.press('Enter');
    const botAllow = phone.locator('.chat-host').getByRole('button', { name: 'Allow', exact: true }); await botAllow.waitFor({ timeout: 30000 });
    assert.equal((await asPhone('/api/bot-chats')).body.find((item) => item.botId === botId).waiting, 'Approve Write: notes.txt');
    await page.locator('.tr-side-needing').getByText('Scout needs you', { exact: true }).waitFor({ state: 'attached' });
    await botAllow.click();
    await phone.locator('.chat-host .chat-message.assistant').filter({ hasText: 'Wrote notes.txt.' }).waitFor({ timeout: 30000 });
    for (let i = 0; i < 100 && (await hostChats()).find((item) => item.botId === botId).waiting; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await hostChats()).find((item) => item.botId === botId).waiting, null, 'the phone’s answer clears what waited on the computer');
    await page.locator('.tr-side-needing').getByText('Scout needs you', { exact: true }).waitFor({ state: 'detached' });
    // The computer's Bots page shows the same conversation, the phone's messages as the person's.
    // Scout has a folder of its own: its roster is the last team's, Not in a project (the page opens on the project's team, where Vera is).
    await openView(page, 'Bots'); await page.locator('.bot-rail-team[data-team="own"]').click(); await page.locator(`.bot-roster [data-member="${botId}"]`).click();
    await page.locator('.bot-talk .chat-user-text').filter({ hasText: 'hello bot from the phone' }).waitFor(); await page.locator('.bot-talk .chat-thread').filter({ hasText: 'Wrote notes.txt.' }).waitFor();
    await phone.getByRole('button', { name: 'Back to Bots' }).click(); await phone.locator(`#bot-${botId}`).waitFor();
    await progress.getByRole('button', { name: 'Pause objective' }).waitFor();
    await progress.getByRole('button', { name: 'Cancel objective' }).click();
    await progress.getByRole('button', { name: 'Keep objective' }).click();
    await progress.getByRole('button', { name: 'Cancel objective' }).click();
    const sentCancel = phone.waitForRequest(req => req.url().endsWith('/api/bot-action'));
    await progress.getByRole('button', { name: 'Yes, cancel' }).click();
    assert.deepEqual((await sentCancel).postDataJSON(), cancel);
    await phone.locator('.bots-note').filter({ hasText: 'This objective changed' }).waitFor();
    await phone.unroute('**/api/bot-objectives');
    // Allowed now: Pause the team on the phone pauses it on the computer, the phone says so in the computer's words, and Resume the team turns it on again.
    // A phone that may start agents saves a skill (docs/bots.md, section 24.9): one without its text, or past the Bots page's limit, is refused by the computer's own schema.
    for (const skill of [undefined, { name: 'x', description: '', instructions: ' ' }, { name: 'x', description: '', instructions: 'x'.repeat(20001) }]) { const refused = await asPhone('/api/bot-action', { action: 'skill-approve', botId: veraId, routineId: veraId, ...(skill ? { skill } : {}) }); assert.equal(refused.status, 400, 'a skill that does not keep to the Bots page’s limits is refused'); }
    assert.equal(await team.getByRole('button', { name: /Pause the team/ }).count(), 0);
    await team.getByRole('button', { name: 'Manage', exact: true }).click();
    await team.getByRole('button', { name: `Pause the team ${teamName}`, exact: true }).click();
    await team.getByRole('button', { name: `Resume the team ${teamName}`, exact: true }).waitFor(); await team.locator(`#bot-${veraId}`).filter({ hasText: 'Paused with the team' }).waitFor();
    await team.locator('.bot-paused').filter({ hasText: 'This team is paused' }).waitFor(); assert.equal((await hostVera()).teamPaused, true, 'the phone’s team pause holds the team on the computer');
    assert.ok(!(await page.evaluate(async (id) => (await window.codingHub.workbench({ action: 'bot-list' })).value.bots.find((item) => item.id === id), botId)).teamPaused, 'a bot with its own folder is not paused with a team');
    await team.getByRole('button', { name: `Resume the team ${teamName}`, exact: true }).click();
    await team.getByRole('button', { name: `Pause the team ${teamName}`, exact: true }).waitFor(); assert.ok(!(await hostVera()).teamPaused, 'the phone’s Resume the team turns it on again');
    await phone.locator('.tabbar').getByRole('button', { name: 'Channels' }).click(); await phone.locator('#channel-list button').first().waitFor();
    // The removal below is found from inside a channel, as before.
    await phone.locator('#channel-list button').filter({ hasText: 'CH1' }).first().click(); await phone.getByRole('button', { name: 'Back to channels' }).waitFor();

    // The computer stops answering: the notice over the channel says why, and goes once it answers.
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await phone.route('**/api/stream*', (route) => route.abort());
    await phone.locator('#channel-list button').filter({ hasText: 'CH1' }).first().click(); await phone.locator('.offline-note').filter({ hasText: 'It may be asleep or off.' }).waitFor(); await phone.unroute('**/api/stream*'); await phone.locator('.offline-note').waitFor({ state: 'hidden' });
    // Kept awake while the phone is paired, unless on battery or turned off, which counts at once.
    const heldIs = async (wanted, why) => { for (let i = 0; i < 150; i++) { if (await held() === wanted) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error('Timed out: ' + why); };
    const plugged = await app.evaluate(({ powerMonitor }) => !powerMonitor.isOnBatteryPower()); await heldIs(plugged, 'the computer is kept awake for the phone');
    await openSettings(page, 'Starting and quitting'); const keepAwake = page.getByRole('switch', { name: 'Keep this computer awake while it is plugged in', exact: true }); await keepAwake.click(); await heldIs(false, 'turned off, it may sleep'); await keepAwake.click(); await heldIs(plugged, 'turned on again');

    // Removing the phone on the computer locks it out at once.
    await openSettings(page, 'Phone and computers');
    await card.getByRole('button', { name: 'Remove Phone', exact: true }).click();
    // The removal ends the phone's open stream, so the app may show the pairing page by itself while Back is being
    // clicked: the button is then gone, and the click must not wait 20 s for it (about one run in ten failed that way).
    await phone.getByRole('button', { name: 'Back to channels' }).click({ timeout: 3000 }).catch(() => {});
    await phone.getByRole('heading', { name: 'Pair this phone', exact: true }).waitFor();
    await card.getByRole('switch', { name: 'Allow paired phones to read and type into channels', exact: true }).uncheck();
    await card.locator('.storage-status').filter({ hasText: 'Off' }).waitFor();
    assert.equal(await fetch(`http://127.0.0.1:${PORT}/`).then(() => 'open', () => 'closed'), 'closed'); await heldIs(false, 'nothing is paired any more, so it may sleep');
    console.log('PASS: phone remote off by default, per-phone permission to start agents, a chat channel used from the phone (message, approval, reply, shown on the desktop; a draft kept through a held-back send and the chat drawn again), the phone’s Usage, Tasks, History and Memory tabs, Needs you on the computer and the phone, a hierarchy table’s planner on the phone, a plan revision kept through Stop and Continue, a bot’s chat read by a watch-only phone and refused its message (403), then started, written to and its approval answered from the phone, the phone’s Bots screen by team (no folder path sent), a team’s pause refused to a watch-only phone (403) and done from one that may start agents, pairing by one-time code, device-key API, live channel output on the phone, an approval answered from the phone clearing the desktop prompt, terminal channels opened at the phone’s size even while the computer is in use, Desktop size remembered on the phone, channels given back, guided Tailscale HTTPS setup, and revocation.');
  } finally {
    // The time limit stays until Trace has closed.
    await closeOrStop(app); clearTimeout(watchdog);
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
