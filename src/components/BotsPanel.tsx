import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { Bot as BotIcon, FolderOpen, History, MessageSquare, MessagesSquare, Pause, Play, Plug, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react';
import { BOT_COLORS, BOT_HOOK_PORT, botColorName, botHasChat, botTone, GITHUB_EVENT_NAMES, GITHUB_EVENTS, routineTargets, type BotData, type BotEngine, type RoutineTarget, type BotInput, type BotLevel, type BotRun, type BotSaved, type BotView, type GitHubEvent, type Routine, type RoutineInput, type BotSkill } from '../../shared/bots';
import type { BotLearningView, LearnedItem } from '../../shared/bot-learning';
import { cronOf, describeCron, localZone, nextCron, parseCron, pickOf, validZone, zoneChoices, zoneCity, zoneLabel, type CronPick } from '../../shared/cron';
import { workbench } from '../runtime/workbench';
import { openBotChat } from '../runtime/bot-run';
import { useAgentStore } from '../state/agent-store';
import { ConfirmStep } from './ConfirmStep';
import { ForDevelopers, HowThisWorks } from './HowThisWorks';
import { AppPicker, BotAccountField, BotAgentField, BotModelField, SkillPicker } from './BotPickers';
import { BotWizard } from './BotWizard';
import { commandList, commandWords, routineAllowance } from '../../shared/bot-templates';
import { DEFAULT_NOTIFY, NOTIFY_POLICIES, NOTIFY_WORDS, type NotifyPolicy } from '../../shared/bot-notify';
import { HANDOFF_ROUTINE, type HandoffSettings } from '../../shared/bot-handoff';
import { approvalWait, BotDiscordField, BotHandoffField, BotSendField, type HookValue } from './BotLinks';
import { APPROVAL_MINUTES, type DiscordBotSettings, type DiscordView } from '../../shared/bot-discord';
import { openSettings } from '../state/settings-section';
import { DISCORD_STATE } from './DiscordSetup';
import type { WebhookInput, WebhookView } from '../../shared/bot-webhook';

const LEVELS: Record<BotLevel, string> = { ask: 'Ask', edits: 'Allow edits', full: 'Full access' };
const ORDER: Record<BotLevel, number> = { ask: 0, edits: 1, full: 2 };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const zones = (() => { try { return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { return []; } })();
const RESULT: Record<BotRun['result'], string> = { queued: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Skipped', missed: 'Missed', held: 'Not sent (chat busy)', limited: 'Rate limited' };
/** Each result's badge tone (docs/design/midnight/README.md, section 2): green only for a run that did its work. */
export const RESULT_TONE: Record<BotRun['result'], string> = { queued: 'neutral', running: 'accent', done: 'success', failed: 'danger', skipped: 'neutral', missed: 'warning', held: 'warning', limited: 'limit' };
const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const;
const WHERE: Record<RoutineTarget, string> = { chat: 'In the bot’s chat', fresh: 'On its own, then reports in the chat', task: 'As a task in a new channel (on the Tasks board)' };
const WHERE_SHORT: Record<RoutineTarget, string> = { chat: 'in its chat', fresh: 'runs on its own', task: 'as a task in a new channel' };
/** What each "Tell me" choice tells, on the phone (with its alerts on) and as a desktop notification (docs/bots.md, section 14). */
const TELL: Record<NotifyPolicy, string> = { important: 'On your phone and this computer when a run flags something for you, fails, is blocked or had an approval declined.', always: 'Each run’s summary, and anything important, on your phone and this computer.', never: 'Nothing: its runs are only on this page.' };
const STATE: Record<BotView['state'], string> = { idle: 'Idle', queued: 'Queued', running: 'Running', held: 'Waiting for its chat', paused: 'Paused' };
/** The class of a bot's agent: its colour on the card (`--ch`), as a channel tile's (Midnight, section 2). */
export const engineTone = (engine: BotEngine) => engine.engine === 'custom' ? engine.agent === 'hermes' ? 'hermes' : 'custom' : engine.engine;
/** A state's badge tone: idle, queued and paused are quiet; running takes its agent's colour; waiting for its chat, warning. */
export const stateTone = (view: Pick<BotView, 'state' | 'engine'>) => view.state === 'running' ? engineTone(view.engine) : view.state === 'held' ? 'warning' : 'neutral';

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
/** A warning kept for the page: an action's warning, then a later action's error beside it (Save and run now). */
export const besideWarning = (warning: string, message: string) => [warning, message].filter(Boolean).join(' ');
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
  return { ...view, factsText: view.facts.join('\n'), outside: view.outside === true, outsideWas: view.outside === true, profile: view.profile ?? '', profileWas: view.profile ?? '', handoff, handoffWas: JSON.stringify(handoff), discord, discordWas: JSON.stringify(discord), ...hookOf(view.webhook) }; };
/** A bot's Discord choices as its form holds them: only the ones that are on, or null when it does not post. */
/** Only what differs from the default, as the host keeps it: so a form opened and saved unchanged sends nothing. */
const discordOf = (value: (DiscordBotSettings & { on?: boolean }) | null | undefined): DiscordBotSettings | null => value && value.on !== false ? { ...(value.full ? { full: true } : {}), ...(value.handoffs ? { handoffs: true } : {}), ...(value.talk === false ? { talk: false } : {}), ...(value.level === 'edits' ? { level: 'edits' as const } : {}), ...(value.minutes !== undefined && approvalWait(value.minutes) !== APPROVAL_MINUTES ? { minutes: approvalWait(value.minutes) } : {}) } : null;
const routineForm = (routine: Routine, notify: NotifyPolicy = DEFAULT_NOTIFY, hook?: WebhookView): RoutineForm => ({ ...NEW_ROUTINE(), ...hookOf(hook), notify, notifyWas: notify, id: routine.id, name: routine.name, instruction: routine.instruction, kind: routine.trigger.kind, target: routine.target, paused: routine.paused, allowed: routineAllowance(routine).length > 0,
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
  const { id, name, title, avatar, engine, folder, instructions, skills, apps, permissions, routineLevel, budgets, factsText, outside = false, outsideWas = false, profile = '', profileWas = '', handoff = null, handoffWas = 'null', discordWas = 'null' } = form; const discord = discordOf(form.discord);
  return { action: 'bot-save' as const, bot: { ...(id ? { id } : {}), name, title, avatar, engine, folder, instructions, skills, apps, permissions, routineLevel, budgets, facts: factsText.split('\n').map((line) => line.trim()).filter(Boolean) }, ...(outside !== outsideWas ? { outside } : {}), ...(profile !== profileWas ? { profile: profile || null } : {}), ...(JSON.stringify(handoff) !== handoffWas ? { handoff } : {}), ...(JSON.stringify(discord) !== discordWas ? { discord } : {}), ...hookChange(form) };
};
/**
 * A routine's save: in a place its agent can run it, and its Tell me choice only when it changed (a new routine's only when
 * it is not the default), so bots-extra.json is written only for a real change (docs/bots.md, section 14.5).
 */
export const routineSave = (botId: string, form: RoutineForm, engine: BotEngine['engine']) => ({ action: 'bot-routine-save' as const, botId, routine: routineInput({ ...form, target: routineTargets(engine).includes(form.target) ? form.target : routineTargets(engine)[0] }), ...(form.notify !== (form.notifyWas ?? DEFAULT_NOTIFY) ? { notify: form.notify } : {}), ...hookChange(form) });


/**
 * Bots (docs/bots.md): named bots, each with a permanent chat, and their routines. The host keeps the bots, the clock and
 * the runs (electron/services/bots/); a routine's message opens the bot's chat here (src/runtime/bot-run.ts). A bot's
 * settings, a routine, its runs and New bot open in a side sheet (BotSheet), wherever the page is scrolled.
 */
export function BotsPanel() {
  const agents = useAgentStore((state) => state.agents);
  const [data, setData] = useState<BotData>({ bots: [], pausedAll: false, runnerRoutines: false }); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [bot, setBot] = useState<BotForm | null>(null); const [routine, setRoutine] = useState<{ botId: string; form: RoutineForm; engine: BotEngine['engine'] } | null>(null);
  /** New bot opens the wizard (BotWizard.tsx): a template, or Start from scratch, which opens the editor. */
  const [wizard, setWizard] = useState(false); const [wizardBusy, setWizardBusy] = useState(false);
  // A wizard's warning that came after it was gone (useLostBotWarning) is said here, once.
  const lost = useLostBotWarning((state) => state.text); useEffect(() => { if (lost) { setError(lost); useLostBotWarning.setState({ text: null }); } }, [lost]);
  const [secret, setSecret] = useState<BotSaved['secret'] | null>(null); const [sendSecret, setSendSecret] = useState<BotSaved['sendSecret'] | null>(null);
  /** A routine being deleted (its question in its row), and a word after Run now beside the routine it started. */
  const [removingRoutine, setRemovingRoutine] = useState<string | null>(null); const [started, setStarted] = useState<{ routineId: string; text: string } | null>(null);
  useEffect(() => { if (!started) return; const timer = setTimeout(() => setStarted(null), 8000); return () => clearTimeout(timer); }, [started]);
  /** A web address's test and new secret (docs/bots.md, section 17): the bot's own address, or a routine's. */
  const hookTest = (botId: string, routineId?: string) => workbench<BotData & Partial<BotSaved>>({ action: 'bot-webhook-test', botId, ...(routineId ? { routineId } : {}) }).then((value) => { setData(value); return value.test ?? null; }).catch((e: Error) => ({ ok: false, text: e.message }));
  const hookSecret = (botId: string, routineId?: string) => void act({ action: 'bot-webhook-secret', botId, ...(routineId ? { routineId } : {}) }, (value) => { if (value.sendSecret) setSendSecret(value.sendSecret); }); const [runs, setRuns] = useState<{ bot: BotView; runs: BotRun[] } | null>(null); const [removing, setRemoving] = useState(false);
  /** Send a test to a bot's Discord channel (docs/bots.md, section 18). */
  const discordTest = (botId: string) => workbench<DiscordView & { test?: { ok: boolean; text: string } }>({ action: 'discord-test', botId }).then((value) => value.test ?? null).catch((e: Error) => ({ ok: false, text: e.message }));
  const refresh = () => workbench<BotData>({ action: 'bot-list' }).then((value) => { setData(value); return value; }).catch((e: Error) => { setError(e.message); return null; });
  /** What a bot learned (docs/bots.md, section 12): shown under its settings; `offer` is a skill being reviewed before it is saved. */
  const [learned, setLearned] = useState<{ botId: string; view: BotLearningView } | null>(null); const [offer, setOffer] = useState<{ botId: string; name: string; routineId: string; routine: string; skill: BotSkill } | null>(null);
  const openLearned = (botId: string) => workbench<BotLearningView>({ action: 'bot-learning', botId }).then((view) => setLearned({ botId, view })).catch((e: Error) => setError(e.message));
  const learn = async (request: Parameters<typeof workbench>[0] & { botId: string }, kind?: LearnedItem['kind']) => {
    setBusy(true); setError('');
    try {
      const view = await workbench<BotLearningView>(request); setLearned({ botId: request.botId, view });
      // A learned skill changes the bot's skills: an open settings form takes them, so saving it does not put the old ones back.
      // Only then: any other choice here (Approve, Dismiss, the switch) leaves the skills being written in the form alone.
      const fresh = await refresh(); const saved = fresh?.bots.find((item) => item.id === request.botId);
      if (saved && learnedSkillChange(request.action, kind)) setBot((form) => form?.id === saved.id ? { ...form, skills: saved.skills } : form); return true;
    } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  const review = (view: Pick<BotView, 'id' | 'name'>, routineId: string, routine: string, skill: BotSkill) => setOffer({ botId: view.id, name: view.name, routineId, routine, skill });
  useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 30000); const unsubscribe = window.codingHub?.onBotsChanged?.(() => void refresh()); return () => { clearInterval(timer); unsubscribe?.(); }; }, []);
  /** `keep`: a warning already shown stays (Save and run now keeps the save's), and an error is said beside it. */
  const act = async (request: Parameters<typeof workbench>[0], after?: (value: BotData & Partial<BotSaved>) => void, keep = false) => {
    setBusy(true); if (!keep) setError(''); try { const value = await workbench<BotData & Partial<BotSaved>>(request); setData(value); after?.(value); return true; } catch (e) { const message = (e as Error).message; setError((current) => keep ? besideWarning(current, message) : message); return false; } finally { setBusy(false); }
  };
  const chatAgents = agents.filter((agent) => agent.active && agent.definition?.acp).map((agent) => ({ id: agent.id, name: agent.look.name }));
  /** Run now, then a word beside the routine that it started (the card's state follows as the run goes). */
  const runNow = (botId: string, routineId: string, keep = false) => act({ action: 'bot-run-now', botId, routineId }, () => setStarted({ routineId, text: 'Started. Its result will be in Runs.' }), keep);
  const saveBot = () => { if (!bot) return; void act(botSave(bot), (value) => { setBot(null); if (value.sendSecret) setSendSecret(value.sendSecret); if (value.warning) setError(value.warning); }); };
  /** Saves the routine, then (Save and run now) runs it once: a new routine is the bot's last after the save. */
  const saveRoutine = async (run = false) => {
    if (!routine) return; const { botId, form } = routine; let saved: (BotData & Partial<BotSaved>) | null = null;
    if (!await act(routineSave(botId, form, routine.engine), (value) => { saved = value; })) return;
    const value = saved as (BotData & Partial<BotSaved>) | null; setRoutine(null); if (value?.secret) setSecret(value.secret); if (value?.sendSecret) setSendSecret(value.sendSecret); if (value?.warning) setError(value.warning);
    const id = form.id ?? value?.bots.find((item) => item.id === botId)?.routines.at(-1)?.id; if (run && id) await runNow(botId, id, true);
  };
  const open = (view: BotView) => { setError(''); void openBotChat(view).then((why) => { if (why) setError(why); }); };
  const history = (view: BotView) => workbench<BotRun[]>({ action: 'bot-runs', botId: view.id }).then((list) => setRuns({ bot: view, runs: list })).catch((e: Error) => setError(e.message));
  const settings = (view: BotView) => { setError(''); setRemoving(false); setBot(botForm(view)); void openLearned(view.id); };
  const local = localZone(); const sheet = Boolean(bot || routine || runs || wizard || offer);
  const newBot = () => { setError(''); setWizard(true); };
  const editRoutine = (view: BotView, item: Routine) => { setError(''); setRoutine({ botId: view.id, form: routineForm(item, view.notify?.[item.id], view.webhooks?.[item.id]), engine: view.engine.engine }); };
  const newRoutine = (view: BotView) => { setError(''); setRoutine({ botId: view.id, form: { ...NEW_ROUTINE(), target: routineTargets(view.engine.engine)[0] }, engine: view.engine.engine }); };
  // N opens New bot (newBotKey): the page's one action, by key as well (the 1.72 audit).
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!newBotKey(event, event.target as HTMLElement | null, Boolean(document.querySelector(BOT_KEY_OVERLAYS)))) return; event.preventDefault(); setError(''); setWizard(true); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []);
  // The roster is drawn again only when what it shows changes: not with each key typed in a sheet's form (the 1.72 audit).
  const roster = useMemo(() => <BotsRoster data={data} agents={agents} busy={busy} local={local} removingRoutine={removingRoutine} started={started} act={act} open={open} settings={settings} history={(view) => void history(view)} runNow={(botId, routineId) => void runNow(botId, routineId)}
    review={review} editRoutine={editRoutine} newRoutine={newRoutine} setSecret={setSecret} setRemovingRoutine={setRemovingRoutine} />, [data, agents, busy, local, removingRoutine, started]);

  return <section className="ui-page wide bots-panel">
    <header className="ui-page-head"><span className="ui-page-icon" aria-hidden="true"><BotIcon /></span><div><h1>Bots</h1><p>Named bots with their own chat, and routines they run on a schedule, on GitHub events or when another program asks.</p></div>
      <div className="ui-page-actions">
        {/* Discord (docs/bots.md, section 18): connect it from here; once connected, where it stands opens Settings → Discord. */}
        {data.discord && (data.discord.state === 'off' ? <button type="button" className="button secondary" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Connect Discord</button>
          : <button type="button" className="quiet-button" onClick={() => openSettings('discord')}><MessagesSquare aria-hidden="true" />Discord: {data.discord.state === 'connected' && data.discord.server ? data.discord.server : DISCORD_STATE[data.discord.state][0]}</button>)}
        <button type="button" className="button secondary" disabled={busy} onClick={() => void act({ action: 'bot-pause-all', paused: !data.pausedAll })}>{data.pausedAll ? <><Play aria-hidden="true" />Resume all</> : <><Pause aria-hidden="true" />Pause all</>}</button>
        {/* With no bots, the empty card below holds New bot: a page shows its action once (Midnight, section 6). */}
        {data.bots.length > 0 && <button type="button" className="button primary" aria-keyshortcuts="N" title="New bot (N)" onClick={newBot}><Plus aria-hidden="true" />New bot</button>}
      </div></header>
    <HowThisWorks><ul className="bot-how">
      <li>Each bot has one chat that stays: it opens as a channel, and its routines write into it, or run on their own and report there.</li>
      <li>Routines never write into the chat while you are typing in it, and run with no more permission than the bot’s routine level, Ask unless you change it.</li>
      <li>{data.runnerRoutines ? 'While Trace is closed, the background runner keeps scheduled routines of Claude Code and Codex bots going on their own.' : 'Turn on Keep channels running after Trace quits (Settings) to keep scheduled routines going while Trace is closed.'} A scheduled time missed while Trace was closed runs once when Trace opens, however late; several missed times run once. Times that pass while a routine or bot is paused are not made up.</li>
    </ul></HowThisWorks>
    {data.pausedAll && <p className="ui-banner warning" role="status">Every bot is paused. Nothing runs, Run now included, until you press Resume all.</p>}
    {error && !sheet && <p key={error} className="error-message" role="alert" ref={reveal}>{error}</p>}
    {secret && <div key={secret.secret} className="ui-card bot-secret" role="status" ref={reveal}><h2>The webhook’s secret</h2><p>Shown once. Copy it now: Trace keeps it, but never shows it again (make a new one to change it).</p>
      <code className="bot-secret-value">{secret.secret}</code>
      <ForDevelopers><p className="ui-hint">POST to <code>{data.webhook?.url ?? `http://127.0.0.1:${BOT_HOOK_PORT}`}{secret.path}</code> from this computer, or, with Phone access on, the same path at this computer’s Tailscale address. Sign with <code>X-Trace-Timestamp</code> (Unix seconds) and <code>X-Trace-Signature: sha256=</code>HMAC-SHA256 of <code>timestamp.body</code>.</p></ForDevelopers>
      <div className="ui-actions"><button type="button" className="button secondary small" onClick={() => void navigator.clipboard?.writeText(secret.secret)}>Copy secret</button><button type="button" className="quiet-button small" onClick={() => setSecret(null)}>I have copied it</button></div></div>}
    {sendSecret && <div key={sendSecret.secret} className="ui-card bot-secret" role="status" ref={reveal}><h2>The signing secret for {sendSecret.url}</h2><p>Shown once. Copy it into the program at that address: Trace keeps it encrypted and never shows it again (make a new one to change it).</p>
      <code className="bot-secret-value">{sendSecret.secret}</code>
      <ForDevelopers><p className="ui-hint">Check each request: HMAC-SHA256 of <code>X-Trace-Timestamp</code>, a dot and the raw body, with this secret, must equal the hex after <code>sha256=</code> in <code>X-Trace-Signature</code> (compare in constant time), and the timestamp must be within 5 minutes. <code>X-Trace-Delivery</code> is the same for each try of one result.</p></ForDevelopers>
      <div className="ui-actions"><button type="button" className="button secondary small" onClick={() => void navigator.clipboard?.writeText(sendSecret.secret)}>Copy secret</button><button type="button" className="quiet-button small" onClick={() => setSendSecret(null)}>I have copied it</button></div></div>}
    {wizard && <BotSheet busy={wizardBusy} onClose={() => setWizard(false)}><BotWizard bots={data.bots} pausedAll={data.pausedAll} agents={chatAgents} onData={setData} onBusy={setWizardBusy} onLost={(text) => useLostBotWarning.setState({ text })} onScratch={() => { setWizard(false); setBot(NEW_BOT()); }} onClose={() => setWizard(false)} /></BotSheet>}
    {bot && <BotSheet busy={busy} onClose={() => setBot(null)}><BotEditor form={bot} setForm={setBot} agents={chatAgents} bots={data.bots.map((item) => ({ id: item.id, name: item.name }))} busy={busy} error={error} onSave={saveBot} onCancel={() => setBot(null)}
      onTest={() => bot.id ? hookTest(bot.id) : Promise.resolve(null)} onSecret={() => { if (bot.id) hookSecret(bot.id); }}
      discord={{ state: data.discord?.state, ...(bot.id ? { channel: data.bots.find((item) => item.id === bot.id)?.discord?.channel ?? null, note: data.bots.find((item) => item.id === bot.id)?.discord?.note ?? null } : {}), test: () => bot.id ? discordTest(bot.id) : Promise.resolve(null) }}
      remove={bot.id ? { asking: removing, ask: () => setRemoving(true), keep: () => setRemoving(false), confirm: () => { const id = bot.id!; setRemoving(false); void act({ action: 'bot-delete', id }, () => setBot(null)); } } : undefined}>
      {bot.id && learned?.botId === bot.id && <LearnedList name={bot.name} view={learned.view} busy={busy} onSwitch={(on) => void learn({ action: 'bot-learning-switch', botId: learned.botId, on })}
        onApprove={(item) => void learn({ action: 'bot-learning-approve', botId: learned.botId, id: item.id })} onUndo={(item) => void learn({ action: 'bot-learning-undo', botId: learned.botId, id: item.id }, item.kind)}
        onDismiss={(item) => void learn(item.status === 'offered' ? { action: 'bot-skill-dismiss', botId: learned.botId, routineId: item.routineId } : { action: 'bot-learning-dismiss', botId: learned.botId, id: item.id })}
        onReview={(item) => { if (item.skill) review({ id: learned.botId, name: bot.name }, item.routineId, item.routine, item.skill); }} />}
    </BotEditor></BotSheet>}
    {offer && <BotSheet busy={busy} onClose={() => setOffer(null)}><SkillOfferEditor name={offer.name} routine={offer.routine} skill={offer.skill} setSkill={(skill) => setOffer({ ...offer, skill })} busy={busy} error={error}
      onSave={() => void learn({ action: 'bot-skill-save', botId: offer.botId, routineId: offer.routineId, skill: offer.skill }).then((done) => { if (done) setOffer(null); })}
      onDismiss={() => void learn({ action: 'bot-skill-dismiss', botId: offer.botId, routineId: offer.routineId }).then((done) => { if (done) setOffer(null); })} onCancel={() => setOffer(null)} /></BotSheet>}
    {routine && <BotSheet busy={busy} onClose={() => setRoutine(null)}><RoutineEditor form={routine.form} engine={routine.engine} hook={data.webhook} setForm={(form) => setRoutine({ ...routine, form })} busy={busy} error={error} onSave={(run) => void saveRoutine(run)} onCancel={() => setRoutine(null)}
      bot={data.bots.find((item) => item.id === routine.botId)} canRun={!data.pausedAll}
      fallback={data.bots.find((item) => item.id === routine.botId)?.webhook?.shown} onTest={() => routine.form.id ? hookTest(routine.botId, routine.form.id) : Promise.resolve(null)} onSecret={() => { if (routine.form.id) hookSecret(routine.botId, routine.form.id); }} /></BotSheet>}
    {runs && <BotSheet onClose={() => setRuns(null)}><RunsList bot={runs.bot} runs={runs.runs} busy={busy} pausedAll={data.pausedAll} error={error} onClose={() => setRuns(null)}
      onRunAgain={(routineId) => void runNow(runs.bot.id, routineId).then((done) => { if (done) void history(runs.bot); })} onOpenChat={() => open(runs.bot)} /></BotSheet>}
    {!data.bots.length && <div className="ui-card bot-empty"><div className="ui-empty"><BotIcon aria-hidden="true" /><strong>No bots yet</strong>
      <p>A bot is an agent with a name, its own instructions and one chat that stays, such as a release manager that checks the build every morning.</p>
      <button type="button" className="button primary" aria-keyshortcuts="N" title="New bot (N)" onClick={newBot}><Plus aria-hidden="true" />New bot</button></div></div>}
    {roster}
  </section>;
}

/** Whether a "What it learned" choice changed the bot's skills: a learned skill saved, or one undone (the host's `learn`, service.ts). */
export const learnedSkillChange = (action: string, kind?: LearnedItem['kind']) => action === 'bot-skill-save' || (action === 'bot-learning-undo' && kind === 'skill');
/** Why Run now, Run again and Save and run now are off while every bot is paused: said beside them, not only in a tooltip. */
export const PAUSED_ALL_RUN = 'Every bot is paused, so nothing runs now. Resume all on the Bots page to run it.';
/** On a paused bot's card: what Pause holds and what it does not (Run now is a person's choice, so it still runs one: service.ts). */
export const PAUSED_NOTE = 'Paused: its routines do not run on their own. Run now still runs one.';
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

export function BotsRoster({ data, agents, busy, local, removingRoutine, started, act, open, settings, history, runNow, review, editRoutine, newRoutine, setSecret, setRemovingRoutine }: { data: BotData; agents: ReturnType<typeof useAgentStore.getState>['agents']; busy: boolean; local: string; removingRoutine: string | null; started: { routineId: string; text: string } | null;
  act: (request: Parameters<typeof workbench>[0], after?: (value: BotData & Partial<BotSaved>) => void) => Promise<boolean>; open: (view: BotView) => void; settings: (view: BotView) => void; history: (view: BotView) => void; runNow: (botId: string, routineId: string) => void;
  review: (view: Pick<BotView, 'id' | 'name'>, routineId: string, routine: string, skill: BotSkill) => void; editRoutine: (view: BotView, item: Routine) => void; newRoutine: (view: BotView) => void; setSecret: (secret: BotSaved['secret']) => void; setRemovingRoutine: (id: string | null) => void }) {
    return <div className="bots-roster">{data.bots.map((view) => <article key={view.id} className={`ui-card bot-card ${engineTone(view.engine)} ${view.state}`} aria-label={view.name}>
      <div className="bot-card-head"><BotAvatar bot={view} /><div className="bot-card-name"><h2 title={view.name}>{view.name}</h2>{view.title && <small title={view.title}>{view.title}</small>}
        <small><span className="bot-engine">{view.engine.engine === 'custom' ? agents.find((agent) => agent.id === (view.engine as { agent: string }).agent)?.look.name ?? 'Custom agent' : ENGINE_NAMES[view.engine.engine]}</span>{view.engine.model ? ` · ${view.engine.model}` : ''} · {LEVELS[view.permissions]}</small></div>
        <span className={`ui-badge ${stateTone(view)}`}>{STATE[view.state]}</span></div>
      <p className="ui-hint">{view.lastRun ? `Last run ${when(view.lastRun.endedAt ?? view.lastRun.at)}: ${RESULT[view.lastRun.result]}.` : 'No runs yet.'} {view.nextAt ? `Next: ${when(view.nextAt)}.` : ''}</p>
      {view.discord?.on && <p className="ui-hint">Posts to Discord{view.discord.channel ? ` in #${view.discord.channel}` : ', once its channel is made'}{view.discord.talk && view.engine.engine === 'claude' && view.discord.channel ? '; you can write to it there' : ''}.</p>}
      {view.discord?.note && <p className="error-message bot-routine-note" role="status">{view.discord.note}</p>}
      {view.handoff && view.handoff.acceptsFrom.length > 0 && <p className="ui-hint">Takes jobs from {view.handoff.acceptsFrom.map((id) => data.bots.find((item) => item.id === id)?.name).filter(Boolean).join(', ')}{view.handoff.paused ? ' (paused)' : ''}.</p>}
      {view.paused && !data.pausedAll && <p className="ui-hint">{PAUSED_NOTE}</p>}
      <BotLearningNote view={view} onOpen={() => settings(view)} onReview={(offered) => review(view, offered.routineId, offered.routine, offered.skill)} />
      <div className="bot-card-actions">
        {botHasChat(view.engine.engine) && <button type="button" className="button secondary small" onClick={() => open(view)}><MessageSquare aria-hidden="true" />Open chat</button>}
        <button type="button" className="quiet-button small" disabled={busy} onClick={() => void act({ action: 'bot-pause', id: view.id, paused: !view.paused })}>{view.paused ? <><Play aria-hidden="true" />Resume</> : <><Pause aria-hidden="true" />Pause</>}</button>
        <button type="button" className="quiet-button small" onClick={() => settings(view)}><Settings2 aria-hidden="true" />Settings</button>
        <button type="button" className="quiet-button small" onClick={() => void history(view)}><History aria-hidden="true" />Runs</button>
      </div>
      {!view.routines.length && <p className="ui-hint">No routines yet. A routine runs it on a schedule or when something happens on GitHub.</p>}
      {view.routines.length > 0 && <ul className="ui-list bot-routines">{view.routines.map((item) => <li key={item.id} className="ui-row">
        <span className="ui-row-main"><strong>{item.name}</strong><small>{triggerWords(item, local)} · {WHERE_SHORT[routineTargets(view.engine.engine).includes(item.target) ? item.target : routineTargets(view.engine.engine)[0]]}{item.paused ? ' · paused' : ''}{item.pausedUntil && Date.parse(item.pausedUntil) > Date.now() ? ` · rate limited until ${when(item.pausedUntil)}` : ''}</small>
          {view.routineNext[item.id] && <small>Next: {when(view.routineNext[item.id]!)}</small>}
          {view.runnerProblem?.[item.id] && <small className="error-message">Won’t run while Trace is closed: {view.runnerProblem[item.id]}</small>}</span>
        {removingRoutine === item.id ? <ConfirmStep question={`Delete routine ${item.name}? Its past runs stay in Runs.`} action="Delete routine" busy={busy} onCancel={() => setRemovingRoutine(null)} onConfirm={() => { setRemovingRoutine(null); void act({ action: 'bot-routine-delete', botId: view.id, routineId: item.id }); }} />
          : <span className="scheduled-job-actions">
            <button type="button" className="button secondary small" aria-label={`Run now, ${item.name}`} disabled={busy || data.pausedAll} title={data.pausedAll ? 'Every bot is paused: resume them to run' : undefined} onClick={() => void runNow(view.id, item.id)}><Play aria-hidden="true" />Run now</button>
            <button type="button" className="quiet-button small" aria-label={`Edit ${item.name}`} onClick={() => editRoutine(view, item)}>Edit</button>
            {item.trigger.kind === 'webhook' && <button type="button" className="quiet-button small" aria-label={`New secret for ${item.name}`} disabled={busy} onClick={() => void act({ action: 'bot-routine-secret', botId: view.id, routineId: item.id }, (value) => { if (value.secret) setSecret(value.secret); })}>New secret</button>}
            <button type="button" className="icon-button" aria-label={`Delete routine ${item.name}`} disabled={busy} onClick={() => setRemovingRoutine(item.id)}><Trash2 size={14} aria-hidden="true" /></button>
          </span>}
        {started?.routineId === item.id && <small className="ui-hint bot-routine-note" role="status">{started.text} <button type="button" className="quiet-button small" onClick={() => void history(view)}>Runs</button></small>}
        {view.secretLost?.includes(item.id) && <small className="error-message bot-routine-note" role="status">This web request’s secret can’t be read on this computer: make a new secret.</small>}</li>)}</ul>}
      <button type="button" className="quiet-button small" onClick={() => newRoutine(view)}><Plus aria-hidden="true" />Add routine</button>
    </article>)}</div>;
}

/**
 * A bot's runs, newest first, in its sheet: each with its result as a badge, when and why it ran, Trace's note, its answer,
 * and, for one that failed, was rate limited or was missed, Run again and Open chat. Several routines: a filter by routine.
 */
export function RunsList({ bot, runs, busy, pausedAll, error, onClose, onRunAgain, onOpenChat }: { bot: BotView; runs: BotRun[]; busy: boolean; pausedAll: boolean; error?: string; onClose: () => void; onRunAgain: (routineId: string) => void; onOpenChat: () => void }) {
  const [only, setOnly] = useState(''); const shown = only ? runs.filter((run) => run.routineId === only) : runs;
  const name = (run: BotRun) => bot.routines.find((item) => item.id === run.routineId)?.name ?? (run.routineId === bot.handoff?.routineId ? HANDOFF_ROUTINE : 'A deleted routine');
  return <section className="bot-editor bot-sheet-form" aria-label={`Runs of ${bot.name}`}>
    <SheetHead title={`Runs · ${bot.name}`} bot={bot} onClose={onClose} />
    <div className="bot-sheet-body">
      {bot.routines.length > 1 && <label className="ui-field bot-runs-filter">Show<select aria-label="Runs of routine" value={only} onChange={(e) => setOnly(e.target.value)}><option value="">Every routine</option>{bot.routines.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      {!shown.length ? <p className="ui-hint">No runs yet.</p> : <ul className="ui-list bot-runs">{shown.map((run) => { const again = ['failed', 'limited', 'missed'].includes(run.result); const routine = bot.routines.some((item) => item.id === run.routineId); return <li key={run.id} className="ui-row"><span className="ui-row-main">
        <strong className="bot-run-title">{name(run)} <span className={`ui-badge ${RESULT_TONE[run.result]}`}>{RESULT[run.result]}</span></strong>
        <small>{when(run.startedAt ?? run.at)} · {run.trigger}{run.where ? ` · ${run.where === 'runner' ? 'in the background runner' : WHERE_SHORT[run.where]}` : ''}{run.usage ? ` · ${tokenWords(run.usage.input + run.usage.output)}${run.usage.costUsd !== undefined ? `, $${run.usage.costUsd.toFixed(3)}` : ''}` : ''}</small>
        {run.note && <small className={run.result === 'failed' || run.result === 'limited' ? 'error-message' : 'ui-hint'}>{run.note}</small>}
        {run.summary && <details><summary>Answer</summary><p className="bot-run-summary">{run.summary}</p></details>}
        {again && (routine || botHasChat(bot.engine.engine)) && <span className="bot-pick-actions">
          {routine && <button type="button" className="button secondary small" disabled={busy || pausedAll} title={pausedAll ? 'Every bot is paused: resume them to run' : undefined} onClick={() => onRunAgain(run.routineId)}><Play aria-hidden="true" />Run again</button>}
          {botHasChat(bot.engine.engine) && <button type="button" className="quiet-button small" onClick={onOpenChat}><MessageSquare aria-hidden="true" />Open chat</button>}</span>}
      </span></li>; })}</ul>}
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
      {pausedAll && shown.some((run) => ['failed', 'limited', 'missed'].includes(run.result)) && <small className="ui-hint" role="status">{PAUSED_ALL_RUN}</small>}
      <div className="ui-actions"><button type="button" className="button secondary" onClick={onClose}>Close</button></div></footer>
  </section>;
}

/** On a bot's card: lessons waiting for the person, and each skill offered, "Save how <bot> does <routine> as a skill?". */
export function BotLearningNote({ view, onOpen, onReview }: { view: Pick<BotView, 'name' | 'learning'>; onOpen: () => void; onReview: (offer: NonNullable<BotView['learning']>['offers'][number]) => void }) {
  const learning = view.learning; if (!learning || !learning.pending && !learning.offers.length) return null;
  return <div className="bot-learned-note">
    {learning.pending > 0 && <p className="ui-hint"><Sparkles size={14} aria-hidden="true" /> {learning.pending === 1 ? '1 lesson waits' : `${learning.pending} lessons wait`} for you to approve. <button type="button" className="quiet-button small" onClick={onOpen}>What it learned</button></p>}
    {learning.offers.map((offered) => <p key={offered.routineId} className="ui-hint"><Sparkles size={14} aria-hidden="true" /> Save how {view.name} does “{offered.routine}” as a skill? <button type="button" className="button secondary small" onClick={() => onReview(offered)}>Review skill</button></p>)}
  </div>;
}
const LEARNED_KIND: Record<LearnedItem['kind'], string> = { lesson: 'Lesson', skill: 'Skill' };
const LEARNED_STATUS: Record<LearnedItem['status'], [string, string]> = { saved: ['In effect', 'success'], pending: ['Waiting for you', 'warning'], offered: ['Offered', 'accent'], undone: ['Undone', 'neutral'] };
/**
 * "What <bot> learned" (docs/bots.md, section 12): every lesson, waiting lesson, offered skill and learned skill, with the
 * run it came from, its date and kind; Undo, Approve and Dismiss. The text was screened on the host before it came here.
 */
export function LearnedList({ name, view, busy, onSwitch, onApprove, onDismiss, onUndo, onReview }: { name: string; view: BotLearningView; busy: boolean; onSwitch: (on: boolean) => void; onApprove: (item: LearnedItem) => void; onDismiss: (item: LearnedItem) => void; onUndo: (item: LearnedItem) => void; onReview: (item: LearnedItem) => void }) {
  return <section className="bot-section bot-learned" aria-label={`What ${name} learned`}>
    <h3>What {name} learned</h3>
    <label className="ui-check"><input type="checkbox" checked={view.on} disabled={busy} onChange={(e) => onSwitch(e.target.checked)} />Learn from runs</label>
    <p className="ui-hint">Each routine run may end with up to 3 lessons, saved as notes in {name}’s memory. Lessons from GitHub or a webhook wait here for you first. After 3 clean runs of a routine, {name} offers to keep how it does it as a skill. Learning never changes its permissions, folder, apps or routines.</p>
    {!view.items.length ? <p className="ui-hint">Nothing learned yet.</p> : <ul className="ui-list">{view.items.map((item) => { const [status, tone] = LEARNED_STATUS[item.status]; return <li key={item.id} className="ui-row">
      <span className="ui-row-main"><strong>{LEARNED_KIND[item.kind]} · {item.routine} <span className={`ui-badge ${tone}`}>{status}</span></strong>
        <small>{when(item.at)}{item.run ? ` · from the run of ${when(item.run.at)}` : ''}</small>
        <p className="bot-run-summary">{item.skill && item.status !== 'offered' ? `${item.skill.name}: ${item.text}` : item.text}</p></span>
      <span className="scheduled-job-actions">
        {item.status === 'saved' && <button type="button" className="quiet-button small" disabled={busy} onClick={() => onUndo(item)}>Undo</button>}
        {item.status === 'pending' && <button type="button" className="button secondary small" disabled={busy} onClick={() => onApprove(item)}>Approve</button>}
        {item.status === 'offered' && <button type="button" className="button secondary small" disabled={busy} onClick={() => onReview(item)}>Review skill</button>}
        {(item.status === 'pending' || item.status === 'offered') && <button type="button" className="quiet-button small" disabled={busy} onClick={() => onDismiss(item)}>Dismiss</button>}
      </span></li>; })}</ul>}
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
export function BotEditor({ form, setForm, agents, bots = [], busy, error, onSave, onCancel, onTest = () => Promise.resolve(null), onSecret = () => {}, discord, remove, children }: { form: BotForm; setForm: (form: BotForm) => void; agents: { id: string; name: string }[]; /** The bots there are, which may hand it work. */ bots?: { id: string; name: string }[]; busy: boolean; error?: string; onSave: () => void; onCancel: () => void;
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
          <label className="ui-field">Name<input aria-label="Bot name" required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="For example: Ops" /></label>
          <label className="ui-field">Title<input aria-label="Bot title" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="For example: Release manager" /></label>
        </div>
        <fieldset className="bot-avatar-pick"><legend>Picture</legend><BotAvatar bot={form} />
          {BOT_COLORS.map((color) => <button key={color} type="button" className={`bot-color ${botTone(color)}`} aria-label={`Colour ${botColorName(color)}`} aria-pressed={form.avatar.kind === 'initial' && form.avatar.color === color} onClick={() => setForm({ ...form, avatar: { kind: 'initial', color } })} />)}
          {/* A button that opens the file box: a label around a hidden input could not be reached with Tab (the 1.72 audit). */}
          <button type="button" className="button secondary small" onClick={() => file.current?.click()}>Picture…</button><input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden tabIndex={-1} onChange={(e) => { picture(e.target.files?.[0]); e.target.value = ''; }} />{problem && <small className="error-message">{problem}</small>}</fieldset>
      </Section>
      <Section title="Agent and folder">
        <div className="task-form-pair">
          <BotAgentField engine={form.engine} agents={agents} onChange={(engine) => setForm({ ...form, engine })} />
          <BotModelField engine={form.engine} directory={directory} onChange={(model) => setForm({ ...form, engine: { ...form.engine, model } })} />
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
 * tells; a web address folds under More. Save, and Save and run now: a paused routine runs too (Run now is a person's
 * choice, service.ts), off only while every bot is paused, and then the reason is said beside it.
 */
export function RoutineEditor({ form, engine, hook, setForm, busy, error, onSave, onCancel, fallback, bot, canRun = true, onTest = () => Promise.resolve(null), onSecret = () => {} }: { form: RoutineForm; engine: BotEngine['engine']; hook?: BotData['webhook']; setForm: (form: RoutineForm) => void; busy: boolean; error?: string; onSave: (run?: boolean) => void; onCancel: () => void;
  /** Its bot, named in the title. */ bot?: Pick<BotView, 'name' | 'avatar'>; /** Run now is allowed (not while every bot is paused). */ canRun?: boolean;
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
        {form.allowed && (allowance.length ? <><small className="ui-hint">On its own it may {commandWords(allowance)} without asking, as its template allows. Edits to this instruction remove the read-only commands it may run.</small><ForDevelopers><small className="ui-hint">On its own it may run {commandList(allowance)} without asking.</small></ForDevelopers></>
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
      {(why || !canRun) && <small className="ui-hint" role="status">{why || PAUSED_ALL_RUN}</small>}
      <div className="ui-actions"><button className="button primary" disabled={busy || Boolean(why)}>{form.id ? 'Save routine' : 'Add routine'}</button>
        <button type="button" className="button secondary" disabled={busy || Boolean(why) || !canRun} title={!canRun ? 'Every bot is paused: resume them to run' : undefined} onClick={() => onSave(true)}><Play aria-hidden="true" />{form.id ? 'Save and run now' : 'Add and run now'}</button>
        <button type="button" className="quiet-button" onClick={onCancel}>Cancel</button></div></footer>
  </form>;
}
