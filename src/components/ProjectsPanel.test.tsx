import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ManagedWorktree } from '../../shared/project-tools';
import type { Task } from '../../shared/workbench';
import { gitText, ProjectCardView, ProjectsPage, ProjectsPanel, RemoveStep, SEARCH_FROM, weekText } from './ProjectsPanel';
import { buildProjects, type ProjectCard } from '../state/project-list';
import { useWorkspaceStore } from '../state/workspace-store';

const card = (extra: Partial<ProjectCard> = {}): ProjectCard => ({ key: 'c:/code/app', name: 'app', directory: 'C:/code/app', open: false, channels: [], running: 0, tasks: { open: 0, review: 0 }, week: { tokens: 0, cost: null, unpriced: 0, runs: 0 }, openedAt: null, lastUsed: null, worktrees: [], synced: null, ...extra });
const tree: ManagedWorktree = { id: '00000000-0000-4000-8000-000000000001', repository: 'C:/code/app', directory: 'C:/Trace/worktrees/one', branch: 'coding-hub/one', createdAt: '2026-12-01T00:00:00.000Z' };
const task = (title: string, status: Task['status']): Task => ({ id: title, title, directory: tree.directory, sessionId: null, scope: [], status, notes: '', verificationId: null, createdAt: '2026-12-01T00:00:00.000Z' });
const now = Date.parse('2026-12-06T12:00:00.000Z');

describe('the Projects page', () => {
  beforeEach(() => { vi.stubGlobal('window', { codingHub: { projects: async () => ({ ok: true, value: null }) } }); });
  afterEach(() => { vi.unstubAllGlobals(); useWorkspaceStore.setState({ rootDirectory: null }); });

  it('says what is going on in a project: Git, channels, tasks, this week and when it was opened', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ open: true, running: 1, channels: [{ id: 'a' }, { id: 'b' }] as never, tasks: { open: 2, review: 1 }, week: { tokens: 12_300, cost: 1.5, unpriced: 0, runs: 3 }, openedAt: '2026-12-06T10:00:00.000Z' })} git={{ directory: 'C:/code/app', git: true, branch: 'main', changed: 3, limited: false }} missing={false} full={false} now={now} />);
    expect(html).toContain('Open</span>'); expect(html).toContain('Go to channels'); expect(html).toContain('main · 3 changed files');
    expect(html).toContain('1 channel running of 2'); expect(html).toContain('2 open tasks · 1 ready for review'); expect(html).toContain('12.3k tokens · $1.50'); expect(html).toContain('Opened 2 h ago');
    expect(html).toContain('New channel here'); expect(html).toContain('Show folder'); expect(html).toContain('Project settings');
    // The open project stays in the list, and the card says so where it is seen and read.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Remove from list/); expect(html).toMatch(/aria-describedby="([^"]+)"[^>]*>Remove from list[\s\S]*id="\1">The open project stays in the list\./);
  });
  it('keeps a project with channels in the list, saying why, as buildProjects does', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ channels: [{ id: 'a', status: 'exited' }] as never })} git={undefined} missing={false} full={false} now={now} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Remove from list/); expect(html).toContain('A project with channels stays in the list.');
    const free = renderToStaticMarkup(<ProjectCardView card={card()} git={undefined} missing={false} full={false} now={now} />);
    expect(free).toMatch(/<button class="button secondary small">Remove from list/); expect(free).not.toContain('stays in the list');
  });
  it('says why New channel here and Clean up are off in a line the button names, not only a tooltip', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ worktrees: [{ tree, tasks: [task('Add search', 'active')], channels: 0 }] })} git={undefined} missing={false} full now={now} />);
    expect(html).toMatch(/aria-describedby="([^"]+)"[^>]*aria-haspopup="menu"[^>]*disabled=""[\s\S]*id="\1">Trace runs at most 12 channels\. Close one to start another here\./);
    expect(html).toMatch(/disabled="" aria-describedby="([^"]+)">Clean up finished worktrees<\/button><small class="ui-hint" id="\1">Each worktree has a channel or a task not done yet\./);
    const room = renderToStaticMarkup(<ProjectCardView card={card({ worktrees: [{ tree, tasks: [], channels: 0 }] })} git={undefined} missing={false} full={false} now={now} />);
    expect(room).not.toContain('aria-describedby'); expect(room).not.toContain('Trace runs at most'); expect(room).not.toContain('Each worktree has');
  });
  it('marks a folder that is gone, and offers only to remove it', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ lastUsed: '2026-12-04T12:00:00.000Z' })} git={undefined} missing full={false} now={now} />);
    expect(html).toContain('Folder not found'); expect(html).toMatch(/<button class="button primary small" disabled="">Open/); expect(html).not.toContain('Show folder'); expect(html).not.toContain('Project settings');
    expect(html).toContain('Last run 2 days ago'); expect(html).toMatch(/<button class="button secondary small">Remove from list/);
  });
  it('offers to clone another computer’s project here', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ key: 'github:me/api', name: 'api', directory: null, synced: { name: 'api', repository: 'me/api', machine: 'Laptop' } })} git={undefined} missing={false} full={false} />);
    expect(html).toContain('On Laptop'); expect(html).toContain('Clone here'); expect(html).toContain('<code>me/api</code>'); expect(html).not.toContain('New channel here');
  });
  it('lists a project’s worktrees with their tasks, and cleans up only the finished ones', () => {
    const html = renderToStaticMarkup(<ProjectCardView card={card({ worktrees: [{ tree, tasks: [task('Fix login', 'done')], channels: 0 }, { tree: { ...tree, id: '2', branch: 'coding-hub/two' }, tasks: [task('Add search', 'review')], channels: 1 }] })} git={'loading'} missing={false} full={false} />);
    expect(html).toContain('coding-hub/one'); expect(html).toContain('Fix login (done)'); expect(html).toContain('Add search (ready for review)'); expect(html).toContain('1 channel');
    expect(html).toContain('Clean up finished worktrees (1)'); expect(html).toContain('Reading Git…');
  });
  it('describes Git and usage in plain words', () => {
    expect(gitText({ directory: 'x', git: false }, false)).toBe('Not a Git repository'); expect(gitText({ directory: 'x', git: false, unavailable: true }, false)).toBe('Git status unavailable');
    expect(gitText({ directory: 'x', git: true, branch: null, changed: 0, limited: false }, false)).toBe('Detached HEAD · no changes');
    expect(gitText({ directory: 'x', git: true, branch: 'b', changed: 1000, limited: true }, false)).toBe('b · over 1000 changed files');
    expect(weekText({ tokens: 0, cost: null, unpriced: 0, runs: 0 })).toBe('No runs in 7 days');
    expect(weekText({ tokens: 2_000_000, cost: null, unpriced: 2, runs: 2 })).toBe('2m tokens · — (2 unpriced)');
  });
  it('says beside each disabled add button what is missing, and lets the GitHub card choose its own folder', () => {
    expect(renderToStaticMarkup(<ProjectsPage cards={[]} kind="create" />)).toContain('Choose a parent folder first.');
    const clone = renderToStaticMarkup(<ProjectsPage cards={[]} kind="clone" />);
    expect(clone).toContain('Choose the folder clones go into first.');
    // Named with the words on the button first (WCAG 2.5.3: a person who says "Choose folder" reaches it).
    expect(clone).toContain('aria-label="Choose folder: where clones go"'); expect(renderToStaticMarkup(<ProjectsPage cards={[]} kind="create" />)).toContain('aria-label="Choose folder: the parent folder"');
  });
  it('shows one way to add a project at a time, chosen above its form', () => {
    const folder = renderToStaticMarkup(<ProjectsPage cards={[]} />);
    expect(folder).toContain('role="group" aria-label="How to add a project"'); expect(folder).toContain('aria-pressed="true">Folder on this computer</button>');
    expect(folder).toContain('Existing folder path'); expect(folder).not.toContain('New project name'); expect(folder).not.toContain('Load GitHub repositories');
    const create = renderToStaticMarkup(<ProjectsPage cards={[]} kind="create" />);
    expect(create).toContain('New project name'); expect(create).not.toContain('Existing folder path'); expect(create).toContain('aria-pressed="true">New project</button>');
    const clone = renderToStaticMarkup(<ProjectsPage cards={[]} kind="clone" />);
    expect(clone).toContain('Load GitHub repositories'); expect(clone).not.toContain('New project name');
  });
  it('lists the projects first, with search past a few, and keeps the add forms behind Add project', () => {
    const recent = Array.from({ length: SEARCH_FROM + 1 }, (_, index) => `C:/code/p${index}`);
    const html = renderToStaticMarkup(<ProjectsPage cards={buildProjects({ rootDirectory: null, recent, openedAt: {}, hidden: [], synced: [], worktrees: [], channels: [], tasks: [], usage: [] })} />);
    expect(html).toContain('Your projects'); expect(html).toContain('aria-label="Search projects"'); expect(html).toContain('Add project'); expect(html).toContain('aria-label="Project p5"');
    expect(html).not.toContain('Existing folder path'); expect(html.indexOf('Your projects')).toBeLessThan(html.indexOf('Project templates'));
    // Up to a page of cards at first.
    const many = Array.from({ length: 30 }, (_, index) => `C:/code/q${index}`);
    expect(renderToStaticMarkup(<ProjectsPage cards={buildProjects({ rootDirectory: null, recent: [], openedAt: {}, hidden: [], synced: [], worktrees: [], channels: [], tasks: many.map((directory, index) => ({ id: `${index}`, title: 't', directory, sessionId: null, scope: [], status: 'queued', notes: '', verificationId: null, createdAt: '' })), usage: [] })} />)).toContain('Show 12 more of 18');
  });
  it('lists the removed projects under the list, each with Show again, leaving out one still listed', () => {
    const hidden = ['C:\\code\\old', 'github:me/api', 'C:/code/open'];
    const html = renderToStaticMarkup(<ProjectsPage cards={[card({ key: 'c:/code/open', name: 'open', directory: 'C:/code/open', open: true })]} hidden={hidden} />);
    expect(html).toContain('<summary>Show hidden projects (2)</summary>'); expect(html).toContain('<strong>old</strong>'); expect(html).toContain('<code>C:\\code\\old</code>');
    expect(html).toContain('<strong>api</strong>'); expect(html).toContain('<code>me/api</code>'); expect(html).toContain('aria-label="Show me/api again"'); expect(html).not.toContain('Show C:/code/open again');
    expect(renderToStaticMarkup(<ProjectsPage cards={[card()]} />)).not.toContain('Show hidden projects');
  });
  it('asks before removing a project from the list, saying it can be shown again', () => {
    const html = renderToStaticMarkup(<RemoveStep card={card()} busy={false} onRemove={() => {}} onCancel={() => {}} />);
    expect(html).toContain('Remove app from the list? Its files are not touched; Show hidden projects brings it back.'); expect(html).toContain('>Remove from list</button>'); expect(html).toContain('>Keep</button>');
    expect(renderToStaticMarkup(<RemoveStep card={card({ synced: { name: 'api', repository: 'me/api', machine: 'Laptop' } })} busy={false} onRemove={() => {}} onCancel={() => {}} />)).toContain('Nothing on the other computer changes');
  });
  it('shows the add forms at once when there is no project yet', () => {
    const html = renderToStaticMarkup(<ProjectsPanel />);
    expect(html).toContain('Existing folder path'); expect(html).toContain('How to add a project'); expect(html).toContain('No projects yet'); expect(html).not.toContain('Search projects');
    // Adding lists a project without opening it (addProject), so the forms say add, not open.
    expect(html).toContain('<h2>Add a folder on this computer</h2>'); expect(html).toContain('>Add this path</button>'); expect(html).not.toContain('and open');
    expect(renderToStaticMarkup(<ProjectsPage cards={[]} kind="create" />)).toContain('Create project</button>');
  });
});
