import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebhookPayload } from '../../../shared/bot-webhook';
import { maskedUrl } from '../../../shared/bot-webhook';
import { webhookShape } from '../../../shared/bot-webhook';
import { addressKind, bodyFor, checkUrl, resolveAddresses, sendWebhook, WebhookSecrets } from './send';
import { signatureMatches } from './webhook';
import { allowed, withoutAddresses } from '../workbench/backups';

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); });
const payload: WebhookPayload = { type: 'run', bot: { id: 'b', name: 'Ops' }, routine: { id: 'r', name: 'Morning check' }, runId: 'x', result: 'done', at: '2026-12-09T12:00:00.000Z', text: 'Board is green.', untrusted: false };
/** A server on 127.0.0.1 answering each request with the next status (the last again when they run out); `hang` never answers. */
async function server(statuses: (number | 'hang')[], headers: Record<string, string> = {}) {
  const seen: { headers: http.IncomingHttpHeaders; body: string }[] = []; let at = 0;
  const listener = http.createServer((request, response) => {
    let body = ''; request.on('data', (chunk) => { body += chunk; }); request.on('end', () => {
      seen.push({ headers: request.headers, body }); const status = statuses[Math.min(at++, statuses.length - 1)];
      if (status === 'hang') return; response.writeHead(status, headers); response.end('a body Trace never reads');
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise((resolve) => { listener.closeAllConnections(); listener.close(resolve); }));
  return { url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/hook`, seen };
}
const quick = { backoff: [0, 0], timeoutMs: 300 };

describe('where a bot’s results may go', () => {
  it('knows this computer, Tailscale, the local network and addresses never sent to', () => {
    expect(['127.0.0.1', '127.9.9.9', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1'].map(addressKind)).toEqual(Array(6).fill('loopback'));
    expect(['100.64.0.1', '100.101.102.103', '100.127.255.254', 'fd7a:115c:a1e0::1'].map(addressKind)).toEqual(Array(4).fill('tailscale'));
    expect(['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.20', 'fd00::1', '::ffff:192.168.1.20', '::ffff:c0a8:114'].map(addressKind)).toEqual(Array(7).fill('local'));
    // Cloud metadata (169.254.169.254), unspecified, multicast, reserved, IPv6 link-local and IPv4 through a gateway: never.
    expect(['169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::', 'fe80::1', 'ff02::1', '64:ff9b::a00:5', '2002:c0a8:101::1', 'not-an-ip'].map(addressKind)).toEqual(Array(10).fill('blocked'));
    expect(['8.8.8.8', '100.128.0.1', '172.32.0.1', '2606:4700::1111'].map(addressKind)).toEqual(Array(4).fill('public'));
    // IPv6 that is not what it seems, or reaches IPv4 through a gateway or tunnel: IPv4-compatible, IPv4-translated, NAT64
    // (both prefixes), Teredo, site-local; an IPv4-mapped one written out in full is still its IPv4.
    expect(['::7f00:1', '::127.0.0.1', '::a00:5', '::ffff:0:7f00:1', '::ffff:0:10.0.0.5', '64:ff9b::7f00:1', '64:ff9b:1::a00:5', '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'fec0::1', 'fe80::1%eth0'].map(addressKind)).toEqual(Array(10).fill('blocked'));
    expect(['0:0:0:0:0:ffff:7f00:1', '0:0:0:0:0:ffff:c0a8:0114', '::ffff:8.8.8.8'].map(addressKind)).toEqual(['loopback', 'local', 'public']);
    // 6to4 as the IPv4 inside it: a public one is public; this computer, the local network or anything special, never.
    expect(['2002:0808:0808::1', '2002:7f00:0001::1', '2002:c0a8:0101::1', '2002:a9fe:a9fe::1', '2002:6440:0001::1'].map(addressKind)).toEqual(['public', 'blocked', 'blocked', 'blocked', 'blocked']);
  });

  it('takes https, http only to this computer or Tailscale, a local address only when allowed, and no sign-in in the address', () => {
    expect(checkUrl('https://example.com/hook?x=1', false).host).toBe('example.com');
    for (const ok of ['http://localhost:8080/x', 'http://127.0.0.1/x', 'http://[::1]:9/x', 'http://100.100.1.1/x', 'http://box.tail1234.ts.net/x']) expect(() => checkUrl(ok, false)).not.toThrow();
    expect(() => checkUrl('http://example.com/x', false)).toThrow(/Use https/); expect(() => checkUrl('http://100.128.0.1/x', false)).toThrow(/Use https/);
    expect(() => checkUrl('https://192.168.1.20/x', false)).toThrow(/Tick Allow a local network address/); expect(() => checkUrl('https://192.168.1.20/x', true)).not.toThrow();
    // A local address over http is refused even when allowed: http is for this computer and Tailscale only.
    expect(() => checkUrl('http://192.168.1.20/x', true)).toThrow(/Use https/);
    expect(() => checkUrl('https://169.254.169.254/latest', true)).toThrow(/does not send to that address/); expect(() => checkUrl('https://[::ffff:10.0.0.1]/', false)).toThrow(/local network/);
    expect(() => checkUrl('https://me:pw@example.com/', false)).toThrow(/user name and password/); expect(() => checkUrl('ftp://example.com/', false)).toThrow(/https/); expect(() => checkUrl('example.com', false)).toThrow(/whole address/);
  });

  it('checks every address a name resolves to, so a name cannot point at the local network', async () => {
    const lookup = (answers: string[]) => async () => answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    await expect(resolveAddresses(new URL('https://hook.example.com/'), false, lookup(['93.184.216.34']))).resolves.toEqual([{ address: '93.184.216.34', family: 4 }]);
    await expect(resolveAddresses(new URL('https://intranet.example.com/'), false, lookup(['10.0.0.5']))).rejects.toThrow(/intranet\.example\.com is at 10\.0\.0\.5\. That address is on your local network/);
    await expect(resolveAddresses(new URL('https://mixed.example.com/'), true, lookup(['93.184.216.34', '169.254.169.254']))).rejects.toThrow(/169\.254\.169\.254/);
    // A *.ts.net name over http must be a Tailscale address once resolved.
    await expect(resolveAddresses(new URL('http://box.tail1234.ts.net/'), false, lookup(['8.8.8.8']))).rejects.toThrow(/Use https/);
    await expect(resolveAddresses(new URL('http://box.tail1234.ts.net/'), false, lookup(['100.80.1.2']), async () => ['100.80.1.2'])).resolves.toMatchObject([{ address: '100.80.1.2' }]);
  });

  it('sends http to a Tailscale address only when it is a device in this computer’s tailnet, else needs https', async () => {
    const none = async () => [] as { address: string; family: number }[]; const mine = async () => ['100.101.1.2', 'fd7a:115c:a1e0::12'];
    await expect(resolveAddresses(new URL('http://100.101.1.2/x'), false, none, mine)).resolves.toMatchObject([{ address: '100.101.1.2' }]);
    await expect(resolveAddresses(new URL('http://[fd7a:115c:a1e0::12]/x'), false, none, mine)).resolves.toMatchObject([{ address: 'fd7a:115c:a1e0::12' }]);
    // 100.64.0.0/10 is shared address space: one not in the tailnet (another network's CGNAT) is refused over http.
    await expect(resolveAddresses(new URL('http://100.101.9.9/x'), false, none, mine)).rejects.toThrow(/not a device in this computer’s tailnet, so use https/);
    await expect(resolveAddresses(new URL('http://100.101.1.2/x'), false, none)).rejects.toThrow(/could not read this computer’s tailnet/);
    await expect(resolveAddresses(new URL('http://100.101.1.2/x'), false, none, async () => null)).rejects.toThrow(/could not read/);
    await expect(resolveAddresses(new URL('http://100.101.1.2/x'), false, none, async () => { throw new Error('no tailscale'); })).rejects.toThrow(/could not read/);
    // Over https it is any address in the range, as before.
    await expect(resolveAddresses(new URL('https://100.101.9.9/x'), false, none)).resolves.toMatchObject([{ address: '100.101.9.9' }]);
  });
});

describe('sending a bot’s results', () => {
  it('posts the JSON signed over "<timestamp>.<body>", with a delivery id, and ignores the answer’s body', async () => {
    const hook = await server([204]); const result = await sendWebhook({ url: hook.url, local: false }, payload, 'secret-1', { ...quick, now: () => 1_765_281_600_000 });
    expect(result).toEqual({ ok: true, status: 204, tries: 1 });
    const [request] = hook.seen; expect(JSON.parse(request.body)).toEqual(payload);
    expect(request.headers).toMatchObject({ 'content-type': 'application/json; charset=utf-8', 'x-trace-event': 'run', 'x-trace-timestamp': '1765281600', 'user-agent': 'Trace bots' });
    expect(request.headers['x-trace-delivery']).toMatch(/^[0-9a-f-]{36}$/);
    expect(signatureMatches('secret-1', '1765281600', Buffer.from(request.body), String(request.headers['x-trace-signature']))).toBe(true);
    expect(signatureMatches('another', '1765281600', Buffer.from(request.body), String(request.headers['x-trace-signature']))).toBe(false);
  });

  it('tries 3 times on a server error or no answer, the same delivery each time, and not again on a 4xx or a redirect', async () => {
    const flaky = await server([500, 503, 200]); expect(await sendWebhook({ url: flaky.url, local: false }, payload, 's', quick)).toEqual({ ok: true, status: 200, tries: 3 });
    expect(new Set(flaky.seen.map((item) => item.headers['x-trace-delivery'])).size).toBe(1);
    const down = await server([500]); expect(await sendWebhook({ url: down.url, local: false }, payload, 's', quick)).toEqual({ ok: false, status: 500, tries: 3, error: 'it answered HTTP 500' });
    const slow = await server(['hang']); expect(await sendWebhook({ url: slow.url, local: false }, payload, 's', { ...quick, timeoutMs: 150 })).toEqual({ ok: false, tries: 3, error: 'it did not answer within 0.15 seconds' });
    const gone = await server([404]); expect(await sendWebhook({ url: gone.url, local: false }, payload, 's', quick)).toMatchObject({ ok: false, status: 404, tries: 1 });
    // A redirect is not followed, wherever it points.
    const moved = await server([302], { location: 'http://169.254.169.254/latest/meta-data' }); const redirected = await sendWebhook({ url: moved.url, local: false }, payload, 's', quick);
    expect(redirected).toMatchObject({ ok: false, status: 302, tries: 1 }); expect(redirected.ok ? '' : redirected.error).toMatch(/does not follow redirects/); expect(moved.seen).toHaveLength(1);
    // Nothing listening, and an address refused before any connection.
    const closed = await server([200]); const port = new URL(closed.url).port; await cleanup.pop()!();
    expect(await sendWebhook({ url: `http://127.0.0.1:${port}/x`, local: false }, payload, 's', quick)).toMatchObject({ ok: false, tries: 3, error: 'nothing answered at that address' });
    expect(await sendWebhook({ url: 'https://10.0.0.5/x', local: false }, payload, 's', quick)).toMatchObject({ ok: false, tries: 1, error: expect.stringMatching(/local network/) });
  });

  it('says a Discord address that is not a webhook is not one, without sending', async () => {
    expect(await sendWebhook({ url: 'https://discord.com/channels/1/%E0%A4%A', local: false }, payload, 's', quick)).toEqual({ ok: false, tries: 1, error: 'That Discord address isn’t a webhook address. Copy the webhook’s address from the channel’s Integrations settings.' });
  });

  it('tries each checked address in turn when one cannot be reached, and no other', async () => {
    const hook = await server([200]); const port = new URL(hook.url).port; const tried: string[] = [];
    // The first answer cannot be reached (nothing listens on 127.0.0.2 here); the second is this server.
    const result = await sendWebhook({ url: `http://localhost:${port}/hook`, local: false }, payload, 's', { ...quick, lookup: async () => { tried.push('lookup'); return [{ address: '127.0.0.2', family: 4 }, { address: '127.0.0.1', family: 4 }]; } });
    expect(result).toMatchObject({ ok: true, tries: 1 }); expect(hook.seen).toHaveLength(1); expect(tried).toEqual(['lookup']);
    // One bad answer among them refuses the name before any connection.
    expect(await sendWebhook({ url: `https://multi.example.com/hook`, local: false }, payload, 's', { ...quick, lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }] })).toMatchObject({ ok: false, tries: 1, error: expect.stringMatching(/10\.0\.0\.5/) });
  });

  it('connects to the address it checked, not to what the name says later', async () => {
    const hook = await server([200]); const port = new URL(hook.url).port; let asked = 0;
    // localhost resolves (once per try) to this computer; the request goes to that address.
    const result = await sendWebhook({ url: `http://localhost:${port}/hook`, local: false }, payload, 's', { ...quick, lookup: async () => { asked++; return [{ address: '127.0.0.1', family: 4 }]; } });
    expect(result).toMatchObject({ ok: true }); expect(asked).toBe(1); expect(hook.seen[0].headers.host).toBe(`localhost:${port}`);
  });
});

describe('a web address as Trace shows it', () => {
  it('is its origin and a masked path, never the path or query', () => {
    expect(maskedUrl('https://hooks.slack.com/services/T1/B2/XYZ')).toBe('https://hooks.slack.com/…/•••'); expect(maskedUrl('https://discord.com/api/webhooks/1/abc')).toBe('https://discord.com/…/•••');
    expect(maskedUrl('https://example.com/?key=1')).toBe('https://example.com/…/•••'); expect(maskedUrl('https://example.com/')).toBe('https://example.com'); expect(maskedUrl('http://localhost:8080')).toBe('http://localhost:8080'); expect(maskedUrl('nonsense')).toBe('•••');
  });
});

describe('Slack and Discord', () => {
  it('get the text as their own message shape, masked and labelled, and Discord pings no one', () => {
    const outside = { ...payload, text: 'Deploy broke [redacted] (from a run that read outside text)', untrusted: true };
    expect(JSON.parse(bodyFor('https://hooks.slack.com/services/T1/B2/X', outside))).toEqual({ text: 'Ops · Morning check: Deploy broke [redacted] (from a run that read outside text)' });
    expect(JSON.parse(bodyFor('https://discord.com/api/webhooks/1/abc', outside))).toEqual({ content: 'Ops · Morning check: Deploy broke [redacted] (from a run that read outside text)', allowed_mentions: { parse: [] } });
    expect(JSON.parse(bodyFor('https://discord.com/api/webhooks/1/abc', { ...payload, text: 'x'.repeat(3000) })).content).toHaveLength(2000);
    // Slack's mentions and links are written as text, so outside words cannot ping the channel.
    expect(JSON.parse(bodyFor('https://hooks.slack.com/services/T1/B2/X', { ...payload, text: 'Hi <!channel> and <@U123> see <https://x.test|here> & more' })).text).toBe('Ops · Morning check: Hi &lt;!channel&gt; and &lt;@U123&gt; see &lt;https://x.test|here&gt; &amp; more');
    expect(JSON.parse(bodyFor('https://example.com/hook', payload))).toEqual(payload);
    // A bad percent-escape in a Discord path is not thrown: it is not a webhook address, which is said when it is checked or tested.
    expect(() => bodyFor('https://discord.com/x/%E0%A4%A', payload)).not.toThrow(); expect(webhookShape('https://discord.com/x/%E0%A4%A')).toBe('trace');
    expect(() => checkUrl('https://discord.com/x/%E0%A4%A', false)).toThrow('That Discord address isn’t a webhook address'); expect(() => checkUrl('https://discord.com/api/webhooks/1/abc', false)).not.toThrow();
    expect(['https://hooks.slack.com/services/a', 'https://discordapp.com/api/webhooks/1/a', 'https://ptb.discord.com/api/webhooks/1/a', 'https://discord.com/…/•••', 'https://discord.com/channels/1', 'http://hooks.slack.com/x', 'https://hooks.slack.com.evil.com/x'].map(webhookShape)).toEqual(['slack', 'discord', 'discord', 'discord', 'trace', 'trace', 'trace']);
  });
});

describe('signing secrets', () => {
  it('are kept only encrypted, apart from bots.json and bots-extra.json, never in backups, and refused without encryption', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-send-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const cipher = { available: () => true, encrypt: (text: string) => Buffer.from(`sealed:${text}`).toString('base64'), decrypt: (value: string) => Buffer.from(value, 'base64').toString().replace(/^sealed:/, '') };
    const secrets = new WebhookSecrets(root, cipher); const id = '11111111-1111-4111-8111-111111111111';
    const secret = secrets.create(id); expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/); expect(secrets.secret(id)).toBe(secret); expect(secrets.has(id)).toBe(true);
    const file = fs.readFileSync(path.join(root, 'bot-send-secrets.json'), 'utf8'); expect(file).not.toContain(secret);
    expect(allowed('bot-send-secrets.json', true)).toBe(false); expect(allowed('bots-extra.json', true)).toBe(true); expect(JSON.parse(withoutAddresses(Buffer.from(JSON.stringify({ quiet: null, webhooks: { bots: { x: { url: 'https://example.com/hook' } } } })))!.toString())).toEqual({ quiet: null });
    // The address too: encrypted beside the secret.
    secrets.setUrl(id, 'https://hooks.slack.com/services/T1/B2/SECRETPART'); expect(secrets.url(id)).toBe('https://hooks.slack.com/services/T1/B2/SECRETPART'); expect(fs.readFileSync(path.join(root, 'bot-send-secrets.json'), 'utf8')).not.toContain('SECRETPART');
    expect(secrets.create(id)).not.toBe(secret); secrets.drop([id]); expect(secrets.secret(id)).toBeNull(); expect(secrets.url(id)).toBeNull();
    expect(() => new WebhookSecrets(root, { ...cipher, available: () => false }).create(id)).toThrow(/cannot encrypt secrets/); expect(() => new WebhookSecrets(root).create(id)).toThrow(/cannot encrypt/);
  });
});
