/** Undo last turn (1.39.0) for one agent channel, as the host knows it (electron/services/repository/turn-snapshots.ts). */
export interface UndoStatus {
  sessionId: string;
  /** False when the channel's folder is not a Git repository (or the agent is a shell): `reason` says why. */
  available: boolean;
  /** A turn changed files since the channel started: its files can be put back. */
  canUndo: boolean;
  /** The last undo can be taken back (no files changed since). */
  canRedo: boolean;
  reason?: string;
}
/** What Undo or Redo would do, for its confirmation: how many files change, and the other channels in that folder. */
export interface UndoPreview { files: number; others: string[]; /** What was planned (repository, channel, direction, files now, snapshot): the confirmation sends it back, and the host refuses it once anything differs. */ token: string; /** Undo goes back to how the files were when the last turn ended: what changes was changed after it (by the person, another channel or a pull), not by it. */ between?: boolean }
/** The question before Undo or Redo, on the computer and a phone: what happens, how many files change, and who else works in that folder; `changed`: asked again as the files changed after the last one. */
export function undoQuestion(channel: number, redo: boolean, preview: Omit<UndoPreview, 'token'>, changed = false) {
  const others = preview.others.length ? ` ${preview.others.join(' and ')} also ${preview.others.length === 1 ? 'works' : 'work'} in this folder; ${preview.others.length === 1 ? 'its' : 'their'} changes go back too.` : '';
  const question = redo ? 'Put the files back as they were before the undo?' : preview.between ? `Put the files back as they were when CH${channel}'s last turn ended? They were changed since, by you, another channel or a pull, not by that turn.` : `Put the files back as they were before CH${channel}'s last turn?`;
  return `${changed ? 'The files changed since you were asked, so nothing was changed yet. ' : ''}${question} ${preview.files} ${preview.files === 1 ? 'file changes' : 'files change'}.${others}`;
}
/** What is said once it is done: a chat's agent is told with the next message, a terminal's by the person. */
export const undoSaid = (redo: boolean, chat: boolean) => redo ? `Files put back as they were before the undo.${chat ? ' The agent is told with your next message.' : ''}` : chat ? 'Files restored. The agent is told with your next message.' : 'Files restored. Tell the agent if it should try again.';
/** What a phone asks of one channel (POST /api/undo), as the tile asks it: its state, what would change, and Undo or Redo of exactly that (`token`). */
export type UndoRequest = { action: 'undo-status'; sessionId: string } | { action: 'undo-preview'; sessionId: string; redo?: boolean } | { action: 'undo-turn' | 'redo-turn'; sessionId: string; token: string };
export type UndoAnswer = UndoStatus | UndoPreview | UndoResult;
/** What Undo or Redo did. */
export interface UndoResult { files: number; status: UndoStatus }
