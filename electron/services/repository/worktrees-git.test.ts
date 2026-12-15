import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { TreeOptions } from './process-tree';
import { WorktreeService } from './worktrees';

/** Git stands in: the reads of the repository's configuration (git-safety, which names no working folder) find nothing, and the worktree commands find no Git. */
const ran = vi.hoisted(() => [] as { args: string[]; options: TreeOptions }[]);
vi.mock('./process-tree', async (original) => ({ ...await original<typeof import('./process-tree')>(), execFileTree: async (_file: string, args: string[], options: TreeOptions) => {
  if (!options.cwd) return { stdout: Buffer.from(''), stderr: Buffer.from('') };
  ran.push({ args, options }); throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', killed: false, stdout: Buffer.from(''), stderr: Buffer.from('') });
} }));
const roots: string[] = [];
afterEach(() => { ran.length = 0; roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })); });

it('runs worktree Git commands with the environment the other Git calls use, and says so when Git is not installed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktrees-git-')); roots.push(root); const before = process.env.CLAUDECODE; process.env.CLAUDECODE = '1';
  try {
    await expect(new WorktreeService(path.join(root, 'storage'), () => false).execute({ action: 'worktree-create', directory: root })).rejects.toMatchObject({ code: 'GIT_NOT_FOUND', message: expect.stringContaining('Install Git') });
    // hostEnvironment: no prompt for a password, and none of an enclosing agent session's variables.
    expect(ran).toHaveLength(1); expect(ran[0].options.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0' }); expect(ran[0].options.env).not.toHaveProperty('CLAUDECODE');
  } finally { if (before === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = before; }
});
