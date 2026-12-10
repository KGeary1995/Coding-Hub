import { describe, expect, it } from 'vitest';
import { DiscordError, DiscordRest, routeKey } from './rest';

const TOKEN = 'MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB';
const CHANNEL = '111111111111111111'; const OTHER = '222222222222222222';
/** A stubbed fetch answering from a script, with a fake clock that sleeping moves on. */
function harness(answer: (url: string, init: RequestInit, call: number) => { status: number; body?: unknown; headers?: Record<string, string> }) {
  let now = 1_000_000; const slept: number[] = []; const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => { calls.push({ url, init }); const out = answer(url, init, calls.length); return new Response(out.status === 204 ? null : JSON.stringify(out.body ?? {}), { status: out.status, headers: out.headers }); }) as unknown as typeof fetch;
  const rest = new DiscordRest(() => TOKEN, { base: 'https://discord.test/api/v10', fetch: fetchFn, now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; }, version: '1.69.0' });
  return { rest, slept, calls, advance: (ms: number) => { now += ms; } };
}

describe('Discord REST', () => {
  it('builds the Authorization header in one place, with Discord’s User-Agent, and keeps the token out of errors', async () => {
    const { rest, calls } = harness(() => ({ status: 404, body: { message: 'Unknown Channel', code: 10003 } }));
    const error = await rest.request('POST', `/channels/${CHANNEL}/messages`, { content: 'hi' }).catch((e: unknown) => e) as DiscordError;
    expect(error).toBeInstanceOf(DiscordError); expect(error.status).toBe(404); expect(error.code).toBe(10003); expect(error.message).not.toContain(TOKEN);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bot ${TOKEN}`); expect(headers['user-agent']).toMatch(/^DiscordBot \(https:\/\/\S+, 1\.69\.0\)$/); expect(calls[0].init.redirect).toBe('error');
    expect(JSON.stringify(error)).not.toContain(TOKEN);
  });

  it('keys routes by their channel, guild or webhook, and other ids as one', () => {
    expect(routeKey('DELETE', `/channels/${CHANNEL}/messages/333333333333333333`)).toBe(`DELETE /channels/${CHANNEL}/messages/:id`);
    expect(routeKey('DELETE', `/users/@me/guilds/${OTHER}`)).toBe(`DELETE /users/@me/guilds/${OTHER}`);
    expect(routeKey('GET', '/users/@me')).toBe('GET /users/@me');
    // An interaction's callback: one route, which never keeps the interaction's token.
    expect(routeKey('POST', '/interactions/1300000000000000001/aW50ZXJhY3Rpb246MTIz.secret/callback')).toBe('POST /interactions/:id/:token/callback');
  });

  it('waits out a bucket that is used up before the next request on its route', async () => {
    const { rest, slept } = harness(() => ({ status: 200, body: { id: '1' }, headers: { 'x-ratelimit-bucket': 'abc', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '2.5' } }));
    await rest.request('POST', `/channels/${CHANNEL}/messages`, { content: 'a' }); expect(slept).toEqual([]);
    await rest.request('POST', `/channels/${CHANNEL}/messages`, { content: 'b' }); expect(slept).toEqual([2500]);
    // Another channel's limit is its own.
    await rest.request('POST', `/channels/${OTHER}/messages`, { content: 'c' }); expect(slept).toEqual([2500]);
  });

  it('waits retry_after on a 429 and tries again; a global one pauses every route', async () => {
    const { rest, slept, calls } = harness((_url, _init, call) => call === 1 ? { status: 429, body: { message: 'You are being rate limited.', retry_after: 1.5, global: true } } : { status: 200, body: { ok: true } });
    expect(await rest.request('GET', '/users/@me')).toEqual({ ok: true }); expect(slept[0]).toBe(1500); expect(calls).toHaveLength(2);
    const stuck = harness(() => ({ status: 429, body: { retry_after: 0.1 } }));
    await expect(stuck.rest.request('GET', '/users/@me')).rejects.toMatchObject({ status: 429 }); expect(stuck.calls).toHaveLength(3);
  });

  it('stops every request after a 401, so a bad token is never sent again', async () => {
    const { rest, calls } = harness(() => ({ status: 401, body: { message: '401: Unauthorized', code: 0 } }));
    await expect(rest.request('GET', '/users/@me')).rejects.toMatchObject({ status: 401 });
    await expect(rest.request('POST', `/channels/${CHANNEL}/messages`, { content: 'x' })).rejects.toMatchObject({ status: 401 });
    expect(calls).toHaveLength(1); expect(rest.halted).toMatch(/Replace it/);
    rest.reset(); await rest.request('GET', '/users/@me').catch(() => {}); expect(calls).toHaveLength(2);
  });

  it('stops a route after a 403, leaves the others, and asks again after Try again', async () => {
    const { rest, calls } = harness((url) => url.includes('/messages/') ? { status: 403, body: { message: 'Missing Permissions', code: 50013 } } : { status: 200, body: {} });
    await expect(rest.request('DELETE', `/channels/${CHANNEL}/messages/333333333333333333`)).rejects.toMatchObject({ status: 403, code: 50013 });
    await expect(rest.request('DELETE', `/channels/${CHANNEL}/messages/444444444444444444`)).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(1);
    await rest.request('POST', `/channels/${CHANNEL}/messages`, { content: 'still fine' }); expect(calls).toHaveLength(2);
    rest.reset(); await rest.request('DELETE', `/channels/${CHANNEL}/messages/444444444444444444`).catch(() => {}); expect(calls).toHaveLength(3);
  });

  it('a 403 on one interaction’s callback does not stop the next press’s', async () => {
    const { rest, calls } = harness((url) => url.includes('/interactions/') ? { status: 403, body: { message: 'Missing Access', code: 50001 } } : { status: 200, body: {} });
    await expect(rest.request('POST', '/interactions/1300000000000000001/tok-one/callback', { type: 7 })).rejects.toMatchObject({ status: 403 });
    await expect(rest.request('POST', '/interactions/1300000000000000002/tok-two/callback', { type: 7 })).rejects.toMatchObject({ status: 403 }); expect(calls).toHaveLength(2);
  });

  it('sends at most 50 requests in a second', async () => {
    const { rest, slept } = harness(() => ({ status: 200, body: {} }));
    await Promise.all(Array.from({ length: 50 }, (_, i) => rest.request('GET', `/channels/${String(100000000000000000n + BigInt(i))}`)));
    expect(slept).toEqual([]);
    await rest.request('GET', `/channels/${CHANNEL}`); expect(slept.length).toBe(1); expect(slept[0]).toBeGreaterThan(0); expect(slept[0]).toBeLessThanOrEqual(1001);
  });

  it('tries a server error again, and sends a file as multipart', async () => {
    const { rest, calls } = harness((_url, _init, call) => call === 1 ? { status: 502 } : { status: 200, body: { id: '9' } });
    const form = new FormData(); form.set('payload_json', JSON.stringify({ content: 'x' })); form.set('files[0]', new Blob(['text']), 'result.md');
    expect(await rest.request('POST', `/channels/${CHANNEL}/messages`, form)).toEqual({ id: '9' });
    expect(calls).toHaveLength(2); expect(calls[1].init.body).toBe(form); expect((calls[1].init.headers as Record<string, string>)['content-type']).toBeUndefined();
  });
});
