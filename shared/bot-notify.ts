import { closingBlock, HANDOFF_LINE, LESSON_LINE, NOTIFY_LINE } from './bot-learning';
import type { BotRunResult } from './bots';
import { validZone, zoneOffset } from './cron';
import { taskSignal } from './task-signal';

/**
 * How bots reach the person (docs/bots.md, section 14): a run may end with one `Notify:` line, Trace adds its own rules (a
 * run that failed, was limited, was not sent, had an approval declined, or a task that ended blocked), and each routine's
 * "Tell me" choice decides what is told. Pure: the host's side is electron/services/bots/notify.ts.
 */
export const NOTIFY_PREFIX = 'Notify:'; export const MAX_NOTIFY_CHARS = 300;
/** important: Notify lines and Trace's own rules; always: every run's summary too; never: nothing. */
export type NotifyPolicy = 'important' | 'always' | 'never';
export const NOTIFY_POLICIES: readonly NotifyPolicy[] = ['important', 'always', 'never'];
export const DEFAULT_NOTIFY: NotifyPolicy = 'important';
export const NOTIFY_WORDS: Record<NotifyPolicy, string> = { important: 'Important things', always: 'Every run', never: 'Never' };
/** One quiet time a day, in a time zone (`HH:MM`; `from` after `to` runs past midnight; equal times mean none). */
export interface QuietHours { from: string; to: string; timezone: string }
export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The closing instruction a routine's message carries, beside the lesson one (a task's goes before its signal line). */
export function notifyInstruction(task = false): string {
  return task ? `If something here needs the person's attention, add one line \`${NOTIFY_PREFIX} <what and why, one sentence>\` just before the last line (TASK COMPLETE or TASK BLOCKED). Otherwise don't.`
    : `If something here needs the person's attention, end with one line \`${NOTIFY_PREFIX} <what and why, one sentence>\`. Otherwise don't.`;
}

/** The reply's `Notify:` line: at most one, from its closing block (with its `Lesson:` lines, either order), the last if there are more; under 300 characters or none. */
export function parseNotify(reply: string | null | undefined): string | null {
  const said = closingBlock(reply).filter((line) => line.kind === 'notify' && line.text).at(-1)?.text ?? null;
  return said && said.length < MAX_NOTIFY_CHARS ? said : null;
}

/** A reply as a summary: its words without the closing block's lines (Lesson, Notify, Handoff) and a task's signal line, on one line. */
export function replySummary(reply: string | null | undefined): string {
  return (reply ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !LESSON_LINE.test(line) && !NOTIFY_LINE.test(line) && !HANDOFF_LINE.test(line) && !taskSignal(line)).join(' ').replace(/\s+/g, ' ').trim();
}

/** A reply as a whole answer (Discord's Post whole answers): its lines kept, without the closing block's lines and a task's signal line. */
export function replyBody(reply: string | null | undefined): string {
  return (reply ?? '').split(/\r?\n/).filter((line) => { const text = line.trim(); return !LESSON_LINE.test(text) && !NOTIFY_LINE.test(text) && !HANDOFF_LINE.test(text) && !taskSignal(text); }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** How a run ended, as far as telling the person goes. `denied`: an approval was declined; `blocked`: a task's TASK BLOCKED reason. */
export interface RunEnd { result: BotRunResult; note: string; reply?: string | null; denied?: boolean; blocked?: string | null }
/**
 * What to tell, in two parts kept apart: `rule`, Trace's own sentence when one of its rules holds; `said`, the run's text
 * (its `Notify:` line, or with `always` its summary), which may come from outside text and is shown and hashed as such.
 */
export interface NotifyMessage { rule: string | null; said: string | null }
/**
 * What to tell the person about a run, or null. Trace's rules first: it failed, was rate limited or was not sent (its
 * record's note), its task is blocked, or an approval was declined; the run's own `Notify:` line then follows as a second
 * sentence, and never replaces the rule. Without a rule: the `Notify:` line, or with `always` the summary of any other
 * finished run. Skipped, missed and waiting runs are not told.
 */
export function notifyMessage(policy: NotifyPolicy, end: RunEnd): NotifyMessage | null {
  if (policy === 'never' || !['done', 'failed', 'limited', 'held'].includes(end.result)) return null;
  const said = parseNotify(end.reply);
  const rule = end.result !== 'done' ? end.note : end.blocked ? `Its task is blocked: ${end.blocked}` : end.denied ? 'An approval it needed was declined, so part of its work did not run.' : null;
  if (rule || said) return { rule, said };
  return policy === 'always' ? { rule: null, said: replySummary(end.reply) || end.note } : null;
}
/** The two parts as one text: the rule as a sentence, then the run's words. */
export const sentence = (text: string) => /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/**
 * Whether `at` falls in quiet hours, on the wall clock of their time zone (zoneOffset, shared/cron.ts), so a
 * daylight-saving change moves them with the clock. Past midnight when `from` is after `to`; none when they are equal.
 */
export function inQuietHours(quiet: QuietHours | null | undefined, at: Date): boolean {
  if (!quiet || !CLOCK_TIME.test(quiet.from) || !CLOCK_TIME.test(quiet.to) || !validZone(quiet.timezone)) return false;
  const wall = new Date(at.getTime() + zoneOffset(at.getTime(), quiet.timezone)); const now = wall.getUTCHours() * 60 + wall.getUTCMinutes();
  const from = minutes(quiet.from); const to = minutes(quiet.to);
  return from === to ? false : from < to ? now >= from && now < to : now >= from || now < to;
}

/**
 * Top-level domains a bare `label.tld` is taken as a link for: the common generic ones and country codes, so `co.uk` and
 * `com.au` are covered by their parts. Left out on purpose, because they are also file extensions a reply names: md, sh,
 * py, pl, rs, ps, so, cc, in, zip and mov (`README.md` and `setup.py` stay as they are). Numbers are never a domain, so
 * versions such as `v1.2` and `1.2.3` stay too, as do `package.json` and `index.ts` (json and ts are not domains).
 */
const BARE_TLDS = 'com|net|org|edu|gov|mil|int|info|biz|io|ai|app|dev|me|co|tv|ly|gg|xyz|site|online|top|link|click|live|shop|store|tech|cloud|page|email|news|blog|club|win|bid|icu|cfd|sbs|lol|fun|pro|uk|us|de|fr|nl|eu|ru|cn|jp|ca|au|ch|se|no|es|br|kr|nz|ie|be|at|dk|fi|pt|cz|hu|ro|ua|tr|mx|ar|za|sg|hk|tw|il';
const BARE_DOMAIN = new RegExp(`(?<![\\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_TLDS})(?![\\w-]|\\.\\w)`, 'gi');
/**
 * Text from a run that read outside text, made safe to show: links become `[link]` (no preview, nothing to tap), bare
 * domains included (`evil.example.com`, `shop.co.uk`), and mentions lose their `@` (so a later Discord channel pings no one).
 */
export function neutralised(text: string): string {
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link]').replace(/\bwww\.\S+/gi, '[link]').replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S*/gi, '[link]')
    .replace(BARE_DOMAIN, '[link]').replace(/<(?:@[!&]?|#)\d+>/g, '').replace(/(^|[^\w])@(?=\w)/g, '$1');
}
