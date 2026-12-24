// Builds the relay and runs it on this computer in Cloudflare's own runtime (Miniflare), with a stand-in for Trace and
// for the two assistants' published documents. Nothing reaches the internet. `npm test`.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DOCUMENTS, startRelay, CLAUDE, CHATGPT } from './test-relay.mjs';

const HOME = 'https://trace-connector.example.workers.dev';
const fetched = []; const pair = generateKeyPairSync('ed25519'); const publicKey = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const out = mkdtempSync(path.join(tmpdir(), 'trace-relay-')); let flare; let address = 0;
/** Each test calls from an address of its own, so the limits on one do not add up over all of them. */
const send = (where, options = {}) => flare.dispatchFetch(new URL(where, HOME), { redirect: 'manual', ...options, headers: { 'cf-connecting-ip': `10.0.0.${address}`, ...options.headers } });

before(async () => {
  flare = startRelay(out, publicKey, (url) => { fetched.push(url); return DOCUMENTS[url]; });
  await flare.ready;
});
beforeEach(() => { address++; });
after(async () => { await flare?.dispose(); rmSync(out, { recursive: true, force: true }); });

/** A stand-in for Trace: connects, signs, and answers with `answer(message)`. */
async function trace({ key = pair.privateKey, at = HOME, host = new URL(HOME).host, answer = () => undefined, protocol = 2 } = {}) {
  const response = await send(new URL('/trace', at), { headers: { upgrade: 'websocket' } }); assert.equal(response.status, 101);
  const socket = response.webSocket; const got = []; let closed; const wake = new Set(); const changed = () => { for (const item of [...wake]) item(); };
  const until = (find) => new Promise((resolve, reject) => { const timer = setTimeout(() => { wake.delete(look); reject(new Error('Nothing came.')); }, 5000); const look = () => { const found = find(); if (found) { clearTimeout(timer); wake.delete(look); resolve(found); } }; wake.add(look); look(); });
  socket.addEventListener('message', ({ data }) => { const message = data === 'pong' ? { type: 'pong' } : JSON.parse(data); got.push(message); const reply = message.id && answer(message); if (reply) socket.send(JSON.stringify({ type: 'result', id: message.id, ...reply })); changed(); });
  socket.addEventListener('close', ({ code }) => { closed = { code }; changed(); }); socket.accept();
  const say = (message) => socket.send(typeof message === 'string' ? message : JSON.stringify(message)); const next = (type) => until(() => got.find((item) => item.type === type));
  const { nonce } = await next('challenge'); const signature = sign(null, Buffer.from(`trace-connector computer v2\n${host}\n${nonce}`), key).toString('base64');
  const link = { say, next, got, signature, ended: () => until(() => closed), close: () => socket.close(), answer: () => say({ type: 'answer', protocol, signature }) };
  link.answer(); return link;
}
/** Trace with sign-in open: the code is 12345678, and each right one gives the next grant. */
async function openTrace(more = {}) {
  let tries = 0; const grants = []; const calls = [];
  const link = await trace({ answer: (message) => {
    if (message.type === 'call') { calls.push(message); return more.call?.(message) ?? { ok: true, value: [{ id: 'a', name: 'Fix it' }] }; }
    if (message.code === '12345678' && tries < 5) { const grant = `grant-${randomBytes(6).toString('hex')}`; grants.push(grant); link.client = message.client; return { ok: true, value: { grant } }; }
    return ++tries >= 5 ? { ok: false, code: 'CLOSED', message: 'Too many wrong codes.' } : { ok: false, code: 'WRONG', message: `That code is not right. ${5 - tries} tries left.` };
  } });
  await link.next('ready'); link.say({ type: 'window', open: true }); link.say('ping'); await link.next('pong'); await new Promise((done) => setTimeout(done, 50));
  return Object.assign(link, { grants, calls });
}
const proof = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const authorizeUrl = (who, challenge, change = {}) => { const query = { response_type: 'code', client_id: who.client, redirect_uri: who.back, state: 'st', scope: 'trace.read', resource: `${HOME}/mcp`, code_challenge: challenge, code_challenge_method: 'S256', ...change }; return `/authorize?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined))}`; };
/** The page as a browser has it: its form's handle and the cookie that binds it. */
async function open(where) { const response = await send(where); const html = await response.text(); return { response, html, where, handle: /name="handle" value="([^"]+)"/.exec(html)?.[1], cookie: cookies(response) }; }
const cookies = (response) => response.headers.getSetCookie().map((item) => item.split(';')[0]).filter((item) => !item.endsWith('=')).join('; ');
const submit = (page, code, change = {}) => send(page.where, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: page.cookie, ...change.headers }, body: new URLSearchParams({ handle: page.handle, code, decision: change.decision ?? 'connect' }).toString() });
const token = (body) => send('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
async function signIn(who = CLAUDE) {
  const { verifier, challenge } = proof(); const page = await open(authorizeUrl(who, challenge)); assert.equal(page.response.status, 200, page.html);
  const done = await submit(page, '1234 5678'); assert.equal(done.status, 302, await done.clone().text()); const back = new URL(done.headers.get('location')); assert.equal(back.origin + back.pathname, who.back); assert.equal(back.searchParams.get('state'), 'st');
  const exchange = { grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: who.back, client_id: who.client, code_verifier: verifier, resource: `${HOME}/mcp` };
  const response = await token(exchange); const tokens = await response.json(); assert.equal(response.status, 200, JSON.stringify(tokens)); return { ...tokens, exchange, page };
}
const call = (access, body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_channels', arguments: {} } }, headers = {}) => send('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(access ? { authorization: `Bearer ${access}` } : {}), ...headers }, body: JSON.stringify(body) });

test('without a sign-in there is nothing but where to sign in', async () => {
  const response = await call(null); assert.equal(response.status, 401); assert.match(response.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/); assert.match(response.headers.get('www-authenticate'), /trace\.read/);
  const about = await (await send('/.well-known/oauth-authorization-server')).json(); assert.equal(about.issuer, HOME); assert.equal(about.client_id_metadata_document_supported, true); assert.equal(about.registration_endpoint, undefined); assert.deepEqual(about.code_challenge_methods_supported, ['S256']);
  assert.equal((await send('/.well-known/oauth-protected-resource/mcp')).status, 200);
  for (const where of ['/', '/oauth/register', '/admin']) assert.equal((await send(where)).status, 404, where);
  assert.equal((await call('made-up')).status, 401); assert.equal((await call(null, undefined, { origin: 'https://example.com' })).status, 403); assert.equal((await send('/mcp/x', { method: 'POST', headers: { origin: 'https://example.com' }, body: '{}' })).status, 403);
});

test('sign-in is refused while it is not open in Trace, and nothing is fetched', async () => {
  const before = fetched.length; assert.match((await open(authorizeUrl(CLAUDE, proof().challenge))).html, /Open Trace first/);
  const link = await trace(); await link.next('ready'); const page = await open(authorizeUrl(CLAUDE, proof().challenge)); assert.equal(page.response.status, 403); assert.equal(fetched.length, before); link.close();
});

for (const [name, who] of [['Claude', CLAUDE], ['ChatGPT', CHATGPT]]) test(`${name} signs in with the code, and an MCP client lists the channels`, async () => {
  const link = await openTrace(); const { access_token, token_type, expires_in, scope } = await signIn(who); assert.equal(token_type.toLowerCase(), 'bearer'); assert.equal(expires_in, 3600); assert.equal(scope, 'trace.read');
  assert.equal(link.client.domain, new URL(who.client).host);
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', HOME), { fetch: (url, options) => send(url, { ...options, headers: Object.fromEntries(new Headers(options?.headers)) }), requestInit: { headers: { authorization: `Bearer ${access_token}` } } }));
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), ['list_channels', 'read_channel', 'wait_for_channel', 'list_tasks', 'send_message', 'start_channel', 'stop_channel', 'open_channel', 'add_task', 'check_request']); const answer = await client.callTool({ name: 'list_channels', arguments: {} });
  assert.deepEqual(JSON.parse(answer.content[0].text), [{ id: 'a', name: 'Fix it' }]); assert.equal(link.calls[0].grant, link.grants[0]); assert.ok(link.calls[0].deadline > Date.now()); await client.close(); link.close();
});

test('the page cannot be framed or run anything, and shows names as text', async () => {
  const link = await openTrace(); const { response, html } = await open(authorizeUrl(CLAUDE, proof().challenge));
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/); assert.equal(response.headers.get('x-frame-options'), 'DENY'); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(html.includes('Claude &#60;b&#62;') && !html.includes('Claude <b>')); assert.ok(html.includes('claude.ai')); link.close();
});

test('a wrong code asks again, five close sign-in, and a page works once, in its own browser', async () => {
  const link = await openTrace(); let page = await open(authorizeUrl(CLAUDE, proof().challenge)); const first = page;
  assert.equal((await submit({ ...page, cookie: '' }, '12345678')).status, 400); assert.equal(link.grants.length, 0);
  for (let left = 4; left > 0; left--) { const response = await submit(page, '00000000'); const html = await response.text(); assert.match(html, new RegExp(`${left} tries left`)); page = { where: page.where, handle: /name="handle" value="([^"]+)"/.exec(html)[1], cookie: cookies(response) }; }
  assert.equal((await submit(first, '12345678')).status, 400); assert.equal((await submit(page, '00000000')).status, 403); assert.equal(link.grants.length, 0); link.close();
});

test('Cancel goes back to the assistant with a refusal', async () => {
  const link = await openTrace(); const response = await submit(await open(authorizeUrl(CLAUDE, proof().challenge)), '', { decision: 'cancel' });
  assert.equal(response.status, 302); assert.match(response.headers.get('location'), /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?.*error=access_denied/); link.close();
});

test('only the two assistants, at their own return addresses, with S256', async () => {
  const link = await openTrace(); const { challenge } = proof(); const before = fetched.length;
  for (const change of [{ client_id: 'https://evil.example/oauth/client.json' }, { client_id: 'https://claude.ai.evil.example/oauth/x' }, { client_id: 'https://claude.ai/oauth/../x' }, { redirect_uri: 'https://evil.example/' }, { redirect_uri: 'http://localhost:1/callback' }, { redirect_uri: CHATGPT.back }, { redirect_uri: `${CLAUDE.back}/x` }, { redirect_uri: undefined }, { client_id: undefined }]) {
    const { response } = await open(authorizeUrl(CLAUDE, challenge, change)); assert.equal(response.status, 400, JSON.stringify(change)); assert.equal(response.headers.get('location'), null);
  }
  // Codex on the computer itself, as the ChatGPT desktop app adds it (seen 2026-12-24): refused, and told what to do.
  const codex = await open(authorizeUrl(CHATGPT, challenge, { client_id: 'https://chatgpt.com/oauth/codex/client.json', redirect_uri: 'http://127.0.0.1:4321/callback' })); assert.equal(codex.response.status, 400); assert.match(codex.html, /on claude\.ai or chatgpt\.com instead/);
  assert.equal(fetched.length, before);
  for (const change of [{ code_challenge: undefined, code_challenge_method: undefined }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }, { response_type: 'token' }]) { const page = await open(authorizeUrl(CLAUDE, challenge, change)); assert.equal(page.response.status, 400, JSON.stringify(change)); assert.equal(page.handle, undefined); }
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'https://evil.example/oauth/client.json' })).status, 401); assert.equal((await token({ grant_type: 'refresh_token', refresh_token: 'x' })).status, 401);
  assert.ok(fetched.every((url) => url in DOCUMENTS)); link.close();
});

test('a code works once and only with its verifier; refresh tokens rotate; a token is for this address alone', async () => {
  const link = await openTrace(); const first = await signIn(); assert.equal((await token({ ...first.exchange })).status, 400);
  const second = await signIn(); const refresh = (refresh_token) => token({ grant_type: 'refresh_token', refresh_token, client_id: CLAUDE.client });
  const renewed = await (await refresh(second.refresh_token)).json(); assert.ok(renewed.access_token && renewed.refresh_token !== second.refresh_token); assert.equal((await call(renewed.access_token)).status, 200);
  const again = await (await refresh(renewed.refresh_token)).json(); assert.ok(again.access_token); assert.equal((await refresh(second.refresh_token)).status, 400);
  const elsewhere = await flare.dispatchFetch('https://other.example.workers.dev/mcp', { method: 'POST', headers: { authorization: `Bearer ${again.access_token}`, 'content-type': 'application/json', 'cf-connecting-ip': '10.9.9.9' }, body: '{}' }); assert.equal(elsewhere.status, 401);
  const { challenge } = proof(); const done = await submit(await open(authorizeUrl(CLAUDE, challenge)), '12345678'); const code = new URL(done.headers.get('location')).searchParams.get('code');
  assert.equal((await token({ ...first.exchange, code, code_verifier: proof().verifier })).status, 400); link.close();
});

test('an assistant Trace no longer knows is signed out here too', async () => {
  const link = await openTrace(); const gone = await signIn(); const kept = await signIn(CHATGPT); link.say({ type: 'grants', ids: [link.grants[1]] }); link.say('ping'); await new Promise((done) => setTimeout(done, 100));
  assert.equal((await call(gone.access_token)).status, 401); assert.equal((await token({ grant_type: 'refresh_token', refresh_token: gone.refresh_token, client_id: CLAUDE.client })).status, 400); assert.equal((await call(kept.access_token)).status, 200); link.close();
});

test('only the right key is the computer, once, and the newer connection takes over', async () => {
  assert.equal((await (await trace({ key: generateKeyPairSync('ed25519').privateKey })).ended()).code, 4003);
  assert.equal((await (await trace({ host: 'other.example.workers.dev' })).ended()).code, 4003);
  // Signed for this relay, and passed on to another address.
  assert.equal((await (await trace({ at: 'https://other.example.workers.dev' })).ended()).code, 4003);
  assert.equal((await (await trace({ protocol: 1 })).ended()).code, 4001);
  const first = await trace(); await first.next('ready'); const second = await trace(); await second.next('ready'); assert.equal((await first.ended()).code, 4000);
  // An answer again, or one for another connection's challenge.
  second.answer(); assert.equal((await second.ended()).code, 1003);
  const third = await trace(); await third.next('ready'); third.say('x'.repeat(256 * 1024 + 1)); assert.equal((await third.ended()).code, 1009);
  assert.equal((await send('/trace')).status, 404); assert.equal((await send('/trace', { headers: { upgrade: 'websocket', origin: 'https://example.com' } })).status, 403);
});

test('a call says plainly when Trace is away, refuses, or goes while it is asked', async () => {
  let link = await openTrace({ call: () => ({ ok: false, code: 'GRANT', message: 'This assistant is not connected.' }) }); const { access_token } = await signIn();
  const said = async () => { const { result } = await (await call(access_token)).json(); assert.equal(result.isError, true); return result.content[0].text; };
  assert.equal(await said(), 'This assistant is not connected.'); link.close(); await new Promise((done) => setTimeout(done, 100)); assert.match(await said(), /Trace cannot be reached/);
  link = await trace({ answer: () => { link.close(); return undefined; } }); await link.next('ready'); assert.match(await said(), /Trace cannot be reached/);
});

test('the tools that act say so, none answers a prompt or changes a level, and arguments go to Trace as they are; a wait gets the time it needs', async () => {
  const link = await openTrace(); const { access_token } = await signIn(); const ask = (method, params) => call(access_token, { jsonrpc: '2.0', id: 1, method, params }).then((response) => response.json());
  const { tools } = (await ask('tools/list')).result; for (const tool of tools) { assert.equal(tool.annotations.readOnlyHint, /^(list|read|wait|check)_/.test(tool.name), tool.name); assert.equal(tool.annotations.destructiveHint, ['send_message', 'stop_channel'].includes(tool.name), tool.name); assert.equal(tool.inputSchema.additionalProperties, false); assert.doesNotMatch(tool.name, /approve|answer|permission|setting/); }
  await ask('tools/call', { name: 'read_channel', arguments: { channel: 'c', replies: 2 } }); await ask('tools/call', { name: 'wait_for_channel', arguments: { channel: 'c' } }); const [read, wait] = link.calls; assert.deepEqual([read.tool, read.args], ['read_channel', { channel: 'c', replies: 2 }]);
  const left = (message) => message.deadline - Date.now(); assert.ok(left(read) > 10_000 && left(read) <= 15_000, String(left(read))); assert.ok(left(wait) > 55_000 && left(wait) <= 60_000, String(left(wait))); link.close();
});

test('odd requests are refused, and one address cannot ask without end', async () => {
  const link = await openTrace(); const { access_token } = await signIn(); link.close();
  assert.equal((await (await call(access_token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'answer_prompt' } })).json()).error.code, -32602); assert.equal((await (await call(access_token, { jsonrpc: '2.0', id: 1, method: 'nothing' })).json()).error.code, -32601);
  assert.equal((await call(access_token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202); assert.equal((await call(access_token, 'x'.repeat(70000))).status, 413); assert.equal((await call(access_token, undefined, { 'mcp-protocol-version': '1999-01-01' })).status, 400);
  const answers = await Promise.all(Array.from({ length: 40 }, () => send('/authorize'))); assert.ok(answers.some((response) => response.status === 429));
});
