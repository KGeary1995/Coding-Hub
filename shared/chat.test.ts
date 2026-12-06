import { describe, expect, it } from 'vitest';
import { isSideConfig, cleanSuggestion, isTracePrompt, SUGGESTION_LENGTH } from './chat';

describe('cleanSuggestion', () => {
  it('keeps a suggestion’s first line, without wrapping quotes, cut to its length', () => {
    expect(cleanSuggestion('What\'s the capital of Spain?')).toBe('What\'s the capital of Spain?');
    expect(cleanSuggestion('\n  "Now add a test."\nSecond line')).toBe('Now add a test.');
    expect(cleanSuggestion('“Run the build”')).toBe('Run the build');
    expect(cleanSuggestion('Rename "foo" to "bar"')).toBe('Rename "foo" to "bar"');
    expect(cleanSuggestion('x'.repeat(400))).toHaveLength(SUGGESTION_LENGTH);
  });
  it('gives null for nothing at all', () => { for (const value of ['', '  \n ', '""', null, 3, {}]) expect(cleanSuggestion(value)).toBeNull(); });
});

describe('isTracePrompt', () => {
  it('recognises the prompts Trace sends a Round Table builder', () => {
    for (const text of ['[Step: plan] The task', '[Step: review, round 1 of 3] x', '[Trace Round Table · hierarchy] steps', '[Trace Round Table] hi', '[The person answers] yes']) expect(isTracePrompt(text)).toBe(true);
  });
  it('keeps the person\'s own messages that start with a bracket', () => {
    for (const text of ['[WIP] fix the parser', '[Step] by step', '[The person] said', 'plain']) expect(isTracePrompt(text)).toBe(false);
  });
});

describe('isSideConfig', () => {
  it('knows a side chat by its copy of a Claude conversation or a Codex thread, and nothing else', () => {
    expect(isSideConfig({ engine: 'claude', chat: true, forkOf: 'c' })).toBe(true); expect(isSideConfig({ engine: 'codex', chat: true, forkOf: 't' })).toBe(true);
    expect(isSideConfig({ engine: 'codex', chat: true })).toBe(false); expect(isSideConfig({ engine: 'claude', forkOf: '' })).toBe(false); expect(isSideConfig({ engine: 'gemini' })).toBe(false);
  });
});
