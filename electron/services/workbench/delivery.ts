import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { DeliveryStatus, DeliveryResult } from '../../../shared/productivity';
import { directory } from './local-store';
import { HubError } from '../cli/engine-adapter';
import { hostEnvironment } from '../cli/discovery';
import { parseStatus } from '../repository/git';
import { noHookGitOptions, readOnlyGitOptions } from '../repository/git-safety';
import { validateRelativePath } from '../repository/filesystem';
import { execFileTree, stopTree } from '../repository/process-tree';
/** Remote URLs can carry a token (`https://user:token@host`, `https://token@host`); never show it. */
const redact = (text: string) => text.replace(/https?:\/\/[^\s/@'"]+@/g, 'https://[redacted]@');
const reference = { directory: z.string().min(1).max(4096), revision: z.string().regex(/^[a-f0-9]{64}$/) };
const schema = z.discriminatedUnion('action', [
 z.object({ action: z.literal('flow-git-inspect'), directory: reference.directory }).strict(),
 z.object({ action: z.enum(['flow-git-stage','flow-git-unstage']), ...reference, paths: z.array(z.string().min(1).max(4096)).min(1).max(100) }).strict(),
 z.object({ action: z.literal('flow-git-commit'), ...reference, message: z.string().trim().min(1).max(2000) }).strict(),
 z.object({ action: z.literal('flow-git-push'), ...reference, remote: z.string().min(1).max(100) }).strict(),
 z.object({ action: z.literal('flow-git-pr'), ...reference, title: z.string().trim().min(1).max(200), body: z.string().max(10000), base: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).max(150), draft: z.boolean() }).strict(),
]);
/** Runs git or gh for a delivery (Ship, and a task's automatic pull request in task-pr.ts), with no prompts and a time limit. */
export async function deliveryCommand(cwd: string, file: string, args: string[], timeout = 15000) {
 // A commit hook or push that runs past the limit is ended with everything it started (execFileTree).
 try { return (await execFileTree(file, args, { cwd, env: { ...hostEnvironment(), GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }, windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 })).stdout; }
 catch (error) {
  const code = (error as NodeJS.ErrnoException).code; if (code === 'ENOENT') throw new HubError('DELIVERY_FAILED', `${file} was not found on PATH.`);
  // What Git or gh said (a hook's message, a refused push, an existing pull request), so nobody has to rerun it in a terminal.
  const said = redact(Buffer.concat([Buffer.from((error as { stderr?: Buffer }).stderr ?? []), Buffer.from((error as { stdout?: Buffer }).stdout ?? [])]).toString('utf8')).trim().slice(-1500);
  throw new HubError('DELIVERY_FAILED', `${(error as { killed?: boolean }).killed ? 'The command timed out.' : 'The command failed.'} Check local Git/GitHub authentication, hooks, branch protection, and remote access. Refresh before retrying.${said ? `\n\n${file} said:\n${said}` : ''}`);
 }
}
/** The pull request `gh pr create` printed on its last line, or null. */
export function pullRequestUrl(output: string) { const candidate = output.trim().split('\n').at(-1) ?? ''; return /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(candidate) ? candidate : null; }
/** owner/repository, as written, from a github.com pull request or remote URL (https, with or without a sign-in in it, ssh or scp form); null for anything else. */
const gitHubName = (url: string) => { const match = /^(?:https:\/\/(?:[^\s/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/pull\/\d+)?\/?$/i.exec(url.trim()); return match ? `${match[1]}/${match[2]}` : null; };
/** The same in lowercase, to compare: GitHub takes no notice of case. */
export const gitHubRepository = (url: string) => gitHubName(url)?.toLowerCase() ?? null;
/**
 * Where a pull request from `branch` goes and whose branch it is, said to gh outright. Left to itself, gh (which cannot ask
 * here) sends it to the remote named upstream before origin, and takes a branch with no owner as one in that repository: from
 * a fork, a branch it does not have. The repository is the one gh would choose (`gh repo set-default`, else upstream, github,
 * origin, any other), so nothing moves for a person who set it. Null when no remote is on github.com: gh decides, as before.
 */
export async function pullRequestTarget(remotes: string[], branch: string, git: (args: string[]) => Promise<string>): Promise<{ repository: string; remote: string | null; head: string } | null> {
 const named: { remote: string; repository: string }[] = [];
 for (const remote of remotes) { const repository = gitHubName(await git(['remote','get-url',remote]).catch(() => '')); if (repository) named.push({ remote, repository }); }
 if (!named.length) return null;
 const rank = (name: string) => ['origin','github','upstream'].indexOf(name.toLowerCase()); named.sort((a, b) => rank(b.remote) - rank(a.remote));
 let repository = named[0].repository;
 for (const item of named) { const set = (await git(['config','--get',`remote.${item.remote}.gh-resolved`]).catch(() => '')).trim(); if (set === 'base') { repository = item.repository; break; } if (/^[^/\s]+\/[^/\s]+$/.test(set)) { repository = set; break; } }
 const same = (name: string) => name.toLowerCase() === repository.toLowerCase();
 // Where the branch was pushed: a remote that has it at this commit (a fork's main and its source's share a name), else one that has it at all; that repository first.
 const commit = (ref: string) => git(['rev-parse','--verify','--quiet',ref]).then((sha) => sha.trim(), () => ''); const here = await commit('HEAD');
 const holders: (typeof named[number] & { at: string })[] = []; for (const item of named) { const at = await commit(`refs/remotes/${item.remote}/${branch}`); if (at) holders.push({ ...item, at }); }
 const pushed = holders.filter((item) => item.at === here); const holder = (pushed.length ? pushed : holders).sort((a, b) => Number(same(b.repository)) - Number(same(a.repository)))[0];
 return { repository, remote: named.find((item) => same(item.repository))?.remote ?? null, head: holder && !same(holder.repository) ? `${holder.repository.split('/')[0]}:${branch}` : branch };
}
/** Opens a pull request with gh in `repository` (gh's own choice without one), its body from a private temp file (no command-line length or quoting limits); what gh printed. */
export async function createPullRequest(cwd: string, request: { repository?: string; head: string; base: string; title: string; body: string; draft: boolean }) {
 const temp = fs.mkdtempSync(path.join(os.tmpdir(),'hub-pr-'));
 try { const body = path.join(temp,'body.md'); fs.writeFileSync(body, request.body, { mode: 0o600 }); return redact((await deliveryCommand(cwd,'gh',['pr','create',...(request.repository ? ['--repo',request.repository] : []),'--head',request.head,'--base',request.base,'--title',request.title,...(request.draft ? ['--draft'] : []),'--body-file',body],120000)).toString().slice(-4096)); }
 finally { fs.rmSync(temp,{ recursive:true,force:true }); }
}
export class Delivery {
 private busy = new Set<string>();
 constructor(private confirm: (title: string, detail: string) => Promise<boolean>, private ready: () => void) {}
 private command(cwd: string, file: string, args: string[], timeout = 15000) { return deliveryCommand(cwd, file, args, timeout); }
 /** Streams command output into the review hash; whole-repository diffs can exceed any reasonable buffer. */
 private hashOutput(cwd: string, args: string[], hash: ReturnType<typeof createHash>, timeout = 15000) {
  return new Promise<void>((resolve, reject) => {
   const child = spawn('git', args, { cwd, env: { ...hostEnvironment(), GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
   const timer = setTimeout(() => stopTree(child.pid), timeout);
   child.stdout.on('data', (chunk: Buffer) => hash.update(chunk));
   child.on('error', (error) => { clearTimeout(timer); reject(new HubError('DELIVERY_FAILED', (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'git was not found on PATH.' : 'The command failed or timed out. Refresh before retrying.')); });
   child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new HubError('DELIVERY_FAILED', 'Git could not read the pending changes or timed out. Refresh before retrying.')); });
  });
 }
 async inspect(input: string): Promise<DeliveryStatus> {
  const cwd = directory(input);
  // Outside a Git repository this is the first command to fail; say that rather than suggest authentication or hooks.
  const top = await this.command(cwd, 'git', [...noHookGitOptions(), 'rev-parse','--show-toplevel']).catch((error) => { if (error instanceof HubError && error.message.endsWith('not found on PATH.')) throw error; throw new HubError('NOT_A_REPOSITORY', 'This folder is not a Git repository, so there is nothing to stage or push. Choose a project that uses Git with Change project.'); });
  const root = directory(top.toString().trim());
  // The review only reads: the repository's own config must not run programs (fsmonitor, filters) before the person
  // has confirmed anything. The confirmed commit and push below run the repository's hooks as usual.
  const safe = await readOnlyGitOptions(root);
  // --no-optional-locks: never take index.lock while agents may be running their own git commands.
  const status = parseStatus(await this.command(root, 'git', ['--no-optional-locks',...safe,'status','--porcelain=v2','-z','--branch','--untracked-files=all','--ignore-submodules=dirty']), root);
  if (status.limited) throw new HubError('DELIVERY_LIMIT', 'Too many changes for a safe delivery review. Use local Git tools.');
  const hash = createHash('sha256').update(JSON.stringify(status));
  await this.hashOutput(root, [...safe,'diff','--no-ext-diff','--no-textconv','--binary','--ignore-submodules=dirty'], hash); hash.update('\0cached\0'); await this.hashOutput(root, [...safe,'diff','--cached','--no-ext-diff','--no-textconv','--binary','--ignore-submodules=dirty'], hash);
  let reviewedBytes = 0;
  for (const item of status.changes.filter((change) => change.untracked)) {
   // Git lists an untracked nested repository or worktree as a directory with a trailing slash.
   if (item.path.endsWith('/')) { validateRelativePath(item.path.slice(0, -1)); hash.update(JSON.stringify({path:item.path,kind:'directory'})); continue; }
   validateRelativePath(item.path); const file = path.join(root, item.path); if (fs.lstatSync(file).isSymbolicLink()) hash.update(JSON.stringify({path:item.path,kind:'link',value:fs.readlinkSync(file)})); else { reviewedBytes += fs.statSync(file).size; if (fs.statSync(file).size > 4 * 1024 * 1024 || reviewedBytes > 16 * 1024 * 1024) throw new HubError('DELIVERY_LIMIT', `Untracked files can be reviewed here up to 4 MiB each and 16 MiB in all; ${item.path} goes past that. Add it to .gitignore, or use local Git tools.`); hash.update(JSON.stringify({path:item.path,kind:'file',digest:createHash('sha256').update(fs.readFileSync(file)).digest('hex')})); } }
  const remotes = (await this.command(root, 'git', ['remote'])).toString().trim().split(/\r?\n/).filter(Boolean);
  // With no upstream (Trace's push sets none), the branch as a remote last had it: Git keeps <remote>/<branch> up to date
  // on push and fetch. Read only, so Ship can say what is left to push (1.31.3).
  if (!status.upstream && status.branch && status.head) for (const remote of remotes) {
   try { const [behind, ahead] = (await this.command(root, 'git', ['--no-optional-locks',...safe,'rev-list','--left-right','--count',`refs/remotes/${remote}/${status.branch}...HEAD`])).toString().trim().split(/\s+/).map(Number);
    if (Number.isFinite(ahead) && Number.isFinite(behind)) { status.upstream = `${remote}/${status.branch}`; status.ahead = ahead; status.behind = behind; break; } } catch { /* Not pushed to this remote yet. */ }
  }
  const target = status.branch ? await pullRequestTarget(remotes, status.branch, async (args) => (await this.command(root, 'git', [...safe, ...args])).toString()) : null;
  // The branch a pull request goes into is in the repository it goes to, which from a fork is not the one pushed to.
  const defaultBranch = await this.defaultBranch(root, safe, remotes, target?.remote ?? status.upstream?.split('/')[0]);
  hash.update(JSON.stringify(target));
  for (const remote of remotes) hash.update(JSON.stringify({remote,urls:(await this.command(root, 'git', ['remote', 'get-url', '--all', remote])).toString(),pushUrls:(await this.command(root, 'git', ['remote', 'get-url', '--push', '--all', remote])).toString()}));
  return { directory: root, branch: status.branch, head: status.head, revision: hash.digest('hex'), renames: Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(status.changes.filter((item) => item.originalPath).map((item) => [item.path, item.originalPath!]))), staged: status.changes.filter((item) => !item.untracked && item.indexStatus !== ' ').map((item) => item.path), unstaged: status.changes.filter((item) => (item.untracked && !item.path.endsWith('/')) || (!item.untracked && item.worktreeStatus !== ' ')).map((item) => item.path), remotes, ...(defaultBranch ? { defaultBranch } : {}), ...(target ? { pullRequest: { repository: target.repository, head: target.head } } : {}), ...(status.upstream ? { upstream: status.upstream, ahead: status.ahead ?? 0, behind: status.behind ?? 0 } : {}) };
 }
 /**
  * The branch a pull request goes into by default: the remote's default branch as Git last recorded it
  * (refs/remotes/<remote>/HEAD, set by clone or `git remote set-head`), read locally with no network; else a local
  * main or master. Undefined when none is known, and Ship then asks for one: also when the recorded one is gone from the
  * remote (renamed there, and pruned here), as Git keeps the old name and a local branch of that name proves nothing.
  */
 private async defaultBranch(root: string, safe: string[], remotes: string[], preferred?: string): Promise<string | undefined> {
  const gone = new Set<string>();
  for (const remote of [...new Set([preferred, 'origin', ...remotes].filter((name): name is string => Boolean(name) && remotes.includes(name!)))]) {
   try { const ref = (await this.command(root, 'git', [...safe, 'symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`])).toString().trim(); if (ref.startsWith(`${remote}/`)) { const name = ref.slice(remote.length + 1); /* A fork's own main branch may still have the name the source has dropped. */ if (!gone.has(name) && await this.command(root, 'git', [...safe, 'rev-parse', '--verify', '--quiet', `refs/remotes/${ref}`]).then(() => true, () => false)) return name; gone.add(name); } } catch { /* This remote has no recorded default. */ }
  }
  for (const name of ['main', 'master'].filter((item) => !gone.has(item))) { try { await this.command(root, 'git', [...safe, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`]); return name; } catch { /* No such branch. */ } }
  return undefined;
 }
 /** What a request would run and the words that say so, once the review it names (`revision`) still matches the repository; refuses what cannot be done. */
 private plan(request: Exclude<z.infer<typeof schema>, { action: 'flow-git-inspect' }>, status: DeliveryStatus): { args: string[]; detail: string } {
  if (request.revision !== status.revision) throw new HubError('DELIVERY_STALE', 'Changes have moved since review. Refresh and review again.');
  if (!status.branch && ['flow-git-push','flow-git-pr'].includes(request.action)) throw new HubError('DELIVERY_BRANCH', 'Check out a named branch before delivering it.');
  let args: string[] = []; let detail: string;
  if (request.action === 'flow-git-stage' || request.action === 'flow-git-unstage') {
   for (const item of request.paths) { validateRelativePath(item); if (!(request.action === 'flow-git-stage' ? status.unstaged : status.staged).includes(item)) throw new HubError('DELIVERY_PATH', 'A selected path is no longer in this change list.'); }
   // Unstaging a rename must reset both sides; staging only names the new path (the old one no longer exists).
   const paths = request.action === 'flow-git-stage' ? request.paths : [...new Set(request.paths.flatMap((item) => status.renames[item] ? [item, status.renames[item]] : [item]))]; paths.forEach((item) => validateRelativePath(item));
   args = request.action === 'flow-git-stage' ? ['add','--',...paths] : status.head ? ['reset','-q','HEAD','--',...paths] : ['reset','-q','--',...paths]; detail = `Update the index for these paths. Working files are preserved.\n${request.paths.join('\n')}`;
  } else if (request.action === 'flow-git-commit') {
   if (!status.staged.length) throw new HubError('DELIVERY_EMPTY', 'Stage reviewed changes before committing.');
   args = ['commit','-m',request.message]; detail = `Commit ALL staged paths:\n${status.staged.join('\n')}\n\nMessage:\n${request.message}\nLocal Git hooks may execute project code.`;
  } else if (request.action === 'flow-git-push') {
   if (!status.remotes.includes(request.remote)) throw new HubError('DELIVERY_REMOTE', 'Select an existing remote.');
   args = ['push','--',request.remote,`HEAD:refs/heads/${status.branch}`]; detail = `Push current HEAD to ${request.remote}/${status.branch}. No force push. Remote hooks and local Git configuration apply.`;
  } else if (request.action === 'flow-git-pr') {
   if (status.staged.length || status.unstaged.length) throw new HubError('DELIVERY_DIRTY', 'Commit or otherwise review pending changes before creating a pull request.');
   detail = `Create ${request.draft ? 'draft ' : ''}pull request using your local gh account. Push the branch first.\n${status.pullRequest?.head ?? status.branch} → ${request.base}${status.pullRequest ? ` in ${status.pullRequest.repository}` : ''}\n${request.title}\n\n${request.body}`;
  } else { throw new HubError('INVALID_REQUEST', 'Unknown delivery action.'); }
  return { args, detail };
 }
 /**
  * What a delivery step would do, in the words its confirmation shows, for a phone or a linked computer (remote-work.ts): it
  * shows them on its own screen, and `execute(…, true)` then acts without this computer's pop-up. Changes nothing. The
  * request's `revision` is not used: the review is of the repository as it is now, and its `revision` comes back, to be sent with the step.
  */
 async review(input: unknown): Promise<{ directory: string; detail: string; revision: string }> {
  const request = schema.parse(input); if (request.action === 'flow-git-inspect') throw new HubError('INVALID_REQUEST', 'Unknown delivery action.');
  this.ready(); const status = await this.inspect(request.directory);
  return { directory: status.directory, detail: this.plan({ ...request, revision: status.revision }, status).detail, revision: status.revision };
 }
 /** `confirmed`: the person already said yes, on the device they use (a phone or a linked computer); the review's revision still has to match, which is checked again below. */
 async execute(input: unknown, confirmed = false): Promise<DeliveryStatus | DeliveryResult | null> {
  const request = schema.parse(input); if (request.action === 'flow-git-inspect') return this.inspect(request.directory);
  this.ready(); const status = await this.inspect(request.directory); const cwd = status.directory;
  if (this.busy.has(cwd)) throw new HubError('DELIVERY_BUSY', 'Another delivery operation is running for this repository.');
  return this.hold(cwd, async () => {
   const { args, detail } = this.plan(request, status);
   if (!confirmed && !await this.confirm('Review Git delivery', `${cwd}\n\n${detail}`)) return null;
   this.ready(); if ((await this.inspect(cwd)).revision !== status.revision) throw new HubError('DELIVERY_STALE', 'The repository changed while confirmation was open. Nothing was executed.');
   const output = request.action === 'flow-git-pr' ? await createPullRequest(cwd, { ...(status.pullRequest ?? { head: status.branch! }), base: request.base, title: request.title, body: request.body, draft: request.draft }) : redact((await this.command(cwd,'git',args,120000)).toString().slice(-4096));
   return { output: output || 'Command completed successfully. Refresh to review current state.', url: request.action === 'flow-git-pr' ? pullRequestUrl(output) : null };
  });
 }
 /** One delivery at a time per repository, Ship's or a task's automatic pull request (task-pr.ts); updates and backups wait for it (running). */
 async hold<T>(cwd: string, work: () => Promise<T>): Promise<T> {
  if (this.busy.has(cwd)) throw new HubError('DELIVERY_BUSY', 'Another delivery operation is running for this repository.');
  this.busy.add(cwd); try { return await work(); } finally { this.busy.delete(cwd); }
 }
 get running() { return this.busy.size > 0; }
}
