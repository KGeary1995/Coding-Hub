import { useEffect, useState } from 'react';
import { LoaderCircle, Redo2, Undo2, X } from 'lucide-react';
import type { UndoPreview, UndoResult, UndoStatus } from '../../shared/undo';
import { workbench, workbenchAsk } from '../runtime/workbench';
import { noteUndo, receiveUndo, setUndoNotice, useUndoStore } from '../state/undo-store';
import { useWorkspaceStore } from '../state/workspace-store';
import { isChatRun } from '../../shared/types';
import { ConfirmStep } from './ConfirmStep';

/** The question before Undo or Redo: what happens, how many files change, and who else works in that folder; `changed`: asked again as the files changed after the last one. */
export function undoQuestion(channel: number, redo: boolean, preview: Omit<UndoPreview, 'token'>, changed = false) {
  const others = preview.others.length ? ` ${preview.others.join(' and ')} also ${preview.others.length === 1 ? 'works' : 'work'} in this folder; ${preview.others.length === 1 ? 'its' : 'their'} changes go back too.` : '';
  const question = redo ? 'Put the files back as they were before the undo?' : preview.between ? `Put the files back as they were when CH${channel}'s last turn ended? They were changed since, by you, another channel or a pull, not by that turn.` : `Put the files back as they were before CH${channel}'s last turn?`;
  return `${changed ? 'The files changed since you were asked, so nothing was changed yet. ' : ''}${question} ${preview.files} ${preview.files === 1 ? 'file changes' : 'files change'}.${others}`;
}

/** Undo last turn (1.39.0) on an agent's tile: Undo, or Redo after an undo, each asking first with what it changes. */
export function UndoTurnLine({ sessionId, channel, folder }: { sessionId: string; channel: number; folder: string | null }) {
  const status = useUndoStore((state) => state.bySession[sessionId]); const notice = useUndoStore((state) => state.notices[sessionId]);
  const [asking, setAsking] = useState<{ redo: boolean; question: string; token: string } | null>(null); const [working, setWorking] = useState(false);
  // What the host kept from before (a channel opened again after Trace restarted): asked once the tile knows its folder.
  useEffect(() => { if (folder) void workbench<UndoStatus>({ action: 'undo-status', sessionId }).then(receiveUndo, () => {}); }, [sessionId, folder]);
  const failed = (error: unknown) => setUndoNotice(sessionId, { text: error instanceof Error ? error.message : 'The files could not be put back.', failed: true });
  /** `changed`: the files changed after the last question (UNDO_STALE), so this one is asked afresh and says why. */
  async function ask(redo: boolean, changed = false) {
    setWorking(true); setUndoNotice(sessionId, null);
    try {
      const preview = await workbench<UndoPreview>({ action: 'undo-preview', sessionId, redo });
      setAsking({ redo, token: preview.token, question: undoQuestion(channel, redo, preview, changed) });
    } catch (error) { failed(error); } finally { setWorking(false); }
  }
  /** Undo or Redo of exactly what the question counted (its token): the host refuses it once the files differ, and the question is asked again. */
  async function confirm({ redo, token }: { redo: boolean; token: string }) {
    setAsking(null); setWorking(true);
    try {
      const answer = await workbenchAsk<UndoResult>({ action: redo ? 'redo-turn' : 'undo-turn', sessionId, token });
      if (!answer.ok) { if (answer.error.code === 'UNDO_STALE') { setWorking(false); await ask(redo, true); return; } throw new Error(answer.error.message); }
      const result = answer.value; receiveUndo(result.status);
      // A chat's agent is told with the next message (withUndoNote); a terminal's is told by the person.
      const session = useWorkspaceStore.getState().sessions.find((item) => item.id === sessionId); const chat = session ? isChatRun(session.config) : false;
      if (chat) noteUndo(sessionId, redo);
      setUndoNotice(sessionId, { text: redo ? `Files put back as they were before the undo.${chat ? ' The agent is told with your next message.' : ''}` : chat ? 'Files restored. The agent is told with your next message.' : 'Files restored. Tell the agent if it should try again.', failed: false });
    } catch (error) { failed(error); } finally { setWorking(false); }
  }
  if (!status?.available || (!status.canUndo && !status.canRedo && !notice)) return null;
  return <div className={`auto-check undo-turn ${notice?.failed ? 'failed' : ''}`} role="status" title="Trace keeps a hidden copy of this project's files before each turn of the agent.">
    {working ? <LoaderCircle size={14} aria-hidden="true" className="spin" /> : <Undo2 size={14} aria-hidden="true" />}
    {asking ? <ConfirmStep question={asking.question} action={asking.redo ? 'Redo' : 'Undo last turn'} onConfirm={() => void confirm(asking)} onCancel={() => setAsking(null)} />
      : <>
        <span>{notice?.text ?? (status.canUndo ? 'The last turn changed files.' : 'Files restored.')}</span>
        {status.canUndo && <button type="button" className="quiet-button small" disabled={working} title="Put every file back as it was before this agent's last turn" onClick={() => void ask(false)}><Undo2 size={12} aria-hidden="true" />Undo last turn</button>}
        {status.canRedo && <button type="button" className="quiet-button small" disabled={working} title="Take back the undo: the files as they were just before it" onClick={() => void ask(true)}><Redo2 size={12} aria-hidden="true" />Redo</button>}
        {notice && <button type="button" className="quiet-button small icon-button" aria-label="Dismiss" onClick={() => setUndoNotice(sessionId, null)}><X size={12} /></button>}
      </>}
  </div>;
}
