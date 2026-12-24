import { create } from 'zustand';
import { leadingMentions, mentionedEngine } from '../../shared/table-seats';
import { withoutTerminalReplies } from '../../shared/terminal-input';
import type { AgentEntry } from '../../shared/agents';
import { mentionedAgent, useAgentStore } from './agent-store';

/**
 * A terminal channel's note when the person sends a line that starts with an @name a chat would seat (docs/hermes.md):
 * in a terminal the line goes to the CLI as typed, and no agent is added, so the tile says where @names work. The line is
 * followed only roughly, from the keys sent (the CLI owns the real line: history, arrows and its own editing are not
 * seen), and read only on Enter, so a missed or extra note is the worst case.
 */
const NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const;
/** Only a line's start is read (its leading @names), so no more than this is kept. */
const KEPT = 200;
const PASTE_START = '\x1b[200~'; const PASTE_END = '\x1b[201~';
/** A key's escape sequence (CSI or SS3), or Alt with one key: skipped, as it types no text. */
const ESCAPE = /^\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|O.|[\s\S])?/;

/** The line after a piece of the person's input, and the lines Enter sent with it. Ctrl+C empties the line; Backspace takes a character back. */
export function typedLine(state: { line: string; pasting: boolean }, data: string): { line: string; pasting: boolean; sent: string[] } {
  let { line, pasting } = state; const sent: string[] = [];
  const text = withoutTerminalReplies(data).replace(/\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[mM]|\x1b\[M[\s\S]{3}/g, '');
  for (let index = 0; index < text.length; index++) {
    if (text.startsWith(PASTE_START, index)) { pasting = true; index += PASTE_START.length - 1; continue; }
    if (text.startsWith(PASTE_END, index)) { pasting = false; index += PASTE_END.length - 1; continue; }
    const char = text[index];
    if (char === '\r' && !pasting) { sent.push(line); line = ''; continue; }
    if (char === '\x03') { line = ''; continue; }
    if (char === '\x7f' || char === '\b') { line = line.slice(0, -1); continue; }
    if (char === '\x1b') { index += (ESCAPE.exec(text.slice(index))?.[0].length ?? 1) - 1; continue; }
    // A pasted line break is part of the line; other control keys type nothing.
    if (char < ' ' && !(pasting && (char === '\r' || char === '\n' || char === '\t'))) continue;
    if (line.length < KEPT) line += char < ' ' ? ' ' : char;
  }
  return { line, pasting, sent };
}

/**
 * The note for a sent line whose leading @names call Claude Code, Codex, Gemini or an added agent that chats; null otherwise.
 * `own`: the terminal's own agent, an engine or an added agent's id: its name there calls nobody else in, so it is left out.
 */
export function terminalMentionNote(line: string, agents: readonly AgentEntry[], own?: string): string | null {
  const names: string[] = [];
  for (const token of leadingMentions(line)) {
    const engine = mentionedEngine(token); const added = engine ? undefined : mentionedAgent(token, agents); if (own && (engine ?? added?.entry.id) === own) continue;
    const name = engine ? NAME[engine] : added?.agent;
    if (name && !names.includes(name)) names.push(name);
  }
  if (!names.length) return null;
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `@names add agents only in chat channels. Open a chat channel (+ Channel → Chat) to bring ${who} in.`;
}

/** Each terminal channel's note, by channel id; a channel without one is not listed. */
export const useTerminalNotes = create<Record<string, string>>(() => ({}));
const lines = new Map<string, { line: string; pasting: boolean }>();
/** Follows a terminal channel's input; on Enter its note is set from the line sent, or cleared when that line calls no agent. */
export function noteTerminalInput(sessionId: string, data: string, own?: string) {
  const next = typedLine(lines.get(sessionId) ?? { line: '', pasting: false }, data); lines.set(sessionId, { line: next.line, pasting: next.pasting });
  if (!next.sent.length) return;
  const note = next.sent.map((line) => terminalMentionNote(line, useAgentStore.getState().agents, own)).find(Boolean) ?? null;
  if ((useTerminalNotes.getState()[sessionId] ?? null) !== note) dismissTerminalNote(sessionId, note);
}
/** Closes a channel's note (its close button); `note` puts another in its place. */
export function dismissTerminalNote(sessionId: string, note: string | null = null) {
  useTerminalNotes.setState((notes) => { const { [sessionId]: _old, ...rest } = notes; return note ? { ...rest, [sessionId]: note } : rest; }, true);
}
/** A removed channel's line and note. */
export function forgetTerminalInput(sessionId: string) { lines.delete(sessionId); if (useTerminalNotes.getState()[sessionId]) dismissTerminalNote(sessionId); }
