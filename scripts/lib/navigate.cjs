// Opens a view by its name through the Trace top bar: a tab, an item in the Activity menu (More in a narrow window, which
// also holds the tabs that leave the row), Help, or Settings. Agent setup's pages (until 1.65 a menu of their own) are
// sections of Settings: their old names open their section. Projects is the project menu's Manage projects and Search is
// the command field's, as the top bar of 2026-12-09 has them.
/** Agent setup's old pages: the Settings section each is in, and the button in it that opens its own page, if any. */
const MOVED = { 'Accounts & connections': ['Accounts'], 'Agents': ['Agents'], 'Shared memory': ['Memory and rules', 'Open shared memory notes'], 'Shared rules': ['Memory and rules'], 'MCP servers': ['Tools'], 'Skills & plugins': ['Tools'] };
/** Settings → Appearance and keyboard → Show advanced tools (simple mode, 1.38.0): the smokes test the views and settings it hides. */
async function showAdvanced(page) {
  await openSettings(page, 'Appearance and keyboard', false);
  const box = page.getByRole('switch', { name: 'Show advanced tools', exact: true });
  if (await box.getAttribute('aria-checked') !== 'true') { await box.click(); await page.getByRole('switch', { name: 'Show advanced tools', exact: true, checked: true }).waitFor(); }
}
async function openView(page, name, advanced = true) {
  const tab = page.locator('.tr-tabs').getByRole('button', { name, exact: true });
  if (await tab.count() && await tab.isVisible()) { await tab.click(); return; }
  if (name === 'Help & AI guide') { await page.getByRole('button', { name: 'Open help', exact: true }).click(); return; }
  if (name === 'Settings') { await page.locator('.tr-topbar').getByRole('button', { name: 'Settings', exact: true }).click(); await page.locator('.tr-settings').waitFor(); if (advanced) await showAdvanced(page); return; }
  if (MOVED[name]) { const [section, button] = MOVED[name]; if (advanced) await showAdvanced(page); await openSettings(page, section, false); if (button) await page.getByRole('button', { name: button, exact: true }).click(); return; }
  if (name === 'Projects') {
    // With no project open the bar has Open project (the folder picker) and, beside it, Project choices with Manage projects.
    const menu = page.getByRole('button', { name: /^(Project |No project: )/, exact: false }).first();
    if (await menu.count()) { await menu.click(); await page.getByRole('menuitem', { name: 'Manage projects', exact: true }).click(); } else await runCommand(page, 'Open, create, or clone a project');
    await page.locator('.tr-projects').first().waitFor(); return;
  }
  if (name === 'Search') { await runCommand(page, 'Search files, notes and rules'); return; }
  // Each menu's name starts with the view it is on when it is on one ("Usage, Activity views").
  const activity = page.getByRole('button', { name: /^(.+, )?Activity views$/ });
  await (await activity.isVisible() ? activity : page.getByRole('button', { name: /^(.+, )?More views$/ })).click();
  const item = page.getByRole('menuitem', { name, exact: true });
  if (await item.count()) { await item.click(); return; }
  await page.keyboard.press('Escape');
  // A view simple mode leaves out of the menus: shown once advanced tools are on.
  if (advanced) { await showAdvanced(page); return openView(page, name, false); }
  throw new Error(`No navigation entry named ${name}`);
}

/** Runs one of the command field's actions by its label: typed after `>`, so only actions match, and the first is run. */
async function runCommand(page, label) {
  await page.getByRole('button', { name: 'Search or run a command', exact: true }).click();
  await page.getByLabel('Search commands', { exact: true }).fill(`>${label}`);
  await page.locator('.tr-command-row[aria-selected="true"] .tr-command-label').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).waitFor();
  await page.keyboard.press('Enter');
}

/** The Layout menu (Workspace only): `mode` is Columns, Rows or Grid. */
async function arrange(page, mode) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await page.getByRole('menuitemradio', { name: mode, exact: true }).click();
}
/** Shows or hides the explorer beside the channels, from the Layout menu. */
async function toggleExplorer(page) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show explorer', exact: true }).click();
}

/**
 * Settings shows one section at a time: opens Settings at the section with this name in its list (Agents, Accounts, …).
 * In a narrow window the list is behind the menu button at the top. `advanced`: Show advanced tools on first.
 */
async function openSettings(page, section, advanced = true) {
  if (!await page.locator('.tr-settings').count()) { await page.locator('.tr-topbar').getByRole('button', { name: 'Settings', exact: true }).click(); await page.locator('.tr-settings').waitFor(); }
  if (advanced) await showAdvanced(page);
  const menu = page.locator('.tr-settings-menu');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await page.locator('#settings-sections .tr-settings-link').filter({ has: page.locator('.tr-settings-name').filter({ hasText: new RegExp(`^${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).click();
  await page.locator('#settings-section-title').filter({ hasText: new RegExp(`^${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).waitFor();
}

/** Adds a channel (session tile) for an engine through + Channel. */
/**
 * + Channel's item for a kind: an agent's terminal choice is named with the word it shows ("Claude Code terminal", the
 * 1.72 audit's label-in-name fix), and a Round Table's two ways the same ("Round Table: discuss").
 */
const MENU_NAMES = { 'Claude Code': 'Claude Code terminal', Codex: 'Codex terminal', Gemini: 'Gemini terminal', 'Round Table': 'Round Table: discuss', 'Round Table (hierarchy)': 'Round Table: plan and build' };
const menuName = (kind) => MENU_NAMES[kind] ?? kind;
async function addChannel(page, engine = 'Claude Code') {
  await page.getByRole('button', { name: 'New channel', exact: true }).click();
  await page.getByRole('menuitem', { name: menuName(engine), exact: true }).click();
}

/**
 * Starts a Round Table through + Channel: the menu item opens the setup panel (seats, models, presets) with that kind's
 * table chosen, and Start Round Table starts it as it is. `setup`: changes made in the panel first.
 */
async function startTable(page, item = 'Round Table', setup) {
  await page.getByRole('button', { name: 'New channel', exact: true }).click();
  await page.getByRole('menuitem', { name: menuName(item), exact: true }).click();
  const panel = page.locator('dialog.table-setup'); await panel.waitFor();
  if (setup) await setup(panel);
  await panel.getByRole('button', { name: 'Start Round Table', exact: true }).click();
  await panel.waitFor({ state: 'detached' });
}

/**
 * A control in a channel's controls row, which the tile's controls button (the ellipsis in its header) opens and closes;
 * the row also stands open while the channel's settings, its conversation or its close question is. The row is opened
 * here when it is closed, so the control can be pressed. A closed row is not drawn, so the control is looked for among
 * the hidden too.
 */
async function tileControl(scope, name) {
  const button = scope.getByRole('button', { name, exact: true, includeHidden: true });
  await button.waitFor({ state: 'attached' });
  if (!await button.isVisible()) await button.locator('xpath=ancestor::div[contains(concat(" ", @class, " "), " tr-tile-top ")]').locator('.tr-tile-more').click();
  await button.waitFor();
  return button;
}

/**
 * Sets a Codex channel's model in its engine settings (open on `tile`). Once Codex has listed its models the field is a
 * list chosen by name, with "Another model…" for an exact ID; until then it is the ID field alone.
 */
async function setCodexModel(tile, model) {
  await tile.locator('.ui-hint').filter({ hasText: 'Loading models from your local Codex CLI' }).waitFor({ state: 'detached' });
  const field = tile.getByLabel('codex model', { exact: true });
  if (await field.evaluate((element) => element.tagName !== 'SELECT')) { await field.fill(model); return; }
  if (await field.locator(`option[value="${model}"]`).count()) { await field.selectOption(model); return; }
  await field.selectOption('other'); await tile.getByLabel('codex model ID', { exact: true }).fill(model);
}
module.exports = { setCodexModel, openView, openSettings, showAdvanced, addChannel, startTable, tileControl, runCommand, arrange, toggleExplorer };
