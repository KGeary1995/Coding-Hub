import { useEffect, useState } from 'react';
import { LoaderCircle, Redo2, Undo2, X } from 'lucide-react';
import { undoQuestion, undoSaid, type UndoAnswer, type UndoPreview, type UndoRequest, type UndoResult, type UndoStatus } from '../../shared/undo';
import type { LinkedComputer, RemoteChannel } from '../../shared/remote';
import { remoteChannelState } from '../../shared/channel-state';
import { workbench, workbenchAsk } from '../runtime/workbench';
import { receiveUndo, setUndoNotice, useUndoStore } from '../state/undo-store';
import { useWorkspaceStore } from '../state/workspace-store';
import { isChatRun } from '../../shared/types';
import { ConfirmStep } from './ConfirmStep';

type Notice = { text: string; failed: boolean };
interface UndoLineProps {
  sessionId: string; channel: number; status: UndoStatus | undefined; notice: Notice | null | undefined;
  /** Asks the computer the channel runs on; a refusal is given back with its code (UNDO_STALE). */
  ask: (request: UndoRequest) => Promise<{ ok: true; value: UndoAnswer } | { ok: false; error: { code: string; message: string } }>;
  onStatus: (status: UndoStatus) => void; onNotice: (notice: Notice | null) => void; /** Whether it is a chat now: its agent is told with the next message. */ chat: () => boolean;
}

/** Undo last turn (1.39.0) on an agent's tile here. */
export function UndoTurnLine({ sessionId, channel, folder }: { sessionId: string; channel: number; folder: string | null }) {
  const status = useUndoStore((state) => state.bySession[sessionId]); const notice = useUndoStore((state) => state.notices[sessionId]);
  // What the host kept from before (a channel opened again after Trace restarted): asked once the tile knows its folder.
  useEffect(() => { if (folder) void workbench<UndoStatus>({ action: 'undo-status', sessionId }).then(receiveUndo, () => {}); }, [sessionId, folder]);
  return <UndoLine sessionId={sessionId} channel={channel} status={status} notice={notice} ask={workbenchAsk<UndoAnswer>} onStatus={receiveUndo} onNotice={(next) => setUndoNotice(sessionId, next)}
    chat={() => { const session = useWorkspaceStore.getState().sessions.find((item) => item.id === sessionId); return session ? isChatRun(session.config) : false; }} />;
}
/**
 * The same on another computer's channel, in its tab. That computer does not say when a turn changed files, so its status is
 * read as the channel comes to rest or starts; it answers once that turn's snapshot is taken. A Trace there from before
 * 1.110.0 has no Undo from here: nothing is offered.
 */
export function LinkedUndoLine({ computer, channel }: { computer: LinkedComputer; channel: RemoteChannel }) {
  const [status, setStatus] = useState<UndoStatus>(); const [notice, setNotice] = useState<Notice | null>(null); const state = remoteChannelState(channel);
  useEffect(() => {
    if (!computer.connected) { setStatus(undefined); return; } let current = true; if (state === 'working') setNotice(null);
    void workbench<UndoStatus>({ action: 'linked-undo', id: computer.id, request: { action: 'undo-status', sessionId: channel.sessionId } }).then((next) => { if (current) setStatus(next); }, () => { if (current) setStatus(undefined); });
    return () => { current = false; };
  }, [computer.id, computer.connected, channel.sessionId, channel.runId, state]);
  return <UndoLine sessionId={channel.sessionId} channel={channel.channel} status={status} notice={notice} ask={(request) => workbenchAsk<UndoAnswer>({ action: 'linked-undo', id: computer.id, request })} onStatus={setStatus} onNotice={setNotice} chat={() => channel.chat === true} />;
}
/** Undo, or Redo after an undo, each asking first with what it changes. */
export function UndoLine({ sessionId, channel, status, notice, ask: request, onStatus, onNotice, chat }: UndoLineProps) {
  const [asking, setAsking] = useState<{ redo: boolean; question: string; token: string } | null>(null); const [working, setWorking] = useState(false);
  const failed = (error: unknown) => onNotice({ text: error instanceof Error ? error.message : 'The files could not be put back.', failed: true });
  /** `changed`: the files changed after the last question (UNDO_STALE), so this one is asked afresh and says why. */
  async function ask(redo: boolean, changed = false) {
    setWorking(true); onNotice(null);
    try {
      const answer = await request({ action: 'undo-preview', sessionId, redo }); if (!answer.ok) throw new Error(answer.error.message); const preview = answer.value as UndoPreview;
      setAsking({ redo, token: preview.token, question: undoQuestion(channel, redo, preview, changed) });
    } catch (error) { failed(error); } finally { setWorking(false); }
  }
  /** Undo or Redo of exactly what the question counted (its token): the host refuses it once the files differ, and the question is asked again. */
  async function confirm({ redo, token }: { redo: boolean; token: string }) {
    setAsking(null); setWorking(true);
    try {
      const answer = await request({ action: redo ? 'redo-turn' : 'undo-turn', sessionId, token });
      if (!answer.ok) { if (answer.error.code === 'UNDO_STALE') { setWorking(false); await ask(redo, true); return; } throw new Error(answer.error.message); }
      const result = answer.value as UndoResult; onStatus(result.status);
      onNotice({ text: undoSaid(redo, chat()), failed: false });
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
        {notice && <button type="button" className="quiet-button small icon-button" aria-label="Dismiss" onClick={() => onNotice(null)}><X size={12} /></button>}
      </>}
  </div>;
}
