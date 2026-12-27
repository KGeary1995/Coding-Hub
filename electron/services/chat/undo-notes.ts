/**
 * What a chat's agent is told with the next message after Undo or Redo (T3 Code keeps a thread's conversation in step
 * with its files): otherwise it goes on as if its undone changes were still there. Kept here, not in the window, so it
 * is told whichever device undid the turn and whichever writes next. A Redo right after an Undo nobody has told it of
 * cancels it. In memory only: it goes with Trace, as the thread does.
 */
const NOTE = {
  undo: 'Note from Trace: before this message, Undo last turn was used, so the project’s files are back as they were before your last reply and the changes you made in it are gone. Check the files before relying on that work.',
  redo: 'Note from Trace: before this message, Redo was used, so the file changes of your last reply that had been undone are back.',
} as const;
export class UndoNotes {
  private readonly notes = new Map<string, keyof typeof NOTE>();
  add(sessionId: string, redo: boolean) { if (redo && this.notes.get(sessionId) === 'undo') this.notes.delete(sessionId); else this.notes.set(sessionId, redo ? 'redo' : 'undo'); }
  /** The message as the agent gets it: with the note first. Kept until `told`, so a message that fails to go still carries it next time. */
  with(sessionId: string, message: string) { const note = this.notes.get(sessionId); return note ? `${NOTE[note]}\n\n${message}` : message; }
  /** The agent has it, or its conversation is a new one with no last reply (/clear, a fresh start), or the channel is gone. */
  told(sessionId: string) { this.notes.delete(sessionId); }
}
