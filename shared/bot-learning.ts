import type { BotSkill } from './bots';
import { localDay, type MemoryNote } from './hub';
import { taskSignal } from './task-signal';

/**
 * What bots learn from their runs (docs/bots.md, section 12): up to 3 `Lesson:` lines at the end of a run's reply, saved
 * as one memory note per run, and a skill offered after 3 clean runs of a routine. Modelled on Hermes Agent's background
 * review (agent/background_review.py), without its extra model call: the run itself is asked for its lessons.
 */
export const LESSON_PREFIX = 'Lesson:'; export const MAX_LESSONS = 3; export const MAX_LESSON_CHARS = 300;
/** Lessons from runs with outside input wait for the person, at most this many per bot. */
export const MAX_PENDING = 10;
/** Clean runs in a row of one routine before its skill is offered. */
export const SKILL_STREAK = 3;
export const RETIRED_LESSON_PREFIX = 'Retired lesson: ';

/**
 * The closing instruction a routine's message ends with. Hermes' "do not capture" list, adapted: what turns into a rule
 * the agent cites against itself after the cause is gone (environment failures, "X is broken", one-off stories, failed
 * attempts dressed up as a method). `task`: a task's reply must end with its signal line, so the lessons go before it.
 */
export function lessonInstruction(task = false): string {
  return `${task ? 'Just before the last line of your reply (TASK COMPLETE or TASK BLOCKED), you may add' : 'You may end your reply with'} at most ${MAX_LESSONS} lines that start with "${LESSON_PREFIX}", each under ${MAX_LESSON_CHARS} characters: something this run showed that will help the next run of this routine (a result you checked, a correction, a step that worked). Each must rest on something that happened in this run. Never a missing tool, a setup or sign-in problem, or an error that went away; never "this tool is broken"; never the story of this one run; never attempts that failed, written up as a method. No lesson is better than a guess.`;
}

export const LESSON_LINE = /^(?:[-*•]\s+)?(?:\*\*|__)?lesson:(?:\*\*|__)?\s*(.*?)(?:\*\*|__)?\s*$/i;
/** A `Notify:` line (shared/bot-notify.ts, docs/bots.md section 14): it shares the closing block with the lessons, before or after them. */
export const NOTIFY_LINE = /^(?:[-*•]\s+)?(?:\*\*|__)?notify:(?:\*\*|__)?\s*(.*?)(?:\*\*|__)?\s*$/i;
/** A `Handoff:` line (shared/bot-handoff.ts, docs/bots.md section 16): a job for another bot, in the same closing block. */
export const HANDOFF_LINE = /^(?:[-*•]\s+)?(?:\*\*|__)?handoff:(?:\*\*|__)?\s*(.*?)(?:\*\*|__)?\s*$/i;
type Closing = 'lesson' | 'notify' | 'handoff';
const CLOSING_LINES: readonly (readonly [Closing, RegExp])[] = [['lesson', LESSON_LINE], ['notify', NOTIFY_LINE], ['handoff', HANDOFF_LINE]];
/**
 * A reply's closing block: the `Lesson:`, `Notify:` and `Handoff:` lines that end it, in order, in any order, blank lines
 * between them passed over (and a task's signal line and blank lines after them), so a line quoted mid-reply never counts.
 */
export function closingBlock(reply: string | null | undefined): { kind: Closing; text: string }[] {
  if (!reply) return [];
  const lines = reply.split(/\r?\n/); let at = lines.length - 1;
  const blank = () => { while (at >= 0 && !lines[at].trim()) at--; };
  blank(); if (at >= 0 && taskSignal(lines[at])) { at--; blank(); }
  const found: { kind: Closing; text: string }[] = [];
  for (; at >= 0; at--) {
    const line = lines[at].trim(); if (!line) continue;
    const hit = CLOSING_LINES.map(([kind, pattern]) => [kind, pattern.exec(line)] as const).find(([, match]) => match); if (!hit) break;
    found.unshift({ kind: hit[0], text: hit[1]![1].replace(/\s+/g, ' ').trim() });
  }
  return found;
}
/**
 * The lessons at the end of a reply: the `Lesson:` lines of its closing block (a `Notify:` line among them is passed over).
 * At most 3, in order; a line over 300 characters, or empty, is dropped rather than cut, and repeats count once.
 */
export function parseLessons(reply: string | null | undefined): string[] {
  const kept: string[] = [];
  for (const { kind, text: lesson } of closingBlock(reply)) if (kind === 'lesson' && lesson && lesson.length < MAX_LESSON_CHARS && !kept.includes(lesson)) kept.push(lesson);
  return kept.slice(0, MAX_LESSONS);
}

/** A run's day on this computer, as the person reads it: the timestamp's own date is UTC's, so an evening run read as tomorrow. */
const runDay = (at: string) => { const date = new Date(at); return Number.isNaN(date.getTime()) ? at.slice(0, 10) : localDay(date); };
/** A lesson note's title: `Lesson: <routine> <date>` (the date as the run's on this computer, YYYY-MM-DD). */
export const lessonTitle = (routine: string, at: string) => `Lesson: ${routine.replace(/\s+/g, ' ').trim()} ${runDay(at)}`.slice(0, 200);
export const lessonContent = (lessons: string[], routine: string, runId: string) => `${lessons.map((lesson) => `- ${lesson}`).join('\n')}\n\nLearned from a run of the routine “${routine}” (run ${runId}).`;
/** The note that retires a lesson (it supersedes it): memory notes are immutable, so an undo is a new note. */
export const retiredLessonTitle = (title: string) => (RETIRED_LESSON_PREFIX + title).slice(0, 200);

/**
 * The titles that still count, newest first: a note another note supersedes (a revision, a retired lesson) and the
 * retiring notes themselves are left out, so an undone lesson no longer reaches the bot's prompt.
 */
export function liveTitles(notes: Pick<MemoryNote, 'id' | 'title' | 'createdAt' | 'supersedes'>[]): string[] {
  const replaced = new Set(notes.flatMap((note) => note.supersedes ? [note.supersedes] : []));
  return notes.filter((note) => !replaced.has(note.id) && !note.title.startsWith(RETIRED_LESSON_PREFIX)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((note) => note.title);
}

/** A skill drafted from a routine (no model call): its instruction, then what its runs taught, for the person to edit. */
export function skillDraft(bot: { name: string }, routine: { name: string; instruction: string }, lessons: string[]): BotSkill {
  const taught = lessons.length ? `\n\nWhat earlier runs taught:\n${lessons.map((lesson) => `- ${lesson}`).join('\n')}` : '';
  return { name: routine.name.slice(0, 80), description: `How ${bot.name} does “${routine.name}”.`.slice(0, 500), instructions: `${routine.instruction.trim()}${taught}`.slice(0, 20_000) };
}

export type LearnedKind = 'lesson' | 'skill';
/**
 * One line of a bot's "What it learned" list. saved: a lesson note or a skill in effect (Undo); pending: lessons from a
 * run with outside input, waiting for the person (Approve, Dismiss); offered: a skill drafted after clean runs (Save,
 * Dismiss); undone: taken back (kept in the list, as the ledger keeps it).
 */
export interface LearnedItem { id: string; kind: LearnedKind; status: 'saved' | 'pending' | 'offered' | 'undone'; routineId: string; routine: string; run: { id: string; at: string } | null; at: string; text: string; skill?: BotSkill }
export interface SkillOffer { routineId: string; routine: string; skill: BotSkill }
export interface BotLearningView { on: boolean; items: LearnedItem[] }
/** What the Bots page's roster shows of a bot's learning: whether it learns, the lessons waiting, and skills offered. */
export interface BotLearningSummary { on: boolean; pending: number; offers: SkillOffer[] }
export type BotLearningRequest =
  | { action: 'bot-learning'; botId: string }
  | { action: 'bot-learning-switch'; botId: string; on: boolean }
  | { action: 'bot-learning-approve'; botId: string; id: string }
  | { action: 'bot-learning-dismiss'; botId: string; id: string }
  /** Takes back a Dismiss: the lesson waits for the person again (`id`: the lesson's, as it was dismissed). */
  | { action: 'bot-learning-undismiss'; botId: string; id: string }
  | { action: 'bot-learning-undo'; botId: string; id: string }
  | { action: 'bot-skill-save'; botId: string; routineId: string; skill: BotSkill }
  | { action: 'bot-skill-dismiss'; botId: string; routineId: string };
