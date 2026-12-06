import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorktree } from '../../../shared/project-tools';
import { setupNote } from '../../../shared/project-tools';
import { detectSetup, WorktreeSetup } from './worktree-setup';
vi.setConfig({ testTimeout: 30_000 });
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A worktree folder with these files, and a stand-in install tool: a Node script that records how it was run. */
function fixture(files: string[], script = '') {
  const root = mkdtempSync(path.join(tmpdir(), 'hub-worktree-setup-')); roots.push(root);
  for (const file of files) writeFileSync(path.join(root, file), '');
  const tool = path.join(root, '..', `${path.basename(root)}-tool.cjs`); roots.push(tool);
  writeFileSync(tool, script || `require('fs').writeFileSync('installed.json', JSON.stringify({ args: process.argv.slice(2), ci: process.env.CI, cwd: process.cwd() }));`);
  const record: ManagedWorktree = { id: randomUUID(), repository: root, directory: root, branch: 'coding-hub/x', createdAt: new Date().toISOString() };
  const found: string[] = [];
  const setup = (options: { enabled?: boolean; installed?: boolean; timeoutMs?: number } = {}) => new WorktreeSetup({ enabled: () => options.enabled !== false, worktrees: () => [record], timeoutMs: options.timeoutMs,
    findTool: (name) => { found.push(name); return options.installed === false ? null : { file: process.execPath, args: [tool], env: { ...process.env as Record<string, string>, ELECTRON_RUN_AS_NODE: '1' } }; } });
  return { root, record, setup, found };
}

describe('setting up a new worktree', () => {
  it('names the install its lockfile asks for, with fixed arguments, and nothing for other projects', () => {
    const cases: [string[], string | null][] = [[['package-lock.json'], 'npm ci'], [['pnpm-lock.yaml'], 'pnpm install --frozen-lockfile'], [['yarn.lock'], 'yarn install --frozen-lockfile'], [['bun.lockb'], 'bun install'], [['bun.lock'], 'bun install'], [['yarn.lock', 'package-lock.json'], 'npm ci'], [['package.json'], null], [['Cargo.lock', 'go.sum', 'poetry.lock'], null]];
    for (const [files, label] of cases) expect(detectSetup(fixture(files).root)?.label ?? null).toBe(label);
  });
  it('runs the install in the worktree, with CI set, and says it finished', async () => {
    const { root, record, setup, found } = fixture(['pnpm-lock.yaml']); const service = setup();
    const running = service.execute({ action: 'worktree-setup', id: record.id }); expect(service.running).toBe(true);
    await expect(running).resolves.toEqual({ state: 'done', command: 'pnpm install --frozen-lockfile', summary: 'pnpm install --frozen-lockfile finished.' });
    expect(found).toEqual(['pnpm']); expect(service.running).toBe(false);
    const ran = JSON.parse(readFileSync(path.join(root, 'installed.json'), 'utf8'));
    expect(ran.args).toEqual(['install', '--frozen-lockfile']); expect(ran.ci).toBe('true'); expect(path.resolve(ran.cwd).toLowerCase()).toBe(path.resolve(root).toLowerCase());
  });
  it('reports a failed install with the end of its output, and the agent gets one line', async () => {
    const { record, setup } = fixture(['package-lock.json'], `console.error('npm ERR! missing script'); process.exit(3);`);
    const result = await setup().execute({ action: 'worktree-setup', id: record.id });
    expect(result).toMatchObject({ state: 'failed', command: 'npm ci', summary: 'npm ci failed (exit code 3).' }); expect(result?.output).toContain('npm ERR! missing script');
    const note = setupNote(result!); expect(note).toBe('[Trace setup] This worktree\'s dependencies were not installed: npm ci failed (exit code 3). Install them before building or testing.'); expect(note).not.toContain('\n');
  });
  it('does not run when the tool is not installed, there is no lockfile, or the setting is off', async () => {
    const missing = fixture(['bun.lockb']);
    await expect(missing.setup({ installed: false }).execute({ action: 'worktree-setup', id: missing.record.id })).resolves.toMatchObject({ state: 'failed', command: 'bun install', summary: expect.stringContaining('bun, which is not installed') });
    const none = fixture(['package.json']);
    await expect(none.setup().execute({ action: 'worktree-setup', id: none.record.id })).resolves.toMatchObject({ state: 'skipped', command: null }); expect(none.found).toEqual([]);
    const off = fixture(['package-lock.json']);
    await expect(off.setup({ enabled: false }).execute({ action: 'worktree-setup', id: off.record.id })).resolves.toMatchObject({ state: 'skipped', summary: expect.stringContaining('off in Settings') });
    expect(existsSync(path.join(off.root, 'installed.json'))).toBe(false); expect(setupNote({ state: 'skipped', command: null, summary: '' })).toBe('');
  });
  it('stops an install that runs too long, or that the person stops', async () => {
    const slow = `setInterval(() => {}, 1000);`;
    const late = fixture(['package-lock.json'], slow);
    await expect(late.setup({ timeoutMs: 1500 }).execute({ action: 'worktree-setup', id: late.record.id })).resolves.toMatchObject({ state: 'failed', summary: expect.stringContaining('was stopped') });
    const stopped = fixture(['package-lock.json'], slow); const service = stopped.setup();
    const running = service.execute({ action: 'worktree-setup', id: stopped.record.id });
    await expect(service.execute({ action: 'worktree-setup', id: stopped.record.id })).rejects.toMatchObject({ code: 'WORKTREE_SETUP_BUSY' });
    await new Promise((resolve) => setTimeout(resolve, 500)); await service.execute({ action: 'worktree-setup-stop', id: stopped.record.id });
    await expect(running).resolves.toMatchObject({ state: 'failed', summary: 'npm ci was stopped.' }); expect(service.running).toBe(false);
  });
  it('sets up only worktrees Trace manages, named by id', async () => {
    const { setup } = fixture(['package-lock.json']); const service = setup();
    await expect(service.execute({ action: 'worktree-setup', id: randomUUID() })).rejects.toMatchObject({ code: 'UNKNOWN_WORKTREE' });
    await expect(service.execute({ action: 'worktree-setup', directory: 'C:\\anything' })).rejects.toMatchObject({ code: 'INVALID_WORKTREE_REQUEST' });
  });
  it('installs nothing into a worktree that is being removed', async () => {
    const { root, record, found } = fixture(['package-lock.json']);
    const service = new WorktreeSetup({ enabled: () => true, worktrees: () => [record], removing: (id) => id === record.id, findTool: (name) => { found.push(name); return null; } });
    await expect(service.execute({ action: 'worktree-setup', id: record.id })).rejects.toMatchObject({ code: 'WORKTREE_BUSY' });
    expect(found).toEqual([]); expect(service.running).toBe(false); expect(existsSync(path.join(root, 'installed.json'))).toBe(false);
  });
});
