import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { BotEngine, BotRequest, BotView } from '../../../shared/bots';
import { botRole, firstRoleLacking, freeName, nameKey, roleWords, rolesOffered, type BotRoleId, type RoleEngine } from '../../../shared/bot-roles';
import { OWN_TEAM, type BotTeam } from '../../../shared/bot-teams';
import { ALL_ENGINES_ON, BUILT_IN_ENGINES, ENGINE_TITLE, type EngineUse } from '../../../shared/engine-use';
import { INBOX_PER_HOUR, INBOX_STATE_WORD, type InboxView } from '../../../shared/bot-inbox';
import { FolderOpen } from 'lucide-react';

/**
 * The Bots page's dialogs (docs/bots.md, section 21), from the approved mock-up: Add a bot (of a role, or a copy of a
 * bot of another team), Add a team (a project that has none) and Copy to a team (a bot that is not in a project). Each is
 * a modal dialog: it takes focus, Escape and Cancel close it, and focus goes back to what opened it. What the host
 * refuses is said in the dialog, a name's problem under the name itself. A list of choices is named by its label alone
 * (`aria-label`): a label that wraps a list would otherwise be read with every choice in it.
 */
type Team = BotTeam<BotView>;
/** What the host said of a request it refused: its code, so a name's problem is shown at the name. */
export interface Refusal { code: string; message: string }
export type AddBotRequest = Extract<BotRequest, { action: 'bot-add' }>; export type AddTeamRequest = Extract<BotRequest, { action: 'bot-team-add' }>;
const NAME_CODES = ['BOT_NAME_TAKEN'];

/** Why a name cannot be a new bot's in a team, as the host would say it too; '' when it can. */
export function nameProblem(name: string, taken: readonly string[]): string {
  const given = name.trim(); if (!given) return 'Give it a name.';
  return taken.some((other) => nameKey(other) === nameKey(given)) ? `There is already a ${given} in this team. Pick another name.` : '';
}
/** The agent a new bot of a role is offered: the role's own while it is used on this computer (Settings → Agents), else the first that is. */
export function roleEngine(role: BotRoleId, use: EngineUse): RoleEngine { const own = botRole(role).engine; return use[own] ? own : BUILT_IN_ENGINES.find((engine) => use[engine]) ?? own; }
/** The bots a new bot can be a copy of: every bot of another team, the ones not in a project too. */
export const copySources = (teams: readonly Team[], team: Team) => teams.filter((other) => other.key !== team.key).flatMap((other) => other.bots.map((bot) => ({ bot, team: other })));
export const copyLabel = ({ bot, team }: { bot: BotView; team: Team }) => `A copy of ${bot.name}, ${roleWords(bot.role)} ${team.key === OWN_TEAM ? 'not in a project' : `in ${team.name}`}`;
/** A team's roles in a few words, for "The same roles as …". */
export const teamRoles = (team: Team) => team.bots.map((bot) => botRole(bot.role).name.toLowerCase()).join(', ');
/** What a copy brings and leaves, said where a copy is chosen. */
export const COPY_NOTE = 'A copy is a new bot. It brings its job, its skills, its permissions and the lessons it keeps. Its routines, its chat and its past work stay where they are.';
/** What differs for a Gemini CLI bot that the person should know before they make one (docs/bots.md, section 22.12). */
export const GEMINI_NOTE = 'A Gemini CLI bot can also use your own Gemini skills, plugins and MCP servers: Gemini CLI has no way to leave them out. Its routines wait while Trace is closed.';

/** A modal dialog over the page: opened as it is drawn, closed by Escape (not while it is busy), and focus goes back to what opened it. */
function BotDialog({ titleId, busy, onClose, children }: { titleId: string; busy: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null; const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal(); dialog?.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => { if (dialog?.open) dialog.close(); if (before?.isConnected) before.focus(); };
  }, []);
  return <dialog ref={ref} className="bot-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>{children}</dialog>;
}
const agentOptions = (use: EngineUse, chosen: string) => BUILT_IN_ENGINES.filter((engine) => use[engine] || engine === chosen);

/**
 * Add a bot: start from a new bot of a role, or from a copy of a bot of another team. The role chosen first is the first
 * the team lacks; Team lead is offered only while the team has none. Choosing a role offers its name (one no bot of the
 * team has) and its agent. The name must be the bot's own in the team: checked here, and again by the host.
 */
export function AddBotDialog({ team, teams, use = ALL_ENGINES_ON, busy, agentName, onAdd, onWizard, onClose }: { team: Team; teams: readonly Team[]; use?: EngineUse; busy: boolean; agentName(engine: BotEngine): string;
  /** Asks the host; what it refused, or null once the bot is made. */ onAdd(request: AddBotRequest): Promise<Refusal | null>; /** The wizard of ready-made routines (docs/bots.md, section 13), in place of this dialog. */ onWizard(): void; onClose(): void }) {
  const id = useId(); const taken = team.bots.map((bot) => bot.name); const hasLead = Boolean(team.lead); const sources = copySources(teams, team);
  const [from, setFrom] = useState(''); const [role, setRole] = useState<BotRoleId>(() => firstRoleLacking(team.bots.map((bot) => bot.role ?? ''), hasLead));
  const [name, setName] = useState(() => freeName(botRole(role).botName, taken)); const [engine, setEngine] = useState<RoleEngine | 'same'>(() => roleEngine(role, use));
  const [problem, setProblem] = useState(''); const [refused, setRefused] = useState(''); const nameField = useRef<HTMLInputElement>(null);
  const source = sources.find((item) => item.bot.id === from) ?? null;
  const pickRole = (next: BotRoleId) => { setRole(next); setName(freeName(botRole(next).botName, taken)); setEngine(roleEngine(next, use)); setProblem(''); };
  const pickFrom = (next: string) => { setFrom(next); setProblem(''); setRefused(''); const picked = sources.find((item) => item.bot.id === next); if (picked) { setName(freeName(picked.bot.name, taken)); setEngine('same'); } else pickRole(role); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (busy) return; const why = nameProblem(name, taken); setRefused('');
    if (why) { setProblem(why); nameField.current?.focus(); return; }
    const answer = await onAdd({ action: 'bot-add', directory: team.directory!, name: name.trim(), ...(source ? { copyOf: source.bot.id } : { role }), ...(engine !== 'same' ? { engine } : {}) });
    if (!answer) return; if (NAME_CODES.includes(answer.code)) { setProblem(answer.message); nameField.current?.focus(); } else setRefused(answer.message);
  };
  const gemini = engine === 'gemini' || engine === 'same' && source?.bot.engine.engine === 'gemini';
  return <BotDialog titleId={`${id}-title`} busy={busy} onClose={onClose}><form className="bot-dialog-body" noValidate onSubmit={(event) => void submit(event)}>
    <h2 id={`${id}-title`}>Add a bot</h2>
    <p className="bot-dialog-lead">It joins the {team.name} team and works in that project’s folder.</p>
    <label className="ui-field">Start from<select data-first aria-label="Start from" value={from} onChange={(event) => pickFrom(event.target.value)}><option value="">A new bot</option>{sources.map((item) => <option key={item.bot.id} value={item.bot.id}>{copyLabel(item)}</option>)}</select></label>
    {source ? <p className="ui-hint">{COPY_NOTE}{source.bot.lead && hasLead ? ` ${team.name} already has a team lead, so the copy joins as a teammate.` : ''}</p>
      : <fieldset className="bot-roles"><legend>What will it do?</legend>{rolesOffered(hasLead).map((item) => <label key={item.id} className="bot-role"><input type="radio" name={`${id}-role`} value={item.id} checked={role === item.id} onChange={() => pickRole(item.id)} /><b>{item.name}</b><span>{item.what}</span></label>)}</fieldset>}
    <div className="bot-dialog-two">
      <label className="ui-field">Its name<input ref={nameField} type="text" aria-label="Its name" maxLength={80} autoComplete="off" value={name} aria-invalid={problem ? true : undefined} aria-describedby={`${id}-name-error`} onChange={(event) => { setName(event.target.value); setProblem(''); }} />
        <span id={`${id}-name-error`} className="bot-field-error" role="alert">{problem}</span></label>
      <label className="ui-field">Agent it runs on<select aria-label="Agent it runs on" value={engine} onChange={(event) => setEngine(event.target.value as RoleEngine | 'same')}>
        {source && <option value="same">As {source.bot.name}: {agentName(source.bot.engine)}</option>}{agentOptions(use, engine).map((item) => <option key={item} value={item}>{ENGINE_TITLE[item]}</option>)}</select></label>
    </div>
    {gemini && <p className="ui-hint">{GEMINI_NOTE}</p>}
    {refused && <p className="error-message" role="alert">{refused}</p>}
    <div className="bot-dialog-end"><button type="button" className="quiet-button bot-dialog-other" onClick={onWizard}>Start from a ready-made routine</button>
      <button type="button" className="button secondary" onClick={onClose}>Cancel</button><button className="button primary" aria-disabled={busy || undefined}>Add a bot</button></div>
  </form></BotDialog>;
}

/** A project Trace knows that has no team yet. */
export interface TeamProject { directory: string; name: string }
/** Each project's name for the list; its folder too when two are named alike. */
export const projectLabel = (project: TeamProject, all: readonly TeamProject[]) => all.filter((other) => other.name.toLowerCase() === project.name.toLowerCase()).length > 1 ? `${project.name} (${project.directory})` : project.name;
/**
 * Add a team: a project Trace knows that has no team, and the bots it begins with: a team lead, nobody, or the same
 * roles as another team. The host checks the folder is one of its projects before it makes anything.
 */
export function AddTeamDialog({ projects, copies = false, teams, use = ALL_ENGINES_ON, busy, onAdd, onClose }: { projects: readonly TeamProject[]; /** Some project was left out because it is a copy of another. */ copies?: boolean; teams: readonly Team[]; use?: EngineUse; busy: boolean; onAdd(request: AddTeamRequest): Promise<Refusal | null>; onClose(): void }) {
  const id = useId(); const [picked, setDirectory] = useState(''); const [start, setStart] = useState('lead'); const [refused, setRefused] = useState('');
  // The project chosen, or the first while none is: the list may arrive after the dialog opens (the tasks' folders are read as the page opens).
  const directory = projects.some((project) => project.directory === picked) ? picked : projects[0]?.directory ?? '';
  const like = teams.filter((team) => team.key !== OWN_TEAM && team.directory !== null && team.bots.length > 0);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (busy || !directory) return; setRefused(''); const source = like.find((team) => team.key === start);
    const answer = await onAdd({ action: 'bot-team-add', directory, start: source ? { like: source.directory! } : start === 'empty' ? 'empty' : 'lead', ...(start === 'lead' ? { engine: roleEngine('lead', use) } : {}) });
    if (answer) setRefused(answer.message);
  };
  return <BotDialog titleId={`${id}-title`} busy={busy} onClose={onClose}><form className="bot-dialog-body" onSubmit={(event) => void submit(event)}>
    <h2 id={`${id}-title`}>Add a team</h2>
    <p className="bot-dialog-lead">Each project gets its own team. Its bots work in that project’s folder, and what they learn is kept for that project.</p>
    {!projects.length ? <p className="bot-none">Every project Trace knows already has a team. Open another project in Trace (Projects), then add its team here.</p> : <>
      <label className="ui-field">Project<select data-first aria-label="Project" value={directory} onChange={(event) => setDirectory(event.target.value)}>{projects.map((project) => <option key={project.directory} value={project.directory} title={project.directory}>{projectLabel(project, projects)}</option>)}</select></label>
      <label className="ui-field">Bots to begin with<select aria-label="Bots to begin with" value={start} onChange={(event) => setStart(event.target.value)}><option value="lead">A team lead. Add the rest later.</option><option value="empty">Nobody yet</option>
        {like.map((team) => <option key={team.key} value={team.key}>The same roles as {team.name}: {teamRoles(team)}</option>)}</select></label>
      {like.some((team) => team.key === start) && <p className="ui-hint">Each is a new bot with the same job, skills and permissions. They bring no lessons, routines or chats: they know their jobs, and nothing about this project yet.</p>}</>}
    {copies && <p className="ui-hint">A copy of a project (a Git worktree) is not listed. Its bots are in the main project’s team.</p>}
    {refused && <p className="error-message" role="alert">{refused}</p>}
    <div className="bot-dialog-end"><button type="button" className="button secondary" {...(projects.length ? {} : { 'data-first': true })} onClick={onClose}>{projects.length ? 'Cancel' : 'Close'}</button>{projects.length > 0 && <button className="button primary" aria-disabled={busy || undefined}>Add a team</button>}</div>
  </form></BotDialog>;
}

/**
 * Copy to a team, for a bot that is not in a project: a new bot in the team chosen, with this one's job, skills,
 * permissions and lessons. The bot itself stays where it is (bots are never moved or shared between teams).
 */
export function CopyToTeamDialog({ bot, teams, busy, onAdd, onClose }: { bot: BotView; teams: readonly Team[]; busy: boolean; onAdd(request: AddBotRequest): Promise<Refusal | null>; onClose(): void }) {
  const id = useId(); const open = teams.filter((team) => team.key !== OWN_TEAM && team.directory !== null); const [key, setKey] = useState(open[0]?.key ?? ''); const team = open.find((item) => item.key === key) ?? null;
  const [name, setName] = useState(() => team ? freeName(bot.name, team.bots.map((item) => item.name)) : bot.name); const [problem, setProblem] = useState(''); const [refused, setRefused] = useState(''); const nameField = useRef<HTMLInputElement>(null);
  const pick = (next: string) => { setKey(next); setProblem(''); const picked = open.find((item) => item.key === next); if (picked) setName(freeName(bot.name, picked.bots.map((item) => item.name))); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (busy || !team) return; setRefused(''); const why = nameProblem(name, team.bots.map((item) => item.name));
    if (why) { setProblem(why); nameField.current?.focus(); return; }
    const answer = await onAdd({ action: 'bot-add', directory: team.directory!, name: name.trim(), copyOf: bot.id });
    if (!answer) return; if (NAME_CODES.includes(answer.code)) { setProblem(answer.message); nameField.current?.focus(); } else setRefused(answer.message);
  };
  return <BotDialog titleId={`${id}-title`} busy={busy} onClose={onClose}><form className="bot-dialog-body" noValidate onSubmit={(event) => void submit(event)}>
    <h2 id={`${id}-title`}>Copy {bot.name} to a team</h2>
    <p className="bot-dialog-lead">{COPY_NOTE} {bot.name} itself stays as it is.</p>
    {!open.length ? <p className="bot-none">There is no team yet. Add a team for a project first, then copy {bot.name} to it.</p> : <div className="bot-dialog-two">
      <label className="ui-field">Team<select data-first aria-label="Team" value={key} onChange={(event) => pick(event.target.value)}>{open.map((item) => <option key={item.key} value={item.key} title={item.directory ?? undefined}>{item.name}</option>)}</select></label>
      <label className="ui-field">Its name there<input ref={nameField} type="text" aria-label="Its name there" maxLength={80} autoComplete="off" value={name} aria-invalid={problem ? true : undefined} aria-describedby={`${id}-name-error`} onChange={(event) => { setName(event.target.value); setProblem(''); }} />
        <span id={`${id}-name-error`} className="bot-field-error" role="alert">{problem}</span></label></div>}
    {refused && <p className="error-message" role="alert">{refused}</p>}
    <div className="bot-dialog-end"><button type="button" className="button secondary" {...(open.length ? {} : { 'data-first': true })} onClick={onClose}>{open.length ? 'Cancel' : 'Close'}</button>{open.length > 0 && <button className="button primary" aria-disabled={busy || undefined}>Copy to this team</button>}</div>
  </form></BotDialog>;
}

/** What Remove this team asks, and its button: how many bots go with the team. */
export const removeTeamWords = (team: Pick<Team, 'name' | 'bots'>) => { const count = team.bots.length; const bots = `${count} ${count === 1 ? 'bot' : 'bots'}`;
  return count ? { question: `Remove the ${team.name} team and its ${bots}?`, detail: `${count === 1 ? 'Its chat and routines go with it, and what it learned is' : 'Their chats and routines go with them, and what they learned is'} retired. You can undo this for a few seconds.`, action: `Remove the team and its ${bots}` }
    : { question: `Remove the ${team.name} team?`, detail: 'It has no bots. You can undo this for a few seconds.', action: 'Remove the team' }; };
/** Remove this team: the question, with how many bots go, before anything is removed. Keep has the focus. */
export function RemoveTeamDialog({ team, busy, onRemove, onClose }: { team: Team; busy: boolean; onRemove(): void; onClose(): void }) {
  const id = useId(); const words = removeTeamWords(team);
  return <BotDialog titleId={`${id}-title`} busy={busy} onClose={onClose}><div className="bot-dialog-body">
    <h2 id={`${id}-title`}>{words.question}</h2><p className="bot-dialog-lead">{words.detail}</p>
    <div className="bot-dialog-end"><button type="button" className="button secondary" data-first onClick={onClose}>Keep</button><button type="button" className="button danger" aria-disabled={busy || undefined} onClick={onRemove}>{words.action}</button></div>
  </div></BotDialog>;
}

export type InboxRequest = Extract<BotRequest, { action: 'bot-team-inbox' }>;
/** What the inbox is, in plain words (section 23.14): shown in the dialog, off or on. */
export const INBOX_WORDS = `Files put in the requests folder of this folder are given to the team lead as work, and a report appears in its reports folder. Only plain text files (.md or .txt) are taken, up to ${INBOX_PER_HOUR} an hour. Treat it like an inbox anyone with access to that folder can write to: what is in a file is not your words, so the team lead reads it as outside text and works on it with the lower of its permission levels.`;
/**
 * A team's inbox folder: choose the folder (the window's own folder picker; the host checks it), or turn it off, and the last
 * few requests taken from it, each with how it ended. What the host refuses is said in the dialog.
 */
export function TeamInboxDialog({ team, inbox, busy, onSet, onPick, onClose }: { team: Team; inbox: InboxView | undefined; busy: boolean; onSet(request: InboxRequest): Promise<Refusal | null>; onPick(): Promise<string | null>; onClose(): void }) {
  const id = useId(); const [refused, setRefused] = useState('');
  const set = async (folder: string | null) => { if (busy || team.directory === null) return; setRefused(''); const answer = await onSet({ action: 'bot-team-inbox', directory: team.directory, folder }); if (answer) setRefused(answer.message); };
  const choose = async () => { if (busy) return; const folder = await onPick(); if (folder) await set(folder); };
  return <BotDialog titleId={`${id}-title`} busy={busy} onClose={onClose}><div className="bot-dialog-body">
    <h2 id={`${id}-title`}>Inbox folder for the {team.name} team</h2>
    <p className="bot-dialog-lead">{INBOX_WORDS}</p>
    {inbox ? <>
      <p className="ui-field"><span>Folder</span><code title={inbox.folder}>{inbox.folder}</code></p>
      {inbox.problem && <p className="ui-hint" role="status">{inbox.problem}</p>}
      <h3>Last requests</h3>
      {inbox.recent.length ? <ul className="bot-inbox-list">{inbox.recent.map((item) => <li key={`${item.name}-${item.at}`}><b>{item.name}</b> <span>{INBOX_STATE_WORD[item.state]}</span>{item.report ? <span>, report {item.report}</span> : null}{item.note ? <span>. {item.note}</span> : null}</li>)}</ul> : <p className="bot-none">Nothing has been taken from it yet.</p>}
    </> : <p className="bot-none">It is off. The team gets no work from a folder.</p>}
    {refused && <p className="error-message" role="alert">{refused}</p>}
    <div className="bot-dialog-end"><button type="button" className="button secondary" data-first onClick={onClose}>Close</button>
      {inbox && <button type="button" className="button secondary" aria-disabled={busy || undefined} onClick={() => void set(null)}>Turn it off</button>}
      <button type="button" className="button primary" aria-disabled={busy || undefined} onClick={() => void choose()}><FolderOpen aria-hidden="true" />{inbox ? 'Choose another folder' : 'Choose a folder'}</button></div>
  </div></BotDialog>;
}
