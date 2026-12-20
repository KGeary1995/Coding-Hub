import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { GIT_SUMMARY_LIMIT, type ProjectGitSummary, type ProjectResponse } from '../../../shared/projects';
import { findGitHub } from '../cli/account-connections';
import { hostEnvironment, type Executable } from '../cli/discovery';
import { HubError } from '../cli/engine-adapter';
import { noHooksPath } from './git-safety';
import { gitOrigin, gitSummary } from './git';
import { githubRepository } from '../hub/device-sync';
import { execFileTree } from './process-tree';
const directory = z.string().min(1).max(4096).refine((value) => path.isAbsolute(value) && !value.includes('\0'));
const owner = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
const folder = z.string().regex(/^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/).refine((value) => !value.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value), 'Choose a regular folder name.');
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/);
const schema = z.discriminatedUnion('action', [z.object({ action: z.literal('github-list'), owner: owner.optional() }).strict(), z.object({ action: z.literal('github-clone'), repository, parent: directory }).strict(), z.object({ action: z.literal('create'), parent: directory, name: folder, initializeGit: z.boolean() }).strict(), z.object({ action: z.literal('validate'), directory }).strict(), z.object({ action: z.literal('missing'), directories: z.array(directory).max(50) }).strict(),
  z.object({ action: z.literal('git-summary'), directories: z.array(directory).max(GIT_SUMMARY_LIMIT) }).strict(), z.object({ action: z.literal('reveal'), directory }).strict(), z.object({ action: z.literal('github-origin'), directory }).strict()]);
/** Git reads at once for the Projects page: each is a few short Git processes (readOnlyGitOptions, then status). */
const SUMMARY_AT_ONCE = 3;
const CLONE_TIMEOUT = 30 * 60_000;
/** Where removable drives and shares are mounted on a Mac or Linux: a folder under one that is away is not gone. */
const MOUNTS = ['/Volumes', '/media', '/mnt', '/run/media'];
/** How long a folder may take to say whether it is there: past it (a network share not answering) it is not gone. */
const LOOK_TIMEOUT = 2_000;
/**
 * A folder that is gone (deleted, or moved): nothing at its path, and the nearest folder above it that is there is an
 * ordinary folder. When that is a drive's root or a mount folder, the folder may be on a drive that is unplugged or a
 * share that is away, so it is not gone; nor is one that cannot be read (no permission), or that does not answer within
 * `timeout`. Asynchronous, so a share that hangs never holds up the main process.
 */
export async function gone(folder: string, timeout = LOOK_TIMEOUT, look: (item: string) => Promise<unknown> = fs.promises.stat): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined; const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeout); });
  try { return await Promise.race([absent(folder, look), late]); } finally { clearTimeout(timer); }
}
async function absent(folder: string, look: (item: string) => Promise<unknown>): Promise<boolean> {
  /** Whether nothing is at this path; null when it cannot be told (no permission, a share's error). */
  const nothing = (item: string) => look(item).then(() => false, (error: NodeJS.ErrnoException) => error?.code === 'ENOENT' ? true : null);
  if (await nothing(folder) !== true) return false;
  let up = path.dirname(folder);
  for (;;) {
    const missing = await nothing(up); if (missing === null) return false; if (!missing) break;
    const next = path.dirname(up); if (next === up) return false; up = next;
  }
  // /Volumes/Drive, /media/someone or /mnt/drive: the drive's own folder is not there, or is the mount folder itself.
  return up !== path.parse(folder).root && !MOUNTS.includes(up) && !MOUNTS.includes(path.dirname(up));
}
/** The folders of this list that are gone, all looked at together (each within its own timeout). */
const goneOf = async (folders: string[]) => { const found = await Promise.all(folders.map((item) => gone(item))); return folders.filter((_, index) => found[index]); };
const repoSchema =z.array(z.object({ nameWithOwner: repository, description: z.string().max(10000).nullable(), isPrivate: z.boolean(), updatedAt: z.string().max(100) }).strict()).max(100);
/** A timed-out clone must not go on in the background (gh runs git): execFileTree ends the whole tree. */
async function execute(file: string, args: string[], cwd?: string, timeout = 120_000): Promise<string> {
  try { return (await execFileTree(file, args, { cwd, env: hostEnvironment(), timeout, maxBuffer: 2 * 1024 * 1024, windowsHide: true })).stdout.toString('utf8'); }
  catch { throw new HubError('PROJECT_COMMAND_FAILED', 'The CLI operation failed or timed out. Check Git/GitHub CLI installation, login, network access, and repository permissions.'); }
}
export class ProjectSetup {
  private busy = false;
  get active() { return this.busy; }
  /**
   * `known`: whether a folder is one of the projects Trace knows (main.ts), the only folders the window may have Git read
   * or the file manager show. `reveal`: shows a folder in the file manager.
   */
  constructor(private dependencies: { findGitHub?: () => Promise<Executable>; execute?: typeof execute; known?: (directory: string) => boolean; reveal?: (directory: string) => void; summary?: (directory: string) => Promise<ProjectGitSummary>; origin?: (directory: string) => Promise<string | null> } = {}) {}
  private canonical(directory: string) { try { const root = fs.realpathSync(directory); if (!fs.statSync(root).isDirectory()) throw new Error('Not a directory'); return root; } catch { throw new HubError('PROJECT_DIRECTORY', 'This folder does not exist or is inaccessible. Choose an existing folder, or create a new project.'); } }
  private known(directory: string) { try { return this.dependencies.known?.(directory) ?? false; } catch { return false; } }
  /** Each known folder's Git state, a few at a time; gone folders and others are left out. */
  private async summaries(directories: string[]): Promise<ProjectGitSummary[]> {
    const known = [...new Set(directories)].filter((item) => this.known(item)); const away = new Set(await goneOf(known)); const asked = known.filter((item) => !away.has(item)); const read = this.dependencies.summary ?? gitSummary; const out: ProjectGitSummary[] = [];
    for (let at = 0; at < asked.length; at += SUMMARY_AT_ONCE) out.push(...await Promise.all(asked.slice(at, at + SUMMARY_AT_ONCE).map(read)));
    return out;
  }
  async execute(input: unknown): Promise<ProjectResponse> {
    const parsed = schema.safeParse(input); if (!parsed.success) throw new HubError('INVALID_PROJECT_REQUEST', 'Use an absolute folder path, a regular project name, and an owner/repository GitHub name.'); const request = parsed.data;
    if (request.action === 'validate') return { directory: this.canonical(request.directory) };
    if (request.action === 'missing') return { missing: await goneOf(request.directories) };
    if (request.action === 'git-summary') return { summaries: await this.summaries(request.directories) };
    // Only a folder Trace knows, as for its Git state; any other is answered as having none.
    if (request.action === 'github-origin') { const url = this.known(request.directory) ? await (this.dependencies.origin ?? gitOrigin)(request.directory) : null; return { repository: url ? githubRepository(url) : null }; }
    if (request.action === 'reveal') {
      if (!this.known(request.directory)) throw new HubError('PROJECT_UNKNOWN', 'Trace shows only the folders of projects it lists. Open this folder as a project first.');
      this.dependencies.reveal?.(this.canonical(request.directory)); return null;
    }
    if (this.busy) throw new HubError('PROJECT_BUSY', 'A project operation is already in progress.'); this.busy = true;
    const run = this.dependencies.execute ?? execute;
    try {
      if (request.action === 'github-list') {
        const gh = await (this.dependencies.findGitHub ?? findGitHub)();
        const args = ['repo', 'list', ...(request.owner ? [request.owner] : []), '--limit', '100', '--json', 'nameWithOwner,description,isPrivate,updatedAt'];
        const text = await run(gh.file, args); const result = repoSchema.safeParse(JSON.parse(text));
        if (!result.success) throw new HubError('GITHUB_REPOSITORIES', 'Repository list had an unsupported format. Refresh or update GitHub CLI.'); return result.data;
      }
      const parent = this.canonical(request.parent); const name = request.action === 'create' ? request.name : request.repository.split('/')[1];
      if (!folder.safeParse(name).success) throw new HubError('PROJECT_NAME', 'The repository name cannot be used as a local folder name on this system. Clone it under another name in your system terminal, then open it with Choose folder.'); const target = path.join(parent, name);
      // Reserve an empty destination atomically. Never replace or delete existing user folders.
      try { fs.mkdirSync(target, { recursive: false, mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HubError('PROJECT_EXISTS', 'That project folder already exists. Open it with Choose folder, or choose a different parent folder.'); throw error; }
      try {
        if (request.action === 'github-clone') {
          const gh = await (this.dependencies.findGitHub ?? findGitHub)();
          // A large repository takes far longer than two minutes; the limit ends the clone outright, so it must not be short.
          await run(gh.file, ['repo', 'clone', request.repository, target, '--', '--config', `core.hooksPath=${noHooksPath()}`], parent, CLONE_TIMEOUT);
          // `git clone --config` persists the setting; restore normal hooks once the clone's own checkout is done.
          await run('git', ['-C', target, 'config', '--unset', 'core.hooksPath'], parent);
        } else if (request.initializeGit) await run('git', ['-c', `core.hooksPath=${noHooksPath()}`, 'init', '-b', 'main', '--', target], parent);
      } catch { throw new HubError('PROJECT_SETUP_FAILED', `Setup could not finish. The folder and any partial files were preserved at ${target}. Check CLI installation, login, network access, and permissions. You can open this folder with Choose folder.`); }
      return { directory: this.canonical(target) };
    } finally { this.busy = false; }
  }
}
