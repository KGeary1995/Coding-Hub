import { createHash } from 'node:crypto';
import { z } from 'zod';
import { inQuietHours, neutralised, sentence, type NotifyMessage, type QuietHours } from '../../../shared/bot-notify';
import { load, save } from '../workbench/local-store';
import { redactSecrets } from './threats';

/**
 * Where a bot's news goes (docs/bots.md, section 14). `quiet`: what quiet hours do to it: `hold` keeps it and sends one
 * "While you were away" when they end (the phone), `drop` leaves it out (desktop notifications), `silent` sends it at once
 * as a silent one (Discord: no push or sound; section 18). `send` answers true when the note reached someone (a phone's
 * push service took it); when no `hold` sink's did, the "While you were away" note goes to the `drop` sinks instead, so
 * nothing held is lost. `routine`, `long` and `summary` are for a `silent` sink: the routine's name, the text at up to
 * 1,800 characters, and whether it is only the run's summary (Every run, no rule and no Notify line).
 */
export interface BotNote { botId: string | null; title: string; body: string; routine?: string; long?: string; summary?: boolean }
export interface NotifySink { quiet: 'hold' | 'drop' | 'silent'; send(note: BotNote, silent?: boolean): boolean | void | Promise<boolean | void> }
/**
 * What one run tells (NotifyMessage: Trace's rule sentence and the run's own words, kept apart). `untrusted`: the run read
 * outside text; `closedAt`: it ran in the runner while Trace was closed, ending then.
 */
export interface BotTell extends Partial<NotifyMessage> { botId: string; routineId: string; title: string; untrusted?: boolean; closedAt?: string; /** For Discord: its routine's name, and whether it is only a summary. */ routine?: string; summary?: boolean }
export type Told = { told: string; held: boolean } | { skipped: 'duplicate' | 'capped' | 'empty' };

const SEEN = 'bot-notify-seen.json'; const PENDING = 'bot-notify-pending.json';
export const SEEN_MS = 20 * 3_600_000; export const PER_BOT = 6; export const PER_HOUR = 20; const HOUR = 3_600_000;
/** What a phone and a desktop notification show of a body. */
export const NOTE_BODY = 200;
export const OUTSIDE_LABEL = '(from a run that read outside text)';
/** What a web address gets of a run's text (send.ts), and how many requests one address takes an hour. */
export const HOOK_BODY = 4000; export const HOOK_PER_HOUR = 60;
/** What a Discord alert carries of a run's text: one message with its routine's name in front. */
export const DISCORD_BODY = 1800;
/**
 * A web address a routine's results go to (docs/bots.md, section 17): one more sink, but not a ping, so quiet hours never
 * hold it; it has its own hourly cap per address and its own entries in the seen file (the person's alerts and an
 * address's requests never stand for each other). `send` answers how the request went.
 */
export interface HookSink { id: string; send(body: string): Promise<{ ok: true } | { ok: false; error: string }> }
export type Posted = { sent: true } | { failed: string } | { skipped: 'duplicate' | 'capped' | 'empty' };
const seenSchema = z.record(z.string().regex(/^[a-f0-9]{64}$/), z.number());
const noteSchema = z.object({ botId: z.uuid().nullable(), title: z.string().max(200), body: z.string().max(NOTE_BODY) }).strict();
const pendingSchema = z.object({ notes: z.array(noteSchema).max(500) }).strict();
const normal = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const clockOf = (iso: string) => { const at = new Date(iso); return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; };

/**
 * A told text as it is shown: Trace's rule as a sentence, then the run's own words; keys and tokens masked
 * (redactSecrets); from a run that read outside text, links and mentions neutralised and the text labelled; from the
 * runner, marked with when it ran. At most 200 characters: the marks kept whole, then the rule, then the run's words.
 */
export function noteBody(tell: Pick<BotTell, 'rule' | 'said' | 'untrusted' | 'closedAt'>, max = NOTE_BODY): string {
  const shown = (text: string | null | undefined) => { if (!text?.trim()) return ''; const masked = redactSecrets(text.replace(/\s+/g, ' ').trim()).text; return tell.untrusted ? neutralised(masked).replace(/\s+/g, ' ').trim() : masked; };
  const marks = [tell.untrusted ? OUTSIDE_LABEL : '', tell.closedAt ? `(while Trace was closed, ${clockOf(tell.closedAt)})` : ''].filter(Boolean).join(' ');
  const room = max - (marks ? marks.length + 1 : 0); const cut = (text: string, space: number) => text.length > space ? `${text.slice(0, Math.max(0, space - 1))}…` : text;
  const rule = shown(tell.rule); const ruled = rule ? cut(sentence(rule), room) : ''; const said = shown(tell.said); const left = room - (ruled ? ruled.length + 1 : 0);
  const text = [ruled, said && left > 1 ? cut(said, left) : ''].filter(Boolean).join(' ');
  return text ? [text, marks].filter(Boolean).join(' ') : '';
}
/**
 * A run's whole answer as Discord gets it (docs/bots.md, section 18): its lines kept, keys masked, and from a run that read
 * outside text links and mentions neutralised and labelled; from the runner, marked with when it ran.
 */
export function fullBody(text: string, tell: Pick<BotTell, 'untrusted' | 'closedAt'>): string {
  const masked = redactSecrets(text.trim()).text; const shown = tell.untrusted ? neutralised(masked) : masked; if (!shown.trim()) return '';
  const marks = [tell.untrusted ? OUTSIDE_LABEL : '', tell.closedAt ? `(while Trace was closed, ${clockOf(tell.closedAt)})` : ''].filter(Boolean).join(' ');
  return marks ? `${shown}\n${marks}` : shown;
}

/**
 * Tells the person what bots have to say: a run's own words once in 20 hours (sha256 of the bot, routine and text, kept in
 * bot-notify-seen.json; under a day, so a daily routine's same report the next day is told whatever its exact time);
 * Trace's rule alerts (failed, limited, held, blocked, declined) every time; at most 6 a bot and 20 in all each clock
 * hour, then one "More updates on the Bots page" and silence until the hour rolls; during quiet hours phone alerts wait
 * in bot-notify-pending.json (so a restart keeps them) and go as one when they end, and desktop notifications are left out.
 */
export class BotNotifier {
  private hour = { start: -1, total: 0, perBot: new Map<string, number>(), over: false };
  /** Each web address's requests this clock hour. */
  private hooks = { start: -1, counts: new Map<string, number>() };
  constructor(private root: string, private sinks: NotifySink[], private quiet: () => QuietHours | null, private now = () => new Date()) {}

  /**
   * The seen file's key for what a tell says (`scope`: a web address's id, kept apart from the person's), and the file as
   * it is now. Trace's rule and the run's words are hashed apart, so a run's copy of a rule sentence never stands for the
   * real alert.
   */
  private seenFor(tell: BotTell, at: number, scope = ''): { key: string; seen: Record<string, number> } {
    const key = createHash('sha256').update(`${scope ? `hook:${scope}\n` : ''}${tell.botId}\n${tell.routineId}\nrule:${normal(tell.rule ?? '')}\nrun:${normal(tell.said ?? '')}`).digest('hex');
    let seen: Record<string, number> = {}; try { seen = load(this.root, SEEN, seenSchema, {}); } catch { /* Unreadable: started again. */ }
    // A clock set back leaves entries in its future: kept, but none expires later than now plus the window (dated now at most).
    for (const [hash, when] of Object.entries(seen)) { if (at - when > SEEN_MS) delete seen[hash]; else if (when > at) seen[hash] = at; }
    return { key, seen };
  }
  tell(tell: BotTell): Told {
    const body = noteBody(tell); if (!body) return { skipped: 'empty' };
    const at = this.now().getTime(); const { key, seen } = this.seenFor(tell, at);
    // A rule alert is never a duplicate: each failure, hold, block or declined approval is its own (the caps still hold).
    const deduped = !tell.rule;
    if (deduped && seen[key]) return { skipped: 'duplicate' };
    const hour = Math.floor(at / HOUR); if (hour !== this.hour.start) this.hour = { start: hour, total: 0, perBot: new Map(), over: false };
    const count = this.hour.perBot.get(tell.botId) ?? 0;
    if (this.hour.total >= PER_HOUR || count >= PER_BOT) {
      if (!this.hour.over) { this.hour.over = true; this.deliver({ botId: null, title: 'More updates on the Bots page', body: 'Bots have more to tell you this hour. Trace waits until the hour is over before it tells you more.' }); }
      return { skipped: 'capped' };
    }
    this.hour.total++; this.hour.perBot.set(tell.botId, count + 1);
    if (deduped) { seen[key] = at; try { save(this.root, SEEN, seen); } catch { /* Told; a repeat may be told again. */ } }
    return { told: body, held: this.deliver({ botId: tell.botId, title: tell.title.slice(0, 200), body, ...(tell.routine ? { routine: tell.routine, long: noteBody(tell, DISCORD_BODY), ...(tell.summary ? { summary: true } : {}) } : {}) }) };
  }

  /**
   * A run's text to a web address: up to 4,000 characters, masked and labelled as the person's alerts are; the same words
   * once in 20 hours and a rule alert every time, as for the person; at most 60 an hour per address; never held for quiet
   * hours. Marked seen only once it was sent, so a failed request may go with the next run that says the same.
   */
  async post(tell: BotTell, sink: HookSink): Promise<Posted> {
    const body = noteBody(tell, HOOK_BODY); if (!body) return { skipped: 'empty' };
    const at = this.now().getTime(); const { key, seen } = this.seenFor(tell, at, sink.id); const deduped = !tell.rule;
    if (deduped && seen[key]) return { skipped: 'duplicate' };
    const hour = Math.floor(at / HOUR); if (hour !== this.hooks.start) this.hooks = { start: hour, counts: new Map() };
    const count = this.hooks.counts.get(sink.id) ?? 0; if (count >= HOOK_PER_HOUR) return { skipped: 'capped' }; this.hooks.counts.set(sink.id, count + 1);
    const result = await sink.send(body).catch(() => ({ ok: false as const, error: 'the request could not be made' }));
    if (!result.ok) return { failed: result.error };
    if (deduped) { const { seen: now } = this.seenFor(tell, this.now().getTime(), sink.id); now[key] = at; try { save(this.root, SEEN, now); } catch { /* Sent; a repeat may be sent again. */ } }
    return { sent: true };
  }

  /** To every sink, or during quiet hours held for the phone, left out of the desktop and sent silently to Discord. Whether it was held. */
  private deliver(note: BotNote): boolean {
    const quiet = inQuietHours(this.quiet(), this.now());
    for (const sink of this.sinks) if (!quiet || sink.quiet === 'silent') { try { void Promise.resolve(sink.send(note, quiet)).catch(() => {}); } catch { /* One sink failing leaves the others. */ } }
    if (!quiet || !this.sinks.some((sink) => sink.quiet === 'hold')) return false;
    // What waits is the phone's note: the title and its 200 characters.
    try { save(this.root, PENDING, { notes: [...this.pending(), { botId: note.botId, title: note.title, body: note.body }].slice(-500) }); }
    catch { for (const sink of this.sinks) if (sink.quiet === 'hold') { try { void Promise.resolve(sink.send(note)).catch(() => {}); } catch { /* As above. */ } } return false; }
    return true;
  }
  /** What waits out quiet hours; an unreadable file counts as empty (as the seen file does), and the next save replaces it. */
  private pending(): BotNote[] { try { return load(this.root, PENDING, pendingSchema, { notes: [] }).notes; } catch { return []; } }

  /**
   * At the clock's tick: once quiet hours are over, what waited goes as one "While you were away: N updates", to the
   * phone; when no phone took it (none paired with alerts on, Phone access off, the push service failing), to the desktop.
   */
  async flush() {
    if (inQuietHours(this.quiet(), this.now())) return;
    let readable = true; let notes: BotNote[] = [];
    try { notes = load(this.root, PENDING, pendingSchema, { notes: [] }).notes; } catch { readable = false; }
    // An unreadable file is replaced with an empty one, so it never blocks what waits after it.
    if (!readable) { try { save(this.root, PENDING, { notes: [] }); } catch { /* Tried again at the next tick. */ } return; }
    if (!notes.length) return;
    // Emptied first: a note is never told twice, even if a sink throws.
    try { save(this.root, PENDING, { notes: [] }); } catch { return; }
    const bots = new Set(notes.map((note) => note.botId));
    const note: BotNote = notes.length === 1 ? notes[0] : { botId: bots.size === 1 ? notes[0].botId : null, title: `While you were away: ${notes.length} updates`, body: notes.map((item) => item.title).filter((title, index, all) => all.indexOf(title) === index).join('; ').slice(0, NOTE_BODY) };
    const send = async (sink: NotifySink) => { try { return await sink.send(note) === true; } catch { return false; } };
    const reached = await Promise.all(this.sinks.filter((sink) => sink.quiet === 'hold').map(send));
    if (!reached.some(Boolean)) await Promise.all(this.sinks.filter((sink) => sink.quiet === 'drop').map(send));
  }
}
