const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { removeFolder } = require('./lib/cleanup.cjs');
const { eachServers } = require('./lib/kit-servers.cjs');
eachServers(async (servers, which) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-hub-memory-')));
  const children = new Set();
  // Started with arguments (Claude Code, Codex), or with none and the run's details in the environment (Gemini's agy plugin).
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CODING_HUB_MEMORY_')));
  async function connect(engine, environment) {
    const child = spawn(require('electron'), [servers.memory, ...(environment ? [] : [root, 'shared-project', ...(engine ? [engine] : [])])], { env: { ...inherited, ELECTRON_RUN_AS_NODE: '1', ...environment }, stdio: ['pipe', 'pipe', 'pipe'] }); children.add(child);
    const pending = new Map(); let next = 0;
    readline.createInterface({ input: child.stdout }).on('line', (line) => { const message = JSON.parse(line); const callback = pending.get(message.id); if (callback) { pending.delete(message.id); callback(message); } });
    child.stderr.on('data', () => {});
    const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; const timeout = setTimeout(() => reject(new Error('MCP request timed out: ' + method)), 5000); pending.set(id, (result) => { clearTimeout(timeout); resolve(result); }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    // Malformed JSON envelopes must not crash the standalone server.
    child.stdin.write('null\n[]\n42\n');
    const initialized = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } }); assert.equal(initialized.result.protocolVersion, '2025-06-18');
    const tools = await call('tools/list'); if (environment && !environment.CODING_HUB_MEMORY_KEY) assert.deepEqual(tools.result.tools, []); else { assert.deepEqual(tools.result.tools.map((t) => t.name), [...(environment ? ['memory_context'] : []), 'read_memory', 'write_handoff', 'list_decisions', 'retire_decision', 'list_open_items', 'resolve_open_item']); assert.deepEqual(tools.result.tools.find((t) => t.name === 'write_handoff').inputSchema.required, engine || environment ? ['title', 'content'] : ['title', 'content', 'author']); }
    const close = () => new Promise((resolve) => { child.once('exit', () => { children.delete(child); resolve(); }); child.stdin.end(); });
    return { call, close, initialized };
  }
  try {
    const claude = await connect(); const written = await claude.call('tools/call', { name: 'write_handoff', arguments: { title: 'Claude handoff', content: 'Implement the remaining task; validation passed.', author: 'claude' } }); assert.equal(written.result.isError, undefined);
    const expanded = await claude.call('tools/call', { name: 'write_handoff', arguments: { title: 'Escaped handoff', content: '\x01'.repeat(60000), author: 'claude' } }); assert.equal(expanded.result.isError, undefined); await claude.close();
    const codex = await connect(); const read = await codex.call('tools/call', { name: 'read_memory', arguments: {} }); const notes = JSON.parse(read.result.content[0].text); assert.equal(notes.length, 2); assert.equal(notes[0].author, 'claude'); assert.equal(notes.find((note) => note.title === 'Escaped handoff').content.length, 60000);
    const rejected = await codex.call('tools/call', { name: 'write_handoff', arguments: { title: '', content: 'Invalid note', author: 'codex' } }); assert.equal(rejected.result.isError, true); assert.match(rejected.result.content[0].text, /^Handoff rejected: title: /);
    // A missing author says so, instead of the generic storage message (which sent a session looking at file permissions).
    const anonymous = await codex.call('tools/call', { name: 'write_handoff', arguments: { title: 'No author', content: 'Note' } }); assert.equal(anonymous.result.isError, true); assert.match(anonymous.result.content[0].text, /author must be "claude", "codex" or "gemini"/); await codex.close();
    // A revision names the note it replaces; reading marks the old one, and a query finds notes by their words.
    const third = await connect(); const original = notes.find((note) => note.title === 'Claude handoff');
    const revised = await third.call('tools/call', { name: 'write_handoff', arguments: { title: 'Claude handoff, corrected', content: 'Validation failed after all.', author: 'codex', supersedes: original.id } }); assert.equal(revised.result.isError, undefined); const revision = JSON.parse(revised.result.content[0].text); assert.equal(revision.supersedes, original.id);
    const marked = JSON.parse((await third.call('tools/call', { name: 'read_memory', arguments: {} })).result.content[0].text); assert.deepEqual(marked.find((note) => note.id === original.id).supersededBy, [revision.id]);
    const searched = JSON.parse((await third.call('tools/call', { name: 'read_memory', arguments: { query: 'VALIDATION remaining' } })).result.content[0].text); assert.deepEqual(searched.map((note) => note.id), [original.id]);
    const unknown = await third.call('tools/call', { name: 'write_handoff', arguments: { title: 'Bad revision', content: 'x', author: 'codex', supersedes: 'not-an-id' } }); assert.equal(unknown.result.isError, true); assert.match(unknown.result.content[0].text, /give the id of an earlier note/); await third.close();
    // Started by Trace for Codex: the author defaults to codex. Open items come with a handoff, are listed until resolved, and both records are kept.
    const started = await connect('codex');
    const handed = JSON.parse((await started.call('tools/call', { name: 'write_handoff', arguments: { title: 'With items', content: 'Two things left.', open_items: ['Delete the exported CSV', 'Ask about the cancelled tab'] } })).result.content[0].text);
    assert.equal(handed.author, 'codex'); assert.equal(handed.openItems.length, 2);
    const listed = JSON.parse((await started.call('tools/call', { name: 'list_open_items', arguments: {} })).result.content[0].text); assert.deepEqual(listed.map((item) => item.text).sort(), ['Ask about the cancelled tab', 'Delete the exported CSV']);
    const csv = listed.find((item) => item.text === 'Delete the exported CSV');
    const resolved = JSON.parse((await started.call('tools/call', { name: 'resolve_open_item', arguments: { id: csv.id, resolution: 'Deleted; checked the folder.' } })).result.content[0].text); assert.equal(resolved.supersedes, csv.id); assert.equal(resolved.title, 'Resolved: Delete the exported CSV');
    const left = JSON.parse((await started.call('tools/call', { name: 'list_open_items', arguments: {} })).result.content[0].text); assert.deepEqual(left.map((item) => item.text), ['Ask about the cancelled tab']);
    const again = await started.call('tools/call', { name: 'resolve_open_item', arguments: { id: csv.id, resolution: 'Twice' } }); assert.equal(again.result.isError, true); assert.match(again.result.content[0].text, /Not an open item/);
    const badItems = await started.call('tools/call', { name: 'write_handoff', arguments: { title: 'Bad', content: 'x', open_items: [''] } }); assert.equal(badItems.result.isError, true);
    // Commits a handoff names go in a fixed trailer; anything that is not a hash is refused.
    const withCommits = JSON.parse((await started.call('tools/call', { name: 'write_handoff', arguments: { title: 'Pushed?', content: 'Made two commits.', commits: ['ABC1234', 'def5678'] } })).result.content[0].text); assert.equal(withCommits.content, 'Made two commits.\n\nCommits: abc1234, def5678');
    // Decisions stay pinned until retired; retiring keeps both records.
    const pinnedNote = JSON.parse((await started.call('tools/call', { name: 'write_handoff', arguments: { title: 'Decided', content: 'The person chose.', decisions: ['Predictions from Barrett only'] } })).result.content[0].text); assert.equal(pinnedNote.decisions.length, 1);
    const pinned = JSON.parse((await started.call('tools/call', { name: 'list_decisions', arguments: {} })).result.content[0].text); assert.deepEqual(pinned.map((item) => item.text), ['Predictions from Barrett only']);
    const retired = JSON.parse((await started.call('tools/call', { name: 'retire_decision', arguments: { id: pinned[0].id, reason: 'The person allowed SRK/T as a fallback.' } })).result.content[0].text); assert.equal(retired.supersedes, pinned[0].id); assert.equal(retired.title, 'Retired decision: Predictions from Barrett only');
    assert.deepEqual(JSON.parse((await started.call('tools/call', { name: 'list_decisions', arguments: {} })).result.content[0].text), []);
    const badCommits = await started.call('tools/call', { name: 'write_handoff', arguments: { title: 'Bad', content: 'x', commits: ['not a hash'] } }); assert.equal(badCommits.result.isError, true); assert.match(badCommits.result.content[0].text, /commit hashes/); await started.close();
    // Gemini: the run's details come from the environment, the launch context is a tool (the instructions point at it), and
    // agy's first request (server/discover, which this server does not know) is answered with an error, not a crash.
    const gemini = await connect(undefined, { CODING_HUB_MEMORY_ROOT: root, CODING_HUB_MEMORY_KEY: 'shared-project', CODING_HUB_MEMORY_ENGINE: 'gemini', CODING_HUB_MEMORY_DIR: root, CODING_HUB_MEMORY_CONTEXT: '# Shared project memory (Trace)\nNotes.' });
    assert.match(gemini.initialized.result.instructions, /call memory_context before you start/); assert.equal((await gemini.call('tools/call', { name: 'memory_context', arguments: {} })).result.content[0].text, '# Shared project memory (Trace)\nNotes.'); assert.equal((await gemini.call('server/discover')).error.code, -32601);
    const byGemini = JSON.parse((await gemini.call('tools/call', { name: 'write_handoff', arguments: { title: 'From Gemini', content: 'Checked the parser.' } })).result.content[0].text); assert.equal(byGemini.author, 'gemini');
    assert.equal(JSON.parse((await gemini.call('tools/call', { name: 'read_memory', arguments: { limit: 1 } })).result.content[0].text)[0].id, byGemini.id); await gemini.close();
    // agy started outside Trace starts the plugin's server too: with nothing in the environment it offers no tools and says nothing.
    const outside = await connect(undefined, {}); assert.equal(outside.initialized.result.instructions, undefined);
    assert.equal((await outside.call('tools/call', { name: 'read_memory', arguments: {} })).error.code, -32602); await outside.close();
    console.log('PASS (' + which + '): standalone MCP negotiation, tool discovery, malformed-envelope recovery, escaped handoff persistence, Codex read after restart, validation rejection with the reason, revisions and search, default author, open items, pinned decisions, named commits, Gemini from the environment with its launch context, and no tools outside Trace.');
  } finally { for (const child of children) child.kill(); await removeFolder(root); }
}).catch((e) => { console.error(e); process.exitCode = 1; });
