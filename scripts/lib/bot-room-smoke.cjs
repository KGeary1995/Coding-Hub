// The desktop smoke's Team room part (docs/bots.md, section 23), run by scripts/desktop-smoke.cjs after the bot-chat part:
// a team's room on the Bots page against the stand-in Claude Code (scripts/fixtures/bot-chat-cli.cjs), in a Trace of its
// own. A bot named with its chip answers (the host starts its chat, with no tile; its work block shows the turn as it goes
// and then its result), Stop stops a turn as stopped by you, the lead hands a request to a teammate (the stand-in ends its
// reply with a `Handoff: <name>: <job>` line) and the hand-off line and the result appear, a request to a busy bot waits
// with the room's note and then runs, the turn shows folded in the bot's own chat, a result that arrives while another
// bot is shown is counted unread on the room's row, a message with no lead offers each bot, and Work names a room run.
// Pictures of it when asked for: CODING_HUB_BOT_ROOM_SCREENSHOTS=<folder>.
const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView } = require('./navigate.cjs');
const { removeFolder } = require('./cleanup.cjs');
const { NO_DRIVE } = require('./no-drive.cjs');
const { botChatClis, botChatLog, chatBot } = require('./bot-chat-fixture.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

async function botRoomSmoke() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'coding-hub-bot-room-'))); const bin = path.join(root, 'bin'); const log = path.join(root, 'received.log');
  const project = path.join(root, 'App'); await botChatClis(bin); await mkdir(path.join(root, 'home')); await mkdir(project);
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: log, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_NO_CLI_UPDATES: '1',
    // A chat with nothing to do stops after 6 seconds here (source runs only): later room requests start their bot's chat again.
    CODING_HUB_TEST_BOT_CHAT_IDLE_MS: '6000' };
  env.USERPROFILE = env.HOME = path.join(root, 'home'); delete env.ELECTRON_RUN_AS_NODE; delete env.CODING_HUB_RUNNER;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + (env[pathKey] ?? '');
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..', '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app; let page; const errors = [];
  const launch = async () => { app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForFunction(() => window.codingHub && (document.querySelector('.tr-empty') || document.querySelector('.session-tile'))); };
  // Trace's own Quit (before-quit and its clean-up), waited for until its process is gone: app.close() never returns once the background runner is on.
  const quit = async () => { const pid = await app.evaluate(() => process.pid); app.process().removeAllListeners(); await app.evaluate(({ app: electron }) => { setTimeout(() => electron.quit(), 50); }).catch(() => {}); for (let i = 0; i < 300 && alive(pid); i++) await sleep(100); app = null; };
  const until = async (check, what, timeout = 30000) => { const end = Date.now() + timeout; let last; while (Date.now() < end) { last = await check(); if (last) return last; await sleep(150); } throw new Error(`Timed out: ${what}`); };
  const ok = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, `${request.action}: ${result.ok ? '' : result.error.message}`); return result.value; };
  const room = () => ok({ action: 'bot-room', directory: project });
  const works = async () => (await room()).messages.filter((message) => message.kind === 'work');
  const box = () => page.locator('.bot-room').getByRole('textbox', { name: 'Message to the team', exact: true });
  const say = async (text) => { await until(() => box().isEnabled(), 'the room’s message box takes a message'); await box().fill(text); await box().press('Enter'); };
  /** The work block of a bot's latest work in the room. */
  const block = (bot) => page.locator(`.bot-room [data-room-work="${bot.id}"]`).last();
  const stateOf = (bot) => block(bot).getAttribute('data-state');
  const openRoom = async () => { await openView(page, 'Bots'); await page.locator('.bot-roster [data-member="team"]').click(); await page.locator('.bot-room').waitFor(); };
  const openBot = async (bot) => { await openView(page, 'Bots'); await page.locator(`.bot-roster [data-member="${bot.id}"]`).click(); await page.locator('.bot-talk').waitFor(); };
  // capturePage, not page.screenshot (which times out here: design-smoke.cjs).
  const shoot = async (name) => { if (!process.env.CODING_HUB_BOT_ROOM_SCREENSHOTS) return; const capture = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await capture(); await sleep(400); await writeFile(path.join(process.env.CODING_HUB_BOT_ROOM_SCREENSHOTS, `bot-room-${name}.png`), Buffer.from(await capture(), 'base64')); };
  try {
    await launch();
    // A team of three in one project folder, Scout its lead. Each asks before it edits, with the stand-in as its agent.
    const made = {}; for (const [name, title] of [['Scout', 'Team lead'], ['Vera', 'Reviewer'], ['Tess', 'Tester']]) made[name] = (await ok({ action: 'bot-save', bot: { ...chatBot(name), title, folder: { kind: 'project', directory: project } } })).bots.find((item) => item.name === name);
    const { Scout: scout, Vera: vera, Tess: tess } = made;
    await ok({ action: 'bot-team-lead', directory: project, botId: scout.id });
    await openView(page, 'Bots'); await page.locator('.bot-teams').waitFor();
    // The roster's first row is the Team room, and it is what the page shows first: the conversation, with who answers in its heading.
    const first = page.locator('.bot-roster [data-member="team"]'); assert.equal(await first.getAttribute('aria-label'), 'Team room, 3 bots'); assert.equal(await first.getAttribute('aria-current'), 'true');
    await page.locator('.bot-room').waitFor();
    assert.equal(await page.locator('.bot-main-title p').textContent(), 'Ask for anything. Scout decides who does it, or you can name a bot.');
    assert.equal(await page.locator('.bot-room [role="log"]').getAttribute('aria-label'), 'Team room conversation');
    await page.locator('.bot-room-empty').waitFor(); assert.match(await page.locator('.bot-room-empty').textContent(), /^Nothing has been asked here yet\./);
    assert.deepEqual(await page.locator('.bot-room [aria-label="Ask the team"] button').allTextContents(), ['What needs me today?', 'Review the latest change', 'Run every check', 'Draft the release note']);
    await shoot('empty');

    // A bot named with its chip: its name goes to the front of the message, and the request goes straight to it. The host
    // starts its chat (no tile), its work block shows while it works, and then its result.
    await page.locator('.bot-room').getByRole('button', { name: 'Name Vera', exact: true }).click();
    assert.equal(await box().inputValue(), '@Vera '); await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message to the team'), 'the message box has the keyboard after a chip');
    await page.keyboard.type('check the docs'); await page.keyboard.press('Enter');
    await page.locator('.bot-room .chat-message.user').getByText('check the docs').waitFor(); assert.equal(await page.locator('.bot-room .bot-room-at').textContent(), '@Vera ');
    await block(vera).waitFor(); await until(async () => ['waiting', 'working'].includes(await stateOf(vera)), 'Vera’s work block while it works');
    await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).waitFor();
    // The box is empty again and still has the keyboard.
    assert.equal(await box().inputValue(), ''); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message to the team');
    await until(async () => (await stateOf(vera)) === 'done', 'Vera’s result in the room', 60000);
    assert.match(await block(vera).locator('.bot-room-result').textContent(), /^Reply 1 to: \[Team room · request [0-9a-f]{8}\]/);
    assert.equal(await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).count(), 0);
    assert.equal(await page.locator('.session-tile').count(), 0);
    // It went to Vera alone, with the person's words (no lead turn), in a chat the host started with the bot's own prompt.
    const got = (await botChatLog(log)).filter((entry) => entry.type === 'recv'); assert.equal(got.length, 1); assert.match(got[0].text, /^\[Team room · request [0-9a-f]{8}\]\s+The person asks you, in the team room:\s+check the docs/);
    assert.equal((await botChatLog(log)).filter((entry) => entry.type === 'start' && entry.mode === 'chat').length, 1); assert.equal((await botChatLog(log)).find((entry) => entry.type === 'start' && entry.mode === 'chat').botPrompt, true);
    const [done] = await works(); assert.equal(done.state, 'done'); assert.equal(done.botId, vera.id);
    await shoot('answered');

    // Stop: the turn's own steps show in its block as its chat has them (the stand-in's first words stream at once), and Stop ends it as stopped by you.
    await say('@Vera slow job please');
    await until(async () => (await stateOf(vera)) === 'working', 'Vera at work on the slow job');
    await block(vera).locator('.bot-room-steps').getByText('Working…').waitFor();
    await shoot('working');
    const stop = block(vera).getByRole('button', { name: 'Stop Vera', exact: true }); await stop.focus(); await page.keyboard.press('Enter');
    await until(async () => (await stateOf(vera)) === 'stopped', 'Vera’s work stopped');
    assert.equal(await block(vera).locator('.bot-room-reason').textContent(), 'Stopped by you.');
    assert.ok((await botChatLog(log)).some((entry) => entry.type === 'interrupt'), 'the stand-in was interrupted');
    // Stop left with its work: the keyboard is in the message box, not on the page.
    await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message to the team'), 'focus in the message box after Stop');
    assert.deepEqual((await room()).working, []);

    // No name: the lead decides. It hands the request to Tess (its reply ends with a Handoff line), the room says so in one
    // line, and Tess's result follows.
    await say('handoff Tess check the build');
    await page.locator('.bot-room .bot-room-line').getByText('Scout handed this to Tess', { exact: true }).waitFor({ timeout: 60000 });
    await until(async () => (await stateOf(tess)) === 'done', 'Tess’s result in the room', 60000);
    assert.equal(await stateOf(scout), 'done'); assert.match(await block(scout).locator('.bot-room-result').textContent(), /^Tess should take this\.$/);
    assert.match(await block(tess).locator('.bot-room-result').textContent(), /^Reply 1 to: \[Team room · request/); assert.match(await block(tess).locator('.bot-room-from').textContent(), /^Scout handed it on: check the build$/);
    const kinds = (await room()).messages.slice(-4).map((message) => message.kind); assert.deepEqual(kinds, ['person', 'work', 'handoff', 'work']);
    const handed = (await botChatLog(log)).filter((entry) => entry.type === 'recv').at(-1).text; assert.match(handed, /The person asks the team:\s+handoff Tess check the build/); assert.match(handed, /Scout, the team lead, handed you this request\./);
    assert.equal(await page.locator('.session-tile').count(), 0);
    await shoot('handed-on');

    // A busy bot: its second request waits (the room's note, and a waiting block), then runs when the first is done.
    await say('@Vera slow first'); await until(async () => (await stateOf(vera)) === 'working', 'Vera at work on the first');
    await say('@Vera then the second');
    await page.locator('.bot-room .bot-room-line').getByText('Vera is in the middle of “slow first”. It will do this as soon as that is done.', { exact: true }).waitFor();
    await until(async () => (await stateOf(vera)) === 'waiting', 'the second request waiting'); assert.equal(await block(vera).locator('.ui-badge').textContent(), 'Waiting');
    assert.equal(await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).count(), 1);
    await shoot('waiting');
    await until(async () => { const list = (await works()).filter((item) => item.botId === vera.id).slice(-2).map((item) => item.state); return list[0] === 'done' && list[1] === 'done'; }, 'the first done, then the second run', 90000);
    assert.equal(await stateOf(vera), 'done'); assert.match(await block(vera).locator('.bot-room-result').textContent(), /then the second/);

    // In Vera's own chat each room turn is folded into one line, which opens to all of it.
    await openBot(vera);
    const folds = page.locator('.bot-talk details.bot-room-turn'); await folds.first().waitFor(); assert.equal(await folds.count(), 4);
    assert.equal(await folds.first().locator('summary span').textContent(), 'Worked on a team room request'); assert.equal(await folds.first().evaluate((node) => node.open), false);
    assert.equal(await page.locator('.bot-talk .chat-user-text').filter({ hasText: 'The person asks you, in the team room' }).first().isVisible(), false, 'a room turn’s message is folded away');
    await folds.first().locator('summary').click(); await page.locator('.bot-talk .chat-user-text').filter({ hasText: 'check the docs' }).first().waitFor();
    await shoot('folded');
    // Work names the run as what it was, and shows its turn in the conversation.
    await page.locator('.bot-desk').getByRole('tab', { name: 'Work' }).click();
    await page.locator('.bot-desk').getByText('Team room request', { exact: true }).first().waitFor(); assert.equal(await page.locator('.bot-desk').getByText('A deleted routine', { exact: true }).count(), 0);

    // A result that arrives while another bot is shown: counted on the room's row, quieter than Needs you, until the room is opened.
    await ok({ action: 'bot-room-send', directory: project, text: '@Tess one more check' });
    await until(async () => (await works()).at(-1).state === 'done', 'Tess’s result while Vera is shown', 60000);
    const row = page.locator('.bot-roster [data-member="team"]'); await row.locator('.bot-member-new').waitFor(); assert.match(await row.getAttribute('aria-label'), /^Team room, 3 bots.*, 1 new$/);
    // Not counted as a reply in Tess's own chat: the room is where it shows.
    assert.equal(await page.locator(`.bot-roster [data-member="${tess.id}"] .bot-member-new`).count(), 0);
    await openRoom(); await row.locator('.bot-member-new').waitFor({ state: 'detached' });
    await page.locator('.bot-room .chat-message.user').getByText('one more check').waitFor();

    // No lead: the message is refused with what to do, each bot is offered for it, and one press sends it to that bot.
    await ok({ action: 'bot-team-lead', directory: project, botId: null });
    await until(async () => (await page.locator('.bot-main-title p').textContent()) === 'This team has no lead. Name the bot you want, or choose a team lead.', 'the heading says there is no lead');
    await say('is anyone there');
    await page.locator('.bot-room [role="alert"]').getByText('This team has no lead. Name the bot you want, or choose a team lead.', { exact: true }).waitFor();
    assert.equal(await box().inputValue(), 'is anyone there'); assert.equal(await page.locator('.bot-room').getByRole('button', { name: 'Choose a team lead', exact: true }).count(), 1);
    await shoot('no-lead');
    const before = (await room()).messages.length;
    await page.locator('.bot-room').getByRole('button', { name: 'Send it to Tess', exact: true }).click();
    await until(async () => (await room()).messages.length > before, 'the message sent to Tess');
    const sent = (await room()).messages.filter((message) => message.kind === 'person').at(-1); assert.equal(sent.text, '@Tess is anyone there'); assert.deepEqual(sent.to, [tess.id]);
    assert.equal(await box().inputValue(), ''); await page.locator('.bot-room .bot-room-nolead').waitFor({ state: 'detached' });
    await until(async () => (await works()).at(-1).state === 'done', 'Tess’s answer to the message nobody led', 60000);

    // A paused team: the box is off with the reason, and Resume the team is beside it.
    await ok({ action: 'bot-team-pause', directory: project, paused: true });
    await until(() => box().isDisabled(), 'the box off while the team is paused'); assert.equal(await box().getAttribute('placeholder'), 'The App team is paused. Resume the team to ask it.');
    await page.locator('.bot-room .bot-held').getByRole('button', { name: 'Resume the team', exact: true }).waitFor();
    await ok({ action: 'bot-team-pause', directory: project, paused: false }); await until(() => box().isEnabled(), 'the box on again');
    assert.deepEqual(errors, []);
    await quit();
    console.log('PASS: a team’s room on the Bots page (a bot named with its chip answers in a chat the host starts, its block showing the turn and then the result; Stop as stopped by you; the lead’s hand-off line and the teammate’s result; a busy bot’s request waiting and then run; each room turn folded in the bot’s own chat; Work naming the run; a result counted unread on the room’s row; a message with no lead sent on to a bot; a paused team).');
  } catch (error) {
    try { if (page) console.error('Team room page at failure:\n' + await page.evaluate(() => [...document.querySelectorAll('.bot-room, .bot-talk, [role="alert"]')].map((node) => node.textContent.trim().slice(-2500)).join('\n'))); } catch { /* Gone. */ }
    try { console.error('Stand-in log:', JSON.stringify(await botChatLog(log)).slice(-3000)); } catch { /* None. */ }
    throw error;
  } finally {
    if (app) await quit().catch(() => {});
    await removeFolder(root);
  }
}
module.exports = { botRoomSmoke };
if (require.main === module) botRoomSmoke().catch((error) => { console.error(error); process.exitCode = 1; });
