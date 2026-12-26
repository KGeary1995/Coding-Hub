// The desktop smoke's bot-chat part (docs/bots.md, section 22), run by scripts/desktop-smoke.cjs after its own checks: a
// bot's chat on the Bots page against the stand-in Claude Code (scripts/fixtures/bot-chat-cli.cjs), in a Trace of its own.
// A message from the page starts the chat with no tile (shown at once, the box keeping the keyboard), its reply streams
// in, files of any kind are attached by name (one on the disk where it is, one pasted from nowhere kept by Trace), Stop stops a reply as stopped by you, an approval shows in Needs you by the bot's name, comes back in a window that
// loaded again and is answered in the conversation, a routine's message is delivered by the host and counted unread while
// another page is shown, Work shows it in the conversation, the chat stops by itself when idle, and after Trace restarts
// its saved conversation shows while it is stopped and a message resumes it.
// Pictures of it when asked for: CODING_HUB_BOT_CHAT_SCREENSHOTS=<folder>.
const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readFile, realpath, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView } = require('./navigate.cjs');
const { removeFolder } = require('./cleanup.cjs');
const { NO_DRIVE } = require('./no-drive.cjs');
const { botChatClis, botChatLog, chatBot } = require('./bot-chat-fixture.cjs');
const { quitTrace } = require('./quit.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  /** What the sidebar lists under Needs you, on every page. */
  const needing = () => page.getByRole('region', { name: 'Needs you', exact: true });
  const launch = async () => { app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); /* A window this wide shows the details panel beside the conversation, as design-smoke sets it: a runner's own window is narrower and hides the panel behind Details, which failed the 1.78.0 release candidate. */ await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960)); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForFunction(() => window.codingHub && document.querySelector('.tr-empty, .session-tile, .tr-new')); };
  // Trace's own Quit, waited for until its process is gone (lib/quit.cjs): one that does not go is stopped, tree and all, and the test fails.
  const quit = async () => { const running = app; app = null; await quitTrace(running); };
  const until = async (check, what, timeout = 30000) => { const end = Date.now() + timeout; let last; while (Date.now() < end) { last = await check(); if (last) return last; await sleep(150); } throw new Error(`Timed out: ${what}`); };
  const ok = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, `${request.action}: ${result.ok ? '' : result.error.message}`); return result.value; };
  const thread = () => page.locator('.bot-talk .chat-thread').textContent();
  const box = (name = 'Scout') => page.locator('.bot-talk').getByRole('textbox', { name: `Message to ${name}`, exact: true });
  const say = async (text, name) => { await until(() => box(name).isEnabled(), 'the message box takes a message'); await box(name).fill(text); await box(name).press('Enter'); };
  const chatState = async (botId) => (await ok({ action: 'bot-chat-list' })).find((chat) => chat.botId === botId) ?? null;
  const openBot = async (bot) => { await openView(page, 'Bots'); await page.locator(`.bot-roster [data-member="${bot.id}"]`).click(); await page.locator('.bot-talk').waitFor();
    assert.equal(await page.locator('.bot-roster [aria-current="true"]').getAttribute('data-member'), bot.id, 'the roster marks the bot shown'); };
  // capturePage, not page.screenshot (which times out here: design-smoke.cjs).
  const shoot = async (name) => { if (!process.env.CODING_HUB_BOT_CHAT_SCREENSHOTS) return; const capture = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await capture(); await sleep(400); await writeFile(path.join(process.env.CODING_HUB_BOT_CHAT_SCREENSHOTS, `bot-chat-${name}.png`), Buffer.from(await capture(), 'base64')); };
  try {
    await launch();
    const bot = (await ok({ action: 'bot-save', bot: chatBot('Scout') })).bots.find((item) => item.name === 'Scout');
    await openBot(bot);
    // Its intro leads the conversation, and nothing runs until a message is for it.
    await page.locator('.bot-talk .bot-lead').getByText('Ask Scout', { exact: true }).waitFor(); assert.equal(await chatState(bot.id), null);
    assert.equal(await page.getByRole('button', { name: 'Open chat', exact: true }).count(), 0);

    // A message from the page starts its chat (no tile, nothing in the saved workspace) and the reply streams in.
    await shoot('intro');
    await sleep(600); assert.equal(await page.locator('.bot-roster [aria-current="true"]').getAttribute('data-member'), bot.id, 'the roster still marks the bot shown');
    await say('hello there');
    // Shown at once, as the person's, while its chat starts; the box keeps the keyboard.
    // Before its chat runs: waited for as a condition (no fixed time), then checked against the host, whose chat is still starting or has only just started with no reply.
    await page.locator('.bot-talk .chat-message.user').getByText('hello there', { exact: true }).waitFor();
    assert.ok(!(await thread()).includes('Reply 1 to: hello there'), 'the message shows before any reply');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message to Scout');
    await page.locator('.bot-talk .chat-working').waitFor();
    await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'the reply');
    const first = (await botChatLog(log)).find((entry) => entry.type === 'start' && entry.mode === 'chat'); assert.equal(first.resumed, false); assert.equal(first.botPrompt, true); assert.equal(first.skill, true);
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'recv' && entry.text === 'hello there'));
    assert.equal(await page.locator('.session-tile').count(), 0);
    const saved = await page.evaluate(async () => (await window.codingHub.loadWorkspace()).value.workspace?.sessions.map((session) => session.id) ?? []); assert.ok(!saved.includes(bot.chatSessionId), 'the bot’s chat is in the saved workspace');
    assert.equal((await chatState(bot.id)).status, 'running');
    // Once, not again from the chat's own event; and nothing a channel has that a bot's chat has not.
    assert.equal(await page.locator('.bot-talk .chat-message.user').count(), 1);
    for (const name of ['Round Table: add agents', 'Side question', 'Permissions']) assert.equal(await page.locator('.bot-talk').getByLabel(name, { exact: true }).count(), 0, name);

    // Files of any kind: one on the disk goes by where it is, one pasted from nowhere is kept first; the box holds the words only.
    const report = path.join(root, 'Q3 totals.csv'); await writeFile(report, 'a,b'); const chooser = page.waitForEvent('filechooser');
    await page.locator('.bot-talk').getByRole('button', { name: 'Attach files', exact: true }).click(); await (await chooser).setFiles(report); await page.getByRole('button', { name: 'Remove Q3 totals.csv', exact: true }).waitFor();
    await box().evaluate((area) => { const data = new DataTransfer(); data.items.add(new File(['pasted words'], 'pasted.bin')); area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); });
    await page.getByRole('button', { name: 'Remove pasted.bin', exact: true }).waitFor(); const [here, kept] = await page.locator('.bot-talk .chat-composer .chat-files li').evaluateAll((items) => items.map((item) => item.title));
    assert.equal(await realpath(here), report); assert.equal(await readFile(kept, 'utf8'), 'pasted words'); assert.equal(await box().inputValue(), '');
    for (const name of ['Q3 totals.csv', 'pasted.bin']) await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click(); assert.equal(await page.locator('.bot-talk .chat-files').count(), 0);

    // Stop in its header: the reply stops, said as stopped by you.
    await say('slow job please');
    const stop = page.locator('.bot-main-head').getByRole('button', { name: 'Stop', exact: true }); await stop.waitFor(); await stop.click();
    await until(async () => (await thread()).includes('Stopped by you.'), 'the reply stopped by you');
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'interrupt'));
    await until(async () => !(await chatState(bot.id)).busy, 'the chat at rest');

    // An approval: in Needs you by the bot's name, then answered in the conversation.
    await say('approve this write');
    const allow = page.locator('.bot-talk').getByRole('button', { name: 'Allow', exact: true }); await allow.waitFor();
    await needing().getByText('Scout needs you', { exact: true }).waitFor();
    assert.equal((await chatState(bot.id)).waiting.message, 'Approve Write: notes.txt');
    await shoot('approval');
    // The window loads again: the chat ran on (the host's, not the window's), and its conversation and the approval still open come back.
    const before = (await chatState(bot.id)).runId; await page.reload(); await page.waitForFunction(() => window.codingHub && document.querySelector('.tr-empty, .session-tile, .tr-new'));
    await openBot(bot); assert.equal((await chatState(bot.id)).runId, before);
    await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'the conversation in the window that loaded again');
    await allow.waitFor(); assert.equal(await allow.count(), 1);
    await allow.click();
    await until(async () => (await thread()).includes('Wrote notes.txt.'), 'the approved write');
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'answer' && entry.allowed === true));
    await until(async () => (await needing().count()) === 0, 'Needs you cleared');

    // A routine that runs in its chat, while another page is shown: the host delivers it with no tile and no window's help, the
    // reply ends the run, and it is counted unread on its roster row until the bot is opened.
    const routine = (await ok({ action: 'bot-routine-save', botId: bot.id, routine: { name: 'Check', instruction: 'Look around.', trigger: { kind: 'schedule', cron: '0 7 * * 1-5', timezone: 'America/Los_Angeles' }, target: 'chat', paused: false } })).bots.find((item) => item.id === bot.id).routines[0];
    await page.locator('.bot-roster [data-member="team"]').click(); await page.locator('.bot-talk').waitFor({ state: 'detached' });
    await ok({ action: 'bot-run-now', botId: bot.id, routineId: routine.id });
    const run = await until(async () => (await ok({ action: 'bot-runs', botId: bot.id })).find((item) => item.routineId === routine.id && item.result === 'done'), 'the routine’s run in its chat', 60000);
    assert.equal(run.where, 'chat'); assert.match(run.summary, /Reply \d+ to: \[Routine "Check" · run by hand\]/);
    assert.equal(await page.locator('.session-tile').count(), 0);
    const row = page.locator(`.bot-roster [data-member="${bot.id}"]`); await row.locator('.bot-member-new').waitFor(); assert.match(await row.getAttribute('aria-label'), /, 1 new$/);
    await openBot(bot); await row.locator('.bot-member-new').waitFor({ state: 'detached' });
    await until(async () => (await thread()).includes('[Routine "Check" · run by hand]'), 'the routine’s message in the conversation');
    // Work: the run opens its message in the conversation.
    // A wide details panel shows all four parts at once and has no tabs (a CI window is wider than a desk one), so Work is chosen only where there is a tab for it.
    { const work = page.locator('.bot-desk').getByRole('tab', { name: 'Work' }); if (await work.isVisible()) await work.click(); }
    await page.locator('.bot-desk').getByRole('button', { name: 'Show in its chat, Check', exact: true }).first().click();
    await page.locator('.bot-talk .chat-message.user.bot-found').getByText('[Routine "Check" · run by hand]').waitFor();
    // Only the conversation scrolled to it: the page itself stayed where it was.
    assert.deepEqual(await page.evaluate(() => { const found = document.querySelector('.bot-talk .bot-found').getBoundingClientRect(); const thread = document.querySelector('.bot-talk .chat-thread').getBoundingClientRect(); const top = document.querySelector('.bot-page-top').getBoundingClientRect();
      return { pageMoved: top.top < 0 || [...document.querySelectorAll('.bots-panel, main, body, html')].some((node) => node.scrollTop > 0), inView: found.bottom > thread.top && found.top < thread.bottom }; }), { pageMoved: false, inView: true });
    await shoot('conversation');

    // A Codex bot beside it: a chat of its own (Codex's app server), in a thread of its own, while Scout's is still there.
    const profile = await page.evaluate(() => window.codingHub.accounts({ action: 'profile-create', provider: 'codex', name: 'Vera account' }));
    assert.ok(profile.ok);
    const vera = (await ok({ action: 'bot-save', profile: profile.value.id, bot: chatBot('Vera', 'codex') })).bots.find((item) => item.name === 'Vera');
    await openBot(vera); assert.ok(!(await thread()).includes('hello there'), 'another bot’s conversation is shown');
    await say('hello codex', 'Vera'); await until(async () => (await thread()).includes('Reply 1 to: hello codex'), 'the Codex bot’s reply');
    assert.equal(await page.locator('.session-tile').count(), 0);
    assert.ok((await botChatLog(log)).some((entry) => entry.home === path.join(root, 'storage', 'codex-profiles', profile.value.id)));
    await say('choose the theme', 'Vera');
    const popup = page.locator('.bot-talk .chat-question-popup');
    const asks = needing().getByText('Vera needs you', { exact: true }); await asks.waitFor();
    await page.locator('.bot-roster .bot-needs-bell').waitFor();
    await openView(page, 'Workspace'); await asks.waitFor();
    await openBot(vera);
    await popup.getByText('Dark', { exact: true }).click();
    assert.equal(await popup.getByRole('button', { name: 'Send answers' }).isDisabled(), true);
    await popup.getByPlaceholder('Type your answer').fill('Night');
    await shoot('questions');
    await popup.getByText('Later', { exact: true }).click();
    const inline = page.locator('.bot-talk .chat-thread .chat-questions.open');
    assert.equal(await inline.getByPlaceholder('Type your answer').inputValue(), 'Night');
    await inline.getByRole('button', { name: 'Send answers' }).click();
    const reply = await until(async () => (await botChatLog(log)).find((entry) => entry.type === 'question-answer'), 'Codex received the answers');
    assert.deepEqual(reply.answers, { theme: { answers: ['Dark'] }, name: { answers: ['Night'] } });
    await asks.waitFor({ state: 'detached' });
    await say('ask and keep working', 'Vera');
    await popup.getByText('Large', { exact: true }).click();
    await popup.getByRole('button', { name: 'Send answer', exact: true }).click();
    await until(async () => (await botChatLog(log)).some((entry) => entry.type === 'recv' && entry.text.includes('1. Large')), 'Codex received an answer after its turn ended');
    await say('approve commit', 'Vera');
    await allow.click();
    await until(async () => (await thread()).includes('Decision: accept'), 'one-time Codex approval');
    await openBot(bot); await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'Scout’s conversation again');

    // Idle: each stops by itself; the box still takes a message (which would start it again).
    await until(async () => (await ok({ action: 'bot-chat-list' })).every((chat) => chat.status === 'stopped'), 'the idle stop', 60000);
    assert.equal(await box().isEnabled(), true);

    // The same window keeps the old decision while a new process reuses request 0.
    await openBot(vera);
    await say('approve commit again', 'Vera');
    await needing().getByRole('button').click();
    await allow.waitFor();
    assert.equal(await allow.count(), 1);
    await page.locator('.bot-talk').getByRole('button', { name: 'Deny', exact: true }).click();
    await until(async () => (await thread()).includes('Decision: decline'), 'new Codex approval after idle restart');
    assert.ok((await thread()).includes('Decision: accept'));
    assert.deepEqual((await botChatLog(log)).filter((entry) => entry.type === 'codex-answer').map((entry) => entry.decision), ['accept', 'decline']);
    await until(async () => (await needing().count()) === 0, 'Codex approval cleared');

    // Trace restarts: the saved conversation shows while the chat is stopped, and a message resumes that conversation.
    await quit(); await launch(); await openBot(bot);
    await until(async () => (await thread()).includes('Reply 1 to: hello there'), 'the saved conversation after a restart');
    assert.equal(await chatState(bot.id), null); await shoot('stopped');
    await say('welcome back');
    await until(async () => (await thread()).includes('to: welcome back'), 'the reply after resuming');
    const starts = (await botChatLog(log)).filter((entry) => entry.type === 'start' && entry.mode === 'chat'); assert.equal(starts.at(-1).resumed, true); assert.equal(starts.at(-1).session, first.session);
    // The Codex bot's too: its saved conversation while stopped, and its thread resumed by a message.
    await openBot(vera); await until(async () => (await thread()).includes('Reply 1 to: hello codex'), 'the Codex bot’s saved conversation after a restart');
    await say('and again', 'Vera'); await until(async () => (await thread()).includes('to: and again'), 'the Codex bot’s reply after resuming');
    const threads = (await botChatLog(log)).filter((entry) => entry.type === 'thread'); assert.equal(threads.at(-1).method, 'thread/resume'); assert.equal(threads.at(-1).excludeTurns, true); assert.equal(threads.at(-1).thread, threads[0].thread);
    assert.deepEqual(errors, []);
    await quit();
    console.log('PASS: a bot’s chat on the Bots page with no tile (started by a message shown at once, streamed reply, Stop as stopped by you, an approval in Needs you that comes back in a reloaded window and is answered in the conversation, a routine delivered by the host and counted unread, Work showing its message, a Codex bot’s chat beside it, the idle stop, and after a restart each saved conversation and a resumed reply).');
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
