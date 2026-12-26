import { useShallow } from 'zustand/react/shallow';
import { useEffect, useState } from 'react';
import { Download, FilePlus2, Pencil, Plus, Power, Search, Sparkles, Trash2, Wand2 } from 'lucide-react';
import type { AgentDraft, AgentEntry, AgentFetched, AgentList } from '../../../shared/agents';
import { READY_AGENTS } from '../../../shared/agent-catalog';
import type { PluginBrowseItem } from '../../../shared/plugins';
import { workbench } from '../../runtime/workbench';
import { refreshAgents, setAgents, useAgentStore } from '../../state/agent-store';
import { ConfirmStep } from '../ConfirmStep';
import { EngineAvatar } from '../tile/EngineAvatar';
import { openSettings } from '../../state/settings-section';
import { AgentDefinitionForm } from './AgentDefinitionForm';
import type { Draft } from './definition-form-model';

type Editing = { draft?: Draft; editing?: string; problems?: string[]; note?: string } | null;

/** Busy, an error, and the definition form open on a new agent or one being edited. */
function useAgentWork() {
  const [form, setForm] = useState<Editing>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(''); try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return { form, setForm, busy, error, run };
}

/**
 * Settings → Agents → Add an agent (docs/custom-agents.md): Ready-made, Draft it for me (reads the program's help and asks
 * the person's Claude Code to fill in the form) and From a list (a definition shared on GitHub, into the same form). The
 * form takes the card's place and saves through a native confirmation that names the exact command.
 */
export function AddAgentCard() {
  const { agents, found, error: listError } = useAgentStore(useShallow((s) => ({ agents: s.agents, found: s.found, error: s.error }))); const { form, setForm, busy, error, run } = useAgentWork();
  const [program, setProgram] = useState(''); const [noClaude, setNoClaude] = useState(false);
  const [repo, setRepo] = useState(''); const [list, setList] = useState<PluginBrowseItem[] | null>(null);
  const loadList = () => run(async () => setList(await workbench<PluginBrowseItem[]>({ action: 'agent-browse' })));
  // A shared definition opens in the form; only Save (and its system dialog) adds it.
  const fetchShared = (from: string) => run(async () => { const result = await workbench<AgentFetched>({ action: 'agent-fetch', repo: from.trim() }); setForm({ draft: result.definition, problems: result.problems, note: `From ${result.source.repo} (${result.source.commit.slice(0, 8)}). Nobody has reviewed it: check the program and its arguments before you save.` }); });
  useEffect(() => { void refreshAgents(); }, []);
  const draft = () => run(async () => {
    setNoClaude(false);
    try { const result = await workbench<AgentDraft>({ action: 'agent-draft', command: program.trim() }); setForm({ draft: result.definition, problems: result.problems }); }
    catch (e) { if (/Claude Code was not found/.test((e as Error).message)) setNoClaude(true); throw e; }
  });
  const saved = (next: AgentList) => { setAgents(next); setForm(null); setProgram(''); setRepo(''); };
  return <>
    {(error || listError) && <p className="error-message" role="alert">{error || listError}</p>}
    {form ? <div className="tr-wide"><AgentDefinitionForm key={form.editing ?? 'new'} initial={form.draft} editing={form.editing} problems={form.problems} note={form.note} onSaved={saved} onCancel={() => setForm(null)} /></div>
      : <article className="ui-card agents-add" id="settings-add-agent" aria-label="Add an agent"><div className="ui-card-head"><Wand2 aria-hidden="true" /><h3>Add an agent</h3></div>
        <ReadyAgents added={agents.map((agent) => agent.id)} found={found} busy={busy} onAdd={(id) => void run(async () => saved(await workbench<AgentList>({ action: 'agent-ready', id })))} />
        <p>Or type the program’s name. Trace reads its help and asks your Claude Code to fill in the details; you check them before saving.</p>
        <form className="hub-form" onSubmit={(event) => { event.preventDefault(); if (program.trim()) void draft(); }}>
          <label>Program<input aria-label="Program to add" value={program} spellCheck={false} onChange={(event) => setProgram(event.target.value)} placeholder="aider, goose…" /></label>
          <div className="ui-actions"><button className="button primary" disabled={busy || !program.trim()}><Sparkles size={14} aria-hidden="true" />{busy ? 'Drafting… (up to 2 minutes)' : 'Draft it for me'}</button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => setForm({ draft: { schema: 1, id: '', name: '', program: { command: program.trim() }, status: { quietSeconds: 4 } } })}><FilePlus2 size={14} aria-hidden="true" />Fill in the form myself</button></div>
        </form>
        {noClaude && <p className="ui-hint" role="status">Drafting needs Claude Code on this computer. Fill in the form yourself instead, or sign in to Claude Code under Settings → Accounts.</p>}
        <section className="agents-from-list" aria-labelledby="agents-from-list-title">
          <h3 id="agents-from-list-title">From a list</h3>
          <p className="ui-hint">Agents people share on GitHub with the topic trace-agent. Nobody reviews this list: check what an agent runs before you save it.</p>
          <form className="hub-form" onSubmit={(event) => { event.preventDefault(); if (repo.trim()) void fetchShared(repo); }}>
            <label>GitHub repository<input aria-label="GitHub repository with an agent" value={repo} spellCheck={false} onChange={(event) => setRepo(event.target.value)} placeholder="owner/repo" /></label>
            <div className="ui-actions"><button className="button secondary" disabled={busy || !repo.trim()}><Download size={14} aria-hidden="true" />Get it</button>
              <button type="button" className="button secondary" disabled={busy} onClick={() => void loadList()}><Search size={14} aria-hidden="true" />{list ? 'Search again' : 'Show shared agents'}</button></div>
          </form>
          {list && (list.length ? <ul className="ui-list">{list.map((item) => <li key={item.repo} className="ui-row"><span className="ui-row-main"><strong>{item.repo}</strong><small>{item.description || 'No description'}</small><small className="ui-hint">★ {item.stars}{item.pushedAt ? ` · updated ${new Date(item.pushedAt).toLocaleDateString()}` : ''}</small></span><button type="button" className="button secondary small" disabled={busy} onClick={() => void fetchShared(item.repo)}>Look at it</button></li>)}</ul>
            : <p className="ui-hint">Nobody has shared an agent with the topic trace-agent yet.</p>)}
        </section>
      </article>}
  </>;
}

/**
 * An added agent's own page (Settings → Agents → the agent): its state, Turn on (an agent copied in or changed on another
 * computer starts only once confirmed here) and Edit, which opens its definition in the form. Remove agent is in the page's
 * title (RemoveAgent): as an icon at the end of this row, in the page's last card, it went unfound (1.70.1).
 */
export function AgentDefinitionCard({ agentId }: { agentId: string }) {
  const agent = useAgentStore((state) => state.agents.find((item) => item.id === agentId)); const { form, setForm, busy, error, run } = useAgentWork();
  if (!agent) return null;
  if (form) return <div className="tr-wide"><AgentDefinitionForm key={form.editing ?? 'new'} initial={form.draft} editing={form.editing} problems={form.problems} note={form.note} onSaved={(next) => { setAgents(next); setForm(null); }} onCancel={() => setForm(null)} /></div>;
  return <article className="ui-card" aria-label="Definition"><div className="ui-card-head"><FilePlus2 aria-hidden="true" /><h3>Definition</h3></div>
    {error && <p className="error-message" role="alert">{error}</p>}
    <ul className="ui-list agent-definition"><AgentRow agent={agent} busy={busy}
      onEdit={() => agent.definition && setForm({ draft: agent.definition as unknown as Draft, editing: agent.id })}
      onActivate={() => void run(async () => setAgents(await workbench<AgentList>({ action: 'agent-activate', id: agent.id })))} /></ul>
  </article>;
}

/**
 * Remove agent, in words (an added agent's page title, and its card under Your agents): its question in place first, then
 * the host's agent-remove, which keeps a private copy with the configuration backups; then back to Agents.
 */
export function RemoveAgent({ agent }: { agent: Pick<AgentEntry, 'id' | 'look'> }) {
  const { busy, error, run } = useAgentWork(); const [asking, setAsking] = useState(false);
  return <RemoveAgentStep name={agent.look.name} asking={asking} busy={busy} error={error} onAsk={() => setAsking(true)} onCancel={() => setAsking(false)}
    onConfirm={() => { setAsking(false); void run(async () => { setAgents(await workbench<AgentList>({ action: 'agent-remove', id: agent.id })); openSettings('agents'); }); }} />;
}
/** RemoveAgent as drawn: the button or its question (ConfirmStep, with Keep focused), and what went wrong. */
export function RemoveAgentStep({ name, asking, busy, error, onAsk, onCancel, onConfirm }: { name: string; asking: boolean; busy: boolean; error: string; onAsk: () => void; onCancel: () => void; onConfirm: () => void }) {
  return <>{asking ? <ConfirmStep question={`Remove ${name}? Its channels can no longer start.`} action="Remove agent" busy={busy} onCancel={onCancel} onConfirm={onConfirm} />
    : <button type="button" className="button danger small" aria-label={`Remove agent ${name}`} disabled={busy} onClick={onAsk}><Trash2 aria-hidden="true" />Remove agent</button>}
    {error && <span className="error-message" role="alert">{error}</span>}</>;
}

/** Ready-made agents (shared/agent-catalog.ts): one click adds one, through the host's usual confirmation dialog. */
export function ReadyAgents({ added, found = [], busy, onAdd }: { added: string[]; /** Of those that belong to an app, the ones on this computer: the others are not offered. */ found?: string[]; busy: boolean; onAdd: (id: string) => void }) {
  return <section className="agents-ready" aria-labelledby="agents-ready-title">
    <h3 id="agents-ready-title">Ready-made</h3>
    <ul className="ui-list">{READY_AGENTS.filter((ready) => !ready.placeOnly || found.includes(ready.definition.id) || added.includes(ready.definition.id)).map(({ definition, about }) => <li key={definition.id} className="ui-row"><span className="ui-row-main"><strong>{definition.name}</strong><small title={about}>{about}</small></span>
      {added.includes(definition.id) ? <span className="ui-badge dot neutral">Added</span> : <button type="button" className="button secondary small" disabled={busy} aria-label={`Add ${definition.name}`} onClick={() => onAdd(definition.id)}><Plus size={14} aria-hidden="true" />Add</button>}</li>)}</ul>
  </section>;
}

function AgentRow({ agent, busy, onEdit, onActivate }: { agent: AgentEntry; busy: boolean; onEdit: () => void; onActivate: () => void }) {
  const state = agent.problem ? { word: 'Needs a fix', tone: 'warning' } : agent.active ? { word: 'On', tone: 'success' } : { word: 'Off', tone: 'neutral' };
  return <li className="ui-row">
    <EngineAvatar engine="custom" agentId={agent.id} size="" />
    <span className="ui-row-main"><strong>{agent.look.name}</strong><small title={agent.problem ?? agent.program ?? undefined}>{agent.problem ?? (agent.active ? agent.program : agent.synced ? `${agent.synced.changed ? 'Changed on' : 'Added from'} your other computer (${agent.synced.from}). Check it, then turn it on.` : 'Turned off, changed or copied in: turn it on to confirm the command it runs.')}</small></span>
    <span className={`ui-badge dot ${state.tone}`}>{state.word}</span>
    {!agent.active && agent.definition && <button type="button" className="quiet-button small" disabled={busy} onClick={onActivate}><Power size={12} aria-hidden="true" />Turn on</button>}
    {agent.definition && <button type="button" className="quiet-button small" disabled={busy} onClick={onEdit}><Pencil size={12} aria-hidden="true" />Edit</button>}
  </li>;
}
