import { describe, expect, it } from 'vitest';
import { channelsThroughUpdate, heldText, heldList, holdsBackup, updateHolds, WORK, type Work } from './update-holds';

const nothing = Object.fromEntries(Object.keys(WORK).map((key) => [key, false])) as Record<Work, boolean>;

describe('what holds an update', () => {
  it('is nothing when no channel and no work does', () => { expect(updateHolds([], nothing)).toBeNull(); });
  it('names the channels here, a starting one as such, each once, and every kind of work', () => {
    const holds = updateHolds([{ name: 'CH2 · Fix login', starting: false }, { name: 'CH3 · Shell', starting: true }, { name: 'CH2 · Fix login', starting: false }], { ...nothing, delivery: true, backup: true })!;
    expect(heldList(holds)).toEqual(['CH2 · Fix login', 'CH3 · Shell (starting)', WORK.delivery, WORK.backup]);
    expect(heldText(holds)).toBe(`The update waits for CH2 · Fix login, CH3 · Shell (starting), ${WORK.delivery} and ${WORK.backup}. Stop each one or let it finish, then try again.`);
    expect(heldText(updateHolds([{ name: 'CH1 · Shell', starting: false }], nothing)!)).toBe('The update waits for CH1 · Shell. Stop it or let it finish, then try again.');
  });
  it('gives another computer or a phone the kinds and how many, never a name', () => {
    const holds = updateHolds([{ name: 'CH2 · Secret plan', starting: false }, { name: 'CH4 · Shell', starting: false }, { name: 'CH5 · Other', starting: true }], { ...nothing, signIn: true })!;
    const text = heldText(holds, 'there'); expect(text).toBe(`The update there waits for 2 channels, 1 channel that is starting and ${WORK.signIn}. Stop each one there or let it finish, then try again.`);
    expect(text).not.toMatch(/CH\d|Secret|Shell|Other/); expect(heldText(holds, 'there', 'restart')).toMatch(/^The restart there waits for 2 channels, /);
  });
  it('has words for each kind of work, none the same', () => {
    const words = Object.keys(WORK).map((key) => heldList(updateHolds([], { ...nothing, [key]: true })!)[0]);
    expect(new Set(words).size).toBe(words.length); for (const word of words) expect(word).toMatch(/\S/);
  });
});

describe('what a backup or restore waits for', () => {
  const { backup: _backup, ...work } = nothing;
  it('is a running automatic check too, which holds no update, and any of the work that does', () => {
    expect(holdsBackup(false, work)).toBe(false); expect(holdsBackup(true, work)).toBe(true); expect(updateHolds([], nothing)).toBeNull();
    for (const kind of Object.keys(work)) expect(holdsBackup(false, { ...work, [kind]: true }), kind).toBe(true);
  });
});

describe('what the question before an update says of channels', () => {
  it('says what goes on and what starts again, only when a channel runs, and never that all must be stopped', () => {
    expect(channelsThroughUpdate(false, true)).toBe('');
    expect(channelsThroughUpdate(true, true)).toMatch(/Keeps running works on through the restart\. Any other chat stops and starts again on its conversation/);
    const kept = channelsThroughUpdate(true, false); expect(kept).toMatch(/Keeps running works on through the restart\.$/); expect(kept).not.toMatch(/must be stopped|starts again/);
  });
});
