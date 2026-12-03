import { describe, expect, it } from 'vitest';
import { askedQuestions } from './chat';
import { chatRequestSchema } from './schemas';

describe('AskUserQuestion in a chat', () => {
  it('reads the questions only from AskUserQuestion, defensively', () => {
    const input = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Warm' }, { label: '' }, 'x'], multiSelect: true }] };
    expect(askedQuestions('AskUserQuestion', input)).toEqual([{ question: 'Which colour?', header: 'Colour', multiSelect: true, options: [{ label: 'Red', description: 'Warm' }] }]);
    expect(askedQuestions('Bash', input)).toBeNull();
    for (const bad of [null, {}, { questions: [] }, { questions: 'x' }, { questions: [{ header: 'no question' }] }]) expect(askedQuestions('AskUserQuestion', bad)).toBeNull();
  });
  it('lets an answer carry the answers, within limits', () => {
    const base = { action: 'answer', sessionId: 'session-1', runId: '6f1c2a5e-8f3b-4c1d-9a7e-2b4d6c8e0f12', requestId: 'q1', allow: true };
    expect(chatRequestSchema.safeParse({ ...base, answers: { 'Which colour?': 'Blue' } }).success).toBe(true);
    expect(chatRequestSchema.safeParse(base).success).toBe(true);
    expect(chatRequestSchema.safeParse({ ...base, answers: { 'Which colour?': 'x'.repeat(4001) } }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ ...base, answers: Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`q${index}`, 'a'])) }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ ...base, answers: { 'Which colour?': 3 } }).success).toBe(false);
  });
});
