// The Trace connector in the real app (docs/plans/trace-connector.md), against a stand-in relay on this computer and a
// stand-in Claude Code: setting up in Settings, signing in with the shown code, a project turned on, and an assistant
// listing channels, waiting for a turn, reading the reply and the tasks; then the status bar's mark, the log and Pause.
// Nothing reaches the internet. Set CONNECTOR_SMOKE_SHOTS to a folder to keep a screenshot of each stage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { addChannel, openSettings } = require('./lib/navigate.cjs');
const { botChatClis } = require('./lib/bot-chat-fixture.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { acceptKey, frame, FrameReader } = require('../dist-electron/electron/services/remote/websocket.js');

const SHOTS = process.env.CONNECTOR_SMOKE_SHOTS; const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, message, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { const found = await check(); if (found) return found; await sleep(100); } throw new Error('Timed out: ' + message); };

/** Says what the real relay says (relay/src/relay.ts), and asks as an assistant would. It checks no signature: relay/test.mjs does. */
async function standIn() {
  const answers = new Map(); let socket = null; let number = 0; const server = http.createServer();
  const say = (message) => socket.write(frame(Buffer.from(JSON.stringify(message)), 0x1));
  server.on('upgrade', (request, next) => {
    socket = next; next.on('error', () => {}); next.on('close', () => { if (socket === next) socket = null; }); const reader = new FrameReader();
    next.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(request.headers['sec-websocket-key'])}\r\n\r\n`);
    next.on('data', (data) => { for (const event of reader.push(data)) { if (event.type === 'close') next.end(); if (event.type !== 'data' || event.data.toString() === 'ping') continue; const message = JSON.parse(event.data.toString()); if (message.type === 'answer') say({ type: 'ready', now: Date.now() }); if (message.type === 'result') answers.set(message.id, message); } });
    say({ type: 'challenge', protocol: 2, nonce: Buffer.alloc(32, 7).toString('base64') });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const ask = async (message, time = 15000) => { const id = `q${++number}`; say({ id, deadline: Date.now() + time, ...message }); return until(() => answers.get(id), `an answer to ${message.tool ?? message.type}`, time + 5000); };
  return { host: `127.0.0.1:${server.address().port}`, ask, connected: () => Boolean(socket), close: () => { socket?.destroy(); server.close(); } };
}

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-connector-'))); const [bin, project, storage] = ['bin', 'project', 'storage'].map((name) => path.join(root, name));
  await fs.mkdir(project); await fs.mkdir(storage); await fs.writeFile(path.join(storage, 'connector-preview'), ''); await botChatClis(bin); if (SHOTS) await fs.mkdir(SHOTS, { recursive: true });
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: path.join(root, 'chat.log'), CODING_HUB_TEST_CONNECTOR: '1', CODING_HUB_STORAGE_DIR: storage, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production']; if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const relay = await standIn(); const errors = []; let app; let page; const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForSelector('.tr-empty, .session-tile');
    // The key is kept with a stand-in for the system's encryption, so no keychain is asked for on any computer.
    await app.evaluate(({ dialog, safeStorage }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); safeStorage.isEncryptionAvailable = () => true; safeStorage.encryptString = (text) => Buffer.from(text).reverse(); safeStorage.decryptString = (data) => Buffer.from(data).reverse().toString(); }, project);
    await page.getByRole('button', { name: 'Open project', exact: true }).click(); await page.waitForSelector('.session-tile'); await addChannel(page, 'Claude Code chat');
    const tile = page.locator('.session-tile').last(); await tile.getByRole('button', { name: 'Start channel', exact: true }).click(); const box = tile.getByRole('textbox', { name: /^Message/ }); const send = async (text) => { await until(async () => await box.count() && await box.isEnabled(), 'the message box is ready'); await box.fill(text); await box.press('Enter'); };
    await send('Say hello'); await page.getByText('Reply 1 to: Say hello', { exact: false }).first().waitFor({ timeout: 60000 });
    const saved = await page.evaluate((directory) => window.codingHub.workbench({ action: 'task-save', title: 'Fix the login', directory, sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null }), project); assert.ok(saved.ok, JSON.stringify(saved));

    await openSettings(page, 'Phone and computers', false); const card = page.locator('article[aria-labelledby="assistants-title"]'); const press = (name) => card.getByRole('button', { name, exact: true }).click();
    await press('Set up the connector'); await card.getByLabel('Relay address').fill(`http://${relay.host}`); await press('Save address'); await press('Connect Trace to the relay'); await card.locator('.storage-status').filter({ hasText: 'Connected' }).waitFor();
    assert.equal(await page.locator('.tr-sb-assistants').count(), 0, 'No mark before an assistant is there');
    await press('Connect an assistant'); const code = (await card.locator('.phone-code').textContent()).replace(/\D/g, ''); const joined = await relay.ask({ type: 'code', code, client: { name: 'Claude', domain: 'claude.ai' } }); assert.ok(joined.ok, JSON.stringify(joined));
    const use = async (tool, args = {}, time) => { const answer = await relay.ask({ type: 'call', grant: joined.value.grant, tool, args }, time); return answer.ok ? answer.value : answer.code; };
    assert.deepEqual(await use('list_channels'), { channels: [] }, 'Nothing before a project is turned on'); const own = card.getByRole('region', { name: 'Claude', exact: true }).getByRole('switch', { name: 'project', exact: true }); await own.click(); await until(async () => await own.getAttribute('aria-checked') === 'true', 'the project is on');

    // The two channels a new project starts with were never started; the chat is the third.
    const { channels } = await use('list_channels'); assert.deepEqual(channels.map((channel) => [channel.agent, channel.project, channel.state]), [['Claude Code', 'project', 'stopped'], ['Codex', 'project', 'stopped'], ['Claude Code', 'project', 'idle']]); const { id } = channels[2];
    assert.deepEqual((await use('read_channel', { channel: id })).replies, ['Reply 1 to: Say hello']); assert.deepEqual((await use('list_tasks')).tasks.map((task) => [task.title, task.status]), [['Fix the login', 'queued']]); assert.ok(!JSON.stringify(channels).includes(root), 'No path');
    // A turn under way is seen, waited for, and its reply read.
    await page.locator('.tr-tabs').getByRole('button', { name: 'Workspace', exact: true }).click(); await send('slow and careful'); await until(async () => (await use('list_channels')).channels[2].state === 'working', 'the turn is seen'); assert.equal((await use('wait_for_channel', { channel: id, seconds: 1 })).outcome, 'still working');
    const ended = await use('wait_for_channel', { channel: id }, 60000); assert.deepEqual([ended.outcome, ended.state], ['finished its turn', 'idle']); assert.match((await use('read_channel', { channel: id })).replies[0], /slow and careful/);
    const mark = page.locator('.tr-sb-assistants'); await mark.waitFor(); assert.match(await mark.getAttribute('aria-label'), /Claude can read the agents in 1 project/); await shot('1-workspace');

    await mark.click(); await card.getByText('What they asked for', { exact: true }).click(); await card.getByText('Claude: read “', { exact: false }).first().waitFor(); assert.ok(!(await card.locator('.connector-log').textContent()).includes('careful'), 'The log keeps no text'); await card.scrollIntoViewIfNeeded(); await shot('2-card'); await card.locator('.connector-log').scrollIntoViewIfNeeded(); await shot('3-log');
    await press('Pause'); await card.locator('.storage-status').filter({ hasText: 'Paused' }).waitFor(); await until(() => !relay.connected(), 'the connection closes'); await mark.waitFor({ state: 'detached' }); await shot('4-paused');
    await press('Resume'); await until(() => relay.connected(), 'it connects again'); await card.locator('.storage-status').filter({ hasText: 'Connected' }).waitFor(); assert.equal((await use('list_channels')).channels.length, 3);
    await press('Disconnect Claude'); await until(async () => await use('list_channels') === 'GRANT', 'a disconnected assistant gets nothing'); assert.deepEqual(errors, []);
    console.log('PASS: the Trace connector in the app (set up, sign in, a project, list, wait, read, tasks, the status bar, the log, Pause, Resume, Disconnect).');
  } catch (error) { await shot('failed').catch(() => {}); throw error; } finally { await app?.close().catch(() => {}); relay.close(); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
