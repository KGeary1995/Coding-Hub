import { describe, expect, it } from 'vitest';
import { forgetUndoExcept, noteUndo, receiveUndo, setUndoNotice, undoNoteSent, useUndoStore, withUndoNote } from './undo-store';
import { chatStarted } from './chat-store';

describe('telling a chat’s agent about Undo last turn', () => {
  it('puts the note before the next message until it is sent, and nothing after', () => {
    expect(withUndoNote('a', 'Try again.')).toBe('Try again.');
    noteUndo('a', false);
    const sent = withUndoNote('a', 'Try again.');
    expect(sent).toMatch(/^Note from Trace: before this message, I used Undo last turn, .+\n\nTry again\.$/);
    // Not delivered: the next attempt still carries it.
    expect(withUndoNote('a', 'Try again.')).toBe(sent);
    undoNoteSent('a'); expect(withUndoNote('a', 'Next.')).toBe('Next.');
  });
  it('lets a Redo cancel an Undo the agent was not yet told of, and says a later Redo', () => {
    noteUndo('b', false); noteUndo('b', true);
    expect(withUndoNote('b', 'Go on.')).toBe('Go on.');
    noteUndo('b', true);
    expect(withUndoNote('b', 'Go on.')).toMatch(/^Note from Trace: before this message, I used Redo, .+\n\nGo on\.$/);
  });
  it('drops the note when the chat starts a new conversation (/clear), and keeps it when it goes on with the same one', () => {
    noteUndo('c', false); chatStarted('c', 'r1', true);
    expect(withUndoNote('c', 'Go on.')).toMatch(/^Note from Trace/);
    chatStarted('c', 'r2', false);
    expect(withUndoNote('c', 'Hello.')).toBe('Hello.');
  });
  it('forgets a removed channel’s status, notice and note, and keeps the others’', () => {
    const status = (sessionId: string) => ({ sessionId, available: true }) as Parameters<typeof receiveUndo>[0];
    for (const id of ['gone', 'kept']) { receiveUndo(status(id)); setUndoNotice(id, { text: 'Files restored.', failed: false }); noteUndo(id, false); }
    forgetUndoExcept(['kept']);
    expect(Object.keys(useUndoStore.getState().bySession)).toEqual(['kept']); expect(Object.keys(useUndoStore.getState().notices)).toEqual(['kept']);
    expect(withUndoNote('gone', 'Hi.')).toBe('Hi.'); expect(withUndoNote('kept', 'Hi.')).toMatch(/^Note from Trace/);
  });
});
