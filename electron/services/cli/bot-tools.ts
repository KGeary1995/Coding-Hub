import { z } from 'zod';
import type { Bot } from '../../../shared/bots';
import { channelLabel, MAX_CHANNEL_MESSAGE } from '../../../shared/bot-channel';
import { ENGINE_TITLE } from '../../../shared/engine-use';
import type { ChannelBot, ChannelRun } from '../bots/service';
import { HubError } from './engine-adapter';
import { AT_FILE } from '../../../shared/at-file';
import { AT_FILE_REFUSED, seen, seenClose } from './shown-text';

/**
 * The bot tools (served by the channel tools' MCP server, under the same setting; docs/bots.md, section 26): an agent in
 * a channel sees its project's bots, and those the person let agents message get a message from it, or are read. What it
 * sends is a request from an agent, never the person's words. To pass on what the person said, it asks: the person is
 * shown the text and presses Send as me, or not. No tool can press it.
 */
export interface BotToolsHost {
  /** Whether a session is a bot's own chat, which hands work on its own way: never a channel here, also while a tile shows it. */
  botChat(sessionId: string): boolean;
  /** The folder a run works in: its project's bots are those it reaches. */
  folderOf(runId: string): string | null;
  bots(folder: string): ChannelBot[];
  /** The bot of that name, when it takes messages from this project's channels (`reading`: may be read, also while paused); throws why not. */
  bot(folder: string, name: string, reading?: boolean): ChannelBot;
  message(folder: string, name: string, from: { sessionId: string; channel: number; title: string; apart?: boolean; asks?: boolean }, text: string): { name: string; ahead: number };
  /** What became of the last message this channel sent the bot. */
  run(botId: string, sessionId: string): ChannelRun | null;
  /** The last `count` replies in the bot's chat; an added agent's, only what its runs answered. */
  replies(bot: Bot, count: number): string[];
  /** Whether a reply is under way in the bot's chat, and what it waits for the person to answer. */
  working(bot: Bot): boolean; waiting(bot: Bot): string | null;
  /** What it is running now, by name. */
  doing(bot: Bot): string | null;
  /** Shows the person the text, with Send as me; false while an earlier one of this channel's waits, or they said no to this one. */
  askAsPerson(from: { sessionId: string; label: string }, bot: ChannelBot, folder: string, text: string): 'asked' | 'open' | 'declined';
  /** Whether the person still has one of this channel's to that bot before them. */
  asking(sessionId: string, botId: string): boolean;
}
export type BotAction = 'bot-list' | 'bot-message' | 'bot-read' | 'bot-wait';
const bot = z.string().trim().min(1).max(100);
const listSchema = z.object({}).strict();
const messageSchema = z.object({ bot, text: z.string().trim().min(1).max(MAX_CHANNEL_MESSAGE), as_person: z.boolean().default(false) }).strict();
const readSchema = z.object({ bot, replies: z.number().int().min(1).max(20).default(1) }).strict();
const waitSchema = z.object({ bot, timeoutSeconds: z.number().int().min(1).max(1800).default(600) }).strict();
/** How often a wait looks, in its first minute and after: a run may end in several ways (its reply, a pause, Stop, a timeout), and this sees them all. */
const LOOK_MS = 500; const LATER_LOOK_MS = 2000;

/** `still`: throws once a wait may not go on (the tools turned off, its agent gone). `reaches`: whether this channel may reach a bot, which one an assistant outside Trace may control does only where that assistant may (Connector.botLimits); `build`: whether that bot may change files for it. */
export async function runBotTool(host: BotToolsHost, caller: { runId: string; sessionId: string; channel: number; name: string; /** An assistant outside Trace may control it. */ apart?: boolean }, action: BotAction, body: unknown, still: () => void = () => {}, reaches: (bot: Bot, build?: boolean) => boolean = () => true): Promise<unknown> {
  const folder = host.folderOf(caller.runId); if (!folder) throw new HubError('BOT_TOOLS_FOLDER', 'Trace cannot tell which project this channel works in.');
  const find = (name: string, reading?: boolean) => {
    const found = host.bot(folder, name, reading); if (!reaches(found.bot)) throw new HubError('CHANNEL_TOOLS_SHARED', `${found.name} is out of reach from here: an assistant outside Trace may control this channel, so it only reaches bots whose project that assistant controls, on an account it may use (Settings → Phone and computers → Assistants).`); return found;
  };
  if (action === 'bot-list') {
    listSchema.parse(body);
    return { bots: host.bots(folder).filter((item) => reaches(item.bot)).map(({ bot: item, name, takes, builds }) => ({ name, ...(item.title ? { title: item.title } : {}), agent: item.engine.engine === 'custom' ? 'An added agent' : ENGINE_TITLE[item.engine.engine], ...(host.doing(item) ? { doing: host.doing(item) } : {}), ...(host.waiting(item) ? { waitingForThePerson: true } : {}), takesMessages: takes === true, ...(builds && reaches(item, true) ? { changesFilesForYou: 'in its own copy of the project' } : {}), ...(takes === true ? {} : { why: takes }) })) };
  }
  if (action === 'bot-message') {
    const request = messageSchema.parse(body);
    // What cannot be seen is left out first, so the text the person is shown is all of what is sent; and no @file, which an agent would open unasked.
    const text = request.as_person ? seenClose(request.text) : seen(request.text);
    if (!text) throw new HubError('BOT_TOOLS_TEXT', 'There is nothing in it to send.');
    if (text.length > MAX_CHANNEL_MESSAGE) throw new HubError('BOT_TOOLS_TEXT', `A message holds ${MAX_CHANNEL_MESSAGE.toLocaleString('en')} characters, a tab counting as four.`);
    if (AT_FILE.test(text)) throw new HubError('BOT_TOOLS_AT_SIGN', AT_FILE_REFUSED);
    const target = find(request.bot);
    const builds = target.builds && reaches(target.bot, true);
    if (!request.as_person) { const { name, ahead } = host.message(folder, request.bot, { sessionId: caller.sessionId, channel: caller.channel, title: caller.name, ...(caller.apart ? { apart: true } : {}), ...(target.builds && !builds ? { asks: true } : {}) }, text); return { sent: true, bot: name, message: `${ahead ? `${ahead} ahead of it. ` : ''}${builds ? 'It can read the project, and change files, run the checks and commit in its own copy; it never pushes' : `It can read the project, but is not let change files${target.builds ? ' for this channel, as an assistant outside Trace that may control it still asks the person first in this project' : ''}`}: what would need an approval is declined, and nobody is asked. wait_for_bot gives its answer.` }; }
    const asked = host.askAsPerson({ sessionId: caller.sessionId, label: channelLabel(caller.channel, caller.name) }, target, folder, text);
    if (asked === 'open') throw new HubError('BOT_TOOLS_ASKED', 'The person has not answered your last one yet. Wait for that.');
    if (asked === 'declined') throw new HubError('BOT_TOOLS_DECLINED', 'The person said no to sending that. Do not ask again unless they tell you to.');
    return { sent: false, asked: true, bot: target.name, message: `The person is shown your text, with Send as me and Cancel. Only they can send it, as their own message to ${target.name}. You are told in your channel what they chose.` };
  }
  if (action === 'bot-read') { const request = readSchema.parse(body); const target = find(request.bot, true); return { bot: target.name, replies: host.replies(target.bot, request.replies), ...(target.bot.engine.engine === 'custom' ? { note: 'It runs an added agent, whose chat Trace does not keep: these are its answers to its runs (messages from channels, routines, jobs), not to what the person wrote to it.' } : {}) }; }
  const request = waitSchema.parse(body); const target = find(request.bot, true); const since = Date.now(); const until = since + request.timeoutSeconds * 1000; let own = false; let worked = false;
  for (;;) {
    // Looked at again each time: turned off meanwhile, its answer is no longer this channel's to read.
    still(); if (find(request.bot, true).bot.id !== target.bot.id) throw new HubError('BOT_TOOLS_REFUSED', `${target.name} is another bot now.`);
    if (host.asking(caller.sessionId, target.bot.id)) return { bot: target.name, outcome: 'waiting', waiting: 'The person has not answered Send as me yet. You are told in your channel when they do.' };
    const run = host.run(target.bot.id, caller.sessionId); const working = host.working(target.bot); const waiting = host.waiting(target.bot); const ended = run && { note: run.note, ...(run.reply ? { reply: run.reply } : {}) };
    // This channel's own message: how it went, and the answer.
    if (own && run && !run.going) return { bot: target.name, outcome: run.result, ...ended };
    if (waiting && (run?.going || working)) return { bot: target.name, outcome: 'waiting', waiting };
    // Nothing under way: a turn the person's message began just ended (read_bot reads it), or there was none to wait for.
    if (!run?.going && !working) return { bot: target.name, outcome: worked ? 'turn-ended' : 'idle', ...(run ? { yourLast: { outcome: run.result, ...ended } } : {}) };
    if (Date.now() >= until) return { bot: target.name, outcome: 'timeout', ...(run?.going ? { note: run.note } : {}) };
    own ||= Boolean(run?.going); worked = true; await new Promise((resolve) => setTimeout(resolve, Math.min(Date.now() - since < 60_000 ? LOOK_MS : LATER_LOOK_MS, Math.max(1, until - Date.now()))));
  }
}
