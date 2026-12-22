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
const { quitTrace } = require('./quit.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --resize exercises Windows full screen and restore with a full room, independent of the regular desktop suite.
// Standalone: node scripts/lib/bot-room-smoke.cjs --approvals checks individual and shared approvals across three panels and an idle restart.
async function botRoomSmoke({ restart = false, approvals = restart, resize = false, capacity = false, leadFiles = false } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'coding-hub-bot-room-'))); const bin = path.join(root, 'bin'); const log = path.join(root, 'received.log');
  const project = path.join(root, 'App'); await botChatClis(bin); await mkdir(path.join(root, 'home')); await mkdir(project);
  const git = (...args) => require('node:child_process').execFileSync('git', ['-C', project, ...args], { windowsHide: true, stdio: 'pipe' });
  git('init'); await writeFile(path.join(project, 'README.md'), 'Fixture evidence\n'); git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'fixture');
  const env = { ...process.env, ...NO_DRIVE, BOT_CHAT_LOG: log, CODING_HUB_STORAGE_DIR: path.join(root, 'storage'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_NO_CLI_UPDATES: '1',
    // No chat stops for being idle while this runs (10 minutes): an idle stop would otherwise fall anywhere among the requests
    // sent here. A room request starting a stopped chat is the first one below; one starting it again after its idle stop is
    // room-chats.test.ts's, and the idle stop itself in a running Trace is the bot-chat part's.
    CODING_HUB_TEST_BOT_CHAT_IDLE_MS: approvals ? '6000' : '600000' };
  env.USERPROFILE = env.HOME = path.join(root, 'home'); delete env.ELECTRON_RUN_AS_NODE; delete env.CODING_HUB_RUNNER;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + (env[pathKey] ?? '');
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..', '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app; let page; const errors = [];
  const launch = async () => { app = await _electron.launch({ executablePath: require('electron'), args, env }); page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', (error) => errors.push(error.stack ?? String(error))); await page.waitForFunction(() => window.codingHub && (document.querySelector('.tr-empty') || document.querySelector('.session-tile'))); };
  // Trace's own Quit, waited for until its process is gone (lib/quit.cjs): one that does not go is stopped, tree and all, and the test fails.
  const quit = async () => { const running = app; app = null; await quitTrace(running); };
  const until = async (check, what, timeout = 30000) => { const end = Date.now() + timeout; let last; while (Date.now() < end) { last = await check(); if (last) return last; await sleep(150); } throw new Error(`Timed out: ${what}`); };
  const ok = async (request) => { const result = await page.evaluate((value) => window.codingHub.workbench(value), request); assert.ok(result.ok, `${request.action}: ${result.ok ? '' : result.error.message}`); return result.value; };
  const room = () => ok({ action: 'bot-room', directory: project });
  /** Lets the stand-in answer the message that carries `hold:<token>` (it waits for this file: fixtures/bot-chat-cli.cjs), so nothing here depends on how long a reply takes. */
  const release = (token) => writeFile(path.join(root, `release-${token}`), '');
  /** The room's replies not read yet, as its roster row says them (", 2 new"; none: 0). */
  const unread = async () => Number(/, (\d+) new$/.exec(await page.locator('.bot-roster [data-member="team"]').getAttribute('aria-label') ?? '')?.[1] ?? 0);
  /** The details' Work part, at any width: Details opens them where they are not beside the page, and Work is a tab only where the panel is too narrow to show its four parts at once. */
  const showWork = async () => { const details = page.locator('[data-bot-details]'); if (await details.isVisible() && (await details.getAttribute('aria-expanded')) !== 'true') await details.click(); const tab = page.locator('.bot-desk').getByRole('tab', { name: 'Work' }); if (await tab.isVisible()) await tab.click(); };
  const works = async () => (await room()).messages.filter((message) => message.kind === 'work');
  const box = () => page.locator('.bot-room').getByRole('textbox', { name: 'Message to the team', exact: true });
  const say = async (text) => { await until(() => box().isEnabled(), 'the room’s message box takes a message'); await box().fill(text); await until(() => page.locator('.bot-room .chat-icon.send').isEnabled(), 'the room is ready to send'); await box().press('Enter'); };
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
    // A size of its own, as design-smoke sets one (the details beside the page), and Trace in front: unread goes by whether the person can see the room.
    await app.evaluate(({ BrowserWindow }, hidden) => { const win = BrowserWindow.getAllWindows()[0]; if (win.isMaximized()) win.unmaximize(); win.setSize(1440, 960); if (!hidden) { win.show(); win.focus(); win.webContents.focus(); } }, env.CODING_HUB_TEST_HIDDEN === '1');
    // A team of three in one project folder, Scout its lead. Each asks before it edits, with the stand-in as its agent.
    const made = {}; for (const [name, title] of [['Scout', 'Team lead'], ['Vera', 'Reviewer'], ['Tess', 'Tester']]) made[name] = (await ok({ action: 'bot-save', bot: { ...chatBot(name, leadFiles || (approvals && name !== 'Scout') ? 'codex' : 'claude'), ...(leadFiles ? { permissions: 'edits', routineLevel: 'edits' } : {}), title, folder: { kind: 'project', directory: project } } })).bots.find((item) => item.name === name);
    const { Scout: scout, Vera: vera, Tess: tess } = made;
    await ok({ action: 'bot-team-lead', directory: project, botId: scout.id });
    if (capacity) {
      // Hold eight actual chat processes open, then prove a ninth waits and gets its message exactly once.
      for (const name of ['Quill', 'Ada', 'Bea', 'Cal', 'Dee', 'Rhea']) {
        await ok({ action: 'bot-save', bot: { ...chatBot(name, 'claude'), folder: { kind: 'project', directory: project } } });
      }
      await writeFile(log, '');
      const received = async () => (await botChatLog(log)).filter((entry) => entry.type === 'recv');
      await openRoom();
      await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
      const dashboard = page.getByRole('dialog', { name: 'Team dashboard' });
      await dashboard.getByRole('button', { name: 'Review and start' }).waitFor();
      await dashboard.getByLabel('Allow reviewed source edits').check();
      for (const provider of ['e2b', 'vercel']) {
        await dashboard.getByLabel('Workflow').selectOption(provider);
        await dashboard.getByText('Each attempt may cost money.', { exact: false }).waitFor();
        assert.equal(await dashboard.getByLabel('Allow sandbox network access').isChecked(), false);
      }
      await dashboard.getByLabel('Workflow').selectOption('docker');
      assert.equal(await dashboard.getByLabel('Repair attempts').inputValue(), '0');
      assert.equal(await dashboard.getByLabel('Allow sandbox network access', { exact: false }).isChecked(), false);
      await dashboard.getByText('Workflow profiles', { exact: false }).click();
      await dashboard.getByLabel('Profile name').fill('Checks');
      await dashboard.getByRole('button', { name: 'Save profile' }).click();
      const apply = dashboard.getByRole('button', { name: 'Apply', exact: true });
      await apply.waitFor();
      await dashboard.getByLabel('Allow sandbox network access', { exact: false }).check();
      await apply.click();
      assert.equal(await dashboard.getByLabel('Allow sandbox network access', { exact: false }).isChecked(), false);
      await dashboard.getByRole('button', { name: 'Runs', exact: true }).click();
      await dashboard.getByText('When you start another objective, the previous run appears here.').waitFor();
      await dashboard.getByRole('button', { name: 'Performance & updates' }).click();
      await dashboard.getByText('Recent freezes').waitFor();
      await dashboard.getByRole('button', { name: 'Close dashboard' }).click();
      await say('@Scout @Vera @Tess @Quill @Ada @Bea @Cal @Dee check the build (hold:capacity)');
      await until(async () => (await received()).length === 8, 'eight simultaneous chats', 60000);
      await say('@Rhea check the docs');
      await until(async () => (await works()).some((work) => work.state === 'waiting' && work.text?.includes('all 8 bots')), 'ninth chat queued');
      assert.equal((await works()).filter((work) => work.state === 'working').length, 8);
      assert.equal(new Set((await botChatLog(log)).filter((entry) => entry.type === 'start' && entry.mode === 'chat').map((entry) => entry.session)).size, 8);
      assert.equal((await received()).length, 8);
      await release('capacity');
      await until(async () => (await works()).filter((work) => work.state === 'done').length === 9, 'nine completed jobs', 60000);
      const messages = await received(); assert.equal(messages.length, 9); assert.match(messages.at(-1).text, /check the docs/);
      assert.deepEqual(errors, []); console.log('PASS: eight simultaneous bot chats and a ninth queued until a slot opens.'); return;
    }
    if (resize) {
      // A full room, with mixed notes and completed work. All data belongs to this temporary smoke profile.
      const { randomUUID } = require('node:crypto');
      const bots = Object.values(made);
      for (let i = bots.length; i < 18; i++) {
        const name = 'Reviewer ' + i;
        bots.push((await ok({ action: 'bot-save', bot: { ...chatBot(name), folder: { kind: 'project', directory: project } } })).bots.find((item) => item.name === name));
      }
      const team = (await ok({ action: 'bot-list' })).teams[0]; const messages = [];
      for (let i = 0; i < 250; i++) {
        const bot = bots[i % bots.length]; const at = new Date(Date.now() - (250 - i) * 1000).toISOString(); const request = randomUUID();
        const ask = 'Review change ' + i;
        messages.push({ id: request, kind: 'person', text: ask, ask, to: [bot.id], at });
        const text = '### Review ' + i + '\n\n' + '- **Evidence** from the project. See `example.ts` for the implementation and tests.\n'.repeat(9);
        messages.push({ id: randomUUID(), kind: 'work', at, endedAt: at, botId: bot.id, name: bot.name, request, runId: randomUUID(), sessionId: bot.chatSessionId, marker: '[Team room · request ' + randomUUID().slice(0, 8) + ']', text, state: 'done' });
      }
      const folder = path.join(env.CODING_HUB_STORAGE_DIR, 'bots', 'rooms'); await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, team.id + '.json'), JSON.stringify({ messages }));
      const started = Date.now(); await openRoom();
      await page.locator('.bot-room-result').getByText('Review 249', { exact: true }).waitFor();
      const load = Date.now() - started;
      const stats = await page.evaluate(() => {
        const container = document.querySelector('.bots-panel'); const thread = container.querySelector('.bot-room .chat-thread');
        const saved = container.style.cssText; const times = []; const widths = new Set();
        for (let i = 0; i < 30; i++) {
          const start = performance.now(); container.style.width = (590 + i % 15 * 56) + 'px';
          thread.scrollTop = thread.scrollHeight; widths.add(thread.clientWidth); times.push(performance.now() - start);
        }
        container.style.cssText = saved; thread.scrollTop = thread.scrollHeight;
        return { widths: widths.size, rows: thread.querySelectorAll('[data-room-item]').length, elements: thread.querySelectorAll('*').length, resizeMs: Math.round(times.reduce((sum, x) => sum + x, 0)), worstMs: Math.round(Math.max(...times)) };
      });
      console.log('Room measurements', JSON.stringify({ load, ...stats }));
      assert.ok(stats.rows < 100 && stats.widths > 1);
      for (const detached of [false, true]) {
        if (detached) {
          const popup = app.waitForEvent('window', { timeout: 12000 });
          await page.getByRole('button', { name: 'Pop out Bots' }).click();
          page = await popup; page.setDefaultTimeout(10000);
          page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
          await page.locator('.bot-room-result').getByText('Review 249', { exact: true }).waitFor();
          assert.equal(await box().inputValue(), 'Draft after resizing');
        }
        const browserWindow = await app.browserWindow(page);
        const initial = await page.evaluate(() => [innerWidth, innerHeight]);
        const thread = page.locator('.bot-room .chat-thread');
        const atEnd = () => thread.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop < 4);
        const resizeWindow = async (large, maximize = false) => {
          const start = Date.now();
          await browserWindow.evaluate((win, { large, maximize }) => {
            if (!maximize) win.setFullScreen(large);
            else if (large) win.maximize();
            else win.unmaximize();
          }, { large, maximize });
          await page.waitForFunction(([w, h, large]) => (innerWidth !== w || innerHeight !== h) === large, [...initial, large], { timeout: 12000 });
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          return Date.now() - start;
        };
        const transitions = [];
        for (let i = 0; i < 3; i++) {
          await resizeWindow(true); transitions.push(await resizeWindow(false));
          await until(atEnd, 'latest result stays in view after full screen', 1500);
        }
        console.log('Full screen to windowed (ms)', transitions);
        await resizeWindow(true, true); console.log('Resized from maximized (ms)', await resizeWindow(false, true));
        await until(atEnd, 'latest result stays in view after restore', 1500);
        await thread.evaluate((node) => { node.scrollTop = 0; });
        await thread.locator('.chat-latest').waitFor();
        await resizeWindow(true); await resizeWindow(false);
        assert.equal(await atEnd(), false, 'resizing leaves the reader in history');
        await page.getByRole('button', { name: 'Show earlier messages' }).click();
        await until(async () => await thread.locator('[data-room-item]').count() === stats.rows * 2, 'one more page');
        assert.ok(await thread.evaluate((node) => node.scrollTop > 0), 'older messages appear above the previous page');
        await thread.locator('.chat-latest').click();
        await until(async () => await thread.locator('[data-room-item]').count() === stats.rows, 'back to the latest page');
        await until(atEnd, 'latest after paging');
        await box().fill('Draft after resizing'); assert.equal(await box().inputValue(), 'Draft after resizing');
      }
      assert.deepEqual(errors, []); return;
    }
    await openView(page, 'Bots'); await page.locator('.bot-teams').waitFor();
    // The roster's first row is the Team room, and it is what the page shows first: the conversation, with who answers in its heading.
    const first = page.locator('.bot-roster [data-member="team"]'); assert.equal(await first.getAttribute('aria-label'), 'Team room, 3 bots'); assert.equal(await first.getAttribute('aria-current'), 'true');
    await page.locator('.bot-room').waitFor();
    assert.equal(await page.locator('.bot-main-title p').textContent(), 'Ask for anything. Scout decides who does it, or you can name a bot.');
    assert.equal(await page.locator('.bot-room [role="log"]').getAttribute('aria-label'), 'Team room conversation');
    await page.locator('.bot-room-empty').waitFor(); assert.match(await page.locator('.bot-room-empty').textContent(), /^Nothing has been asked here yet\./);
    assert.deepEqual(await page.locator('.bot-room [aria-label="Ask the team"] button').allTextContents(), ['What needs me today?', 'Review the latest change', 'Run every check', 'Draft the release note']);
    if (leadFiles) {
      // Only this fixture's native opt-in dialog. The pending CLI card must be answered by the host itself.
      await app.evaluate(({ dialog }) => {
        const original = dialog.showMessageBox;
        dialog.showMessageBox = (...args) => ['Team file requests', 'Team project checks'].includes(args.at(-1)?.title) ? Promise.resolve({ response: 0 }) : original.apply(dialog, args);
      });
      const data = await ok({ action: 'bot-team-files', directory: project, botId: scout.id, enabled: true });
      assert.equal(data.teams[0].fileReviewer, scout.id);
      assert.equal(data.teams[0].projectChecks, undefined);
      const checks = await ok({ action: 'bot-team-files', directory: project, botId: scout.id, enabled: true, checks: true });
      assert.equal(checks.teams[0].projectChecks, true);
      await say('handoff Tess verify file review');
      await until(async () => (await room()).messages.some((message) => message.kind === 'note' && message.text.includes('Scout approved Tess')), 'lead decision in the room', 60000);
      await until(async () => (await botChatLog(log)).some(line => line.type === 'recv' && line.text.includes('"operation":"files","result":"README.md"')), 'reviewed Git result reaches the delegated chat', 60000);
      const entries = await botChatLog(log);
      assert.deepEqual(entries.filter((line) => line.type === 'lead-review').map((line) => line.decision), ['APPROVE', 'APPROVE']);
      assert.equal(entries.filter(line => line.type === 'codex-answer').length, 1);
      await until(async () => (await botChatLog(log)).some((line) => line.type === 'codex-answer' && line.decision === 'accept'), 'one-time decision reaches the CLI');
      assert.deepEqual(errors, []); console.log('PASS: the team lead approved one edit and a separate read-only project check in the live bot chat.'); return;
    }
    if (restart) {
      await say('/panel @Vera @Tess Independent panel smoke panel shell check restart');
      const allow = (bot) => block(bot).getByRole('button', { name: 'Allow', exact: true });
      await allow(tess).waitFor(); await allow(vera).click();
      await until(async () => await stateOf(vera) === 'done', 'first report before restart');
      await quit(); await launch(); await openRoom();
      // Startup work may wait for the first 30-second routine tick after the workspace loads.
      await allow(tess).click({ timeout: 60000 });
      await until(async () => (await works()).at(-1)?.text === 'SUMMARY: both reports received', 'summary after restart');
      const rows = await works();
      assert.deepEqual(rows.filter((row) => row.botId === vera.id).map((row) => row.state), ['done']);
      assert.deepEqual(rows.filter((row) => row.botId === tess.id).map((row) => row.state), ['failed', 'done']);
      assert.equal(rows.length, 4); assert.deepEqual(errors, []);
      await quit(); console.log('PASS: across a full restart, one report retained, one retry at Ask and one summary.'); return;
    }
    if (approvals) {
      for (const round of [1, 2, 3]) {
        await say('/panel @Vera @Tess Independent panel smoke panel shell check ' + round);
        const allow = (where) => where.getByRole('button', { name: 'Allow', exact: true });
        await allow(block(vera)).waitFor(); await allow(block(tess)).waitFor();
        if (round === 3) {
          await page.getByRole('button', { name: 'Allow once for 2 reviewers' }).click();
        } else {
          await page.locator('.needs-you-cell').click();
          const dialog = page.getByRole('dialog', { name: 'Needs you' });
          const requests = dialog.getByRole('listitem');
          assert.equal(await requests.count(), 2);
          await requests.filter({ hasText: 'Vera needs you' }).getByRole('button', { name: 'Answer' }).click();
          await allow(page.locator('.bot-talk')).click();
          await openRoom();
          await allow(block(tess)).click();
        }
        await until(async () => {
          const rows = await works();
          return rows.length === round * 3 && rows.at(-1).text === 'SUMMARY: both reports received';
        }, 'two independent approvals and the lead summary');
        await page.locator('.needs-you-cell').waitFor({ state: 'detached' });
        if (round === 1) await until(async () => (await ok({ action: 'bot-chat-list' })).every((chat) => chat.status === 'stopped'), 'idle stop', 60000);
      }
      assert.deepEqual((await botChatLog(log)).filter((entry) => entry.type === 'codex-answer').map((entry) => entry.decision), Array(6).fill('accept'));
      assert.deepEqual(errors, []);
      await quit();
      console.log('PASS: two simultaneous approvals from Needs you and Team room, repeated after idle restart, then one shared approval for two reviewers, all three summaries received.');
      return;
    }
    await shoot('empty');

    // A bot named with its chip: its name goes to the front of the message, and the request goes straight to it. The host
    // starts its chat (no tile), its work block shows while it works, and then its result.
    await page.locator('.bot-room').getByRole('button', { name: 'Name Vera', exact: true }).click();
    assert.equal(await box().inputValue(), '@Vera '); await until(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message to the team'), 'the message box has the keyboard after a chip');
    await page.keyboard.type('check the docs (hold:one)'); await page.keyboard.press('Enter');
    await page.locator('.bot-room .chat-message.user').getByText('check the docs').waitFor(); assert.equal(await page.locator('.bot-room .bot-room-at').textContent(), '@Vera ');
    // Its reply waits for `release`, so the card is at work, with Stop, for as long as these checks take.
    await block(vera).waitFor(); await until(async () => (await stateOf(vera)) === 'working', 'Vera’s work block while it works', 60000);
    await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).waitFor();
    // The box is empty again and still has the keyboard.
    assert.equal(await box().inputValue(), ''); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message to the team');
    // Keep the active request and the next draft when moving the room to a window of its own.
    await box().fill('my draft');
    const detached = app.waitForEvent('window', { timeout: 12000 });
    await page.getByRole('button', { name: 'Pop out Bots' }).click();
    const popupPage = await detached; popupPage.setDefaultTimeout(10000);
    popupPage.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
    await page.locator('.app-shell[data-view="workspace"]').waitFor();
    assert.equal(await page.locator('.bots-panel').count(), 0);
    const draft = popupPage.locator('.bot-room textarea').first();
    assert.equal(await draft.inputValue(), 'my draft');
    await draft.fill('updated draft');
    if (process.env.CODING_HUB_BOT_ROOM_SCREENSHOTS) {
      await popupPage.evaluate(async () => { await document.fonts.ready; await Promise.allSettled(document.getAnimations().filter((item) => item instanceof CSSTransition).map((item) => item.finished)); });
      const shot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === 'about:blank').webContents.capturePage()).toPNG().toString('base64'));
      await writeFile(path.join(process.env.CODING_HUB_BOT_ROOM_SCREENSHOTS, 'room-window.png'), Buffer.from(shot, 'base64'));
    }
    await popupPage.getByRole('button', { name: 'Stop Vera', exact: true }).waitFor();
    assert.equal(await popupPage.evaluate(() => window.open('about:blank', '_blank') === null), true);
    assert.equal(await page.evaluate(() => window.open('about:blank', 'unrelated') === null), true);
    await openView(page, 'Bots');
    assert.equal(app.windows().length, 2);
    await page.locator('.app-shell[data-view="workspace"]').waitFor();
    await release('one');
    await popupPage.locator('.bot-room-result').first().waitFor();
    await popupPage.getByRole('button', { name: 'Dock in Trace' }).click();
    await box().waitFor(); assert.equal(await box().inputValue(), 'updated draft');
    await until(() => app.windows().length === 1, 'the Bots window docked');
    // The native close button also returns to the same room.
    const reopened = app.waitForEvent('window', { timeout: 12000 });
    await page.getByRole('button', { name: 'Pop out Bots' }).click();
    await (await reopened).locator('.bot-room textarea').first().waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === 'about:blank').close());
    await box().waitFor(); assert.equal(await box().inputValue(), 'updated draft'); await box().fill('');
    await until(() => app.windows().length === 1, 'the Bots window closed');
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
    // Never released: the reply cannot end by itself while Stop is found and pressed.
    await say('@Vera a long job please (hold:never)');
    await until(async () => (await stateOf(vera)) === 'working', 'Vera at work on the long job');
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
    // Tess's answer goes back to the lead by itself, which checks it (1.84.0): the lead's second card, after its first.
    const leads = async () => (await works()).filter((work) => work.botId === scout.id).slice(-2);
    await until(async () => { const [, check] = await leads(); return Boolean(check?.review) && check.state === 'done'; }, 'the lead’s check of Tess’s work', 60000);
    const [routed, checked] = await leads(); assert.equal(routed.state, 'done'); assert.equal(routed.text, 'Tess should take this.'); assert.equal(checked.review, (await works()).filter((work) => work.botId === tess.id).at(-1).id);
    assert.match(await block(scout).locator('.bot-room-result').textContent(), /^Reply \d+ to: \[Team room · request/);
    assert.match((await botChatLog(log)).filter((entry) => entry.type === 'recv').at(-1).text, /The person asked the team:\s+handoff Tess check the build[\s\S]+You handed this to Tess\. It has finished\./);
    assert.match(await block(tess).locator('.bot-room-result').textContent(), /^Reply 1 to: \[Team room · request/); assert.match(await block(tess).locator('.bot-room-from').textContent(), /^Scout handed it on: check the build$/);
    const kinds = (await room()).messages.slice(-5).map((message) => message.kind); assert.deepEqual(kinds, ['person', 'work', 'handoff', 'work', 'work']);
    const handed = (await botChatLog(log)).filter((entry) => entry.type === 'recv' && /handed you this request/.test(entry.text) && !/You handed this to Tess/.test(entry.text)).at(-1).text; assert.match(handed, /The person asks the team:\s+handoff Tess check the build/); assert.match(handed, /Scout, the team lead, handed you this request\./);
    assert.equal(await page.locator('.session-tile').count(), 0);
    await shoot('handed-on');

    // A busy bot: its second request waits (the room's note, and a waiting block), then runs when the first is done.
    await say('@Vera the first (hold:first)'); await until(async () => (await stateOf(vera)) === 'working', 'Vera at work on the first');
    await say('@Vera then the second');
    await page.locator('.bot-room .bot-room-line').getByText('Vera is in the middle of “the first (hold:first)”. It will do this as soon as that is done.', { exact: true }).waitFor().catch(async (error) => { console.log('DEBUG room', JSON.stringify((await room()).messages.slice(-8).map((m) => [m.kind, m.name ?? '', m.state ?? '', (m.text ?? '').slice(0, 140)])), 'box', JSON.stringify(await box().inputValue()), 'lines', JSON.stringify(await page.locator('.bot-room .bot-room-line').allTextContents())); throw error; });
    await until(async () => (await stateOf(vera)) === 'waiting', 'the second request waiting'); assert.equal(await block(vera).locator('.ui-badge').textContent(), 'Waiting');
    assert.equal(await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).count(), 1);
    await shoot('waiting');
    // A third waits behind it, and its card's Stop takes only that one off Vera's list: the first still runs, the second still waits.
    await say('@Vera and a third'); await until(async () => (await works()).filter((item) => item.botId === vera.id).slice(-3).map((item) => item.state).join() === 'working,waiting,waiting', 'three requests: one at work, two waiting');
    await block(vera).getByRole('button', { name: 'Stop Vera', exact: true }).click();
    await until(async () => (await works()).filter((item) => item.botId === vera.id).slice(-3).map((item) => item.state).join() === 'working,waiting,stopped', 'only the third taken off the list');
    await page.locator('.tr-toast, .tr-notice').getByText('Taken off Vera’s list: it will not start that.').first().waitFor();
    assert.ok(!(await botChatLog(log)).filter((entry) => entry.type === 'interrupt').at(1), 'no turn was interrupted by a waiting card’s Stop');
    await release('first');
    await until(async () => (await works()).filter((item) => item.botId === vera.id).slice(-3).map((item) => item.state).join() === 'done,done,stopped', 'the first done, then the second run', 90000);
    assert.match(await page.locator(`.bot-room [data-room-work="${vera.id}"][data-state="done"]`).last().locator('.bot-room-result').textContent(), /then the second/);

    // In Vera's own chat each room turn is folded into one line, which opens to all of it.
    await openBot(vera);
    // Four turns reached its chat (the request taken off its list while it waited never did).
    const folds = page.locator('.bot-talk details.bot-room-turn'); await folds.first().waitFor(); assert.equal(await folds.count(), 4);
    assert.equal(await folds.first().locator('summary span').textContent(), 'Worked on a team room request'); assert.equal(await folds.first().evaluate((node) => node.open), false);
    assert.equal(await page.locator('.bot-talk .chat-user-text').filter({ hasText: 'The person asks you, in the team room' }).first().isVisible(), false, 'a room turn’s message is folded away');
    await folds.first().locator('summary').click(); await page.locator('.bot-talk .chat-user-text').filter({ hasText: 'check the docs' }).first().waitFor();
    await shoot('folded');
    // Work names the run as what it was, and shows its turn in the conversation.
    await showWork();
    await page.locator('.bot-desk').getByText('Team room request', { exact: true }).first().waitFor(); assert.equal(await page.locator('.bot-desk').getByText('A deleted routine', { exact: true }).count(), 0);

    // A result that arrives while another bot is shown: counted on the room's row, quieter than Needs you, until the room is opened.
    // The count goes up by this one reply, whatever it was (a room left drawn while Trace was not in front keeps what it had).
    const before1 = await unread();
    await ok({ action: 'bot-room-send', directory: project, text: '@Tess one more check' });
    await until(async () => (await works()).at(-1).state === 'done', 'Tess’s result while Vera is shown', 60000);
    const row = page.locator('.bot-roster [data-member="team"]'); await until(async () => (await unread()) === before1 + 1, 'the room’s row counts the new result'); await row.locator('.bot-member-new').waitFor(); assert.match(await row.getAttribute('aria-label'), /^Team room, 3 bots.*, \d+ new$/);
    // Not counted as a reply in Tess's own chat: the room is where it shows.
    assert.equal(await page.locator(`.bot-roster [data-member="${tess.id}"] .bot-member-new`).count(), 0);
    // Opening the room reads them, when Trace is in front to be read; behind another window they stay counted (the rule the count goes by).
    await openRoom();
    if (await page.evaluate(() => document.hasFocus())) await row.locator('.bot-member-new').waitFor({ state: 'detached' }); else { await sleep(500); assert.equal(await unread(), before1 + 1, 'a room shown while Trace is not in front keeps its count'); console.log('NOTE: Trace’s window was not in front, so “opening the room reads its replies” was not checked; that it keeps its count there was.'); }
    await page.locator('.bot-room .chat-message.user').getByText('one more check').waitFor();

    // A person opts into a panel. Two separate chat turns return to the lead without a further prompt.
    const baseline = (await works()).length;
    await box().fill('@Vera @Tess Independent panel smoke');
    const panel = page.locator('.bot-room').getByRole('button', { name: 'Panel review', exact: true });
    await panel.click(); assert.equal(await box().inputValue(), '@Vera @Tess /panel Independent panel smoke');
    await panel.click(); assert.equal(await box().inputValue(), '@Vera @Tess Independent panel smoke');
    await panel.click(); await box().press('Enter');
    await until(async () => (await works()).at(-1)?.text === 'SUMMARY: both reports received', 'the lead received both panel reports');
    const reviews = (await works()).slice(baseline);
    assert.deepEqual(reviews.map((work) => work.botId), [vera.id, tess.id, scout.id]);
    assert.ok(reviews.every((work) => work.state === 'done' && work.request === reviews[0].request));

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
    console.log('PASS: a team’s room on the Bots page (a bot named with its chip answers in a chat the host starts, its block showing the turn and then the result; Stop as stopped by you; the lead’s hand-off line and the teammate’s result; a busy bot’s request waiting and then run, and a waiting card’s Stop taking only that request off its list; each room turn folded in the bot’s own chat; Work naming the run; a result counted unread on the room’s row; a message with no lead sent on to a bot; a paused team).');
  } catch (error) {
    try { if (page) console.error('Team room page at failure:\n' + await page.evaluate(() => [...document.querySelectorAll('.bot-room, .bot-talk, [role="alert"]')].map((node) => node.textContent.trim().slice(-2500)).join('\n') + `\nThe keyboard is on: ${document.activeElement?.outerHTML.slice(0, 300) ?? 'nothing'} (Trace in front: ${document.hasFocus()})`)); } catch { /* Gone. */ }
    try { console.error('Stand-in log:', JSON.stringify(await botChatLog(log)).slice(-3000)); } catch { /* None. */ }
    throw error;
  } finally {
    if (app) await quit().catch(() => {});
    await removeFolder(root);
  }
}
module.exports = { botRoomSmoke };
if (require.main === module) botRoomSmoke({ capacity: process.argv.includes('--capacity'), resize: process.argv.includes('--resize'), leadFiles: process.argv.includes('--lead-files'), restart: process.argv.includes('--restart'), approvals: process.argv.includes('--approvals') || undefined }).catch((error) => { console.error(error); process.exitCode = 1; });
