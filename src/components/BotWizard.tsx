import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CircleCheck, FolderOpen, MessageSquare, Play, Sparkles, TriangleAlert } from 'lucide-react';
import { BOT_COLORS, botColorName, botHasChat, botTone, GITHUB_EVENT_NAMES, GITHUB_EVENTS, type BotData, type BotRun, type BotSaved, type BotView, type RoutineInput } from '../../shared/bots';
import { BOT_TEMPLATES, botTemplate, commandList, defaultEngine, readsBoard, routineAllowance, routineMay, fromTemplate, githubTemplate, stepProblem, templateAnswers, wizardSteps, type BotTemplateId, type TemplateAnswers, type WizardStep } from '../../shared/bot-templates';
import type { ProjectResponse } from '../../shared/projects';
import { localZone, zoneLabel } from '../../shared/cron';
import { workbench } from '../runtime/workbench';
import { selectBot } from '../state/bot-store';
import { useHubStore } from '../state/hub-store';
import { useEngineUse } from '../state/engine-use';
import { openSettings } from '../state/settings-section';
import { refreshAccountStatus, useAccountStatus } from './settings/AgentsSection';
import { BotAccountField, BotAgentField, BotModelField } from './BotPickers';
import { BotAvatar, SheetHead, triggerWords } from './BotsPanel';
import { ForDevelopers } from './HowThisWorks';

/** No recent projects (a stable empty list: a new one in the store's selector would draw again without end). */
const NONE: string[] = [];
const folderName = (directory: string) => directory.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || directory;
const ENGINE_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' } as const;
const TITLES: Record<WizardStep, string> = { template: 'What should the bot do?', project: 'Which project?', details: 'When should it run?', look: 'Name and agent', review: 'Check and create' };
const WHERE = { chat: 'in its chat', fresh: 'on its own, then reports in its chat', task: 'as a task in a new channel' } as const;
/** What its chat may do, the wizard's two choices (Full access is for bot settings): Ask unless the person chooses. */
const CHAT_MAY = { ask: 'Ask: it asks before it changes files', edits: 'Allow edits: it changes files in its folder without asking' } as const;
type Result = { view: BotView; routineId: string | null; tried: boolean; startedAt: number; opened?: boolean; problem?: string };

/**
 * New bot (docs/bots.md, section 13): a template, its project, its details, its name and agent, then a check before it is
 * made. "Create and try it" saves the bot and its routine, then runs the routine once with the template's first-run line,
 * and shows that run here; the Assistant opens its chat instead. Start from scratch opens the bot editor.
 */
/** `onBusy`: while it creates, so its sheet keeps Escape from closing it; `onLost`: a warning or error that arrived after the wizard was gone, for the page. */
export function BotWizard({ bots, pausedAll, agents, onData, onScratch, onClose, onBusy, onLost }: { bots: BotView[]; pausedAll: boolean; agents: { id: string; name: string }[]; onData: (data: BotData) => void; onScratch: () => void; onClose: () => void; onBusy?: (busy: boolean) => void; onLost?: (text: string) => void }) {
  const use = useEngineUse(); const accounts = useAccountStatus((state) => state.accounts); const recent = useHubStore((state) => state.preferences.recentProjects) ?? NONE;
  const [id, setId] = useState<BotTemplateId | null>(null); const [answers, setAnswers] = useState<TemplateAnswers | null>(null); const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [result, setResult] = useState<Result | null>(null);
  const alive = useRef(true); /* Set again in the effect: React's StrictMode (npm run dev) runs the cleanup once on mount and keeps the ref. */ useEffect(() => { alive.current = true; return () => { alive.current = false; onBusy?.(false); }; }, []); useEffect(() => { onBusy?.(busy); }, [busy]);
  /** The repository read from the folder's origin, or null when there is none (`undefined` while it is read). */
  const [origin, setOrigin] = useState<string | null | undefined>(null);
  /** Whether the person typed the repository (a folder change keeps it then), and the latest origin read (an older answer is dropped). */
  const typed = useRef(false); const asking = useRef(0);
  /** A Claude Code bot's account profile ('' the default login, as new channels use), saved beside the bot (bots-extra.json). */
  const [profile, setProfile] = useState('');
  useEffect(() => { if (!accounts) refreshAccountStatus(); }, []);
  const steps = wizardSteps(id); const step = steps[at]; const problem = stepProblem(step, id, answers);
  const set = (change: Partial<TemplateAnswers>) => setAnswers((current) => current && { ...current, ...change });
  const choose = (next: BotTemplateId) => { setId(next); setAnswers(templateAnswers(next, { timezone: localZone(), engine: answers?.engine ?? defaultEngine(use, accounts), directory: answers?.directory ?? null, repo: answers?.repo ?? '' })); };
  const folder = (directory: string) => {
    set({ directory, ...(typed.current ? {} : { repo: '' }) }); setOrigin(undefined); const token = ++asking.current;
    // A project Trace lists gives its GitHub owner/name; any other folder is typed on the next screen.
    void window.codingHub?.projects({ action: 'github-origin', directory }).then((answer) => { if (token !== asking.current) return; const found = answer.ok ? (answer.value as Extract<ProjectResponse, { repository: string | null }>).repository : null; setOrigin(found); if (found && !typed.current) set({ repo: found }); }).catch(() => { if (token === asking.current) setOrigin(null); });
  };

  const create = async (tryIt: boolean) => {
    if (!id || !answers) return; const made = fromTemplate(id, answers); const before = new Set(bots.map((item) => item.id)); setBusy(true); setError('');
    let saved: BotView | undefined;
    try { const data = await workbench<BotData>({ action: 'bot-save', bot: made.bot, ...(profile ? { profile } : {}) }); onData(data); saved = data.bots.find((item) => !before.has(item.id)); if (!saved) throw new Error('The bot was saved, but Trace could not find it. Look for it in the list.'); }
    catch (e) { if (!alive.current) onLost?.((e as Error).message); setError((e as Error).message); setBusy(false); return; }
    let view: BotView = saved; let routineId: string | null = null; let problem: string | undefined; let warning: string | undefined;
    for (const [index, routine] of (made.routines as RoutineInput[]).entries()) {
      try { const data = await workbench<BotSaved>({ action: 'bot-routine-save', botId: view.id, routine, ...(made.notify[index] !== 'important' ? { notify: made.notify[index] } : {}) }); onData(data); if (data.warning) warning = data.warning; const botId = view.id; view = data.bots.find((item) => item.id === botId) ?? view; routineId = view.routines.at(-1)?.id ?? null; }
      catch (e) { problem = `${view.name} was added, but its routine was not: ${(e as Error).message} Open its settings to add one.`; }
    }
    const startedAt = Date.now(); const template = botTemplate(id); let tried = false;
    if (tryIt && routineId && !problem) {
      try { onData(await workbench<BotData>({ action: 'bot-run-now', botId: view.id, routineId, ...(template.firstRun ? { extra: template.firstRun } : {}) })); tried = true; }
      catch (e) { problem = `${view.name} was added, but its first run did not start: ${(e as Error).message}`; }
    }
    // A bot with no routine to try is one to talk to: its chat is on its page (docs/bots.md, section 22), which is shown behind this.
    let opened = false; if (tryIt && !template.routine && botHasChat(view.engine.engine)) { selectBot(view); opened = true; }
    if (!alive.current && (problem ?? warning)) onLost?.((problem ?? warning)!);
    setResult({ view, routineId, tried, startedAt, opened, ...(problem ?? warning ? { problem: problem ?? warning } : {}) }); setBusy(false);
  };

  if (result) return <BotWizardResult result={result} onClose={onClose} />;
  const template = id ? botTemplate(id) : null; const when = template?.routine?.when; const github = id ? githubTemplate(id) : false;
  const gh = accounts?.find((item) => item.provider === 'github');
  const ghProblem = !github || !accounts ? null : !gh?.installed ? 'The GitHub CLI (gh) is not installed, so this bot cannot see GitHub events. Install it from cli.github.com, then sign in under Settings → Accounts.' : gh.state === 'not-authenticated' ? 'The GitHub CLI is not signed in, so this bot cannot see GitHub events. Sign in under Settings → Accounts → GitHub, or run gh auth login.' : null;
  const last = at === steps.length - 1 && step === 'review';
  return <section className="bot-editor bot-sheet-form bot-wizard" aria-label="New bot">
    <SheetHead title={id ? `New bot · step ${at + 1} of ${steps.length}` : 'New bot'} onClose={busy ? undefined : onClose} />
    <div className="bot-sheet-body">
    <h3 className="bot-wizard-title"><Sparkles aria-hidden="true" />{TITLES[step]}</h3>
    {step === 'template' && <>
      <div className="bot-template-grid" role="group" aria-label="Templates">{BOT_TEMPLATES.map((item) => <button key={item.id} type="button" className={`ui-row bot-template${id === item.id ? ' selected' : ''}`} aria-pressed={id === item.id} onClick={() => choose(item.id)}>
        <span className={`bot-avatar ${botTone(item.color)}`} aria-hidden="true">{item.title.charAt(0)}</span>
        <span className="ui-row-main"><strong>{item.title}</strong><small>{item.summary}</small></span></button>)}</div>
      <p className="ui-hint">Each one is a bot you can change afterwards in its settings. <button type="button" className="quiet-button small" onClick={onScratch}>Start from scratch</button></p></>}
    {step === 'project' && answers && <>
      {recent.length > 0 && <ul className="ui-list bot-wizard-folders" aria-label="Recent projects">{recent.map((directory) => <li key={directory}><button type="button" className={`ui-row${answers.directory === directory ? ' selected' : ''}`} aria-pressed={answers.directory === directory} onClick={() => folder(directory)}>
        <FolderOpen size={16} aria-hidden="true" /><span className="ui-row-main"><strong>{folderName(directory)}</strong><small>{directory}</small></span></button></li>)}</ul>}
      <div className="bot-pick-actions">{!recent.length && <span className="ui-hint">No recent projects yet.</span>}<button type="button" className="button secondary" onClick={() => void window.codingHub?.pickDirectory().then((value) => { if (value) folder(value); })}><FolderOpen aria-hidden="true" />Choose folder</button></div>
      {answers.directory && !recent.includes(answers.directory) && <p className="ui-hint">Chosen: {answers.directory}</p>}
      {github && answers.directory && <p className="ui-hint" role="status">{origin === undefined ? 'Reading its GitHub repository…' : origin ? `GitHub repository: ${origin}.` : 'Trace found no GitHub repository for this folder. You can type it on the next screen.'}</p>}
      {ghProblem && <p className="ui-banner warning" role="status"><TriangleAlert aria-hidden="true" /><span>{ghProblem} <button type="button" className="quiet-button small" onClick={() => openSettings('accounts')}>Open Accounts</button></span></p>}</>}
    {step === 'details' && answers && when?.kind === 'github' && <>
      <label className="ui-field">Repository (owner/name)<input aria-label="Template repository" value={answers.repo} onChange={(e) => { typed.current = true; set({ repo: e.target.value }); }} placeholder="owner/repo" spellCheck={false} /></label>
      <fieldset className="scheduled-job-days"><legend>It runs when</legend>{GITHUB_EVENTS.map((event) => <label key={event} className="ui-check"><input type="checkbox" checked={answers.events.includes(event)} onChange={(e) => set({ events: e.target.checked ? [...answers.events, event] : answers.events.filter((item) => item !== event) })} />{GITHUB_EVENT_NAMES[event]}</label>)}</fieldset>
      <small className="ui-hint">Trace reads GitHub every 2 minutes with your GitHub CLI while it runs.</small></>}
    {step === 'details' && answers && when?.kind === 'schedule' && <>
      <label className="ui-field bot-wizard-time">{when.days === 'weekdays' ? 'Every weekday at' : 'Every Monday at'}<input type="time" aria-label="Template time" required value={answers.time} onChange={(e) => set({ time: e.target.value })} /></label>
      <small className="ui-hint">In your time zone, {zoneLabel(answers.timezone)}. A time missed while Trace was closed runs once when it opens.</small></>}
    {step === 'look' && answers && <>
      <label className="ui-field">Name<input aria-label="Bot name" required maxLength={80} value={answers.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <fieldset className="bot-avatar-pick"><legend>Colour</legend><BotAvatar bot={{ name: answers.name, avatar: { kind: 'initial', color: answers.color } }} />
        {BOT_COLORS.map((color) => <button key={color} type="button" className={`bot-color ${botTone(color)}`} aria-label={`Colour ${botColorName(color)}`} aria-pressed={answers.color === color} onClick={() => set({ color })} />)}</fieldset>
      <div className="task-form-pair"><BotAgentField engine={answers.engine} agents={agents} onChange={(engine) => { setProfile(''); set({ engine }); }} />
        <BotModelField profile={profile} engine={answers.engine} directory={template?.routine ? answers.directory : null} onChange={(engine) => set({ engine })} /></div>
      <BotAccountField engine={answers.engine} profile={profile} onChange={setProfile} />
      <label className="ui-field">Its chat may<select aria-label="Bot permission" value={answers.permissions} onChange={(e) => set({ permissions: e.target.value === 'edits' ? 'edits' : 'ask' })}>{(Object.keys(CHAT_MAY) as (keyof typeof CHAT_MAY)[]).map((key) => <option key={key} value={key}>{CHAT_MAY[key]}</option>)}</select>
        <small className="ui-hint">What it may do when you write to it. Its routines always start at Ask. You can change both in its settings.</small></label>
      {!template?.routine && !botHasChat(answers.engine.engine) && <p className="ui-banner warning" role="status"><TriangleAlert aria-hidden="true" /><span>A Gemini CLI bot has no chat in Trace. Choose another agent to talk to this bot.</span></p>}</>}
    {step === 'review' && answers && id && <WizardReview id={id} answers={answers} agents={agents} />}
    {step === 'review' && answers && (answers.engine.engine === 'claude' || answers.engine.engine === 'codex') && <p className="ui-hint">It uses only the skills and apps it comes with, not your Claude.ai connectors or plugins. To let it use those too, turn on Use my Claude.ai connectors and plugins too in its settings.</p>}
    {step === 'review' && pausedAll && template?.routine && <p className="ui-hint">Every bot is paused, so it cannot try a run now. Create it, then resume bots.</p>}
    </div>
    <footer className="bot-sheet-foot">
    {error && <p className="error-message" role="alert">{error}</p>}
    {problem && step !== 'template' && <small className="ui-hint" role="status">{problem}</small>}
    <div className="ui-actions">
      {at > 0 && <button type="button" className="quiet-button" disabled={busy} onClick={() => { setError(''); setAt(at - 1); }}><ArrowLeft aria-hidden="true" />Back</button>}
      {!last && <button type="button" className="button primary" disabled={Boolean(problem)} onClick={() => setAt(at + 1)}>Next<ArrowRight aria-hidden="true" /></button>}
      {last && <><button type="button" className="button primary" disabled={busy || Boolean(template?.routine) && pausedAll || !template?.routine && !botHasChat(answers!.engine.engine)} onClick={() => void create(true)}><Play aria-hidden="true" />{template?.routine ? 'Create and try it' : 'Create and open its chat'}</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => void create(false)}>Create</button></>}
      <button type="button" className="quiet-button" disabled={busy} onClick={onClose}>Cancel</button>
    </div></footer>
  </section>;
}

/** The last screen before it is made: what the bot is, where it works and what it will do. */
export function WizardReview({ id, answers, agents }: { id: BotTemplateId; answers: TemplateAnswers; agents: { id: string; name: string }[] }) {
  const made = fromTemplate(id, answers); const routine = made.routines[0]; const engine = answers.engine;
  const agent = engine.engine === 'custom' ? agents.find((item) => item.id === engine.agent)?.name ?? 'Custom agent' : ENGINE_NAMES[engine.engine];
  return <dl className="bot-wizard-review">
    <dt>Bot</dt><dd><BotAvatar bot={{ name: made.bot.name, avatar: made.bot.avatar }} size={28} /> {made.bot.name}, {made.bot.title}</dd>
    <dt>Agent</dt><dd>{agent}{engine.model ? ` · ${engine.model}` : ' · its default model'}</dd>
    <dt>Folder</dt><dd>{made.bot.folder.kind === 'project' ? made.bot.folder.directory : 'Its own folder, with its own memory'}</dd>
    {routine && <><dt>Runs</dt><dd>{triggerWords(routine, localZone())}, {WHERE[routine.target]}</dd></>}
    <dt>Its chat</dt><dd>{CHAT_MAY[answers.permissions]}. You can change this on the Name and agent screen.</dd>
    {routine && <><dt>Its routine</dt><dd className="bot-wizard-may"><span>{routineMay(routine.target, engine.engine, routineAllowance(routine), readsBoard(routine))}</span>
      {engine.engine === 'claude' && routine.target === 'fresh' && routineAllowance(routine).length > 0 && <ForDevelopers><small className="ui-hint">The commands it may run without asking: {commandList(routineAllowance(routine))}.</small></ForDevelopers>}</dd></>}
    {routine && <><dt>Tells you</dt><dd>{made.notify[0] === 'always' ? 'Each run’s summary on your phone and this computer, and anything important.' : 'Only what needs you: what a run flags, or a run that fails.'} You can change this in the routine.</dd></>}
  </dl>;
}

/**
 * The first run's state in words: waiting with its record's note (its turn, or its chat busy while you write there),
 * going, or ended. A task run's record ends once its channel opens: the work goes on there, so it is not "done".
 */
export function firstRunWords(run: BotRun | null): { tone: 'hint' | 'success' | 'warning'; text: string } {
  if (!run) return { tone: 'hint', text: 'Its first run is waiting to start…' };
  if (run.result === 'queued') return { tone: 'hint', text: run.note };
  if (run.result === 'running') return { tone: 'hint', text: run.where === 'chat' ? 'It is answering in its chat.' : run.where === 'task' ? 'Its task channel is opening.' : 'It is running on its own. This can take a few minutes.' };
  if (run.result !== 'done') return { tone: 'warning', text: run.note };
  return { tone: 'success', text: run.where === 'task' ? 'Its task channel is open: it works there, and its task is on the Tasks board.' : 'Its first run is done.' };
}

/** The line before when it runs, once the first run ended: none after a task run, whose work goes on in its channel. */
export function firstRunAfter(run: BotRun): string {
  return run.result !== 'done' ? 'Fix what it says above, then press Run now under its Routines to try again. ' : run.where === 'task' ? '' : 'That’s what it will do on its own from now on. ';
}

/**
 * After it is made: the first run as it goes (from bot-runs, read again while it runs and when the bots change), its
 * answer when it ends, or a chat run's chat to open.
 */
function BotWizardResult({ result, onClose }: { result: Result; onClose: () => void }) {
  const { view, routineId, tried } = result; const [run, setRun] = useState<BotRun | null>(null); const [error, setError] = useState('');
  const routine = view.routines.find((item) => item.id === routineId);
  useEffect(() => {
    if (!tried || !routineId) return; let live = true;
    const read = () => workbench<BotRun[]>({ action: 'bot-runs', botId: view.id }).then((runs) => { if (live) setRun(runs.find((item) => item.routineId === routineId && Date.parse(item.at) >= result.startedAt - 60_000) ?? null); }).catch((e: Error) => { if (live) setError(e.message); });
    void read(); const timer = setInterval(() => void read(), 3000); const unsubscribe = window.codingHub?.onBotsChanged?.(() => void read());
    return () => { live = false; clearInterval(timer); unsubscribe?.(); };
  }, [view.id, routineId, tried]);
  const ended = run && run.result !== 'queued' && run.result !== 'running';
  // Its chat is the middle of its page: the bot is shown there, and this sheet closes over it.
  const open = () => { setError(''); selectBot(view); onClose(); };
  return <section className="bot-editor bot-sheet-form bot-wizard" aria-label={`${view.name} is ready`}>
    <SheetHead title={`${view.name} is ready`} bot={view} onClose={onClose} />
    <div className="bot-sheet-body">
    {result.problem && <p className="ui-banner warning" role="alert"><TriangleAlert aria-hidden="true" /><span>{result.problem}</span></p>}
    {!tried && !routine && !result.problem && <p className="ui-hint">{result.opened ? 'Added. Its chat is on its page: press Open chat and write to it there.' : 'Added. Open its chat to talk to it.'}</p>}
    {!tried && routine && <p className="ui-hint">Added. It runs on its own: {triggerWords(routine, localZone())}.</p>}
    {tried && <div className="bot-wizard-run" role="status" aria-live="polite">
      {(() => { const said = firstRunWords(run); return said.tone === 'hint' ? <p className="ui-hint">{said.text}</p> : <p className={`ui-banner ${said.tone}`}>{said.tone === 'success' ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}<span>{said.text}</span></p>; })()}
      {run?.summary && <p className="bot-run-summary bot-wizard-answer">{run.summary}</p>}
      {ended && routine && <p className="ui-hint">{firstRunAfter(run)}It runs: {triggerWords(routine, localZone())}.</p>}
    </div>}
    </div>
    <footer className="bot-sheet-foot">{error && <p className="error-message" role="alert">{error}</p>}
    <div className="ui-actions">
      {botHasChat(view.engine.engine) && <button type="button" className={tried && run?.where === 'chat' ? 'button primary' : 'button secondary'} onClick={open}><MessageSquare aria-hidden="true" />Open chat</button>}
      <button type="button" className={tried && run?.where === 'chat' ? 'quiet-button' : 'button primary'} onClick={onClose}>Done</button>
    </div></footer>
  </section>;
}
