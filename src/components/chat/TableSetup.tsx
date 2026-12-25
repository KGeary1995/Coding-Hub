import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { DUTY_LABEL, isBuiltInPreset, MAX_PRESET_NAME, MAX_SEAT_INSTRUCTIONS, MAX_SEAT_NAME, MAX_SEATS, SEAT_DUTIES, type TableKind } from '../../../shared/table-seats';
import { MAX_CHANNELS, MAX_MODEL_LENGTH } from '../../../shared/schemas';
import { isAgentConfig, isChatRun, seatEngineOf, type SeatEngine } from '../../../shared/types';
import { agentModels, choosesModels, lookOf, refreshAgents, useAgentModels, useAgentStore } from '../../state/agent-store';
import type { CodexModelCatalog, GeminiModelCatalog } from '../../../shared/workbench';
import { openTable, seatRoom, seatEffort, seatProfile, changeSeats, startTable, tableSeats } from '../../runtime/round-table';
import { workbench } from '../../runtime/workbench';
import { deletePreset, savePreset, useTablePresets } from '../../state/table-presets';
import { useWorkspaceStore } from '../../state/workspace-store';
import { DEFAULT_MODEL, effortChoices, modelChoices, type ModelChoice } from '../../../shared/model-name';
import { EffortField } from '../EffortField';
import { useClaudeModels } from '../../runtime/use-claude-models';
import { ConfirmStep } from '../ConfirmStep';
import { modelProblem } from './seat-model';
import { addSeat, draftFromPreset, draftFromTable, draftProblem, patchSeat, pickPreset, placeholders, removePreset, removeSeat, roomNote, roundsRange, runSetup, saveAsPreset, setDriver, setWork, setDuty, updatePreset, withKind, type Draft, type SetupDeps, type SetupMode } from './table-setup-model';
import { channelDirectory } from '../../state/channel-names';
import { engineOffered } from '../../../shared/engine-use';
import { useEngineUse } from '../../state/engine-use';

const DEPS: SetupDeps = { startTable, openTable, changeSeats };
const AGENTS = [{ value: 'claude', label: 'Claude Code' }, { value: 'codex', label: 'Codex' }, { value: 'gemini', label: 'Gemini' }];
/** A seat's agent as the select names it: a built-in engine, or `custom:<id>` for one of the person's agents that speak ACP (phase 2). */
const agentValue = (seat: { engine: string; agent?: string }) => seat.engine === 'custom' ? `custom:${seat.agent ?? ''}` : seat.engine;
const agentOf = (value: string): { engine: SeatEngine; agent?: string } => value.startsWith('custom:') ? { engine: 'custom', agent: value.slice(7) } : { engine: value === 'codex' ? 'codex' : value === 'gemini' ? 'gemini' : 'claude' };
/** What Default model means, as the model select's tooltip: written under every seat (1.72) it said the same thing three times beside a select that already read Default model. */
const DEFAULT_MODEL_HINT = `${DEFAULT_MODEL}: the one the CLI uses when none is named.`;
const KIND_LABEL: Record<TableKind, string> = { discussion: 'Discussion: agents answer each other', hierarchy: 'Hierarchy: plan, build, review' };

/** The panel's first field (Table, or Seat 1's agent when a table's seats are changed): it takes the focus as the panel opens. */
export function firstField(dialog: Pick<ParentNode, 'querySelector'> | null) { return dialog?.querySelector<HTMLElement>('.table-setup-body :is(select, input, textarea):not(:disabled)') ?? null; }

/**
 * A click on the backdrop (the dialog itself) closes the panel only when the press began there too. A text selection
 * dragged out of a field ends in a click on the dialog (the nearest element holding both ends), which closed the panel
 * and lost every seat typed in.
 */
export const closesOnBackdrop = (pressedOutside: boolean, click: { target: unknown; currentTarget: unknown }) => pressedOutside && click.target === click.currentTarget;

/**
 * A folded section the person opens and closes: `initial` decides only as it first shows, and `force` opens it. Its open
 * state was worked out from what it held, so clearing a name or instructions typed in it folded it with the focus inside.
 */
export function Fold({ className, initial, force = false, summary, children }: { className: string; initial: boolean; force?: boolean; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(initial || force); useEffect(() => { if (force) setOpen(true); }, [force]);
  return <details className={className} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}><summary>{summary}</summary>{children}</details>;
}

/** The models Codex lists, for the model fields' suggestions; none when it cannot be asked (any text can still be typed). */
type NamedModel = ModelChoice;
/**
 * A seat's model, chosen by name from its agent's models (the list follows the seat's agent); "Another model…", or a
 * saved model the agent does not list, takes an exact ID. A typed field with suggestions offered nothing once it held
 * a model, and kept the other agent's model when the agent was changed (2026-11-22).
 */
function SeatModel({ label, describedBy, invalid, model, models, disabled, onChange }: { label: string; describedBy: string | undefined; invalid: boolean; model: string; models: NamedModel[]; disabled: boolean; onChange: (model: string) => void }) {
  const [other, setOther] = useState(false); const custom = other || Boolean(model && !models.some((item) => item.id === model));
  return <>
    <select aria-label={`${label} model`} aria-invalid={invalid && !custom ? true : undefined} aria-describedby={describedBy} title={model || custom ? undefined : DEFAULT_MODEL_HINT} value={custom ? 'other' : model} disabled={disabled} onChange={(event) => { const value = event.target.value; setOther(value === 'other'); if (value !== 'other') onChange(value); }}>
      <option value="">{DEFAULT_MODEL}</option>
      {models.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      <option value="other">Another model…</option>
    </select>
    {custom && <input aria-label={`${label} model ID`} aria-invalid={invalid ? true : undefined} aria-describedby={describedBy} placeholder="Model ID" maxLength={MAX_MODEL_LENGTH} value={model} disabled={disabled} spellCheck={false} onChange={(event) => onChange(event.target.value)} />}
  </>;
}
/** Gemini CLI's models for the signed-in account, by name (each names its effort); none while it has not listed them. */
function useGeminiModels(wanted: boolean, profileId?: string) {
  const [models, setModels] = useState<NamedModel[]>([]);
  useEffect(() => {
    setModels([]);
    if (!wanted || !window.codingHub) return; let live = true;
    void workbench<GeminiModelCatalog>({ action: 'gemini-models', profileId }).then((catalog) => { if (live) setModels(catalog.models.map((item) => ({ id: item.model, name: item.displayName || item.model }))); }).catch(() => {});
    return () => { live = false; };
  }, [wanted, profileId]);
  return models;
}
function useCodexModels(wanted: boolean, directory: string | null, profileId?: string) {
  const [data, setData] = useState<CodexModelCatalog>();
  useEffect(() => {
    setData(undefined);
    if (!wanted || !window.codingHub) return; let live = true;
    void workbench<CodexModelCatalog>({ action: 'codex-models', directory, profileId }).then((catalog) => { if (live) setData(catalog); }).catch(() => {});
    return () => { live = false; };
  }, [wanted, directory, profileId]);
  return { models: modelChoices({ engine: 'codex', models: data?.models ?? [] }), defaults: data?.defaults };
}

/**
 * The Round Table setup panel: pick a preset and change a copy of it, then Start (a new table, or one on a chat); or change the
 * seats of a table that is open or saved, then Apply. Each seat has its agent, model, name and instructions, and its duties
 * (a hierarchy) or whether it edits files (a discussion). `onFailure`: a new table closes the panel at Start and a failure goes
 * there (the caller shows it on the new channel's tile); without it the panel stays open and shows the message.
 */
export function TableSetup({ mode, directory: project, onClose, onFailure }: { mode: SetupMode; /** The project a new table works in (the open one when none is named). */ directory?: string | null; onClose: () => void; onFailure?: (error: string) => void }) {
  const id = useId(); const presets = useTablePresets();
  const sessions = useWorkspaceStore((state) => state.sessions); const rootDirectory = useWorkspaceStore((state) => state.rootDirectory);
  const lead = mode.type === 'new' ? null : sessions.find((session) => session.id === mode.leadId) ?? null;
  /** A table started on a chat: that chat leads, with its own agent and model. */
  const fixed = useMemo(() => mode.type === 'chat' && lead && isChatRun(lead.config) && isAgentConfig(lead.config) ? { engine: seatEngineOf(lead.config), model: lead.config.model, effort: seatEffort(lead.config), ...(lead.config.engine === 'custom' ? { agent: lead.config.agentId } : {}) } : undefined, [mode.type, lead?.id]);
  // The person's agents that are on and speak ACP can take a seat; one a seat already names stays listed (by its id if it is gone).
  const agents = useAgentStore((state) => state.agents); useEffect(() => { void refreshAgents(); }, []);
  const nameOf = (agentId: string) => lookOf(agents, agentId).name;
  const [draft, setDraft] = useState<Draft>(() => {
    if (mode.type === 'edit') return draftFromTable(tableSeats(mode.leadId), lead?.roundTable?.kind === 'hierarchy' ? 'hierarchy' : 'discussion', lead?.roundTable?.rounds ?? 2, lead?.roundTable?.work);
    return draftFromPreset(pickPreset(presets, mode.type === 'new' ? mode.table ?? 'discussion' : 'discussion'), fixed);
  });
  const [error, setError] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null); const pressedOutside = useRef(false);
  // The lead's own folder when it has one (an independent repository), running or not (before, an idle lead's was ignored).
  const directory = lead ? channelDirectory(lead, rootDirectory) : project ?? rootDirectory;
  const { models: claudeSeatModels, defaults: claudeDefaults } = useClaudeModels(draft.seats.some(seat => seat.engine === 'claude'), seatProfile(lead, 'claude'));
  const { models: codexModels, defaults: codexDefaults } = useCodexModels(draft.seats.some((seat) => seat.engine === 'codex'), directory, seatProfile(lead, 'codex'));
  const geminiModels = useGeminiModels(draft.seats.some((seat) => seat.engine === 'gemini'), seatProfile(lead, 'gemini'));
  // A custom seat lists what its agent offers (`agent-models`: its own list, or its ACP models, as Hermes'), asked once per agent as @mentions ask; its definition's choices meanwhile.
  const offered = useAgentModels((state) => state); const seatAgents = [...new Set(draft.seats.flatMap((seat) => seat.engine === 'custom' && seat.agent ? [seat.agent] : []))].join(' ');
  useEffect(() => { for (const agent of agents) if (seatAgents.split(' ').includes(agent.id) && choosesModels(agent)) void agentModels(agent.id).catch(() => {}); }, [seatAgents, agents]);
  const customModels = (agentId = ''): NamedModel[] => (offered[agentId] ?? agents.find((agent) => agent.id === agentId)?.definition?.models?.choices ?? []).map((model) => ({ id: model, name: model }));
  useEffect(() => {
    // Modal: focus moves in (the first field), Escape closes, and focus goes back to what opened it.
    // The first field, not the Close button the dialog would choose itself (the first control in it, in the header).
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null; dialog.current?.showModal(); firstField(dialog.current)?.focus();
    return () => { dialog.current?.close(); if (before?.isConnected) before.focus(); };
  }, []);

  const editing = mode.type === 'edit'; const hierarchy = draft.kind === 'hierarchy'; const use = useEngineUse();
  const room = seatRoom(mode.type === 'new' ? undefined : mode.leadId); const space = roomNote(draft, room, MAX_SEATS); const names = placeholders(draft, nameOf);
  // An engine switched off in Settings → Agents is not offered, unless a seat (a preset's) already has it, so it can be changed.
  const choices = [...AGENTS.filter((item) => engineOffered(use, item.value) || draft.seats.some((seat) => seat.engine === item.value)), ...agents.filter((agent) => agent.active && agent.look.chat).map((agent) => ({ value: `custom:${agent.id}`, label: agent.look.name })),
    ...draft.seats.filter((seat) => seat.engine === 'custom' && seat.agent && !agents.some((agent) => agent.active && agent.look.chat && agent.id === seat.agent)).map((seat) => ({ value: agentValue(seat), label: nameOf(seat.agent!) }))];
  // More seats than the agents and terminals already open leave room for: the host would refuse it, so it is said here.
  const problem = draftProblem(draft) ?? (draft.seats.length > room ? `This table has ${draft.seats.length} seats, but only ${room} fit now: Trace runs at most ${MAX_CHANNELS} agents and terminals at once, and every seat is one. Take a seat away or close a channel.` : null); const [low, high] = roundsRange(draft.kind, draft.work);
  const moving = editing && draft.work !== lead?.roundTable?.work;
  const own = presets.some((preset) => preset.id === draft.presetId && !isBuiltInPreset(preset.id));
  const change = (next: Draft) => { setDraft(next); setError(''); setNote(''); };
  /**
   * Table and Kind replace every seat with another table's: once the seats have been changed, they ask first (1.31.2;
   * before, a name, model or instructions typed in were lost without a word). `chosen` is the draft as last picked.
   */
  const [chosen, setChosen] = useState(draft); const [replacing, setReplacing] = useState<Draft | null>(null);
  const choose = (next: Draft) => { if (next === draft) return; if (JSON.stringify(draft) !== JSON.stringify(chosen)) { setReplacing(next); return; } change(next); setChosen(next); };

  const submit = async () => {
    setError(''); setNote('');
    if (problem) { setError(problem); return; }
    if (mode.type === 'new' && onFailure) { void runSetup(mode, draft, { ...DEPS, startTable: (preset) => startTable(preset, directory) }).then((failure) => { if (failure) onFailure(failure); }); onClose(); return; }
    setBusy(true); const failure = await runSetup(mode, draft, DEPS); setBusy(false);
    if (failure) setError(failure); else onClose();
  };
  /** Saves, updates or deletes one of the person's own tables; the message of a refusal stays in the panel. */
  const keep = async (work: () => Promise<string | null>, done: string, after?: () => void) => { setError(''); setNote(''); setBusy(true); const failure = await work(); setBusy(false); if (failure) setError(failure); else { setNote(done); after?.(); } };
  const kindOf = (value: string) => value as TableKind;

  return <dialog ref={dialog} className="table-setup" aria-labelledby={`${id}-title`} onClose={onClose} onMouseDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }} onClick={(event) => { if (closesOnBackdrop(pressedOutside.current, event)) onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }} onKeyDown={(event) => { /* Enter in a field must not start up to eight agents: Start is its button. */ if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') event.preventDefault(); }}>
      {/* Not landmarks (role none): a dialog's header and footer inside its form read as the page's banner and contentinfo. */}
      <header role="none"><h2 id={`${id}-title`}>{mode.type === 'new' ? 'New Round Table' : mode.type === 'chat' ? 'Round Table on this chat' : 'Seats at this Round Table'}</h2><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={14} /></button></header>
      <div className="table-setup-body">
        {!editing && <div className="table-setup-row">
          <label className="ui-field">Table<select aria-label="Table" value={draft.presetId} onChange={(event) => { const preset = presets.find((item) => item.id === event.target.value); if (preset) choose(draftFromPreset(preset, fixed)); }}>
            <optgroup label="Trace's own">{presets.filter((preset) => isBuiltInPreset(preset.id)).map((preset) => <option key={preset.id} value={preset.id}>{preset.name} · {preset.kind}</option>)}</optgroup>
            {presets.some((preset) => !isBuiltInPreset(preset.id)) && <optgroup label="Yours">{presets.filter((preset) => !isBuiltInPreset(preset.id)).map((preset) => <option key={preset.id} value={preset.id}>{preset.name} · {preset.kind}</option>)}</optgroup>}
          </select></label>
          <label className="ui-field">Kind<select aria-label="Kind of table" value={draft.kind} onChange={(event) => choose(withKind(draft, presets, kindOf(event.target.value), fixed))}>
            {(['discussion', 'hierarchy'] as const).map((kind) => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}</select></label>
        </div>}
        {replacing && <ConfirmStep question="Replace the seats you changed?" action="Replace them" onCancel={() => setReplacing(null)} onConfirm={() => { change(replacing); setChosen(replacing); setReplacing(null); }} />}
        {editing && <p className="ui-hint">{hierarchy ? 'A hierarchy Round Table' : 'A discussion Round Table'}. Seats can only be changed while the Round Table is not working; Trace says so if it is. Changing a seat's model or effort restarts that agent and resumes its conversation.</p>}
        {mode.type === 'chat' && <p className="ui-hint">This chat leads the table with its own agent and model{hierarchy ? ', as the builder' : ''}.</p>}

        <ol className="table-setup-seats" aria-label="Seats">
          {draft.seats.map((seat, index) => { const base = `${id}-${seat.key}`; const label = `Seat ${index + 1}`; const why = modelProblem(seat.model); const list = seat.engine === 'codex' ? codexModels : seat.engine === 'gemini' ? geminiModels : seat.engine === 'custom' ? customModels(seat.agent) : claudeSeatModels;
            const defaults = seat.engine === 'codex' ? codexDefaults : claudeDefaults;
            const hint = why || (seat.keepsModel ? 'This chat keeps its model and effort. Change them in channel settings.' : editing && seat.session ? 'Changing the model or effort restarts this agent and resumes its conversation.' : '');
            return <li key={seat.key}><fieldset>
              <legend>{label}{seat.lead ? ' · leads the table' : ''}{seat.status && seat.status !== 'running' ? ` · ${seat.status}` : ''}</legend>
              <div className="table-setup-row">
                <label className="ui-field">Agent<select aria-label={`${label} agent`} value={agentValue(seat)} disabled={seat.keepsAgent} onChange={(event) => change(patchSeat(draft, index, { agent: undefined, ...agentOf(event.target.value), model: '', effort: undefined }))}>{choices.map((agent) => <option key={agent.value} value={agent.value}>{agent.label}</option>)}</select></label>
                <label className="ui-field">Model<SeatModel key={agentValue(seat)} label={label} describedBy={hint ? `${base}-model` : undefined} invalid={Boolean(why)} model={seat.model} models={list} disabled={Boolean(seat.keepsModel)} onChange={(model) => change(patchSeat(draft, index, { model, effort: seat.effort && effortChoices(seat.engine, list, model, defaults).includes(seat.effort) ? seat.effort : undefined }))} /></label>
                {(seat.engine === 'claude' || seat.engine === 'codex') && <EffortField seatLabel={label} engine={seat.engine} models={list} model={seat.model} defaults={defaults} value={seat.effort} disabled={seat.keepsModel} change={effort => change(patchSeat(draft, index, { effort: effort || undefined }))} />}
                <label className="ui-field">Name<input aria-label={`${label} name`} placeholder={names[index]} maxLength={MAX_SEAT_NAME} value={seat.name} onChange={(event) => change(patchSeat(draft, index, { name: event.target.value }))} /></label>
              </div>
              {hint && <small id={`${base}-model`} className={`ui-hint ${why ? 'error-message' : ''}`} role={why ? 'alert' : undefined}>{hint}</small>}
              {/* Folded unless it holds words (1.72): three open boxes made a default table a long scroll before Start. */}
              <Fold className="table-setup-more" initial={Boolean(seat.instructions)} summary={`Instructions${seat.instructions ? '' : ' (optional)'}`}>
                <label className="ui-field"><textarea aria-label={`${label} instructions`} rows={3} maxLength={MAX_SEAT_INSTRUCTIONS} placeholder="Optional: what this seat should focus on or keep in mind" value={seat.instructions} onChange={(event) => change(patchSeat(draft, index, { instructions: event.target.value }))} />
                <small className="ui-hint tnum">{seat.instructions.length.toLocaleString('en-US')} of {MAX_SEAT_INSTRUCTIONS.toLocaleString('en-US')} characters</small></label></Fold>
              {/* Its duties (or Edits files) and Remove seat on one line: on a 1280 x 720 screen the panel scrolled 338 px before Start (1.72 audit). */}
              <div className="table-setup-seat-foot">
              {hierarchy
                ? <div role="group" aria-label={`${label} duties`} className="table-setup-duties">{SEAT_DUTIES.map((duty) => <label key={duty} className="ui-check"><input type="checkbox" checked={seat.duties.includes(duty)} disabled={duty === 'build' || seat.lead} onChange={(event) => change(setDuty(draft, index, duty, event.target.checked))} />{DUTY_LABEL[duty]}</label>)}</div>
                : draft.work ? <span className="ui-hint">{seat.lead ? 'Does its part in the project folder, then combines everyone’s work there.' : 'Does its part in its own copy of the project.'}</span>
                : <label className="ui-check"><input type="radio" name={`${id}-driver`} checked={draft.driver === index} onChange={() => change(setDriver(draft, index))} />Edits files <span className="ui-hint">(works alone after the discussion; the others only discuss and review)</span></label>}
              {!seat.lead && <button type="button" className="quiet-button small" aria-label={`Remove ${label}`} onClick={() => change(removeSeat(draft, index))}><Trash2 size={13} />Remove seat</button>}
              </div>
              {hierarchy && seat.lead && <small className="ui-hint">The builder leads the table and only builds; the other seats stay read-only.</small>}
            </fieldset></li>; })}
        </ol>
        <div className="table-setup-row table-setup-add">
          <button type="button" className="button secondary small" disabled={space.left === 0} onClick={() => change(addSeat(draft, room))}><Plus size={13} />Add seat</button>
          <span className="ui-hint" aria-live="polite">{draft.seats.length} {draft.seats.length === 1 ? 'seat' : 'seats'}. {space.text}</span>
        </div>
        {!hierarchy && <label className="ui-field table-setup-rounds">After the discussion
          <select aria-label="After the discussion" value={draft.work ?? 'driver'} onChange={(event) => change(setWork(draft, event.target.value === 'everyone'))}><option value="driver">One agent does the work</option><option value="everyone">Everyone does their part</option></select>
          <small className="ui-hint">{draft.work ? 'All work at the same time, each in its own copy of the project, then the agent that leads the table combines the work. Needs a Git repository. Uses more tokens.' : 'The agent marked “Edits files” works alone; the others only discuss and review.'}{moving && ' Changing this starts the other agents again: they get the latest messages, not the whole conversation.'}</small></label>}
        <label className="ui-field table-setup-rounds">{hierarchy ? 'Review rounds' : 'Rounds'}
          <select aria-label={hierarchy ? 'Review rounds' : 'Rounds'} value={draft.rounds} onChange={(event) => change({ ...draft, rounds: Number(event.target.value) })}>{Array.from({ length: high - low + 1 }, (_, at) => low + at).map((count) => <option key={count} value={count}>{count}</option>)}</select>
          <small className="ui-hint">{hierarchy ? 'How many times the reviewers review and the builder fixes, before the final review (if there is one).' : 'How many times each agent replies to the others.'}</small></label>

        {/* Saving it as a preset is folded until wanted (open for one of the person's own, or a name given): it was always open. */}
        <Fold className="table-setup-presets" initial={own || Boolean(draft.name)} force={own || deleting} summary="Save as a preset"><div className="table-setup-presets-body">
          <label className="ui-field">Name for a saved table<input aria-label="Name for a saved table" maxLength={MAX_PRESET_NAME} value={draft.name} placeholder="For example: Two reviewers" onChange={(event) => change({ ...draft, name: event.target.value })} /></label>
          <div className="ui-actions">
            <button type="button" className="button secondary small" disabled={busy} onClick={() => { const next = crypto.randomUUID(); void keep(() => saveAsPreset(draft, next, { savePreset, deletePreset }), 'Saved as one of your tables.', () => setDraft((current) => { const saved = { ...current, presetId: next }; setChosen(saved); return saved; })); }}>Save as preset</button>
            {own && <button type="button" className="button secondary small" disabled={busy} onClick={() => void keep(() => updatePreset(draft, { savePreset, deletePreset }), 'Your table is updated.')}>Update preset</button>}
            {own && !deleting && <button type="button" className="button secondary small" disabled={busy} onClick={() => setDeleting(true)}>Delete preset</button>}
            {own && deleting && <ConfirmStep question="Delete this table?" action="Delete preset" busy={busy} onCancel={() => setDeleting(false)} onConfirm={() => { setDeleting(false); void keep(() => removePreset(draft.presetId, { savePreset, deletePreset }), 'Deleted. Tables already open keep their seats.', () => setDraft((current) => { /* `chosen` follows, in its preset only: seats nobody changed are not asked about at the next Table or Kind, and changed ones still are. */ const presetId = pickPreset(presets, current.kind, null).id; setChosen((was) => ({ ...was, presetId })); return { ...current, presetId }; })); }} />}
          </div>
        </div></Fold>
      </div>
      <footer role="none">
        <div className="table-setup-messages">
          {(error || problem) && <p className="error-message" role="alert">{error || problem}</p>}
          {note && !error && <p className="ui-hint" role="status">{note}</p>}
        </div>
        <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        <button type="submit" className="button primary" disabled={busy || problem !== null}>{editing ? 'Apply' : 'Start Round Table'}</button>
      </footer>
    </form>
  </dialog>;
}
