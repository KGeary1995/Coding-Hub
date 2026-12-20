import { describe, expect, it } from 'vitest';
import { draftOf, keepDraft } from './drafts';

describe('drafts kept while their form is drawn anew', () => {
  it('gives back what was written under its key, and the empty value once it is back to it', () => {
    const empty = { title: '', content: '' };
    expect(draftOf('memory:handoff', empty)).toBe(empty);
    keepDraft('memory:handoff', { title: 'Auth', content: 'Next: tests' }, empty);
    // A new component (the page opened again) reads it back, whatever object it passes as empty.
    expect(draftOf('memory:handoff', { title: '', content: '' })).toEqual({ title: 'Auth', content: 'Next: tests' });
    expect(draftOf('tasks:form', null)).toBeNull();
    keepDraft('memory:handoff', { title: '', content: '' }, empty); expect(draftOf('memory:handoff', empty)).toBe(empty);
  });
  it('keeps the newest drafts only, so answered questions do not pile up', () => {
    for (let index = 0; index < 205; index++) keepDraft(`question:${index}`, { chosen: [['Yes']] }, { chosen: [[]] });
    expect(draftOf('question:0', null)).toBeNull(); expect(draftOf('question:204', null)).toEqual({ chosen: [['Yes']] });
  });
});
