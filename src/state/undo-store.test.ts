import { describe, expect, it } from 'vitest';
import { noteUndo, undoNoteSent, withUndoNote } from './undo-store';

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
});
