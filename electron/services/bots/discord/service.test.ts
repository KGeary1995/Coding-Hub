import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscordBotSettings } from '../../../../shared/bot-discord';
import { allowed } from '../../workbench/backups';
import { FakeDiscord, snowflake } from './discord.fixture';
import { DiscordService, IDENTIFY_PER_DAY, POSTS_PER_HOUR, type DiscordHost } from './service';
import { SECRET_FILE, STATE_FILE } from './store';

const TOKEN = 'MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB';
const OPS = '11111111-1111-4111-8111-111111111111'; const REVIEWER = '22222222-2222-4222-8222-222222222222';
const GUILD = '900000000000000001'; const OTHER = '900000000000000002'; const PERSON = { id: '700000000000000001', username: 'kim', global_name: 'Kim' }; const STRANGER = { id: '700000000000000002', username: 'someone' };
/** A stand-in for the system's encryption: reversible, and never the text itself. */
const cipher = { available: () => true, encrypt: (text: string) => `sealed:${Buffer.from([...Buffer.from(text)].reverse()).toString('base64')}`, decrypt: (value: string) => { if (!value.startsWith('sealed:')) throw new Error('not sealed'); return Buffer.from([...Buffer.from(value.slice(7), 'base64')].reverse()).toString(); } };
const until = async (check: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 10)); } };

let root = ''; let fake: FakeDiscord; let service: DiscordService; let now = new Date('2026-12-09T10:00:00Z');
let bots: { id: string; name: string; discord: DiscordBotSettings | null }[]; let notes: { title: string; body: string }[]; let switchedOff: string[]; let opened: string[];
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-discord-')); fake = new FakeDiscord(TOKEN); const { api } = await fake.listen(); fake.heartbeatInterval = 60_000;
  bots = [{ id: OPS, name: 'Ops', discord: {} }, { id: REVIEWER, name: 'Reviewer', discord: null }]; notes = []; switchedOff = []; opened = []; now = new Date('2026-12-09T10:00:00Z');
  service = make(api);
});
afterEach(async () => { service.close(); await fake.close(); fs.rmSync(root, { recursive: true, force: true }); });
function make(api: string, change: Partial<DiscordHost> = {}) {
  return new DiscordService(root, { version: '1.69.0', cipher, api, bots: () => bots, switchOff: (id) => { switchedOff.push(id); bots = bots.map((bot) => bot.id === id ? { ...bot, discord: null } : bot); }, notify: (title, body) => notes.push({ title, body }), changed: () => {}, open: (url) => { opened.push(url); }, now: () => now, gateway: { random: () => 0.5, backoff: () => 20, invalidWait: () => 20 }, ...change });
}
/** Connected, locked to GUILD, and paired with PERSON. */
async function paired() {
  await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
  fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => service.view().state === 'pairing');
  const code = service.view().pairing!.code; fake.say(PERSON, `here: ${code}`, '555555555555555555', GUILD);
  await until(() => service.view().state === 'connected'); await until(() => Boolean(service.channelOf(OPS).channel)); await service.settled();
}

describe('Discord: the token', () => {
  it('refuses to keep a token where the system cannot encrypt, or one that is not a token', async () => {
    const plain = make(fake.server.address() ? `http://127.0.0.1:${(fake.server.address() as { port: number }).port}/api/v10` : '', { cipher: { ...cipher, available: () => false } });
    await expect(plain.execute({ action: 'discord-connect', token: TOKEN })).rejects.toMatchObject({ code: 'DISCORD_SECRET' });
    await expect(service.execute({ action: 'discord-connect', token: 'my password' })).rejects.toMatchObject({ code: 'DISCORD_TOKEN' });
    expect(fs.existsSync(path.join(root, SECRET_FILE))).toBe(false); expect(fake.requests).toHaveLength(0);
  });

  it('checks the token with Discord: refused (401), and a public bot refused until Public Bot is off', async () => {
    await expect(service.execute({ action: 'discord-connect', token: 'MTA5' + 'x'.repeat(24) + '.AAAAAA.' + 'y'.repeat(30) })).rejects.toThrow(/did not accept this token/);
    fake.app.bot_public = true; await expect(service.execute({ action: 'discord-connect', token: TOKEN })).rejects.toMatchObject({ code: 'DISCORD_PUBLIC' });
    expect(fs.existsSync(path.join(root, SECRET_FILE))).toBe(false);
    fake.app.bot_public = false; const view = await service.execute({ action: 'discord-connect', token: TOKEN });
    expect(view.bot).toEqual({ id: fake.user.id, name: 'Trace' }); expect(view.invite).toBe('https://discord.com/oauth2/authorize?client_id=1098765432109876543&scope=bot&permissions=536996880');
  });

  it('keeps the token only encrypted, never in discord.json, the view, backups or the window', async () => {
    await paired();
    for (const file of fs.readdirSync(root)) expect(fs.readFileSync(path.join(root, file), 'utf8')).not.toContain(TOKEN.split('.')[2]);
    expect(JSON.parse(fs.readFileSync(path.join(root, SECRET_FILE), 'utf8')).token).toMatch(/^sealed:/);
    expect(JSON.stringify(service.view())).not.toContain(TOKEN.split('.')[2]);
    expect(allowed(SECRET_FILE, true)).toBe(false); expect(allowed(STATE_FILE, true)).toBe(false);
    // Restarted: the token is read back and the connection made again.
    service.close(); service = make(`http://127.0.0.1:${(fake.server.address() as { port: number }).port}/api/v10`); service.start(); await until(() => service.view().state === 'connected');
  });

  it('a token this computer can no longer decrypt stops, saying to replace it', async () => {
    fs.writeFileSync(path.join(root, SECRET_FILE), JSON.stringify({ token: 'not-sealed-here' })); service.start();
    expect(service.view().state).toBe('stopped'); expect(service.view().problem).toMatch(/Replace the token/);
  });

  it('stops before the day’s 100th Gateway session, across restarts', async () => {
    fs.writeFileSync(path.join(root, STATE_FILE), JSON.stringify({ appId: null, bot: null, guild: null, category: null, channels: {}, notes: {}, owners: [], identify: { day: '2026-12-09', count: IDENTIFY_PER_DAY }, ignored: 0, ownerMessages: 0 }));
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'stopped');
    expect(service.view().problem).toMatch(/waits until tomorrow/); expect(fake.connections.every((connection) => !connection.received.some((payload) => payload.op === 2))).toBe(true);
  });

  it('Disconnect ends the session and forgets the token and the rest', async () => {
    await paired(); const view = await service.execute({ action: 'discord-disconnect' });
    expect(view.state).toBe('off'); expect(fs.existsSync(path.join(root, SECRET_FILE))).toBe(false); expect(fs.existsSync(path.join(root, STATE_FILE))).toBe(false);
    await until(() => fake.live.length === 0);
  });
});

describe('Discord: the server and pairing', () => {
  it('locks to the first server, leaves any other and says so', async () => {
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => service.view().server?.id === GUILD);
    expect(service.view().pairing?.code).toMatch(/^\d{6}$/);
    fake.join({ id: OTHER, name: 'Someone else’s' }); await until(() => fake.left.includes(OTHER));
    expect(notes.some((note) => /left a server/.test(note.title) && /Someone else’s/.test(note.body))).toBe(true); expect(service.view().server?.id).toBe(GUILD);
  });

  it('with several servers at once and none locked, keeps the one joined first', async () => {
    fake.guilds = [{ id: OTHER, name: 'Later', joined_at: '2026-12-09T09:00:00Z' }, { id: GUILD, name: 'First', joined_at: '2026-12-01T09:00:00Z' }];
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().server?.id === GUILD); await until(() => fake.left.includes(OTHER));
  });

  it('pairs the author of the code, deletes the code message and answers once; owners are removable', async () => {
    await paired();
    expect(service.view().owners).toEqual([{ id: PERSON.id, name: 'Kim' }]); expect(service.view().pairing).toBeNull();
    expect(fake.requests.some((request) => request.method === 'DELETE' && /^\/channels\/555555555555555555\/messages\/\d+$/.test(request.path))).toBe(true);
    expect(fake.messages.some((message) => message.channel_id === '555555555555555555' && /Paired with Trace/.test(message.content))).toBe(true);
    const view = await service.execute({ action: 'discord-owner-remove', id: PERSON.id }); expect(view.owners).toEqual([]);
  });

  it('five wrong codes cancel the code; an expired code pairs no one; non-owners and direct messages are only counted', async () => {
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => Boolean(service.view().pairing));
    const code = service.view().pairing!.code; const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) fake.say(STRANGER, `is it ${wrong}?`, '555555555555555555', GUILD);
    await until(() => service.view().pairing?.triesLeft === 1);
    fake.say(STRANGER, `${wrong}`, '555555555555555555', GUILD); await until(() => service.view().pairing === null);
    expect(service.view().warning).toMatch(/cancelled after 5 wrong codes/);
    fake.say(PERSON, code, '555555555555555555', GUILD); fake.say(STRANGER, 'hello bot', '555555555555555555', GUILD); fake.say(STRANGER, 'a direct message');
    await until(() => service.view().ignored === 3); expect(service.view().owners).toEqual([]);
    // A new code, ten minutes and a second later, pairs no one.
    const fresh = (await service.execute({ action: 'discord-pair' })).pairing!.code; now = new Date(now.getTime() + 10 * 60_000 + 1000);
    fake.say(PERSON, fresh, '555555555555555555', GUILD); await until(() => service.view().ignored === 4); expect(service.view().owners).toEqual([]);
  });

  it('a message from another server is not acted on, and the bot removed from its server forgets it', async () => {
    await paired(); fake.say(STRANGER, '123456', '555555555555555555', OTHER); await new Promise((resolve) => setTimeout(resolve, 100)); expect(service.view().ignored).toBe(0);
    fake.dispatch('GUILD_DELETE', { id: GUILD }); await until(() => service.view().state === 'invite'); expect(notes.some((note) => /removed from/.test(note.body))).toBe(true);
  });
});

describe('Discord: channels and posting', () => {
  it('makes a Trace category and a channel per bot that posts, with a welcome, after an owner is paired', async () => {
    await paired();
    const category = fake.channels.find((channel) => channel.type === 4)!; expect(category.name).toBe('Trace');
    const ops = fake.channels.find((channel) => channel.type === 0)!; expect(ops).toMatchObject({ name: 'ops', parent_id: category.id, guild_id: GUILD });
    expect(fake.channels.filter((channel) => channel.type === 0)).toHaveLength(1);
    expect(fake.messages.some((message) => message.channel_id === ops.id && /posts here/.test(message.content))).toBe(true);
    expect(service.channelOf(OPS)).toEqual({ channel: 'ops', note: null });
  });

  it('renames a bot’s channel with the bot, takes up a channel of the same name, and turns off a bot whose channel was deleted', async () => {
    await paired(); bots = bots.map((bot) => bot.id === OPS ? { ...bot, name: 'Release Ops' } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.find((channel) => channel.type === 0)!.name).toBe('release-ops');
    // Reviewer turned on while a channel of its name already sits under Trace (from an earlier connection): taken up.
    const category = fake.channels.find((channel) => channel.type === 4)!; fake.channels.push({ id: snowflake(), name: 'reviewer', type: 0, parent_id: category.id, guild_id: GUILD });
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, discord: { full: true } } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.name === 'reviewer')).toHaveLength(1); expect(service.channelOf(REVIEWER).channel).toBe('reviewer');
    const ops = fake.channels.find((channel) => channel.name === 'release-ops')!; fake.channels = fake.channels.filter((channel) => channel.id !== ops.id); fake.dispatch('CHANNEL_DELETE', { id: ops.id, guild_id: GUILD, type: 0 });
    await until(() => switchedOff.includes(OPS)); expect(service.channelOf(OPS).note).toMatch(/was deleted in Discord/); expect(notes.some((note) => /Ops stopped posting/.test(note.title))).toBe(true);
  });

  it('posts an alert pinging no one, with no previews; silent in quiet hours; long ones split, very long ones as a file', async () => {
    await paired(); const ops = fake.channels.find((channel) => channel.type === 0)!; const before = fake.messages.length;
    expect(await service.alert(OPS, 'Morning check', 'The build failed. @everyone look', false, false)).toBe(true);
    const sent = fake.messages[before]; expect(sent.channel_id).toBe(ops.id); expect(sent.content).toBe('**Morning check** · The build failed. @everyone look'); expect(sent.allowed_mentions).toEqual({ parse: [] }); expect(sent.flags).toBe(4);
    await service.alert(OPS, 'Morning check', 'Quiet now.', true, false); expect(fake.messages.at(-1)!.flags).toBe(4 | 4096);
    // Only a summary, and the bot posts whole answers: the whole answer goes instead.
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, discord: { full: true } } : bot); expect(await service.alert(OPS, 'Morning check', 'Summary only.', false, true)).toBe(false);
    const count = fake.messages.length; await service.result(OPS, 'Morning check', 'line\n'.repeat(500), false); expect(fake.messages.length - count).toBe(2); expect(fake.messages.slice(count).every((message) => message.content.length <= 2000)).toBe(true);
    const many = fake.messages.length; await service.result(OPS, 'Morning check', 'more text\n'.repeat(1000), false); expect(fake.messages.length - many).toBe(3); expect(fake.messages.at(-1)!.file).toContain('more text'); expect(fake.messages.at(-1)!.flags).toBe(4);
  });

  it('posts nothing for a bot that is off or has no channel, and at most 30 an hour per bot', async () => {
    await paired(); expect(await service.alert(REVIEWER, 'R', 'x', false, false)).toBe(false);
    const start = fake.messages.length; for (let i = 0; i < POSTS_PER_HOUR + 3; i++) await service.alert(OPS, 'R', `news ${i}`, false, false);
    expect(fake.messages.length - start).toBe(POSTS_PER_HOUR + 1); expect(fake.messages.at(-1)!.content).toMatch(/More this hour/);
  });

  it('a hand-off notice only when the bot asks for them; Send a test says where it went', async () => {
    await paired(); expect(await service.handoff(OPS, 'Reviewer', 'Check PR 12.', false)).toBe(false);
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, discord: { handoffs: true } } : bot); expect(await service.handoff(OPS, 'Reviewer', 'Check PR 12.', false)).toBe(true);
    expect(fake.messages.at(-1)!.content).toBe('↪ from **Reviewer**: Check PR 12.');
    const test = await service.execute({ action: 'discord-test', botId: OPS }); expect(test.test).toEqual({ ok: true, text: 'Sent to #ops.' });
    expect((await service.execute({ action: 'discord-test', botId: OPS })).test?.ok).toBe(false);
    expect((await service.execute({ action: 'discord-test', botId: REVIEWER })).test?.text).toMatch(/no channel yet/);
  });

  it('a channel deleted while Trace was away turns its bot off at the next sync, and a 401 stops posting', async () => {
    await paired(); const ops = fake.channels.find((channel) => channel.type === 0)!; fake.channels = fake.channels.filter((channel) => channel.id !== ops.id);
    expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false); await until(() => switchedOff.includes(OPS));
  });

  it('a token revoked in the Developer Portal (401) stops Trace and says to replace it', async () => {
    await paired(); fake.token = 'reset in the portal'; const asked = fake.requests.length;
    expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false); expect(service.view().state).toBe('stopped'); expect(service.view().problem).toMatch(/Replace it/);
    expect(await service.alert(OPS, 'R', 'y', false, false)).toBe(false); expect(fake.requests.length - asked).toBe(1);
  });
});
