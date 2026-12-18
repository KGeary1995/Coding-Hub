import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostEnvironment } from '../cli/discovery';
import { readOnlyGitOptions } from '../repository/git-safety';

/** Reviews cover committed files only. Never interpret a bot's citation as an OS path or Git option. */
export async function panelRevision(directory: string, citation?: { file: string; line: number }): Promise<string | null> {
  try {
    const safe = await readOnlyGitOptions(directory);
    const git = async (...args: string[]) => (await promisify(execFile)('git', ['--no-optional-locks', ...safe, '-C', directory, ...args],
      { timeout: 15000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...hostEnvironment(), GIT_TERMINAL_PROMPT: '0' } })).stdout;
    const head = (await git('rev-parse', '--verify', 'HEAD')).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return null;
    if (citation) {
      const { file, line } = citation;
      if (!/^[\w .@/-]+$/.test(file) || file.split('/').some((part) => !part || part === '.' || part === '..')) return null;
      const blob = await git('cat-file', 'blob', head + ':./' + file);
      if (blob.includes('\0') || !blob.split('\n')[line - 1]?.trim()) return null;
    }
    if (await git('status', '--porcelain', '-z', '--untracked-files=no', '--ignore-submodules=none')) return null;
    return (await git('rev-parse', '--verify', 'HEAD')).trim() === head ? head : null;
  } catch { return null; }
}
