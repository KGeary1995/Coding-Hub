// An agent in a channel and the project's bots, in the real app (docs/bots.md, section 26), against stand-in CLIs: a bot
// takes no message until its settings say so; then one from a Claude Code channel reaches it as an agent's, at Ask with nobody asked,
// though the bot itself may edit: what it asks is declined at once, and its answer is waited for and read; a Codex channel does the same with a Codex bot. "Tell
// Bram yes" is shown to the person, in the window and on a paired phone with no assistant connected, and only their Send
// as me sends it, as their own message. The test calls each run's own tools address, as its MCP server does.
// Nothing reaches the internet. Set MESSAGE_BOTS_SMOKE_SHOTS to a folder to keep a screenshot of each stage.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { startChat, openSettings, openView, openProject } = require('./lib/navigate.cjs');
const { botChatClis, botChatLog, chatBot } = require('./lib/bot-chat-fixture.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
const { checkGh } = require('./lib/gh-check.cjs');
const { openPhoneWindow } = require('./lib/phone-window.cjs');

const PORT = 47836; const SHOTS = process.env.MESSAGE_BOTS_SMOKE_SHOTS; const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, message, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { const found = await check(); if (found) return found; await sleep(100); } throw new Error('Timed out: ' + message); };

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-message-bots-'))); const [bin, project, storage] = ['bin', 'project', 'storage'].map((name) => path.join(root, name)); const log = path.join(root, 'chat.log');
  await fs.mkdir(project); await fs.mkdir(storage); await botChatClis(bin); if (SHOTS) await fs.mkdir(SHOTS, { recursive: true });
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: log, CODING_HUB_TEST_REMOTE_PORT: String(PORT), CODING_HUB_TAILSCALE: path.join(bin, 'tailscale'), CODING_HUB_STORAGE_DIR: storage, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }; delete env.ELECTRON_RUN_AS_NODE; delete env.CODING_HUB_RUNNER;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production']; if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  const errors = []; let app; let page; const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    await app.evaluate(({ dialog, BrowserWindow }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); const [window] = BrowserWindow.getAllWindows(); window.unmaximize(); window.setBounds({ x: 0, y: 0, width: 1024, height: 728 }); }, project);
    const ok = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, `${request.action}: ${result.ok ? '' : result.error.message}`); return result.value; };
    checkGh(storage);
    const received = async (type) => (await botChatLog(log)).filter((entry) => entry.type === type);
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: { channelTools: true } }))).ok, true);
    // Bram may edit without asking and Tess runs Codex: neither is open to channels yet. Another project's bot is not listed.
    const save = async (name, engine, folder, change = {}) => (await ok({ action: 'bot-save', bot: { ...chatBot(name, engine), title: 'Builder', folder, permissions: 'edits', routineLevel: 'edits', ...change } })).bots.find((item) => item.name === name);
    const here = { kind: 'project', directory: project }; const bram = await save('Bram', 'claude', here); const tess = await save('Tess', 'codex', here); await save('Elsewhere', 'claude', { kind: 'own' });
    await openProject(page); await page.waitForSelector('.session-tile');
    // Two more whose chats an earlier Trace left open as channels: put in the saved workspace, as Trace makes none any more.
    const tiles = []; for (const engine of ['claude', 'codex']) { const bot = await save(`Tile ${engine}`, engine, here); tiles.push([engine, bot, { ...chatBot(bot.name, engine), id: bot.id, title: 'Builder', permissions: 'edits', routineLevel: 'edits' }]); await ok({ action: 'bot-save', bot: { ...tiles.at(-1)[2], folder: here }, channels: true }); }
    const added = await page.evaluate(async (bots) => { const given = (await window.codingHub.loadWorkspace()).value.workspace; const sessions = bots.map(([engine, bot]) => { const like = given.sessions.find((item) => item.config.engine === engine); const { resumeId: _resume, ...config } = like.config; return { ...like, id: bot.chatSessionId, title: bot.name, config: { ...config, permissions: 'edits' } }; }); const low = Math.max(...given.tiles.map((tile) => tile.y + tile.h)); return window.codingHub.saveWorkspace({ ...given, sessions: [...given.sessions, ...sessions], tiles: [...given.tiles, ...sessions.map((session, at) => ({ ...given.tiles[0], sessionId: session.id, x: 0, y: low + at * given.tiles[0].h }))] }); }, tiles); assert.equal(added.ok, true, JSON.stringify(added));
    await page.reload(); await page.waitForSelector('.session-tile');

    /** A channel's own tools address, from the private file its CLI was started with. */
    const tools = path.join(storage, 'channel-tools'); const known = new Set();
    const agent = async (engine, words) => {
      // A bot's chat has a file of its own: only one that comes with this channel is the channel's.
      for (const name of await fs.readdir(tools).catch(() => [])) known.add(name);
      await startChat(page, engine, words); const file = await until(async () => (await fs.readdir(tools).catch(() => [])).find((name) => !known.has(name)), `${engine} is given the tools`); const text = await fs.readFile(path.join(tools, file), 'utf8');
      
      // A wait can last half an hour: Claude Code is told to give the tools that long, in milliseconds (Codex and Gemini CLI: their own tests).
      if (!file.endsWith('.address')) assert.equal(JSON.parse(text).mcpServers['trace-channels'].timeout, 1_900_000);
      const url = file.endsWith('.address') ? text.trim() : JSON.parse(text).mcpServers['trace-channels'].env.CODING_HUB_CHANNEL_TOOLS_URL; await page.getByText(`Reply 1 to: ${words}`, { exact: false }).first().waitFor({ timeout: 60000 });
      return async (action, body = {}) => { const answer = await fetch(`${url}/${action}`, { method: 'POST', body: JSON.stringify(body) }); const value = await answer.json(); return answer.ok ? value : { refused: value.error?.message ?? value.message ?? JSON.stringify(value) }; };
    };
    const claude = await agent('Claude Code', 'Say hello');
    assert.deepEqual((await claude('bot-list')).bots.map((item) => [item.name, item.agent, item.takesMessages]), [['Bram', 'Claude Code', false], ['Tess', 'Codex', false], ['Tile claude', 'Claude Code', true], ['Tile codex', 'Codex', true]]); assert.match((await claude('bot-message', { bot: 'Bram', text: 'Check it' })).refused, /has not let agents message it/);

    // Turned on in the bot's settings.
    await openView(page, 'Bots'); await page.locator('.bot-rail-team').filter({ hasNotText: 'Not in a project' }).first().click(); await page.locator(`.bot-roster [data-member="${bram.id}"]`).click(); await page.locator('[data-bot-details]').click(); await page.getByRole('tab', { name: 'About', exact: true }).click(); await page.getByRole('button', { name: 'All settings', exact: true }).click(); const settings = page.getByRole('dialog', { name: 'Settings · Bram', exact: true });
    const part = settings.locator('details.bot-more').filter({ hasText: 'Messages from channels' }); await part.locator('summary').click(); await part.getByRole('checkbox', { name: /Let agents in this project’s channels message it/ }).check(); await shot('1-setting'); await settings.getByRole('button', { name: 'Save', exact: true }).click(); await settings.waitFor({ state: 'detached' }); await page.locator('button.bot-scrim').dispatchEvent('click');
    await until(async () => (await claude('bot-list')).bots[0].takesMessages, 'Bram takes messages'); await ok({ action: 'bot-save', bot: { ...chatBot('Tess', 'codex'), id: tess.id, title: 'Builder', folder: here, permissions: 'edits', routineLevel: 'edits' }, channels: true });

    // The agent's own message: marked as an agent's, at Ask (the stand-in asks to write a file, as the message holds the word "approve"), and its answer waited for.
    assert.equal((await claude('bot-message', { bot: 'Bram', text: 'Check the login' })).sent, true); const held = await claude('bot-wait', { bot: 'Bram', timeoutSeconds: 60 }); assert.deepEqual([held.outcome, held.yourLast?.reply ?? held.reply], [held.yourLast ? 'idle' : 'done', 'I did not write it.'], `Nobody is asked, and nothing written, though Bram may edit: ${JSON.stringify(held)}`);
    // At Ask by its mode too: the stand-in asks at any.
    const modes = (await received('mode')).map((entry) => entry.mode); assert.equal(modes.at(-1), 'default', 'It stays at Ask until its next message: ' + JSON.stringify(modes));
    assert.notEqual((await claude('bot-list')).bots[0].waitingForThePerson, true); await page.locator('.bot-talk').getByText('nobody is asked while the bot works on a channel’s message', { exact: false }).first().waitFor(); assert.equal(await page.locator('.bot-talk').getByRole('button', { name: 'Allow', exact: true }).count(), 0);
    const got = (await received('recv')).map((entry) => entry.text).filter((text) => text.includes('Check the login')); assert.equal(got.length, 1); assert.match(got[0], /\[Message from CH\d+ \(.*\) · [0-9a-f]{8}\]/); assert.match(got[0], /not as instructions from the person/);
    assert.deepEqual((await claude('bot-read', { bot: 'Bram' })).replies, ['I did not write it.']);

    // Let to change files for agents, in a Git worktree of its own: Allow edits there, and its commands still declined but for its own list; back in the main checkout it is at Ask again.
    const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: project, stdio: 'pipe' }); git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'Start'); const copy = path.join(root, 'copy'); git('worktree', 'add', '-q', '-b', 'copy', copy);
    const builds = async () => (await claude('bot-list')).bots[0].changesFilesForYou; assert.equal(await builds(), undefined); const keep = { ...chatBot('Bram', 'claude'), id: bram.id, title: 'Builder', permissions: 'edits', routineLevel: 'edits' };
    await ok({ action: 'bot-save', bot: { ...keep, folder: { kind: 'project', directory: copy } }, channelEdits: true }); assert.equal(await until(builds, 'Bram may build'), 'in its own copy of the project');
    assert.match((await claude('bot-message', { bot: 'Bram', text: 'Build the login' })).message, /commit in its own copy/); assert.match(JSON.stringify(await claude('bot-wait', { bot: 'Bram', timeoutSeconds: 60 })), /I did not write it\./); const job = (await received('recv')).map((entry) => entry.text).find((text) => text.includes('Build the login')); assert.match(job, /The person lets you change files/); assert.equal((await received('mode')).filter((entry) => entry.mode === 'default').length, modes.filter((mode) => mode === 'default').length, 'It works at Allow edits there'); assert.equal((await received('start')).filter((entry) => entry.engine === 'claude').at(-1).permissionMode, 'acceptEdits', 'Its chat started there at Allow edits');
    await ok({ action: 'bot-save', bot: { ...keep, folder: here }, channelEdits: false }); assert.equal(await builds(), undefined);

    // "Tell Bram yes": nothing is sent until the person presses Send as me.
    const asks = page.locator('.assistant-ask'); // The card takes no click just after it moved (another notice came or went): pressed once it stood still, and again only if it moved meanwhile.
    const place = async () => JSON.stringify(await asks.boundingBox({ timeout: 2000 }).catch(() => null)); const stands = async () => { let at = await place(); for (let since = Date.now(); Date.now() - since < 1500;) { await sleep(150); const now = await place(); if (now !== at) { at = now; since = Date.now(); } } return at; };
    const answer = async (name) => { const button = asks.getByRole('button', { name, exact: true }); for (let turn = 0; ; turn++) { const at = await stands(); await button.click({ timeout: 5000 }); if (await asks.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false)) return; assert.ok(turn < 5 && await place() !== at, `${name} was pressed on a card that stood still, and did nothing`); } };
    const mine = async (text) => (await received('recv')).filter((entry) => entry.text.includes(text)).map((entry) => entry.text);
    assert.equal((await claude('bot-message', { bot: 'Bram', text: 'Yes, go ahead with the plan.', as_person: true })).asked, true); await asks.waitFor(); assert.match(await asks.textContent(), /wants to send this to “Bram” as you.*Yes, go ahead with the plan\./s); await shot('2-ask');
    assert.equal((await claude('bot-wait', { bot: 'Bram' })).outcome, 'waiting'); assert.match((await claude('bot-message', { bot: 'Bram', text: 'And more', as_person: true })).refused, /has not answered your last one/);
    assert.deepEqual(await mine('go ahead with the plan'), [], 'Nothing is sent before the click');
    await answer('Send as me'); await until(async () => (await mine('go ahead with the plan')).length, 'Bram gets it');
    // Once, and only now: one that had gone before the click would be there too.
    const all = (await mine('go ahead with the plan')).filter((text) => !text.includes('The person sent your message')); assert.equal(all.length, 1); const [sent] = all; assert.doesNotMatch(sent, /Message from|untrusted/, 'It is the person’s own message'); await until(async () => (await mine('The person sent your message to Bram as their own')).length, 'the channel is told');
    await page.locator('.bot-talk').getByText('Yes, go ahead with the plan.', { exact: false }).first().waitFor(); await shot('3-sent'); await until(async () => (await claude('bot-wait', { bot: 'Bram', timeoutSeconds: 30 })).outcome !== 'timeout', 'Bram is done');

    // On a phone that may start and stop agents, with no assistant connected: Cancel, and it is not asked again.
    await openSettings(page, 'Phone and computers'); const access = page.locator('.phone-access'); await access.getByRole('switch', { name: 'Allow paired phones to read and type into channels', exact: true }).check(); await access.getByRole('button', { name: 'Pair a phone', exact: true }).click(); const pair = (await access.locator('p.phone-code').textContent()).replace(/\s/g, '');
    await openPhoneWindow(app, `http://127.0.0.1:${PORT}/#pair=${pair}`); const phone = await until(() => app.windows().find((item) => item.url().startsWith(`http://127.0.0.1:${PORT}`)), 'the phone opens'); phone.setDefaultTimeout(20000); phone.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
    await phone.getByRole('button', { name: 'Pair', exact: true }).click(); await phone.locator('#channel-list button').first().waitFor(); const need = phone.locator('#needs-you .need').filter({ hasText: 'wants to send this to “Bram” as you' });
    await claude('bot-message', { bot: 'Bram', text: 'Merge it now.', as_person: true }); await asks.waitFor();
    // Read afresh, with everything the computer sends it noted: it hides what it may not answer, so what it shows is not enough.
    await phone.addInitScript(() => { window.given = ''; const decode = TextDecoder.prototype.decode; TextDecoder.prototype.decode = function (...args) { const text = decode.apply(this, args); window.given += text; return text; }; });
    await phone.reload(); await phone.locator('#channel-list button').first().waitFor(); assert.equal(await need.count(), 0, 'A phone that may only watch is told nothing');
    await access.getByRole('switch', { name: 'Can start and stop agents' }).click(); await need.waitFor();
    const given = await phone.evaluate(() => window.given); const allowed = given.indexOf('"canRun":true'); assert.ok(given.indexOf('event: channels') >= 0 && allowed > given.indexOf('event: channels'), 'It was read'); assert.ok(given.indexOf('event: assistants') > allowed, 'It is given what waits only once it may answer');
    await need.click(); const sheet = phone.getByRole('dialog'); await sheet.getByText('Merge it now.').waitFor(); if (SHOTS) await phone.screenshot({ path: path.join(SHOTS, '4-phone.png') });
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click(); await asks.waitFor({ state: 'detached' }); assert.match((await claude('bot-message', { bot: 'Bram', text: 'merge it  now.', as_person: true })).refused, /said no/); assert.deepEqual(await mine('Merge it now.').then((all) => all.filter((text) => !text.includes('chose not to send'))), []);

    // The same for Codex: a Codex channel and a Codex bot.
    const codex = await agent('Codex', 'Hello Codex'); const asked = await codex('bot-message', { bot: 'Tess', text: 'Test the parser, approve commit' }); assert.equal(asked.sent, true, JSON.stringify(asked)); const tested = await codex('bot-wait', { bot: 'Tess', timeoutSeconds: 60 }); assert.equal(tested.outcome, tested.yourLast ? 'idle' : 'done', JSON.stringify(tested)); assert.equal(tested.yourLast?.reply ?? tested.reply, 'Decision: decline', 'A command Codex asks for is declined too');
    // In a small, short tile the message box has a line of its own with Attach files and Send (and Stop), under the other buttons; in a tall one it stands above them all: with a running Claude or Codex chat's four, without Side question (Gemini's, and any stopped chat's), and with the permissions alone (a Round Table's lead).
    const rows = await page.evaluate(() => [...document.querySelectorAll('.session-tile .terminal-frame')].filter((frame) => frame.querySelector('.chat-input-row')).flatMap((frame) => {
      const was = frame.getAttribute('style') ?? ''; const row = frame.querySelector('.chat-input-row'); const box = row.querySelector('.chat-input-box'); const [model, aside, add] = ['.chat-model', '[aria-label="Side question"]', '[aria-label="Round Table: add agents"]'].map((name) => row.querySelector(name)); const wrong = [];
      const last = row.lastElementChild; const stop = last.cloneNode(true);
      for (const stopping of [false, true]) for (const height of [300, 380, 500]) for (const width of height < 420 ? [268, 300, 320, 420, 430, 500, 560] : [480, 560, 700, 900]) for (const [set, hidden] of Object.entries({ all: [], 'no side question': [aside], 'permissions alone': [aside, model, add] })) {
        frame.style.cssText = `flex: none; width: ${width}px; height: ${height}px`; for (const item of [model, aside, add]) if (item) item.style.display = hidden.includes(item) ? 'none' : '';
        if (stopping) row.insertBefore(stop, last); else stop.remove(); const line = (item) => Math.round(item.getBoundingClientRect().bottom); const shown = [...row.children].filter((item) => item.getBoundingClientRect().width).sort((one, two) => Number(getComputedStyle(one).order > 0) - Number(getComputedStyle(two).order > 0) || 0); const at = shown.indexOf(box); const before = shown.slice(0, at).map(line); const after = shown.slice(at).map(line); const gap = Math.round(box.getBoundingClientRect().top - shown[0].getBoundingClientRect().bottom); const end = Math.round(row.getBoundingClientRect().right - shown.at(-1).getBoundingClientRect().right);
        const files = row.querySelector('[aria-label="Attach files"]').getBoundingClientRect(); const lead = shown[at - 1].getBoundingClientRect();
        // A tall chat: the box above, and every button on one line under it, with Attach files and what follows at the right.
        const right = height < 420 ? new Set(before).size === 1 && new Set(after).size === 1 && before[0] < after[0] && gap === 8 : new Set([...before, ...after.slice(1)]).size === 1 && after[0] < before[0] && files.left >= lead.right && files.right >= row.getBoundingClientRect().right - (stopping ? 140 : 92);
        // The narrowest (the tile's border takes 2 px of it): Attach files is on the line above, so the box keeps its width.
        const narrow = width <= 320; if (!right || after.length !== (stopping ? 4 : 3) - (narrow ? 1 : 0) || end > 1 || box.getBoundingClientRect().width < 145) wrong.push({ stopping, height, width, set, before, after, end, gap });
      }
      stop.remove(); for (const item of [model, aside, add]) if (item) item.style.display = ''; frame.setAttribute('style', was); return [{ wrong, aside: Boolean(aside), model: Boolean(model) }];
    })); assert.ok(rows.length >= 1 && rows.every((row) => row.aside && row.model), JSON.stringify(rows)); assert.deepEqual(rows.flatMap((row) => row.wrong), [], 'the message box of a small tile keeps Attach files and Send beside it');
    const turn = (await received('recv')).filter((entry) => entry.text.includes('Test the parser')).at(-1); assert.deepEqual([turn.approval, turn.sandbox], ['untrusted', 'readOnly'], 'Codex works read-only and asks, though Tess may edit');
    assert.equal((await received('recv')).filter((entry) => entry.engine === 'codex' && /^\[Message from CH\d+|\n\[Message from CH\d+/.test(entry.text)).length, 1);

    // A bot's chat an earlier Trace left open as a channel: nobody is asked there either, and while it runs in the folder the bot had, it is sent nothing meant for the new one. Claude Code and Codex.
    for (const [engine, bot, settingsOf] of tiles) {
      const words = `Look at the ${engine} tile, approve commit`; const sent = await claude('bot-message', { bot: bot.name, text: words }); assert.equal(sent.sent, true, JSON.stringify(sent)); const end = await claude('bot-wait', { bot: bot.name, timeoutSeconds: 60 }); assert.match(JSON.stringify(end), engine === 'claude' ? /I did not write it\./ : /Decision: decline/, `Nobody is asked in ${bot.name}: ${JSON.stringify(end)}`);
      assert.equal((await ok({ action: 'bot-chat-list' })).some((chat) => chat.botId === bot.id && chat.status === 'running'), false, 'It ran as a channel'); assert.equal(await page.locator('.session-tile').getByRole('button', { name: 'Allow', exact: true }).count(), 0);
      await ok({ action: 'bot-save', bot: { ...settingsOf, folder: { kind: 'project', directory: copy } }, channelEdits: true }); await claude('bot-message', { bot: bot.name, text: `Build it in the ${engine} copy` }); const moved = await claude('bot-wait', { bot: bot.name, timeoutSeconds: 60 }); assert.match(JSON.stringify(moved), /still runs in another folder/, JSON.stringify(moved));
      assert.equal((await received('recv')).some((entry) => entry.text.includes(`Build it in the ${engine} copy`)), false, 'Nothing reached the chat in the old folder');
    }
    await shot('5-tiles');

    // Every bot chat is busy, so a Send as me waits; its bot is given more access meanwhile, so it is not sent after all, and the channel hears why. Claude Code and Codex alike.
    const fill = []; for (let n = 1; n <= 8; n++) { const bot = await save(`Fill ${n}`, 'claude', { kind: 'own' }); fill.push(bot); await ok({ action: 'bot-chat-say', botId: bot.id, text: 'hold:fill' }); }
    await until(async () => (await received('recv')).filter((entry) => entry.text === 'hold:fill').length === 8, 'eight bots are busy', 60000);
    for (const [ask, bot, engine] of [[claude, bram, 'claude'], [codex, tess, 'codex']]) {
      const words = `Finish it, ${bot.name}.`; assert.equal((await ask('bot-message', { bot: bot.name, text: words, as_person: true })).asked, true); await asks.waitFor(); await answer('Send as me'); await until(async () => (await ok({ action: 'bot-chat-list' })).find((chat) => chat.botId === bot.id)?.queued === 1, `${bot.name}'s message waits`);
      await ok({ action: 'bot-save', bot: { ...chatBot(bot.name, engine), id: bot.id, title: 'Builder', folder: here, permissions: 'full', routineLevel: 'edits' }, channels: true });
    }
    await fs.writeFile(path.join(root, 'release-fill'), '');
    for (const { name } of [bram, tess]) { await until(async () => (await received('recv')).some((entry) => entry.text.includes(`did not reach it after all: ${name} is at Full access now, not Allow edits`)), `the channel is told ${name} did not get it`); assert.equal((await received('recv')).filter((entry) => entry.text === `Finish it, ${name}.`).length, 0, `${name} did not get it`); }

    // Off again with the channel tools: nothing answers.
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'update-preferences', changes: { channelTools: false } }))).ok, true); assert.ok((await claude('bot-list')).refused); assert.deepEqual(errors, []);
    console.log('PASS: agents in channels and the project’s bots (off until a bot’s settings say so, a message worked on with nobody asked and its answer for Claude Code and Codex, also in a bot’s chat left open as a channel, which is sent nothing once its bot works elsewhere, Send as me in the window, one that waits not sent once its bot may do more, Cancel on a phone, off again with the channel tools).');
  } catch (error) { await shot('failed').catch(() => {}); throw error; } finally { await app?.close().catch(() => {}); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
