import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import type { LinkedComputer, RemoteMemory } from '../../../shared/remote';
import { workbench } from '../../runtime/workbench';
import { ago } from '../workspace/EmptyWorkspace';
import { LinkedPanel, useNote } from './LinkedPanel';

/** Leaves a handoff for that computer's agents in one of its projects: both agents there see it in their next session. */
export function LeaveLinkedHandoff({ computer, project, onSaved }: { computer: LinkedComputer; project: string; onSaved: () => void }) {
  const [title, setTitle] = useState(''); const [content, setContent] = useState(''); const [busy, setBusy] = useState(false); const note = useNote();
  const save = () => { setBusy(true); note.clear(); void workbench({ action: 'linked-handoff', id: computer.id, project, title: title.trim(), content: content.trim() }).then(() => { setTitle(''); setContent(''); note.say(`Handoff saved on ${computer.name}. Its agents see it in their next session.`); onSaved(); }).catch(note.fail).finally(() => setBusy(false)); };
  return <div className="ui-card"><div className="ui-card-head"><h3>Leave a handoff</h3></div>
    <label className="ui-field">Title<input className="ui-input" value={title} maxLength={200} autoComplete="off" onChange={(event) => setTitle(event.target.value)} /></label>
    <label className="ui-field">Note<textarea className="ui-input" rows={4} value={content} maxLength={20000} onChange={(event) => setContent(event.target.value)} /></label>
    <div className="linked-settings-actions"><button className="button primary" disabled={busy || !computer.connected || !title.trim() || !content.trim()} onClick={save}>{busy ? 'Saving…' : 'Save handoff'}</button></div>{note.line}</div>;
}
/** Another computer's shared memory by project: its newest handoff notes to read, and a box to leave one. */
export function MemoryView({ computer, projects, reload }: { computer: LinkedComputer; projects: RemoteMemory[]; reload: () => void }) {
  const [chosen, setChosen] = useState('');
  if (!projects.length) return <div className="ui-empty linked-empty"><BookOpen aria-hidden="true" /><h3>No projects on {computer.name} yet</h3><p>Projects with channels there show here.</p></div>;
  const shown = projects.find((item) => item.project === chosen) ?? projects[0];
  return <>
    <label className="ui-field">Project<select value={shown.project} onChange={(event) => setChosen(event.target.value)}>{projects.map((item) => <option key={item.project} value={item.project}>{item.name || item.project}</option>)}</select></label>
    <LeaveLinkedHandoff computer={computer} project={shown.project} onSaved={reload} />
    {!shown.notes.length && <p className="muted">No handoff notes in this project yet.</p>}
    {shown.notes.map((note) => <details key={note.id} className="ui-card linked-note"><summary><strong>{note.title}</strong> <span className="muted">{note.author} · {ago(note.createdAt)}</span></summary><p className="linked-note-body">{note.content}</p></details>)}</>;
}
export function LinkedMemory({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  return <LinkedPanel<RemoteMemory[]> computer={computer} title="Memory" request={(id) => ({ action: 'linked-memory', id })} onChannels={onChannels}>{(projects, reload) => <MemoryView computer={computer} projects={projects} reload={reload} />}</LinkedPanel>;
}
