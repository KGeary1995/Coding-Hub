import { describe, expect, it } from 'vitest';
import type { EngineInfo } from '../../../shared/ipc';
import { dailyArgs, freshArgs, MAX_PROMPT, readFresh } from './fresh';
import { allowanceNote } from '../../../shared/bot-templates';
import { ghHooks } from './gh-check';

const info = { available: true, supportsAppendSystemPrompt: true, supportsModel: true, supportsConfig: true, supportsSettings: true, version: '2.1.358' } as EngineInfo;

describe('a routine’s fresh run', () => {
  it('delivers bot effort for one-shot and tool-free runs while keeping MCP last', () => {
    const cli = { ...info, supportsEffort: true, supportsMcpConfig: true };
    expect(freshArgs('claude', '', 'ask', 'p', cli, [], undefined, 'file', 'max').slice(-4)).toEqual(['--effort', 'max', '--mcp-config', 'file']);
    expect(dailyArgs('claude', '', 'high', cli).slice(-2)).toEqual(['--effort', 'high']);
    for (const args of [dailyArgs('codex', '', 'xhigh', cli), freshArgs('codex', '', 'ask', 'p', cli, [], undefined, null, 'xhigh')]) {
      expect(args).toContain('model_reasoning_effort="xhigh"');
      expect(args.at(-1)).toBe('-');
    }
  });
  it('never starts above the routine level', () => {
    expect(freshArgs('claude', '', 'ask', 'You are Ops.', info)).toEqual(['-p', '--output-format', 'json', '--append-system-prompt', 'You are Ops.']);
    expect(freshArgs('claude', 'sonnet', 'edits', 'p', info)).toEqual(['-p', '--output-format', 'json', '--append-system-prompt', 'p', '--model', 'sonnet', '--permission-mode', 'acceptEdits']);
    expect(freshArgs('claude', '', 'full', 'p', info)).toContain('bypassPermissions');
    // Ask names its mode: with none, Claude starts in the person's own default mode, and auto acts with no one asked.
    expect(freshArgs('claude', '', 'ask', 'p', { ...info, supportsPermissions: true })).toEqual(['-p', '--output-format', 'json', '--append-system-prompt', 'p', '--permission-mode', 'dontAsk']);
    expect(freshArgs('codex', '', 'ask', 'p', info)).toEqual(['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '--config', 'developer_instructions="p"', '-']);
    expect(freshArgs('codex', 'gpt-6', 'edits', 'p', info)).toEqual(expect.arrayContaining(['-s', 'workspace-write', '-m', 'gpt-6']));
    expect(() => freshArgs('claude', '', 'ask', 'p', { ...info, available: false, error: 'Claude Code is not installed.' })).toThrow(/not installed/);
  });
  it('lets a template’s read-only commands run without asking, in Claude Code’s settings, and nothing at Full access or in Codex', () => {
    const allow = ['Bash(gh pr diff:*)', 'Bash(npm audit)'];
    const check = { command: '/kit/gh-check', args: [], folder: '/p' }; const settings = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1]) as Record<string, unknown>; const given = freshArgs('claude', '', 'ask', 'p', info, allow, undefined, null, undefined, check);
    // gh's are no rules of Claude Code's, which read only how a command begins: Trace's check allows them, for the project's own repository.
    expect(settings(given)).toEqual({ permissions: { allow: ['Bash(npm audit)'] }, hooks: ghHooks(check, ['Bash(gh pr diff:*)']) }); expect(settings(freshArgs('claude', '', 'edits', 'p', info, allow, { settings: { disableClaudeAiConnectors: true } }, null, undefined, check))).toMatchObject({ permissions: { allow: ['Bash(npm audit)'] }, hooks: ghHooks(check, ['Bash(gh pr diff:*)']), disableClaudeAiConnectors: true });
    // The repositories its routine watches come with them, and it is told of them; not where gh is not given.
    const watching = freshArgs('claude', '', 'ask', 'p', info, allow, undefined, null, undefined, check, ['app/web', 'not one']); expect(settings(watching)).toMatchObject({ hooks: ghHooks(check, ['Bash(gh pr diff:*)'], ['app/web']) }); expect(watching.join()).toContain('the ones this routine watches (`app/web`,'); expect(watching.join()).not.toContain('not one'); expect(freshArgs('claude', '', 'ask', 'p', info, allow, undefined, null, undefined, null, ['app/web']).join()).not.toContain('app/web');
    // An older Claude Code, or one of no known version, would start the check's program with none of its arguments: it gets no gh either.
    for (const version of ['2.1.318 (Claude Code)', null]) { const old = freshArgs('claude', '', 'ask', 'p', { ...info, version }, allow, undefined, null, undefined, check, ['app/web']); expect(settings(old), String(version)).toEqual({ permissions: { allow: ['Bash(npm audit)'] } }); expect(old.join()).not.toContain('gh pr diff'); }
    expect(settings(freshArgs('claude', '', 'ask', 'p', { ...info, version: '2.1.319 (Claude Code)' }, allow, undefined, null, undefined, check))).toHaveProperty('hooks');
    // Without the check they are not given, nor is the run told of them.
    expect(settings(freshArgs('claude', '', 'ask', 'p', info, allow))).toEqual({ permissions: { allow: ['Bash(npm audit)'] } }); expect(freshArgs('claude', '', 'ask', 'p', info, allow).join()).not.toContain('gh pr diff'); expect(freshArgs('claude', '', 'ask', 'p', info, ['Bash(gh pr diff:*)'])).not.toContain('--settings');
    // The run is told of them, whole even after a prompt cut to its length; not where they are not given.
    const prompt = (args: string[]) => args[args.indexOf('--append-system-prompt') + 1]; const long = prompt(freshArgs('claude', '', 'ask', 'p'.repeat(MAX_PROMPT + 50), info, allow, undefined, null, undefined, check));
    expect(prompt(freshArgs('claude', '', 'ask', 'p', info, allow, undefined, null, undefined, check))).toBe(`p\n\n${allowanceNote(allow)}`); expect(long).toHaveLength(MAX_PROMPT); expect(long.endsWith(allowanceNote(allow))).toBe(true);
    expect(prompt(freshArgs('claude', '', 'full', 'p', info, allow, undefined, null, undefined, check))).toBe('p'); expect(prompt(freshArgs('claude', '', 'ask', 'p', { ...info, supportsSettings: false }, allow, undefined, null, undefined, check))).toBe('p');
    expect(freshArgs('claude', '', 'full', 'p', info, allow)).not.toContain('--settings'); expect(freshArgs('claude', '', 'ask', 'p', { ...info, supportsSettings: false }, allow)).not.toContain('--settings');
    expect(freshArgs('codex', '', 'ask', 'p', info, allow)).toEqual(freshArgs('codex', '', 'ask', 'p', info));
  });
  it('keeps to the bot’s own skills and apps when given what does, and leaves the run as it was without', () => {
    const own = { ...info, supportsStrictMcpConfig: true, supportsDisableSlashCommands: true };
    const claude = freshArgs('claude', '', 'ask', 'p', own, ['Bash(npm audit)'], { settings: { disableClaudeAiConnectors: true } });
    expect(claude).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands'])); expect(claude.filter((arg) => arg === '--settings')).toHaveLength(1);
    expect(JSON.parse(claude[claude.indexOf('--settings') + 1])).toEqual({ permissions: { allow: ['Bash(npm audit)'] }, disableClaudeAiConnectors: true });
    expect(freshArgs('claude', '', 'ask', 'p', own)).not.toContain('--strict-mcp-config');
    // Its shared memory server comes as --mcp-config, which stays last after the own-only flags.
    const memory = freshArgs('claude', '', 'ask', 'p', { ...own, supportsMcpConfig: true }, [], { settings: {} }, '/bots/b/memory.mcp.json');
    expect(memory.slice(-2)).toEqual(['--mcp-config', '/bots/b/memory.mcp.json']); expect(memory.indexOf('--strict-mcp-config')).toBeLessThan(memory.indexOf('--mcp-config'));
    expect(freshArgs('codex', '', 'ask', 'p', info, [], { config: ['features.apps=false'] }).slice(-3)).toEqual(['--config', 'features.apps=false', '-']);
    expect(freshArgs('codex', '', 'ask', 'p', { ...info, supportsConfig: false }, [], { config: ['features.apps=false'] })).not.toContain('features.apps=false');
  });

  it('reads Claude Code’s result and Codex’s answer, usage and failures', () => {
    expect(readFresh('claude', '{"type":"result","subtype":"success","is_error":false,"result":"Fine.","usage":{"input_tokens":3,"cache_read_input_tokens":7,"output_tokens":2},"total_cost_usd":0.002}\n', '', 0)).toEqual({ text: 'Fine.', error: null, limited: false, usage: { input: 10, output: 2, costUsd: 0.002 } });
    const codex = ['{"type":"thread.started","thread_id":"t"}', '{"type":"item.completed","item":{"type":"agent_message","text":"Checked."}}', '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":50,"output_tokens":9}}'].join('\n');
    expect(readFresh('codex', codex, '', 0)).toEqual({ text: 'Checked.', error: null, limited: false, usage: { input: 100, output: 9 }, cached: 50 });
    expect(readFresh('codex', '{"type":"turn.failed","error":{"message":"stream error: 429 Too Many Requests"}}', '', 1)).toMatchObject({ text: null, limited: true });
    expect(readFresh('claude', '', 'Error: not logged in\n', 1)).toMatchObject({ text: null, error: 'Error: not logged in', limited: false });
  });
});
