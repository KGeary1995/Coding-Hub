import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PLAN_NAME, readingTime, type PlanLimits } from '../shared/plan-limits';
import { elsewhereTotal } from '../shared/hub';
import { botTone } from '../shared/bots';
import type { RemoteBotAction, RemoteBots, RemoteHistoryItem, RemoteMemory, RemoteTask, RemoteUsage } from '../shared/remote';
import { PHONE_SETTINGS, type PhoneSetting, type PhoneSettings } from '../shared/phone-settings';
import { findSettings, SETTINGS_SECTIONS } from '../shared/settings-index';
import { api } from './api';
import { LevelMeter } from '../src/components/LevelMeter';

/**
 * The phone's other screens (Usage, Tasks, History, More's Memory and Settings), in React on the desktop's tokens. Each reads this computer's
 * routes (remote-server.ts); acting (moving a task, resuming a conversation) needs Can start and stop agents, which the
 * computer checks and the screen says.
 */

const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
const when = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const post = (path: string, body: unknown) => api(path, { method: 'POST', body: JSON.stringify(body) });

/** Loads a route, with a reload; `null` while loading. */
function useRoute<T>(path: string): [T | null, string, () => void] {
  const [value, setValue] = useState<T | null>(null); const [error, setError] = useState(''); const [load, setLoad] = useState(0);
  useEffect(() => { let active = true; setError(''); api(path).then((response) => response.json() as Promise<T>).then((data) => { if (active) setValue(data); }).catch((e) => { if (active) setError((e as Error).message); }); return () => { active = false; }; }, [path, load]);
  return [value, error, () => setLoad((count) => count + 1)];
}

/** An engine's mark, as on the desktop's tiles (lucide's Asterisk, SquareTerminal, Sparkle and SquareChevronRight). Fixed markup, not data. */
export const ENGINE_ICON: Record<'claude' | 'codex' | 'gemini' | 'custom' | 'shell', string> = {
  claude: '<path d="M12 6v12"/><path d="M17.196 9 6.804 15"/><path d="m6.804 9 10.392 6"/>',
  codex: '<path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/>',
  gemini: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  shell: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="m10 8 4 4-4 4"/>',
  // lucide's Bot, for a custom agent wherever its initials are not shown.
  custom: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
};
export const iconSvg = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
/** `hermes`: Hermes Agent's plan limits (docs/hermes.md), with a custom agent's mark in its own colour. */
function EngineMark({ engine }: { engine: 'claude' | 'codex' | 'gemini' | 'hermes' | 'shell' }) { return <span className={`avatar small ${engine}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg(ENGINE_ICON[engine === 'hermes' ? 'custom' : engine]) }} />; }

/** A level against its limit: the desktop's level meter (green, orange from 75%, red from 90%), drawn at the phone's size by phone.css. */
function Meter({ ratio, label }: { ratio: number; label: string }) { return <LevelMeter className="meter" percent={ratio * 100} segments={20} label={label} />; }

/** Why a reading has no windows: a failed check in the danger colour, a fact dim. An older Trace's reading has no mark: a fact. */
export function LimitNote({ limit }: { limit: Pick<PlanLimits, 'error' | 'failed' | 'kept'> & Partial<Pick<PlanLimits, 'checkedAt'>> }) { return limit.kept && limit.checkedAt ? <p className="dim">As of {readingTime(limit.checkedAt)}, the last reading: {limit.kept}</p> : limit.error ? <p className={limit.failed === true ? 'limit-failed' : 'dim'}>{limit.error}</p> : null; }

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) { return <section className="phone-card"><h2>{title}{count !== undefined && <span className="count neutral">{count}</span>}</h2>{children}</section>; }
/** No data yet: the card keeps its place, with a title and one line saying why. */
function Empty({ title, children }: { title: string; children: ReactNode }) { return <div className="empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></svg><strong>{title}</strong><p>{children}</p></div>; }

function UsageScreen() {
  const [usage, error, reload] = useRoute<RemoteUsage>('/api/usage');
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!usage) return <p className="dim">Loading…</p>;
  const gemini = usage.tokens.gemini ?? 0; const hermes = usage.tokens.hermes ?? 0; const here = usage.tokens.claude + usage.tokens.codex + gemini + hermes;
  // With the other computers' totals for the day added in (an older Trace sends none): the engine split stays this computer's.
  const others = usage.others ?? []; const elsewhere = elsewhereTotal(others); const total = here + elsewhere.tokens;
  const cost = usage.cost === null ? elsewhere.cost : usage.cost + (elsewhere.cost ?? 0);
  const budgetShare = usage.budget?.tokens ? total / usage.budget.tokens : usage.budget?.dollars && cost !== null ? cost / usage.budget.dollars : null;
  return <>
    <Section title="Σ Today">
      <div className="metrics"><p className="metric">{compact(total)} <small>tok</small></p>{cost !== null && <span className="metric-side">${cost.toFixed(2)}</span>}</div>
      {others.length > 0 && <p className="split"><span>This computer {compact(here)}</span>{others.map((item) => <span key={item.machine}>{item.machine} {compact(item.tokens)}</span>)}</p>}
      <p className="split"><span className="claude"><i />Claude {compact(usage.tokens.claude)}</span><span className="codex"><i />Codex {compact(usage.tokens.codex)}</span>{gemini > 0 && <span className="gemini"><i />Gemini {compact(gemini)}</span>}{hermes > 0 && <span className="hermes"><i />Hermes {compact(hermes)}</span>}{!usage.complete && <span className="dim">Still reading logs</span>}</p>
      {budgetShare !== null && <div className="budget"><p className="measure"><span>Daily budget{usage.budget?.dollars ? ` of $${usage.budget.dollars}` : usage.budget?.tokens ? ` of ${compact(usage.budget.tokens)} tok` : ''}</span><b>{Math.round(budgetShare * 100)}%</b></p><Meter ratio={budgetShare} label={`Daily budget ${Math.round(budgetShare * 100)}% used`} /></div>}
    </Section>
    <Section title="Plan limits">
      {!usage.limits.length && <Empty title="No plan limits yet">Shown once an agent reports them.</Empty>}
      {usage.limits.map((limit) => <div key={`${limit.engine}-${limit.account}`} className="limit">
        <p className="limit-head"><EngineMark engine={limit.engine} /><strong>{PLAN_NAME[limit.engine]}{limit.account !== 'Default' ? ` · ${limit.account}` : limit.signedInAs ? ` · ${limit.signedInAs}` : ''}</strong>{limit.plan && <span className="badge neutral">{limit.plan}</span>}</p>
        <LimitNote limit={limit} />
        {limit.windows.map((window) => <div key={window.label}><p className="measure"><span>{window.label}</span><b>{Math.round(window.usedPercent)}%</b></p><Meter ratio={window.usedPercent / 100} label={`${window.label} ${Math.round(window.usedPercent)}% used`} /></div>)}
      </div>)}
      <div className="card-actions"><button type="button" className="quiet" onClick={reload}>Refresh</button></div>
    </Section>
  </>;
}

const COLUMNS: { status: RemoteTask['status']; label: string }[] = [{ status: 'todo', label: 'To do' }, { status: 'working', label: 'Working' }, { status: 'review', label: 'Ready for review' }, { status: 'done', label: 'Done' }];
function TasksScreen({ canRun }: { canRun: boolean }) {
  const [tasks, error, reload] = useRoute<RemoteTask[]>('/api/tasks'); const [note, setNote] = useState('');
  const move = async (task: RemoteTask, status: RemoteTask['status']) => { setNote(''); try { await post('/api/task-status', { id: task.id, status }); reload(); } catch (e) { setNote((e as Error).message); } };
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!tasks) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="error" role="alert">{note}</p>}
    {!tasks.length && <Empty title="No tasks">Give a channel a task on the computer (Task on its tile).</Empty>}
    {COLUMNS.map((column) => { const list = tasks.filter((task) => task.status === column.status); return list.length ? <Section key={column.status} title={column.label} count={list.length}>
      <div className="rows">{list.map((task) => <article key={task.id} className="task"><div>
        <strong>{task.title}</strong>
        <p className="meta">{task.channel ? `CH${task.channel} · ` : ''}{when(task.updatedAt)}{task.files.length ? ` · ${task.files.length} file${task.files.length === 1 ? '' : 's'}` : ''}</p>
        {canRun && (column.status === 'review' || column.status === 'todo') && <div className="row">{column.status === 'review' && <button type="button" className="primary small" onClick={() => void move(task, 'done')}>Mark done</button>}{column.status === 'todo' && <button type="button" className="small" onClick={() => void move(task, 'working')}>Start working</button>}</div>}
      </div></article>)}</div>
    </Section> : null; })}
  </>;
}

function HistoryScreen({ canRun }: { canRun: boolean }) {
  const [items, error] = useRoute<RemoteHistoryItem[]>('/api/history'); const [note, setNote] = useState('');
  const resume = async (item: RemoteHistoryItem) => { setNote(''); try { await post('/api/history-resume', { key: item.key }); setNote(`Resumed in a new channel. Open it from Channels to start it.`); } catch (e) { setNote((e as Error).message); } };
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!items) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {!items.length && <Empty title="No conversations yet">Claude Code, Codex and Gemini conversations on this computer show here.</Empty>}
    {items.length > 0 && <ul className="history rows">{items.map((item) => <li key={item.key} className={`history-item engine-${item.engine}`}>
      <EngineMark engine={item.engine} />
      <div><strong>{item.title || 'Untitled conversation'}</strong><p className="meta">{({ claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' } as const)[item.engine]} · <span className="mono">{item.folder}</span> · {when(item.modified)}</p></div>
      {canRun && <button type="button" className="small" onClick={() => void resume(item)}>Resume</button>}
    </li>)}</ul>}
    {!canRun && items.length > 0 && <p className="dim">Resuming needs Can start and stop agents (Settings → Phone access on the computer).</p>}
  </>;
}

/** Leaving a handoff steers the next agent, so the computer takes it only from a phone that may start agents; a watch-only phone is told where to change that. */
export function LeaveHandoff({ canRun, project, onSaved }: { canRun: boolean; project: string; onSaved: () => void }) {
  const [title, setTitle] = useState(''); const [content, setContent] = useState(''); const [note, setNote] = useState('');
  if (!canRun) return <Section title="Leave a handoff"><p className="dim setting-locked">Leaving handoffs needs Can start and stop agents (Settings → Phone access on the computer).</p></Section>;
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
  if (error) return <p className="error" role="alert">{error}</p>;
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
function SettingNumber({ setting, value, onSave, onRefuse }: { setting: PhoneSetting; value: number | null; onSave: (value: number | null) => void; onRefuse: () => void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const commit = () => { const next = settingNumber(setting.kind, text); if (next === undefined) { onRefuse(); return; } if (next !== value) onSave(next); };
  return <input type="number" inputMode={setting.kind === 'dollars' ? 'decimal' : 'numeric'} aria-label={setting.name} value={text} placeholder={setting.kind === 'percent' ? '80' : 'None'} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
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
function SettingsScreen({ canRun }: { canRun: boolean }) {
  const [values, setValues] = useState<PhoneSettings | null>(null); const [error, setError] = useState(''); const [note, setNote] = useState(''); const [query, setQuery] = useState(''); const [target, setTarget] = useState<string | null>(null);
  useEffect(() => { let active = true; api('/api/settings').then((response) => response.json() as Promise<PhoneSettings>).then((data) => { if (active) setValues(data); }).catch((e) => { if (active) setError((e as Error).message); }); return () => { active = false; }; }, []);
  const save = async (change: Partial<PhoneSettings>) => { setNote(''); setError(''); try { setValues(await (await post('/api/settings', change)).json() as PhoneSettings); setNote('Saved on the computer.'); } catch (e) { setError((e as Error).message); } };
  // A setting chosen in the search: once the sections are drawn again it comes into view, takes the focus and is outlined for a moment.
  useEffect(() => { if (!target || query.trim()) return; const row = document.getElementById(`setting-${target}`); row?.scrollIntoView({ block: 'center' }); row?.querySelector('input')?.focus({ preventScroll: true }); row?.classList.add('found'); window.setTimeout(() => row?.classList.remove('found'), 2000); setTarget(null); }, [target, query]);
  const search = <label className="settings-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg><input type="search" aria-label="Find a setting" placeholder="Find a setting" value={query} onChange={(event) => setQuery(event.target.value)} /></label>;
  if (query.trim()) return <>{search}<SettingResults query={query} onOpen={(setting) => { setQuery(''); setTarget(setting.field); }} /></>;
  return <>{search}
    {error && <p className="error" role="alert">{error}</p>}{note && <p className="dim" role="status">{note}</p>}
    {!values && !error && <p className="dim">Loading…</p>}
    {values && SETTINGS_SECTIONS.map((section) => { const settings = PHONE_SETTINGS.filter((setting) => setting.section === section.id); return settings.length ? <Section key={section.id} title={section.title}>
      {settings.some((setting) => setting.run) && !canRun && <p className="dim setting-locked">Changing these needs Can start and stop agents (Settings → Phone access on the computer).</p>}
      {settings.map((setting) => { const value = values[setting.field]; return <label key={setting.field} id={`setting-${setting.field}`} className="setting-row"><span><strong>{setting.name}</strong><small>{setting.note}</small></span>
        {setting.kind === 'switch' ? <input type="checkbox" role="switch" checked={value === true} disabled={setting.run && !canRun} onChange={(event) => void save({ [setting.field]: event.target.checked })} />
          : <SettingNumber key={String(value)} setting={setting} value={value as number | null} onSave={(next) => void save({ [setting.field]: next })} onRefuse={() => { setNote(''); setError(`${setting.name}: ${setting.kind === 'tokens' ? 'a whole number of 1 or more' : setting.kind === 'dollars' ? 'an amount of 0.01 or more' : 'a whole number from 50 to 99'}, or empty.`); }} />}
      </label>; })}
    </Section> : null; })}
    {values && <p className="dim">Everything else in Settings is changed on the computer. Find a setting says where.</p>}
  </>;
}

const RUN_WORDS: Record<string, string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Not sent (chat busy)', limited: 'Rate limited' };
const BOT_STATE: Record<RemoteBots['bots'][number]['state'], string> = { idle: 'Idle', queued: 'Queued', running: 'Running', held: 'Waiting for its chat', paused: 'Paused' };
const LEARNED_STATUS: Record<NonNullable<RemoteBots['bots'][number]['learned']>[number]['status'], string> = { saved: 'in effect', pending: 'waiting for you on the computer', offered: 'offered as a skill', undone: 'undone' };
/** What a bot learned (docs/bots.md, section 12), to read: approving, dismissing and undoing are on the computer. */
export function BotLearned({ bot }: { bot: Pick<RemoteBots['bots'][number], 'name' | 'learned'> }) {
  if (!bot.learned?.length) return null;
  return <details className="note bot-learned"><summary><strong>What {bot.name} learned</strong><span className="meta">{bot.learned.length} {bot.learned.length === 1 ? 'item' : 'items'} · change them on the computer</span></summary>
    {bot.learned.map((item, index) => <div key={index} className="note-body"><p className="meta">{item.kind === 'skill' ? 'Skill' : 'Lesson'} · {item.routine} · {when(item.at)} · {LEARNED_STATUS[item.status]}</p>{item.text}</div>)}</details>;
}
/** Bots (docs/bots.md, section 8): see them, run a routine now, pause one or all, and open a bot's chat. */
/** `focus`: the bot an alert was about (docs/bots.md, section 14), scrolled to and marked once the list is read. */
export function BotsScreen({ canRun, openChannel, focus = null }: { canRun: boolean; openChannel: (sessionId: string) => void; focus?: string | null }) {
  const [data, error, reload] = useRoute<RemoteBots>('/api/bots'); const [note, setNote] = useState('');
  useEffect(() => { if (data && focus) document.getElementById(`bot-${focus}`)?.scrollIntoView({ block: 'start' }); }, [Boolean(data), focus]);
  const act = async (action: RemoteBotAction, done: string) => { setNote(''); try { await post('/api/bot-action', action); setNote(done); reload(); } catch (e) { setNote((e as Error).message); } };
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {!canRun && <p className="dim setting-locked">Running and pausing bots needs Can start and stop agents (Settings → Phone access on the computer).</p>}
    {canRun && data.bots.length > 0 && <div className="row"><button type="button" className="small" onClick={() => void act({ action: data.pausedAll ? 'resume-all' : 'pause-all' }, data.pausedAll ? 'Bots resumed.' : 'Every bot is paused.')}>{data.pausedAll ? 'Resume all' : 'Pause all'}</button></div>}
    {!data.bots.length && <Empty title="No bots">Make a bot on the computer (Bots).</Empty>}
    <div className="rows">{data.bots.map((bot) => <article key={bot.id} id={`bot-${bot.id}`} className={`task bot${bot.id === focus ? ' focused' : ''}`} aria-current={bot.id === focus ? 'true' : undefined}><div>
      <div className="row">{'image' in bot.avatar ? <img className="bot-avatar" src={bot.avatar.image} alt="" width={28} height={28} /> : <span className={`bot-avatar ${botTone(bot.avatar.color)}`} aria-hidden="true">{bot.avatar.initial}</span>}
        <strong>{bot.name}</strong><span className="dim">{BOT_STATE[bot.state]}</span></div>
      <p className="meta">{bot.title ? `${bot.title} · ` : ''}{bot.agent}{bot.lastRun ? ` · Last run ${when(bot.lastRun.at)}: ${RUN_WORDS[bot.lastRun.result] ?? bot.lastRun.result}` : ''}{bot.nextAt ? ` · Next ${when(bot.nextAt)}` : ''}</p>
      <div className="row">{bot.chat !== false && <button type="button" className="primary small" onClick={() => openChannel(bot.chatSessionId)}>Open chat</button>}
        {canRun && <button type="button" className="small" onClick={() => void act({ action: bot.paused ? 'resume' : 'pause', botId: bot.id }, bot.paused ? `${bot.name} resumed.` : `${bot.name} paused.`)}>{bot.paused ? 'Resume' : 'Pause'}</button>}</div>
      {bot.routines.map((routine) => <p key={routine.id} className="meta bot-routine"><span><strong>{routine.name}</strong> · {routine.trigger}{routine.paused ? ' · paused' : ''}</span>
        {canRun && <button type="button" className="small" disabled={data.pausedAll} onClick={() => void act({ action: 'run', botId: bot.id, routineId: routine.id }, `${routine.name} is running. Its answer goes to ${bot.name}’s chat.`)}>Run now</button>}</p>)}
      <BotLearned bot={bot} />
    </div></article>)}</div>
    <p className="dim">A bot’s chat opens here once it is running on the computer. Bots are made and changed on the computer.</p>
  </>;
}

export type PhoneScreen = 'usage' | 'tasks' | 'history' | 'memory' | 'bots' | 'settings';
/** Shows one of the phone's screens in `container`; returns the function that removes it. `openChannel`: a bot's chat. */
export function mountScreen(container: HTMLElement, screen: PhoneScreen, canRun: boolean, openChannel: (sessionId: string) => void = () => {}, focusBot: string | null = null) {
  const root = createRoot(container);
  root.render(screen === 'usage' ? <UsageScreen /> : screen === 'tasks' ? <TasksScreen canRun={canRun} /> : screen === 'history' ? <HistoryScreen canRun={canRun} /> : screen === 'settings' ? <SettingsScreen canRun={canRun} /> : screen === 'bots' ? <BotsScreen canRun={canRun} openChannel={openChannel} focus={focusBot} /> : <MemoryScreen canRun={canRun} />);
  return () => root.unmount();
}
