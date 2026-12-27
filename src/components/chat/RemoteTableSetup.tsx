import { useEffect, useId, useRef, useState } from 'react';
import { LoaderCircle, Plus, Trash2, X } from 'lucide-react';
import type { RemoteTableOpen, RemoteTables } from '../../../shared/remote-tables';
import { DEFAULT_MODEL } from '../../../shared/model-name';
import { agentFor, agentValue, canAdd, canRemove, draftTable, isLead, openRequest, remoteTableProblem, seatTitle, withAgent, withModel, withoutSeat, withSeat, type RemoteTableDraft, type TableLead } from './remote-table-model';

/** How a device reads the tables of the computer a chat runs on, and opens one there; `read` answers null when that computer's Trace is too old to say. */
export interface RemoteTableAccess { read: () => Promise<RemoteTables | null>; open: (request: RemoteTableOpen) => Promise<void> }
const message = (error: unknown) => error instanceof Error ? error.message : 'The Round Table could not be opened.';

/**
 * Round Table setup on a phone and in a linked computer's tab: one of that computer's tables, with each seat's agent and
 * model, who edits files and the rounds changed for this time. Names, instructions and duties stay as saved there. That
 * computer opens it as its own panel does, so nothing is left behind when an agent does not start.
 */
export function RemoteTableSetup({ sessionId, tables, lead, leadName, onOpen, onClose }: { sessionId: string; tables: RemoteTables; lead: TableLead; leadName: string; onOpen: RemoteTableAccess['open']; onClose: () => void }) {
  const id = useId(); const dialog = useRef<HTMLDialogElement>(null); const { agents } = tables;
  const [draft, setDraft] = useState<RemoteTableDraft>(() => draftTable(tables.tables[0], lead)); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  useEffect(() => { const element = dialog.current; if (element && !element.open) element.showModal?.(); }, []);
  const change = (next: RemoteTableDraft) => { setDraft(next); setError(''); };
  const problem = remoteTableProblem(draft, agents); const hierarchy = draft.table.kind === 'hierarchy'; const everyone = draft.table.work === 'everyone';
  const start = async () => { setBusy(true); setError(''); try { await onOpen(openRequest(draft, sessionId)); onClose(); } catch (failure) { setError(message(failure)); setBusy(false); } };
  return <dialog ref={dialog} className="table-setup remote-table-setup" aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (!busy && !problem) void start(); }}>
      <header><h2 id={`${id}-title`}>Round Table</h2><button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button></header>
      <div className="table-setup-body">
        <label className="ui-field">Table<select aria-label="Table" value={draft.table.id} disabled={busy} onChange={(event) => { const table = tables.tables.find((item) => item.id === event.target.value); if (table) change(draftTable(table, lead)); }}>{tables.tables.map((table) => <option key={table.id} value={table.id}>{table.name}</option>)}</select></label>
        <p className="ui-hint">{hierarchy ? 'One agent plans, one builds and others review. You approve the plan before anything is changed.' : everyone ? 'The agents discuss, then each does its part, and this chat combines the work.' : 'The agents discuss each message, then one of them does the work.'}</p>
        <ol className="table-setup-seats">{draft.seats.map((seat, index) => { const leads = isLead(draft, index); const models = agentFor(agents, seat)?.models ?? []; const title = seatTitle(draft, index, agents, leadName);
          return <li key={index}><fieldset disabled={busy}><legend>{`Seat ${index + 1} · ${title}`}</legend>
            {leads ? <p className="ui-hint">This chat, with the agent and model it has ({leadName}).</p> : <div className="table-setup-row">
              <label className="ui-field">Agent<select aria-label={`Seat ${index + 1} agent`} aria-invalid={!agentFor(agents, seat) || undefined} value={agentValue(seat)} onChange={(event) => { const agent = agents.find((item) => agentValue(item) === event.target.value); if (agent) change(withAgent(draft, index, agent)); }}>
                {!agentFor(agents, seat) && <option value={agentValue(seat)}>{`${seat.agent ?? seat.engine} · not turned on`}</option>}{agents.map((agent) => <option key={agentValue(agent)} value={agentValue(agent)}>{agent.name}</option>)}</select></label>
              <label className="ui-field">Model<select aria-label={`Seat ${index + 1} model`} value={seat.model} onChange={(event) => change(withModel(draft, index, event.target.value))}><option value="">{DEFAULT_MODEL}</option>
                {seat.model && !models.some((model) => model.id === seat.model) && <option value={seat.model}>{`${seat.model} · saved`}</option>}{models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label></div>}
            {canRemove(draft, index) && <button type="button" className="quiet-button small" aria-label={`Remove seat ${index + 1}`} onClick={() => change(withoutSeat(draft, index))}><Trash2 size={13} aria-hidden="true" />Remove</button>}
          </fieldset></li>; })}</ol>
        {canAdd(draft, agents) && <button type="button" className="button secondary small table-setup-add" disabled={busy} onClick={() => change(withSeat(draft, agents))}><Plus size={14} aria-hidden="true" />Add seat</button>}
        <div className="table-setup-row">
          {!hierarchy && !everyone && <label className="ui-field">Edits files<select aria-label="Edits files" value={draft.driver} disabled={busy} onChange={(event) => change({ ...draft, driver: Number(event.target.value) })}>{draft.seats.map((_, index) => <option key={index} value={index}>{`Seat ${index + 1} · ${seatTitle(draft, index, agents, leadName)}`}</option>)}</select></label>}
          <label className="ui-field">{hierarchy ? 'Review rounds' : 'Rounds'}<select aria-label={hierarchy ? 'Review rounds' : 'Rounds'} value={draft.rounds} disabled={busy} onChange={(event) => change({ ...draft, rounds: Number(event.target.value) })}>{[0, 1, 2, 3, 4, 5].filter((rounds) => rounds > 0 || !hierarchy && !everyone).map((rounds) => <option key={rounds} value={rounds}>{rounds}</option>)}</select></label>
        </div>
      </div>
      <footer><div className="table-setup-messages" aria-live="polite">{(error || problem) && <p className="error-message" role="alert">{error || problem}</p>}{busy && <p role="status"><LoaderCircle size={13} className="spin" aria-hidden="true" /> Starting the agents…</p>}</div>
        <button type="submit" className="button primary" disabled={busy || Boolean(problem)}>Start Round Table</button></footer>
    </form>
  </dialog>;
}
