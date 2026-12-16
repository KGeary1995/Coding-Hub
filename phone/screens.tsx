import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PLAN_NAME, readingTime, type PlanLimits } from '../shared/plan-limits';
import { elsewhereTotal } from '../shared/hub';
import { botTone } from '../shared/bots';
import type { RemoteBotAction, RemoteBots, RemoteHistoryItem, RemoteMemory, RemoteTask, RemoteUsage } from '../shared/remote';
import type { RemoteBotChat } from '../shared/bot-chat';
import { PHONE_SETTINGS, type PhoneSetting, type PhoneSettings } from '../shared/phone-settings';
import { findSettings, SETTINGS_SECTIONS } from '../shared/settings-index';
import { api } from './api';
import { LevelMeter } from '../src/components/LevelMeter';
import { PHONE_ACCESS_PLACE, WATCH_ONLY } from '../shared/settings-index';
import { resetText, taskFlag } from './state';
import { ENGINE_ICON, iconSvg } from './icons';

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

function UsageScreen() {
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
function TasksScreen({ canRun, openChannel, hasChannel }: { canRun: boolean; openChannel: (sessionId: string) => void; hasChannel: (sessionId: string) => boolean }) {
  const [tasks, error, reload] = useRoute<RemoteTask[]>('/api/tasks'); const [note, setNote] = useState('');
  const move = async (task: RemoteTask, status: RemoteTask['status']) => { setNote(''); try { await post('/api/task-status', { id: task.id, status }); reload(); } catch (e) { setNote((e as Error).message); } };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!tasks) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="error" role="alert">{note}</p>}
    {!tasks.length && <Empty title="No tasks">Give a channel a task on the computer (Task on its tile).</Empty>}
    {COLUMNS.map((column) => { const list = tasks.filter((task) => task.status === column.status); return list.length ? <Section key={column.status} title={column.label} count={list.length}>
      <div className="rows">{list.map((task) => { const flag = column.status === 'working' ? taskFlag(task) : null; const open = task.sessionId && hasChannel(task.sessionId) ? task.sessionId : null; return <article key={task.id} className={`task${flag ? ` flagged ${task.outcome ?? ''}` : ''}`}><div>
        <strong>{task.title}</strong>
        <p className="meta">{task.channel ? `CH${task.channel} · ` : ''}{when(task.updatedAt)}{task.files.length ? ` · ${task.files.length} file${task.files.length === 1 ? '' : 's'}` : ''}</p>
        {/* Why Trace flagged it, as Needs you says it: the card no longer looks fine while the list says otherwise. */}
        {flag && <p className="task-flag">{flag[0].toUpperCase() + flag.slice(1)}</p>}
        {((canRun && (column.status === 'review' || column.status === 'todo')) || (open && task.channel)) && <div className="row">{canRun && column.status === 'review' && <button type="button" className="primary small" onClick={() => void move(task, 'done')}>Mark done</button>}{canRun && column.status === 'todo' && <button type="button" className="small" onClick={() => void move(task, 'working')}>Start working</button>}{open && task.channel && <button type="button" className="small" onClick={() => openChannel(open)}>Open CH{task.channel}</button>}</div>}
      </div></article>; })}</div>
    </Section> : null; })}
  </>;
}

function HistoryScreen({ canRun }: { canRun: boolean }) {
  const [items, error, reload] = useRoute<RemoteHistoryItem[]>('/api/history'); const [note, setNote] = useState('');
  const resume = async (item: RemoteHistoryItem) => { setNote(''); try { await post('/api/history-resume', { key: item.key }); setNote(`Resumed in a new channel. Open it from Channels to start it.`); } catch (e) { setNote((e as Error).message); } };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!items) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {!items.length && <Empty title="No conversations yet">Claude Code, Codex and Gemini conversations on this computer show here.</Empty>}
    {items.length > 0 && <ul className="history rows">{items.map((item) => <li key={item.key} className={`history-item engine-${item.engine}`}>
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

      {settings.map((setting) => { const value = values[setting.field]; return <label key={setting.field} id={`setting-${setting.field}`} className="setting-row"><span><strong>{setting.name}</strong><small>{setting.note}</small>{said(setting.field)}</span>
        {setting.kind === 'switch' ? <input type="checkbox" role="switch" checked={value === true} disabled={!canRun} onChange={(event) => void save(setting.field, { [setting.field]: event.target.checked })} />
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
const LEARNED_STATUS: Record<NonNullable<RemoteBots['bots'][number]['learned']>[number]['status'], string> = { saved: 'in effect', pending: 'waiting for you on the computer', offered: 'offered as a skill', undone: 'undone' };
type PhoneBot = RemoteBots['bots'][number];
/** A bot's chat as the computer tells it (GET /api/bot-chats); none while that is not read yet, or from a computer before bot chats were on its page. */
const chatOf = (chats: RemoteBotChat[] | null, botId: string) => chats?.find((chat) => chat.botId === botId);
/** A bot's state in a word or two: paused with its team when that, not its own switch, holds it (docs/bots.md, section 21). */
export const botStateWords = (bot: Pick<PhoneBot, 'state' | 'paused' | 'teamPaused'>, pausedAll: boolean) => bot.teamPaused && !bot.paused && !pausedAll ? 'Paused with its team' : BOT_STATE[bot.state];
/** What Pause holds, said under a paused bot (it runs nothing, Run now included, and its chat takes no message); '' when it is not paused, or every bot is (the list's own button says that). */
export const botPausedNote = (bot: Pick<PhoneBot, 'state' | 'paused' | 'teamPaused'>, pausedAll: boolean) => bot.state !== 'paused' || pausedAll ? '' : bot.teamPaused && !bot.paused ? 'Its team is paused: it runs nothing and takes no messages. Resume the team on the computer.' : 'Paused: it runs nothing and takes no messages until you resume it.';
/** A bot's name as the list shows it: with its team beside it when another bot has the same name. */
export const botNameWords = (bot: Pick<PhoneBot, 'name' | 'team'>) => bot.team ? `${bot.name} · ${bot.team}` : bot.name;
/** What a bot learned (docs/bots.md, section 12), to read: approving, dismissing and undoing are on the computer. */
export function BotLearned({ bot }: { bot: Pick<RemoteBots['bots'][number], 'name' | 'learned'> }) {
  if (!bot.learned?.length) return null;
  return <details className="note bot-learned"><summary><strong>What {bot.name} learned</strong><span className="meta">{bot.learned.length} {bot.learned.length === 1 ? 'item' : 'items'} · change them on the computer</span></summary>
    {bot.learned.map((item, index) => <div key={index} className="note-body"><p className="meta">{item.kind === 'skill' ? 'Skill' : 'Lesson'} · {item.routine} · {when(item.at)} · {LEARNED_STATUS[item.status]}</p>{item.text}</div>)}</details>;
}
/** Bots (docs/bots.md, section 8): see them, run a routine now, pause one or all, and open a bot's chat. */
/** `focus`: the bot an alert was about (docs/bots.md, section 14), scrolled to and marked once the list is read. */
/** `hasChannel`: whether a bot's chat is a channel the phone can open now (it is one only while it runs on the computer). */
/** `openBotChat`: a bot's chat the computer runs on its Bots page, which is no channel (docs/bots.md, section 22). */
export function BotsScreen({ canRun, openChannel, focus = null, hasChannel = () => true, openBotChat }: { canRun: boolean; openChannel: (sessionId: string) => void; focus?: string | null; hasChannel?: (sessionId: string) => boolean; openBotChat?: (botId: string, name: string) => void }) {
  const [data, error, reload] = useRoute<RemoteBots>('/api/bots'); const [note, setNote] = useState('');
  // Each bot's chat: running, replying, waiting for an approval, or a channel in the computer's workspace (read apart: /api/bots keeps its shape).
  const [chats] = useRoute<RemoteBotChat[]>('/api/bot-chats');
  useEffect(() => { if (data && focus) document.getElementById(`bot-${focus}`)?.scrollIntoView({ block: 'start' }); }, [Boolean(data), focus]);
  const act = async (action: RemoteBotAction, done: string) => { setNote(''); try { await post('/api/bot-action', action); setNote(done); reload(); } catch (e) { setNote((e as Error).message); } };
  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!data) return <p className="dim">Loading…</p>;
  return <>
    {note && <p className="dim" role="status">{note}</p>}
    {!canRun && <p className="dim setting-locked">{needsRun('Running and pausing bots')}</p>}
    {canRun && data.bots.length > 0 && <div className="row bots-all"><button type="button" className="small" onClick={() => void act({ action: data.pausedAll ? 'resume-all' : 'pause-all' }, data.pausedAll ? 'Bots resumed.' : 'Every bot is paused.')}>{data.pausedAll ? 'Resume all' : 'Pause all'}</button></div>}
    {!data.bots.length && <Empty title="No bots">Make a bot on the computer (Bots).</Empty>}
    <div className="rows">{data.bots.map((bot) => <article key={bot.id} id={`bot-${bot.id}`} className={`task bot${bot.id === focus ? ' focused' : ''}`} aria-current={bot.id === focus ? 'true' : undefined}><div>
      <div className="row">{'image' in bot.avatar ? <img className="bot-avatar" src={bot.avatar.image} alt="" width={28} height={28} /> : <span className={`bot-avatar ${botTone(bot.avatar.color)}`} aria-hidden="true">{bot.avatar.initial}</span>}
        {/* Two bots of one name are told apart by their team (names are a team's own). */}
        <strong>{bot.name}{bot.team && <span className="dim" title={botNameWords(bot)}> · {bot.team}</span>}</strong><span className="dim">{botStateWords(bot, data.pausedAll)}</span></div>
      {/* A failed or missed last run in the danger colour, not lost in the grey line. */}
      <p className="meta">{bot.title ? `${bot.title} · ` : ''}{bot.agent}{bot.lastRun && <> · Last run {when(bot.lastRun.at)}: <span className={bot.lastRun.result === 'failed' || bot.lastRun.result === 'missed' ? 'run-failed' : undefined}>{RUN_WORDS[bot.lastRun.result] ?? bot.lastRun.result}</span></>}{bot.nextAt ? ` · Next ${when(bot.nextAt)}` : ''}</p>
      {/* A bot's chat waiting for an approval says so, as Needs you does on the computer. */}
      {chatOf(chats, bot.id)?.waiting && <p className="meta bot-needs" role="status">Needs you: {chatOf(chats, bot.id)!.waiting}</p>}
      {/* Its chat: on the computer's Bots page, opened here by its bot; or, while it is still a channel there, as that channel (when it runs). */}
      <div className="row">{bot.chat !== false && (!chatOf(chats, bot.id)?.workspace && openBotChat ? <button type="button" className="primary small" onClick={() => openBotChat(bot.id, bot.name)}>Open chat</button>
        : hasChannel(bot.chatSessionId) ? <button type="button" className="primary small" onClick={() => openChannel(bot.chatSessionId)}>Open chat</button> : <span className="dim bot-chat-off">Its chat opens here once it runs on the computer.</span>)}
        {canRun && <button type="button" className="small" onClick={() => void act({ action: bot.paused ? 'resume' : 'pause', botId: bot.id }, bot.paused ? `${bot.name} resumed.` : `${bot.name} paused: what it was doing was stopped.`)}>{bot.paused ? 'Resume' : 'Pause'}</button>}</div>
      {/* A paused bot does nothing (docs/bots.md, section 21): Run now is off, and why is said, as its chat takes no message. */}
      {botPausedNote(bot, data.pausedAll) && <p className="meta bot-paused" role="status">{botPausedNote(bot, data.pausedAll)}</p>}
      {bot.routines.map((routine) => <p key={routine.id} className="meta bot-routine"><span><strong>{routine.name}</strong> · {routine.trigger}{routine.paused && <span className="routine-paused"> · Off: runs only with Run now</span>}</span>
        {canRun && <button type="button" className="small" disabled={data.pausedAll || bot.state === 'paused'} onClick={() => void act({ action: 'run', botId: bot.id, routineId: routine.id }, `${routine.name} is running. Its answer goes to ${bot.name}’s chat.`)}>Run now</button>}</p>)}
      <BotLearned bot={bot} />
    </div></article>)}</div>
    <p className="dim">Bots are made and changed on the computer.</p>
  </>;
}

export type PhoneScreen = 'usage' | 'tasks' | 'history' | 'memory' | 'bots' | 'settings';
/** Shows one of the phone's screens in `container`; returns the function that removes it. `openChannel`: a bot's chat. */
/** `links`: whether a channel is there to open (a task's, a bot's chat), and the Channels page's Alerts card. */
export interface ScreenLinks { hasChannel: (sessionId: string) => boolean; openAlerts: () => void }
export function mountScreen(container: HTMLElement, screen: PhoneScreen, canRun: boolean, openChannel: (sessionId: string) => void = () => {}, focusBot: string | null = null, links: ScreenLinks = { hasChannel: () => false, openAlerts: () => {} }, openBotChat?: (botId: string, name: string) => void) {
  const root = createRoot(container);
  root.render(screen === 'usage' ? <UsageScreen /> : screen === 'tasks' ? <TasksScreen canRun={canRun} openChannel={openChannel} hasChannel={links.hasChannel} /> : screen === 'history' ? <HistoryScreen canRun={canRun} /> : screen === 'settings' ? <SettingsScreen canRun={canRun} openAlerts={links.openAlerts} /> : screen === 'bots' ? <BotsScreen canRun={canRun} openChannel={openChannel} focus={focusBot} hasChannel={links.hasChannel} {...(openBotChat ? { openBotChat } : {})} /> : <MemoryScreen canRun={canRun} />);
  return () => root.unmount();
}
