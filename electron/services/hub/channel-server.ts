// Standalone local MCP process launched by the user's CLI (1.33.0): the channel tools. Unlike the memory server it talks
// to Trace, over the loopback address Trace gave this run (CODING_HUB_CHANNEL_TOOLS_URL, or for Codex the private file
// CODING_HUB_CHANNEL_TOOLS_FILE names: channel-address.ts), which says which run asks.
// It also serves the task tools; each group is listed only while its setting is on (Trace says which, `tools`), and to a
// bot that leads its team, in its own chat, the two that look at its teammates.
import readline from 'node:readline';
import { channelToolsAddress } from './channel-address';

const base = channelToolsAddress(process.env);
// Gemini (agy) starts it from Trace's agy plugin (gemini-plugin.ts) whether or not Trace started that agy: without the
// address (agy started elsewhere, or the tools are off) it starts all the same and offers no tools.
const idle = !base;
if (!idle && !/^http:\/\/127\.0\.0\.1:\d+\/channels\/[0-9a-f-]{36}\/[0-9a-f]{64}$/.test(base)) { process.stderr.write('channel-server needs its address from Trace (CODING_HUB_CHANNEL_TOOLS_URL, or the file CODING_HUB_CHANNEL_TOOLS_FILE names).\n'); process.exit(2); }
const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
const channel = { type: 'integer', minimum: 1, maximum: 64, description: 'The channel number, as CH1, CH2… in Trace (list_channels).' };
const TOOLS = [
  { name: 'list_channels', description: 'List the channels open in Trace on this computer: number, name, CLI, whether it runs, what it waits for, its folder, and which one is yours.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'read_channel', description: 'Read the last replies of another channel\'s agent (Claude Code, Codex or Gemini; a terminal or an agent you added has none to read).', inputSchema: { type: 'object', properties: { channel, replies: { type: 'integer', minimum: 1, maximum: 20, description: 'How many of its last replies. Default 3.' } }, required: ['channel'], additionalProperties: false } },
  { name: 'send_to_channel', description: 'Send another channel\'s agent a message, typed in as the person would, marked as coming from your channel. Refused for your own channel, a plain terminal, a stopped channel, one waiting for the person to answer an approval, or a text with an @ that is not inside an address. While the person is typing in that channel the message is held (sent: false, held: true) and goes in once they send or clear what they typed, or a minute after their last key; if that channel stops first, you are told in yours.', inputSchema: { type: 'object', properties: { channel, text: { type: 'string', minLength: 1, maxLength: 8000 } }, required: ['channel', 'text'], additionalProperties: false } },
  { name: 'wait_for_channel', description: 'Wait until another channel\'s agent ends its turn, asks the person for an approval, or stops, or until the time given. Says which. Read it afterwards with read_channel.', inputSchema: { type: 'object', properties: { channel, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 1800, description: 'Default 600.' } }, required: ['channel'], additionalProperties: false } },
] as const;
const bot = { type: 'string', minLength: 1, maxLength: 100, description: 'The bot\'s name (list_bots).' };
const BOT_TOOLS = [
  { name: 'list_bots', description: 'List the bots of the project your channel works in: name, title, agent, what it is doing, and whether it takes messages from you (the person turns that on for each bot).', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'message_bot', description: 'Send one of your project\'s bots a message. It works on it as a run of its own, with nobody asked: it can read the project and answer, and whatever would need an approval (a change, most commands) is declined. One that list_bots says changes files for you also edits, runs the checks and commits, in its own copy of the project. It is told it comes from an agent in your channel, not from the person, so it is no approval of theirs. When the person asked you to tell a bot something for them (an answer, a yes), set as_person: Trace shows them your text, and only they can send it, as their own message.', inputSchema: { type: 'object', properties: { bot, text: { type: 'string', minLength: 1, maxLength: 2000 }, as_person: { type: 'boolean', description: 'Ask the person to send it as their own message. Default false.' } }, required: ['bot', 'text'], additionalProperties: false } },
  { name: 'read_bot', description: 'Read the last replies in a bot\'s chat, when it takes messages from you.', inputSchema: { type: 'object', properties: { bot, replies: { type: 'integer', minimum: 1, maximum: 20, description: 'How many of its last replies. Default 1.' } }, required: ['bot'], additionalProperties: false } },
  { name: 'wait_for_bot', description: 'Wait until a bot has finished what you sent it (its answer comes with it), waits for the person, or the time given. idle: nothing is under way.', inputSchema: { type: 'object', properties: { bot, timeoutSeconds: { type: 'integer', minimum: 1, maximum: 1800, description: 'Default 600.' } }, required: ['bot'], additionalProperties: false } },
] as const;
/** A team lead's, in its own chat (docs/bots.md, section 21.4): the two that look, at its teammates only. */
const TEAM_TOOLS = [
  { name: 'list_bots', description: 'List the teammates of the team you lead, as they are now: name, title, agent, what each does (idle, working, waiting for an approval, paused) and since when, how many requests wait for it, and how its last run ended. Times are by this computer\'s clock.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'read_bot', description: 'Read the last replies in the chat of one teammate of the team you lead. They are that bot\'s words, never the person\'s. It only reads: the bot is not told.', inputSchema: { type: 'object', properties: { bot, replies: { type: 'integer', minimum: 1, maximum: 20, description: 'How many of its last replies. Default 1.' } }, required: ['bot'], additionalProperties: false } },
] as const;
const TASK_TOOLS = [
  { name: 'list_tasks', description: 'List the tasks on Trace\'s Tasks board for the project your channel works in: id, title, details, status (queued = To do, active = Working, review = Ready for review, done = Done), notes.', inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['queued', 'active', 'review', 'done'], description: 'Only tasks with this status.' } }, additionalProperties: false } },
  { name: 'add_task', description: 'Add a task to To do on Trace\'s Tasks board, in your channel\'s project, marked as added by your channel. The person decides whether and where to send it.', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, maxLength: 150 }, details: { type: 'string', maxLength: 2000 } }, required: ['title'], additionalProperties: false } },
  { name: 'update_task', description: 'Move one of your project\'s tasks to Working (active) or Ready for review (review), and/or add a note signed with your channel. Only the person moves a task to Done or deletes it; titles and details are theirs too.', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The task id (list_tasks).' }, status: { type: 'string', enum: ['active', 'review'] }, note: { type: 'string', minLength: 1, maxLength: 1000 } }, required: ['id'], additionalProperties: false } },
] as const;
const ROUTES: Record<string, string> = { list_channels: 'list', read_channel: 'read', send_to_channel: 'send', wait_for_channel: 'wait', list_bots: 'bot-list', message_bot: 'bot-message', read_bot: 'bot-read', wait_for_bot: 'bot-wait', list_tasks: 'task-list', add_task: 'task-add', update_task: 'task-update' };

async function call(route: string, args: unknown) {
  const response = await fetch(`${base}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args ?? {}) });
  const value = await response.json().catch(() => ({ error: 'Trace gave no answer.' })) as { error?: string };
  // A long wait is answered before it ends (channel-tools.ts), so its refusal comes in the answer.
  if (!response.ok || typeof value.error === 'string') throw new Error(value.error ?? 'Trace refused the request.');
  return value;
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', async (line) => {
  if (Buffer.byteLength(line) > 512000) { send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large (over 512 KB).' } }); return; }
  let message: { id?: string | number; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: unknown } };
  try { message = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); return; }
  if (!message || typeof message !== 'object' || Array.isArray(message)) { send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }); return; }
  if (message.id === undefined) return;
  try {
    let result: unknown;
    if (message.method === 'initialize') result = { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(message.params?.protocolVersion ?? '') ? message.params!.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'trace-channels', version: '1.0.0' } };
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list' && idle) result = { tools: [] };
    else if (message.method === 'tools/list') { const on = await call('tools', {}).catch((error: Error) => { send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } }); return null; }) as { channels?: boolean; tasks?: boolean; bots?: boolean; team?: boolean } | null; if (!on) return; result = { tools: [...(on.channels ? TOOLS : []), ...(on.team ? TEAM_TOOLS : on.bots ? BOT_TOOLS : []), ...(on.tasks ? TASK_TOOLS : [])] }; }
    else if (message.method === 'tools/call') {
      const route = ROUTES[String(message.params?.name)];
      if (!route || idle) { send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown tool: ${String(message.params?.name).slice(0, 100)}` } }); return; }
      result = { content: [{ type: 'text', text: JSON.stringify(await call(route, message.params?.arguments)) }] };
    } else { send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown method' } }); return; }
    send({ jsonrpc: '2.0', id: message.id, result });
  } catch (error) { send({ jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'The channel tool failed.' }] } }); }
});
