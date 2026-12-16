// The desktop smoke's bot-chat part (docs/bots.md, section 22), run by scripts/desktop-smoke.cjs after its own checks: a
// bot's chat on the Bots page against the stand-in Claude Code (scripts/fixtures/bot-chat-cli.cjs), in a Trace of its own.
// A message from the page starts the chat with no tile, its reply streams in, Stop stops a reply as stopped by you, an
// approval shows in Needs you by the bot's name and is answered in the conversation, the chat stops by itself when idle, and
// after Trace restarts its saved conversation shows while it is stopped and a message resumes it.
const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView } = require('./navigate.cjs');
const { removeFolder } = require('./cleanup.cjs');
const { NO_DRIVE } = require('./no-drive.cjs');
const { botChatClis, botChatLog, chatBot } = require('./bot-chat-fixture.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

async function botChatSmoke() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'coding-hub-bot-chat-'))); const bin = path.join(root, 'bin'); const log = path.join(root, 'received.log');
  await botChatClis(bin); await mkdir(path.join(root, 'home'));
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: log, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_NO_CLI_UPDATES: '1',
    // A chat with nothing to do stops after 6 seconds here, not 5 minutes (source runs only).
    CODING_HUB_TEST_BOT_CHAT_IDLE_MS: '6000' };
  env.USERPROFILE = env.HOME = path.join(root, 'home'); delete env.ELECTRON_RUN_AS_NODE; delete env.CODING_HUB_RUNNER;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + (env[pathKey] ?? '');
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..', '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app; let page; const errors = [];
  const launch = async () => { app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForFunction(() => window.codingHub && (document.querySelector('.tr-empty') || document.querySelector('.session-tile'))); };
  // Trace's own Quit (before-quit and its clean-up), waited for until its process is gone.
  const quit = async () => { const pid = await app.evaluate(() => process.pid); app.process().removeAllListeners(); await app.evaluate(({ app: electron }) => { setTimeout(() => electron.quit(), 50); }).catch(() => {}); for (let i = 0; i < 300 && alive(pid); i++) await sleep(100); app = null; };
  const until = async (check, what, timeout = 30000) => { const end = Date.now() + timeout; let last; while (Date.now() < end) { last = await check(); if (last) return last; await sleep(150); } throw new Error(`Timed out: ${what}`); };
  const ok = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, `${request.action}: ${result.ok ? '' : result.error.message}`); return result.value; };
  const thread = () => page.locator('.bot-talk .chat-thread').textContent();
  const box = () => page.locator('.bot-talk').getByRole('textbox', { name: 'Message to Scout', exact: true });
  const say = async (text) => { await until(() => box().isEnabled(), 'the message box takes a message'); await box().fill(text); await box().press('Enter'); };
  const chatState = async (botId) => (await ok({ action: 'bot-chat-list' })).find((chat) => chat.botId === botId) ?? null;
  const openBot = async (bot) => { await openView(page, 'Bots'); await page.locator(`.bot-roster [data-member="${bot.id}"]`).click(); await page.locator('.bot-talk').waitFor(); };
  try {
    await launch();
    const bot = (await ok({ action: 'bot-save', bot: chatBot('Scout') })).bots.find((item) => item.name === 'Scout');
    await openBot(bot);
    // Its intro leads the conversation, and nothing runs until a message is for it.
    await page.locator('.bot-talk .bot-lead').getByText('Ask Scout', { exact: true }).waitFor(); assert.equal(await chatState(bot.id), null);
    assert.equal(await page.getByRole('button', { name: 'Open chat', exact: true }).count(), 0);

    // A message from the page starts its chat (no tile, nothing in the saved workspace) and the reply streams in.
    await say('hello there');
    await page.locator('.bot-talk .chat-working').waitFor();
    await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'the reply');
    const first = (await botChatLog(log)).find((entry) => entry.type === 'start' && entry.mode === 'chat'); assert.equal(first.resumed, false); assert.equal(first.botPrompt, true);
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'recv' && entry.text === 'hello there'));
    assert.equal(await page.locator('.session-tile').count(), 0);
    const saved = await page.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace?.sessions.map((session) => session.id) ?? []); assert.ok(!saved.includes(bot.chatSessionId), 'the bot’s chat is in the saved workspace');
    assert.equal((await chatState(bot.id)).status, 'running');

    // Stop in its header: the reply stops, said as stopped by you.
    await say('slow job please');
    const stop = page.locator('.bot-main-head').getByRole('button', { name: 'Stop', exact: true }); await stop.waitFor(); await stop.click();
    await until(async () => (await thread()).includes('Stopped by you.'), 'the reply stopped by you');
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'interrupt'));
    await until(async () => !(await chatState(bot.id)).busy, 'the chat at rest');

    // An approval: in Needs you by the bot's name, then answered in the conversation.
    await say('approve this write');
    const allow = page.locator('.bot-talk').getByRole('button', { name: 'Allow', exact: true }); await allow.waitFor();
    await page.locator('.needs-you-cell').click(); await page.getByRole('dialog', { name: 'Needs you' }).getByText('Scout needs you', { exact: true }).waitFor(); await page.keyboard.press('Escape');
    assert.equal((await chatState(bot.id)).waiting.message, 'Approve Write: notes.txt');
    await allow.click();
    await until(async () => (await thread()).includes('Wrote notes.txt.'), 'the approved write');
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'answer' && entry.allowed === true));
    await until(async () => (await page.locator('.needs-you-cell').count()) === 0, 'Needs you cleared');

    // Idle: it stops by itself; the box still takes a message (which would start it again).
    await until(async () => (await chatState(bot.id)).status === 'stopped', 'the idle stop', 60000);
    assert.equal(await box().isEnabled(), true);

    // Trace restarts: the saved conversation shows while the chat is stopped, and a message resumes that conversation.
    await quit(); await launch(); await openBot(bot);
    await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'the saved conversation after a restart');
    await say('welcome back');
    await until(async () => (await thread()).includes('to: welcome back'), 'the reply after resuming');
    const starts = (await botChatLog(log)).filter((entry) => entry.type === 'start' && entry.mode === 'chat'); assert.equal(starts.at(-1).resumed, true); assert.equal(starts.at(-1).session, first.session);
    assert.deepEqual(errors, []);
    await quit();
    console.log('PASS: a bot’s chat on the Bots page with no tile (started by a message, streamed reply, Stop as stopped by you, an approval in Needs you answered in the conversation, the idle stop, and after a restart its saved conversation and a resumed reply).');
  } catch (error) {
    try { if (page) console.error('Bot chat page at failure:\n' + await page.evaluate(() => [...document.querySelectorAll('.bot-talk, [role="alert"]')].map((node) => node.textContent.trim().slice(-2000)).join('\n'))); } catch { /* Gone. */ }
    try { console.error('Stand-in log:', JSON.stringify(await botChatLog(log)).slice(-3000)); } catch { /* None. */ }
    throw error;
  } finally {
    if (app) await quit().catch(() => {});
    await removeFolder(root);
  }
}
module.exports = { botChatSmoke };
