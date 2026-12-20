import { create } from 'zustand';
import type { ChatItem, ChatThread } from './chat-store';

/**
 * A chat channel's side chat (T3 Code's `/btw`), by the channel's session id: a Claude or Codex run of its own on a copy
 * of the channel's conversation, shown in a panel on the chat, never a channel. In memory only: it ends with its panel,
 * its channel's run, or Trace.
 */
export interface SideChat {
  /** Its own session id (`side-…`), which names its run and its thread in the chat store. */
  /** `custom`: Hermes Agent's chat (docs/hermes.md), named by `agent`. */
  id: string; engine: 'claude' | 'codex' | 'custom'; agent?: string; runId: string | null; status: 'starting' | 'running' | 'exited';
  /** The channel's run it was asked from: when that run ends, the side chat closes. */
  leadRunId: string; error: string | null;
  /** Not started yet: Hermes copies a conversation only between turns, so its copy waits for the chat's reply to end. */
  waiting?: boolean;
}
export const useSideChats = create<{ sides: Record<string, SideChat> }>(() => ({ sides: {} }));
export const sideOf = (leadId: string): SideChat | null => useSideChats.getState().sides[leadId] ?? null;
/** The channel a side chat was asked from, by the side chat's own session id. */
export const leadOfSide = (sideId: string): string | null => Object.entries(useSideChats.getState().sides).find(([, side]) => side.id === sideId)?.[0] ?? null;
export function setSide(leadId: string, side: SideChat | null) {
  useSideChats.setState((state) => { const sides = { ...state.sides }; if (side) sides[leadId] = side; else delete sides[leadId]; return { sides }; });
}
export function updateSide(leadId: string, change: Partial<SideChat>) { const side = sideOf(leadId); if (side) setSide(leadId, { ...side, ...change }); }

/** A reply's words (what Add to chat brings back): its text, or what has streamed of it so far. */
const words = (item: Extract<ChatItem, { kind: 'assistant' }>) => [...item.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []), item.streaming].filter(Boolean).join('\n\n').trim();
/**
 * The side chat's latest answer and the question it answers, once its reply has ended: what Add to chat sends. Null while
 * the agent still answers, or when it has said nothing yet.
 */
export function latestAnswer(thread: ChatThread): { question: string; answer: string } | null {
  if (thread.busy) return null;
  let answer = ''; let index = thread.items.length - 1;
  for (; index >= 0; index--) { const item = thread.items[index]; if (item.kind === 'user') break; if (item.kind === 'assistant') { const said = words(item); if (said) answer = answer ? `${said}\n\n${answer}` : said; } }
  const asked = index >= 0 ? thread.items[index] : null;
  return answer && asked?.kind === 'user' ? { question: asked.text, answer } : null;
}
