import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canSymlink } from '../hub/symlink.fixture';
import { ghAnswer, ghHooks, writeGhCheck } from './gh-check';

const roots: string[] = []; afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const RULES = ['Bash(gh pr view:*)', 'Bash(gh pr list:*)'];
const HERE = __dirname; const check = { command: 'x', args: [], folder: HERE };
const word = ghHooks(check, RULES).PreToolUse[0].hooks[0].args[0];
const ask = (command: unknown, more: Record<string, unknown> = {}, tool = 'Bash') => ghAnswer(word, JSON.stringify({ hook_event_name: 'PreToolUse', cwd: HERE, tool_name: tool, tool_input: { command, ...more } }));

describe('a routine’s gh commands in a Claude Code run on its own', () => {
  it('allows its own for the project’s repository, and says nothing of any other, which is then declined', () => {
    for (const command of ['gh pr view 12', 'gh pr view 12 --json title,body', "gh pr view 12 --json title -q '.title'", 'gh pr list --search review-requested:@me']) expect(JSON.parse(ask(command)), command).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
    for (const command of ['gh pr view 12 -R other/private', 'gh pr view 12 --repo=other/private', 'gh pr view https://github.com/o/r/pull/1', "gh pr list --search 'zz) OR (x'", 'gh pr list --json title -q env', 'gh pr view 12 --web', 'gh pr view 12 && git status', 'gh pr view $(cat x)', 'gh pr merge 12', 'gh api user', 'git push', 'npm audit', '', 7]) expect(ask(command), String(command)).toBe('');
    expect(ask('gh pr view 12', { run_in_background: true })).toBe(''); expect(ask('gh pr view 12', {}, 'PowerShell')).toBe('');
  });
  it('allows the repositories its routine watches too, and only those named as GitHub names one', () => {
    const watching = ghHooks(check, RULES, ['app/web', '../x', '-R']).PreToolUse[0].hooks[0].args[0]; const say = (command: string) => ghAnswer(watching, JSON.stringify({ cwd: HERE, tool_name: 'Bash', tool_input: { command } }));
    for (const command of ['gh pr view 12 -R app/web', 'gh pr view 12']) expect(JSON.parse(say(command)), command).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    for (const command of ['gh pr view 12 -R other/private', 'gh pr view 12 -R ../x', 'gh pr view 12 -R -R']) expect(say(command), command).toBe('');
  });
  it('allows them only in the run’s own folder, by whichever path, as gh reads the repository of the folder it runs in', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-check-')); roots.push(root); const own = path.join(root, 'run'); const inside = path.join(own, 'other'); const beside = path.join(root, 'run2'); for (const folder of [path.join(own, 'src'), path.join(inside, '.git'), beside]) fs.mkdirSync(folder, { recursive: true });
    const at = (cwd: unknown, folder: string = own, command = 'gh pr view 12') => ghAnswer(ghHooks({ ...check, folder }, RULES, ['app/web']).PreToolUse[0].hooks[0].args[0], JSON.stringify({ cwd, tool_name: 'Bash', tool_input: { command } })) !== '';
    // On a Mac the temporary folder is a link itself (/var is /private/var).
    for (const cwd of [own, own + path.sep, fs.realpathSync.native(own)]) expect(at(cwd), cwd).toBe(true); expect(at(own, fs.realpathSync.native(own)), 'given by its real path').toBe(true);
    for (const cwd of [inside, path.join(own, 'src'), beside, root, path.join(own, 'gone'), '', '.', null, undefined, 7]) { expect(at(cwd), String(cwd)).toBe(false); expect(at(cwd, own, 'gh pr view 12 -R app/web'), `${cwd}, named`).toBe(false); }
    for (const folder of ['', path.join(root, 'gone')]) expect(at(folder, folder), `no such run folder: ${folder}`).toBe(false); expect(at(undefined, undefined)).toBe(false);
    if (process.platform === 'win32') for (const cwd of [own.toUpperCase(), own.replace(/\\/g, '/')]) expect(at(cwd), cwd).toBe(true);
    if (canSymlink) { const link = path.join(root, 'link'); fs.symlinkSync(own, link); expect(at(link)).toBe(true); expect(at(own, link)).toBe(true); const away = path.join(own, 'away'); fs.symlinkSync(beside, away); expect(at(away), 'a link in it to another').toBe(false); }
  });
  it('allows nothing when it cannot read the request or its rules, and takes no rule but gh’s', () => {
    const line = JSON.stringify({ cwd: HERE, tool_name: 'Bash', tool_input: { command: 'gh pr view 12' } }); for (const [rules, input] of [[undefined, line], ['', line], ['%%', line], [word, ''], [word, '{"tool_name":'], [word, 'null'], [word, '{"tool_name":"Bash"}'], [word, JSON.stringify({ cwd: HERE, tool_name: 'Bash' })]] as const) expect(ghAnswer(rules, input)).toBe(''); for (const odd of [null, 7, [], {}, { folder: HERE }, { rules: RULES }, { rules: RULES, folder: 7 }, { rules: 'Bash(gh pr view:*)', folder: HERE }]) expect(ghAnswer(Buffer.from(JSON.stringify(odd)).toString('base64url'), line)).toBe('');
    const printing = ghHooks(check, [...RULES, 'Bash(sed -n:*)']).PreToolUse[0].hooks[0].args[0]; for (const rules of [word, printing]) expect(ghAnswer(rules, JSON.stringify({ tool_name: 'Bash', cwd: HERE, tool_input: { command: 'sed -n 5p package.json' } })), 'nor what a channel’s message may run').toBe('');
    const other = ghHooks(check, ['Bash(git push:*)', 'Write']).PreToolUse[0].hooks[0].args[0]; expect(ghAnswer(other, JSON.stringify({ cwd: HERE, tool_name: 'Bash', tool_input: { command: 'git push' } }))).toBe(''); expect(ghAnswer(other, JSON.stringify({ cwd: HERE, tool_name: 'Write', tool_input: {} }))).toBe('');
  });
  for (const name of ['gh check ', 'José 李 ']) it(`starts its script as plain Node with the rules and the request, from a folder such as “${name.trim()}”, on this system`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), name)); roots.push(root); const script = path.join(root, 'echo.js'); fs.writeFileSync(script, "let s='';process.stdin.on('data',(d)=>{s+=d}).on('end',()=>process.stdout.write(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE,process.argv[2],s])))");
    const written = writeGhCheck(path.join(root, 'bin'), process.execPath, script)!; const hook = ghHooks({ ...written, folder: HERE }, RULES).PreToolUse[0].hooks[0]; const ran = spawnSync(hook.command, hook.args, { input: '{"a":1}', encoding: 'utf8', timeout: 20_000 });
    expect(ran.stderr).toBe(''); expect(JSON.parse(ran.stdout)).toEqual(['1', word, '{"a":1}']);
  });
  it('is written again at each start, for a Trace that has moved', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-check-')); roots.push(root); for (const [platform, name] of [['darwin', 'gh-check'], ['win32', 'gh-check.cmd']] as const) { writeGhCheck(root, '/old/Trace', '/old/s.js', platform); writeGhCheck(root, '/new/Trace', '/new/s.js', platform); const text = fs.readFileSync(path.join(root, name), 'utf8'); expect(text).toContain('"/new/Trace" "/new/s.js"'); expect(text).not.toContain('/old/'); }
  });
  it('is left out where its launcher cannot be written or a path could be read as more than one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-check-')); roots.push(root); fs.writeFileSync(path.join(root, 'file'), '');
    expect(writeGhCheck(path.join(root, 'file'), '/p', '/s')).toBeNull(); expect(writeGhCheck(root, '/p/$(x)', '/s', 'darwin')).toBeNull(); expect(writeGhCheck(root, 'C:\\100%PATH%\\Trace.exe', 'C:\\s.js', 'win32')).toBeNull();
    // cmd.exe reads its own path as a command line: one with & or brackets could run as two.
    for (const name of ['R&D', 'a(x)', 'a^b', 'a,b', 'a%b']) expect(writeGhCheck(path.join(root, name), 'C:\\Trace.exe', 'C:\\s.js', 'win32'), name).toBeNull(); expect(writeGhCheck(path.join(root, 'R&D (x)'), '/p', '/s', 'darwin')).not.toBeNull();
    expect(writeGhCheck(root, 'C:\\Program Files\\Trace\\Trace.exe', 'C:\\s.js', 'win32', 'C:\\Windows')).toEqual({ command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/c', path.join(root, 'gh-check.cmd')] });
  });
});
