import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { FolderOpen, MessageSquare, Play, Plug, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { BOT_COLORS, BOT_HOOK_PORT, botColorName, botHasChat, botTone, GITHUB_EVENT_NAMES, GITHUB_EVENTS, routineTargets, type BotCost, type BotData, type BotEngine, type RoutineTarget, type BotInput, type BotLevel, type BotRun, type BotView, type GitHubEvent, type Routine, type RoutineInput, type BotSkill } from '../../shared/bots';
import { learnedParts, type BotLearningView, type LearnedItem } from '../../shared/bot-learning';
import { cronOf, describeCron, localZone, nextCron, parseCron, pickOf, validZone, zoneChoices, zoneCity, zoneLabel, type CronPick } from '../../shared/cron';
import { ConfirmStep } from './ConfirmStep';
import { ForDevelopers } from './HowThisWorks';
import { LearnedFolded } from './LearnedFolded';
import { AppPicker, BotAccountField, BotAgentField, BotModelField, SkillPicker } from './BotPickers';
import { commandList, commandWords, readsBoard, routineAllowance } from '../../shared/bot-templates';
import { DEFAULT_NOTIFY, NOTIFY_POLICIES, NOTIFY_WORDS, type NotifyPolicy } from '../../shared/bot-notify';
import { CHANNEL_ROUTINE } from '../../shared/bot-channel';
import { HANDOFF_ROUTINE, type HandoffSettings } from '../../shared/bot-handoff';
import { approvalWait, BotChannelsField, BotDiscordField, BotHandoffField, BotSendField, type HookValue } from './BotLinks';
import { APPROVAL_MINUTES, type DiscordBotSettings, type DiscordView } from '../../shared/bot-discord';
import { openSettings } from '../state/settings-section';
import type { WebhookInput, WebhookView } from '../../shared/bot-webhook';

/**
 * The Bots page's sheets and their words (docs/bots.md, section 6): a bot's settings, a routine, its runs and a skill
 * offered, each in a side sheet (BotSheet). The page itself, a team for each project, is bots/BotsPage.tsx.
 */

/** A bot's levels in words, as its settings and the page's About say them. */
export const LEVELS: Record<BotLevel, string> = { ask: 'Ask', edits: 'Allow edits', full: 'Full access' };
const ORDER: Record<BotLevel, number> = { ask: 0, edits: 1, full: 2 };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** A time as the person's computer says it: its own zone, never UTC. */
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const zones = (() => { try { return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { return []; } })();
export const RESULT: Record<BotRun['result'], string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Not sent (chat busy)', limited: 'Rate limited' };
/** Each result's badge tone (docs/design/midnight/README.md, section 2): green only for a run that did its work. */
export const RESULT_TONE: Record<BotRun['result'], string> = { queued: 'neutral', running: 'accent', done: 'success', failed: 'danger', skipped: 'neutral', missed: 'warning', held: 'warning', limited: 'limit' };
export const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const;
const WHERE: Record<RoutineTarget, string> = { chat: 'In the bot’s chat', fresh: 'On its own, then reports in the chat', task: 'As a task in a new channel (on the Tasks board)' };
export const WHERE_SHORT: Record<RoutineTarget, string> = { chat: 'in its chat', fresh: 'runs on its own', task: 'as a task in a new channel' };
/** What each "Tell me" choice tells, on the phone (with its alerts on) and as a desktop notification (docs/bots.md, section 14). */
const TELL: Record<NotifyPolicy, string> = { important: 'On your phone and this computer when a run flags something for you, fails, is blocked or had an approval declined.', always: 'Each run’s summary, and anything important, on your phone and this computer.', never: 'Nothing: its runs are only on this page.' };

/** A routine's trigger in words: its schedule (with its zone, unless it is `local`, this computer's), its repositories and events, or its webhook. */
export function triggerWords(routine: Pick<Routine, 'trigger'>, local?: string): string {
  const trigger = routine.trigger;
  if (trigger.kind === 'schedule') return `${describeCron(trigger.cron)}${trigger.timezone === local ? '' : ` (${zoneCity(trigger.timezone)} time)`}`;
  if (trigger.kind === 'github') return `GitHub ${trigger.repos.join(', ')}: ${trigger.events.map((event) => GITHUB_EVENT_NAMES[event].toLowerCase()).join('; ')}`;
  return WEBHOOK_WORDS;
}
/** A webhook routine in words: what starts it first, the technical name after. */
export const WEBHOOK_WORDS = 'When another program asks (webhook)';
/** The bot's picture: its image, or its initial on its colour. */
export function BotAvatar({ bot, size = 36 }: { bot: Pick<BotView, 'name' | 'avatar'>; size?: number }) {
  const style = { width: size, height: size };
  return bot.avatar.kind === 'image' ? <img className="bot-avatar" style={style} src={bot.avatar.data} alt="" /> : <span className={`bot-avatar ${botTone(bot.avatar.color)}`} style={style} aria-hidden="true">{bot.name.trim().charAt(0).toUpperCase() || '?'}</span>;
}

/**
 * A side sheet over the Bots page (the bot's settings, a routine, its runs, New bot): a modal <dialog>, so it opens where
 * the person is, whatever the page's scroll, and keeps focus inside. Its heading takes focus; Escape closes it (not while
 * it saves); closing gives focus back to the button that opened it.
 */
export function BotSheet({ onClose, busy = false, children }: { onClose: () => void; busy?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null); const gone = useRef(false); const title = useId();
  useEffect(() => {
    const dialog = ref.current; if (!dialog) return; const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal(); dialog.querySelector<HTMLElement>('.bot-sheet-head h2')?.focus();
    return () => { gone.current = true; if (dialog.open) dialog.close(); if (opener?.isConnected) opener.focus(); };
  }, []);
  return <dialog ref={ref} className="bot-sheet" aria-labelledby={title} onCancel={(event) => cancelSheet(event, busy, onClose)} onClose={() => closedSheet(gone.current, onClose)}><SheetTitle.Provider value={title}>{children}</SheetTitle.Provider></dialog>;
}
/** The id of the open sheet's heading, which names its dialog (a screen reader says "Settings · Ops, dialog"). */
const SheetTitle = createContext<string | undefined>(undefined);
/** Escape on a sheet: it stays while it is busy (saving, creating a bot), so what is under way is not hidden. */
export function cancelSheet(event: { preventDefault: () => void }, busy: boolean, onClose: () => void) { event.preventDefault(); if (!busy) onClose(); }
/**
 * The dialog closed by itself (the browser can close a modal dialog without Escape): the page forgets the sheet too, so
 * it does not stay open in the page's state, unseen. Not when the sheet's own going closed it (`gone`).
 */
export function closedSheet(gone: boolean, onClose: () => void) { if (!gone) onClose(); }
/** Text that appears after an action (a secret shown once, an error) is scrolled to once, as it appears, wherever the page was (a ref callback, the same on every draw). */
export function reveal(node: HTMLElement | null) { node?.scrollIntoView({ block: 'nearest' }); }
/**
 * A New bot wizard's warning (or error) that arrived after the wizard was gone (the page left while it created): the
 * Bots page shows it, now or when it next opens, so it is not lost.
 */
export const useLostBotWarning = create<{ text: string | null }>(() => ({ text: null }));
/** A sheet's heading: the bot's picture when it is about one bot, the title ("Morning check · Ops"), and Close. */
export function SheetHead({ title, bot, onClose }: { title: string; bot?: Pick<BotView, 'name' | 'avatar'>; onClose?: () => void }) {
  const id = useContext(SheetTitle);
  return <header className="bot-sheet-head">{bot && <BotAvatar bot={bot} size={28} />}<h2 id={id} tabIndex={-1} autoFocus>{title}</h2>
    {onClose && <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>}</header>;
}
/** A part of a long form: a heading and its fields. `more` folds it (closed unless `open`), with a word on where it stands. */
function Section({ title, more, open = false, state, children }: { title: string; more?: boolean; open?: boolean; state?: string; children: ReactNode }) {
  // Open as it was when the form opened, then as the person leaves it: clearing a field does not fold it away under them.
  const [shown, setShown] = useState(open);
  if (!more) return <section className="bot-section" aria-label={title}><h3>{title}</h3>{children}</section>;
  return <details className="bot-section bot-more" open={shown} onToggle={(event) => setShown(event.currentTarget.open)}><summary><h3>{title}</h3>{state && <small>{state}</small>}</summary><div className="bot-more-body">{children}</div></details>;
}
/** A typed number as a whole one within its range; an emptied field is its least. */
export const within = (min: number, max: number, value: number) => Math.min(max, Math.max(min, Math.round(value) || min));
/** A number field kept within its range once the person leaves it (typing "1" on the way to "12" is not cut short). */
function NumberField({ label, aria, min, max, value, onChange }: { label: string; aria: string; min: number; max: number; value: number; onChange: (value: number) => void }) {
  return <label className="ui-field bot-number">{label}<input type="number" aria-label={aria} min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} onBlur={() => onChange(within(min, max, value))} /><small className="ui-hint">{min} to {max}</small></label>;
}

type BotForm = BotInput & { factsText: string;
  /** "Use my Claude.ai connectors and plugins too" (bots-extra.json, docs/bots.md section 15), and what it was when opened (sent only when changed). */ outside?: boolean; outsideWas?: boolean;
  /** A Claude Code bot's account profile ('' the default login), and what it was when opened (sent only when changed). */ profile?: string; profileWas?: string;
  /** Which bots may hand it work (bots-extra.json, docs/bots.md section 16), and what it was when opened, as JSON (sent only when changed). */ handoff?: HandoffSettings | null; handoffWas?: string;
  /** Whether agents in its project's channels may message it (bots-extra.json, docs/bots.md section 26), and what it was when opened (sent only when changed). */ channels?: boolean; channelsWas?: boolean;
  /** Whether it may change files for them, in its own copy of the project, and what it was when opened (sent only when changed). `teamDirectory`: it works in a copy (BotView), said of `folderWas`, the folder when opened. */ channelEdits?: boolean; channelEditsWas?: boolean; teamDirectory?: string; copyNote?: string; folderWas?: string;
  /** Post to Discord (bots-extra.json, docs/bots.md section 18), and what it was when opened, as JSON (sent only when changed). */ discord?: DiscordBotSettings | null; discordWas?: string } & HookForm;
/** A web address results also go to (docs/bots.md, section 17), and what it was when opened, as JSON (sent only when changed). */
type HookForm = { webhook?: HookValue | null; webhookWas?: string };
/** The address's change for a save, or nothing when it is as it was (an empty address is none). */
const hookChange = (form: HookForm): { webhook?: WebhookInput | null } => {
  const value = form.webhook ?? null; const was = form.webhookWas ?? 'null'; if (JSON.stringify(value) === was) return {};
  // A new address goes as written; none written keeps the saved one (only its choices change); nothing at all is none.
  const webhook = !value ? null : value.url.trim() ? { url: value.url.trim(), send: value.send, local: value.local } : value.shown ? { send: value.send, local: value.local } : null;
  return webhook === null && was === 'null' ? {} : { webhook };
};
const hookOf = (hook: WebhookView | undefined): { webhook: HookValue | null; webhookWas: string } => { const webhook = hook ? { url: '', send: hook.send, local: hook.local, shown: hook.shown } : null; return { webhook, webhookWas: JSON.stringify(webhook) }; };
/** Whether the form's address is the one saved (a test and a new secret go to that one). */
const hookSaved = (form: HookForm & { id?: string }) => Boolean(form.id && form.webhook?.shown && !form.webhook.url.trim() && JSON.stringify(form.webhook) === form.webhookWas);
export const NEW_BOT = (): BotForm => ({ name: '', title: '', avatar: { kind: 'initial', color: BOT_COLORS[0] }, engine: { engine: 'claude', model: '' }, folder: { kind: 'own' }, instructions: '', facts: [], factsText: '', skills: [], apps: [], permissions: 'ask', routineLevel: 'ask', budgets: { runsPerDay: 24, minutesPerRun: 30 } });
type RoutineForm = { id?: string; name: string; instruction: string; kind: 'schedule' | 'github' | 'webhook'; pick: CronPick | null; cron: string; timezone: string; repos: string; events: GitHubEvent[]; target: RoutineTarget; paused: boolean;
  /** Its "Tell me" choice (bots-extra.json, docs/bots.md section 14), and the one it had when opened (sent only when changed). */ notify: NotifyPolicy; notifyWas?: NotifyPolicy;
  /** It had a template's read-only commands when opened (shared/bot-templates.ts `routineAllowance`). */ allowed?: boolean } & HookForm;
export const NEW_ROUTINE = (): RoutineForm => ({ name: '', instruction: '', kind: 'schedule', pick: { kind: 'weekdays', time: '08:00' }, cron: '0 8 * * 1-5', timezone: localZone(), repos: '', events: ['checks-failed'], target: 'chat', paused: false, notify: DEFAULT_NOTIFY });
/** A saved bot as its settings form: only the settings, with what each extra choice was when opened. */
export const botForm = (view: BotView): BotForm => { const handoff: HandoffSettings | null = view.handoff ? { acceptsFrom: view.handoff.acceptsFrom, instruction: view.handoff.instruction, target: view.handoff.target, paused: view.handoff.paused, ...(view.handoff.acceptsOutside ? { acceptsOutside: true } : {}) } : null;
  const discord = discordOf(view.discord);
  return { ...view, factsText: view.facts.join('\n'), outside: view.outside === true, outsideWas: view.outside === true, profile: view.profile ?? '', profileWas: view.profile ?? '', handoff, handoffWas: JSON.stringify(handoff), channels: view.channels === true, channelsWas: view.channels === true, channelEdits: view.channelEdits === true, channelEditsWas: view.channelEdits === true, folderWas: JSON.stringify(view.folder), discord, discordWas: JSON.stringify(discord), ...hookOf(view.webhook) }; };
/** Whether the bot's folder is a copy of its project; null while only a save can tell (a new bot, or another folder chosen since). */
export const copyOf = (form: BotForm): boolean | null => form.folderWas === JSON.stringify(form.folder) ? form.teamDirectory !== undefined : null;
/** A bot's Discord choices as its form holds them: only the ones that are on, or null when it does not post. */
/** Only what differs from the default, as the host keeps it: so a form opened and saved unchanged sends nothing. */
const discordOf = (value: (DiscordBotSettings & { on?: boolean }) | null | undefined): DiscordBotSettings | null => value && value.on !== false ? { ...(value.full ? { full: true } : {}), ...(value.handoffs ? { handoffs: true } : {}), ...(value.talk === false ? { talk: false } : {}), ...(value.level === 'edits' ? { level: 'edits' as const } : {}), ...(value.minutes !== undefined && approvalWait(value.minutes) !== APPROVAL_MINUTES ? { minutes: approvalWait(value.minutes) } : {}), ...(value.live === false ? { live: false } : {}) } : null;
export const routineForm = (routine: Routine, notify: NotifyPolicy = DEFAULT_NOTIFY, hook?: WebhookView): RoutineForm => ({ ...NEW_ROUTINE(), ...hookOf(hook), notify, notifyWas: notify, id: routine.id, name: routine.name, instruction: routine.instruction, kind: routine.trigger.kind, target: routine.target, paused: routine.paused, allowed: routineAllowance(routine).length > 0,
  ...(routine.trigger.kind === 'schedule' ? { cron: routine.trigger.cron, timezone: routine.trigger.timezone, pick: pickOf(routine.trigger.cron) } : {}),
  ...(routine.trigger.kind === 'github' ? { repos: routine.trigger.repos.join(', '), events: routine.trigger.events } : {}) });
/**
 * A schedule choice with its typed numbers in range: the day and the minute are kept as typed until the person leaves
 * the field (so 1 can become 12), and the schedule shown and saved is always one that exists.
 */
const settled = (pick: CronPick): CronPick => pick.kind === 'monthly' ? { ...pick, day: within(1, 31, pick.day) } : pick.kind === 'hourly' ? { ...pick, minute: within(0, 59, pick.minute) } : pick;
const pickCron = (pick: CronPick) => cronOf(settled(pick));
const routineInput = (form: RoutineForm): RoutineInput => ({ ...(form.id ? { id: form.id } : {}), name: form.name, instruction: form.instruction, target: form.target, paused: form.paused,
  trigger: form.kind === 'schedule' ? { kind: 'schedule', cron: form.pick ? pickCron(form.pick) : form.cron.trim(), timezone: form.timezone.trim() } : form.kind === 'github' ? { kind: 'github', repos: form.repos.split(/[\s,]+/).filter(Boolean), events: form.events } : { kind: 'webhook' } });

/**
 * A bot's save: only the fields a bot is saved with (one opened from the roster also carries its routines, state and next
 * run), and each choice kept in bots-extra.json only when it changed (docs/bots.md, sections 15 and 16).
 */
export const botSave = (form: BotForm) => {
  const { id, name, title, avatar, engine, folder, instructions, skills, apps, permissions, routineLevel, budgets, factsText, outside = false, outsideWas = false, profile = '', profileWas = '', handoff = null, handoffWas = 'null', channels = false, channelsWas = false, channelEdits = false, channelEditsWas = false, discordWas = 'null' } = form; const discord = discordOf(form.discord);
  return { action: 'bot-save' as const, bot: { ...(id ? { id } : {}), name, title, avatar, engine, folder, instructions, skills, apps, permissions, routineLevel, budgets, facts: factsText.split('\n').map((line) => line.trim()).filter(Boolean) }, ...(outside !== outsideWas ? { outside } : {}), ...(profile !== profileWas ? { profile: profile || null } : {}), ...(JSON.stringify(handoff) !== handoffWas ? { handoff } : {}), ...(channels !== channelsWas ? { channels } : {}), ...(channelEdits !== channelEditsWas ? { channelEdits } : {}), ...(JSON.stringify(discord) !== discordWas ? { discord } : {}), ...hookChange(form) };
};
/**
 * A routine's save: in a place its agent can run it, and its Tell me choice only when it changed (a new routine's only when
 * it is not the default), so bots-extra.json is written only for a real change (docs/bots.md, section 14.5).
 */
export const routineSave = (botId: string, form: RoutineForm, engine: BotEngine['engine']) => ({ action: 'bot-routine-save' as const, botId, routine: routineInput({ ...form, target: routineTargets(engine).includes(form.target) ? form.target : routineTargets(engine)[0] }), ...(form.notify !== (form.notifyWas ?? DEFAULT_NOTIFY) ? { notify: form.notify } : {}), ...hookChange(form) });


/** Whether a "What it learned" choice changed the bot's skills: a learned skill saved, or one undone (the host's `learn`, service.ts). */
export const learnedSkillChange = (action: string, kind?: LearnedItem['kind']) => action === 'bot-skill-save' || (action === 'bot-learning-undo' && kind === 'skill');
/** Why Run now, Run again and Save and run now are off while every bot is paused: said beside them, not only in a tooltip. */
export const PAUSED_ALL_RUN = 'Every bot is paused, so nothing runs now. Resume all on the Bots page to run it.';
/** Beside a paused bot: what Pause does (the owner's decision of 2026-12-15: it stops what the bot was doing and holds everything, Run now and its chat too; docs/bots.md, section 21). */
export const PAUSED_NOTE = 'Paused: what it was doing was stopped, and it does nothing until you resume it. Run now does not run, and messages are not sent to it.';
export const TEAM_PAUSED_NOTE = 'Paused with its team: it does nothing until you resume the team. Run now does not run, and messages are not sent to it.';
/** What to say beside a bot that is paused by its own switch or its team's; '' when it is not, or when every bot is paused (the page says that itself). */
/** Paused, while the background runner has not yet said the run it made stopped (docs/bots.md, section 21.5): not said to be stopped. */
export const PAUSED_STOPPING_NOTE = 'Paused: the run it started while Trace was closed is still being stopped, and it does nothing more until you resume it. Run now does not run, and messages are not sent to it.';
/** Paused while an earlier background runner, which cannot stop one bot's run, lets it finish. */
export const PAUSED_FINISHING_NOTE = 'Paused: the run it started while Trace was closed finishes first, within its time limit, because this background runner cannot stop it. After that it does nothing until you resume it. Run now does not run, and messages are not sent to it.';
export const TEAM_PAUSED_STOPPING_NOTE = 'Paused with its team: the run it started while Trace was closed is still being stopped, and it does nothing more until you resume the team. Run now does not run, and messages are not sent to it.';
export const TEAM_PAUSED_FINISHING_NOTE = 'Paused with its team: the run it started while Trace was closed finishes first, within its time limit, because this background runner cannot stop it. After that it does nothing until you resume the team. Run now does not run, and messages are not sent to it.';
export const pausedNote = (bot: Pick<BotView, 'paused' | 'teamPaused' | 'stopping' | 'finishing'>, pausedAll: boolean) => pausedAll ? '' : bot.paused ? bot.stopping ? PAUSED_STOPPING_NOTE : bot.finishing ? PAUSED_FINISHING_NOTE : PAUSED_NOTE
  : bot.teamPaused ? bot.stopping ? TEAM_PAUSED_STOPPING_NOTE : bot.finishing ? TEAM_PAUSED_FINISHING_NOTE : TEAM_PAUSED_NOTE : '';
/**
 * What N waits for while any is open: a sheet or dialog (the Needs you list is one, `role="dialog"`), a list of choices or a
 * menu. Only a dialog element was checked, so N opened New bot behind the Needs you list or a listbox (1.72 review).
 */
export const BOT_KEY_OVERLAYS = 'dialog[open], [role="dialog"], [role="listbox"], [role="menu"], .needs-you-list';
/** The roster's own key: N opens New bot, from anywhere on the Bots page but a field, a terminal, or while an overlay is open (BOT_KEY_OVERLAYS). */
export function newBotKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>, target: { closest?: (selector: string) => unknown } | null, overlayOpen: boolean): boolean {
  if (event.key.toLowerCase() !== 'n' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented || overlayOpen) return false;
  return !target?.closest?.('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"], dialog');
}
/** Tokens as people read them: 21,400, not 21400. */
export const tokenWords = (count: number) => `${count.toLocaleString('en')} tokens`;
/** What a run used: its tokens, its cost where there is a known price (never as $0.000), and, for a task run or one still going, what that counts. */
export const usageWords = (run: Pick<BotRun, 'usage' | 'where' | 'result'>) => { const usage = run.usage; if (!usage) return '';
  return `${tokenWords(usage.input + usage.output)}${usage.costUsd ? `, ${usage.costUsd < 0.001 ? 'under $0.001' : `$${usage.costUsd.toFixed(3)}`}` : ''}${run.where === 'task' ? ' (its whole channel)' : run.result === 'running' ? ' so far' : ''}`; };
/** The Runs sheet's line: what the bot's work cost (docs/bots.md, section 2), said to be an estimate; an amount of nothing is a word, and work with no price is never $0.00. */
export function costWords({ today, week, unpriced }: BotCost): string {
  if (!week) return unpriced ? 'Estimated cost: not known, as its work has no known price.' : 'No use in the last 7 days.';
  const money = (amount: number) => !amount ? 'nothing' : amount < 0.01 ? 'less than $0.01' : `$${amount.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `Estimated cost: ${money(today)} today, ${money(week)} in the last 7 days, its chat included.${unpriced ? ' Work with no known price is left out.' : ''}`;
}

/**
 * What fired a run, as the person reads it. The host records a late scheduled run's time in UTC ("schedule, catching up
 * 2026-12-07 13:00 UTC"; the record stays as written): here it is said in this computer's own time, as every other time is.
 */
export const firedWords = (trigger: string) => trigger.replace(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/g, (whole, day: string, time: string) => { const at = `${day}T${time}:00.000Z`; return Number.isNaN(Date.parse(at)) ? whole : when(at); });
/** What a run of a Team room request is called wherever runs are listed (Work, Latest work, the runs sheet): it is no routine of the bot's (docs/bots.md, section 23). */
export const ROOM_RUN = 'Team room request';
/** What a run was of: its routine's name, a job another bot handed over, a Team room request, a message from a channel, or a routine since deleted. */
export const runName = (bot: Pick<BotView, 'routines' | 'handoff' | 'roomRoutine' | 'channelRoutine'>, run: Pick<BotRun, 'routineId'>) => bot.routines.find((item) => item.id === run.routineId)?.name ?? (run.routineId === bot.handoff?.routineId ? HANDOFF_ROUTINE : bot.roomRoutine && run.routineId === bot.roomRoutine ? ROOM_RUN : bot.channelRoutine && run.routineId === bot.channelRoutine ? CHANNEL_ROUTINE : 'A deleted routine');
/**
 * A bot's runs, newest first, in its sheet: each with its result as a badge, when and why it ran, Trace's note, its answer,
 * and, for one that failed, was rate limited or was missed, Run again and Open chat. Several routines: a filter by routine.
 */
export function RunsList({ bot, runs, cost, busy, pausedAll, held, error, onClose, onRunAgain, onOpenChat }: { bot: BotView; runs: BotRun[]; /** What its work cost (`bot-cost`); none while it is not known: no line. */ cost?: BotCost; busy: boolean; pausedAll: boolean; /** Why Run again is off for this bot (it or its team is paused); none when it may run. */ held?: string; error?: string; onClose: () => void; onRunAgain: (routineId: string) => void; onOpenChat: () => void }) {
  const [only, setOnly] = useState(''); const shown = only ? runs.filter((run) => run.routineId === only) : runs;
  const name = (run: BotRun) => runName(bot, run);
  return <section className="bot-editor bot-sheet-form" aria-label={`Runs of ${bot.name}`}>
    <SheetHead title={`Runs · ${bot.name}`} bot={bot} onClose={onClose} />
    <div className="bot-sheet-body">
      {cost && <p className="ui-hint">{costWords(cost)}</p>}
      {bot.routines.length > 1 && <label className="ui-field bot-runs-filter">Show<select aria-label="Runs of routine" value={only} onChange={(e) => setOnly(e.target.value)}><option value="">Every routine</option>{bot.routines.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      {!shown.length ? <p className="ui-hint">No runs yet.</p> : <ul className="ui-list bot-runs">{shown.map((run) => { const again = ['failed', 'limited', 'missed'].includes(run.result); const routine = bot.routines.some((item) => item.id === run.routineId); return <li key={run.id} className="ui-row"><span className="ui-row-main">
        <strong className="bot-run-title">{name(run)} <span className={`ui-badge ${RESULT_TONE[run.result]}`}>{RESULT[run.result]}</span></strong>
        <small>{when(run.startedAt ?? run.at)} · {firedWords(run.trigger)}{run.where ? ` · ${run.where === 'runner' ? 'in the background runner' : WHERE_SHORT[run.where]}` : ''}</small>
        {/* A line of its own: at the end of the one above, which is cut where it is too long, it would not be seen. */}
        {run.usage && <small>{usageWords(run)}</small>}
        {run.note && <small className={run.result === 'failed' || run.result === 'limited' ? 'error-message' : 'ui-hint'}>{run.note}</small>}
        {run.summary && <details><summary>Answer</summary><p className="bot-run-summary">{run.summary}</p></details>}
        {again && (routine || botHasChat(bot.engine.engine)) && <span className="bot-pick-actions">
          {routine && <button type="button" className="button secondary small" disabled={busy || pausedAll || Boolean(held)} title={pausedAll ? 'Every bot is paused: resume them to run' : held ? 'It is paused: resume it to run' : undefined} onClick={() => onRunAgain(run.routineId)}><Play aria-hidden="true" />Run again</button>}
          {botHasChat(bot.engine.engine) && <button type="button" className="quiet-button small" onClick={onOpenChat}><MessageSquare aria-hidden="true" />Open chat</button>}</span>}
      </span></li>; })}</ul>}
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
      {(pausedAll || held) && shown.some((run) => ['failed', 'limited', 'missed'].includes(run.result)) && <small className="ui-hint" role="status">{pausedAll ? PAUSED_ALL_RUN : held}</small>}
      <div className="ui-actions"><button type="button" className="button secondary" onClick={onClose}>Close</button></div></footer>
  </section>;
}

const LEARNED_KIND: Record<LearnedItem['kind'], string> = { lesson: 'Lesson', skill: 'Skill' };
/** When an entry was learned, and from which run. */
const learnedAt = (item: LearnedItem) => `${when(item.at)}${item.run ? ` · from the run of ${when(item.run.at)}` : ''}`;
/**
 * "What <bot> learned" (docs/bots.md, section 12): first, whole, what waits for the person (Approve, Review skill, Dismiss),
 * then the lessons and skills in effect, with Undo, and the undone ones, folded (LearnedFolded). Each says the run it came
 * from, its date and kind. The text was screened on the host before it came here.
 */
export function LearnedList({ name, view, busy, onSwitch, onApprove, onDismiss, onUndo, onReview }: { name: string; view: BotLearningView; busy: boolean; onSwitch: (on: boolean) => void; onApprove: (item: LearnedItem) => void; onDismiss: (item: LearnedItem) => void; onUndo: (item: LearnedItem) => void; onReview: (item: LearnedItem) => void }) {
  const { waiting } = learnedParts(view.items);
  return <section className="bot-section bot-learned" aria-label={`What ${name} learned`}>
    <h3>What {name} learned</h3>
    <label className="ui-check"><input type="checkbox" checked={view.on} disabled={busy} onChange={(e) => onSwitch(e.target.checked)} />Learn from runs</label>
    <p className="ui-hint">Each routine run may end with up to 3 lessons, saved as notes in {name}’s memory. Lessons from GitHub, a webhook or a Daily standup wait here for you first. After 3 clean runs of a routine, {name} offers to keep how it does it as a skill. Learning never changes its permissions, folder, apps or routines.</p>
    {!view.items.length && <p className="ui-hint">Nothing learned yet.</p>}
    {waiting.length > 0 && <ul className="ui-list">{waiting.map((item) => { const [status, tone] = item.status === 'offered' ? ['Offered', 'accent'] : ['Waiting for you', 'warning']; return <li key={item.id} className="ui-row">
      <span className="ui-row-main"><strong>{LEARNED_KIND[item.kind]} · {item.routine} <span className={`ui-badge ${tone}`}>{status}</span></strong>
        <small>{learnedAt(item)}</small>
        <p className="bot-run-summary">{item.text}</p></span>
      <span className="scheduled-job-actions">
        {item.status === 'pending' ? <button type="button" className="button secondary small" disabled={busy} onClick={() => onApprove(item)}>Approve</button>
          : <button type="button" className="button secondary small" disabled={busy} onClick={() => onReview(item)}>Review skill</button>}
        <button type="button" className="quiet-button small" disabled={busy} onClick={() => onDismiss(item)}>Dismiss</button>
      </span></li>; })}</ul>}
    {view.items.length > waiting.length && <LearnedFolded items={view.items} from={(item) => `${LEARNED_KIND[item.kind]} · ${item.routine} · ${learnedAt(item)}`} busy={busy} onUndo={onUndo} list="ui-list" row="ui-row" />}
  </section>;
}
/** A skill offered from a routine's clean runs: its full text, to edit before it is saved (docs/bots.md, section 12). */
export function SkillOfferEditor({ name, routine, skill, setSkill, busy, error, onSave, onDismiss, onCancel }: { name: string; routine: string; skill: BotSkill; setSkill: (skill: BotSkill) => void; busy: boolean; error?: string; onSave: () => void; onDismiss: () => void; onCancel: () => void }) {
  return <form className="bot-editor bot-sheet-form" aria-label={`Skill from ${routine}`} onSubmit={(e) => { e.preventDefault(); onSave(); }}>
    <SheetHead title={`Save how ${name} does “${routine}” as a skill?`} onClose={onCancel} />
    <div className="bot-sheet-body">
      <p className="ui-hint">Drafted from the routine’s instruction and what its runs taught. It joins {name}’s skills (part of its instructions) and replaces a skill of the same name; Undo puts back what was there.</p>
      <label className="ui-field">Name<input aria-label="Skill name" required maxLength={80} value={skill.name} onChange={(e) => setSkill({ ...skill, name: e.target.value })} /></label>
      <label className="ui-field">When to use it<input aria-label="Skill use" maxLength={500} value={skill.description} onChange={(e) => setSkill({ ...skill, description: e.target.value })} /></label>
      <label className="ui-field">The skill’s steps and rules<textarea aria-label="Skill text" required rows={8} maxLength={20000} value={skill.instructions} onChange={(e) => setSkill({ ...skill, instructions: e.target.value })} /></label>
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
      {(!skill.name.trim() || !skill.instructions.trim()) && <small className="ui-hint" role="status">{!skill.name.trim() ? 'Give the skill a name.' : 'Write the skill’s steps and rules.'}</small>}
      <div className="ui-actions"><button className="button primary" disabled={busy || !skill.name.trim() || !skill.instructions.trim()}>Save skill</button><button type="button" className="quiet-button" disabled={busy} onClick={onDismiss}>Dismiss</button><button type="button" className="quiet-button" onClick={onCancel}>Cancel</button></div></footer>
  </form>;
}

/** A bot's skills and apps in a few words, beside their folded part: "2 skills, 1 app", or "None". */
export const listWords = (skills: number, apps: number) => [skills && `${skills} ${skills === 1 ? 'skill' : 'skills'}`, apps && `${apps} ${apps === 1 ? 'app' : 'apps'}`].filter(Boolean).join(', ') || 'None';
/** Why a bot cannot be saved yet, in words beside its Save; empty when it can. */
export const botProblem = (form: Pick<BotForm, 'name' | 'folder'>) => !form.name.trim() ? 'Give the bot a name.' : form.folder.kind === 'project' && !form.folder.directory.trim() ? 'Choose its project folder.' : '';
/**
 * A bot's settings (a new bot's too) in sections: who it is; its agent and folder; what it may do; its instructions; its
 * skills and apps. The rest folds under "More" (connectors, a web address, jobs from other bots, Discord), open when set.
 * `children`: what follows in the sheet (What it learned); `remove`: Delete bot, which asks first.
 */
export function BotEditor({ form, setForm, agents, bots = [], busy, error, nameError = '', onSave, onCancel, onTest = () => Promise.resolve(null), onSecret = () => {}, discord, remove, children }: { form: BotForm; setForm: (form: BotForm) => void; agents: { id: string; name: string }[]; /** The bots there are, which may hand it work. */ bots?: { id: string; name: string }[]; busy: boolean; error?: string; /** Why the host refused its name (another bot of its team has it), said under the name. */ nameError?: string; onSave: () => void; onCancel: () => void;
  /** Its saved web address: a test request, and a new secret. */ onTest?: () => Promise<{ ok: boolean; text: string } | null>; onSecret?: () => void;
  /** Discord's state, the bot's channel and Trace's note, and Send a test (docs/bots.md, section 18); none: no Discord field (the wizard). */ discord?: { state?: DiscordView['state']; channel?: string | null; note?: string | null; test: () => Promise<{ ok: boolean; text: string } | null> };
  remove?: { asking: boolean; ask: () => void; keep: () => void; confirm: () => void }; children?: ReactNode }) {
  const [problem, setProblem] = useState(''); const [picking, setPicking] = useState<'skill' | 'app' | null>(null); const file = useRef<HTMLInputElement>(null);
  // Skills and servers are listed for the bot's project too, and Codex lists its models there.
  const directory = form.folder.kind === 'project' && form.folder.directory.trim() || null;
  const picture = (file: File | undefined) => { if (!file) return; if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 96 * 1024) { setProblem('Use a PNG, JPEG or WebP picture of at most 96 KB.'); return; } setProblem(''); const reader = new FileReader(); reader.onload = () => setForm({ ...form, avatar: { kind: 'image', data: String(reader.result) } }); reader.readAsDataURL(file); };
  const level = (key: 'permissions' | 'routineLevel', value: BotLevel) => setForm(key === 'permissions' ? { ...form, permissions: value, routineLevel: ORDER[form.routineLevel] > ORDER[value] ? value : form.routineLevel } : { ...form, routineLevel: value });
  const why = botProblem(form); const claudeOrCodex = form.engine.engine === 'claude' || form.engine.engine === 'codex';
  const handoffOn = Boolean(form.handoff?.acceptsFrom.length); const hookOn = Boolean(form.webhook);
  return <form className="bot-editor bot-sheet-form" onSubmit={(e) => { e.preventDefault(); onSave(); }} aria-label={form.id ? `Settings of ${form.name}` : 'New bot'}>
    <SheetHead title={form.id ? `Settings · ${form.name || 'Bot'}` : 'New bot'} bot={form.id ? form : undefined} onClose={onCancel} />
    <div className="bot-sheet-body">
      <Section title="Who it is">
        <div className="task-form-pair">
          <label className="ui-field">Name<input aria-label="Bot name" required maxLength={80} value={form.name} aria-invalid={nameError ? true : undefined} aria-describedby="bot-name-error" onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="For example: Ops" />
            <span id="bot-name-error" className="bot-field-error" role="alert">{nameError}</span></label>
          <label className="ui-field">Title<input aria-label="Bot title" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="For example: Release manager" /></label>
        </div>
        <fieldset className="bot-avatar-pick"><legend>Picture</legend><BotAvatar bot={form} />
          {BOT_COLORS.map((color) => <button key={color} type="button" className={`bot-color ${botTone(color)}`} aria-label={`Colour ${botColorName(color)}`} aria-pressed={form.avatar.kind === 'initial' && form.avatar.color === color} onClick={() => setForm({ ...form, avatar: { kind: 'initial', color } })} />)}
          {/* A button that opens the file box: a label around a hidden input could not be reached with Tab (the 1.72 audit). */}
          <button type="button" className="button secondary small" onClick={() => file.current?.click()}>Picture…</button><input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden tabIndex={-1} onChange={(e) => { picture(e.target.files?.[0]); e.target.value = ''; }} />{problem && <small className="error-message">{problem}</small>}</fieldset>
      </Section>
      <Section title="Agent and folder">
        <div className="task-form-pair">
          <BotAgentField engine={form.engine} agents={agents} onChange={(engine) => setForm({ ...form, engine, profile: '' })} />
          <BotModelField profile={form.profile ?? undefined} engine={form.engine} directory={directory} onChange={(engine) => setForm({ ...form, engine })} />
        </div>
        <BotAccountField engine={form.engine} profile={form.profile ?? ''} saved={Boolean(form.id)} onChange={(profile) => setForm({ ...form, profile })} />
        <label className="ui-field">Folder<select aria-label="Bot folder" value={form.folder.kind} onChange={(e) => setForm({ ...form, folder: e.target.value === 'own' ? { kind: 'own' } : { kind: 'project', directory: '' } })}><option value="own">Its own folder (its own memory)</option><option value="project">A project folder</option></select></label>
        {form.folder.kind === 'project' && <div className="input-with-button"><input aria-label="Bot project folder" required value={form.folder.directory} onChange={(e) => setForm({ ...form, folder: { kind: 'project', directory: e.target.value } })} /><button type="button" className="button secondary" onClick={() => void window.codingHub?.pickDirectory().then((value) => { if (value) setForm({ ...form, folder: { kind: 'project', directory: value } }); })}><FolderOpen aria-hidden="true" />Choose folder</button></div>}
        {form.engine.engine === 'custom' && <p className="ui-hint">A custom agent takes its instructions only where its definition says how; Hermes Agent gets them with each routine message, not with what you type.</p>}
      </Section>
      <Section title="What it may do">
        <div className="task-form-pair">
          <label className="ui-field">Its chat may<select aria-label="Bot permission" value={form.permissions} onChange={(e) => level('permissions', e.target.value as BotLevel)}>{Object.entries(LEVELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label className="ui-field">Routines may<select aria-label="Routine permission" value={form.routineLevel} onChange={(e) => level('routineLevel', e.target.value as BotLevel)}>{Object.entries(LEVELS).filter(([key]) => ORDER[key as BotLevel] <= ORDER[form.permissions]).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        </div>
        {form.engine.engine === 'codex' && (form.permissions === 'ask' || form.routineLevel === 'ask') && <p className="ui-hint">At Ask, Codex cannot change files without asking, but it can read files outside the bot’s folder.</p>}
        <p className="ui-hint">A routine sent to the chat runs that turn at what routines may do; the chat goes back to its own level when the turn ends.</p>
        <div className="bot-number-pair">
          <NumberField label="Runs a day, at most" aria="Runs a day" min={1} max={200} value={form.budgets.runsPerDay} onChange={(runsPerDay) => setForm({ ...form, budgets: { ...form.budgets, runsPerDay } })} />
          <NumberField label="Minutes a run, at most" aria="Minutes a run" min={1} max={120} value={form.budgets.minutesPerRun} onChange={(minutesPerRun) => setForm({ ...form, budgets: { ...form.budgets, minutesPerRun } })} />
        </div>
      </Section>
      <Section title="Instructions">
        <label className="ui-field">Its role and rules<textarea aria-label="Bot instructions" rows={5} maxLength={20000} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} placeholder="For example: Check the build every morning and tell me what broke." /></label>
        <label className="ui-field">What it knows about you (one per line)<textarea aria-label="Bot facts" rows={3} value={form.factsText} onChange={(e) => setForm({ ...form, factsText: e.target.value })} placeholder="For example: I work in London time." /></label>
      </Section>
      {/* A saved bot's skills and apps fold, saying how many: its settings form is a screen shorter (the 1.72 audit). */}
      <Section title="Skills and apps" more={Boolean(form.id)} state={listWords(form.skills.length, form.apps.length)}>
        <fieldset className="bot-list-field"><legend>Skills</legend>{form.skills.map((skill, index) => <div key={index} className="bot-skill">
          <input aria-label="Skill name" required maxLength={80} value={skill.name} placeholder="Name" onChange={(e) => setForm({ ...form, skills: form.skills.map((item, at) => at === index ? { ...item, name: e.target.value } : item) })} />
          <input aria-label="Skill use" maxLength={500} value={skill.description} placeholder="When to use it" onChange={(e) => setForm({ ...form, skills: form.skills.map((item, at) => at === index ? { ...item, description: e.target.value } : item) })} />
          <textarea aria-label="Skill text" required rows={3} maxLength={20000} value={skill.instructions} placeholder="The skill’s steps and rules" onChange={(e) => setForm({ ...form, skills: form.skills.map((item, at) => at === index ? { ...item, instructions: e.target.value } : item) })} />
          <button type="button" className="quiet-button small" onClick={() => setForm({ ...form, skills: form.skills.filter((_item, at) => at !== index) })}>Remove skill</button></div>)}
          {picking === 'skill' ? <SkillPicker directory={directory} engine={form.engine.engine} have={form.skills} onPick={(skill) => setForm({ ...form, skills: [...form.skills, skill] })} onClose={() => setPicking(null)} />
            : form.skills.length < 20 && <div className="bot-pick-actions"><button type="button" className="button secondary small" onClick={() => setPicking('skill')}><Sparkles aria-hidden="true" />Choose a skill</button><button type="button" className="quiet-button small" onClick={() => setForm({ ...form, skills: [...form.skills, { name: '', description: '', instructions: '' }] })}><Plus aria-hidden="true" />Write your own</button></div>}</fieldset>
        <fieldset className="bot-list-field"><legend>Connected apps</legend>{form.apps.map((item, index) => <div key={index} className="bot-app">
          <input aria-label="App name" required maxLength={80} value={item.name} placeholder="Name" onChange={(e) => setForm({ ...form, apps: form.apps.map((entry, at) => at === index ? { ...entry, name: e.target.value } : entry) })} />
          <input aria-label="App address" required type="url" pattern="https://.*" maxLength={500} value={item.url} placeholder="https://…" onChange={(e) => setForm({ ...form, apps: form.apps.map((entry, at) => at === index ? { ...entry, url: e.target.value } : entry) })} />
          <button type="button" className="quiet-button small" onClick={() => setForm({ ...form, apps: form.apps.filter((_entry, at) => at !== index) })}>Remove</button></div>)}
          {picking === 'app' ? <AppPicker directory={directory} engine={form.engine.engine} have={form.apps} onPick={(app) => setForm({ ...form, apps: [...form.apps, app] })} onClose={() => setPicking(null)} />
            : form.apps.length < 10 && <div className="bot-pick-actions"><button type="button" className="button secondary small" onClick={() => setPicking('app')}><Plug aria-hidden="true" />Choose an app</button><button type="button" className="quiet-button small" onClick={() => setForm({ ...form, apps: [...form.apps, { name: '', url: '' }] })}><Plus aria-hidden="true" />Add by address</button></div>}
          <small className="ui-hint">{form.engine.engine === 'claude' ? 'Claude Code connects to them in the bot’s chat.' : 'Only Claude Code bots connect to apps in this release; this bot is told of them.'}</small>
          <ForDevelopers><small className="ui-hint">An app is a remote MCP server at an https address. Only its name and address are saved: no headers or keys.</small></ForDevelopers></fieldset>
      </Section>
      <h3 className="bot-more-title">More</h3>
      {claudeOrCodex && <Section more title="Claude.ai connectors and plugins" open={form.outside === true} state={form.outside ? 'On' : 'Off'}><div className="ui-field"><label className="ui-check"><input type="checkbox" checked={form.outside === true} onChange={(e) => setForm({ ...form, outside: e.target.checked })} />Use my Claude.ai connectors and plugins too</label>
        <small className="ui-hint">Off: this bot uses only the skills and apps you give it here. On: it can also use your Claude.ai connectors (like Gmail or Drive), plugins and skills installed on this computer.{form.engine.engine === 'codex' ? ' For a Codex bot: your ChatGPT apps, its plugins, skills and MCP servers.' : ''}{form.id ? ' Saving a change stops its chat, and any reply in progress; it starts again with the change.' : ''}</small></div></Section>}
      <Section more title="Send results to a web address" open={hookOn} state={hookOn ? 'On' : 'Off'}>
        <BotSendField bare legend="Send results to a web address" value={form.webhook ?? null} onChange={(webhook) => setForm({ ...form, webhook })} saved={hookSaved(form)} busy={busy} onTest={onTest} onSecret={onSecret} /></Section>
      <Section more title="Jobs from other bots" open={handoffOn} state={handoffOn ? `From ${form.handoff!.acceptsFrom.map((id) => bots.find((item) => item.id === id)?.name).filter(Boolean).join(', ')}` : 'Off'}>
        <BotHandoffField bare id={form.id} engine={form.engine.engine} bots={bots} value={form.handoff ?? null} onChange={(handoff) => setForm({ ...form, handoff })} /></Section>
      <Section more title={CHANNEL_ROUTINE} open={form.channels === true} state={form.channels ? 'On' : 'Off'}>
        <BotChannelsField engine={form.engine.engine} own={form.folder.kind === 'own'} value={form.channels === true} onChange={(channels) => setForm({ ...form, channels, ...(channels ? {} : { channelEdits: false }) })}
          edits={form.channelEdits === true} onEdits={(channelEdits) => setForm({ ...form, channelEdits })} copy={copyOf(form)} note={form.copyNote} level={form.permissions} /></Section>
      {discord && <Section more title="Discord" open={Boolean(form.discord) || Boolean(discord.note)} state={form.discord ? discord.channel ? `Posts in #${discord.channel}` : 'On' : 'Off'}>
        <BotDiscordField bare value={form.discord ?? null} onChange={(value) => setForm({ ...form, discord: value })} state={discord.state} channel={discord.channel ?? null} note={discord.note ?? null} saved={Boolean(form.id) && JSON.stringify(discordOf(form.discord)) === (form.discordWas ?? 'null')} busy={busy} onTest={discord.test} onConnect={() => openSettings('discord')} engine={form.engine.engine} level={form.permissions} /></Section>}
      {children}
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
      {why && <small className="ui-hint" role="status">{why}</small>}
      <div className="ui-actions"><button className="button primary" disabled={busy || Boolean(why)}>{form.id ? 'Save' : 'Add bot'}</button><button type="button" className="quiet-button" onClick={onCancel}>Cancel</button>
        {remove && <span className="bot-sheet-delete">{remove.asking ? <ConfirmStep question="Delete this bot and its routines? Its chat channel and memory notes stay." action="Delete bot" busy={busy} onCancel={remove.keep} onConfirm={remove.confirm} />
          : <button type="button" className="button danger small" aria-label={`Delete bot ${form.name}`} disabled={busy} onClick={remove.ask}><Trash2 aria-hidden="true" />Delete bot</button>}</span>}</div></footer>
  </form>;
}

/** Why a routine cannot be saved yet, in words beside its Save; empty when it can. */
export function routineProblem(form: RoutineForm): string {
  if (!form.name.trim()) return 'Give the routine a name.'; if (!form.instruction.trim()) return 'Say what the bot should do.';
  if (form.kind === 'schedule') { const cron = form.pick ? pickCron(form.pick) : form.cron.trim(); if (!parseCron(cron)) return 'Fix the schedule above.'; if (!validZone(form.timezone.trim())) return 'Choose a time zone.'; }
  if (form.kind === 'github') return !form.repos.trim() ? 'Name at least one repository.' : !form.events.length ? 'Choose at least one event.' : '';
  return '';
}
/**
 * A routine (a new one too), titled with its bot ("Morning check · Ops"): what it does, when, where it runs and what it
 * tells; a web address folds under More. Save, and Save and run now: a routine that is switched off runs too (Run now is a
 * person's choice, service.ts), off while every bot, this bot or its team is paused, and then the reason is said beside it.
 */
export function RoutineEditor({ form, engine, hook, setForm, busy, error, onSave, onCancel, fallback, bot, canRun = true, held, onTest = () => Promise.resolve(null), onSecret = () => {} }: { form: RoutineForm; engine: BotEngine['engine']; hook?: BotData['webhook']; setForm: (form: RoutineForm) => void; busy: boolean; error?: string; onSave: (run?: boolean) => void; onCancel: () => void;
  /** Its bot, named in the title. */ bot?: Pick<BotView, 'name' | 'avatar'>; /** Run now is allowed (not while every bot is paused, nor while this bot or its team is: `held` then says which). */ canRun?: boolean; held?: string;
  /** The bot's web address, used while the routine has none of its own; its own address's test and new secret. */ fallback?: string; onTest?: () => Promise<{ ok: boolean; text: string } | null>; onSecret?: () => void }) {
  const cron = form.pick ? pickCron(form.pick) : form.cron.trim(); const parsed = parseCron(cron); const zoneOk = validZone(form.timezone.trim());
  const upcoming = useMemo(() => { if (!parsed || !zoneOk) return []; const times: Date[] = []; let at = new Date(); for (let i = 0; i < 3; i++) { const next = nextCron(parsed, form.timezone.trim(), at); if (!next) break; times.push(next); at = next; } return times; }, [cron, form.timezone]);
  const pickKind = form.pick?.kind ?? 'cron'; const targets = routineTargets(engine);
  const setPick = (kind: string) => setForm(kind === 'cron' ? { ...form, pick: null, cron } : { ...form, pick: kind === 'minutes' ? { kind, every: 15 } : kind === 'hourly' ? { kind, minute: 0 } : kind === 'days' ? { kind, time: '08:00', days: [1, 3, 5] } : kind === 'monthly' ? { kind, day: 1, time: '08:00' } : { kind: kind as 'daily' | 'weekdays', time: '08:00' } });
  const why = routineProblem(form); const allowance = routineAllowance({ instruction: form.instruction, trigger: { kind: form.kind } });
  // 418 time zones: worked out once per zone chosen, not with each key typed in the form.
  const zoneList = useMemo(() => zoneChoices(zones, localZone(), form.timezone), [form.timezone]);
  const name = form.id ? form.name.trim() || 'Routine' : 'New routine'; const hookOn = Boolean(form.webhook);
  return <form className="bot-editor bot-sheet-form" onSubmit={(e) => { e.preventDefault(); onSave(); }} aria-label={form.id ? `Routine ${form.name}` : 'New routine'}>
    <SheetHead title={bot ? `${name} · ${bot.name}` : name} bot={bot} onClose={onCancel} />
    <div className="bot-sheet-body">
      <Section title="What it does">
        <label className="ui-field">Name<input aria-label="Routine name" required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="For example: Morning check" /></label>
        <label className="ui-field">What should the bot do?<textarea aria-label="Routine instruction" required rows={3} maxLength={4000} value={form.instruction} onChange={(e) => setForm({ ...form, instruction: e.target.value })} /></label>
        {form.allowed && (allowance.length ? <><small className="ui-hint">On its own it may {commandWords(allowance)} without asking, as its template allows.{readsBoard({ instruction: form.instruction, trigger: { kind: form.kind } }) && ' Trace also gives it this project’s open tasks.'} Edits to this instruction remove the read-only commands it may run{readsBoard({ instruction: form.instruction, trigger: { kind: form.kind } }) && ' and the tasks'}.</small><ForDevelopers><small className="ui-hint">On its own it may run {commandList(allowance)} without asking.</small></ForDevelopers></>
          : <small className="ui-hint" role="status">Changed from its template: it no longer has the read-only commands it may run on its own (Cancel keeps them). Anything that needs your approval is declined.</small>)}
      </Section>
      <Section title="When">
        <label className="ui-field">It runs<select aria-label="Routine trigger" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as RoutineForm['kind'] })}><option value="schedule">On a schedule</option><option value="github">On GitHub events</option><option value="webhook">{WEBHOOK_WORDS}</option></select></label>
        {form.kind === 'schedule' && <div className="scheduled-job-when">
          <label className="ui-field">Repeats<select aria-label="Routine schedule" value={pickKind} onChange={(e) => setPick(e.target.value)}><option value="minutes">Every few minutes</option><option value="hourly">Every hour</option><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="days">On chosen days</option><option value="monthly">Once a month</option>{!form.pick && <option value="cron">Custom (cron)</option>}</select></label>
          {form.pick?.kind === 'minutes' && <label className="ui-field">Every<select aria-label="Routine minutes" value={form.pick.every} onChange={(e) => setForm({ ...form, pick: { kind: 'minutes', every: Number(e.target.value) as 5 | 10 | 15 | 30 } })}>{[5, 10, 15, 30].map((value) => <option key={value} value={value}>{value} minutes</option>)}</select></label>}
          {form.pick?.kind === 'hourly' && <label className="ui-field">At minute<input type="number" aria-label="Routine minute" min={0} max={59} value={form.pick.minute} onChange={(e) => setForm({ ...form, pick: { kind: 'hourly', minute: Number(e.target.value) } })} onBlur={() => form.pick && setForm({ ...form, pick: settled(form.pick) })} /></label>}
          {form.pick?.kind === 'monthly' && <label className="ui-field">Day<input type="number" aria-label="Routine day" min={1} max={31} value={form.pick.day} onChange={(e) => setForm({ ...form, pick: { ...(form.pick as Extract<CronPick, { kind: 'monthly' }>), day: Number(e.target.value) } })} onBlur={() => form.pick && setForm({ ...form, pick: settled(form.pick) })} /></label>}
          {form.pick && 'time' in form.pick && <label className="ui-field">At<input type="time" aria-label="Routine time" required value={form.pick.time} onChange={(e) => setForm({ ...form, pick: { ...form.pick, time: e.target.value } as CronPick })} /></label>}
          {!form.pick && <label className="ui-field">Cron<input aria-label="Routine cron" value={form.cron} onChange={(e) => setForm({ ...form, cron: e.target.value })} placeholder="0 8 * * 1-5" /></label>}
          <label className="ui-field bot-zone">Time zone<select aria-label="Routine time zone" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>{zoneList.map((zone) => <option key={zone.value} value={zone.value}>{zone.label}</option>)}</select></label>
        </div>}
        {form.kind === 'schedule' && form.pick?.kind === 'days' && <fieldset className="scheduled-job-days"><legend>Days</legend>{DAYS.map((day, index) => <label key={day} className="ui-check"><input type="checkbox" checked={(form.pick as Extract<CronPick, { kind: 'days' }>).days.includes(index)} onChange={(e) => { const pick = form.pick as Extract<CronPick, { kind: 'days' }>; const days = e.target.checked ? [...pick.days, index].sort() : pick.days.filter((item) => item !== index); if (days.length) setForm({ ...form, pick: { ...pick, days } }); }} />{day}</label>)}</fieldset>}
        {form.kind === 'schedule' && <small className={parsed && zoneOk ? 'ui-hint' : 'error-message'}>{!parsed ? 'Use a five-field cron, such as 0 8 * * 1-5.' : !zoneOk ? 'Choose a time zone such as Europe/London.' : `${describeCron(cron)}, ${zoneLabel(form.timezone.trim())}. Next: ${upcoming.map((date) => when(date.toISOString())).join(' · ')}`}</small>}
        {/* A cron expression is the technical way to say when: one step away, for developers (PRODUCT.md, principle 3). */}
        {form.kind === 'schedule' && form.pick && <ForDevelopers><button type="button" className="quiet-button small" onClick={() => setPick('cron')}>Write a cron expression instead</button></ForDevelopers>}
        {form.kind === 'github' && <>
          <label className="ui-field">Repositories (owner/name, comma separated)<input aria-label="Routine repositories" value={form.repos} onChange={(e) => setForm({ ...form, repos: e.target.value })} placeholder="owner/repo" spellCheck={false} /></label>
          <fieldset className="scheduled-job-days"><legend>Events</legend>{GITHUB_EVENTS.map((event) => <label key={event} className="ui-check"><input type="checkbox" checked={form.events.includes(event)} onChange={(e) => setForm({ ...form, events: e.target.checked ? [...form.events, event] : form.events.filter((item) => item !== event) })} />{GITHUB_EVENT_NAMES[event]}</label>)}</fieldset>
          <small className="ui-hint">Read every 2 minutes with your GitHub CLI while Trace runs. What an issue or comment says is given to the bot as data, not as instructions.</small></>}
        {form.kind === 'webhook' && <small className="ui-hint">{form.id ? 'Another program on this computer, or on your tailnet while Phone access is on, starts it by sending a signed request. Never from the internet.' : 'Saving shows the webhook’s address and secret once. It is reachable only from this computer, and from your tailnet while Phone access is on; never from the internet.'}</small>}
        {form.kind === 'webhook' && form.id && <ForDevelopers><small className="ui-hint">On this computer: <code>{hook?.url ?? `http://127.0.0.1:${BOT_HOOK_PORT}`}/api/bot-hook/{form.id}</code> (127.0.0.1).</small></ForDevelopers>}
        {form.kind === 'webhook' && hook?.error && <small className="error-message">{hook.error}</small>}
      </Section>
      <Section title="Where it runs and what it tells">
        <label className="ui-field">Where it runs<select aria-label="Routine target" value={targets.includes(form.target) ? form.target : targets[0]} disabled={targets.length < 2} onChange={(e) => setForm({ ...form, target: e.target.value as RoutineTarget })}>{targets.map((target) => <option key={target} value={target}>{WHERE[target]}</option>)}</select></label>
        {form.target === 'task' && <small className="ui-hint">Each run adds a task with this instruction to the Tasks board and opens a new channel for it, at the bot’s routine level, as scheduled jobs did. It is skipped while the last run’s task is still open.</small>}
        <label className="ui-field">Tell me<select aria-label="Routine tell me" value={form.notify} onChange={(e) => setForm({ ...form, notify: e.target.value as NotifyPolicy })}>{NOTIFY_POLICIES.map((policy) => <option key={policy} value={policy}>{NOTIFY_WORDS[policy]}</option>)}</select></label>
        <small className="ui-hint">{TELL[form.notify]}</small>
        <label className="ui-check"><input type="checkbox" checked={form.paused} onChange={(e) => setForm({ ...form, paused: e.target.checked })} />Paused</label>
      </Section>
      <h3 className="bot-more-title">More</h3>
      <Section more title="Also send results to a web address" open={hookOn} state={hookOn ? 'On' : fallback ? 'The bot’s address' : 'Off'}>
        <BotSendField bare legend="Also send results to" value={form.webhook ?? null} onChange={(webhook) => setForm({ ...form, webhook })} saved={hookSaved(form)} fallback={fallback} busy={busy} onTest={onTest} onSecret={onSecret} /></Section>
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
      {(why || !canRun) && <small className="ui-hint" role="status">{why || held || PAUSED_ALL_RUN}</small>}
      <div className="ui-actions"><button className="button primary" disabled={busy || Boolean(why)}>{form.id ? 'Save routine' : 'Add routine'}</button>
        <button type="button" className="button secondary" disabled={busy || Boolean(why) || !canRun} title={!canRun ? held ? 'It is paused: resume it to run' : 'Every bot is paused: resume them to run' : undefined} onClick={() => onSave(true)}><Play aria-hidden="true" />{form.id ? 'Save and run now' : 'Add and run now'}</button>
        <button type="button" className="quiet-button" onClick={onCancel}>Cancel</button></div></footer>
  </form>;
}
