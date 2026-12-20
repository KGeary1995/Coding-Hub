import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalHookServer, loopback } from './local-hook';
import { sign, WebhookGate } from './webhook';

const ROUTINE = '44444444-4444-4444-8444-444444444444'; const SECRET = 's'.repeat(43);
const servers: LocalHookServer[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await server.stop(); });
/** A listener on a free port with the real gate: this routine's secret, nothing else. */
async function listening(port = 0) {
  const gate = new WebhookGate(); const fired: string[] = [];
  const server = new LocalHookServer((id, timestamp, signature, body) => { const verdict = gate.check(id, id === ROUTINE ? SECRET : null, timestamp, signature, body); if (verdict.status === 200 && !verdict.duplicate) fired.push(body.toString()); return verdict; }, port);
  servers.push(server); await server.want(true); return { server, fired };
}
/** A request as a program on this computer sends it (fetch would add no Origin either, but cannot set Host). */
function post(url: string, path: string, body: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = http.request(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (response) => { let text = ''; response.on('data', (chunk) => { text += chunk; }); response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text })); });
    request.on('error', reject); request.end(body);
  });
}
const signed = (body: string, secret = SECRET) => { const timestamp = String(Math.floor(Date.now() / 1000)); return { 'X-Trace-Timestamp': timestamp, 'X-Trace-Signature': sign(secret, timestamp, Buffer.from(body)) }; };

describe('webhooks on this computer', () => {
  it('listens on 127.0.0.1 only, and takes a signed webhook once', async () => {
    const { server, fired } = await listening();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(((server as unknown as { server: http.Server }).server.address() as AddressInfo).address).toBe('127.0.0.1');
    const body = '{"build":"failed"}'; const headers = signed(body);
    expect(await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, headers)).toEqual({ status: 200, body: '{"ok":true,"duplicate":false}' });
    expect(await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, headers)).toEqual({ status: 200, body: '{"ok":true,"duplicate":true}' });
    expect(fired).toEqual([body]);
  });

  it('answers a bad signature, an unknown routine and a stale time alike, and refuses browsers, other hosts, Funnel and other paths', async () => {
    const { server, fired } = await listening(); const body = 'hello';
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, signed(body, 'wrong'.repeat(9)))).status).toBe(401);
    expect((await post(server.url!, '/api/bot-hook/55555555-5555-4555-8555-555555555555', body, signed(body))).status).toBe(401);
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, { 'X-Trace-Timestamp': '1000', 'X-Trace-Signature': sign(SECRET, '1000', Buffer.from(body)) })).status).toBe(401);
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, { ...signed(body), Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, { ...signed(body), Host: 'evil.example' })).status).toBe(421);
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, body, { ...signed(body), 'Tailscale-Funnel-Request': '?1' })).status).toBe(403);
    expect((await post(server.url!, '/api/channels', body, signed(body))).status).toBe(404);
    expect((await post(server.url!, `/api/bot-hook/${ROUTINE}`, 'x'.repeat(65 * 1024))).status).toBe(413);
    expect(fired).toEqual([]);
  });

  it('keeps the rate limit: 30 a minute for one routine', async () => {
    const { server } = await listening(); const statuses: number[] = [];
    for (let index = 0; index < 31; index++) statuses.push((await post(server.url!, `/api/bot-hook/${ROUTINE}`, `n${index}`, signed(`n${index}`))).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true); expect(statuses[30]).toBe(429);
  });

  it('says when its port is taken, and stops when no routine takes webhooks', async () => {
    const { server } = await listening(); const port = Number(new URL(server.url!).port);
    const second = new LocalHookServer(() => ({ status: 401 }), port); servers.push(second); await second.want(true);
    expect(second.url).toBeNull(); expect(second.error).toMatch(new RegExp(`Port ${port} .* in use`));
    await server.want(false); expect(server.url).toBeNull();
    await second.want(true); expect(second.url).toBe(`http://127.0.0.1:${port}`); expect(second.error).toBeNull();
  });

  it('counts only loopback addresses as this computer', () => {
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(loopback(address)).toBe(true);
    for (const address of ['100.64.0.7', '192.168.1.5', '::ffff:10.0.0.2', undefined]) expect(loopback(address)).toBe(false);
  });
});
