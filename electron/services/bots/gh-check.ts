import fs from 'node:fs';
import path from 'node:path';
import { allowedAlone } from '../../../shared/bot-channel';
import { githubRepo } from '../../../shared/bots';

/**
 * Holds a Claude Code routine's run on its own to the project's own repository on GitHub, as an agent's message already is,
 * and to those the routine itself watches (docs/bots.md, section 13). Claude Code's rules read only how a command begins, so `Bash(gh pr view:*)` also takes
 * `-R someone/else`. The run is therefore given no rule for `gh`: this script, a PreToolUse hook, reads each command as
 * Trace reads one (`allowedAlone`) and allows it. About anything else it says nothing, and Claude Code goes on as without
 * it: a command no rule allows is declined, as no one is there to ask. So it is too when the script cannot start.
 */
export const isGitHubRule = (rule: string) => rule.startsWith('Bash(gh ');
/** The program of the hook and what comes before the rules (exec form: no shell reads it). */
export interface GhCheck { command: string; args: string[] }
/** The hook for one run, which works in `folder`. */
export interface RunGhCheck extends GhCheck { folder: string }
/** The rules, repositories and folder as one word that no shell or batch file acts on. */
const packed = (rules: readonly string[], repos: readonly string[], folder: string) => Buffer.from(JSON.stringify({ rules, repos, folder })).toString('base64url');
/** The `hooks` of such a run's `--settings`. */
export const ghHooks = (check: RunGhCheck, rules: readonly string[], repos: readonly string[] = []) => ({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: check.command, args: [...check.args, packed(rules, repos, check.folder)], timeout: 20 }] }] });
/**
 * Whether a command runs in the run's own folder: `gh` with no repository named reads that of the folder it is in, and a run can
 * go to another. Not in a folder inside it either, which can be a checkout of its own (a submodule, a copy). By their real paths, as
 * the system writes them (links, and letter case and slashes on Windows); it throws for a folder that is not there.
 */
const inOwnFolder = (cwd: unknown, folder: unknown) => typeof cwd === 'string' && typeof folder === 'string' && fs.realpathSync.native(cwd) === fs.realpathSync.native(folder);
/** What the hook answers to Claude Code's line about a tool: an allowance, or nothing. */
export function ghAnswer(word: string | undefined, input: string): string {
  try {
    const given = JSON.parse(Buffer.from(word ?? '', 'base64url').toString('utf8')) as { rules?: unknown; repos?: unknown; folder?: unknown }; const words = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
    const rules = words(given.rules).filter(isGitHubRule); const asked = JSON.parse(input) as { cwd?: unknown; tool_name?: unknown; tool_input?: unknown };
    if (asked.tool_name !== 'Bash' || !allowedAlone(rules, 'Bash', asked.tool_input, '', words(given.repos).filter(githubRepo)) || !inOwnFolder(asked.cwd, given.folder)) return '';
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'One of this routine’s read-only commands, for a repository it may read.' } });
  } catch { return ''; }
}
/**
 * Its launcher in `folder`, written again at each start: Trace's program as plain Node (as the plugins' `trace` helper is).
 * Without ELECTRON_RUN_AS_NODE, which a hook cannot set, it would open Trace itself. On Windows it reads its own text as UTF-8, for
 * a user's name with an accent. Null when it cannot be written, or a path could be read as more than one.
 */
export function writeGhCheck(folder: string, program: string, script: string, platform: NodeJS.Platform = process.platform, root = process.env.SystemRoot ?? 'C:\\Windows'): GhCheck | null {
  const windows = platform === 'win32'; const file = path.join(folder, windows ? 'gh-check.cmd' : 'gh-check');
  // A path in a batch file is read for % and in a shell script's quotes for $, ` and ". cmd.exe is given the launcher's own as a command line.
  if ((windows ? /[%"\r\n]/ : /[$`"\\\r\n]/).test(program + script) || (windows && /[&|<>^()@,;=%"\r\n]/.test(file))) return null;
  const text = windows ? `@echo off\r\n"%SystemRoot%\\System32\\chcp.com" 65001 >nul\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${program}" "${script}" %1\r\n` : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${program}" "${script}" "$1"\n`;
  try { fs.mkdirSync(folder, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, text, { mode: 0o755 }); } catch { return null; }
  return windows ? { command: path.win32.join(root, 'System32', 'cmd.exe'), args: ['/d', '/c', file] } : { command: file, args: [] };
}
if (require.main === module) {
  let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (piece: string) => { input += piece; }); process.stdin.on('end', () => { process.stdout.write(ghAnswer(process.argv[2], input)); });
}
