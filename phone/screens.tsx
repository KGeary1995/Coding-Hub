import { ChevronDown, MessageSquare, MessagesSquare, Pause, Play, Search, SlidersHorizontal } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PLAN_NAME, readingTime, type PlanLimits } from '../shared/plan-limits';
import { elsewhereTotal } from '../shared/hub';
import { botTone } from '../shared/bots';
import { LEARNED_ON_PHONE, learnedParts, lessonsWords } from '../shared/bot-learning';
import type { RemoteBotAction, RemoteBots, RemoteHistoryItem, RemoteMemory, RemoteProject, RemoteRoom, RemoteRoomMessage, RemoteTask, RemoteTaskDetail, RemoteUsage, RemoteUsagePeriod } from '../shared/remote';
import { ROOM_STATE_WORD, stopWords, tooLong, workTitle } from '../shared/bot-room';
import type { RemoteBotChat } from '../shared/bot-chat';
import { PHONE_SETTINGS, validQuietHours, type PhoneQuietHours, type PhoneSetting, type PhoneSettings } from '../shared/phone-settings';
import { findSettings, SETTINGS_SECTIONS } from '../shared/settings-index';
import { api } from './api';
import { AddTeamForm, BotSettingsScreen, BotTools, QuietHoursForm, TeamTools, manageBot, type Approve, type Manage } from './bot-manage';
import { LearnedFolded } from '../src/components/LearnedFolded';
import { LevelMeter } from '../src/components/LevelMeter';
import { PHONE_ACCESS_PLACE, WATCH_ONLY } from '../shared/settings-index';
import { BOT_CHATS_EVENT, compactTokens, contextOf, filterHistory, repliesSeen, resetText, REVIEW_NOTE, taskFlag, taskForm, taskMoves, taskRequest, unreadReplies, type BotReplies, type TaskForm } from './state';
import { ENGINE_ICON, iconSvg } from './icons';
import { taskSendable } from '../shared/task-send';
import { ProjectScreen } from './project';
import { ObjectiveProgress, useObjectives } from './objectives';
import type { RemoteObjectives } from '../shared/remote';

/**
 * The phone's other screens (Usage, Tasks, History, More's Memory and Settings), in React on the desktop's tokens. Each reads this computer's
 * routes (remote-server.ts); acting (moving a task, resuming a conversation) needs Can start and stop agents, which the
 * computer checks and the screen says.
 */

const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
const when = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const post = (path: string, body: unknown) => api(path, { method: 'POST', body: JSON.stringify(body) });
/** Where a watch-only phone is told to look: the computer's own section and card names (shared/settings-index.ts). */
const needsRun = (what: string) => `${what} needs Can start and stop agents (${PHONE_ACCESS_PLACE} on the computer).`;

/** Loads a route, with a reload; `null` while loading. */
function useRoute<T>(path: string): [T | null, string, () => void] {
  const [value, setValue] = useState<T | null>(null); const [error, setError] = useState(''); const [load, setLoad] = useState(0);
  useEffect(() => { let active = true; setError(''); api(path).then((response) => response.json() as Promise<T>).then((data) => { if (active) setValue(data); }).catch((e) => { if (active) setError((e as Error).message); }); return () => { active = false; }; }, [path, load]);
  return [value, error, () => setLoad((count) => count + 1)];
}

/** `hermes`: Hermes Agent's plan limits (docs/hermes.md), with a custom agent's mark in its own colour. */
function EngineMark({ engine }: { engine: 'claude' | 'codex' | 'gemini' | 'hermes' | 'shell' }) { return <span className={`avatar small ${engine}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg(ENGINE_ICON[engine === 'hermes' ? 'custom' : engine]) }} />; }

/** A level against its limit: the desktop's level meter (green, orange from 75%, red from 90%), drawn at the phone's size by phone.css. */
function Meter({ ratio, label }: { ratio: number; label: string }) { return <LevelMeter className="meter" percent={ratio * 100} segments={20} label={label} />; }

/** A CLI's own message, then what to do: a sentence of its own even when the message ends without a stop (audit A16: "Unsupported method Refresh to try again"). */
export function withNextStep(message: string, next: string) { const text = message.trim(); return `${text}${/[.!?…:]$/.test(text) ? '' : '.'} ${next}`; }
/** Why a reading has no windows: a failed check in the danger colour, a fact dim. An older Trace's reading has no mark: a fact. */
export function LimitNote({ limit }: { limit: Pick<PlanLimits, 'error' | 'failed' | 'kept'> & Partial<Pick<PlanLimits, 'checkedAt'>> }) { return limit.kept && limit.checkedAt ? <p className="dim">As of {readingTime(limit.checkedAt)}, the last reading: {limit.kept}</p> : limit.error ? <p className={limit.failed === true ? 'limit-failed' : 'dim'}>{limit.failed === true ? withNextStep(limit.error, 'Refresh to try again, or check the agent on the computer.') : limit.error}</p> : null; }

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) { return <section className="phone-card"><h2>{title}{count !== undefined && <span className="count neutral">{count}</span>}</h2>{children}</section>; }
/** No data yet: the card keeps its place, with a title and one line saying why. */
function Empty({ title, children }: { title: string; children: ReactNode }) { return <div className="empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></svg><strong>{title}</strong><p>{children}</p></div>; }

/** A screen that could not be read: what went wrong, and Retry (2026-12 critique: a red line and nothing to do). */
export function LoadError({ message, onRetry, next }: { message: string; onRetry: () => void; next?: string }) {
  return <div className="load-error" role="alert"><p className="error">{message}{next ? ` ${next}` : ''}</p><button type="button" className="small" onClick={onRetry}>Retry</button></div>;
}

/** Today, or the last 7, 14 or 30 days with the sessions in them, as the computer's Usage page has them. */
const USAGE_WINDOWS = [{ days: 1, label: 'Today' }, { days: 7, label: '7 days' }, { days: 14, label: '14 days' }, { days: 30, label: '30 days' }] as const;
function UsageScreen() {
  const [days, setDays] = useState<1 | 7 | 14 | 30>(1);
  return <>
    <div className="row usage-windows" role="group" aria-label="Period">{USAGE_WINDOWS.map((window) => <button key={window.days} type="button" className={`small${window.days === days ? ' primary' : ''}`} aria-pressed={window.days === days} onClick={() => setDays(window.days)}>{window.label}</button>)}</div>
    {days === 1 ? <UsageToday /> : <UsagePeriodView days={days} />}
  </>;
}
/** One window's totals and its sessions, newest first (this computer's own sessions that started in it). */
export function UsagePeriodView({ days }: { days: 7 | 14 | 30 }) {
  const [period, error, reload] = useRoute<RemoteUsagePeriod>(`/api/usage-period?days=${days}`);
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!period) return <p className="dim">Loading…</p>;
  const gemini = period.tokens.gemini ?? 0; const hermes = period.tokens.hermes ?? 0; const total = period.tokens.claude + period.tokens.codex + gemini + hermes;
  return <>
    <Section title={`Last ${days} days`}>
      <div className="metrics"><p className="metric">{compactTokens(total)} <small>tokens</small></p>{period.cost !== null && <span className="metric-side">${period.cost.toFixed(2)}</span>}</div>
      <p className="split"><span className="claude"><i />Claude {compactTokens(period.tokens.claude)}</span><span className="codex"><i />Codex {compactTokens(period.tokens.codex)}</span>{gemini > 0 && <span className="gemini"><i />Gemini {compactTokens(gemini)}</span>}{hermes > 0 && <span className="hermes"><i />Hermes {compactTokens(hermes)}</span>}</p>
      <p className="meta">{period.sessions} {period.sessions === 1 ? 'session' : 'sessions'} · {period.overContext} nearly full (80% or more). From this computer’s own sessions, by the day each started; the agents’ other records are not in it.</p>
    </Section>
    <Section title="Sessions" count={period.sessions}>
      {!period.rows.length && <Empty title="No sessions in this window">Usage appears once an agent records a session.</Empty>}
      <div className="rows">{period.rows.map((row, index) => { const context = contextOf(row.context); return <article key={`${row.at}-${index}`} className="task usage-session"><div>
        <strong>{row.channel ? `CH${row.channel} · ` : ''}{row.engine === 'custom' ? 'Agent' : row.engine === 'claude' ? 'Claude Code' : row.engine === 'codex' ? 'Codex' : row.engine === 'gemini' ? 'Gemini' : 'Hermes'}{row.model ? ` · ${row.model}` : ''}</strong>
        <p className="meta">{when(row.at)}{row.folder ? ` · ${row.folder}` : ''}</p>
        <p className="meta">In {compactTokens(row.input)} · Out {compactTokens(row.output)} · Cache {compactTokens(row.cached)}{context ? ` · ${context.text}` : ''}{row.cost !== null ? ` · $${row.cost.toFixed(2)}` : ''}</p>
        {context?.ratio != null && <Meter ratio={context.ratio} label={`${context.text} of the window`} />}
      </div></article>; })}</div>
      {period.more > 0 && <p className="dim">And {period.more} earlier {period.more === 1 ? 'session' : 'sessions'}.</p>}
      <div className="card-actions"><button type="button" className="quiet" onClick={reload}>Refresh</button></div>
    </Section>
  </>;
}
function UsageToday() {
  const [usage, error, reload] = useRoute<RemoteUsage>('/api/usage');
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!usage) return <p className="dim">Loading…</p>;
  const gemini = usage.tokens.gemini ?? 0; const hermes = usage.tokens.hermes ?? 0; const here = usage.tokens.claude + usage.tokens.codex + gemini + hermes;
  // With the other computers' totals for the day added in (an older Trace sends none): the engine split stays this computer's.
  const others = usage.others ?? []; const elsewhere = elsewhereTotal(others); const total = here + elsewhere.tokens;
  const cost = usage.cost === null ? elsewhere.cost : usage.cost + (elsewhere.cost ?? 0);
  const budgetShare = usage.budget?.tokens ? total / usage.budget.tokens : usage.budget?.dollars && cost !== null ? cost / usage.budget.dollars : null;
  return <>
    <Section title="Today">
      <div className="metrics"><p className="metric">{compact(total)} <small>tokens</small></p>{cost !== null && <span className="metric-side">${cost.toFixed(2)}</span>}</div>
      {/* Two splits, each named: by computer (with others' totals), and by agent (this computer's only, as the host counts it). */}
      {others.length > 0 && <p className="split"><b className="split-label">By computer</b><span>This computer {compact(here)}</span>{others.map((item) => <span key={item.machine}>{item.machine} {compact(item.tokens)}</span>)}</p>}
      <p className="split">{others.length > 0 && <b className="split-label">This computer by agent</b>}<span className="claude"><i />Claude {compact(usage.tokens.claude)}</span><span className="codex"><i />Codex {compact(usage.tokens.codex)}</span>{gemini > 0 && <span className="gemini"><i />Gemini {compact(gemini)}</span>}{hermes > 0 && <span className="hermes"><i />Hermes {compact(hermes)}</span>}{!usage.complete && <span className="dim">Still reading logs</span>}</p>
      {budgetShare !== null && <div className="budget"><p className="measure"><span>Daily budget{usage.budget?.dollars ? ` of $${usage.budget.dollars}` : usage.budget?.tokens ? ` of ${compact(usage.budget.tokens)} tokens` : ''}</span><b>{Math.round(budgetShare * 100)}%</b></p><Meter ratio={budgetShare} label={`Daily budget ${Math.round(budgetShare * 100)}% used`} /></div>}
    </Section>
    <Section title="Plan limits">
      {!usage.limits.length && <Empty title="No plan limits yet">Shown once an agent reports them.</Empty>}
      {usage.limits.map((limit) => <div key={`${limit.engine}-${limit.account}`} className="limit">
        <p className="limit-head"><EngineMark engine={limit.engine} /><strong>{PLAN_NAME[limit.engine]}{limit.account !== 'Default' ? ` · ${limit.account}` : limit.signedInAs ? ` · ${limit.signedInAs}` : ''}</strong>{limit.plan && <span className="badge neutral">{limit.plan}</span>}</p>
        <LimitNote limit={limit} />
        {limit.windows.map((window) => <div key={window.label}><p className="measure"><span>{window.label}{window.resets && <small className="resets"> · {resetText(window.resets)}</small>}</span><b>{Math.round(window.usedPercent)}%</b></p><Meter ratio={window.usedPercent / 100} label={`${window.label} ${Math.round(window.usedPercent)}% used`} /></div>)}
      </div>)}
      <div className="card-actions"><button type="button" className="quiet" onClick={reload}>Refresh</button></div>
    </Section>
  </>;
}

const COLUMNS: { status: RemoteTask['status']; label: string }[] = [{ status: 'todo', label: 'To do' }, { status: 'working', label: 'Working' }, { status: 'review', label: 'Ready for review' }, { status: 'done', label: 'Done' }];
/** A channel a task may be given to: its place and name on this computer. */
export interface ChannelChoice { sessionId: string; label: string }
/**
 * A task made or changed on the phone. Its folder is chosen only from the computer's own projects and its channel from the computer's
 * own channels; the computer checks both again, and keeps the files and check it has for the task.
 */
export function TaskFormView({ form, projects, channels, busy, error, onChange, onSave, onCancel }: { form: TaskForm; projects: readonly RemoteProject[]; channels: readonly ChannelChoice[]; busy: boolean; error: string; onChange: (form: TaskForm) => void; onSave: () => void; onCancel: () => void }) {
  const set = (change: Partial<TaskForm>) => onChange({ ...form, ...change });
  return <form className="phone-card task-form" onSubmit={(event) => { event.preventDefault(); onSave(); }}>
    <h2>{form.id ? 'Edit task' : 'New task'}</h2>
    <label className="field">Title<input value={form.title} maxLength={150} onChange={(event) => set({ title: event.target.value })} /></label>
    <label className="field">What the agent should do<textarea rows={4} value={form.details} maxLength={2000} onChange={(event) => set({ details: event.target.value })} /></label>
    <label className="field">Notes<textarea rows={2} value={form.notes} maxLength={2000} onChange={(event) => set({ notes: event.target.value })} /></label>
    <label className="field">Project<select value={form.directory} onChange={(event) => set({ directory: event.target.value })}>{!projects.some((project) => project.directory === form.directory) && <option value={form.directory}>{form.directory || 'Choose a project'}</option>}{projects.map((project) => <option key={project.directory} value={project.directory}>{project.name} · {project.directory}{project.open ? ' (open project)' : ''}</option>)}</select></label>
    <label className="field">Channel<select value={form.sessionId} onChange={(event) => set({ sessionId: event.target.value })}><option value="">None yet</option>{channels.map((channel) => <option key={channel.sessionId} value={channel.sessionId}>{channel.label}</option>)}</select></label>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row"><button type="submit" className="primary small" disabled={busy}>Save task</button><button type="button" className="small" disabled={busy} onClick={onCancel}>Cancel</button></div>
  </form>;
}
/** A card's fuller account, read when it is opened: what was asked, the notes, what a blocked agent needs, its pull request, folder and branch. */
function TaskMore({ task, canRun }: { task: RemoteTask; canRun: boolean }) {
  const [detail, setDetail] = useState<RemoteTaskDetail | null>(null); const [problem, setProblem] = useState(''); const [opened, setOpened] = useState(false);
  useEffect(() => { if (!opened) return; let active = true; api(`/api/task-detail?id=${encodeURIComponent(task.id)}`).then((response) => response.json() as Promise<RemoteTaskDetail>).then((value) => { if (active) setDetail(value); }).catch((e) => { if (active) setProblem((e as Error).message); }); return () => { active = false; }; }, [opened, task.id]);
  return <details className="task-more" onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open) setOpened(true); }}><summary>Details</summary>
    {task.details && <p className="note-body">{task.details}</p>}
    {task.notes && <p className="meta"><b>Notes</b> {task.notes}</p>}
    {task.blocked && <p className="task-flag">The agent says it needs: {task.blocked}</p>}
    {task.pullRequest && <p className="meta"><a href={task.pullRequest} target="_blank" rel="noopener noreferrer">Pull request</a> {task.pullRequest.replace('https://github.com/', '')}</p>}
    <p className="meta"><b>Folder</b> <span className="mono">{canRun && task.directory ? task.directory : task.folder}</span></p>
    {task.files.length > 0 && <p className="meta"><b>Files</b> {task.files.join(', ')}</p>}
    {detail && <p className="meta"><b>Branch</b> <span className="mono">{detail.branch ?? 'none (not a Git folder, or no branch)'}</span>{detail.head ? <> · <span className="mono">{detail.head}</span></> : null}</p>}
    {problem && <p className="dim">{problem}</p>}
  </details>;
}
export function TasksScreen({ canRun, openChannel, hasChannel, channelChoices = () => [] }: { canRun: boolean; openChannel: (sessionId: string) => void; hasChannel: (sessionId: string) => boolean; channelChoices?: () => ChannelChoice[] }) {
  const [tasks, error, reload] = useRoute<RemoteTask[]>('/api/tasks'); const [note, setNote] = useState(''); const [form, setForm] = useState<TaskForm | null>(null); const [formError, setFormError] = useState(''); const [busy, setBusy] = useState(false);
  // The computer's own projects, which a task's folder is chosen from (a phone that may not start agents is not offered them, and cannot make tasks).
  const [projects, setProjects] = useState<RemoteProject[]>([]);
  useEffect(() => { if (canRun) void api('/api/projects').then((response) => response.json() as Promise<{ projects?: RemoteProject[] }>).then((body) => setProjects(Array.isArray(body.projects) ? body.projects : [])).catch(() => {}); }, [canRun]);
  const act = async (path: string, body: unknown, done = '') => { setNote(''); try { await post(path, body); setNote(done); } catch (e) { setNote((e as Error).message); } reload(); };
  const move = (task: RemoteTask, status: RemoteTask['status']) => { if (status === 'review' && !window.confirm(REVIEW_NOTE)) return; void act('/api/task-status', { id: task.id, status }); };
  const remove = (task: RemoteTask) => { if (window.confirm(`Remove “${task.title}” from the Tasks board? This can’t be undone.`)) void act('/api/task-remove', { id: task.id }, 'Task removed.'); };
  const save = async () => {
    if (!form) return; const request = taskRequest(form, projects); if (typeof request === 'string') { setFormError(request); return; }
    setBusy(true); setFormError(''); try { await post('/api/task-save', request); setForm(null); reload(); } catch (e) { setFormError((e as Error).message); } finally { setBusy(false); }
  };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!tasks) return <p className="dim">Loading…</p>;
  const choices = channelChoices(); const open = (task: RemoteTask) => task.sessionId && hasChannel(task.sessionId) ? task.sessionId : null;
  const edit = (task: RemoteTask) => { setFormError(''); setForm(taskForm(task, projects[0]?.directory)); };
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {canRun && !form && <div className="row"><button type="button" className="primary small" disabled={!projects.length} onClick={() => { setFormError(''); setForm(taskForm(undefined, projects.find((project) => project.open)?.directory ?? projects[0]?.directory ?? '')); }}>New task</button>{!projects.length && <span className="dim">This computer lists no projects yet; make tasks on the computer.</span>}</div>}
    {form && <TaskFormView form={form} projects={projects} channels={choices} busy={busy} error={formError} onChange={setForm} onSave={() => void save()} onCancel={() => setForm(null)} />}
    {!tasks.length && <Empty title="No tasks">{canRun ? 'Make one with New task, or give a channel a task on the computer (Task on its tile).' : 'Give a channel a task on the computer (Task on its tile).'}</Empty>}
    {COLUMNS.map((column) => { const list = tasks.filter((task) => task.status === column.status); return list.length ? <Section key={column.status} title={column.label} count={list.length}>
      <div className="rows">{list.map((task) => { const flag = column.status === 'working' ? taskFlag(task) : null; const channel = open(task); return <article key={task.id} className={`task${flag ? ` flagged ${task.outcome ?? ''}` : ''}`}><div>
        <strong>{task.title}</strong>
        <p className="meta">{task.channel ? `CH${task.channel} · ` : ''}{when(task.updatedAt)}{task.folder ? ` · ${task.folder}` : ''}{task.files.length ? ` · ${task.files.length} file${task.files.length === 1 ? '' : 's'}` : ''}</p>
        {/* Why Trace flagged it, as Needs you says it: the card no longer looks fine while the list says otherwise. */}
        {flag && <p className="task-flag">{flag[0].toUpperCase() + flag.slice(1)}</p>}
        <TaskMore task={task} canRun={canRun} />
        <div className="row">{channel && task.channel && <button type="button" className="small" onClick={() => openChannel(channel)}>Open CH{task.channel}</button>}
          {canRun && taskSendable(task) && <button type="button" className="primary small" onClick={() => void act('/api/task-send', { id: task.id }, 'Sent to its channel.')}>Send to channel</button>}
          {canRun && <button type="button" className="small" onClick={() => edit(task)}>Edit</button>}</div>
        {/* Every move the board has: the computer takes any of them. */}
        {canRun && <div className="row task-moves" role="group" aria-label={`Move ${task.title}`}>{taskMoves(task.status).map((move_) => <button key={move_.status} type="button" className="small" onClick={() => move(task, move_.status)}>{move_.status === 'done' ? 'Mark done' : `Move to ${move_.label}`}</button>)}<button type="button" className="small stop" onClick={() => remove(task)}>Remove</button></div>}
      </div></article>; })}</div>
    </Section> : null; })}
    {!canRun && tasks.length > 0 && <p className="dim">{needsRun('Changing tasks')}</p>}
  </>;
}

function HistoryScreen({ canRun }: { canRun: boolean }) {
  const [items, error, reload] = useRoute<RemoteHistoryItem[]>('/api/history'); const [note, setNote] = useState(''); const [query, setQuery] = useState('');
  const resume = async (item: RemoteHistoryItem) => { setNote(''); try { await post('/api/history-resume', { key: item.key }); setNote(`Resumed in a new channel. Open it from Channels to start it.`); } catch (e) { setNote((e as Error).message); } };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!items) return <p className="dim">Loading…</p>;
  const shown = filterHistory(items, query);
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {!items.length && <Empty title="No conversations yet">Claude Code, Codex and Gemini conversations on this computer show here.</Empty>}
    {items.length > 0 && <label className="settings-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg><input type="search" aria-label="Find a conversation" placeholder="Find a conversation" value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
    {items.length > 0 && query.trim() && <p className="dim" role="status">{shown.length} of {items.length} {items.length === 1 ? 'conversation' : 'conversations'}</p>}
    {items.length > 0 && !shown.length && <Empty title="No conversation found">Try a word from its title or its folder.</Empty>}
    {shown.length > 0 && <ul className="history rows">{shown.map((item) => <li key={item.key} className={`history-item engine-${item.engine}`}>
      <EngineMark engine={item.engine} />
      <div><strong>{item.title || 'Untitled conversation'}</strong><p className="meta">{({ claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const)[item.engine]} · <span className="mono">{item.folder}</span> · {when(item.modified)}</p></div>
      {canRun && <button type="button" className="small" onClick={() => void resume(item)}>Resume</button>}
    </li>)}</ul>}
    {!canRun && items.length > 0 && <p className="dim">{needsRun('Resuming')}</p>}
  </>;
}

/** Leaving a handoff steers the next agent, so the computer takes it only from a phone that may start agents; a watch-only phone is told where to change that. */
export function LeaveHandoff({ canRun, project, onSaved }: { canRun: boolean; project: string; onSaved: () => void }) {
  const [title, setTitle] = useState(''); const [content, setContent] = useState(''); const [note, setNote] = useState('');
  if (!canRun) return <Section title="Leave a handoff"><p className="dim setting-locked">{needsRun('Leaving handoffs')}</p></Section>;
  const save = async () => { setNote(''); try { await post('/api/memory', { project, title: title.trim(), content: content.trim() }); setTitle(''); setContent(''); setNote('Handoff saved. Both agents see it in their next session.'); onSaved(); } catch (e) { setNote((e as Error).message); } };
  return <Section title="Leave a handoff">
    <label className="field">Title<input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} /></label>
    <label className="field">Note<textarea rows={4} value={content} maxLength={20000} onChange={(event) => setContent(event.target.value)} /></label>
    <button type="button" className="primary" disabled={!title.trim() || !content.trim()} onClick={() => void save()}>Save handoff</button>
    {note && <p className="dim" role="status">{note}</p>}
  </Section>;
}

function MemoryScreen({ canRun }: { canRun: boolean }) {
  const [projects, error, reload] = useRoute<RemoteMemory[]>('/api/memory'); const [project, setProject] = useState('');
  useEffect(() => { if (projects?.length && !projects.some((item) => item.project === project)) setProject(projects[0].project); }, [projects]);
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!projects) return <p className="dim">Loading…</p>;
  if (!projects.length) return <Empty title="No projects yet">Projects with channels on this computer show here.</Empty>;
  const shown = projects.find((item) => item.project === project) ?? projects[0];
  return <>
    <label className="field">Project<select value={shown.project} onChange={(event) => setProject(event.target.value)}>{projects.map((item) => <option key={item.project} value={item.project}>{item.name}</option>)}</select></label>
    <LeaveHandoff canRun={canRun} project={shown.project} onSaved={reload} />
    {shown.notes.map((item) => <details key={item.id} className="phone-card note"><summary><strong>{item.title}</strong><span className="meta">{item.author} · {when(item.createdAt)}</span></summary><p className="note-body">{item.content}</p></details>)}
  </>;
}

/** What a budget field holds as the number to save: null for an empty field, undefined for what the computer would refuse. */
export function settingNumber(kind: PhoneSetting['kind'], text: string): number | null | undefined {
  if (!text.trim()) return null; const value = Number(text); if (!Number.isFinite(value)) return undefined;
  return kind === 'tokens' ? (Number.isInteger(value) && value >= 1 && value <= 1e12 ? value : undefined) : kind === 'dollars' ? (value >= 0.01 && value <= 1e6 ? value : undefined) : Number.isInteger(value) && value >= 50 && value <= 99 ? value : undefined;
}
/** A budget's field: saved when it is left or Enter is pressed, if it holds a different number the computer would take. */
function SettingNumber({ setting, value, onSave, onRefuse, disabled = false }: { setting: PhoneSetting; value: number | null; onSave: (value: number | null) => void; onRefuse: () => void; disabled?: boolean }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const commit = () => { const next = settingNumber(setting.kind, text); if (next === undefined) { onRefuse(); return; } if (next !== value) onSave(next); };
  return <input type="number" disabled={disabled} inputMode={setting.kind === 'dollars' ? 'decimal' : 'numeric'} aria-label={setting.name} value={text} placeholder={setting.kind === 'percent' ? '80' : 'None'} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
/** Bots' quiet hours: a switch, then the two times (saved when one is left, if they are two different clock times). Not shown while the computer cannot say (its bots are unavailable). */
export function QuietRow({ setting, value, disabled, onSave, onRefuse }: { setting: PhoneSetting; value: PhoneQuietHours | null; disabled: boolean; onSave: (value: PhoneQuietHours | null) => void; onRefuse: () => void }) {
  const [times, setTimes] = useState({ from: value?.from ?? '', to: value?.to ?? '' });
  const commit = () => { if (!value || (times.from === value.from && times.to === value.to)) return; if (!validQuietHours(times)) { onRefuse(); return; } onSave(times); };
  const field = (which: 'from' | 'to', label: string) => <input type="time" aria-label={label} disabled={disabled} value={times[which]} onChange={(event) => setTimes({ ...times, [which]: event.target.value })} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
  return <>
    <label id={`setting-${setting.field}`} className="setting-row"><span><strong>{setting.name}</strong><small>{setting.note}</small></span><input type="checkbox" role="switch" checked={value !== null} disabled={disabled} onChange={(event) => onSave(event.target.checked ? { from: '22:00', to: '07:00' } : null)} /></label>
    {value && <div className="setting-row quiet-times" role="group" aria-label="Quiet from and to"><span><strong>Quiet from and to</strong><small>On the computer’s clock, past midnight too.</small></span><span className="row">{field('from', 'Quiet hours start')}<span>to</span>{field('to', 'Quiet hours end')}</span></div>}
  </>;
}
/**
 * What Find a setting lists on the phone: the same matching as the computer's (shared/settings-index.ts). A setting the
 * phone has is a button that goes to it; any other says where it is changed, and is not hidden.
 */
export function SettingResults({ query, onOpen }: { query: string; onOpen: (setting: PhoneSetting) => void }) {
  const found = findSettings(query);
  if (!found.length) return <Empty title="No setting found">Try another word for it, such as budget, alerts or tasks.</Empty>;
  return <><p className="dim" role="status">{found.length} {found.length === 1 ? 'setting' : 'settings'} found</p><ul className="rows">{found.map((entry) => {
    const here = PHONE_SETTINGS.find((setting) => setting.name === entry.name); const section = SETTINGS_SECTIONS.find((item) => item.id === entry.section)?.title;
    return <li key={entry.name}>{here ? <button type="button" className="setting-result" onClick={() => onOpen(here)}><strong>{entry.name}</strong><span className="meta">{section}</span></button>
      : <div className="setting-result"><strong>{entry.name}</strong><span className="meta">Change this on your computer{section ? `: Settings → ${section}` : ': Settings'}</span></div>}</li>;
  })}</ul></>;
}
/**
 * Settings on the phone (More): the computer's everyday settings (shared/phone-settings.ts), under the computer's section
 * names, each saved as it is changed. The computer decides what a phone may change (POST /api/settings).
 */
/** A setting's own message, under it: where the eye is, not at the top of a long page (2026-12 critique). */
type RowNote = { field: string; text: string; error: boolean };
/** `openAlerts`: the Channels page's Alerts card, where this phone's own alerts are turned on. */
function SettingsScreen({ canRun, openAlerts }: { canRun: boolean; openAlerts: () => void }) {
  const [values, setValues] = useState<PhoneSettings | null>(null); const [error, setError] = useState(''); const [row, setRow] = useState<RowNote | null>(null); const [query, setQuery] = useState(''); const [target, setTarget] = useState<string | null>(null); const [load, setLoad] = useState(0);
  useEffect(() => { let active = true; setError(''); api('/api/settings').then((response) => response.json() as Promise<PhoneSettings>).then((data) => { if (active) setValues(data); }).catch((e) => { if (active) setError((e as Error).message); }); return () => { active = false; }; }, [load]);
  const save = async (field: string, change: Partial<PhoneSettings>) => { setRow(null); try { setValues(await (await post('/api/settings', change)).json() as PhoneSettings); setRow({ field, text: 'Saved on the computer.', error: false }); } catch (e) { setRow({ field, text: (e as Error).message, error: true }); } };
  // A setting chosen in the search: once the sections are drawn again it comes into view, takes the focus and is outlined for a moment.
  useEffect(() => { if (!target || query.trim()) return; const element = document.getElementById(`setting-${target}`); element?.scrollIntoView({ block: 'center' }); element?.querySelector('input')?.focus({ preventScroll: true }); element?.classList.add('found'); window.setTimeout(() => element?.classList.remove('found'), 2000); setTarget(null); }, [target, query]);
  const search = <label className="settings-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg><input type="search" aria-label="Find a setting" placeholder="Find a setting" value={query} onChange={(event) => setQuery(event.target.value)} /></label>;
  if (query.trim()) return <>{search}<SettingResults query={query} onOpen={(setting) => { setQuery(''); setTarget(setting.field); }} /></>;
  const said = (field: string) => row?.field === field ? <small className={row.error ? 'row-error' : 'row-saved'} role={row.error ? 'alert' : 'status'}>{row.text}</small> : null;
  return <>{search}
    {error && <LoadError message={error} onRetry={() => setLoad((count) => count + 1)} next="If it keeps happening, open Settings on the computer to check them." />}
    {!values && !error && <p className="dim">Loading…</p>}
    {/* A watch-only phone changes none of them (the computer refuses it), alerts and budgets included (2026-12-13). */}
    {values && !canRun && <p className="dim setting-locked">{WATCH_ONLY}</p>}
    {values && SETTINGS_SECTIONS.map((section) => { const settings = PHONE_SETTINGS.filter((setting) => setting.section === section.id); return settings.length ? <Section key={section.id} title={section.title}>

      {settings.map((setting) => { const value = values[setting.field];
        if (setting.kind === 'quiet') return values.quietHours === undefined ? null : <div key={setting.field}><QuietRow key={JSON.stringify(values.quietHours)} setting={setting} value={values.quietHours} disabled={!canRun} onSave={(next) => void save(setting.field, { quietHours: next })} onRefuse={() => setRow({ field: setting.field, text: 'Choose two different times, such as 22:00 and 07:00.', error: true })} />{said(setting.field)}</div>;
        return <label key={setting.field} id={`setting-${setting.field}`} className="setting-row"><span><strong>{setting.name}</strong><small>{setting.note}</small>{said(setting.field)}</span>
        {setting.kind === 'switch' ? <input type="checkbox" role="switch" checked={value === true} disabled={!canRun || (setting.field === 'suggestRepliesOthers' && !values.suggestReplies)} onChange={(event) => void save(setting.field, { [setting.field]: event.target.checked })} />
          : <SettingNumber key={String(value)} setting={setting} disabled={!canRun} value={value as number | null} onSave={(next) => void save(setting.field, { [setting.field]: next })} onRefuse={() => setRow({ field: setting.field, text: `${setting.kind === 'tokens' ? 'A whole number of 1 or more' : setting.kind === 'dollars' ? 'An amount of 0.01 or more' : 'A whole number from 50 to 99'}, or empty for none.`, error: true })} />}
      </label>; })}
      {/* The computer's notifications and this phone's own alerts are two things; this one is switched on the Channels page. */}
      {section.id === 'alerts' && <div className="setting-row"><span><strong>Alerts on this phone</strong><small>A notification here when a channel needs you. Turned on or off on the Channels page.</small></span><button type="button" className="small" onClick={openAlerts}>Open</button></div>}
    </Section> : null; })}
    {values && <p className="dim">Everything else in Settings is changed on the computer. Find a setting says where.</p>}
  </>;
}

const RUN_WORDS: Record<string, string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Not sent (chat busy)', limited: 'Rate limited' };
const BOT_STATE: Record<RemoteBots['bots'][number]['state'], string> = { idle: 'Idle', queued: 'Queued', running: 'Running', held: 'Waiting for its chat', paused: 'Paused' };
const LEARNED_STATUS: Record<NonNullable<RemoteBots['bots'][number]['learned']>[number]['status'], string> = { saved: 'in effect', pending: 'waiting for you', offered: 'offered as a skill', undone: 'undone' };
type PhoneBot = RemoteBots['bots'][number];
type PhoneTeam = NonNullable<RemoteBots['teams']>[number];
/** A bot's chat as the computer tells it (GET /api/bot-chats); none while that is not read yet, or from a computer before bot chats were on its page. */
const chatOf = (chats: RemoteBotChat[] | null, botId: string) => chats?.find((chat) => chat.botId === botId);
/** A bot's state in a word or two: paused with its team when that, not its own switch, holds it (docs/bots.md, section 21). Only for a computer that does not say what the bot is doing (`doing`). */
export const botStateWords = (bot: Pick<PhoneBot, 'state' | 'paused' | 'teamPaused'>, pausedAll: boolean) => bot.teamPaused && !bot.paused && !pausedAll ? 'Paused with its team' : BOT_STATE[bot.state];
/** What Pause holds, said under a paused bot (it runs nothing, Run now included, and its chat takes no message); '' when it is not paused, or every bot is (the list's own button says that). */
export const botPausedNote = (bot: Pick<PhoneBot, 'state' | 'paused' | 'teamPaused'>, pausedAll: boolean) => bot.state !== 'paused' || pausedAll ? '' : bot.teamPaused && !bot.paused ? 'Its team is paused: it runs nothing and takes no messages until the team is resumed.' : 'Paused: it runs nothing and takes no messages until you resume it.';
/** A bot's name as the list shows it: with its team beside it when another bot has the same name. */
export const botNameWords = (bot: Pick<PhoneBot, 'name' | 'team'>) => bot.team ? `${bot.name} · ${bot.team}` : bot.name;
/** What a bot learned (docs/bots.md, section 12), to read: what waits is approved or dismissed under its team's Needs you; undoing is on the computer. */
export function BotLearned({ bot }: { bot: Pick<RemoteBots['bots'][number], 'name' | 'learned'> }) {
  const { learned } = bot; if (!learned?.length) return null; const parts = learnedParts(learned); const from = (item: typeof learned[number]) => `${item.kind === 'skill' ? 'Skill' : 'Lesson'} · ${item.routine} · ${when(item.at)} · ${LEARNED_STATUS[item.status]}`;
  return <details className="note bot-learned"><summary><strong>What {bot.name} learned</strong><span className="meta">{lessonsWords(parts, new Date(), learned.length >= LEARNED_ON_PHONE) || `${learned.length} ${learned.length === 1 ? 'item' : 'items'}`} · undo them on the computer</span></summary>
    {parts.waiting.map((item, index) => <div key={index} className="note-body"><p className="meta">{from(item)}</p>{item.text}</div>)}
    {learned.length > parts.waiting.length && <LearnedFolded items={learned} from={from} bare list="rows" row="learned-entry" />}</details>;
}
/**
 * The groups the list is drawn in (docs/bots.md, section 24): the computer's teams in its order, each with its bots; a
 * computer that sends no teams (an earlier Trace) gets one group with no heading, the flat list it always was.
 */
export function botGroups(data: RemoteBots): { team: PhoneTeam | null; bots: PhoneBot[] }[] {
  const teams = data.teams; if (!teams) return [{ team: null, bots: data.bots }];
  const loose = data.bots.filter((bot) => !teams.some((team) => team.key === bot.teamKey));
  return [...teams.map((team) => ({ team, bots: data.bots.filter((bot) => bot.teamKey === team.key) })), ...(loose.length ? [{ team: null, bots: loose }] : [])];
}
/** "1 thing waits for you", "3 things wait for you": lessons, skills, an approval in a chat, and what is wrong with a bot, each of them a line of its team's Needs you. */
export const waitWords = (count: number) => `${count} ${count === 1 ? 'thing waits' : 'things wait'} for you`;
export const replyWords = (count: number) => `${count} new ${count === 1 ? 'reply' : 'replies'}`;
/** What of a bot waits for the person: what the computer counts (lessons, skills, something wrong) and an approval or a question in its chat. */
const botNeeds = (bot: PhoneBot, chats: RemoteBotChat[] | null) => (bot.needs ?? 0) + (chatOf(chats, bot.id)?.waiting ? 1 : 0);
/** A team in one line under its name: "3 bots, 1 working, 2 things wait for you, 1 new reply". */
export function teamLine(team: Pick<PhoneTeam, 'paused'>, bots: PhoneBot[], needs: number, unread: number) {
  const working = bots.filter((bot) => bot.state === 'running').length;
  return [`${bots.length || 'no'} ${bots.length === 1 ? 'bot' : 'bots'}`, team.paused ? 'paused' : working ? `${working} working` : '', needs ? waitWords(needs) : '', unread ? replyWords(unread) : ''].filter(Boolean).join(', ');
}
type Act = (action: RemoteBotAction, done: string, undo?: { action: RemoteBotAction; done: string }) => void;
/** `undo.manage`: a removal's Undo is the computer's own (POST /api/bot-manage), not a bot action. */
type ActNote = { text: string; undo?: { action: RemoteBotAction; done: string } | { undoId: string; done: string } };
/**
 * A bot action sent, then said: what was done (with its Undo), or what the computer answered. The list is read again
 * either way: a refusal ("This lesson is no longer waiting. Refresh the list.", a team that is gone, a phone made
 * watch-only meanwhile) means the list shown is stale, and the screen has no other refresh.
 */
export async function botAct(send: () => Promise<unknown>, done: string, undo: ActNote['undo'], say: (note: ActNote) => void, reload: () => void) {
  // The computer words a pause itself, once its background runner answered (stopped, stopping, or finishing first): said as it is.
  try { const answer = await send() as { said?: unknown } | null | undefined; say({ text: typeof answer?.said === 'string' ? answer.said : done, ...(undo ? { undo } : {}) }); } catch (error) { say({ text: (error as Error).message }); }
  reload();
}
interface BotsListProps { data: RemoteBots; chats: RemoteBotChat[] | null; seen: Record<string, BotReplies>; canRun: boolean; act: Act; openChannel: (sessionId: string) => void; focus?: string | null; hasChannel?: (sessionId: string) => boolean; openBotChat?: (botId: string, name: string) => void; /** Opens a team's room (docs/bots.md, section 23.9). */ openRoom?: (team: PhoneTeam) => void; /** What a phone that may change bots adds (docs/bots.md, section 24.9). */ tools?: { manage: Manage; openSettings: (bot: PhoneBot) => void; adding: string | null; setAdding: (key: string | null) => void } }
/**
 * A team's Needs you, in one place (docs/bots.md, section 24), every thing its heading counts: each approval or question
 * in a bot's chat (answered in that chat), each lesson that waits, shown whole (Approve, Dismiss), each skill offered
 * (Read it, which opens the bot's settings where its text is read in full and approved or edited; Dismiss here), and what is
 * wrong with a bot that only the person can put right (said, and put right on the computer). A watch-only phone reads
 * them, a skill's text too; the computer refuses its Approve and Dismiss whatever this screen shows.
 */
function TeamNeeds({ bots, chats, canRun, act, open, readSkill }: { bots: PhoneBot[]; chats: RemoteBotChat[] | null; canRun: boolean; act: Act; open: (bot: PhoneBot) => (() => void) | null; readSkill?: (bot: PhoneBot) => void }) {
  const asks = bots.flatMap((bot) => { const waiting = chatOf(chats, bot.id)?.waiting; return waiting ? [{ bot, waiting }] : []; });
  const items = bots.flatMap((bot) => (bot.waiting ?? []).map((item) => ({ bot, item }))); const wrong = bots.filter((bot) => bot.problem); const count = asks.length + items.length + wrong.length;
  if (!count) return null;
  return <div className="phone-card team-needs"><h3>Needs you<span className="count waiting">{count}</span></h3><ul className="rows">
    {asks.map(({ bot, waiting }) => { const go = open(bot); return <li key={`ask-${bot.id}`} className="task"><div><strong>{botNameWords(bot)} asks in its chat</strong><p className="meta">{waiting}</p>{go && <div className="row"><button type="button" className="primary small" aria-label={`Open ${bot.name}’s chat to answer`} onClick={go}>Open chat</button></div>}</div></li>; })}
    {wrong.map((bot) => <li key={`wrong-${bot.id}`} className="task"><div><strong>{botNameWords(bot)}: {bot.problem}</strong><p className="meta">Put this right on the computer: open Bots there and choose {bot.name}.</p></div></li>)}
    {items.map(({ bot, item }) => <li key={`${item.kind}-${bot.id}-${item.id}`} className="task"><div>
      <strong>{item.kind === 'lesson' ? `${botNameWords(bot)} wants to keep a lesson` : `${botNameWords(bot)} offers a skill for ${item.routine}`}</strong>
      <p className="meta">{item.kind === 'lesson' ? `${item.routine} · ` : ''}{when(item.at)}</p>
      {item.kind === 'lesson' ? <p className="need-text">{item.text}</p> : <p className="meta">Its text is in {bot.name}’s settings.</p>}
      {item.kind === 'skill' && readSkill && <div className="row"><button type="button" className="primary small" aria-label={`Read ${bot.name}’s skill from ${item.routine}`} onClick={() => readSkill(bot)}>Read skill</button></div>}
      {canRun && <div className="row">
        {item.kind === 'lesson' && <button type="button" className="primary small" aria-label={`Approve ${bot.name}’s lesson from ${item.routine}`} onClick={() => act({ action: 'lesson-approve', botId: bot.id, id: item.id }, `Approved: ${bot.name} keeps the lesson.`)}>Approve</button>}
        <button type="button" className="small" aria-label={`Dismiss ${bot.name}’s ${item.kind} from ${item.routine}`} onClick={() => item.kind === 'lesson' ? act({ action: 'lesson-dismiss', botId: bot.id, id: item.id }, 'Lesson dismissed.', { action: { action: 'lesson-undismiss', botId: bot.id, id: item.id }, done: 'The lesson waits for you again.' }) : act({ action: 'skill-dismiss', botId: bot.id, routineId: item.id }, 'Skill dismissed: it is not offered again until the routine changes.')}>Dismiss</button></div>}
    </div></li>)}</ul>
    {!canRun && items.length > 0 && <p className="dim setting-locked">{needsRun('Approving and dismissing')}</p>}</div>;
}
/** The bots, a team at a time as the computer's Bots page has them (docs/bots.md, section 24): drawn from what was read, so it is checked as markup. */
export function BotsList({ data, chats, seen, canRun, act, openChannel, focus = null, hasChannel = () => true, openBotChat, openRoom, tools, goals = {} }: BotsListProps & { goals?: RemoteObjectives }) {
  const [managing, setManaging] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (bot: PhoneBot) => !term || [bot.name, bot.title, bot.agent].some((text) => text?.toLowerCase().includes(term));
  // A chat that is still a channel on the computer is read as that channel (its own Replied), so it has no count here.
  const unread = (bot: PhoneBot) => { const chat = chatOf(chats, bot.id); return chat?.workspace ? 0 : unreadReplies(chat?.replies, seen[bot.id]); };
  // Its chat: on the computer's Bots page, opened here by its bot; or, while it is still a channel there, as that channel (when it runs).
  const open = (bot: PhoneBot) => bot.chat === false ? null : !chatOf(chats, bot.id)?.workspace && openBotChat ? () => openBotChat(bot.id, bot.name) : hasChannel(bot.chatSessionId) ? () => openChannel(bot.chatSessionId) : null;
  const row = (bot: PhoneBot) => { const go = open(bot); const needs = botNeeds(bot, chats); const fresh = unread(bot); return <article key={bot.id} id={`bot-${bot.id}`} className={`task bot${bot.id === focus ? ' focused' : ''}`} aria-current={bot.id === focus ? 'true' : undefined}><div>
    <details className="bot-info">
      <summary>
        {'image' in bot.avatar ? <img className="bot-avatar" src={bot.avatar.image} alt="" width={32} height={32} /> : <span className={`bot-avatar ${botTone(bot.avatar.color)}`} aria-hidden="true">{bot.avatar.initial}</span>}
        <span className="bot-identity">
          <span className="bot-state" data-state={bot.state}><strong>{bot.name}{bot.team && <span className="dim" title={botNameWords(bot)}> · {bot.team}</span>}</strong> <span className="dim">{bot.doing ?? botStateWords(bot, data.pausedAll)}</span></span>
          <span className="meta">{bot.title ? `${bot.title} · ` : ''}{bot.agent}</span>
          {(needs > 0 || fresh > 0) && <span className="meta bot-counts">{needs > 0 && <span className="bot-needs">{waitWords(needs)}</span>}{needs > 0 && fresh > 0 ? ' · ' : ''}{fresh > 0 && <span className="bot-unread">{replyWords(fresh)}</span>}</span>}
          {chatOf(chats, bot.id)?.waiting && <span className="meta bot-needs" role="status">Needs you: {chatOf(chats, bot.id)!.waiting}</span>}
          {bot.lastRun && (bot.lastRun.result === 'failed' || bot.lastRun.result === 'missed') && <span className="meta run-failed">Last run {RUN_WORDS[bot.lastRun.result]}</span>}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="bot-detail">
        {(bot.lastRun || bot.nextAt) && <p className="meta">{bot.lastRun && <>Last run {when(bot.lastRun.at)}: {RUN_WORDS[bot.lastRun.result] ?? bot.lastRun.result}</>}{bot.nextAt && <>{bot.lastRun && ' · '}Next {when(bot.nextAt)}</>}</p>}
        {bot.chat !== false && !go && <span className="dim bot-chat-off">Its chat opens here once it runs on the computer.</span>}
        {canRun && <div className="row"><button type="button" className="small" onClick={() => act({ action: bot.paused ? 'resume' : 'pause', botId: bot.id }, bot.paused ? `${bot.name} resumed.` : `${bot.name} paused.`)}>{bot.paused ? 'Resume' : 'Pause'}</button></div>}
        {/* A paused bot does nothing (docs/bots.md, section 21): Run now is off, and why is said, as its chat takes no message. */}
        {botPausedNote(bot, data.pausedAll) && <p className="meta bot-paused" role="status">{botPausedNote(bot, data.pausedAll)}</p>}
        {bot.routines.map((routine) => <p key={routine.id} className="meta bot-routine"><span><strong>{routine.name}</strong> · {routine.trigger}{routine.paused && <span className="routine-paused"> · Off: runs only with Run now</span>}</span>
          {canRun && <button type="button" className="small" disabled={data.pausedAll || bot.state === 'paused'} onClick={() => act({ action: 'run', botId: bot.id, routineId: routine.id }, `${routine.name} is running. Its answer goes to ${bot.name}’s chat.`)}>Run now</button>}</p>)}
        <BotLearned bot={bot} />
        {tools && <BotTools bot={bot} canRun={canRun} manage={tools.manage} openSettings={() => tools.openSettings(bot)} />}
      </div>
    </details>
    {go && <button type="button" className="bot-open" aria-description={botNameWords(bot)} onClick={go} title={`Chat with ${botNameWords(bot)}`}><MessageSquare size={19} aria-hidden="true" /><span>Open chat</span></button>}
  </div></article>; };
  return <>
    {data.bots.length > 0 && <div className="bots-all">
      <label><Search size={17} aria-hidden="true" /><input type="search" aria-label="Find a bot" placeholder="Find a bot" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {canRun && <button type="button" className="quiet" onClick={() => act({ action: data.pausedAll ? 'resume-all' : 'pause-all' }, data.pausedAll ? 'Bots resumed.' : 'Every bot is paused.')}>{data.pausedAll ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}{data.pausedAll ? 'Resume all' : 'Pause all'}</button>}
    </div>}
    {term && !data.bots.some(matches) && <p role="status" className="dim">No matching bots.</p>}
    {botGroups(data).map(({ team, bots }) => {
      // Search narrows only the roster. Team totals, approvals and actions still cover the whole team.
      const visible = bots.filter(matches);
      const roster = visible.length ? <div className="rows bot-roster">{visible.map(row)}</div> : null;
      if (!team) return <div key="bots">{roster}</div>;
      const expanded = managing === team.key;
      const goal = !team.own && goals[team.key];
      const needs = bots.reduce((sum, bot) => sum + botNeeds(bot, chats), 0); const fresh = bots.reduce((sum, bot) => sum + unread(bot), 0); const lead = bots.find((bot) => bot.id === team.lead);
      if (term && !visible.length && !needs && !expanded) return null;
      return <section key={team.key} className="bot-team" aria-labelledby={`team-${team.key}`}>
        <h2 id={`team-${team.key}`}>{team.name}{needs > 0 && <span className="count waiting" aria-hidden="true">{needs}</span>}</h2>
        <p className="meta bot-team-line">{teamLine(team, bots, needs, fresh)}{lead ? ` · Led by ${lead.name}` : ''}</p>
        {!team.own && <div className="bot-team-actions">
          {openRoom && bots.length > 0 && <button type="button" className="primary" aria-label={`Open the ${team.name} team room`} onClick={() => openRoom(team)}><MessagesSquare size={18} aria-hidden="true" />Team room</button>}
          {canRun && <button type="button" aria-expanded={expanded} aria-controls={`manage-${team.key}`} onClick={() => setManaging(expanded ? null : team.key)}><SlidersHorizontal size={17} aria-hidden="true" />Manage</button>}
        </div>}
        {canRun && !team.own && <div className="bot-management" id={`manage-${team.key}`} hidden={!expanded}>
          <button type="button" className="small" aria-label={`${team.paused ? 'Resume' : 'Pause'} the team ${team.name}`} onClick={() => act({ action: team.paused ? 'team-resume' : 'team-pause', team: team.key }, team.paused ? `${team.name} resumed: its bots’ schedules go on from now.` : `${team.name} paused.`)}>{team.paused ? 'Resume the team' : 'Pause the team'}</button>
          {tools && <TeamTools team={team} bots={bots} manage={tools.manage} adding={tools.adding === team.key} setAdding={(on) => tools.setAdding(on ? team.key : null)} />}
        </div>}
        {team.paused && <p className="meta bot-paused" role="status">This team is paused: its bots run nothing and take no messages until the team is resumed{canRun ? '.' : ' on the computer, or from a phone that may start and stop agents.'}</p>}
        {goal && <ObjectiveProgress key={goal.id} goal={goal} team={team.key} paused={team.paused || data.pausedAll} canRun={canRun} act={act} />}
        <TeamNeeds bots={bots} chats={chats} canRun={canRun} act={act} open={open} {...(tools ? { readSkill: tools.openSettings } : {})} />
        {bots.length ? roster : <p className="dim">{tools && canRun ? 'No bots in this team yet. Choose Manage to add one.' : 'No bots in this team yet. Add one on the computer (Bots).'}</p>}
      </section>; })}
  </>;
}
/**
 * A team's Team room as the phone shows it (docs/bots.md, section 23.9): the person's messages, "Scout handed this to
 * Vera" lines, the computer's notes and each bot's work card with its state and result, drawn from what was read, so it is checked as markup. Stop is offered on a card that is waiting or working, to a phone that may start and stop agents.
 */
export function RoomLog({ room, canRun, busy, onStop }: { room: RemoteRoom; canRun: boolean; busy: boolean; onStop: (message: Extract<RemoteRoomMessage, { kind: 'work' }>) => void }) {
  if (!room.messages.length) return <p className="dim">Nothing has been asked of this team yet.</p>;
  return <ol className="room-log">{room.messages.map((message) => {
    if (message.kind === 'person') return <li key={message.id} className="room-person"><p className="meta">You · {when(message.at)}</p><p>{message.text}</p></li>;
    if (message.kind === 'handoff') return <li key={message.id} className="room-line"><p className="meta">{message.fromName} handed this to {message.toName}</p>{message.note && <p className="meta">{message.note}</p>}</li>;
    if (message.kind === 'note') return <li key={message.id} className="room-line"><p className="meta">{message.text}</p></li>;
    const request = room.messages.find((item): item is Extract<RemoteRoomMessage, { kind: 'person' }> => item.kind === 'person' && item.id === message.request); const live = message.state === 'waiting' || message.state === 'working';
    return <li key={message.id} className={`phone-card room-work ${message.state}`}><div className="row"><strong>{message.name}</strong><span className="dim">{ROOM_STATE_WORD[message.state]}</span></div>
      <p className="meta">{workTitle(message, request)}</p>
      {message.text && <p className={message.state === 'failed' ? 'room-result run-failed' : 'room-result'}>{message.text}</p>}
      {canRun && live && <div className="row"><button type="button" className="small" disabled={busy} aria-label={`Stop ${message.name}’s work on this request`} onClick={() => onStop(message)}>Stop</button></div>}</li>;
  })}</ol>;
}
/**
 * A team's room on this screen: read as it opens, when the computer says bots changed (the same event the Bots list
 * reads its chats on) and after each message or Stop. A message and a Stop need Can start and stop agents; the computer
 * refuses both (403) from a watch-only phone whatever this screen shows. Not a live mirror of a bot's turn: its card shows its state and result.
 */
export function TeamRoomScreen({ team, canRun, onBack }: { team: Pick<NonNullable<RemoteBots['teams']>[number], 'key' | 'name'>; canRun: boolean; onBack: () => void }) {
  const [room, setRoom] = useState<RemoteRoom | null>(null); const [error, setError] = useState(''); const [note, setNote] = useState(''); const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const read = () => { api(`/api/bot-room?team=${encodeURIComponent(team.key)}`).then((response) => response.json() as Promise<RemoteRoom>).then((answer) => { setRoom(answer); setError(''); }).catch((reason) => setError((reason as Error).message)); };
  useEffect(() => { read(); window.addEventListener(BOT_CHATS_EVENT, read); return () => window.removeEventListener(BOT_CHATS_EVENT, read); }, [team.key]);
  async function act(path: string, body: unknown, after?: (answer: RemoteRoom) => void) { setBusy(true); setNote(''); setError(''); try { const answer = await (await post(path, body)).json() as RemoteRoom; setRoom(answer); after?.(answer); } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); } }
  const send = () => { const message = text.trim(); const long = tooLong(message); if (long) { setError(long); return; } if (message) void act('/api/bot-room-send', { team: team.key, text: message }, () => setText('')); };
  const held = room?.teamsUnread ? 'The computer cannot read its teams’ records, so this room cannot be used until they are started again there.' : room?.team.paused ? `The ${team.name} team is paused. Resume the team to ask it.` : '';
  return <section className="team-room" aria-label={`${team.name} team room`}>
    <div className="row"><button type="button" className="small" onClick={onBack}>Back to Bots</button><button type="button" className="small" disabled={busy} onClick={read}>Refresh</button></div>
    <h2>{team.name} team room</h2>
    {error && <p className="error" role="alert">{error}</p>}{note && <p className="dim" role="status">{note}</p>}
    {!room && !error && <p className="dim">Loading…</p>}
    {room?.unreadable && <p className="error" role="alert">This room’s log could not be read on the computer.</p>}
    {room && <RoomLog room={room} canRun={canRun} busy={busy} onStop={(work) => void act('/api/bot-room-stop', { team: team.key, botId: work.botId, work: work.id }, (answer) => { if (answer.stopped) setNote(stopWords(work.name, answer.stopped)); })} />}
    {room && (canRun
      ? <div className="room-box"><textarea rows={3} aria-label={`Message for ${team.name}`} placeholder={`Ask ${team.name}. Start with @name to send it to one bot.`} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
        {held && <p className="dim" role="status">{held}</p>}
        <div className="row"><button type="button" className="primary small" disabled={busy || !text.trim()} onClick={send}>Send</button></div></div>
      : <p className="dim setting-locked">{needsRun('Writing to a team room and stopping a bot')}</p>)}
  </section>;
}
/** Bots (docs/bots.md, sections 8 and 24): each team and its bots; run a routine now, pause a bot, a team or all, approve what waits, and open a bot's chat. */
/** `focus`: the bot an alert was about (docs/bots.md, section 14), scrolled to and marked once the list is read. */
/** `hasChannel`: whether a bot's chat is a channel the phone can open now (it is one only while it runs on the computer). */
/** `openBotChat`: a bot's chat the computer runs on its Bots page, which is no channel (docs/bots.md, section 22). */
export function BotsScreen({ canRun, openChannel, focus = null, hasChannel = () => true, openBotChat }: { canRun: boolean; openChannel: (sessionId: string) => void; focus?: string | null; hasChannel?: (sessionId: string) => boolean; openBotChat?: (botId: string, name: string) => void }) {
  const [data, error, reload] = useRoute<RemoteBots>('/api/bots'); const [note, setNote] = useState<ActNote | null>(null); const [room, setRoom] = useState<PhoneTeam | null>(null);
  const [settings, setSettings] = useState<{ id: string; name: string } | null>(null); const [adding, setAdding] = useState<string | null>(null); const [addingTeam, setAddingTeam] = useState(false);
  // Each bot's chat: running, replying, waiting for an approval, or a channel in the computer's workspace (read apart: /api/bots keeps its shape).
  const [chats, , reloadChats] = useRoute<RemoteBotChat[]>('/api/bot-chats');
  const { goals, failed } = useObjectives(room || settings || error ? null : data);
  // What this phone has read of each chat, as it was when the screen opened (opening a chat reads it: phone/main.ts).
  const [seen] = useState(() => repliesSeen.all());
  // The computer says when bots' chats change (a reply ended, an approval waits): the chats are read again (BOT_CHATS_EVENT, phone/main.ts). The bots, which carry their pictures, are read as the screen opens and after each action.
  useEffect(() => { window.addEventListener(BOT_CHATS_EVENT, reloadChats); return () => window.removeEventListener(BOT_CHATS_EVENT, reloadChats); }, []);
  useEffect(() => { if (data && focus) document.getElementById(`bot-${focus}`)?.scrollIntoView({ block: 'start' }); }, [Boolean(data), focus]);
  const act: Act = (action, done, undo) => { setNote(null); void botAct(() => post('/api/bot-action', action), done, undo, setNote, reload); };
  // A change to a bot, team or routine (POST /api/bot-manage, docs/bots.md, section 24.9): said when done, with a removal's Undo, or in the computer's words when it refused. Answers whether it was done.
  const manage: Manage = async (action, done) => { setNote(null); let ok = false; try { const answer = await manageBot(action); ok = true; setNote({ text: answer.warning ? `${done} ${answer.warning}` : done, ...(answer.removal ? { undo: { undoId: answer.removal.id, done: 'Brought back.' } } : {}) }); } catch (error) { setNote({ text: (error as Error).message }); } reload(); return ok; };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!data) return <p className="dim">Loading…</p>;
  // An offered skill approved (POST /api/bot-action `skill-approve`), said as a change is: done, or the computer's words.
  const approve: Approve = async (action, done) => { setNote(null); let ok = false; try { await post('/api/bot-action', action); ok = true; setNote({ text: done }); } catch (error) { setNote({ text: (error as Error).message }); } reload(); return ok; };
  if (settings) return <>{note && <p className="dim bots-note" role="status">{note.text}</p>}<BotSettingsScreen botId={settings.id} canRun={canRun} manage={manage} approve={approve} onBack={() => { setSettings(null); reload(); }} onRun={(routineId) => act({ action: 'run', botId: settings.id, routineId }, 'The routine is running. It will show in its runs.')} locked={needsRun('Changing bots')} /></>;
  if (room) return <TeamRoomScreen team={room} canRun={canRun} onBack={() => { setRoom(null); reload(); }} />;
  return <>
    {note && <p className="dim bots-note" role="status">{note.text}{note.undo && <> <button type="button" className="small" onClick={() => 'undoId' in note.undo! ? void manage({ action: 'undo', id: note.undo.undoId }, note.undo.done) : act(note.undo!.action, note.undo!.done)}>Undo</button></>}</p>}
    {!canRun && <p className="dim setting-locked">{needsRun('Running and pausing bots')}</p>}
    {!data.bots.length && !data.teams?.some((team) => !team.own) && <Empty title="No bots">{canRun ? 'Add a team for a project below.' : 'Make a bot on the computer (Bots).'}</Empty>}
    {failed && <p className="dim" role="status">Objective progress is unavailable. Trace will try again.</p>}
    <BotsList key={focus} data={data} goals={goals} chats={chats} seen={seen} canRun={canRun} act={act} openChannel={openChannel} focus={focus} hasChannel={hasChannel} openRoom={setRoom} tools={{ manage, openSettings: (bot) => setSettings({ id: bot.id, name: bot.name }), adding, setAdding }} {...(openBotChat ? { openBotChat } : {})} />
    {canRun && (addingTeam ? <AddTeamForm teams={data.teams} manage={manage} close={() => setAddingTeam(false)} /> : <div className="row"><button type="button" className="small" onClick={() => setAddingTeam(true)}>Add a team for a project</button></div>)}
    {canRun && <QuietHoursForm key={JSON.stringify(data.quiet ?? null)} quiet={data.quiet ?? null} manage={manage} />}
    <p className="dim">{canRun ? 'Discord and webhook routines are set up on the computer.' : 'Bots and teams are made and changed on the computer, or from a phone that may start and stop agents.'}</p>
  </>;
}

export type PhoneScreen = 'usage' | 'tasks' | 'history' | 'memory' | 'bots' | 'settings' | 'project';
/** Shows one of the phone's screens in `container`; returns the function that removes it. `openChannel`: a bot's chat. */
/** `links`: whether a channel is there to open (a task's, a bot's chat), and the Channels page's Alerts card. */
export interface ScreenLinks { hasChannel: (sessionId: string) => boolean; openAlerts: () => void; /** This computer's own channels, for giving a task one. */ channelChoices?: () => ChannelChoice[] }
export function mountScreen(container: HTMLElement, screen: PhoneScreen, canRun: boolean, openChannel: (sessionId: string) => void = () => {}, focusBot: string | null = null, links: ScreenLinks = { hasChannel: () => false, openAlerts: () => {} }, openBotChat?: (botId: string, name: string) => void) {
  const root = createRoot(container);
  root.render(screen === 'usage' ? <UsageScreen /> : screen === 'tasks' ? <TasksScreen canRun={canRun} openChannel={openChannel} hasChannel={links.hasChannel} {...(links.channelChoices ? { channelChoices: links.channelChoices } : {})} /> : screen === 'history' ? <HistoryScreen canRun={canRun} /> : screen === 'settings' ? <SettingsScreen canRun={canRun} openAlerts={links.openAlerts} /> : screen === 'project' ? <ProjectScreen canRun={canRun} /> : screen === 'bots' ? <BotsScreen canRun={canRun} openChannel={openChannel} focus={focusBot} hasChannel={links.hasChannel} {...(openBotChat ? { openBotChat } : {})} /> : <MemoryScreen canRun={canRun} />);
  return () => root.unmount();
}
