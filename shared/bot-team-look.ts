import type { BotRunResult } from './bots';
import { fromDiscord } from './bot-discord';

/**
 * What one bot of a team is doing (docs/bots.md, sections 19.2 and 21.4), as BotService works it out at each look: for
 * Discord's `team`, and for the team's lead (`list_bots` in its chat).
 */
export interface TeamLook {
  id: string; /** The name it answers to in its team. */ name: string; title: string;
  /** `approval`: its chat (or its task's channel) waits for the person to answer. Work still going under a pause says so, with `paused` beside it. */
  state: 'idle' | 'working' | 'approval' | 'paused'; paused: null | 'bot' | 'team' | 'all';
  /** What it works on, by name, and since when; null while nothing is, or when Trace does not know (a chat kept through a restart). */
  what: string | null; since: string | null;
  /** The requests that wait for it, wherever they wait: its runs, its chat and Discord. */
  waiting: number;
  /** The run that ended last. */
  last: { what: string; result: BotRunResult; at: string } | null;
}
/** A time by this computer's clock, as Discord's status says it. */
export const localTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** How a run ended, where its record's own word would not say it to a person. */
const ENDED: Partial<Record<BotRunResult, string>> = { held: 'not sent', limited: 'rate limited' };
export const endedWord = (result: BotRunResult) => ENDED[result] ?? result;
/** Whose pause holds it, after "paused". */
export const PAUSED_BY = { bot: '', team: ' with its team', all: ', as every bot is' } as const;
/** A bot in one line; `plain` takes the marks out of what people and agents named. */
export function teamLine(look: TeamLook, plain: (text: string) => string): string {
  const title = look.title.trim(); const paused = look.paused ? `paused${PAUSED_BY[look.paused]}` : '';
  const on = `${look.what ? ` ${look.state === 'approval' ? 'in' : 'on'} ${plain(look.what)}` : ''}${look.since ? ` since ${localTime(look.since)}` : ''}`;
  const state = look.state === 'idle' ? 'idle' : look.state === 'paused' ? paused : `${look.state === 'approval' ? 'waiting for an approval' : 'working'}${on}${paused ? ` (${paused})` : ''}`;
  return [`**${plain(look.name)}**${title ? ` (${plain(title)})` : ''} is ${state}.`, look.waiting ? `${look.waiting} ${look.waiting === 1 ? 'request waits' : 'requests wait'}.` : '',
    look.last ? `Last: ${plain(look.last.what)}, ${endedWord(look.last.result)} (${localTime(look.last.at)}).` : 'Nothing has run yet.'].filter(Boolean).join(' ');
}
/** A turn that is no run, by its message's first line: from Discord, or the person's own. Null for one Trace sent, whose run names it. */
export const turnName = (head: string): string | null => fromDiscord(head) ? 'a message from Discord' : /^\[(?:Routine|Handoff|Message from|Team room)\b/.test(head) ? null : 'a message written in its chat';
