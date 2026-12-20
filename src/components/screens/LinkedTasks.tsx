import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import type { LinkedComputer, RemoteTask } from '../../../shared/remote';
import { taskFlag } from '../../../phone/state';
import { workbench } from '../../runtime/workbench';
import { ago } from '../workspace/EmptyWorkspace';
import { LinkedPanel, useNote } from './LinkedPanel';

const COLUMNS: { status: RemoteTask['status']; label: string }[] = [{ status: 'todo', label: 'To do' }, { status: 'working', label: 'Working' }, { status: 'review', label: 'Ready for review' }, { status: 'done', label: 'Done' }];
/**
 * The moves its board takes from another computer, as its phones offer them: a card that waits starts working, one ready
 * for review is marked done. Any other move is made on that computer. The computer decides what it takes.
 */
export const MOVES: Partial<Record<RemoteTask['status'], { to: RemoteTask['status']; label: string }>> = { todo: { to: 'working', label: 'Start working' }, review: { to: 'done', label: 'Mark done' } };
/** Another computer's tasks board by column: what each card is, why it needs the person, and the moves its phones may make. */
export function TasksView({ computer, tasks, move, busy }: { computer: LinkedComputer; tasks: RemoteTask[]; move: (task: RemoteTask, to: RemoteTask['status']) => void; busy: boolean }) {
  if (!tasks.length) return <div className="ui-empty linked-empty"><ClipboardList aria-hidden="true" /><h3>No tasks on {computer.name}</h3><p>Give a channel a task there (Task on its tile).</p></div>;
  return <>{COLUMNS.map((column) => { const list = tasks.filter((task) => task.status === column.status); const step = MOVES[column.status];
    return list.length ? <div key={column.status} className="ui-card"><div className="ui-card-head"><h3>{column.label}</h3><span className="ui-count neutral">{list.length}</span></div>
      <ul className="ui-list">{list.map((task) => { const flag = column.status === 'working' ? taskFlag(task) : null; return <li key={task.id} className="ui-row"><span className="ui-row-main"><strong>{task.title}</strong>
        <small>{task.channel ? `CH${task.channel} · ` : ''}{ago(task.updatedAt)}{task.files.length ? ` · ${task.files.length} ${task.files.length === 1 ? 'file' : 'files'}` : ''}{flag ? ` · ${flag}` : ''}</small></span>
        {step && <button className="button secondary small" disabled={busy || !computer.connected} aria-label={`${step.label}: ${task.title}`} onClick={() => move(task, step.to)}>{step.label}</button>}</li>; })}</ul></div> : null; })}</>;
}
export function LinkedTasks({ computer, onChannels }: { computer: LinkedComputer; onChannels: () => void }) {
  const [busy, setBusy] = useState(false); const note = useNote();
  return <LinkedPanel<RemoteTask[]> computer={computer} title="Tasks" request={(id) => ({ action: 'linked-tasks', id })} onChannels={onChannels}>{(tasks, reload) =>
    <><TasksView computer={computer} tasks={tasks} busy={busy} move={(task, to) => { setBusy(true); note.clear(); void workbench({ action: 'linked-task-move', id: computer.id, taskId: task.id, status: to }).then(() => note.say(`${task.title} moved on ${computer.name}.`)).catch(note.fail).finally(() => { setBusy(false); reload(); }); }} />{note.line}</>}</LinkedPanel>;
}
