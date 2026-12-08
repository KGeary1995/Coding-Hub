// Screenshots every view of Trace across screen sizes and Windows display scales, and measures each one, for judging how
// the pages scale. The same stand-ins as the design tour: a throwaway Git project, fixture CLIs, an isolated profile and a
// temporary home (scripts/lib/tour-project.cjs), so none of the person's data shows.
// Usage: node scripts/scale-tour.cjs <outDir> [--scales=100,125,150,200] [--screens=1280x720,...] [--only=usage,grid] [--interface=125]
//   A screen is its size in physical pixels; at a display scale s the window's page is that size divided by s, in CSS
//   pixels, as on Windows. Each scale is one launch with Chromium's --force-device-scale-factor, so text is drawn at that
//   scale; a page narrower than 860 CSS px (Trace's minimum width) is left out.
//   --interface   Settings → Interface scale (80–125) applied on top, as a person would.
// Out: <outDir>/<scale>/<screen>-<view>.png and <outDir>/metrics.json: per shot, how far the view scrolls, how much of the
// page's width its content uses, the smallest text in CSS and physical pixels, and the primary buttons out of view.
const { realpath, mkdtemp, mkdir, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView, openSettings, addChannel, startTable, tileControl } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { TEST_HIDDEN } = require('./lib/no-drive.cjs');
const { makeProject, installFixtures } = require('./lib/tour-project.cjs');

const flags = process.argv.slice(3);
const flag = (name) => flags.find((value) => value.startsWith(`--${name}=`))?.split('=')[1];
const SCALES = (flag('scales') ?? '100,125,150,200').split(',').map(Number);
const SCREENS = (flag('screens') ?? '1280x720,1366x768,1920x1080,2560x1440,3840x2160').split(',').map((size) => size.split('x').map(Number));
const only = flag('only')?.split(',').map((word) => word.trim().toLowerCase()).filter(Boolean) ?? [];
const interfaceScale = Number(flag('interface') ?? 100);
const wanted = (name) => !only.length || only.some((word) => name.includes(word));
/** The views, by their navigation names; Settings' sections follow as settings-<part>. */
const VIEWS = [['changes', 'Changes'], ['tasks', 'Tasks'], ['projects', 'Projects'], ['usage', 'Usage'], ['history', 'Session history'], ['files', 'Files'], ['search', 'Search'],
  ['coaching', 'AI coaching'], ['verification', 'Verification profiles'], ['help', 'Help & AI guide'], ['settings', 'Settings']];
/** Settings' sections (Agent setup's pages among them since 1.65), and pages a step below one: [part, section, button that opens the page]. */
const SETTINGS = [['agents', 'Agents'], ['agent-claude', 'Agents', 'Claude Code settings'], ['accounts', 'Accounts'], ['memory', 'Memory and rules'], ['memory-notes', 'Memory and rules', 'Open shared memory notes'], ['tools', 'Tools'], ['tasks', 'Tasks and checks'],
  ['devices', 'Phone and computers'], ['alerts', 'Alerts and budget'], ['appearance', 'Appearance and keyboard'], ['starting', 'Starting and quitting'], ['about', 'Updates and support'], ['data', 'Backup and data']];

/** Measures the view as it stands: what scrolls, how wide its content is against its room, the smallest text, buttons out of view. */
function measure() {
  const main = document.querySelector('.main-shell'); const room = main.getBoundingClientRect(); const pad = parseFloat(getComputedStyle(main).paddingLeft) + parseFloat(getComputedStyle(main).paddingRight);
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const boxes = [...document.querySelectorAll('body *')].filter((element) => { const style = getComputedStyle(element); return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 4 && element.clientHeight > 120 && element.checkVisibility() && !element.closest('.xterm, .chat-thread, .chat-log'); });
  const scroll = boxes.map((box) => ({ box: (box.className || box.tagName).toString().split(' ').slice(0, 2).join('.'), hidden: box.scrollHeight - box.clientHeight, shown: box.clientHeight })).sort((a, b) => b.hidden - a.hidden).slice(0, 3);
  // The content's right edge: the furthest a drawn card, row or field reaches inside the main area.
  let right = room.left; for (const element of main.querySelectorAll('.ui-card, .storage-card, .ui-row, .ui-page-head, .ui-field, .ui-list, table, .session-tile')) { const box = element.getBoundingClientRect(); if (box.width > 1 && box.height > 1) right = Math.max(right, box.right); }
  const used = Math.round(((right - room.left) / (room.width)) * 100);
  let small = Infinity; const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) { const parent = node.parentElement; if (!node.textContent.trim() || !parent || parent.closest('.xterm, svg, [aria-hidden="true"]')) continue; const box = parent.getBoundingClientRect(); if (box.width < 1 || box.bottom < 0 || box.top > innerHeight) continue; small = Math.min(small, parseFloat(getComputedStyle(parent).fontSize)); }
  const bottom = document.querySelector('.app-statusbar')?.getBoundingClientRect().top ?? innerHeight;
  const below = [...document.querySelectorAll('.button.primary')].filter((button) => button.checkVisibility() && !button.closest('[role="menu"], dialog')).filter((button) => button.getBoundingClientRect().bottom > bottom + 1).map((button) => button.textContent.trim().slice(0, 40));
  const container = document.querySelector('.session-grid-container'); const grid = container?.querySelector('.session-grid');
  const tiles = grid ? { box: container.clientHeight, grid: grid.offsetHeight, tiles: [...grid.children].map((item) => Math.round(item.getBoundingClientRect().height)), ...(window.SCALE_DEBUG ? { style: grid.style.height, items: [...grid.children].map((item) => item.className.replace('react-grid-item', '').trim() + ' ' + item.style.transform + ' ' + item.style.height) } : {}) } : null;
  return { tiles, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, zoom, overflowX: document.documentElement.scrollWidth > innerWidth + 1, scroll, used, room: Math.round(room.width - pad), smallText: small, smallTextPhysical: +(small * devicePixelRatio * zoom).toFixed(1), primaryBelow: below };
}

(async () => {
  const started = Date.now(); const out = path.resolve(process.argv[2] ?? 'scale-tour'); await mkdir(out, { recursive: true });
  const all = {}; let shots = 0;
  for (const scale of SCALES) {
    const screens = SCREENS.map(([w, h]) => [w, h, Math.round(w / (scale / 100)), Math.round(h / (scale / 100))]).filter(([, , w]) => w >= 860);
    if (!screens.length) continue;
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hub-scale-')));
    const project = path.join(root, 'tour-project'); const bin = path.join(root, 'bin'); const homes = { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') }; const storage = path.join(root, 'storage');
    const env = { ...process.env, CODING_HUB_STORAGE_DIR: storage, CODING_HUB_TEST_HIDDEN: TEST_HIDDEN, USERPROFILE: path.join(root, 'home'), HOME: path.join(root, 'home'), CLAUDE_CONFIG_DIR: homes.claude, CODEX_HOME: homes.codex, GH_CONFIG_DIR: path.join(root, 'gh'), CODING_HUB_TEST_NO_GEMINI: '1', CODING_HUB_GEMINI_HOME: path.join(root, 'no-gemini') };
    delete env.ELECTRON_RUN_AS_NODE;
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'; env[pathKey] = bin + path.delimiter + env[pathKey];
    let app; let page;
    try {
      await makeProject(project); await installFixtures(bin, homes);
      for (const home of Object.values(homes)) { await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'fixture-authenticated'), 'fixture-only'); }
      await mkdir(path.join(root, 'drive'), { recursive: true }); await mkdir(storage); for (const folder of ['Roaming', 'Local']) await mkdir(path.join(env.HOME, 'AppData', folder), { recursive: true });
      await writeFile(path.join(storage, 'preferences.json'), JSON.stringify({ folderId: 'tour', driveDirectory: path.join(root, 'drive'), guideSeen: true, terminalFontSize: 13, terminalWebGL: false, automaticMemory: true, prices: [{ model: 'fixture-model', input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }] }));
      app = await _electron.launch({ executablePath: require('electron'), args: [`--force-device-scale-factor=${scale / 100}`, '--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'], env });
      page = await app.firstWindow(); page.setDefaultTimeout(15_000);
      // The window stays hidden (CODING_HUB_TEST_HIDDEN), where Chromium throttles its drawing: a ResizeObserver then ran late,
      // and a shot showed the channel grid laid out for the size before.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
      await page.getByRole('button', { name: 'Open project', exact: true }).waitFor({ timeout: 60_000 });
      if (interfaceScale !== 100) { await page.evaluate((value) => localStorage.setItem('coding-hub-display', JSON.stringify({ scale: value, density: 'comfortable', contrast: false })), interfaceScale); await page.reload(); await page.getByRole('button', { name: 'Open project', exact: true }).waitFor({ timeout: 60_000 }); }
      /** The page at w × h CSS pixels: the window's frame is taken out of the size asked for, so it is corrected by what the page measures. */
      const setSize = async (w, h) => {
        let outer = [w, h];
        for (let attempt = 0; attempt < 5; attempt++) {
          await app.evaluate(({ BrowserWindow }, size) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(1, 1); win.setSize(size[0], size[1]); }, outer); await page.waitForTimeout(300);
          const inner = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
          if (Math.abs(inner[0] - w) <= 1 && Math.abs(inner[1] - h) <= 1) break;
          outer = [outer[0] + w - inner[0], outer[1] + h - inner[1]];
        }
        await page.waitForTimeout(300);
      };
      const settle = () => page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map((animation) => animation.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 2000))]).then(() => {}));
      const shot = async (screen, name) => {
        if (!wanted(name)) return; await page.mouse.move(1, 1); await page.waitForTimeout(300); await settle();
        await mkdir(path.join(out, String(scale)), { recursive: true }); const file = path.join(out, String(scale), `${screen}-${name}.png`);
        // capturePage, not page.screenshot: Playwright's timed out on this hidden window (and in the design tour) on Windows.
        // A hidden window draws only when asked, and its ResizeObservers run in that drawing: the first picture after a resize
        // showed the channel grid laid out for the size before. The first capture draws and lets the grid catch up; the second is kept.
        const capture = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
        await capture(); await page.waitForTimeout(500); await writeFile(file, Buffer.from(await capture(), 'base64')); const metrics = await page.evaluate(measure); all[`${scale}/${screen}/${name}`] = metrics; shots++;
        console.log(`${scale}% ${screen} ${name}: scroll ${metrics.scroll[0]?.hidden ?? 0}px, used ${metrics.used}% of ${metrics.room}px, text ${metrics.smallText}px (${metrics.smallTextPhysical} physical)${metrics.primaryBelow.length ? `, below: ${metrics.primaryBelow.join(' | ')}` : ''}${metrics.overflowX ? ', OVERFLOW-X' : ''}${metrics.tiles ? ` grid ${JSON.stringify(metrics.tiles)}` : ''}`);
      };
      const tile = (channel) => page.getByRole('article', { name: new RegExp(` channel ${channel}(,|$)`) });
      const each = async (run) => { for (const [pw, ph, w, h] of screens) { await setSize(w, h); await run(`${pw}x${ph}`); } };
      const step = async (name, run) => { try { await run(); } catch (error) { console.log(`skip ${name}: ${String(error.message ?? error).split('\n')[0]}`); for (let i = 0; i < 2; i++) await page.keyboard.press('Escape').catch(() => {}); } };

      await step('start', () => each((screen) => shot(screen, 'start')));
      await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
      await page.getByRole('button', { name: 'Open project', exact: true }).click(); await tile(2).waitFor(); if (process.env.SCALE_DEBUG) await page.evaluate(() => { window.SCALE_DEBUG = true; });
      // The grid's height eases over 200 ms (react-grid-layout's own style), and a hidden window's transitions do not run: the
      // grid kept the height of the size before, and scrolled. Off here, so each shot shows the grid as it settles.
      await page.addStyleTag({ content: '.react-grid-layout { transition: none !important; }' });
      await step('channels', async () => {
        for (const channel of [1, 2]) await tile(channel).getByRole('button', { name: 'Start channel', exact: true }).click();
        for (const channel of [1, 2]) await tile(channel).locator('.xterm-rows').filter({ hasText: 'READY' }).waitFor();
        await addChannel(page, 'Terminal'); await startTable(page, 'Round Table');
        const box = tile(4).getByPlaceholder(/^Message /); await box.fill('What does greet() return for an empty name?', { timeout: 30_000 }); await page.keyboard.press('Enter');
        await tile(4).getByText('You said:', { exact: false }).first().waitFor({ timeout: 20_000 });
        await page.getByRole('button', { name: 'Arrange in grid', exact: true }).click();
      });
      await step('grid4', () => each((screen) => shot(screen, 'grid4')));
      await step('single', async () => { await (await tileControl(tile(1), 'Isolate channel 1')).click(); await each((screen) => shot(screen, 'single')); await (await tileControl(tile(1), 'Restore grid')).click(); });
      await step('chat', async () => { await (await tileControl(tile(4), 'Isolate channel 4')).click(); await each((screen) => shot(screen, 'chat')); await (await tileControl(tile(4), 'Restore grid')).click(); });
      for (const [name, label] of VIEWS) {
        if (!wanted(name) && !(name === 'settings' && SETTINGS.some(([part]) => wanted(`settings-${part}`)))) continue;
        await step(name, async () => {
          await openView(page, label); await page.waitForTimeout(800);
          await each(async (screen) => {
            await shot(screen, name);
            if (name === 'settings') for (const [part, section, button] of SETTINGS) { if (only.length && !wanted(`settings-${part}`)) continue; await openSettings(page, section, false); if (button) await page.getByRole('button', { name: button, exact: true }).click(); await page.waitForTimeout(300); await shot(screen, `settings-${part}`); }
          });
        });
      }
      await step('grid8', async () => {
        // A Round Table's hidden partner takes a channel too: Terminals are added until + Channel is full.
        await openView(page, 'Workspace'); const add = page.getByRole('button', { name: 'New channel', exact: true });
        while (await add.isEnabled()) { const count = await page.locator('.session-tile').count(); await addChannel(page, 'Terminal'); await page.waitForFunction((before) => document.querySelectorAll('.session-tile').length > before, count); }
        await page.getByRole('button', { name: 'Arrange in grid', exact: true }).click();
        await each((screen) => shot(screen, 'grid8'));
      });
    } finally {
      await app?.close().catch(() => {}); await removeFolder(root);
    }
  }
  await writeFile(path.join(out, 'metrics.json'), JSON.stringify(all, null, 1));
  console.log(`done: ${shots} shots, ${Math.round((Date.now() - started) / 1000)} s`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
