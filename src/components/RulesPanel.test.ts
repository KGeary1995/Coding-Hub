import { describe, expect, it } from 'vitest';
import { afterForget, forgettable, keptDraft, resumeDraft } from './RulesPanel';
import { NO_DRAFT } from '../state/rules-draft';

describe('a shared-rules project whose folder is missing', () => {
  const rules = { content: '', revision: 'r', directories: ['/gone', '/here'], targets: [] };
  const target = (directory: string, error?: string) => ({ directory, claudeHash: 'a', codexHash: 'b', applied: false, ...(error ? { error } : {}) });
  it('can be removed when it is registered and cannot be read', () => {
    expect(forgettable(target('/gone', 'A selected rules project is missing or inaccessible.'), rules)).toBe(true);
  });
  it('is not offered for a project that reads, or one only open in the workspace', () => {
    expect(forgettable(target('/here'), rules)).toBe(false);
    expect(forgettable(target('/workspace-only', 'A selected rules project is missing or inaccessible.'), rules)).toBe(false);
  });
});

describe('after removing a missing project', () => {
  const loaded = { content: 'R1', revision: 'r1', directories: ['/gone'], targets: [] };
  it('takes the new revision and keeps the draft when the saved rules did not change', () => {
    expect(afterForget(loaded, { ...loaded, revision: 'r2', directories: [] }, 'my draft')).toEqual({ snapshot: { ...loaded, revision: 'r2', directories: [] }, content: 'my draft', stale: false });
  });
  it('shows rules that arrived meanwhile in an untouched editor', () => {
    expect(afterForget(loaded, { ...loaded, content: 'R2', revision: 'r3', directories: [] }, 'R1')).toEqual({ snapshot: { ...loaded, content: 'R2', revision: 'r3', directories: [] }, content: 'R2', stale: false });
  });
  it('keeps the old revision under a draft, so Save is refused rather than overwriting rules that arrived meanwhile', () => {
    expect(afterForget(loaded, { ...loaded, content: 'R2', revision: 'r3', directories: [] }, 'my draft')).toEqual({ snapshot: { ...loaded, content: 'R2', revision: 'r1', directories: [] }, content: 'my draft', stale: true });
  });
});

describe('a rules draft kept while the panel was away', () => {
  const saved = { content: 'R1', revision: 'r1', directories: [], targets: [] };
  it('is not touched while the rules are loading (the empty editor is not a draft)', () => {
    const kept = { text: 'my draft', revision: 'r1', base: 'R1' };
    expect(keptDraft(kept, null, '')).toBe(kept);
  });
  it('is kept with the revision and text it was written over, and let go once it matches the saved rules', () => {
    expect(keptDraft(NO_DRAFT, saved, 'my draft')).toEqual({ text: 'my draft', revision: 'r1', base: 'R1' });
    expect(keptDraft({ text: 'my draft', revision: 'r1', base: 'R1' }, saved, 'R1')).toBe(NO_DRAFT);
  });
  it('comes back in the editor over the same saved rules', () => {
    expect(resumeDraft(saved, { text: 'my draft', revision: 'r1', base: 'R1' })).toEqual({ snapshot: saved, content: 'my draft', stale: false });
    expect(resumeDraft(saved, NO_DRAFT)).toEqual({ snapshot: saved, content: 'R1', stale: false });
  });
  it('is stale over rules that changed meanwhile: it keeps its old revision, so Save is refused rather than overwriting them', () => {
    const newer = { ...saved, content: 'R2', revision: 'r2' };
    const back = resumeDraft(newer, { text: 'my draft', revision: 'r1', base: 'R1' });
    expect(back).toEqual({ snapshot: { ...newer, revision: 'r1' }, content: 'my draft', stale: true });
    // Kept again from that panel, it still names the text it was written over, so it stays stale next time too.
    const again = keptDraft({ text: 'my draft', revision: 'r1', base: 'R1' }, back.snapshot, 'my draft, more');
    expect(again).toEqual({ text: 'my draft, more', revision: 'r1', base: 'R1' });
    expect(resumeDraft(newer, again).stale).toBe(true);
  });
  it('takes a new revision with the same text (a Remove) without calling the draft stale', () => {
    expect(resumeDraft({ ...saved, revision: 'r2' }, { text: 'my draft', revision: 'r1', base: 'R1' })).toEqual({ snapshot: { ...saved, revision: 'r2' }, content: 'my draft', stale: false });
  });
});
