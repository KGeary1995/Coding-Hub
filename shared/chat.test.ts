import { describe, expect, it } from 'vitest';
import { isSideConfig, isTracePrompt } from './chat';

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
