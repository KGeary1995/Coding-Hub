import { useEffect, useState } from 'react';
import { effortChoices } from '../shared/model-name';
import { EffortField } from '../src/components/EffortField';
import { rolesOffered } from '../shared/bot-roles';
import { NOTIFY_POLICIES, NOTIFY_WORDS, type NotifyPolicy } from '../shared/bot-notify';
import { GITHUB_EVENTS, GITHUB_EVENT_NAMES, MAX_BOT_SKILLS, MAX_ROUTINES, routineTargets, skillProblem, SKILL_NAME_MAX, SKILL_TEXT_MAX, SKILL_USE_MAX, type GitHubEvent, type RoutineTarget } from '../shared/bots';
import { cronOf, describeCron, localZone, pickOf, validZone, type CronPick } from '../shared/cron';
import { PERMISSION_NAMES } from '../shared/agent-look';
import type { RemoteBotAction, RemoteBotManage, RemoteBotManaged, RemoteBotRun, RemoteBotSettings, RemoteBots, RemoteLevel, RemoteProject, RemoteRoutineSettings, RemoteSkill, RemoteSkillOffer } from '../shared/remote';
import { api } from './api';

/**
 * What the phone changes of its bots (docs/bots.md, section 24.9): a bot's settings, its routines and their runs, a team's
 * bots and lead, a new team, quiet hours. Every change is one POST /api/bot-manage, which the computer checks again
 * (Can start and stop agents; the same rules as its Bots page), so what is drawn here only says so before it is refused.
 */
const stamp = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
/** Sends one change; the computer answers a removal's Undo, or says why not (its words reach the caller as an Error). */
export const manageBot = async (action: RemoteBotManage) => await (await api('/api/bot-manage', { method: 'POST', body: JSON.stringify(action) })).json() as RemoteBotManaged;
/** Sends a change and says it: `done` when it worked (with the Undo a removal offers), the computer's words when it did not. Answers whether it worked. */
export type Manage = (action: RemoteBotManage, done: string) => Promise<boolean>;
/** Approves an offered skill (POST /api/bot-action), said as `Manage` says what it did. */
export type Approve = (action: Extract<RemoteBotAction, { action: 'skill-approve' }>, done: string) => Promise<boolean>;
/** What is asked before a copy of a bot (or a team of copies) is made: a copy has the original's levels, Full access included, which the computer refuses unless it is confirmed. */
export const COPY_NOTE = 'A copy has the same access as the original, and Full access if the original has it. Full access means the bot never asks: any command, any file. Make the copy?';
export const FULL_NOTE = 'Full access means the bot never asks: any command, any file. Use it only for work you trust.';
const LEVELS: RemoteLevel[] = ['ask', 'edits', 'full'];
export const TARGET_WORDS: Record<RoutineTarget, string> = { chat: 'In its chat', fresh: 'A fresh run each time', task: 'As a task in a new channel' };

/** The bot's settings as the form holds them: text where a person types text. */
/** A saved ID outside the current list stays editable, including on older hosts that send no choices. */
export function BotModelPicker({ models, value, change }: { models?: RemoteBotSettings['models']; value: string; change: (model: string) => void }) {
  const [manual, setManual] = useState(false);
  const custom = manual || !models?.length || Boolean(value && !models.some(item => item.id === value));
  return <>
    {Boolean(models?.length) && <label className="field">Model<select value={custom ? 'other' : value} onChange={event => {
      const next = event.target.value; setManual(next === 'other'); if (next !== 'other') change(next);
    }}>
      <option value="">The agent’s default</option>
      {models?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      <option value="other">Another model…</option>
    </select></label>}
    {custom && <label className="field">Model ID, or blank for the agent’s own<input value={value} maxLength={160} autoCapitalize="none" autoCorrect="off" onChange={event => change(event.target.value)} /></label>}
  </>;
}

export interface SettingsForm { name: string; title: string; engine: 'claude' | 'codex' | 'gemini' | 'custom'; model: string; effort: string; permissions: RemoteLevel; routineLevel: RemoteLevel; runsPerDay: string; minutesPerRun: string; instructions: string; facts: string }
export const settingsFormOf = (bot: RemoteBotSettings): SettingsForm => ({ name: bot.name, title: bot.title, engine: bot.engine, model: bot.model, effort: bot.effort ?? '', permissions: bot.permissions, routineLevel: bot.routineLevel, runsPerDay: String(bot.runsPerDay), minutesPerRun: String(bot.minutesPerRun), instructions: bot.instructions, facts: bot.facts.join('\n') });
const number = (text: string) => /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : NaN;
/** Whether saving this raises a level to Full access: the person is asked first, and the computer refuses it unconfirmed. */
export const raisesToFull = (was: Pick<RemoteBotSettings, 'permissions' | 'routineLevel'>, form: Pick<SettingsForm, 'permissions' | 'routineLevel'>) => (form.permissions === 'full' && was.permissions !== 'full') || (form.routineLevel === 'full' && was.routineLevel !== 'full');
/** Only what changed, as the request: null when nothing did, or what to fix first. The levels' order and the day's limits are the computer's to judge too. */
export function settingsChange(was: RemoteBotSettings, form: SettingsForm, confirmed: boolean): RemoteBotManage | null | { problem: string } {
  const runs = number(form.runsPerDay); const minutes = number(form.minutesPerRun);
  if (!form.name.trim()) return { problem: 'Give the bot a name.' };
  if (Number.isNaN(runs) || runs < 1 || runs > 200) return { problem: 'Runs a day: a whole number from 1 to 200.' };
  if (Number.isNaN(minutes) || minutes < 1 || minutes > 120) return { problem: 'Minutes a run: a whole number from 1 to 120.' };
  const facts = form.facts.split('\n').map((fact) => fact.trim()).filter(Boolean); const change: Record<string, unknown> = {};
  if (form.name.trim() !== was.name) change.name = form.name.trim(); if (form.title !== was.title) change.title = form.title.trim();
  if (form.engine !== was.engine && form.engine !== 'custom') change.engine = form.engine; if (form.model.trim() !== was.model || change.engine) change.model = form.model.trim();
  if ((form.engine === 'claude' || form.engine === 'codex') && form.effort !== (change.engine ? '' : was.effort ?? '')) change.effort = form.effort || null;
  if (form.permissions !== was.permissions) change.permissions = form.permissions; if (form.routineLevel !== was.routineLevel) change.routineLevel = form.routineLevel;
  if (runs !== was.runsPerDay) change.runsPerDay = runs; if (minutes !== was.minutesPerRun) change.minutesPerRun = minutes;
  if (form.instructions !== was.instructions) change.instructions = form.instructions; if (JSON.stringify(facts) !== JSON.stringify(was.facts)) change.facts = facts;
  if (!Object.keys(change).length) return null;
  return { action: 'bot-update', botId: was.id, ...change, ...(confirmed && raisesToFull(was, form) ? { confirmFull: true as const } : {}) } as RemoteBotManage;
}

/** The request a skill form makes (a new skill, or `replaces`: the name of the one edited), or what to fix first: the Bots page's limits, which the computer checks again. */
export function skillManage(botId: string, replaces: string | undefined, skill: RemoteSkill, skills: RemoteSkill[]): RemoteBotManage | { problem: string } {
  const problem = skillProblem(skill, skills.filter((item) => item.name !== replaces).map((item) => item.name)) ?? (replaces === undefined && skills.length >= MAX_BOT_SKILLS ? `A bot keeps up to ${MAX_BOT_SKILLS} skills. Remove one first.` : null);
  return problem ? { problem } : { action: 'skill-save', botId, skill: { name: skill.name.trim(), description: skill.description, instructions: skill.instructions }, ...(replaces !== undefined ? { replaces } : {}) };
}
/** One skill's form: its name, when to use it and its steps and rules. Controlled: the screen holds the form. */
export function SkillEditor({ skill, set }: { skill: RemoteSkill; set: (next: RemoteSkill) => void }) {
  return <div className="routine-form">
    <label className="field">Name<input aria-label="Skill name" value={skill.name} maxLength={SKILL_NAME_MAX} onChange={(event) => set({ ...skill, name: event.target.value })} /></label>
    <label className="field">When to use it<input aria-label="Skill use" value={skill.description} maxLength={SKILL_USE_MAX} onChange={(event) => set({ ...skill, description: event.target.value })} /></label>
    <label className="field">The skill’s steps and rules<textarea aria-label="Skill text" rows={8} value={skill.instructions} maxLength={SKILL_TEXT_MAX} onChange={(event) => set({ ...skill, instructions: event.target.value })} /></label>
  </div>;
}
/** A skill's text, to read: a skill is instructions the bot follows, shown as plain text. */
export const SkillText = ({ skill }: { skill: RemoteSkill }) => <details className="skill-text"><summary>Read the skill</summary><p className="meta room-result">{skill.instructions}</p></details>;

/** A bot's skills with their text to read, and Edit and Remove (asked first) for a phone that may start and stop agents. */
export function SkillList({ skills, canRun, busy, removing, setRemoving, onEdit, onRemove }: { skills: RemoteSkill[]; canRun: boolean; busy: boolean; removing: string | null; setRemoving: (name: string | null) => void; onEdit: (skill: RemoteSkill) => void; onRemove: (skill: RemoteSkill) => void }) {
  if (!skills.length) return <p className="meta">None yet.</p>;
  return <ul className="plain bot-skills">{skills.map((skill) => <li key={skill.name} className="phone-card">
    <strong>{skill.name}</strong>{skill.description && <p className="meta">{skill.description}</p>}<SkillText skill={skill} />
    {canRun && (removing === skill.name ? <Confirm text={`Remove the skill ${skill.name}?`} yes="Remove" no="Keep it" onYes={() => onRemove(skill)} onNo={() => setRemoving(null)} />
      : <div className="row"><button type="button" className="small" disabled={busy} aria-label={`Edit the skill ${skill.name}`} onClick={() => onEdit(skill)}>Edit</button><button type="button" className="small" disabled={busy} aria-label={`Remove the skill ${skill.name}`} onClick={() => setRemoving(skill.name)}>Remove</button></div>)}</li>)}</ul>;
}
/** The skills its runs offer, each in full: Approve (as it is) or Edit first, for a phone that may start and stop agents; any phone reads them. */
export function OfferedSkills({ offered, canRun, busy, locked, onApprove, onEdit }: { offered: RemoteSkillOffer[]; canRun: boolean; busy: boolean; locked: string; onApprove: (offer: RemoteSkillOffer) => void; onEdit: (offer: RemoteSkillOffer) => void }) {
  if (!offered.length) return null;
  return <><h3>Skills it offers</h3><ul className="plain bot-skills">{offered.map((offer) => <li key={offer.routineId} className="phone-card" id={`offer-${offer.routineId}`}>
    <strong>{offer.skill.name}</strong><p className="meta">Drafted from {offer.routine}.{offer.skill.description && ` ${offer.skill.description}`}</p><p className="meta room-result">{offer.skill.instructions}</p>
    {canRun && <div className="row"><button type="button" className="primary small" disabled={busy} aria-label={`Approve the skill from ${offer.routine}`} onClick={() => onApprove(offer)}>Approve</button>
      <button type="button" className="small" disabled={busy} aria-label={`Edit the skill from ${offer.routine} first`} onClick={() => onEdit(offer)}>Edit first</button></div>}</li>)}</ul>
    {!canRun && <p className="dim setting-locked">{locked}</p>}</>;
}

/** A routine as the form holds it. `when`: the schedule's kind, or GitHub; a webhook routine has no form (it is changed on the computer). */
export interface RoutineForm { name: string; instruction: string; target: RoutineTarget; when: 'daily' | 'weekdays' | 'hourly' | 'minutes' | 'cron' | 'github'; time: string; minute: string; every: '5' | '10' | '15' | '30'; cron: string; timezone: string; repos: string; events: GitHubEvent[]; notify: NotifyPolicy }
export function routineFormOf(routine?: RemoteRoutineSettings, zone = localZone()): RoutineForm {
  const base: RoutineForm = { name: routine?.name ?? '', instruction: routine?.instruction ?? '', target: routine?.target ?? 'fresh', when: 'daily', time: '08:00', minute: '0', every: '15', cron: '0 8 * * *', timezone: zone, repos: '', events: ['pr-opened'], notify: routine?.notify ?? 'important' };
  const trigger = routine?.trigger; if (!trigger || trigger.kind === 'webhook') return base;
  if (trigger.kind === 'github') return { ...base, when: 'github', repos: trigger.repos.join('\n'), events: [...trigger.events] };
  const pick = pickOf(trigger.cron); const form = { ...base, timezone: trigger.timezone, cron: trigger.cron, when: 'cron' as const };
  if (pick?.kind === 'daily' || pick?.kind === 'weekdays') return { ...form, when: pick.kind, time: pick.time };
  if (pick?.kind === 'hourly') return { ...form, when: 'hourly', minute: String(pick.minute) };
  if (pick?.kind === 'minutes') return { ...form, when: 'minutes', every: String(pick.every) as RoutineForm['every'] };
  return form;
}
/**
 * The request a routine form makes, or what to fix first. The computer checks every field again, and a cron or a repository it does not take
 * is said in its words. `engine`: the bot's agent; a place it cannot run in is saved as the first it can, which is what the form then shows.
 */
export function routineManage(botId: string, routineId: string | undefined, form: RoutineForm, engine: RemoteBotSettings['engine'] = 'claude'): RemoteBotManage | { problem: string } {
  if (!form.name.trim()) return { problem: 'Give the routine a name.' }; if (!form.instruction.trim()) return { problem: 'Say what it should do.' };
  const targets = routineTargets(engine); const target = targets.includes(form.target) ? form.target : targets[0];
  const base = { action: 'routine-save' as const, botId, ...(routineId ? { routineId } : {}), name: form.name.trim(), instruction: form.instruction.trim(), target, notify: form.notify };
  if (form.when === 'github') {
    const repos = form.repos.split(/[\s,]+/).filter(Boolean); if (!repos.length) return { problem: 'Name at least one repository, as owner/name.' }; if (!form.events.length) return { problem: 'Choose at least one event.' };
    return { ...base, trigger: { kind: 'github', repos, events: form.events } };
  }
  if (!validZone(form.timezone.trim())) return { problem: 'Choose a time zone such as Europe/London.' };
  const pick: CronPick | null = form.when === 'daily' || form.when === 'weekdays' ? { kind: form.when, time: form.time || '08:00' } : form.when === 'hourly' ? { kind: 'hourly', minute: Math.min(59, Math.max(0, number(form.minute) || 0)) } : form.when === 'minutes' ? { kind: 'minutes', every: Number(form.every) as 5 | 10 | 15 | 30 } : null;
  return { ...base, trigger: { kind: 'schedule', cron: pick ? cronOf(pick) : form.cron.trim(), timezone: form.timezone.trim() } };
}
const triggerWords = (routine: RemoteRoutineSettings) => routine.trigger.kind === 'schedule' ? `${describeCron(routine.trigger.cron)} (${routine.trigger.timezone})` : routine.trigger.kind === 'github' ? `GitHub: ${routine.trigger.repos.join(', ')}` : 'A signed webhook';

/** One routine's form: its words, where it runs, when, and Tell me. Controlled: the screen holds the form. */
export function RoutineEditor({ form, set, engine }: { form: RoutineForm; set: (next: RoutineForm) => void; engine: RemoteBotSettings['engine'] }) {
  const on = <K extends keyof RoutineForm>(key: K) => (value: RoutineForm[K]) => set({ ...form, [key]: value });
  return <div className="routine-form">
    <label className="field">Name<input value={form.name} maxLength={80} onChange={(event) => on('name')(event.target.value)} /></label>
    <label className="field">What it should do<textarea rows={4} value={form.instruction} maxLength={4000} onChange={(event) => on('instruction')(event.target.value)} /></label>
    <label className="field">Where it runs<select value={form.target} onChange={(event) => on('target')(event.target.value as RoutineTarget)}>{routineTargets(engine).map((target) => <option key={target} value={target}>{TARGET_WORDS[target]}</option>)}</select></label>
    <label className="field">When<select value={form.when} onChange={(event) => on('when')(event.target.value as RoutineForm['when'])}>
      <option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="hourly">Every hour</option><option value="minutes">Every few minutes</option><option value="cron">A cron schedule</option><option value="github">When something happens on GitHub</option></select></label>
    {(form.when === 'daily' || form.when === 'weekdays') && <label className="field">At<input type="time" value={form.time} onChange={(event) => on('time')(event.target.value)} /></label>}
    {form.when === 'hourly' && <label className="field">Minute past the hour<input inputMode="numeric" value={form.minute} onChange={(event) => on('minute')(event.target.value)} /></label>}
    {form.when === 'minutes' && <label className="field">Every<select value={form.every} onChange={(event) => on('every')(event.target.value as RoutineForm['every'])}>{['5', '10', '15', '30'].map((value) => <option key={value} value={value}>{value} minutes</option>)}</select></label>}
    {form.when === 'cron' && <label className="field">Cron, five fields<input value={form.cron} onChange={(event) => on('cron')(event.target.value)} /></label>}
    {form.when !== 'github' && <label className="field">Time zone<input value={form.timezone} onChange={(event) => on('timezone')(event.target.value)} /></label>}
    {form.when === 'github' && <>
      <label className="field">Repositories, as owner/name, one on each line<textarea rows={2} value={form.repos} onChange={(event) => on('repos')(event.target.value)} /></label>
      <fieldset className="field"><legend>Events</legend>{GITHUB_EVENTS.map((event) => <label key={event} className="check"><input type="checkbox" checked={form.events.includes(event)} onChange={(change) => on('events')(change.target.checked ? [...form.events, event] : form.events.filter((item) => item !== event))} /> {GITHUB_EVENT_NAMES[event]}</label>)}</fieldset></>}
    <label className="field">Tell me<select value={form.notify} onChange={(event) => on('notify')(event.target.value as NotifyPolicy)}>{NOTIFY_POLICIES.map((policy) => <option key={policy} value={policy}>{NOTIFY_WORDS[policy]}</option>)}</select></label>
  </div>;
}

const RESULT_WORDS: Record<string, string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Held', limited: 'Rate limited' };
/** A routine's recent runs, newest first, each ended or not, with Run again for a phone that may start agents. */
export function RunList({ runs, routine, canRun, paused, onAgain }: { runs: RemoteBotRun[]; routine: Pick<RemoteRoutineSettings, 'id' | 'name'>; canRun: boolean; paused: boolean; onAgain: () => void }) {
  const mine = runs.filter((run) => run.routineId === routine.id).slice(0, 5);
  return <div className="routine-runs"><p className="meta"><strong>Runs of {routine.name}</strong></p>
    {mine.length ? <ul className="plain">{mine.map((run) => <li key={run.id} className="meta"><span className={run.result === 'failed' || run.result === 'missed' ? 'run-failed' : ''}>{RESULT_WORDS[run.result] ?? run.result}</span> · {stamp(run.endedAt ?? run.at)} · {run.trigger}{(run.summary || run.note) && <> · {run.summary || run.note}</>}</li>)}</ul> : <p className="meta">It has not run yet.</p>}
    {canRun && <button type="button" className="small" disabled={paused} onClick={onAgain}>Run again</button>}</div>;
}

/** Asks first, in place of a button, as the computer's page does: a Full access choice, or a removal. */
export function Confirm({ text, yes, no, onYes, onNo }: { text: string; yes: string; no: string; onYes: () => void; onNo: () => void }) {
  return <div className="bot-confirm" role="group" aria-label={text}><p>{text}</p><div className="row"><button type="button" className="primary small" onClick={onYes}>{yes}</button><button type="button" className="small" onClick={onNo}>{no}</button></div></div>;
}

/**
 * A bot's settings (docs/bots.md, section 24.9), read as the screen opens and after each change. A phone without Can start
 * and stop agents reads them (its skills' text too) and is told where to change that; the computer refuses every change from
 * it anyway (403). A webhook routine's secret and a bot's folder are never here. Skills are read, added, edited and removed
 * here, and an offered skill is read in full and approved (the owner's decision of 2026-12-19).
 */
export function BotSettingsScreen({ botId, canRun, manage, approve, onBack, onRun, locked }: { botId: string; canRun: boolean; manage: Manage; approve: Approve; onBack: () => void; onRun: (routineId: string) => void; locked: string }) {
  const [bot, setBot] = useState<RemoteBotSettings | null>(null); const [runs, setRuns] = useState<RemoteBotRun[]>([]); const [error, setError] = useState('');
  const [form, setForm] = useState<SettingsForm | null>(null); const [asking, setAsking] = useState(false); const [problem, setProblem] = useState(''); const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id?: string; form: RoutineForm } | null>(null); const [deleting, setDeleting] = useState<string | null>(null); const [showing, setShowing] = useState<string | null>(null);
  /** The skill form: `replaces` a skill by its name, or `offer` an offered skill by its routine (saved as approved), or a new one. */
  const [skillForm, setSkillForm] = useState<{ replaces?: string; offer?: string; skill: RemoteSkill } | null>(null); const [removingSkill, setRemovingSkill] = useState<string | null>(null);
  const read = (keep = false) => { api(`/api/bot-settings?botId=${encodeURIComponent(botId)}`).then((response) => response.json() as Promise<RemoteBotSettings>).then((answer) => { setBot(answer); if (!keep) setForm(settingsFormOf(answer)); setError(''); }).catch((reason) => setError((reason as Error).message));
    api(`/api/bot-runs?botId=${encodeURIComponent(botId)}`).then((response) => response.json() as Promise<RemoteBotRun[]>).then(setRuns).catch(() => {}); };
  useEffect(() => { read(); }, [botId]);
  const act = async (action: RemoteBotManage, done: string, keep = false) => { setBusy(true); const ok = await manage(action, done); setBusy(false); read(keep); return ok; };
  const approveSkill = async (routineId: string, skill: RemoteSkill) => { setBusy(true); const ok = await approve({ action: 'skill-approve', botId, routineId, skill }, `${skill.name.trim()} is saved as one of ${bot?.name ?? 'the bot'}’s skills.`); setBusy(false); read(true); return ok; };
  if (error && !bot) return <section><button type="button" className="small" onClick={onBack}>Back to Bots</button><p className="error" role="alert">{error}</p></section>;
  if (!bot || !form) return <p className="dim">Loading…</p>;
  const set = (next: Partial<SettingsForm>) => setForm({ ...form, ...next });
  const save = async (confirmed: boolean) => { const change = settingsChange(bot, form, confirmed); if (change && 'problem' in change) { setProblem(change.problem); return; } setProblem(''); if (!change) { setProblem('Nothing has changed.'); return; } if (!confirmed && raisesToFull(bot, form)) { setAsking(true); return; } setAsking(false); await act(change, `${bot.name}’s settings are saved.`); };
  const level = (value: RemoteLevel) => PERMISSION_NAMES[value];
  const edit = editing; const editingRoutine = edit?.id ? bot.routines.find((routine) => routine.id === edit.id) : undefined;
  return <section className="bot-settings" aria-label={`${bot.name} settings`}>
    <div className="row"><button type="button" className="small" onClick={onBack}>Back to Bots</button></div>
    <h2>{bot.name} · settings</h2>
    {!canRun && <p className="dim setting-locked">{locked}</p>}
    <fieldset disabled={!canRun || busy} className="bot-form">
      <label className="field">Name<input value={form.name} maxLength={80} onChange={(event) => set({ name: event.target.value })} /></label>
      <label className="field">Role or title<input value={form.title} maxLength={120} onChange={(event) => set({ title: event.target.value })} /></label>
      <label className="field">Agent<select value={form.engine} onChange={(event) => set({ engine: event.target.value as SettingsForm['engine'], model: '', effort: '' })}>
        {bot.engine === 'custom' && <option value="custom">{bot.agent}</option>}<option value="claude">Claude Code</option><option value="codex">Codex</option><option value="gemini">Gemini CLI</option></select></label>
      <BotModelPicker key={form.engine} models={form.engine === bot.engine ? bot.models : undefined} value={form.model} change={model => set({ model, effort: effortChoices(form.engine, form.engine === bot.engine ? bot.models ?? [] : [], model, bot.defaults).includes(form.effort) ? form.effort : '' })} />
      {(form.engine === 'claude' || form.engine === 'codex') && <EffortField bot engine={form.engine} model={form.model} models={form.engine === bot.engine ? bot.models ?? [] : []} defaults={form.engine === bot.engine ? bot.defaults : undefined} value={form.effort} change={effort => set({ effort })} />}
      <label className="field">What it may do in its chat<select value={form.permissions} onChange={(event) => set({ permissions: event.target.value as RemoteLevel })}>{LEVELS.map((value) => <option key={value} value={value}>{level(value)}</option>)}</select></label>
      <label className="field">What its routines may do<select value={form.routineLevel} onChange={(event) => set({ routineLevel: event.target.value as RemoteLevel })}>{LEVELS.map((value) => <option key={value} value={value}>{level(value)}</option>)}</select></label>
      <small className="meta">Routines never get more than the bot itself. {FULL_NOTE}</small>
      <label className="field">Runs a day, at most<input inputMode="numeric" value={form.runsPerDay} onChange={(event) => set({ runsPerDay: event.target.value })} /></label>
      <label className="field">Minutes a run, at most<input inputMode="numeric" value={form.minutesPerRun} onChange={(event) => set({ minutesPerRun: event.target.value })} /></label>
      <label className="field">Instructions<textarea rows={6} value={form.instructions} maxLength={20000} onChange={(event) => set({ instructions: event.target.value })} /></label>
      <label className="field">Facts it should know, one on each line<textarea rows={4} value={form.facts} onChange={(event) => set({ facts: event.target.value })} /></label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {asking ? <Confirm text={`Give ${bot.name} Full access? ${FULL_NOTE}`} yes="Yes, give Full access" no="Keep it as it was" onYes={() => void save(true)} onNo={() => { setAsking(false); setForm({ ...form, permissions: bot.permissions, routineLevel: bot.routineLevel }); }} />
        : <div className="row"><button type="button" className="primary small" onClick={() => void save(false)}>Save settings</button><button type="button" className="small" onClick={() => { setForm(settingsFormOf(bot)); setProblem(''); setAsking(false); }}>Undo my edits</button></div>}
    </fieldset>
    <h3>Skills</h3>
    <SkillList skills={bot.skills} canRun={canRun} busy={busy} removing={removingSkill} setRemoving={setRemovingSkill} onEdit={(skill) => { setProblem(''); setSkillForm({ replaces: skill.name, skill }); }} onRemove={(skill) => { setRemovingSkill(null); void act({ action: 'skill-remove', botId, name: skill.name }, `${skill.name} was removed.`, true); }} />
    {canRun && !skillForm && bot.skills.length < MAX_BOT_SKILLS && <button type="button" className="small" disabled={busy} onClick={() => { setProblem(''); setSkillForm({ skill: { name: '', description: '', instructions: '' } }); }}>Add a skill</button>}
    {skillForm && <div className="phone-card" role="group" aria-label="Skill"><h3>{skillForm.offer ? 'Review the offered skill' : skillForm.replaces !== undefined ? `Edit ${skillForm.replaces}` : 'New skill'}</h3>
      <SkillEditor skill={skillForm.skill} set={(next) => setSkillForm({ ...skillForm, skill: next })} />
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="row"><button type="button" className="primary small" disabled={busy} onClick={() => {
        if (skillForm.offer) { const found = skillProblem(skillForm.skill, []); if (found) { setProblem(found); return; } setProblem(''); void approveSkill(skillForm.offer, skillForm.skill).then((ok) => { if (ok) setSkillForm(null); }); return; }
        const request = skillManage(botId, skillForm.replaces, skillForm.skill, bot.skills); if ('problem' in request) { setProblem(request.problem); return; } setProblem('');
        void act(request, `${skillForm.skill.name.trim()} is saved.`, true).then((ok) => { if (ok) setSkillForm(null); }); }}>{skillForm.offer ? 'Approve skill' : 'Save skill'}</button><button type="button" className="small" onClick={() => { setSkillForm(null); setProblem(''); }}>Cancel</button></div></div>}
    <OfferedSkills offered={bot.offered ?? []} canRun={canRun} busy={busy} locked={locked} onApprove={(offer) => void approveSkill(offer.routineId, offer.skill)} onEdit={(offer) => { setProblem(''); setSkillForm({ offer: offer.routineId, skill: offer.skill }); }} />
    <h3>Learning</h3>
    <p className="meta">{bot.learning ? `${bot.name} learns from its runs: lessons wait for you to approve them.` : `${bot.name} does not learn from its runs.`}</p>
    {canRun && <button type="button" className="small" disabled={busy} onClick={() => void act({ action: 'learning', botId, on: !bot.learning }, bot.learning ? `${bot.name} no longer learns from its runs.` : `${bot.name} now learns from its runs.`, true)}>{bot.learning ? 'Turn learning off' : 'Turn learning on'}</button>}
    <h3>Routines</h3>
    {bot.routines.length ? <ul className="plain bot-routines">{bot.routines.map((routine) => <li key={routine.id} className="phone-card">
      <div className="row"><strong>{routine.name}</strong><span className="dim">{routine.paused ? 'Off' : 'On'}</span></div>
      <p className="meta">{triggerWords(routine)} · {TARGET_WORDS[routine.target]} · Tell me: {NOTIFY_WORDS[routine.notify]}</p>
      <p className="meta room-result">{routine.instruction}</p>
      {routine.trigger.kind === 'webhook' && <p className="meta">A webhook routine is changed on the computer: its secret never leaves it. You can turn it off or delete it here.</p>}
      {deleting === routine.id ? <Confirm text={`Delete ${routine.name}? You can undo this for a few seconds.`} yes="Delete" no="Keep it" onYes={() => { setDeleting(null); void act({ action: 'routine-delete', botId, routineId: routine.id }, `${routine.name} deleted.`, true); }} onNo={() => setDeleting(null)} />
        : <div className="row">
          {canRun && routine.trigger.kind !== 'webhook' && <button type="button" className="small" onClick={() => setEditing({ id: routine.id, form: routineFormOf(routine) })}>Edit</button>}
          {canRun && <button type="button" className="small" disabled={busy || routine.secretLost === true} onClick={() => void act({ action: 'routine-pause', botId, routineId: routine.id, paused: !routine.paused }, routine.paused ? `${routine.name} is on again.` : `${routine.name} is off.`, true)}>{routine.paused ? 'Turn on' : 'Turn off'}</button>}
          {canRun && <button type="button" className="small" onClick={() => setDeleting(routine.id)}>Delete</button>}
          <button type="button" className="small" aria-expanded={showing === routine.id} onClick={() => setShowing(showing === routine.id ? null : routine.id)}>Runs</button></div>}
      {showing === routine.id && <RunList runs={runs} routine={routine} canRun={canRun} paused={routine.paused} onAgain={() => onRun(routine.id)} />}
    </li>)}</ul> : <p className="meta">No routines yet.</p>}
    {canRun && !edit && bot.routines.length < MAX_ROUTINES && <button type="button" className="small" onClick={() => setEditing({ form: routineFormOf(undefined) })}>Add a routine</button>}
    {canRun && <p className="meta">A webhook routine is made on the computer: it shows its secret once, and that never goes to a phone.</p>}
    {edit && <div className="phone-card"><h3>{editingRoutine ? `Edit ${editingRoutine.name}` : 'New routine'}</h3>
      <RoutineEditor form={edit.form} set={(next) => setEditing({ ...edit, form: next })} engine={bot.engine} />
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="row"><button type="button" className="primary small" disabled={busy} onClick={() => { const request = routineManage(botId, edit.id, edit.form, bot.engine); if ('problem' in request) { setProblem(request.problem); return; } setProblem(''); void act(request, `${edit.form.name.trim()} is saved.`, true).then((ok) => { if (ok) setEditing(null); }); }}>Save routine</button><button type="button" className="small" onClick={() => { setEditing(null); setProblem(''); }}>Cancel</button></div></div>}
  </section>;
}

/** Add a bot to a team: by role (a name, an agent), or as a copy of one of the team's bots, which brings its job, skills, levels and approved lessons. */
export function AddBotForm({ team, bots, hasLead, manage, close }: { team: { key: string; name: string }; bots: Pick<RemoteBots['bots'][number], 'id' | 'name'>[]; hasLead: boolean; manage: Manage; close: () => void }) {
  const [name, setName] = useState(''); const [role, setRole] = useState<string>(rolesOffered(hasLead).find((item) => item.id === 'teammate')?.id ?? 'teammate'); const [copy, setCopy] = useState(''); const [engine, setEngine] = useState<'' | 'claude' | 'codex' | 'gemini'>('');
  const offered = rolesOffered(hasLead); const [asking, setAsking] = useState(false);
  const add = (confirmed: boolean) => void manage({ action: 'bot-add', team: team.key, name: name.trim(), ...(copy ? { copyOf: copy, ...(confirmed ? { confirmFull: true as const } : {}) } : { role }), ...(engine ? { engine } : {}) }, `${name.trim()} joined ${team.name}.`).then((ok) => { if (ok) close(); });
  return <div className="phone-card add-bot" role="group" aria-label={`Add a bot to ${team.name}`}><strong>Add a bot to {team.name}</strong>
    <label className="field">Name<input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
    <label className="field">As<select value={copy ? `copy:${copy}` : role} onChange={(event) => { const value = event.target.value; if (value.startsWith('copy:')) setCopy(value.slice(5)); else { setCopy(''); setRole(value); } }}>
      {offered.map((item) => <option key={item.id} value={item.id}>{item.name}: {item.what}</option>)}{bots.map((bot) => <option key={bot.id} value={`copy:${bot.id}`}>A copy of {bot.name}</option>)}</select></label>
    <label className="field">Agent<select value={engine} onChange={(event) => setEngine(event.target.value as typeof engine)}><option value="">{copy ? 'The same as the one it copies' : 'The role’s usual agent'}</option><option value="claude">Claude Code</option><option value="codex">Codex</option><option value="gemini">Gemini CLI</option></select></label>
    {asking ? <Confirm text={COPY_NOTE} yes="Yes, make the copy" no="Not now" onYes={() => { setAsking(false); add(true); }} onNo={() => setAsking(false)} />
      : <div className="row"><button type="button" className="primary small" disabled={!name.trim()} onClick={() => copy ? setAsking(true) : add(false)}>Add</button><button type="button" className="small" onClick={close}>Cancel</button></div>}</div>;
}

/** A team for a project: the folder only from the computer's own list (GET /api/projects), never a path typed here. */
export function AddTeamForm({ teams, manage, close }: { teams: RemoteBots['teams']; manage: Manage; close: () => void }) {
  const [projects, setProjects] = useState<RemoteProject[] | null>(null); const [error, setError] = useState(''); const [directory, setDirectory] = useState(''); const [start, setStart] = useState('lead'); const [asking, setAsking] = useState(false);
  useEffect(() => { api('/api/projects').then((response) => response.json() as Promise<{ projects: RemoteProject[] }>).then((answer) => { const offered = answer.projects.filter((project) => !project.ofAnother); setProjects(offered); setDirectory(offered[0]?.directory ?? ''); }).catch((reason) => setError((reason as Error).message)); }, []);
  const like = teams?.filter((team) => !team.own) ?? [];
  const chosen = projects?.find((project) => project.directory === directory);
  const addTeam = (confirmed: boolean) => void manage({ action: 'team-add', directory, start: start.startsWith('like:') ? { like: start.slice(5) } : start as 'lead' | 'empty', ...(confirmed ? { confirmFull: true as const } : {}) }, `A team for ${chosen?.name ?? 'the project'} was added.`).then((ok) => { if (ok) close(); });
  return <div className="phone-card add-team" role="group" aria-label="Add a team"><strong>Add a team for a project</strong>
    {error && <p className="error" role="alert">{error}</p>}{!projects && !error && <p className="dim">Loading…</p>}
    {projects && !projects.length && <p className="dim">The computer lists no project to add a team for. Open one in Trace there first.</p>}
    {projects && projects.length > 0 && <>
      <label className="field">Project<select value={directory} onChange={(event) => setDirectory(event.target.value)}>{projects.map((project) => <option key={project.directory} value={project.directory}>{project.name}{project.open ? ' (open)' : ''}</option>)}</select></label>
      <label className="field">Begin with<select value={start} onChange={(event) => setStart(event.target.value)}><option value="lead">A team lead</option><option value="empty">Nobody</option>{like.map((team) => <option key={team.key} value={`like:${team.key}`}>The same roles as {team.name}</option>)}</select></label>
      {asking ? <Confirm text={COPY_NOTE} yes="Yes, make the copies" no="Not now" onYes={() => { setAsking(false); addTeam(true); }} onNo={() => setAsking(false)} />
        : <div className="row"><button type="button" className="primary small" disabled={!directory} onClick={() => start.startsWith('like:') ? setAsking(true) : addTeam(false)}>Add the team</button><button type="button" className="small" onClick={close}>Cancel</button></div>}</>}
    {!projects && error && <div className="row"><button type="button" className="small" onClick={close}>Close</button></div>}</div>;
}

/** Quiet hours for bots' alerts (a bots setting): one quiet time a day, in a time zone, or none. */
export function QuietHoursForm({ quiet, manage }: { quiet: RemoteBots['quiet']; manage: Manage }) {
  const [from, setFrom] = useState(quiet?.from ?? '22:00'); const [to, setTo] = useState(quiet?.to ?? '07:00'); const [zone, setZone] = useState(quiet?.timezone ?? localZone()); const [problem, setProblem] = useState('');
  return <section className="bot-quiet" aria-label="Quiet hours"><h3>Quiet hours</h3>
    <p className="meta">{quiet ? `Bots stay quiet from ${quiet.from} to ${quiet.to} (${quiet.timezone}); a failure or an approval still waits for you.` : 'Bots may tell you at any hour.'}</p>
    <div className="row"><label className="field">From<input type="time" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="field">To<input type="time" value={to} onChange={(event) => setTo(event.target.value)} /></label></div>
    <label className="field">Time zone<input value={zone} onChange={(event) => setZone(event.target.value)} /></label>
    {problem && <p className="error" role="alert">{problem}</p>}
    <div className="row"><button type="button" className="small" onClick={() => { if (!validZone(zone.trim())) { setProblem('Choose a time zone such as Europe/London.'); return; } if (!from || !to) { setProblem('Choose both times.'); return; } setProblem(''); void manage({ action: 'quiet-hours', quiet: { from, to, timezone: zone.trim() } }, `Quiet hours are ${from} to ${to}.`); }}>Save quiet hours</button>
      {quiet && <button type="button" className="small" onClick={() => void manage({ action: 'quiet-hours', quiet: null }, 'Quiet hours are off.')}>Turn off</button>}</div></section>;
}
/** What a team's heading adds for a phone that may change bots: add a bot, choose the lead, remove the team (asked first, with Undo). */
export function TeamTools({ team, bots, manage, adding, setAdding }: { team: { key: string; name: string; lead: string | null }; bots: Pick<RemoteBots['bots'][number], 'id' | 'name'>[]; manage: Manage; adding: boolean; setAdding: (on: boolean) => void }) {
  const [removing, setRemoving] = useState(false);
  return <div className="team-tools">
    {adding ? <AddBotForm team={team} bots={bots} hasLead={team.lead !== null} manage={manage} close={() => setAdding(false)} />
      : <div className="row"><button type="button" className="small" onClick={() => setAdding(true)}>Add a bot</button>
        {bots.length > 0 && <label className="field inline">Lead<select aria-label={`Who leads ${team.name}`} value={team.lead ?? ''} onChange={(event) => void manage({ action: 'team-lead', team: team.key, botId: event.target.value || null }, event.target.value ? `${bots.find((bot) => bot.id === event.target.value)?.name ?? 'The bot'} leads ${team.name}.` : `${team.name} has no lead.`)}><option value="">Nobody</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</select></label>}
        <button type="button" className="small" onClick={() => setRemoving(true)}>Remove the team</button></div>}
    {removing && <Confirm text={`Remove the ${team.name} team? Its bots, their chats and their routines go with it. You can undo this for a few seconds.`} yes="Remove the team" no="Keep it" onYes={() => { setRemoving(false); void manage({ action: 'team-remove', team: team.key }, `The ${team.name} team was removed.`); }} onNo={() => setRemoving(false)} />}
  </div>;
}
/** A bot's Settings, and its Remove (asked first, with Undo). */
export function BotTools({ bot, canRun, manage, openSettings }: { bot: Pick<RemoteBots['bots'][number], 'id' | 'name'>; canRun: boolean; manage: Manage; openSettings: () => void }) {
  const [removing, setRemoving] = useState(false);
  return removing ? <Confirm text={`Remove ${bot.name}? Its chat and its routines go with it. You can undo this for a few seconds.`} yes="Remove" no="Keep it" onYes={() => { setRemoving(false); void manage({ action: 'bot-remove', botId: bot.id }, `${bot.name} was removed.`); }} onNo={() => setRemoving(false)} />
    : <div className="row"><button type="button" className="small" aria-label={`${bot.name} settings`} onClick={openSettings}>Settings</button>{canRun && <button type="button" className="small" aria-label={`Remove ${bot.name}`} onClick={() => setRemoving(true)}>Remove</button>}</div>;
}
