// Opens a view by its name through Trace's sidebar (docs/plans/project-sidebar.md): Workspace is every open channel at once
// (the grid), a page is a link or an item of More, and Settings has a button beside More. Agent setup's pages (until 1.65 a menu of
// their own) are sections of Settings: their old names open their section. Search is the command field's.
/** Agent setup's old pages: the Settings section each is in, and the button in it that opens its own page, if any. */
const MOVED = { 'Accounts & connections': ['Accounts'], 'Agents': ['Agents'], 'Shared memory': ['Memory and rules', 'Open shared memory notes'], 'Shared rules': ['Memory and rules'], 'MCP servers': ['Tools'], 'Skills & plugins': ['Tools'] };
/** Settings → Appearance and keyboard → Show advanced tools (simple mode, 1.38.0): the smokes test the views and settings it hides. */
async function showAdvanced(page) {
  await openSettings(page, 'Appearance and keyboard', false);
  const box = page.getByRole('switch', { name: 'Show advanced tools', exact: true });
  if (await box.getAttribute('aria-checked') !== 'true') { await box.click(); await page.getByRole('switch', { name: 'Show advanced tools', exact: true, checked: true }).waitFor(); }
}
/** Every open channel at once, from wherever the window is. The button goes back to a new channel when the grid shows already. */
async function showGrid(page) {
  const button = page.getByRole('button', { name: 'See all channels at once', exact: true });
  if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
  await page.getByRole('heading', { name: 'All channels', exact: true }).waitFor();
}
/** Opens the project the folder picker is set to answer, from the start screen, and shows its channels. */
async function openProject(page) { await page.getByRole('button', { name: 'Open project', exact: true }).click(); await showGrid(page); }
async function openView(page, name, advanced = true) {
  if (name === 'Help & AI guide') name = 'Help and shortcuts';
  // With no project open the workspace is the start screen, which has no channels to show.
  if (name === 'Workspace') { await page.getByRole('link', { name: 'Trace home', exact: true }).click(); if (!await page.locator('.tr-empty').count()) await showGrid(page); return; }
  if (name === 'Settings') { await page.locator('.tr-sidebar').getByRole('button', { name: 'Settings', exact: true }).click(); await page.locator('.tr-settings').waitFor(); if (advanced) await showAdvanced(page); return; }
  if (MOVED[name]) { const [section, button] = MOVED[name]; if (advanced) await showAdvanced(page); await openSettings(page, section, false); if (button) await page.getByRole('button', { name: button, exact: true }).click(); return; }
  if (name === 'Search') { await runCommand(page, 'Search files, notes and rules'); return; }
  // The everyday pages are links in the sidebar, Projects the heading of its list; the others are items of More.
  const link = page.locator('.tr-sidebar').getByRole('link', { name, exact: true });
  if (await link.count()) { await link.click(); return; }
  // The button's name starts with the page it is on ("Verification profiles, More").
  await page.getByRole('button', { name: /^(.+, )?More$/ }).click();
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

/** The grid's Layout menu: `mode` is Columns, Rows or Grid. */
async function arrange(page, mode) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await page.getByRole('menuitemradio', { name: mode, exact: true }).click();
}
/** Shows or hides the explorer beside the channels, from More. */
async function toggleExplorer(page) {
  await page.getByRole('button', { name: /^(.+, )?More$/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show explorer', exact: true }).click();
}

/**
 * Settings shows one section at a time: opens Settings at the section with this name in its list (Agents, Accounts, …).
 * In a narrow window the list is behind the menu button at the top. `advanced`: Show advanced tools on first.
 */
async function openSettings(page, section, advanced = true) {
  if (!await page.locator('.tr-settings').count()) { await page.locator('.tr-sidebar').getByRole('button', { name: 'Settings', exact: true }).click(); await page.locator('.tr-settings').waitFor(); }
  if (advanced) await showAdvanced(page);
  const menu = page.locator('.tr-settings-menu');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await page.locator('#settings-sections .tr-settings-link').filter({ has: page.locator('.tr-settings-name').filter({ hasText: new RegExp(`^${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).click();
  await page.locator('#settings-section-title').filter({ hasText: new RegExp(`^${section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).waitFor();
}

/** Opens the start of a new channel at a kind: 'Chat', 'Terminal' or 'Round Table' (one New channel button since 1.116.0; the other two were in a menu beside it). */
async function newChannel(page, kind = 'Chat') {
  await page.locator('.tr-sidebar').getByRole('button', { name: 'New channel', exact: true }).click();
  await page.getByRole('group', { name: 'Kind of channel', exact: true }).getByRole('button', { name: kind, exact: true }).click();
}
/** A row of the start screen's Terminal or Round Table, by the name it shows. */
const wayRow = (page, name) => page.locator('.tr-new-ways > button').filter({ has: page.locator('strong').filter({ hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
/** Adds a terminal channel: 'Terminal' (a shell, which starts at once) or an agent in its own screen, not started. The grid shows after it, so every channel's tile is drawn. */
async function addChannel(page, engine = 'Claude Code') {
  await newChannel(page, 'Terminal');
  await wayRow(page, engine === 'Terminal' ? 'Plain terminal' : engine).click(); await page.locator('.focused-session').waitFor(); await showGrid(page);
}
/** Starts a chat as a person does: what it should do is its first message. `agent`: the choice under the box ("Claude Code"). `level`: what it may do, else as it stands (Allow edits). The grid shows after it. */
async function startChat(page, agent, text, level) {
  await newChannel(page); const pick = page.getByLabel('Agent and account', { exact: true });
  await pick.selectOption(await pick.locator('option').filter({ hasText: new RegExp(`^${agent}`) }).first().getAttribute('value'));
  if (level) await page.getByLabel('What it may do', { exact: true }).selectOption(level);
  await page.locator('.tr-new textarea').fill(text); await page.locator('.tr-new textarea').press('Enter'); await page.locator('.focused-session').waitFor(); await showGrid(page);
}

/**
 * Starts a Round Table from the same screen: the row opens the setup panel (seats, models, presets) with that kind's
 * table chosen, and Start Round Table starts it as it is. `setup`: changes made in the panel first.
 */
async function startTable(page, item = 'Round Table', setup) {
  const panel = await tableSetup(page, item);
  if (setup) await setup(panel);
  await panel.getByRole('button', { name: 'Start Round Table', exact: true }).click();
  await panel.waitFor({ state: 'detached' }); await page.locator('.focused-session').waitFor(); await showGrid(page);
}
/** The setup panel of a new Round Table: 'Round Table' (a discussion) or 'Round Table (hierarchy)'. */
async function tableSetup(page, item = 'Round Table') {
  await newChannel(page, 'Round Table'); await wayRow(page, item === 'Round Table (hierarchy)' ? 'Plan and build' : 'Discuss').click();
  const panel = page.locator('dialog.table-setup'); await panel.waitFor(); return panel;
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
module.exports = { setCodexModel, openView, openSettings, showAdvanced, addChannel, startTable, tileControl, runCommand, arrange, toggleExplorer, showGrid, newChannel, startChat, tableSetup, wayRow, openProject };
