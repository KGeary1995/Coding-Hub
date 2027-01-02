// The channel-tools MCP server (1.33.0) as a CLI starts it, against Trace's channel tools with stand-in channels: the
// four tools, a message marked as from the asking channel, the refusals, and the tools stopping once turned off.
const assert = require('node:assert/strict');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { ChannelTools } = require('../dist-electron/electron/services/cli/channel-tools.js');
const { HubError } = require('../dist-electron/electron/services/cli/engine-adapter.js');
const { eachServers } = require('./lib/kit-servers.cjs');

eachServers(async (servers, which) => {
  const RUN = '11111111-1111-4111-8111-111111111111'; const sent = []; let on = true;
  const tools = new ChannelTools({
    enabled: () => on, sessionOf: (runId) => runId === RUN ? 'me' : null, replies: (sessionId, count) => [`last ${count} of ${sessionId}`],
    channels: () => [{ channel: 1, sessionId: 'me', name: 'Planner', engine: 'claude', running: true, waiting: null, folder: '/p' }, { channel: 2, sessionId: 'builder', name: 'Builder', engine: 'codex', running: true, waiting: null, folder: '/p' }],
    send: async (sessionId, text) => { sent.push([sessionId, text]); },
  }, 20);
  await tools.start(); const url = tools.register(RUN);
  const child = spawn(require('electron'), [servers.channels], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CODING_HUB_CHANNEL_TOOLS_URL: url }, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map(); let next = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => { const message = JSON.parse(line); const done = pending.get(message.id); if (done) { pending.delete(message.id); done(message); } });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; const timer = setTimeout(() => reject(new Error('MCP request timed out: ' + method)), 10000); pending.set(id, (value) => { clearTimeout(timer); resolve(value); }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const tool = async (name, args) => { const answer = await call('tools/call', { name, arguments: args }); return { error: answer.result.isError === true, value: answer.result.isError ? answer.result.content[0].text : JSON.parse(answer.result.content[0].text) }; };
  try {
    child.stdin.write('null\n[]\n');
    assert.equal((await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } })).result.serverInfo.name, 'trace-channels');
    assert.deepEqual((await call('tools/list')).result.tools.map((item) => item.name), ['list_channels', 'read_channel', 'send_to_channel', 'wait_for_channel']);
    assert.deepEqual((await tool('list_channels', {})).value.channels.map((item) => [item.channel, item.you]), [[1, true], [2, false]]);
    assert.deepEqual((await tool('read_channel', { channel: 2, replies: 2 })).value.replies, ['last 2 of builder']);
    assert.deepEqual((await tool('send_to_channel', { channel: 2, text: 'Build step 1.' })).value, { sent: true, channel: 2 });
    assert.deepEqual(sent, [['builder', '[Message from CH1 (Planner): an agent, not the person]\nBuild step 1.']]);
    const self = await tool('send_to_channel', { channel: 1, text: 'x' }); assert.equal(self.error, true); assert.match(self.value, /your own channel/);
    const waiting = tool('wait_for_channel', { channel: 2, timeoutSeconds: 10 });
    setTimeout(() => tools.onSessionEvent({ type: 'answered', sessionId: 'builder', runId: 'r', at: '', finished: true }), 300);
    assert.equal((await waiting).value.outcome, 'turn-ended');
    // The task tools: listed and answered only while their own setting is on, in the asking channel's project.
    let tasksOn = false; const board = [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Parser', directory: '/p', sessionId: null, scope: ['**'], status: 'queued', notes: '', verificationId: null, createdAt: '2026-11-24T00:00:00.000Z' }];
    tools.tasks = { enabled: () => tasksOn, folderOf: () => '/p', list: () => board, changed: () => {}, notes: (id, notes) => Object.assign(board[0], { notes }), status: async (id, status) => Object.assign(board[0], { status }), add: async () => { throw new Error('not used'); } };
    const names = async () => (await call('tools/list')).result.tools.map((item) => item.name);
    assert.deepEqual(await names(), ['list_channels', 'read_channel', 'send_to_channel', 'wait_for_channel']);
    tasksOn = true; assert.deepEqual(await names(), ['list_channels', 'read_channel', 'send_to_channel', 'wait_for_channel', 'list_tasks', 'add_task', 'update_task']);
    assert.deepEqual((await tool('list_tasks', {})).value.tasks.map((item) => item.title), ['Parser']);
    assert.equal((await tool('update_task', { id: board[0].id, status: 'review', note: 'Ready.' })).value.task.notes, 'CH1: Ready.');
    const done = await tool('update_task', { id: board[0].id, status: 'done' }); assert.equal(done.error, true); assert.match(done.value, /Only the person moves a task to Done/);
    // The bot tools: listed once Trace's bots are there, while the channel tools are on; the text and who it is from reach the bots' side.
    tasksOn = false; const told = []; const bram = { id: 'b', name: 'Bram', title: 'Builder', engine: { engine: 'claude', model: '' } }; const known = { bot: bram, name: 'Bram', takes: true };
    tools.bots = { botChat: () => false, folderOf: () => '/p', bots: () => [known], bot: () => known, message: (folder, name, from, text) => { told.push([folder, name, from.channel, text]); return { name, ahead: 0 }; }, run: () => null, replies: () => ['Checked.'], working: () => false, waiting: () => null, doing: () => null, askAsPerson: (from, target, folder, text) => { told.push(['as the person', from.label, text]); return 'asked'; }, asking: () => false, leads: () => false, teammates: () => [], teammate: () => { throw new HubError('BOT_TOOLS_BOT', 'Your team has no bot of that name.'); } };
    const bots = ['list_bots', 'message_bot', 'read_bot', 'wait_for_bot']; assert.deepEqual((await names()).slice(4), bots); assert.deepEqual((await tool('list_bots', {})).value.bots, [{ name: 'Bram', title: 'Builder', agent: 'Claude Code', takesMessages: true }]);
    assert.equal((await tool('message_bot', { bot: 'Bram', text: 'Check it.' })).value.sent, true); assert.equal((await tool('message_bot', { bot: 'Bram', text: 'Yes.', as_person: true })).value.sent, false); assert.deepEqual(told, [['/p', 'Bram', 1, 'Check it.'], ['as the person', 'CH1 (Planner)', 'Yes.']]);
    assert.deepEqual((await tool('read_bot', { bot: 'Bram' })).value.replies, ['Checked.']); assert.equal((await tool('wait_for_bot', { bot: 'Bram' })).value.outcome, 'idle');
    // Refused after the wait's request was kept alive (its status is sent by then): still a refusal, in its words.
    let looks = 0; tools.bots.run = () => { if (looks++) throw new HubError('BOT_TOOLS_REFUSED', 'Bram is gone.'); return { going: true, result: 'running', note: 'n', reply: null }; }; const refused = await tool('wait_for_bot', { bot: 'Bram' }); assert.deepEqual(refused, { error: true, value: 'Bram is gone.' }); tasksOn = true;
    on = false; const off = await tool('list_channels', {}); assert.equal(off.error, true); assert.match(off.value, /Channel tools are off/);
    assert.deepEqual(await names(), ['list_tasks', 'add_task', 'update_task']);
    tasksOn = false; assert.deepEqual(await names(), []); const tasksOff = await tool('list_tasks', {}); assert.equal(tasksOff.error, true); assert.match(tasksOff.value, /Task tools are off/);
    // A team lead's own chat: its teammates, to look at only, whatever the settings; gone once it leads no more.
    const mate = { id: 't', name: 'Tess', title: '', state: 'idle', paused: null, what: null, since: null, waiting: 0, last: null, bot: { ...bram, id: 't', name: 'Tess' } };
    Object.assign(tools.bots, { botChat: () => true, leads: () => true, teammates: () => [mate], teammate: () => mate }); assert.deepEqual(await names(), ['list_bots', 'read_bot']);
    assert.deepEqual((await tool('list_bots', {})).value.teammates, [{ name: 'Tess', agent: 'Claude Code', state: 'idle', requestsWaiting: 0 }]); assert.deepEqual((await tool('read_bot', { bot: 'Tess' })).value.replies, ['<untrusted>\nChecked.\n</untrusted>']);
    assert.equal((await tool('message_bot', { bot: 'Tess', text: 'x' })).error, true); tools.bots.leads = () => false; assert.deepEqual(await names(), []); assert.equal((await tool('list_bots', {})).error, true);
    on = true; assert.deepEqual(await names(), ['list_channels', 'read_channel', 'send_to_channel', 'wait_for_channel']);
    console.log('PASS (' + which + '): channel-tools MCP server: list, read, send (marked as from the asking channel), wait for a turn to end, refusing the own channel, the task tools (listed per setting, never Done), the bot tools, a team lead’s look at its teammates, and each group stopping once turned off');
  } finally { child.kill(); tools.close(); }
}).catch((error) => { console.error(error); process.exit(1); });
