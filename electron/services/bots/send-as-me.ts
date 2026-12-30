import type { ConnectorAsk } from '../../../shared/connector';
import { ENGINE_TITLE } from '../../../shared/engine-use';
import { othersText } from '../../../shared/at-file';
import { folderName } from '../../../shared/channel-name';
import type { Bot, BotLevel } from '../../../shared/bots';
import { HubError } from '../cli/engine-adapter';
import { ConnectorAsks } from '../connector/asks';
import type { Bound } from './chats';
import type { ChannelBot } from './service';

/** Which agent a bot runs: every added one is `custom`, told apart by its id. */
const agentOf = ({ engine }: Bot) => engine.engine === 'custom' ? `custom:${engine.agent}` : engine.engine;
const LEVELS: Record<BotLevel, string> = { ask: 'Ask', edits: 'Allow edits', full: 'Full access' };
/** How long the same text to the same bot is not asked again after a no, so an agent cannot wear the person down. */
const DECLINED_MS = 10 * 60_000;
export interface SendAsMeHost {
  /** The bot again as it is when the person answers; throws why it may not be messaged now. */
  bot(folder: string, name: string): ChannelBot;
  /** Whether its chat is open as a channel, where the person writes themselves. */
  open(bot: Bot): boolean;
  /** The person's own message to a bot, as from its page; `bound`: what it still has to pass as it goes out. */
  say(botId: string, text: string, bound: Bound): Promise<{ queued?: true }>;
  /** A line from Trace in the asking channel. */
  tell(sessionId: string, text: string): void;
  /** Something waits for the person: an alert, here and on phones. */
  asked(title: string, body: string, botId: string): void;
  /** What waits changed: the window and phones read it again. */
  changed(): void;
}
/**
 * "Send as me" (docs/bots.md, section 26): an agent in a channel was told to pass something on ("tell Bram yes"). The
 * person is shown exactly that text, over whatever page is open, or on a phone that may start and stop agents, and only
 * their Send as me makes it their message to the bot. Asked, decided once and ended as an assistant's request is
 * (ConnectorAsks): bound to the text shown, for 10 minutes, in memory only.
 */
export class SendAsMe {
  private asks: ConnectorAsks; private to = new Map<string, { sessionId: string; botId: string; name: string; same: string }>(); private declined = new Map<string, number>();
  constructor(private host: SendAsMeHost) {
    this.asks = new ConnectorAsks(() => host.changed(), (ask, result) => {
      const to = this.to.get(ask.id); this.to.delete(ask.id); if (!to) return;
      if (result === 'declined') this.declined.set(to.same, Date.now() + DECLINED_MS);
      const what = result === 'done' ? `The person sent your message to ${to.name} as their own. ${ask.detail}` : result === 'declined' ? `The person chose not to send your message to ${to.name}. Do not ask again unless they tell you to.` : result === 'expired' ? `The person did not answer within 10 minutes, so your message to ${to.name} was not sent.` : `Your message to ${to.name} was not sent: ${ask.why || 'Trace could not do that.'}`;
      this.tell(to.sessionId, what.trim());
    });
  }
  /** Why something was not sent can hold a line a CLI printed: no @file in it opens in the asking agent. */
  private tell(sessionId: string, text: string) { this.host.tell(sessionId, `[Message from Trace: not the person]\n${othersText(text)}`); }
  /** What waits for the person, oldest first. */
  open(): ConnectorAsk[] { return this.asks.open(); }
  has(id: string) { return this.to.has(id); }
  /** Whether one of this channel's to that bot is before them. */
  asking(sessionId: string, botId: string) { return this.asks.openOf(sessionId).some((ask) => this.to.get(ask.id)?.botId === botId); }
  /** One at a time a channel; the same text again soon after a no is not asked. */
  ask(from: { sessionId: string; label: string }, target: ChannelBot, folder: string, text: string): 'asked' | 'open' | 'declined' {
    if (this.asks.openOf(from.sessionId).length) return 'open'; const { bot, name } = target;
    const same = JSON.stringify([from.sessionId, bot.id, text.toLowerCase().replace(/\s+/g, ' ')]); if ((this.declined.get(same) ?? 0) > Date.now()) return 'declined'; this.declined.delete(same);
    const engine = bot.engine.engine; const agent = agentOf(bot); const level = bot.permissions;
    // As it is now: turned off, paused, another bot of that name, or not what the card says of it since, it is not sent. Asked
    // as the person answers, and again as it goes out: it may wait for a free chat, and its bot be changed meanwhile.
    const check = () => {
      const now = this.host.bot(folder, name); if (now.bot.id !== bot.id) throw new HubError('BOT_TOOLS_REFUSED', `${name} is another bot now, so nothing was sent.`);
      if (now.bot.permissions !== level) throw new HubError('BOT_TOOLS_REFUSED', `${name} is at ${LEVELS[now.bot.permissions]} now, not ${LEVELS[level]} as the card said, so nothing was sent.`);
      if (agentOf(now.bot) !== agent) throw new HubError('BOT_TOOLS_REFUSED', `${name} runs another agent now, so nothing was sent.`);
      if (this.host.open(now.bot)) throw new HubError('BOT_CHAT_OPEN', 'Its chat is open as a channel. Write to it there.');
    };
    const ask = this.asks.add({ assistant: from.sessionId, sessionId: from.sessionId, same, shown: { assistant: from.label, kind: 'bot', project: folderName(folder), channel: name, agent: engine === 'custom' ? 'An added agent' : ENGINE_TITLE[engine], account: null, level: LEVELS[level], full: level === 'full', state: null, text },
      act: async () => { check(); return (await this.host.say(bot.id, text, { check, dropped: (why) => this.tell(from.sessionId, `Your message to ${name}, which the person sent as their own, did not reach it after all: ${why}`) })).queued ? 'It goes as soon as a chat is free for it.' : 'wait_for_bot waits for its answer.'; } }, false);
    this.to.set(ask.id, { sessionId: from.sessionId, botId: bot.id, name, same });
    this.host.asked(`${from.label} wants to send ${name} a message as you`, 'Read it in Trace, then choose Send as me or Cancel.', bot.id); return 'asked';
  }
  decide(id: string, allow: boolean) { return this.asks.decide(id, allow); }
}
