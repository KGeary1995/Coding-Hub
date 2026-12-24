import { afterEach, describe, expect, it } from 'vitest';
import { dismissTerminalNote, forgetTerminalInput, noteTerminalInput, terminalMentionNote, typedLine, useTerminalNotes } from './terminal-mentions';
import { useAgentStore } from './agent-store';
import type { AgentEntry } from '../../shared/agents';

const hermes = { id: 'hermes', look: { id: 'hermes', name: 'Hermes Agent', color: '#d4a64a', initials: 'HA', chat: true }, active: true, definition: { acp: { args: ['acp'] }, models: {} } } as unknown as AgentEntry;
const empty = { line: '', pasting: false };

afterEach(() => { useAgentStore.setState({ agents: [], loaded: false, error: '' }); forgetTerminalInput('t1'); });

describe('the @name note in a terminal channel', () => {
  it('names the agents a sent line’s leading @names would seat in a chat', () => {
    expect(terminalMentionNote('@Hermes fix the login form', [hermes])).toBe('@names add agents only in chat channels. Open a chat channel (+ Channel → Chat) to bring Hermes in.');
    expect(terminalMentionNote('@HermesAgent-opus-5.5 look', [hermes])).toContain('to bring HermesAgent in.');
    expect(terminalMentionNote('@codex and @Claude, @gemini: compare', [hermes])).toContain('to bring Codex, Claude Code and Gemini in.');
  });
  it('leaves out the terminal’s own agent, which its name there does not call in', () => {
    expect(terminalMentionNote('@Claude fix it', [hermes], 'claude')).toBeNull(); expect(terminalMentionNote('@Hermes-opus-5.5 look', [hermes], hermes.id)).toBeNull();
    expect(terminalMentionNote('@Claude @Codex compare', [hermes], 'claude')).toContain('to bring Codex in.'); expect(terminalMentionNote('@Claude fix it', [hermes], 'codex')).toContain('to bring Claude Code in.');
  });
  it('says nothing for plain text, an @name later in the line, a file mention, or an agent that is off or does not chat', () => {
    for (const line of ['hello', 'ask @Hermes later', '@src/main.ts explain', '@Aider hi', '', '   ']) expect(terminalMentionNote(line, [hermes])).toBeNull();
    expect(terminalMentionNote('@Hermes hi', [{ ...hermes, active: false } as AgentEntry])).toBeNull();
    expect(terminalMentionNote('@Hermes hi', [{ ...hermes, look: { ...hermes.look, chat: undefined } } as AgentEntry])).toBeNull();
  });
  it('follows the typed line roughly: Backspace, Ctrl+C, keys that type nothing, pastes, and Enter sending it', () => {
    expect(typedLine(empty, '@Hermx\x7fes hi')).toEqual({ line: '@Hermes hi', pasting: false, sent: [] });
    expect(typedLine({ line: '@Codex', pasting: false }, '\x03')).toEqual({ line: '', pasting: false, sent: [] });
    expect(typedLine(empty, '@Co\x1b[Ddex\x1bOA\r')).toEqual({ line: '', pasting: false, sent: ['@Codex'] });
    // A pasted line break is part of the line; a paste can arrive in pieces.
    const pasting = typedLine(empty, '\x1b[200~@Hermes one\rtwo'); expect(pasting).toEqual({ line: '@Hermes one two', pasting: true, sent: [] });
    expect(typedLine(pasting, '\x1b[201~\r')).toEqual({ line: '', pasting: false, sent: ['@Hermes one two'] });
    // Terminal replies and focus reports are not typing; only the line's start is kept.
    expect(typedLine(empty, '\x1b[12;40R\x1b[I@x').line).toBe('@x'); expect(typedLine(empty, 'x'.repeat(500)).line).toHaveLength(200);
  });
  it('sets a channel’s note on Enter, clears it on the next line without one, and on its close button', () => {
    useAgentStore.setState({ agents: [hermes], loaded: true, error: '' });
    for (const key of '@Hermes hi') noteTerminalInput('t1', key);
    expect(useTerminalNotes.getState().t1).toBeUndefined(); noteTerminalInput('t1', '\r'); expect(useTerminalNotes.getState().t1).toContain('to bring Hermes in.');
    noteTerminalInput('t1', 'ls\r'); expect(useTerminalNotes.getState().t1).toBeUndefined();
    noteTerminalInput('t1', '@codex go\r'); dismissTerminalNote('t1'); expect(useTerminalNotes.getState()).toEqual({});
  });
});
