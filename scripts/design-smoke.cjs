// Validate the production layout in an isolated profile without starting agent CLIs.
const assert = require('node:assert/strict');
const { realpath, mkdtemp } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { openView, openSettings, addChannel, showAdvanced, arrange, toggleExplorer, openProject } = require('./lib/navigate.cjs');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
/** Shows or hides the sidebar; hidden, the status bar stands in for its foot. In a narrow window it is hidden already. */
async function sidebar(page, shown) {
  const button = page.getByRole('button', { name: shown ? 'Show the sidebar' : 'Hide the sidebar', exact: true });
  // By the keyboard, so what is focused next still draws its ring.
  if (await button.isVisible()) { await button.focus(); await page.keyboard.press('Enter'); await page.locator('.app-statusbar').waitFor({ state: shown ? 'detached' : 'visible' }); }
}
(async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'hub-design-')));
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: path.join(root, 'storage') };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env });
    const page = await app.firstWindow();
    await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    // The two typefaces load from the app's own files (src/fonts), not a fallback: Instrument Sans, whose one variable
    // file covers 400–700, and IBM Plex Mono at the weights the terminals and code use.
    const fonts = await page.evaluate(async () => { await Promise.all(['400 13px "Instrument Sans"', '600 13px "Instrument Sans"', '400 13px "IBM Plex Mono"', '600 13px "IBM Plex Mono"'].map((font) => document.fonts.load(font))); return { loaded: [...document.fonts].filter((face) => face.status === 'loaded').map((face) => `${face.family.replace(/"/g, '')} ${face.weight}`), body: getComputedStyle(document.body).fontFamily }; });
    for (const face of ['Instrument Sans 400 700', 'IBM Plex Mono 400', 'IBM Plex Mono 600']) assert.ok(fonts.loaded.includes(face), `the font ${face} did not load from the app: ${JSON.stringify(fonts)}`);
    assert.match(fonts.body, /^"Instrument Sans"/);
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.cwd()] }); });
    await openProject(page);
    for (let i = 0; i < 2; i++) {
      await addChannel(page, 'Claude Code');
      // Three channels in the grid: two above, and the third across the whole second row (no empty quarter).
      if (i === 0) await page.waitForFunction(() => { const [a, b, c] = [...document.querySelectorAll('.session-tile')].map((tile) => tile.getBoundingClientRect()); return c && Math.abs(a.top - b.top) < 2 && c.top >= a.bottom && Math.abs(c.left - a.left) < 2 && Math.abs(c.right - b.right) < 2; });
    }
    // xterm stacks its own layers over the terminal (the WebGL renderer's link layer is a canvas at z-index 2). None may
    // lie over an idle channel's start area and take its clicks: a layer like it is added here, so this holds without WebGL.
    await page.waitForFunction(() => [...document.querySelectorAll('.session-tile')].every((tile) => tile.querySelector('.xterm-screen') && tile.querySelector('.session-welcome .button.primary')));
    const covered = await page.evaluate(() => [...document.querySelectorAll('.session-tile')].filter((tile) => {
      const layer = document.createElement('canvas'); layer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:2'; tile.querySelector('.xterm-screen').append(layer);
      const button = tile.querySelector('.session-welcome .button.primary'); const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); layer.remove();
      return !button.contains(hit);
    }).length);
    assert.equal(covered, 0, 'The Start button in the middle of an idle channel stays on top of the terminal\'s own layers');
    // 1280 × 720 at 125% is the page of a 1280 × 720 screen at Windows' 125% (1024 × 576): a 2 × 2 grid's rows once had a
    // 14 px floor, which made it 520 px tall in a 488 px canvas, so its lower tiles were cut and the grid scrolled.
    for (const [width, height, scale] of [[1440, 960, 100], [1100, 800, 100], [900, 700, 100], [1100, 800, 125], [1280, 720, 125]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await page.evaluate((value) => {
        document.documentElement.style.zoom = String(value / 100);
        document.documentElement.style.setProperty('--display-scale', String(value / 100));
      }, scale);
      await arrange(page, 'Grid');
      await page.waitForTimeout(350); // ResizeObserver and grid transitions settle.
      const bounds = await page.evaluate(() => {
        const canvas = document.querySelector('.workspace-canvas').getBoundingClientRect();
        const footer = document.querySelector('.tr-side-foot').getBoundingClientRect();
        return { overflow: document.body.scrollWidth > innerWidth + 1, footer: footer.bottom, height: innerHeight, canvas: canvas.height, tiles: [...document.querySelectorAll('.session-tile')].map((tile) => ({ width: tile.clientWidth, height: tile.clientHeight, share: tile.getBoundingClientRect().height / canvas.height })), gridBottom: Math.max(...[...document.querySelectorAll('.session-tile')].map((tile) => tile.getBoundingClientRect().bottom)), canvasBottom: canvas.bottom };
      });
      assert.equal(bounds.overflow, false, `horizontal overflow at ${width}px / ${scale}%`);
      assert.ok(bounds.footer <= bounds.height + 1, `the sidebar's foot below the viewport at ${scale}%`);
      assert.ok(bounds.canvas > 200);
      assert.equal(bounds.tiles.length, 4);
      // The 2 × 2 grid fills the canvas without scrolling: each row takes about half of it. At 1100 × 800 / 125% a
      // tile is about 266 px under xvfb and 254 px on Windows, whose window frame takes part of the 800 px.
      assert.ok(bounds.gridBottom <= bounds.canvasBottom + 1, `grid overflows the canvas at ${width}px / ${scale}%: ${JSON.stringify(bounds)}`);
      await sidebar(page, false); await page.waitForTimeout(150);
      // All four engines' plan limits in the status bar, which stands in for the hidden sidebar's foot (Hermes' an earlier reading kept, dimmed: keptHermes), as StatusBar draws them (no CLI answers here, so they are put in, and
      // any real ones set aside meanwhile): each chip is drawn and none reaches past the bar's end, at every size.
      const plans = await page.evaluate(() => {
        const footer = document.querySelector('.app-statusbar'); const real = [...footer.querySelectorAll('.tr-sb-plan')]; for (const chip of real) chip.style.display = 'none';
        const meter = (level, lit) => `<span class="ui-level ${level} tr-sb-meter" aria-hidden="true">${'<i class="on"></i>'.repeat(lit)}${'<i></i>'.repeat(5 - lit)}</span>`;
        const chip = (engine, name) => `<button class="tr-sb-cell tr-sb-plan" data-smoke><svg class="tr-sb-engine tr-state ${engine}" width="12" height="12"></svg><span class="tr-sb-plan-name">${name}</span><span class="tr-sb-window ok"><small>5h</small>${meter('ok', 3)} 42%</span><span class="tr-sb-window critical worst"><small>wk</small>${meter('critical', 5)} 100%</span></button>`;
        footer.querySelector('.storage-status').insertAdjacentHTML('afterend', chip('claude', 'Claude') + chip('codex', 'Codex') + chip('gemini', 'Gemini') + chip('hermes', 'Hermes').replace('tr-sb-plan"', 'tr-sb-plan stale"'));
        // The widest a chip gets: a named account in use near its cap after the default login's limits, and the mark of a
        // failed check (StatusBar draws both inside the chip, after its limits).
        const widest = footer.querySelector('.tr-sb-plan[data-smoke]'); widest.classList.add('stale'); widest.insertAdjacentHTML('beforeend', '<span class="tr-sb-account critical">Work 92%</span><svg class="tr-sb-stale" width="12" height="12"></svg>');
        const end = footer.getBoundingClientRect().right; const chips = [...footer.querySelectorAll('.tr-sb-plan[data-smoke]')].map((node) => { const { right, width } = node.getBoundingClientRect(); return { right, width, label: node.querySelector('.tr-sb-window.worst small').getBoundingClientRect().width, text: node.innerText.replace(/\s+/g, ' ').trim() }; });
        const past = [...footer.children].filter((item) => { const box = item.getBoundingClientRect(); return box.width > 1 && box.right > end + 1; }).map((item) => item.className);
        footer.querySelectorAll('[data-smoke]').forEach((node) => node.remove()); for (const chip of real) chip.style.display = '';
        return { end, chips, past };
      });
      assert.equal(plans.chips.length, 4);
      assert.ok(plans.chips.every((chip) => chip.width > 1 && chip.right <= plans.end + 1) && plans.past.length === 0, `four plan chips at ${width}px / ${scale}%: ${JSON.stringify(plans)}`);
      // However far a chip collapses, the limit it keeps is named ("wk"), not a bare percentage.
      assert.ok(plans.chips.every((chip) => chip.label > 1), `a plan chip's fullest limit has lost its name at ${width}px / ${scale}%: ${JSON.stringify(plans.chips)}`);
      assert.ok(bounds.tiles.every((tile) => tile.width > 200 && tile.height >= 220 && tile.share >= 0.45), `tiles at ${width}px / ${scale}%: ${JSON.stringify(bounds.tiles)}`);
      await sidebar(page, true);
      // Nothing in the sidebar reaches past its edge, and its foot (the limits, More and Settings) is whole in the window.
      const side = await page.evaluate(() => {
        const box = document.querySelector('.tr-sidebar').getBoundingClientRect(); const drawn = [...document.querySelectorAll('.tr-sidebar button, .tr-sidebar h2')].filter((item) => item.checkVisibility() && !item.closest('.tr-side-list'));
        return { past: drawn.filter((item) => { const own = item.getBoundingClientRect(); return own.right > box.right + 0.5 || own.left < box.left - 0.5 || own.bottom > innerHeight + 0.5; }).map((item) => item.className), list: document.querySelector('.tr-side-list').clientHeight, wide: document.querySelector('.tr-side-list').scrollWidth > document.querySelector('.tr-side-list').clientWidth + 1 };
      });
      assert.ok(!side.past.length && !side.wide && side.list > 60, `the sidebar at ${width}px / ${scale}%: ${JSON.stringify(side)}`);
      if (process.env.CODING_HUB_DESIGN_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.CODING_HUB_DESIGN_SCREENSHOTS, `hub-${width}-${scale}.png`) });
    }
    // Where the person is stands out in the sidebar by its fill, in Higher contrast too.
    const marks = await page.evaluate(() => {
      const root = document.documentElement; const before = root.dataset.contrast; const fill = (label) => getComputedStyle(document.querySelector(`.tr-side-top [aria-label="${label}"]`)).backgroundColor;
      const read = (contrast) => { root.dataset.contrast = contrast; return [fill('See all channels at once'), fill('Hide the sidebar')]; };
      const both = [read('normal'), read('high')]; root.dataset.contrast = before ?? 'normal'; return both;
    });
    for (const [on, off] of marks) assert.notEqual(on, off, `the pressed grid button looks like the others: ${JSON.stringify(marks)}`);
    await toggleExplorer(page);
    await page.waitForSelector('.workspace-explorer');
    await page.getByRole('button', { name: 'More', exact: true }).click(); assert.equal(await page.getByRole('menuitemcheckbox', { name: 'Show explorer', exact: true }).getAttribute('aria-checked'), 'true'); await page.keyboard.press('Escape');
    await toggleExplorer(page);
    assert.equal(await page.locator('.workspace-explorer').count(), 0);
    // G then a letter opens a view; keys typed into fields are left alone.
    await page.evaluate(() => (document.activeElement)?.blur());
    await page.keyboard.press('g'); await page.keyboard.press('u');
    await page.getByRole('heading', { name: 'Usage', exact: true }).waitFor();
    // System health reads this computer: memory and the processor on every system, and the programs, with a share of the processor from their second list.
    await page.keyboard.press('g'); await page.keyboard.press('y'); await page.getByRole('heading', { name: 'System health', exact: true }).waitFor();
    const reading = (label) => page.locator('.tr-health-card').filter({ has: page.getByRole('heading', { name: label, exact: true }) }).locator('header strong');
    await reading('Memory (RAM)').filter({ hasText: /^[\d.,]+ (GB|MB)$/ }).waitFor(); await reading('Processor').filter({ hasText: /^\d+%$/ }).waitFor();
    if (process.platform !== 'linux') { await page.locator('[data-use="trace"] td').nth(1).filter({ hasText: /^[\d.]+ (GB|MB)$/ }).waitFor(); await page.locator('[data-use="trace"] td').nth(2).filter({ hasText: /^[\d.]+%$/ }).waitFor(); }
    await page.keyboard.press('g'); await page.keyboard.press('w');
    await page.locator('.session-tile').first().waitFor();
    // Simple mode (1.38.0): AI coaching and Verification join the pages in More (in the menu itself, 1.31.5) once Settings →
    // Show advanced tools is on. The button names the page it is on. Search is in no menu.
    const pages = async () => { await page.getByRole('button', { name: 'More', exact: true }).click(); return page.getByRole('menuitem').allTextContents(); };
    // The everyday pages are in sight, each a click away; Projects is the heading of its list.
    assert.deepEqual(await page.locator('.tr-sidebar').getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('aria-label') ?? link.textContent)), ['Trace home', 'Tasks', 'Changes', 'Files', 'Bots', 'Usage', 'Session history', 'System health', 'Projects']);
    assert.deepEqual(await pages(), ['Help and shortcuts']);
    await page.keyboard.press('Escape'); await showAdvanced(page);
    assert.deepEqual(await pages(), ['AI coaching', 'Verification profiles', 'Help and shortcuts']);
    await page.getByRole('menuitem', { name: 'Verification profiles', exact: true }).click();
    await page.getByRole('heading', { name: 'Verification profiles', exact: true }).waitFor();
    // A reading or form page stops at --tr-page-max and stands in the middle of its room, so a wide screen does not show
    // it in its left half (it was 1200 px, left-aligned: a third of a 4K window).
    const pageBox = await page.locator('.verification-panel').evaluate((panel) => { const style = getComputedStyle(panel); return { max: style.maxWidth, left: style.marginLeft, right: style.marginRight }; });
    assert.ok(pageBox.max === '1600px' && pageBox.left === pageBox.right, `a form page's width and centring: ${JSON.stringify(pageBox)}`);
    // Its name starts with the words it shows (WCAG 2.5.3).
    assert.equal(await page.getByRole('button', { name: 'Verification profiles, More', exact: true }).textContent(), 'Verification profiles');
    // A "?" opens its words as a note, from the keyboard too, and Escape closes it (1.31.5; it was a tooltip only).
    const help = page.getByRole('button', { name: 'Help: verification profiles', exact: true }); await help.focus(); await page.keyboard.press('Enter');
    await page.getByRole('note').filter({ hasText: 'a confirmation shows its exact commands' }).waitFor(); assert.equal(await help.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape'); await page.getByRole('note').filter({ hasText: 'a confirmation shows its exact commands' }).waitFor({ state: 'detached' });
    // Settings (1.65): a setting saves as soon as it is changed and says Saved beside itself; a field saves when it is left
    // or Enter is pressed, says beside itself what is wrong, and Escape puts the saved value back; Undo, beside the
    // section, puts a change back. There is no Save bar.
    await openSettings(page, 'Appearance and keyboard'); const font = page.getByLabel('Terminal font size', { exact: true }); const fontBefore = await font.inputValue(); const fontId = await font.getAttribute('id');
    const fontIs = (value) => page.waitForFunction(([id, wanted]) => document.getElementById(id)?.value === wanted, [fontId, value]);
    assert.equal(await page.getByRole('button', { name: 'Save preferences' }).count(), 0);
    await font.fill('99'); await font.press('Enter'); await page.getByRole('alert').filter({ hasText: 'Type a number from 10 to 22.' }).waitFor();
    await font.press('Escape'); await fontIs(fontBefore); await page.getByRole('alert').filter({ hasText: 'Type a number from 10 to 22.' }).waitFor({ state: 'detached' });
    await font.fill(String(Number(fontBefore) + 1)); await font.press('Enter');
    await page.locator('.tr-setting').filter({ has: font }).getByText('Saved', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.codingHub.hub({ action: 'preferences' }))).value.terminalFontSize, Number(fontBefore) + 1);
    await page.getByRole('button', { name: 'Undo Terminal font size', exact: true }).click(); await fontIs(fontBefore);
    // A switch is a switch: Space presses it, it is read as on or off, and it saves at once.
    const fit = page.getByRole('switch', { name: "Smaller on a laptop's screen", exact: true }); const fitBefore = await fit.getAttribute('aria-checked');
    await fit.focus(); await page.keyboard.press('Space'); await page.waitForFunction(([id, was]) => document.getElementById(id)?.getAttribute('aria-checked') !== was, [await fit.getAttribute('id'), fitBefore]);
    await page.getByRole('button', { name: "Undo Smaller on a laptop's screen", exact: true }).click(); await page.waitForFunction(([id, was]) => document.getElementById(id)?.getAttribute('aria-checked') === was, [await fit.getAttribute('id'), fitBefore]);
    // Find a setting keeps the sections that hold a match, with how many, and marks them; Enter goes to the first match
    // (crash diagnostics: its summary, which opens it). Escape clears the field. Agent setup's pages are found too.
    const find = page.getByLabel('Find a setting', { exact: true }); await find.fill('theme');
    // Tools' items are searched too (a skill or server whose name or description says "theme" may list Tools as well).
    const matched = await page.locator('#settings-sections .tr-settings-name').allTextContents(); assert.ok(matched.includes('Appearance and keyboard') && matched.every((name) => ['Appearance and keyboard', 'Tools'].includes(name)), matched.join(', '));
    assert.equal(await page.locator('#settings-sections .tr-settings-link').filter({ hasText: 'Appearance and keyboard' }).locator('.ui-count').textContent(), '3'); await page.locator('.tr-hit').first().waitFor();
    await page.keyboard.press('Escape'); assert.equal(await find.inputValue(), ''); assert.equal(await page.locator('#settings-sections .tr-settings-name').count(), 13 /* Extend Trace, 2026-12-12 */);
    await find.fill('connectors'); await page.locator('#settings-section-title').filter({ hasText: /^Tools$/ }).waitFor();
    await find.fill('crash diagnostics'); await page.locator('#settings-section-title').filter({ hasText: /^Updates and support$/ }).waitFor(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.getByLabel('Application lifecycle report', { exact: true }).waitFor(); await find.fill('');
    // Higher contrast keeps a focused field's accent border and an error's colour, and compact density leaves the cards
    // drawn edge to edge without padding (1.31.1: a rule for each outweighed them).
    // Search loads when first opened: the field is waited for before it is measured (a slower machine had none yet).
    await openView(page, 'Search'); const field = page.getByLabel('Workspace search query', { exact: true }); await field.waitFor();
    const looks = await page.evaluate(async () => {
      const root = document.documentElement; const before = { contrast: root.dataset.contrast, density: root.dataset.density }; root.dataset.contrast = 'high'; root.dataset.density = 'compact';
      const input = document.querySelector('[aria-label="Workspace search query"]'); input.focus(); await new Promise((resolve) => setTimeout(resolve, 500)); // after the border's fade
      // A hidden window (CODING_HUB_TEST_HIDDEN, every local run) draws no frames, so its transitions never move: the border stayed
      // at its first colour and this check failed on every computer but CI's, whose window shows. The fade is finished here.
      for (const animation of input.getAnimations()) animation.finish();
      const probe = document.createElement('i'); probe.style.color = 'var(--tr-accent)'; document.body.append(probe); const accent = getComputedStyle(probe).color;
      probe.style.color = 'var(--tr-danger)'; const danger = getComputedStyle(probe).color; probe.className = 'ui-hint error-message'; probe.style.color = ''; const hint = getComputedStyle(probe).color; probe.remove();
      const card = document.createElement('div'); card.className = 'repository-workbench ui-card'; document.body.append(card); const padding = getComputedStyle(card).paddingTop; card.remove();
      const focused = getComputedStyle(input).borderTopColor; input.blur(); root.dataset.contrast = before.contrast ?? 'normal'; root.dataset.density = before.density ?? 'comfortable';
      return { accent, focused, danger, hint, padding };
    });
    assert.equal(looks.focused, looks.accent, `a focused field's border in higher contrast: ${JSON.stringify(looks)}`);
    assert.equal(looks.hint, looks.danger, `an error hint's colour in higher contrast: ${JSON.stringify(looks)}`);
    assert.equal(looks.padding, '0px', 'the Changes card has no padding in compact density');
    await field.waitFor();
    await page.keyboard.press('g'); await page.keyboard.press('w');
    await page.locator('.session-tile').first().waitFor();
    // Today's total, at the sidebar's foot, opens Usage by the keyboard as by the pointer.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
    await page.evaluate(() => { document.documentElement.style.zoom = '1'; document.documentElement.style.setProperty('--display-scale', '1'); });
    await page.waitForTimeout(350);
    const todayChip = page.locator('.tr-side-status .tr-sb-today');
    const backToChannels = async () => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('g'); await page.keyboard.press('w'); await page.locator('.session-tile').first().waitFor(); };
    for (const press of [() => page.keyboard.press('Enter'), () => page.keyboard.press('Space'), () => todayChip.click()]) { await todayChip.focus(); await press(); await page.getByRole('heading', { name: 'Usage', exact: true }).waitFor(); await backToChannels(); }
    // A channel's line by a right click, at the page's own size and at 125%: the menu stands at the pointer, whole in the window, over the list that would clip it.
    await sidebar(page, true); const rows = page.locator('.tr-side-group .tr-side-row[data-channel]'); const rowMenu = page.locator('.tr-row-menu'); const project = page.locator(`.tr-side-group[data-project=${JSON.stringify(path.basename(process.cwd()))}]`);
    for (const scale of [1.25, 1]) {
      await page.evaluate((value) => { document.documentElement.style.zoom = String(value); document.documentElement.style.setProperty('--display-scale', String(value)); }, scale); await page.waitForTimeout(300);
      await rows.nth(1).click({ button: 'right', position: { x: 60, y: 12 } }); await rowMenu.getByRole('menuitem', { name: 'Rename', exact: true }).waitFor();
      const stands = await page.evaluate(() => { const row = document.querySelectorAll('.tr-side-group .tr-side-row[data-channel]')[1].getBoundingClientRect(); const menu = document.querySelector('.tr-row-menu').getBoundingClientRect(); return { x: menu.left - row.left - 60, y: menu.top - row.top - 12, right: innerWidth - menu.right, bottom: innerHeight - menu.bottom, wide: document.querySelector('.tr-row-menu').scrollWidth > document.querySelector('.tr-row-menu').clientWidth }; });
      assert.ok(Math.abs(stands.x) < 3 && Math.abs(stands.y) < 3 && stands.right > 0 && stands.bottom > 0 && !stands.wide, `a channel's menu at ${scale * 100}%: ${JSON.stringify(stands)}`);
      if (process.env.CODING_HUB_DESIGN_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.CODING_HUB_DESIGN_SCREENSHOTS, `row-menu-${scale * 100}.png`) });
      await page.keyboard.press('Escape'); await rowMenu.waitFor({ state: 'detached' });
    }
    // Renamed in place, by the keyboard alone; closed from there, and the others stay.
    const before = await rows.count(); await rows.nth(1).focus(); await page.keyboard.press('Shift+F10'); await rowMenu.getByRole('menuitem', { name: 'Rename', exact: true }).focus(); await page.keyboard.press('Enter');
    await page.locator('.tr-side-row.renaming input').fill('Fix the footer links'); await page.keyboard.press('Enter'); assert.equal(await rows.nth(1).locator('.tr-side-title').textContent(), 'Fix the footer links');
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-channel')); await rows.nth(1).click({ button: 'right' }); await rowMenu.getByRole('menuitem', { name: 'Duplicate', exact: true }).click(); await page.waitForFunction((count) => document.querySelectorAll('.tr-side-group .tr-side-row[data-channel]').length === count, before + 1);
    await rows.nth(1).click({ button: 'right' }); await rowMenu.getByRole('menuitem', { name: 'Close', exact: true }).click(); await page.waitForFunction((count) => document.querySelectorAll('.tr-side-group .tr-side-row[data-channel]').length === count, before);
    // The open project with no channels can be taken off the sidebar, and another is open then; one whose only channels these are stays, saying why.
    const empty = path.join(root, 'Empty-Project'); await require('node:fs/promises').mkdir(empty); await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, empty);
    await page.getByRole('button', { name: 'Open a project folder', exact: true }).click(); const added = page.locator('.tr-side-group[data-project="Empty-Project"]'); await added.getByRole('button', { name: /no open channels$/ }).waitFor(); assert.equal(await added.locator('.tr-side-name svg').count(), 0, 'A project with nothing in it has nothing to fold');
    // Projects go where they are dragged by their name, a line showing where, and one place at a time from their menu.
    const order = () => page.locator('.tr-side-group[data-group]').evaluateAll((groups) => groups.map((group) => group.dataset.project)); const mine = path.basename(process.cwd()); assert.deepEqual(await order(), [mine, 'Empty-Project']);
    const from = await added.locator('.tr-side-name').boundingBox(); const to = await project.locator('.tr-side-name').boundingBox();
    await page.mouse.move(from.x + 60, from.y + 14); await page.mouse.down(); await page.mouse.move(from.x + 60, from.y + 4, { steps: 3 }); await page.mouse.move(to.x + 60, to.y + 6, { steps: 8 }); for (const y of [5, 4, 3]) await page.mouse.move(to.x + 60, to.y + y);
    await page.locator(`.tr-side-group.drop-before[data-project=${JSON.stringify(mine)}]`).waitFor(); if (process.env.CODING_HUB_DESIGN_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.CODING_HUB_DESIGN_SCREENSHOTS, 'project-drag.png') });
    await page.mouse.up(); await page.waitForFunction(() => document.querySelector('.tr-side-group[data-group]').dataset.project === 'Empty-Project'); assert.equal(await page.locator('.tr-side-group:is(.dragged, .drop-before, .drop-after)').count(), 0, 'Nothing is marked once it is let go');
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('trace-sidebar')).order.length)) >= 2, true); await page.getByRole('status').filter({ hasText: 'Empty-Project is now 1 of 2' }).waitFor({ state: 'attached' });
    await added.locator('.tr-side-name').focus(); await page.keyboard.press('Shift+F10'); assert.equal(await rowMenu.getByRole('menuitem', { name: 'Move up', exact: true }).isDisabled(), true); await rowMenu.getByRole('menuitem', { name: 'Move down', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.closest('.tr-side-group')?.dataset.project === 'Empty-Project'); assert.deepEqual(await order(), [mine, 'Empty-Project']);
    // A project's Changes shows that project, also while the page is open at another folder.
    const pick = page.getByLabel('Repository context', { exact: true }); const changes = async () => { await project.locator('.tr-side-name').click({ button: 'right' }); await rowMenu.getByRole('menuitem', { name: 'Changes', exact: true }).click(); };
    await changes(); await pick.waitFor(); await pick.selectOption({ index: 1 }); assert.notEqual(await pick.inputValue(), 'workspace'); await changes(); await page.waitForFunction(() => document.querySelector('[aria-label="Repository context"]').value === 'workspace');
    // The New channel key needs no sidebar.
    await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click(); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N'); await page.locator('.tr-new').waitFor(); await sidebar(page, true);
    // Its box takes the room there is, so what is chosen under the message stays on one line, with Start beside it, for every agent; a long name is shortened, and the short ones stay whole.
    { const size = (next) => app.evaluate(({ BrowserWindow }, value) => { const [window] = BrowserWindow.getAllWindows(); const before = window.getSize(); window.setSize(...value); return before; }, next); const before = await size([1300, 800]); await page.waitForFunction(() => innerWidth > 1250 && innerWidth <= 1300); const agents = page.locator('.tr-new').getByLabel('Agent and account', { exact: true }); const first = await agents.inputValue();
      for (const agent of await agents.locator('option').evaluateAll((list) => list.map((item) => item.value))) for (const long of [false, true]) {
        await agents.selectOption(agent); const drawn = await page.evaluate((long) => {
          const box = (node) => node.getBoundingClientRect(); const model = document.querySelector('.tr-new-picks .chat-model-words > span'); const account = document.querySelector('.tr-new-picks [aria-label="Agent and account"]').selectedOptions[0]; const names = [model?.firstChild, account.firstChild].filter(Boolean); const were = names.map((node) => node.nodeValue);
          if (long) for (const node of names) node.nodeValue = 'A model or an account with a name that is much longer than any of today';
          const row = [...document.querySelectorAll('.tr-new-picks > *, .tr-new-foot > button')].map(box); const level = document.querySelector('.tr-new-picks [aria-label="What it may do"]'); const now = box(level).width; const held = level.closest('.tr-pick').style; held.flex = 'none'; const whole = box(level).width; held.flex = '';
          const result = { room: box(document.querySelector('.tr-new')).width, box: box(document.querySelector('.tr-new-box')).width, lines: new Set(row.map(({ bottom }) => Math.round(bottom))).size, inside: row.every(({ right }) => right <= box(document.querySelector('.tr-new-box')).right), level: whole - now, model: model ? model.scrollWidth > model.clientWidth : long };
          names.forEach((node, index) => { node.nodeValue = were[index]; }); return result; }, long); const what = `${agent.split('|')[0]}${long ? ', long names' : ''}: ${JSON.stringify(drawn)}`;
        assert.ok(drawn.box >= Math.min(1120, drawn.room - 50), `the box takes the room: ${what}`); assert.equal(drawn.lines, 1, `one line: ${what}`); assert.ok(drawn.inside, `inside the box: ${what}`); assert.ok(drawn.level < 1, `a short choice stays whole: ${what}`); assert.equal(drawn.model, long, `only a long model name is shortened: ${what}`); }
      await agents.selectOption(first); await size(before); await page.waitForFunction((width) => Math.abs(innerWidth - width) <= 20, before[0]); }
    // With another project open, one with no channels is not listed: opened again, it is where it was put.
    assert.equal(await added.count(), 0); await page.getByRole('button', { name: 'Open a project folder', exact: true }).click(); await added.waitFor(); assert.deepEqual(await order(), [mine, 'Empty-Project']);
    await added.locator('.tr-side-name').click({ button: 'right' }); if (process.env.CODING_HUB_DESIGN_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.CODING_HUB_DESIGN_SCREENSHOTS, 'project-menu.png') });
    await rowMenu.getByRole('menuitem', { name: 'Remove from sidebar', exact: true }).click(); await added.waitFor({ state: 'detached' }); await project.waitFor(); await page.locator('.tr-notice').filter({ hasText: 'Empty-Project is off the sidebar' }).getByRole('button', { name: 'Close this notice', exact: true }).click();
    await project.getByRole('button', { name: `Actions for ${path.basename(process.cwd())}`, exact: true }).click(); assert.equal(await rowMenu.getByRole('menuitem', { name: 'Remove from sidebar', exact: true }).isDisabled(), true); await rowMenu.getByText('Trace’s only channels are here', { exact: true }).waitFor(); await page.keyboard.press('Escape');
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, process.cwd()); await page.locator('.tr-sidebar').getByRole('link', { name: 'Projects', exact: true }).click(); await page.getByRole('heading', { name: 'Projects', exact: true, level: 1 }).waitFor();
    // It is still on the Projects page, whose own Remove from list takes it off there (the bot steps below want every project they find to have a team).
    const kept = page.locator('.tr-project-card').filter({ hasText: 'Empty-Project' }); if (!await kept.getByRole('button', { name: 'Remove from list', exact: true }).count()) await kept.getByRole('button', { name: /More|Details|Actions/ }).first().click();
    await kept.getByRole('button', { name: 'Remove from list', exact: true }).click(); await kept.getByRole('button', { name: 'Remove from list', exact: true }).click(); await kept.waitFor({ state: 'detached' }); await openView(page, 'Workspace');
    // How many places are taken is said only once few are left.
    assert.equal(await page.locator('.tr-side-places').count(), 0, 'no count of places with four channels');
    // Twelve channels, the most there are, in the narrowest windows: nothing in the status bar may reach past its end,
    // where Needs you and the alert stand, and each tile keeps its name, its state and its controls button in view.
    await sidebar(page, true); for (let i = 0; i < 8; i++) await addChannel(page, 'Claude Code');
    assert.equal(await page.getByRole('button', { name: 'New channel', exact: true }).isDisabled(), true, 'no thirteenth channel'); assert.equal(await page.locator('.tr-side-places > [aria-hidden]').textContent(), '12 of 12 places taken'); await sidebar(page, false);
    await page.waitForFunction(() => document.querySelectorAll('.session-tile').length === 12);
    for (const [width, height, scale] of [[900, 700, 100], [1100, 800, 125], [900, 700, 150]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await page.evaluate((value) => { document.documentElement.style.zoom = String(value / 100); document.documentElement.style.setProperty('--display-scale', String(value / 100)); }, scale);
      await arrange(page, 'Grid');
      await page.waitForTimeout(350);
      const bar = await page.evaluate(() => {
        const footer = document.querySelector('.app-statusbar'); const end = footer.getBoundingClientRect().right;
        const drawn = (node) => { const box = node.getBoundingClientRect(); return box.width > 1 && box.height > 1; };
        return { past: [...footer.children].filter((item) => drawn(item) && item.getBoundingClientRect().right > end + 1).map((item) => item.className),
          hidden: [...document.querySelectorAll('.session-tile')].filter((tile) => { const edge = tile.getBoundingClientRect(); return [...tile.querySelectorAll('.tr-tile-name, .tr-state-chip, .tr-tile-more')].some((part) => { const box = part.getBoundingClientRect(); return !drawn(part) || box.right > edge.right + 1 || box.left < edge.left - 1; }); }).map((tile) => `${Math.round(tile.getBoundingClientRect().width)} px: ` + [...tile.querySelectorAll('.tr-tile-name, .tr-state-chip, .tr-tile-more')].map((part) => `${part.className.split(' ')[0]} ${Math.round(part.getBoundingClientRect().width)}`).join(', ')) };
      });
      // The same with everything that asks for the person in the bar at once. No channel runs here, so their parts are
      // put in as StatusBar draws them (the layout is the stylesheet's): four plan limits, Needs you and a storage failure
      // in place of the saved state. Each must be drawn, inside the bar, and clear of the one before it.
      const asking = await page.evaluate(() => {
        const footer = document.querySelector('.app-statusbar'); const saved = footer.querySelector('.storage-status'); const before = { name: saved.className, html: saved.innerHTML }; const real = [...footer.querySelectorAll('.tr-sb-plan')]; for (const chip of real) chip.style.display = 'none';
        saved.className = 'storage-status error tr-sb-cell'; saved.innerHTML = '<svg width="12" height="12"></svg><span class="tr-sb-error-words">Storage needs attention</span>';
        saved.insertAdjacentHTML('afterend', ['Claude', 'Codex', 'Gemini', 'Hermes'].map((name) => `<button class="tr-sb-cell tr-sb-plan" data-smoke><svg class="tr-sb-engine" width="12" height="12"></svg><span class="tr-sb-plan-name">${name}</span><span class="tr-sb-window ok"><small>5h</small> 42%</span><span class="tr-sb-window critical worst"><small>wk</small> 100%</span></button>`).join(''));
        footer.insertAdjacentHTML('beforeend', '<div class="needs-you" data-smoke><button class="tr-sb-cell needs-you-cell">Needs you<span class="needs-you-sep"> · </span><span class="ui-count waiting">2</span></button></div>');
        const end = footer.getBoundingClientRect(); const box = (node) => { const { left, right, width, height } = node.getBoundingClientRect(); return { left, right, width, height }; };
        const parts = { button: box(footer.querySelector('.tr-sb-show')), failure: box(saved.querySelector('svg')), ...Object.fromEntries([...footer.querySelectorAll('.tr-sb-plan[data-smoke]')].map((node, index) => [`plan ${index + 1}`, box(node)])), needs: box(footer.querySelector('.needs-you-cell')) };
        footer.querySelectorAll('[data-smoke]').forEach((node) => node.remove()); saved.className = before.name; saved.innerHTML = before.html; for (const chip of real) chip.style.display = '';
        return { left: end.left, right: end.right, parts };
      });
      const parts = Object.entries(asking.parts); assert.equal(parts.length, 7);
      for (const [index, [name, part]] of parts.entries()) assert.ok(part.width > 1 && part.height > 1 && part.left >= asking.left - 1 && part.right <= asking.right + 1 && (!index || parts[index - 1][1].right <= part.left + 1), `${name} is not in view and clear of the one before it in the status bar at ${width}px / ${scale}%: ${JSON.stringify(asking)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `the page is wider than the window with twelve channels at ${width}px / ${scale}%`);
      assert.deepEqual(bar.past, [], `status bar items past its end with twelve channels at ${width}px / ${scale}%`);
      assert.deepEqual(bar.hidden, [], `tiles whose name, state or controls button is out of view with twelve channels at ${width}px / ${scale}%`);
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960)); await page.evaluate(() => { document.documentElement.style.zoom = '1'; document.documentElement.style.setProperty('--display-scale', '1'); }); await page.waitForTimeout(350); await sidebar(page, true);
    // Bots (bot teams, stage 1): a team for each project folder, its roster, the chosen bot and the details. Four bots are
    // saved through the bridge: two in this project (the second with its folder in another case and with other slashes, one
    // team all the same), one in another folder and one in a folder of its own. No agent runs. At every size the page
    // keeps inside the window, the details are beside it where there is room and open over it from Details where there
    // is not, and the roster's buttons keep their names when only pictures show.
    // Pictures of it, when asked for (CODING_HUB_BOTS_SCREENSHOTS=<folder>). capturePage, not page.screenshot: Playwright's times out
    // on a hidden window on Windows, and a hidden window draws only when asked, so the first capture draws and the second is kept (scripts/scale-tour.cjs).
    const shoot = async (name) => { if (!process.env.CODING_HUB_BOTS_SCREENSHOTS) return; const capture = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
      await capture(); await page.waitForTimeout(500); await require('node:fs/promises').writeFile(path.join(process.env.CODING_HUB_BOTS_SCREENSHOTS, `bots-${name}.png`), Buffer.from(await capture(), 'base64')); };
    // The project whose team this folder's bots are in: when this runs from a copy (a Git worktree), its main checkout (docs/bots.md, section 21.1).
    const home = (await require('node:fs/promises').stat('.git')).isDirectory() ? process.cwd() : path.dirname(path.resolve(require('node:child_process').execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8', windowsHide: true }).trim()));
    const otherFolder = path.join(root, 'Other-Project'); await require('node:fs/promises').mkdir(otherFolder);
    const bots = await page.evaluate(async ([project, other]) => {
      const ask = async (request) => { const result = await window.codingHub.workbench(request); if (!result.ok) throw new Error(result.error.message); return result.value; };
      const bot = (name, title, folder, engine = 'claude', color = '#4f8cff') => ({ name, title, avatar: { kind: 'initial', color }, engine: { engine, model: '' }, folder, instructions: `You are ${name}.\nReport only what you checked.`, facts: [], skills: [{ name: 'Plain words', description: 'One idea per sentence', instructions: 'Write plainly.' }], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } });
      await ask({ action: 'bot-save', bot: bot('Scout', 'Team lead', { kind: 'project', directory: project }) });
      await ask({ action: 'bot-save', bot: bot('Vera', 'Reviewer with a long title that must shorten in the roster', { kind: 'project', directory: /^[a-z]:/i.test(project) ? project.toUpperCase().replace(/\\/g, '/') : project + '/' }, 'codex', '#3aa7c9') });
      await ask({ action: 'bot-save', bot: bot('Quill', 'Writer', { kind: 'project', directory: other }, 'gemini', '#7c5cff') });
      const data = await ask({ action: 'bot-save', bot: bot('Solo', '', { kind: 'own' }, 'claude', '#2bb673') });
      const scout = data.bots.find((item) => item.name === 'Scout');
      for (const [name, cron] of [['Morning briefing', '0 7 * * 1-5'], ['Watch for failing checks', '0 9 * * *']]) await ask({ action: 'bot-routine-save', botId: scout.id, routine: { name, instruction: 'Look and report.', trigger: { kind: 'schedule', cron, timezone: 'America/Los_Angeles' }, target: 'chat', paused: false } });
      return (await ask({ action: 'bot-list' })).bots.map((item) => ({ id: item.id, name: item.name }));
    }, [process.cwd(), otherFolder]);
    assert.deepEqual(bots.map((item) => item.name), ['Scout', 'Vera', 'Quill', 'Solo']);
    // The sidebar has a line for each project's team, a project with bots and no channel among them, and it opens the page at that team.
    const line = (project) => page.locator(`.tr-side-group[data-project=${JSON.stringify(project)}] .tr-side-row[data-bots]`);
    await line(path.basename(home)).getByText('2 bots', { exact: true }).waitFor(); await line('Other-Project').getByText('1 bot', { exact: true }).waitFor(); assert.equal(await page.locator('.tr-side-row[data-bots]').count(), 2, 'A bot with a folder of its own has no project to stand under'); await shoot('sidebar');
    await line('Other-Project').click(); await page.locator('.bot-rail-team[aria-current="true"]', { hasText: 'Other-Project' }).waitFor(); assert.equal(await line('Other-Project').getAttribute('aria-current'), 'page'); assert.equal(await line(path.basename(home)).getAttribute('aria-current'), null);
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('g'); await page.keyboard.press('b');
    await page.getByRole('heading', { name: 'Bots', exact: true, level: 1 }).waitFor(); await page.locator('.bot-teams').waitFor();
    assert.equal(await page.locator('.bot-page-top p').textContent(), 'A team for each project. This page shows every team, whichever project your channels have open.');
    // Teams by name, the bots with a folder of their own last; the two spellings of this project's folder are one team.
    const thisTeam = path.basename(home);
    assert.deepEqual(await page.locator('.bot-rail-team[data-team] .bot-rail-name').allTextContents(), [thisTeam, 'Other-Project'].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })).concat('Not in a project'));
    // After the teams, Add a team (stage 2); the heading no longer holds New bot, which is at the foot of each team's roster.
    assert.equal(await page.locator('.bot-rail-team').last().getAttribute('aria-label'), 'Add a team'); assert.equal(await page.locator('.bot-page-top').getByRole('button', { name: 'New bot', exact: true }).count(), 0);
    // Chosen by what each is, never by words that another team's or bot's name could hold: the team by its key, a roster row by its bot.
    const thisKey = await page.evaluate((name) => [...document.querySelectorAll('.bot-rail-team')].find((team) => team.querySelector('.bot-rail-name').textContent === name)?.dataset.team, thisTeam); assert.ok(thisKey, 'this project has a team in the rail');
    const railTeam = page.locator(`.bot-rail-team[data-team=${JSON.stringify(thisKey)}]`); const scoutId = bots.find((item) => item.name === 'Scout').id; const veraId = bots.find((item) => item.name === 'Vera').id;
    const row = (id) => page.locator(`.bot-member[data-member="${id}"]`);
    /** Presses a roster row and waits until the page shows it: its row marked, and the middle named for it. */
    const show = async (id, name) => { await row(id).click(); await page.waitForFunction(([wanted, label]) => document.querySelector('.bot-member[aria-current="true"]')?.dataset.member === wanted && document.querySelector('.bot-main')?.getAttribute('aria-label') === label && !document.querySelector('.bot-teams.panel-open'), [id, name]); };
    /** The window at a size and scale, once the page has taken it: the page's width is the window's over the scale. */
    const sized = async (width, height, scale) => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await page.evaluate((value) => { document.documentElement.style.zoom = String(value / 100); document.documentElement.style.setProperty('--display-scale', String(value / 100)); }, scale);
      const [inner] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
      await page.waitForFunction(([wide, zoom]) => Math.abs(innerWidth - wide) <= 1 && Math.abs(document.querySelector('.app-shell').clientWidth - wide / zoom) <= 2, [inner, scale / 100]);
    };
    await railTeam.click(); await page.waitForFunction((key) => document.querySelector('.bot-rail-team[aria-current="true"]')?.dataset.team === key, thisKey);
    assert.deepEqual(await page.locator('.bot-member').evaluateAll((list) => list.map((item) => item.getAttribute('aria-label'))), ['Team room, 2 bots', 'Scout, Team lead, Ready', 'Vera, Reviewer with a long title that must shorten in the roster, Ready']);
    // The Team room (bot teams, stage 4) with every kind of message in it, written as the host keeps it (bots/rooms/<team id>.json):
    // the person's message, a hand-off line, a long note, finished work with a long result, failed work, and work under way and
    // waiting (each with Stop). No agent runs: the room only draws what the file says.
    const roomTeam = (await page.evaluate(async (directory) => { const result = await window.codingHub.workbench({ action: 'bot-team-pause', directory, paused: false }); if (!result.ok) throw new Error(result.error.message); return result.value.teams; }, home)).find((team) => path.resolve(team.directory).toLowerCase() === home.toLowerCase());
    assert.ok(roomTeam, 'this project’s team has a record for its room');
    {
      const { randomUUID: uuid } = require('node:crypto'); /* Every message on one local day whenever this runs (minutes after today's noon, not minutes before now, which is two days just after midnight). */ const noon = new Date(); noon.setHours(12, 0, 0, 0); const at = (minute) => new Date(noon.getTime() + minute * 60_000).toISOString(); const veraChat = (await page.evaluate(async () => (await window.codingHub.workbench({ action: 'bot-list' })).value.bots.map((item) => [item.id, item.chatSessionId]))); const chatOf = Object.fromEntries(veraChat);
      const ask = uuid(); const second = uuid(); const work = (botId, name, request, state, more = {}) => ({ id: uuid(), at: at(5), kind: 'work', botId, name, request, runId: uuid(), sessionId: chatOf[botId], marker: '[Team room · request 0a1b2c3d]', state, ...more });
      const long = 'The release notes read well. One thing to fix before it ships: the link https://example.com/a/very/long/address/that/does/not/break/anywhere/at/all/because/it/has/no/spaces/in/it/whatsoever/and/keeps/going is wrong.\n\n```\nnpm run typecheck && npm test && npm run test:release && node scripts/desktop-smoke.cjs && node scripts/design-smoke.cjs\n```\n\n- A first point that is long enough to wrap in a narrow page, so the list is seen at its narrowest too.\n- A second point.';
      await require('node:fs/promises').mkdir(path.join(root, 'storage', 'bots', 'rooms'), { recursive: true });
      await require('node:fs/promises').writeFile(path.join(root, 'storage', 'bots', 'rooms', `${roomTeam.id}.json`), JSON.stringify({ messages: [
        { id: ask, at: at(1), kind: 'person', text: 'Review the release notes before they ship, and say what is wrong with them', ask: 'Review the release notes before they ship, and say what is wrong with them', to: [] },
        work(scoutId, 'Scout', ask, 'done', { routing: true, text: 'Vera reviews changes, so this is hers.', endedAt: at(2) }),
        { id: uuid(), at: at(2), kind: 'handoff', from: scoutId, fromName: 'Scout', to: veraId, toName: 'Vera', note: 'Review the release notes and say what is wrong with them.' },
        work(veraId, 'Vera', ask, 'done', { from: { botId: scoutId, name: 'Scout', note: 'Review the release notes and say what is wrong with them, one finding to a line, the most serious first.' }, text: long, endedAt: at(4) }),
        { id: second, at: at(6), kind: 'person', text: '@Scout @Vera run every check and tell me which ones fail', ask: 'run every check and tell me which ones fail', to: [scoutId, veraId] },
        { id: uuid(), at: at(6), kind: 'note', botId: veraId, text: 'Vera is in the middle of “Review the release notes before they ship, and say what is wr…”. It will do this as soon as that is done.' },
        work(scoutId, 'Scout', second, 'failed', { text: 'The bot’s reply ended with an error.', endedAt: at(7) }),
        work(veraId, 'Vera', second, 'stopped', { text: 'Stopped by you.', endedAt: at(7) }),
        work(scoutId, 'Scout', second, 'working'), work(veraId, 'Vera', second, 'waiting', { text: 'Waiting: all 8 bots’ chats are busy. It goes as soon as one is free.' }),
      ] }));
      // The room was read (empty) as the page opened, and nothing tells the window a file was written by hand: shown again, it is read again.
      await show(scoutId, 'Scout');
    }
    for (const [width, height, scale] of [[1440, 960, 100], [1100, 800, 100], [900, 700, 100], [1100, 800, 125], [1280, 720, 125], [900, 700, 150], [1440, 960, 60]]) {
      await sized(width, height, scale);
      for (const [id, member] of [['team', 'Team room'], [scoutId, 'Scout']]) {
        await show(id, member);
        // The room is read as it is shown: its messages are waited for, or what it says instead is the failure's words.
        if (member === 'Team room') await page.locator('.bot-room [data-room-item]').first().waitFor().catch(async () => { throw new Error('the Team room drew no message: ' + await page.locator('.bot-room .chat-thread').textContent()); });
        const at = `${member} at ${width}px / ${scale}%`;
        const drawn = await page.evaluate(() => {
          const box = (node) => { const { left, right, top, bottom, width, height } = node.getBoundingClientRect(); return { left, right, top, bottom, width, height }; };
          const teams = document.querySelector('.bot-teams'); const edge = box(teams); const style = (selector) => getComputedStyle(document.querySelector(selector));
          const parts = Object.fromEntries(['.bot-rail', '.bot-roster', '.bot-main', '.bot-desk'].map((selector) => [selector, box(document.querySelector(selector))]));
          const visible = (node) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
          // Nothing that can be pressed reaches past the page's edge or its own column's; a bar that scrolls sideways (the teams and the roster, stacked) is left to scroll.
          const scrolls = (node) => [...document.querySelectorAll('.bot-rail, .bot-roster-list')].some((bar) => bar.contains(node) && getComputedStyle(bar).overflowX === 'auto' && bar.scrollWidth > bar.clientWidth);
          const past = [...teams.querySelectorAll('button, [role="tab"], h2, h3, h4, dd, p')].filter((node) => visible(node) && !scrolls(node)).filter((node) => { const b = box(node); return b.right > edge.right + 1 || b.left < edge.left - 1; }).map((node) => `${node.tagName} ${node.className} ${(node.getAttribute('aria-label') ?? node.textContent).slice(0, 40)}`);
          const sideways = ['.bot-main-scroll', '.bot-panels', '.bot-page-top', '.bot-talk .chat-thread', '.bot-talk .chat-composer', '.bot-room .chat-thread', '.bot-room .chat-composer', '.bot-room .bot-room-work', '.bot-room .bot-room-result'].filter((selector) => { const node = document.querySelector(selector); return node && node.checkVisibility() && node.scrollWidth > node.clientWidth + 1; });
          return { css: document.querySelector('.bots-panel').clientWidth, bodyOverflow: document.body.scrollWidth > document.body.clientWidth + 1 /* both in the page's own pixels: innerWidth is not, under a zoom below 100% */, widths: { scroll: document.body.scrollWidth, client: document.body.clientWidth }, edge, parts, past, sideways, talk: document.querySelector(':is(.bot-talk, .bot-room) textarea') ? box(document.querySelector(':is(.bot-talk, .bot-room) textarea')) : null,
            room: document.querySelector('.bot-room') ? { kinds: [...document.querySelectorAll('.bot-room [data-room-item], .bot-room [data-room-work]')].length, days: document.querySelectorAll('.bot-room .bot-room-day').length, stops: [...document.querySelectorAll('.bot-room [data-room-stop]')].filter(visible).map((node) => node.getAttribute('aria-label')), handed: document.querySelector('.bot-room .bot-room-line > span:not(.bot-face)')?.textContent, chips: [...document.querySelectorAll('.bot-room [data-room-name]')].filter(visible).map((node) => node.getAttribute('aria-label')),
              narrow: [...document.querySelectorAll('.bot-room .bot-room-msg, .bot-room .chat-message.user, .bot-room .bot-room-work')].filter((node) => { const b = box(node); const column = box(document.querySelector('.bot-main')); return b.right > column.right + 1 || b.left < column.left - 1; }).length } : null, statusTop: document.querySelector('.app-statusbar')?.getBoundingClientRect().top ?? document.querySelector('.app-shell').getBoundingClientRect().bottom,
            desk: { display: style('.bot-desk').display, position: style('.bot-desk').position }, details: Boolean(document.querySelector('[data-bot-details]')?.checkVisibility()), who: style('.bot-member-who').display, short: style('.bot-member-short').display,
            tabs: document.querySelector('.bot-tabs') ? style('.bot-tabs').display : null, tabRows: new Set([...document.querySelectorAll('.bot-tabs [role="tab"]')].filter(visible).map((tab) => Math.round(tab.getBoundingClientRect().top))).size,
            current: [...document.querySelectorAll('.bot-member[aria-current="true"]')].map((item) => item.querySelector('.bot-member-short').textContent), stateWords: [...document.querySelectorAll('.bot-member-state')].filter(visible).map((item) => item.textContent), inline: Boolean(document.querySelector('.bot-team-inline')?.checkVisibility()), zoom: style('.bot-teams').zoom, stacked: style('.bot-teams').gridTemplateColumns.split(' ').length === 1 };
        });
        assert.deepEqual(drawn.current, [member === 'Scout' ? 'Scout' : 'Room'], `one row of the roster is marked as the one shown: ${at}`);
        assert.equal(drawn.bodyOverflow, false, `the Bots page overflows the window: ${at}: ${JSON.stringify(drawn.widths)}`);
        assert.deepEqual(drawn.past, [], `parts of the Bots page past its edge: ${at}`);
        assert.deepEqual(drawn.sideways, [], `parts of the Bots page that scroll sideways: ${at}`);
        // A bot's conversation (bot teams, stage 3) and a team's room (stage 4): the message box is in the page at every size, above the status bar.
        assert.ok(drawn.talk && drawn.talk.width > 120 && drawn.talk.bottom <= drawn.statusTop + 1 && drawn.talk.left >= drawn.edge.left - 1 && drawn.talk.right <= drawn.edge.right + 1, `the message box is in the page: ${at}: ${JSON.stringify(drawn.talk)} in ${JSON.stringify(drawn.edge)}, the status bar at ${drawn.statusTop}`);
        // The room at this size: every message of its file drawn (two requests, on one day), nothing of it past its column, Stop named for each bot at work, the hand-off as a sentence, and a chip for each bot.
        if (member === 'Team room') assert.deepEqual(drawn.room, { kinds: 10, days: 1, stops: ['Stop Scout', 'Stop Vera'], handed: 'Scout handed this to Vera', chips: ['Name Scout', 'Name Vera'], narrow: 0 }, `the Team room: ${at}`); else assert.equal(drawn.room, null, `a bot’s page shows its own conversation, not the room: ${at}`);
        assert.ok(drawn.edge.bottom <= drawn.statusTop + 1 && drawn.edge.height > 200, `the teams keep above the status bar: ${at}: ${JSON.stringify(drawn.edge)}`);
        for (const [name, part] of Object.entries(drawn.parts)) if (part.width > 1) assert.ok(part.left >= drawn.edge.left - 1 && part.right <= drawn.edge.right + 1 && part.bottom <= drawn.edge.bottom + 1, `${name} is outside the teams' box: ${at}: ${JSON.stringify(part)}`);
        const wide = drawn.css > 1120;
        assert.equal(drawn.desk.display !== 'none', wide, `the details are beside the page only where there is room (${drawn.css} px): ${at}`);
        assert.equal(drawn.details, !wide && member !== 'Team room', `Details shows only for a bot on a narrow page (${drawn.css} px): ${at}`);
        if (member === 'Team room') assert.equal(drawn.inline, !wide, `a team's lists are in the page where the details are not beside it: ${at}`);
        assert.equal(drawn.who === 'none' && drawn.short !== 'none', drawn.css <= 760, `the roster keeps only pictures and names from 760 px (${drawn.css} px): ${at}`);
        // With the sentence gone, each bot keeps one word of what it is doing under its name: the dot's colour is never the only sign.
        assert.deepEqual(drawn.stateWords, drawn.css <= 760 ? ['Ready', 'Ready'] : [], `a narrow roster says each bot's state in a word (${drawn.css} px): ${at}`);
        assert.equal(drawn.stacked, drawn.css <= 600, `the teams and the roster are bars from 600 px (${drawn.css} px): ${at}`);
        assert.equal(Number(drawn.zoom) > 1, drawn.css >= 2200, `the page is drawn larger from 2200 px (${drawn.css} px, zoom ${drawn.zoom}): ${at}`);
        if (member === 'Scout' && wide) assert.ok(drawn.tabs === 'none' || drawn.tabRows === 1, `the details' tabs keep one row: ${at}`);
        if (member === 'Scout' && !wide) {
          // Details opens the panel over the page and takes focus; the arrow keys move between its tabs; Escape closes it and gives focus back.
          const details = page.locator('[data-bot-details]'); await details.focus(); await page.keyboard.press('Enter');
          await page.waitForFunction(() => document.activeElement?.matches('.bot-desk [data-bot-fallback]'));
          const over = await page.evaluate(() => { const desk = document.querySelector('.bot-desk').getBoundingClientRect(); const teams = document.querySelector('.bot-teams').getBoundingClientRect(); return { inside: desk.left >= teams.left - 1 && desk.right <= teams.right + 1 && desk.bottom <= teams.bottom + 1, position: getComputedStyle(document.querySelector('.bot-desk')).position, scrim: document.querySelector('.bot-scrim').checkVisibility(), expanded: document.querySelector('[data-bot-details]').getAttribute('aria-expanded'), rows: new Set([...document.querySelectorAll('.bot-tabs [role="tab"]')].filter((tab) => tab.checkVisibility()).map((tab) => Math.round(tab.getBoundingClientRect().top))).size }; });
          // What the details cover is out of reach while they are open: Tab cannot go under the scrim or a full-width panel.
          assert.deepEqual(await page.evaluate(() => ['.bot-rail', '.bot-roster', '.bot-main', '.bot-desk'].map((selector) => document.querySelector(selector).inert)), [true, true, true, false], `what the details cover is inert: ${at}`);
          // Over a page of 560 to 600 px the panel is the page's whole width, wide enough for its two columns: it has no tabs then.
          const tabbed = await page.locator('.bot-tabs').isVisible();
          assert.deepEqual(over, { inside: true, position: 'absolute', scrim: true, expanded: 'true', rows: tabbed ? 1 : 0 }, `the details over the page: ${at}`);
          if (tabbed) {
          await page.getByRole('tab', { name: 'About', exact: true }).focus(); await page.keyboard.press('ArrowRight');
          // The chosen tab takes focus once it is drawn as chosen.
          await page.waitForFunction(() => document.activeElement?.id === 'bot-tab-routines' && document.activeElement.getAttribute('aria-selected') === 'true' && document.activeElement.tabIndex === 0 && !document.getElementById('bot-panel-routines').hidden && document.getElementById('bot-panel-about').hidden);
          await page.getByRole('switch', { name: 'Morning briefing, runs without being asked', exact: true }).waitFor();
          await page.keyboard.press('Home'); await page.waitForFunction(() => document.activeElement?.id === 'bot-tab-about');
          }
          await shoot(`details-${width}-${scale}`); await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.activeElement?.matches('[data-bot-details]') && getComputedStyle(document.querySelector('.bot-desk')).display === 'none' && !document.querySelector('.bot-teams [inert]'));
        }
        await shoot(`${member === 'Scout' ? 'bot' : 'team'}-${width}-${scale}`);
      }
      // Stage 2's dialogs at this size: Add a bot (from the roster's foot) and Add a team (from the rail). Each opens inside
      // the window with nothing past its own edge, its roles in two columns where there is room and one where there is
      // not, takes focus, and gives it back to the button that opened it on Escape. Team actions stays in reach too.
      for (const [opener, title] of [['[data-bot-add]', 'Add a bot'], ['[data-team-add]', 'Add a team']]) {
        const at = `${title} at ${width}px / ${scale}%`; const button = page.locator(opener);
        assert.ok(await button.isVisible(), `its button shows: ${at}`); assert.equal(await button.getAttribute('aria-label'), title, `its button keeps its whole name: ${at}`);
        await button.focus(); await page.keyboard.press('Enter'); const dialog = page.getByRole('dialog', { name: title, exact: true }); await dialog.waitFor();
        const shown = await page.evaluate(() => {
          const box = (node) => { const { left, right, top, bottom, width } = node.getBoundingClientRect(); return { left, right, top, bottom, width }; };
          const dialog = document.querySelector('dialog.bot-dialog[open]'); const edge = box(dialog); const body = box(document.body);
          const past = [...dialog.querySelectorAll('button, select, input, label, legend, h2, p')].filter((node) => node.checkVisibility()).filter((node) => { const b = box(node); return b.left < edge.left - 1 || b.right > edge.right + 1; }).map((node) => (node.textContent || node.tagName).trim().slice(0, 40));
          const roles = [...dialog.querySelectorAll('.bot-role')].map((role) => Math.round(box(role).left));
          return { inside: edge.left >= body.left - 1 && edge.right <= body.right + 1 && edge.top >= body.top - 1 && edge.bottom <= body.bottom + 1, edge, body, past, sideways: dialog.scrollWidth > dialog.clientWidth + 1,
            columns: new Set(roles).size, roles: roles.length, narrow: matchMedia('(max-width: 600px)').matches, focus: dialog.contains(document.activeElement) && document.activeElement.tagName, modal: dialog.matches(':modal') };
        });
        assert.ok(shown.inside, `the dialog is inside the window: ${at}: ${JSON.stringify([shown.edge, shown.body])}`); assert.deepEqual(shown.past, [], `parts of the dialog past its edge: ${at}`); assert.equal(shown.sideways, false, `the dialog scrolls sideways: ${at}`);
        assert.equal(shown.modal, true, `the dialog is modal: ${at}`); assert.ok(shown.focus, `the dialog takes focus: ${at}`);
        if (title === 'Add a bot') { assert.ok(shown.roles >= 6, `the roles are offered: ${at}`); assert.equal(shown.columns, shown.narrow ? 1 : 2, `the roles are in ${shown.narrow ? 'one column' : 'two columns'}: ${at}`); }
        await shoot(`${title === 'Add a bot' ? 'add-bot' : 'add-team'}-${width}-${scale}`);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction((selector) => document.activeElement?.matches(selector), opener);
      }
      assert.ok(await page.getByRole('button', { name: 'Team actions', exact: true }).isVisible(), `Team actions shows at ${width}px / ${scale}%`);
    }
    // An action keeps the keyboard's place: a routine's switch stays focused after it saves, and Pause keeps focus as it becomes Resume.
    await sized(1440, 960, 100);
    await page.getByRole('tab', { name: 'Routines', exact: true }).click();
    const routineSwitch = page.getByRole('switch', { name: 'Morning briefing, runs without being asked', exact: true }); await routineSwitch.focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'switch' && document.activeElement.getAttribute('aria-checked') === 'false' && document.activeElement.getAttribute('aria-busy') !== 'true');
    await page.keyboard.press('Space'); await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'switch' && document.activeElement.getAttribute('aria-checked') === 'true');
    await page.locator('.bot-main-head').getByRole('button', { name: 'Pause', exact: true }).focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.textContent === 'Resume' && document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Scout, Team lead, Paused');
    await page.keyboard.press('Enter'); await page.waitForFunction(() => document.activeElement?.textContent === 'Pause');
    await page.evaluate(() => document.activeElement?.blur());
    // A lesson that waits (one run's item, two lines; written as the host keeps it, since no agent runs here): its team's count in
    // the rail, the bot's words in the roster, the card under Needs you with both lines, and Dismiss, after which focus is not lost.
    const vera = veraId; const uuid = () => require('node:crypto').randomUUID();
    await require('node:fs/promises').mkdir(path.join(root, 'storage', 'bots', 'learning'), { recursive: true });
    await require('node:fs/promises').writeFile(path.join(root, 'storage', 'bots', 'learning', `${vera}.json`), JSON.stringify({ on: true, entries: [], dismissed: [], outcomes: [],
      proposals: [{ id: uuid(), at: '2026-12-14T10:00:00.000Z', routineId: uuid(), routine: 'Review new pull requests', run: { id: uuid(), at: '2026-12-14T09:58:00.000Z' }, lessons: ['Name the pull request that started a failed check.', 'A skipped nightly run is not a failure.'], hash: 'design-smoke' }] }));
    // The page reads the bots as it opens: left and opened again, it shows the lesson.
    await page.keyboard.press('g'); await page.keyboard.press('w'); await page.locator('.session-tile').first().waitFor(); await page.keyboard.press('g'); await page.keyboard.press('b'); await page.locator('.bot-teams').waitFor();
    await page.waitForFunction((key) => [...document.querySelectorAll('.bot-rail-team')].find((team) => team.dataset.team === key)?.getAttribute('aria-label')?.endsWith('2 bots, 1 lesson waiting for approval'), thisKey);
    assert.equal(await railTeam.locator('.ui-count').textContent(), '1');
    await show('team', 'Team room');
    assert.equal(await row(veraId).getAttribute('aria-label'), 'Vera, Reviewer with a long title that must shorten in the roster, Wants to keep a lesson');
    const card = page.locator('.bot-desk .bot-ask'); await card.waitFor();
    assert.deepEqual([await card.locator('strong').textContent(), ...await card.locator('li').allTextContents()], ['Vera wants to keep these 2 lessons', 'Name the pull request that started a failed check.', 'A skipped nightly run is not a failure.']);
    const dismiss = async () => { await card.getByRole('button', { name: 'Dismiss these 2 lessons from Review new pull requests', exact: true }).focus(); await page.keyboard.press('Enter'); await card.waitFor({ state: 'detached' }); await page.waitForFunction(() => document.activeElement?.matches('.bot-desk [data-bot-fallback]')); };
    await shoot('needs-you'); await dismiss();
    assert.equal(await railTeam.locator('.ui-count').count(), 0);
    // Dismiss says so in a notice with Undo (stage 2), in the window's corner of notices: Undo brings the lesson back as it was; so does Ctrl+Z.
    const notice = page.locator('.tr-toasts .tr-notice'); await notice.waitFor(); assert.equal(await notice.locator('p').textContent(), 'Vera will not keep that lesson.');
    // No picture is taken between a notice coming and its Undo being pressed: it has only seconds, and a slow computer would miss it.
    assert.equal(await page.locator('.tr-toasts').getAttribute('aria-live'), 'polite');
    await notice.getByRole('button', { name: /^Undo/ }).click(); await card.waitFor(); await notice.waitFor({ state: 'detached' }); assert.equal(await railTeam.locator('.ui-count').textContent(), '1');
    await dismiss(); await notice.waitFor(); await page.keyboard.press('Control+z'); await card.waitFor(); await notice.waitFor({ state: 'detached' });
    await dismiss(); await notice.waitFor(); await shoot('notice-undo'); await notice.getByRole('button', { name: 'Close this notice', exact: true }).click(); await notice.waitFor({ state: 'detached' }); assert.equal(await card.count(), 0);
    // All settings opens the bot's settings sheet as before, and New bot still opens the wizard.
    await show(scoutId, 'Scout'); await page.getByRole('tab', { name: 'About', exact: true }).click(); await page.getByRole('button', { name: 'All settings', exact: true }).click();
    await page.getByRole('dialog', { name: 'Settings · Scout', exact: true }).waitFor(); await page.keyboard.press('Escape'); await page.locator('dialog.bot-sheet').waitFor({ state: 'detached' });
    // The bot shown, saved into another folder, is followed into its new team: it stays on the page, and its heading takes focus.
    await page.getByRole('button', { name: 'All settings', exact: true }).click(); const settings = page.getByRole('dialog', { name: 'Settings · Scout', exact: true });
    await settings.getByLabel('Bot project folder', { exact: true }).fill(otherFolder); await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction((id) => document.querySelector('.bot-rail-team[aria-current="true"] .bot-rail-name')?.textContent === 'Other-Project' && document.querySelector('.bot-member[aria-current="true"]')?.dataset.member === id && document.activeElement?.matches('.bot-main [data-bot-fallback]'), scoutId);
    assert.deepEqual(await page.locator('.bot-member .bot-member-short').allTextContents(), ['Room', 'Scout', 'Quill']); // in their saved order

    // ---- Bot teams, stage 2 (docs/bots.md, section 21): building a team. No agent runs. ----
    const labelsNow = () => page.locator('.bot-member').evaluateAll((list) => list.map((item) => item.getAttribute('aria-label')));
    const said = async (text) => { await page.waitForFunction((wanted) => [...document.querySelectorAll('.tr-toasts .tr-notice p')].some((line) => line.textContent === wanted), text); };
    // Add a bot, by role: the team has no lead on record (Scout only has the title), so Team lead is offered and chosen first, with a name no bot of the team has.
    await page.locator('[data-bot-add]').click(); const addBot = page.getByRole('dialog', { name: 'Add a bot', exact: true }); await addBot.waitFor();
    assert.deepEqual(await addBot.locator('.bot-role b').allTextContents(), ['Team lead', 'Reviewer', 'Tester', 'Writer', 'Researcher', 'Builder', 'Teammate']);
    assert.equal(await addBot.locator('.bot-role input:checked').getAttribute('value'), 'lead'); assert.equal(await addBot.getByLabel('Its name', { exact: true }).inputValue(), 'Ada');
    // The roles are one group of radio buttons: the arrow keys move and choose, and the name and agent follow the role.
    await addBot.locator('.bot-role input:checked').focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    assert.equal(await addBot.locator('.bot-role input:checked').getAttribute('value'), 'tester'); assert.equal(await addBot.getByLabel('Its name', { exact: true }).inputValue(), 'Tess'); assert.equal(await addBot.getByLabel('Agent it runs on', { exact: true }).inputValue(), 'claude');
    // A name a bot of the team has is refused in the dialog, under the name, which is marked invalid and takes focus.
    const nameField = addBot.getByLabel('Its name', { exact: true }); await nameField.fill(' quill '); await addBot.getByRole('button', { name: 'Add a bot', exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-invalid') === 'true'); assert.equal(await addBot.getByRole('alert').first().textContent(), 'There is already a quill in this team. Pick another name.');
    assert.equal(await nameField.getAttribute('aria-describedby'), await addBot.getByRole('alert').first().getAttribute('id')); await shoot('add-bot-name-error');
    await nameField.fill('Tess'); assert.equal(await nameField.getAttribute('aria-invalid'), null); await page.keyboard.press('Enter'); await addBot.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Tess, Tester, Ready'); await said('Tess joined the Other-Project team.');
    assert.deepEqual(await labelsNow(), ['Team room, 3 bots', 'Scout, Team lead, Ready', 'Quill, Writer, Ready', 'Tess, Tester, Ready']);
    // Its job is the role's, to rewrite under About; and the wizard of ready-made routines is one press from the dialog.
    await page.getByRole('tab', { name: 'About', exact: true }).click(); assert.match(await page.locator('.bot-desk .bot-brief').textContent(), /^Run the build, the unit tests and the smoke tests/);
    await page.locator('[data-bot-add]').click(); await addBot.waitFor(); await addBot.getByRole('button', { name: 'Start from a ready-made routine', exact: true }).click();
    await addBot.waitFor({ state: 'detached' }); await page.getByRole('dialog', { name: 'New bot', exact: true }).waitFor(); await page.keyboard.press('Escape'); await page.locator('dialog.bot-sheet').waitFor({ state: 'detached' });
    // The lead: set from a bot's details, shown in the roster by its title, and given up again.
    const tessId = await page.evaluate(() => document.querySelector('.bot-member[aria-current="true"]').dataset.member);
    await page.getByRole('button', { name: 'Make it the team lead', exact: true }).focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Tess, Team lead, Ready' && document.activeElement?.textContent === 'Stop leading the team');
    await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Tess, Tester, Ready');
    // Pause the team, from Team actions: every bot says it is paused with the team, Run now is off, and the bot's header offers to resume the whole team.
    const teamMenu = page.getByRole('button', { name: 'Team actions', exact: true }); await teamMenu.focus(); await page.keyboard.press('Enter');
    assert.deepEqual(await page.getByRole('menu', { name: 'Team actions', exact: true }).getByRole('menuitem').allTextContents(), ['Pause the team', 'Inbox folder…', 'Remove this team']); await shoot('team-menu'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.bot-team-head p')?.textContent === 'The team is paused, 3 bots'); await said('The Other-Project team is paused. Nothing runs until you resume it.');
    assert.deepEqual(await labelsNow(), ['Team room, 3 bots, paused', 'Scout, Team lead, Paused with the team', 'Quill, Writer, Paused with the team', 'Tess, Tester, Paused with the team']);
    await show(scoutId, 'Scout'); assert.ok(await page.locator('.bot-main').getByRole('button', { name: 'Run now, Morning briefing', exact: true }).isDisabled()); await shoot('team-paused');
    await page.locator('.bot-main-head').getByRole('button', { name: 'Resume the team', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Scout, Team lead, Ready');
    assert.ok(await page.locator('.bot-main').getByRole('button', { name: 'Run now, Morning briefing', exact: true }).isEnabled());
    // A bot's own Pause says what it holds now.
    await page.locator('.bot-main-head').getByRole('button', { name: 'Pause', exact: true }).click(); await page.locator('.bot-main .ui-hint', { hasText: 'Paused: what it was doing was stopped' }).waitFor();
    await page.locator('.bot-main-head').getByRole('button', { name: 'Resume', exact: true }).click(); await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Scout, Team lead, Ready');
    // Delete a routine acts at once, with Undo.
    await page.getByRole('tab', { name: 'Routines', exact: true }).click(); await page.getByRole('button', { name: 'Delete routine Watch for failing checks', exact: true }).click();
    await said('“Watch for failing checks” was deleted.'); await page.waitForFunction(() => !document.querySelector('[aria-label="Delete routine Watch for failing checks"]'));
    await page.locator('.tr-notice', { hasText: 'Watch for failing checks' }).getByRole('button', { name: /^Undo/ }).click(); await page.getByRole('button', { name: 'Delete routine Watch for failing checks', exact: true }).waitFor();
    assert.deepEqual(await page.locator('#bot-panel-routines .bot-item-head strong').allTextContents(), ['Morning briefing', 'Watch for failing checks']);
    // Remove a bot: the question in place with Keep focused, then gone at once, a notice with Undo, and Undo puts it back and shows it.
    await show(tessId, 'Tess'); await page.getByRole('tab', { name: 'About', exact: true }).click(); await page.getByRole('button', { name: 'Remove Tess from the team', exact: true }).click();
    const question = page.getByRole('group', { name: 'Remove Tess?', exact: true }); await question.waitFor(); await page.waitForFunction(() => document.activeElement?.textContent === 'Keep'); await shoot('remove-bot');
    await page.keyboard.press('Escape'); await question.waitFor({ state: 'detached' }); await page.waitForFunction(() => document.activeElement?.id === 'bot-remove');
    await page.keyboard.press('Enter'); await question.getByRole('button', { name: 'Remove Tess', exact: true }).click();
    await said('Tess was removed.'); await page.waitForFunction(() => !document.querySelector('.bot-member[aria-label^="Tess"]') && document.querySelector('.bot-member[aria-current="true"]')?.dataset.member === 'team');
    await page.locator('.tr-notice', { hasText: 'Tess was removed.' }).getByRole('button', { name: /^Undo/ }).click();
    await page.waitForFunction((id) => document.querySelector('.bot-member[aria-current="true"]')?.dataset.member === id, tessId); assert.deepEqual(await labelsNow(), ['Team room, 3 bots', 'Scout, Team lead, Ready', 'Quill, Writer, Ready', 'Tess, Tester, Ready']);
    // Add a team: only a project Trace knows that has none. Here every one has a team, and the dialog says so.
    await page.locator('[data-team-add]').click(); const addTeam = page.getByRole('dialog', { name: 'Add a team', exact: true }); await addTeam.waitFor();
    assert.match(await addTeam.locator('.bot-none').textContent(), /^Every project Trace knows already has a team\./); await addTeam.getByRole('button', { name: 'Close', exact: true }).click(); await addTeam.waitFor({ state: 'detached' });
    // A third project Trace comes to know (a task in its folder): offered, and its team begins with nobody. A folder Trace does not know is refused by the host.
    const third = path.join(root, 'Third-Project'); const stranger = path.join(root, 'Stranger'); await require('node:fs/promises').mkdir(third); await require('node:fs/promises').mkdir(stranger);
    const refusedTeam = await page.evaluate(async ([known, unknown]) => { const ask = (request) => window.codingHub.workbench(request);
      const task = await ask({ action: 'task-save', title: 'A task that makes this folder a project', directory: known, sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null }); if (!task.ok) throw new Error(task.error.message);
      const answer = await ask({ action: 'bot-team-add', directory: unknown, start: 'empty' }); return answer.ok ? null : answer.error.code; }, [third, stranger]);
    assert.equal(refusedTeam, 'PROJECT_UNKNOWN', 'the host adds a team only for a project it knows');
    await page.keyboard.press('g'); await page.keyboard.press('w'); await page.locator('.session-tile').first().waitFor(); await page.keyboard.press('g'); await page.keyboard.press('b'); await page.locator('.bot-teams').waitFor();
    await page.locator('[data-team-add]').click(); await addTeam.waitFor(); await addTeam.getByLabel('Project', { exact: true }).locator('option', { hasText: 'Third-Project' }).waitFor({ state: 'attached' });
    await addTeam.getByLabel('Project', { exact: true }).selectOption({ label: 'Third-Project' });
    assert.ok((await addTeam.getByLabel('Bots to begin with', { exact: true }).locator('option').allTextContents()).some((text) => text === 'The same roles as Other-Project: teammate, teammate, tester'));
    await addTeam.getByLabel('Bots to begin with', { exact: true }).selectOption('empty'); await addTeam.getByRole('button', { name: 'Add a team', exact: true }).click(); await addTeam.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.bot-rail-team[aria-current="true"]')?.getAttribute('aria-label') === 'Third-Project, no bots'); await said('Third-Project has a team.');
    assert.equal(await page.locator('.bot-main h3').first().textContent(), 'No bots in Third-Project yet'); assert.deepEqual(await labelsNow(), ['Team room, no bots']); await shoot('team-empty');
    // Remove this team asks first, in a dialog with Keep focused; removed, Undo brings it back and shows it.
    await teamMenu.click(); await page.getByRole('menuitem', { name: 'Remove this team', exact: true }).click(); const removeTeam = page.getByRole('dialog', { name: 'Remove the Third-Project team?', exact: true }); await removeTeam.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Keep'); await removeTeam.getByRole('button', { name: 'Remove the team', exact: true }).click(); await removeTeam.waitFor({ state: 'detached' });
    await said('The Third-Project team was removed.'); await page.waitForFunction(() => ![...document.querySelectorAll('.bot-rail-name')].some((name) => name.textContent === 'Third-Project'));
    await page.locator('.tr-notice', { hasText: 'Third-Project team was removed' }).getByRole('button', { name: /^Undo/ }).click(); await page.waitForFunction(() => document.querySelector('.bot-rail-team[aria-current="true"]')?.getAttribute('aria-label') === 'Third-Project, no bots');
    // A copy of a bot of another team, from Add a bot: the roles leave, and the copy takes the bot's name where it is free.
    await page.locator('.bot-main').getByRole('button', { name: 'Add a bot', exact: true }).click(); await addBot.waitFor();
    await addBot.getByLabel('Start from', { exact: true }).selectOption({ label: 'A copy of Tess, the tester in Other-Project' }); assert.equal(await addBot.locator('.bot-roles').count(), 0); assert.equal(await nameField.inputValue(), 'Tess');
    assert.match(await addBot.locator('.ui-hint').first().textContent(), /^A copy is a new bot\. It brings its job, its skills, its permissions and the lessons it keeps\./);
    await addBot.getByRole('button', { name: 'Add a bot', exact: true }).click(); await addBot.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Tess, Tester, Ready'); assert.deepEqual(await labelsNow(), ['Team room, 1 bot', 'Tess, Tester, Ready']);
    // Remove this team says how many bots go with it, and removes them all.
    await teamMenu.click(); await page.getByRole('menuitem', { name: 'Remove this team', exact: true }).click(); const removeBoth = page.getByRole('dialog', { name: 'Remove the Third-Project team and its 1 bot?', exact: true }); await removeBoth.waitFor(); await shoot('remove-team');
    await removeBoth.getByRole('button', { name: 'Remove the team and its 1 bot', exact: true }).click(); await said('The Third-Project team was removed, with its 1 bot.');
    await page.waitForFunction(() => ![...document.querySelectorAll('.bot-rail-name')].some((name) => name.textContent === 'Third-Project') && document.activeElement?.matches('.bot-main [data-bot-fallback]'));
    // A bot that is not in a project: no team to manage, New bot (the wizard) at the roster's foot, and Copy to a team under About.
    await page.locator('.bot-rail-team[data-team="own"]').click(); await page.waitForFunction(() => document.querySelector('.bot-rail-team[aria-current="true"]')?.dataset.team === 'own');
    assert.equal(await page.getByRole('button', { name: 'Team actions', exact: true }).count(), 0); assert.equal(await page.locator('[data-bot-add]').getAttribute('aria-label'), 'New bot');
    await page.locator('[data-bot-add]').click(); await page.getByRole('dialog', { name: 'New bot', exact: true }).waitFor(); await page.keyboard.press('Escape'); await page.locator('dialog.bot-sheet').waitFor({ state: 'detached' });
    const soloId = bots.find((item) => item.name === 'Solo').id; await show(soloId, 'Solo'); await page.getByRole('tab', { name: 'About', exact: true }).click(); await page.getByRole('button', { name: 'Copy to a team', exact: true }).click();
    const copyTo = page.getByRole('dialog', { name: 'Copy Solo to a team', exact: true }); await copyTo.waitFor(); await copyTo.getByLabel('Team', { exact: true }).selectOption({ label: 'Other-Project' }); assert.equal(await copyTo.getByLabel('Its name there', { exact: true }).inputValue(), 'Solo');
    await copyTo.getByRole('button', { name: 'Copy to this team', exact: true }).click(); await copyTo.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.bot-rail-team[aria-current="true"] .bot-rail-name')?.textContent === 'Other-Project' && document.querySelector('.bot-member[aria-current="true"]')?.getAttribute('aria-label') === 'Solo, Ready');
    assert.equal(await page.locator('.bot-rail-team[data-team="own"]').getAttribute('aria-label'), 'Not in a project, 1 bot'); // Solo itself stays where it was
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('g'); await page.keyboard.press('w'); await page.locator('.session-tile').first().waitFor();
    console.log('PASS: four-channel workbench, responsive canvas, 125% zoom, visible status bar, explorer toggle, G-letter view shortcuts, AI coaching and Verification in the Activity menu, twelve channels in the narrowest windows, the teams of the Bots page at seven sizes with the Team room (every kind of message, Stop, the chips and its message box) and Add a bot and Add a team at each, and building a team: a bot by role, the lead, a team’s pause, removal with Undo, a new team, a copy.');
  } finally {
    await app?.close().catch(() => {});
    await removeFolder(root);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
