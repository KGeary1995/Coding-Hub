import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WEBHOOK_BODY, type WebhookVerdict } from './webhook';

/**
 * Bot webhooks on this computer only (docs/bots.md, section 5.3): `POST /api/bot-hook/<routine id>` on 127.0.0.1:47824,
 * whether Phone access is on or not (with it on, the phone server takes the same path over Tailscale as well). The same
 * check as the phone server's route (BotService.webhook: HMAC, rate limit, duplicates); nothing else is served, and it
 * never goes through Tailscale (it is not what `tailscale serve` points at) nor Funnel.
 */
export type HookCheck = (routineId: string, timestamp: string | undefined, signature: string | undefined, body: Buffer) => WebhookVerdict;
const ROUTE = /^\/api\/bot-hook\/([0-9a-f-]{36})$/;
/** Loopback as the socket reports it: IPv4, IPv6, or IPv4 inside IPv6. */
export const loopback = (address: string | undefined) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';

export class LocalHookServer {
  private server: http.Server | null = null; private starting: Promise<void> | null = null;
  /** Why it is not listening when it should be (the port taken), or null. */
  error: string | null = null;
  constructor(private check: HookCheck, private port: number) {}
  /** The address a local program posts to, while it listens. */
  get url() { const address = this.server?.address() as AddressInfo | null | undefined; return address ? `http://127.0.0.1:${address.port}` : null; }

  /** Listens when some routine takes webhooks, and stops when none does. */
  async want(on: boolean) { if (on) await this.start(); else await this.stop(); }
  async start() {
    while (this.starting) await this.starting.catch(() => {});
    if (this.server) return;
    this.starting = this.listen().finally(() => { this.starting = null; }); return this.starting;
  }
  async stop() {
    await this.starting?.catch(() => {}); const server = this.server; this.server = null; this.error = null;
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }

  private async listen() {
    const server = http.createServer((request, response) => void this.handle(request, response).catch(() => { if (!response.headersSent) this.send(response, 500, { error: 'Not accepted.' }); else response.destroy(); }));
    // It listens on 127.0.0.1 only; a connection from anywhere else is still cut before a byte is read.
    server.on('connection', (socket) => { if (!loopback(socket.remoteAddress)) socket.destroy(); });
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(this.port, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
      this.server = server; this.error = null;
    } catch (error) { this.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${this.port} on this computer is in use by another program, so webhooks are taken only through Phone access.` : 'Webhooks could not listen on this computer.'; }
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    if (!loopback(request.socket.remoteAddress)) { request.socket.destroy(); return; }
    // Named as this computer only: a page that renamed itself to 127.0.0.1 (DNS rebinding) is turned away by its Host.
    const host = (request.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return this.send(response, 421, { error: 'Unknown host.' });
    if (request.headers['tailscale-funnel-request'] !== undefined) return this.send(response, 403, { error: 'Webhooks are not available through Tailscale Funnel.' });
    // A program posts a webhook; a browser page would send its Origin, and is refused.
    if (request.headers.origin !== undefined) return this.send(response, 403, { error: 'Cross-site request refused.' });
    const hook = request.method === 'POST' ? (request.url ?? '').split('?')[0].match(ROUTE) : null;
    if (!hook) return this.send(response, 404, { error: 'Not found.' });
    const body = await this.raw(request).catch(() => null); if (!body) return this.send(response, 413, { error: 'The body is larger than 64 KB.' });
    const header = (name: string) => { const value = request.headers[name]; return typeof value === 'string' ? value : undefined; };
    const verdict = this.check(hook[1], header('x-trace-timestamp'), header('x-trace-signature'), body);
    return verdict.status === 200 ? this.send(response, 200, { ok: true, duplicate: verdict.duplicate }) : this.send(response, verdict.status, { error: verdict.status === 429 ? 'Too many requests.' : 'Not accepted.' });
  }
  /** The body's bytes as sent (the signature is over them); past 64 KB the rest is drained and refused. */
  private raw(request: http.IncomingMessage) {
    return new Promise<Buffer>((resolve, reject) => {
      let size = 0; const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= WEBHOOK_BODY) return void chunks.push(chunk); chunks.length = 0; reject(new Error('large')); if (size > WEBHOOK_BODY * 16) request.destroy(); });
      request.on('end', () => { if (size <= WEBHOOK_BODY) resolve(Buffer.concat(chunks)); });
      request.on('error', reject);
    });
  }
  private send(response: http.ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); response.end(JSON.stringify(body));
  }
}
