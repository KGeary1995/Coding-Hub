import { describe, expect, it } from 'vitest';
import { lessonInstruction, lessonTitle, liveTitles, parseLessons, retiredLessonTitle, skillDraft } from './bot-learning';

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
