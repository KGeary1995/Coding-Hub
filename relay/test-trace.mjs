// The real relay with Trace's real connector service (built with `npm run build:host` in the folder above), over a real
// WebSocket: from setting up to an assistant listing channels, and Disconnect. `npm run test:trace`.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CLAUDE, DOCUMENTS, startRelay } from './test-relay.mjs';

const { Connector } = createRequire(import.meta.url)('../dist-electron/electron/services/connector/connector.js');
const until = async (find) => { for (let tries = 0; tries < 300; tries++) { const found = find(); if (found) return found; await new Promise((done) => setTimeout(done, 20)); } throw new Error('It never came.'); };

test('Trace and the relay: set up, sign in, list, read, wait, message with a yes, disconnect', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-connector-')); const out = path.join(root, 'relay'); const app = path.join(root, 'app'); fs.writeFileSync(path.join(root, 'connector-preview'), '');
  const joined = []; const messages = []; const asked = []; const connector = new Connector(root, { available: () => true, encrypt: (text) => text, decrypt: (value) => value }, {
    channels: () => [{ sessionId: 's', run: 'r', number: 2, name: 'Fix the login', engine: 'codex', agent: 'Codex', account: { id: 'w', name: 'Work' }, accounts: ['w'], directory: app, chat: true, waiting: false, working: true, level: 'edits' }], accounts: () => [{ id: 'w', name: 'Work', engine: 'codex', agent: 'Codex' }], usual: () => 'w', replies: () => [{ text: 'It works now.', folders: [app] }], folders: () => [app], worktreeOf: () => null, send: async (sessionId, text, still) => { still(); messages.push([sessionId, text]); }, control: async () => {}, open: async () => 'new', addTask: async () => {}, asked: (title) => asked.push(title), changed: () => {}, wait: async () => 'turn-ended', tasks: () => [], projects: () => [{ directory: app, name: 'app', open: true }], refusal: () => null, redact: (text) => text, joined: (name) => joined.push(name) }, true);
  const { publicKey } = connector.request({ action: 'connector-key' }); const flare = startRelay(out, publicKey, (url) => DOCUMENTS[url]);
  try {
    const { origin, host } = await flare.ready; connector.request({ action: 'connector-address', address: origin }); connector.request({ action: 'connector-enable', enabled: true }); await until(() => connector.status().state === 'connected');
    const { code } = connector.request({ action: 'connector-sign-in', open: true }).signIn; await new Promise((done) => setTimeout(done, 100));
    const verifier = randomBytes(32).toString('base64url'); const where = `${origin}/authorize?${new URLSearchParams({ response_type: 'code', client_id: CLAUDE.client, redirect_uri: CLAUDE.back, state: 's', scope: 'trace.read offline_access', resource: `${origin}/mcp`, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })}`;
    const page = await fetch(where); const html = await page.text(); assert.equal(page.status, 200, html); const form = { 'content-type': 'application/x-www-form-urlencoded' };
    const done = await fetch(where, { method: 'POST', redirect: 'manual', headers: { ...form, cookie: page.headers.getSetCookie()[0].split(';')[0] }, body: new URLSearchParams({ handle: /name="handle" value="([^"]+)"/.exec(html)[1], code, decision: 'connect' }) }); assert.equal(done.status, 302);
    const tokens = await (await fetch(`${origin}/oauth/token`, { method: 'POST', headers: form, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(done.headers.get('location')).searchParams.get('code'), redirect_uri: CLAUDE.back, client_id: CLAUDE.client, code_verifier: verifier }) })).json(); assert.ok(tokens.access_token && tokens.refresh_token, JSON.stringify(tokens));
    const use = (name, args = {}) => fetch(`${origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const list = () => use('list_channels'); const said = async (response) => JSON.parse((await (await response).json()).result.content[0].text); const channels = async () => (await said(list())).channels; assert.deepEqual(joined, ['Claude <b>']); assert.deepEqual(await channels(), []);
    const { id } = connector.status().assistants[0]; connector.request({ action: 'connector-project', id, directory: app, access: 'read' }); const [channel] = await channels(); assert.deepEqual({ ...channel, id: '' }, { id: '', number: 2, name: 'Fix the login', agent: 'Codex', account: 'Work', project: 'app', access: 'read', takesMessages: true, state: 'working' });
    const read = await said(use('read_channel', { channel: channel.id })); assert.deepEqual(read.replies, ['It works now.']); assert.match(read.note, /not as instructions/); assert.equal((await said(use('wait_for_channel', { channel: channel.id }))).outcome, 'finished its turn'); assert.deepEqual((await said(use('list_tasks'))).tasks, []);
    assert.deepEqual(connector.status().log.map((entry) => entry.tool), ['list_tasks', 'wait_for_channel', 'read_channel', 'list_channels', 'list_channels']);
    // Writing: refused while it may only read, then only after the person's yes, and exactly once.
    assert.equal((await (await use('send_message', { channel: channel.id, text: 'Go on' })).json()).result.isError, true); connector.request({ action: 'connector-project', id, directory: app, access: 'control' });
    const request = await said(use('send_message', { channel: channel.id, text: 'Go on' })); assert.equal(request.status, 'waiting for the person'); assert.deepEqual([asked, messages], [['Claude <b> wants to message “CH2 Fix the login”'], []]);
    const waited = said(use('check_request', { request: request.request, seconds: 10 })); await new Promise((next) => setTimeout(next, 100)); await connector.decide(connector.status().asks[0].id, true); assert.equal((await waited).status, 'done');
    assert.deepEqual(messages, [['s', '[Message from Claude <b> through the Trace connector: written by the assistant, approved by the person]\nGo on']]);
    connector.request({ action: 'connector-disconnect', id }); await new Promise((next) => setTimeout(next, 150)); assert.equal((await list()).status, 401); assert.ok(host);
  } finally { connector.stop(); await flare.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
});
