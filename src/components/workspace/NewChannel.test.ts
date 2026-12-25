import { describe, expect, it } from 'vitest';
import type { GitChange } from '../../../shared/types';
import { newChannelKey } from '../shell/Sidebar';
import { changeWord } from './ChangesPanel';
import { agentOptions } from './NewChannel';

const all = { claude: true, codex: true, gemini: true };
describe('who a new channel can be for', () => {
  it('is each agent used here on its own sign-in and each account added for it, then the added agents', () => {
    const labels = agentOptions(all, [{ id: 'p', name: 'Personal' }, { id: 'c', name: 'Client', provider: 'codex' }], 'Work', [{ id: 'aider', name: 'Aider' }]).map((option) => `${option.group}: ${option.label}`);
    expect(labels).toEqual(['Claude Code: Claude Code, Work', 'Claude Code: Claude Code, Personal', expect.stringMatching(/^Codex: Codex, /), 'Codex: Codex, Client', 'Gemini: Gemini', 'Your agents: Aider']);
  });
  it('lists a sign-in that is also an added account once, and leaves out an agent that is off', () => { expect(agentOptions({ ...all, codex: false, gemini: false }, [{ id: 'p', name: 'Work' }], 'Work', []).map((option) => option.choice)).toEqual([{ engine: 'claude', profileId: 'p' }]); });
});
describe('the key for a new channel', () => {
  const key = (patch: object) => ({ key: 'n', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...patch });
  it('is Cmd+N on a Mac and Ctrl+N elsewhere, which a terminal keeps', () => {
    expect(newChannelKey(key({ metaKey: true }), true, true)).toBe(true); expect(newChannelKey(key({ ctrlKey: true }), false, true)).toBe(false);
    expect(newChannelKey(key({ ctrlKey: true }), false, false)).toBe(true); expect(newChannelKey(key({ ctrlKey: true }), true, false)).toBe(false); expect(newChannelKey(key({ ctrlKey: true, shiftKey: true }), false, false)).toBe(false);
  });
});
describe('a changed file’s word', () => {
  const change = (patch: Partial<GitChange>) => ({ path: 'a', untracked: false, worktreeStatus: ' ', indexStatus: ' ', ...patch }) as GitChange;
  it('says what is on disk, else what is staged', () => { expect(changeWord(change({ untracked: true }))).toBe('New file'); expect(changeWord(change({ worktreeStatus: 'M', indexStatus: 'A' }))).toBe('Modified'); expect(changeWord(change({ indexStatus: 'D' }))).toBe('Deleted'); });
});
