import { describe, expect, it } from 'vitest';
import { committedKey, keptHandoff, openingKey } from './HubPanels';

describe('the shared project key field', () => {
  it('keeps a valid typed key, and goes back to the key in use for one that is not valid', () => {
    expect(committedKey('rce-research', 'coding-hub')).toBe('rce-research');
    for (const invalid of ['', 'two words', '-leading', 'a/b']) expect(committedKey(invalid, 'coding-hub')).toBe('coding-hub');
  });
});

describe('a handoff revision draft', () => {
  const revision = { title: 'Auth', content: 'Next steps', supersedes: 'note-1', project: 'rce-research' };
  it('opens the page on its own key, so coming back to Shared memory keeps it rather than dropping it under the folder’s key', () => {
    // The page used to open on coding-hub and settle on the folder's automatic key, so a revision under a key chosen by hand was dropped.
    const opened = openingKey(revision) ?? 'coding-hub';
    expect(opened).toBe('rce-research');
    expect(keptHandoff(revision, opened)).toBe(revision);
  });
  it('opens a new handoff on no key of its own, and drops a revision once another key is shown', () => {
    expect(openingKey({ title: 'New', content: 'text' })).toBeNull();
    expect(openingKey({ title: 'New', content: 'text', project: 'rce-research' })).toBeNull();
    expect(keptHandoff(revision, 'coding-hub')).toEqual({ title: '', content: '' });
    const fresh = { title: 'New', content: 'text' }; expect(keptHandoff(fresh, 'coding-hub')).toBe(fresh);
  });
});
