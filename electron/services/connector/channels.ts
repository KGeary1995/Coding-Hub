import type { PermissionLevel } from '../../../shared/types';
import { LEVEL_RANK } from '../cli/pty-manager';
import type { ConnectorChannel } from './connector';

/** What Trace knows of its channels, for `connectorChannels` (main.ts gives it). */
export interface ChannelFacts {
  /** The channels as the window numbers them, a Round Table as its lead's; and every session, its hidden seats (`seatedAt`: the lead's) too. */
  list: { channel: number; sessionId: string; name: string; engine: string }[]; all: { id: string; engine: string; seatedAt?: string; directory?: string }[];
  /** Sessions that are a bot's chat. */
  botChats: Set<string>; run(sessionId: string): string | null; agent(sessionId: string, engine: string): string;
  /** Whether it is a chat rather than a terminal, as it runs, else as it is saved. */
  chat(sessionId: string): boolean;
  /** Whether it sits at a Round Table as it runs, which the host knows a moment before the window saves the seats. */
  table(sessionId: string): boolean;
  waiting(sessionId: string): boolean; working(sessionId: string): boolean;
  /** Its levels, as saved and as it runs. */
  levels(sessionId: string): (PermissionLevel | null)[];
}
/**
 * The channels as the connector sees them. A Round Table is one channel: it works, or waits, while any of its seats does,
 * its level is the most any seat has, and one custom agent or plain terminal at it makes it one. It takes no message
 * (`chat`): a table takes one as the person's own word.
 */
export function connectorChannels(facts: ChannelFacts): ConnectorChannel[] {
  return facts.list.filter((channel) => !facts.botChats.has(channel.sessionId)).map((channel) => {
    const others = facts.all.filter((item) => item.seatedAt === channel.sessionId); const seats = [channel.sessionId, ...others.map((item) => item.id)];
    return { sessionId: channel.sessionId, run: facts.run(channel.sessionId), number: channel.channel, name: channel.name, engine: others.find((item) => item.engine === 'custom' || item.engine === 'shell')?.engine ?? channel.engine, agent: facts.agent(channel.sessionId, channel.engine),
      directory: facts.all.find((item) => item.id === channel.sessionId)?.directory ?? null, chat: !others.length && !facts.table(channel.sessionId) && facts.chat(channel.sessionId), waiting: seats.some((id) => facts.waiting(id)), working: seats.some((id) => facts.working(id)),
      level: seats.flatMap((id) => facts.levels(id)).reduce<PermissionLevel>((most, level) => level && LEVEL_RANK[level] > LEVEL_RANK[most] ? level : most, 'ask') };
  });
}
