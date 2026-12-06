import type { SyncedProject, UsageRecord } from '../../shared/hub';
import type { ManagedWorktree } from '../../shared/project-tools';
import type { Session } from '../../shared/types';
import type { Task } from '../../shared/workbench';
import { channelDirectory } from './channel-names';
import { clean, folderName, within } from './projects';
import { inWindow, usageTotals } from './usage-summary';

/**
 * The Projects page's list (docs/reference.md, Projects), built only from what Trace already knows: the recent projects,
 * the open one, channels, tasks, managed worktrees, this computer's recorded runs, and other computers' projects.
 */
export interface ProjectSources {
  rootDirectory: string | null; recent: readonly string[]; openedAt: Readonly<Record<string, string>>; hidden: readonly string[];
  synced: readonly SyncedProject[]; worktrees: readonly ManagedWorktree[]; channels: readonly Session[]; tasks: readonly Task[]; usage: readonly UsageRecord[]; now?: Date;
}
export interface ProjectWorktree { tree: ManagedWorktree; tasks: Task[]; channels: number }
export interface ProjectCard {
  /** The folder's key, or `github:owner/repository` for another computer's project. */
  key: string; name: string; directory: string | null; open: boolean;
  channels: Session[]; running: number; tasks: { open: number; review: number };
  /** The last 7 days of this computer's runs here, as the Usage page counts a 7 d window: tokens are input and output. */
  week: { tokens: number; cost: number | null; unpriced: number; runs: number };
  openedAt: string | null; lastUsed: string | null; worktrees: ProjectWorktree[];
  /** Opened on another computer and not here: offered to clone. */
  synced: SyncedProject | null;
}
/** A channel that is on: started, working, or waiting for the person. */
export const channelOn = (session: Session) => session.status === 'running' || session.status === 'starting' || session.status === 'waiting';
/** Another computer's project as a key in `hiddenProjects`. */
export const syncedKey = (project: Pick<SyncedProject, 'repository'>) => `github:${project.repository}`;

/** A drive root, a share's root, or a home folder (or the folder of them): never a project the folders inside it join. */
export const container = (key: string) => /^(?:[a-z]:|\/\/[^/]+\/[^/]+)?$|^(?:[a-z]:\/users|\/users|\/home)(?:\/[^/]+)?$/.test(key);
const newest = (a: string | null, b: string | null) => !a ? b : !b ? a : a > b ? a : b;
export function buildProjects(sources: ProjectSources): ProjectCard[] {
  const { rootDirectory, worktrees } = sources; const now = sources.now ?? new Date();
  // A folder in a managed worktree belongs to the repository it came from.
  const base = (folder: string) => worktrees.find((tree) => within(folder, tree.directory))?.repository ?? folder;
  const cards = new Map<string, ProjectCard>();
  const add = (directory: string) => { const key = clean(directory); if (!cards.has(key)) cards.set(key, { key, name: folderName(directory), directory, open: Boolean(rootDirectory) && key === clean(rootDirectory!), channels: [], running: 0, tasks: { open: 0, review: 0 }, week: { tokens: 0, cost: null, unpriced: 0, runs: 0 }, openedAt: null, lastUsed: null, worktrees: [], synced: null }); return cards.get(key)!; };
  // The person's own projects stand as they are, a folder inside one too; every other folder joins the deepest one that takes it in.
  for (const directory of [rootDirectory, ...sources.recent]) if (directory) add(directory);
  const channelFolder = (session: Session) => { const folder = channelDirectory(session, rootDirectory); return folder ? base(folder) : null; };
  const records = sources.usage.filter((record) => !record.machine && record.cwd);
  const others = [...sources.channels.map(channelFolder), ...sources.tasks.map((task) => base(task.directory)), ...worktrees.map((tree) => tree.repository), ...new Set(records.map((record) => base(record.cwd)))].filter((folder): folder is string => Boolean(folder));
  /**
   * Which folders take in the folders inside them: a project opened here (now or among the last MAX_OPENED_AT) and a managed
   * worktree's repository (a Git repository's top). A folder known only from runs, tasks or channels may be a parent of
   * projects (a channel once run in the home folder), so it takes in none; nor does a drive root or a home folder.
   */
  const roots = new Set([rootDirectory, ...sources.recent, ...Object.keys(sources.openedAt), ...worktrees.map((tree) => tree.repository)].flatMap((folder) => folder && !container(clean(folder)) ? [clean(folder)] : []));
  const holder = (folder: string) => { const key = clean(folder); let found: ProjectCard | null = null; for (const card of cards.values()) if ((card.key === key || (roots.has(card.key) && within(key, card.key))) && (!found || card.key.length > found.key.length)) found = card; return found; };
  // Outermost first, so a project opened here is a card before the folders inside it come to it.
  for (const folder of [...new Set(others)].sort((a, b) => clean(a).length - clean(b).length)) if (!holder(folder)) add(folder);
  // Every folder now has its project; each is looked up once (a long run history repeats a few folders many times).
  const owners = new Map<string, ProjectCard | null>(); const owner = (folder: string) => { if (!owners.has(folder)) owners.set(folder, holder(base(folder))); return owners.get(folder)!; };
  for (const session of sources.channels) { const folder = channelFolder(session); const card = folder ? owner(folder) : null; if (!card) continue; card.channels.push(session); if (channelOn(session)) card.running++; }
  for (const task of sources.tasks) { const card = owner(task.directory); if (!card) continue; if (task.status === 'review') card.tasks.review++; else if (task.status !== 'done') card.tasks.open++; }
  for (const tree of worktrees) owner(tree.repository)?.worktrees.push({ tree, tasks: sources.tasks.filter((task) => within(task.directory, tree.directory)), channels: sources.channels.filter((session) => { const folder = channelDirectory(session, rootDirectory); return Boolean(folder) && within(folder!, tree.directory); }).length });
  const byCard = new Map<ProjectCard, UsageRecord[]>();
  for (const record of records) { const card = owner(record.cwd); if (!card) continue; const list = byCard.get(card); if (list) list.push(record); else byCard.set(card, [record]); card.lastUsed = newest(card.lastUsed, record.timestamp); }
  for (const [card, list] of byCard) { const week = inWindow(list, 7, now); const totals = usageTotals(week); card.week = { tokens: totals.input + totals.output, cost: totals.cost, unpriced: totals.unpriced, runs: week.length }; }
  for (const [directory, at] of Object.entries(sources.openedAt)) { const card = cards.get(clean(directory)); if (card) card.openedAt = newest(card.openedAt, at); }
  // Removed from the list: unless it is open or has channels, which would be lost from sight.
  const hidden = new Set(sources.hidden.map((item) => item.startsWith('github:') ? item : clean(item)));
  const local = [...cards.values()].filter((card) => card.open || card.channels.length > 0 || !hidden.has(card.key));
  const activity = (card: ProjectCard) => newest(card.openedAt, card.lastUsed) ?? '';
  local.sort((a, b) => Number(b.open) - Number(a.open) || Number(b.running > 0) - Number(a.running > 0) || activity(b).localeCompare(activity(a)) || a.name.localeCompare(b.name));
  const synced = sources.synced.filter((project, index, list) => list.findIndex((item) => item.repository === project.repository) === index && !hidden.has(syncedKey(project)))
    .map((project): ProjectCard => ({ key: syncedKey(project), name: project.name, directory: null, open: false, channels: [], running: 0, tasks: { open: 0, review: 0 }, week: { tokens: 0, cost: null, unpriced: 0, runs: 0 }, openedAt: null, lastUsed: null, worktrees: [], synced: project }));
  return [...local, ...synced];
}
/** Whether a project's name, folder or repository holds the search, without case. */
export function matchesProject(card: ProjectCard, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = [card.name, card.directory ?? '', card.synced?.repository ?? '', card.synced?.machine ?? ''].join(' ').toLowerCase().replace(/\\/g, '/');
  return words.every((word) => text.includes(word.replace(/\\/g, '/')));
}
/**
 * The worktrees Clean up offers to remove: no channel works in them and their tasks are all done (or they have none).
 * Removal makes its own checks too (changes, ignored files, commits no branch holds) and keeps any that fail them.
 */
export const finishedWorktrees = (card: ProjectCard) => card.worktrees.filter((item) => item.channels === 0 && item.tasks.every((task) => task.status === 'done')).map((item) => item.tree);
