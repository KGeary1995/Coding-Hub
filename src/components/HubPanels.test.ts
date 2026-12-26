import { describe, expect, it } from 'vitest';
import { committedKey, followedKey, heldKey, keptHandoff, openingKey, placeWords } from './HubPanels';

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

describe('the key Shared memory uses when Project context changes', () => {
  it('follows the folder chosen: another project shows and writes its own notes, not the first project’s', () => {
    // The first folder's key is adopted from the placeholder; it stayed when another folder was chosen, so Pin and Save handoff wrote to the first project.
    const first = followedKey('coding-hub', 'repo-a', null, null); expect(first).toBe('repo-a');
    expect(followedKey(first, 'repo-b', 'repo-a', null)).toBe('repo-b');
  });
  it('keeps a key typed by hand, a picked note’s key and a revision’s key', () => {
    expect(followedKey('rce-research', 'repo-b', 'repo-a', null)).toBe('rce-research');
    expect(followedKey('coding-hub', 'repo-a', null, 'rce-research')).toBe('coding-hub');
    expect(followedKey('rce-research', 'repo-a', null, 'rce-research')).toBe('rce-research');
  });
  it('stays on a revision’s key while it is being written, so choosing another folder does not drop what was typed', () => {
    // The revision was started under the first folder's automatic key: the key followed the next folder and the draft was dropped (keptHandoff).
    const revision = { title: 'Auth', content: 'Typed since', supersedes: 'note-1', project: 'repo-a' };
    const key = followedKey('repo-a', 'repo-b', 'repo-a', openingKey(revision)); expect(key).toBe('repo-a'); expect(keptHandoff(revision, key)).toBe(revision);
    // The folder's key is followed once the revision is saved or cancelled; nothing is held when the key would not have moved.
    expect(heldKey('repo-a', 'repo-b', 'repo-a', openingKey(revision))).toBe('repo-b');
    expect(heldKey('rce-research', 'repo-b', 'repo-a', 'rce-research')).toBeNull(); expect(heldKey('repo-a', 'repo-b', 'repo-a', null)).toBeNull();
  });
});

describe('where a project’s notes go', () => {
  it('says that they stay here, who else keeps them out of Drive, or what the switch is for', () => {
    expect(placeWords({ here: true, by: 'MacBook' })).toContain('stay on this computer'); expect(placeWords({ here: false, by: 'MacBook' })).toContain('Turned on at MacBook'); expect(placeWords({ here: false, by: null })).toContain('patients');
  });
});
