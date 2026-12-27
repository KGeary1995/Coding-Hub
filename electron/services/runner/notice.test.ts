import { describe, expect, it } from 'vitest';
import { MESSAGE_FLAGS } from '../../../shared/bot-discord';
import { NOTICE_WAITS_MS, postNotice, type RunnerNotice } from './notice';

const notice: RunnerNotice = { url: 'https://discord.com/api/v10/webhooks/1/token', done: 'Ops finished **Board**. Its answer comes when Trace opens.', failed: 'Ops did not finish **Board**. Trace says why when it opens.' };
const ended = new Date(2026, 11, 28, 8, 5); const connect = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
/** Answers in turn: a status, a Response, or an error to throw. */
function discord(...answers: (number | Response | Error)[]) {
  const asked: { url: string; init: RequestInit }[] = []; const slept: number[] = [];
  const fake = (async (url: string, init: RequestInit) => { asked.push({ url, init }); const next = answers.shift() ?? 200; if (next instanceof Error) throw next; return typeof next === 'number' ? new Response(next === 204 ? null : '{}', { status: next }) : next; }) as unknown as typeof fetch;
  return { asked, slept, options: { fetch: fake, now: () => ended, sleep: async (ms: number) => { slept.push(ms); } } };
}
const body = (item: { init: RequestInit }) => JSON.parse(String(item.init.body)) as { content: string; flags: number; allowed_mentions: unknown };

describe('the runner’s Discord notice', () => {
  it('says that the run ended and when, pinging no one, with no previews', async () => {
    const { asked, options } = discord(); expect(await postNotice(notice, true, ended, options)).toBe('sent');
    expect(asked[0].url).toBe(`${notice.url}?wait=true`); expect(asked[0].init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(body(asked[0])).toEqual({ content: 'Ops finished **Board**. Its answer comes when Trace opens. (while Trace was closed, 08:05)', allowed_mentions: { parse: [] }, flags: MESSAGE_FLAGS.SUPPRESS_EMBEDS });
    const other = discord(); await postNotice(notice, false, ended, other.options); expect(body(other.asked[0]).content).toMatch(/^Ops did not finish/);
  });
  it('says nothing of a run that ended well when it was given no words for it', async () => {
    const { asked, options } = discord(); expect(await postNotice({ ...notice, done: undefined }, true, ended, options)).toBeNull(); expect(asked).toHaveLength(0);
  });
  it('is silent in quiet hours', async () => {
    const { asked, options } = discord(); const at = new Date('2026-12-28T03:00:00Z');
    await postNotice({ ...notice, quiet: { from: '22:00', to: '07:00', timezone: 'UTC' } }, true, ended, { ...options, now: () => at });
    expect(body(asked[0]).flags).toBe(MESSAGE_FLAGS.SUPPRESS_EMBEDS | MESSAGE_FLAGS.SUPPRESS_NOTIFICATIONS);
  });
  it('tries again only when Discord was surely not reached, or asked it to wait', async () => {
    const off = discord(connect('ENOTFOUND'), connect('UND_ERR_CONNECT_TIMEOUT'), 200); expect(await postNotice(notice, true, ended, off.options)).toBe('sent'); expect(off.slept).toEqual(NOTICE_WAITS_MS);
    const never = discord(connect('ENOTFOUND'), connect('ENOTFOUND'), connect('ENOTFOUND')); expect(await postNotice(notice, true, ended, never.options)).toBe('failed'); expect(never.asked).toHaveLength(3);
    const slow = discord(new Response('{}', { status: 429, headers: { 'retry-after': '2' } }), 200); expect(await postNotice(notice, true, ended, slow.options)).toBe('sent'); expect(slow.slept).toEqual([2000]);
  });
  it('never sends again what may have arrived', async () => {
    for (const answer of [connect('ECONNRESET'), connect('UND_ERR_SOCKET'), new DOMException('timed out', 'TimeoutError') as unknown as Error, 502]) { const { asked, options } = discord(answer); expect(await postNotice(notice, true, ended, options)).toBe('unsure'); expect(asked).toHaveLength(1); }
  });
  it('says when it was refused or its address is gone', async () => {
    expect(await postNotice(notice, true, ended, discord(400).options)).toBe('failed'); expect(await postNotice(notice, true, ended, discord(302).options)).toBe('failed');
    expect(await postNotice(notice, true, ended, discord(404).options)).toBe('gone'); expect(await postNotice(notice, true, ended, discord(401).options)).toBe('gone');
  });
  it('leaves the rest to a Trace that came back while it waited', async () => {
    const { asked, options } = discord(connect('ENOTFOUND')); expect(await postNotice(notice, true, ended, { ...options, stop: () => true })).toBe('failed'); expect(asked).toHaveLength(1);
  });
});
