import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { discordProblem, MAX_WEBHOOK_URL, webhookShape, type WebhookPayload } from '../../../shared/bot-webhook';
import { HubError } from '../cli/engine-adapter';
import type { SecretCipher } from '../remote/screen-sharing';
import { load, save } from '../workbench/local-store';
import { sign } from './webhook';

/**
 * Outgoing webhooks (docs/bots.md, section 17): where a bot's results may go, the signing secrets (encrypted by the
 * system, as screen-sharing passwords are), and the request itself: signed as incoming webhooks are (`sign`, webhook.ts),
 * 10 s a try, 3 tries, no redirect followed, the answer's body never read, and every address the name resolves to checked
 * before the connection, which then goes to the address checked (so a name cannot change its answer in between).
 */
const subnets = (list: [string, number, 'ipv4' | 'ipv6'][]) => { const blocks = new net.BlockList(); for (const [address, prefix, type] of list) blocks.addSubnet(address, prefix, type); return blocks; };
/**
 * Never: unspecified, link-local (cloud metadata at 169.254.169.254 among them), multicast, reserved; and IPv6 that is
 * not what it seems or reaches IPv4 through a gateway or tunnel: IPv4-compatible (::a.b.c.d, ::7f00:1), IPv4-translated
 * (::ffff:0:a.b.c.d), NAT64 (64:ff9b::/96, 64:ff9b:1::/48), Teredo (2001::/32) and site-local (fec0::/10). An
 * IPv4-mapped one (::ffff:a.b.c.d) is judged as its IPv4, and 6to4 (2002::/16) as the IPv4 inside it (addressKind).
 */
const BLOCKED = subnets([['0.0.0.0', 8, 'ipv4'], ['169.254.0.0', 16, 'ipv4'], ['224.0.0.0', 4, 'ipv4'], ['240.0.0.0', 4, 'ipv4'], ['::', 96, 'ipv6'], ['::ffff:0:0:0', 96, 'ipv6'], ['fe80::', 10, 'ipv6'], ['fec0::', 10, 'ipv6'], ['ff00::', 8, 'ipv6'], ['64:ff9b::', 96, 'ipv6'], ['64:ff9b:1::', 48, 'ipv6'], ['2001::', 32, 'ipv6']]);
const LOOPBACK = subnets([['127.0.0.0', 8, 'ipv4'], ['::1', 128, 'ipv6']]);
/** Tailscale's addresses: the CGNAT range it gives devices, and its IPv6 prefix. */
const TAILSCALE = subnets([['100.64.0.0', 10, 'ipv4'], ['fd7a:115c:a1e0::', 48, 'ipv6']]);
const LOCAL = subnets([['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['198.18.0.0', 15, 'ipv4'], ['fc00::', 7, 'ipv6']]);
export type AddressKind = 'loopback' | 'tailscale' | 'local' | 'public' | 'blocked';
/** An IPv6 address's eight 16-bit groups, however it is written (`::` and a dotted IPv4 tail expanded), or null. */
function groups(ip: string): number[] | null {
  let text = ip; const tail = text.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) { const parts = tail[1].split('.').map(Number); if (parts.some((part) => part > 255)) return null; text = `${text.slice(0, -tail[1].length)}${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`; }
  const [head, rest] = text.split('::'); if (text.split('::').length > 2) return null;
  const left = head ? head.split(':') : []; const right = rest !== undefined && rest ? rest.split(':') : [];
  const missing = 8 - left.length - right.length; if (rest === undefined ? missing !== 0 : missing < 1) return null;
  const all = [...left, ...Array(rest === undefined ? 0 : missing).fill('0'), ...right].map((part) => /^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : NaN);
  return all.length === 8 && all.every((value) => Number.isFinite(value)) ? all : null;
}
const dottedOf = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
/** What an IP address is: an IPv4-mapped IPv6 one as its IPv4, a 6to4 one as the IPv4 inside it (public, or never); anything that is not an IP is blocked. */
export function addressKind(address: string): AddressKind {
  let ip = address.replace(/^\[|\]$/g, '').toLowerCase().replace(/%.*$/, '');
  if (net.isIP(ip) === 6) {
    const parts = groups(ip); if (!parts) return 'blocked';
    if (parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff) ip = dottedOf(parts[6], parts[7]);
    else if (parts[0] === 0x2002) { const inner = addressKind(dottedOf(parts[1], parts[2])); return inner === 'public' ? 'public' : 'blocked'; }
    else ip = parts.map((part) => part.toString(16)).join(':');
  }
  const type = net.isIP(ip); if (!type) return 'blocked'; const family = type === 4 ? 'ipv4' : 'ipv6';
  // ::1 sits inside ::/96 (IPv4-compatible), so loopback is read first.
  return LOOPBACK.check(ip, family) ? 'loopback' : BLOCKED.check(ip, family) ? 'blocked' : TAILSCALE.check(ip, family) ? 'tailscale' : LOCAL.check(ip, family) ? 'local' : 'public';
}
/** Why an address may not be sent to (the protocol and the person's Allow a local network address), or null. */
export function addressProblem(kind: AddressKind, protocol: string, local: boolean): string | null {
  if (kind === 'blocked') return 'Trace does not send to that address (it is unspecified, link-local, multicast or reserved).';
  if (kind === 'local' && !local) return 'That address is on your local network. Tick Allow a local network address to send there.';
  if (protocol === 'http:' && kind !== 'loopback' && kind !== 'tailscale') return 'Use https: http is only for this computer (localhost, 127.0.0.1) or a Tailscale address.';
  return null;
}
const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, '');
/**
 * An address as it is saved: http or https, no user name or password in it, and an IP written in it allowed. A name is
 * checked once it is resolved, at each send; over http only `localhost` and Tailscale's `*.ts.net` names can pass that.
 */
export function checkUrl(value: string, local: boolean): URL {
  let url: URL; try { url = new URL(value.trim()); } catch { throw new HubError('WEBHOOK_ADDRESS', 'Write the whole address, such as https://example.com/trace.'); }
  if (value.trim().length > MAX_WEBHOOK_URL) throw new HubError('WEBHOOK_ADDRESS', `The address is longer than ${MAX_WEBHOOK_URL.toLocaleString('en')} characters.`);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new HubError('WEBHOOK_ADDRESS', 'Use an https address.');
  if (url.username || url.password) throw new HubError('WEBHOOK_ADDRESS', 'Leave the user name and password out of the address.');
  if (!url.hostname) throw new HubError('WEBHOOK_ADDRESS', 'The address has no host.');
  const discord = discordProblem(url); if (discord) throw new HubError('WEBHOOK_ADDRESS', discord);
  const host = bare(url.hostname);
  if (net.isIP(host)) { const problem = addressProblem(addressKind(host), url.protocol, local); if (problem) throw new HubError('WEBHOOK_ADDRESS', problem); }
  else if (url.protocol === 'http:' && host !== 'localhost' && !host.endsWith('.ts.net')) throw new HubError('WEBHOOK_ADDRESS', 'Use https: http is only for this computer (localhost, 127.0.0.1) or a Tailscale address.');
  return url;
}
export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const systemLookup: Lookup = (host) => dns.promises.lookup(host, { all: true, verbatim: true });
/** This computer's tailnet (tailscale.ts `tailnetAddresses`), or null when it cannot be read. */
export type Tailnet = () => Promise<readonly string[] | null>;
/**
 * Every address the host resolves to must be allowed (one bad answer refuses it), and these are the only ones connected
 * to, in the order the system gave them (sendWebhook tries the next when one cannot be reached). Over http a
 * Tailscale address (100.64.0.0/10 is shared CGNAT space, which other networks use too) must also be a device in this
 * computer's tailnet; when that cannot be read, https is needed.
 */
export async function resolveAddresses(url: URL, local: boolean, lookup: Lookup = systemLookup, tailnet?: Tailnet): Promise<{ address: string; family: number }[]> {
  const host = bare(url.hostname); const found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host); if (!found.length) throw new Error('ENOTFOUND');
  let members: readonly string[] | null | undefined;
  for (const item of found) {
    const kind = addressKind(item.address); const problem = addressProblem(kind, url.protocol, local); const named = net.isIP(host) ? '' : `${host} is at ${item.address}. `;
    if (problem) throw new HubError('WEBHOOK_ADDRESS', `${named}${problem}`);
    if (url.protocol === 'http:' && kind === 'tailscale') {
      if (members === undefined) members = tailnet ? await tailnet().catch(() => null) : null;
      if (!members?.includes(item.address.toLowerCase())) throw new HubError('WEBHOOK_ADDRESS', `${named}${members ? 'That address is not a device in this computer’s tailnet' : 'Trace could not read this computer’s tailnet from Tailscale'}, so use https.`);
    }
  }
  return found;
}

/** Discord takes at most 2,000 characters a message. */
const DISCORD_MAX = 2000;
/**
 * Slack's control characters escaped as Slack asks (`&amp;`, `&lt;`, `&gt;`), so no `<!channel>`, `<@U…>` or `<url|label>`
 * in a bot's words or a run's outside text can ping anyone or make a link.
 */
const slackEscaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/**
 * The body for an address: Slack `{ text }` (escaped), Discord `{ content }` with no mention allowed to ping
 * (`allowed_mentions`), each "<bot> · <routine>: <text>" (the text masked and labelled as for any address); else Trace's own JSON.
 */
export function bodyFor(url: string, payload: WebhookPayload): string {
  const shape = webhookShape(url); if (shape === 'trace') return JSON.stringify(payload);
  const line = `${payload.bot.name} · ${payload.routine.name}: ${payload.text}`;
  return JSON.stringify(shape === 'slack' ? { text: slackEscaped(line) } : { content: line.length > DISCORD_MAX ? `${line.slice(0, DISCORD_MAX - 1)}…` : line, allowed_mentions: { parse: [] } });
}

export type SendResult = { ok: true; status: number; tries: number } | { ok: false; error: string; tries: number; status?: number };
export interface SendOptions { lookup?: Lookup; timeoutMs?: number; tries?: number; backoff?: readonly number[]; now?: () => number; tailnet?: Tailnet }
export const SEND_TIMEOUT_MS = 10_000; export const SEND_TRIES = 3; export const SEND_BACKOFF: readonly number[] = [1_000, 4_000];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One POST to a checked address; its status, or why there was none. `unreached`: the connection itself failed (nothing was
 * sent there), so the next checked address may be tried. The body of the answer is never read.
 */
function attempt(url: URL, to: { address: string; family: number }, headers: Record<string, string>, body: string, timeoutMs: number): Promise<{ status?: number; error?: string; unreached?: boolean }> {
  return new Promise((resolve) => {
    let settled = false; const done = (value: { status?: number; error?: string; unreached?: boolean }) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
    const host = bare(url.hostname); const client = url.protocol === 'https:' ? https : http;
    const request = client.request({ protocol: url.protocol, hostname: host, port: url.port || undefined, path: `${url.pathname}${url.search}`, method: 'POST', headers, agent: false, ...(net.isIP(host) ? {} : { servername: host }),
      lookup: ((_name: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => options?.all ? callback(null, [to]) : callback(null, to.address, to.family)) as never });
    // A connection that is never made (an address that does not answer at all, as an unused loopback address on a Mac does)
    // is unreached, so the next checked address is tried; one made and then silent is a slow receiver, tried again later.
    let connected = false; request.on('socket', (socket) => { if (!socket.connecting) connected = true; else socket.once('connect', () => { connected = true; }); });
    const timer = setTimeout(() => { request.destroy(); done({ unreached: !connected, error: connected ? `it did not answer within ${timeoutMs / 1000} seconds` : `nothing answered at that address within ${timeoutMs / 1000} seconds` }); }, timeoutMs);
    request.on('response', (response) => { response.destroy(); done({ status: response.statusCode ?? 0 }); });
    request.on('error', (error: NodeJS.ErrnoException) => done({ unreached: ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL'].includes(error.code ?? ''), error: error.code === 'ECONNREFUSED' ? 'nothing answered at that address' : error.code ? `the connection failed (${error.code})` : 'the connection failed' }));
    request.end(body);
  });
}
/**
 * Sends a payload to a destination, signed: `X-Trace-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">` and
 * `X-Trace-Timestamp` (Unix seconds, made again for each try), `X-Trace-Delivery` (the same for every try, so a receiver
 * can drop a repeat) and `X-Trace-Event`. A 2xx is sent; a 5xx, a 429, no answer or a failed connection is tried again
 * after 1 s and 4 s; anything else (a redirect included) is not.
 */
export async function sendWebhook(destination: { url: string; local: boolean }, payload: WebhookPayload, secret: string, options: SendOptions = {}): Promise<SendResult> {
  const tries = options.tries ?? SEND_TRIES; const backoff = options.backoff ?? SEND_BACKOFF; const now = options.now ?? Date.now;
  const body = bodyFor(destination.url, payload); const delivery = randomUUID(); let last: SendResult = { ok: false, error: 'it was not sent', tries: 0 };
  for (let attemptNo = 1; attemptNo <= tries; attemptNo++) {
    let url: URL; let addresses: { address: string; family: number }[];
    try { url = checkUrl(destination.url, destination.local); addresses = await resolveAddresses(url, destination.local, options.lookup, options.tailnet); }
    catch (error) { if (error instanceof HubError) return { ok: false, error: error.message, tries: attemptNo }; last = { ok: false, error: 'its name could not be found', tries: attemptNo }; if (attemptNo < tries) { await sleep(backoff[attemptNo - 1] ?? 0); continue; } return last; }
    const timestamp = String(Math.floor(now() / 1000));
    const headers = { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(body)), 'user-agent': 'Trace bots', 'x-trace-event': payload.type, 'x-trace-delivery': delivery, 'x-trace-timestamp': timestamp, 'x-trace-signature': sign(secret, timestamp, Buffer.from(body)) };
    // Each checked address in turn while the connection cannot be made (an IPv6 address on a network without IPv6, say); never one that was not checked.
    let answer: { status?: number; error?: string; unreached?: boolean } = { error: 'the connection failed' };
    for (const to of addresses) { answer = await attempt(url, to, headers, body, options.timeoutMs ?? SEND_TIMEOUT_MS); if (!answer.unreached) break; }
    if (answer.status && answer.status >= 200 && answer.status < 300) return { ok: true, status: answer.status, tries: attemptNo };
    const again = !answer.status || answer.status >= 500 || answer.status === 429;
    last = answer.status ? { ok: false, status: answer.status, tries: attemptNo, error: answer.status >= 300 && answer.status < 400 ? `it answered with a redirect (HTTP ${answer.status}); Trace does not follow redirects, so use the address it points to` : `it answered HTTP ${answer.status}` } : { ok: false, error: answer.error ?? 'the connection failed', tries: attemptNo };
    if (!again || attemptNo === tries) return last;
    await sleep(backoff[attemptNo - 1] ?? 0);
  }
  return last;
}

const SECRETS = 'bot-send-secrets.json';
const secretsSchema = z.object({ secrets: z.record(z.uuid(), z.string().min(1).max(16384)), urls: z.record(z.uuid(), z.string().min(1).max(16384)).default({}) }).strict();
/**
 * Each destination's signing secret, only as the system encrypts it (DPAPI on Windows, the Keychain on a Mac: Electron's
 * safeStorage, as for screen-sharing passwords), in `bot-send-secrets.json`: never in bots.json or bots-extra.json, never
 * sent to the window after it is made, never in backups (their list leaves it out), sync or the phone's data.
 */
export class WebhookSecrets {
  constructor(private root: string, private cipher?: SecretCipher) {}
  private file() { return load(this.root, SECRETS, secretsSchema, { secrets: {}, urls: {} }); }
  private all() { return this.file().secrets; }
  private ready(): SecretCipher { if (!this.cipher?.available()) throw new HubError('WEBHOOK_SECRET', 'This computer cannot encrypt secrets (its keychain or credential store is not available), so Trace cannot keep a signing secret for a web address here.'); return this.cipher; }
  /** A new secret for a destination, replacing its old one; the only time it is given out. */
  create(id: string): string { const cipher = this.ready(); const secret = randomBytes(32).toString('base64url'); const file = this.file(); save(this.root, SECRETS, { ...file, secrets: { ...file.secrets, [id]: cipher.encrypt(secret) } }); return secret; }
  /** The secret a request is signed with, or null (none, or it cannot be decrypted here: make a new one). */
  secret(id: string): string | null { try { const sealed = this.all()[id]; return sealed && this.cipher?.available() ? this.cipher.decrypt(sealed) : null; } catch { return null; } }
  has(id: string): boolean { try { return id in this.all(); } catch { return false; } }
  /** A destination's address, encrypted as its secret is: an address can be a secret itself (Slack's, Discord's). */
  setUrl(id: string, url: string) { const cipher = this.ready(); const file = this.file(); save(this.root, SECRETS, { ...file, urls: { ...file.urls, [id]: cipher.encrypt(url) } }); }
  /** A destination's address, or null (none, or it cannot be decrypted here: replace it). */
  url(id: string): string | null { try { const sealed = this.file().urls[id]; return sealed && this.cipher?.available() ? this.cipher.decrypt(sealed) : null; } catch { return null; } }
  drop(ids: string[]) { try { const file = this.file(); if (!ids.some((id) => id in file.secrets || id in file.urls)) return; for (const id of ids) { delete file.secrets[id]; delete file.urls[id]; } save(this.root, SECRETS, file); } catch { /* A stray secret is never used. */ } }
}
