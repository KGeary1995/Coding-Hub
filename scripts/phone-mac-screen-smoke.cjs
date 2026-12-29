const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openSettings } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { openPhoneWindow } = require('./lib/phone-window.cjs');
const { vncServer } = require('./lib/vnc-server.cjs');
// A phone's Screen on a Mac, end to end: the phone app signs in through Trace to a stand-in for macOS Screen Sharing
// (CODING_HUB_TEST_SCREEN_PORT, so this Mac's own is never touched). It checks that what a phone's keyboard puts in
// arrives once (a word as it grows, a suggestion, letters taken away without a key), that View only and a locked
// computer say why typing goes nowhere, and unlocking. Whether it is locked is answered here, not by this computer.
const PORT = 47837;
const until = async (check, what) => { for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 50)); } throw new Error('Timed out waiting for ' + what); };

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-phone-mac-'))); const vnc = await vncServer(); let app;
  try {
    const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_REMOTE_PORT: String(PORT), CODING_HUB_TEST_SCREEN_PORT: String(vnc.port) }; delete env.ELECTRON_RUN_AS_NODE;
    const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
    if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
    app = await _electron.launch({ executablePath: require('electron'), args, env });
    const page = await app.firstWindow(); page.setDefaultTimeout(30000); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await openSettings(page, 'Phone and computers');
    const card = page.locator('.phone-access'); await card.scrollIntoViewIfNeeded();
    await card.getByRole('switch', { name: 'Allow paired phones to read and type into channels', exact: true }).check();
    await card.getByRole('button', { name: 'Pair a phone', exact: true }).click();
    const code = (await card.locator('p.phone-code').textContent()).replace(/\s/g, '');
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#pair=${code}`);
    let phone; await until(() => (phone = app.windows().find((item) => item.url().startsWith(`http://127.0.0.1:${PORT}`))), 'the phone');
    phone.setDefaultTimeout(30000); await phone.waitForLoadState();
    let locked = false; let lost = 0; let asked = 0; let losing = false; let hold = null;
    // `hold`: this question's answer, as it is now, arrives only once that promise is done (a signal that stalls).
    await phone.route('**/api/screen-state', async (route) => { asked++; if (losing) { lost++; return route.abort(); } const json = { locked }; await hold?.(); return route.fulfill({ json }).catch(() => {}); });
    await phone.getByRole('button', { name: 'Pair', exact: true }).click(); await phone.getByRole('heading', { name: 'Channels', exact: true }).waitFor();
    const allow = card.getByRole('switch', { name: 'Can start and stop agents' }); await allow.click(); await until(() => allow.isChecked(), 'the phone to be allowed');

    await phone.getByRole('button', { name: 'Screen', exact: true }).click();
    await phone.getByLabel('User name').fill('someone'); await phone.getByLabel('Password', { exact: true }).fill('hunter2'); await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
    const canvas = phone.locator('.screen-view canvas'); const field = phone.locator('.screen-typing');
    await until(() => canvas.evaluate((element) => element.width > 10 && element.getContext('2d').getImageData(10, 10, 1, 1).data[0] === 255).catch(() => false), 'the picture');

    // A phone's keyboard: it sets the word it is building, and names no key. The other computer gets each letter once.
    const keyboard = await phone.context().newCDPSession(phone); const grow = (text) => keyboard.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    const down = () => vnc.keys.filter((key) => key.down).map((key) => key.key); const text = (words) => [...words].map((char) => char.codePointAt(0));
    const sent = async (expected, what) => { await until(() => down().length >= expected.length, what); await new Promise((resolve) => setTimeout(resolve, 150)); assert.deepEqual(down(), expected, what); vnc.keys.length = 0; };
    await field.focus(); vnc.keys.length = 0;
    for (const word of ['h', 'he', 'hel', 'hell', 'hello']) await grow(word);
    await keyboard.send('Input.insertText', { text: 'hello ' }); await sent(text('hello '), 'a word built up by the keyboard, once');
    for (const word of ['t', 'te', 'teh']) await grow(word);
    await keyboard.send('Input.insertText', { text: 'the' }); await sent([...text('teh'), 0xff08, 0xff08, ...text('he')], 'a word swapped for its suggestion');
    await field.press('Backspace'); await sent([0xff08], 'one Backspace');
    await field.press('Enter'); await sent([0xff0d], 'Return'); assert.equal(await field.inputValue(), '', 'Return empties the field');
    await field.press('Backspace'); await sent([0xff08], 'Backspace with nothing in the field');
    await field.pressSequentially('ok'); await phone.locator('.screen-keys').getByRole('button', { name: 'Backspace', exact: true }).click(); await sent([...text('ok'), 0xff08], 'the Backspace button'); assert.equal(await field.inputValue(), '');
    // Return and a tap in the picture empty the field, also in the middle of a word the keyboard is building: what follows is sent alone.
    await field.focus(); for (const word of ['h', 'hi']) await grow(word); await field.press('Enter'); await grow('y'); await sent([...text('hi'), 0xff0d, ...text('y')], 'a new word after Return');
    await canvas.click(); assert.equal(await field.inputValue(), '', 'a tap in the picture empties the field');
    await field.press('Backspace'); await sent([0xff08], 'one Backspace after the tap');

    // View only: the field says so instead of taking words that go nowhere.
    await phone.getByRole('button', { name: 'View only', exact: true }).click(); assert.equal(await field.isDisabled(), true); assert.match(await field.getAttribute('placeholder'), /View only/);
    // Locked (asked every five seconds): it says so, and the password goes to its lock screen, which ends View only.
    locked = true; await phone.getByText('This Mac is locked').waitFor(); assert.match(await field.getAttribute('placeholder'), /Locked/);
    // A question that gets no answer (out of signal) does not make it look unlocked.
    losing = true; await until(() => lost >= 1, 'a lost question'); await new Promise((resolve) => setTimeout(resolve, 200)); losing = false;
    assert.equal(await phone.locator('.screen-lock').isVisible(), true, 'still shown as locked'); assert.equal(await field.isDisabled(), true);
    // Out of signal as it unlocks: nothing but the waking Shift is typed, and it can be tried again.
    const button = phone.locator('.screen-lock button'); vnc.keys.length = 0; losing = true;
    await phone.getByLabel('Password to unlock').fill('no'); await button.click(); await phone.getByText('could not check whether the Mac is locked').waitFor(); losing = false;
    assert.deepEqual(down(), [0xffe1], 'no password without an answer'); assert.equal(await button.innerText(), 'Unlock'); assert.equal(await phone.locator('.screen-lock').isVisible(), true);
    // The signal stalls as it unlocks, and "locked" arrives after the limit: too old to type a password on.
    vnc.keys.length = 0; let release; const late = new Promise((resolve) => { release = resolve; }); hold = () => late;
    await phone.getByLabel('Password to unlock').fill('no'); await button.click(); await until(async () => await button.innerText() === 'Unlocking…', 'the unlock to start');
    const stalled = setTimeout(release, 8000); await phone.getByText('could not check whether the Mac is locked').waitFor(); hold = null; clearTimeout(stalled); release(); await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(down(), [0xffe1], 'no password on an answer past the limit'); assert.equal(await button.innerText(), 'Unlock'); assert.equal(await button.isEnabled(), true);
    // A wrong password: it says so, keeps nothing, and can be tried again.
    await phone.getByLabel('Password to unlock').fill('no'); await button.click(); await phone.getByText('It is still locked').waitFor();
    assert.equal(await button.innerText(), 'Unlock'); assert.equal(await phone.getByLabel('Password to unlock').inputValue(), '');
    // Unlocked at the Mac after that: what the unlock said goes too.
    locked = false; await phone.locator('.screen-lock').waitFor({ state: 'hidden' }); assert.equal(await phone.getByText('It is still locked').count(), 0, 'the message goes once it is unlocked');
    // An older question answered only after a newer one does not lock it again.
    locked = true; await phone.getByText('This Mac is locked').waitFor(); let answer; const older = new Promise((resolve) => { answer = resolve; }); let held = 0; hold = () => { hold = null; held++; return older; };
    await until(() => held === 1, 'a question that is slow'); locked = false; await phone.getByLabel('Password to unlock').fill('no'); await button.click();
    await phone.locator('.screen-lock').waitFor({ state: 'hidden' }); answer(); await new Promise((resolve) => setTimeout(resolve, 300)); assert.equal(await phone.locator('.screen-lock').isVisible(), false, 'an older answer does not lock it again');
    // Unlock's own question is the slow one: someone unlocks the Mac, the next regular check says so, then the old "locked" arrives. No password.
    locked = true; await phone.getByText('This Mac is locked').waitFor(); vnc.keys.length = 0; const before = asked; await until(() => asked > before, 'a regular check'); await new Promise((resolve) => setTimeout(resolve, 2000)); // The next one comes well within Unlock's 5 seconds.
    await phone.getByLabel('Password to unlock').fill('no'); await button.click(); let old; const stale = new Promise((resolve) => { old = resolve; }); let own = 0; hold = () => { hold = null; own++; return stale; };
    await until(() => own === 1, 'the question Unlock asks'); locked = false; await phone.locator('.screen-lock').waitFor({ state: 'hidden' }); assert.equal(await button.textContent(), 'Unlocking…', 'Unlock still waits for its own answer'); old(); await until(async () => await button.textContent() === 'Unlock', 'the unlock to end');
    assert.deepEqual(down(), [0xffe1], 'no password on an answer older than one that says unlocked'); assert.equal(await phone.getByText('It is still locked').count(), 0);
    locked = true; await phone.getByText('This Mac is locked').waitFor(); vnc.keys.length = 0;
    await phone.getByLabel('Password to unlock').fill('Pw1!'); await phone.getByRole('button', { name: 'Unlock', exact: true }).click();
    await until(() => vnc.keys.some((key) => key.key === 0xff0d && !key.down), 'Return after the password'); locked = false;
    await sent([0xffe1, 0xffe1, 0x50, 0x77, 0x31, 0xffe1, 0x21, 0xff0d], 'Shift to wake it, then the password and Return');
    await phone.locator('.screen-lock').waitFor({ state: 'hidden' }); await until(async () => await button.textContent() === 'Unlock', 'the unlock to finish'); assert.equal(await phone.getByLabel('Password to unlock').inputValue(), '', 'the password is not kept');
    assert.equal(await field.isEnabled(), true); await field.pressSequentially('go'); await sent(text('go'), 'typing after it is unlocked');
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the Screen fits the phone');

    // The computer ends it: the field no longer takes words that go nowhere.
    vnc.sockets.at(-1).end(); await phone.getByRole('button', { name: 'Reconnect', exact: true }).waitFor(); assert.equal(await field.isDisabled(), true); assert.match(await field.getAttribute('placeholder'), /Not connected/);
    await phone.getByRole('button', { name: 'Back to channels' }).click(); await until(() => vnc.sockets.every((socket) => socket.destroyed || socket.readableEnded), 'the phone to leave the screen');
    console.log('PASS: a phone’s Screen on a Mac sends what its keyboard puts in once, says when it is View only or locked, and unlocks it');
  } finally {
    await app?.close().catch(() => {}); vnc.server.close(); await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
