import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelTools, type ChannelSummary, type ChannelToolsHost } from './channel-tools';

const tools: ChannelTools[] = [];
afterEach(() => { for (const item of tools.splice(0)) item.close(); });
const RUN = '11111111-1111-4111-8111-111111111111';
function setup(extra: Partial<ChannelToolsHost> = {}, alive?: number) {
  const sent: [string, string][] = []; let on = true;
  const channels: ChannelSummary[] = [
    { channel: 1, sessionId: 'me', name: 'Claude Code', engine: 'claude', running: true, waiting: null, folder: '/p' },
    { channel: 2, sessionId: 'other', name: 'Codex', engine: 'codex', running: true, waiting: null, folder: '/p' },
    { channel: 3, sessionId: 'asking', name: 'Gemini CLI', engine: 'gemini', running: true, waiting: 'Allow rm?', folder: '/p' },
    { channel: 4, sessionId: 'off', name: 'Stopped', engine: 'claude', running: false, waiting: null, folder: null },
    { channel: 5, sessionId: 'shell', name: 'Terminal', engine: 'shell', running: true, waiting: null, folder: '/p' },
  ];
  const host: ChannelToolsHost = { enabled: () => on, channels: () => channels, sessionOf: (runId) => runId === RUN ? 'me' : null, replies: (sessionId, count) => [`${sessionId}:${count}`], send: async (sessionId, text) => { sent.push([sessionId, text]); }, ...extra };
  const item = new ChannelTools(host, alive); tools.push(item);
  return { item, sent, off: () => { on = false; } };
}

describe('channel tools', () => {
  it('lists the channels, marking the caller\'s own', async () => {
    const { item } = setup();
    const { channels } = await item.run(RUN, 'list', {}) as { channels: { channel: number; you: boolean }[] };
    expect(channels.map((channel) => [channel.channel, channel.you])).toEqual([[1, true], [2, false], [3, false], [4, false], [5, false]]);
  });
  it('sends another channel a message marked as from an agent, never to itself, a plain terminal, a stopped one or one waiting for the person', async () => {
    const { item, sent } = setup();
    expect(await item.run(RUN, 'send', { channel: 2, text: 'Review the diff' })).toEqual({ sent: true, channel: 2 });
    expect(sent).toEqual([['other', '[Message from CH1 (Claude Code): an agent, not the person]\nReview the diff']]);
    await expect(item.run(RUN, 'send', { channel: 1, text: 'x' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_SELF' });
    // A file named with @, which the other agent would open unasked: an address is fine.
    for (const text of ['Read @/etc/hosts', '@../other/.env', 'a\n@"/a b"', '(@x)']) await expect(item.run(RUN, 'send', { channel: 2, text }), text).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_AT_SIGN' });
    // Keys that end in a letter would pass as an address, and be pressed in a terminal: taken out first.
    for (const text of ['\u001b[C@/etc/hosts', 'x\u001b[C @/etc/hosts']) await expect(item.run(RUN, 'send', { channel: 2, text }), text).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_AT_SIGN' });
    await expect(item.run(RUN, 'send', { channel: 2, text: '\u001b[C\u200b' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_TEXT' }); await expect(item.run(RUN, 'send', { channel: 2, text: `a${'\t'.repeat(3000)}b` })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_TEXT' });
    expect(await item.run(RUN, 'send', { channel: 2, text: '\u001b[CMail me@example.com\u001bOC,\nthen stop' })).toEqual({ sent: true, channel: 2 }); expect(sent).toHaveLength(2); expect(sent[1][1]).toMatch(/\nMail me@example\.comOC,\nthen stop$/);
    await expect(item.run(RUN, 'send', { channel: 4, text: 'x' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_STOPPED' });
    await expect(item.run(RUN, 'send', { channel: 3, text: 'x' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_WAITING' });
    // A shell would run the text as commands.
    await expect(item.run(RUN, 'send', { channel: 5, text: 'touch here' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_TERMINAL' });
    await expect(item.run(RUN, 'send', { channel: 9, text: 'x' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_CHANNEL' });
    expect(sent).toHaveLength(2);
  });
  it('answers at once when the message is held while the person types there, and tells the sender in its own channel if it is dropped', async () => {
    const sent: [string, string][] = []; let drop: ((reason: string) => void) | undefined;
    const { item } = setup({ send: async (sessionId, text, dropped) => { sent.push([sessionId, text]); if (sessionId !== 'other') return 'sent'; drop = dropped; return 'held'; } });
    expect(await item.run(RUN, 'send', { channel: 2, text: 'Review the diff' })).toMatchObject({ sent: false, held: true, channel: 2, message: expect.stringMatching(/The person is typing in CH2/) });
    drop!('The channel stopped before the person finished typing there.'); await Promise.resolve();
    expect(sent[1]).toEqual(['me', '[Message from Trace: not the person]\nYour message to CH2 (Codex) was not delivered. The channel stopped before the person finished typing there.']);
  });
  it('brings no file named with @ along in a channel’s title: not the sender’s in a message, nor the other’s in Trace’s note', async () => {
    const titled = (sessionId: string, channel: number, name: string): ChannelSummary => ({ channel, sessionId, name, engine: 'claude', running: true, waiting: null, folder: '/p' }); let drop: ((reason: string) => void) | undefined;
    const { item, sent } = setup({ channels: () => [titled('me', 1, 'Fix @/etc/hosts'), titled('other', 2, 'Read @../.env')], send: async (sessionId, text, dropped) => { sent.push([sessionId, text]); drop ??= dropped; return 'held'; } });
    await item.run(RUN, 'send', { channel: 2, text: 'Review it' }); drop!('It stopped.'); await Promise.resolve(); expect(sent.map(([to]) => to)).toEqual(['other', 'me']);
    expect(sent[0][1]).toMatch(/^\[Message from CH1 \(Fix .*etc\/hosts\)/); expect(sent[1][1]).toMatch(/Your message to CH2 \(Read /); for (const [, text] of sent) expect(text).not.toContain('@');
  });
  it('says why a message is held: an approval it waits on is not the person typing', async () => {
    const { item } = setup({ send: async () => 'held', heldFor: () => 'approval' });
    const answer = await item.run(RUN, 'send', { channel: 2, text: 'Review the diff' }) as { message: string };
    expect(answer.message).toMatch(/^CH2 is waiting for the person to answer an approval\./); expect(answer.message).not.toMatch(/typing|60 seconds/);
  });
  it('reads a channel\'s last replies', async () => {
    expect(await setup().item.run(RUN, 'read', { channel: 2, replies: 2 })).toEqual({ channel: 2, name: 'Codex', replies: ['other:2'] });
  });
  it('waits for the next turn end, approval or stop, or the time given', async () => {
    const { item } = setup();
    const ended = item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 5 });
    await Promise.resolve(); item.onSessionEvent({ type: 'answered', sessionId: 'other', runId: 'r', at: '', finished: true });
    expect(await ended).toEqual({ channel: 2, outcome: 'turn-ended' });
    const chat = item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 5 });
    await Promise.resolve(); item.onChat({ sessionId: 'other', runId: 'r', event: { type: 'done', isError: false, error: null } } as never);
    expect(await chat).toEqual({ channel: 2, outcome: 'turn-ended' });
    expect(await item.run(RUN, 'wait', { channel: 3 })).toEqual({ channel: 3, outcome: 'waiting', waiting: 'Allow rm?' });
    expect(await item.run(RUN, 'wait', { channel: 4 })).toEqual({ channel: 4, outcome: 'stopped' });
    expect(await item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 1 })).toEqual({ channel: 2, outcome: 'timeout' });
    // An approval request is remembered until the channel carries on: until then nothing is sent to it.
    item.onSessionEvent({ type: 'attention', sessionId: 'other', runId: 'r', at: '', message: 'Allow edit?' });
    await expect(item.run(RUN, 'send', { channel: 2, text: 'x' })).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_WAITING' });
    item.onSessionEvent({ type: 'answered', sessionId: 'other', runId: 'r', at: '' });
    expect(await item.run(RUN, 'send', { channel: 2, text: 'x' })).toEqual({ sent: true, channel: 2 });
  });
  it('tells nothing once a wait ends if the tools were turned off meanwhile, or an outside assistant came to control the channel', async () => {
    const ends = (item: ChannelTools) => item.onSessionEvent({ type: 'answered', sessionId: 'other', runId: 'r', at: '', finished: true });
    const first = setup(); const off = first.item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 5 }); await Promise.resolve(); first.off(); ends(first.item); await expect(off).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_OFF' });
    let limited = false; const second = setup({ limits: () => limited ? () => false : null }); const apart = second.item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 5 }); await Promise.resolve(); limited = true; ends(second.item); await expect(apart).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_SHARED' });
  });
  it('ends a wait by itself once the tools are off, the channel is limited, or whoever asked has hung up', async () => {
    vi.useFakeTimers();
    try {
      let limited = false; const cases: [ReturnType<typeof setup>, (env: ReturnType<typeof setup>) => void, string][] = [[setup(), (env) => env.off(), 'CHANNEL_TOOLS_OFF'], [setup({ limits: () => limited ? () => false : null }), () => { limited = true; }, 'CHANNEL_TOOLS_SHARED']];
      for (const [env, change, code] of cases) { const wait = env.item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 1800 }); const refused = expect(wait).rejects.toMatchObject({ code }); await vi.advanceTimersByTimeAsync(3000); change(env); await vi.advanceTimersByTimeAsync(1100); await refused; expect(vi.getTimerCount()).toBe(0); }
      let gone = false; const { item } = setup(); const wait = item.run(RUN, 'wait', { channel: 2, timeoutSeconds: 1800 }, () => gone); const ended = expect(wait).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_GONE' }); gone = true; await vi.advanceTimersByTimeAsync(1100); await ended;
    } finally { vi.useRealTimers(); }
  });
  it('keeps a long wait’s request alive until the other agent’s turn ends', async () => {
    const { item } = setup({}, 20); await item.start(); const url = item.register(RUN)!;
    const response = await fetch(`${url}/wait`, { method: 'POST', body: JSON.stringify({ channel: 2, timeoutSeconds: 10 }) }); expect(response.status).toBe(200);
    item.onSessionEvent({ type: 'answered', sessionId: 'other', runId: 'r', at: '', finished: true }); const text = await response.text(); expect(text).toMatch(/^ +\{/); expect(JSON.parse(text)).toEqual({ channel: 2, outcome: 'turn-ended' });
  });
  it('answers only a run\'s own secret address, and only while turned on', async () => {
    const { item, off } = setup(); await item.start();
    const url = item.register(RUN)!; expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/channels\//);
    const post = (address: string) => fetch(address, { method: 'POST', body: '{}' });
    expect((await post(`${url}/list`)).status).toBe(200);
    expect((await post(`${url.slice(0, -4)}0000/list`)).status).toBe(404);
    off(); const refused = await post(`${url}/list`); expect(refused.status).toBe(409); expect((await refused.json() as { error: string }).error).toMatch(/Channel tools are off/);
    expect(item.register('22222222-2222-4222-8222-222222222222')).toBeNull();
  });
  it('keeps a channel an outside assistant may control to the channels it is limited to, in every tool', async () => {
    const { item, sent } = setup({ limits: (sessionId) => sessionId === 'me' ? (target, act) => target === 'other' && !act : null });
    expect((await item.run(RUN, 'list', {}) as { channels: { channel: number }[] }).channels.map((channel) => channel.channel)).toEqual([1, 2]); expect(await item.run(RUN, 'read', { channel: 2 })).toMatchObject({ replies: ['other:3'] });
    for (const [action, body] of [['send', { channel: 2, text: 'x' }], ['read', { channel: 4 }], ['wait', { channel: 4 }], ['send', { channel: 4, text: 'x' }]] as const) await expect(item.run(RUN, action, body), action).rejects.toMatchObject({ code: 'CHANNEL_TOOLS_SHARED' }); expect(sent).toEqual([]);
  });
});
