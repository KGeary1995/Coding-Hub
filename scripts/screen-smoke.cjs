const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { vncServer } = require('./lib/vnc-server.cjs');
// A linked computer's screen end to end: the Screen button on its tab connects noVNC, through the host, to a stand-in
// screen-sharing server on loopback (CODING_HUB_TEST_SCREEN_PORT). It checks sign-in with a saved password, the
// picture, the note and unlock when that Mac is locked (or when Trace there cannot say), Ctrl sent as ⌘, Ctrl+V handing this computer's text over first,
// reconnecting by itself after the server ends it, and giving up (Disconnected, Reconnect) when the server keeps refusing.
const MAC = '6c119c8a-b055-4476-b16f-b3e50e873bb8';

/** Just enough of the other computer's remote to say whether its screen is locked; the rest is not there. */
function remote() {
  // `old`: Trace there is older than the lock check, so it cannot say.
  // `hold`: called for the next question, which is answered "locked" once what it returns is done.
  const state = { locked: false, old: false, asked: 0, hold: null };
  const server = http.createServer(async (request, response) => {
    const known = !state.old && request.url === '/api/screen-state' && request.headers.authorization === 'Bearer ' + 'a'.repeat(43);
    if (known) state.asked++; if (known && state.hold) { const hold = state.hold; state.hold = null; await hold(response); response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ locked: true })); return; }
    response.writeHead(known ? 200 : 404, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(known ? { locked: state.locked } : { error: 'Not found.' }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}/` })));
}
const until = async (check, what) => { for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); } throw new Error('Timed out waiting for ' + what); };

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-screen-'))); const storage = path.join(root, 'storage');
  await fs.mkdir(storage, { recursive: true });
  // Linked already; its remote answers only whether it is locked, which is all the screen asks it.
  const other = await remote();
  await fs.writeFile(path.join(storage, 'linked-computers.json'), JSON.stringify([{ id: MAC, name: 'Test-Mac', url: other.url, token: 'a'.repeat(43), linkedAt: new Date().toISOString() }]));
  const vnc = await vncServer();
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: storage, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_SCREEN_PORT: String(vnc.port) }; delete env.ELECTRON_RUN_AS_NODE;
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(20000);
    // The smoke checks Ctrl as ⌘, which only a computer other than a Mac offers: on a Mac, the window runs as a PC's would.
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    if (process.platform === 'darwin') {
      await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) { window.webContents.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36'); window.webContents.reload(); } });
      await page.waitForFunction(() => !navigator.userAgent.includes('Mac')); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    }
    await page.locator('.tr-side-row.tr-computer', { hasText: 'Test-Mac' }).click();
    await page.getByRole('button', { name: 'Screen', exact: true }).click();
    const panel = page.locator('.linked-screen');

    // Sign in (this server asks for a password only) and save it.
    await panel.getByLabel('Password').fill('hunter2');
    await panel.getByRole('button', { name: 'Sign in', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();
    const canvas = panel.locator('.linked-screen-view canvas');
    await until(() => canvas.evaluate((element) => { const pixel = element.getContext('2d').getImageData(10, 10, 1, 1).data; return pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255; }), 'the white screen');
    const encryption = await app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable());
    if (encryption) {
      await panel.getByRole('button', { name: 'Forget password', exact: true }).waitFor();
      assert.doesNotMatch(await fs.readFile(path.join(storage, 'screen-sharing.json'), 'utf8'), /hunter2/, 'Only the encrypted password is stored');
    } else console.log('safeStorage is unavailable here: saving the password is not checked');

    // Locked: a note instead of a black screen, and the password typed at its lock screen after a Shift tap to wake it.
    other.state.locked = true;
    await panel.getByText('Test-Mac is locked').waitFor({ timeout: 10000 });
    vnc.keys.length = 0; await panel.getByLabel('Password for Test-Mac').fill('Pw1!');
    await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).click();
    // Emptied before a key of it is sent: a connection that drops while the Mac wakes leaves no password in the form.
    await until(() => vnc.keys.length >= 2, 'the Shift tap'); const left = await panel.getByLabel('Password for Test-Mac').inputValue();
    assert.equal(vnc.keys.length, 2, 'looked before the password was typed'); assert.equal(left, '', 'the password does not stay in the form');
    await until(() => vnc.keys.some((key) => key.key === 0xff0d && !key.down), 'Return after the password');
    other.state.locked = false;
    assert.deepEqual(vnc.keys.map((key) => `${key.down ? '+' : '-'}${key.key.toString(16)}`).join(' '), '+ffe1 -ffe1 +ffe1 +50 -50 -ffe1 +77 -77 +31 -31 +ffe1 +21 -21 -ffe1 +ff0d -ff0d', 'Shift to wake, then the password with Shift where it needs it, then Return');
    await panel.locator('.linked-screen-unlock').waitFor({ state: 'detached', timeout: 10000 });

    // Someone unlocks it while Unlock's own question is slow: the next regular check says so, then the old "locked" arrives. No password.
    other.state.locked = true; await panel.getByText('Test-Mac is locked').waitFor({ timeout: 10000 }); const seen = other.state.asked; await until(() => other.state.asked > seen, 'a regular check'); await new Promise((resolve) => setTimeout(resolve, 2000));
    let answer; let held; let typed; other.state.hold = (response) => { held = response; typed = vnc.keys.length; return new Promise((resolve) => { answer = resolve; }); }; vnc.keys.length = 0; await panel.getByLabel('Password for Test-Mac').fill('no');
    await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).click(); await until(() => held, 'the question Unlock asks'); other.state.locked = false; await panel.locator('.linked-screen-unlock').waitFor({ state: 'detached', timeout: 10000 });
    assert.equal(typed, 2, 'the held question is Unlock’s, asked after its Shift'); assert.equal(held.destroyed, false, 'Unlock still waits for its own answer'); answer(); await new Promise((resolve) => setTimeout(resolve, 1500)); assert.deepEqual(vnc.keys.filter((key) => key.down).map((key) => key.key), [0xffe1], 'no password on an answer older than one that says unlocked');

    // Unlock's own question gets no answer in time: only the Shift, and it says so. What was shown stays: still locked, not "cannot say".
    other.state.locked = true; await panel.getByText('Test-Mac is locked').waitFor({ timeout: 10000 }); let release; const forever = new Promise((resolve) => { release = resolve; }); const stall = () => { other.state.hold = () => { stall(); return forever; }; }; stall(); vnc.keys.length = 0;
    await panel.getByLabel('Password for Test-Mac').fill('no'); await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).click(); await panel.getByText('could not check whether Test-Mac is locked').waitFor({ timeout: 15000 });
    assert.deepEqual(vnc.keys.filter((key) => key.down).map((key) => key.key), [0xffe1], 'no password without an answer'); assert.equal(await panel.getByText('Test-Mac is locked', { exact: true }).isVisible(), true, 'still shown as locked'); assert.equal(await panel.getByRole('button', { name: 'Unlock', exact: true }).count(), 0);
    // The person knows it is locked: the password is asked for again (none was kept), and typed on their word. The next answer ends the offer.
    const anyway = panel.getByRole('button', { name: 'Type it anyway', exact: true }); assert.equal(await panel.getByLabel('Password for Test-Mac').inputValue(), ''); assert.equal(await anyway.isDisabled(), true); await panel.getByLabel('Password for Test-Mac').fill('ok'); vnc.keys.length = 0; await anyway.click();
    await until(() => vnc.keys.some((key) => key.key === 0xff0d && !key.down), 'Return after the password typed anyway'); assert.deepEqual(vnc.keys.filter((key) => key.down).map((key) => key.key), [0xffe1, 0x6f, 0x6b, 0xff0d]); other.state.hold = null; release();
    other.state.locked = false; await panel.locator('.linked-screen-unlock').waitFor({ state: 'detached', timeout: 10000 });

    // Unknown (Trace there too old to say): Unlock in the bar opens the same form, and it closes once the keys are sent.
    other.state.old = true;
    const unlockButton = panel.getByRole('button', { name: 'Unlock', exact: true });
    await unlockButton.waitFor({ timeout: 10000 }); await unlockButton.click();
    await panel.getByText('If Test-Mac is locked').waitFor();
    vnc.keys.length = 0; await panel.getByLabel('Password for Test-Mac').fill('Pw1!');
    await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).click();
    await until(() => vnc.keys.some((key) => key.key === 0xff0d && !key.down), 'Return after the password, lock state unknown');
    await panel.locator('.linked-screen-unlock').waitFor({ state: 'detached', timeout: 10000 });
    // Still unknown, and this time no answer comes at all: nothing is typed, and typing anyway is offered. An answer takes the offer back.
    await unlockButton.waitFor(); await new Promise((resolve) => setTimeout(resolve, 2000)); let end; const never = new Promise((resolve) => { end = resolve; }); const quiet = () => { other.state.hold = () => { quiet(); return never; }; }; other.state.old = false; quiet(); vnc.keys.length = 0;
    if (!await panel.getByLabel('Password for Test-Mac').count()) await unlockButton.click(); await panel.getByLabel('Password for Test-Mac').fill('no'); await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).click();
    await panel.getByRole('button', { name: 'Type it anyway', exact: true }).waitFor({ timeout: 15000 }); assert.deepEqual(vnc.keys.filter((key) => key.down).map((key) => key.key), [0xffe1], 'no password without an answer, unknown before');
    // Connected again (signing in by itself, where the password could be saved), still without an answer: that offer was about the screen before.
    if (encryption) { await panel.getByRole('button', { name: 'Reconnect', exact: true }).click(); await panel.getByRole('button', { name: 'Wake and unlock', exact: true }).waitFor({ timeout: 15000 }); assert.equal(await panel.getByRole('button', { name: 'Type it anyway', exact: true }).count(), 0, 'not offered on a new connection'); }
    other.state.hold = null; end();
    await unlockButton.waitFor({ state: 'detached', timeout: 10000 });

    // Keys: Ctrl goes as ⌘ (Super_L), down and up, and letters as themselves.
    // On by default only on Windows, where the Windows key cannot be sent.
    await panel.getByLabel('Ctrl as ⌘').check(); await canvas.click(); vnc.keys.length = 0;
    await page.keyboard.down('Control'); await page.keyboard.up('Control'); await page.keyboard.press('a');
    await until(() => vnc.keys.length >= 4, 'the key events');
    assert.deepEqual(vnc.keys.slice(0, 4), [{ down: true, key: 0xffeb }, { down: false, key: 0xffeb }, { down: true, key: 0x61 }, { down: false, key: 0x61 }]);
    // Ctrl+V: this computer's text reaches the other clipboard, then ⌘V pastes it.
    // Only Windows and Linux paste on Ctrl+V; a Mac's browser does not, whatever it is called.
    if (process.platform !== 'darwin') {
      await app.evaluate(async ({ clipboard }) => { await clipboard.writeText('hello mac'); });
      vnc.keys.length = 0; await page.keyboard.press('Control+V');
      await until(() => vnc.cutText.includes('hello mac') && vnc.keys.some((key) => key.key === 0x76 && !key.down), 'the paste');
      assert.deepEqual(vnc.keys.map((key) => key.key), [0xffeb, 0x76, 0x76, 0xffeb], 'V is sent once, inside ⌘');
    } else console.log('Ctrl+V pastes only on Windows and Linux: the paste is not checked on a Mac');
    // Trace's own shortcuts step aside in the screen (1.31.1): F1 goes to that computer, and Help does not open.
    await canvas.click(); vnc.keys.length = 0; await page.keyboard.press('F1');
    await until(() => vnc.keys.some((key) => key.key === 0xffbe), 'F1 sent to the other computer');
    assert.equal(await page.getByRole('heading', { name: 'Help & AI guide', exact: true }).count(), 0, 'F1 in the screen does not open Help'); assert.ok(await canvas.isVisible(), 'the screen is still open');

    // View only sends nothing.
    await panel.getByRole('button', { name: 'Control', exact: true }).click(); await panel.getByRole('status').filter({ hasText: 'Viewing' }).waitFor();
    vnc.keys.length = 0; await canvas.click(); await page.keyboard.press('b'); await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(vnc.keys.length, 0, 'View only sends no keys');
    await panel.getByRole('button', { name: 'View only', exact: true }).click();

    // The other computer ends it: the screen connects again by itself, signing in with the saved password, without asking.
    const soFar = vnc.connections();
    vnc.sockets.at(-1).end();
    await panel.getByRole('status').filter({ hasText: 'Reconnecting…' }).waitFor();
    if (encryption) {
      await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();
      assert.equal(await panel.locator('.linked-screen-signin').count(), 0, 'The saved password is used');
    } else await panel.getByLabel('Password').waitFor();
    assert.equal(vnc.connections() - soFar, 1);

    if (encryption) {
      // It keeps refusing: the tries run out (the first was used above, less than 30 s ago), then Disconnected and the
      // reason, until Reconnect, which starts the count again.
      vnc.state.refuse = true; const before = vnc.connections(); vnc.sockets.at(-1).end();
      await panel.getByRole('status').filter({ hasText: 'Disconnected' }).waitFor({ timeout: 30000 });
      await panel.getByRole('alert').waitFor(); assert.equal(vnc.connections() - before, 2, 'The two tries left were made');
      await new Promise((resolve) => setTimeout(resolve, 1500)); assert.equal(vnc.connections() - before, 2, 'No more tries after Disconnected');
      vnc.state.refuse = false; await panel.getByRole('button', { name: 'Reconnect', exact: true }).click();
      await panel.getByRole('status').filter({ hasText: 'Controlling' }).waitFor();

      // No saved password: the screen drops, the retry asks for the sign-in, and the computer closes the connection while
      // the form waits. The viewer stops there (Disconnected, and why) rather than retrying and hiding the form.
      await panel.getByRole('button', { name: 'Forget password', exact: true }).click();
      await panel.getByRole('button', { name: 'Forget password', exact: true }).waitFor({ state: 'detached' });
      const tries = vnc.connections(); vnc.sockets.at(-1).end();
      await panel.getByLabel('Password', { exact: true }).waitFor(); assert.equal(vnc.connections() - tries, 1, 'One retry, which asks for the sign-in');
      vnc.sockets.at(-1).end();
      await panel.getByRole('status').filter({ hasText: 'Disconnected' }).waitFor();
      await panel.getByRole('alert').filter({ hasText: 'closed the connection while waiting for the sign-in' }).waitFor();
      await new Promise((resolve) => setTimeout(resolve, 7000)); assert.equal(vnc.connections() - tries, 1, 'No retry after the sign-in was lost');
    }

    // Back to the channels: the screen connection closes.
    await page.locator('.linked-views').getByRole('button', { name: 'Channels', exact: true }).click();
    await until(() => vnc.sockets.every((socket) => socket.destroyed || socket.readableEnded), 'the connection to close');
    console.log('screen smoke passed');
  } finally {
    await app?.close().catch(() => {}); vnc.server.close(); other.server.close();
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exit(1); });
