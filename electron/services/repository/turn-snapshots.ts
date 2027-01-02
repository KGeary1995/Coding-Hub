import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UndoResult, UndoStatus } from '../../../shared/undo';
import { HubError } from '../cli/engine-adapter';
import { hostEnvironment } from '../cli/discovery';
import { readOnlyGitOptions } from './git-safety';
import { execFileTree, type TreeError } from './process-tree';

/**
 * Snapshots kept for each channel; older ones are let go (their files can then no longer be put back). A turn usually
 * adds one (its start is the previous turn's end when nothing changed between them); edits between turns add a second,
 * so 40 still reaches back about 20 turns, as 20 did before turns' starts were kept. Unchanged files cost nothing extra.
 */
export const SNAPSHOT_KEEP = 40;
/** More new (untracked, not ignored) bytes than this and no snapshot is taken: each would add them to the repository's objects. */
const NEW_BYTES_LIMIT = 200 * 1024 * 1024;
/** A turn's last file writes land within this after its end is reported; turns ending close together make one snapshot. */
const SETTLE_MS = 1500;
/** A terminal that printed within this is taken to be working (a spinner, a reply): Undo waits for it. */
const QUIET_MS = 2500;
const NOT_GIT = 'Undo last turn needs a Git repository. This folder is not one, so Trace keeps no copies of its files.';

/** A channel as the host lists it (main.ts workspaceChannels). */
export interface SnapshotChannel { id: string; engine: string; seatedAt?: string }
/** Which channels get snapshots: every agent (Claude Code, Codex, Gemini), never a shell; a Round Table's seat counts as its lead's. */
export const snapshotsFor = (channel: SnapshotChannel) => channel.engine !== 'shell' && !channel.seatedAt;
const prefix = (sessionId: string) => `refs/trace/snapshots/${sessionId}`;
const redoRef = (sessionId: string) => `refs/trace/redo/${sessionId}`;
/** The snapshot an Undo put back, kept with its Redo: what the files must still be for Redo to change nothing else. */
const redoFromRef = (sessionId: string) => `refs/trace/redo-from/${sessionId}`;
const unavailable = (sessionId: string, reason = NOT_GIT): UndoStatus => ({ sessionId, available: false, canUndo: false, canRedo: false, reason });

/**
 * When a snapshot was taken: `before` a turn (or as the channel started), `after` one ended, or `other` (a Redo, or one
 * kept by an older Trace). Undo back to an `after` one puts back changes made since that turn ended, not a turn.
 */
type Kind = 'before' | 'after' | 'other';
const SUBJECTS: Record<Kind, string> = { before: 'Trace snapshot before a turn', after: 'Trace snapshot after a turn', other: 'Trace snapshot for Undo last turn' };
interface Entry { n: number; ref: string; commit: string; tree: string; kind: Kind }
/**
 * One repository: its top folder, the options that keep its own config from running programs, and the empty tree (attributes source).
 * `converts`: files are read and written as the person's own Git does it, line endings and attributes included (table-copies.ts).
 */
interface Repo { root: string; safe: string[]; attr?: string; converts?: boolean }

/**
 * Git for snapshots: never the person's index (GIT_INDEX_FILE is a temporary one, or none), never a repository the
 * environment names, no prompts, and no line-ending or attribute conversions, so files come back byte for byte (unless `converts`).
 */
async function run(repo: Repo, args: string[], index?: string): Promise<string> {
  const env: Record<string, string> = { ...hostEnvironment(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_AUTHOR_NAME: 'Trace', GIT_AUTHOR_EMAIL: 'trace@localhost', GIT_COMMITTER_NAME: 'Trace', GIT_COMMITTER_EMAIL: 'trace@localhost' };
  for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR|ATTR_SOURCE)$/i.test(key)) delete env[key];
  if (index) env.GIT_INDEX_FILE = index; if (repo.attr) env.GIT_ATTR_SOURCE = repo.attr;
  try { return (await execFileTree('git', ['--no-pager', ...repo.safe, ...(repo.converts ? [] : ['-c', 'core.autocrlf=false']), '-c', 'core.safecrlf=false', ...args], { cwd: repo.root, env, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true })).stdout.toString('utf8'); }
  catch (error) {
    if ((error as TreeError).code === 'ENOENT') throw new HubError('GIT_NOT_FOUND', 'Git was not found on PATH. Install Git and restart Trace.');
    throw new HubError('UNDO_GIT_FAILED', 'Trace could not copy or put back this project’s files. Close programs that may hold them open, then try again.');
  }
}

/** The repository's top folder, or null when the folder is not in a Git repository. */
export async function snapshotRoot(folder: string): Promise<string | null> {
  try {
    const safe = await readOnlyGitOptions(folder);
    const top = (await execFileTree('git', [...safe, '-C', folder, 'rev-parse', '--show-toplevel'], { timeout: 8000, maxBuffer: 65536, windowsHide: true, env: { ...hostEnvironment(), GIT_TERMINAL_PROMPT: '0' } })).stdout.toString('utf8').trim();
    return top ? await fs.promises.realpath(top) : null;
  } catch { return null; }
}

/** A temporary index for `work`, started from a copy of the person's (its file stats spare rereading every file) or empty. */
async function withIndex<T>(repo: Repo, copy: boolean, work: (index: string) => Promise<T>): Promise<T> {
  const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'trace-undo-')); const index = path.join(folder, 'index');
  try {
    if (copy) {
      const real = path.resolve(repo.root, (await run(repo, ['rev-parse', '--git-path', 'index'])).trim());
      // The copy keeps the index's own time (read first: an older one only makes Git read more). Git rereads a file as new as
      // its index; under a newer time, an edit of the same size made in the second the index was written would be missed.
      try { const { atime, mtime } = await fs.promises.stat(real); await fs.promises.copyFile(real, index); await fs.promises.utimes(index, atime, mtime); } catch { await fs.promises.rm(index, { force: true }); /* No commits or files yet: an empty index. */ }
    }
    return await work(index);
  } finally { await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
}

async function open(root: string, converts = false): Promise<Repo> {
  const repo: Repo = { root, safe: await readOnlyGitOptions(root), converts }; if (converts) return repo;
  // The empty tree as the attributes source: .gitattributes cannot pick filters or line-ending changes (Git 2.40+; older Git ignores it).
  repo.attr = (await withIndex(repo, false, (index) => run(repo, ['write-tree'], index))).trim();
  return repo;
}

/** The tree of every file in the working tree that Git does not ignore, written without touching the person's index. */
async function currentTree(repo: Repo): Promise<string> {
  const attempt = (copy: boolean) => withIndex(repo, copy, async (index) => {
    const added = (await run(repo, ['ls-files', '-z', '--others', '--exclude-standard'], index)).split('\0').filter(Boolean); let bytes = 0;
    for (const name of added) {
      bytes += await fs.promises.lstat(path.join(repo.root, name)).then((stat) => stat.isFile() ? stat.size : 0, () => 0);
      if (bytes > NEW_BYTES_LIMIT) throw new HubError('UNDO_TOO_LARGE', 'This project has over 200 MB of new files that .gitignore does not list, so Trace keeps no copies for Undo last turn. Add large files to .gitignore to turn it back on.');
    }
    await run(repo, ['add', '-A', '--', '.'], index);
    return (await run(repo, ['write-tree'], index)).trim();
  });
  // A copied index Git cannot use from another place (a split index): the same from an empty one, only slower.
  try { return await attempt(true); } catch (error) { if (error instanceof HubError && error.code === 'UNDO_GIT_FAILED') return attempt(false); throw error; }
}

async function commit(repo: Repo, tree: string, kind: Kind = 'other') {
  const head = await run(repo, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).then((out) => out.trim(), () => '');
  return (await run(repo, ['commit-tree', '--no-gpg-sign', ...(head ? ['-p', head] : []), '-m', SUBJECTS[kind], tree])).trim();
}
async function entries(repo: Repo, sessionId: string): Promise<Entry[]> {
  const out = await run(repo, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(tree)%00%(contents:subject)', prefix(sessionId)]);
  const kindOf = (subject: string) => (Object.keys(SUBJECTS) as Kind[]).find((kind) => SUBJECTS[kind] === subject) ?? 'other';
  return out.split('\n').map((line) => line.replace(/\r$/, '').split('\0')).filter((fields) => fields.length === 4)
    .map(([ref, sha, tree, subject]) => ({ ref, commit: sha, tree, kind: kindOf(subject), n: Number(ref.slice(ref.lastIndexOf('/') + 1)) })).filter((entry) => Number.isInteger(entry.n)).sort((a, b) => a.n - b.n);
}
const redoCommit = (repo: Repo, sessionId: string) => run(repo, ['rev-parse', '-q', '--verify', `${redoRef(sessionId)}^{commit}`]).then((out) => out.trim() || null, () => null);

/** The files that differ between two trees: to delete (not in `to`) and to write. Submodules are left as they are. */
async function changes(repo: Repo, from: string, to: string) {
  const fields = (await run(repo, ['diff-tree', '-r', '-z', '--no-renames', from, to])).split('\0'); const remove: string[] = []; const write: string[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([ADMT])$/.exec(fields[at]); if (!match) throw new HubError('UNDO_GIT_FAILED', 'Git listed the project’s changes in a form Trace does not know. Update Git, then try again.');
    const [, before, after, status] = match; const name = fields[at + 1];
    if (before !== '000000' && before !== '160000' && (status === 'D' || after === '160000')) remove.push(name);
    if (status !== 'D' && after !== '160000') write.push(name);
  }
  const names = new Set([...remove, ...write]); return { remove, write, names, count: names.size };
}
/** Whether two sets of changed paths meet: the same path, or a folder in one and a file under it in the other (a file and a folder that changed places). */
function overlap(ours: Iterable<string>, theirs: Set<string>) {
  const folders = (name: string) => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));
  const under = new Set([...theirs].flatMap(folders));
  return [...ours].some((name) => theirs.has(name) || under.has(name) || folders(name).some((folder) => theirs.has(folder)));
}

/**
 * Refuses a restore that would delete a file Git does not track (one .gitignore lists): `checkout-index -f` puts a file
 * back by removing a folder in its place with everything in it, and a folder back by removing a file in its place. That
 * happens where a turn turned a file into a folder (or the reverse) and ignored files have landed there since.
 */
async function guardIgnored(repo: Repo, remove: string[], write: string[]) {
  const leaving = new Set(remove.map((name) => path.resolve(repo.root, name))); const checked = new Set<string>();
  const kept = async (file: string): Promise<string | null> => {
    const stat = await fs.promises.lstat(file).catch(() => null); if (!stat) return null;
    if (!stat.isDirectory()) return leaving.has(file) ? null : file;
    for (const entry of await fs.promises.readdir(file)) { const found = await kept(path.join(file, entry)); if (found) return found; }
    return null;
  };
  for (const name of write) {
    const file = path.resolve(repo.root, name); let found = (await fs.promises.lstat(file).catch(() => null))?.isDirectory() ? await kept(file) : null;
    for (let folder = path.dirname(file); !found && folder.length > repo.root.length && folder.startsWith(repo.root) && !checked.has(folder); folder = path.dirname(folder)) {
      checked.add(folder); const stat = await fs.promises.lstat(folder).catch(() => null); if (stat && !stat.isDirectory() && !leaving.has(folder)) found = folder;
    }
    if (found) throw new HubError('UNDO_IGNORED_IN_WAY', `Putting the files back would delete ${path.relative(repo.root, found).replace(/\\/g, '/')}, which Git does not track, because a file and a folder changed places. Move it out of the way, then try again. No file was changed.`);
  }
}

/**
 * What one Undo or Redo would do, as a fingerprint: the repository, the channel, the direction, every file now (the tree)
 * and the snapshot put back (and the one let go). The same plan gives the same token, so a confirmation acts only on what
 * its question counted.
 */
function planToken(root: string, sessionId: string, redo: boolean, plan: { now: string; target: { commit: string }; drop: Entry | null }) {
  return crypto.createHash('sha256').update(JSON.stringify([root, sessionId, redo ? 'redo' : 'undo', plan.now, plan.target.commit, plan.drop?.ref ?? null, plan.drop?.commit ?? null])).digest('hex');
}

/** Paths in groups short enough for one Windows command line. */
function groups(names: string[], limit = 6000) {
  const result: string[][] = []; let group: string[] = []; let length = 0;
  for (const name of names) { if (group.length && length + name.length > limit) { result.push(group); group = []; length = 0; } group.push(name); length += name.length + 3; }
  if (group.length) result.push(group); return result;
}

/** Makes the working tree match `to` where it differs (`changes`, checked by guardIgnored): deletes what `to` lacks, writes the rest. Ignored files and .git are never touched. */
async function restoreFiles(repo: Repo, to: string, { remove, write, count }: Awaited<ReturnType<typeof changes>>) {
  for (const name of remove) {
    const file = path.resolve(repo.root, name); if (path.relative(repo.root, file).startsWith('..')) continue;
    const stat = await fs.promises.lstat(file).catch(() => null); if (stat && !stat.isDirectory()) await fs.promises.rm(file, { force: true });
    // Folders left empty go too, as Git's own checkout does; rmdir removes only empty ones.
    for (let folder = path.dirname(file); folder.length > repo.root.length && folder.startsWith(repo.root); folder = path.dirname(folder)) { try { await fs.promises.rmdir(folder); } catch { break; } }
  }
  if (write.length) await withIndex(repo, false, async (index) => {
    await run(repo, ['read-tree', to], index);
    for (const group of groups(write)) await run(repo, ['checkout-index', '-f', '--', ...group], index);
  });
  return count;
}

/** Shared with a Round Table's copies of the project (table-copies.ts), which are read and written the same way. */
export { changes, currentTree, guardIgnored, open as openRepo, restoreFiles, run as runGit, type Repo };

/** How long a message or Enter waits for its turn's snapshot before it goes anyway (the snapshot then may hold some of the turn). */
export const TURN_WAIT_MS = 3000;
interface GateDeps {
  /** Starts the turn's snapshot (TurnSnapshots.turnStarting); null when none is due. */
  snapshot(sessionId: string): Promise<void> | null;
  /** The message that was to start the turn was refused: it did not start one (TurnSnapshots.turnNotStarted). */
  notStarted(sessionId: string): void;
  /** The snapshot failed or took longer than the wait: the message went anyway. */
  problem(kind: 'slow' | 'failed'): void;
  waitMs?: number;
}
/**
 * What starts a turn (a chat message, Enter in a terminal) reaches the agent only after Undo's snapshot of the files, so
 * that snapshot never holds the turn's first writes. Only a turn's start waits, and only when a snapshot is due; other
 * keys go at once, unless something of that channel is already waiting, behind which they queue, so nothing is reordered.
 */
export class TurnGate {
  private held = new Map<string, Promise<void>>();
  constructor(private deps: GateDeps) {}
  deliver<T>(sessionId: string, starts: boolean, send: () => T): T | Promise<T> {
    const queued = this.held.get(sessionId); const snapshot = starts ? this.snapshot(sessionId) : null;
    const guarded = () => { try { return send(); } catch (error) { if (snapshot) this.deps.notStarted(sessionId); throw error; } };
    if (!queued && !snapshot) return send();
    // The last one waiting clears the channel's queue as it is delivered, so keys after it go at once again.
    let settled: Promise<void> | null = null;
    const next = (queued ?? Promise.resolve()).then(() => snapshot).then(guarded).finally(() => { if (this.held.get(sessionId) === settled) this.held.delete(sessionId); });
    settled = next.then(() => {}, () => {}); this.held.set(sessionId, settled);
    return next;
  }
  private snapshot(sessionId: string): Promise<void> | null {
    let job: Promise<void> | null; try { job = this.deps.snapshot(sessionId); } catch { this.deps.problem('failed'); return null; }
    if (!job) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => { timer = setTimeout(() => { this.deps.problem('slow'); resolve(); }, this.deps.waitMs ?? TURN_WAIT_MS); });
    return Promise.race([job.catch(() => this.deps.problem('failed')), limit]).finally(() => clearTimeout(timer));
  }
}

/**
 * Keys that waited behind the turn gate (what TurnGate.deliver returned): a failure there (the run ended meanwhile:
 * STALE_SESSION) is still the sender's, so the window or phone is not told they went in (and does not take them as an
 * answer); `failed` notes it and the error is passed on. Undefined when they went at once.
 */
export const heldInput = (held: unknown, failed: () => void): Promise<void> | undefined => held instanceof Promise ? held.then(() => {}, (error: unknown) => { failed(); throw error; }) : undefined;

/** How often a turn started by Enter is checked for having started at all (TurnSnapshots.watchOpen). */
const OPEN_CHECK_MS = 5000;
/**
 * A channel's last turn: when it started and the files then (its `before` snapshot), and the files at its end once
 * snapshotted. `ending`: its end's snapshot is still to come (or failed). `unsure`: its start is not known: it ended twice
 * with no start between, or its start's snapshot read the files after TurnGate stopped waiting and let the message go.
 * `ended`: when its end was reported. `landed`: when the files at its end were read. `begun`: a message or Enter started it;
 * without, it is the channel's start, and a turn only if one ended since. `over`: when its channel stopped working on it
 * with no end reported (stopped, a failed reply, an Enter that started nothing).
 */
interface TurnFiles { root: string; from: number; start: string; end?: string; ending?: boolean; unsure?: boolean; ended?: number; landed?: number; begun?: boolean; over?: number }
/** When a channel was at work in a repository (turnChanged). */
interface Span { root: string; from: number; to: number }
/** How many of a channel's earlier turns are kept for turnChanged, and how many of closed channels'. */
const TURNS_KEPT = 20; const CLOSED_KEPT = 200;
interface Deps {
  publish(status: UndoStatus): void; settleMs?: number; /** Tests keep fewer (SNAPSHOT_KEEP). */ keep?: number;
  /** The run's own signals say its agent is mid-turn (PtyManager.midTurn), whether or not the turn started through Trace's gate. */
  midTurn?(sessionId: string): boolean;
  /** Tests check sooner (OPEN_CHECK_MS). */ openCheckMs?: number;
}

/**
 * Undo last turn (1.39.0). Before each agent turn, Trace keeps the project's files as a commit object under
 * refs/trace/snapshots/<channel>/<n>: written through a temporary index, so the person's index, HEAD, branches and
 * stash never change, and ignored files are never copied. A snapshot is taken when the channel starts, when a turn
 * starts (the person's message, or Enter in a terminal that is not mid-turn), and after each turn ends, and skipped
 * when nothing changed. Undo puts back the files of the snapshot before the last turn, so edits made between turns (by
 * the person, another channel or a pull) stay; it keeps the current files for one Redo. One Git job at a time per repository.
 */
export class TurnSnapshots {
  private queues = new Map<string, Promise<unknown>>(); private timers = new Map<string, { timer: ReturnType<typeof setTimeout>; done(): void }>(); private active = 0;
  /** By channel, a turn's end whose snapshot is not taken yet (or was let go): `status` waits for it. */ private landing = new Map<string, Promise<void>>();
  private lastOutput = new Map<string, number>(); private working = new Set<string>(); private open = new Set<string>();
  private openChecks = new Map<string, ReturnType<typeof setInterval>>();
  /** When channels closed since were at work, and up to when that is no longer kept (turnChanged). */
  private closed: Span[] = []; private closedBefore = 0;
  /** Each channel's last turn as its snapshots saw it (turnChanged). */
  private turns = new Map<string, TurnFiles>(); /** When each channel's turn start was asked for (turnStarting). */ private asked = new Map<string, number>();
  /** Each channel's turns before its last, the latest last (turnChanged). */
  private earlier = new Map<string, TurnFiles[]>();
  constructor(private deps: Deps) {}
  /** A snapshot, undo or redo is under way (updates and backups wait for it). */
  get running() { return this.active > 0; }

  private serial<T>(root: string, job: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(root) ?? Promise.resolve()).catch(() => {}).then(async () => { this.active++; try { return await job(); } finally { this.active--; } });
    this.queues.set(root, next.catch(() => {})); return next;
  }
  private async rootOf(channel: SnapshotChannel, folder: string) {
    if (!snapshotsFor(channel)) throw new HubError('UNDO_NOT_AGENT', 'Undo last turn is for agent channels.');
    const root = await snapshotRoot(folder); if (!root) throw new HubError('UNDO_NOT_GIT', NOT_GIT); return root;
  }

  /** An agent channel started (or its turn's files settled, `after`): its files now are what the next turn starts from. */
  async started(channel: SnapshotChannel, folder: string, kind: Kind = 'before') {
    if (!snapshotsFor(channel)) return;
    const root = await snapshotRoot(folder); if (!root) { this.deps.publish(unavailable(channel.id)); return; }
    await this.serial(root, () => this.record(root, channel.id, kind)).catch((error: unknown) => { if (error instanceof HubError && error.code === 'UNDO_TOO_LARGE') this.deps.publish(unavailable(channel.id, error.message)); else throw error; });
  }
  /**
   * The person sent a message (a chat), or pressed Enter in a terminal: when the channel is not mid-turn (nor asking for
   * an approval), a turn starts now, so the files as they are now are what Undo goes back to. A pending end-of-turn
   * snapshot is this one: taken later, it could hold the new turn's first writes. null when no snapshot is due, decided
   * at once, so main.ts holds the message or Enter only when one is (it is delivered once this resolves).
   */
  turnStarting(channel: SnapshotChannel, folder: string): Promise<void> | null {
    // Mid-turn by the run's own signals too: a first request given as launch arguments, or a terminal taken up from the
    // runner mid-turn, never passed the gate, and a snapshot now would split that turn in two for Undo.
    if (!snapshotsFor(channel) || this.open.has(channel.id) || this.working.has(channel.id) || this.deps.midTurn?.(channel.id)) return null;
    this.open.add(channel.id); this.cancelSettle(channel.id); this.watchOpen(channel.id); this.asked.set(channel.id, Date.now());
    return this.started(channel, folder, 'before');
  }
  /**
   * An Enter that starts no turn (an empty line, /clear) ends no turn either, and `open` would hold back the next turn's
   * snapshot until a later turn ended. So `open` goes once the channel is quiet (no output for QUIET_MS, no approval asked)
   * and its CLI's own signals do not say a turn is under way: checked every few seconds rather than once, as a turn that
   * prints nothing for a while is quiet but still under way when its CLI says so, and an agent that gives no such signal
   * prints while it works (a spinner, a timer).
   */
  private watchOpen(sessionId: string) {
    clearInterval(this.openChecks.get(sessionId));
    const timer = setInterval(() => {
      if (this.open.has(sessionId) && (this.busy(sessionId) || this.deps.midTurn?.(sessionId))) return;
      this.cut(sessionId); this.open.delete(sessionId); clearInterval(timer); if (this.openChecks.get(sessionId) === timer) this.openChecks.delete(sessionId);
    }, this.deps.openCheckMs ?? OPEN_CHECK_MS);
    timer.unref?.(); this.openChecks.set(sessionId, timer);
  }
  /** The message that was to start a turn was refused (an empty chat message, a stopped channel): the next one starts it. */
  turnNotStarted(sessionId: string) { this.cut(sessionId); this.open.delete(sessionId); }
  /** The channel is no longer at work, with no turn's end reported (yet): what it did until now still counts (turnChanged). Before its flags go. */
  private cut(sessionId: string) {
    const turn = this.turns.get(sessionId); if (!turn) return; const working = this.open.has(sessionId) || this.working.has(sessionId);
    if (working || (turn.ended === undefined && turn.over === undefined && (turn.begun || this.busy(sessionId)))) turn.over = Date.now();
  }
  private cancelSettle(sessionId: string) { const pending = this.timers.get(sessionId); if (pending) { clearTimeout(pending.timer); this.timers.delete(sessionId); pending.done(); } }
  /** A turn ended: a snapshot once its last writes have landed (a later end in the same channel replaces this one). */
  turnEnded(channel: SnapshotChannel, folder: string): Promise<void> {
    if (!snapshotsFor(channel)) return Promise.resolve();
    this.open.delete(channel.id); this.cancelSettle(channel.id);
    const turn = this.turns.get(channel.id); if (turn) { if (turn.end !== undefined) turn.unsure = true; turn.ending = true; turn.ended = Date.now(); }
    const landed = new Promise<void>((resolve, reject) => { this.timers.set(channel.id, { done: resolve, timer: setTimeout(() => { this.timers.delete(channel.id); this.started(channel, folder, 'after').then(resolve, reject); }, this.deps.settleMs ?? SETTLE_MS) }); });
    const over = landed.then(() => {}, () => {}).then(() => { if (this.landing.get(channel.id) === over) this.landing.delete(channel.id); }); this.landing.set(channel.id, over);
    return landed;
  }
  private async record(root: string, sessionId: string, kind: Kind) {
    const at = Date.now(); const repo = await open(root); const tree = await currentTree(repo); const read = Date.now(); const list = await entries(repo, sessionId); const last = list.at(-1);
    // Nothing changed between the end of a turn and the start of the next: that snapshot is also the one before this turn.
    if (last?.tree === tree && kind === 'before' && last.kind === 'after') await run(repo, ['update-ref', last.ref, await commit(repo, tree, 'before'), last.commit]);
    if (last?.tree !== tree) {
      await run(repo, ['update-ref', `${prefix(sessionId)}/${(last?.n ?? 0) + 1}`, await commit(repo, tree, kind)]);
      // Files changed since an undo: taking it back now would lose them.
      await run(repo, ['update-ref', '-d', redoRef(sessionId)]).catch(() => {}); await run(repo, ['update-ref', '-d', redoFromRef(sessionId)]).catch(() => {});
      for (const old of list.slice(0, Math.max(0, list.length + 1 - (this.deps.keep ?? SNAPSHOT_KEEP)))) await run(repo, ['update-ref', '-d', old.ref]);
    }
    const turn = this.turns.get(sessionId); const asked = this.asked.get(sessionId); this.asked.delete(sessionId);
    const late = asked !== undefined && read - asked > TURN_WAIT_MS;
    if (kind === 'before') {
      // A pending end-of-turn snapshot is this one (turnStarting): the last turn ended with these files, unless this read was late.
      if (turn) { if (turn.ending) { turn.end = tree; turn.landed = read; turn.ending = false; if (late) turn.unsure = true; } if (turn.begun && turn.ended === undefined) turn.over ??= at; this.earlier.set(sessionId, [...(this.earlier.get(sessionId) ?? []), turn].slice(-TURNS_KEPT)); }
      // A late one's message went before this read, so it began when it was asked for; one already over has no later end to wait for.
      this.turns.set(sessionId, { root, from: late ? asked! : at, start: tree, ...(late ? { unsure: true } : {}), ...(asked !== undefined ? { begun: true, ...(this.open.has(sessionId) ? {} : { over: read }) } : {}) });
    }
    else if (kind === 'after' && turn) { turn.end = tree; turn.landed = read; turn.ending = false; }
    // Its start was never snapshotted: it may have begun at any time before.
    else if (kind === 'after') this.turns.set(sessionId, { root, from: 0, start: tree, end: tree, ended: at, landed: read, unsure: true });
    this.deps.publish(await this.statusOf(repo, sessionId));
  }
  /**
   * Whether the channel's last turn changed the files, for the automatic checks (a failure goes only to the agent whose
   * turn did): its snapshots before and after that turn differ. With `since`, every turn of the channel whose end was
   * reported then or later counts, as the checks cover all changes since their last run: an edit in one turn and a
   * quick answer in the next is still this channel's change. Null when it cannot be told: no Git, no such turn, one's
   * end not snapshotted (yet), its start not known (`unsure`), or another channel in the repository at work during one of
   * them (spans), since snapshots hold the whole folder and that agent's changes would look like this one's. A turn lasts
   * until its end is snapshotted, so one that begins before then overlaps it. Null too when turns of that time may no
   * longer be kept. `landed` (Trace is quitting): an end still being snapshotted is waited for, and who is at work is read before anything
   * is waited for, as the quit stops the channels meanwhile and a stopped one no longer looks at work.
   */
  async turnChanged(channel: SnapshotChannel, folder: string, since?: number, landed = false): Promise<boolean | null> {
    const atWork = (id: string) => this.open.has(id) || this.working.has(id) || this.timers.has(id) || Boolean(this.turns.get(id)?.ending) || Boolean(this.deps.midTurn?.(id));
    const before = new Set(landed ? [...this.turns.keys()].filter(atWork) : []);
    if (landed) for (let landing = this.landing.get(channel.id); landing; landing = this.landing.get(channel.id)) await landing;
    const last = this.turns.get(channel.id); if (!snapshotsFor(channel) || !last) return null;
    const earlier = this.earlier.get(channel.id) ?? []; const turns = since === undefined ? [last] : [...earlier, last].filter((turn) => turn.ended !== undefined && turn.ended >= since);
    if (!turns.length || turns.some((turn) => turn.ending || turn.unsure || turn.end === undefined)) return null;
    // Its own turns before the first kept one may have ended since too.
    if (since !== undefined && earlier.length >= TURNS_KEPT && (earlier[0].ended ?? earlier[0].from) >= since) return null;
    const root = await snapshotRoot(folder); if (!root) return null;
    const from = turns[0].from; if (from <= this.closedBefore) return null; const others: Span[] = [...this.closed];
    for (const id of this.turns.keys()) {
      if (id === channel.id) continue; const spans = this.spans(id, before.has(id) || atWork(id)); others.push(...spans);
      const kept = this.earlier.get(id) ?? []; if (kept.length >= TURNS_KEPT && kept[0].from > from && spans.some((span) => span.root === root)) return null;
    }
    if (others.some((span) => span.root === root && turns.some((turn) => span.from <= turn.landed! && span.to >= turn.from))) return null;
    return turns.some((turn) => turn.end !== turn.start);
  }
  /** When a channel was at work, by the turns kept of it; without an end where it still is (`atWork`) or its end is not read yet. A start of the channel with no turn since is none. */
  private spans(sessionId: string, atWork: boolean): Span[] {
    const last = this.turns.get(sessionId); if (!last) return [];
    const spans = [...(this.earlier.get(sessionId) ?? []), last].flatMap((turn) => {
      const open = turn.ending || (turn === last && atWork && turn.ended === undefined); if (!open && turn.landed === undefined && turn.over === undefined) return [];
      return [{ root: turn.root, from: turn.from, to: open ? Infinity : Math.max(turn.landed ?? 0, turn.over ?? 0) }];
    });
    // At work again with no start snapshotted (yet): since it was asked for, or else at any time since the last turn.
    if (atWork && last.ended !== undefined) spans.push({ root: last.root, from: this.asked.get(sessionId) ?? last.landed ?? last.from, to: Infinity });
    return spans;
  }
  private async statusOf(repo: Repo, sessionId: string): Promise<UndoStatus> {
    return { sessionId, available: true, canUndo: (await entries(repo, sessionId)).length >= 2, canRedo: Boolean(await redoCommit(repo, sessionId)) };
  }
  async status(channel: SnapshotChannel, folder: string): Promise<UndoStatus> {
    if (!snapshotsFor(channel)) return unavailable(channel.id, 'Undo last turn is for agent channels.');
    const root = await snapshotRoot(folder); if (!root) return unavailable(channel.id);
    // A turn that just ended is snapshotted a moment later. A phone asks once, as its sheet opens: without this it was told there is nothing to undo.
    for (let landing = this.landing.get(channel.id); landing; landing = this.landing.get(channel.id)) await landing;
    return this.serial(root, async () => this.statusOf(await open(root), channel.id));
  }

  /** Where Undo or Redo puts the files: the tree now, the snapshot it restores, and for Undo the snapshot it then lets go. */
  private async plan(repo: Repo, sessionId: string, redo: boolean) {
    const now = await currentTree(repo);
    if (redo) {
      const sha = await redoCommit(repo, sessionId); const from = await run(repo, ['rev-parse', '-q', '--verify', `${redoFromRef(sessionId)}^{tree}`]).then((out) => out.trim() || null, () => null);
      // No record of what Undo put back (a Redo kept by an older Trace): nothing tells whether files changed since, so no Redo.
      if (!sha || !from) throw new HubError('REDO_NOTHING', 'There is nothing to redo. Files changed after the undo, or it was already taken back.');
      const tree = (await run(repo, ['rev-parse', `${sha}^{tree}`])).trim();
      // A file changed since the undo (by the person, another channel or a pull) that Redo would write or delete: refused, so
      // that work is kept. Files Redo already holds (an undo stopped halfway) are no change, so Redo can still finish it.
      const edited = (await changes(repo, from, now)).names;
      if (overlap((await changes(repo, now, tree)).names, edited)) throw new HubError('REDO_CHANGED', 'Files changed after the undo, so Redo would overwrite them. Trace left every file as it is.');
      return { now, target: { commit: sha, tree }, drop: null, between: false };
    }
    const list = await entries(repo, sessionId); const last = list.at(-1);
    // Files changed after the last snapshot (a turn whose end has not settled yet): that snapshot is how they were before it.
    // `between`: back to a snapshot from the end of a turn, so what goes back was changed after that turn, not by one.
    if (last && last.tree !== now) return { now, target: last, drop: null, between: last.kind === 'after' };
    const before = list.at(-2); if (!before) throw new HubError('UNDO_NOTHING', 'There is nothing to undo yet. No turn of this channel has changed files.');
    return { now, target: before, drop: last!, between: before.kind === 'after' };
  }
  /**
   * How many files Undo (or Redo) would change, whether they changed after the last turn rather than in it, the
   * repository's top folder, and `token`: what was planned (planToken), which the confirmation hands back to `restore`.
   */
  async preview(channel: SnapshotChannel, folder: string, redo = false): Promise<{ root: string; files: number; between: boolean; token: string }> {
    const root = await this.rootOf(channel, folder);
    return this.serial(root, async () => { const repo = await open(root); const plan = await this.plan(repo, channel.id, redo); const { remove, write, count } = await changes(repo, plan.now, plan.target.tree); await guardIgnored(repo, remove, write); return { root, files: count, between: plan.between, token: planToken(root, channel.id, redo, plan) }; });
  }
  /**
   * Undo: the files as they were before the channel's last turn, keeping the current ones for Redo. Redo: those back.
   * With `token` (from `preview`), only what that preview planned: anything else (files changed since, another snapshot,
   * another repository) is refused with UNDO_STALE, so it never acts on a set of files the person was not shown.
   */
  async restore(channel: SnapshotChannel, folder: string, redo = false, token?: string): Promise<UndoResult> {
    const root = await this.rootOf(channel, folder);
    return this.serial(root, async () => {
      const repo = await open(root); const plan = await this.plan(repo, channel.id, redo);
      if (token !== undefined && token !== planToken(root, channel.id, redo, plan)) throw new HubError('UNDO_STALE', `The files changed after Trace showed what ${redo ? 'Redo' : 'Undo'} would change, so it left every file as it is. Check the new question, then confirm again.`);
      // Refused (an ignored file in the way) before Redo is kept: a refused Undo leaves no Redo that would do nothing.
      const diff = await changes(repo, plan.now, plan.target.tree); await guardIgnored(repo, diff.remove, diff.write);
      // Read again just before writing: a file saved since `plan` read them (another channel's agent, the person) that this
      // would write or delete would be replaced by its old version, and kept nowhere. Other files saved meanwhile are left
      // alone, so another agent at work elsewhere in the project does not block it (as Redo's own check).
      const fresh = await currentTree(repo);
      if (fresh !== plan.now) { const saved = (await changes(repo, plan.now, fresh)).names; if (overlap(diff.names, saved)) throw new HubError('UNDO_CHANGED', `Files changed while Trace was getting ready to ${redo ? 'redo' : 'undo'}, so it left every file as it is. Wait until no agent is working in this project, then try again.`); }
      // Kept before a single file changes, so a restore stopped halfway can still be taken back. The files as now, with what
      // was saved meanwhile, so Redo does not take that save back.
      if (!redo) { await run(repo, ['update-ref', redoFromRef(channel.id), plan.target.commit]); await run(repo, ['update-ref', redoRef(channel.id), await commit(repo, fresh)]); }
      const files = await restoreFiles(repo, plan.target.tree, diff);
      if (plan.drop) await run(repo, ['update-ref', '-d', plan.drop.ref]);
      if (redo) {
        await run(repo, ['update-ref', '-d', redoRef(channel.id)]); await run(repo, ['update-ref', '-d', redoFromRef(channel.id)]).catch(() => {});
        const last = (await entries(repo, channel.id)).at(-1); if (last?.tree !== plan.target.tree) await run(repo, ['update-ref', `${prefix(channel.id)}/${(last?.n ?? 0) + 1}`, plan.target.commit]);
      }
      const status = await this.statusOf(repo, channel.id); this.deps.publish(status); return { files, status };
    });
  }

  /** A terminal's output, approval questions and turn ends: what tells whether its agent is mid-turn. */
  /**
   * The channel was closed: its Undo copies go from the repository (its snapshots and Redo), with what was remembered of
   * its turns (owner's decision, 2026-12-15; kept, every channel ever closed left up to SNAPSHOT_KEEP commits there for
   * good). An end-of-turn snapshot still waiting is dropped first, so it does not bring one back. A folder that is gone
   * or is no repository has nothing to delete. The folder is the one the channel had when it closed: copies made while
   * it worked in another repository stay there.
   */
  async forget(sessionId: string, folder: string | null): Promise<void> {
    this.cancelSettle(sessionId); clearInterval(this.openChecks.get(sessionId)); this.openChecks.delete(sessionId);
    // When it was at work stays: another channel's turn of that time still cannot be told apart.
    this.cut(sessionId); const now = Date.now(); this.closed.push(...this.spans(sessionId, false).map((span) => ({ ...span, to: Math.min(span.to, now) })));
    for (const span of this.closed.splice(0, Math.max(0, this.closed.length - CLOSED_KEPT))) this.closedBefore = Math.max(this.closedBefore, span.to);
    for (const kept of [this.lastOutput, this.turns, this.asked, this.earlier]) kept.delete(sessionId); this.working.delete(sessionId); this.open.delete(sessionId);
    const root = folder ? await snapshotRoot(folder).catch(() => null) : null; if (!root) return;
    await this.serial(root, async () => {
      const repo = await open(root);
      for (const entry of await entries(repo, sessionId)) await run(repo, ['update-ref', '-d', entry.ref]);
      await run(repo, ['update-ref', '-d', redoRef(sessionId)]).catch(() => {}); await run(repo, ['update-ref', '-d', redoFromRef(sessionId)]).catch(() => {});
    });
  }
  activity(event: { type: string; sessionId: string }) {
    if (event.type === 'data') this.lastOutput.set(event.sessionId, Date.now());
    else if (event.type === 'attention') this.working.add(event.sessionId);
    else if (event.type === 'answered' || event.type === 'started' || event.type === 'exit') { if (event.type !== 'answered') this.cut(event.sessionId); this.working.delete(event.sessionId); if (event.type !== 'answered') this.open.delete(event.sessionId); if (event.type === 'exit') this.lastOutput.delete(event.sessionId); }
  }
  /** A chat's messages: busy from the person's message until the reply is done. */
  chatActivity(sessionId: string, type: string) { if (type === 'user' || type === 'permission') this.working.add(sessionId); else if (type === 'done' || type === 'settled') { this.cut(sessionId); this.working.delete(sessionId); this.open.delete(sessionId); } }
  /** Whether the channel's agent is mid-turn: answering, asking for approval, or its terminal printed just now. */
  busy(sessionId: string) { return this.working.has(sessionId) || Date.now() - (this.lastOutput.get(sessionId) ?? 0) < QUIET_MS; }
}
