// A stand-in for Claude Code (structured chat: stream-json) and Codex (chat: `app-server`) for bots' chats on the Bots page
// (scripts/lib/bot-chat-smoke.cjs, from desktop-smoke.cjs; remote-smoke.cjs). Which one it is comes from BOT_CHAT_ENGINE
// (set by the wrapper a smoke writes for each CLI). Kept from the bot-chat spike (spike/bot-chat, a0527fd4).
// Unlike scripts/fixtures/table-seats-cli.cjs it keeps a transcript as the real CLI does (Claude:
// $CLAUDE_CONFIG_DIR/projects/-bot-chat/<conversation>.jsonl; Codex: $CODEX_HOME/sessions/Y/M/D/rollout-<thread>.jsonl), so a
// stopped chat can be resumed and its history read while it is not running. Every start and message is appended to
// BOT_CHAT_LOG as one JSON line.
//   "slow …"    is answered after 8 s (a first word streams at once), so the turn can be interrupted or found busy;
//   "… hold:<token> …" is answered only once the file `release-<token>` stands beside BOT_CHAT_LOG (a first word streams at
//                once): the test lets the reply go when it has seen what it came to see, so nothing rests on a fixed time;
//   "approve …" asks to write a file (Claude: control_request/can_use_tool; Codex: asks to read the commit);
//   "handoff <name> <job>", asked of a team's lead in its Team room turn (the message says "You lead this team" and gives
//                the Handoff line to use), is answered with one sentence and a closing `Handoff: <name>: <job>` line, as a
//                real lead hands a request on (scripts/lib/bot-room-smoke.cjs); to any other bot it is an ordinary message;
//   anything else is answered after 2.5 s with "Reply <n> to: <text>".
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const readline = require('node:readline');
const ENGINE = process.env.BOT_CHAT_ENGINE === 'codex' ? 'codex' : 'claude';
const args = process.argv.slice(2);
const log = (entry) => { try { fs.appendFileSync(process.env.BOT_CHAT_LOG, JSON.stringify({ pid: process.pid, engine: ENGINE, at: Date.now(), ...entry }) + '\n'); } catch { /* The log folder is gone: the test is over. */ } };
const after = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : null; };

if (args.includes('--version')) { console.log(ENGINE === 'codex' ? 'codex-cli 0.99.0 (bot chat stand-in)' : '2.1.311 (bot chat stand-in)'); process.exit(0); }
if (args.includes('--help')) { console.log('--model <model> --config <value> --session-id <uuid> --resume <uuid> --settings <file-or-json> --append-system-prompt <text> --mcp-config <file> --fork-session --permission-mode <mode> --allow-dangerously-skip-permissions --strict-mcp-config --disable-slash-commands --ask-for-approval <policy> --sandbox <mode>\nresume Resume conversation\nauth Manage authentication\nlogin Sign in\nstatus Show authentication status'); process.exit(0); }
if ((args[0] === 'auth' || args[0] === 'login') && args[1] === 'status') { if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true })); else console.error('Logged in using the bot chat stand-in'); process.exit(0); }
const out = (value) => process.stdout.write(JSON.stringify(value) + '\n');

if (ENGINE === 'codex' && args[0] === 'exec' && args.includes('--ephemeral') && after('--sandbox') === 'read-only') {
  let input = '';
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    const review = JSON.parse(input.trim().split('\n').at(-1));
    const decision = ((review.file === 'README.md' && review.action === 'edit') || review.operation === 'files') && review.assignment === 'verify file review' ? 'APPROVE' : 'DEFER';
    log({ type: 'lead-review', decision });
    out({ type: 'item.completed', item: { type: 'agent_message', text: decision } }); out({ type: 'turn.completed' });
  });
} else if (ENGINE === 'codex' && args[0] === 'app-server') {
  log({ type: 'start', mode: 'app-server', home: process.env.CODEX_HOME, botPrompt: args.join(' ').includes('BOT-CHAT-RULE') });
  let thread = null; let turn = 0; let file = null; let pending = null;
  const keep = (payload) => { if (file) fs.appendFileSync(file, JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload }) + '\n'); };
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.id === undefined) return;
    const { method, params = {} } = message;
    if (pending && message.id === 0 && message.result) {
      if (pending.question) {
        log({ type: 'question-answer', answers: message.result.answers });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: pending.id, status: 'completed' } } });
        pending = null; return;
      }
      const decision = message.result.decision;
      log({ type: 'codex-answer', decision });
      out({ method: 'item/completed', params: { threadId: thread, item: { type: 'agentMessage', id: randomUUID(), text: pending.check && decision === 'accept' ? 'Project check: files' : pending.panel && decision === 'accept' ? 'REPORT: README.md:1 | fixture evidence' : 'Decision: ' + decision } } });
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: pending.id, status: 'completed' } } });
      pending = null; return;
    }
    if (method === 'initialize') out({ id: message.id, result: { userAgent: 'bot-chat-stand-in' } });
    else if (method === 'model/list') out({ id: message.id, result: { data: [], nextCursor: null } });
    else if (method === 'thread/start' || method === 'thread/resume') {
      thread = params.threadId ?? randomUUID(); log({ type: 'thread', method, thread, excludeTurns: params.excludeTurns, instructions: JSON.stringify(params).includes('BOT-CHAT-RULE') });
      const now = new Date(); const dir = path.join(process.env.CODEX_HOME, 'sessions', String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), String(now.getUTCDate()).padStart(2, '0')); fs.mkdirSync(dir, { recursive: true });
      const found = method === 'thread/resume' ? fs.readdirSync(dir).find((name) => name.includes(thread)) : null;
      file = path.join(dir, found ?? `rollout-${thread}.jsonl`);
      if (!found) fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', timestamp: now.toISOString(), payload: { id: thread, cwd: process.cwd() } }) + '\n');
      out({ id: message.id, result: { thread: { id: thread }, model: 'fixture-model', approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } } });
    } else if (method === 'turn/start') {
      const text = (params.input ?? []).filter((part) => part.type === 'text').map((part) => part.text).join(' '); log({ type: 'recv', text, approval: params.approvalPolicy, sandbox: params.sandboxPolicy?.type });
      const id = `turn-${++turn}`; const item = `item-${turn}`; const answer = /The person asks the team:\s*handoff Tess verify file review/.test(text) && text.includes('You lead this team')
        ? 'Tess takes it.\nHandoff: Tess: verify file review' : `Reply ${turn} to: ${text}`;
      keep({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
      out({ id: message.id, result: { turn: { id } } });
      out({ method: 'turn/started', params: { threadId: thread, turn: { id } } });
      if (text.includes('verify file review') && text.includes('the team lead, handed you this request')) {
        pending = { id, check: text.includes('Project check: files') };
        out({ method: 'item/started', params: { threadId: thread, turnId: id, item: { type: 'fileChange', id: item, changes: [
          { path: path.join(process.cwd(), 'README.md'), kind: { type: 'update', movePath: null }, diff: '+Fixture heading' },
        ] } } });
        out({ id: 0, method: 'item/fileChange/requestApproval', params: { threadId: thread, turnId: id, itemId: item } });
        return;
      }
      if (text.includes('ask and keep working')) {
        out({ method: 'item/completed', params: { threadId: thread, turnId: id, item: { type: 'agentMessage', delivery: 'async', id: item, questions: [{ title: 'Choose a size', options: ['Small', 'Large'] }] } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id, status: 'completed' } } });
        return;
      }
      if (text.includes('choose the theme')) {
        pending = { id, question: true };
        out({ id: 0, method: 'item/tool/requestUserInput', params: { threadId: thread, turnId: id, itemId: item, questions: [
          { id: 'theme', header: 'Theme', question: 'Which theme?', options: [{ label: 'Light', description: 'For daylight' }, { label: 'Dark', description: 'For night' }], isOther: false },
          { id: 'name', header: 'Title', question: 'What name?', options: null }
        ] } });
        return;
      }
      // Like a fresh app-server process, start the server request counter at zero.
      if (text.includes('approve commit') || text.includes('panel shell check')) {
        pending = { id, panel: text.includes('form REPORT:') };
        out({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId: id, itemId: item, command: 'git show HEAD' } });
        return;
      }
      out({ method: 'item/agentMessage/delta', params: { threadId: thread, itemId: item, delta: answer } });
      out({ method: 'item/completed', params: { threadId: thread, item: { type: 'agentMessage', id: item, text: answer } } });
      keep({ type: 'message', role: 'assistant', id: item, content: [{ type: 'output_text', text: answer }] });
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id, status: 'completed' } } });
    } else if (method === 'turn/interrupt') out({ id: message.id, result: {} });
    else out({ id: message.id, error: { code: -32601, message: 'Unsupported by the bot chat stand-in' } });
  });
  setInterval(() => {}, 1000);
} else if (ENGINE === 'claude' && args.includes('stream-json')) {
  const resumed = after('--resume'); const session = resumed ?? after('--session-id') ?? randomUUID();
  const prompt = after('--append-system-prompt') ?? ''; const skill = /"([^"]*watch-and-listen[\\/]SKILL\.md)"/.exec(prompt)?.[1]; const allowed = JSON.parse(after('--settings') ?? '{}').permissions?.allow ?? [];
  log({ type: 'start', mode: 'chat', resumed: Boolean(resumed), session, botPrompt: prompt.includes('BOT-CHAT-RULE'), permissionMode: after('--permission-mode'), strictMcp: args.includes('--strict-mcp-config'), skill: Boolean(skill && fs.existsSync(skill) && allowed.some((rule) => rule.startsWith('Read(//') && rule.endsWith('/watch-and-listen/**)'))) });
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', '-bot-chat'); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, session + '.jsonl');
  const keep = (line) => fs.appendFileSync(file, JSON.stringify({ sessionId: session, cwd: process.cwd(), timestamp: new Date().toISOString(), ...line }) + '\n');
  let count = 0; if (resumed) try { count = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.includes('"type":"assistant"')).length; } catch { /* No transcript: counts from 0. */ }
  let slow = null; let waiting = null; let initialized = false; let begun = false;
  const reply = (id, text) => {
    out({ type: 'stream_event', event: { type: 'message_start', message: { id } } });
    for (const piece of text.match(/.{1,6}/g)) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } });
    out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
    keep({ type: 'assistant', message: { id, role: 'assistant', model: 'fixture-model', content: [{ type: 'text', text }], usage: { input_tokens: 5, output_tokens: 7 } } });
  };
  const done = () => out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 5, output_tokens: 7 } });
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.type === 'control_request') {
      const subtype = message.request?.subtype; if (subtype === 'initialize') initialized = true;
      if (subtype === 'set_permission_mode') log({ type: 'mode', mode: message.request.mode });
      out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: subtype === 'initialize' ? { commands: [] } : {} } });
      if (subtype === 'interrupt') { clearTimeout(slow); slow = null; waiting = null; log({ type: 'interrupt' }); out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Interrupted by the person.' }); }
      return;
    }
    if (message.type === 'control_response' && waiting) {
      const allowed = message.response?.response?.behavior === 'allow'; const id = waiting; waiting = null; log({ type: 'answer', allowed });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: allowed ? 'File written.' : 'Denied.', is_error: !allowed }] } });
      reply('msg-after-' + id, allowed ? 'Wrote notes.txt.' : 'I did not write it.'); done(); return;
    }
    if (message.type !== 'user') return;
    const content = message.message.content; const text = (typeof content === 'string' ? [{ type: 'text', text: content }] : content).filter((block) => block.type === 'text').map((block) => block.text).join(' ');
    log({ type: 'recv', text }); keep({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    if (!begun) { begun = true; out({ type: 'system', subtype: 'init', session_id: session, model: 'fixture-model', cwd: process.cwd(), tools: [] }); }
    const id = `msg-${process.pid}-${++count}`;
    if (/\bapprove\b/.test(text)) {
      const tool = 'toolu_' + process.pid + '_' + count;
      out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Write', input: { file_path: 'notes.txt', content: 'hi' } }] } });
      if (!initialized) { out({ type: 'system', subtype: 'permission_denied', tool_name: 'Write', message: 'Write was not allowed.' }); return; }
      waiting = tool;
      out({ type: 'control_request', request_id: 'perm-' + process.pid + '-' + count, request: { subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: 'notes.txt', content: 'hi' }, description: 'notes.txt', permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }], tool_use_id: tool } });
      return;
    }
    // A team lead handing its Team room request to a teammate: one sentence, then the Handoff line Trace reads.
    const handed = /You lead this team/.test(text) && /Handoff: <bot name>/.test(text) ? /The person asks the team:\s*handoff (\S+) ([^\n]+)/.exec(text) : null;
    const panel = text.includes('Independent panel smoke') && text.includes('form REPORT:') ? 'REPORT: README.md:1 | fixture evidence'
      : text.includes('Independent panel smoke') && text.includes('Start with SUMMARY:') && text.match(/fixture evidence/g)?.length === 2 ? 'SUMMARY: both reports received' : null;
    const answer = () => { reply(id, panel ?? (handed ? `${handed[1]} should take this.\nHandoff: ${handed[1]}: ${handed[2]}` : `Reply ${count} to: ${text.slice(0, 200)}`)); done(); };
    // Held until the test releases it (a file beside the log): the turn stays under way for exactly as long as the test needs.
    const held = /hold:([a-z0-9]+)/.exec(text);
    if (held) {
      out({ type: 'stream_event', event: { type: 'message_start', message: { id: id + '-early' } } }); out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working… ' } } });
      const file = path.join(path.dirname(process.env.BOT_CHAT_LOG), `release-${held[1]}`);
      slow = setInterval(() => { if (!fs.existsSync(file)) return; clearInterval(slow); slow = null; answer(); }, 100); return;
    }
    if (/slow/.test(text)) {
      out({ type: 'stream_event', event: { type: 'message_start', message: { id: id + '-early' } } }); out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working… ' } } });
      slow = setTimeout(() => { slow = null; answer(); }, 8000); return;
    }
    // Not at once: a real agent never ends its turn within milliseconds of taking the message.
    slow = setTimeout(() => { slow = null; answer(); }, 2500);
  });
  process.on('SIGTERM', () => { log({ type: 'sigterm' }); process.exit(0); });
  setInterval(() => {}, 1000);
} else process.exit(0);
