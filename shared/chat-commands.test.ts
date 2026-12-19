import { describe, expect, it } from 'vitest';
import { acpCommands, claudeCommands, COMMAND_DESCRIPTION, knownCommands, MAX_COMMANDS, oneLine } from './chat-commands';

/** Entries as Claude Code 2.1.339 listed them in its `initialize` answer (2026-12-09), descriptions shortened. */
const CLAUDE = [
  { name: 'amazon-bedrock', description: 'Builds generative AI applications on Amazon Bedrock. (user)', argumentHint: '', descriptionEnding: ' (user)' },
  { name: 'searchfit-seo:seo-check', description: 'Quick SEO check on the current file or page. (claude.ai sync)', argumentHint: '', aliases: ['seo-check'], descriptionEnding: ' (claude.ai sync)' },
  { name: 'docx', description: 'Word documents. (claude.ai sync)', argumentHint: '', descriptionEnding: ' (claude.ai sync)' },
  { name: 'update-config', description: 'Use this skill to configure the Claude Code harness via settings.json. Automated behaviors…', argumentHint: '', builtin: true, menuDescription: 'Change settings: hooks, permissions, environment variables' },
  { name: 'usage', description: 'Show session cost, plan usage, and what\'s contributing to your limits', argumentHint: '', builtin: true, aliases: ['cost', 'stats'] },
  { name: 'model', description: 'Set the AI model for Claude Code', argumentHint: '<model>', builtin: true },
  { name: '__remote-workflow', description: 'Run the workflow script delivered in this session environment', argumentHint: '', builtin: true },
  { name: 'mcp__claude_ai_Scite__fact-check-claim', description: 'Check a claim (MCP)', descriptionEnding: ' (MCP)' },
  { name: 'tidy', description: 'Tidy this project (project)', descriptionEnding: ' (project)' },
];

describe('Claude Code’s command list', () => {
  it('reads each command’s name, short description, hint, aliases and source', () => {
    expect(claudeCommands(CLAUDE)).toEqual([
      { name: 'amazon-bedrock', description: 'Builds generative AI applications on Amazon Bedrock.', source: 'user' },
      { name: 'searchfit-seo:seo-check', description: 'Quick SEO check on the current file or page.', source: 'plugin', aliases: ['seo-check'] },
      { name: 'docx', description: 'Word documents.', source: 'skill' },
      { name: 'update-config', description: 'Change settings: hooks, permissions, environment variables', source: 'claude' },
      { name: 'usage', description: 'Show session cost, plan usage, and what\'s contributing to your limits', source: 'claude', aliases: ['cost', 'stats'] },
      { name: 'model', description: 'Set the AI model for Claude Code', source: 'claude', hint: '<model>' },
      { name: 'mcp__claude_ai_Scite__fact-check-claim', description: 'Check a claim', source: 'mcp' },
      { name: 'tidy', description: 'Tidy this project', source: 'project' },
    ]);
  });
  it('leaves out what is not a list, a name that is not one, a repeat, and more than it keeps', () => {
    expect(claudeCommands(null)).toEqual([]); expect(claudeCommands({ commands: [] })).toEqual([]);
    expect(claudeCommands([null, 7, { name: '' }, { name: 'a b' }, { name: '/x' }, { name: 'ok', description: 1 }, { name: 'ok' }])).toEqual([{ name: 'ok', description: '', source: 'skill' }]);
    expect(claudeCommands(Array.from({ length: MAX_COMMANDS + 20 }, (_, index) => ({ name: `c${index}` })))).toHaveLength(MAX_COMMANDS);
  });
  it('cuts a long description to one line at a word', () => {
    const [command] = claudeCommands([{ name: 'long', description: `First line\n${'word '.repeat(80)}` }]);
    expect(command.description.length).toBeLessThanOrEqual(COMMAND_DESCRIPTION); expect(command.description).toMatch(/^First line word .*word…$/);
    expect(oneLine('  a\n b  ')).toBe('a b');
  });
});

describe('an ACP agent’s command list', () => {
  it('reads Hermes’ commands as its ACP adapter lists them (gateway_session_meta.py)', () => {
    expect(acpCommands([{ name: 'compress', description: 'Compress conversation context' }, { name: 'steer', description: 'Inject guidance into the currently running agent turn', input: { hint: 'guidance for the active turn' } }, { name: 'steer' }, { description: 'no name' }]))
      .toEqual([{ name: 'compress', description: 'Compress conversation context', source: 'agent' }, { name: 'steer', description: 'Inject guidance into the currently running agent turn', source: 'agent', hint: 'guidance for the active turn' }]);
    expect(acpCommands(undefined)).toEqual([]);
  });
});

describe('a command list from another computer', () => {
  it('keeps well-formed commands with their hints and aliases, cut to the limits', () => {
    const long = 'x'.repeat(500);
    expect(knownCommands([{ name: 'usage', description: long, source: 'claude', hint: 'h', aliases: ['cost', 7, 'usage'] }, { name: 'usage', description: 'again', source: 'claude' }])).toEqual([{ name: 'usage', description: oneLine(long), source: 'claude', hint: 'h', aliases: ['cost'] }]);
  });
  it('leaves out what is not a command, and gives none for anything but a list', () => {
    expect(knownCommands([{ name: '../etc', description: 'x', source: 'claude' }, { name: 'ok', source: 'plugin' }, { name: 'bad', description: 'x', source: 'unknown' }, 3])).toEqual([{ name: 'ok', description: '', source: 'plugin' }]);
    expect(knownCommands({ length: 1 })).toEqual([]); expect(knownCommands(undefined)).toEqual([]);
    expect(knownCommands(Array.from({ length: MAX_COMMANDS + 20 }, (_, index) => ({ name: `c${index}`, description: '', source: 'agent' })))).toHaveLength(MAX_COMMANDS);
  });
});
