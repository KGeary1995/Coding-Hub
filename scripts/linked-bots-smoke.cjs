const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { removeFolder } = require('./lib/cleanup.cjs');
const { NO_DRIVE } = require('./lib/no-drive.cjs');
// Another computer's Bots on its tab, end to end: a stand-in computer answers the link's own routes, and the tab lists its
// teams and bots with what each is doing, opens a team's room and writes to it, a bot's chat, a lesson that waits and its
// skills, pauses a bot and a team, and in a narrow window shows the list first, then what is chosen with a way back.
// CODING_HUB_LINKED_SCREENSHOTS=<folder> keeps a picture of each view at each size.
const MAC = '6c119c8a-b055-4476-b16f-b3e50e873bb8'; const TOKEN = 'a'.repeat(43); const SHOTS = process.env.CODING_HUB_LINKED_SCREENSHOTS;
const TEAM = `t${'ab'.repeat(10)}`; const SITE = `t${'cd'.repeat(10)}`; const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** The host takes a bot, a lesson and a job only by a UUID: each name's own. */
const uuid = (name) => { const hex = require('node:crypto').createHash('sha256').update(name).digest('hex'); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };
/** Just enough of the other computer: its bots, their chats, a room and skills, changed by what the tab asks. */
function computer() {
  const asked = []; const made = { asked, lists: 0 };
  const bot = (id, name, title, teamKey, more = {}) => ({ id: uuid(id), name, title, teamKey, agent: 'Claude Code', state: 'idle', doing: 'Ready', paused: false, avatar: { initial: name[0], color: '#4c9aff' }, chatSessionId: uuid(`chat-${id}`), lastRun: { at: ago(90), result: 'done', note: '' }, nextAt: new Date(Date.now() + 7_200_000).toISOString(), routines: [{ id: uuid(`${id}-r1`), name: 'Morning check', trigger: 'Weekdays at 8:00', paused: false }], ...more });
  const state = { pausedAll: false, teams: [{ key: TEAM, name: 'Payments', paused: false, lead: uuid('scout') }, { key: SITE, name: 'Website', paused: false, lead: null }, { key: 'own', name: 'Not in a project', paused: false, lead: null, own: true }], bots: [
    bot('scout', 'Scout', 'Team lead', TEAM, { state: 'running', doing: 'Working on Morning check' }),
    bot('vera', 'Vera', 'Reviewer', TEAM, { needs: 1, doing: 'Wants to keep a lesson', waiting: [{ kind: 'lesson', id: uuid('l1'), routine: 'Morning check', at: ago(30), text: 'Run the type check before the unit tests: it fails faster.' }], learned: [{ kind: 'lesson', status: 'saved', routine: 'Morning check', at: ago(3000), text: 'Keep summaries under five lines.' }] }),
    bot('tess', 'Tess', 'Tester', TEAM, { agent: 'Codex', lastRun: { at: ago(20), result: 'failed', note: '' } }),
    bot('otto', 'Otto', 'Release notes', TEAM, { state: 'paused', doing: 'Paused', paused: true, nextAt: null }),
    bot('ivy', 'Ivy', 'Content editor with quite a long title', SITE, { routines: [] , lastRun: null, nextAt: null }), bot('max', 'Max', 'Accessibility', SITE, { state: 'queued', doing: 'Waiting to start' }),
    bot('solo', 'Solo', '', 'own')] };
  const chats = () => state.bots.map((item) => ({ botId: item.id, name: item.name, sessionId: item.chatSessionId, running: ['Scout', 'Tess'].includes(item.name), runId: ['Scout', 'Tess'].includes(item.name) ? uuid(`run-${item.name}`) : null, busy: item.name === 'Scout', waiting: item.name === 'Tess' ? 'Approve Bash: npm test' : null, workspace: false, engine: item.agent === 'Codex' ? 'codex' : 'claude' }));
  const messages = [{ kind: 'person', id: uuid('p1'), at: ago(12), text: 'Is the refund flow ready to ship?', ask: 'Is the refund flow ready to ship?' }, { kind: 'handoff', id: uuid('h1'), at: ago(11), fromName: 'Scout', toName: 'Tess', note: 'Run the refund tests.' },
    { kind: 'work', id: uuid('w1'), at: ago(11), botId: uuid('vera'), name: 'Vera', request: uuid('p1'), state: 'done', text: 'The diff is sound. One question: partial refunds round down, is that meant?' }, { kind: 'work', id: uuid('w2'), at: ago(10), botId: uuid('tess'), name: 'Tess', request: uuid('p1'), state: 'working' }];
  const skills = [{ name: 'Review a diff', description: 'When asked to review', instructions: 'Read the whole file first.\nThen list problems, worst first.' }];
  const room = (key) => ({ team: state.teams.find((team) => team.key === key), messages: key === TEAM ? messages : [], working: key === TEAM && messages.some((item) => item.state === 'working') ? [{ botId: uuid('tess'), work: uuid('w2'), state: 'working' }] : [] });
  const act = (request) => { const target = state.bots.find((item) => item.id === request.botId); const team = state.teams.find((item) => item.key === request.team);
    if (request.action === 'pause' || request.action === 'resume') { target.paused = request.action === 'pause'; target.state = target.paused ? 'paused' : 'idle'; target.doing = target.paused ? 'Paused' : 'Ready'; }
    if (request.action === 'team-pause' || request.action === 'team-resume') { team.paused = request.action === 'team-pause'; for (const item of state.bots.filter((bot) => bot.teamKey === team.key)) { item.state = team.paused || item.paused ? 'paused' : 'idle'; item.doing = item.paused ? 'Paused' : team.paused ? 'Paused with the team' : 'Ready'; if (team.paused) item.teamPaused = true; else delete item.teamPaused; } }
    if (request.action === 'lesson-approve') { delete target.waiting; delete target.needs; target.doing = 'Ready'; } return {}; };
  const asks = () => state.bots.filter((item) => item.waiting).map((item) => ({ botId: item.id, name: item.name, team: 'Payments', asks: 'Wants to keep a lesson' }));
  let listed = []; const told = () => `event: channels\ndata: ${JSON.stringify(listed)}\n\n`;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x'); const answer = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return answer(401, { error: 'Not paired.' });
    let body = ''; for await (const part of request) body += part; const sent = body ? JSON.parse(body) : null; if (request.method === 'POST') asked.push({ path: url.pathname, sent });
    if (url.pathname === '/api/stream') { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.write(told()); made.say = (channels) => { listed = channels; response.write(told()); }; made.chat = (sessionId, runId, event) => response.write(`event: chat\ndata: ${JSON.stringify({ sessionId, runId, event })}\n\n`); return; }
    if (url.pathname === '/api/bots') { made.lists += 1; return answer(200, state); }
    if (url.pathname === '/api/bot-chats') return answer(200, chats());
    if (url.pathname === '/api/bot-asks') return answer(200, asks());
    // Its projects, and a channel added in one of them, set, started and written to from here.
    if (url.pathname === '/api/projects') return answer(200, { projects: [{ directory: '/work/payments', name: 'payments', open: true }, { directory: '/work/site', name: 'site', open: false }] });
    if (url.pathname === '/api/start-models') { made.modelsFor = Object.fromEntries(url.searchParams); return answer(200, { models: [{ id: 'gpt-there', name: 'GPT There', efforts: ['low', 'high'] }], defaults: { model: 'gpt-there', effort: 'low' } }); }
    if (url.pathname === '/api/channel-add') { made.say([...listed, { sessionId: 'there-new', channel: 9, title: 'Codex', engine: sent.engine, runId: null, running: false, attention: null, cols: null, rows: null, chat: true, directory: sent.directory }]); return answer(200, { ok: true }); }
    if (url.pathname === '/api/channel-settings') { made.say(listed.map((item) => item.sessionId === sent.sessionId ? { ...item, title: sent.title } : item)); return answer(200, { sessionId: sent.sessionId, title: sent.title, engine: 'codex', chat: true, running: false, permissions: sent.permissions, models: [] }); }
    if (url.pathname === '/api/control') { made.say(listed.map((item) => item.sessionId === sent.sessionId ? { ...item, running: true, runId: uuid('run-new') } : item)); return answer(200, { ok: true }); }
    if (url.pathname === '/api/chat') {
      answer(200, { ok: true }); if (sent.sessionId !== 'side-1' || sent.action !== 'send') return;
      for (const event of [{ type: 'user', text: sent.text, images: 0 }, { type: 'assistant', messageId: 'a1', blocks: [{ type: 'text', text: 'It is in footer.html.' }] }, { type: 'done', isError: false, error: null }]) made.chat('side-1', uuid('run-side'), event); return;
    }
    // Undo last turn there: the files change once between its question and the answer to it.
    if (url.pathname === '/api/undo') {
      const status = (more) => ({ sessionId: sent.sessionId, available: true, canUndo: false, canRedo: false, ...more }); made.undone ??= 0;
      if (sent.sessionId !== 'there-new') return answer(200, status({})); if (sent.action === 'undo-status') return answer(200, status(made.undone > 1 ? { canRedo: true } : { canUndo: true }));
      if (sent.action === 'undo-preview') return answer(200, { files: 1 + made.undone, others: [], token: String(made.undone).repeat(64) });
      made.undone += 1; return made.undone === 1 ? answer(409, { error: 'The files changed.', code: 'UNDO_STALE' }) : answer(200, { files: 2, status: status({ canRedo: true }) });
    }
    if (url.pathname === '/api/aside') { made.say(listed.map((item) => { const { side: _side, ...rest } = item; return item.sessionId === sent.sessionId && sent.open ? { ...rest, side: { id: 'side-1', engine: 'codex', agent: 'Codex', runId: uuid('run-side'), status: 'running', error: null } } : rest; })); return answer(200, { ok: true }); }
    if (url.pathname === '/api/bot-room') return answer(200, room(url.searchParams.get('team')));
    if (url.pathname === '/api/bot-room-send') { messages.push({ kind: 'person', id: uuid(`p${messages.length}`), at: ago(0), text: sent.text, ask: sent.text }); return answer(200, room(sent.team)); }
    if (url.pathname === '/api/bot-room-stop') { messages.find((item) => item.id === sent.work).state = 'stopped'; return answer(200, { ...room(sent.team), stopped: { running: true, waiting: 0 } }); }
    if (url.pathname === '/api/bot-action') return answer(200, act(sent));
    if (url.pathname === '/api/bot-settings') return answer(200, { id: url.searchParams.get('botId'), name: 'Vera', skills, offered: [] });
    answer(404, { error: 'Not found.' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(Object.assign(made, { server, url: `http://127.0.0.1:${server.address().port}/` }))));
}

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-linked-bots-'))); const storage = path.join(root, 'storage'); await fs.mkdir(storage, { recursive: true }); if (SHOTS) await fs.mkdir(SHOTS, { recursive: true });
  const other = await computer();
  await fs.writeFile(path.join(storage, 'linked-computers.json'), JSON.stringify([{ id: MAC, name: 'Test-Mac', url: other.url, token: TOKEN, linkedAt: new Date().toISOString() }]));
  const env = { ...process.env, ...NO_DRIVE, CODING_HUB_STORAGE_DIR: storage, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'), CODING_HUB_TEST_SCREEN_PORT: '9' }; delete env.ELECTRON_RUN_AS_NODE;
  const args = ['--user-data-dir=' + path.join(root, 'profile'), path.resolve(__dirname, '..'), '--production'];
  if (process.env.CODING_HUB_TEST_NO_SANDBOX === '1') args.unshift('--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage');
  let app;
  try {
    app = await _electron.launch({ executablePath: require('electron'), args, env }); const page = await app.firstWindow(); page.setDefaultTimeout(15000); await page.waitForSelector('.tr-empty, .session-tile, .tr-new');
    const size = async (width, height) => { await app.evaluate(({ BrowserWindow }, box) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(320, 320); window.setContentSize(box.width, box.height); }, { width, height }); await page.waitForFunction((wide) => Math.abs(innerWidth - wide) < 3, width); };
    const shot = async (name) => { if (!SHOTS) return; await page.waitForTimeout(300); const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')); await fs.writeFile(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64')); };
    /** Nothing is wider than the tab: a part cut off at its edge fails here, whatever the size. */
    const fits = async (what) => { const wide = await page.evaluate(() => [...document.querySelectorAll('.linked-computer, .linked-bots, .linked-bots-body, .linked-bot-roster, .linked-bots-main, .linked-bot-panel')].filter((node) => node.offsetParent && node.scrollWidth > node.clientWidth + 1).map((node) => node.className)); assert.deepEqual(wide, [], `${what}: nothing runs off its side`); };
    await size(1440, 900);
    // Its bots that wait are under Needs you here, each once; a row opens that computer's page at the bot.
    const needing = page.locator('.tr-side-needing'); await needing.getByText('Tess on Test-Mac needs you', { exact: true }).waitFor(); await needing.getByText('Wants to keep a lesson.', { exact: true }).waitFor(); assert.equal(await needing.locator('.tr-side-row').count(), 2); await shot('1440-needs-bots');
    await needing.getByText('Vera on Test-Mac', { exact: true }).click(); await page.getByRole('region', { name: 'Vera on Test-Mac', exact: true }).waitFor(); await page.locator('.tr-computer').getByText('2 waiting', { exact: true }).waitFor();
    await needing.getByText('Tess on Test-Mac needs you', { exact: true }).click(); await page.getByRole('region', { name: 'Tess on Test-Mac', exact: true }).waitFor();
    await page.getByRole('navigation', { name: "Test-Mac's views", exact: true }).getByRole('button', { name: 'Channels', exact: true }).click(); await page.locator('.linked-bot-chats').getByText('Tess', { exact: false }).first().waitFor(); await page.getByRole('navigation', { name: "Test-Mac's views", exact: true }).getByRole('button', { name: 'Bots', exact: true }).click(); await page.getByRole('region', { name: 'Payments team room on Test-Mac', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Trace home', exact: true }).click(); await page.locator('.tr-side-row.tr-computer', { hasText: 'Test-Mac' }).click();
    const views = page.getByRole('navigation', { name: "Test-Mac's views", exact: true }); await shot('1440-channels');
    await views.getByRole('button', { name: 'Bots', exact: true }).click();
    const list = page.getByRole('navigation', { name: 'Teams and bots on Test-Mac', exact: true }); const row = (name) => list.locator('.bot-member').filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
    // The first team's room opens beside the list; what a chat there waits for is said over the list's own word.
    const room = page.getByRole('region', { name: 'Payments team room on Test-Mac', exact: true }); await room.getByText('Is the refund flow ready to ship?', { exact: true }).first().waitFor();
    await row('Tess').getByText('Needs you: Approve Bash: npm test', { exact: true }).waitFor(); assert.equal(await list.locator('.bot-member').count(), 9, 'Seven bots and two rooms'); await list.getByText('4 bots · 2 things wait for you · led by Scout', { exact: true }).waitFor(); await fits('The room'); await shot('1440-room');
    await room.getByRole('textbox').fill('Ship it on Friday.'); await room.getByRole('button', { name: 'Send', exact: true }).click(); await room.getByText('Ship it on Friday.', { exact: true }).waitFor();
    await room.getByRole('button', { name: 'Stop Tess’s work on this request', exact: true }).click(); await room.getByText('Stopped', { exact: true }).waitFor();
    // A bot with something waiting opens on its Overview; approving it is asked there and the count goes.
    await row('Vera').click(); const vera = page.getByRole('region', { name: 'Vera on Test-Mac', exact: true }); await vera.getByText('Run the type check before', { exact: false }).waitFor(); assert.deepEqual(await list.locator('[aria-current="true"] b').allTextContents(), ['Vera'], 'Only what is open is marked in the list'); await fits('Overview'); await shot('1440-overview');
    await vera.getByRole('button', { name: 'Approve Vera’s lesson from Morning check', exact: true }).click(); await vera.getByRole('button', { name: 'Approve Vera’s lesson from Morning check', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await vera.getByRole('tab', { name: 'Overview', exact: true }).getAttribute('aria-selected'), 'true', 'The part shown stays as the list is read again');
    // The keyboard goes along the parts, and a skill being written is there still after a look at the chat.
    await vera.getByRole('tab', { name: 'Overview', exact: true }).focus(); await page.keyboard.press('ArrowRight'); await vera.getByText('Review a diff', { exact: true }).waitFor(); await vera.getByRole('button', { name: 'Add a skill', exact: true }).click(); await vera.getByLabel('Skill name').fill('Half written'); await shot('1440-skills');
    await vera.getByRole('tab', { name: 'Chat', exact: true }).click(); await vera.locator('.linked-chat').waitFor(); await fits('Chat'); await shot('1440-chat'); await vera.getByRole('tab', { name: 'Skills', exact: true }).click(); assert.equal(await vera.getByLabel('Skill name').inputValue(), 'Half written');
    const reads = other.lists; await page.locator('.linked-history-head').getByRole('button', { name: 'Refresh', exact: true }).click(); for (let tries = 0; other.lists === reads && tries < 100; tries++) await page.waitForTimeout(50); assert.ok(other.lists > reads, 'Refresh reads the list'); await page.waitForTimeout(200); assert.equal(await vera.getByLabel('Skill name').inputValue(), 'Half written', 'Refresh keeps what is being written');
    await vera.getByRole('button', { name: 'Pause Vera', exact: true }).click(); await vera.getByRole('button', { name: 'Resume Vera', exact: true }).waitFor(); await row('Vera').getByText('Paused', { exact: true }).waitFor();
    await list.getByRole('button', { name: 'Pause the team Website', exact: true }).click(); await list.getByRole('button', { name: 'Resume the team Website', exact: true }).waitFor(); await row('Max').getByText('Paused with the team', { exact: true }).waitFor();
    assert.deepEqual(other.asked.filter((item) => item.path === '/api/bot-action').map((item) => item.sent.action), ['lesson-approve', 'pause', 'team-pause'], 'Each change is asked of that computer once');
    // Other sizes: beside each other down to a small window; narrower, the list, then what is chosen with a way back.
    for (const [width, height] of [[2560, 1440], [1180, 760]]) { await size(width, height); await fits(`${width}`); await shot(`${width}-skills`); await list.getByRole('button', { name: 'Open Payments’s team room', exact: true }).click(); await room.getByRole('textbox').waitFor(); await fits(`${width} room`); await shot(`${width}-room`); }
    await size(640, 800); await room.getByRole('button', { name: 'Bots', exact: true }).click(); await list.waitFor(); assert.equal(await room.isVisible(), false, 'The list alone'); await fits('Narrow list'); assert.equal(await views.evaluate((node) => node.scrollWidth <= node.clientWidth), true, 'Every view is in sight in a small window'); await shot('640-list');
    await row('Tess').click(); const tess = page.getByRole('region', { name: 'Tess on Test-Mac', exact: true }); await tess.waitFor(); assert.equal(await list.isVisible(), false, 'The bot alone'); await fits('Narrow bot'); await shot('640-bot');
    await views.getByRole('button', { name: 'Channels', exact: true }).click(); await page.getByText('No channels on Test-Mac', { exact: true }).waitFor();
    // Its channels: one marked finished there is put away here too, and is not counted.
    await size(1440, 900); const channel = (number, more) => ({ sessionId: `there-${number}`, channel: number, title: `Work ${number}`, engine: 'claude', runId: null, running: false, attention: null, cols: null, rows: null, chat: true, ...more });
    const list3 = [channel(1, {}), channel(2, { finished: true, failed: 'exit 1' }), channel(3, { running: true, runId: 'r3' })]; other.say(list3);
    const grid = page.locator('.linked-grid .linked-tile'); await grid.nth(1).waitFor(); assert.equal(await grid.count(), 2, 'The finished one has no tile'); await page.locator('.tr-computer[title="Test-Mac: connected · 2 channels"]').waitFor();
    await page.getByRole('button', { name: '1 finished', exact: true }).click(); await grid.nth(2).getByText('Finished', { exact: true }).waitFor(); await shot('1440-finished'); await page.getByRole('button', { name: 'Hide finished', exact: true }).click();
    // Its channels are listed under its row once asked for, the finished ones put away there too; one opens its page at it.
    const mac = page.locator('[data-computer="Test-Mac"]'); assert.equal(await mac.locator('[data-there]').count(), 0); await mac.getByRole('button', { name: 'Channels on Test-Mac', exact: true }).click(); assert.deepEqual(await mac.locator('[data-there] .tr-side-title').allTextContents(), ['Work 1', 'Work 3']);
    await mac.getByRole('button', { name: '1 finished', exact: true }).click(); assert.equal(await mac.locator('[data-there]').count(), 3); await shot('1440-listed');
    // A finished one opened from here is shown on its page, which had it put away.
    await mac.locator('[data-there="there-2"]').click(); await page.waitForFunction(() => document.activeElement?.getAttribute('data-linked') === 'there-2'); await page.locator('.linked-finished').click(); await page.waitForFunction(() => document.querySelectorAll('.linked-grid .linked-tile').length === 2); await mac.getByRole('button', { name: 'Hide finished', exact: true }).click();
    // Renamed and stopped there from its line here, with a right click.
    const asks = other.asked.length; await mac.locator('[data-there="there-1"]').click({ button: 'right' }); await page.locator('.tr-row-menu').getByRole('menuitem', { name: 'Rename', exact: true }).click(); await mac.locator('.renaming input').fill('Fix the header'); await page.keyboard.press('Enter');
    await mac.locator('[data-there="there-3"]').click({ button: 'right' }); await shot('1440-line-menu'); await page.locator('.tr-row-menu').getByRole('menuitem', { name: 'Stop', exact: true }).click();
    for (let tries = 0; tries < 50 && other.asked.slice(asks).filter((item) => ['/api/channel-settings', '/api/control'].includes(item.path)).length < 2; tries++) await page.waitForTimeout(100);
    assert.deepEqual(other.asked.slice(asks).filter((item) => ['/api/channel-settings', '/api/control'].includes(item.path)).map((item) => item.sent), [{ sessionId: 'there-1', title: 'Fix the header' }, { sessionId: 'there-3', control: 'stop' }]);
    await views.getByRole('button', { name: 'Bots', exact: true }).click(); await mac.locator('[data-there="there-3"]').click(); await page.waitForFunction(() => document.activeElement?.getAttribute('data-linked') === 'there-3');
    // Its screen has the window's whole width; the sidebar lies over it when asked for, and Needs you there still says what waits.
    const wide = () => page.evaluate(() => document.querySelector('.linked-computer').getBoundingClientRect().left); assert.ok(await wide() > 200);
    await views.getByRole('button', { name: 'Screen', exact: true }).click(); await page.locator('.tr-sidebar').waitFor({ state: 'detached' }); assert.ok(await wide() < 20, 'The screen starts at the window’s edge'); await shot('1440-screen');
    await page.getByRole('button', { name: 'Show the sidebar', exact: true }).click(); await page.locator('.app-shell.drawer > .tr-sidebar').waitFor(); assert.ok(await wide() < 20, 'The sidebar over it moves nothing'); await shot('1440-screen-sidebar');
    // A channel there that needs the person: its row leaves the screen for the channel itself, with the focus.
    other.say([...list3.slice(0, 2), { ...list3[2], attention: 'Approve Bash: npm test' }]); await page.locator('.tr-side-needing').getByText('Test-Mac CH3 needs approval', { exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-linked') === 'there-3'); await page.locator('.app-shell:not(.drawer) > .tr-sidebar').waitFor(); assert.ok(await wide() > 200, 'The sidebar is beside the page again');
    assert.equal(await views.getByRole('button', { name: 'Channels', exact: true }).getAttribute('aria-current'), 'page'); await shot('1440-need');
    // A new channel started there from here: in one of its projects, named and at its level before it starts, then told the job. A project's own + is this computer's again.
    await page.getByRole('button', { name: /^New channel/ }).first().click(); await page.getByText('Use channels without a project', { exact: true }).click(); await page.getByLabel('Computer', { exact: true }).selectOption({ label: 'Test-Mac' }); await page.getByLabel('Project', { exact: true }).selectOption({ label: 'site' }); assert.equal(await page.getByLabel('Where it works', { exact: true }).count(), 0, 'Its own copy is not offered there');
    assert.deepEqual(await page.getByLabel('Agent and account', { exact: true }).locator('option').allTextContents(), ['Claude Code', 'Codex', 'Gemini']); await page.getByLabel('Agent and account', { exact: true }).selectOption({ label: 'Codex' }); await page.getByLabel('What it may do', { exact: true }).selectOption('ask');
    // The models are that computer's own, for the project chosen there; the effort follows the model.
    const choice = page.locator('.tr-new .chat-model'); await choice.click(); await page.getByRole('menuitemradio', { name: 'GPT There', exact: true }).waitFor(); assert.deepEqual(other.modelsFor, { engine: 'codex', directory: '/work/site' }); await shot('1440-models-there'); await page.getByRole('menuitemradio', { name: 'GPT There', exact: true }).click();
    await choice.click(); await page.getByRole('menuitemradio', { name: 'High effort', exact: true }).click(); assert.match(await choice.getAttribute('aria-label'), /High effort/);
    await page.locator('.tr-new textarea').fill('Fix the footer links'); await shot('1440-start-there'); await size(700, 800); assert.equal(await page.evaluate(() => document.querySelector('.tr-new').scrollWidth <= document.querySelector('.tr-new').clientWidth), true); await shot('700-start-there'); await size(1440, 900);
    const from = other.asked.length; await page.locator('.tr-new textarea').press('Enter'); await page.waitForFunction(() => document.activeElement?.getAttribute('data-linked') === 'there-new'); await mac.locator('[data-there="there-new"]').getByText('Fix the footer links', { exact: true }).waitFor(); await shot('1440-started-there');
    assert.deepEqual(other.asked.slice(from).filter((item) => ['/api/channel-add', '/api/channel-settings', '/api/control', '/api/chat'].includes(item.path)).map((item) => item.sent), [{ engine: 'codex', chat: true, directory: '/work/site' }, { sessionId: 'there-new', title: 'Fix the footer links', permissions: 'ask', model: 'gpt-there', effort: 'high' }, { sessionId: 'there-new', control: 'start' }, { action: 'send', sessionId: 'there-new', runId: uuid('run-new'), text: 'Fix the footer links', images: [] }]);
    // Undo last turn on its tile, asked again as the files there changed meanwhile; then a side question there, answered in its panel, added to the chat and closed.
    const tile = page.locator('[data-linked="there-new"]'); other.say([{ sessionId: 'there-new', channel: 9, title: 'Fix the footer links', engine: 'codex', runId: uuid('run-new'), running: true, ready: true, attention: null, cols: null, rows: null, chat: true, directory: '/work/site', aside: true }]);
    await tile.getByRole('button', { name: 'Undo last turn', exact: true }).click(); await tile.getByText("Put the files back as they were before CH9's last turn? 1 file changes.", { exact: true }).waitFor(); await shot('1440-undo-there'); await tile.getByRole('button', { name: 'Undo last turn', exact: true }).click();
    await tile.getByText('The files changed since you were asked', { exact: false }).waitFor(); await tile.getByRole('button', { name: 'Undo last turn', exact: true }).click(); await tile.getByText('Files restored. The agent is told with your next message.', { exact: true }).waitFor(); await tile.getByRole('button', { name: 'Redo', exact: true }).waitFor();
    await tile.getByRole('textbox', { name: 'Message to Codex', exact: true }).fill('/btw Which file is it in?'); await page.keyboard.press('Enter'); const aside = tile.getByRole('region', { name: 'Side question', exact: true });
    await aside.getByText('Which file is it in?', { exact: true }).waitFor(); await aside.getByText('It is in footer.html.', { exact: true }).waitFor(); await fits('Side question'); await shot('1440-side-there');
    const said = other.asked.length; await aside.getByRole('button', { name: 'Add to chat', exact: true }).click(); await aside.getByRole('button', { name: 'Close the side question', exact: true }).click(); await aside.waitFor({ state: 'detached' });
    assert.deepEqual(other.asked.slice(said).filter((item) => ['/api/chat', '/api/aside'].includes(item.path)).map((item) => [item.path, item.sent.sessionId, item.sent.open ?? item.sent.action]), [['/api/chat', 'there-new', 'send'], ['/api/aside', 'there-new', false]]);
    await page.getByRole('button', { name: /^New channel/ }).first().click(); assert.equal(await page.getByLabel('Computer', { exact: true }).inputValue(), '', 'The next one starts here again'); assert.equal(await page.locator('.tr-new textarea').inputValue(), '');
    console.log('PASS: another computer’s Bots on its tab (teams, rooms, what each bot is doing, a lesson, skills, pauses, four window sizes, the way back), a finished channel put away, its screen’s width, a channel there that needs the person, its bots under Needs you, its channels in the sidebar, a channel started there from here, and Undo last turn and a side question on it.');
  } finally { await app?.close().catch(() => {}); other.server.closeAllConnections(); other.server.close(); await removeFolder(root); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
