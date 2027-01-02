import { fenced, LESSONS_HEAD, type BotSkill } from './bots';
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
 * Characters a bot's notes take in its prompt at most, titles and lessons together (about 15 lessons of usual length). The
 * 20 titles alone could take 4,060 before lessons were shown, so this adds little to what already had to fit: a Codex
 * bot's prompt is an argument, Windows' whole command line holds 32,767, and a custom agent gets it with every routine.
 */
export const MEMORY_IN_PROMPT = 5_000;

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
 * The notes that still count, newest first: a note another note supersedes (a revision, a retired lesson) and the
 * retiring notes themselves are left out, so an undone lesson no longer reaches the bot's prompt.
 */
export function liveNotes(notes: Pick<MemoryNote, 'id' | 'title' | 'createdAt' | 'supersedes'>[]): LiveNote[] {
  const replaced = new Set(notes.flatMap((note) => note.supersedes ? [note.supersedes] : []));
  return notes.filter((note) => !replaced.has(note.id) && !note.title.startsWith(RETIRED_LESSON_PREFIX)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(({ id, title }) => ({ id, title }));
}
export interface LiveNote { id: string; title: string }
export const liveTitles = (notes: Parameters<typeof liveNotes>[0]) => liveNotes(notes).map((note) => note.title);

/**
 * The first of these lessons (newest first) that fit in `room` characters with their heading, each once, whole and on one
 * line, made as harmless as outside text (`fenced`): a custom agent reads them in a message, where an at sign can open a file.
 * `screen` gives a lesson as it may be shown, or null; it is asked only of those there is room to look at.
 */
export function lessonsThatFit(lessons: readonly string[], room: number, screen: (lesson: string) => string | null = (lesson) => lesson): string[] {
  const kept: string[] = []; let left = room - LESSONS_HEAD.length - 2;
  for (const text of new Set(lessons)) {
    if (left <= 0) break; const lesson = fenced((screen(text) ?? '').replace(/\s+/g, ' ').trim()); if (!lesson || kept.includes(lesson)) continue;
    left -= lesson.length + 3; if (left < 0) break; kept.push(lesson);
  }
  return kept;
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
/** A bot's list as a phone or a linked computer is sent it: the newest this many entries. */
export const LEARNED_ON_PHONE = 20;
/** What the list is drawn from, on every screen: a phone and a linked computer are sent no ids, and no skill's text. */
export type LearnedLook = Pick<LearnedItem, 'kind' | 'status' | 'routine' | 'at'> & { id?: string; routineId?: string; text?: string; skill?: { name: string } };
/** An entry's lessons, as its run wrote them: up to 3 lines. */
export const lessonLines = (text: string | undefined) => (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
/** Lessons shown before the parts by routine, in entries. */
const NEWEST = 3;
export interface LearnedParts<T> { /** What the person decides: never folded. */ waiting: T[]; /** Lessons in effect, counted as written, and the routines they are from. */ lessons: number; routines: number; newest: T[]; /** The rest, a part for each routine, the one with the newest first. */ groups: { key: string; name: string; lessons: number; items: T[] }[]; skills: T[]; undone: T[] }
/** The list in the parts every screen draws (docs/bots.md, section 12.2), each newest first. Only how it is shown: nothing is merged or left out. */
export function learnedParts<T extends LearnedLook>(items: readonly T[]): LearnedParts<T> {
  const all = [...items].sort((a, b) => b.at.localeCompare(a.at)); const saved = all.filter((item) => item.kind === 'lesson' && item.status === 'saved'); const keyOf = (item: T) => item.routineId ?? item.routine;
  const count = (list: readonly T[]) => list.reduce((sum, item) => sum + lessonLines(item.text).length, 0); const rest = saved.slice(NEWEST);
  return { waiting: all.filter((item) => item.status === 'pending' || item.status === 'offered'), lessons: count(saved), routines: new Set(saved.map(keyOf)).size, newest: saved.slice(0, NEWEST),
    // A renamed routine's entries keep the name they had: its newest one names the part.
    groups: [...new Set(rest.map(keyOf))].map((key) => { const own = rest.filter((item) => keyOf(item) === key); return { key, name: saved.find((item) => keyOf(item) === key)!.routine, lessons: count(own), items: own }; }),
    skills: all.filter((item) => item.kind === 'skill' && item.status === 'saved'), undone: all.filter((item) => item.status === 'undone') };
}
/** "69 lessons from 2 routines, the newest today"; '' for none. `cut`: only the newest entries were sent here, so the count is theirs. */
export function lessonsWords(parts: Pick<LearnedParts<LearnedLook>, 'lessons' | 'routines' | 'newest'>, now = new Date(), cut = false): string {
  const { lessons, routines } = parts; if (!lessons) return ''; const at = new Date(parts.newest[0].at); const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = Number.isNaN(at.getTime()) ? '' : localDay(at) === localDay(now) ? 'today' : localDay(at) === localDay(before) ? 'yesterday' : `on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })}`;
  return `${cut ? `In the newest ${LEARNED_ON_PHONE} entries: ` : ''}${lessons === 1 ? `1 lesson${day && `, learned ${day}`}` : `${lessons} lessons from ${routines} ${routines === 1 ? 'routine' : 'routines'}${day && `, the newest ${day}`}`}`;
}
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
