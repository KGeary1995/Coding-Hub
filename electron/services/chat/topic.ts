import { cleanSuggestion } from '../../../shared/chat';
import { isDefaultTitle, saysNothing } from '../../../shared/channel-name';
import type { ChannelEngine } from '../../../shared/types';

/**
 * What a chat is about, in a few words, for its line in the sidebar. A terminal's CLI titles its window by itself, but
 * Claude Code writes none for a chat (2.1.358, `sdk-cli`), so a channel was named after its first message ("Proceed").
 * Claude Code is asked on the chat's own connection (`generate_session_title`, answered in about 2 s beside the
 * conversation, which it never enters; `persist: false` leaves its files alone). Codex and Gemini have nothing of the
 * kind for a chat, so theirs is asked in a one-shot run, as a suggested reply is (suggest.ts), and with the same setting on.
 */
/** How many of the person's messages go by before a chat is asked again: the work moves on, but a name must not keep changing. */
export const TOPIC_EVERY = 5;
/** How many of the person's latest messages are given, and how much of each and of the reply. */
export const TOPIC_ASKS = 3; const ASK_PART = 400; const REPLY_PART = 1500;
/** The longest name kept: a title is a few words, so a longer one is an answer that went wrong. */
const TOPIC_LENGTH = 80;
const cut = (text: string, most: number) => { const said = text.trim(); return said.length > most ? `${said.slice(0, most)} …` : said; };

/** The channel's name now, when it says what it is about: not its agent's, nor a first message (whole or cut) that only answered. */
export function goodTopic(engine: ChannelEngine, title: string | null | undefined): string | null {
  const name = title?.trim(); return name && !isDefaultTitle(engine, name) && !name.endsWith('…') && !saysNothing(name) && name.split(/\s+/).length <= 8 ? name : null;
}
/** What a title is made from. `now`: the name it has, kept while it fits (checked 2026-12-25: Claude Code keeps it, and gives another once the work moved on). */
export function topicContext(now: string | null, asks: readonly string[], reply: string): string {
  return `${now ? `Current title: ${now}\nKeep it unless the work has moved on.\n\n` : ''}The person wrote:\n${asks.slice(-TOPIC_ASKS).map((ask) => cut(ask, ASK_PART) || '(an image)').join('\n\n')}\n\nThe agent replied:\n${cut(reply, REPLY_PART)}`;
}
/** The same for a one-shot run, which has to be told what is wanted. */
export const topicPrompt = (context: string) => `Name what this conversation with a coding agent is about. Reply with the name only: two to six words, sentence case, no quotes, no full stop. Do not use any tools.\n\n${context}\n`;
/** A title as it came, on one line and without quotes or a full stop; null when it is none. */
export function cleanTopic(value: unknown): string | null {
  const text = cleanSuggestion(value)?.replace(/[\x00-\x1f\x7f]/g, '').replace(/\.$/, '').trim(); return text && text.length <= TOPIC_LENGTH ? text : null;
}
/** The ids of Claude's title requests: their answers are known by it, so the stream keeps nothing between the two. */
export const TOPIC_ID = 'trace-title-';
