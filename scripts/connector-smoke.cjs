// The Trace connector in the real app (docs/plans/trace-connector.md), against a stand-in relay on this computer and a
// stand-in Claude Code: setting up in Settings, signing in with the shown code, a project turned on, and an assistant
// listing channels, waiting for a turn, reading the reply and the tasks; then a message, a stop, a start, a new channel and a
// task, each allowed or refused in the window or on a paired phone; the status bar's mark, the log and Pause.
// Nothing reaches the internet. Set CONNECTOR_SMOKE_SHOTS to a folder to keep a screenshot of each stage.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { startChat, openSettings, openView, openProject } = require('./lib/navigate.cjs');
const { botChatClis, chatBot } = require('./lib/bot-chat-fixture.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { openPhoneWindow } = require('./lib/phone-window.cjs');
const { acceptKey, frame, FrameReader } = require('../dist-electron/electron/services/remote/websocket.js');

const PORT = 47835; const SHOTS = process.env.CONNECTOR_SMOKE_SHOTS; const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, message, timeout = 30000, every = 100) => { const end = Date.now() + timeout; while (Date.now() < end) { const found = await check(); if (found) return found; await sleep(every); } throw new Error('Timed out: ' + message); };

/** Until what an assistant is told is so: asked once a second, as it may call 60 times a minute. */
const told = (check, message) => until(check, message, 30000, 1000);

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
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: path.join(root, 'chat.log'), CODING_HUB_TEST_CONNECTOR: '1', CODING_HUB_TEST_REMOTE_PORT: String(PORT), CODING_HUB_TAILSCALE: path.join(bin, 'tailscale'), CODING_HUB_STORAGE_DIR: storage, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production']; if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const relay = await standIn(); const errors = []; let app; let page; const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    // The key is kept with a stand-in for the system's encryption, so no keychain is asked for on any computer.
    await app.evaluate(({ dialog, safeStorage }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); safeStorage.isEncryptionAvailable = () => true; safeStorage.encryptString = (text) => Buffer.from(text).reverse(); safeStorage.decryptString = (data) => Buffer.from(data).reverse().toString(); }, project);
    // As small as a Windows runner's screen on every computer: the cards are cut short there, and scroll.
    await app.evaluate(({ BrowserWindow }) => { const [window] = BrowserWindow.getAllWindows(); window.unmaximize(); window.setBounds({ x: 0, y: 0, width: 1024, height: 728 }); });
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: { channelTools: true } }))).ok, true);
    await openProject(page); await page.waitForSelector('.session-tile'); await startChat(page, 'Claude Code', 'Say hello');
    const tile = page.locator('.session-tile').last(); const named = (await tile.locator('.tr-tile-name').textContent()).trim(); const box = tile.getByRole('textbox', { name: /^Message/ }); const send = async (text) => { await until(async () => await box.count() && await box.isEnabled(), 'the message box is ready'); await box.fill(text); await box.press('Enter'); };
    await page.getByText('Reply 1 to: Say hello', { exact: false }).first().waitFor({ timeout: 60000 });
    const saved = await page.evaluate((directory) => window.codingHub.workbench({ action: 'task-save', title: 'Fix the login', directory, sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null }), project); assert.ok(saved.ok, JSON.stringify(saved));

    await openSettings(page, 'Phone and computers', false); const card = page.locator('article[aria-labelledby="assistants-title"]'); const press = (name) => card.getByRole('button', { name, exact: true }).click();
    // An assistant with projects is one folded line whenever the page opens.
    const unfold = async () => { const line = card.locator('details.assistant'); await line.waitFor(); if (!await line.evaluate((element) => element.open)) await line.locator('summary').first().click(); };
    await press('Set up the connector'); await card.getByLabel('Relay address').fill(`http://${relay.host}`); await press('Save address'); await press('Connect Trace to the relay'); await card.locator('.storage-status').filter({ hasText: 'Connected' }).waitFor();
    assert.equal(await page.locator('.tr-sb-assistants').count(), 0, 'No mark before an assistant is there');
    await press('Connect an assistant'); const code = (await card.locator('.phone-code').textContent()).replace(/\D/g, ''); const joined = await relay.ask({ type: 'code', code, client: { name: 'Claude', domain: 'claude.ai' } }); assert.ok(joined.ok, JSON.stringify(joined));
    const use = async (tool, args = {}, time) => { const answer = await relay.ask({ type: 'call', grant: joined.value.grant, tool, args }, time); return answer.ok ? answer.value : answer.code; };
    assert.deepEqual(await use('list_channels'), { channels: [], projects: [], accounts: [] }, 'Nothing before a project is turned on'); const own = card.getByLabel('project: what Claude may do', { exact: true });
    const allow = async (access) => { await own.selectOption(access); await until(async () => await own.inputValue() === access && await own.isEnabled(), `the project is at ${access}`); }; await allow('read');

    // The two channels a new project starts with were never started; the chat is the third.
    const { channels } = await use('list_channels'); assert.deepEqual(channels.map((channel) => [channel.agent, channel.project, channel.state]), [['Claude Code', 'project', 'stopped'], ['Codex', 'project', 'stopped'], ['Claude Code', 'project', 'idle']]); const { id } = channels[2];
    // Named as its tile names it, and with its account's name.
    assert.equal(channels[2].name, named); assert.ok(channels.every((channel) => channel.account === 'Default'), JSON.stringify(channels));
    assert.deepEqual((await use('read_channel', { channel: id })).replies, ['Reply 1 to: Say hello']); assert.deepEqual((await use('list_tasks')).tasks.map((task) => [task.title, task.status]), [['Fix the login', 'queued']]); assert.ok(!JSON.stringify(channels).includes(root), 'No path');
    // A turn under way is seen, waited for, and its reply read.
    await openView(page, 'Workspace'); await send('slow and careful'); await told(async () => (await use('list_channels')).channels[2].state === 'working', 'the turn is seen'); assert.equal((await use('wait_for_channel', { channel: id, seconds: 1 })).outcome, 'still working');
    const ended = await use('wait_for_channel', { channel: id }, 60000); assert.deepEqual([ended.outcome, ended.state], ['finished its turn', 'idle']); assert.match((await use('read_channel', { channel: id })).replies[0], /slow and careful/);
    const mark = page.locator('.tr-sb-assistants'); await mark.waitFor(); assert.match(await mark.getAttribute('aria-label'), /Claude can read the agents in 1 project/); await shot('1-workspace');
    assert.equal(await use('send_message', { channel: id, text: 'no' }), 'READ_ONLY');

    // Control: nothing reaches the agent before the person's yes in the window, and then exactly what was shown.
    await mark.click(); await unfold(); await allow('control'); await openView(page, 'Workspace'); const asks = page.locator('.assistant-ask');
    // A card takes no press for a second after it moved, and pressing scrolls it where it is cut short: scrolled first, and seen to have moved (it looks every 100 ms).
    const answer = async (name) => { const button = asks.getByRole('button', { name, exact: true }); await button.scrollIntoViewIfNeeded(); await sleep(300); await button.click(); await asks.waitFor({ state: 'detached' }); };
    const state = async (request, seconds = 0) => (await use('check_request', { request, ...(seconds ? { seconds } : {}) }, 60000)).status;
    const message = await use('send_message', { channel: id, text: 'Tidy the notes\nand stop' }); assert.equal(message.status, 'waiting for the person'); await asks.waitFor(); assert.ok(await asks.getByRole('button', { name: 'Send', exact: true }).isDisabled(), 'Its buttons wait a moment'); assert.match(await asks.textContent(), /Claude wants to message “CH3 .*Tidy the notes\nand stop/s); await shot('5-ask'); assert.equal(await page.getByText('Tidy the notes', { exact: false }).count(), 1, 'Only on the card');
    await answer('Send'); assert.equal(await state(message.request, 10), 'done'); await told(async () => /approved by the person\]\nTidy the notes\nand stop/.test((await use('read_channel', { channel: id })).replies[0] ?? ''), 'the agent answers the message');
    // Agents in a terminal take no message, running or not.
    const { channels: [first] } = await use('list_channels'); assert.equal(first.takesMessages, false); assert.equal(await use('send_message', { channel: first.id, text: 'x' }), 'STATE');
    // While an agent asks the person something, an assistant can write nothing to it: that would answer.
    await send('approve it'); const deny = tile.getByRole('button', { name: 'Deny', exact: true }); await deny.waitFor(); assert.equal((await use('list_channels')).channels[2].state, 'waiting for the person'); assert.equal(await use('send_message', { channel: id, text: 'yes' }), 'WAITING'); await deny.click(); await deny.waitFor({ state: 'detached' });
    const { projects } = await use('list_channels'); assert.deepEqual(projects.map(({ name, access }) => [name, access]), [['project', 'read and control']]); const task = await use('add_task', { project: projects[0].id, title: 'Not wanted' }); await answer('Don’t add'); assert.equal(await state(task.request, 10), 'declined'); assert.equal((await use('list_tasks')).tasks.length, 1);

    // The person's phone, once it may start and stop agents: it says yes there, and the window's card goes too.
    await openSettings(page, 'Phone and computers'); const access = page.locator('.phone-access'); await access.getByRole('switch', { name: 'Allow paired phones to read and type into channels', exact: true }).check(); await access.getByRole('button', { name: 'Pair a phone', exact: true }).click(); const pair = (await access.locator('p.phone-code').textContent()).replace(/\s/g, '');
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#pair=${pair}`); const phone = await until(() => app.windows().find((item) => item.url().startsWith(`http://127.0.0.1:${PORT}`)), 'the phone opens'); phone.setDefaultTimeout(20000); phone.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
    await phone.getByRole('button', { name: 'Pair', exact: true }).click(); await phone.locator('#channel-list button').first().waitFor(); const need = phone.locator('#needs-you .need'); const stop = await use('stop_channel', { channel: id }); await asks.waitFor(); await sleep(500); assert.equal(await need.count(), 0, 'A phone that may only watch is told nothing');
    await access.getByRole('switch', { name: 'Can start and stop agents' }).click(); await need.filter({ hasText: 'Claude wants to stop “CH3 ' }).click(); const sheet = phone.getByRole('dialog', { name: 'Assistants' }); await sheet.waitFor(); if (SHOTS) await phone.screenshot({ path: path.join(SHOTS, '6-phone.png') });
    await sheet.getByRole('button', { name: 'Stop it', exact: true }).click(); assert.equal(await state(stop.request, 20), 'done'); await asks.waitFor({ state: 'detached' }); await sheet.getByText('Nothing waits for you.').waitFor(); await sheet.getByRole('button', { name: 'Done', exact: true }).click(); if (SHOTS) await phone.screenshot({ path: path.join(SHOTS, '7-phone-list.png') });
    const third = async () => (await use('list_channels')).channels[2]; await told(async () => (await third()).state === 'stopped', 'the channel stops'); assert.equal(await use('read_channel', { channel: id }), 'CHANNEL', 'The old run’s id is over');

    // A week without asking: started, written to and a new channel opened at once.
    await unfold(); const asking = card.getByLabel('project: whether Claude asks you first', { exact: true }); await asking.selectOption('week'); await card.getByText(/reaches agents unread by you\. It reads web pages/).waitFor(); await press('Keep asking'); assert.equal(await asking.inputValue(), 'ask', 'Nothing changes before the yes'); await asking.selectOption('week'); await shot('8-week'); await press('Don’t ask me'); await card.getByText(/Doesn’t ask you until /).waitFor(); const done = async (tool, args) => { const answer = await use(tool, args, 60000); assert.equal(answer.status, 'done', JSON.stringify(answer)); return answer; };
    const started = await done('start_channel', { channel: (await third()).id }); assert.notEqual(started.channel, id); await told(async () => (await third()).state === 'idle', 'it runs again'); const opened = await done('open_channel', { project: projects[0].id, agent: 'claude' }); assert.equal((await use('list_channels')).channels.length, 4);
    await told(async () => (await use('list_channels')).channels[3].state === 'idle', 'the new channel is ready'); await done('send_message', { channel: opened.channel, text: 'First work' }); await told(async () => /lets write here.*First work/s.test((await use('read_channel', { channel: opened.channel })).replies?.[0] ?? ''), 'the new agent answers'); assert.equal(await asks.count(), 0);
    // Works without me: asked first, above the week, and back to it when turned off.
    const alone = card.getByRole('switch', { name: 'Works without me', exact: true }); await alone.click(); await card.getByText(/Let Claude work without you\?/).waitFor(); await shot('8-alone-asked'); await press('Keep asking me'); assert.equal(await alone.isChecked(), false, 'Nothing changes before the yes'); await alone.click(); await press('Work without me'); await card.getByText('works without you', { exact: false }).waitFor(); assert.equal(await asking.count(), 0); await shot('8-alone'); await done('send_message', { channel: opened.channel, text: 'Second work' });
    await alone.click(); await asking.waitFor(); assert.equal(await asking.inputValue(), 'week', 'The week chosen before is back');
    // On an account it names, and kept to some: it is told of no other.
    const { accounts } = await use('list_channels'); const codex = accounts.find((account) => account.agent === 'Codex'); assert.equal(await use('open_channel', { project: projects[0].id, agent: 'claude', account: codex.id }), 'ACCOUNT');
    await card.getByRole('switch', { name: 'Only agents on the accounts I choose', exact: true }).click(); const group = card.getByRole('switch', { name: /^Default \(/ }); await group.click(); await until(async () => !(await use('list_channels')).channels.length, 'no channel on another account is told of'); if (SHOTS) await group.scrollIntoViewIfNeeded(); await shot('1-accounts'); await group.click(); await until(async () => (await use('list_channels')).channels.length === 4, 'the account is given again');
    await openView(page, 'Workspace');

    await mark.click(); await card.getByText('What they asked for', { exact: true }).click(); await card.getByText('Claude: read “', { exact: false }).first().waitFor(); assert.ok(!/careful|Tidy|First work|Second work/.test(await card.locator('.connector-log').textContent()), 'The log keeps no text'); await card.getByText('Claude: add a task (you said no)', { exact: false }).waitFor(); await card.getByText('Claude: open a channel (done without asking you)', { exact: false }).waitFor(); await card.scrollIntoViewIfNeeded(); await shot('2-card'); await card.locator('.connector-log').scrollIntoViewIfNeeded(); await shot('3-log');
    await press('Pause'); await card.locator('.storage-status').filter({ hasText: 'Paused' }).waitFor(); await until(() => !relay.connected(), 'the connection closes'); await mark.waitFor({ state: 'detached' }); await shot('4-paused');
    await press('Resume'); await until(() => relay.connected(), 'it connects again'); await card.locator('.storage-status').filter({ hasText: 'Connected' }).waitFor(); assert.equal((await use('list_channels')).channels.length, 4);
    await phone.getByRole('button', { name: 'Pause', exact: true }).click(); await phone.getByRole('button', { name: 'Pause now', exact: true }).click(); await phone.getByText('Claude paused: turn it on again on the computer').waitFor(); await until(() => !relay.connected(), 'the phone pauses it'); await press('Resume'); await until(() => relay.connected(), 'it connects once more'); await card.locator('.storage-status').filter({ hasText: 'Connected' }).waitFor();
    // The project's bots, for an agent in a channel it controls (docs/bots.md, 26.2): all while it may use their accounts, then only the one on Claude Code’s default, though the others take messages too.
    const native = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, JSON.stringify(result)); return result.value; }; const second = await page.evaluate(() => window.codingHub.accounts({ action: 'profile-create', provider: 'claude', name: 'Second' })); assert.ok(second.ok, JSON.stringify(second)); const addBot = (name, engine, profile) => native({ action: 'bot-save', bot: { ...chatBot(name, engine), folder: { kind: 'project', directory: project } }, channels: true, ...(profile ? { profile } : {}) }); await addBot('Near', 'claude'); await addBot('Far', 'codex');
    // One that works in a Git worktree made outside Trace is in the project's team, and so within reach too.
    const git = (...words) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...words], { cwd: project }); const copy = path.join(root, 'project-copy'); git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'first'); git('worktree', 'add', '-q', '-b', 'copy', copy);
    await native({ action: 'bot-save', bot: { ...chatBot('Apart', 'claude'), folder: { kind: 'project', directory: copy }, permissions: 'edits', routineLevel: 'edits' }, channels: true, channelEdits: true }); await addBot('Other', 'claude', second.value.id);
    const tools = path.join(storage, 'channel-tools'); const addresses = async () => (await Promise.all((await fs.readdir(tools)).filter((name) => name.endsWith('.json')).map((name) => fs.readFile(path.join(tools, name), 'utf8').catch(() => '{}')))).map((text) => JSON.parse(text).mcpServers?.['trace-channels'].env.CODING_HUB_CHANNEL_TOOLS_URL).filter(Boolean);
    const call = async (url, action, body = {}) => { const answer = await fetch(`${url}/${action}`, { method: 'POST', body: JSON.stringify(body) }).catch(() => null); return { ok: Boolean(answer?.ok), body: answer ? await answer.text() : '' }; };
    const agent = await until(async () => { for (const url of await addresses()) if ((await call(url, 'bot-list')).ok) return url; return null; }, 'an agent has the bot tools'); const listed = async () => JSON.parse((await call(agent, 'bot-list')).body).bots.map((bot) => [bot.name, bot.takesMessages]); const only = async (accounts) => native({ action: 'connector-accounts', id: (await native({ action: 'connector-status' })).assistants[0].id, accounts }); await only(null); assert.deepEqual(await listed(), [['Near', true], ['Far', true], ['Apart', true], ['Other', true]]);
    // Let to change files for agents, it does so for this one only while the assistant acts here without asking the person.
    const unasked = async (on) => native({ action: 'connector-unasked', id: (await native({ action: 'connector-status' })).assistants[0].id, directory: project, on }); const given = async () => JSON.parse((await call(agent, 'bot-list')).body).bots.find((bot) => bot.name === 'Apart').changesFilesForYou; const got = async (text) => (await fs.readFile(path.join(root, 'chat.log'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.type === 'recv' && entry.text.includes(text))?.text;
    for (const [on, text] of [[false, 'Look at the parser'], [true, 'Build the parser']]) { await unasked(on); assert.equal(await given(), on ? 'in its own copy of the project' : undefined); const sent = await call(agent, 'bot-message', { bot: 'Apart', text }); assert.equal(sent.ok, true, sent.body); assert.equal(sent.body.includes('commit in its own copy'), on, sent.body); assert.equal((await until(() => got(text), `Apart gets “${text}”`)).includes('The person lets you change files'), on); await call(agent, 'bot-wait', { bot: 'Apart', timeoutSeconds: 60 }); }
    await only(['default-claude']); assert.deepEqual(await listed(), [['Near', true], ['Apart', true]]);
    for (const bot of ['Far', 'Other']) { const refused = await call(agent, 'bot-message', { bot, text: 'Check it' }); assert.equal(refused.ok, false); assert.match(refused.body, /out of reach from here/); } for (const bot of ['Near', 'Apart']) { const sent = await call(agent, 'bot-message', { bot, text: 'Check it' }); assert.equal(sent.ok, true, sent.body); }
    // Sent while it acts here without asking, and disconnected while the message waits: the bot gets it, and changes nothing for it.
    for (const bot of ['Near', 'Apart']) await call(agent, 'bot-wait', { bot, timeoutSeconds: 60 }); const apart = (await native({ action: 'bot-list' })).bots.find((bot) => bot.name === 'Apart'); await native({ action: 'bot-chat-say', botId: apart.id, text: 'hold:apart' }); await until(() => got('hold:apart'), 'Apart is busy');
    const waiting = await call(agent, 'bot-message', { bot: 'Apart', text: 'Build the lexer' }); assert.equal(waiting.ok, true, waiting.body); assert.match(waiting.body, /commit in its own copy/); assert.equal(await got('Build the lexer'), undefined);
    await unfold(); await press('Disconnect Claude'); await told(async () => await use('list_channels') === 'GRANT', 'a disconnected assistant gets nothing');
    await fs.writeFile(path.join(root, 'release-apart'), ''); assert.doesNotMatch(await until(() => got('Build the lexer'), 'Apart gets what waited'), /The person lets you change files/); assert.deepEqual(errors, []);
    console.log('PASS: the Trace connector in the app (set up, sign in, a project, list, wait, read, tasks, messages and control with a yes here and on a phone, a week without asking, working without the person, its project’s bots, the status bar, the log, Pause here and there, Resume, Disconnect).');
  } catch (error) { await shot('failed').catch(() => {}); throw error; } finally { await app?.close().catch(() => {}); relay.close(); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
