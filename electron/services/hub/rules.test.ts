import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RulesService, replaceRules } from './rules';
import { hubRequestSchema } from './service';
import { backupFolder, ORIGINAL_NOTE } from './file-backups';
import { canSymlink } from './symlink.fixture';
import { allowed } from '../workbench/backups';
import { CoachingService } from '../coaching/service';
const roots: string[] = [];
/** The native spelling, as the service resolves folders: a temp folder reached by a short name (RUNNER~1) is expanded. */
const setup = () => { const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-rules-'))); roots.push(root); const project = path.join(root, 'project'); fs.mkdirSync(project); return { root, project, rules: new RulesService(root) }; };
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true }); });
describe('one shared rules source for both engine instructions', () => {
  it('preserves existing instructions and memory, updates only its section, and survives restart', () => {
    const { root, project, rules } = setup(); const old = '# Existing\r\nKeep this convention.\r\n<!-- coding-hub-memory:start -->\r\nHandoff instruction\r\n<!-- coding-hub-memory:end -->\r\n'; fs.writeFileSync(path.join(project, 'CLAUDE.md'), old); fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Codex instructions\n');
    const initial = rules.read([project]); const saved = rules.save('Run relevant tests.\nPreserve Unicode: 🧪', initial.revision, initial.targets); expect(saved.targets[0].applied).toBe(true); const claude = fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8'); const codex = fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'); expect(claude.startsWith(old)).toBe(true); expect(codex.startsWith('# Codex instructions\n')).toBe(true); /* The block takes each file's own line ending. */ expect(claude).toContain('Run relevant tests.\r\nPreserve Unicode: 🧪'); expect(claude.replace(/\r\n/g, '')).not.toContain('\n'); expect(codex).toContain('Run relevant tests.\nPreserve Unicode: 🧪'); expect(fs.readdirSync(project).some((f) => f.includes('backup'))).toBe(false); expect(fs.readdirSync(backupFolder(path.join(project, 'CLAUDE.md'))).length).toBeGreaterThan(1);
    const changed = rules.save('New shared instructions', saved.revision, saved.targets); for (const file of ['CLAUDE.md', 'AGENTS.md']) { const text = fs.readFileSync(path.join(project, file), 'utf8'); expect(text.match(/coding-hub-rules:start/g)).toHaveLength(1); expect(text).not.toContain('Run relevant tests.'); expect(text).toContain('New shared instructions'); } expect(new RulesService(root).read([project]).content).toBe(changed.content);
  });
  it('blocks launches in unconfigured or externally changed projects and allows both after apply', () => {
    const { project, root, rules } = setup(); const initial = rules.read([]); rules.save('Test every meaningful change.', initial.revision, []); expect(() => rules.verifyLaunch(project)).toThrow('Apply'); const current = rules.read([project]); rules.save(current.content, current.revision, current.targets); expect(() => rules.verifyLaunch(project)).not.toThrow(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Replaced by editor\n'); expect(() => rules.verifyLaunch(project)).toThrow('Apply'); const second = path.join(root, 'second'); fs.mkdirSync(second); expect(() => rules.verifyLaunch(second)).toThrow('Apply');
  });
  it('rejects stale project files or a stale saved-rule revision without modifying either engine', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); fs.writeFileSync(path.join(project, 'AGENTS.md'), '# New external convention\n'); expect(() => rules.save('Draft', initial.revision, initial.targets)).toThrow('changed'); expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false); const fresh = rules.read([project]); rules.save('First version', fresh.revision, fresh.targets); expect(() => rules.save('Stale version', fresh.revision, [])).toThrow('changed'); expect(rules.read([]).content).toBe('First version');
  });
  it('rules cleared on another computer block launches until their removal is applied here', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); const saved = rules.save('Shared instructions', initial.revision, initial.targets);
    rules.adopt(''); expect(rules.content()).toBe('');
    expect(() => rules.verifyLaunch(project)).toThrow('Shared rules were cleared');
    const current = rules.read([project]); expect(current.targets[0].applied).toBe(false); rules.save('', current.revision, current.targets);
    expect(() => rules.verifyLaunch(project)).not.toThrow(); expect(saved.targets[0].applied).toBe(true);
  });
  it('clearing rules removes only managed sections and releases launch requirements', () => {
    const { project, rules } = setup(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Original\n'); const initial = rules.read([project]); const saved = rules.save('Temporary shared instructions', initial.revision, initial.targets); rules.save('', saved.revision, saved.targets); expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toBe('# Original\n'); /* AGENTS.md held only the rules Trace added: it is gone, not left with a stray line. */ expect(fs.existsSync(path.join(project, 'AGENTS.md'))).toBe(false); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('rolls back earlier file changes if a later write is locked', () => {
    const { project, rules } = setup(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Original\n'); const initial = rules.read([project]); const rename = fs.renameSync; let failed = false; vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (String(to).endsWith('AGENTS.md') && !failed) { failed = true; throw new Error('Fixture file lock'); } rename(from, to); }); expect(() => rules.save('New rules', initial.revision, initial.targets)).toThrow('restored'); expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toBe('# Original\n'); expect(fs.existsSync(path.join(project, 'AGENTS.md'))).toBe(false); expect(rules.read([]).content).toBe('');
  });
  it.skipIf(!canSymlink)('refuses instruction files reached through symbolic links', () => {
    const { project, root, rules } = setup(); fs.symlinkSync(path.join(root, 'other.md'), path.join(project, 'CLAUDE.md')); expect(rules.read([project]).targets[0].error).toContain('symbolic');
  });
  it('preserves malformed state and refuses broken markers and invalid payloads', () => {
    const { root, rules } = setup(); expect(() => replaceRules('<!-- coding-hub-rules:start -->broken', 'Rules')).toThrow('incomplete'); expect(() => replaceRules('', '<!-- coding-hub-rules:end -->')).toThrow('reserved'); fs.writeFileSync(path.join(root, 'shared-rules.json'), '{broken'); expect(() => rules.read([])).toThrow('preserved'); expect(fs.readFileSync(path.join(root, 'shared-rules.json'), 'utf8')).toBe('{broken'); expect(hubRequestSchema.safeParse({ action: 'rules-save', content: 'x'.repeat(60001), revision: '0'.repeat(64), targets: [] }).success).toBe(false); expect(hubRequestSchema.safeParse({ action: 'rules-read', directories: [], executable: 'arbitrary' }).success).toBe(false);
  });
  it('applies the identical revision to multiple repositories without alias duplication', () => {
    const { root, project, rules } = setup(); const second = path.join(root, 'second'); fs.mkdirSync(second); const initial = rules.read([project, second]); const saved = rules.save('Use the same conventions.', initial.revision, initial.targets); expect(saved.targets.every((t) => t.applied)).toBe(true); expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toBe(fs.readFileSync(path.join(second, 'CLAUDE.md'), 'utf8')); expect(() => rules.save('Duplicate', saved.revision, [saved.targets[0], saved.targets[0]])).toThrow('once');
  });
});
describe('shared rules regressions', () => {
  it('Save and apply leaves a file that holds the current rules with CRLF line endings as it is', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); rules.save('Line one\nLine two', initial.revision, initial.targets);
    const target = path.join(project, 'AGENTS.md'); const crlf = fs.readFileSync(target, 'utf8').replace(/\n/g, '\r\n'); fs.writeFileSync(target, crlf);
    const again = rules.read([project]); rules.save('Line one\nLine two', again.revision, again.targets);
    expect(fs.readFileSync(target, 'utf8')).toBe(crlf);
  });
  it('accepts instruction files checked out with CRLF line endings', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); rules.save('Line one\nLine two', initial.revision, initial.targets);
    for (const file of ['CLAUDE.md', 'AGENTS.md']) { const target = path.join(project, file); fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace(/\n/g, '\r\n')); }
    expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it.skipIf(!canSymlink)('returns one target for different spellings of the same project', () => {
    const { root, project, rules } = setup(); const alias = path.join(root, 'alias'); fs.symlinkSync(project, alias);
    const initial = rules.read([alias, project]); expect(initial.targets).toHaveLength(1);
    expect(() => rules.save('Shared', initial.revision, initial.targets)).not.toThrow();
  });
  it('drops deleted folders and does not count prepared coaching folders toward the project limit', () => {
    const { root, project, rules } = setup(); let state = rules.read([]);
    for (let index = 0; index < 100; index++) { const folder = path.join(root, 'coaching', `report-${index}`); fs.mkdirSync(folder, { recursive: true }); state = rules.read([folder]); state = rules.save(state.content, state.revision, state.targets); }
    const gone = path.join(root, 'coaching', 'report-0'); fs.rmSync(gone, { recursive: true });
    state = rules.read([project]); state = rules.save(state.content, state.revision, state.targets);
    expect(state.directories).toContain(project); expect(state.directories).not.toContain(gone);
    // 100 rule saves take about 2 s alone; with the whole suite running they passed vitest's default 5 s and failed.
  }, 30_000);
  it('keeps user projects registered while their folder is temporarily unreachable', () => {
    const { root, project, rules } = setup(); let state = rules.read([project]); state = rules.save('Shared', state.revision, state.targets);
    const away = project + '-offline'; fs.renameSync(project, away);
    const other = path.join(root, 'other'); fs.mkdirSync(other); state = rules.read([other]); state = rules.save(state.content, state.revision, state.targets);
    fs.renameSync(away, project); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('forgets a registered project only once its folder is gone, and touches no project file', () => {
    const { root, project, rules } = setup(); const other = path.join(root, 'other'); fs.mkdirSync(other);
    let state = rules.read([project, other]); state = rules.save('Shared', state.revision, state.targets);
    const claude = fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8');
    expect(() => rules.forget(project)).toThrow(expect.objectContaining({ code: 'RULES_PRESENT' }));
    fs.rmSync(project, { recursive: true }); expect(rules.read(state.directories).targets.find((target) => target.directory === project)?.error).toMatch(/missing/);
    expect(hubRequestSchema.parse({ action: 'rules-forget', directory: project })).toEqual({ action: 'rules-forget', directory: project });
    rules.forget(project.toUpperCase() === project || process.platform === 'linux' ? project : project.toUpperCase());
    const after = rules.read([]); expect(after.directories).toEqual([other]); expect(after.content).toBe('Shared');
    expect(fs.readFileSync(path.join(other, 'CLAUDE.md'), 'utf8')).toBe(claude); expect(() => rules.verifyLaunch(other)).not.toThrow();
    expect(() => rules.forget(project)).toThrow(expect.objectContaining({ code: 'RULES_UNKNOWN' }));
    expect(() => rules.forget('relative')).toThrow(expect.objectContaining({ code: 'RULES_DIRECTORY' }));
  });
  /** A registry that names `directory`, written as an older Trace (or another computer's sync) leaves it. */
  const registered = (root: string, directory: string) => { const file = path.join(root, 'shared-rules.json'); fs.writeFileSync(file, JSON.stringify({ version: 1, content: 'Shared', directories: [directory] })); return fs.readFileSync(file, 'utf8'); };
  it.runIf(process.platform === 'win32')('keeps a project on a drive letter that is not connected', () => {
    const { root, rules } = setup(); const letter = 'ZYXWVUTSRQPONMLKJIHGFED'.split('').find((item) => !fs.existsSync(`${item}:\\`));
    if (!letter) return; const directory = `${letter}:\\work\\project`; const before = registered(root, directory);
    expect(() => rules.forget(directory)).toThrow(expect.objectContaining({ code: 'RULES_OFFLINE' }));
    expect(fs.readFileSync(path.join(root, 'shared-rules.json'), 'utf8')).toBe(before);
  });
  it('keeps a project on a Mac disk that is not mounted', () => {
    const { root, rules } = setup(); const directory = `/Volumes/trace-absent-${process.pid}/project`; const before = registered(root, directory);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!; Object.defineProperty(process, 'platform', { value: 'darwin' });
    try { expect(() => rules.forget(directory)).toThrow(expect.objectContaining({ code: 'RULES_OFFLINE' })); }
    finally { Object.defineProperty(process, 'platform', platform); }
    expect(fs.readFileSync(path.join(root, 'shared-rules.json'), 'utf8')).toBe(before);
  });
  it('does not create empty instruction files when saving empty rules', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); rules.save('', initial.revision, initial.targets);
    expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false); expect(fs.existsSync(path.join(project, 'AGENTS.md'))).toBe(false);
  });
});

it('removing the rules gives back the file as it was before they were added', () => {
  const NL = String.fromCharCode(10);
  for (const original of ['# Original' + NL, '# Original', '']) {
    const withRules = replaceRules(original, 'Shared rules');
    expect(replaceRules(withRules, '')).toBe(original.endsWith(NL) || !original ? original : original + NL);
  }
});
it('writes the block with a CRLF file’s own line ending and removes it without a stray blank line', () => {
  const withRules = replaceRules('# Original\r\nKeep this.\r\n', 'Line one\nLine two');
  expect(withRules.replace(/\r\n/g, '')).not.toContain('\n'); expect(withRules).toContain('Line one\r\nLine two');
  expect(replaceRules(withRules, '')).toBe('# Original\r\nKeep this.\r\n');
  // A block an older Trace wrote with bare line breaks into a CRLF file comes out cleanly too, and is rewritten in CRLF.
  const older = '# Original\r\n\n<!-- coding-hub-rules:start -->\n## Shared rules for Claude Code and Codex\n\nOld\n<!-- coding-hub-rules:end -->\n';
  expect(replaceRules(older, '')).toBe('# Original\r\n'); expect(replaceRules(older, 'New').replace(/\r\n/g, '')).not.toContain('\n');
  expect(replaceRules('# Plain\n', 'Rules')).not.toContain('\r');
  // Older versions put two bare line breaks in front of the block when the file had no final one: both take the file's ending.
  const unterminated = '# A\r\nlast\n\n<!-- coding-hub-rules:start -->\n## Shared rules for Claude Code and Codex\n\nOld\n<!-- coding-hub-rules:end -->\n';
  expect(replaceRules(unterminated, 'New')).toBe('# A\r\nlast\r\n\r\n<!-- coding-hub-rules:start -->\r\n## Shared rules for Claude Code and Codex\r\n\r\nNew\r\n<!-- coding-hub-rules:end -->\r\n');
});
it.runIf(process.platform === 'win32')('a project applied under a differently cased path still starts with the canonical spelling', () => {
  const { project, rules } = setup(); const typed = project.toLowerCase(); expect(typed).not.toBe(project);
  const initial = rules.read([typed]); rules.save('Shared', initial.revision, initial.targets);
  expect(() => rules.verifyLaunch(fs.realpathSync.native(project))).not.toThrow();
  expect(rules.read([]).directories).toEqual([fs.realpathSync.native(project)]);
});
it('does not keep deleted task worktrees registered or count them toward the project limit', () => {
  const { root, project, rules } = setup(); let state = rules.read([]);
  const trees = [0, 1].map((index) => { const folder = path.join(root, 'worktrees', `tree-${index}`); fs.mkdirSync(folder, { recursive: true }); state = rules.read([folder]); state = rules.save('Shared', state.revision, state.targets); return state.directories.at(-1)!; });
  fs.rmSync(path.join(root, 'worktrees', 'tree-0'), { recursive: true });
  state = rules.read([project]); state = rules.save(state.content, state.revision, state.targets);
  expect(state.directories).not.toContain(trees[0]); expect(state.directories).toContain(trees[1]); expect(state.directories).toHaveLength(2);
});
describe('applying shared rules by themselves as a channel starts (launchRules)', () => {
  /** Rules saved with no project selected, as when they were written or synced here but never applied to `project`. */
  const unapplied = (content = 'Shared instructions') => { const made = setup(); made.rules.save(content, made.rules.read([]).revision, []); return made; };
  const files = (project: string) => ['CLAUDE.md', 'AGENTS.md'].map((name) => { const file = path.join(project, name); return fs.existsSync(file) ? fs.statSync(file).isFile() ? fs.readFileSync(file) : 'folder' : null; });
  /** The start is refused as verifyLaunch refuses it, and neither instruction file changed. */
  const refusedAsToday = (rules: RulesService, project: string) => {
    const before = files(project); let today: unknown; try { rules.verifyLaunch(project); } catch (e) { today = e; }
    expect(today).toMatchObject({ code: 'RULES_NOT_APPLIED' });
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED', message: (today as Error).message }));
    expect(files(project)).toEqual(before);
  };
  it('applies the saved rules to the folder, keeps its own instructions and a backup, and then starts', () => {
    const { project, rules } = unapplied(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Mine\n');
    expect(rules.launchRules(project, true)).toBe('applied');
    expect(() => rules.verifyLaunch(project)).not.toThrow();
    for (const name of ['CLAUDE.md', 'AGENTS.md']) expect(fs.readFileSync(path.join(project, name), 'utf8')).toContain('Shared instructions');
    expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8').startsWith('# Mine\n')).toBe(true);
    expect(fs.readdirSync(backupFolder(path.join(project, 'CLAUDE.md'))).length).toBeGreaterThan(0);
    expect(rules.read([]).directories).toEqual([project]);
    // Applied already: nothing is written again.
    const after = files(project); expect(rules.launchRules(project, true)).toBeNull(); expect(files(project)).toEqual(after);
  });
  it('takes out an old block once the rules were cleared, as applying the removal would', () => {
    const { project, rules } = setup(); fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Codex\n');
    const initial = rules.read([project]); rules.save('Old rules', initial.revision, initial.targets); rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' }); rules.adopt('');
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING' }));
    rules.approve(rules.read([]).revision); expect(rules.launchRules(project, true)).toBe('removed');
    expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toBe('# Codex\n'); expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false);
    expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('with the setting off, refuses the start exactly as before and writes nothing', () => {
    const { project, rules } = unapplied(); const before = rules.read([]);
    expect(() => rules.launchRules(project, false)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
    expect(files(project)).toEqual([null, null]); expect(rules.read([]).revision).toBe(before.revision);
    // Nothing to apply: the start goes ahead either way.
    const { project: other, rules: empty } = setup(); expect(empty.launchRules(other, false)).toBeNull();
  });
  it('keeps the error where Save and apply would refuse: broken or doubled sections, unreadable, irregular or oversized files, a missing folder', () => {
    const { root, project, rules } = unapplied(); const claude = path.join(project, 'CLAUDE.md');
    fs.writeFileSync(claude, '# Mine\n<!-- coding-hub-rules:start -->\nhalf a block\n'); refusedAsToday(rules, project);
    const block = '<!-- coding-hub-rules:start -->\nold\n<!-- coding-hub-rules:end -->\n'; fs.writeFileSync(claude, block + block); refusedAsToday(rules, project);
    fs.writeFileSync(claude, Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a])); refusedAsToday(rules, project);
    fs.writeFileSync(claude, 'x'.repeat(1024 * 1024 + 1)); refusedAsToday(rules, project);
    // Under 1 MiB now, over it with the rules added.
    fs.writeFileSync(claude, 'x'.repeat(1024 * 1024 - 10)); refusedAsToday(rules, project);
    fs.rmSync(claude); fs.mkdirSync(claude); refusedAsToday(rules, project); fs.rmdirSync(claude);
    const missing = path.join(root, 'missing'); expect(() => rules.launchRules(missing, true)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' })); expect(fs.existsSync(missing)).toBe(false);
    expect(files(project)).toEqual([null, null]); expect(rules.read([]).directories).toEqual([]);
    // Several 1 MiB instruction files, each read at every check: about 3 s alone, more with the whole suite running.
  }, 30_000);
  it('keeps the error when cleared rules leave a broken section behind', () => {
    const { project, rules } = setup(); const initial = rules.read([project]); rules.save('Old rules', initial.revision, initial.targets); rules.adopt(''); rules.approve(rules.read([]).revision);
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Mine\n<!-- coding-hub-rules:end -->\n'); refusedAsToday(rules, project);
    expect(() => rules.verifyLaunch(project)).toThrow('Shared rules were cleared');
  });
  it.skipIf(!canSymlink)('keeps the error for an instruction file reached through a symbolic link', () => {
    const { root, project, rules } = unapplied(); fs.writeFileSync(path.join(root, 'other.md'), '# Elsewhere\n'); fs.symlinkSync(path.join(root, 'other.md'), path.join(project, 'CLAUDE.md'));
    refusedAsToday(rules, project); expect(fs.readFileSync(path.join(root, 'other.md'), 'utf8')).toBe('# Elsewhere\n');
  });
  it('keeps the error when the registry of projects is full', () => {
    const { root, project, rules } = setup();
    fs.writeFileSync(path.join(root, 'shared-rules.json'), JSON.stringify({ version: 1, content: 'Shared', directories: Array.from({ length: 100 }, (_, index) => path.join(root, `elsewhere-${index}`)) }));
    refusedAsToday(rules, project);
  });
  /** The block as Trace writes it, with CRLF line endings, as a Git for Windows checkout (core.autocrlf) gives it. */
  const crlfBlock = (content: string) => `<!-- coding-hub-rules:start -->\r\n## Shared rules for Claude Code and Codex\r\n\r\n${content}\r\n<!-- coding-hub-rules:end -->\r\n`;
  it('registers a folder whose files hold the current rules already, writing nothing and telling nothing', () => {
    const { project, rules } = unapplied(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Mine\r\n\r\n' + crlfBlock('Shared instructions')); fs.writeFileSync(path.join(project, 'AGENTS.md'), crlfBlock('Shared instructions'));
    const before = files(project);
    // Not registered: today's check refuses it, and so does a start with the setting off.
    expect(() => rules.verifyLaunch(project)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
    expect(() => rules.launchRules(project, false)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
    expect(rules.launchRules(project, true)).toBeNull();
    expect(files(project)).toEqual(before); expect(fs.existsSync(backupFolder(path.join(project, 'AGENTS.md')))).toBe(false);
    expect(rules.read([]).directories).toEqual([project]); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('writes only the file whose rules differ, and leaves a current one byte for byte', () => {
    const { project, rules } = unapplied(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), crlfBlock('Shared instructions')); fs.writeFileSync(path.join(project, 'AGENTS.md'), crlfBlock('Older instructions'));
    const [claude] = files(project);
    expect(rules.launchRules(project, true)).toBe('applied');
    expect(files(project)[0]).toEqual(claude); expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toContain('Shared instructions');
    expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).not.toContain('Older');
  });
  it('a current block on its own does not count as applied: a second, doubled block or another text still starts nothing', () => {
    const { project, rules } = unapplied(); fs.writeFileSync(path.join(project, 'CLAUDE.md'), crlfBlock('Shared instructions') + crlfBlock('Shared instructions')); fs.writeFileSync(path.join(project, 'AGENTS.md'), crlfBlock('Shared instructions'));
    refusedAsToday(rules, project);
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), crlfBlock('Shared instructions, edited')); expect(rules.launchRules(project, true)).toBe('applied');
    expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).not.toContain('edited');
  });
  it('writes once when two channels start in the same folder, and lets another writer win without overwriting it', () => {
    const { project, rules } = unapplied(); const backups = () => fs.existsSync(backupFolder(path.join(project, 'CLAUDE.md'))) ? fs.readdirSync(backupFolder(path.join(project, 'CLAUDE.md'))).filter((name) => name !== ORIGINAL_NOTE).length : 0;
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Mine\n');
    // Starts are handled one at a time on the host, and launchRules is synchronous: the second finds the rules there.
    expect([rules.launchRules(project, true), rules.launchRules(project, true)]).toEqual(['applied', null]); expect(backups()).toBe(1);
    // Another Trace process applies them between this one's look and its save: save's hash check refuses, and the start goes on.
    const { project: second, rules: here } = unapplied(); const other = new RulesService(path.dirname(second));
    const save = here.save.bind(here); vi.spyOn(here, 'save').mockImplementation((...args) => { const seen = other.read([second]); other.save(seen.content, seen.revision, seen.targets); return save(...args); });
    expect(here.launchRules(second, true)).toBeNull(); expect(() => here.verifyLaunch(second)).not.toThrow();
    expect(fs.readFileSync(path.join(second, 'CLAUDE.md'), 'utf8').match(/coding-hub-rules:start/g)).toHaveLength(1);
  });
});

describe('shared rules synced from another computer wait for approval (adopt, approve)', () => {
  const LAPTOP = { name: 'Laptop', at: '2026-12-10T10:00:00.000Z' };
  /** A project with the rules applied, then newer rules synced from Laptop. */
  const synced = () => { const made = setup(); fs.writeFileSync(path.join(made.project, 'CLAUDE.md'), '# Mine\n'); const initial = made.rules.read([made.project]); made.rules.save('Old rules', initial.revision, initial.targets); made.rules.syncedFrom = () => LAPTOP; made.rules.adopt('New rules'); return made; };
  const files = (project: string) => ['CLAUDE.md', 'AGENTS.md'].map((name) => fs.readFileSync(path.join(project, name), 'utf8'));
  it('refuses a start without writing, naming the computer and the button, until the person uses the new rules', () => {
    const { project, rules } = synced(); const before = files(project);
    expect(rules.read([]).pending).toEqual({ from: 'Laptop', at: LAPTOP.at });
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING', message: expect.stringMatching(/arrived from Laptop.*Use the new rules/) }));
    // The old rules are not used instead, and with the setting off the start is refused as before.
    expect(() => rules.verifyLaunch(project)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
    expect(() => rules.launchRules(project, false)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
    expect(files(project)).toEqual(before);
    // Other automatic saves leave them waiting too; only the person's own save or approval ends it.
    const state = rules.read([]); rules.save(state.content, state.revision, []); expect(rules.read([]).pending).toBeDefined();
    expect(() => rules.approve('0'.repeat(64))).toThrow(expect.objectContaining({ code: 'RULES_CHANGED' }));
    expect(rules.approve(rules.read([]).revision).pending).toBeUndefined();
    expect(rules.launchRules(project, true)).toBe('applied'); for (const text of files(project)) expect(text).toContain('New rules');
  });
  it('Save and apply on the Shared rules page approves them as well', () => {
    const { project, rules } = synced(); const state = rules.read([project]);
    rules.save(state.content, state.revision, state.targets, true); expect(rules.read([]).pending).toBeUndefined(); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('rules changed on this computer apply at once, whatever waited before', () => {
    const { project, rules } = synced(); const state = rules.read([]);
    rules.save('Mine now', state.revision, []); expect(rules.read([]).pending).toBeUndefined();
    expect(rules.launchRules(project, true)).toBe('applied'); for (const text of files(project)) expect(text).toContain('Mine now');
  });
  it('an approval record that cannot be read counts as none (waiting), and one click on Use the new rules mends it', () => {
    const { root, project, rules } = setup(); let state = rules.read([project]); state = rules.save('Only mine', state.revision, state.targets);
    fs.writeFileSync(path.join(root, 'shared-rules-approved.json'), '{ broken');
    expect(rules.read([]).pending).toEqual({ at: '' });
    const fresh = path.join(root, 'fresh'); fs.mkdirSync(fresh); expect(() => rules.launchRules(fresh, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING', message: expect.stringMatching(/^New shared rules are waiting for you on this computer/) }));
    rules.approve(rules.read([]).revision); expect(rules.read([]).pending).toBeUndefined(); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('device sync that cannot say where the text came from counts as synced', () => {
    const { root, rules } = setup(); rules.save('Mine', rules.read([]).revision, []); fs.rmSync(path.join(root, 'shared-rules-approved.json'));
    rules.syncedFrom = () => { throw new Error('device-sync.json could not be read'); };
    expect(rules.read([]).pending).toEqual({ at: '' });
  });
  it('an approval that cannot be recorded says so in words a person can act on, and a later try works', () => {
    const { rules } = synced(); const replace = fs.renameSync; let fail = true;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (fail && String(to).endsWith('shared-rules-approved.json')) throw new Error('Fixture lock'); replace(from, to); });
    expect(() => rules.approve(rules.read([]).revision)).toThrow(expect.objectContaining({ code: 'RULES_APPROVE', message: expect.stringContaining('choose Use the new rules again') }));
    expect(rules.read([]).pending).toBeDefined();
    fail = false; expect(rules.approve(rules.read([]).revision).pending).toBeUndefined();
  });
  it('a save whose files were written but whose approval could not be recorded says that the rules were saved', () => {
    const { project, rules } = synced(); const replace = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (String(to).endsWith('shared-rules-approved.json')) throw new Error('Fixture lock'); replace(from, to); });
    const state = rules.read([project]);
    expect(() => rules.save(state.content, state.revision, state.targets, true)).toThrow(expect.objectContaining({ code: 'RULES_APPROVE', message: expect.stringContaining('Your rules were saved') }));
    for (const text of files(project)) expect(text).toContain('New rules');
  });
  it('a local edit whose approval could not be recorded waits without naming the computer the older rules came from', () => {
    const { project, rules } = synced(); const replace = fs.renameSync; let fail = true;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (fail && String(to).endsWith('shared-rules-approved.json')) throw new Error('Fixture lock'); replace(from, to); });
    const state = rules.read([]); expect(() => rules.save('Edited here', state.revision, [])).toThrow(expect.objectContaining({ code: 'RULES_APPROVE' }));
    expect(rules.read([]).pending).toEqual({ at: '' });
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING', message: expect.not.stringContaining('Laptop') }));
    fail = false; rules.approve(rules.read([]).revision); expect(rules.launchRules(project, true)).toBe('applied');
  });
});
describe('installs from before the approval record (update)', () => {
  /** Rules saved as an older Trace leaves them: shared-rules.json without shared-rules-approved.json. */
  const older = (content: string) => { const made = setup(); fs.writeFileSync(path.join(made.root, 'shared-rules.json'), JSON.stringify({ version: 1, content, directories: [] })); return made; };
  it('treats the text as approved when it was made on this computer, and then waits for the next synced text', () => {
    const { project, rules } = older('Made here'); expect(rules.read([]).pending).toBeUndefined();
    expect(rules.launchRules(project, true)).toBe('applied');
    rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' }); rules.adopt('From the laptop');
    expect(rules.read([]).pending?.from).toBe('Laptop'); expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING' }));
  });
  it('keeps synced text that was never applied waiting (device sync names the computer), with nothing written', () => {
    const { project, rules } = older('From the laptop'); rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' });
    expect(rules.read([]).pending).toEqual({ from: 'Laptop', at: '2026-12-10T10:00:00.000Z' });
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING' })); expect(fs.existsSync(path.join(project, 'CLAUDE.md'))).toBe(false);
  });
  it('synced text that a registered project already holds was applied by hand: approved, and recorded', () => {
    const { root, project, rules } = setup(); let state = rules.read([project]); state = rules.save('Applied by hand', state.revision, state.targets);
    fs.rmSync(path.join(root, 'shared-rules-approved.json')); rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' });
    expect(rules.read([]).pending).toBeUndefined(); expect(fs.existsSync(path.join(root, 'shared-rules-approved.json'))).toBe(true);
    // A project with other text, or only one of its two files, does not count.
    const other = setup(); let next = other.rules.read([other.project]); next = other.rules.save('Applied by hand', next.revision, next.targets);
    fs.writeFileSync(path.join(other.project, 'AGENTS.md'), '# Codex\n'); fs.rmSync(path.join(other.root, 'shared-rules-approved.json')); other.rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' });
    expect(other.rules.read([]).pending?.from).toBe('Laptop');
  });
  it('a failed record of the older text stops adopt before the text changes; the next sync tries again', () => {
    const { root, rules } = older('Made here'); const replace = fs.renameSync; let fail = true;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (fail && String(to).endsWith('shared-rules-approved.json')) throw new Error('Fixture lock'); replace(from, to); });
    expect(() => rules.adopt('From the laptop')).toThrow(); expect(rules.content()).toBe('Made here'); expect(fs.existsSync(path.join(root, 'shared-rules-approved.json'))).toBe(false);
    fail = false; rules.adopt('From the laptop'); rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' });
    expect(rules.content()).toBe('From the laptop'); expect(rules.read([]).pending?.from).toBe('Laptop');
  });
  it('a backup restore brings the approval record with the rules', () => {
    expect(allowed('shared-rules-approved.json', false)).toBe(true); expect(allowed('shared-rules.json', false)).toBe(true);
  });
});
describe('Trace\'s own automatic saves leave synced rules waiting', () => {
  it('a prepared coaching folder gets no rules while they wait, and its start says so', () => {
    const { root, rules } = setup(); rules.save('Old', rules.read([]).revision, []); rules.syncedFrom = () => ({ name: 'Laptop', at: '2026-12-10T10:00:00.000Z' }); rules.adopt('New');
    const coaching = new CoachingService(root, rules); const prepared = coaching.execute({ action: 'prepare', report: 'Report' }) as { directory: string };
    expect(fs.existsSync(path.join(prepared.directory, 'CLAUDE.md'))).toBe(false);
    expect(() => rules.launchRules(prepared.directory, true)).toThrow(expect.objectContaining({ code: 'RULES_PENDING' }));
  });
});
describe('starts that apply the rules, and the rest of Trace', () => {
  it('a folder registered by a start does not invalidate a draft of the rules text', () => {
    const { root, project, rules } = setup(); let state = rules.read([]); state = rules.save('Shared', state.revision, []);
    const draft = rules.read([]); expect(rules.launchRules(project, true)).toBe('applied');
    const other = path.join(root, 'other'); fs.mkdirSync(other); const target = rules.read([other]).targets[0];
    const saved = rules.save('Edited in the panel', draft.revision, [target], true);
    expect(saved.directories.sort()).toEqual([other, project].sort());
    // A change of the text itself still does.
    expect(() => rules.save('Stale draft', draft.revision, [])).toThrow(expect.objectContaining({ code: 'RULES_CHANGED' }));
  });
  it('a write that fails rolls back and refuses the start as before, and a retry keeps one backup, not one per try', () => {
    const { project, rules } = setup(); rules.save('Shared', rules.read([]).revision, []); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Original\n');
    const rename = fs.renameSync; vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (String(to).endsWith('AGENTS.md')) throw new Error('Fixture file lock'); rename(from, to); });
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
      expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toBe('# Original\n'); expect(fs.existsSync(path.join(project, 'AGENTS.md'))).toBe(false);
    }
    expect(fs.readdirSync(backupFolder(path.join(project, 'CLAUDE.md'))).filter((name) => name !== ORIGINAL_NOTE)).toHaveLength(1);
    expect(rules.read([]).directories).toEqual([]);
  });
  it('a rollback that fails is told as it is (RULES_RESTORE)', () => {
    const { project, rules } = setup(); rules.save('Shared', rules.read([]).revision, []); fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Original\n');
    const rename = fs.renameSync; let claude = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (String(to).endsWith('AGENTS.md')) throw new Error('Fixture file lock'); if (String(to).endsWith('CLAUDE.md') && ++claude > 1) throw new Error('Fixture restore lock'); rename(from, to); });
    expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_RESTORE' }));
  });
  it.skipIf(process.platform !== 'win32' && process.getuid?.() === 0)('keeps the error for an instruction file it is not allowed to read', () => {
    const { project, rules } = setup(); rules.save('Shared', rules.read([]).revision, []); const claude = path.join(project, 'CLAUDE.md'); fs.writeFileSync(claude, '# Private\n');
    const user = process.env.USERNAME ?? os.userInfo().username;
    const lock = () => process.platform === 'win32' ? execFileSync('icacls', [claude, '/deny', `${user}:(R)`], { stdio: 'ignore' }) : fs.chmodSync(claude, 0);
    const unlock = () => process.platform === 'win32' ? execFileSync('icacls', [claude, '/remove:d', user], { stdio: 'ignore' }) : fs.chmodSync(claude, 0o600);
    lock();
    try {
      let readable = true; try { fs.readFileSync(claude); } catch { readable = false; }
      if (readable) return; // An account that reads it anyway (an administrator's override) cannot show this.
      expect(() => rules.launchRules(project, true)).toThrow(expect.objectContaining({ code: 'RULES_NOT_APPLIED' }));
      expect(fs.existsSync(path.join(project, 'AGENTS.md'))).toBe(false);
    } finally { unlock(); }
    expect(fs.readFileSync(claude, 'utf8')).toBe('# Private\n');
  });
});
describe('Claude Code gets the shared rules once', () => {
  const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const blocks = (file: string) => read(file)?.match(/coding-hub-rules:start/g)?.length ?? 0;
  it('a CLAUDE.md that imports AGENTS.md gets no block of its own, and channels start', () => {
    const { project, rules } = setup(); const claude = path.join(project, 'CLAUDE.md'); fs.writeFileSync(claude, '@AGENTS.md\r\n\r\n# Mine\r\n');
    const initial = rules.read([project]); const saved = rules.save('Shared instructions', initial.revision, initial.targets, true);
    expect(saved.targets[0].applied).toBe(true); expect(read(claude)).toBe('@AGENTS.md\r\n\r\n# Mine\r\n'); expect(blocks(path.join(project, 'AGENTS.md'))).toBe(1);
    expect(() => rules.verifyLaunch(project)).not.toThrow(); expect(rules.launchRules(project, true)).toBeNull();
    // A mention in a sentence is not an import, and neither is one inside the rules themselves.
    fs.writeFileSync(claude, 'See @AGENTS.md for more.\n'); expect(() => rules.verifyLaunch(project)).toThrow('Apply');
    // Nor is one in a code block, which Claude Code does not import from.
    fs.writeFileSync(claude, '```md\r\n@AGENTS.md\r\n```\r\n'); expect(() => rules.verifyLaunch(project)).toThrow('Apply');
    const other = setup(); const again = other.rules.read([other.project]); other.rules.save('@AGENTS.md', again.revision, again.targets);
    expect(blocks(path.join(other.project, 'CLAUDE.md'))).toBe(1);
  });
  it('a block already there still starts channels and is left alone, until Save and apply on the Shared rules page takes it out', () => {
    const { project, rules } = setup(); const claude = path.join(project, 'CLAUDE.md'); fs.writeFileSync(claude, '@AGENTS.md\n');
    const initial = rules.read([project]); rules.save('Shared instructions', initial.revision, initial.targets);
    const block = read(path.join(project, 'AGENTS.md'))!; fs.writeFileSync(claude, '@AGENTS.md\n\n' + block);
    expect(() => rules.verifyLaunch(project)).not.toThrow(); expect(rules.launchRules(project, true)).toBeNull();
    const state = rules.read([project]); rules.save(state.content, state.revision, state.targets); expect(blocks(claude)).toBe(1);
    const page = rules.read([project]); rules.save(page.content, page.revision, page.targets, true);
    expect(read(claude)).toBe('@AGENTS.md\n'); expect(() => rules.verifyLaunch(project)).not.toThrow();
  });
  it('a project inside a folder whose CLAUDE.md gives the rules gets none in its CLAUDE.md, and gets them again once that folder loses them', () => {
    const { project, rules } = setup(); const inner = path.join(project, 'inner'); fs.mkdirSync(inner); fs.writeFileSync(path.join(inner, 'CLAUDE.md'), '# Inner\n');
    const initial = rules.read([inner, project]); const saved = rules.save('Shared instructions', initial.revision, initial.targets, true);
    expect(saved.targets.every((t) => t.applied)).toBe(true); expect(blocks(path.join(project, 'CLAUDE.md'))).toBe(1);
    expect(read(path.join(inner, 'CLAUDE.md'))).toBe('# Inner\n'); expect(blocks(path.join(inner, 'AGENTS.md'))).toBe(1);
    expect(() => rules.verifyLaunch(inner)).not.toThrow();
    // A new folder below needs no CLAUDE.md at all: none is created.
    const nested = path.join(inner, 'nested'); fs.mkdirSync(nested); expect(rules.launchRules(nested, true)).toBe('applied');
    expect(fs.existsSync(path.join(nested, 'CLAUDE.md'))).toBe(false); expect(blocks(path.join(nested, 'AGENTS.md'))).toBe(1);
    // The folder above gives them through its import of AGENTS.md just as well.
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '@AGENTS.md\n'); expect(() => rules.verifyLaunch(inner)).not.toThrow();
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# No rules here now\n'); expect(() => rules.verifyLaunch(inner)).toThrow('Apply');
    expect(rules.launchRules(inner, true)).toBe('applied'); expect(blocks(path.join(inner, 'CLAUDE.md'))).toBe(1);
  });
  it('an old block in a covered CLAUDE.md is taken out rather than replaced', () => {
    const { project, rules } = setup(); const claude = path.join(project, 'CLAUDE.md');
    fs.writeFileSync(claude, '@AGENTS.md\n\n<!-- coding-hub-rules:start -->\n## Shared rules for Claude Code and Codex\n\nOlder\n<!-- coding-hub-rules:end -->\n');
    rules.save('Shared instructions', rules.read([]).revision, []);
    expect(() => rules.verifyLaunch(project)).toThrow('Apply'); expect(rules.launchRules(project, true)).toBe('applied');
    expect(read(claude)).toBe('@AGENTS.md\n'); expect(blocks(path.join(project, 'AGENTS.md'))).toBe(1);
  });
  it('a CLAUDE.md that Git tracks keeps its block, brought up to date, on a start and on Save and apply', () => {
    const { project, rules } = setup(); const inner = path.join(project, 'inner'); fs.mkdirSync(inner); const claude = path.join(inner, 'CLAUDE.md'); const git = (...args: string[]) => execFileSync('git', args, { cwd: inner, stdio: 'ignore' });
    const block = (text: string) => replaceRules('', text); const page = (text: string) => { const now = rules.read([project, inner]); rules.save(text, now.revision, now.targets, true); };
    page('First'); expect(fs.existsSync(claude)).toBe(false);
    // The file holds the rules alone, so taking them out would delete it.
    fs.writeFileSync(claude, block('First')); git('init'); git('add', 'CLAUDE.md');
    page('First'); expect(read(claude)).toBe(block('First'));
    page('Second'); expect(read(claude)).toBe(block('Second')); expect(() => rules.verifyLaunch(inner)).not.toThrow();
    // A checkout of an older commit.
    fs.writeFileSync(claude, block('First')); expect(rules.launchRules(inner, true)).toBe('applied'); expect(read(claude)).toBe(block('Second'));
    // Its own import of AGENTS.md changes nothing about that, and one without a block is still given none.
    fs.writeFileSync(claude, '@AGENTS.md\n\n' + block('First')); page('Second'); expect(read(claude)).toBe('@AGENTS.md\n\n' + block('Second'));
    fs.writeFileSync(claude, '# Mine\n'); page('Second'); expect(read(claude)).toBe('# Mine\n');
    // Clearing the rules still takes them out everywhere.
    fs.writeFileSync(claude, '# Mine\n\n' + block('Second')); page(''); expect(read(claude)).toBe('# Mine\n');
  });
  it('an untracked CLAUDE.md in a repository loses its doubled block, and one Git cannot tell about keeps it', () => {
    const { project, rules } = setup(); const inner = path.join(project, 'inner'); fs.mkdirSync(inner); const claude = path.join(inner, 'CLAUDE.md');
    const page = () => { const now = rules.read([project, inner]); rules.save('Shared instructions', now.revision, now.targets, true); };
    page(); const block = replaceRules('# Mine\n', 'Shared instructions'); execFileSync('git', ['init'], { cwd: inner, stdio: 'ignore' });
    fs.writeFileSync(claude, block); page(); expect(read(claude)).toBe('# Mine\n');
    fs.writeFileSync(claude, block); fs.writeFileSync(path.join(inner, '.git', 'config'), '[broken'); page(); expect(read(claude)).toBe(block);
  });
});
