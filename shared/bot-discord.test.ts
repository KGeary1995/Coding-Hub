import { describe, expect, it } from 'vitest';
import { channelSlug, codesIn, DISCORD_INTENTS, DISCORD_MAX, DISCORD_PERMISSIONS, discordMessages, inviteUrl, MESSAGE_FLAGS, PERMISSIONS, splitMessage, TOKEN_SHAPE } from './bot-discord';

describe('Discord numbers', () => {
  it('asks for the four intents and the eight permissions, as Discord numbers them', () => {
    // GUILDS 1<<0, GUILD_MESSAGES 1<<9, DIRECT_MESSAGES 1<<12, MESSAGE_CONTENT 1<<15.
    expect(DISCORD_INTENTS).toBe(1 + 512 + 4096 + 32768); expect(DISCORD_INTENTS).toBe(37377);
    // MANAGE_CHANNELS 16, VIEW_CHANNEL 1024, SEND_MESSAGES 2048, MANAGE_MESSAGES 8192, EMBED_LINKS 16384, ATTACH_FILES 32768,
    // READ_MESSAGE_HISTORY 65536, MANAGE_WEBHOOKS 536870912.
    expect(Object.values(PERMISSIONS)).toEqual([16, 1024, 2048, 8192, 16384, 32768, 65536, 536870912]);
    expect(DISCORD_PERMISSIONS).toBe('536996880');
    // The same as a big integer, the way Discord says to read them, with no bit counted twice.
    expect(Object.values(PERMISSIONS).reduce((all, bit) => all | BigInt(bit), 0n).toString()).toBe(DISCORD_PERMISSIONS);
    expect(MESSAGE_FLAGS).toEqual({ SUPPRESS_EMBEDS: 4, SUPPRESS_NOTIFICATIONS: 4096 });
  });

  it('builds the invite link with the app id, the bot scope and the permissions', () => {
    const url = new URL(inviteUrl('1098765432109876543'));
    expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: '1098765432109876543', scope: 'bot', permissions: '536996880' });
  });

  it('names channels as Discord shows them, and checks a token’s shape only', () => {
    expect(channelSlug('Ops')).toBe('ops'); expect(channelSlug('Release Manager (EU)!')).toBe('release-manager-eu'); expect(channelSlug('Café crème')).toBe('cafe-creme'); expect(channelSlug('🤖')).toBe('bot'); expect(channelSlug('x'.repeat(200)).length).toBe(90);
    expect(TOKEN_SHAPE.test('MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB')).toBe(true);
    for (const text of ['', 'not a token', 'https://discord.com/api/webhooks/1/abc', 'a.b.c']) expect(TOKEN_SHAPE.test(text)).toBe(false);
    expect(codesIn('code 123456, not 1234567 or 12345; again 654321')).toEqual(['123456', '654321']);
  });
});

describe('splitting a post into messages', () => {
  const every = (parts: string[], max = DISCORD_MAX) => parts.every((part) => part.length <= max);
  it('keeps a short text whole, and cuts a long one at line ends under 2,000 characters', () => {
    expect(splitMessage('Done.')).toEqual(['Done.']); expect(splitMessage('')).toEqual([]);
    const lines = Array.from({ length: 300 }, (_, i) => `Line ${i}: ${'word '.repeat(4)}`); const parts = splitMessage(lines.join('\n'));
    expect(parts.length).toBeGreaterThan(1); expect(every(parts)).toBe(true);
    // Nothing lost or reordered: the parts are the lines again.
    expect(parts.join('\n').split('\n')).toEqual(lines);
  });

  it('closes a code fence at a cut and opens it again, with its language, in the next part', () => {
    const code = ['Here is the diff:', '```ts', ...Array.from({ length: 200 }, (_, i) => `const value${i} = ${i}; // ${'x'.repeat(10)}`), '```', 'That is all.'];
    const parts = splitMessage(code.join('\n')); expect(parts.length).toBeGreaterThan(1); expect(every(parts)).toBe(true);
    for (const part of parts) expect((part.match(/^```/gm) ?? []).length % 2).toBe(0);
    expect(parts[1].startsWith('```ts\n')).toBe(true); expect(parts[0].endsWith('\n```')).toBe(true); expect(parts.at(-1)!.endsWith('That is all.')).toBe(true);
  });

  it('cuts a line longer than a message at a space, and never inside an emoji', () => {
    const long = 'word '.repeat(1000).trim(); const parts = splitMessage(long); expect(every(parts)).toBe(true); expect(parts.join('')).toBe(long);
    expect(parts[0].endsWith(' ')).toBe(true);
    const emoji = '😀'.repeat(1500); const cut = splitMessage(emoji); expect(every(cut)).toBe(true); expect(cut.join('')).toBe(emoji);
    for (const part of cut) { expect(/^[\uDC00-\uDFFF]/.test(part)).toBe(false); expect(/[\uD800-\uDBFF]$/.test(part)).toBe(false); }
    // An odd cut point: one letter first, so a plain cut at 2,000 would land between an emoji's two halves.
    const odd = 'a' + '😀'.repeat(1200); const oddParts = splitMessage(odd); expect(oddParts.join('')).toBe(odd); for (const part of oddParts) expect(/[\uD800-\uDBFF]$/.test(part)).toBe(false);
  });

  it('a long line inside a fence is cut and the fence kept on both sides', () => {
    const parts = splitMessage(['```', 'y'.repeat(4500), '```'].join('\n'), 2000); expect(every(parts)).toBe(true);
    for (const part of parts) { expect(part.startsWith('```')).toBe(true); expect(part.endsWith('```')).toBe(true); }
    expect(parts.map((part) => part.replace(/^```\n|\n```$/g, '')).join('')).toBe('y'.repeat(4500));
  });

  it('past three parts sends the first two and the whole text as a file', () => {
    const text = Array.from({ length: 2000 }, (_, i) => `Line ${i}`).join('\n'); const out = discordMessages(text);
    expect(out.messages).toHaveLength(3); expect(out.file).toBe(text); expect(out.messages[2]).toMatch(/attached file/);
    expect(discordMessages('Short.')).toEqual({ messages: ['Short.'] });
  });
});
