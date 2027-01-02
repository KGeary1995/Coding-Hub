import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shownCode, type DiscordBotSettings } from '../../../../shared/bot-discord';
import { allowed } from '../../workbench/backups';
import { FakeDiscord, snowflake } from './discord.fixture';
import { postNotice } from '../../runner/notice';
import { DiscordService, IDENTIFY_PER_DAY, POSTS_PER_HOUR, type DiscordHost } from './service';
import { IDENTIFY_FILE, POSTS_FILE, SECRET_FILE, STATE_FILE } from './store';

const TOKEN = 'MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB';
const OPS = '11111111-1111-4111-8111-111111111111'; const REVIEWER = '22222222-2222-4222-8222-222222222222';
const GUILD = '900000000000000001'; const OTHER = '900000000000000002'; const PERSON = { id: '700000000000000001', username: 'kim', global_name: 'Kim' }; const STRANGER = { id: '700000000000000002', username: 'someone' };
/** A stand-in for the system's encryption: reversible, and never the text itself. */
const cipher = { available: () => true, encrypt: (text: string) => `sealed:${Buffer.from([...Buffer.from(text)].reverse()).toString('base64')}`, decrypt: (value: string) => { if (!value.startsWith('sealed:')) throw new Error('not sealed'); return Buffer.from([...Buffer.from(value.slice(7), 'base64')].reverse()).toString(); } };
const until = async (check: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 10)); } };

let root = ''; let fake: FakeDiscord; let service: DiscordService; let now = new Date('2026-12-09T10:00:00Z');
let bots: { id: string; name: string; discord: DiscordBotSettings | null; away?: boolean }[]; let notes: { title: string; body: string }[]; let switchedOff: string[]; let opened: string[];
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-discord-')); fake = new FakeDiscord(TOKEN); const { api } = await fake.listen(); fake.heartbeatInterval = 60_000;
  bots = [{ id: OPS, name: 'Ops', discord: {} }, { id: REVIEWER, name: 'Reviewer', discord: null }]; notes = []; switchedOff = []; opened = []; now = new Date('2026-12-09T10:00:00Z');
  fake.members.set(PERSON.id, { username: PERSON.username, global_name: PERSON.global_name });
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
    expect(view.bot).toEqual({ id: fake.user.id, name: 'Trace' }); expect(view.invite).toBe('https://discord.com/oauth2/authorize?client_id=1098765432109876543&scope=bot&permissions=805432336');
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
    fs.writeFileSync(path.join(root, IDENTIFY_FILE), JSON.stringify({ day: '2026-12-09', count: IDENTIFY_PER_DAY }));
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
    fake.join({ id: OTHER, name: 'Someone else’s' }); await until(() => fake.left.includes(OTHER) && notes.some((note) => /left a server/.test(note.title)));
    expect(notes.some((note) => /left a server/.test(note.title) && /Someone else’s/.test(note.body))).toBe(true); expect(service.view().server?.id).toBe(GUILD);
  });

  it('with several servers at once and none locked, chooses none by itself: the one the code is typed in is kept, the other left', async () => {
    fake.guilds = [{ id: OTHER, name: 'Later', joined_at: '2026-12-09T09:00:00Z' }, { id: GUILD, name: 'First', joined_at: '2026-12-01T09:00:00Z' }];
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().servers.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 300)); const view = service.view();
    expect(view.server).toBeNull(); expect(view.state).toBe('pairing'); expect(view.warning).toMatch(/in 2 servers/); expect(fake.left).toEqual([]);
    fake.say(PERSON, view.pairing!.code, '555555555555555555', OTHER); await until(() => service.view().server?.id === OTHER);
    await until(() => fake.left.includes(GUILD)); expect(service.view().owners).toEqual([{ id: PERSON.id, name: 'Kim' }]); expect(service.view().pairing).toBeNull();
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

  it('pairs with the code typed as the card shows it, after a message with no code, which costs no try and is said without its text', async () => {
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => Boolean(service.view().pairing)); const code = service.view().pairing!.code; expect(service.view().pairing!.heard).toBe(false);
    // Another server's, a webhook's or a direct message is not one Trace read in the server.
    fake.say(PERSON, 'elsewhere', '555555555555555555', OTHER); fake.say(PERSON, 'hook', '555555555555555555', GUILD, { webhook_id: '800000000000000001' }); fake.say(PERSON, 'direct'); await until(() => service.view().ignored === 1); expect(service.view().pairing!.heard).toBe(false);
    fake.say(PERSON, `a secret plan ${shownCode(code)} 7`, '555555555555555555', GUILD); await until(() => service.view().pairing?.heard === true);
    expect(service.view().pairing!.triesLeft).toBe(5); expect(JSON.stringify(service.view())).not.toContain('secret plan'); expect(service.view().ignored).toBe(2);
    const other = shownCode(code === '000000' ? '111111' : '000000'); fake.say(STRANGER, other, '555555555555555555', GUILD); await until(() => service.view().pairing?.triesLeft === 4);
    fake.say(STRANGER, `${shownCode(code)}, ${other}`, '555555555555555555', GUILD); await until(() => service.view().pairing?.triesLeft === 3); expect(service.view().owners).toEqual([]);
    fake.say(PERSON, shownCode(code), '555555555555555555', GUILD); await until(() => service.view().owners.length === 1); expect(service.view().owners[0].id).toBe(PERSON.id);
    // A new code starts unheard; an owner's ordinary message costs no try either.
    expect((await service.execute({ action: 'discord-pair' })).pairing).toMatchObject({ heard: false, triesLeft: 5 });
    fake.say(PERSON, 'good morning', '555555555555555555', GUILD); await until(() => service.view().pairing?.heard === true); expect(service.view().pairing!.triesLeft).toBe(5); expect(service.view().ownerMessages).toBe(1);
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

  it('names a new channel after its team once the server holds bots of more than one team, and renames none that exists for it (docs/bots.md, section 24)', async () => {
    const HUB = { key: 'project:c:/work/coding-hub', name: 'Coding-Hub' }; const ACADEMY = { key: 'project:d:/sites/academy', name: 'Academy' };
    bots = bots.map((bot) => ({ ...bot, team: HUB })); await paired();
    // One team: the bot's name alone, as before.
    expect(service.channelOf(OPS).channel).toBe('ops');
    const renames = () => fake.requests.filter((request) => request.method === 'PATCH' && /^\/channels\/\d+$/.test(request.path)).length;
    // A bot of another team starts posting: its new channel says its team; the channel that exists is not renamed.
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, team: ACADEMY, discord: {} } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.type === 0).map((channel) => channel.name).sort()).toEqual(['academy-reviewer', 'ops']); expect(renames()).toBe(0);
    expect(fake.messages.some((message) => /\*\*Reviewer \(Academy\)\*\* posts here/.test(message.content))).toBe(true);
    // Still one category: Trace does not make a category for each team.
    expect(fake.channels.filter((channel) => channel.type === 4)).toHaveLength(1);
    // The bot moves to another team: a name that said its old team follows it, with one rename; the other channel is left.
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, team: { key: 'project:e:/shop', name: 'Shop' } } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.type === 0).map((channel) => channel.name).sort()).toEqual(['ops', 'shop-reviewer']); expect(renames()).toBe(1);
    // Nothing changed: nothing is renamed again.
    service.botsChanged(); await service.settled(); expect(renames()).toBe(1);
  });

  it('takes a bot’s channel up again after its removal is undone, or Discord’s record is started again: no second channel, no second welcome (docs/bots.md, section 24.4)', async () => {
    const HUB = { key: 'project:c:/work/coding-hub', name: 'Coding-Hub' }; const ACADEMY = { key: 'project:d:/sites/academy', name: 'Academy' };
    bots = bots.map((bot) => ({ ...bot, team: HUB })); await paired();
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, team: ACADEMY, discord: {} } : bot); service.botsChanged(); await service.settled();
    const texts = () => fake.channels.filter((channel) => channel.type === 0).map((channel) => channel.name).sort(); const welcomes = () => fake.messages.filter((message) => /posts here/.test(message.content)).length;
    const made = () => fake.requests.filter((request) => request.method === 'POST' && /^\/guilds\/\d+\/channels$/.test(request.path)).length; const renames = () => fake.requests.filter((request) => request.method === 'PATCH' && /^\/channels\/\d+$/.test(request.path)).length;
    expect(texts()).toEqual(['academy-reviewer', 'ops']); const opsId = fake.channels.find((channel) => channel.name === 'ops')!.id; const before = { made: made(), welcomes: welcomes() };
    // Ops is removed (its record is forgotten, its channel left in Discord), then brought back with Undo while two teams post: a new channel would be named "coding-hub-ops".
    const all = bots; bots = bots.filter((bot) => bot.id !== OPS); service.botsChanged(); await service.settled(); expect(service.channelOf(OPS).channel).toBeNull(); expect(texts()).toEqual(['academy-reviewer', 'ops']);
    bots = all; service.botsChanged(); await service.settled();
    expect(texts()).toEqual(['academy-reviewer', 'ops']); expect(service.channelOf(OPS).channel).toBe('ops'); expect(fake.channels.find((channel) => channel.name === 'ops')!.id).toBe(opsId);
    expect({ made: made(), welcomes: welcomes(), renames: renames() }).toEqual({ ...before, renames: 0 });
    // Discord's record is started again (no channel on record for any bot): each bot's channel is found by a name that is true of it, the team-led one and the bare one.
    service.close(); const file = path.join(root, STATE_FILE); const state = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify({ ...state, channels: {} }));
    service = make(`http://127.0.0.1:${(fake.server.address() as { port: number }).port}/api/v10`); service.start(); await until(() => service.view().state === 'connected'); await until(() => Boolean(service.channelOf(OPS).channel) && Boolean(service.channelOf(REVIEWER).channel)); await service.settled();
    expect(texts()).toEqual(['academy-reviewer', 'ops']); expect([service.channelOf(OPS).channel, service.channelOf(REVIEWER).channel]).toEqual(['ops', 'academy-reviewer']); expect({ made: made(), welcomes: welcomes(), renames: renames() }).toEqual({ ...before, renames: 0 });
    // A twin's channel from before team names led ("reviewer-academy") is taken up too, and kept, when a bot it is true of starts to post.
    const both = bots; bots = bots.filter((bot) => bot.id !== REVIEWER); service.botsChanged(); await service.settled(); expect(service.channelOf(REVIEWER).channel).toBeNull();
    const kept = fake.channels.find((channel) => channel.name === 'academy-reviewer')!; kept.name = 'reviewer-academy';
    bots = both; service.botsChanged(); await service.settled();
    expect(texts()).toEqual(['ops', 'reviewer-academy']); expect(service.channelOf(REVIEWER).channel).toBe('reviewer-academy'); expect({ made: made(), welcomes: welcomes(), renames: renames() }).toEqual({ ...before, renames: 0 });
    // A channel another bot has is never taken: a second bot named Ops, of a third team, gets its own.
    const TWIN = '99999999-9999-4999-8999-999999999999'; const twin = { id: TWIN, name: 'Ops', team: { key: 'project:e:/shop', name: 'Shop' }, discord: {} }; bots = [...bots, twin]; service.botsChanged(); await service.settled();
    expect(service.channelOf(TWIN).channel).toBe('shop-ops'); expect(made()).toBe(before.made + 1);
  });

  it('renames a bot’s channel with the bot, takes up a channel of the same name, and turns off a bot whose channel was deleted', async () => {
    await paired(); bots = bots.map((bot) => bot.id === OPS ? { ...bot, name: 'Release Ops' } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.find((channel) => channel.type === 0)!.name).toBe('release-ops');
    // Reviewer turned on while a channel of its name already sits under Trace (from an earlier connection): taken up.
    const category = fake.channels.find((channel) => channel.type === 4)!; fake.channels.push({ id: snowflake(), name: 'reviewer', type: 0, parent_id: category.id, guild_id: GUILD });
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, discord: { full: true } } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.name === 'reviewer')).toHaveLength(1); expect(service.channelOf(REVIEWER).channel).toBe('reviewer');
    // Another bot takes the same name in another team (names are a team's own): each channel is named after its team and its bot, so they are told apart.
    const HUB = { key: 'project:c:/work/coding-hub', name: 'Coding-Hub' }; const ACADEMY = { key: 'project:d:/sites/academy', name: 'Academy' };
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, team: HUB } : bot.id === REVIEWER ? { ...bot, name: 'Release Ops', team: ACADEMY } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.type === 0).map((channel) => channel.name).sort()).toEqual(['academy-release-ops', 'coding-hub-release-ops']); expect(service.channelOf(OPS).channel).toBe('coding-hub-release-ops');
    // The twin is renamed: its channel follows it; the one that stays keeps its name, which is still true of it (no rename is spent).
    const before = fake.requests.filter((request) => request.method === 'PATCH' && /^\/channels\/\d+$/.test(request.path)).length;
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, name: 'Reviewer' } : bot); service.botsChanged(); await service.settled();
    expect(fake.channels.filter((channel) => channel.type === 0).map((channel) => channel.name).sort()).toEqual(['academy-reviewer', 'coding-hub-release-ops']);
    expect(fake.requests.filter((request) => request.method === 'PATCH' && /^\/channels\/\d+$/.test(request.path)).length).toBe(before + 1);
    const ops = fake.channels.find((channel) => channel.name === 'coding-hub-release-ops')!; fake.channels = fake.channels.filter((channel) => channel.id !== ops.id); fake.dispatch('CHANNEL_DELETE', { id: ops.id, guild_id: GUILD, type: 0 });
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

  it('a sync that finds a bot’s channel deleted turns the bot off and does not make the channel again', async () => {
    await paired(); fake.channels = fake.channels.filter((channel) => !(channel.type === 0 && channel.name === 'ops')); const made = fake.requests.length;
    service.botsChanged(); await service.settled();
    expect(switchedOff).toEqual([OPS]); expect(service.channelOf(OPS)).toMatchObject({ channel: null, note: expect.stringMatching(/was deleted in Discord/) });
    expect(fake.channels.some((channel) => channel.type === 0 && channel.name === 'ops')).toBe(false);
    expect(fake.requests.slice(made).some((request) => request.method === 'POST')).toBe(false);
  });

  it('a token revoked in the Developer Portal (401) stops Trace and says to replace it', async () => {
    await paired(); fake.token = 'reset in the portal'; const asked = fake.requests.length;
    expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false); expect(service.view().state).toBe('stopped'); expect(service.view().problem).toMatch(/Replace it/);
    expect(await service.alert(OPS, 'R', 'y', false, false)).toBe(false); expect(fake.requests.length - asked).toBe(1);
  });
});

describe('Discord: the review’s fixes', () => {
  const VIEW = String(1 << 10); const ALLOW = String(1024 + 2048 + 65536);
  const overwritesOf = (name: string) => (fake.channels.find((channel) => channel.name === name)?.permission_overwrites ?? []).map((item) => `${item.type}:${item.id}:${item.allow}:${item.deny}`).sort();
  const api = () => `http://127.0.0.1:${(fake.server.address() as { port: number }).port}/api/v10`;

  it('makes the category and each channel private: @everyone may not see them, the bot and the owners may', async () => {
    await paired(); const expected = [`0:${GUILD}:0:${VIEW}`, `1:${fake.user.id}:${ALLOW}:0`, `1:${PERSON.id}:${ALLOW}:0`].sort();
    expect(overwritesOf('Trace')).toEqual(expected); expect(overwritesOf('ops')).toEqual(expected);
    // Made with their overwrites (Manage Channels), so no PUT was needed for them.
    expect(fake.requests.filter((request) => request.method === 'PUT')).toHaveLength(0);
  });

  it('keeps the owners’ access in step: a second owner is let in, a removed one shut out, and a channel taken up is made private', async () => {
    await paired(); const second = { id: '700000000000000003', username: 'sam', global_name: 'Sam' }; fake.members.set(second.id, second);
    const code = (await service.execute({ action: 'discord-pair' })).pairing!.code; fake.say(second, code, '555555555555555555', GUILD);
    await until(() => service.view().owners.length === 2); await service.settled(); await until(() => overwritesOf('ops').some((item) => item.includes(second.id)));
    expect(overwritesOf('Trace').some((item) => item.includes(second.id))).toBe(true);
    await service.execute({ action: 'discord-owner-remove', id: second.id }); await service.settled(); await until(() => !overwritesOf('ops').some((item) => item.includes(second.id)));
    expect(overwritesOf('Trace').some((item) => item.includes(second.id))).toBe(false);
    // A channel already there under Trace (from before) is taken up and made private.
    const category = fake.channels.find((channel) => channel.type === 4)!; fake.channels.push({ id: snowflake(), name: 'reviewer', type: 0, parent_id: category.id, guild_id: GUILD, permission_overwrites: [] });
    bots = bots.map((bot) => bot.id === REVIEWER ? { ...bot, discord: {} } : bot); service.botsChanged(); await service.settled(); await until(() => overwritesOf('reviewer').length === 3);
    expect(overwritesOf('reviewer')).toContain(`0:${GUILD}:0:${VIEW}`);
  });

  it('removing the last owner stops posting, with a note; an owner who left the server is removed and shut out; names follow', async () => {
    fake.members.set(PERSON.id, { username: 'kim', global_name: 'Kim', nick: 'Kim (work)' }); service.close(); service = make(api(), { ownersMs: 100 });
    await paired(); await until(() => service.view().owners[0]?.name === 'Kim (work)');
    fake.members.delete(PERSON.id); await until(() => service.view().owners.length === 0);
    expect(notes.some((note) => /no longer in Kim’s server/.test(note.body))).toBe(true); expect(service.view().warning).toMatch(/No owner is paired now/);
    await service.settled(); await until(() => !overwritesOf('ops').some((item) => item.includes(PERSON.id)));
    const posted = fake.messages.length; expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false); expect(fake.messages.length).toBe(posted);
  });

  it('a message with several six-digit numbers is one wrong try, never a match; webhook messages are ignored', async () => {
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => Boolean(service.view().pairing)); const code = service.view().pairing!.code;
    const packed = Array.from({ length: 50 }, (_, i) => String((Number(code) + i) % 1_000_000).padStart(6, '0')).join(' ');
    fake.say(STRANGER, packed, '555555555555555555', GUILD); await until(() => service.view().pairing?.triesLeft === 4); expect(service.view().owners).toEqual([]);
    fake.say(PERSON, code, '555555555555555555', GUILD, { webhook_id: '800000000000000001' }); await new Promise((resolve) => setTimeout(resolve, 150));
    expect(service.view().owners).toEqual([]); expect(service.view().pairing?.triesLeft).toBe(4);
    fake.say(PERSON, `here ${code}`, '555555555555555555', GUILD); await until(() => service.view().owners.length === 1);
  });

  it('a post cut short says how far it went and tells once; a 403 says to check the permissions, once', async () => {
    await paired(); fake.postsLeft = 1; const told = notes.length;
    expect(await service.result(OPS, 'R', 'line\n'.repeat(700), false)).toBe(false);
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, discord: { full: true } } : bot);
    expect(await service.result(OPS, 'R', 'line\n'.repeat(700), false)).toBe(false); expect(service.view().warning).toMatch(/was cut short: 1 of its 2 messages went/);
    expect(await service.result(OPS, 'R', 'again\n'.repeat(700), false)).toBe(false); expect(notes.length - told).toBe(1);
    fake.postsLeft = null; fake.forbid.add('POST /channels/'); expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false); expect(await service.alert(OPS, 'R', 'y', false, false)).toBe(false);
    expect(service.view().warning).toMatch(/Trace can’t post in #ops: check the bot’s permissions there/); expect(notes.filter((note) => /can’t post in #ops/.test(note.title))).toHaveLength(1);
  });

  it('a 403 while making channels sets the warning and tells once', async () => {
    fake.forbid.add('POST /guilds/'); await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => Boolean(service.view().pairing)); fake.say(PERSON, service.view().pairing!.code, '555555555555555555', GUILD);
    await until(() => /can’t make or change the bots’ channels/.test(service.view().warning ?? '')); service.botsChanged(); await service.settled();
    expect(notes.filter((note) => /can’t change its Discord channels/.test(note.title))).toHaveLength(1);
  });

  it('Try again after a 403 asks Discord again on the same connection, once the permission is fixed', async () => {
    fake.forbid.add('POST /guilds/'); await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite'); expect(service.view().retry).toBe(false);
    fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => Boolean(service.view().pairing)); fake.say(PERSON, service.view().pairing!.code, '555555555555555555', GUILD);
    await until(() => /can’t make or change the bots’ channels/.test(service.view().warning ?? '')); await service.settled(); expect(service.view().retry).toBe(true);
    // Fixed in Discord: without Try again the route stays refused here, so nothing is made.
    fake.forbid.clear(); service.botsChanged(); await service.settled(); expect(service.channelOf(OPS).channel).toBeNull(); expect(service.view().retry).toBe(true);
    const identified = JSON.parse(fs.readFileSync(path.join(root, IDENTIFY_FILE), 'utf8')).count;
    await service.execute({ action: 'discord-retry' }); await service.settled();
    expect(service.channelOf(OPS).channel).toBe('ops'); expect(service.view()).toMatchObject({ state: 'connected', warning: null, retry: false });
    expect(JSON.parse(fs.readFileSync(path.join(root, IDENTIFY_FILE), 'utf8')).count).toBe(identified); expect(fake.live.length).toBe(1);
  });

  it('a 403 on a post offers Try again, and the post goes after it', async () => {
    await paired(); fake.forbid.add('POST /channels/'); expect(await service.alert(OPS, 'R', 'x', false, false)).toBe(false);
    expect(service.view()).toMatchObject({ retry: true, warning: expect.stringMatching(/then choose Try again\.$/) });
    fake.forbid.clear(); expect(await service.alert(OPS, 'R', 'y', false, false)).toBe(false);
    expect((await service.execute({ action: 'discord-retry' })).retry).toBe(false); await service.settled();
    expect(await service.alert(OPS, 'R', 'z', false, false)).toBe(true); expect(service.view().warning).toBeNull();
  });

  it('counts messages in memory and writes them on a timer, not at each message', async () => {
    service.close(); service = make(api(), { flushMs: 200 }); await paired(); const before = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8')).ignored;
    for (let i = 0; i < 5; i++) fake.say(STRANGER, `hello ${i}`, '555555555555555555', GUILD);
    await until(() => service.view().ignored === before + 5); expect(JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8')).ignored).toBe(before);
    await until(() => JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8')).ignored === before + 5);
  });

  it('Try again does not stack connects: only the newest one connects, once', async () => {
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
    for (let i = 0; i < 4; i++) await service.execute({ action: 'discord-retry' });
    await until(() => service.view().state === 'invite'); await new Promise((resolve) => setTimeout(resolve, 300)); expect(fake.live.length).toBe(1);
  });

  it('Disconnect keeps the day’s Gateway count; an unreadable discord.json is said, and not written over', async () => {
    await paired(); await service.execute({ action: 'discord-disconnect' });
    expect(JSON.parse(fs.readFileSync(path.join(root, IDENTIFY_FILE), 'utf8'))).toEqual({ day: '2026-12-09', count: 1 });
    await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => JSON.parse(fs.readFileSync(path.join(root, IDENTIFY_FILE), 'utf8')).count === 2);
    fs.writeFileSync(path.join(root, STATE_FILE), '{ not json'); expect(service.view().warning).toMatch(/can’t read discord.json/);
    fake.say(STRANGER, 'hello', '555555555555555555', GUILD); service.flush(); expect(fs.readFileSync(path.join(root, STATE_FILE), 'utf8')).toBe('{ not json');
  });

  it('refuses a Gateway address off discord.gg, and a pairing code while stopped', async () => {
    fake.gatewayUrl = 'wss://gateway.evil.example'; await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'stopped');
    expect(service.view().problem).toMatch(/not on discord.gg/); expect(fake.connections).toHaveLength(0);
    await expect(service.execute({ action: 'discord-pair' })).rejects.toMatchObject({ code: 'DISCORD_STOPPED' });
  });
});

describe('Discord: notices while Trace is closed', () => {
  const file = () => fs.readFileSync(path.join(root, POSTS_FILE), 'utf8');
  it('gives a bot whose routines run while Trace is closed an address of its own channel, kept encrypted', async () => {
    await paired(); expect(fake.webhooks).toHaveLength(0); expect(service.away(OPS, 'Board', true)).toBeNull();
    bots[0].away = true; service.botsChanged(); await service.settled();
    expect(fake.webhooks).toHaveLength(1); const [hook] = fake.webhooks; expect(hook).toMatchObject({ name: 'Trace', channel_id: fake.channels.find((channel) => channel.name === 'ops')!.id });
    expect(file()).not.toContain(hook.token); expect(file()).toContain('sealed:'); expect(allowed(POSTS_FILE, true)).toBe(false); expect(JSON.stringify(service.view())).not.toContain(hook.token);
    const notice = service.away(OPS, 'The *Board*', true)!; expect(notice.url.endsWith(`/webhooks/${hook.id}/${hook.token}`)).toBe(true);
    expect(notice.done).toBe('Ops finished **The \\*Board\\***. Its answer comes when Trace opens.'); expect(notice.failed).toBe('Ops did not finish **The \\*Board\\***. Trace says why when it opens.');
    // Only what Trace will say more of: Important things says nothing of a run that ended well, unless whole answers are posted.
    expect(service.away(OPS, 'Board', false)!.done).toBeUndefined(); bots[0].discord = { full: true }; expect(service.away(OPS, 'Board', false)!.done).toBeDefined();
    // Once each, and read back after a restart.
    service.botsChanged(); await service.settled(); expect(fake.webhooks).toHaveLength(1);
    // The runner's post needs no bot token.
    expect(await postNotice(notice, true, now)).toBe('sent'); expect(fake.hooked).toHaveLength(1); expect(fake.hooked[0].authorization).toBeUndefined();
  });
  it('deletes the address in Discord when the bot no longer needs it, its last owner leaves, or Discord is disconnected', async () => {
    await paired(); const on = async () => { bots[0].away = true; service.botsChanged(); await service.settled(); expect(fake.webhooks).toHaveLength(1); };
    await on(); bots[0].away = false; service.botsChanged(); await service.settled(); expect(fake.webhooks).toHaveLength(0); expect(JSON.parse(file())).toEqual({ hooks: {} });
    await on(); bots = [{ ...bots[0], discord: null }]; service.botsChanged(); await service.settled(); expect(fake.webhooks).toHaveLength(0); expect(service.away(OPS, 'Board', true)).toBeNull();
    bots[0].discord = {}; await on(); await service.execute({ action: 'discord-owner-remove', id: PERSON.id }); expect(service.away(OPS, 'Board', true)).toBeNull(); await service.settled(); expect(fake.webhooks).toHaveLength(0);
  });
  it('leaves none in Discord that it could not keep', async () => {
    await paired(); fs.mkdirSync(path.join(root, POSTS_FILE)); bots[0].away = true; service.botsChanged(); await service.settled(); expect(fake.webhooks).toHaveLength(0); expect(service.away(OPS, 'Board', true)).toBeNull();
    fs.rmdirSync(path.join(root, POSTS_FILE)); const setPost = service.store.setPost.bind(service.store); service.store.setPost = () => { throw new Error('disk full'); };
    service.botsChanged(); await service.settled(); expect(fake.requests.some((item) => item.path.endsWith('/webhooks'))).toBe(true); expect(fake.webhooks).toHaveLength(0); service.store.setPost = setPost;
  });
  it('disconnects without leaving an address behind', async () => {
    await paired(); bots[0].away = true; service.botsChanged(); await service.settled(); await service.execute({ action: 'discord-disconnect' });
    expect(fake.webhooks).toHaveLength(0); expect(fs.existsSync(path.join(root, POSTS_FILE))).toBe(false); expect(service.away(OPS, 'Board', true)).toBeNull();
  });
  it('keeps none that Discord made while Trace disconnected, and leaves it nowhere', async () => {
    await paired(); let answer!: () => void; fake.holdHook = new Promise<void>((resolve) => { answer = resolve; });
    bots[0].away = true; service.botsChanged(); await until(() => fake.webhooks.length === 1); await service.execute({ action: 'discord-disconnect' });
    answer(); await service.settled(); expect(fake.webhooks).toHaveLength(0); expect(fs.existsSync(path.join(root, POSTS_FILE))).toBe(false);
  });
  it('takes up its own already in the channel rather than making more, and leaves other people’s alone', async () => {
    await paired(); const channel = fake.channels.find((item) => item.name === 'ops')!.id; const token = 'k'.repeat(60);
    const theirs = { id: snowflake(), token: `a${token}`, channel_id: channel, name: 'Trace', user: PERSON.id }; const mine = [1, 2].map((n) => ({ id: snowflake(), token: `${n}${token}`, channel_id: channel, name: 'Trace' }));
    fake.webhooks = [theirs, ...mine]; bots[0].away = true; service.botsChanged(); await service.settled();
    expect(fake.webhooks.map((hook) => hook.id)).toEqual([theirs.id, mine[0].id]); expect(service.away(OPS, 'Board', true)!.url).toContain(mine[0].token);
  });
  it('leaves no spare behind when Discord’s answer to making one is lost', async () => {
    await paired(); fake.loseHooks = 1; bots[0].away = true; service.botsChanged(); await service.settled();
    expect(fake.requests.filter((item) => item.method === 'POST' && item.path.endsWith('/webhooks'))).toHaveLength(1); expect(fake.webhooks).toHaveLength(1); expect(service.away(OPS, 'Board', true)!.url).toContain(fake.webhooks[0].token);
  });
  it('makes another when the runner found it deleted, and says which permission is missing', async () => {
    await paired(); bots[0].away = true; service.botsChanged(); await service.settled(); const [first] = fake.webhooks; fake.webhooks = [];
    service.awayGone(OPS); await service.settled(); expect(fake.webhooks).toHaveLength(1); expect(service.away(OPS, 'Board', true)!.url).toContain(fake.webhooks[0].id); expect(fake.webhooks[0].id).not.toBe(first.id);
    fake.webhooks = []; fake.forbid.add('POST /channels/'); service.awayGone(OPS); await service.settled(); expect(service.view().warning).toContain('Manage Webhooks'); expect(service.away(OPS, 'Board', true)).toBeNull();
  });
});
