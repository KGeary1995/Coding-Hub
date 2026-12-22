import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { verifiedMode, type Objective, type ObjectiveJob } from '../../../shared/team-ops';
import { readOnlyGitOptions } from '../repository/git-safety';
import { deliveryCommand } from '../workbench/delivery';
import { gitHubRepository } from '../workbench/task-pr';
import { redactSecrets } from './threats';
import { HubError } from '../cli/engine-adapter';

const relative = z.string().min(1).max(320);
export const projectCheck = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['status', 'diff-check', 'files']) }).strict(),
  z.object({ kind: z.literal('read'), path: relative, line: z.number().int().positive().max(100000).optional() }).strict(),
  z.object({ kind: z.literal('find'), path: relative, literal: z.string().min(1).max(100) }).strict(),
]);
export type ProjectCheck = z.infer<typeof projectCheck>;
export const patch = z.object({ path: relative, before: z.string().max(4000), after: z.string().max(6000) }).strict();
type Patch = z.infer<typeof patch>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function refuse(message: string): never { throw new HubError('OBJECTIVE_SCOPE', message); }

/** Slash-separated literal project paths only. No links, secrets, device names, automation or instruction files. */
export function ordinary(name: string) {
  return name.length <= 320 && /\.(?:tsx?|jsx?|mjs|cjs|php|css|html?|md|txt|py|vue|svelte|rs|go|java|swift|csv)$/i.test(name) &&
    name.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$/.test(part) && !/[. ]$/.test(part) &&
      !/^(?:node_modules|vendor|agents|claude|gemini|con|prn|aux|nul|com\d|lpt\d|hooks|scripts|migrations)(?:\.|$)/i.test(part) &&
      !/(?:secret|credential|password|private[_.-]?key|token|\.env\b)/i.test(part));
}
function source(root: string, name: string, create = false) {
  if (!ordinary(name) || fs.realpathSync.native(root) !== root) refuse('Choose an ordinary project source file.');
  let file = root; const parts = name.split('/');
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const last = index === parts.length - 1;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat && last && create) return { file, content: '', fingerprint: 'new', mode: 0o644 };
    if (!stat || stat.isSymbolicLink() || fs.realpathSync.native(file) !== file || (last ? !stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024 : !stat.isDirectory()))
      refuse('The file is missing, linked, unusually large or outside the project.');
    if (last) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes('\0') || content.includes('\uFFFD') || redactSecrets(content).redacted) refuse('Binary or sensitive files need your review.');
      return { file, content, fingerprint: hash(content) + ':' + stat.ino, mode: stat.mode & 0o777 };
    }
  }
  return refuse('Choose a source file.');
}

async function git(folder: string, args: string[]) {
  return (await deliveryCommand(folder, 'git', [...await readOnlyGitOptions(folder), ...args], 45000)).toString('utf8');
}
export async function projectBase(folder: string, draft: boolean, read = git) {
  if (path.parse(folder).root === folder || fs.realpathSync.native(folder) !== folder ||
      path.resolve((await read(folder, ['rev-parse', '--show-toplevel'])).trim()) !== folder) refuse('Choose the root of a local Git project.');
  const base = (await read(folder, ['rev-parse', '--verify', 'HEAD'])).trim();
  if (!/^[a-f0-9]{40,64}$/.test(base)) refuse('Commit the project before starting an objective.');
  const origin = draft ? gitHubRepository((await read(folder, ['remote', 'get-url', '--push', 'origin'])).trim()) : '';
  if (draft && (!origin || !/^[\w.-]+\/[\w.-]+$/.test(origin))) refuse('Draft delivery needs a GitHub origin.');
  return { base, origin: origin ?? '' };
}

/** Only eligible tracked text enters a worker. Yield during large snapshots so pausing still works. */
export async function sandboxSources(folder: string, signal: AbortSignal) {
  const files = new Map<string, string>();
  let bytes = 0, count = 0;
  for (const name of (await git(folder, ['ls-files', '-z'])).split('\0')) {
    if (++count % 32 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    if (!ordinary(name)) continue;
    let content: string;
    try { content = source(folder, name).content; }
    catch (error) { if (error instanceof HubError) continue; throw error; }
    bytes += Buffer.byteLength(content);
    if (files.size >= 10000 || bytes > 32 * 1024 * 1024) refuse('Offline workers accept up to 10,000 source files and 32 MB.');
    files.set(name, content);
  }
  return files;
}

/** There is deliberately no command string or shell. Only Trace constructs argv. */
export async function runCheck(folder: string, check: ProjectCheck, read = git) {
  if (check.kind === 'read' || check.kind === 'find') {
    const lines = source(folder, check.path).content.split(/\r?\n/);
    return lines.map((s, i) => ({ s, i })).filter(({ s, i }) => check.kind === 'find' ? s.includes(check.literal) : i >= (check.line ?? 1) - 1)
      .slice(0, 120).map(({ s, i }) => String(i + 1) + ' ' + s).join('\n').slice(0, 6000) || 'No matching lines.';
  }
  if (check.kind === 'diff-check') {
    try { await read(folder, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--check', 'HEAD', '--']); return 'No whitespace errors in tracked changes.'; }
    catch { return 'Git diff check failed.'; }
  }
  const list = check.kind === 'files';
  const names = (await read(folder, list ? ['ls-files', '-z'] : ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']))
    .split('\0').filter(s => ordinary(list ? s : s.slice(3)));
  return names.join('\n').slice(0, 16000) || 'No matching files.';
}

export function proposed(folder: string, changes: Patch[]) {
  if (new Set(changes.map(c => c.path.toLowerCase())).size !== changes.length) refuse('Combine edits to each file.');
  return changes.map(change => {
    const old = source(folder, change.path, !change.before);
    const { before, after } = change;
    if (before === after || (!before ? old.fingerprint !== 'new' : old.content.split(before).length !== 2))
      refuse('The proposed edit needs one unique match, or a new file.');
    const next = before ? old.content.replace(before, () => after) : after;
    if (!next.trim() || next.includes('\0') || redactSecrets(next).redacted) refuse('The result needs a manual review.');
    return { ...old, next, name: change.path };
  });
}

/** A stopped or interrupted write is reconciled by the owner, never blindly replayed. */
export function applyProposed(folder: string, edits: ReturnType<typeof proposed>) {
  for (const edit of edits) {
    if (source(folder, edit.name, true).fingerprint !== edit.fingerprint) refuse('The source changed during review.');
    if (edit.fingerprint === 'new') fs.writeFileSync(edit.file, edit.next, { flag: 'wx', mode: edit.mode });
    else {
      const tmp = edit.file + '.' + randomUUID() + '.tmp';
      fs.writeFileSync(tmp, edit.next, { flag: 'wx', mode: edit.mode });
      try { fs.renameSync(tmp, edit.file); } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    }
  }
}

export async function verifyTree(goal: Objective, tree: NonNullable<ObjectiveJob['tree']>) {
  const { base, origin } = await projectBase(tree.directory, goal.options.draft);
  if (base !== goal.base || origin !== goal.origin || (await git(tree.directory, ['branch', '--show-current'])).trim() !== tree.branch)
    refuse('The objective branch, commit or remote changed. Inspect the worktree.');
}

/** Keep one reviewed Git tree across serial assignments. Never incorporate unrelated index or filesystem edits. */
export async function checkedSnapshot(goal: Objective, tree: NonNullable<ObjectiveJob['tree']>) {
  await verifyTree(goal, tree);
  const dir = tree.directory;
  const expected = goal.snapshot ?? (await git(dir, ['rev-parse', goal.base + '^{tree}'])).trim();
  if (!/^[a-f0-9]{40,64}$/.test(expected) || (await git(dir, ['write-tree'])).trim() !== expected ||
      (await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])).split('\0').some(line => line && line[1] !== ' '))
    refuse('The combined worktree changed outside this objective. Inspect it before resuming.');
  return expected;
}

export async function stageReviewed(goal: Objective, tree: NonNullable<ObjectiveJob['tree']>, edits: ReturnType<typeof proposed>, previous: string) {
  const dir = tree.directory;
  const files = edits.map(e => e.name);
  await git(dir, ['add', '--', ...files]);
  // Verify the immutable tree we commit, even if the index changes during review.
  const treeId = (await git(dir, ['write-tree'])).trim();
  if (!/^[a-f0-9]{40,64}$/.test(treeId)) refuse('Could not verify the staged tree.');
  const staged = (await git(dir, ['diff', '--name-only', '-z', '--no-renames', previous, treeId, '--'])).split('\0').filter(Boolean);
  if (staged.length !== files.length || !staged.every(name => files.includes(name))) refuse('Unexpected staged changes. Inspect the worktree.');
  for (const edit of edits) {
    const entry = await git(dir, ['ls-tree', treeId, '--', edit.name]);
    if (!/^100(?:644|755) blob /.test(entry)) refuse('Only regular files can be published.');
    const stagedText = await git(dir, ['cat-file', 'blob', treeId + ':' + edit.name]);
    if (stagedText.replace(/\r\n/g, '\n') !== edit.next.replace(/\r\n/g, '\n')) refuse('The staged files changed after approval.');
  }
  await git(dir, ['diff', '--check', '--no-ext-diff', '--no-textconv', goal.base, treeId, '--']);
  return treeId;
}

export async function reviewedDiff(goal: Objective, dir: string, revision: string) {
  const diff = await git(dir, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--unified=2', goal.base, revision, '--']);
  if (!diff.trim()) refuse('No changes remain in the combined branch.');
  if (diff.length > 32000 || redactSecrets(diff).redacted) refuse('The combined diff is large or sensitive. Review the worktree manually.');
  return diff;
}

export async function deliverDraft(goal: Objective, job: ObjectiveJob, edits: ReturnType<typeof proposed>, current: () => void) {
  const tree = job.tree!;
  const dir = tree.directory;
  const files = edits.map(e => e.name);
  await verifyTree(goal, tree);
  if (!goal.origin || !goal.options.draft || (!files.length && !goal.snapshot) || tree.branch !== 'coding-hub/' + tree.id) refuse('Draft delivery needs explicit approval.');
  current();
  // A draft must never publish unrelated local history, even if origin or the active branch changed.
  const url = 'https://github.com/' + goal.origin + '.git';
  if ((await git(dir, ['ls-remote', '--get-url', url])).trim() !== url) refuse('Git rewrites the approved remote.');
  if ((await git(dir, ['ls-remote', '--exit-code', url, 'HEAD'])).trim().split(/\s+/)[0] !== goal.base)
    refuse('Draft delivery needs the same starting commit as the remote default branch.');
  current();
  const treeId = goal.snapshot ? await checkedSnapshot(goal, tree) : await stageReviewed(goal, tree, edits, goal.base);
  if (goal.snapshot && (!goal.finalReview?.approved || goal.finalReview.tree !== treeId)) refuse('The combined changes need a final review.');
  if (goal.snapshot && verifiedMode(goal.options.mode)) {
    const last = goal.verification?.at(-1);
    if (!last?.passed || last.tree !== treeId) refuse('Check this exact revision before publishing.');
  }
  current();
  const sha = (await git(dir, ['-c', 'commit.gpgSign=false', 'commit-tree', treeId, '-p', goal.base, '-m', 'Trace: ' + job.title])).trim();
  if (!/^[a-f0-9]{40,64}$/.test(sha)) refuse('Could not verify the commit.');
  current();
  await git(dir, ['update-ref', 'refs/heads/' + tree.branch, sha, goal.base]);
  if ((await git(dir, ['ls-remote', '--get-url', url])).trim() !== url) refuse('Git rewrites the approved remote.');
  current();
  await git(dir, ['-c', 'push.followTags=false', 'push', '--no-verify', '--recurse-submodules=no', '--force-with-lease=refs/heads/' + tree.branch + ':', url, sha + ':refs/heads/' + tree.branch]);
  current();
  const link = (await deliveryCommand(dir, 'gh', ['pr', 'create', '--repo', 'github.com/' + goal.origin, '--head', tree.branch, '--draft', '--title', 'Trace: ' + job.title,
    '--body', goal.verification?.at(-1)?.passed ? 'Trace ran project checks in Docker on Git tree ' + treeId + '. Review before merging.' : 'Prepared in an isolated Trace worktree. Review this change and run project checks before merging.'], 60000)).toString().trim();
  if (gitHubRepository(link) !== goal.origin || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(link)) refuse('Check GitHub for the draft before retrying.');
  return link;
}
