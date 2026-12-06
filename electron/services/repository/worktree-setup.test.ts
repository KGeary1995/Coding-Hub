import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorktree, WorktreeProjectSetup, WorktreeSetupResult } from '../../../shared/project-tools';
import { projectSetupText, setupNote } from '../../../shared/project-tools';
import { canSymlink } from '../hub/symlink.fixture';
import { copyFromMain, detectSetup, shellCommand, WorktreeSetup } from './worktree-setup';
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
    const result = await setup().execute({ action: 'worktree-setup', id: record.id }) as WorktreeSetupResult | null;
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

/**
 * A project's main folder and a new worktree made from it, each marked as a Git folder (a `.git` folder is enough for
 * Trace to find the top folder), Trace's storage, and stand-ins for the install and the person's command: Node scripts
 * that write down, in the worktree, what ran and in what order.
 */
function project(options: { lockfile?: boolean; install?: string; confirm?: boolean; enabled?: boolean; timeoutMs?: number } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), 'hub-project-setup-')); roots.push(base);
  const [main, tree, storage] = ['main', 'tree', 'storage'].map((name) => path.join(base, name));
  for (const folder of [main, tree]) mkdirSync(path.join(folder, '.git'), { recursive: true });
  if (options.lockfile !== false) writeFileSync(path.join(tree, 'package-lock.json'), '');
  const tool = path.join(base, 'install.cjs'); writeFileSync(tool, options.install ?? `require('fs').appendFileSync('order.txt', 'install\\n');`);
  const step = path.join(base, 'step.cjs'); writeFileSync(step, `const fs = require('fs'); fs.appendFileSync('order.txt', 'command ' + fs.existsSync('.env') + ' ' + process.env.CI + '\\n'); if (process.argv[2] === 'fail') { console.error('build broke'); process.exit(2); } if (process.argv[2] === 'wait') setInterval(() => {}, 1000);`);
  const command = (argument = '') => `"${process.execPath}" "${step}"${argument ? ` ${argument}` : ''}`;
  const record: ManagedWorktree = { id: randomUUID(), repository: main, directory: tree, branch: 'coding-hub/x', createdAt: new Date().toISOString() };
  const asked: WorktreeProjectSetup[] = []; const key = (folder: string) => realpathSync(folder).toLowerCase();
  // The folders Trace lists as projects (main.ts knownProject): the project and its worktree.
  const known = (directory: string) => { try { return [main, tree].some((folder) => key(folder) === key(directory)); } catch { return false; } };
  const service = new WorktreeSetup({ enabled: () => options.enabled !== false, worktrees: () => [record], root: storage, timeoutMs: options.timeoutMs, known, confirm: async (setup) => { asked.push(setup); return options.confirm !== false; },
    findTool: () => ({ file: process.execPath, args: [tool], env: { ...process.env as Record<string, string>, ELECTRON_RUN_AS_NODE: '1' } }) });
  const save = (copy: string[], line: string | null, directory = main) => service.execute({ action: 'worktree-project-setup-save', directory, copy, command: line });
  const run = () => service.execute({ action: 'worktree-setup', id: record.id }) as Promise<WorktreeSetupResult>;
  const order = () => existsSync(path.join(tree, 'order.txt')) ? readFileSync(path.join(tree, 'order.txt'), 'utf8').trim().split(/\r?\n/) : [];
  return { base, main: realpathSync(main), tree, storage, record, service, asked, save, run, order, command };
}

describe('a project\'s own setup for its new worktrees', () => {
  it('is saved once per project, read from the project or any worktree made from it, and asked about only for a new command', async () => {
    const { main, tree, storage, service, asked, save, command } = project();
    await expect(service.execute({ action: 'worktree-project-setup', directory: main })).resolves.toEqual({ directory: main, copy: [], command: null });
    const saved = await save(['.env', 'config\\local.json', '.env'], command()); expect(saved).toEqual({ directory: main, copy: ['.env', 'config/local.json'], command: command() });
    expect(asked).toEqual([saved]);
    await expect(service.execute({ action: 'worktree-project-setup', directory: tree })).resolves.toEqual(saved);
    // The same command again is not asked about (only what is copied changed); a changed one is.
    await save(['.env'], command(), tree); expect(asked).toHaveLength(1); await save(['.env'], command('fail')); expect(asked).toHaveLength(2);
    // Nothing to copy and no command: the project has no setup any more.
    await save([], null); expect(JSON.parse(readFileSync(path.join(storage, 'worktree-setup.json'), 'utf8'))).toEqual({ projects: [] });
  });
  it('is saved only for a folder Trace lists as a project', async () => {
    const { base, storage, record, save, asked, command } = project(); const other = path.join(base, 'other'); mkdirSync(path.join(other, '.git'), { recursive: true });
    await expect(save(['.env'], command(), other)).rejects.toMatchObject({ code: 'PROJECT_UNKNOWN' }); expect(asked).toEqual([]); expect(existsSync(path.join(storage, 'worktree-setup.json'))).toBe(false);
    // Nothing to tell known folders by: nothing is saved.
    const unsure = new WorktreeSetup({ enabled: () => true, worktrees: () => [record], root: storage, confirm: async () => true });
    await expect(unsure.execute({ action: 'worktree-project-setup-save', directory: other, copy: ['.env'], command: null })).rejects.toMatchObject({ code: 'PROJECT_UNKNOWN' });
  });
  it('is not saved when the person declines the command on the computer', async () => {
    const { main, storage, service, save, command } = project({ confirm: false });
    await expect(save(['.env'], command())).rejects.toMatchObject({ code: 'WORKTREE_SETUP_DECLINED' }); expect(existsSync(path.join(storage, 'worktree-setup.json'))).toBe(false);
    // Copying alone runs nothing of the person's, so it is not asked about.
    await expect(save(['.env'], null)).resolves.toEqual({ directory: main, copy: ['.env'], command: null });
    await expect(service.execute({ action: 'worktree-project-setup', directory: main })).resolves.toMatchObject({ command: null });
  });
  it('takes only paths inside the project, never Git\'s own folder, and a command on one line, saying what to change', async () => {
    const { save, asked } = project();
    for (const bad of ['../outside.txt', 'config/../../x', '/etc/passwd', 'C:\\Windows\\win.ini', 'D:x', '.git/config', '.GIT', '.', './', 'a:stream', 'a\0b'])
      await expect(save([bad], null), bad).rejects.toMatchObject({ code: 'INVALID_WORKTREE_REQUEST', message: expect.stringContaining('inside the project') });
    await expect(save([], 'npm ci\nrm -rf /')).rejects.toMatchObject({ message: 'Give the command on one line.' });
    await expect(save(Array.from({ length: 21 }, (_, at) => `f${at}`), null)).rejects.toMatchObject({ code: 'INVALID_WORKTREE_REQUEST' });
    await expect(save([], 'x'.repeat(1001))).rejects.toMatchObject({ code: 'INVALID_WORKTREE_REQUEST' }); expect(asked).toEqual([]);
  });
  it('runs after the install: copies from the main folder, then runs the command in the worktree, with CI set', async () => {
    const { main, tree, save, run, order, command } = project();
    writeFileSync(path.join(main, '.env'), 'SECRET=main'); mkdirSync(path.join(main, 'config', 'deep'), { recursive: true }); writeFileSync(path.join(main, 'config', 'deep', 'a.json'), '{}');
    writeFileSync(path.join(main, 'README.md'), 'main copy'); writeFileSync(path.join(tree, 'README.md'), 'checked out');
    await save(['.env', 'config', 'README.md'], command());
    const result = await run();
    expect(result).toMatchObject({ state: 'done', project: true, command: `npm ci, then copy .env, config, README.md, then ${command()}` });
    expect(result.summary).toBe(`npm ci, then copy .env, config, README.md, then ${command()} finished. README.md was already in the worktree, so it was left as it was.`);
    expect(order()).toEqual(['install', 'command true true']);
    expect(readFileSync(path.join(tree, '.env'), 'utf8')).toBe('SECRET=main'); expect(existsSync(path.join(tree, 'config', 'deep', 'a.json'))).toBe(true);
    // Something the worktree already has is never copied over.
    expect(readFileSync(path.join(tree, 'README.md'), 'utf8')).toBe('checked out'); expect(setupNote(result)).toBe('');
  });
  it('runs with no lockfile too, and not at all when Setup for new worktrees is off', async () => {
    const bare = project({ lockfile: false }); writeFileSync(path.join(bare.main, '.env'), 'x'); await bare.save(['.env'], bare.command());
    await expect(bare.run()).resolves.toMatchObject({ state: 'done', project: true, command: `copy .env, then ${bare.command()}` }); expect(bare.order()).toEqual(['command true true']);
    const off = project({ enabled: false }); writeFileSync(path.join(off.main, '.env'), 'x'); await off.save(['.env'], off.command());
    await expect(off.run()).resolves.toMatchObject({ state: 'skipped', summary: expect.stringContaining('off in Settings') }); expect(off.order()).toEqual([]); expect(existsSync(path.join(off.tree, '.env'))).toBe(false);
  });
  it('stops at the first step that fails, and the agent is told in one line what did not finish', async () => {
    const failing = project(); writeFileSync(path.join(failing.main, '.env'), 'x'); await failing.save(['.env'], failing.command('fail'));
    const result = await failing.run();
    expect(result).toMatchObject({ state: 'failed', project: true, summary: `npm ci finished. ${failing.command('fail')} failed (exit code 2).` }); expect(result.output).toContain('build broke');
    expect(setupNote(result)).toBe(`[Trace setup] This worktree's own setup did not finish: npm ci finished. ${failing.command('fail')} failed (exit code 2). Finish it before building or testing.`);
    // A file the main folder does not have: nothing after it runs.
    const missing = project(); await missing.save(['.env'], missing.command());
    await expect(missing.run()).resolves.toMatchObject({ state: 'failed', project: true, summary: expect.stringContaining('.env is not in the main folder') }); expect(missing.order()).toEqual(['install']);
    // A failed install: the project's setup does not run, and the note is the install's.
    const install = project({ install: `process.exit(4)` }); writeFileSync(path.join(install.main, '.env'), 'x'); await install.save(['.env'], install.command());
    const failed = await install.run(); expect(failed).toMatchObject({ state: 'failed', command: 'npm ci', summary: 'npm ci failed (exit code 4).' }); expect(failed.project).toBeUndefined();
    expect(existsSync(path.join(install.tree, '.env'))).toBe(false); expect(setupNote(failed)).toContain('dependencies were not installed');
  });
  it('stops the person\'s command with Stop setup', async () => {
    const { record, service, save, command } = project({ lockfile: false }); await save([], command('wait'));
    const running = service.execute({ action: 'worktree-setup', id: record.id }) as Promise<WorktreeSetupResult>;
    await new Promise((resolve) => setTimeout(resolve, 1000)); await service.execute({ action: 'worktree-setup-stop', id: record.id });
    await expect(running).resolves.toMatchObject({ state: 'failed', project: true, summary: `${command('wait')} was stopped.` }); expect(service.running).toBe(false);
  });
  it('never copies through a linked folder out of the main folder or the worktree', async () => {
    // Junctions on Windows need no Developer Mode; elsewhere this is an ordinary folder link.
    const { base, main, tree } = project(); const outside = path.join(base, 'outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'secret.txt'), 'no');
    symlinkSync(outside, path.join(main, 'away'), 'junction');
    expect(await copyFromMain(main, tree, 'away')).toContain('is a link or leads outside'); expect(await copyFromMain(main, tree, 'away/secret.txt')).toContain('leads outside'); expect(existsSync(path.join(tree, 'away'))).toBe(false);
    // A folder in the worktree that is a link elsewhere: nothing is written through it.
    mkdirSync(path.join(main, 'cfg')); writeFileSync(path.join(main, 'cfg', 'a.txt'), 'a'); symlinkSync(outside, path.join(tree, 'cfg'), 'junction');
    expect(await copyFromMain(main, tree, 'cfg/a.txt')).toContain('would land outside the worktree'); expect(existsSync(path.join(outside, 'a.txt'))).toBe(false);
  });
  it.skipIf(!canSymlink)('never copies a linked file, nor the links inside a copied folder', async () => {
    const { base, main, tree } = project(); const outside = path.join(base, 'outside'); mkdirSync(outside); writeFileSync(path.join(outside, 'secret.txt'), 'no');
    symlinkSync(path.join(outside, 'secret.txt'), path.join(main, 'linked.txt'));
    expect(await copyFromMain(main, tree, 'linked.txt')).toContain('is a link or leads outside'); expect(existsSync(path.join(tree, 'linked.txt'))).toBe(false);
    // Links inside a copied folder are left out.
    mkdirSync(path.join(main, 'kit')); writeFileSync(path.join(main, 'kit', 'real.txt'), 'r'); symlinkSync(path.join(outside, 'secret.txt'), path.join(main, 'kit', 'link.txt'));
    expect(await copyFromMain(main, tree, 'kit')).toBeNull(); expect(existsSync(path.join(tree, 'kit', 'real.txt'))).toBe(true); expect(existsSync(path.join(tree, 'kit', 'link.txt'))).toBe(false);
  });
  it('copies a file at a time without holding up the window, stops between files when asked, and takes away what it copied', async () => {
    const { main, tree } = project(); mkdirSync(path.join(main, 'data')); for (let at = 0; at < 10; at++) writeFileSync(path.join(main, 'data', `${at}.bin`), 'x');
    let asked = 0; const copying = copyFromMain(main, tree, 'data', [], () => ++asked > 4 ? 'Setup was stopped.' : null);
    expect(copying).toBeInstanceOf(Promise); expect(await copying).toBe('Setup was stopped.'); expect(existsSync(path.join(tree, 'data'))).toBe(false);
  });
  it('stops copying at the setup\'s time limit', async () => {
    const { main, tree, save, run } = project({ lockfile: false, timeoutMs: 0 }); mkdirSync(path.join(main, 'data')); writeFileSync(path.join(main, 'data', 'a.bin'), 'x');
    await save(['data'], null);
    await expect(run()).resolves.toMatchObject({ state: 'failed', summary: expect.stringContaining('Copying took longer than') }); expect(existsSync(path.join(tree, 'data'))).toBe(false);
  });
  it('runs the command through the system\'s shell, as typed, and names the steps as the person set them', () => {
    expect(shellCommand('npm run build && echo ok', 'linux')).toEqual({ file: '/bin/sh', args: ['-c', 'npm run build && echo ok'], verbatim: false });
    expect(shellCommand('npm run build', 'win32')).toMatchObject({ args: ['/d', '/s', '/c', '"npm run build"'], verbatim: true });
    expect(projectSetupText({ copy: ['.env', 'config/local.json'], command: 'npm run build' })).toBe('copy .env, config/local.json from the main folder, then run npm run build');
    expect(projectSetupText({ copy: [], command: null })).toBe('');
  });
});
