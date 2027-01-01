import { describe, expect, it } from 'vitest';
import { learnedParts, lessonInstruction, lessonLines, lessonsWords, lessonTitle, liveTitles, parseLessons, retiredLessonTitle, skillDraft, type LearnedLook } from './bot-learning';

describe('the list of what a bot learned, in parts', () => {
  const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString();
  const one = (id: string, day: number, change: Partial<LearnedLook> = {}): LearnedLook => ({ id, kind: 'lesson', status: 'saved', routineId: 'r1', routine: 'Review a pull request', at: at(day), text: 'One.', ...change });
  const ids = (items: readonly LearnedLook[]) => items.map((item) => item.id);

  it('counts lessons as written, not entries, and keeps the newest three entries apart from the rest, a part for each routine', () => {
    const parts = learnedParts([one('a', 1, { text: 'One.\nTwo.\n\nThree.' }), one('b', 6), one('c', 3, { routineId: 'r2', routine: 'Triage' }), one('d', 5), one('e', 4, { text: 'One.\nTwo.' }), one('f', 2)]);
    expect(parts.lessons).toBe(9); expect(parts.routines).toBe(2); expect(ids(parts.newest)).toEqual(['b', 'd', 'e']);
    expect(parts.groups.map((group) => [group.name, group.lessons, ids(group.items)])).toEqual([['Triage', 1, ['c']], ['Review a pull request', 4, ['f', 'a']]]);
  });
  it('never folds what waits for the person, and keeps undone ones and skills out of the lessons', () => {
    const parts = learnedParts([...Array.from({ length: 6 }, (_, index) => one(`s${index}`, 20 + index)), one('p', 1, { status: 'pending' }), one('o', 2, { kind: 'skill', status: 'offered' }), one('k', 3, { kind: 'skill' }), one('u', 4, { status: 'undone', text: 'One.\nTwo.' }), one('v', 5, { kind: 'skill', status: 'undone' })]);
    expect(ids(parts.waiting)).toEqual(['o', 'p']); expect(ids(parts.skills)).toEqual(['k']); expect(ids(parts.undone)).toEqual(['v', 'u']); expect(parts.lessons).toBe(6); expect([...parts.newest, ...parts.groups.flatMap((group) => group.items)]).toHaveLength(6);
  });
  it('takes a renamed routine for one, by its newest name, and goes by the name where no id is sent', () => {
    const items = [one('a', 9), one('b', 8), one('c', 7), one('d', 6, { routine: 'New name' }), one('e', 5, { routine: 'Old name' })];
    expect(learnedParts(items).groups.map((group) => group.name)).toEqual(['Review a pull request']); expect(learnedParts(items.map(({ id: _id, routineId: _routine, ...item }) => item)).groups.map((group) => group.name)).toEqual(['New name', 'Old name']);
  });
  it('says how many there are and when the newest came', () => {
    const now = new Date(2026, 11, 15, 0, 5); const words = (items: LearnedLook[], cut = false) => lessonsWords(learnedParts(items), now, cut);
    expect(words([one('a', 15, { at: at(15, 0) }), one('b', 2, { routineId: 'r2', text: 'One.\nTwo.' })])).toBe('3 lessons from 2 routines, the newest today');
    expect(words([one('a', 14, { at: at(14, 23) }), one('b', 2)])).toBe('2 lessons from 1 routine, the newest yesterday'); expect(words([one('a', 3), one('b', 2)])).toMatch(/^2 lessons from 1 routine, the newest on .*3/);
    expect(words([one('a', 15, { at: at(15, 0) })])).toBe('1 lesson, learned today'); expect(words([one('a', 1, { at: 'not a time' })])).toBe('1 lesson'); expect(words([one('p', 1, { status: 'pending' })])).toBe('');
    expect(words([one('a', 15, { at: at(15, 0) }), one('b', 2)], true)).toBe('In the newest 20 entries: 2 lessons from 1 routine, the newest today');
  });
  it('reads a lesson’s lines', () => { expect(lessonLines(' One. \n\n Two.')).toEqual(['One.', 'Two.']); expect(lessonLines(undefined)).toEqual([]); });
});

describe('lessons from a run', () => {
  it('asks for at most 3 grounded lessons, with Hermes’ do-not-capture list, before a task’s signal line', () => {
    const chat = lessonInstruction();
    expect(chat).toMatch(/^You may end your reply with at most 3 lines that start with "Lesson:", each under 300 characters/);
    expect(chat).toContain('must rest on something that happened in this run');
    for (const never of ['a missing tool, a setup or sign-in problem, or an error that went away', '"this tool is broken"', 'the story of this one run', 'attempts that failed, written up as a method']) expect(chat).toContain(never);
    expect(lessonInstruction(true)).toMatch(/^Just before the last line of your reply \(TASK COMPLETE or TASK BLOCKED\)/);
  });

  it('reads only the Lesson lines that end the reply, at most 3, each under 300 characters', () => {
    expect(parseLessons('Board is green.\n\nLesson: CI takes 12 minutes on main; wait for it before tagging.\nLesson: The release notes need the version in the title.')).toEqual(['CI takes 12 minutes on main; wait for it before tagging.', 'The release notes need the version in the title.']);
    // A lesson quoted mid-reply is not one: only the trailing run counts.
    expect(parseLessons('Lesson: quoted from the issue.\nThe board is green.')).toEqual([]);
    expect(parseLessons('Done.\n- **Lesson:** Bold and listed.\n* lesson:   spaced   out  ')).toEqual(['Bold and listed.', 'spaced out']);
    expect(parseLessons(['Done.', 'Lesson: one', 'Lesson: two', 'Lesson: three', 'Lesson: four'].join('\n'))).toEqual(['one', 'two', 'three']);
    expect(parseLessons(`Done.\nLesson: ${'x'.repeat(300)}\nLesson: kept`)).toEqual(['kept']);
    expect(parseLessons('Done.\nLesson: same\nLesson: same\nLesson:')).toEqual(['same']);
    expect(parseLessons(null)).toEqual([]); expect(parseLessons('No lessons here.')).toEqual([]);
  });

  it('passes over a task’s signal line and blank lines after the lessons', () => {
    expect(parseLessons('Changed package.json.\nLesson: npm ci needs Node 22.18.\n\nTASK COMPLETE\n\n')).toEqual(['npm ci needs Node 22.18.']);
    expect(parseLessons('Lesson: before a block\nTASK BLOCKED: I need the token.')).toEqual(['before a block']);
  });

  it('titles a lesson note by routine and date, and leaves retired and superseded notes out of the titles', () => {
    const title = lessonTitle('Morning  check', new Date(2026, 11, 7, 13).toISOString()); expect(title).toBe('Lesson: Morning check 2026-12-07');
    // The day is this computer's, not UTC's: a run late in the evening, or just after midnight, keeps its own date.
    expect(lessonTitle('Standup', new Date(2026, 11, 14, 23, 30).toISOString())).toBe('Lesson: Standup 2026-12-14');
    expect(lessonTitle('Standup', new Date(2026, 11, 14, 0, 30).toISOString())).toBe('Lesson: Standup 2026-12-14');
    expect(lessonTitle('Standup', 'not a time')).toBe('Lesson: Standup not a time');
    const notes = [
      { id: 'a', title, createdAt: '2026-12-07T13:01:00Z' },
      { id: 'b', title: 'Routine "Morning check" 2026-12-07 13:01', createdAt: '2026-12-07T13:02:00Z' },
      { id: 'c', title: retiredLessonTitle(title), createdAt: '2026-12-07T14:00:00Z', supersedes: 'a' },
      { id: 'd', title: 'Lesson: Morning check 2026-12-08', createdAt: '2026-12-08T13:01:00Z' },
    ];
    expect(liveTitles(notes)).toEqual(['Lesson: Morning check 2026-12-08', 'Routine "Morning check" 2026-12-07 13:01']);
  });

  it('drafts a skill from the routine’s instruction and its lessons, with no model call', () => {
    expect(skillDraft({ name: 'Ops' }, { name: 'Morning check', instruction: ' Check the board. ' }, ['Wait for CI.'])).toEqual({ name: 'Morning check', description: 'How Ops does “Morning check”.', instructions: 'Check the board.\n\nWhat earlier runs taught:\n- Wait for CI.' });
    expect(skillDraft({ name: 'Ops' }, { name: 'Morning check', instruction: 'Check the board.' }, []).instructions).toBe('Check the board.');
  });
});
