import { describe, expect, it } from 'vitest';
import { UndoNotes } from './undo-notes';

describe('the note after Undo or Redo', () => {
  it('goes with the next message, and stays until one is taken', () => {
    const notes = new UndoNotes(); expect(notes.with('a', 'Try again.')).toBe('Try again.');
    notes.add('a', false); const sent = notes.with('a', 'Try again.');
    expect(sent).toMatch(/^Note from Trace: before this message, Undo last turn was used, .+\n\nTry again\.$/);
    expect(notes.with('a', 'Try again.')).toBe(sent); expect(notes.with('b', 'Hello.')).toBe('Hello.');
    notes.told('a'); expect(notes.with('a', 'Next.')).toBe('Next.');
  });
  it('says nothing after an Undo that was redone before the agent was told', () => {
    const notes = new UndoNotes(); notes.add('a', false); notes.add('a', true); expect(notes.with('a', 'Go on.')).toBe('Go on.');
    notes.add('a', true); expect(notes.with('a', 'Go on.')).toMatch(/^Note from Trace: before this message, Redo was used, .+\n\nGo on\.$/);
  });
});
