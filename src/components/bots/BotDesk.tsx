import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Copy, Play, Plus, Settings2, Users, X } from 'lucide-react';
import { routineTargets, type BotData, type BotEngine, type BotRun, type BotSkill, type BotView, type Routine } from '../../../shared/bots';
import type { BotLearningView, LearnedItem } from '../../../shared/bot-learning';
import { botDoing, botDoingKind, botProblem, botWaiting, countWords, OWN_TEAM, type BotDoing, type BotTeam } from '../../../shared/bot-teams';
import { botRole, roleWords } from '../../../shared/bot-roles';
import { BOT_TABS, type BotStore, type BotTab } from '../../state/bot-store';
import { BotAvatar, firedWords, LEVELS, PAUSED_ALL_RUN, pausedNote, RESULT, RESULT_TONE, runName, triggerWords, WHERE_SHORT, when } from '../BotsPanel';
import { focusSoon } from '../focus-return';
import { Switch } from '../Switch';

/**
 * The Bots page's details (docs/bots.md, section 20): beside a bot, its About, Routines, Memory and Work, as tabs in a
 * narrow panel and all four in two columns in a wide one; beside a team's overview, what needs the person, what comes
 * next and the latest work. Everything here is drawn from what it is given, so it is tested without a window.
 */
/** What the page's parts ask for: the host's actions, the sheets kept from the page before (a bot's settings, a routine, its runs, a skill offered), and where to go. */
export interface BotActions {
  pause(bot: BotView): void; openChat(bot: BotView): void; runNow(bot: BotView, routine: Routine, docker?: boolean): void;
  /** Stop (docs/bots.md, section 22): what it is doing now stops, its run recorded "Stopped by you."; and a chat run's message shown where it is in its conversation. */
  stop(bot: BotView): void; showInChat(bot: BotView, run: BotRun): void;
  toggleRoutine(bot: BotView, routine: Routine): void; deleteRoutine(bot: BotView, routine: Routine): void; newSecret(bot: BotView, routine: Routine): void;
  editJob(bot: BotView): void; draftJob(bot: BotView, text: string): void; cancelJob(bot: BotView): void; saveJob(bot: BotView): void;
  approve(bot: BotView, item: LearnedItem): void; dismiss(bot: BotView, item: LearnedItem): void; undo(bot: BotView, item: LearnedItem): void;
  /** A skill offered, from the bot's list or from what the bots' list carries of it: its text opens to be read and edited before it is saved. */ review(bot: BotView, offer: { routineId: string; routine: string; skill?: BotSkill }): void;
  settings(bot: BotView): void; editRoutine(bot: BotView, routine: Routine): void; newRoutine(bot: BotView): void; history(bot: BotView): void;
  pickTeam(key: string): void; /** A bot's id or TEAM_OVERVIEW; `tab`: with that tab of its details, opened. */ go(member: string, tab?: BotTab): void;
  /** A tab pressed, or reached with the arrow keys (`focus`). */ pickTab(tab: BotTab, focus?: boolean): void; /** A fact pressed: that part of the details, opened where they are not beside the page. */ openTab(tab: BotTab): void;
  togglePanel(): void; closePanel(): void;
  /** Teams (docs/bots.md, section 21): Add a team and Add a bot open their dialogs; New bot is the wizard of ready-made routines; a team is paused or resumed, or removed with all its bots. */
  addTeam(): void; addBot(team: BotTeam<BotView>): void; newBot(): void; pauseTeam(team: BotTeam<BotView>, paused: boolean): void; /** Asks first (a dialog that says how many bots go with it). */ removeTeam(team: BotTeam<BotView>): void;
  /** The team's inbox folder dialog (section 23.14). */ inboxTeam(team: BotTeam<BotView>): void;
  /** A bot leads its team, or no longer does; is removed (`next`: who leads the team after it, when it led); or, not in a project, is copied to a team. */
  reviewFiles?(bot: BotView, enabled: boolean, checks?: boolean): void;
  setLead(bot: BotView, leads: boolean): void; removeBot(bot: BotView, next?: string | null): void; copyToTeam(bot: BotView): void;
  /** The Team room's "Choose a team lead" (docs/bots.md, section 23): whether the bot leads now. */ makeLead(bot: BotView): Promise<boolean>;
}
/** A control that is busy stays focusable (a disabled one drops the keyboard's place): it says so, and the store ignores a second press. */
export const whileBusy = (busy: boolean) => busy ? { 'aria-disabled': true as const } : {};

/** A bot's picture with a mark at its corner of what it is doing; the words beside it say the same, so the mark is not read out. */
export function BotFace({ bot, size = 40, doing }: { bot: Pick<BotView, 'name' | 'avatar'>; size?: number; doing?: BotDoing }) {
  return <span className="bot-face" aria-hidden="true"><BotAvatar bot={bot} size={size} />{doing && doing !== 'idle' && <i className={`bot-dot ${doing}`} />}</span>;
}
/** The team's own mark, where a bot has its picture. */
export function TeamMark({ size }: { size?: 'small' | 'large' }) { return <span className={`ui-avatar accent${size ? ` ${size}` : ''}`} aria-hidden="true"><Users /></span>; }
/** A part of the details: a small heading, its one action, and what it holds. */
function Sec({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) { return <div className="bot-sec"><div className="bot-sec-head"><h4>{title}</h4>{action}</div>{children}</div>; }
/** A lesson's lines: one run's waiting item can hold up to three, shown together as the run wrote them. */
const lessonLines = (item: Pick<LearnedItem, 'text'>) => item.text.split('\n').map((line) => line.trim()).filter(Boolean);
function Lines({ lines }: { lines: string[] }) { return lines.length === 1 ? <p className="bot-item-body">{lines[0]}</p> : <ul className="bot-item-body">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>; }
const lessonFrom = (item: Pick<LearnedItem, 'routine' | 'run' | 'at'>) => `From ${item.routine}, ${when(item.run?.at ?? item.at)}`;

/** A lesson that waits for the person: whose it is, its lines, the run it came from, Approve and Dismiss (`bot-learning-approve`, `-dismiss`). */
export function LessonCard({ bot, item, busy, actions }: { bot: BotView; item: LearnedItem; busy: boolean; actions: Pick<BotActions, 'approve' | 'dismiss'> }) {
  const lines = lessonLines(item); const what = lines.length === 1 ? 'this lesson' : `these ${lines.length} lessons`;
  return <div className="bot-ask"><p className="bot-ask-head"><BotFace bot={bot} size={20} /><strong>{bot.name} wants to keep {what}</strong></p>
    <Lines lines={lines} /><p className="bot-item-sub">{lessonFrom(item)}</p>
    <div className="bot-item-acts"><button type="button" className="button primary small" aria-label={`Approve ${what} from ${item.routine}`} {...whileBusy(busy)} onClick={() => actions.approve(bot, item)}>Approve</button>
      <button type="button" className="button secondary small" aria-label={`Dismiss ${what} from ${item.routine}`} {...whileBusy(busy)} onClick={() => actions.dismiss(bot, item)}>Dismiss</button></div></div>;
}

/** What comes next in a team: each routine that is on, the timed ones first by their next time, then the ones an event starts. */
export function comingUp(bots: readonly BotView[]): { bot: BotView; routine: Routine; at: string | null }[] {
  const list = bots.flatMap((bot) => bot.routines.filter((routine) => !routine.paused).map((routine) => ({ bot, routine, at: bot.routineNext[routine.id] ?? null })));
  return list.sort((a, b) => Number(!a.at) - Number(!b.at) || (a.at ?? '').localeCompare(b.at ?? ''));
}
/** A team's latest work: each bot's last run (the list carries it), newest first. */
export function latestWork(bots: readonly BotView[]): { bot: BotView; run: BotRun }[] {
  const time = (run: BotRun) => run.endedAt ?? run.startedAt ?? run.at;
  return bots.flatMap((bot) => bot.lastRun ? [{ bot, run: bot.lastRun }] : []).sort((a, b) => time(b.run).localeCompare(time(a.run)));
}
const TEAM_ROWS = 8;
/** A team's three lists: Needs you (lessons waiting, across its bots), Coming up and Latest work. Beside the page, and in it where the details are not shown. */
export function TeamSections({ team, pausedAll, learned, busy, local, actions }: { team: BotTeam<BotView>; pausedAll: boolean; learned: BotStore['learned']; busy: boolean; local: string; actions: Pick<BotActions, 'approve' | 'dismiss' | 'go' | 'review'> }) {
  const waiting = team.bots.filter((bot) => bot.learning?.pending); const offering = team.bots.filter((bot) => bot.learning?.offers.length); const wrong = team.bots.filter((bot) => botProblem(bot));
  const next = comingUp(team.bots); const work = latestWork(team.bots);
  return <div className="bot-team-secs">
    <Sec title="Needs you">{!waiting.length && !offering.length && !wrong.length && <p className="bot-none">Nothing is waiting for you. A bot asks here before it keeps a lesson that came from GitHub, another program or a Daily standup, or saves a skill.</p>}
      {/* What Trace could not do for a bot: said here in a few words, whichever tab is open; the whole note is in the bot's details. */}
      {wrong.length > 0 && <ul className="bot-list">{wrong.map((bot) => <li key={bot.id}><button type="button" className="bot-item" onClick={() => actions.go(bot.id, bot.discord?.note && !bot.secretLost?.length && !Object.keys(bot.runnerProblem ?? {}).length ? 'about' : 'routines')}>
        <span className="bot-item-head"><BotFace bot={bot} size={20} /><strong>{bot.name} needs you</strong></span><span className="bot-item-sub">{botProblem(bot)}.</span></button></li>)}</ul>}
      {waiting.map((bot) => { const items = learned[bot.id]?.items.filter((item) => item.status === 'pending'); return items ? items.map((item) => <LessonCard key={item.id} bot={bot} item={item} busy={busy} actions={actions} />)
        : <p key={bot.id} className="bot-none">Reading what {bot.name} wants to keep…</p>; })}
      {/* A skill offered after clean runs: the bots' list carries it, so it shows without the bot's own list being read. */}
      {offering.length > 0 && <ul className="bot-list">{offering.flatMap((bot) => bot.learning!.offers.map((offer) => <li key={`${bot.id}-${offer.routineId}`} className="bot-item"><span className="bot-item-head"><BotFace bot={bot} size={20} /><strong>Save how {bot.name} does “{offer.routine}” as a skill?</strong></span>
        <span className="bot-item-acts"><button type="button" className="button secondary small" aria-label={`Review skill from ${offer.routine}, ${bot.name}`} onClick={() => actions.review(bot, offer)}>Review skill</button></span></li>))}</ul>}</Sec>
    <Sec title="Coming up">{!next.length ? <p className="bot-none">No routines yet. A routine is a job a bot does without being asked.</p>
      : <ul className="bot-list">{next.slice(0, TEAM_ROWS).map(({ bot, routine, at }) => <li key={routine.id}><button type="button" className="bot-item" onClick={() => actions.go(bot.id, 'routines')}>
        <span className="bot-item-head"><BotFace bot={bot} size={20} /><strong>{routine.name}</strong>{bot.state === 'paused' && <span className="ui-badge neutral">Paused</span>}</span>
        <span className="bot-item-sub">{bot.name}. {at ? when(at) : triggerWords(routine, local)}</span></button></li>)}</ul>}
      {next.length > TEAM_ROWS && <p className="ui-hint">And {countWords(next.length - TEAM_ROWS, 'more routine')}, under each bot’s Routines.</p>}</Sec>
    <Sec title="Latest work">{!work.length ? <p className="bot-none">No work yet. Each bot’s last run is listed here.</p>
      : <ul className="bot-list">{work.slice(0, TEAM_ROWS).map(({ bot, run }) => <li key={run.id}><button type="button" className="bot-item" onClick={() => actions.go(bot.id, 'work')}>
        <span className="bot-item-head"><BotFace bot={bot} size={20} /><strong>{runName(bot, run)}</strong><span className={`ui-badge ${RESULT_TONE[run.result]}`}>{RESULT[run.result]}</span></span>
        {run.note && <span className="bot-item-sub">{run.note}</span>}<span className="bot-item-sub">{bot.name}. {when(run.endedAt ?? run.startedAt ?? run.at)}</span></button></li>)}</ul>}
      {pausedAll && work.length > 0 && <p className="ui-hint">Every bot is paused, so nothing new runs.</p>}</Sec>
  </div>;
}
/** The details beside a team's overview. */
export function TeamDesk({ team, pausedAll, learned, busy, local, actions }: Parameters<typeof TeamSections>[0]) {
  return <aside className="bot-desk" aria-label="About this team">
    <div className="bot-desk-top"><TeamMark size="large" /><div className="bot-desk-title"><h2 tabIndex={-1} data-bot-fallback>{team.name}</h2><p>{countWords(team.bots.length, 'bot')} in this team</p></div></div>
    <div className="bot-panels team"><TeamSections team={team} pausedAll={pausedAll} learned={learned} busy={busy} local={local} actions={actions} /></div>
  </aside>;
}

/** A routine's last run among the bot's runs (newest first), in words; nothing until the runs are read. */
export function lastRunWords(runs: readonly BotRun[] | undefined, routineId: string): string {
  if (!runs) return ''; const last = runs.find((run) => run.routineId === routineId && run.result !== 'queued');
  return last ? `Last run ${when(last.endedAt ?? last.startedAt ?? last.at)}: ${RESULT[last.result]}.` : 'Not run yet.';
}
/** The tab an arrow key, Home or End moves to from `tab`; none for another key. */
export function tabAfter(tab: BotTab, key: string): BotTab | null {
  const ids = BOT_TABS.map(([id]) => id); const at = ids.indexOf(tab);
  return key === 'Home' ? ids[0] : key === 'End' ? ids[ids.length - 1] : key === 'ArrowRight' ? ids[(at + 1) % ids.length] : key === 'ArrowLeft' ? ids[(at + ids.length - 1) % ids.length] : null;
}
export interface BotDeskProps { bot: BotView; /** The team it is in. */ team: BotTeam<BotView>; data: Pick<BotData, 'bots' | 'pausedAll'>; learned?: BotLearningView; runs?: BotRun[]; tab: BotTab; busy: boolean; started: BotStore['started']; local: string;
  /** The bot's job as it is being rewritten; none while it is only shown. */ jobDraft?: string; agentName: (engine: BotEngine) => string; actions: BotActions }

/**
 * Remove asks first, in place of its button (the approved mock-up's confirm): what goes with the bot, who leads the team
 * next when it led it and others are left, Remove and Keep. Keep has the focus as it opens; Escape keeps.
 */
export function RemoveBotQuestion({ bot, others, next, busy, onNext, onRemove, onKeep }: { bot: BotView; others: readonly BotView[]; next: string; busy: boolean; onNext(id: string): void; onRemove(): void; onKeep(): void }) {
  return <div className="bot-confirm" role="group" aria-label={`Remove ${bot.name}?`} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onKeep(); } }}>
    <p>Remove {bot.name}? Its chat and its routines go with it, and what it learned is retired. You can undo this for a few seconds.</p>
    {bot.lead && others.length > 0 && <label className="ui-field">Who leads the team next?<select aria-label="Who leads the team next?" value={next} onChange={(event) => onNext(event.target.value)}><option value="">Nobody for now</option>{others.map((item) => <option key={item.id} value={item.id}>{item.name}, {roleWords(item.role)}</option>)}</select></label>}
    <div className="bot-form-end start"><button type="button" className="button danger small" {...whileBusy(busy)} onClick={onRemove}>Remove {bot.name}</button><button type="button" className="button secondary small" autoFocus onClick={onKeep}>Keep</button></div></div>;
}
/** About: its job (instructions, edited here), how it runs (read here; All settings opens the bot's whole settings) and its skills. */
function AboutPanel({ bot, team, data, busy, jobDraft, agentName, actions }: BotDeskProps) {
  const givers = bot.handoff?.acceptsFrom.map((id) => data.bots.find((item) => item.id === id)?.name).filter(Boolean) ?? [];
  // Remove asks first, in place; the question is this bot's own (another bot chosen meanwhile shows none).
  const [asking, setAsking] = useState<string | null>(null); const [next, setNext] = useState(''); const removing = asking === bot.id;
  const own = team.key === OWN_TEAM; const others = team.bots.filter((item) => item.id !== bot.id); const lead = team.bots.find((item) => item.id === team.lead) ?? null;
  const keep = () => { setAsking(null); focusSoon(() => document.getElementById('bot-remove')); };
  return <>
    <Sec title="Its job" action={jobDraft === undefined && <button type="button" id="bot-job-edit" className="button secondary small" aria-label="Edit its job" onClick={() => actions.editJob(bot)}>Edit</button>}>
      {jobDraft === undefined ? (bot.instructions.trim() ? <div className="bot-brief">{bot.instructions}</div> : <p className="bot-none">No job written yet. Edit says what {bot.name} should do.</p>)
        : <form className="bot-form" onSubmit={(event) => { event.preventDefault(); actions.saveJob(bot); }}>
          <label className="ui-field">What should {bot.name} do, in your own words?<textarea id="bot-job" rows={6} maxLength={20000} value={jobDraft} onChange={(event) => actions.draftJob(bot, event.target.value)} /></label>
          <div className="bot-form-end"><button type="button" className="button secondary small" onClick={() => actions.cancelJob(bot)}>Cancel</button><button className="button primary small" {...whileBusy(busy)}>Save</button></div></form>}
    </Sec>
    <Sec title="How it runs" action={<button type="button" className="button secondary small" onClick={() => actions.settings(bot)}><Settings2 aria-hidden="true" />All settings</button>}>
      <dl className="bot-kv">
        <dt>Name</dt><dd>{bot.name}{bot.title && <small>{bot.title}</small>}</dd>
        <dt>Agent</dt><dd>{agentName(bot.engine)}</dd>
        <dt>Model</dt><dd>{bot.engine.model || 'The agent’s default'}{bot.engine.effort && ' · ' + bot.engine.effort}</dd>
        <dt>Works in</dt><dd>{bot.folder.kind === 'own' ? 'Its own folder, with its own memory' : bot.folder.directory}{bot.teamDirectory && <small>A copy of {bot.teamDirectory}, whose team it is in.</small>}{bot.copyNote && <small>{bot.copyNote}</small>}</dd>
        <dt>Permissions</dt><dd>Its chat: {LEVELS[bot.permissions]}<small>Its routines: {LEVELS[bot.routineLevel]}</small></dd>
        <dt>Limits</dt><dd>{bot.budgets.runsPerDay} {bot.budgets.runsPerDay === 1 ? 'run' : 'runs'} a day, {bot.budgets.minutesPerRun} {bot.budgets.minutesPerRun === 1 ? 'minute' : 'minutes'} each<small>Limits stop a bot that has gone wrong from running all day.</small></dd>
      </dl>
      {bot.discord?.on && <p className="ui-hint">Posts to Discord{bot.discord.channel ? ` in #${bot.discord.channel}` : ', once its channel is made'}{bot.discord.talk && bot.engine.engine === 'claude' && bot.discord.channel ? '; you can write to it there' : ''}.</p>}
      {bot.discord?.note && <p className="error-message" role="status">{bot.discord.note}</p>}
      {givers.length > 0 && <p className="ui-hint">Takes jobs from {givers.join(', ')}{bot.handoff?.paused ? ' (paused)' : ''}.</p>}
    </Sec>
    <Sec title="Skills">{!bot.skills.length ? <p className="bot-none">No skills yet. A skill is a how-to the bot follows every time. Add one in All settings.</p>
      : <ul className="bot-list">{bot.skills.map((skill, index) => <li key={`${index}-${skill.name}`} className="bot-item"><span className="bot-item-head"><strong>{skill.name}</strong></span>{skill.description && <span className="bot-item-sub">{skill.description}</span>}</li>)}</ul>}</Sec>
    {/* Its place in its team: its role, and who leads. What a lead does is said: a Team room message that names no bot goes to it (docs/bots.md, section 23). */}
    {own ? <Sec title="Not in a project"><p className="bot-none">{bot.name} works in a folder of its own, so it is in no team. A copy of it can join a project’s team; {bot.name} itself stays here.</p>
        <div className="bot-item-acts"><button type="button" className="button secondary small" onClick={() => actions.copyToTeam(bot)}><Copy aria-hidden="true" />Copy to a team</button></div></Sec>
      : <Sec title="In the team"><dl className="bot-kv"><dt>Role</dt><dd>{botRole(bot.lead ? 'lead' : bot.role).name}<small>{bot.lead ? `${bot.name} leads the ${team.name} team.` : lead ? `${lead.name} leads the ${team.name} team.` : `The ${team.name} team has no lead yet.`} The lead answers what you ask in the team room, or hands it to the right bot.</small></dd></dl>
        <div className="bot-item-acts">{bot.lead ? <button type="button" className="button secondary small" {...whileBusy(busy)} onClick={() => actions.setLead(bot, false)}>Stop leading the team</button>
          : <button type="button" className="button secondary small" {...whileBusy(busy)} onClick={() => actions.setLead(bot, true)}>{lead ? `Lead the team instead of ${lead.name}` : 'Make it the team lead'}</button>}</div>
        {bot.lead && actions.reviewFiles && <label className="bot-item-acts"><input type="checkbox" checked={team.fileReviewer === bot.id} disabled={busy}
          onChange={(event) => actions.reviewFiles?.(bot, event.currentTarget.checked)} />Let {bot.name} decide verified file requests on delegated Team room jobs</label>}
        {bot.lead && actions.reviewFiles && team.fileReviewer === bot.id && <label className="bot-item-acts"><input type="checkbox" checked={!!team.projectChecks} disabled={busy}
          onChange={(event) => actions.reviewFiles?.(bot, event.currentTarget.checked, true)} />Let {bot.name} review read-only Git checks on those jobs</label>}</Sec>}
    {removing ? <RemoveBotQuestion bot={bot} others={others} next={next} busy={busy} onNext={setNext} onKeep={keep} onRemove={() => { setAsking(null); actions.removeBot(bot, bot.lead ? next || null : undefined); }} />
      : <div><button type="button" id="bot-remove" className="quiet-button small" onClick={() => { setNext(''); setAsking(bot.id); }}>Remove {bot.name}{own ? '' : ' from the team'}</button></div>}
  </>;
}
/** Routines: each with its switch (the routine's own Paused), when it runs in words, its next time and last result, Run now, Edit and Delete, which asks first. */
function RoutinesPanel({ bot, data, runs, busy, started, local, actions }: BotDeskProps) {
  const targets = routineTargets(bot.engine.engine); const paused = pausedNote(bot, data.pausedAll); const held = data.pausedAll || bot.state === 'paused';
  return <Sec title="Jobs it does without being asked" action={<button type="button" className="button secondary small" onClick={() => actions.newRoutine(bot)}><Plus aria-hidden="true" />Add a routine</button>}>
    {paused && <p className="ui-hint">{paused}</p>}
    {data.pausedAll && bot.routines.length > 0 && <p className="ui-hint" role="status">{PAUSED_ALL_RUN}</p>}
    {!bot.routines.length ? <p className="bot-none">No routines yet. A routine runs it on a schedule or when something happens on GitHub.</p>
      : <ul className="bot-list">{bot.routines.map((item) => { const next = bot.routineNext[item.id]; const last = lastRunWords(runs, item.id); return <li key={item.id} className="bot-item">
        <span className="bot-item-head"><strong>{item.name}</strong><Switch small checked={!item.paused} busy={busy} label={`${item.name}, runs without being asked`} onChange={() => actions.toggleRoutine(bot, item)} /></span>
        <span className="bot-item-sub">{triggerWords(item, local)} · {WHERE_SHORT[targets.includes(item.target) ? item.target : targets[0]]}{item.paused ? ' · off' : ''}{item.pausedUntil && Date.parse(item.pausedUntil) > Date.now() ? ` · rate limited until ${when(item.pausedUntil)}` : ''}</span>
        {next && <span className="bot-item-sub">Next: {when(next)}</span>}
        {last && <span className="bot-item-sub">{last}</span>}
        {bot.runnerProblem?.[item.id] && <span className="bot-item-sub error-message">Won’t run while Trace is closed: {bot.runnerProblem[item.id]}</span>}
        {bot.secretLost?.includes(item.id) && <span className="bot-item-sub error-message" role="status">This web request’s secret can’t be read on this computer: make a new secret.</span>}
        {/* Delete acts at once, with Undo in a notice for a few seconds (the approved mock-up); its past runs stay under Work. */}
        <span className="bot-item-acts">
            <button type="button" className="button secondary small" aria-label={`Run now, ${item.name}`} disabled={held} title={data.pausedAll ? 'Every bot is paused: resume them to run' : held ? 'It is paused: resume it to run' : undefined} {...whileBusy(busy)} onClick={() => actions.runNow(bot, item)}><Play aria-hidden="true" />Run now</button>
            {item.target === 'fresh' && bot.folder.kind === 'project' && (bot.engine.engine === 'claude' || bot.engine.engine === 'codex') && bot.routineLevel !== 'full' &&
              <button type="button" className="button secondary small" disabled={held} {...whileBusy(busy)} aria-label={`Run in Docker, ${item.name}`} onClick={() => actions.runNow(bot, item, true)}>Run in Docker</button>}
            <button type="button" className="quiet-button small" aria-label={`Edit ${item.name}`} onClick={() => actions.editRoutine(bot, item)}>Edit</button>
            {item.trigger.kind === 'webhook' && <button type="button" className="quiet-button small" aria-label={`New secret for ${item.name}`} {...whileBusy(busy)} onClick={() => actions.newSecret(bot, item)}>New secret</button>}
            <button type="button" className="quiet-button small" aria-label={`Delete routine ${item.name}`} {...whileBusy(busy)} onClick={() => actions.deleteRoutine(bot, item)}>Delete</button>
          </span>
        {started?.routineId === item.id && <span className="bot-item-sub" role="status">{started.text}</span>}
      </li>; })}</ul>}
  </Sec>;
}
/** Memory: lessons that wait (Approve, Dismiss), lessons in effect (Undo), and skills it offers or learned. Which lessons wait is the host's rule (docs/bots.md, section 12.1). */
function MemoryPanel({ bot, learned, busy, actions }: BotDeskProps) {
  if (!learned) return <Sec title="Lessons"><p className="bot-none">Reading what {bot.name} learned…</p></Sec>;
  const pending = learned.items.filter((item) => item.status === 'pending'); const lessons = learned.items.filter((item) => item.kind === 'lesson' && item.status === 'saved');
  const offers = learned.items.filter((item) => item.status === 'offered'); const skills = learned.items.filter((item) => item.kind === 'skill' && item.status === 'saved');
  return <>
    <Sec title="Lessons">
      {!learned.on && <p className="ui-hint">Learning from runs is off. Turn it on in All settings, under What {bot.name} learned.</p>}
      {pending.map((item) => <LessonCard key={item.id} bot={bot} item={item} busy={busy} actions={actions} />)}
      {lessons.length > 0 && <ul className="bot-list">{lessons.map((item) => <li key={item.id} className="bot-item"><Lines lines={lessonLines(item)} /><span className="bot-item-sub">{lessonFrom(item)}</span>
        <span className="bot-item-acts"><button type="button" className="quiet-button small" aria-label={`Undo the lesson from ${item.routine}`} {...whileBusy(busy)} onClick={() => actions.undo(bot, item)}>Undo</button></span></li>)}</ul>}
      {learned.on && !pending.length && !lessons.length && <p className="bot-none">No lessons yet. A run may end with up to 3 lessons. Those that came from GitHub, another program or a Daily standup wait here for you first.</p>}
    </Sec>
    {(offers.length > 0 || skills.length > 0) && <Sec title="Skills from its runs"><ul className="bot-list">
      {offers.map((item) => <li key={item.id} className="bot-item"><span className="bot-item-head"><strong>Save how {bot.name} does “{item.routine}” as a skill?</strong></span>
        <span className="bot-item-acts"><button type="button" className="button secondary small" aria-label={`Review skill from ${item.routine}`} onClick={() => actions.review(bot, item)}>Review skill</button>
          <button type="button" className="quiet-button small" aria-label={`Dismiss the skill from ${item.routine}`} {...whileBusy(busy)} onClick={() => actions.dismiss(bot, item)}>Dismiss</button></span></li>)}
      {skills.map((item) => <li key={item.id} className="bot-item"><span className="bot-item-head"><strong>{item.skill?.name ?? item.routine}</strong></span><span className="bot-item-sub">{lessonFrom(item)}</span>
        <span className="bot-item-acts"><button type="button" className="quiet-button small" aria-label={`Undo the skill ${item.skill?.name ?? item.routine}`} {...whileBusy(busy)} onClick={() => actions.undo(bot, item)}>Undo</button></span></li>)}
    </ul></Sec>}
  </>;
}
const WORK_ROWS = 30;
/** Work: its runs, newest first (`bot-runs`): what, how it ended and when. All runs opens the whole record, with each answer and Run again. */
function WorkPanel({ bot, runs, actions }: BotDeskProps) {
  return <Sec title="What it has done" action={<button type="button" className="button secondary small" onClick={() => actions.history(bot)}>All runs</button>}>
    {!runs ? <p className="bot-none">Reading {bot.name}’s runs…</p> : !runs.length ? <p className="bot-none">No work yet. Each run of a routine is listed here.</p>
      : <ul className="bot-list">{runs.slice(0, WORK_ROWS).map((run) => { const said = (run.summary ?? '').split('\n').find((line) => line.trim()) ?? ''; return <li key={run.id} className="bot-item">
        <span className="bot-item-head"><strong>{runName(bot, run)}</strong><span className={`ui-badge ${RESULT_TONE[run.result]}`}>{RESULT[run.result]}</span></span>
        {(said || run.note) && <span className={`bot-item-sub bot-clamp${!said && (run.result === 'failed' || run.result === 'limited') ? ' error-message' : ''}`}>{said || run.note}</span>}
        <span className="bot-item-sub">{when(run.startedAt ?? run.at)} · {firedWords(run.trigger)}</span>
        {/* A run sent to its chat: its message is in the conversation in the middle, scrolled to (docs/bots.md, section 22). */}
        {run.where === 'chat' && <span className="bot-item-acts"><button type="button" className="quiet-button small" aria-label={`Show in its chat, ${runName(bot, run)}`} onClick={() => actions.showInChat(bot, run)}>Show in its chat</button></span>}</li>; })}</ul>}
    {runs && runs.length > WORK_ROWS && <p className="ui-hint">The newest {WORK_ROWS} of {runs.length}. All runs lists the rest.</p>}
  </Sec>;
}
const PANELS: Record<BotTab, (props: BotDeskProps) => ReactNode> = { about: AboutPanel, routines: RoutinesPanel, memory: MemoryPanel, work: WorkPanel };

/**
 * The details beside a bot. Its tabs follow the ARIA tabs pattern (the arrow keys, Home and End move and choose; only
 * the chosen tab is in the Tab order). In a wide panel the stylesheet shows all four parts at once, each under its
 * heading, and the tabs are not drawn (bots.css, `@container bot-desk`).
 */
export function BotDesk(props: BotDeskProps) {
  const { bot, data, tab, actions } = props; const doing = botDoing(bot, data.pausedAll); const waiting = botWaiting(bot); const waits = `${waiting} waiting for you`;
  const keys = (event: KeyboardEvent) => { const next = tabAfter(tab, event.key); if (!next) return; event.preventDefault(); actions.pickTab(next, true); };
  return <aside className="bot-desk" aria-label={`About ${bot.name}`}>
    <div className="bot-desk-top"><BotFace bot={bot} size={48} doing={botDoingKind(bot)} /><div className="bot-desk-title"><h2 tabIndex={-1} data-bot-fallback>{bot.name}</h2><p>{[bot.title.trim(), doing].filter(Boolean).join('. ')}</p></div>
      <button type="button" className="icon-button bot-desk-close" aria-label="Close details" onClick={actions.closePanel}><X aria-hidden="true" /></button></div>
    <div className="bot-tabs" role="tablist" aria-label={bot.name} onKeyDown={keys}>{BOT_TABS.map(([id, label]) => <button key={id} type="button" role="tab" id={`bot-tab-${id}`} aria-selected={tab === id} aria-controls={`bot-panel-${id}`} tabIndex={tab === id ? 0 : -1} onClick={() => actions.pickTab(id)}>
      {label}{id === 'memory' && waiting > 0 && <span className="ui-count waiting" aria-label={waits}>{waiting}</span>}</button>)}</div>
    <div className="bot-panels">{BOT_TABS.map(([id, label]) => { const Panel = PANELS[id]; return <section key={id} className="bot-panel" role="tabpanel" id={`bot-panel-${id}`} aria-labelledby={`bot-tab-${id}`} hidden={tab !== id}>
      <h3>{label}{id === 'memory' && waiting > 0 && <span className="ui-count waiting" aria-label={waits}>{waiting}</span>}</h3><Panel {...props} /></section>; })}</div>
  </aside>;
}
