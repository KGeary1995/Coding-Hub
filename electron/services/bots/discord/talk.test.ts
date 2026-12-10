import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatEvent, ChatImage } from '../../../../shared/chat';
import { DISCORD_TURNS_PER_DAY, type DiscordLevel } from '../../../../shared/bot-discord';
import { HubError } from '../../cli/engine-adapter';
import { FakeDiscord } from './discord.fixture';
import { DiscordService } from './service';
import { STATE_FILE } from './store';
import type { TalkBot, TalkHost } from './talk';

const TOKEN = 'MTA5ODc2NTQzMjEwOTg3NjU0MzIx' + '.GaBcDe.' + 'abcdefghijklmnopqrstuvwxyz0123456789AB';
const OPS = '11111111-1111-4111-8111-111111111111'; const CODEX = '22222222-2222-4222-8222-222222222222';
const OPS_CHAT = '33333333-3333-4333-8333-333333333333'; const RUN = '44444444-4444-4444-8444-444444444444';
const GUILD = '900000000000000001'; const PERSON = { id: '700000000000000001', username: 'kim', global_name: 'Kim' }; const STRANGER = { id: '700000000000000002', username: 'someone' };
const cipher = { available: () => true, encrypt: (text: string) => `sealed:${Buffer.from(text).toString('base64')}`, decrypt: (value: string) => Buffer.from(value.slice(7), 'base64').toString() };
const until = async (check: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 10)); } };
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let root = ''; let fake: FakeDiscord; let api = ''; let service: DiscordService; let now = new Date('2026-12-09T10:00:00');
let bots: TalkBot[]; let turns: { botId: string; text: string; images: ChatImage[]; level: DiscordLevel; marker: string }[]; let answer: 'sent' | 'held' | 'busy';
let answers: { requestId: string; allow: boolean; allowEdits?: boolean; answers?: Record<string, string> }[]; let did: string[]; let notes: { title: string; body: string }[]; let routineIn: boolean; let downloads: string[];
function talkHost(): TalkHost {
  return {
    turn: async (botId, text, images, level, marker) => { if (answer === 'sent') turns.push({ botId, text, images, level, marker }); return answer; },
    run: async (botId, routine) => { if (routine === 'Broken') throw new HubError('ROUTINE_BUSY', 'This routine’s last run is still going.'); did.push(`run ${routine}`); },
    pause: (botId, paused) => { did.push(`${paused ? 'pause' : 'resume'} ${botId}`); }, resumeAll: () => { did.push('resume all'); }, stop: () => { did.push('stop'); },
    status: () => '**Ops** is idle.', routineIn: () => routineIn,
    answer: (reference, requestId, allow, allowEdits, given) => { if (requestId === 'gone') throw new HubError('ANSWERED', 'That request was already answered.'); answers.push({ requestId, allow, ...(allowEdits ? { allowEdits } : {}), ...(given ? { answers: given } : {}) }); },
    notify: (title, body) => notes.push({ title, body }),
    download: async (url) => { downloads.push(url); if (url.includes('big')) return new Uint8Array(6 * 1024 * 1024); if (url.includes('text')) return Uint8Array.from([104, 105]); return PNG; },
    timing: { retryMs: 50, approvalMs: () => 150 },
  };
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-talk-')); fake = new FakeDiscord(TOKEN); api = (await fake.listen()).api; fake.heartbeatInterval = 60_000;
  bots = [{ id: OPS, name: 'Ops', discord: {}, engine: 'claude', permissions: 'full', chatSessionId: OPS_CHAT, routines: ['Morning check', 'Broken'], minutesPerRun: 30 },
    { id: CODEX, name: 'Coder', discord: {}, engine: 'codex', permissions: 'edits', chatSessionId: '55555555-5555-4555-8555-555555555555', routines: [], minutesPerRun: 30 }];
  turns = []; answer = 'sent'; answers = []; did = []; notes = []; routineIn = false; downloads = []; now = new Date('2026-12-09T10:00:00');
  fake.members.set(PERSON.id, { username: PERSON.username, global_name: PERSON.global_name });
  service = make();
});
afterEach(async () => { service.close(); await fake.close(); fs.rmSync(root, { recursive: true, force: true }); });
const make = () => new DiscordService(root, { version: '1.70.0', cipher, api, bots: () => bots, switchOff: () => {}, notify: () => {}, changed: () => {}, open: () => {}, now: () => now, gateway: { random: () => 0.5, backoff: () => 20, invalidWait: () => 20 }, talk: talkHost() });
async function paired() {
  await service.execute({ action: 'discord-connect', token: TOKEN }); await until(() => service.view().state === 'invite');
  fake.join({ id: GUILD, name: 'Kim’s server' }); await until(() => service.view().state === 'pairing');
  fake.say(PERSON, service.view().pairing!.code, '555555555555555555', GUILD);
  await until(() => service.view().state === 'connected'); await until(() => Boolean(service.channelOf(OPS).channel) && Boolean(service.channelOf(CODEX).channel)); await service.settled();
}
const channelOf = (name: string) => fake.channels.find((channel) => channel.type === 0 && channel.name === name)!.id;
const posts = (channel: string) => fake.messages.filter((message) => message.channel_id === channel);
const last = (channel: string) => posts(channel).at(-1);
/** The bot's chat as main.ts hands its events on. */
const chat = (event: ChatEvent, session = OPS_CHAT) => service.chatEvent(session, RUN, event);
const reply = (text: string) => { chat({ type: 'user', text: turns.at(-1)!.text, images: 0 }); chat({ type: 'assistant', messageId: 'm1', blocks: [{ type: 'text', text }] }); chat({ type: 'done', isError: false, error: null }); };

describe('Discord: owners’ messages become turns in the bot’s chat', () => {
  it('sends an owner’s message with its first line, capped at Ask; the reply comes back masked; typing while it works', async () => {
    await paired(); const ops = channelOf('ops');
    fake.say(PERSON, 'How did last night’s build go?', ops, GUILD); await until(() => turns.length === 1);
    expect(turns[0]).toMatchObject({ botId: OPS, level: 'ask', marker: '[Discord · Kim]', text: '[Discord · Kim]\nHow did last night’s build go?' });
    await until(() => fake.typing.includes(ops));
    reply('It passed. The key was sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 though.');
    await until(() => /It passed/.test(last(ops)?.content ?? '')); expect(last(ops)!.content).toContain('[redacted]'); expect(last(ops)!.content).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(last(ops)!.allowed_mentions).toEqual({ parse: [] }); expect(service.view().turnsToday).toBe(1);
  });

  it('a done before the chat took the message is not its end; Allow edits only when chosen and the bot allows it', async () => {
    await paired(); const ops = channelOf('ops');
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, discord: { level: 'edits' } } : bot);
    fake.say(PERSON, 'tidy the readme', ops, GUILD); await until(() => turns.length === 1); expect(turns[0].level).toBe('edits');
    chat({ type: 'done', isError: false, error: null }); await new Promise((resolve) => setTimeout(resolve, 100)); expect(posts(ops).some((message) => /ended without/.test(message.content))).toBe(false);
    reply('Done.'); await until(() => last(ops)?.content === 'Done.');
    bots = bots.map((bot) => bot.id === OPS ? { ...bot, permissions: 'ask' } : bot);
    fake.say(PERSON, 'and the changelog', ops, GUILD); await until(() => turns.length === 2); expect(turns[1].level).toBe('ask');
  });

  it('ignores strangers, bots and webhooks in a bot’s channel: only counted', async () => {
    await paired(); const ops = channelOf('ops');
    fake.say(STRANGER, 'hello', ops, GUILD); fake.say({ id: '700000000000000003', username: 'other', bot: true }, 'beep', ops, GUILD); fake.say(PERSON, 'from a hook', ops, GUILD, { webhook_id: '1' });
    await until(() => service.view().ignored === 1); await new Promise((resolve) => setTimeout(resolve, 100)); expect(turns).toEqual([]);
  });

  it('one turn at a time: a second message waits for the reply; a busy bot says so once and is tried again', async () => {
    await paired(); const ops = channelOf('ops');
    fake.say(PERSON, 'first', ops, GUILD); await until(() => turns.length === 1);
    fake.say(PERSON, 'second', ops, GUILD); await new Promise((resolve) => setTimeout(resolve, 100)); expect(turns).toHaveLength(1);
    reply('One.'); await until(() => turns.length === 2); expect(turns[1].text).toContain('second'); reply('Two.');
    await until(() => last(ops)?.content === 'Two.');
    answer = 'busy'; fake.say(PERSON, 'third', ops, GUILD); await until(() => posts(ops).some((message) => message.content === 'Busy with a routine; I’ll answer after.'));
    await new Promise((resolve) => setTimeout(resolve, 150)); expect(posts(ops).filter((message) => /Busy with a routine/.test(message.content))).toHaveLength(1);
    answer = 'sent'; await until(() => turns.length === 3); expect(turns[2].text).toContain('third');
  });

  it('stops at 60 turns a day per bot, counted in discord.json', async () => {
    await paired(); const ops = channelOf('ops');
    const state = JSON.parse(fs.readFileSync(path.join(root, STATE_FILE), 'utf8')); state.today = { day: '2026-12-09', turns: { [OPS]: DISCORD_TURNS_PER_DAY }, approvals: 0 }; fs.writeFileSync(path.join(root, STATE_FILE), JSON.stringify(state));
    fake.say(PERSON, 'one more?', ops, GUILD); await until(() => /its 60 messages from Discord today/.test(last(ops)?.content ?? '')); expect(turns).toEqual([]);
    now = new Date('2026-12-10T08:00:00'); fake.say(PERSON, 'new day', ops, GUILD); await until(() => turns.length === 1);
  });

  it('pictures only from Discord’s hosts, 4 at most, sniffed; other files are not sent', async () => {
    await paired(); const ops = channelOf('ops');
    const picture = (name: string, url: string, size = 100) => ({ id: name, filename: `${name}.png`, size, url, content_type: 'image/png' });
    fake.say(PERSON, 'look', ops, GUILD, { attachments: [picture('a', 'https://cdn.discordapp.com/attachments/1/2/a.png'), picture('b', 'https://evil.example/b.png'), picture('c', 'https://media.discordapp.net/attachments/1/2/text.png'), picture('d', 'https://cdn.discordapp.com/big.png', 6 * 1024 * 1024), picture('e', 'https://cdn.discordapp.com/e.png'), { id: 'f', filename: 'notes.pdf', size: 10, url: 'https://cdn.discordapp.com/notes.pdf', content_type: 'application/pdf' }] });
    await until(() => turns.length === 1);
    // a and c fetched (c is not a picture by its bytes); b not on Discord's hosts; d too big; e is the fifth.
    expect(downloads).toEqual(['https://cdn.discordapp.com/attachments/1/2/a.png', 'https://media.discordapp.net/attachments/1/2/text.png']);
    expect(turns[0].images).toEqual([{ mediaType: 'image/png', data: Buffer.from(PNG).toString('base64') }]);
    const said = posts(ops).map((message) => message.content).join('\n'); expect(said).toMatch(/Send files from Trace for now/); expect(said).toMatch(/first 4 pictures/); expect(said).toMatch(/3 pictures could not be used/);
  });

  it('a Codex bot is refused, saying why; commands still work for it', async () => {
    await paired(); const coder = channelOf('coder');
    fake.say(PERSON, 'fix the bug', coder, GUILD); await until(() => /only Claude Code reliably asks/.test(last(coder)?.content ?? '')); expect(turns).toEqual([]);
    fake.say(PERSON, 'pause', coder, GUILD); await until(() => did.includes(`pause ${CODEX}`));
  });
});

describe('Discord: commands', () => {
  it('help, status, pause, resume, run, stop and resume all, answered by Trace without the agent', async () => {
    await paired(); const ops = channelOf('ops');
    fake.say(PERSON, 'help', ops, GUILD); await until(() => /Commands:/.test(last(ops)?.content ?? '')); expect(last(ops)!.content).toMatch(/Routines: Morning check, Broken/);
    fake.say(PERSON, 'Status', ops, GUILD); await until(() => /is idle/.test(last(ops)?.content ?? '')); expect(last(ops)!.content).toMatch(/Messages from Discord today: 0 of 60/);
    fake.say(PERSON, '/pause', ops, GUILD); await until(() => did.includes(`pause ${OPS}`));
    fake.say(PERSON, 'resume', ops, GUILD); await until(() => did.includes(`resume ${OPS}`));
    fake.say(PERSON, 'run morning check', ops, GUILD); await until(() => did.includes('run Morning check')); await until(() => /Running Morning check now/.test(last(ops)?.content ?? ''));
    fake.say(PERSON, 'run Broken', ops, GUILD); await until(() => /Not done: This routine’s last run is still going/.test(last(ops)?.content ?? ''));
    fake.say(PERSON, 'stop', ops, GUILD); await until(() => did.includes('stop')); fake.say(PERSON, 'resume all', ops, GUILD); await until(() => did.includes('resume all'));
    expect(turns).toEqual([]);
    // Not a routine's name: a message to the bot.
    fake.say(PERSON, 'run the tests please', ops, GUILD); await until(() => turns.length === 1);
  });
});

describe('Discord: approvals as buttons', () => {
  const permission = (requestId: string, extra: Partial<Extract<ChatEvent, { type: 'permission' }>> = {}): ChatEvent => ({ type: 'permission', requestId, toolName: 'Bash', description: 'npm test', input: { command: 'npm test' }, canAllowEdits: true, ...extra });
  const customIds = (message: { components?: unknown[] } | undefined) => ((message?.components ?? []) as { components: { custom_id: string; label: string; style: number }[] }[]).flatMap((row) => row.components);
  async function asked(requestId = 'r1', extra: Partial<Extract<ChatEvent, { type: 'permission' }>> = {}) {
    await paired(); const ops = channelOf('ops'); fake.say(PERSON, 'run the tests', ops, GUILD); await until(() => turns.length === 1); chat({ type: 'user', text: turns[0].text, images: 0 });
    chat(permission(requestId, extra)); await until(() => customIds(last(ops)).length > 0); return { ops, message: last(ops)! };
  }

  it('posts Yes, No and Allow edits; an owner’s Yes answers it and updates the message within the interaction', async () => {
    const { ops, message } = await asked(); expect(message.content).toMatch(/\*\*Ops\*\* wants to:\n```\nBash: npm test\n```/);
    const buttons = customIds(message); expect(buttons.map((button) => [button.label, button.style])).toEqual([['Yes', 3], ['No', 4], ['Yes, and allow edits for this chat', 2]]);
    expect(buttons[0].custom_id).toMatch(/^ap:[0-9a-f]{32}:y$/);
    fake.press(PERSON, buttons[0].custom_id, ops, GUILD, message.id); await until(() => fake.callbacks.length === 1);
    expect(answers).toEqual([{ requestId: 'r1', allow: true }]);
    expect(fake.callbacks[0].body).toMatchObject({ type: 7, data: { components: [] } }); expect(String(fake.callbacks[0].body.data!.content)).toMatch(/Approved by Kim, \d\d:\d\d\./);
    expect(notes).toEqual([{ title: 'Approved from Discord', body: 'Ops: Bash: npm test' }]); expect(service.view().approvalsToday).toBe(1);
    // Pressed again (the nonce is used up): told only to the presser.
    fake.press(PERSON, buttons[1].custom_id, ops, GUILD, message.id); await until(() => fake.callbacks.length === 2);
    expect(fake.callbacks[1].body).toMatchObject({ type: 4, data: { flags: 64, content: 'This was answered already, or it waited too long.' } }); expect(answers).toHaveLength(1);
  });

  it('No and Allow edits map to their answers; someone else’s press is refused, only to them', async () => {
    const { ops, message } = await asked(); const buttons = customIds(message);
    fake.press(STRANGER, buttons[0].custom_id, ops, GUILD); await until(() => fake.callbacks.length === 1);
    expect(fake.callbacks[0].body).toMatchObject({ type: 4, data: { flags: 64, content: 'Only the owner can answer.' } }); expect(answers).toEqual([]);
    fake.press(PERSON, buttons[2].custom_id, ops, GUILD); await until(() => answers.length === 1); expect(answers[0]).toEqual({ requestId: 'r1', allow: true, allowEdits: true });
    chat(permission('r2')); await until(() => customIds(last(ops)).length > 0 && last(ops)!.id !== message.id);
    fake.press(PERSON, customIds(last(ops))[1].custom_id, ops, GUILD); await until(() => answers.length === 2); expect(answers[1]).toEqual({ requestId: 'r2', allow: false });
    await until(() => notes.some((note) => note.title === 'Declined from Discord'));
  });

  it('answered in Trace: the message says so and loses its buttons; nobody answering counts as No', async () => {
    const { ops, message } = await asked();
    chat({ type: 'permission-done', requestId: 'r1' }); await until(() => /Answered in Trace\./.test(fake.messages.find((item) => item.id === message.id)!.content));
    expect(fake.messages.find((item) => item.id === message.id)!.components).toEqual([]);
    chat(permission('r2')); await until(() => answers.length === 1); expect(answers[0]).toEqual({ requestId: 'r2', allow: false });
    await until(() => posts(ops).some((item) => /No answer in 15 min, so I said no\./.test(item.content)));
  });

  it('a question with up to 5 choices gets a button each; more is answered in Trace', async () => {
    const question = (options: number) => ({ toolName: 'AskUserQuestion', description: '', canAllowEdits: false, input: { questions: [{ question: 'Which branch?', header: 'Branch', multiSelect: false, options: Array.from({ length: options }, (_, index) => ({ label: `b${index}`, description: '' })) }] } });
    const { ops, message } = await asked('q1', question(3));
    expect(customIds(message).map((button) => button.label)).toEqual(['b0', 'b1', 'b2']); expect(message.content).toMatch(/asks:\n```\nWhich branch\?/);
    fake.press(PERSON, customIds(message)[1].custom_id, ops, GUILD); await until(() => answers.length === 1); expect(answers[0]).toEqual({ requestId: 'q1', allow: true, answers: { 'Which branch?': 'b1' } });
    chat({ type: 'permission', requestId: 'q2', ...question(6) } as ChatEvent); await until(() => /Answer in Trace/.test(last(ops)?.content ?? '')); expect(customIds(last(ops))).toEqual([]);
  });

  it('a routine’s approvals go to Discord; the person’s own turns’ do not', async () => {
    await paired(); const ops = channelOf('ops');
    chat(permission('own')); await new Promise((resolve) => setTimeout(resolve, 150)); expect(posts(ops).some((message) => /wants to/.test(message.content))).toBe(false);
    routineIn = true; chat(permission('routine')); await until(() => posts(ops).some((message) => /wants to/.test(message.content)));
  });
});

describe('Discord: catching up after Trace was closed', () => {
  it('answers owners’ messages sent while it was closed, late, oldest first, once', async () => {
    await paired(); const ops = channelOf('ops');
    fake.say(PERSON, 'before', ops, GUILD); await until(() => turns.length === 1); reply('Ok.'); await until(() => last(ops)?.content === 'Ok.');
    service.close(); service = make();
    fake.missed(PERSON, 'while closed one', ops); fake.missed(STRANGER, 'not an owner', ops); fake.missed(PERSON, 'status', ops);
    service.start(); await until(() => turns.length === 2);
    expect(turns[1].text).toBe('[Discord · Kim] (sent while Trace was closed)\nwhile closed one');
    await until(() => posts(ops).some((message) => /^\(sent while Trace was closed\) \*\*Ops\*\* is idle/.test(message.content)));
    reply('Late answer.'); await until(() => /^\(sent while Trace was closed\)\n\nLate answer\.$/.test(last(ops)?.content ?? ''));
    // A reconnect reads nothing twice.
    service.close(); service = make(); service.start(); await until(() => service.view().state === 'connected'); await new Promise((resolve) => setTimeout(resolve, 200)); expect(turns).toHaveLength(2);
  });
});
