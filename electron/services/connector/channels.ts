import type { Bot } from '../../../shared/bots';
import type { PermissionLevel } from '../../../shared/types';
import { LEVEL_RANK } from '../cli/pty-manager';
import type { AccountLabels, ProfileProvider } from '../../../shared/accounts';
import type { ConnectorAccount } from '../../../shared/connector';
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
  /** The account it runs on. */
  account(sessionId: string): { id: string; name: string } | null;
  /** Its levels, as saved and as it runs. */
  levels(sessionId: string): (PermissionLevel | null)[];
}
/**
 * The channels as the connector sees them. A Round Table is one channel: it works, or waits, while any of its seats does,
 * its level is the most any seat has, its accounts are all its seats', and one custom agent or plain terminal at it makes it one. It takes no message
 * (`chat`): a table takes one as the person's own word.
 */
export function connectorChannels(facts: ChannelFacts): ConnectorChannel[] {
  return facts.list.filter((channel) => !facts.botChats.has(channel.sessionId)).map((channel) => {
    const others = facts.all.filter((item) => item.seatedAt === channel.sessionId); const seats = [channel.sessionId, ...others.map((item) => item.id)];
    return { sessionId: channel.sessionId, run: facts.run(channel.sessionId), number: channel.channel, name: channel.name, engine: others.find((item) => item.engine === 'custom' || item.engine === 'shell')?.engine ?? channel.engine, agent: facts.agent(channel.sessionId, channel.engine),
      directory: facts.all.find((item) => item.id === channel.sessionId)?.directory ?? null, account: facts.account(channel.sessionId), accounts: seats.map((id) => facts.account(id)?.id ?? null), chat: !others.length && !facts.table(channel.sessionId) && facts.chat(channel.sessionId), waiting: seats.some((id) => facts.waiting(id)), working: seats.some((id) => facts.working(id)),
      level: seats.flatMap((id) => facts.levels(id)).reduce<PermissionLevel>((most, level) => level && LEVEL_RANK[level] > LEVEL_RANK[most] ? level : most, 'ask') };
  });
}

const AGENTS = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const; type Engine = keyof typeof AGENTS;
/**
 * The account a channel runs on, as an assistant is told it: a profile by its name; the CLI's own sign-in as the Claude
 * profile on the same account, else as Default. An email address, which the window shows there, is never given.
 */
export function connectorAccount(config: { engine: string; accountProfileId?: string } | undefined, labels: AccountLabels): { id: string; name: string } | null {
  if (!config || !Object.hasOwn(AGENTS, config.engine)) return null;
  const id = config.accountProfileId ?? (config.engine === 'claude' ? labels.defaultProfile : undefined); if (!id) return { id: `default-${config.engine}`, name: 'Default' };
  const label = labels.profiles[id]; return label ? { id, name: label.name } : null;
}
/** A bot as Connector.botLimits looks at it: `project`, the folder its team belongs to (BotTeams.teamFolder: the main checkout for a bot in a Git worktree of it, one made by hand too; null for one in a folder of its own), and the account it runs on, null when Trace cannot tell. */
export function connectorBot({ engine: { engine } }: Pick<Bot, 'engine'>, project: string | null, profile: string | null, labels: AccountLabels): { engine: string; directory: string | null; account: string | null } {
  return { engine, directory: project, account: connectorAccount({ engine, ...(profile ? { accountProfileId: profile } : {}) }, labels)?.id ?? null };
}
/** Whether `reaches` (Connector.botLimits) takes a bot: by the project of its team, or by its own folder, which may be a copy that is shared as a project itself. */
export function reachesBot(reaches: (bot: ReturnType<typeof connectorBot>) => boolean, bot: Pick<Bot, 'engine' | 'folder'>, project: string | null, profile: string | null, labels: AccountLabels): boolean {
  return [project, bot.folder.kind === 'project' ? bot.folder.directory : null].some((directory) => reaches(connectorBot(bot, directory, profile, labels)));
}
/** Every account an agent of the three can run on: the CLIs' own sign-ins, then the profiles. */
export function connectorAccounts(profiles: { id: string; name: string; provider?: ProfileProvider }[], labels: AccountLabels, on: (engine: Engine) => boolean): ConnectorAccount[] {
  return (Object.keys(AGENTS) as Engine[]).filter(on).flatMap((engine) => [...(engine === 'claude' && labels.defaultProfile ? [] : [{ id: `default-${engine}`, name: 'Default', engine, agent: AGENTS[engine] }]), ...profiles.filter((item) => (item.provider ?? 'claude') === engine).map(({ id, name }) => ({ id, name, engine, agent: AGENTS[engine] }))]);
}
