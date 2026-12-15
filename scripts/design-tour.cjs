// Screenshots Trace in use, view by view, for judging the design: a throwaway Git project, fixture CLIs in place of Claude
// Code and Codex (no real agent starts and no tokens are spent), an isolated profile and, by default, a temporary home.
// Usage: node scripts/design-tour.cjs <outDir> [--dev] [--only=usage,settings] [--size=1440x900] [--visible] [--real-usage]
//   --dev         load the window from a running Vite server (npx vite --host 127.0.0.1, with CODING_HUB_NO_HMR=1 so an
//                 edit elsewhere does not reload the page mid-tour) instead of dist/, so no build is needed between edits
//   --only        take only the shots whose name contains one of these words (setup still runs, so they show content)
//   --size        size of the page, so of every shot (default 1440x900); without it a short list is also taken at
//                 1100x800 (-1100)
//   --visible     leave the window on screen; by default it is moved off screen so it does not cover the person's work
//   --real-usage  keep the real home folder and the person's own Gemini CLI, so Usage, the status bar's plan limits,
//                 Session history's native conversations and Accounts read the
//                 person's own ~/.claude and ~/.codex (and GitHub sees the real gh login): the screenshots then contain
//                 personal data (projects, usage, account names). Without it the e-mail shown is the fixture's. The
//                 Terminal channel's two commands are then also added to the person's own shell history.
//   TOUR_DEBUG=1  print the whole error of a skipped scene, not just its first line, and take the window as it stood then
//                 (skip-<scene>.png)
// Shots (a view taller than the window is taken as -a, -b, … top to bottom, at most ten):
//   00-start (-1100, -contrast)  empty window, no project      01-workspace-idle   project opened, two channels not started
//   02-channels-running  Claude, Codex and a Terminal running  03-chat             Round Table chat: messages and an approval
//   04-tile-detail       detail row under a tile header        05-layout-single    one channel maximised
//   06/07/08-layout-columns/rows/grid                          09-needs-you        approval wait: the asking tile and the status bar
//   09-needs-you-other-page, -behind, -scrolled   a notice, drawn only while the asking tile is not on screen: on Changes,
//                        behind a maximised channel, and scrolled out of the grid's view (rows, a second channel asking)
//   10-needs-you-list    the Needs you list                    11-failed-channel   a channel whose CLI failed to start
//   11-failed-channel-other-page   its notice, on Tasks
//   12-close-question    Close on a running channel            13-menu-project … 16-menu-new-channel   the top-bar menus
//   17-command-menu, 18-command-menu-query                     19-changes          diff of a file, delivery column
//   20-files … 30-settings (then each section, 30-settings-agents … -data, and -search), 31-34-workflow-*, 35-ai-coaching, 36-verification-profiles, 38-help-topic
//   25-bots, 25-bots-bot  the Bots page: a team's overview with its lists, then a bot with its details (three bots saved through the bridge; none runs)
//   37-chat-commands (-query, -terminal, -grid)  a chat's slash commands under its message box (the Round Table chat, closed first)
//   then 02, 19, 21, 23, 25, 30 again with -1100 (unless --size) and -contrast (Higher contrast on)
const { realpath, mkdtemp, mkdir, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView, openSettings, addChannel, startTable, tileControl, arrange } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { TEST_HIDDEN } = require('./lib/no-drive.cjs');
const { makeProject, installFixtures } = require('./lib/tour-project.cjs');

const flags = process.argv.slice(3);
const flag = (name) => flags.find((value) => value === `--${name}` || value.startsWith(`--${name}=`))?.split('=')[1] ?? (flags.includes(`--${name}`) ? '' : undefined);
const only = flag('only')?.split(',').map((word) => word.trim().toLowerCase()).filter(Boolean) ?? [];
const [width, height] = (flag('size') ?? '1440x900').split('x').map(Number);
const realUsage = flag('real-usage') !== undefined;
/** Settings' sections (Agent setup's pages among them since 1.65), each shot as 30-settings-<part>. */
const SETTINGS_SECTIONS = [['agents', 'Agents'], ['accounts', 'Accounts'], ['memory', 'Memory and rules'], ['tools', 'Tools'], ['tasks', 'Tasks and checks'], ['devices', 'Phone and computers'], ['alerts', 'Alerts and budget'], ['appearance', 'Appearance and keyboard'], ['starting', 'Starting and quitting'], ['about', 'Updates and support'], ['data', 'Backup and data']];
/** The letters a long view's shots end in, top to bottom. */
const PARTS = 'abcdefghij';
const VIEWS =[['20-files', 'Files'], ['21-tasks', 'Tasks'], ['22-session-history', 'Session history'], ['23-usage', 'Usage'], ['24-projects', 'Projects'], ['25-bots', 'Bots'],
  ['26-shared-memory', 'Shared memory'], ['30-settings', 'Settings'], ['35-ai-coaching', 'AI coaching'], ['36-verification-profiles', 'Verification profiles']];

(async () => {
  const started = Date.now();
  const out = path.resolve(process.argv[2] ?? 'design-tour'); await mkdir(out, { recursive: true });
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hub-tour-')));
  const project = path.join(root, 'tour-project'); const bin = path.join(root, 'bin');
  const homes = { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') };
  const storage = path.join(root, 'storage');
  const env = { ...process.env, CODING_HUB_STORAGE_DIR: storage, CODING_HUB_TEST_HIDDEN: TEST_HIDDEN };
  delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
  // os.homedir() reads USERPROFILE on Windows and HOME elsewhere: with both in the temp folder, no account, e-mail address,
  // history or usage of the person's shows. --real-usage keeps them; the fixtures still write only to their own folders.
  // The tour has no Gemini CLI fixture, and the person's own agy is still on PATH: left alone it was run and asked for its
  // limits, so the status bar and Usage showed the person's real Gemini quota in every shot. As in the smoke tests
  // (lib/no-drive.cjs), it counts as not installed and its conversations are looked for in a folder that does not exist.
  if (!realUsage) { env.USERPROFILE = env.HOME = path.join(root, 'home'); env.CLAUDE_CONFIG_DIR = homes.claude; env.CODEX_HOME = homes.codex; env.GH_CONFIG_DIR = path.join(root, 'gh'); env.CODING_HUB_TEST_NO_GEMINI = '1'; env.CODING_HUB_GEMINI_HOME = path.join(root, 'no-gemini'); }
  /** What the app starts with. Called inside `try`, so the temporary folder is removed when any of this fails too. */
  const prepare = async () => {
    await makeProject(project); await installFixtures(bin, homes);
    // Signed in, as far as Accounts can tell: the fixture's auth status reads these markers.
    for (const home of Object.values(homes)) { await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'fixture-authenticated'), 'fixture-only'); }
    await mkdir(path.join(root, 'drive'), { recursive: true }); await mkdir(storage);
    // Trace's default Drive folder is G:\My Drive\Coding Hub: where it exists, the tour's memory notes and session summaries
    // would sync into the person's real Drive. A throwaway folder takes its place before the app starts.
    // guideSeen: the Getting started guide stands over the third tile's header (its Start) on a new profile, and every
    // scene from the channels on was skipped.
    await writeFile(path.join(storage, 'preferences.json'), JSON.stringify({ folderId: 'tour', driveDirectory: path.join(root, 'drive'), guideSeen: true, terminalFontSize: 13, terminalWebGL: false, automaticMemory: true, prices: [{ model: 'fixture-model', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }] }));
    // AppData too: PowerShell finds no AppData folder in a bare home and writes its history into the project instead.
    if (!realUsage) for (const folder of ['Roaming', 'Local']) await mkdir(path.join(env.HOME, 'AppData', folder), { recursive: true });
  };
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), ...(flag('dev') === undefined ? ['--production'] : [])];
  let app; let page; let shots = 0; let skips = 0;
  const wanted = (name) => !only.length || only.some((word) => name.toLowerCase().includes(word));
  /** A shot or any of its -a … -f parts. */
  const wantedAny = (name) => [name, ...[...PARTS].map((part) => `${name}-${part}`)].some(wanted);
  /**
   * Waits for the animations that end: a waiting or failed channel's frame blinks three times (1.2 s) and a notice slides
   * in, and a shot taken meanwhile showed the frame in its off phase. Endless ones (a spinner, the working dots) run on.
   */
  const settle = () => page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map((animation) => animation.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 2500))]).then(() => {}));
  const shot = async (name, force = false) => { if (!force && !wanted(name)) return; await page.waitForTimeout(400); await settle(); await page.screenshot({ path: path.join(out, `${name}.png`) }); shots++; console.log('shot', name); };
  /** One scene: a failure is reported and the tour goes on, with any menu or dialog it left open closed. */
  const scene = async (name, run) => {
    try { await run(); }
    catch (error) { skips++; console.log(`skip ${name}: ${String(error.message ?? error).split('\n')[0]}`); if (process.env.TOUR_DEBUG) { console.log(error.stack); await page.screenshot({ path: path.join(out, `skip-${name}.png`) }).catch(() => {}); } for (let i = 0; i < 2; i++) await page.keyboard.press('Escape').catch(() => {}); await page.mouse.move(1, 1).catch(() => {}); }
  };
  /** A scene that only takes pictures runs when one of its shots is wanted; scenes that set up later ones always run. */
  const view = (names, run) => [names].flat().some(wantedAny) ? scene([names].flat()[0], run) : Promise.resolve();
  const tile = (channel) => page.getByRole('article', { name: new RegExp(` channel ${channel}(,|$)`) });
  const typeIn = async (channel, ...lines) => { await tile(channel).getByRole('textbox', { name: 'Terminal input' }).focus(); for (const line of lines) { await page.keyboard.type(line); await page.keyboard.press('Enter'); await page.waitForTimeout(250); } };
  // xterm's own row layer (not a Trace class): terminal text has no accessible role.
  const terminalShows = (channel, text) => tile(channel).locator('.xterm-rows').filter({ hasText: text }).waitFor();
  /**
   * Makes the page exactly w × h. Windows takes the frame (16 × 39 px) out of the size asked for while the window is on
   * a screen, and stops doing so at the first resize off screen, so the same call gave a 1424 × 861 first shot and
   * 1440 × 900 ones after the 1100 pass. The size is corrected by what the page measures, until it matches.
   */
  const setSize = async (w, h) => {
    let outer = [w, h];
    for (let attempt = 0; attempt < 4; attempt++) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]), outer); await page.waitForTimeout(300);
      const inner = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
      if (inner[0] === w && inner[1] === h) break;
      outer = [outer[0] + w - inner[0], outer[1] + h - inner[1]];
    }
    await page.waitForTimeout(200);
  };
  /** The largest box in the window that scrolls: the page of a long view, or its main panel. Marked for scrolling. */
  const findScroller = () => page.evaluate(() => {
    for (const old of document.querySelectorAll('[data-tour-scroll]')) old.removeAttribute('data-tour-scroll');
    const boxes = [...document.querySelectorAll('body *')].filter((element) => { const style = getComputedStyle(element); return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 24 && element.clientHeight > 200 && element.checkVisibility() && !element.closest('.xterm, article[data-status]'); });
    const largest = boxes.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    // Only a box that really moves: some report more content than they let scroll.
    if (!largest) return null; largest.scrollTop = largest.scrollHeight; const reach = largest.scrollTop; largest.scrollTop = 0; if (reach < 24) return null;
    largest.setAttribute('data-tour-scroll', ''); return { client: largest.clientHeight, full: largest.clientHeight + reach };
  });
  /** A view in full: one shot if it fits, else -a, -b, … a screen apart (with a little overlap) to the bottom, at most ten. */
  const longShot = async (name) => {
    if (!wantedAny(name)) return;
    await page.waitForTimeout(600); const box = await findScroller();
    if (!box) { await shot(name, true); return; }
    const step = Math.round(box.client * 0.9); const needed = Math.ceil((box.full - box.client) / step) + 1; const parts = Math.min(PARTS.length, needed);
    if (needed > parts) console.log(`note ${name}: ${needed} screens tall; the part between the ${parts - 1}th screen and the last is not shown`);
    for (let part = 0; part < parts; part++) {
      await page.evaluate((top) => { const element = document.querySelector('[data-tour-scroll]'); if (element) element.scrollTop = top; }, part === parts - 1 ? box.full : part * step);
      await shot(`${name}-${PARTS[part]}`);
    }
    await page.evaluate(() => { const element = document.querySelector('[data-tour-scroll]'); if (element) element.scrollTop = 0; });
  };
  const open = async (name) => { await openView(page, name); await page.mouse.move(1, 1); };
  try {
    await prepare();
    app = await _electron.launch({ executablePath: require('electron'), args, env });
    page = await app.firstWindow(); page.setDefaultTimeout(10_000);
    if (flag('visible') === undefined) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(-30000, 0));
    await setSize(width, height);
    await page.getByRole('button', { name: 'Open project', exact: true }).waitFor({ timeout: 60_000 });
    await scene('00-start', async () => {
      await shot('00-start');
      if (flag('size') === undefined && wanted('00-start-1100')) { await setSize(1100, 800); await shot('00-start-1100'); await setSize(width, height); }
      if (wanted('00-start-contrast')) { await page.evaluate(() => { document.documentElement.dataset.contrast = 'high'; }); await shot('00-start-contrast'); await page.evaluate(() => { delete document.documentElement.dataset.contrast; }); }
    });
    // The tour's own project: the folder picker answers with it, as the smoke tests do.
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    await scene('01-workspace-idle', async () => { await page.getByRole('button', { name: 'Open project', exact: true }).click(); await tile(2).waitFor(); await shot('01-workspace-idle'); });

    await scene('channels', async () => {
      for (const channel of [1, 2]) await tile(channel).getByRole('button', { name: 'Start channel', exact: true }).click();
      await addChannel(page, 'Terminal');
      for (const channel of [1, 2]) await terminalShows(channel, 'READY');
      await typeIn(1, 'Add a check for an empty name to greet()', 'Then run the tests');
      await typeIn(2, 'Review src/greet.ts');
      // The shell prints its prompt after its profile loads; give it a moment before typing.
      await tile(3).getByRole('button', { name: 'Start channel', exact: true }).click(); await tile(3).getByRole('textbox', { name: 'Terminal input' }).waitFor({ timeout: 15_000 }); await page.waitForTimeout(2500);
      await typeIn(3, 'git log --oneline'); await terminalShows(3, 'Greeting library');
      await typeIn(3, 'git status --short'); await terminalShows(3, 'farewell.ts');
      await arrange(page, 'Grid'); await page.mouse.move(1, 1);
      await shot('02-channels-running');
    });

    await scene('03-chat', async () => {
      // A Round Table is the one + Channel entry that opens a chat: a Claude chat with Codex seated, both fixtures here.
      await startTable(page, 'Round Table');
      const chat = tile(4); const box = chat.getByPlaceholder(/^Message /);
      await box.fill('What does greet() return for an empty name?', { timeout: 30_000 }); await page.keyboard.press('Enter');
      await chat.getByText('You said:', { exact: false }).first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      // Since 1.29.0 the seats only discuss at first, and Trace declines an edit asked for meanwhile, so no approval is
      // asked for then. With Rounds at 0 there is no discussion: the driver starts at once and asks to write the file.
      await chat.locator('.table-rounds select').selectOption('0');
      await box.fill('write the answer to notes.txt'); await page.keyboard.press('Enter');
      await chat.getByRole('button', { name: 'Allow', exact: true }).first().waitFor({ timeout: 20_000 });
      // Maximised, so the conversation is readable rather than a quarter of the grid.
      await (await tileControl(tile(4), 'Isolate channel 4')).click(); await page.mouse.move(1, 1);
      await shot('03-chat');
      await chat.getByRole('button', { name: 'Allow', exact: true }).first().click();
      await (await tileControl(tile(4), 'Restore grid')).click(); await page.mouse.move(1, 1);
    });

    await scene('04-tile-detail', async () => { await (await tileControl(tile(1), 'Isolate channel 1')).waitFor(); await shot('04-tile-detail'); await page.mouse.move(1, 1); });
    await scene('layouts', async () => {
      await (await tileControl(tile(1), 'Isolate channel 1')).click(); await page.mouse.move(1, 1); await shot('05-layout-single');
      await (await tileControl(tile(1), 'Restore grid')).click(); await page.mouse.move(1, 1);
      for (const [name, label] of [['06-layout-columns', 'Columns'], ['07-layout-rows', 'Rows'], ['08-layout-grid', 'Grid']]) { await arrange(page, label); await page.mouse.move(1, 1); await shot(name); }
    });

    await scene('09-needs-you', async () => {
      await typeIn(2, 'need-approval');
      await page.getByRole('button', { name: /^Needs you · \d+$/ }).waitFor(); await page.mouse.move(1, 1);
      // The asking tile is on screen, so no notice is drawn: its strip, its badge and Answer say it, and the status bar.
      const notice = page.locator('.tr-toast.waiting');
      await tile(2).locator('.session-attention').waitFor(); await page.waitForFunction(() => !document.querySelector('.tr-toast.waiting'));
      await shot('09-needs-you');
      // Its notice is drawn while that tile is not on screen: on another page, and behind a maximised channel.
      if (wanted('09-needs-you-other-page')) { await open('Changes'); await notice.waitFor(); await page.getByRole('button', { name: /^src\/greet\.ts, .+, Not included$/ }).waitFor(); await page.locator('[aria-label="Git diff"] .diff-line').first().waitFor(); await shot('09-needs-you-other-page'); await open('Workspace'); await page.waitForFunction(() => !document.querySelector('.tr-toast.waiting')); }
      if (wanted('09-needs-you-behind')) {
        await (await tileControl(tile(1), 'Isolate channel 1')).click(); await page.mouse.move(1, 1); await notice.waitFor(); await shot('09-needs-you-behind');
        await (await tileControl(tile(1), 'Restore grid')).click(); await page.mouse.move(1, 1); await page.waitForFunction(() => !document.querySelector('.tr-toast.waiting'));
      }
      await page.getByRole('button', { name: /^Needs you · \d+$/ }).click(); await page.getByRole('dialog', { name: 'Needs you' }).waitFor();
      await shot('10-needs-you-list'); await page.keyboard.press('Escape');
      // And scrolled out of its grid's view. Four rows are taller than the window: the first row asks too, and with the
      // grid at its end that channel has a notice (in a short window the second row is cut as well, and has one too).
      // Answer on it brings the tile back, and the notices leave.
      if (wanted('09-needs-you-scrolled')) {
        await typeIn(1, 'need-approval'); await tile(1).locator('.session-attention').waitFor(); await page.waitForFunction(() => !document.querySelector('.tr-toast.waiting'));
        await arrange(page, 'Rows'); await page.mouse.move(1, 1);
        await page.locator('.session-grid-container').evaluate((grid) => { grid.scrollTop = grid.scrollHeight; }); await notice.filter({ hasText: 'CH1 needs approval' }).waitFor(); await shot('09-needs-you-scrolled');
        await page.getByRole('button', { name: 'Answer CH1 in its terminal', exact: true }).click(); await page.waitForFunction(() => !document.querySelector('.tr-toast.waiting'));
        await page.keyboard.type('y'); await page.keyboard.press('Enter'); await tile(1).locator('.session-attention').waitFor({ state: 'detached' });
        await arrange(page, 'Grid'); await page.mouse.move(1, 1);
      }
      await tile(2).getByRole('button', { name: 'Answer in terminal', exact: true }).click(); await page.keyboard.type('y'); await page.keyboard.press('Enter');
    });
    await scene('11-failed-channel', async () => {
      await typeIn(1, 'fail-launch');
      // The failed tile is on screen: Retry is in its header, and no notice is drawn.
      const retry = tile(1).getByRole('button', { name: 'Retry', exact: true });
      await retry.waitFor({ timeout: 15_000 }); await page.mouse.move(1, 1); await page.locator('.tr-toast.failed').waitFor({ state: 'detached' });
      await shot('11-failed-channel');
      // On another page the failure is a notice, and its Retry starts the channel again.
      if (wanted('11-failed-channel-other-page')) { await open('Tasks'); await page.locator('.tr-toast.failed').waitFor(); await shot('11-failed-channel-other-page'); await page.getByRole('button', { name: 'Retry CH1', exact: true }).click(); }
      else await retry.click();
      await terminalShows(1, 'READY');
      await typeIn(1, 'Run the tests again');
    });
    await scene('12-close-question', async () => {
      await (await tileControl(tile(3), 'Close channel 3')).click();
      await tile(3).getByRole('group', { name: /^Stop .* and close channel 3\?$/ }).waitFor();
      await shot('12-close-question');
      await tile(3).getByRole('button', { name: 'Keep', exact: true }).click(); await page.mouse.move(1, 1);
    });

    for (const [name, menu] of [['13-menu-project', 'Project tour-project'], ['14-menu-activity', 'Activity views'], ['16-menu-new-channel', 'New channel']])
      await view(name, async () => { await page.getByRole('button', { name: menu, exact: true }).click(); await page.getByRole('menu').waitFor(); await shot(name); await page.keyboard.press('Escape'); });
    await view(['17-command-menu', '18-command-menu-query'], async () => {
      await page.getByRole('button', { name: 'Search or run a command', exact: true }).click(); await page.getByRole('dialog', { name: 'Workspace commands' }).waitFor();
      await shot('17-command-menu');
      await page.getByLabel('Search commands', { exact: true }).fill('greet'); await page.getByRole('option').first().waitFor(); await page.waitForTimeout(800);
      await shot('18-command-menu-query'); await page.keyboard.press('Escape');
    });

    await view('19-changes', async () => {
      await page.getByRole('button', { name: 'Changes', exact: true }).click();
      await page.getByRole('button', { name: /^src\/greet\.ts, .+, Not included$/ }).click();
      await page.getByLabel('Git diff', { exact: true }).getByText('trimmed', { exact: false }).first().waitFor();
      await longShot('19-changes');
    });
    // Content for the views that follow, made through the interface: two tasks, a handoff note and a prompt example.
    await scene('content', async () => {
      await open('Tasks');
      for (const [title, details] of [['Trim names before greeting', 'greet(" ada ") should say "Hello, Ada!". Add a test.'], ['Document farewell()', 'Add it to the README with an example.']]) {
        await page.getByRole('button', { name: 'New task', exact: true }).click();
        await page.getByLabel('Task title', { exact: true }).fill(title); await page.getByLabel('Task details', { exact: true }).fill(details);
        await page.getByRole('button', { name: 'Save to To do', exact: true }).click(); await page.getByText(title, { exact: true }).first().waitFor();
      }
      await open('Shared memory'); await page.getByText('Automatic memory key for this project', { exact: false }).waitFor();
      await page.getByLabel('Title', { exact: true }).fill('Greeting edge cases'); await page.getByLabel('Notes', { exact: true }).fill('Empty and padded names are handled in greet(); the README example still needs farewell().');
      await page.getByRole('button', { name: 'Save handoff', exact: true }).click(); await page.getByRole('heading', { name: 'Greeting edge cases', exact: true }).waitFor();
      // Bots for the Bots page: two in this project (one team) and one in a folder of its own. Saved, never run.
      await page.evaluate(async (folder) => {
        const ask = async (request) => { const result = await window.codingHub.workbench(request); if (!result.ok) throw new Error(result.error.message); return result.value; };
        const bot = (name, title, kind, engine, color, instructions) => ({ name, title, avatar: { kind: 'initial', color }, engine: { engine, model: '' }, folder: kind === 'own' ? { kind } : { kind, directory: folder }, instructions, facts: [], skills: [{ name: 'Read check results', description: 'Find the first step that failed and quote the failing line', instructions: 'Read the log from the top.' }], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 8, minutesPerRun: 15 } });
        const made = await ask({ action: 'bot-save', bot: bot('Scout', 'Team lead', 'project', 'claude', '#4f8cff', 'You lead this team. Each morning, look over the project and tell me what needs me.\nKeep it short.') });
        await ask({ action: 'bot-save', bot: bot('Vera', 'Reviewer', 'project', 'codex', '#3aa7c9', 'Review every pull request before I see it.\nReport only what you traced in the code, most serious first.') });
        await ask({ action: 'bot-save', bot: bot('Quill', 'Writer', 'own', 'claude', '#7c5cff', 'Write for someone who does not read code.') });
        for (const [name, cron] of [['Morning briefing', '0 7 * * 1-5'], ['Weekly tidy-up', '0 8 * * 1']]) await ask({ action: 'bot-routine-save', botId: made.bots[0].id, routine: { name, instruction: 'Look and report.', trigger: { kind: 'schedule', cron, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, target: 'chat', paused: false } });
      }, project);
      await open('AI coaching');
      await page.getByLabel('Prompt wording', { exact: true }).fill('Fix greet() so it trims names, and add a test'); await page.getByLabel('Prompt outcome notes', { exact: true }).fill('Done in one turn');
      await page.getByRole('button', { name: 'Save prompt example', exact: true }).click();
    });
    for (const [name, label] of VIEWS) await view(name, async () => {
      await open(label);
      if (label === 'Files') { await page.getByRole('treeitem', { name: 'Folder src', exact: true }).click(); await page.getByRole('treeitem', { name: 'File src/greet.ts', exact: true }).click(); await page.getByLabel('File contents', { exact: true }).getByText('trimmed', { exact: false }).first().waitFor(); }
      if (label === 'Session history') {
        const runs = page.getByRole('list', { name: 'Recorded CLI runs' });
        // The refreshed list can put a newer run above the others: wait for it, so the pointer is not left on another run.
        await page.getByRole('button', { name: 'Refresh history', exact: true }).click(); await page.waitForTimeout(600);
        await runs.getByRole('button').filter({ hasNotText: 'Working' }).first().click(); await page.getByLabel('Saved terminal output', { exact: true }).waitFor();
        // A click on a run below the fold scrolls the box that clips the list, which a person cannot do: put it back.
        await runs.evaluate((list) => { for (let box = list; box; box = box.parentElement) if (getComputedStyle(box).overflowY === 'hidden') box.scrollTop = 0; }); await page.mouse.move(1, 1);
      }
      if (label === 'Usage') { await page.getByRole('button', { name: 'Refresh', exact: true }).first().click(); await page.waitForTimeout(1000); }
      if (label === 'Bots') await page.locator('.bot-member').nth(1).waitFor();
      await longShot(name);
      // A bot of the team: its job, facts and Open chat in the middle, its details beside it (over the page, from Details, in a narrow window).
      if (label === 'Bots') { await page.locator('.bot-member').nth(1).click(); await page.mouse.move(1, 1); await shot(name + '-bot'); await page.locator('.bot-member').first().click(); }
      // Settings shows one section at a time: each section, and a search, follow 30-settings.
      if (label === 'Settings') {
        for (const [part, section] of SETTINGS_SECTIONS) { await openSettings(page, section, false); await longShot(name + '-' + part); }
        await page.getByLabel('Find a setting', { exact: true }).fill('phone');
        // The pointer is moved off the list of sections: left on the section pressed last, it drew that one as hovered, which read as chosen.
        await page.mouse.move(1, 1); await shot(name + '-search'); await page.getByLabel('Find a setting', { exact: true }).fill('');
      }
    });
    // The Workflow center's tools in their homes (1.31): Failed runs in Session history, Search, Templates in Projects, Support in Settings.
    await view(['31-failed-runs', '32-search'], async () => {
      await open('Session history'); await page.getByRole('button', { name: 'Failed runs', exact: true }).click(); await page.getByRole('heading', { name: 'Failed runs', exact: true }).waitFor(); await longShot('31-failed-runs');
      await open('Search'); await page.getByRole('heading', { name: 'Search', exact: true }).waitFor(); await longShot('32-search');
    });
    await view('38-help-topic', async () => {
      await open('Help & AI guide');
      await page.getByLabel('Search help topics', { exact: true }).fill('model context protocol');
      await page.getByRole('heading', { name: 'Model Context Protocol (MCP)', exact: true }).waitFor();
      await longShot('38-help-topic');
    });

    // A chat's slash commands (CommandMenu.tsx): the Round Table chat closed to a chat of its own, the list for a lone /, then narrowed.
    await view(['37-chat-commands', '37-chat-commands-query', '37-chat-commands-terminal', '37-chat-commands-grid'], async () => {
      await open('Workspace'); const chat = tile(4); const box = chat.getByPlaceholder(/^Message /);
      await chat.getByRole('button', { name: 'Close the Round Table', exact: true }).click(); await chat.getByRole('button', { name: 'Close table', exact: true }).click(); await chat.locator('.table-bar').waitFor({ state: 'detached', timeout: 20_000 });
      await box.fill('/'); await chat.getByRole('listbox', { name: 'Commands' }).waitFor(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      await shot('37-chat-commands-grid');
      await (await tileControl(chat, 'Isolate channel 4')).click(); await box.focus(); await page.mouse.move(1, 1); await shot('37-chat-commands');
      await box.fill('/co'); await chat.getByRole('option', { name: /\/compact/ }).waitFor(); await shot('37-chat-commands-query');
      // A terminal-only one: greyed, and Enter on it says why instead of writing it.
      await box.fill('/fo'); await chat.getByRole('option', { name: /\/focus/ }).waitFor(); await page.keyboard.press('Enter'); await chat.getByText('works only in', { exact: false }).waitFor(); await shot('37-chat-commands-terminal');
      await box.fill(''); await (await tileControl(chat, 'Restore grid')).click(); await page.mouse.move(1, 1);
    });

    // The short list again: at the narrower common size, then with Higher contrast switched on in Settings.
    const SHORT = ['02-channels-running', '19-changes', '21-tasks', '23-usage', '30-settings'];
    const again = async (suffix) => {
      await view(`02-channels-running-${suffix}`, async () => { await open('Workspace'); await shot(`02-channels-running-${suffix}`); });
      await view(`19-changes-${suffix}`, async () => { await open('Changes'); await page.getByRole('button', { name: /^src\/greet\.ts, .+, Not included$/ }).click(); await shot(`19-changes-${suffix}`); });
      for (const [name, label] of [['21-tasks', 'Tasks'], ['23-usage', 'Usage'], ['25-bots', 'Bots'], ['30-settings', 'Settings']]) await view(`${name}-${suffix}`, async () => { await open(label); await shot(`${name}-${suffix}`); });
    };
    if (flag('size') === undefined && SHORT.some((name) => wanted(`${name}-1100`))) { await scene('1100', async () => { await setSize(1100, 800); await again('1100'); }); await scene('size', () => setSize(width, height)); }
    if (SHORT.some((name) => wanted(`${name}-contrast`))) await scene('contrast', async () => {
      await open('Settings'); await openSettings(page, 'Appearance and keyboard', false); const contrast = page.getByRole('switch', { name: 'Higher contrast', exact: true });
      await contrast.check(); await page.waitForFunction(() => document.documentElement.dataset.contrast === 'high');
      await again('contrast'); await open('Settings'); await openSettings(page, 'Appearance and keyboard', false); await page.getByRole('switch', { name: 'Higher contrast', exact: true }).uncheck();
    });
  } finally {
    await app?.close().catch(() => {});
    await removeFolder(root);
    console.log(`done: ${shots} shots, ${skips} skipped scenes, ${Math.round((Date.now() - started) / 1000)} s`);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
