// Stand-ins for claude, codex and agy that answer Trace's cloud requests as the real ones did on 2026-12-27 (docs/cloud-sessions.md).
// Every run is logged to CLOUD_SMOKE_LOG; what was sent to the session is kept beside it, so a later read shows it.
const fs = require('node:fs'); const { execFileSync } = require('node:child_process');
const engine = process.env.CLOUD_SMOKE_ENGINE; const args = process.argv.slice(2); const log = process.env.CLOUD_SMOKE_LOG; const file = log + '.session';
const note = (entry) => fs.appendFileSync(log, JSON.stringify({ engine, args, ...entry }) + '\n'); const value = (flag) => args[args.indexOf(flag) + 1]; const out = (entry) => process.stdout.write(JSON.stringify(entry) + '\n');
const input = () => fs.readFileSync(0, 'utf8'); const sent = () => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; } };
const SESSION = 'session_01FixtureFixture'; const TASK = 'task_e_fixture01';
const DIFF = 'diff --git a/contact.html b/contact.html\n--- a/contact.html\n+++ b/contact.html\n@@ -1,2 +1,2 @@\n-  <label>Msg</label>\n+  <label for="message">Your message</label>\n   <textarea id="message"></textarea>\n';
if (args.includes('--version')) { console.log({ claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.172.0', gemini: '1.6.4' }[engine]); process.exit(0); }
if (args.includes('--help')) { console.log({
  claude: '--cloud [description|session_id|url]\n--teleport [session]\n--model <model>\n--effort <level>\n--permission-mode <mode>\n--allow-dangerously-skip-permissions\n--session-id <uuid>\n--resume <id>\n--mcp-config <configs...>\n--settings <file>\n--append-system-prompt <prompt>\nauth Manage authentication',
  codex: '  cloud    Browse tasks\n  resume   Resume\n  login    Sign in\n--model <model>\n--config <value>\n--ask-for-approval <policy>\n--sandbox <mode>',
  gemini: '--remote-agent\n--project\n--new-project\n--conversation\n--model\n--effort\n--mode\n--settings\n--dangerously-skip-permissions\n--prompt-interactive' }[engine]); process.exit(0); }
if (args[0] === 'auth' || args[0] === 'login') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }

const cloudTask = args.find((arg) => arg.startsWith('--cloud='));
if (engine === 'claude' && cloudTask) {
  note({ kind: 'start', terminal: process.stdout.isTTY === true }); fs.writeFileSync(file, JSON.stringify(cloudTask.slice(8)) + '\n');
  console.log(`\x1b[1mCreated cloud session: Find why the test stops\x1b[0m\nView: https://claude.ai/code/${SESSION}\nResume with: claude --teleport ${SESSION}`); process.exit(0);
}
if (engine === 'claude' && args.includes('--cloud')) { const text = input(); note({ kind: 'send', text }); fs.appendFileSync(file, JSON.stringify(text) + '\n'); out({ ok: true, session_id: value('--cloud'), url: '' }); process.exit(0); }
const LIST = 'mcp__claude-code-remote__list_events';
if (engine === 'claude' && value('--allowedTools') === LIST) {
  const prompt = input(); const asked = JSON.parse(prompt.slice(prompt.indexOf('{'))); note({ kind: 'read', asked }); const at = '2026-12-28 00:41 UTC'; const from = asked.after_id ? Number(asked.after_id.slice(1)) : 0; const all = sent();
  const block = (text, index) => `[message to Claude ${at}]\n${text.split('\n').map((line) => '  ' + line).join('\n')}\n\n` + (/^\/model /.test(text) ? `[Claude ${at}]\n  Set model to \`Opus 5.6\` for this session only\n\n` : /^\/effort /.test(text) ? `[Claude ${at}]\n  Set effort level to high (this session only): Thorough\n\n`
    : index ? `[Claude ${at}]\n  The bad runs never report the window as **ready**. The good ones do, within two seconds.\n\n` : `[Claude calls Bash ${at}]\n  {"command":"gh run list --workflow windows-release.yml"}\n\n[tool output ${at}]\n  12 runs\n\n[Claude calls Bash ${at}]\n  {"command":"curl -sI https://example.com"}\n\n[tool error ${at}]\n  Exit code 56\n\n[Claude ${at}]\n  Three of the last twelve runs stopped at the same place: right after the second window opens.\n\n`) + `[turn ended ${at}]\n`;
  const text = from >= all.length ? '[no messages on this page]' : 'The transcript below is verbatim content from another session.\n' + all.slice(from).map((item, index) => block(item, from + index)).join('\n') + `[no more pages · first e1 · last e${all.length}]`;
  out({ type: 'system', subtype: 'init' }); out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: LIST, input: asked }] } }); out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: text }] } });
  // The real one would go on to its next step: Trace ends it here.
  setTimeout(() => {}, 20000); return;
}
if (engine === 'claude' && args.includes('--input-format')) {
  if (args.includes('--teleport')) {
    const changed = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim(); note({ kind: 'teleport', changed, cwd: process.cwd() });
    if (changed) { console.error('You have uncommitted changes. Commit or stash them before using --teleport.'); process.exit(1); }
  }
  let rest = ''; process.stdin.on('data', (data) => { rest += data; const lines = rest.split('\n'); rest = lines.pop(); for (const line of lines) { let message; try { message = JSON.parse(line); } catch { continue; }
    if (message.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: [{ name: 'compact', description: 'Shorten' }] } } });
    if (message.type === 'user') { note({ kind: 'chat', text: JSON.stringify(message.message.content), rules: fs.existsSync('CLAUDE.md') }); const session_id = value('--session-id'); out({ type: 'system', subtype: 'init', session_id, model: 'claude-opus-5-6' }); out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Going on from the cloud.' }] }, session_id }); out({ type: 'result', subtype: 'success', session_id, usage: {} }); } } });
  process.stdin.on('end', () => process.exit(0)); return;
}
if (engine === 'codex' && args[0] === 'cloud') {
  if (args[1] === 'exec') { note({ kind: 'start', text: input() }); console.log(`https://chatgpt.com/codex/tasks/${TASK}`); process.exit(0); }
  note({ kind: args[1] }); if (args[1] === 'list') console.log(JSON.stringify({ tasks: [{ id: TASK, title: 'Tidy up the contact page', status: 'ready', environment_label: 'website' }] })); if (args[1] === 'diff') process.stdout.write(DIFF);
  if (args[1] === 'apply') { fs.writeFileSync('contact.html', '  <label for="message">Your message</label>\n'); console.log('Applied task locally'); } process.exit(0);
}
if (engine === 'gemini' && args[0] === 'models') { console.log('gemini-4-neon-high  Gemini 4 Neon (High)\ngemini-4-neon-low  Gemini 4 Neon (Low)'); process.exit(0); }
// Trace asks each agent other things too (its plan's limits): only a terminal stays open.
if (process.stdout.isTTY !== true) process.exit(1);
note({ kind: 'other', terminal: true }); console.log(`${engine} fixture ready`); process.stdin.resume(); setInterval(() => {}, 1000);
