// A stand-in for Claude Code in structured mode (--input-format/--output-format stream-json), shaped like the messages
// the real CLI sends: an init message, streamed text, one assistant message per content block, an approval request
// (control_request/can_use_tool) once the host has said initialize, the tool's result, and a result with usage.
// A message containing "write" asks to write a file; one with an image says so; "fail" ends in an error result;
// "slow-fixture-reply" is answered after 4 s, so a test can stop the turn while it works (an interrupt cancels the answer);
// "hello from the phone" gives the chat a title when Trace asks what it is about (generate_session_title);
// "suggest-fixture" is followed, after its result, by a predicted next message (prompt_suggestion, --prompt-suggestions).
const readline = require('node:readline');
const session = process.env.FIXTURE_SESSION ?? '11111111-2222-4333-8444-555555555555';
const out = (message) => process.stdout.write(JSON.stringify(message) + '\n');
// A few of the commands Claude Code 2.1.339 lists in its initialize answer, as it shapes them (shared/chat-commands.ts).
const COMMANDS = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>', builtin: true },
  { name: 'context', description: 'Show current context usage', argumentHint: '', builtin: true },
  { name: 'usage', description: 'Show session cost, plan usage, and what’s contributing to your limits', argumentHint: '', builtin: true, aliases: ['cost', 'stats'] },
  { name: 'model', description: 'Set the AI model for Claude Code', argumentHint: '<model>', builtin: true },
  { name: 'clear', description: 'Start a new session with empty context; loops carry over, and the old one stays in /resume', argumentHint: '[name]', builtin: true, aliases: ['reset', 'new'] },
  { name: 'focus', description: 'Toggle focus view: just your prompt, summary, and response', argumentHint: '[on|off]', builtin: true },
  { name: 'code-review', description: 'Review the current diff, or a PR number/branch/path target, for correctness bugs', argumentHint: '[low|medium|high]', builtin: true, menuDescription: 'Review the current diff or a PR for bugs' },
  { name: 'release-notes', description: 'Write release notes from the commits since the last tag (user)', argumentHint: '', descriptionEnding: ' (user)' },
  { name: 'design:ux-copy', description: 'Write or review interface text (claude.ai sync)', argumentHint: '', descriptionEnding: ' (claude.ai sync)' },
  { name: 'mcp__docs__summarize', description: 'Summarize a document (MCP)', argumentHint: '', descriptionEnding: ' (MCP)' },
];
let initialized = false; let waiting = null; let count = 0; let slow = null; let model = 'fixture-model'; let effort = 'high';
const reply = (id, text) => {
  out({ type: 'stream_event', event: { type: 'message_start', message: { id } } });
  for (const piece of text.match(/.{1,6}/g)) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } } });
  out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request' && message.request.subtype === 'initialize') { initialized = true; out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: COMMANDS, models: [{ value: 'opus', resolvedModel: 'claude-opus-fixture', displayName: 'Fixture Opus', supportedEffortLevels: ['low', 'medium', 'high', 'max'] }, { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5' }] } } }); return; }
  // Another model or effort while it runs, as 2.1.358 answers it; the next turn's init names the model, and get_settings the effort.
  if (message.type === 'control_request' && message.request.subtype === 'set_model') { const known = message.request.model !== 'no-such-model'; if (known) model = message.request.model; out({ type: 'control_response', response: known ? { subtype: 'success', request_id: message.request_id, response: { model } } : { subtype: 'error', request_id: message.request_id, error: "Model 'no-such-model' not found" } }); return; }
  if (message.type === 'control_request' && message.request.subtype === 'apply_flag_settings') { effort = message.request.settings.effortLevel ?? 'high'; out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } }); return; }
  if (message.type === 'control_request' && message.request.subtype === 'get_settings') { out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { applied: { effort } } } }); return; }
  if (message.type === 'control_request' && message.request.subtype === 'generate_session_title') { const named = /hello from the phone/.test(message.request.description); out({ type: 'control_response', response: named ? { subtype: 'success', request_id: message.request_id, response: { title: 'Fixture topic' } } : { subtype: 'error', request_id: message.request_id, error: 'No title.' } }); return; }
  if (message.type === 'control_request' && message.request.subtype === 'interrupt') { clearTimeout(slow); slow = null; out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } }); out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Interrupted by the person.' }); return; }
  if (message.type === 'control_response' && waiting) {
    const allowed = message.response.response.behavior === 'allow'; const id = waiting; waiting = null;
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: allowed ? 'File written.' : 'Denied.', is_error: !allowed }] } });
    reply('msg-after-' + id, allowed ? 'Wrote notes.txt.' : 'I did not write it.');
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 10, output_tokens: 20 } });
    return;
  }
  if (message.type !== 'user') return;
  const content = message.message.content; const text = content.filter((block) => block.type === 'text').map((block) => block.text).join(' ');
  const images = content.filter((block) => block.type === 'image').length;
  if (!count++) out({ type: 'system', subtype: 'init', session_id: session, per_turn_effort_active: true, model, cwd: process.cwd(), tools: [] });
  if (/fail/.test(text)) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Fixture failure.' }); return; }
  if (/write/.test(text)) {
    const id = 'toolu_' + count; const messageId = 'msg-' + count;
    out({ type: 'assistant', message: { id: messageId, role: 'assistant', content: [{ type: 'thinking', thinking: 'The person wants a file.' }] } });
    out({ type: 'assistant', message: { id: messageId, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: 'notes.txt', content: 'hi' } }] } });
    // Without the host's initialize, Claude refuses instead of asking (as the real CLI does).
    if (!initialized) { out({ type: 'system', subtype: 'permission_denied', tool_name: 'Write', message: 'Write was not allowed.' }); return; }
    waiting = id;
    out({ type: 'control_request', request_id: 'perm-' + count, request: { subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: 'notes.txt', content: 'hi' }, description: 'notes.txt', permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }], tool_use_id: id } });
    return;
  }
  const answer = (id) => { reply(id, images ? `I see ${images} image${images === 1 ? '' : 's'}. ${text}` : `You said: ${text}`); out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 5, output_tokens: 7 } }); };
  if (/slow-fixture-reply/.test(text)) {
    // Streams a first word at once, as the real CLI does, so the window sees the turn at work.
    const id = 'msg-' + count; out({ type: 'stream_event', event: { type: 'message_start', message: { id: id + '-early' } } }); out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working… ' } } });
    slow = setTimeout(() => { slow = null; answer(id); }, 4000); return;
  }
  answer('msg-' + count);
  if (/suggest-fixture/.test(text)) out({ type: 'prompt_suggestion', suggestion: 'Now add a test for it.', uuid: 'suggestion-' + count, session_id: session });
});
