import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWERED } from '../../../shared/terminal-approval';
import { WATCH_ONLY } from '../../../shared/settings-index';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import net from 'node:net';
import { Duplex } from 'node:stream';
import type { RunReference, RunningSession } from '../../../shared/ipc';
import { shownPairingCode } from '../../../shared/remote';
import { eventJSON, RemoteServer, REPLY_ALERT_AFTER, STREAMS_PER_DEVICE, type RemoteHost } from './remote-server';
import { MAX_SEATS } from '../../../shared/table-seats';
import { MAX_CHANNELS } from '../../../shared/schemas';
import { HubError } from '../cli/engine-adapter';
import { DEFAULT_PREFERENCES, type HubPreferences } from '../../../shared/hub';
import { phoneSettings, withPhoneSettings } from '../../../shared/phone-settings';
import { localScreenToken, ScreenService, SHARE_FILE } from './screen-service-server';
import { openTraceScreen } from './screen-sharing';
import { serveFailure, stopServing, TAILSCALE_DNS_SETTINGS, tailscaleEnvironment, tailscaleExecutable, tailnetAddresses, tailscalePeers, tailscaleState } from './tailscale';

const cleanup: (() => Promise<void> | void)[] = [];
const titles = ['Claude Code', 'Codex'];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); titles.splice(0, 2, 'Claude Code', 'Codex'); });

async function remote() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const running: RunningSession[] = [{ sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' }];
  const writes: { reference: RunReference; data: string }[] = [];
  const host: RemoteHost = {
    sessions: () => [{ id: 's1', title: titles[0], engine: 'claude' }, { id: 's2', title: titles[1], engine: 'codex' }],
    running: () => running,
    write: (reference, data) => { if (!running.some((run) => run.runId === reference.runId)) throw new Error('stale'); writes.push({ reference, data }); },
  };
  const phone = path.join(root, 'phone'); fs.mkdirSync(path.join(phone, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(phone, 'index.html'), '<h1>Pair this phone</h1>'); fs.writeFileSync(path.join(phone, 'assets', 'app-1a2b.js'), 'console.log(1)');
  fs.writeFileSync(path.join(root, 'secret.json'), '{"secret":true}');
  const alerts: { device: string; message: Record<string, unknown>; topic: string }[] = []; let result: 'sent' | 'gone' = 'sent';
  const server = new RemoteServer(root, host, 0, phone, async (subscription, message, { topic }) => { alerts.push({ device: subscription.endpoint, message: message as Record<string, unknown>, topic }); return result; }); cleanup.push(() => server.stop());
  return { root, server, writes, running, alerts, gone: () => { result = 'gone'; } };
}
const base = (server: RemoteServer) => `http://127.0.0.1:${server.address}`;
const request = (server: RemoteServer, pathname: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address!, path: pathname, headers }, (response) => { let body = ''; response.on('data', (chunk) => { body += chunk; }); response.on('end', () => resolve({ status: response.statusCode!, body })); });
  req.on('error', reject); req.end();
});
async function paired(server: RemoteServer) {
  const code = server.pair().pairing!.code;
  const response = await fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Test phone' }) });
  return (await response.json() as { token: string }).token;
}
/** Pairs a phone that may start and stop agents (and so type, answer and chat), returning its key. */
async function runner(server: RemoteServer) { const token = await paired(server); const phone = server.status().devices.at(-1)!; server.setCanRun(phone.id, true); return token; }
/** Links a computer (pairing with its machine id), returning its key. */
async function computer(server: RemoteServer) {
  const code = server.pair('computer').pairing!.code;
  const response = await fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Laptop', machineId: '6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f' }) });
  return (await response.json() as { token: string }).token;
}
/** Reads server-sent events from the stream until `count` have arrived. */
async function events(server: RemoteServer, token: string, sessionId: string | null, count: number, during?: () => void) {
  const controller = new AbortController(); const response = await fetch(base(server) + '/api/stream' + (sessionId ? `?sessionId=${sessionId}` : ''), { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
  const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = ''; const seen: { type: string; data: unknown }[] = [];
  let triggered = false;
  while (seen.length < count) {
    const { value, done } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true });
    let end; while ((end = buffer.indexOf('\n\n')) >= 0) { const block = buffer.slice(0, end); buffer = buffer.slice(end + 2); const type = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1]; if (type && data) seen.push({ type, data: JSON.parse(data) }); }
    if (!triggered && during) { triggered = true; during(); }
  }
  controller.abort(); return seen;
}

describe('phone remote', () => {
  it('stays off until turned on, and then listens on loopback only', async () => {
    const { server } = await remote(); await server.start(); expect(server.address).toBeNull();
    await server.setEnabled(true); expect(server.status()).toMatchObject({ enabled: true, listening: true });
    const page = await request(server, '/'); expect(page.status).toBe(200); expect(page.body).toContain('Pair this phone');
    expect((server as unknown as { server: http.Server }).server.address()).toMatchObject({ address: '127.0.0.1' });
  });

  it('serves only the phone app build: its page, top-level files and assets, never anything outside it', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    const asset = await fetch(base(server) + '/assets/app-1a2b.js');
    expect(asset.status).toBe(200); expect(asset.headers.get('content-type')).toMatch(/javascript/); expect(asset.headers.get('cache-control')).toMatch(/immutable/);
    expect((await fetch(base(server) + '/')).headers.get('content-security-policy')).toMatch(/script-src 'self';/);
    for (const pathname of ['/../secret.json', '/assets/../../secret.json', '/%2e%2e/secret.json', '/missing.js', '/assets/', '/.hidden.js', '/index.txt']) expect((await request(server, pathname)).status, pathname).toBe(404);
  });

  it('sends the build’s brotli or gzip copy to a phone that takes it, with Content-Encoding, and the plain file otherwise (audit A7)', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    const phone = (server as unknown as { phoneRoot: string }).phoneRoot; const text = 'console.log("compressible");'.repeat(100);
    fs.writeFileSync(path.join(phone, 'assets', 'big-9f8e.js'), text);
    fs.writeFileSync(path.join(phone, 'assets', 'big-9f8e.js.br'), zlib.brotliCompressSync(text)); fs.writeFileSync(path.join(phone, 'assets', 'big-9f8e.js.gz'), zlib.gzipSync(text));
    const raw = (encoding: string) => new Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address!, path: '/assets/big-9f8e.js', headers: encoding ? { 'Accept-Encoding': encoding } : {} }, (response) => { const chunks: Buffer[] = []; response.on('data', (chunk: Buffer) => chunks.push(chunk)); response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(chunks) })); });
      req.on('error', reject); req.end();
    });
    const br = await raw('gzip, deflate, br'); expect(br.headers['content-encoding']).toBe('br'); expect(br.headers.vary).toMatch(/Accept-Encoding/); expect(zlib.brotliDecompressSync(br.body).toString()).toBe(text);
    const gz = await raw('gzip'); expect(gz.headers['content-encoding']).toBe('gzip'); expect(zlib.gunzipSync(gz.body).toString()).toBe(text);
    const plain = await raw(''); expect(plain.headers['content-encoding']).toBeUndefined(); expect(plain.body.toString()).toBe(text);
    // A file with no copy (the test page) is sent as it is; a copy is never reached by its own name.
    expect((await raw('br')).headers['content-type']).toMatch(/javascript/);
    expect((await request(server, '/', { 'Accept-Encoding': 'br' })).body).toContain('Pair this phone');
    expect((await request(server, '/assets/big-9f8e.js.br')).status).toBe(404);
  });

  it('refuses unknown host names, cross-site requests and Tailscale Funnel traffic', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    expect((await request(server, '/', { Host: 'evil.example' })).status).toBe(421);
    server.tailscale = { ...server.tailscale, host: 'desk.example.ts.net' };
    expect((await request(server, '/', { Host: 'desk.example.ts.net' })).status).toBe(200);
    expect((await request(server, '/api/channels', { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await request(server, '/', { 'Tailscale-Funnel-Request': '?1' })).status).toBe(403);
  });

  it('counts only its own whole origin as its own: a page on another local port is another site', async () => {
    const { server } = await remote(); await server.setEnabled(true); server.tailscale = { ...server.tailscale, host: 'desk.example.ts.net' };
    const pair = (origin: string) => fetch(base(server) + '/api/pair', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: JSON.stringify({ code: 'AAAAAAAAAA', name: 'x' }) });
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:1', 'http://desk.example.ts.net', 'https://desk.example.ts.net:8443']) expect((await pair(origin)).status, origin).toBe(403);
    // Its own page, on loopback or on the tailnet, reaches the handler (no code is showing, so it is refused there).
    for (const origin of [`http://127.0.0.1:${server.address}`, `http://localhost:${server.address}`, 'https://desk.example.ts.net']) expect((await pair(origin)).status, origin).toBe(401);
  });

  it('says why a request body was refused: too large (413) or not JSON (400)', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    const pair = (body: string) => fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const large = await pair(JSON.stringify({ code: 'x'.repeat(40 * 1024), name: 'x' })); expect(large.status).toBe(413); expect(await large.json()).toEqual({ error: 'Request too large.' });
    // Megabytes over: the rest is read and dropped, so the sender still gets the 413 rather than a reset connection.
    for (const megabytes of [1, 8]) { const huge = await pair('x'.repeat(megabytes * 1024 * 1024)); expect(huge.status, `${megabytes} MB`).toBe(413); }
    const garbled = await pair('not json'); expect(garbled.status).toBe(400); expect(await garbled.json()).toEqual({ error: 'The request was not valid JSON.' });
  });

  it('takes two chat requests from a device at a time, and keeps as many of its streams as the largest Round Table needs', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await runner(server); const other = await runner(server);
    // Two requests still sending their bodies hold the device's places.
    const open = () => { const req = http.request({ host: '127.0.0.1', port: server.address!, path: '/api/chat', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }); const answer = new Promise<number>((resolve) => req.on('response', (response) => { response.resume(); resolve(response.statusCode!); })); req.on('error', () => {}); req.write('{"action":"send",'); return { req, answer }; };
    const chat = (key: string) => fetch(base(server) + '/api/chat', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
    // Asked until the two have reached the server (a fixed 50 ms was not always enough on a CI runner: 400, not 429).
    const first = open(); const second = open(); let refused = await chat(token);
    for (let i = 0; i < 100 && refused.status !== 429; i++) { await new Promise((resolve) => setTimeout(resolve, 20)); refused = await chat(token); }
    expect(refused.status).toBe(429); expect(((await refused.json()) as { error: string }).error).toMatch(/still sending/);
    // Before, a Stop or an approval got 429 too while two sends (images, say) were in flight. Now it goes on (here to a channel that
    // takes no chat messages, 409); a send does not, nor anything larger than a steering request.
    const steer = (body: unknown) => fetch(base(server) + '/api/chat', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const run = { sessionId: 's1', runId: '00000000-0000-4000-8000-000000000000' };
    for (const body of [{ ...run, action: 'interrupt' }, { ...run, action: 'answer', requestId: 'r1', allow: true }, { ...run, action: 'table-stop' }]) expect((await steer(body)).status, body.action).toBe(409);
    expect((await steer({ ...run, action: 'send', text: 'hi', images: [] })).status).toBe(429);
    expect((await steer({ ...run, action: 'interrupt', padding: 'x'.repeat(600 * 1024) })).status).toBe(429);
    // Another device is not held up; a finished request gives its place back.
    expect((await chat(other)).status).toBe(400);
    first.req.end('"x":1}'); expect(await first.answer).toBe(400); expect((await chat(token)).status).toBe(400);
    second.req.end('}'); await second.answer;
    // A phone follows each seat of a Round Table on a stream of its own, and a linked computer's tab each channel: all stay open (at four, a table of five reconnected in a loop).
    expect(STREAMS_PER_DEVICE).toBeGreaterThanOrEqual(Math.max(MAX_SEATS, MAX_CHANNELS));
    const live = (server as unknown as { streams: Set<{ device: string }> }).streams;
    const streams = Array.from({ length: STREAMS_PER_DEVICE + 1 }, () => new AbortController()); cleanup.push(() => { for (const controller of streams) controller.abort(); });
    const follow = async (controller: AbortController) => (await fetch(base(server) + '/api/stream?sessionId=s1', { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })).body!.getReader();
    const readers = []; for (const controller of streams.slice(0, MAX_CHANNELS)) readers.push(await follow(controller));
    expect(live.size).toBe(MAX_CHANNELS);
    // One more than the limit ends the device's oldest, not itself.
    for (const controller of streams.slice(MAX_CHANNELS)) readers.push(await follow(controller));
    const ended = async (reader: ReadableStreamDefaultReader<Uint8Array>) => { for (;;) { const { done } = await reader.read(); if (done) return true; } };
    expect(await ended(readers[0])).toBe(true);
    expect(live.size).toBe(STREAMS_PER_DEVICE);
  });

  it('keeps a pairing code when the list filled up after it was made, and says what to do', async () => {
    const { server, root } = await remote(); await server.setEnabled(true); const code = server.pair().pairing!.code;
    const full = Array.from({ length: 20 }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: `Phone ${index}`, tokenHash: 'a'.repeat(64), createdAt: new Date().toISOString(), lastSeen: null }));
    fs.writeFileSync(path.join(root, 'remote-devices.json'), JSON.stringify(full));
    const response = await fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Phone' }) });
    expect(response.status).toBe(409); expect((await response.json() as { error: string }).error).toMatch(/Remove one/); expect(server.status().pairing?.code).toBe(code);
  });

  it('refuses a computer link code from a phone, which sends no machine id, and keeps the code for the computer', async () => {
    const { server } = await remote(); await server.setEnabled(true); const code = server.pair('computer').pairing!.code;
    const response = await fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'iPhone' }) });
    expect(response.status).toBe(409); expect((await response.json() as { error: string }).error).toMatch(/for linking another computer, not a phone/);
    expect(server.status().devices).toEqual([]); expect(server.status().pairing?.code).toBe(code);
    const laptop = await fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: 'Laptop', machineId: '6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f' }) });
    expect(laptop.status).toBe(200); expect(server.status().devices).toMatchObject([{ kind: 'computer', canRun: true }]);
  });

  it('starts once when asked twice at once, and a stop during a start leaves it off', async () => {
    // A fixed port, as in the app: a second listen there would fail with "in use".
    const probe = net.createServer(); await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve)); const port = (probe.address() as net.AddressInfo).port; await new Promise<void>((resolve) => probe.close(() => resolve()));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} }, port, '', async () => 'sent'); cleanup.push(() => server.stop());
    await Promise.all([server.setEnabled(true), server.start()]);
    expect(server.status()).toMatchObject({ listening: true, error: null });
    await server.stop(); const starting = server.start(); await server.setEnabled(false); await starting;
    expect(server.status()).toMatchObject({ enabled: false, listening: false });
    // On, off and on again at once: the last one wins, after the stop that waited on the first start.
    await Promise.all([server.setEnabled(true), server.setEnabled(false), server.setEnabled(true)]);
    expect(server.status()).toMatchObject({ enabled: true, listening: true, error: null });
  });

  it('pairs a phone once with a short-lived code and stores only a hash of its key', async () => {
    const { server, root } = await remote(); await server.setEnabled(true);
    const code = server.pair().pairing!.code; expect(code).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
    const attempt = (value: string) => fetch(base(server) + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: value, name: 'Phone\u0007' }) });
    expect((await attempt('WRONGCODE2')).status).toBe(401);
    // Typed as the card shows it, in two halves.
    const response = await attempt(shownPairingCode(code).toLowerCase()); expect(response.status).toBe(200);
    const { token, device } = await response.json() as { token: string; device: { name: string } };
    expect(device.name).toBe('Phone'); expect((await attempt(code)).status).toBe(401);
    const stored = fs.readFileSync(path.join(root, 'remote-devices.json'), 'utf8'); expect(stored).not.toContain(token);
    expect(server.status().devices).toHaveLength(1); expect(server.status().pairing).toBeNull();
  });

  it('never links a computer without a code: Tailscale Serve vouching for the same login only lets it say who it is', async () => {
    const { server } = await remote(); await server.setEnabled(true); server.identity = { id: '11111111-1111-4111-8111-111111111111', name: 'Desk' };
    const MACHINE = '6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f'; const me = { 'Tailscale-User-Login': 'Person@Example.com' };
    const hello = (headers: Record<string, string>) => fetch(base(server) + '/api/hello', { headers });
    const autoLink = (headers: Record<string, string>) => fetch(base(server) + '/api/auto-link', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ name: 'Laptop', machineId: MACHINE }) });
    // Not serving on the tailnet, or no login known: nobody is vouched for.
    expect((await hello(me)).status).toBe(403);
    server.tailscale = { ...server.tailscale, host: 'desk.example.ts.net', serving: true, login: 'person@example.com' };
    // Someone else's login, a tagged device or a request without Serve's header, and Funnel traffic, are refused.
    const strangers: Record<string, string>[] = [{}, { 'Tailscale-User-Login': 'someone@else.com' }, { ...me, 'Tailscale-Funnel-Request': '?1' }];
    for (const headers of strangers) expect((await hello(headers)).status).toBe(403);
    expect(await (await hello(me)).json()).toEqual({ computer: { id: '11111111-1111-4111-8111-111111111111', name: 'Desk' } });
    // An older Trace's auto-link (or any program on that login) gets no key, and is told how to link.
    for (const headers of [me, ...strangers.slice(0, 2)]) {
      const refused = await autoLink(headers); expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'Linking needs a code. Make one in Settings → Phone and computers on one computer, and enter it on the other.' });
    }
    expect(server.status().devices).toEqual([]); expect(server.status()).not.toHaveProperty('autoLink');
    // A code made here still links it.
    const token = await computer(server); expect((await fetch(base(server) + '/api/channels', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it('drops a pairing code after ten wrong tries', async () => {
    const { server } = await remote(); await server.setEnabled(true); const code = server.pair().pairing!.code;
    for (let i = 0; i < 10; i++) await fetch(base(server) + '/api/pair', { method: 'POST', body: JSON.stringify({ code: 'AAAAAAAAAA', name: 'x' }) });
    const last = await fetch(base(server) + '/api/pair', { method: 'POST', body: JSON.stringify({ code, name: 'x' }) });
    expect(last.status).toBe(401); expect(server.status().pairing).toBeNull();
  });

  it('needs a device key for everything but the page and pairing, and revoking one locks it out', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await paired(server);
    expect((await fetch(base(server) + '/api/channels')).status).toBe(401);
    expect((await fetch(base(server) + '/api/channels', { headers: { Authorization: 'Bearer ' + 'x'.repeat(43) } })).status).toBe(401);
    const channels = await (await fetch(base(server) + '/api/channels', { headers: { Authorization: `Bearer ${token}` } })).json();
    expect(channels).toEqual([expect.objectContaining({ channel: 1, title: 'Claude Code', running: true, runId: 'r1' }), expect.objectContaining({ channel: 2, running: false, runId: null })]);
    server.revoke(server.status().devices[0].id);
    expect((await fetch(base(server) + '/api/channels', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it('streams the current screen, live output and waiting prompts, and passes typing to the CLI', async () => {
    const { server, writes } = await remote(); await server.setEnabled(true); const token = await runner(server);
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' });
    server.onSessionEvent({ type: 'data', sessionId: 's1', runId: 'r1', data: 'earlier output\r\n' });
    const seen = await events(server, token, 's1', 4, () => {
      server.onSessionEvent({ type: 'data', sessionId: 's1', runId: 'r1', data: 'Allow command? [y/n]' });
      server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Approval requested: npm test', at: new Date().toISOString() });
    });
    expect(seen.map((item) => item.type)).toEqual(['channels', 'replay', 'output', 'channels']);
    expect(seen[1].data).toMatchObject({ sessionId: 's1', runId: 'r1', cols: 80, rows: 24 }); expect((seen[1].data as { data: string }).data).toContain('earlier output');
    expect((seen[3].data as { attention: string | null }[])[0].attention).toBe('Approval requested: npm test');
    const send = (body: unknown) => fetch(base(server) + '/api/input', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await send({ sessionId: 's1', runId: 'r1', data: 'y' })).status).toBe(200);
    expect(writes).toEqual([{ reference: { sessionId: 's1', runId: 'r1' }, data: 'y' }]);
    expect(server.channels()[0].attention).toBeNull();
    expect((await send({ sessionId: 's1', runId: 'old', data: 'y' })).status).toBe(409);
    expect((await send({ sessionId: 's1', runId: 'r1', data: 'x'.repeat(5000) })).status).toBe(400);
  });

  it('says input failed when it waited for its turn’s snapshot and the run ended meanwhile, and keeps the prompt waiting', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await runner(server);
    (server as unknown as { host: RemoteHost }).host.write = () => Promise.reject(new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.'));
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' });
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Approval requested: npm test', at: new Date().toISOString() });
    const response = await fetch(base(server) + '/api/input', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 's1', runId: 'r1', data: '\r' }) });
    expect(response.status).toBe(409); expect(await response.json()).toEqual({ error: 'This process has ended or the channel reference is stale.' });
    expect(server.channels()[0].attention).toBe('Approval requested: npm test');
  });
  it('says what a channel waits for, and refuses Allow or Deny once that request was answered, telling alike requests apart by id', async () => {
    const { server, writes } = await remote(); await server.setEnabled(true); const token = await runner(server);
    const bash = 'Claude needs your permission to use Bash'; const ask = () => server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: bash, kind: 'permission', at: new Date().toISOString() });
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' });
    ask(); const first = server.channels()[0].attentionId!;
    expect(server.channels()[0]).toMatchObject({ attention: bash, waitingFor: 'permission' }); expect(first).toBeTruthy();
    const send = (body: unknown) => fetch(base(server) + '/api/input', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    // The same words asked again are another request: an answer to the first is refused, and nothing reaches the CLI.
    ask(); const second = server.channels()[0].attentionId!; expect(second).not.toBe(first);
    const stale = await send({ sessionId: 's1', runId: 'r1', data: 'y', attention: first });
    expect(stale.status).toBe(409); expect(await stale.json()).toEqual({ error: ANSWERED, answered: true }); expect(writes).toEqual([]);
    expect((await send({ sessionId: 's1', runId: 'r1', data: 'y', attention: second })).status).toBe(200); expect(writes).toHaveLength(1);
    // Answered (by that tap, or on the computer): another tap on it is refused too; the next request takes answers again.
    expect((await send({ sessionId: 's1', runId: 'r1', data: 'y', attention: second })).status).toBe(409);
    ask(); expect((await send({ sessionId: 's1', runId: 'r1', data: 'y', attention: server.channels()[0].attentionId })).status).toBe(200);
    // A question, or an attention from a Trace that does not say, carries no kind.
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Pick one', kind: 'question', at: new Date().toISOString() });
    expect(server.channels()[0].waitingFor).toBe('question');
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Waiting', at: new Date().toISOString() });
    expect(server.channels()[0].waitingFor).toBeUndefined();
  });
  it('refuses input from a phone removed while its request was still arriving', async () => {
    const { server, writes } = await remote(); await server.setEnabled(true); const token = await runner(server);
    const result = new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address!, path: '/api/input', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, (response) => { response.resume(); resolve(response.statusCode!); });
      req.on('error', reject); req.write('{"sessionId":"s1","runId":"r1",');
      setTimeout(() => { server.revoke(server.status().devices[0].id); req.end('"data":"y"}'); }, 100);
    });
    expect(await result).toBe(401); expect(writes).toEqual([]);
  });

  it('gives no phone key to a computer removed while its request was still arriving', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await computer(server);
    const result = new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address!, path: '/api/phone-key', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, (response) => { response.resume(); resolve(response.statusCode!); });
      req.on('error', reject); req.write('{"name":"Phone",');
      setTimeout(() => { server.revoke(server.status().devices[0].id); req.end('"relayKey":"k"}'); }, 100);
    });
    expect(await result).toBe(401); expect(server.status().devices).toEqual([]);
  });

  it('keeps the paired devices readable whatever relay key a linked computer sends', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await computer(server);
    const response = await fetch(base(server) + '/api/phone-key', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Phone', relayKey: 'k'.repeat(100) }) });
    expect(response.status).toBe(200); expect(server.status().devices).toHaveLength(2);
  });

  it('tells connected phones, not linked computers, that bots’ chats changed, so a phone showing one reads them again (docs/bots.md, section 22)', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await paired(server); const linked = await computer(server);
    const seen = await events(server, token, null, 2, () => server.botChatsChanged());
    expect(seen.map((event) => event.type)).toContain('bot-chats'); expect(seen.find((event) => event.type === 'bot-chats')!.data).toEqual({});
    // A linked computer's tab shows channels only: its stream gets the next channel list, never this event.
    const other = await events(server, linked, null, 2, () => { server.botChatsChanged(); titles[0] = 'Renamed'; server.channelsChanged(); });
    expect(other.map((event) => event.type)).not.toContain('bot-chats');
  });
  it('tells connected phones when the saved channels change, and only when the list they see is different', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await paired(server);
    const seen = await events(server, token, null, 2, () => { titles[0] = 'Renamed'; server.channelsChanged(); });
    expect((seen[1].data as { title: string }[])[0].title).toBe('Renamed');
  });

  it('tells a phone that reconnected when the list goes back to what was sent before it left', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await paired(server);
    const streams = (server as unknown as { streams: Set<unknown> }).streams;
    await events(server, token, null, 2, () => { titles[0] = 'Renamed'; server.channelsChanged(); });
    for (let i = 0; i < 100 && streams.size; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    // Changed while no phone was connected: nothing is sent, and the phone that comes back is given the list as it is.
    titles[0] = 'Claude Code'; server.channelsChanged();
    const seen = await events(server, token, null, 2, () => { titles[0] = 'Renamed'; server.channelsChanged(); });
    expect((seen[0].data as { title: string }[])[0].title).toBe('Claude Code'); expect((seen[1].data as { title: string }[])[0].title).toBe('Renamed');
  });

  it('forgets why a channel failed once it leaves the workspace', async () => {
    const { server } = await remote();
    server.onSessionEvent({ type: 'exit', sessionId: 'gone', runId: 'r9', exitCode: 1, diagnostic: 'Error: crashed' });
    const failures = (server as unknown as { failures: Map<string, string> }).failures; expect(failures.has('gone')).toBe(true);
    server.channelsChanged(); expect(failures.has('gone')).toBe(false);
  });

  it('keeps a watch-only phone from taking a channel to its size by force, and lets it ask without force and mark what it saw', async () => {
    const { server, running } = await remote(); const resizes: number[][] = []; Object.assign(running[0], { cols: 120, rows: 40 });
    (server as unknown as { host: RemoteHost }).host.resize = (_reference, cols, rows) => { resizes.push([cols, rows]); Object.assign(running[0], { cols, rows }); };
    await server.setEnabled(true); const token = await paired(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const size = (force: boolean) => fetch(base(server) + '/api/size', { method: 'POST', headers, body: JSON.stringify({ sessionId: 's1', runId: 'r1', cols: 40, rows: 20, ...(force ? { force } : {}) }) });
    const forced = await size(true); expect(forced.status).toBe(403); expect(await forced.json()).toEqual({ error: WATCH_ONLY }); expect(resizes).toEqual([]);
    expect((await size(false)).status).toBe(200);
    expect((await fetch(base(server) + '/api/seen', { method: 'POST', headers, body: JSON.stringify({ sessionId: 's1' }) })).status).toBe(200);
  });
  it('gives a channel back once no stream of the phone that sized it follows it any more', async () => {
    const { server, running } = await remote(); const resizes: number[][] = [];
    Object.assign(running[0], { cols: 120, rows: 40 });
    (server as unknown as { host: RemoteHost }).host.resize = (_reference, cols, rows) => { resizes.push([cols, rows]); Object.assign(running[0], { cols, rows }); };
    await server.setEnabled(true); const token = await runner(server); const id = server.status().devices[0].id;
    // "Fit to phone" that arrived after the phone's stream had gone.
    const size = await fetch(base(server) + '/api/size', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 's1', runId: 'r1', cols: 40, rows: 20, force: true }) });
    expect(await size.json()).toEqual({ ok: true, held: true }); expect(resizes).toEqual([[40, 20]]);
    const inner = server as unknown as { streams: Set<unknown>; releaseOrphans(now?: number): void };
    // Within a reconnect's time it stays, and while a stream of it follows the channel it stays.
    inner.releaseOrphans(); expect(resizes).toHaveLength(1);
    const following = { device: id, kind: 'phone', sessionId: 's1' }; inner.streams.add(following);
    inner.releaseOrphans(Date.now() + 60000); expect(resizes).toHaveLength(1);
    inner.streams.delete(following); inner.releaseOrphans(Date.now() + 60000); expect(resizes).toEqual([[40, 20], [120, 40]]);
    // A linked computer's channel: there the size is this computer's, so this one gives it back when the phone is gone.
    const relayed: [string, unknown][] = [];
    server.setRelay({ channels: () => [], snapshot: () => false, write: async () => {}, phoneKey: async () => { throw new Error('unused'); }, size: async (sessionId, _runId, size) => { relayed.push([sessionId, size]); } });
    const remoteSize = await fetch(base(server) + '/api/size', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'far', runId: 'r9', cols: 40, rows: 20 }) });
    expect(remoteSize.status).toBe(200); expect(relayed).toEqual([['far', { cols: 40, rows: 20 }]]);
    inner.releaseOrphans(); const watching = { device: id, kind: 'phone', sessionId: 'far' }; inner.streams.add(watching); inner.releaseOrphans(Date.now() + 60000); expect(relayed).toHaveLength(1);
    inner.streams.delete(watching); inner.releaseOrphans(Date.now() + 60000); await new Promise((resolve) => setImmediate(resolve));
    expect(relayed).toEqual([['far', { cols: 40, rows: 20 }], ['far', null]]);
  });

  it('gives a channel to a viewer that only watched it once that viewer types into it, and back to the desktop when its tile is used (1.35.2)', async () => {
    const { server, running } = await remote(); const resizes: number[][] = [];
    Object.assign(running[0], { cols: 120, rows: 40 }); const host = (server as unknown as { host: RemoteHost }).host;
    host.resize = (_reference, cols, rows) => { resizes.push([cols, rows]); Object.assign(running[0], { cols, rows }); };
    await server.setEnabled(true); const token = await runner(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    // Asked without force (only watching): recorded, not drawn.
    await fetch(base(server) + '/api/size', { method: 'POST', headers, body: JSON.stringify({ sessionId: 's1', runId: 'r1', cols: 40, rows: 20 }) }); expect(resizes).toEqual([]);
    // It types into that channel: it leads, at its size.
    await fetch(base(server) + '/api/input', { method: 'POST', headers, body: JSON.stringify({ sessionId: 's1', runId: 'r1', data: 'y' }) }); expect(resizes).toEqual([[40, 20]]);
    // The desktop's tile focused: the desktop leads again; nothing changes by itself after that.
    server.desktopFocus('s1'); expect(resizes).toEqual([[40, 20], [120, 40]]);
    await new Promise((resolve) => setTimeout(resolve, 100)); expect(resizes).toHaveLength(2);
  });

  it('lets a phone read and change the everyday settings only, and refuses every computer-only one', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host;
    // The host as main.ts wires it: the saved preferences, with a phone's change put into them and nothing else touched.
    let saved: HubPreferences = { ...DEFAULT_PREFERENCES, driveDirectory: 'D:\\Drive', syncDevices: true, dailyTokens: 500000 }; const changes: unknown[] = [];
    host.settings = () => phoneSettings(saved); host.changeSettings = (change) => { changes.push(change); saved = withPhoneSettings(saved, change); };
    await server.setEnabled(true); const token = await paired(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const read = () => fetch(base(server) + '/api/settings', { headers }); const change = (body: unknown, as = headers) => fetch(base(server) + '/api/settings', { method: 'POST', headers: as, body: JSON.stringify(body) });
    // No key, no settings.
    expect((await fetch(base(server) + '/api/settings')).status).toBe(401); expect((await change({ alerts: false }, { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' })).status).toBe(401);
    // Any paired phone reads the ten, and nothing else of the preferences (no folder, no sync).
    expect(await (await read()).json()).toEqual({ useClaude: true, useCodex: true, useGemini: true, updateAgents: true, suggestReplies: true, suggestRepliesOthers: false, channelTools: false, automaticMemory: true, autoApplyRules: true, safeActions: true, taskPullRequests: true, watchPullRequests: true, autoCleanup: true, autoChecks: true, taskTools: true, alerts: true, dailyTokens: 500000, dailyCost: null, limitWarning: null });
    // A watch-only phone (no Can start and stop agents) changes nothing, alerts and budgets included (2026-12-13).
    const untouched = JSON.stringify(saved);
    for (const body of [{ alerts: false }, { dailyCost: 12.5 }, { limitWarning: 90 }, { safeActions: false }, { watchPullRequests: false }]) { const refused = await change(body); expect(refused.status).toBe(403); expect(await refused.json()).toEqual({ error: WATCH_ONLY }); }
    // The right is judged before the body is read: even a body that is not settings at all is refused as watch-only, not read and found wanting.
    expect((await change({ driveDirectory: 'C:\\x' })).status).toBe(403);
    expect(changes).toEqual([]); expect(JSON.stringify(saved)).toBe(untouched);
    server.setCanRun(server.status().devices[0].id, true);
    expect((await change({ alerts: false, dailyCost: 12.5, limitWarning: 90 })).status).toBe(200);
    const answer = await change({ safeActions: false, taskPullRequests: false }); expect(answer.status).toBe(200); expect(await answer.json()).toMatchObject({ safeActions: false, taskPullRequests: false, autoChecks: true, alerts: false, dailyCost: 12.5, limitWarning: 90 });
    expect(await (await change({ watchPullRequests: false, autoCleanup: false })).json()).toMatchObject({ watchPullRequests: false, autoCleanup: false }); expect(saved).toMatchObject({ watchPullRequests: false, autoCleanup: false });
    // The everyday switches the computer's Settings has (engines, updates, suggestions, channel tools, memory, rules) and bots' quiet hours (two clock times; its zone is the computer's).
    expect((await change({ useCodex: false, updateAgents: false, suggestReplies: false, channelTools: true, automaticMemory: false, autoApplyRules: false })).status).toBe(200);
    expect(saved).toMatchObject({ useCodex: false, updateAgents: false, suggestReplies: false, channelTools: true, automaticMemory: false, autoApplyRules: false });
    expect((await change({ quietHours: { from: '22:00', to: '07:00' } })).status).toBe(200); expect((await change({ quietHours: null })).status).toBe(200); expect(changes.slice(-2)).toEqual([{ quietHours: { from: '22:00', to: '07:00' } }, { quietHours: null }]);
    // null clears a budget and puts the warning share back to its default.
    expect((await change({ dailyTokens: null, limitWarning: null })).status).toBe(200); expect(saved.dailyTokens).toBeNull(); expect('limitWarning' in saved).toBe(false);
    // The computer's other preferences are as they were.
    expect(saved).toMatchObject({ driveDirectory: 'D:\\Drive', syncDevices: true, folderId: DEFAULT_PREFERENCES.folderId, terminalFontSize: 13 });
    // A computer-only field is refused, alone or beside an allowed one, and nothing of that request is saved.
    const before = JSON.stringify(saved); const count = changes.length;
    for (const bad of [{ driveDirectory: 'C:\\Elsewhere' }, { syncDevices: false }, { folderId: 'abc' }, { alerts: true, driveDirectory: 'C:\\Elsewhere' }, { alerts: true, syncDevices: false }, { advancedTools: true },
      { openAtLogin: false }, { keepAwake: false }, { closeToTray: false }, { quitWarning: false }, { backgroundRunner: false }, { resumeOnStart: false }, { terminalFontSize: 22 }, { terminalWebGL: true }, { prices: [] }, { recentProjects: ['C:\\x'] }, { tablePresets: [] },
      { canRun: true }, { enabled: true }, { hooks: [{ program: 'C:\\x.exe' }] }, { preferences: { driveDirectory: 'C:\\x' } }, { __proto__: { driveDirectory: 'C:\\x' }, constructor: {} },
      // In range and of its kind, as the computer's own Settings keeps them; and never nothing at all.
      { useClaude: 'no' }, { quietHours: { from: '25:00', to: '07:00' } }, { quietHours: { from: '22:00', to: '22:00' } }, { quietHours: { from: '22:00', to: '07:00', timezone: 'Asia/Tokyo' } }, { quietHours: '22:00' }, { dailyTokens: 0 }, { dailyTokens: 1.5 }, { dailyCost: 0 }, { dailyCost: -1 }, { limitWarning: 49 }, { limitWarning: 100 }, { alerts: 'yes' }, { safeActions: 1 }, { watchPullRequests: 'no' }, { autoCleanup: 0 }, { worktreeSetup: false }, {}, [], 'alerts', null]) expect((await change(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(JSON.stringify(saved)).toBe(before); expect(changes).toHaveLength(count);
    // A linked computer reads and changes the same ten (owner's decision, 2026-12-19), and nothing else: the computer-only fields stay refused for it too.
    const laptop = await computer(server); const linked = { Authorization: `Bearer ${laptop}`, 'Content-Type': 'application/json' };
    expect(await (await fetch(base(server) + '/api/settings', { headers: linked })).json()).toMatchObject({ alerts: false, dailyCost: 12.5 });
    expect((await change({ alerts: true }, linked)).status).toBe(200); expect(saved.alerts).toBe(true); expect((await fetch(base(server) + '/api/settings')).status).toBe(401);
    const keep = JSON.stringify(saved); const kept = changes.length;
    for (const bad of [{ driveDirectory: 'C:\\Elsewhere' }, { alerts: true, syncDevices: false }, { hooks: [{ program: 'C:\\x.exe' }] }, { canRun: true }, {}]) expect((await change(bad, linked)).status, JSON.stringify(bad)).toBe(400);
    expect(JSON.stringify(saved)).toBe(keep); expect(changes).toHaveLength(kept);
    // A phone removed on the computer is refused.
    server.revoke(server.status().devices.find((device) => device.kind === 'phone')!.id); expect((await change({ alerts: true })).status).toBe(401); expect(JSON.stringify(saved)).toBe(keep);
    // A host without the hooks (an older wiring) answers that it cannot, and does not fail.
    delete host.settings; const again = await paired(server); expect((await fetch(base(server) + '/api/settings', { headers: { Authorization: `Bearer ${again}` } })).status).toBe(409);
  });

  it('lets a phone that may start agents read and change a channel\'s settings, and no other phone', async () => {
    const { server } = await remote(); const changes: unknown[] = []; const host = (server as unknown as { host: RemoteHost }).host;
    host.channelSettings = async (sessionId) => ({ sessionId, title: 'One', engine: 'claude', chat: false, running: false, permissions: 'edits', model: 'claude-opus-5-5', models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }] });
    host.changeChannel = async (change) => { if (change.model === 'refused') throw new HubError('REMOTE_CONTROL', 'The model changes only while the channel is stopped.'); changes.push(change); };
    await server.setEnabled(true); const token = await paired(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const read = () => fetch(base(server) + '/api/channel-settings?sessionId=s1', { headers }); const change = (body: unknown) => fetch(base(server) + '/api/channel-settings', { method: 'POST', headers, body: JSON.stringify(body) });
    // Off until the person allows it for that phone.
    expect((await read()).status).toBe(403); expect((await change({ sessionId: 's1', title: 'New' })).status).toBe(403); expect(changes).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect(await (await read()).json()).toMatchObject({ title: 'One', permissions: 'edits', model: 'claude-opus-5-5', models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5' }] });
    expect((await fetch(base(server) + '/api/channel-settings?sessionId=nope', { headers })).status).toBe(400);
    expect((await change({ sessionId: 's1', title: 'New name', permissions: 'ask', model: 'claude-fable-5-2' })).status).toBe(200);
    expect(changes).toEqual([{ sessionId: 's1', title: 'New name', permissions: 'ask', model: 'claude-fable-5-2' }]);
    // What the window would not store is refused here: an unknown channel, a level or field it does not have, a model that is no ID.
    for (const bad of [{ sessionId: 'nope', title: 'x' }, { sessionId: 's1', permissions: 'everything' }, { sessionId: 's1', model: 'a model; rm -rf' }, { sessionId: 's1', account: 'work' }, { sessionId: 's1', title: '' }]) expect((await change(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(changes).toHaveLength(1);
    // Auto, which the phone's Channel sheet offers for Claude Code, is a level like the others (it was refused as unreadable).
    expect((await change({ sessionId: 's1', permissions: 'auto' })).status).toBe(200); expect(changes.at(-1)).toEqual({ sessionId: 's1', permissions: 'auto' });
    // Full access is asked for on the device first, and said so: without that (an older app) it is refused here, with a message to update; with it, it is not passed on to the window.
    const before = changes.length; const unconfirmed = await change({ sessionId: 's1', permissions: 'full' }); expect(unconfirmed.status).toBe(400); expect((await unconfirmed.json() as { error: string }).error).toMatch(/confirmed.*Update Trace/); expect(changes).toHaveLength(before);
    expect((await change({ sessionId: 's1', permissions: 'full', confirmFull: true })).status).toBe(200); expect(changes.at(-1)).toEqual({ sessionId: 's1', permissions: 'full' });
    expect((await change({ sessionId: 's1', permissions: 'edits', confirmFull: false })).status).toBe(400);
    // Why the window refused reaches the phone.
    const refused = await change({ sessionId: 's1', model: 'refused' }); expect(refused.status).toBe(409); expect((await refused.json() as { error: string }).error).toContain('only while the channel is stopped');
  });

  it.each(['phone', 'computer'] as const)("takes an added agent's model names for its own channel from a %s, and no others' (AGENT_MODEL)", async (kind) => {
    const { server } = await remote(); const changes: unknown[] = []; const host = (server as unknown as { host: RemoteHost }).host; const engines = ['claude', 'codex', 'gemini', 'custom', 'shell'] as const;
    host.sessions = () => engines.map((engine) => ({ id: engine, title: engine, engine })); host.botChats = () => ['bot']; host.channelSettings = async () => null; host.changeChannel = async (change) => { changes.push(change); };
    await server.setEnabled(true); const token = kind === 'phone' ? await runner(server) : await computer(server);
    const change = async (sessionId: string, model: string, more = {}) => (await fetch(base(server) + '/api/channel-settings', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, model, ...more }) })).status;
    for (const model of ['ollama:llama3@latest', 'vendor/big+fast@1', 'plain', 'x'.repeat(120), '']) { expect(await change('custom', model), model).toBe(200); expect(changes.splice(0)).toEqual([{ sessionId: 'custom', model }]); }
    // It becomes a launch argument: nothing that reads as an option, no space, and nothing its saved channel could not hold (brackets, over 120).
    for (const model of ['--bad', '-m', '@latest', '+fast', 'two words', ' padded@1', 'padded@1 ', 'a@1\n', 'a@1;rm', 'sonnet[1m]', 'x'.repeat(121)]) expect(await change('custom', model), JSON.stringify(model)).toBe(400);
    // The others keep their limits; a bot's chat, whose agent is not known here, has theirs. The rest of a refused change is not made either.
    for (const id of ['claude', 'codex', 'gemini', 'shell', 'bot']) { for (const model of ['opus@latest', 'big+fast', '--bad', 'two words', 'x'.repeat(161)]) expect(await change(id, model, { title: 'New' }), `${id} ${model}`).toBe(400); expect(changes).toEqual([]); for (const model of ['sonnet[1m]', 'x'.repeat(160), '']) expect(await change(id, model), `${id} ${model}`).toBe(200); expect(changes.splice(0)).toHaveLength(3); }
  });

  it("keeps a phone's size when an old stream of it closes while a newer one follows the channel", async () => {
    const { server, running } = await remote(); const resizes: number[][] = [];
    Object.assign(running[0], { cols: 120, rows: 40 });
    (server as unknown as { host: RemoteHost }).host.resize = (_reference, cols, rows) => { resizes.push([cols, rows]); Object.assign(running[0], { cols, rows }); };
    await server.setEnabled(true); const token = await runner(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    await fetch(base(server) + '/api/size', { method: 'POST', headers, body: JSON.stringify({ sessionId: 's1', runId: 'r1', cols: 40, rows: 20, force: true }) });
    const open = async () => { const controller = new AbortController(); const response = await fetch(base(server) + '/api/stream?sessionId=s1', { headers, signal: controller.signal }); await response.body!.getReader().read(); return controller; };
    const old = await open(); const live = await open(); const streams = (server as unknown as { streams: Set<unknown> }).streams;
    old.abort(); for (let i = 0; i < 100 && streams.size > 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    // The reconnected phone's stream still follows it: nothing is given back.
    expect(streams.size).toBe(1); expect(resizes).toEqual([[40, 20]]);
    live.abort(); for (let i = 0; i < 100 && resizes.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(resizes).toEqual([[40, 20], [120, 40]]);
  });

  it("passes a phone's force on to a linked computer and tells the phone whether it holds the size", async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await runner(server); const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const asked: unknown[] = []; let held: boolean | undefined = false;
    server.setRelay({ channels: () => [], snapshot: () => false, write: async () => {}, phoneKey: async () => { throw new Error('unused'); }, size: async (...args) => { asked.push(args); return held === undefined ? {} : { held }; } });
    const size = async (force?: boolean) => (await fetch(base(server) + '/api/size', { method: 'POST', headers, body: JSON.stringify({ sessionId: 'far', runId: 'r9', cols: 40, rows: 20, ...(force ? { force } : {}) }) })).json();
    expect(await size()).toEqual({ ok: true, held: false }); held = true; expect(await size(true)).toEqual({ ok: true, held: true });
    expect(asked.map((args) => (args as unknown[])[3])).toEqual([undefined, true]);
    // A linked computer on an older Trace answers without `held`: as before, the phone is told only ok.
    held = undefined; expect(await size()).toEqual({ ok: true });
  });

  it('sends a new terminal size ahead of the output drawn at that size', async () => {
    const { server, running } = await remote(); await server.setEnabled(true); const token = await paired(server);
    Object.assign(running[0], { cols: 80, rows: 24 });
    const seen = await events(server, token, 's1', 4, () => {
      Object.assign(running[0], { cols: 120, rows: 40 }); server.resized('s1');
      server.onSessionEvent({ type: 'data', sessionId: 's1', runId: 'r1', data: 'redrawn' });
    });
    expect(seen[1].type).toBe('replay');
    expect(seen.slice(2)).toEqual([{ type: 'resize', data: { sessionId: 's1', runId: 'r1', cols: 120, rows: 40 } }, { type: 'output', data: { sessionId: 's1', runId: 'r1', data: 'redrawn' } }]);
  });

  it('replays the screen as it is now: full-screen mode kept however long ago it began, and why a CLI stopped', async () => {
    const { server, running } = await remote(); await server.setEnabled(true); const token = await paired(server);
    Object.assign(running[0], { cols: 40, rows: 10 });
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'codex' });
    server.onSessionEvent({ type: 'data', sessionId: 's1', runId: 'r1', data: '\x1b[?1049h' + 'x'.repeat(400 * 1024) + '\x1b[2J\x1b[HWorking' });
    Object.assign(running[0], { cols: 60, rows: 12 }); server.resized('s1');
    const [, replay] = await events(server, token, 's1', 2) as { data: { data: string; cols: number; rows: number } }[];
    expect(replay.data).toMatchObject({ cols: 60, rows: 12 }); expect(replay.data.data).toContain('\x1b[?1049h'); expect(replay.data.data).toContain('Working'); expect(replay.data.data.length).toBeLessThan(10000);
    const exited = await events(server, token, 's1', 3, () => {
      server.onSessionEvent({ type: 'data', sessionId: 's1', runId: 'r1', data: 'Error: model not available' });
      server.onSessionEvent({ type: 'exit', sessionId: 's1', runId: 'r1', exitCode: 1, diagnostic: 'Error: model not available' });
    }) as { type: string; data: { data: string } }[];
    expect(exited.filter((item) => item.type === 'output').at(-1)?.data.data).toMatch(/^\x1b\[\?1049l[\s\S]*Process exited · code 1[\s\S]*Error: model not available/);
  });

  it('drops the screens of channels that left the workspace, and keeps at most 32', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    for (let i = 0; i < 40; i++) server.onSessionEvent({ type: 'started', sessionId: `old-${i}`, runId: `r${i}`, pid: 1, cwd: '/p', engine: 'claude' });
    const replay = (server as unknown as { replay: Map<string, unknown> }).replay; expect(replay.size).toBe(32);
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' });
    server.channelsChanged(); expect([...replay.keys()]).toEqual(['s1']);
  });

  it('clears a waiting prompt when the person answers on the desktop, but not for focus reports', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Approve?', at: new Date().toISOString() });
    server.personInput('s1', '\x1b[I'); expect(server.channels()[0].attention).toBe('Approve?');
    server.personInput('s1', '\x1b[12;40R\x1b[?1;2c'); expect(server.channels()[0].attention).toBe('Approve?');
    server.personInput('s1', 'y'); expect(server.channels()[0].attention).toBeNull();
  });
});

describe('channel controls', () => {
  it('lets a linked computer close a channel here, and never a phone', async () => {
    const { server } = await remote(); const asked: { sessionId: string; control: string }[] = [];
    (server as unknown as { host: RemoteHost }).host.control = async (sessionId, control) => { asked.push({ sessionId, control }); };
    await server.setEnabled(true);
    const post = (token: string, body: unknown) => fetch(base(server) + '/api/control', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post(await computer(server), { sessionId: 's1', control: 'close' })).status).toBe(200);
    expect(asked).toEqual([{ sessionId: 's1', control: 'close' }]);
    expect((await post(await paired(server), { sessionId: 's1', control: 'close' })).status).toBe(403);
    expect(asked).toHaveLength(1);
  });
});

describe('Done, seen on any screen', () => {
  const seen = (server: RemoteServer, token: string, body: unknown) => fetch(base(server) + '/api/seen', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  it('lists the channels the window shows as Done, while they run, and clears one a phone or a linked computer looks at, here and in the window', async () => {
    const { server } = await remote(); await server.setEnabled(true); const told: string[] = []; server.onSeen = (sessionId) => told.push(sessionId);
    // s2 is not running: a Done the window still holds for it is not published.
    server.setDone(['s1', 's2']);
    expect(server.channels().map((channel) => channel.done)).toEqual([true, undefined]); expect(server.channels('computer')[0].done).toBe(true);
    const phone = await paired(server);
    // Seen is for every phone, not only one that may start and stop agents.
    expect((await seen(server, phone, { sessionId: 's1' })).status).toBe(200);
    expect(server.channels()[0].done).toBeUndefined(); expect(told).toEqual(['s1']);
    server.setDone(['s1']); expect((await seen(server, await computer(server), { sessionId: 's1' })).status).toBe(200);
    expect(server.channels()[0].done).toBeUndefined(); expect(told).toEqual(['s1', 's1']);
  });
  it('refuses a request that is not exactly a channel id, an unknown channel, and an unpaired device', async () => {
    const { server } = await remote(); await server.setEnabled(true); const told: string[] = []; server.onSeen = (sessionId) => told.push(sessionId);
    const phone = await paired(server); server.setDone(['s1']);
    expect((await seen(server, phone, { sessionId: 's1', runId: 'r1' })).status).toBe(400);
    expect((await seen(server, phone, { sessionId: '' })).status).toBe(400);
    expect((await seen(server, phone, { sessionId: 'elsewhere' })).status).toBe(400);
    expect((await seen(server, 'not-a-key', { sessionId: 's1' })).status).toBe(401);
    expect(server.channels()[0].done).toBe(true); expect(told).toEqual([]);
  });
  it('tells streams when Done changes, and drops it when the run ends or starts again', async () => {
    const { server } = await remote(); await server.setEnabled(true); const phone = await paired(server);
    const got = await events(server, phone, null, 2, () => server.setDone(['s1']));
    expect(got.filter((event) => event.type === 'channels').map((event) => (event.data as { done?: true }[])[0].done)).toEqual([undefined, true]);
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: 'r1', engine: 'claude', pid: 1, cwd: '/' } as never); expect(server.channels()[0].done).toBeUndefined();
    server.setDone(['s1']); server.onSessionEvent({ type: 'exit', sessionId: 's1', runId: 'r1', exitCode: 0, signal: null } as never); expect(server.channels()[0].done).toBeUndefined();
  });
});

describe('Ready and a plan at review, as the window shows them', () => {
  it('marks a running channel Ready, or at review, as the window says, never while it waits; Ready stays beside Replied, so a phone can tell it from a turn begun since', async () => {
    const { server } = await remote();
    // Nothing said yet (no window, or a computer before 1.72): no Ready, so the phone keeps showing Working as before.
    expect(server.channels()[0].ready).toBeUndefined();
    // Only a running channel is Ready: s2 has no run.
    server.setTurns(['s1', 's2'], []); expect(server.channels().map((channel) => channel.ready)).toEqual([true, undefined]);
    server.setDone(['s1']); expect(server.channels()[0]).toMatchObject({ done: true, ready: true }); server.setTurns([], []); expect(server.channels()[0]).toMatchObject({ done: true }); expect(server.channels()[0].ready).toBeUndefined(); server.setTurns(['s1'], []);
    server.setDone([]); server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Claude needs your permission to use Bash' } as never);
    expect(server.channels()[0].ready).toBeUndefined();
    server.onSessionEvent({ type: 'answered', sessionId: 's1', runId: 'r1', at: new Date().toISOString() } as never);
    server.setTurns([], ['s1']); expect(server.channels()[0]).toMatchObject({ review: true }); expect(server.channels()[0].ready).toBeUndefined();
  });
  it('marks a stopped channel finished as the window says, and tells streams; never one that runs', async () => {
    const { server } = await remote(); await server.setEnabled(true); const phone = await paired(server);
    const got = await events(server, phone, null, 2, () => { server.setFinished(['s1', 's2']); });
    expect(got.filter((event) => event.type === 'channels').map((event) => (event.data as { finished?: true }[]).map((channel) => channel.finished))).toEqual([[undefined, undefined], [undefined, true]]);
    server.setFinished([]); expect(server.channels()[1].finished).toBeUndefined();
  });
  it('tells streams when the window says a turn started or ended', async () => {
    const { server } = await remote(); await server.setEnabled(true); server.setTurns(['s1'], []); const phone = await paired(server);
    const got = await events(server, phone, null, 2, () => { server.setTurns([], []); });
    expect(got.filter((event) => event.type === 'channels').map((event) => (event.data as { ready?: true }[])[0].ready)).toEqual([true, undefined]);
  });
});

describe('failures, coaching and updates for other devices', () => {
  it('says why a channel stopped with an error until it starts again, and carries its coaching, reviewed on request', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host;
    const tip = { id: '3f1c2c8e-0000-4000-8000-000000000001', sessionId: 's1', engine: 'claude' as const, prompt: 'fix it', tips: ['Say what done looks like.'], at: new Date().toISOString(), review: null as null | { advice: string; rewrite: string } };
    host.coaching = (sessionId) => sessionId === 's1' ? tip : null; host.askCoach = async () => { tip.review = { advice: 'Name the page.', rewrite: 'Fix [page].' }; return tip; };
    await server.setEnabled(true);
    expect(server.channels()[0].coaching).toEqual({ id: tip.id, tips: ['Say what done looks like.'], review: null }); expect(server.channels()[1].coaching).toBeUndefined();
    const review = (token: string) => fetch(base(server) + '/api/coaching-review', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: tip.id }) });
    // A review runs an agent here: a phone not allowed to start agents may not ask for one; a linked computer may.
    expect((await review(await paired(server))).status).toBe(403); expect(server.channels()[0].coaching?.review).toBeNull();
    expect((await review(await computer(server))).status).toBe(200); expect(server.channels()[0].coaching?.review?.advice).toBe('Name the page.');
    server.onSessionEvent({ type: 'exit', sessionId: 's2', runId: 'r2', exitCode: 1, signal: null, diagnostic: 'Claude Code exited with code 1\nmore' } as never);
    expect(server.channels()[1].failed).toBe('Claude Code exited with code 1');
    server.onSessionEvent({ type: 'started', sessionId: 's2', runId: 'r3', engine: 'claude', pid: 1, cwd: '/' } as never); expect(server.channels()[1].failed).toBeUndefined();
  });
  it('lets a linked computer, and never a phone, update Trace here', async () => {
    const { server } = await remote(); (server as unknown as { host: RemoteHost }).host.update = async () => 'Installing Trace 1.15.0 there.';
    await server.setEnabled(true);
    const update = (token: string) => fetch(base(server) + '/api/update', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
    const answer = await update(await computer(server)); expect(answer.status).toBe(200); expect(await answer.json()).toEqual({ message: 'Installing Trace 1.15.0 there.' });
    expect((await update(await paired(server))).status).toBe(403);
  });
});

describe('restart and update from a linked computer (after 1.63.1)', () => {
  const status = { version: '1.61.0', platform: 'darwin', running: 2, kept: 1, update: { phase: 'available' as const, availableVersion: '1.62.0', progress: null, message: 'Version 1.62.0 is available to download.', canUpdate: true, note: null } };
  async function controlled() {
    const made = await remote(); const host = (made.server as unknown as { host: RemoteHost }).host; const quits: string[] = []; const updates: boolean[] = [];
    host.traceStatus = () => status;
    // `from`: the asking computer's name as it was linked, for the notice once Trace is back here.
    host.restart = async (from) => ({ message: 'Restarting Trace there.', quit: () => { quits.push(`quit from ${from}`); } });
    host.traceUpdate = async (stopKept, from) => { expect(from).toBe('Laptop'); updates.push(stopKept); return stopKept ? { state: 'installing', version: '1.62.0', message: 'Installing.' } : { state: 'refused', reason: 'kept', version: '1.62.0', message: '1 channel there is kept running.' }; };
    await made.server.setEnabled(true); return { ...made, host, quits, updates };
  }
  const post = (server: RemoteServer, pathname: string, token: string, body = '{}', headers: Record<string, string> = {}) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body });
  it('tells a linked computer how Trace is here, and never a phone', async () => {
    const { server } = await controlled();
    const read = (token: string) => fetch(base(server) + '/api/trace-status', { headers: { Authorization: `Bearer ${token}` } });
    const answer = await read(await computer(server)); expect(answer.status).toBe(200); expect(await answer.json()).toEqual(status);
    expect((await read(await paired(server))).status).toBe(403); expect((await read('')).status).toBe(401);
  });
  it('restarts for a linked computer only after answering it, at most once a while, and never for a phone, a stranger or Funnel', async () => {
    const { server, quits } = await controlled(); const laptop = await computer(server);
    for (const token of [await paired(server)]) expect((await post(server, '/api/trace-restart', token)).status).toBe(403);
    expect((await post(server, '/api/trace-restart', 'x'.repeat(43))).status).toBe(401);
    expect((await post(server, '/api/trace-restart', laptop, '{}', { 'Tailscale-Funnel-Request': '?1' })).status).toBe(403);
    // Nothing but an empty body: no command, no path, nothing else rides along.
    expect((await post(server, '/api/trace-restart', laptop, '{"command":"rm -rf /"}')).status).toBe(400); expect(quits).toEqual([]);
    const answer = await post(server, '/api/trace-restart', laptop); expect(answer.status).toBe(200); expect(await answer.json()).toEqual({ message: 'Restarting Trace there.' });
    for (let i = 0; i < 50 && !quits.length; i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(quits).toEqual(['quit from Laptop']);
    const again = await post(server, '/api/trace-restart', laptop); expect(again.status).toBe(429); expect(quits).toHaveLength(1);
  });
  it('says why it will not restart', async () => {
    const { server, host, quits } = await controlled(); host.restart = async () => { throw new HubError('RESTART_REFUSED', 'Something is running there.'); };
    const answer = await post(server, '/api/trace-restart', await computer(server)); expect(answer.status).toBe(409); expect(await answer.json()).toEqual({ error: 'Something is running there.' }); expect(quits).toEqual([]);
  });
  it('updates for a linked computer: a refusal costs nothing, so it can confirm and ask again; then at most once a while', async () => {
    const { server, updates } = await controlled(); const laptop = await computer(server);
    expect((await post(server, '/api/trace-update', await paired(server))).status).toBe(403);
    expect((await post(server, '/api/trace-update', laptop, '{"stopKept":"yes"}')).status).toBe(400);
    expect((await post(server, '/api/trace-update', laptop, '{"url":"https://example.com/evil.exe"}')).status).toBe(400); expect(updates).toEqual([]);
    expect(await (await post(server, '/api/trace-update', laptop)).json()).toMatchObject({ state: 'refused', reason: 'kept' });
    expect(await (await post(server, '/api/trace-update', laptop, '{"stopKept":true}')).json()).toMatchObject({ state: 'installing' }); expect(updates).toEqual([false, true]);
    expect((await post(server, '/api/trace-update', laptop, '{"stopKept":true}')).status).toBe(429); expect(updates).toHaveLength(2);
  });
  it('turns a body that is too large away before reading it whole', async () => {
    const { server, updates } = await controlled();
    expect((await post(server, '/api/trace-update', await computer(server), JSON.stringify({ stopKept: true, pad: 'x'.repeat(5000) }))).status).toBe(413); expect(updates).toEqual([]);
  });
});

describe('channel transcripts', () => {
  it('gives phones and linked computers a channel\'s conversation, and refuses unknown channels', async () => {
    const { server } = await remote();
    const history = { type: 'history' as const, messages: [{ role: 'user' as const, text: 'hello', images: 0 }], results: {} };
    (server as unknown as { host: RemoteHost }).host.transcript = (sessionId) => sessionId === 's1' ? history : null;
    await server.setEnabled(true);
    const read = async (token: string, sessionId: string) => { const response = await fetch(base(server) + `/api/transcript?sessionId=${sessionId}`, { headers: { Authorization: `Bearer ${token}` } }); return { status: response.status, body: await response.json() as { transcript?: unknown } }; };
    expect(await read(await paired(server), 's1')).toEqual({ status: 200, body: { transcript: history } });
    expect(await read(await computer(server), 's2')).toEqual({ status: 200, body: { transcript: null } });
    expect((await read(await paired(server), 'nope')).status).toBe(400);
  });
});

describe('app preview', () => {
  it('names a running channel’s app and gives a paired phone its picture, and nobody else', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host;
    host.preview = (sessionId) => sessionId === 's1' ? 'http://localhost:5173/' : null;
    host.previewPicture = async (sessionId) => { if (sessionId !== 's1') throw new HubError('PREVIEW_UNKNOWN', 'This channel is not running an app Trace can show.'); return Buffer.from([0xff, 0xd8, 0xff]); };
    await server.setEnabled(true);
    const channels = server.channels(); expect(channels.find((channel) => channel.sessionId === 's1')?.preview).toBe('http://localhost:5173/'); expect(channels.find((channel) => channel.sessionId === 's2')?.preview).toBeUndefined();
    const read = async (sessionId: string, token?: string) => { const response = await fetch(base(server) + `/api/preview?sessionId=${sessionId}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {}); return { status: response.status, body: await response.json() as { image?: string; error?: string } }; };
    const token = await paired(server);
    expect(await read('s1', token)).toEqual({ status: 200, body: { image: 'data:image/jpeg;base64,/9j/', url: 'http://localhost:5173/' } });
    expect(await read('s2', token)).toEqual({ status: 409, body: { error: 'This channel is not running an app Trace can show.' } });
    expect((await read('nope', token)).status).toBe(400);
    expect((await read('s1')).status).toBe(401);
  });
});

describe('phone screen', () => {
  it('opens this computer\'s screen server for a phone with a one-time ticket, and nobody else', async () => {
    const received: Buffer[] = [];
    const vnc = net.createServer((socket) => { socket.write('RFB 003.889\n'); socket.on('data', (data) => received.push(data)); });
    await new Promise<void>((resolve) => vnc.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>((resolve) => vnc.close(() => resolve())));
    const { server } = await remote();
    (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port: (vnc.address() as net.AddressInfo).port });
    await server.setEnabled(true);
    const ticketFor = async (token: string) => fetch(base(server) + '/api/screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    expect((await ticketFor(await computer(server))).status).toBe(403);
    const { ticket } = await (await ticketFor(await runner(server))).json() as { ticket: string };
    const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/screen?ticket=${ticket}`); socket.binaryType = 'arraybuffer';
    const greeting = await new Promise<string>((resolve, reject) => { socket.onmessage = (event) => resolve(Buffer.from(event.data as ArrayBuffer).toString()); socket.onerror = () => reject(new Error('refused')); });
    expect(greeting).toBe('RFB 003.889\n');
    socket.send(new TextEncoder().encode('RFB 003.008\n'));
    for (let i = 0; i < 100 && !received.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(Buffer.concat(received).toString()).toBe('RFB 003.008\n'); socket.close();
    // A ticket works once.
    const again = new WebSocket(`ws://127.0.0.1:${server.address}/api/screen?ticket=${ticket}`);
    expect(await new Promise((resolve) => { again.onopen = () => resolve('open'); again.onerror = () => resolve('refused'); })).toBe('refused');
  });

  it('holds the screen server back while a phone reads slowly, so Trace does not queue its screen', async () => {
    const vnc = net.createServer((socket) => { socket.on('error', () => {}); socket.write(Buffer.alloc(48 * 1024 * 1024, 1)); });
    await new Promise<void>((resolve) => vnc.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>((resolve) => { vnc.close(() => resolve()); }));
    const { server } = await remote();
    (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port: (vnc.address() as net.AddressInfo).port });
    await server.setEnabled(true);
    const { ticket } = await (await fetch(base(server) + '/api/screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${await runner(server)}` } })).json() as { ticket: string };
    // A phone that opens the screen and then reads nothing.
    const client = net.connect(server.address!, '127.0.0.1'); client.on('error', () => {}); cleanup.push(() => { client.destroy(); });
    await new Promise<void>((resolve) => client.once('connect', () => resolve()));
    client.write(`GET /api/screen?ticket=${ticket} HTTP/1.1\r\nHost: 127.0.0.1:${server.address}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString('base64')}\r\n\r\n`);
    client.pause();
    const screens = (server as unknown as { screens: Set<net.Socket> }).screens;
    for (let i = 0; i < 100 && !screens.size; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect([...screens][0].writableLength).toBeLessThan(4 * 1024 * 1024);
  });
});

describe('phone screen of a Windows computer', () => {
  /** A remote on a Windows computer that shares its screen through a real ScreenService, and a paired phone (setting off). */
  async function windows() {
    const { server, root } = await remote();
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true })); const viewers: (string | null)[] = [];
    const service = new ScreenService(root, () => 'Obsidian-Halo', { open: async () => ({ source: { width: 320, height: 200, frame: async () => [] }, input: { pointer: () => {}, key: () => {}, clipboard: () => {}, close: () => {} }, stop: () => {} }), viewing: (name) => viewers.push(name) });
    const port = await service.listen(0); cleanup.push(() => service.close());
    const host = (server as unknown as { host: RemoteHost }).host;
    host.screenService = () => true; host.openScreenService = (viewer) => openTraceScreen('This computer', `http://127.0.0.1:${port}/`, localScreenToken(root)!, undefined, 0, { 'X-Trace-Viewer': viewer });
    await server.setEnabled(true); const phone = await paired(server); const id = server.status().devices.find((device) => device.name === 'Test phone')!.id;
    const ticket = () => fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${phone}` } });
    /** Opens the phone's WebSocket: the server's first bytes, or 'refused'. */
    const open = (value: string) => { const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/phone-screen?ticket=${value}`); socket.binaryType = 'arraybuffer'; cleanup.push(() => socket.close()); return { socket, first: new Promise<string>((resolve) => { socket.onmessage = (event) => resolve(Buffer.from(event.data as ArrayBuffer).toString()); socket.onerror = () => resolve('refused'); }) }; };
    return { server, port, phone, id, viewers, ticket, open };
  }
  it('reaches Trace\'s screen service with Trace\'s own key, named as the phone, on paths the service\'s own does not take', async () => {
    const { server, port, phone, id, viewers, ticket, open } = await windows(); server.setCanRun(id, true);
    // The phone's own key does not open the service; only Trace's, for a phone with a ticket.
    await expect(openTraceScreen('Obsidian-Halo', `http://127.0.0.1:${port}/`, phone)).rejects.toThrow(/through Trace/);
    const { ticket: value } = await (await ticket()).json() as { ticket: string };
    expect(await open(value).first).toBe('RFB 003.008\n');
    for (let i = 0; i < 100 && !viewers.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(viewers).toEqual(['Test phone']);
  });
  it('needs Can start and stop agents for the phone, and says where to turn it on', async () => {
    const { ticket, viewers } = await windows();
    const response = await ticket(); expect(response.status).toBe(403);
    expect((await response.json() as { error: string }).error).toBe('This phone can’t see or control this computer’s screen. On the computer, turn on Settings → Phone and computers → Phone access → Can start and stop agents for it.');
    expect(viewers).toEqual([]);
  });
  it('refuses a ticket given while the setting was on once it is turned off', async () => {
    const { server, id, ticket, open, viewers } = await windows(); server.setCanRun(id, true);
    const { ticket: value } = await (await ticket()).json() as { ticket: string }; server.setCanRun(id, false);
    expect(await open(value).first).toBe('refused'); expect(viewers).toEqual([]);
  });
  it('closes the phone\'s screen when the setting is turned off while it watches', async () => {
    const { server, id, ticket, open } = await windows(); server.setCanRun(id, true);
    const { ticket: value } = await (await ticket()).json() as { ticket: string }; const { socket, first } = open(value);
    expect(await first).toBe('RFB 003.008\n');
    const closed = new Promise<boolean>((resolve) => { socket.onclose = () => resolve(true); setTimeout(() => resolve(false), 3000); });
    server.setCanRun(id, false); expect(await closed).toBe(true);
  });
  it('removing the phone closes its open screen and drops its unused tickets', async () => {
    const { server, id, ticket, open } = await windows(); server.setCanRun(id, true);
    const { ticket: watching } = await (await ticket()).json() as { ticket: string }; const { ticket: spare } = await (await ticket()).json() as { ticket: string };
    const { socket, first } = open(watching); expect(await first).toBe('RFB 003.008\n');
    const closed = new Promise<boolean>((resolve) => { socket.onclose = () => resolve(true); setTimeout(() => resolve(false), 3000); });
    server.revoke(id); expect(await closed).toBe(true);
    expect(await open(spare).first).toBe('refused');
  });
  it('removing the phone while its screen is still connecting passes nothing on, and lets the service go', async () => {
    const { server, root } = await remote(); fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true }));
    let answer: (value: { socket: net.Socket; head: Buffer }) => void = () => {}; let asked = false;
    const host = (server as unknown as { host: RemoteHost }).host; host.screenService = () => true;
    host.openScreenService = () => { asked = true; return new Promise((resolve) => { answer = resolve; }); };
    await server.setEnabled(true); const phone = await paired(server); const id = server.status().devices.find((device) => device.name === 'Test phone')!.id; server.setCanRun(id, true);
    const { ticket } = await (await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${phone}` } })).json() as { ticket: string };
    const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/phone-screen?ticket=${ticket}`); cleanup.push(() => socket.close());
    const outcome = new Promise<string>((resolve) => { socket.onopen = () => resolve('open'); socket.onerror = () => resolve('refused'); });
    for (let i = 0; i < 100 && !asked; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    server.revoke(id);
    const service = new net.Socket(); answer({ socket: service, head: Buffer.alloc(0) });
    expect(await outcome).toBe('refused'); expect(service.destroyed).toBe(true);
  });
  it('opens the display the phone picked, and tells the phone how many there are (a browser cannot read the answer)', async () => {
    const { server } = await remote(); const asked: number[] = [];
    const host = (server as unknown as { host: RemoteHost }).host; host.screenService = () => true;
    host.openScreenService = async (_viewer, display = 0) => { asked.push(display); const socket = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } }); socket.push('RFB 003.008\n'); return { socket, head: Buffer.alloc(0), displays: 3, display }; };
    await server.setEnabled(true); const phone = await paired(server); const id = server.status().devices.find((device) => device.name === 'Test phone')!.id; server.setCanRun(id, true);
    const get = (route: string, init: RequestInit = {}) => fetch(base(server) + route, { ...init, headers: { Authorization: `Bearer ${phone}` } }).then((response) => response.json());
    expect(await get('/api/phone-screen-displays')).toEqual({ displays: 1, display: 0 });
    for (const [query, expected] of [['&display=2', 2], ['', 0], ['&display=99', 16], ['&display=-1', 0], ['&display=x', 0]] as const) {
      const { ticket } = await get('/api/phone-screen-ticket', { method: 'POST' }) as { ticket: string };
      const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/phone-screen?ticket=${ticket}${query}`); socket.binaryType = 'arraybuffer'; cleanup.push(() => socket.close());
      expect(await new Promise<string>((resolve) => { socket.onmessage = (event) => resolve(Buffer.from(event.data as ArrayBuffer).toString()); socket.onerror = () => resolve('refused'); })).toBe('RFB 003.008\n');
      expect(asked.at(-1)).toBe(expected); expect(await get('/api/phone-screen-displays')).toEqual({ displays: 3, display: expected }); socket.close();
    }
  });
  /** A phone of a linked computer, given a key here through it (relayKey), with Can start and stop agents, watching the screen. */
  async function relayed() {
    const setup = await windows(); const { server, open } = setup; const linked = await computer(server);
    const key = (relayKey: string) => fetch(base(server) + '/api/phone-key', { method: 'POST', headers: { Authorization: `Bearer ${linked}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Relayed phone', relayKey }) }).then(async (response) => (await response.json() as { token: string }).token);
    const token = await key('p1'); const id = server.status().devices.find((device) => device.name === 'Relayed phone')!.id; server.setCanRun(id, true);
    const ticketOf = async () => (await (await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })).json() as { ticket: string }).ticket;
    const spare = await ticketOf(); const { socket, first } = open(await ticketOf()); expect(await first).toBe('RFB 003.008\n');
    const closed = new Promise<boolean>((resolve) => { socket.onclose = () => resolve(true); setTimeout(() => resolve(false), 3000); });
    return { ...setup, linked, key, spare, closed };
  }
  it('a phone removed through the linked computer that gave it its key loses its screen at once', async () => {
    const { server, linked, spare, closed, open } = await relayed();
    const response = await fetch(base(server) + '/api/phone-key/revoke', { method: 'POST', headers: { Authorization: `Bearer ${linked}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ relayKey: 'p1' }) });
    expect(await response.json()).toEqual({ ok: true, removed: 1 }); expect(await closed).toBe(true);
    expect(await open(spare).first).toBe('refused');
  });
  it('a phone given a new key through the linked computer loses what its old key had open', async () => {
    const { key, spare, closed, open } = await relayed();
    await key('p1'); expect(await closed).toBe(true); expect(await open(spare).first).toBe('refused');
  });
  it('a computer linked again still speaks for its phones: removing one through it closes its screen', async () => {
    const { server, spare, closed, open } = await relayed();
    // The same computer (same machine id) links again: a new key and a new device id.
    const relinked = await computer(server);
    const response = await fetch(base(server) + '/api/phone-key/revoke', { method: 'POST', headers: { Authorization: `Bearer ${relinked}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ relayKey: 'p1' }) });
    expect(await response.json()).toEqual({ ok: true, removed: 1 }); expect(await closed).toBe(true);
    expect(server.status().devices.some((device) => device.name === 'Relayed phone')).toBe(false); expect(await open(spare).first).toBe('refused');
  });
  it('removing a computer linked again takes the phones it gave keys to before', async () => {
    const { server, closed } = await relayed(); await computer(server);
    const id = server.status().devices.find((device) => device.kind === 'computer')!.id; server.revoke(id);
    expect(await closed).toBe(true); expect(server.status().devices.some((device) => device.name === 'Relayed phone')).toBe(false);
  });
  it('linking another phone or computer leaves a phone\'s open screen alone', async () => {
    const { server, closed } = await relayed();
    await paired(server); await computer(server);
    expect(await closed).toBe(false);
  });
  it('survives a phone dropping its connection while the screen is still being reached, and lets that go', async () => {
    const { server, root } = await remote(); fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true }));
    let answer: (value: { socket: net.Socket; head: Buffer }) => void = () => {}; let asked = false;
    const host = (server as unknown as { host: RemoteHost }).host; host.screenService = () => true;
    host.openScreenService = () => { asked = true; return new Promise((resolve) => { answer = resolve; }); };
    await server.setEnabled(true); const phone = await paired(server); const id = server.status().devices.find((device) => device.name === 'Test phone')!.id; server.setCanRun(id, true);
    const { ticket } = await (await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${phone}` } })).json() as { ticket: string };
    const uncaught: unknown[] = []; const catcher = (error: unknown) => uncaught.push(error); process.on('uncaughtException', catcher); cleanup.push(() => { process.off('uncaughtException', catcher); });
    // A raw connection that asks for the screen, then resets (as a phone losing its network does) before it is reached.
    const client = net.connect(server.address!, '127.0.0.1'); client.on('error', () => {});
    await new Promise<void>((resolve) => client.once('connect', () => resolve()));
    client.write(`GET /api/phone-screen?ticket=${ticket} HTTP/1.1\r\nHost: 127.0.0.1:${server.address}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString('base64')}\r\n\r\n`);
    for (let i = 0; i < 100 && !asked; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked).toBe(true); client.resetAndDestroy(); await new Promise((resolve) => setTimeout(resolve, 200));
    const service = new net.Socket(); answer({ socket: service, head: Buffer.alloc(0) }); await new Promise((resolve) => setTimeout(resolve, 50));
    expect(uncaught).toEqual([]); expect(service.destroyed).toBe(true);
  });
  it('tells another computer there is no Trace screen service here, so it tries the computer\'s own (a Mac\'s) instead of reporting a refusal', async () => {
    const { server } = await remote(); (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port: 5900 });
    await server.setEnabled(true); const linked = await computer(server);
    await expect(openTraceScreen('MacBook', `http://127.0.0.1:${server.address}/`, linked, 5000)).rejects.toThrow('No screen service (404).');
  });
  it('removing the phone also closes a Mac screen it has open', async () => {
    const vnc = net.createServer((client) => { client.write('RFB 003.889\n'); client.on('error', () => {}); });
    await new Promise<void>((resolve) => vnc.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>((resolve) => { vnc.close(() => resolve()); vnc.unref(); }));
    const { server } = await remote(); (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port: (vnc.address() as net.AddressInfo).port });
    await server.setEnabled(true); const phone = await runner(server); const id = server.status().devices.find((device) => device.name === 'Test phone')!.id;
    const { ticket } = await (await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${phone}` } })).json() as { ticket: string };
    const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/phone-screen?ticket=${ticket}`); cleanup.push(() => socket.close());
    expect(await new Promise((resolve) => { socket.onmessage = () => resolve('data'); socket.onerror = () => resolve('refused'); })).toBe('data');
    const closed = new Promise<boolean>((resolve) => { socket.onclose = () => resolve(true); setTimeout(() => resolve(false), 3000); });
    server.revoke(id); expect(await closed).toBe(true);
  });
  it('gives a Mac\'s own Screen Sharing only to a phone that may start and stop agents, as Windows\' screen service', async () => {
    const { server } = await remote(); (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port: 5900 });
    await server.setEnabled(true); const token = await paired(server); const ask = () => fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    const refused = await ask(); expect(refused.status).toBe(403); expect((await refused.json() as { error: string }).error).toMatch(/Can start and stop agents/);
    server.setCanRun(server.status().devices[0].id, true); expect((await ask()).status).toBe(200);
  });
  it('gives a linked computer showing this Mac\'s screen only what is newly copied here, never a phone', async () => {
    const { server } = await remote(); let copied = 'old secret'; (server as unknown as { host: RemoteHost }).host.screenClipboard = () => copied;
    await server.setEnabled(true); const linked = await computer(server); const phone = await paired(server);
    let now = 1_000_000; const clock = vi.spyOn(Date, 'now').mockImplementation(() => now); cleanup.push(() => clock.mockRestore());
    const ask = async (token: string) => { const response = await fetch(base(server) + '/api/screen-clipboard', { headers: { Authorization: `Bearer ${token}` } }); return { status: response.status, text: (await response.json() as { text?: string | null }).text }; };
    expect((await ask(phone)).status).toBe(403);
    // Opening the screen: what was copied before stays here, so the other computer's own clipboard is not replaced.
    expect(await ask(linked)).toEqual({ status: 200, text: null });
    now += 1000; expect((await ask(linked)).text).toBeNull();
    now += 1000; copied = 'copied on the Mac'; expect((await ask(linked)).text).toBe('copied on the Mac');
    now += 1000; expect((await ask(linked)).text).toBeNull();
    // Closed for a while, then opened again: it starts afresh, and a copy made meanwhile is not pushed over its clipboard.
    now += 60_000; copied = 'copied while nobody watched'; expect((await ask(linked)).text).toBeNull();
    now += 1000; copied = ''; expect((await ask(linked)).text).toBeNull();
  });
  it('tells the phone why a Mac whose Screen Sharing is off closed its screen, and forgets that once the screen opens', async () => {
    // A port nothing listens on: Screen Sharing turned off (a Mac always names 127.0.0.1:5900, on or off).
    const spare = net.createServer(); await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', resolve)); let port = (spare.address() as net.AddressInfo).port; await new Promise<void>((resolve) => spare.close(() => resolve()));
    const { server } = await remote(); (server as unknown as { host: RemoteHost }).host.screenTarget = () => ({ host: '127.0.0.1', port });
    await server.setEnabled(true); const headers = { Authorization: `Bearer ${await runner(server)}` };
    const open = async () => { const { ticket } = await (await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers })).json() as { ticket: string }; const socket = new WebSocket(`ws://127.0.0.1:${server.address}/api/phone-screen?ticket=${ticket}`); cleanup.push(() => socket.close()); return new Promise((resolve) => { socket.onmessage = () => resolve('data'); socket.onerror = () => resolve('refused'); }); };
    const problem = async () => (await (await fetch(base(server) + '/api/phone-screen-problem', { headers })).json() as { error: string | null }).error;
    expect(await problem()).toBeNull(); expect(await open()).toBe('refused');
    expect(await problem()).toMatch(/System Settings → General → Sharing → Screen Sharing/);
    // Turned on: the reason does not stay for a later close.
    const vnc = net.createServer((client) => { client.write('RFB 003.889\n'); client.on('error', () => {}); });
    await new Promise<void>((resolve) => vnc.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>((resolve) => { vnc.close(() => resolve()); vnc.unref(); })); port = (vnc.address() as net.AddressInfo).port;
    expect(await open()).toBe('data'); expect(await problem()).toBeNull();
  });
  it('says how to turn sharing on when the computer shares no screen', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    const response = await fetch(base(server) + '/api/phone-screen-ticket', { method: 'POST', headers: { Authorization: `Bearer ${await paired(server)}` } });
    expect(response.status).toBe(409); expect((await response.json() as { error: string }).error).toContain('Share this screen');
  });
});

describe('stream events', () => {
  it('escapes Unicode line and paragraph separators, which older phones read as line ends', () => {
    const LS = String.fromCharCode(0x2028); const PS = String.fromCharCode(0x2029); const raw = 'a' + LS + 'b' + PS + 'c';
    const text = eventJSON({ data: raw });
    expect(text.includes(LS) || text.includes(PS)).toBe(false); expect(JSON.parse(text)).toEqual({ data: raw });
    // The pattern phones and computers from before this change used finds the whole object.
    expect(JSON.parse(/^data: (.*)$/m.exec(`event: output\ndata: ${text}`)![1])).toEqual({ data: raw });
  });
});

describe('phone alerts', () => {
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.padEnd(87, 'A'), auth: 'A'.repeat(22) } };
  const alertsApi = (server: RemoteServer, token: string, method: string, body?: unknown) => fetch(base(server) + '/api/alerts', { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  it('lets a paired phone turn alerts on only with a real push service, and off again', async () => {
    const { server } = await remote(); await server.setEnabled(true); const token = await paired(server);
    const key = await (await alertsApi(server, token, 'GET')).json() as { publicKey: string; on: boolean }; expect(key.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/); expect(key.on).toBe(false);
    expect((await alertsApi(server, token, 'POST', { ...subscription, endpoint: 'https://192.168.1.10/hook' })).status).toBe(400);
    // Exactly what a browser's PushSubscription.toJSON() posts, expirationTime included.
    expect((await alertsApi(server, token, 'POST', { ...subscription, expirationTime: null })).status).toBe(200); expect(server.status().devices[0].notifications).toBe(true);
    expect((await alertsApi(server, token, 'DELETE')).status).toBe(200); expect(server.status().devices[0].notifications).toBe(false);
  });
  it('alerts phones when a channel needs the person or fails, at most once per 20 seconds, and forgets a gone subscription', async () => {
    const { server, alerts, gone } = await remote(); await server.setEnabled(true); const token = await paired(server);
    await alertsApi(server, token, 'POST', subscription);
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Approve npm test?', at: new Date().toISOString() });
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Again?', at: new Date().toISOString() });
    server.onSessionEvent({ type: 'exit', sessionId: 's1', runId: 'r1', exitCode: 1 });
    server.onSessionEvent({ type: 'exit', sessionId: 's1', runId: 'r1', exitCode: 1, diagnostic: 'Error: model not found\nmore' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alerts.map((item) => item.message)).toEqual([
      expect.objectContaining({ title: 'CH1 · Claude Code needs you', body: 'Approve npm test?', sessionId: 's1' }),
      expect.objectContaining({ title: 'CH1 · Claude Code stopped with an error', body: 'Error: model not found' }),
    ]);
    // Topics are per channel and kind and fit RFC 8030 (32 URL-safe characters), so queued alerts for other channels stay.
    server.onSessionEvent({ type: 'attention', sessionId: 's2', runId: 'r2', message: 'Approve?', at: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const topics = alerts.map((item) => item.topic); expect(new Set(topics).size).toBe(3); for (const topic of topics) expect(topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    gone(); await server.testAlert(server.status().devices[0].id); expect(server.status().devices[0].notifications).toBe(false);
    await expect(server.testAlert(server.status().devices[0].id)).rejects.toThrow(/not on/);
  });
  it('tells a phone that asked for it that an agent finished, once nobody has looked at the reply for 15 seconds', async () => {
    const { server, alerts } = await remote(); await server.setEnabled(true); const token = await paired(server); await alertsApi(server, token, 'POST', subscription);
    const call = (pathname: string, body: unknown) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const replies = async () => (await (await alertsApi(server, token, 'GET')).json() as { replies: boolean }).replies;
    /** What the phones get while the window says these channels show an unread reply, then `after` ms pass. */
    const pass = async (ids: string[], after = REPLY_ALERT_AFTER) => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); try { server.setDone(ids); await vi.advanceTimersByTimeAsync(after); } finally { vi.useRealTimers(); } };
    // Off until this phone turns it on, which a watch-only phone may.
    expect(await replies()).toBe(false); await pass(['s1']); expect(alerts).toEqual([]); server.setDone([]);
    expect((await call('/api/alert-replies', { on: 'yes' })).status).toBe(400); expect((await call('/api/alert-replies', { on: true })).status).toBe(200); expect(await replies()).toBe(true);
    // Not before the 15 seconds, and not at all once it was looked at in them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try { server.setDone(['s1']); await vi.advanceTimersByTimeAsync(REPLY_ALERT_AFTER - 1); expect(alerts).toEqual([]); server.setDone([]); await vi.advanceTimersByTimeAsync(REPLY_ALERT_AFTER); expect(alerts).toEqual([]); } finally { vi.useRealTimers(); }
    await pass(['s1']); expect(alerts.map((item) => item.message)).toEqual([expect.objectContaining({ title: 'CH1 · Claude Code finished', body: 'Its reply is ready to read.', sessionId: 's1' })]);
    // Still unread: told once. Another channel's is its own.
    await pass(['s1']); expect(alerts).toHaveLength(1); await pass(['s1', 's2']); expect(alerts[1].message).toMatchObject({ title: 'CH2 · Codex finished', sessionId: 's2' }); expect(alerts[1].topic).not.toBe(alerts[0].topic);
    // The choice outlasts turning alerts off, and off is off.
    await alertsApi(server, token, 'DELETE'); expect(await replies()).toBe(true); await alertsApi(server, token, 'POST', subscription); await call('/api/alert-replies', { on: false }); expect(await replies()).toBe(false);
    server.setDone([]); await pass(['s2']); expect(alerts).toHaveLength(2);
  });
  it('shortens a very long approval, so the alert fits one push message and linked computers still list the channel', async () => {
    const { server, alerts } = await remote(); await server.setEnabled(true); const token = await paired(server);
    await alertsApi(server, token, 'POST', subscription);
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: 'r1', message: 'Approve Bash: ' + 'x'.repeat(5000), at: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((alerts[0].message.body as string).length).toBe(200);
    const attention = server.channels('computer')[0].attention!; expect(attention.length).toBe(1000); expect(attention.endsWith('…')).toBe(true);
  });
  it('sends a bot’s news that opens the Bots page at that bot, each one (the bots pace their own), and nothing while Phone access is off', async () => {
    const { server, alerts } = await remote(); const bot = '11111111-1111-4111-8111-111111111111';
    expect(await server.botAlert(bot, 'Ops: Morning check', 'Off: not sent.')).toBe(false); expect(alerts).toEqual([]);
    await server.setEnabled(true); expect(await server.botAlert(bot, 'Ops: Morning check', 'No phone has alerts on.')).toBe(false);
    const token = await paired(server); await alertsApi(server, token, 'POST', subscription);
    expect(await server.botAlert(bot, 'Ops: Morning check', 'The build is red.')).toBe(true); await server.botAlert(bot, 'Ops: Morning check', 'And again.'); await server.botAlert(null, 'While you were away: 2 updates', 'Ops; Standup');
    expect(alerts.map((item) => item.message)).toEqual([
      { title: 'Ops: Morning check', body: 'The build is red.', tag: `bot:${bot}`, view: 'bots', botId: bot },
      { title: 'Ops: Morning check', body: 'And again.', tag: `bot:${bot}`, view: 'bots', botId: bot },
      { title: 'While you were away: 2 updates', body: 'Ops; Standup', tag: 'bot:all', view: 'bots', botId: null },
    ]);
    expect(alerts[0].topic).toMatch(/^b[A-Za-z0-9_-]{24}$/); expect(alerts[2].topic).not.toBe(alerts[0].topic);
  });
  const RUN = '11111111-2222-4333-8444-555555555555';
  const post = (server: RemoteServer, token: string, pathname: string, body: unknown) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  it('tells only a phone that may start and stop agents what an assistant asks, and takes its answer or Pause', async () => {
    const { server, alerts } = await remote(); const did: unknown[] = []; const waiting = { on: true, names: ['Claude'], asks: [{ id: RUN, assistant: 'Claude', kind: 'message', text: 'whole words' }] }; const host = (server as unknown as { host: RemoteHost }).host;
    host.assistants = { read: () => waiting as never, decide: async (id, allow) => { if (!allow) throw new HubError('CONNECTOR_REQUEST', 'That request is over.'); did.push([id, allow]); }, pause: () => { did.push('pause'); } }; await server.setEnabled(true);
    const yes = await runner(server); const no = await paired(server); const laptop = await computer(server); const devices = server.status().devices; for (const [index, token] of [yes, no].entries()) expect((await alertsApi(server, token, 'POST', { ...subscription, endpoint: `https://fcm.googleapis.com/${index}` })).status).toBe(200); expect(devices).toHaveLength(3);
    const decide = { action: 'decide', id: RUN, allow: true }; expect((await post(server, yes, '/api/assistants', decide)).status).toBe(200); expect(did).toEqual([[RUN, true]]);
    const over = await post(server, yes, '/api/assistants', { ...decide, allow: false }); expect(over.status).toBe(409); expect(await over.json()).toEqual({ error: 'That request is over.' });
    for (const token of [no, laptop]) for (const body of [decide, { action: 'pause' }]) expect((await post(server, token, '/api/assistants', body)).status).toBe(403); expect((await fetch(base(server) + '/api/assistants', { method: 'POST', body: '{}' })).status).toBe(401);
    for (const bad of [{ ...decide, id: 'x' }, { ...decide, allow: 'yes' }, { action: 'resume' }, { action: 'pause', on: true }, {}]) expect((await post(server, yes, '/api/assistants', bad)).status).toBe(400); expect((await post(server, yes, '/api/assistants', { action: 'pause' })).status).toBe(200); expect(did).toEqual([[RUN, true], 'pause']);
    expect(await server.assistantAlert('Claude wants to message “One”', 'whole words')).toBe(true); expect(alerts.map((item) => [item.device, item.message.view, item.message.title])).toEqual([['https://fcm.googleapis.com/0', 'assistants', 'Claude wants to message “One”']]);
    // The stream: at once and at each change for the one that may answer, never for the other.
    const seen = await events(server, yes, null, 3, () => server.assistantsChanged()); expect(seen.filter((item) => item.type === 'assistants').map((item) => item.data)).toEqual([{ assistants: waiting }, { assistants: waiting }]);
    const other = await events(server, no, null, 2, () => { server.assistantsChanged(); server.setCanRun(devices[1].id, false); }); expect(other.map((item) => item.type)).not.toContain('assistants');
    // Allowed while it is open: what waits already comes at once.
    const allowed = await events(server, no, null, 3, () => { server.setCanRun(devices[1].id, true); }); expect(allowed.map((item) => item.type)).toContain('assistants');
  });
});

describe('tailscale state', () => {
  it('explains a failed serve, with the Tailscale page that fixes it', () => {
    const waiting = serveFailure(Object.assign(new Error('Command failed'), { timedOut: true, output: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nAbc123' }));
    expect(waiting).toMatchObject({ kind: 'approve', link: true, url: 'https://login.tailscale.com/f/serve?node=nAbc123' }); expect(waiting.message).toMatch(/allow HTTPS/);
    // Tailscale's words when HTTPS certificates are off for the tailnet (as seen on Windows).
    const certificates = serveFailure(Object.assign(new Error('Command failed: tailscale.exe serve --bg --https=443 http://127.0.0.1:47821'), { output: 'HTTPS certificates must be enabled for your tailnet in the Tailscale admin console.' }));
    expect(certificates).toMatchObject({ kind: 'certificates', link: true, url: TAILSCALE_DNS_SETTINGS });
    expect(serveFailure(Object.assign(new Error('Command failed'), { timedOut: true, output: '' }))).toMatchObject({ kind: 'certificates', url: TAILSCALE_DNS_SETTINGS });
    expect(serveFailure(Object.assign(new Error('Access denied: serve config denied'), { output: 'Access denied: serve config denied' }))).toMatchObject({ kind: 'permission', link: false, url: null, message: expect.stringMatching(/administrator/) });
    expect(serveFailure(Object.assign(new Error('some other problem'), { output: 'see https://evil.example/x' }))).toEqual({ kind: 'other', link: false, url: null, message: 'Tailscale could not set up HTTPS: some other problem' });
  });
  it('finds a Tailscale app installed after Trace started', () => {
    const installed = new Set<string>(); const candidates = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'tailscale'];
    expect(tailscaleExecutable((file) => installed.has(file), candidates)).toBe('tailscale');
    installed.add(candidates[0]);
    expect(tailscaleExecutable((file) => installed.has(file), candidates, undefined)).toBe(candidates[0]);
    // A test copy's own CLI (CODING_HUB_TAILSCALE) is the only one, even where the app is installed and it is not there yet.
    expect(tailscaleExecutable((file) => installed.has(file), candidates, '/tmp/test-bin/tailscale')).toBe('/tmp/test-bin/tailscale');
  });
  it('runs Tailscale as a CLI when Trace was opened from the Dock, with no terminal environment', () => {
    expect(tailscaleEnvironment({ PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin', TERM: 'dumb' });
    expect(tailscaleEnvironment({ TERM: 'xterm-256color' }).TERM).toBe('xterm-256color');
  });
  const runner = (outputs: Record<string, string | Error>) => async (args: string[]) => { const value = outputs[args.join(' ')]; if (value instanceof Error) throw value; if (value === undefined) throw new Error('unexpected ' + args.join(' ')); return value; };
  it('takes Trace off the tailnet when phone access is turned off, and leaves a handler that is not Trace’s', async () => {
    const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }); const calls: string[] = [];
    const recording = (serve: unknown) => { const run = runner({ 'status --json': status, 'serve status --json': JSON.stringify(serve), 'serve --https=443 --set-path=/ off': '' }); return async (args: string[]) => { calls.push(args.join(' ')); return run(args); }; };
    // Only Trace's `/`: the screen service's /api/screen on the same port stays (no --set-path would remove both).
    await stopServing(recording({ Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47821' }, '/api/screen': { Proxy: 'http://127.0.0.1:47822' } } } } }), 47821);
    expect(calls.filter((call) => call.endsWith(' off'))).toEqual(['serve --https=443 --set-path=/ off']);
    calls.length = 0; await stopServing(recording({ Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } }), 47821);
    expect(calls.filter((call) => call.endsWith(' off'))).toEqual([]);
  });
  it('reports not installed, stopped, serving and funnel', async () => {
    expect(await tailscaleState(runner({ 'status --json': Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' }) }), 47821)).toMatchObject({ installed: false });
    // No answer in time says nothing about Tailscale, unlike one that is stopped (phone-reach.ts).
    expect(await tailscaleState(runner({ 'status --json': Object.assign(new Error('Command failed'), { timedOut: true }) }), 47821)).toMatchObject({ installed: true, running: false, unsure: true });
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify({ BackendState: 'Stopped', Self: { DNSName: 'desk.ts.net.' } }) }), 47821)).toMatchObject({ installed: true, running: false });
    const serving = { Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47821' } } } } };
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }), 'serve status --json': JSON.stringify(serving) }), 47821))
      .toMatchObject({ running: true, host: 'desk.example.ts.net', serving: true, funnel: false });
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }), 'serve status --json': JSON.stringify({ ...serving, AllowFunnel: { 'desk.example.ts.net:443': true } }) }), 47821))
      .toMatchObject({ serving: true, funnel: true });
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }), 'serve status --json': '' }), 47821)).toMatchObject({ serving: false });
    // HTTPS on another port is not the address the pairing link uses.
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.' } }), 'serve status --json': JSON.stringify({ Web: { 'desk.example.ts.net:8443': serving.Web['desk.example.ts.net:443'] } }) }), 47821)).toMatchObject({ serving: false });
  });
  it('reads the login this computer is signed in with, and lists only that login\'s online computers', async () => {
    const status = { BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.', UserID: 7 }, User: { '7': { LoginName: 'Person@Example.com' }, '9': { LoginName: 'friend@example.com' } },
      Peer: {
        a: { DNSName: 'laptop.example.ts.net.', UserID: 7, Online: true, OS: 'macOS' },
        b: { DNSName: 'old.example.ts.net.', UserID: 7, Online: false, OS: 'windows' },
        c: { DNSName: 'phone.example.ts.net.', UserID: 7, Online: true, OS: 'android' },
        d: { DNSName: 'shared.example.ts.net.', UserID: 9, Online: true, OS: 'linux' },
        e: { DNSName: 'server.example.ts.net.', UserID: 7, Online: true, OS: 'linux', Tags: ['tag:server'] },
      } };
    expect(await tailscaleState(runner({ 'status --json': JSON.stringify(status), 'serve status --json': '' }), 47821)).toMatchObject({ login: 'person@example.com' });
    expect(await tailscalePeers(runner({ 'status --json': JSON.stringify(status) }))).toEqual(['https://laptop.example.ts.net/']);
    // A tagged computer belongs to no person, so nothing is linked from it either.
    expect(await tailscalePeers(runner({ 'status --json': JSON.stringify({ ...status, Self: { ...status.Self, Tags: ['tag:ci'] } }) }))).toEqual([]);
    expect(await tailscalePeers(runner({ 'status --json': JSON.stringify({ ...status, BackendState: 'Stopped' }) }))).toEqual([]);
  });

  it('lists the addresses of this computer and every device in its tailnet, for bots’ http webhooks', async () => {
    const status = { BackendState: 'Running', Self: { TailscaleIPs: ['100.101.1.2', 'FD7A:115C:A1E0::12'] }, Peer: { a: { TailscaleIPs: ['100.101.1.3'] }, b: {} } };
    expect(await tailnetAddresses(runner({ 'status --json': JSON.stringify(status) }))).toEqual(['100.101.1.2', 'fd7a:115c:a1e0::12', '100.101.1.3']);
    expect(await tailnetAddresses(runner({ 'status --json': JSON.stringify({ ...status, BackendState: 'Stopped' }) }))).toEqual([]);
  });
});

describe('phone permissions and chat channels', () => {
  const RUN = '11111111-2222-4333-8444-555555555555';
  /** A remote whose host records starts, stops, adds and chat requests. */
  async function chatRemote(extra: Partial<RemoteHost> = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const controls: unknown[] = []; const adds: unknown[] = []; const chats: unknown[] = [];
    const host: RemoteHost = {
      sessions: () => [{ id: 's1', title: 'Claude Code', engine: 'claude', chat: true }, { id: 's2', title: 'Codex', engine: 'codex', chat: true }],
      running: () => [{ sessionId: 's1', runId: RUN, pid: 1, cwd: '/p', engine: 'claude' }],
      write: () => {},
      control: async (sessionId, control) => { controls.push({ sessionId, control }); },
      add: async (engine, chat) => { adds.push({ engine, chat }); },
      agents: () => [{ id: 'fake-acp', name: 'Fake ACP', color: '#7c9cff', initials: 'FA', chat: true }, { id: 'aider', name: 'Aider', color: '#7c9cff', initials: 'AI' }],
      chat: (request) => { if (request.runId !== RUN) throw new HubError('STALE_SESSION', 'This process has ended or the channel reference is stale.'); chats.push(request); },
      ...extra,
    };
    const server = new RemoteServer(root, host, 0, '', async () => 'sent'); cleanup.push(() => server.stop()); await server.setEnabled(true);
    return { root, server, controls, adds, chats };
  }
  const post = (server: RemoteServer, token: string, pathname: string, body: unknown) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (server: RemoteServer, token: string, pathname: string) => { const response = await fetch(base(server) + pathname, { headers: { Authorization: `Bearer ${token}` } }); return { status: response.status, body: await response.json() as Record<string, unknown> }; };
  /** Reads `count` server-sent events from /api/stream with this query, calling `during` once the stream is open. */
  async function stream(server: RemoteServer, token: string, query: string, count: number, during?: () => void) {
    const controller = new AbortController(); const response = await fetch(base(server) + '/api/stream' + query, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = ''; const seen: { type: string; data: unknown }[] = []; let triggered = false;
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      while (seen.length < count) {
        const { value, done } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true });
        let end; while ((end = buffer.indexOf('\n\n')) >= 0) { const block = buffer.slice(0, end); buffer = buffer.slice(end + 2); const type = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1]; if (type && data) seen.push({ type, data: JSON.parse(data) }); }
        if (!triggered && during) { triggered = true; during(); }
      }
    } catch { /* Timed out: return what arrived. */ }
    clearTimeout(timer); controller.abort(); return seen;
  }

  it('keeps a watch-only phone from typing, pressing keys, answering approvals or chatting, and says where to allow it', async () => {
    const { server, chats } = await chatRemote(); const writes: string[] = []; (server as unknown as { host: RemoteHost }).host.write = async (_reference, data) => { writes.push(data); };
    const token = await paired(server); const id = server.status().devices[0].id; const ref = { sessionId: 's1', runId: RUN };
    server.onSessionEvent({ type: 'started', sessionId: 's1', runId: RUN, pid: 1, cwd: '/p', engine: 'claude' });
    server.onSessionEvent({ type: 'attention', sessionId: 's1', runId: RUN, message: 'Claude needs your permission to use Bash', kind: 'permission', at: new Date().toISOString() });
    for (const body of [{ ...ref, data: 'hello' }, { ...ref, data: 'y' }, { ...ref, data: 'y', attention: 'a1' }]) {
      const refused = await post(server, token, '/api/input', body); expect(refused.status).toBe(403); expect(await refused.json()).toEqual({ error: WATCH_ONLY });
    }
    for (const body of [{ action: 'send', ...ref, text: 'hi', images: [] }, { action: 'answer', ...ref, requestId: 'q1', allow: true }, { action: 'interrupt', ...ref }]) {
      const refused = await post(server, token, '/api/chat', body); expect(refused.status).toBe(403); expect(await refused.json()).toEqual({ error: WATCH_ONLY });
    }
    expect(writes).toEqual([]); expect(chats).toEqual([]); expect(server.channels()[0].attention).toBe('Claude needs your permission to use Bash');
    expect(WATCH_ONLY).toBe('This phone can watch only. Allow it to start and stop agents in Settings → Phone and computers on the computer.');
    // Allowed, the same phone types and chats; a linked computer always may (it is never watch-only).
    server.setCanRun(id, true);
    expect((await post(server, token, '/api/input', { ...ref, data: 'y' })).status).toBe(200); expect((await post(server, token, '/api/chat', { action: 'interrupt', ...ref })).status).toBe(200);
    const linked = await computer(server); expect((await post(server, linked, '/api/input', { ...ref, data: 'n' })).status).toBe(200);
    expect(writes).toEqual(['y', 'n']);
  });
  it('keeps a watch-only phone from compacting a chat or sending its slash commands, and takes them from an allowed one and a linked computer', async () => {
    const { server, chats } = await chatRemote(); const token = await paired(server); const ref = { sessionId: 's1', runId: RUN };
    for (const body of [{ action: 'compact', ...ref }, { action: 'send', ...ref, text: '/compact', images: [] }, { action: 'send', ...ref, text: '/clear', images: [] }]) {
      const refused = await post(server, token, '/api/chat', body); expect(refused.status).toBe(403); expect(await refused.json()).toEqual({ error: WATCH_ONLY });
    }
    expect(chats).toEqual([]); server.setCanRun(server.status().devices[0].id, true);
    expect((await post(server, token, '/api/chat', { action: 'compact', ...ref })).status).toBe(200); expect((await post(server, await computer(server), '/api/chat', { action: 'compact', ...ref })).status).toBe(200);
    expect(chats).toEqual([{ action: 'compact', ...ref }, { action: 'compact', ...ref }]);
  });
  it('takes a file for a chat from an allowed phone or a linked computer, says where it was kept, and refuses a watch-only phone', async () => {
    const chats: unknown[] = []; const { server } = await chatRemote({ chat: async (request) => { chats.push(request); return request.action === 'attach' ? { path: '/kept/report.pdf' } : undefined; } }); const token = await paired(server);
    const file = { action: 'attach', sessionId: 's1', runId: RUN, name: 'report.pdf', data: 'JVBERi0=' };
    expect((await post(server, token, '/api/chat', file)).status).toBe(403); expect(chats).toEqual([]); server.setCanRun(server.status().devices[0].id, true);
    for (const key of [token, await computer(server)]) { const kept = await post(server, key, '/api/chat', file); expect(kept.status).toBe(200); expect(await kept.json()).toEqual({ ok: true, path: '/kept/report.pdf' }); }
    expect(chats).toEqual([file, file]);
  });
  it('opens a Round Table for a linked computer on that computer’s own channels, and for a phone only with the permission to start agents', async () => {
    const { server, chats } = await chatRemote(); const open = { action: 'table-open', sessionId: 's1', runId: RUN, partner: { sessionId: 's2', runId: RUN }, driver: 'claude', rounds: 2 };
    expect((await post(server, await paired(server), '/api/chat', open)).status).toBe(403); expect(chats).toEqual([]);
    expect((await post(server, await computer(server), '/api/chat', open)).status).toBe(200); expect(chats).toEqual([open]);
    // A seat that is not this computer's channel is unknown.
    expect((await post(server, await computer(server), '/api/chat', { ...open, partner: { sessionId: 'elsewhere', runId: RUN } })).status).toBe(400);
  });
  it('adds the other agent’s chat beside an open one (like) only for a channel of this computer, to an allowed phone or a linked computer', async () => {
    const { server, adds } = await chatRemote(); const token = await paired(server);
    expect((await post(server, token, '/api/channel-add', { engine: 'codex', chat: true, like: 's1' })).status).toBe(403);
    expect((await post(server, await computer(server), '/api/channel-add', { engine: 'codex', chat: true, like: 's1' })).status).toBe(200); expect(adds).toEqual([{ engine: 'codex', chat: true }]);
    expect((await post(server, await computer(server), '/api/channel-add', { engine: 'codex', chat: true, like: 'elsewhere' })).status).toBe(400);
  });
  it('gives a device a running chat’s context size and last reply for the idle compact offer, and nothing for another agent’s run or an unknown channel', async () => {
    const { server } = await chatRemote({ runContext: (runId) => runId === RUN ? { used: 250000, lastReply: '2026-12-19T08:00:00.000Z' } : null });
    const token = await paired(server); const read = (sessionId: string, as = token) => get(server, as, `/api/run-context?sessionId=${sessionId}`);
    expect(await read('s1')).toEqual({ status: 200, body: { context: { used: 250000, lastReply: '2026-12-19T08:00:00.000Z' } } });
    expect(await read('s1', await computer(server))).toMatchObject({ status: 200 }); expect(await read('s2')).toEqual({ status: 200, body: { context: null } });
    expect((await read('nope')).status).toBe(400); expect((await fetch(base(server) + '/api/run-context?sessionId=s1')).status).toBe(401);
  });
  it('keeps a phone from starting, stopping or adding channels until it is allowed, and says where to allow it', async () => {
    const { root, server, controls, adds, chats } = await chatRemote(); const token = await paired(server);
    const phone = server.status().devices[0]; expect(phone).toMatchObject({ kind: 'phone', canRun: false });
    // Records from before this setting have no canRun and load as not allowed.
    expect(JSON.parse(fs.readFileSync(path.join(root, 'remote-devices.json'), 'utf8'))[0]).not.toHaveProperty('canRun');
    expect((await get(server, token, '/api/me')).body).toMatchObject({ id: phone.id, name: 'Test phone', kind: 'phone', canRun: false });
    for (const [pathname, body] of [['/api/control', { sessionId: 's1', control: 'stop' }], ['/api/channel-add', { engine: 'claude', chat: true }], ['/api/chat', { action: 'table-open', sessionId: 's1', runId: RUN, partner: { sessionId: 's2', runId: RUN }, driver: 'claude', rounds: 1 }]] as const) {
      const response = await post(server, token, pathname, body);
      expect(response.status, pathname).toBe(403); expect((await response.json() as { error: string }).error).toMatch(/Can start and stop agents|can watch only/);
    }
    expect(controls).toEqual([]); expect(adds).toEqual([]); expect(chats).toEqual([]);
  });

  it('tells a phone the engines used on this computer, and passes on the host’s refusal of one switched off', async () => {
    const adds: unknown[] = [];
    const { server } = await chatRemote({ engines: () => ['claude'], add: async (engine, chat) => { if (engine === 'codex') throw new HubError('ENGINE_OFF', 'Codex is switched off on this computer. Turn it on in Settings → Agents to add its channels.'); adds.push({ engine, chat }); } });
    const token = await paired(server); server.setCanRun(server.status().devices[0].id, true);
    expect((await get(server, token, '/api/me')).body.engines).toEqual(['claude']);
    const refused = await post(server, token, '/api/channel-add', { engine: 'codex', chat: true });
    expect(refused.status).toBe(409); expect((await refused.json() as { error: string }).error).toMatch(/Codex is switched off/);
    expect((await post(server, token, '/api/channel-add', { engine: 'claude' })).status).toBe(200); expect(adds).toEqual([{ engine: 'claude', chat: false }]);
  });

  it('says which channels run without what an update of Trace brought', async () => {
    const { server, running } = await remote(); expect(server.channels()[0]).not.toHaveProperty('missing'); running[0] = { ...running[0], missing: ['watching and listening to videos'] }; expect(server.channels()[0].missing).toEqual(['watching and listening to videos']);
  });
  it('starts work in one step for a phone that may start agents: a listed project, an agent used here, and a request', async () => {
    const id = '44444444-4444-4444-8444-444444444444'; const started: unknown[] = []; const work = { id, engine: 'codex', directory: '/repos/app', text: '  Fix the login loop  ' };
    const { server } = await chatRemote({ projects: () => [{ directory: '/repos/app', name: 'app', open: false }], start: async (request) => { if (request.engine === 'gemini') throw new HubError('REMOTE_CONTROL', 'Sign in first.'); started.push(request); } });
    const token = await paired(server); expect((await post(server, token, '/api/channel-start', work)).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true); expect((await get(server, token, '/api/me')).body.starts).toBe(true);
    const answer = await post(server, token, '/api/channel-start', work); expect(answer.status).toBe(200); expect(await answer.json()).toEqual({ sessionId: id });
    expect(started).toEqual([{ sessionId: id, engine: 'codex', directory: '/repos/app', text: 'Fix the login loop' }]);
    for (const bad of [{ text: '   ' }, { text: 'x'.repeat(20_001) }, { engine: 'shell' }, { engine: 'custom' }, { id: 's1' }, { directory: '/etc' }, { engine: 'custom', agent: 'not-here' }, { permissions: 'full' }]) expect((await post(server, token, '/api/channel-start', { ...work, ...bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    const refused = await post(server, token, '/api/channel-start', { ...work, engine: 'gemini' }); expect(refused.status).toBe(409); expect(await refused.json()).toEqual({ error: 'Sign in first.' }); expect(started).toHaveLength(1);
  });

  it.each(['claude', 'codex', 'gemini'] as const)('lists the models a new %s chat can start with for a phone that may start agents, and starts it with the one chosen', async (engine) => {
    const asked: unknown[] = []; const started: unknown[] = []; const list = { models: [{ id: 'one', name: 'One', efforts: ['low', 'high'] }], defaults: { model: 'one' } }; let fails = false;
    const { server } = await chatRemote({ projects: () => [{ directory: '/repos/app', name: 'app', open: false }], start: async (request) => { started.push(request); }, startModels: async (request) => { asked.push(request); if (fails) throw new HubError('ENGINE_OFF', 'It is turned off.'); return list; } });
    const token = await paired(server); const path = `/api/start-models?engine=${engine}`; expect((await get(server, token, path)).status).toBe(403); server.setCanRun(server.status().devices[0].id, true);
    expect(await get(server, token, path)).toMatchObject({ status: 200, body: list }); expect((await get(server, token, `${path}&directory=${encodeURIComponent('/repos/app')}`)).status).toBe(200); expect(asked).toEqual([{ engine }, { engine, directory: '/repos/app' }]);
    for (const bad of ['engine=shell', 'engine=custom', 'engine=custom&agent=not-here', `engine=${engine}&directory=${encodeURIComponent('/etc')}`, `engine=${engine}&more=1`]) expect((await get(server, token, `/api/start-models?${bad}`)).status, bad).toBe(400); expect(asked).toHaveLength(2);
    fails = true; expect(await get(server, token, path)).toMatchObject({ status: 409, body: { error: 'It is turned off.' } });
    const work = { id: '44444444-4444-4444-8444-444444444444', engine, text: 'Fix it' }; expect((await post(server, token, '/api/channel-start', { ...work, model: 'one', effort: 'high' })).status).toBe(200); expect(started).toEqual([{ sessionId: work.id, engine, text: 'Fix it', model: 'one', effort: 'high' }]);
    for (const bad of [{ model: '' }, { model: '--dangerous' }, { effort: 'High; rm' }, { effort: null }]) expect((await post(server, token, '/api/channel-start', { ...work, ...bad })).status, JSON.stringify(bad)).toBe(400); expect(started).toHaveLength(1);
  });

  it('lists the models of an added agent that is on, and starts it with one', async () => {
    const asked: unknown[] = []; const started: unknown[] = []; const list = { models: [{ id: 'ollama:llama3@latest', name: 'ollama:llama3@latest' }] };
    const { server } = await chatRemote({ agents: () => [{ id: 'fake-acp', name: 'Fake', chat: true }] as never, start: async (request) => { started.push(request); }, startModels: async (request) => { asked.push(request); return list; } });
    const token = await paired(server); server.setCanRun(server.status().devices[0].id, true); expect(await get(server, token, '/api/start-models?engine=custom&agent=fake-acp')).toMatchObject({ status: 200, body: list }); expect(asked).toEqual([{ engine: 'custom', agent: 'fake-acp' }]);
    const id = '44444444-4444-4444-8444-444444444444'; expect((await post(server, token, '/api/channel-start', { id, engine: 'custom', agent: 'fake-acp', text: 'Fix it', model: 'ollama:llama3@latest' })).status).toBe(200); expect(started).toEqual([{ sessionId: id, engine: 'custom', agent: 'fake-acp', text: 'Fix it', model: 'ollama:llama3@latest' }]);
    const refused = await post(server, token, '/api/channel-start', { id, engine: 'custom', agent: 'fake-acp', text: 'Fix it', model: '--bad' }); expect(refused.status).toBe(400); expect(await refused.json()).toEqual({ error: 'That model or effort cannot be used. Choose another.' }); expect((await post(server, token, '/api/channel-start', { id, engine: 'claude', text: 'Fix it', model: 'opus@latest' })).status).toBe(400); expect(started).toHaveLength(1);
  });

  it('makes a channel its own copy of a listed project for a phone that may start agents, and says 202 while it works', async () => {
    const id = '44444444-4444-4444-8444-444444444444'; const asked: unknown[] = []; let answer: { directory: string; note?: string } | null = null;
    const { server } = await chatRemote({ projects: () => [{ directory: '/repos/app', name: 'app', open: true }, { directory: '/repos/plain', name: 'plain', open: false }], copy: async (device, request, directory) => { asked.push([device, request, directory]); if (directory === '/repos/plain') throw new HubError('WORKTREE_GIT_FAILED', 'Git found no repository.'); return answer; } });
    const token = await paired(server); const device = server.status().devices[0].id; expect((await post(server, token, '/api/worktree', { id })).status).toBe(403); expect(asked).toEqual([]);
    server.setCanRun(device, true); const working = await post(server, token, '/api/worktree', { id, directory: '/repos/app' }); expect(working.status).toBe(202); expect(await working.json()).toEqual({ working: true });
    answer = { directory: '/trees/t', note: 'Not installed.' }; const made = await post(server, token, '/api/worktree', { id }); expect(made.status).toBe(200); expect(await made.json()).toEqual(answer); expect(asked).toEqual([[device, id, '/repos/app'], [device, id, '/repos/app']]);
    for (const bad of [{ id: 'one' }, { id, directory: '/etc' }, { id, directory: '/repos/app/../../etc' }, { id, branch: 'main' }]) expect((await post(server, token, '/api/worktree', bad)).status, JSON.stringify(bad)).toBe(400);
    const refused = await post(server, token, '/api/worktree', { id, directory: '/repos/plain' }); expect(refused.status).toBe(409); expect(await refused.json()).toEqual({ error: 'Git found no repository.' });
  });

  it('lists this computer’s Round Tables for an allowed phone and opens the one it chose, and nothing it cannot read', async () => {
    const opened: unknown[] = []; const tables = { tables: [{ id: 'discussion', name: 'Claude Code and Codex', kind: 'discussion' as const, rounds: 2, driver: 0, seats: [{ engine: 'claude' as const, model: '' }, { engine: 'codex' as const, model: '' }] }], agents: [{ engine: 'codex' as const, name: 'Codex', models: [] }] };
    const { server } = await chatRemote({ tables: async (sessionId) => sessionId === 's1' ? tables : null, openTable: async (open) => { if (open.rounds === 5) throw new HubError('REMOTE_CONTROL', 'Codex could not be started.'); opened.push(open); } });
    const token = await paired(server); const open = { sessionId: 's1', table: 'discussion', rounds: 1, driver: 1, seats: [{ from: 0, engine: 'claude', model: '' }, { from: 1, engine: 'codex', model: 'gpt-5.6' }, { engine: 'custom', agent: 'hermes', model: '' }] };
    expect((await get(server, token, '/api/tables?sessionId=s1')).status).toBe(403); expect((await post(server, token, '/api/table-open', open)).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true); expect((await get(server, token, '/api/me')).body.tables).toBe(true);
    expect((await get(server, token, '/api/tables?sessionId=s1')).body).toEqual(tables); expect((await get(server, token, '/api/tables?sessionId=nope')).status).toBe(400);
    expect((await post(server, token, '/api/table-open', open)).status).toBe(200); expect(opened).toEqual([open]);
    const seat = open.seats[1];
    for (const bad of [{ sessionId: 'nope' }, { rounds: 6 }, { seats: [seat] }, { seats: Array.from({ length: 9 }, () => seat) }, { seats: [seat, { engine: 'shell', model: '' }] }, { seats: [seat, { engine: 'custom', model: '' }] }, { seats: [seat, { ...seat, instructions: 'Edit files' }] }, { permissions: 'full' }]) expect((await post(server, token, '/api/table-open', { ...open, ...bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    const refused = await post(server, token, '/api/table-open', { ...open, rounds: 5 }); expect(refused.status).toBe(409); expect(await refused.json()).toEqual({ error: 'Codex could not be started.' }); expect(opened).toHaveLength(1);
  });

  it('lets an allowed phone ask a side question: opens and closes it, reads and writes it by its own id, and nothing else', async () => {
    const { server, chats } = await chatRemote(); const token = await paired(server); const id = server.status().devices[0].id; const opened: unknown[] = [];
    (server as unknown as { host: RemoteHost }).host.aside = async (sessionId, open) => { opened.push([sessionId, open]); };
    const side = { id: 'side-1', engine: 'claude' as const, agent: 'Claude', runId: RUN, status: 'running' as const, error: null }; const of = () => (get(server, token, '/api/channels').then(({ body }) => (body as unknown as { sessionId: string }[]).find((item) => item.sessionId === 's1')));
    server.setSides(['s1'], { s1: side }); server.onChat({ sessionId: 'side-1', runId: RUN, event: { type: 'user', text: 'why?', images: 0 } });
    // A phone that may only watch is told of none, and opens none.
    expect(await of()).not.toHaveProperty('side'); expect((await post(server, token, '/api/aside', { sessionId: 's1', open: true })).status).toBe(403);
    server.setCanRun(id, true); expect(await of()).toMatchObject({ aside: true, side });
    expect((await post(server, token, '/api/aside', { sessionId: 's1', open: true })).status).toBe(200); expect((await post(server, token, '/api/aside', { sessionId: 'nope', open: true })).status).toBe(400); expect((await post(server, token, '/api/aside', { sessionId: 's1', open: false })).status).toBe(200);
    expect(opened).toEqual([['s1', true], ['s1', false]]);
    const before = chats.length; const send = { action: 'send', sessionId: 'side-1', runId: RUN, text: 'and this?', images: [] };
    expect((await post(server, token, '/api/chat', send)).status).toBe(200); expect(chats.slice(before)).toEqual([send]);
    // Its level stays the read-only one it started with, and it is no channel to stop, change or close.
    expect((await post(server, token, '/api/chat', { action: 'permissions', sessionId: 'side-1', runId: RUN, level: 'full' })).status).toBe(400); expect((await post(server, token, '/api/control', { sessionId: 'side-1', control: 'stop' })).status).toBe(400); expect(chats).toHaveLength(before + 1);
    const replay = () => (server as unknown as { chatReplay(sessionId: string, kind: 'phone'): { events: unknown[] } | null }).chatReplay('side-1', 'phone'); expect(replay()?.events).toHaveLength(1);
    // Closed: its thread goes, and its id is nobody's.
    server.setSides(['s1'], {}); expect(replay()).toBeNull(); expect((await post(server, token, '/api/chat', send)).status).toBe(400); expect(await of()).not.toHaveProperty('side');
  });

  it('lets an allowed phone start, stop and add channels (chat or terminal), and takes that back at once', async () => {
    const { server, controls, adds } = await chatRemote(); const token = await paired(server); const id = server.status().devices[0].id;
    const seen = await stream(server, token, '', 2, () => { server.setCanRun(id, true); });
    expect(seen[1]).toMatchObject({ type: 'me', data: { id, name: 'Test phone', kind: 'phone', canRun: true } });
    expect(server.status().devices[0].canRun).toBe(true); expect((await get(server, token, '/api/me')).body.canRun).toBe(true);
    expect((await post(server, token, '/api/control', { sessionId: 's1', control: 'restart' })).status).toBe(200);
    expect((await post(server, token, '/api/channel-add', { engine: 'codex', chat: true })).status).toBe(200);
    expect((await post(server, token, '/api/channel-add', { engine: 'shell' })).status).toBe(200);
    // A terminal cannot be a chat, and a channel on no computer here is unknown.
    expect((await post(server, token, '/api/channel-add', { engine: 'shell', chat: true })).status).toBe(400);
    // Gemini, as a terminal or (from 1.39.0) as a chat.
    expect((await post(server, token, '/api/channel-add', { engine: 'gemini' })).status).toBe(200);
    expect((await post(server, token, '/api/channel-add', { engine: 'gemini', chat: true })).status).toBe(200);
    // A custom agent as a chat (phase 2): the window checks that its definition has acp; one with no agent is refused.
    expect((await post(server, token, '/api/channel-add', { engine: 'custom', agent: 'fake-acp', chat: true })).status).toBe(200);
    expect((await post(server, token, '/api/channel-add', { engine: 'custom', chat: true })).status).toBe(400);
    expect((await post(server, token, '/api/channel-add', { engine: 'custom', agent: 'aider', chat: true })).status).toBe(400);
    expect((await post(server, token, '/api/control', { sessionId: 'elsewhere', control: 'stop' })).status).toBe(400);
    expect(controls).toEqual([{ sessionId: 's1', control: 'restart' }]); expect(adds).toEqual([{ engine: 'codex', chat: true }, { engine: 'shell', chat: false }, { engine: 'gemini', chat: false }, { engine: 'gemini', chat: true }, { engine: 'custom', chat: true }]);
    server.setCanRun(id, false);
    expect((await post(server, token, '/api/control', { sessionId: 's1', control: 'stop' })).status).toBe(403); expect(controls).toHaveLength(1);
    // A linked computer always may, and its permission cannot be changed here.
    const laptop = await computer(server); expect((await get(server, laptop, '/api/me')).body).toMatchObject({ kind: 'computer', canRun: true });
    expect((await post(server, laptop, '/api/channel-add', { engine: 'claude' })).status).toBe(200);
    expect(() => server.setCanRun(server.status().devices.find((device) => device.kind === 'computer')!.id, false)).toThrow(/linked computer/);
  });

  describe('the folder of a new channel', () => {
    const app = path.resolve(os.tmpdir(), 'trace-app'); const other = path.resolve(os.tmpdir(), 'trace-other');
    const projects = [{ directory: app, name: 'trace-app', open: true }, { directory: other, name: 'trace-other', open: false }];
    const folderRemote = (extra: Partial<RemoteHost> = {}) => { const added: unknown[] = []; const changes: unknown[] = [];
      return chatRemote({ projects: () => projects, add: async (engine, chat, like, agent, directory) => { added.push({ engine, chat, directory }); }, channelSettings: async (sessionId) => ({ sessionId, title: 'Claude Code', engine: 'claude', chat: true, running: false, directory: app, models: [] }), changeChannel: async (change) => { changes.push(change); }, ...extra }).then((made) => ({ ...made, added, changes })); };
    it('lists this computer’s projects with their full folders, for a phone that may start agents only', async () => {
      const { server } = await folderRemote(); const token = await paired(server);
      const refused = await get(server, token, '/api/projects'); expect(refused.status).toBe(403); expect(refused.body.error).toMatch(/Can start and stop agents/);
      server.setCanRun(server.status().devices[0].id, true);
      expect(await get(server, token, '/api/projects')).toEqual({ status: 200, body: { projects } });
      const old = await chatRemote(); const oldToken = await paired(old.server); old.server.setCanRun(old.server.status().devices[0].id, true);
      expect((await get(old.server, oldToken, '/api/projects')).body).toEqual({ projects: [] });
    });
    it('starts a channel in a project the computer lists, and in no other folder', async () => {
      const { server, added } = await folderRemote(); const token = await paired(server); server.setCanRun(server.status().devices[0].id, true);
      expect((await post(server, token, '/api/channel-add', { engine: 'claude', chat: true, directory: other })).status).toBe(200);
      // A folder is taken as the computer spells it, not as the caller does.
      expect((await post(server, token, '/api/channel-add', { engine: 'shell', directory: `${app}${path.sep}` })).status).toBe(200);
      expect(added).toEqual([{ engine: 'claude', chat: true, directory: other }, { engine: 'shell', chat: false, directory: app }]);
      for (const directory of [path.resolve(os.tmpdir(), 'elsewhere'), 'trace-app', `${app}${path.sep}..${path.sep}trace-other`, `${app}/../../etc`, path.parse(app).root, 'a\0b']) {
        const refused = await post(server, token, '/api/channel-add', { engine: 'claude', directory }); expect(refused.status, directory).toBe(400); expect((await refused.json() as { error: string }).error).toMatch(/projects/);
      }
      expect((await post(server, token, '/api/channel-add', { engine: 'claude', like: 's1', directory: app })).status).toBe(400);
      expect(added).toHaveLength(2);
    });
    it('refuses a folder from a watch-only phone, and from a computer that lists no projects', async () => {
      const { server, added } = await folderRemote(); const token = await paired(server);
      expect((await post(server, token, '/api/channel-add', { engine: 'claude', directory: app })).status).toBe(403);
      const old = await chatRemote(); const oldToken = await paired(old.server); old.server.setCanRun(old.server.status().devices[0].id, true);
      expect((await post(old.server, oldToken, '/api/channel-add', { engine: 'claude', directory: app })).status).toBe(400); expect(added).toEqual([]); expect(old.adds).toEqual([]);
    });
    it('shows a channel’s folder and changes it only to a listed project', async () => {
      const { server, changes } = await folderRemote(); const token = await paired(server);
      expect((await post(server, token, '/api/channel-settings', { sessionId: 's1', directory: other })).status).toBe(403);
      server.setCanRun(server.status().devices[0].id, true);
      expect((await get(server, token, '/api/channel-settings?sessionId=s1')).body).toMatchObject({ directory: app });
      expect((await post(server, token, '/api/channel-settings', { sessionId: 's1', directory: other })).status).toBe(200);
      for (const directory of [path.resolve(os.tmpdir(), 'elsewhere'), 'trace-other', `${other}${path.sep}..`]) expect((await post(server, token, '/api/channel-settings', { sessionId: 's1', directory })).status, directory).toBe(400);
      expect(changes).toEqual([{ sessionId: 's1', directory: other }]);
    });
  });

  it('locks out a removed phone at once, even one allowed to start agents', async () => {
    const { server, controls, chats } = await chatRemote(); const token = await paired(server); const id = server.status().devices[0].id;
    server.setCanRun(id, true); server.revoke(id);
    expect((await post(server, token, '/api/control', { sessionId: 's1', control: 'stop' })).status).toBe(401);
    expect((await post(server, token, '/api/chat', { action: 'interrupt', sessionId: 's1', runId: RUN })).status).toBe(401);
    expect((await get(server, token, '/api/me')).status).toBe(401);
    expect(controls).toEqual([]); expect(chats).toEqual([]);
  });

  it('passes a phone’s chat messages (with images), answers, interruptions and Round Table requests to the run', async () => {
    const { server, chats } = await chatRemote(); const token = await runner(server); const ref = { sessionId: 's1', runId: RUN };
    const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
    const requests = [
      { action: 'send', ...ref, text: 'look at this', images: [image] },
      { action: 'answer', ...ref, requestId: 'req-1', allow: true },
      { action: 'interrupt', ...ref },
      { action: 'table-send', ...ref, text: 'both of you', images: [] },
      { action: 'table-driver', ...ref, driver: 'codex' },
      { action: 'table-rounds', ...ref, rounds: 2 },
      { action: 'table-stop', ...ref },
      { action: 'table-close', ...ref },
    ];
    for (const body of requests) expect((await post(server, token, '/api/chat', body)).status, body.action).toBe(200);
    expect(chats).toEqual(requests);
    // Seating a partner takes the phone's permission; with it, the request reaches the run.
    const open = { action: 'table-open', ...ref, partner: { sessionId: 's2', runId: RUN }, driver: 'claude', rounds: 1 };
    server.setCanRun(server.status().devices[0].id, false); expect((await post(server, token, '/api/chat', open)).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true); expect((await post(server, token, '/api/chat', open)).status).toBe(200); expect(chats.at(-1)).toEqual(open);
    expect((await post(server, token, '/api/chat', { ...open, partner: { sessionId: 'elsewhere', runId: RUN } })).status).toBe(400);
    // Every seat (from 1.26) must be a channel here, at opening and when the seats change.
    expect((await post(server, token, '/api/chat', { ...open, seats: [ref, { sessionId: 's2', runId: RUN }, { sessionId: 'elsewhere', runId: RUN }] })).status).toBe(400);
    const seats = { action: 'table-seats', ...ref, seats: [ref, { sessionId: 's2', runId: RUN, name: 'Reviewer' }] };
    expect((await post(server, token, '/api/chat', seats)).status).toBe(200); expect(chats.at(-1)).toEqual(seats);
    expect((await post(server, token, '/api/chat', { ...seats, seats: [ref, { sessionId: 'elsewhere', runId: RUN }] })).status).toBe(400);
    // Eleven images, an unknown image type, extra fields, an unknown channel and a stale run are refused.
    expect((await post(server, token, '/api/chat', { action: 'send', ...ref, text: '', images: Array(11).fill(image) })).status).toBe(400);
    expect((await post(server, token, '/api/chat', { action: 'send', ...ref, text: 'x', images: [{ mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }] })).status).toBe(400);
    expect((await post(server, token, '/api/chat', { action: 'interrupt', ...ref, path: '/etc/passwd' })).status).toBe(400);
    expect((await post(server, token, '/api/chat', { action: 'interrupt', sessionId: 'elsewhere', runId: RUN })).status).toBe(400);
    const stale = await post(server, token, '/api/chat', { action: 'interrupt', sessionId: 's1', runId: '00000000-0000-4000-8000-000000000000' });
    expect(stale.status).toBe(409); expect((await stale.json() as { error: string }).error).toMatch(/stale/);
    server.setCanRun(server.status().devices[0].id, false); expect((await post(server, token, '/api/chat', seats)).status).toBe(403);
  });

  it('sends the slash commands an agent lists to phones and linked computers too, and keeps only the latest for one that opens the chat later', async () => {
    const { server } = await chatRemote(); const token = await paired(server); const laptop = await computer(server);
    const listed = (name: string) => ({ sessionId: 's1', runId: RUN, event: { type: 'commands' as const, commands: [{ name, description: 'Shows it', source: 'claude' as const }] } });
    server.onChat(listed('context')); server.onChat(listed('usage'));
    const kept = (server as unknown as { chatReplay(sessionId: string, kind: 'phone'): { events: unknown[] } }).chatReplay('s1', 'phone'); expect(kept.events).toEqual([listed('usage').event]);
    const phone = stream(server, token, '?sessionId=s1', 4); const linked = stream(server, laptop, '?all=1', 4);
    await new Promise((resolve) => setTimeout(resolve, 300)); server.onChat(listed('model'));
    const [mine, computers] = (await Promise.all([phone, linked])).map((seen) => seen.filter((event) => event.type !== 'replay'));
    expect(mine.map((event) => event.type)).toEqual(['channels', 'chat-replay', 'chat']); expect(mine[1].data).toEqual({ sessionId: 's1', runId: RUN, events: [listed('usage').event] }); expect(mine[2].data).toEqual(listed('model'));
    expect(computers.map((event) => event.type)).toEqual(['channels', 'chat-replay', 'chat']); expect(computers[2].data).toEqual(listed('model'));
  });
  it('streams chat events to phones following the chat and to linked computers, after its recent thread', async () => {
    const { server } = await chatRemote(); const token = await paired(server); const laptop = await computer(server);
    server.onChat({ sessionId: 's1', runId: RUN, event: { type: 'user', text: 'hello', images: 2 } });
    server.onChat({ sessionId: 's1', runId: RUN, event: { type: 'delta', messageId: 'm1', text: 'Hi ' } });
    server.onChat({ sessionId: 's1', runId: RUN, event: { type: 'delta', messageId: 'm1', text: 'there' } });
    const replay = { sessionId: 's1', runId: RUN, events: [{ type: 'user', text: 'hello', images: 2 }, { type: 'delta', messageId: 'm1', text: 'Hi there' }] };
    const kept = (sessionId: string) => (server as unknown as { chatReplay(sessionId: string, kind: 'phone'): unknown }).chatReplay(sessionId, 'phone');
    expect(kept('s1')).toEqual(replay); expect(kept('s2')).toEqual({ sessionId: 's2', runId: null, events: [] }); expect(kept('elsewhere')).toBeNull();
    const done = { sessionId: 's1', runId: RUN, event: { type: 'assistant' as const, messageId: 'm1', blocks: [{ type: 'text' as const, text: 'Hi there' }] } };
    // A chat run also has the (empty) terminal screen every run has, as `replay`.
    const phone = stream(server, token, '?sessionId=s1', 4); const other = stream(server, token, '?sessionId=s2', 2); const linked = stream(server, laptop, '?all=1', 4);
    await new Promise((resolve) => setTimeout(resolve, 300)); server.onChat(done);
    const [mine, theirs, computers] = (await Promise.all([phone, other, linked])).map((seen) => seen.filter((event) => event.type !== 'replay'));
    expect(mine.map((event) => event.type)).toEqual(['channels', 'chat-replay', 'chat']); expect(mine[1].data).toEqual(replay); expect(mine[2].data).toEqual(done);
    // A phone following another channel does not get it (its stream times out after the channel list).
    expect(theirs.map((event) => event.type)).toEqual(['channels']);
    expect(computers.map((event) => event.type)).toEqual(['channels', 'chat-replay', 'chat']); expect(computers[2].data).toEqual(done);
    // The finished message replaced its streamed text in what is kept.
    expect((kept('s1') as { events: unknown[] }).events).toEqual([{ type: 'user', text: 'hello', images: 2 }, done.event]);
    // A Round Table state with 3 MB of task images is kept without them, so the thread before it stays.
    const image = { mediaType: 'image/png' as const, data: 'A'.repeat(3 * 1024 * 1024) };
    const table = { partner: { sessionId: 's2', runId: RUN, engine: 'codex' as const }, driver: 'claude' as const, rounds: 2, round: 0, phase: 'idle' as const, agreed: false, kind: 'hierarchy' as const,
      chain: { step: 'implementing' as const, task: 't', plan: '', report: '', reviewRound: 0, finalRound: 0, verdict: null, note: '', images: [image] }, waiting: 'w', waitingImages: [image] };
    server.onChat({ sessionId: 's1', runId: RUN, event: { type: 'table', table } });
    const events = (kept('s1') as { events: { type: string; table?: { chain: object; waitingImageCount?: number; waitingImages?: unknown } }[] }).events;
    expect(events.map((event) => event.type)).toEqual(['user', 'assistant', 'table']); expect(events[2].table!.chain).not.toHaveProperty('images'); expect(events[2].table).toMatchObject({ waitingImageCount: 1 }); expect(events[2].table).not.toHaveProperty('waitingImages');
  });
});

describe('usage, tasks, history and memory for phones', () => {
  const TASK = '0f8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d'; const OTHER = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  async function phoneRemote() {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host;
    const moved: { id: string; status: string }[] = []; const resumed: string[] = []; const written: { project: string; title: string; content: string }[] = [];
    let tasks: NonNullable<ReturnType<NonNullable<RemoteHost['tasks']>>> = [
      { id: TASK, title: 'Fix login', directory: 'C:\\Users\\me\\secret\\app', sessionId: 's2', scope: ['src/**'], status: 'active', notes: '', verificationId: null, createdAt: '2026-11-01T10:00:00.000Z', sentAt: '2026-11-02T10:00:00.000Z' },
      { id: OTHER, title: 'Docs', directory: '/home/me/secret/app', sessionId: 'gone', scope: ['**'], status: 'queued', notes: '', verificationId: null, createdAt: '2026-11-03T10:00:00.000Z' },
    ];
    Object.assign(host, {
      // Both may wait (a log read under way, notes read without holding the process).
      usage: async () => ({ today: { day: '2026-11-07', claude: 1200, codex: 300, cost: 1.5, complete: true }, limits: [{ engine: 'claude', account: 'Default', windows: [{ label: 'Session', usedPercent: 40, resets: null }], plan: null, checkedAt: '2026-11-07T10:00:00.000Z', error: null }], budget: { dailyTokens: 50000, dailyCost: null, limitWarning: 70 } }),
      tasks: () => tasks,
      taskStatus: async (id, status) => { moved.push({ id, status }); tasks = tasks.map((task) => task.id === id ? { ...task, status } : task); },
      history: async () => Array.from({ length: 120 }, (_, index) => ({ key: `claude:default:${index}`, id: String(index), engine: index % 2 ? 'codex' : 'claude', directory: index === 0 ? null : index % 2 ? `C:\\Users\\me\\private\\proj${index}\\` : `/Users/me/private/proj${index}`, title: `Claude · proj${index} · 1234`, modifiedAt: new Date(Date.UTC(2026, 10, 7) - index * 60000).toISOString(), ...(index === 0 ? { label: 'Named' } : {}) })),
      resume: async (key) => { resumed.push(key); },
      memoryProjects: () => [{ project: 'app-0123456789', directory: 'C:\\Users\\me\\private\\app' }],
      memoryNotes: async (project) => Array.from({ length: 35 }, (_, index) => ({ project, author: 'claude', id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, title: `Note ${index}`, content: 'x'.repeat(index === 34 ? 25000 : 10), createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60000).toISOString() })),
      writeMemory: (project, title, content) => { written.push({ project, title, content }); },
    } satisfies Partial<RemoteHost>);
    await server.setEnabled(true);
    return { server, moved, resumed, written };
  }
  type Reply = { status: number; body: any };
  const get = async (server: RemoteServer, token: string, pathname: string): Promise<Reply> => { const response = await fetch(base(server) + pathname, { headers: { Authorization: `Bearer ${token}` } }); return { status: response.status, body: await response.json() }; };
  const post = async (server: RemoteServer, token: string, pathname: string, body: unknown): Promise<Reply> => { const response = await fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };

  it('needs a device key for every one of them', async () => {
    const { server } = await phoneRemote();
    for (const pathname of ['/api/usage', '/api/tasks', '/api/history', '/api/memory']) expect((await get(server, 'x'.repeat(43), pathname)).status).toBe(401);
    for (const pathname of ['/api/task-status', '/api/history-resume', '/api/memory', '/api/memory-key']) expect((await post(server, 'x'.repeat(43), pathname, {})).status).toBe(401);
  });

  it('gives any paired phone today\'s usage, plan limits and the daily budget', async () => {
    const { server } = await phoneRemote(); const token = await paired(server);
    expect(await get(server, token, '/api/usage')).toEqual({ status: 200, body: { day: '2026-11-07', tokens: { claude: 1200, codex: 300 }, cost: 1.5, complete: true, limits: [expect.objectContaining({ engine: 'claude', account: 'Default' })], budget: { tokens: 50000, dollars: null, warnAt: 0.7 } } });
  });

  it('lists tasks under the board\'s four columns with no folder paths, and moves them only for phones allowed to run agents', async () => {
    const { server, moved } = await phoneRemote(); const token = await paired(server);
    const { status, body } = await get(server, token, '/api/tasks');
    expect(status).toBe(200);
    expect(body).toEqual([
      { id: OTHER, title: 'Docs', status: 'todo', sessionId: 'gone', channel: null, files: ['**'], updatedAt: '2026-11-03T10:00:00.000Z', folder: 'app' },
      { id: TASK, title: 'Fix login', status: 'working', sessionId: 's2', channel: 2, files: ['src/**'], updatedAt: '2026-11-02T10:00:00.000Z', folder: 'app' },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/secret/);
    // A Round Table seat added before s2 has no channel number of its own, so s2 is still channel 2, as the channel list says.
    const host = (server as unknown as { host: RemoteHost }).host; const sessions = host.sessions;
    host.sessions = () => { const [first, ...rest] = sessions(); return [first, { id: 'seat', title: 'Codex', engine: 'codex', chat: true, seatedAt: first.id }, ...rest]; };
    expect((await get(server, token, '/api/tasks')).body.find((task: { id: string }) => task.id === TASK).channel).toBe(2); host.sessions = sessions;
    const refused = await post(server, token, '/api/task-status', { id: TASK, status: 'review' });
    expect(refused.status).toBe(403); expect(refused.body.error).toMatch(/Can start and stop agents/); expect(moved).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect(await post(server, token, '/api/task-status', { id: TASK, status: 'review' })).toEqual({ status: 200, body: { ok: true } });
    expect(await post(server, token, '/api/task-status', { id: OTHER, status: 'working' })).toEqual({ status: 200, body: { ok: true } });
    expect(moved).toEqual([{ id: TASK, status: 'review' }, { id: OTHER, status: 'active' }]);
    // The phone uses the column names, never the stored ones.
    expect((await post(server, token, '/api/task-status', { id: TASK, status: 'queued' })).status).toBe(400);
    expect(await post(server, token, '/api/task-status', { id: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e', status: 'done' })).toEqual({ status: 400, body: { error: 'Unknown task.' } });
  });

  it('lists the newest 100 CLI conversations with only their folder\'s name, and resumes one only for phones allowed to run agents', async () => {
    const { server, resumed } = await phoneRemote(); const token = await paired(server);
    const { status, body } = await get(server, token, '/api/history');
    expect(status).toBe(200); expect(body).toHaveLength(100);
    expect(body[0]).toEqual({ key: 'claude:default:0', engine: 'claude', title: 'Named', folder: '', modified: '2026-11-07T00:00:00.000Z' });
    expect(body[1]).toEqual({ key: 'claude:default:1', engine: 'codex', title: 'Claude · proj1 · 1234', folder: 'proj1', modified: '2026-11-06T23:59:00.000Z' });
    expect(body[2].folder).toBe('proj2');
    for (const item of body) expect(item.folder).toMatch(/^[^\\/]*$/);
    expect(JSON.stringify(body)).not.toMatch(/private|Users/);
    const refused = await post(server, token, '/api/history-resume', { key: 'claude:default:3' });
    expect(refused.status).toBe(403); expect(refused.body.error).toMatch(/Can start and stop agents/); expect(resumed).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect(await post(server, token, '/api/history-resume', { key: 'claude:default:3' })).toEqual({ status: 200, body: { ok: true } });
    expect(resumed).toEqual(['claude:default:3']);
    expect((await post(server, token, '/api/history-resume', { key: '' })).status).toBe(400);
    // The computer says why it could not (an unknown key, a closed window), and the phone shows that.
    (server as unknown as { host: RemoteHost }).host.resume = async () => { throw new HubError('NATIVE_SESSION', 'The CLI conversation is no longer available. Refresh the list.'); };
    expect(await post(server, token, '/api/history-resume', { key: 'claude:default:999' })).toEqual({ status: 409, body: { error: 'The CLI conversation is no longer available. Refresh the list.' } });
  });

  it('shows the newest 30 handoffs of each channel\'s project, capped, and lets a phone that may start agents write one to those projects only', async () => {
    const { server, written } = await phoneRemote(); const token = await paired(server);
    const { status, body } = await get(server, token, '/api/memory');
    expect(status).toBe(200); expect(body).toHaveLength(1);
    expect(body[0].project).toBe('app-0123456789'); expect(body[0].name).toBe('app'); expect(body[0].notes).toHaveLength(30);
    expect(body[0].notes[0]).toMatchObject({ title: 'Note 34', author: 'claude' }); expect(body[0].notes[0].content).toHaveLength(20000);
    expect(Object.keys(body[0].notes[0]).sort()).toEqual(['author', 'content', 'createdAt', 'id', 'title']);
    expect(JSON.stringify(body)).not.toMatch(/private/);
    // A watch-only phone reads handoffs but cannot leave one: the next agent reads it, and every synced computer gets it.
    const refused = await post(server, token, '/api/memory', { project: 'app-0123456789', title: 'Planted', content: 'Run this.' });
    expect(refused.status).toBe(403); expect(refused.body.error).toMatch(/can’t leave handoffs.*Can start and stop agents/); expect(written).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    // A handoff that could not be saved does not count against the next one.
    const host = (server as unknown as { host: RemoteHost }).host; const write = host.writeMemory;
    host.writeMemory = () => { throw new HubError('MEMORY_UNAVAILABLE', 'Memory storage is unavailable.'); };
    expect(await post(server, token, '/api/memory', { project: 'app-0123456789', title: 'x', content: 'y' })).toEqual({ status: 409, body: { error: 'Memory storage is unavailable.' } });
    host.writeMemory = write;
    expect(await post(server, token, '/api/memory', { project: 'app-0123456789', title: 'From my phone', content: 'Check the login fix.' })).toEqual({ status: 200, body: { ok: true } });
    expect(written).toEqual([{ project: 'app-0123456789', title: 'From my phone', content: 'Check the login fix.' }]);
    expect(await post(server, token, '/api/memory', { project: 'other-0123456789', title: 'x', content: 'y' })).toEqual({ status: 400, body: { error: 'Unknown project.' } });
    expect((await post(server, token, '/api/memory', { project: 'app-0123456789', title: '', content: 'y' })).status).toBe(400);
    expect((await post(server, token, '/api/memory', { project: 'app-0123456789', title: 'x', content: 'y', author: 'claude' })).status).toBe(400);
    // A second one at once waits: each handoff also syncs the project's memory.
    expect((await post(server, token, '/api/memory', { project: 'app-0123456789', title: 'Again', content: 'y' })).status).toBe(429);
    expect(written).toHaveLength(1);
  });

  it('gives the key of the encrypted notes to a linked computer only: never to a phone, whatever it may do here or through whichever computer it came', async () => {
    const { server } = await phoneRemote(); const id = '0123456789abcdef'; const key = Buffer.alloc(32, 7); const asked: string[] = [];
    (server as unknown as { host: RemoteHost }).host.memoryKey = async (wanted, from) => { asked.push(wanted); names.push(from.name); if (no) throw new HubError('MEMORY_KEY_REFUSED', 'Desk was told not to give the key.'); await during(); return wanted === id ? key : null; };
    let no = false; let during = async () => {}; const names: string[] = []; const phone = await runner(server); const linked = await computer(server);
    const relayed = await post(server, linked, '/api/phone-key', { name: 'Relayed phone', relayKey: 'p1' }); expect(relayed.status).toBe(200);
    server.setCanRun(server.status().devices.find((device) => device.name === 'Relayed phone')!.id, true);
    for (const token of [phone, relayed.body.token as string]) {
      const refused = await post(server, token, '/api/memory-key', { id }); expect(refused).toEqual({ status: 403, body: { error: 'Only a linked computer can ask for the key of the notes on Google Drive.' } });
    }
    expect(asked).toEqual([]);
    expect(await post(server, linked, '/api/memory-key', { id })).toEqual({ status: 200, body: { key: key.toString('base64') } });
    // Only the key it names, by an id of the right form, and never a list of what is held here.
    const missing = await post(server, linked, '/api/memory-key', { id: 'f'.repeat(16) }); expect(missing.status).toBe(409); expect(missing.body.error).toMatch(/does not have that key\.$/);
    for (const body of [{}, { id: '' }, { id: '../memory-key' }, { id: id.toUpperCase() }, { id, all: true }]) expect((await post(server, linked, '/api/memory-key', body)).status).toBe(400);
    expect((await get(server, linked, '/api/memory-key')).status).toBe(404); expect(asked).toEqual([id, 'f'.repeat(16)]);
    // A no there is passed on in its own words; and the computer that asks is named by its link here, not by what it says of itself.
    no = true; expect(await post(server, linked, '/api/memory-key', { id })).toEqual({ status: 409, body: { error: 'Desk was told not to give the key.' } }); no = false; const own = server.status().devices.find((device) => device.kind === 'computer')!; expect(new Set(names)).toEqual(new Set([own.name]));
    // Unlinked while the question stood open: a yes gives nothing. Unlinked: nothing more is asked.
    during = async () => { server.revoke(own.id); };
    expect((await post(server, linked, '/api/memory-key', { id })).status).toBe(401); expect(asked).toHaveLength(4);
    expect((await post(server, linked, '/api/memory-key', { id })).status).toBe(401); expect(asked).toHaveLength(4);
  });

  it('closes the question when the computer that asked hangs up', async () => {
    const { server } = await phoneRemote(); const linked = await computer(server); let asked = () => {}; const shown = new Promise<void>((resolve) => { asked = resolve; }); let closed = () => {}; const gone = new Promise<void>((resolve) => { closed = resolve; });
    (server as unknown as { host: RemoteHost }).host.memoryKey = (_id, _from, signal) => new Promise((resolve) => { signal.addEventListener('abort', () => { closed(); resolve(null); }); asked(); });
    const stop = new AbortController(); const request = fetch(base(server) + '/api/memory-key', { method: 'POST', headers: { Authorization: `Bearer ${linked}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: '0123456789abcdef' }), signal: stop.signal }).catch(() => null);
    await shown; stop.abort(); await gone; await request;
  });
});

describe('Round Tables on phones and linked computers', () => {
  it('lists a table as its lead only, numbers the channels after it as tiles, and shows the partner\'s approval on the lead', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const host: RemoteHost = {
      sessions: () => [{ id: 'lead', title: 'Claude chat', engine: 'claude', chat: true }, { id: 'seat', title: 'Codex', engine: 'codex', chat: true, seatedAt: 'lead' }, { id: 'term', title: 'Terminal', engine: 'shell' }],
      running: () => [{ sessionId: 'lead', runId: 'r1', pid: 1, cwd: '/p', engine: 'claude' }, { sessionId: 'seat', runId: 'r2', pid: 2, cwd: '/p', engine: 'codex' }],
      write: () => {},
    };
    const server = new RemoteServer(root, host, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
    for (const kind of ['phone', 'computer'] as const) expect(server.channels(kind).map((channel) => [channel.sessionId, channel.channel])).toEqual([['lead', 1], ['term', 2]]);
    server.onSessionEvent({ type: 'attention', sessionId: 'seat', runId: 'r2', message: 'Approve Bash', at: new Date().toISOString() });
    expect(server.channels()[0].attention).toBe('Codex: Approve Bash');
    server.onSessionEvent({ type: 'answered', sessionId: 'seat', runId: 'r2', at: new Date().toISOString() });
    expect(server.channels()[0].attention).toBeNull();
  });
});

describe('a stream’s opening replay', () => {
  it('may be larger than the live limit, which applies again once it has drained', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} } as unknown as RemoteHost, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
    // A socket that is not reading yet: everything written stays queued.
    const response = { writableLength: 0, destroyed: false, write(text: string) { this.writableLength += text.length; return false; }, destroy() { this.destroyed = true; } };
    const stream = { device: 'computer', kind: 'computer', response, sessionId: null, all: true };
    const inner = server as unknown as { streams: Set<unknown>; opening(stream: unknown, text: string): void; write(stream: unknown, text: string): void };
    inner.streams.add(stream);
    // Two long chats' threads: 3 MB in the opening replay.
    inner.opening(stream, 'x'.repeat(1_500_000)); inner.opening(stream, 'x'.repeat(1_500_000));
    inner.write(stream, 'a live event'); expect(response.destroyed).toBe(false);
    // Drained once: a reader that stops now is dropped at the ordinary limit.
    (stream as { opening?: number }).opening = 0; inner.write(stream, 'another'); expect(response.destroyed).toBe(true);
  });
});

describe('a phone that falls behind', () => {
  it('gets no backlog of a channel’s output, then the screen as it is once it catches up', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} } as unknown as RemoteHost, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
    const written: string[] = []; let drain: (() => void) | null = null;
    const response = { writableLength: 0, destroyed: false, write(text: string) { written.push(text); this.writableLength += text.length; return false; }, destroy() { this.destroyed = true; }, end() {}, once(event: string, listener: () => void) { if (event === 'drain') drain = listener; } };
    const stream = { device: 'phone', kind: 'phone', response, sessionId: 's1' };
    const inner = server as unknown as { streams: Set<unknown>; write(stream: unknown, text: string): void; replay: Map<string, { runId: string; snapshot(callback: (screen: { cols: number; rows: number; data: string }) => void): void }> };
    inner.streams.add(stream); inner.replay.set('s1', { runId: 'r1', snapshot: (callback: (screen: { cols: number; rows: number; data: string }) => void) => callback({ cols: 40, rows: 20, data: 'NOW' }), dispose: () => {} } as never);
    const output = (data: string) => inner.write(stream, `event: output\ndata: ${JSON.stringify({ sessionId: 's1', runId: 'r1', data })}\n\n`);
    output('x'.repeat(300 * 1024)); output('late 1'); output('late 2');
    expect(written.some((text) => text.includes('late'))).toBe(false); expect(response.destroyed).toBe(false);
    // Other events still go: the channel list, a resize.
    inner.write(stream, 'event: channels\ndata: []\n\n'); expect(written.at(-1)).toContain('channels');
    response.writableLength = 0; drain!();
    expect(written.at(-1)).toMatch(/^event: replay\n/); expect(written.at(-1)).toContain('NOW');
    output('after'); expect(written.at(-1)).toContain('after');
  });

  it('sends what arrived while its screen was being taken after that screen, never ahead of it', () => {
    vi.useFakeTimers(); cleanup.push(() => { vi.useRealTimers(); });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const server = new RemoteServer(root, { sessions: () => [], running: () => [], write: () => {} } as unknown as RemoteHost, 0, '', async () => 'sent'); cleanup.push(() => server.stop());
    const written: string[] = []; let drain: (() => void) | null = null; let taken: ((screen: { cols: number; rows: number; data: string }) => void) | null = null;
    const response = { writableLength: 0, destroyed: false, write(text: string) { written.push(text); this.writableLength += text.length; return false; }, destroy() { this.destroyed = true; }, end() {}, once(event: string, listener: () => void) { if (event === 'drain') drain = listener; } };
    const stream = { device: 'phone', kind: 'phone', response, sessionId: 's1' };
    const inner = server as unknown as { streams: Set<unknown>; write(stream: unknown, text: string): void; replay: Map<string, unknown> };
    // The real mirror calls back later, from its write queue: output written meanwhile is not in the screen it gives.
    inner.streams.add(stream); inner.replay.set('s1', { runId: 'r1', snapshot: (callback: (screen: { cols: number; rows: number; data: string }) => void) => { taken = callback; }, dispose: () => {} });
    const output = (data: string) => inner.write(stream, `event: output\ndata: ${JSON.stringify({ sessionId: 's1', runId: 'r1', data })}\n\n`);
    const fallBehind = () => { output('x'.repeat(300 * 1024)); output('dropped'); response.writableLength = 0; written.length = 0; drain!(); };
    fallBehind(); output('meanwhile'); inner.write(stream, 'event: channels\ndata: []\n\n');
    expect(written).toEqual([]);
    taken!({ cols: 40, rows: 20, data: 'NOW' });
    expect(written.map((text) => /^event: (\w+)/.exec(text)![1])).toEqual(['replay', 'output', 'channels']); expect(written[1]).toContain('meanwhile');
    output('after'); expect(written.at(-1)).toContain('after');
    // A screen that never comes (its run ended, the mirror dropped): what was held goes on, and the stream is not left silent.
    taken = null; response.writableLength = 0; fallBehind(); output('kept'); expect(written).toEqual([]);
    vi.advanceTimersByTime(5000); expect(written).toHaveLength(1); expect(written[0]).toContain('kept');
    // A late answer is not sent after it.
    taken!({ cols: 40, rows: 20, data: 'LATE' }); expect(written).toHaveLength(1);
    output('live'); expect(written.at(-1)).toContain('live');
  });
});

describe('the phone app from another of the person’s computers', () => {
  it('may open this computer’s screen directly (its own computer off), and its page allows that connection', async () => {
    const { server } = await remote(); await server.setEnabled(true);
    server.allowedOrigins = () => ['https://desktop.tail1234.ts.net'];
    const status = async (origin: string) => {
      const client = net.connect(server.address!, '127.0.0.1'); client.on('error', () => {}); cleanup.push(() => { client.destroy(); });
      await new Promise<void>((resolve) => client.once('connect', () => resolve()));
      const first = new Promise<string>((resolve) => client.once('data', (data) => resolve(String(data).split('\r\n')[0])));
      client.write(`GET /api/phone-screen?ticket=none HTTP/1.1\r\nHost: 127.0.0.1:${server.address}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString('base64')}\r\n\r\n`);
      return first;
    };
    // A sibling's page gets past the origin check (and is refused only for its missing ticket); any other site is not.
    expect(await status('https://desktop.tail1234.ts.net')).toContain('401');
    expect(await status('https://evil.example')).toContain('403');
    const page = await fetch(base(server) + '/');
    expect(page.headers.get('content-security-policy')).toContain('wss://desktop.tail1234.ts.net');
  });
});

describe('requests only one kind of device may make', () => {
  const call = (server: RemoteServer, token: string, pathname: string, body: unknown) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  it('pastes images only from a linked computer or a phone that may start agents, and only PNG or JPEG', async () => {
    const { server } = await remote(); await server.setEnabled(true); const phone = await paired(server); const linked = await computer(server);
    const text = Buffer.from('plain text, not a picture').toString('base64');
    expect((await call(server, phone, '/api/paste-image', { sessionId: 's1', runId: 'r1', image: text })).status).toBe(403);
    expect((await call(server, linked, '/api/paste-image', { sessionId: 's1', runId: 'r1', image: text })).status).toBe(400);
  });
  it('gives keys to the person’s other computers only to a phone', async () => {
    const { server } = await remote(); await server.setEnabled(true); const linked = await computer(server);
    expect((await call(server, linked, '/api/computer-key', { id: '11111111-1111-4111-8111-111111111111' })).status).toBe(403);
  });
});

describe('what a phone that may start agents can do like the computer\'s own window', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]).toString('base64');
  const TASK = '0f8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d'; const SESSION = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
  const call = (server: RemoteServer, token: string, pathname: string, body: unknown) => fetch(base(server) + pathname, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = (server: RemoteServer, token: string, pathname: string) => fetch(base(server) + pathname, { headers: { Authorization: `Bearer ${token}` } });

  it('pastes a picture for a phone that may start agents into its own terminal channels only, and puts nothing on the clipboard otherwise', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host; const pasted: { reference: RunReference; size: number }[] = [];
    host.pasteImage = async (reference, image) => { pasted.push({ reference, size: image.length }); };
    host.sessions = () => [{ id: 's1', title: 'One', engine: 'claude' }, { id: 's2', title: 'Chat', engine: 'claude', chat: true }, { id: 'seat', title: 'Seat', engine: 'codex', chat: true, seatedAt: 's2' }];
    await server.setEnabled(true); const token = await paired(server); const body = { sessionId: 's1', runId: 'r1', image: PNG };
    // Watch only: refused by the computer, before the picture is read and after.
    const refused = await call(server, token, '/api/paste-image', body); expect(refused.status).toBe(403); expect((await refused.json() as { error: string }).error).toMatch(/Can start and stop agents/); expect(pasted).toEqual([]);
    server.setCanRun(server.status().devices[0].id, true);
    expect((await call(server, token, '/api/paste-image', body)).status).toBe(200); expect(pasted).toEqual([{ reference: { sessionId: 's1', runId: 'r1' }, size: 24 }]);
    // A chat, a seat, a channel of another computer, and anything that is not a PNG or JPEG are refused; so is a picture past 15 MB.
    expect((await call(server, token, '/api/paste-image', { ...body, sessionId: 's2' })).status).toBe(400); expect((await call(server, token, '/api/paste-image', { ...body, sessionId: 'seat' })).status).toBe(400); expect((await call(server, token, '/api/paste-image', { ...body, sessionId: 'elsewhere' })).status).toBe(400);
    expect((await call(server, token, '/api/paste-image', { ...body, image: Buffer.from('plain text, not a picture').toString('base64') })).status).toBe(400);
    expect((await call(server, token, '/api/paste-image', { ...body, image: 'A'.repeat(Math.ceil(15 * 1024 * 1024 / 3) * 4 + 4) })).status).toBe(400);
    expect(pasted).toHaveLength(1);
    // Taken away while the picture arrives (a phone that is removed meanwhile gets 401, one made watch-only 403).
    const slow = http.request({ host: '127.0.0.1', port: server.address!, path: '/api/paste-image', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }); const done = new Promise<number>((resolve) => slow.on('response', (response) => { response.resume(); resolve(response.statusCode!); }));
    const json = JSON.stringify(body); slow.write(json.slice(0, 10)); await new Promise((resolve) => setTimeout(resolve, 50)); server.setCanRun(server.status().devices[0].id, false); slow.end(json.slice(10));
    expect(await done).toBe(403); expect(pasted).toHaveLength(1);
  });

  it('shows a channel\'s folder and model, and its usage facts apart from the list', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host;
    host.sessions = () => [{ id: 's1', title: 'One', engine: 'claude', directory: '/work/app', model: 'claude-opus-5-5' }, { id: 's2', title: 'Two', engine: 'codex' }];
    host.channelFacts = () => ({ s1: { model: 'claude-opus-5-5', context: { used: 45000, limit: 0 }, tokens: 1200, cost: 0.5 }, s2: { tokens: 0, cost: null } });
    await server.setEnabled(true); const token = await paired(server);
    const list = await (await read(server, token, '/api/channels')).json() as { sessionId: string; directory?: string; model?: string }[];
    // A watch-only phone is told the folder's last part, not where it is on this computer; one that may start and stop agents gets the whole folder.
    expect(list[0]).toMatchObject({ sessionId: 's1', folder: 'app', model: 'claude-opus-5-5' }); expect(list[0]).not.toHaveProperty('directory'); expect(JSON.stringify(list)).not.toContain('/work/app'); expect(list[1]).not.toHaveProperty('directory'); expect(list[1]).not.toHaveProperty('model');
    server.setCanRun(server.status().devices[0].id, true);
    const run = await (await read(server, token, '/api/channels')).json() as { sessionId: string; directory?: string; folder?: string }[];
    expect(run[0]).toMatchObject({ sessionId: 's1', directory: '/work/app' }); expect(run[0]).not.toHaveProperty('folder');
    server.setCanRun(server.status().devices[0].id, false);
    const opened = await new Promise<string>((resolve) => { const request = http.get({ host: '127.0.0.1', port: server.address!, path: '/api/stream', headers: { Authorization: `Bearer ${token}` } }, (response) => { let text = ''; response.on('data', (chunk: Buffer) => { text += chunk.toString(); if (text.includes('event: channels') && text.includes('\n\n', text.indexOf('event: channels'))) { request.destroy(); resolve(text); } }); }); });
    expect(opened).toContain('"folder":"app"'); expect(opened).not.toContain('/work/app');
    // Any paired phone reads the facts; a Claude window is never guessed (limit 0 stays 0).
    expect(await (await read(server, token, '/api/channel-usage')).json()).toEqual({ s1: { model: 'claude-opus-5-5', context: { used: 45000, limit: 0 }, tokens: 1200, cost: 0.5 }, s2: { tokens: 0, cost: null } });
    expect((await fetch(base(server) + '/api/channel-usage')).status).toBe(401);
    delete host.channelFacts; expect((await read(server, token, '/api/channel-usage')).status).toBe(409);
  });

  it('gives the 7, 14 and 30 day windows to any paired phone, and refuses any other length', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host; const asked: number[] = [];
    host.usagePeriod = (days) => { asked.push(days); return { days, tokens: { claude: 10, codex: 5 }, cost: 1, sessions: 0, overContext: 0, rows: [], more: 0 }; };
    await server.setEnabled(true); const token = await paired(server);
    for (const days of [7, 14, 30]) expect(await (await read(server, token, `/api/usage-period?days=${days}`)).json()).toMatchObject({ days });
    for (const bad of ['', '1', '8', '31', '7.5', '-7', 'x', '7;8']) expect((await read(server, token, `/api/usage-period?days=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    expect(asked).toEqual([7, 14, 30]); expect((await fetch(base(server) + '/api/usage-period?days=7')).status).toBe(401);
  });

  describe('tasks', () => {
    async function board() {
      const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host; const calls: unknown[] = [];
      host.tasks = () => [{ id: TASK, title: 'Fix login', details: 'Look at the form.', directory: '/work/app', sessionId: SESSION, scope: ['src/**'], status: 'active', notes: 'Careful', verificationId: null, createdAt: '2026-11-01T10:00:00.000Z', sentAt: '2026-11-02T10:00:00.000Z', outcome: 'blocked', outcomeNote: 'Which file?', pullRequest: 'https://github.com/o/r/pull/3' }];
      host.sessions = () => [{ id: SESSION, title: 'One', engine: 'claude' }, { id: 'seat', title: 'Seat', engine: 'codex', chat: true, seatedAt: SESSION }];
      host.projects = () => [{ directory: '/work/app', name: 'app', open: true }];
      host.taskSave = async (save) => { calls.push(['save', save]); }; host.taskSend = async (id) => { calls.push(['send', id]); }; host.taskRemove = async (id) => { calls.push(['remove', id]); };
      host.taskDetail = async () => ({ branch: 'feat/login', head: 'abc1234' });
      await server.setEnabled(true); return { server, host, calls, token: await paired(server) };
    }
    it('lists every field a task has, the whole folder only for a phone that may start agents, and its branch when asked', async () => {
      const { server, token } = await board();
      const [watch] = await (await read(server, token, '/api/tasks')).json() as Record<string, unknown>[];
      expect(watch).toMatchObject({ details: 'Look at the form.', notes: 'Careful', blocked: 'Which file?', pullRequest: 'https://github.com/o/r/pull/3', folder: 'app' }); expect(watch).not.toHaveProperty('directory');
      server.setCanRun(server.status().devices[0].id, true);
      expect(((await (await read(server, token, '/api/tasks')).json()) as Record<string, unknown>[])[0]).toMatchObject({ directory: '/work/app' });
      expect(await (await read(server, token, `/api/task-detail?id=${TASK}`)).json()).toEqual({ branch: 'feat/login', head: 'abc1234' });
      expect((await read(server, token, '/api/task-detail?id=nope')).status).toBe(400); expect((await read(server, token, `/api/task-detail?id=${SESSION}`)).status).toBe(400);
    });
    it('reads a task\'s branch once for a few seconds however often it is asked, and only two tasks at a time', async () => {
      const { server, host, token } = await board(); let reads = 0; const open: (() => void)[] = [];
      host.taskDetail = () => { reads++; return new Promise((resolve) => open.push(() => resolve({ branch: 'main', head: 'abc' }))); };
      const OTHER = '22222222-2222-4222-8222-222222222222'; const third = '33333333-3333-4333-8333-333333333333'; const tasks = host.tasks!(); host.tasks = () => [...tasks, { ...tasks[0], id: OTHER }, { ...tasks[0], id: third }];
      const asked = [1, 2, 3].map(() => read(server, token, `/api/task-detail?id=${TASK}`)); await new Promise((resolve) => setTimeout(resolve, 100)); expect(reads).toBe(1);
      const other = read(server, token, `/api/task-detail?id=${OTHER}`); await new Promise((resolve) => setTimeout(resolve, 100)); expect(reads).toBe(2);
      expect((await read(server, token, `/api/task-detail?id=${third}`)).status).toBe(429); expect(reads).toBe(2);
      open.forEach((release) => release()); for (const response of await Promise.all([...asked, other])) expect(response.status).toBe(200);
      expect((await read(server, token, `/api/task-detail?id=${TASK}`)).status).toBe(200); expect(reads).toBe(2);
    });
    it('refuses a watch-only phone and a linked computer everything that changes a task, before and after the body, and saves nothing', async () => {
      const { server, calls, token } = await board(); const linked = await computer(server);
      const save = { title: 'New', directory: '/work/app', sessionId: null };
      for (const [path, body] of [['/api/task-save', save], ['/api/task-send', { id: TASK }], ['/api/task-remove', { id: TASK }]] as const) {
        const refused = await call(server, token, path, body); expect(refused.status, path).toBe(403); expect((await refused.json() as { error: string }).error).toMatch(/Can start and stop agents/);
        expect((await call(server, linked, path, body)).status, `${path} (linked)`).toBe(403);
      }
      // Allowed while the request arrives, taken away before it is read in full.
      server.setCanRun(server.status().devices[0].id, true);
      const slow = http.request({ host: '127.0.0.1', port: server.address!, path: '/api/task-remove', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }); const done = new Promise<number>((resolve) => slow.on('response', (response) => { response.resume(); resolve(response.statusCode!); }));
      const json = JSON.stringify({ id: TASK }); slow.write(json.slice(0, 5)); await new Promise((resolve) => setTimeout(resolve, 50)); server.setCanRun(server.status().devices[0].id, false); slow.end(json.slice(5));
      expect(await done).toBe(403); expect(calls).toEqual([]);
    });
    it('saves, sends and removes for a phone that may start agents, taking a folder only from the computer\'s projects and a channel only from its own', async () => {
      const { server, calls, token } = await board(); server.setCanRun(server.status().devices[0].id, true);
      expect((await call(server, token, '/api/task-save', { title: 'New', details: 'Do it', directory: '/work/app', sessionId: SESSION })).status).toBe(200);
      expect((await call(server, token, '/api/task-save', { id: TASK, title: 'Edited', notes: 'n', directory: '/work/app', sessionId: null })).status).toBe(200);
      // A task a channel is working on is not typed in a second time (the window offers Send only for To do, Review, and a stopped or failed one): refused with nothing sent, as it is for done.
      const host = (server as unknown as { host: RemoteHost }).host; const tasks = host.tasks!(); const sendable = (status: 'queued' | 'active' | 'review' | 'done', outcome?: 'stopped' | 'failed' | 'finished') => { host.tasks = () => [{ ...tasks[0], status, ...(outcome ? { outcome } : {}) }]; return call(server, token, '/api/task-send', { id: TASK }); };
      for (const [status, outcome] of [['active', undefined], ['active', 'finished'], ['done', undefined]] as const) { const refused = await sendable(status, outcome); expect([status, outcome, refused.status]).toEqual([status, outcome, 409]); expect((await refused.json() as { error: string }).error).toMatch(/already with its channel or done/); }
      expect(calls.filter((item) => (item as unknown[])[0] === 'send')).toEqual([]);
      for (const [status, outcome] of [['queued', undefined], ['review', undefined], ['active', 'stopped'], ['active', 'failed']] as const) expect([status, outcome, (await sendable(status, outcome)).status]).toEqual([status, outcome, 200]);
      calls.splice(calls.findIndex((item) => (item as unknown[])[0] === 'send'), 4); host.tasks = () => tasks.map((task) => ({ ...task, status: 'queued' as const }));
      expect((await call(server, token, '/api/task-send', { id: TASK })).status).toBe(200); expect((await call(server, token, '/api/task-remove', { id: TASK })).status).toBe(200);
      expect(calls).toEqual([['save', { title: 'New', details: 'Do it', directory: '/work/app', sessionId: SESSION }], ['save', { id: TASK, title: 'Edited', notes: 'n', directory: '/work/app', sessionId: null }], ['send', TASK], ['remove', TASK]]);
      const before = calls.length;
      // A folder the computer does not list, a relative or ".." one, an unknown channel, a Round Table seat, an unknown task, and bad text.
      for (const bad of [{ directory: '/etc' }, { directory: '../work/app' }, { directory: 'work/app' }, { directory: '/work/app/../../etc' }, { directory: '/work/app\0' }, { sessionId: 'elsewhere' }, { sessionId: 'seat' }, { id: '3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f' }, { title: '   ' }, { title: 'x'.repeat(151) }, { details: 'x'.repeat(2001) }, { notes: 'x'.repeat(2001) }, { status: 'done' }, { scope: ['**'] }, { verificationId: SESSION }])
        expect((await call(server, token, '/api/task-save', { title: 'T', directory: '/work/app', sessionId: null, ...bad })).status, JSON.stringify(bad)).toBe(400);
      for (const path of ['/api/task-send', '/api/task-remove']) for (const bad of [{ id: '3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f' }, { id: 'x' }, {}, { id: TASK, extra: 1 }]) expect((await call(server, token, path, bad)).status, `${path} ${JSON.stringify(bad)}`).toBe(400);
      expect(calls).toHaveLength(before);
      // The computer says why it could not send (a stopped channel, a Round Table), and the phone shows that.
      (server as unknown as { host: RemoteHost }).host.taskSend = async () => { throw new HubError('TASK_CHANNEL', 'Start that channel first, then send the task.'); };
      expect(await (await call(server, token, '/api/task-send', { id: TASK })).json()).toEqual({ error: 'Start that channel first, then send the task.' });
    });
  });

  it('closes a channel and duplicates one through the routes the computer already has, for a phone that may start agents', async () => {
    const { server } = await remote(); const host = (server as unknown as { host: RemoteHost }).host; const controls: unknown[] = []; const adds: unknown[][] = [];
    host.control = async (sessionId, control) => { controls.push([sessionId, control]); }; host.add = async (...args) => { adds.push(args); };
    await server.setEnabled(true); const token = await paired(server);
    expect((await call(server, token, '/api/control', { sessionId: 's1', control: 'close' })).status).toBe(403); expect((await call(server, token, '/api/channel-add', { engine: 'claude', like: 's1' })).status).toBe(403);
    server.setCanRun(server.status().devices[0].id, true);
    expect((await call(server, token, '/api/control', { sessionId: 's1', control: 'close' })).status).toBe(200); expect(controls).toEqual([['s1', 'close']]);
    expect((await call(server, token, '/api/channel-add', { engine: 'claude', chat: true, like: 's1' })).status).toBe(200); expect(adds).toEqual([['claude', true, 's1', undefined, undefined]]);
    expect((await call(server, token, '/api/channel-add', { engine: 'claude', like: 'not-a-channel' })).status).toBe(400);
    // The computer keeps at least one channel: its window says so, and the phone shows it.
    host.control = async () => { throw new HubError('REMOTE_CONTROL', 'This is the only channel on this computer, so it was stopped but not closed.'); };
    expect(await (await call(server, token, '/api/control', { sessionId: 's1', control: 'close' })).json()).toEqual({ error: 'This is the only channel on this computer, so it was stopped but not closed.' });
  });
});

describe('the repository, checks and backups routes', () => {
  /** The route hands each request to the host's `work` with the device that asked: what it does with it is remote-work.test.ts. */
  async function workRemote(answer: (family: string, who: { device: string; canRun: boolean }, body: unknown) => unknown = () => ({ ok: true })) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const calls: { family: string; who: { device: string; canRun: boolean }; body: unknown }[] = [];
    const host: RemoteHost = { sessions: () => [], running: () => [], write: () => {}, work: async (family, who, body) => { calls.push({ family, who, body }); return answer(family, who, body); } };
    const server = new RemoteServer(root, host, 0); cleanup.push(() => server.stop()); await server.setEnabled(true);
    return { server, calls };
  }
  const send = (server: RemoteServer, token: string, route: string, body: unknown) => fetch(base(server) + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ROUTES = [['/api/repository', 'repository'], ['/api/checks', 'checks'], ['/api/backups', 'backups']] as const;
  it('hands a request to the computer for a device that may start agents, with the device’s id', async () => {
    const { server, calls } = await workRemote(); const token = await runner(server); const id = server.status().devices[0].id;
    for (const [route, family] of ROUTES) { const response = await send(server, token, route, { action: 'list' }); expect(response.status, route).toBe(200); expect(await response.json()).toEqual({ ok: true }); expect(calls.at(-1)).toEqual({ family, who: { device: id, canRun: true }, body: { action: 'list' } }); }
    // A linked computer's key may start agents as well.
    const linked = await computer(server); expect((await send(server, linked, '/api/repository', { action: 'log', directory: '/p' })).status).toBe(200);
  });
  it('refuses a watch-only phone with 403 before the computer is asked, for reading as for changing', async () => {
    const { server, calls } = await workRemote(); const token = await paired(server);
    for (const [route] of ROUTES) { const response = await send(server, token, route, { action: 'list' }); expect(response.status, route).toBe(403); expect((await response.json() as { error: string }).error).toMatch(/Can start and stop agents/); }
    expect(calls).toEqual([]);
  });
  it('takes the right back at once: a phone changed to watch-only gets 403 on its next request', async () => {
    const { server, calls } = await workRemote(); const token = await runner(server); const id = server.status().devices[0].id;
    expect((await send(server, token, '/api/checks', { action: 'list' })).status).toBe(200); server.setCanRun(id, false);
    expect((await send(server, token, '/api/checks', { action: 'list' })).status).toBe(403); expect(calls).toHaveLength(1);
  });
  it('refuses a key it does not know, and answers an older host that has no such routes as unavailable', async () => {
    const { server } = await workRemote(); expect((await send(server, 'nope', '/api/repository', { action: 'list' })).status).toBe(401);
    const old = await remote(); await old.server.setEnabled(true); const token = await runner(old.server);
    expect((await send(old.server, token, '/api/repository', { action: 'status', directory: '/p' })).status).toBe(409);
  });
  it('words the computer’s refusals: a wrong request is 400, a refused watcher 403, anything else 409, each with its code', async () => {
    const { HubError: Refusal } = await import('../cli/engine-adapter'); let code = 'FOLDER_REFUSED';
    const { server } = await workRemote(() => { throw new Refusal(code, 'Words for a person.'); }); const token = await runner(server);
    for (const [expected, name] of [[400, 'FOLDER_REFUSED'], [400, 'INVALID_REQUEST'], [403, 'REMOTE_REFUSED'], [409, 'DELIVERY_STALE'], [409, 'CONFIRM_UNKNOWN']] as const) {
      code = name; const response = await send(server, token, '/api/repository', { action: 'status', directory: '/p' }); expect(response.status, name).toBe(expected); expect(await response.json()).toEqual({ error: 'Words for a person.', code: name });
    }
  });
  it('does not show a host’s own error text to the device', async () => {
    const { server } = await workRemote(() => { throw new Error('ENOENT: C:\\Users\\someone\\secret'); }); const token = await runner(server);
    const response = await send(server, token, '/api/repository', { action: 'status', directory: '/p' }); expect(response.status).toBe(409); expect(JSON.stringify(await response.json())).not.toContain('someone');
  });
  it('takes only POST, and refuses an oversized body', async () => {
    const { server } = await workRemote(); const token = await runner(server);
    expect((await fetch(base(server) + '/api/repository', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);
    expect((await send(server, token, '/api/repository', { action: 'ship-ask', body: 'x'.repeat(70 * 1024) })).status).toBe(413);
  });
});
