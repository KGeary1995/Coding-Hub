import { describe, expect, it } from 'vitest';
import type { ChatCommand } from '../../../shared/chat-commands';
import { chatCommands, commandOf, commandStep, matchCommands, MAX_SHOWN, typedCommand } from './command-menu-model';

const CLAUDE: ChatCommand[] = [
  { name: 'context', description: 'Show current context usage', source: 'claude' },
  { name: 'usage', description: 'Show session cost, plan usage, and what\'s contributing to your limits', source: 'claude', aliases: ['cost', 'stats'] },
  { name: 'clear', description: 'Start a new session with empty context', source: 'claude', aliases: ['reset', 'new'], hint: '[name]' },
  { name: 'focus', description: 'Toggle focus view', source: 'claude' },
  { name: 'color', description: 'Set the prompt bar color for this session', source: 'claude' },
  { name: 'model', description: 'Set the AI model for Claude Code', source: 'claude', hint: '<model>' },
  { name: 'code-review', description: 'Review the current diff', source: 'claude' },
  { name: 'aws-cdk', description: 'Authors AWS infrastructure using CDK', source: 'user' },
  { name: 'searchfit-seo:seo-check', description: 'Quick SEO check', source: 'plugin', aliases: ['seo-check'] },
  { name: 'mcp__x__review', description: 'Review with x', source: 'mcp' },
];
const claude = (reported: ChatCommand[] | undefined = CLAUDE, aside = true) => chatCommands({ engine: 'claude', agent: 'Claude', reported, aside });

describe('the commands a chat lists', () => {
  it('Claude: Trace’s /btw and /clear, Claude’s as it listed them by source, its /clear replaced and /focus and /color terminal-only', () => {
    const list = claude();
    expect(list.map((command) => [command.name, command.from, command.use])).toEqual([
      ['btw', 'Trace', 'trace'], ['clear', 'Trace', 'trace'], ['context', 'Claude Code', 'send'], ['usage', 'Claude Code', 'send'], ['focus', 'Terminal only', 'terminal'], ['color', 'Terminal only', 'terminal'],
      ['model', 'Claude Code', 'send'], ['code-review', 'Claude Code', 'send'], ['aws-cdk', 'Your skill', 'send'], ['searchfit-seo:seo-check', 'Plugin', 'send'], ['mcp__x__review', 'MCP prompt', 'send'],
    ]);
    expect(list.find((command) => command.name === 'clear')).toMatchObject({ aliases: ['new', 'reset'], description: 'Start a new conversation in this channel; the old one stays in Claude Code’s history' });
    expect(list.find((command) => command.name === 'focus')?.note).toBe('/focus works only in Claude Code’s terminal. In a chat it answers that it is not available here.');
    // No side questions here (a chat that cannot ask one): no /btw.
    expect(claude(CLAUDE, false).some((command) => command.name === 'btw')).toBe(false);
  });
  it('Claude before it has listed its commands: its common built-ins', () => {
    expect(chatCommands({ engine: 'claude', agent: 'Claude', reported: undefined, aside: true }).map((command) => command.name)).toEqual(['btw', 'clear', 'compact', 'context', 'usage', 'model', 'effort', 'rename', 'mcp', 'init', 'security-review']);
  });
  it('Codex: Trace’s /compact and /clear, and its terminal’s commands greyed with what to do instead', () => {
    const list = chatCommands({ engine: 'codex', agent: 'Codex', reported: undefined, aside: true });
    expect(list.map((command) => [command.name, command.use])).toEqual([['btw', 'trace'], ['compact', 'trace'], ['clear', 'trace'], ['model', 'terminal'], ['status', 'terminal'], ['diff', 'terminal'], ['review', 'terminal'], ['init', 'terminal'], ['mcp', 'terminal']]);
    expect(list.find((command) => command.name === 'model')?.note).toBe('/model works only in Codex’s terminal. Choose the model under Settings on this channel’s tile.');
  });
  it('an ACP agent (Hermes, Gemini): its own commands as it listed them, and none before it does', () => {
    const hermes = chatCommands({ engine: 'custom', agent: 'Hermes Agent', reported: [{ name: 'compress', description: 'Compress conversation context', source: 'agent' }, { name: 'steer', description: 'Inject guidance', source: 'agent', hint: 'guidance for the active turn' }], aside: true });
    expect(hermes).toEqual([{ name: 'btw', description: 'Ask a side question about this conversation without adding it', source: 'trace', from: 'Trace', use: 'trace', hint: '<question>' },
      { name: 'compress', description: 'Compress conversation context', source: 'agent', from: 'Hermes Agent', use: 'send' }, { name: 'steer', description: 'Inject guidance', source: 'agent', from: 'Hermes Agent', use: 'send', hint: 'guidance for the active turn' }]);
    expect(chatCommands({ engine: 'gemini', agent: 'Gemini', reported: undefined, aside: false })).toEqual([]);
  });
});

describe('narrowing the list as a command is typed', () => {
  it('opens only while the whole message is one command being typed', () => {
    expect(typedCommand('/')).toBe(''); expect(typedCommand('/co')).toBe('co'); expect(typedCommand('/searchfit-seo:se')).toBe('searchfit-seo:se');
    for (const text of ['', 'co', ' /co', '/co ', '/model sonnet', '/usr/bin', 'hi /co']) expect(typedCommand(text)).toBeNull();
  });
  it('puts names that start with it first, then aliases, then a word in a name, then a description; Trace’s first among equals', () => {
    const names = (typed: string) => matchCommands(claude(), typed).map((command) => command.name);
    // Terminal-only ones after the rest that match as well.
    expect(names('c')).toEqual(['clear', 'code-review', 'context', 'color', 'usage', 'aws-cdk', 'searchfit-seo:seo-check', 'mcp__x__review', 'focus']);
    expect(names('cost')).toEqual(['usage']);
    expect(names('review')).toEqual(['code-review', 'mcp__x__review']);
    expect(names('seo')).toEqual(['searchfit-seo:seo-check']);
    expect(names('model')).toEqual(['model']); expect(names('infra')).toEqual(['aws-cdk']);
    expect(names('zzz')).toEqual([]);
  });
  it('lists everything for a lone /, Trace’s first and terminal-only last, and at most MAX_SHOWN', () => {
    const all = matchCommands(claude(), ''); expect(all.slice(0, 2).map((command) => command.name)).toEqual(['btw', 'clear']); expect(all.slice(-2).map((command) => command.use)).toEqual(['terminal', 'terminal']);
    const many = claude(Array.from({ length: 300 }, (_, index) => ({ name: `s${index}`, description: '', source: 'user' as const })));
    expect(matchCommands(many, '')).toHaveLength(MAX_SHOWN);
  });
});

describe('sending a message that starts with a command', () => {
  const list = claude(); const codex = chatCommands({ engine: 'codex', agent: 'Codex', reported: undefined, aside: true });
  it('finds the command by name or alias, with what follows it', () => {
    expect(commandOf('/cost', list)).toMatchObject({ command: { name: 'usage' }, rest: '' });
    expect(commandOf('  /model sonnet ', list)).toMatchObject({ command: { name: 'model' }, rest: 'sonnet' });
    expect(commandOf('/nothing', list)).toBeNull(); expect(commandOf('hello /model', list)).toBeNull();
  });
  it('sends the agent’s own commands, /btw and anything else as written', () => {
    for (const message of ['/model sonnet', '/context', '/btw why?', '/unknown', 'hello']) expect(commandStep(message, list, false)).toEqual({ kind: 'send' });
  });
  it('keeps a terminal-only command in the box, saying why', () => {
    expect(commandStep('/focus', list, false)).toEqual({ kind: 'refuse', why: '/focus works only in Claude Code’s terminal. In a chat it answers that it is not available here.' });
    expect(commandStep('/status', codex, false)).toMatchObject({ kind: 'refuse' });
  });
  it('/clear (or /new, /reset) starts a new conversation once the reply has ended', () => {
    for (const message of ['/clear', '/new', '/reset', ' /clear ']) expect(commandStep(message, list, false)).toEqual({ kind: 'clear' });
    expect(commandStep('/clear', list, true)).toMatchObject({ kind: 'refuse' }); expect(commandStep('/new', codex, false)).toEqual({ kind: 'clear' });
    // Words or pictures after it are refused, as /compact's words are: the agent's own /clear would start a conversation Trace does not follow.
    expect(commandStep('/clear old', list, false)).toEqual({ kind: 'refuse', why: '/clear starts a new conversation and takes no words: send it alone, then write your message once the chat has started again.' });
    expect(commandStep('/reset and then fix the bug', list, false)).toMatchObject({ kind: 'refuse', why: expect.stringMatching(/^\/reset starts a new conversation and takes no words/) });
    expect(commandStep('/new please', codex, false)).toMatchObject({ kind: 'refuse' });
    expect(commandStep('/clear', list, false, true)).toEqual({ kind: 'refuse', why: '/clear starts a new conversation and takes no pictures: send it alone, then attach them to your first message.' });
    expect(commandStep('/compact', codex, false, true)).toMatchObject({ kind: 'refuse' }); expect(commandStep('/context', list, false, true)).toEqual({ kind: 'send' });
  });
  it('Codex’s /compact is Trace’s, alone and between replies; Claude’s goes to Claude', () => {
    expect(commandStep('/compact', codex, false)).toEqual({ kind: 'compact' });
    expect(commandStep('/compact keep the plan', codex, false)).toEqual({ kind: 'refuse', why: 'Codex compacts without instructions: send /compact alone.' });
    expect(commandStep('/compact', codex, true)).toMatchObject({ kind: 'refuse' });
    expect(commandStep('/compact keep the plan', list, false)).toEqual({ kind: 'send' });
  });
});

describe('the commands on a phone or in another computer’s tab', () => {
  const remote = (engine: 'claude' | 'codex' | 'gemini', reported?: ChatCommand[]) => chatCommands({ engine, agent: engine === 'gemini' ? 'Gemini' : 'Claude', reported, aside: false, remote: true });
  it('lists /clear greyed with why instead of running it: the computer refuses it from anywhere but its own chat', () => {
    const clear = remote('claude', CLAUDE).find((command) => command.name === 'clear');
    expect(clear).toMatchObject({ use: 'terminal', from: 'On the computer', aliases: ['new', 'reset'] }); expect(clear?.note).toContain('only from this chat on the computer it runs on');
    for (const typed of ['/clear', '/new', '/reset']) expect(commandStep(typed, remote('claude', CLAUDE), false)).toEqual({ kind: 'refuse', why: clear!.note });
    expect(commandStep('/clear', remote('codex'), false)).toMatchObject({ kind: 'refuse' });
  });
  it('still lists the agent’s own commands, and Codex’s /compact is Trace’s, sent as a compact request', () => {
    expect(remote('claude', CLAUDE).find((command) => command.name === 'context')).toMatchObject({ use: 'send' });
    expect(commandStep('/compact', remote('codex'), false)).toEqual({ kind: 'compact' });
    expect(commandStep('/compact', remote('codex'), true)).toMatchObject({ kind: 'refuse' });
  });
  it('leaves Gemini’s and Hermes’ own /reset and /new as the agent listed them, which the computer sends as written', () => {
    const list = remote('gemini', [{ name: 'reset', description: 'Reset', source: 'agent' }]); expect(list.map((command) => [command.name, command.use])).toEqual([['reset', 'send']]);
  });
});
