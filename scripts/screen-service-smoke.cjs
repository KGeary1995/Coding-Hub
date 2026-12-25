const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
// The Windows screen service end to end: Trace started with --screen-service captures this computer's real screen,
// and a second Trace, linked to it, shows it with Screen. Input goes to a log file instead of being pressed
// (CODING_HUB_TEST_SCREEN_INPUT_LOG), so the test does not take over the mouse. Windows only, like the service.
if (process.platform !== 'win32') { console.log('screen service smoke skipped: the screen service runs on Windows'); process.exit(0); }
const PC = '80549399-8fe7-47df-bdba-e635aa37e60d'; const TOKEN = 't'.repeat(43); const PORT = 47832;
const until = async (check, what, tries = 200) => { for (let i = 0; i < tries; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error('Timed out waiting for ' + what); };
const healthy = () => fetch(`http://127.0.0.1:${PORT}/health`).then((response) => response.ok, () => false);

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-screen-service-'))); const serviceRoot = path.join(root, 'pc'); const viewerRoot = path.join(root, 'viewer');
  await Promise.all([fs.mkdir(serviceRoot, { recursive: true }), fs.mkdir(viewerRoot, { recursive: true })]);
  // The PC: sharing on, and the viewer's key among its linked computers (only the hash is stored, as the remote does).
  await fs.writeFile(path.join(serviceRoot, 'screen-share.json'), JSON.stringify({ enabled: true }));
  await fs.writeFile(path.join(serviceRoot, 'remote-devices.json'), JSON.stringify([{ id: '5a9e3c3e-2f7e-4c1b-9d55-0c2f8e9b1a01', name: 'Test-Mac', tokenHash: createHash('sha256').update(TOKEN).digest('hex'), createdAt: new Date().toISOString(), lastSeen: null, kind: 'computer' }]));
  // The viewer: linked to the PC, whose address is the service itself here (Tailscale would pass /api/screen to it).
  await fs.writeFile(path.join(viewerRoot, 'linked-computers.json'), JSON.stringify([{ id: PC, name: 'Test-PC', url: `http://127.0.0.1:${PORT}/`, token: TOKEN, linkedAt: new Date().toISOString() }]));
  const log = path.join(root, 'input.log'); const crash = path.join(root, 'crash');
  const base = { ...process.env, ...NO_DRIVE }; delete base.ELECTRON_RUN_AS_NODE;
  // A run a task from before 1.46 starts as administrator (--elevated, the retired relay) quits at once, and never takes the service's port.
  const wrongKind = spawn(require('electron'), ['--user-data-dir=' + path.join(root, 'wrong-profile'), path.resolve(__dirname, '..'), '--screen-service', `--storage=${serviceRoot}`, '--name=Test-PC', '--elevated'], { env: { ...base, CODING_HUB_TEST_SCREEN_SERVICE_PORT: String(PORT) }, stdio: 'ignore' });
  const quit = await new Promise((resolve) => { const timer = setTimeout(() => resolve(false), 20000); wrongKind.once('exit', () => { clearTimeout(timer); resolve(true); }); });
  if (!quit) wrongKind.kill(); assert.ok(quit && !(await healthy()), 'A run with --elevated (the retired relay) quits without listening');
  const service = spawn(require('electron'), ['--user-data-dir=' + path.join(root, 'service-profile'), path.resolve(__dirname, '..'), '--screen-service', `--storage=${serviceRoot}`, '--name=Test-PC'], { env: { ...base, CODING_HUB_TEST_SCREEN_SERVICE_PORT: String(PORT), CODING_HUB_TEST_SCREEN_INPUT_LOG: log, CODING_HUB_TEST_RELAUNCH_AFTER: '1000', CODING_HUB_TEST_SCREEN_SERVICE_CRASH: crash }, stdio: 'ignore' });
  let app;
  try {
    await until(healthy, 'the screen service to listen');
    const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
    app = await _electron.launch({ executablePath: require('electron'), args, env: { ...base, CODING_HUB_STORAGE_DIR: viewerRoot, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') } });
    const page = await app.firstWindow(); page.setDefaultTimeout(30000);
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await page.locator('.tr-side-row.tr-computer', { hasText: 'Test-PC' }).click();
    await page.getByRole('button', { name: 'Screen', exact: true }).click();
    const panel = page.locator('.linked-screen');
    // No password: the link key signed it in.
    await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();
    assert.equal(await panel.locator('.linked-screen-signin').count(), 0);
    const canvas = panel.locator('.linked-screen-view canvas');
    // The real screen arrives: the picture is not one flat colour.
    await until(() => canvas.evaluate((element) => { const context = element.getContext('2d'); const { width, height } = element; if (width < 100) return false; const data = context.getImageData(0, 0, width, height).data; const colours = new Set(); for (let i = 0; i < data.length; i += 4 * 997) colours.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2]); return colours.size > 20; }), 'the captured screen');
    const size = await canvas.evaluate((element) => [element.width, element.height]); console.log('captured at', size.join('×'));
    // Every display is in the picture: with several side by side (wider than 2.5:1), each half has its own content.
    const halves = await canvas.evaluate((element) => [0, 1].map((half) => { const { width, height } = element; const data = element.getContext('2d').getImageData(half * (width >> 1), 0, width >> 1, height).data; const colours = new Set(); for (let i = 0; i < data.length; i += 4 * 499) colours.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2]); return colours.size; }));
    if (size[0] / size[1] > 2.5) assert.ok(halves.every((count) => count > 20), `both displays show a picture (colours per half: ${halves.join(', ')})`);
    console.log('colours per half', halves.join(', '));
    // Pictures keep coming after the first ones: each update waits for the viewer's answer to a fence (at most two on
    // their way), so a viewer that never answered would freeze here: after the first picture and the sharp copy that
    // follows once it is still, several more different pictures must arrive. The viewer's own window is on the screen it
    // shows, so painting it magenta changes the screen (and shows up, when that window is the one in view).
    // Kept on top meanwhile: another window over it would hide the magenta from the capture.
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setAlwaysOnTop(true); window.show(); });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const fingerprint = () => canvas.evaluate((element) => { const data = element.getContext('2d').getImageData(0, 0, element.width, element.height).data; let sum = 0; for (let i = 0; i < data.length; i += 4 * 211) sum = (sum * 31 + data[i] + data[i + 1] * 7 + data[i + 2] * 13) >>> 0; return sum; });
    const pictures = new Set([await fingerprint()]);
    await page.evaluate(() => { const cover = document.createElement('div'); cover.id = 'smoke-cover'; cover.style.cssText = 'position:fixed;inset:0;background:#ff00ff;z-index:99999;pointer-events:none'; document.body.append(cover); });
    try {
      await until(async () => { pictures.add(await fingerprint()); return canvas.evaluate((element) => { const data = element.getContext('2d').getImageData(0, 0, element.width, element.height).data; let magenta = 0; for (let i = 0; i < data.length; i += 4 * 101) if (data[i] > 230 && data[i + 1] < 40 && data[i + 2] > 230) magenta++; return magenta > 200; }) || pictures.size > 6; }, 'later pictures (the viewer answering fences)');
    } catch (error) { console.log(`the picture changed ${pictures.size - 1} times while waiting`); throw error; }
    await page.evaluate(() => document.getElementById('smoke-cover')?.remove());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setAlwaysOnTop(false));
    // A Windows viewer of Windows needs no key swap.
    assert.equal(await panel.getByLabel('Ctrl as ⌘').count() + await panel.getByLabel('⌘ as Ctrl').count(), 0);
    await canvas.click({ position: { x: 40, y: 30 } }); await page.keyboard.press('a');
    await until(async () => /key 97 0/.test(await fs.readFile(log, 'utf8').catch(() => '')), 'the key press in the log');
    const lines = (await fs.readFile(log, 'utf8')).split('\n');
    assert.ok(lines.some((line) => /^pointer \d+ \d+ 1$/.test(line)), 'The click reached the service');
    // A paste, as the viewer sends it: the text (the extended clipboard's Notify, then Request and Provide), then V at once.
    // The text must reach this computer's clipboard intact, and before the V that pastes it.
    const pasted = '“quoted” — text 🙂';
    await panel.locator('.linked-screen-paste').evaluate((field, text) => { const data = new DataTransfer(); data.setData('text/plain', text); field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); }, pasted);
    await until(async () => /key 118 0/.test(await fs.readFile(log, 'utf8')), 'the pasted V');
    const after = (await fs.readFile(log, 'utf8')).split('\n'); const copied = after.indexOf(`clipboard ${pasted}`); const pressed = after.indexOf('key 118 1');
    assert.ok(copied >= 0, `The text arrived intact (log: ${after.filter((line) => line.startsWith('clipboard')).join(' | ')})`); assert.ok(copied < pressed, 'The text reached the clipboard before V was pressed');
    // With several displays: one of them on its own, at the size one display gets, then all of them again.
    const picker = panel.getByLabel('Display');
    if (await picker.count()) {
      await picker.selectOption('2'); await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();
      await until(() => canvas.evaluate((element) => element.width > 0 && element.width <= 1920 && element.height <= 1200), 'one display\'s picture');
      console.log('display 2 at', (await canvas.evaluate((element) => [element.width, element.height])).join('×'));
      await picker.selectOption('0'); await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();
      await until(async () => (await canvas.evaluate((element) => element.width)) === size[0], 'all displays again');
    } else console.log('one display here: the display choice is not checked');
    // Back to the channels: the service lets go of the viewer.
    await page.locator('.linked-views').getByRole('button', { name: 'Channels', exact: true }).click();
    await until(async () => (await fs.readFile(log, 'utf8')).includes('close'), 'the viewer to leave');
    // An error nothing caught, five times: each time the service starts itself again (it has run longer than the test's
    // 1 s), and answers again within 15 s. The relaunched one must get past the single-instance lock the old one held.
    const restarts = [];
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const begun = Date.now(); await fs.writeFile(crash, '');
      await until(async () => !(await healthy()), 'the service to fail', 100);
      await until(healthy, 'the service to start again', 150);
      restarts.push(Date.now() - begun);
    }
    console.log('restarted after', restarts.join(', '), 'ms');
    // Turning sharing off leaves the service for starting Trace (a computer is linked, and that is on unless turned off,
    // after 1.63.1), and it shows the screen to nobody; turning that off too stops it.
    await fs.writeFile(path.join(serviceRoot, 'screen-share.json'), JSON.stringify({ enabled: false }));
    await new Promise((resolve) => setTimeout(resolve, 4000)); assert.ok(await healthy(), 'The service stays for starting Trace');
    await page.getByRole('button', { name: 'Screen', exact: true }).click();
    await panel.getByText(/Screen sharing is off on Test-PC/).first().waitFor();
    await page.locator('.linked-views').getByRole('button', { name: 'Channels', exact: true }).click();
    await fs.writeFile(path.join(serviceRoot, 'trace-start.json'), JSON.stringify({ enabled: false }));
    await until(async () => !(await healthy()), 'the service to quit', 100);
    console.log('screen service smoke passed');
  } finally {
    await app?.close().catch(() => {});
    // The service holds its profile in the folder until it has exited, so wait for that (up to 5 s) before removing it.
    if (service.exitCode === null && service.signalCode === null) await new Promise((resolve) => { service.once('exit', resolve); service.kill(); setTimeout(resolve, 5000).unref(); });
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exit(1); });
