import { create } from 'zustand';
import type { UndoStatus } from '../../shared/undo';

/** Undo last turn by channel (shared/undo.ts), and what the last undo or redo left to say on its tile. */
export const useUndoStore = create<{ bySession: Record<string, UndoStatus>; notices: Record<string, { text: string; failed: boolean }> }>(() => ({ bySession: {}, notices: {} }));
export function receiveUndo(status: UndoStatus) { useUndoStore.setState((state) => ({ bySession: { ...state.bySession, [status.sessionId]: status } })); }
export function setUndoNotice(sessionId: string, notice: { text: string; failed: boolean } | null) { useUndoStore.setState((state) => { const { [sessionId]: _gone, ...rest } = state.notices; return { notices: notice ? { ...rest, [sessionId]: notice } : rest }; }); }

/**
 * What a chat's agent is told with the person's next message after Undo or Redo (T3 Code keeps a thread's conversation
 * in step with its files): otherwise the agent goes on as if its undone changes were still there. A Redo right after an
 * Undo nobody has told it of cancels it.
 */
const UNDO_NOTE = { undo: 'Note from Trace: before this message, I used Undo last turn, so the project’s files are back as they were before your last reply and the changes you made in it are gone. Check the files before relying on that work.', redo: 'Note from Trace: before this message, I used Redo, so the file changes of your last reply that I had undone are back.' } as const;
const undoNotes = new Map<string, keyof typeof UNDO_NOTE>();
export function noteUndo(sessionId: string, redo: boolean) { if (redo && undoNotes.get(sessionId) === 'undo') undoNotes.delete(sessionId); else undoNotes.set(sessionId, redo ? 'redo' : 'undo'); }
/** The message as the agent gets it: with the note first. Kept until undoNoteSent, so a message that fails to go still carries it next time. */
export function withUndoNote(sessionId: string, message: string) { const note = undoNotes.get(sessionId); return note ? `${UNDO_NOTE[note]}

${message}` : message; }
export function undoNoteSent(sessionId: string) { undoNotes.delete(sessionId); }
/** Drops what is kept for channels no longer in the workspace: a bot's chat made again under the same id showed the old notice, and sent the old note. */
export function forgetUndoExcept(sessionIds: Iterable<string>) {
  const kept = new Set(sessionIds); const only = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => kept.has(id)));
  for (const id of [...undoNotes.keys()]) if (!kept.has(id)) undoNotes.delete(id);
  const state = useUndoStore.getState(); if ([...Object.keys(state.bySession), ...Object.keys(state.notices)].some((id) => !kept.has(id))) useUndoStore.setState({ bySession: only(state.bySession), notices: only(state.notices) });
}
