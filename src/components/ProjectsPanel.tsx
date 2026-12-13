import { HelpTip } from './HelpTip';
import { HowThisWorks } from './HowThisWorks';
import { Templates } from './WorkflowCenter';
import { ProjectSetup } from './WorktreeControls';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { closeOnEscape, focusSoon } from './focus-return';
import { useShallow } from 'zustand/react/shallow';
import { ChartColumn, CircleAlert, CircleCheck, Clock, Folder, FolderOpen, FolderPlus, FolderSearch, GitBranch, Github, Info, ListChecks, Plus, RefreshCw, CircleUserRound, Search, SearchX, Settings2, SquareTerminal, X } from 'lucide-react';
import type { GitHubRepository, ProjectGitSummary, ProjectRequest, ProjectResponse } from '../../shared/projects';
import type { ChannelEngine } from '../../shared/types';
import { MAX_CHANNELS } from '../../shared/schemas';
import { channelsOf, useWorkspaceStore } from '../state/workspace-store';
import { clean, folderName, openProject, refreshWorktrees, useWorktrees } from '../state/projects';
import { buildProjects, finishedWorktrees, matchesProject, type ProjectCard } from '../state/project-list';
import { dollars, useHubStore } from '../state/hub-store';
import { loadTasks, useTaskStore } from '../state/task-store';
import { openSettings } from '../state/settings-section';
import { cloneSyncedProject, useSyncedProjects } from '../runtime/recent-projects';
import { addProject, cleanUpWorktrees, findMissing, hideProject, loadProjectGit, revealProject, showProject, useProjectGit, type CleanupResult } from '../runtime/project-actions';
import { ConfirmStep } from './ConfirmStep';
import { compact } from './shell/StatusBar';
import { MenuButton } from './shell/MenuButton';
import { ENGINE_ICONS } from './tile/engine-icons';
import { ago } from './workspace/EmptyWorkspace';
import { examplePath } from './platform';
import { engineOffered } from '../../shared/engine-use';
import { useEngineUse } from '../state/engine-use';

/** Past this many projects the list has a search. */
export const SEARCH_FROM = 5;
/** Cards shown at first, and added by Show more: Git is read only for the cards shown (project-actions.ts). */
export const PAGE_SIZE = 12;

export function ProjectsPanel() { const hidden = useHubStore((state) => state.preferences.hiddenProjects); return <ProjectsPage cards={useProjectCards()} hidden={hidden ?? NONE} />; }
const NONE: string[] = [];
/**
 * The page for a given list (render tests give their own: a store's state is its initial one when rendered to a string).
 * `hidden`: the projects removed from the list (`hiddenProjects`).
 */
/** The three ways to add a project: one form shows at a time (audit 2026-12: all three at once was nine controls). */
export const ADD_KINDS = [{ id: 'folder', label: 'Folder on this computer' }, { id: 'create', label: 'New project' }, { id: 'clone', label: 'From GitHub' }] as const;
export type AddKind = typeof ADD_KINDS[number]['id'];
/** `kind`: the way to add shown first (render tests ask for the others). */
export function ProjectsPage({ cards, hidden = NONE, kind: firstKind = 'folder' }: { cards: ProjectCard[]; hidden?: readonly string[]; kind?: AddKind }) {
  const [path, setPath] = useState(''); const [parent, setParent] = useState(''); const [name, setName] = useState('my-project'); const [initializeGit, setInitializeGit] = useState(true);
  const [owner, setOwner] = useState(''); const [query, setQuery] = useState(''); const [repos, setRepos] = useState<GitHubRepository[]>([]); const [loaded, setLoaded] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  /** The forms to add a project: shown by Add project, and at once while there is no project to list. */
  const [adding, setAdding] = useState<boolean | null>(null); const showAdd = adding ?? cards.length === 0; const [kind, setKind] = useState<AddKind>(firstKind);
  /** Escape closes the forms, and focus goes back to Add project (the same button, which reads Close while they show). */
  const toggle = useRef<HTMLButtonElement>(null); const closeAdd = () => { setAdding(false); focusSoon(() => toggle.current); };
  async function call(request: ProjectRequest): Promise<ProjectResponse> { if (!window.codingHub) throw new Error('Project setup requires the desktop app.'); const result = await window.codingHub.projects(request); if (!result.ok) throw new Error(result.error.message); return result.value; }
  async function run(operation: () => Promise<void>) { if (busy) return; setBusy(true); setError(''); try { await operation(); } catch (e) { setError(e instanceof Error ? e.message : 'Project setup failed.'); } finally { setBusy(false); } }
  function open(directory: string) { openProject(directory); useWorkspaceStore.getState().setView('workspace'); }
  /**
   * Adding a project lists it and leaves the open one open, so new channels still start there (the owner's choice of
   * 2026-12-07; until 1.62.0 it opened). With none open it opens, as channels need a folder; so in the browser preview,
   * which keeps no list.
   */
  const [added, setAdded] = useState(''); const openDirectory = useWorkspaceStore((state) => state.rootDirectory);
  async function add(directory: string) { setAdded(''); if (!useWorkspaceStore.getState().rootDirectory || !window.codingHub) { open(directory); return; } await addProject(directory); setAdded(directory); }
  async function browse(target: 'open' | 'parent') { const selected = await window.codingHub?.pickDirectory(); if (selected) { if (target === 'open') await add(selected); else setParent(selected); } }
  const shown = repos.filter((repo) => repo.nameWithOwner.toLowerCase().includes(query.trim().toLowerCase()));
  // Escape anywhere on the page closes the forms while they show (Add project itself, in the heading, too).
  return <section className="feature-panel hub-panel ui-page tr-projects" onKeyDown={showAdd ? closeOnEscape(closeAdd) : undefined}>
    <header className="ui-page-head"><span className="ui-page-icon"><FolderOpen aria-hidden="true" /></span><div><h1>Projects</h1><p>Your projects on this computer and your others, and what is going on in each.</p></div><div className="ui-page-actions"><button ref={toggle} className={`button ${showAdd ? 'secondary' : 'primary'}`} aria-expanded={showAdd} aria-controls="tr-projects-add" onClick={() => setAdding(!showAdd)}>{showAdd ? <X size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}{showAdd ? 'Close' : 'Add project'}</button></div></header>
    {error && <div className="ui-banner danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}{busy && <div className="ui-banner info" role="status"><Info aria-hidden="true" /><span>Working on project setup…</span></div>}
    {added && !busy && <div className="ui-banner success" role="status"><CircleCheck aria-hidden="true" /><span>{added === openDirectory ? `${folderName(added)} is the open project, and on your list.` : `Added ${folderName(added)} to your projects. New channels still start in the open project; use Open on its card to switch.`}</span></div>}
    {showAdd && <div className="tr-projects-add" id="tr-projects-add">
      <div className="tr-seg tr-projects-kind" role="group" aria-label="How to add a project">{ADD_KINDS.map((item) => <button key={item.id} type="button" aria-pressed={kind === item.id} onClick={() => setKind(item.id)}>{item.label}</button>)}</div>
      {kind === 'folder' && <article className="ui-card tr-projects-open"><div className="ui-card-head"><FolderOpen aria-hidden="true" /><h2>Add a folder on this computer</h2><HelpTip label="Help: Add a folder" text="The picker shows folders only, so an empty file list is expected. Choose the folder containing your code, then click “Use this folder.”" /></div><small className="ui-hint">Any folder with your code. A Git repository is optional.</small><button className="button secondary" disabled={busy || !window.codingHub} onClick={() => void run(() => browse('open'))}><FolderOpen aria-hidden="true" />Choose folder</button>
        <form className="tr-projects-path" onSubmit={(e) => { e.preventDefault(); void run(async () => { if (!window.codingHub) { open(path.trim()); return; } const value = await call({ action: 'validate', directory: path.trim() }) as { directory: string }; await add(value.directory); }); }}><label className="ui-field">Existing folder path<input aria-label="Existing folder path" required value={path} onChange={(e) => setPath(e.target.value)} placeholder={examplePath('Projects', 'my-app')} /></label><button className="button secondary" disabled={busy}>Add this path</button></form>{!window.codingHub && <small className="ui-hint">Browser preview stores the path only. The desktop app checks the folder and uses the native picker.</small>}</article>}
      {kind === 'create' && <article className="ui-card tr-projects-create"><div className="ui-card-head"><FolderPlus aria-hidden="true" /><h2>Create a new local project</h2></div><label className="ui-field">Parent folder<div className="input-with-button"><input aria-label="Project parent folder" value={parent} onChange={(e) => setParent(e.target.value)} placeholder={examplePath('Projects')} /><button className="button secondary" disabled={busy || !window.codingHub} aria-label="Choose folder: the parent folder" onClick={() => void run(() => browse('parent'))}><FolderOpen aria-hidden="true" />Choose folder</button></div></label><label className="ui-field">New project name<input aria-label="New project name" value={name} onChange={(e) => setName(e.target.value)} /><small className="ui-hint">Existing folders and files are preserved.</small></label><label className="ui-check"><input type="checkbox" checked={initializeGit} onChange={(e) => setInitializeGit(e.target.checked)} />Initialize a Git repository (requires Git)</label><button className="button secondary" disabled={busy || !parent || !name || !window.codingHub} onClick={() => void run(async () => { const result = await call({ action: 'create', parent, name, initializeGit }) as { directory: string }; await add(result.directory); })}><Plus size={16} />Create project</button>{(!parent || !name) && <small className="ui-hint">{!parent ? 'Choose a parent folder first.' : 'Give the project a name first.'}</small>}</article>}
      {kind === 'clone' && <article className="ui-card tr-projects-clone"><div className="ui-card-head"><Github aria-hidden="true" /><h2>Your GitHub repositories</h2>{loaded && <span className="ui-count neutral">{repos.length}</span>}<div className="ui-card-actions"><button className="button small" onClick={() => useWorkspaceStore.getState().setView('accounts')}><CircleUserRound size={16} />Connect GitHub</button></div></div>
        {/* Cloning uses the same parent folder as New project, chosen here or there, so the destination is shown. */}
        <div className="tr-clone-dest"><span>{parent ? <>Clones go into <code title={parent}>{parent}</code>.</> : <span className="tr-clone-dest-missing">Choose the folder clones go into first.</span>}</span><button className="button secondary small" disabled={busy || !window.codingHub} aria-label="Choose folder: where clones go" onClick={() => void run(() => browse('parent'))}><FolderOpen size={16} aria-hidden="true" />Choose folder</button></div>
        <div className="hub-toolbar"><label className="ui-field">GitHub owner (optional)<input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Your account or organization" /></label><button className="button secondary" disabled={busy || !window.codingHub} onClick={() => void run(async () => { setRepos(await call({ action: 'github-list', ...(owner.trim() ? { owner: owner.trim() } : {}) }) as GitHubRepository[]); setLoaded(true); })}><RefreshCw size={16} />Load GitHub repositories</button>{loaded && repos.length > 0 && <label className="ui-field">Filter repositories<input aria-label="Filter repositories" value={query} onChange={(e) => setQuery(e.target.value)} /></label>}</div>
        <small className="ui-hint">Lists up to 100 repositories of your account or this owner. Existing folders are never replaced.</small>
        <HowThisWorks><p>GitHub CLI lists repositories owned by your account or the owner you enter, not every repository you can access. Cloning creates a new folder with the repository name in the parent folder.</p></HowThisWorks>
        {shown.length > 0 && <ul className="ui-list">{shown.map((repo) => <li className="ui-row github-repository" key={repo.nameWithOwner}><span className="ui-avatar neutral" aria-hidden="true"><Github /></span><span className="ui-row-main"><strong>{repo.nameWithOwner}</strong><small>{repo.description || 'No description'}</small></span><span className="ui-badge neutral">{repo.isPrivate ? 'Private' : 'Public'}</span><button className="button small" disabled={busy || !parent} onClick={() => void run(async () => { const result = await call({ action: 'github-clone', repository: repo.nameWithOwner, parent }) as { directory: string }; await add(result.directory); })}>Clone</button></li>)}</ul>}
        {loaded && !repos.length && <div className="ui-empty"><Github aria-hidden="true" /><h3>No repositories returned</h3><p>Check the owner and account permissions, or clone by name below.</p></div>}
        {repos.length > 0 && !shown.length && <div className="ui-empty"><SearchX aria-hidden="true" /><h3>No repositories match</h3><p>Nothing in the {repos.length} loaded matches “{query.trim()}”.</p><button className="button secondary" onClick={() => setQuery('')}>Clear filter</button></div>}
        <CloneByName disabled={busy || !parent} reason={parent ? undefined : 'Choose the folder clones go into first.'} clone={(repository) => run(async () => { const result = await call({ action: 'github-clone', repository, parent }) as { directory: string }; await add(result.directory); })} /></article>}
    </div>}
    <YourProjects cards={cards} hidden={hidden} />
    {/* Project templates (until 1.31 in the Workflow center): save this workspace's setup, or apply one. */}
    <div className="workbench-page tr-project-templates"><Templates /></div></section>;
}
function CloneByName({ disabled, reason, clone }: { disabled: boolean; reason?: string; clone: (repository: string) => Promise<void> }) { const [repository, setRepository] = useState(''); return <form className="hub-toolbar" onSubmit={(e) => { e.preventDefault(); void clone(repository.trim()); }}><label className="ui-field">GitHub owner/repository<input aria-label="GitHub owner/repository" required value={repository} onChange={(e) => setRepository(e.target.value)} placeholder="owner/repository" /></label><button className="button secondary" disabled={disabled || !repository}>Clone by name</button>{reason && <small className="ui-hint">{reason}</small>}</form>; }

/** The project list from the stores Trace already keeps (project-list.ts); tasks and worktrees are read again on opening. */
function useProjectCards(): ProjectCard[] {
  const { rootDirectory, sessions } = useWorkspaceStore(useShallow((state) => ({ rootDirectory: state.rootDirectory, sessions: state.sessions })));
  const { recent, openedAt, hidden, usage } = useHubStore(useShallow((state) => ({ recent: state.preferences.recentProjects, openedAt: state.preferences.projectOpenedAt, hidden: state.preferences.hiddenProjects, usage: state.usage })));
  const synced = useSyncedProjects((state) => state.list); const worktrees = useWorktrees((state) => state.list); const tasks = useTaskStore((state) => state.tasks);
  useEffect(() => { void loadTasks(); void refreshWorktrees(); }, []);
  return useMemo(() => buildProjects({ rootDirectory, recent: recent ?? [], openedAt: openedAt ?? {}, hidden: hidden ?? [], synced, worktrees, channels: channelsOf(sessions), tasks, usage }), [rootDirectory, sessions, recent, openedAt, hidden, usage, synced, worktrees, tasks]);
}

function YourProjects({ cards, hidden }: { cards: ProjectCard[]; hidden: readonly string[] }) {
  const [query, setQuery] = useState(''); const [limit, setLimit] = useState(PAGE_SIZE);
  const { byFolder, missing } = useProjectGit(useShallow((state) => ({ byFolder: state.byFolder, missing: state.missing })));
  const full = useWorkspaceStore((state) => state.sessions.length >= MAX_CHANNELS);
  const matched = query.trim() ? cards.filter((card) => matchesProject(card, query)) : cards; const shown = matched.slice(0, limit);
  const local = cards.flatMap((card) => card.directory ? [card.directory] : []); const localKey = local.join('\n');
  const visible = shown.flatMap((card) => card.directory && !missing.includes(card.directory) ? [card.directory] : []); const visibleKey = visible.join('\n');
  useEffect(() => { void findMissing(local); }, [localKey]);
  useEffect(() => { void loadProjectGit(visible); }, [visibleKey]);
  const refresh = () => { void loadTasks(); void refreshWorktrees(); void findMissing(local).then(() => loadProjectGit(visible, true)); };
  return <section className="tr-projects-list" aria-labelledby="tr-projects-list-title">
    <div className="tr-projects-list-head"><h2 className="ui-section-title" id="tr-projects-list-title">Your projects</h2>{cards.length > 0 && <span className="ui-count neutral">{cards.length}</span>}
      {cards.length > SEARCH_FROM && <label className="help-search tr-projects-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search projects" placeholder="Search by name or folder" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE_SIZE); }} /></label>}
      {cards.length > 0 && <button className="button secondary small tr-projects-refresh" disabled={!window.codingHub} onClick={refresh}><RefreshCw size={16} aria-hidden="true" />Refresh</button>}</div>
    {!cards.length ? <div className="ui-empty"><Folder aria-hidden="true" /><h3>No projects yet</h3><p>Add a folder, create a project or clone one above. It is listed here from then on.</p></div>
      : !matched.length ? <div className="ui-empty"><SearchX aria-hidden="true" /><h3>No projects match</h3><p>None of your {cards.length} projects has “{query.trim()}” in its name or folder.</p><button className="button secondary" onClick={() => setQuery('')}>Clear search</button></div>
      : <ul className="tr-projects-cards">{shown.map((card) => <li key={card.key}><ProjectCardView card={card} git={card.directory ? byFolder[card.directory] : undefined} missing={Boolean(card.directory && missing.includes(card.directory))} full={full} /></li>)}</ul>}
    {matched.length > shown.length && <button className="button secondary tr-projects-more" onClick={() => setLimit(limit + PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, matched.length - shown.length)} more of {matched.length - shown.length}</button>}
    <HiddenProjects cards={cards} hidden={hidden} />
  </section>;
}

/** The projects removed from the list, each with Show again; one still listed (open, or with channels) is not among them. */
export function HiddenProjects({ cards, hidden }: { cards: ProjectCard[]; hidden: readonly string[] }) {
  const [error, setError] = useState('');
  const listed = new Set(cards.map((card) => card.key)); const entries = hidden.filter((entry) => !listed.has(entry.startsWith('github:') ? entry : clean(entry)));
  if (!entries.length) return null;
  return <details className="ui-how tr-projects-hidden"><summary>Show hidden projects ({entries.length})</summary>
    {error && <p className="error-message" role="alert">{error}</p>}
    <ul className="ui-list">{entries.map((entry) => { const repository = entry.startsWith('github:') ? entry.slice(7) : null; return <li className="ui-row" key={entry}><Folder size={16} aria-hidden="true" /><span className="ui-row-main"><strong>{repository ? repository.split('/')[1] : folderName(entry)}</strong><small><code>{repository ?? entry}</code></small></span>
      <button className="button secondary small" aria-label={`Show ${repository ?? entry} again`} onClick={() => { setError(''); void showProject(entry).catch((e) => setError(e instanceof Error ? e.message : 'That did not work.')); }}>Show again</button></li>; })}</ul></details>;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** The Git line of a card: the branch and how many files differ, while it is read, or why there is none. */
export function gitText(git: ProjectGitSummary | 'loading' | undefined, missing: boolean) {
  if (missing) return 'Folder not found';
  if (!git || git === 'loading') return 'Reading Git…';
  if (!git.git) return git.unavailable ? 'Git status unavailable' : 'Not a Git repository';
  return `${git.branch ?? 'Detached HEAD'} · ${git.changed === 0 ? 'no changes' : `${git.limited ? 'over ' : ''}${plural(git.changed, 'changed file')}`}`;
}
/** This week's use of a project, as the Usage page counts 7 d: its tokens and their cost. */
export function weekText(week: ProjectCard['week']) {
  if (!week.runs) return 'No runs in 7 days';
  return `${compact(week.tokens)} tokens · ${dollars(week.cost)}${week.unpriced ? ` (${week.unpriced} unpriced)` : ''}`;
}
const NEW_CHANNELS: { engine: ChannelEngine; label: string }[] = [{ engine: 'shell', label: 'Terminal' }, { engine: 'claude', label: 'Claude Code' }, { engine: 'codex', label: 'Codex' }, { engine: 'gemini', label: 'Gemini' }];

/** Remove from list's question: the files stay, and it can be shown again. */
export function RemoveStep({ card, busy, onRemove, onCancel }: { card: ProjectCard; busy: boolean; onRemove: () => void; onCancel: () => void }) {
  return <ConfirmStep question={`Remove ${card.name} from the list? ${card.synced ? 'Nothing on the other computer changes' : 'Its files are not touched'}; Show hidden projects brings it back.`} action="Remove from list" className="button secondary small" actionClassName="button primary small" busy={busy} onConfirm={onRemove} onCancel={onCancel} />;
}
/** One project's card: what is going on there, and what can be done with it. */
export function ProjectCardView({ card, git, missing, full, now = Date.now() }: { card: ProjectCard; git: ProjectGitSummary | 'loading' | undefined; missing: boolean; full: boolean; now?: number }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [settings, setSettings] = useState(false);
  const [confirming, setConfirming] = useState(false); const [cleanup, setCleanup] = useState<CleanupResult | null>(null); const [removing, setRemoving] = useState(false);
  const act =(operation: () => Promise<unknown>) => void (async () => { setBusy(true); setError(''); try { await operation(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.'); } finally { setBusy(false); } })();
  const directory = card.directory; const usable = Boolean(directory) && !missing; const desktop = Boolean(window.codingHub);
  const open = () => { openProject(directory!); useWorkspaceStore.getState().setView('workspace'); };
  const newChannel = (engine: ChannelEngine) => { openProject(directory!); const state = useWorkspaceStore.getState(); state.addSession(engine); state.setView('workspace'); };
  const finished = finishedWorktrees(card); const ids = useId(); const use = useEngineUse();
  // buildProjects keeps the open project and one with channels, so removing them would do nothing.
  const kept = card.open ? 'The open project stays in the list.' : card.channels.length ? 'A project with channels stays in the list.' : null;
  // Asked first; Show hidden projects, under the list, brings it back.
  /** Keep gives focus back to Remove from list (ConfirmStep's own button goes with it). */
  const removeButton = useRef<HTMLButtonElement>(null);
  const remove = removing ? <RemoveStep card={card} busy={busy} onRemove={() => act(() => hideProject(directory ?? card.key, directory))} onCancel={() => { setRemoving(false); focusSoon(() => removeButton.current); }} />
    : <button ref={removeButton} className="button secondary small" disabled={busy || Boolean(kept)} aria-describedby={kept ? `${ids}-kept` : undefined} onClick={() => setRemoving(true)}>Remove from list</button>;
  return <article className={`ui-card tr-project-card${card.open ? ' open' : ''}${missing ? ' missing' : ''}`} aria-label={`Project ${card.name}`}>
    <div className="ui-card-head"><Folder aria-hidden="true" /><h3 title={directory ?? card.synced?.repository}>{card.name}</h3>
      {card.open && <span className="ui-badge accent dot">Open</span>}{missing && <span className="ui-badge danger">Folder not found</span>}{card.synced && <span className="ui-badge neutral">On {card.synced.machine}</span>}
      <div className="ui-card-actions">{card.synced
        ? <button className="button primary small" disabled={busy || !desktop} onClick={() => act(async () => { /* A failed clone is said here too (the project menu says it as well). */ if (!await cloneSyncedProject(card.synced!)) { const said = useSyncedProjects.getState().error; if (said) throw new Error(said); } })}><Github size={16} aria-hidden="true" />Clone here</button>
        : <><button className="button primary small" disabled={!usable} onClick={open}>{card.open ? 'Go to channels' : 'Open'}</button>
          <MenuButton buttonClassName="button secondary small" ariaLabel={`New channel here, in ${card.name}`} disabled={!usable || full} describedBy={usable && full ? `${ids}-full` : undefined} label={<><Plus size={16} aria-hidden="true" />New channel here</>} items={NEW_CHANNELS.filter(({ engine }) => engineOffered(use, engine)).map(({ engine, label }) => { const Icon = ENGINE_ICONS[engine]; return { label, icon: <span className={`ui-avatar small ${engine}`} aria-hidden="true"><Icon /></span>, onSelect: () => newChannel(engine) }; })} /></>}</div></div>
    <p className="tr-project-path"><code>{directory ?? card.synced?.repository}</code></p>
    {card.synced ? <p className="ui-hint">Opened on {card.synced.machine}, not on this computer. Clone here picks a folder for it and opens it.</p>
      : <ul className="tr-project-facts">
        <li><GitBranch size={16} aria-hidden="true" /><span>{gitText(git, missing)}</span></li>
        <li><SquareTerminal size={16} aria-hidden="true" /><span>{card.channels.length ? `${plural(card.running, 'channel')} running${card.channels.length > card.running ? ` of ${card.channels.length}` : ''}` : 'No channels'}</span></li>
        <li><ListChecks size={16} aria-hidden="true" /><span>{card.tasks.open || card.tasks.review ? [card.tasks.open ? plural(card.tasks.open, 'open task') : '', card.tasks.review ? `${card.tasks.review} ready for review` : ''].filter(Boolean).join(' · ') : 'No open tasks'}</span></li>
        <li><ChartColumn size={16} aria-hidden="true" /><span>{weekText(card.week)}</span></li>
        <li><Clock size={16} aria-hidden="true" /><span>{card.openedAt ? `Opened ${ago(card.openedAt, now)}` : card.lastUsed ? `Last run ${ago(card.lastUsed, now)}` : 'Not opened here yet'}</span></li>
      </ul>}
    {missing && <p className="ui-hint">Moved or deleted. Remove it from the list, or add the folder where it is now with Add project.</p>}
    {card.worktrees.length > 0 && <div className="tr-project-worktrees"><h4>Worktrees <span className="ui-count neutral">{card.worktrees.length}</span></h4>
      <ul className="ui-list">{card.worktrees.map(({ tree, tasks, channels }) => <li className="ui-row" key={tree.id}><GitBranch size={16} aria-hidden="true" /><span className="ui-row-main"><strong>{tree.branch}</strong><small>{tasks.length ? tasks.map((task) => `${task.title} (${task.status === 'queued' ? 'to do' : task.status === 'active' ? 'working' : task.status === 'review' ? 'ready for review' : 'done'})`).join(' · ') : 'No task'}</small></span>{channels > 0 && <span className="ui-badge accent">{plural(channels, 'channel')}</span>}</li>)}</ul>
      {confirming ? <div className="tr-project-confirm"><p className="control-note">Remove {plural(finished.length, 'worktree folder')} with no channel and no open task? Branches and commits are kept, and any worktree with changes or ignored files stays.</p><div className="ui-actions"><button className="button danger solid small" disabled={busy} onClick={() => act(async () => { setCleanup(await cleanUpWorktrees(finished)); setConfirming(false); })}>Remove {plural(finished.length, 'worktree')}</button><button className="button secondary small" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button></div></div>
        : <div className="ui-actions"><button className="button secondary small" disabled={busy || !finished.length || !desktop} aria-describedby={finished.length ? undefined : `${ids}-unfinished`} onClick={() => { setCleanup(null); setConfirming(true); }}>Clean up finished worktrees{finished.length ? ` (${finished.length})` : ''}</button>{!finished.length && <small className="ui-hint" id={`${ids}-unfinished`}>Each worktree has a channel or a task not done yet.</small>}</div>}
      {cleanup && <div className="tr-project-cleanup" role="status"><p className="control-note">{cleanup.removed.length ? `Removed ${plural(cleanup.removed.length, 'worktree')}.` : 'No worktree was removed.'}{cleanup.kept.length ? ` Kept ${cleanup.kept.length}:` : ''}</p>{cleanup.kept.length > 0 && <ul>{cleanup.kept.map(({ tree, reason }) => <li key={tree.id}><code>{tree.branch}</code>: {reason}</li>)}</ul>}</div>}
    </div>}
    {usable && desktop && settings && <div className="tr-project-settings"><h4>New worktrees</h4><ProjectSetup directory={directory!} />
      <h4>Automatic checks</h4><p className="control-note">After an agent's turn changes files, Trace runs this project's own typecheck and test scripts (or cargo test, or go test). There is no command to set per project; turn the checks on or off for every project in Settings, under Tasks and checks.</p>
      <div className="ui-actions"><button className="button secondary small" onClick={() => openSettings('tasks')}><Settings2 size={16} aria-hidden="true" />Open Settings</button></div></div>}
    {error && <p className="error-message" role="alert">{error}</p>}
    <div className="ui-actions tr-project-actions">
      {usable && desktop && <button className="button secondary small" aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings2 size={16} aria-hidden="true" />Project settings</button>}
      {usable && desktop && <button className="button secondary small" disabled={busy} onClick={() => act(() => revealProject(directory!))}><FolderSearch size={16} aria-hidden="true" />Show folder</button>}
      {remove}
    </div>
    {usable && full && !card.synced && <p className="ui-hint tr-project-why" id={`${ids}-full`}>Trace runs at most {MAX_CHANNELS} channels. Close one to start another here.</p>}
    {kept && <p className="ui-hint tr-project-why" id={`${ids}-kept`}>{kept}</p>}
  </article>;
}
