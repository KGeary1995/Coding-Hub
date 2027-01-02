import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { lessonContent, lessonInstruction, lessonTitle, MAX_PENDING, parseLessons, retiredLessonTitle, skillDraft, SKILL_STREAK, type BotLearningSummary, type BotLearningView, type LearnedItem, type SkillOffer } from '../../../shared/bot-learning';
import { botMemoryKey, type Bot, type BotSkill, type Routine } from '../../../shared/bots';
import { localDay } from '../../../shared/hub';
import { HubError } from '../cli/engine-adapter';
import { load, save } from '../workbench/local-store';
import { botSkillSchema, type BotStore } from './store';
import { redactSecrets, scanForThreats, screenLearned } from './threats';

/**
 * What each bot learned (docs/bots.md, section 12), in `bots/learning/<bot id>.json`: the switch, the ledger of every
 * change with its before and after, lessons waiting for the person, what was dismissed (by hash, never offered again),
 * and each run's outcome for the skill offer. Trace's own data, written as the run records are (local-store.ts: a temp
 * file renamed, links refused); kept apart from bots.json so a Trace before this one still reads its bots.
 */
const MAX_ENTRIES = 500; const MAX_OUTCOMES = 200; const MAX_DISMISSED = 500; const MAX_SKILLS = 20;
const runRef = z.object({ id: z.uuid(), at: z.iso.datetime() }).strict();
const lesson = z.string().min(1).max(300);
const lessonState = z.object({ noteId: z.uuid().optional(), lessons: z.array(lesson).max(3).optional(), retiredNoteId: z.uuid().optional() }).strict();
const state = z.union([botSkillSchema, lessonState]).nullable();
const entrySchema = z.object({ id: z.uuid(), at: z.iso.datetime(), kind: z.enum(['lesson', 'skill']), action: z.enum(['saved', 'undone', 'dismissed', 'blocked', 'dropped']), routineId: z.uuid(), routine: z.string().max(80), run: runRef.optional(),
  before: state.optional(), after: state.optional(), undoes: z.uuid().optional(), approved: z.boolean().optional(), reason: z.string().max(300).optional(), instruction: z.string().max(64).optional() }).strict();
const proposalSchema = z.object({ id: z.uuid(), at: z.iso.datetime(), routineId: z.uuid(), routine: z.string().max(80), run: runRef, lessons: z.array(lesson).min(1).max(3), hash: z.string().max(64), noteId: z.uuid().optional() }).strict();
const outcomeSchema = z.object({ runId: z.uuid(), routineId: z.uuid(), at: z.iso.datetime(), clean: z.boolean(), instruction: z.string().max(64) }).strict();
const fileSchema = z.object({ on: z.boolean(), entries: z.array(entrySchema).max(MAX_ENTRIES), proposals: z.array(proposalSchema).max(MAX_PENDING), dismissed: z.array(z.string().max(120)).max(MAX_DISMISSED), outcomes: z.array(outcomeSchema).max(MAX_OUTCOMES) }).strict();
type Entry = z.infer<typeof entrySchema>; type LearningFile = z.infer<typeof fileSchema>;
type LessonState = z.infer<typeof lessonState>;
const EMPTY = (): LearningFile => ({ on: true, entries: [], proposals: [], dismissed: [], outcomes: [] });
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
/** A routine's instruction as a hash: a dismissed offer comes back only once the instruction changes. */
export const instructionHash = (routine: Pick<Routine, 'id' | 'instruction'>) => hashOf(`${routine.id}\n${routine.instruction.trim()}`);
const sameSkill = (a: BotSkill, b: BotSkill) => a.name === b.name && a.description === b.description && a.instructions === b.instructions;
const isSkill = (value: unknown): value is BotSkill => Boolean(value && typeof value === 'object' && 'instructions' in value);

/** Writes a memory note (rule 6: a new immutable note each time) and gives its id. */
export interface LearningMemory { write(key: string, title: string, content: string, supersedes?: string): string | void }
export interface LearnedRun { id: string; at: string }

export class BotLearning {
  private root: string;
  constructor(root: string, private store: BotStore, private memory: LearningMemory, private now = () => new Date()) { this.root = path.join(root, 'bots', 'learning'); }
  private read(botId: string): LearningFile { return load(this.root, `${botId}.json`, fileSchema, EMPTY()); }
  private write(botId: string, data: LearningFile) { save(this.root, `${botId}.json`, { ...data, entries: data.entries.slice(-MAX_ENTRIES), dismissed: data.dismissed.slice(-MAX_DISMISSED), outcomes: data.outcomes.slice(-MAX_OUTCOMES) }); }
  private entry(routine: Pick<Routine, 'id' | 'name'>, fields: Omit<Entry, 'id' | 'at' | 'routineId' | 'routine'>): Entry { return { id: randomUUID(), at: this.now().toISOString(), routineId: routine.id, routine: routine.name.slice(0, 80), ...fields }; }
  /** Whether the bot learns from its runs (on unless switched off; off while its file cannot be read, so nothing is lost). */
  on(botId: string): boolean { try { return this.read(botId).on; } catch { return false; } }
  /** The closing instruction for a routine's message, while the bot learns. */
  closing(botId: string, task = false): string | undefined { return this.on(botId) ? lessonInstruction(task) : undefined; }
  remove(botId: string) { try { fs.rmSync(path.join(this.root, `${botId}.json`), { force: true }); } catch { /* A stray file reads as nothing once its bot is gone. */ } }

  /**
   * How a run ended, for the skill offer: clean when it was done with no denied approval and no error. Kept per run (a
   * run told twice counts once), with the routine's instruction as it was.
   */
  outcome(botId: string, routine: Routine, runId: string, clean: boolean) {
    let data: LearningFile; try { data = this.read(botId); } catch { return; }
    const outcomes = data.outcomes.filter((item) => item.runId !== runId);
    outcomes.push({ runId, routineId: routine.id, at: this.now().toISOString(), clean, instruction: instructionHash(routine) });
    try { this.write(botId, { ...data, outcomes }); } catch { /* Not kept: the offer only waits longer. */ }
  }

  /**
   * A run's reply: its `Lesson:` lines (parseLessons), each screened (threats drop it, secrets are masked), then one memory
   * note for the run; from a run with outside input, a proposal for the person instead. Nothing when the bot does not learn.
   */
  fromRun(bot: Bot, routine: Routine, run: LearnedRun, reply: string | null, untrusted: boolean) {
    let data: LearningFile; try { data = this.read(bot.id); } catch { return; }
    const found = parseLessons(reply); if (!data.on || !found.length) return;
    const entries: Entry[] = []; const kept: string[] = [];
    for (const each of found) { const screened = screenLearned(each); if ('blocked' in screened) entries.push(this.entry(routine, { kind: 'lesson', action: 'blocked', run, reason: `Dropped by the safety check: ${screened.blocked.join(', ')}`.slice(0, 300) })); else if (screened.text.trim()) kept.push(screened.text.slice(0, 299)); }
    const proposals = [...data.proposals];
    if (kept.length && untrusted) {
      const hash = hashOf(kept.join('\n'));
      if (data.dismissed.includes(hash) || proposals.some((item) => item.hash === hash)) { /* Dismissed before, or already waiting. */ }
      else if (proposals.length >= MAX_PENDING) entries.push(this.entry(routine, { kind: 'lesson', action: 'dropped', run, reason: `Not kept: ${MAX_PENDING} lessons already wait for you.` }));
      else proposals.push({ id: randomUUID(), at: this.now().toISOString(), routineId: routine.id, routine: routine.name.slice(0, 80), run, lessons: kept, hash });
    } else if (kept.length) {
      const noteId = this.saveNote(bot, routine, run, kept);
      entries.push(noteId ? this.entry(routine, { kind: 'lesson', action: 'saved', run, before: null, after: { noteId, lessons: kept } }) : this.entry(routine, { kind: 'lesson', action: 'dropped', run, reason: 'Not kept: Trace’s memory could not be written.' }));
    }
    try { this.write(bot.id, { ...data, proposals, entries: [...data.entries, ...entries] }); } catch { /* The note, if written, stays in memory. */ }
  }
  private saveNote(bot: Bot, routine: Pick<Routine, 'name'>, run: LearnedRun, lessons: string[]): string | null {
    try { return this.memory.write(botMemoryKey(bot.id), lessonTitle(routine.name, run.at), lessonContent(lessons, routine.name, run.id)) || null; } catch { return null; }
  }

  // ---- The "What it learned" list ----
  view(bot: Bot): BotLearningView {
    const data = this.read(bot.id); const undone = new Set(data.entries.flatMap((item) => item.action === 'undone' && item.undoes ? [item.undoes] : []));
    const items: LearnedItem[] = data.entries.filter((item) => item.action === 'saved').map((item) => {
      const after = item.after; const skill = isSkill(after) ? after : undefined;
      return { id: item.id, kind: item.kind, status: undone.has(item.id) ? 'undone' : 'saved', routineId: item.routineId, routine: item.routine, run: item.run ?? null, at: item.at, text: skill ? skill.instructions : ((after as LessonState | null)?.lessons ?? []).join('\n'), ...(skill ? { skill } : {}) };
    });
    for (const item of data.proposals) items.push({ id: item.id, kind: 'lesson', status: 'pending', routineId: item.routineId, routine: item.routine, run: item.run, at: item.at, text: item.lessons.join('\n') });
    for (const offer of this.offers(bot, data)) { const last = data.outcomes.filter((item) => item.routineId === offer.routineId).at(-1); items.push({ id: `skill:${offer.routineId}`, kind: 'skill', status: 'offered', routineId: offer.routineId, routine: offer.routine, run: last ? { id: last.runId, at: last.at } : null, at: last?.at ?? this.now().toISOString(), text: offer.skill.instructions, skill: offer.skill }); }
    return { on: data.on, items: items.sort((a, b) => b.at.localeCompare(a.at)) };
  }
  /** What the bot's card shows; nothing when the file cannot be read. */
  summary(bot: Bot): BotLearningSummary { try { const data = this.read(bot.id); return { on: data.on, pending: data.proposals.length, offers: this.offers(bot, data) }; } catch { return { on: false, pending: 0, offers: [] }; } }

  /**
   * Skills offered (docs/bots.md, section 12): a routine's last 3 runs, with its instruction as it is now, all done with no
   * denied approval and no error; not dismissed and never saved for this instruction (an undone save counts: the person
   * took it back); while the bot has room for it. Drafted from the instruction and the routine's lessons still in effect,
   * screened as lessons are (a draft that matches a threat pattern is not offered).
   */
  private offers(bot: Bot, data: LearningFile): SkillOffer[] {
    if (!data.on) return [];
    const undone = new Set(data.entries.flatMap((item) => item.action === 'undone' && item.undoes ? [item.undoes] : []));
    const offers: SkillOffer[] = [];
    for (const routine of bot.routines) {
      const hash = instructionHash(routine);
      if (data.dismissed.includes(`skill:${hash}`) || data.entries.some((item) => item.kind === 'skill' && item.action === 'saved' && item.instruction === hash)) continue;
      const recent = data.outcomes.filter((item) => item.routineId === routine.id).slice(-SKILL_STREAK);
      if (recent.length < SKILL_STREAK || !recent.every((item) => item.clean && item.instruction === hash)) continue;
      const lessons = [...new Set(data.entries.filter((item) => item.kind === 'lesson' && item.action === 'saved' && item.routineId === routine.id && !undone.has(item.id)).flatMap((item) => (item.after as LessonState | null)?.lessons ?? []))].slice(-10);
      const draft = skillDraft(bot, routine, lessons);
      if (bot.skills.length >= MAX_SKILLS && !bot.skills.some((skill) => skill.name === draft.name)) continue;
      if (scanForThreats(`${draft.name}\n${draft.description}\n${draft.instructions}`).length) continue;
      offers.push({ routineId: routine.id, routine: routine.name, skill: { ...draft, instructions: redactSecrets(draft.instructions).text } });
    }
    return offers;
  }

  // ---- The person's choices ----
  setOn(bot: Bot, on: boolean) { this.write(bot.id, { ...this.read(bot.id), on }); }
  /** A waiting lesson saved, as a run's would be. */
  approve(bot: Bot, id: string) {
    const data = this.read(bot.id); const proposal = data.proposals.find((item) => item.id === id);
    if (!proposal) throw new HubError('LEARNING_MISSING', 'This lesson is no longer waiting. Refresh the list.');
    const lessons = proposal.lessons.flatMap((each) => { const screened = screenLearned(each); return 'blocked' in screened ? [] : [screened.text]; });
    const routine = { id: proposal.routineId, name: proposal.routine };
    const noteId = proposal.noteId ?? (lessons.length ? this.saveNote(bot, routine, proposal.run, lessons) : null);
    if (lessons.length && !noteId) throw new HubError('LEARNING_MEMORY', 'Trace’s memory could not be written. Check Shared memory in Settings, then try again.');
    // Kept on the lesson at once: if the ledger below is not written, approving again uses this note (notes are immutable), not a second one.
    if (noteId && !proposal.noteId) this.write(bot.id, { ...data, proposals: data.proposals.map((item) => item.id === id ? { ...item, noteId } : item) });
    const entry = noteId ? this.entry(routine, { kind: 'lesson', action: 'saved', run: proposal.run, approved: true, before: null, after: { noteId, lessons } }) : this.entry(routine, { kind: 'lesson', action: 'blocked', run: proposal.run, reason: 'Dropped by the safety check.' });
    this.write(bot.id, { ...data, proposals: data.proposals.filter((item) => item.id !== id), entries: [...data.entries, entry] });
  }
  /** A waiting lesson set aside for good: its hash is kept, so the same lessons are never offered again. */
  dismiss(bot: Bot, id: string) {
    const data = this.read(bot.id); const proposal = data.proposals.find((item) => item.id === id);
    if (!proposal) throw new HubError('LEARNING_MISSING', 'This lesson is no longer waiting. Refresh the list.');
    // The ledger's line takes the lesson's own id, so a Dismiss can be taken back by it (undismiss).
    this.write(bot.id, { ...data, proposals: data.proposals.filter((item) => item.id !== id), dismissed: [...data.dismissed, proposal.hash], entries: [...data.entries, { ...this.entry({ id: proposal.routineId, name: proposal.routine }, { kind: 'lesson', action: 'dismissed', run: proposal.run, before: { lessons: proposal.lessons }, after: null }), id: proposal.id }] });
  }
  /**
   * Takes back a Dismiss (the page's Undo): the lesson waits for the person again, as it was, and its hash is no longer
   * kept, so the same lessons may be offered again. Found by the ledger's line of that Dismiss, which goes with it.
   */
  undismiss(bot: Bot, id: string) {
    const data = this.read(bot.id); if (data.proposals.some((item) => item.id === id)) return;
    const entry = data.entries.find((item) => item.id === id && item.kind === 'lesson' && item.action === 'dismissed');
    const lessons = (entry?.before as LessonState | null | undefined)?.lessons ?? [];
    if (!entry || !entry.run || !lessons.length) throw new HubError('LEARNING_MISSING', 'This lesson can no longer be brought back. Refresh the list.');
    if (data.proposals.length >= MAX_PENDING) throw new HubError('LEARNING_FULL', `${MAX_PENDING} lessons already wait for you, so this one cannot be brought back. Approve or dismiss one first.`);
    const hash = hashOf(lessons.join('\n')); const at = data.dismissed.lastIndexOf(hash);
    this.write(bot.id, { ...data, dismissed: data.dismissed.filter((_item, index) => index !== at), entries: data.entries.filter((item) => item !== entry),
      proposals: [...data.proposals, { id, at: entry.run.at, routineId: entry.routineId, routine: entry.routine, run: entry.run, lessons, hash }] });
  }
  /** A bot's lessons in effect: saved by a run or approved, and not undone since. */
  private live(data: LearningFile): (Entry & { after: LessonState })[] {
    const undone = new Set(data.entries.flatMap((item) => item.action === 'undone' && item.undoes ? [item.undoes] : []));
    return data.entries.filter((item): item is Entry & { after: LessonState } => item.kind === 'lesson' && item.action === 'saved' && !undone.has(item.id) && Boolean((item.after as LessonState | null)?.lessons?.length));
  }
  /**
   * The lessons in effect by the note that holds them, for the bot's prompt: from the list, not the note's text, as a bot
   * can write a note itself and only what is listed was screened. None when the list cannot be read.
   */
  byNote(botId: string): Map<string, string[]> {
    try { return new Map(this.live(this.read(botId)).flatMap(({ after }) => after.noteId ? [[after.noteId, after.lessons!]] : [])); } catch { return new Map(); }
  }
  /** A listed lesson as the prompt may hold it: screened again, as the list can be changed by hand; null when it may not. */
  shown(lesson: string): string | null { const screened = screenLearned(lesson); return 'blocked' in screened ? null : screened.text; }
  /**
   * A copy of a bot takes its lessons in effect (docs/bots.md, section 21): each is written as a NEW memory note under the
   * copy's own key (notes are immutable and belong to one bot), and listed in the copy's ledger as saved. Lessons that
   * wait for the person, were dismissed or were undone stay behind, and so does whether the source learns. How many came.
   */
  copyTo(source: Bot, target: Bot): number {
    let from: LearningFile; try { from = this.read(source.id); } catch { return 0; }
    const entries: Entry[] = [];
    for (const item of this.live(from)) {
      const routine = { id: item.routineId, name: item.routine }; const run = item.run ?? { id: item.id, at: item.at }; const lessons = item.after.lessons!;
      const noteId = this.saveNote(target, routine, run, lessons); if (noteId) entries.push(this.entry(routine, { kind: 'lesson', action: 'saved', run, approved: true, before: null, after: { noteId, lessons } }));
    }
    if (entries.length) { const data = this.read(target.id); this.write(target.id, { ...data, entries: [...data.entries, ...entries] }); }
    return entries.length;
  }
  /**
   * A bot removed for good (docs/bots.md, section 21): each lesson in effect is retired with a new note that supersedes it
   * (memory notes are immutable: nothing is deleted), then its list goes. Never throws: a note that cannot be written is
   * left, and the bot still goes. How many were retired.
   */
  retire(bot: Pick<Bot, 'id' | 'name'>): number {
    let data: LearningFile; try { data = this.read(bot.id); } catch { this.remove(bot.id); return 0; }
    let retired = 0;
    for (const item of this.live(data)) {
      if (!item.after.noteId) continue;
      try { if (this.memory.write(botMemoryKey(bot.id), retiredLessonTitle(lessonTitle(item.routine, item.run?.at ?? item.at)), `Retired on ${localDay(this.now())}: ${bot.name} was removed. The lesson it replaces no longer counts.`, item.after.noteId)) retired += 1; } catch { /* Left in memory: its bot is gone, so no prompt reads it. */ }
    }
    this.remove(bot.id); return retired;
  }
  /**
   * Takes back a saved lesson or skill. A lesson's note is immutable, so a "Retired lesson" note supersedes it (it no
   * longer reaches the prompt: liveTitles). A skill goes back to what it was before (from the ledger), or goes, when it
   * is as it was learned; one changed since is the person's, and is left to them.
   */
  undo(bot: Bot, id: string) {
    const data = this.read(bot.id); const entry = data.entries.find((item) => item.id === id && item.action === 'saved');
    if (!entry) throw new HubError('LEARNING_MISSING', 'This is no longer in the bot’s list. Refresh the list.');
    if (data.entries.some((item) => item.action === 'undone' && item.undoes === id)) throw new HubError('LEARNING_UNDONE', 'This was already undone.');
    const routine = { id: entry.routineId, name: entry.routine };
    if (entry.kind === 'lesson') {
      const after = entry.after as LessonState | null; if (!after?.noteId) throw new HubError('LEARNING_MISSING', 'This lesson’s note is not known, so it cannot be undone here.');
      let retiredNoteId: string | null = null;
      try { retiredNoteId = this.memory.write(botMemoryKey(bot.id), retiredLessonTitle(lessonTitle(entry.routine, entry.run?.at ?? entry.at)), `Undone by the person on ${localDay(this.now())}. The lesson it replaces no longer counts.`, after.noteId) || null; }
      catch (error) { if (error instanceof HubError) throw error; }
      if (!retiredNoteId) throw new HubError('LEARNING_MEMORY', 'Trace’s memory could not be written. Check Shared memory in Settings, then try again.');
      this.write(bot.id, { ...data, entries: [...data.entries, this.entry(routine, { kind: 'lesson', action: 'undone', undoes: id, ...(entry.run ? { run: entry.run } : {}), before: after, after: { retiredNoteId } })] });
      return;
    }
    const learned = isSkill(entry.after) ? entry.after : null; const previous = isSkill(entry.before) ? entry.before : null;
    if (!learned) throw new HubError('LEARNING_MISSING', 'This skill’s saved version is not known, so it cannot be undone here.');
    const current = this.store.bot(bot.id).skills.find((skill) => skill.name === learned.name);
    if (!current || !sameSkill(current, learned)) throw new HubError('LEARNING_CHANGED', 'This skill was changed or removed since it was learned. Change it in the bot’s settings instead.');
    this.store.change(bot.id, (item) => ({ ...item, skills: previous ? item.skills.map((skill) => skill.name === learned.name ? previous : skill) : item.skills.filter((skill) => skill.name !== learned.name) }));
    this.write(bot.id, { ...data, entries: [...data.entries, this.entry(routine, { kind: 'skill', action: 'undone', undoes: id, before: learned, after: previous, ...(entry.instruction ? { instruction: entry.instruction } : {}) })] });
  }
  /**
   * Saves a skill as the person edited it: screened first (a threat or a key in it is refused, with why), added to the
   * bot's skills (replacing one of the same name, within 20), and recorded with the version it replaced. Only the bot's
   * skills change: never its levels, folder, apps or routines.
   */
  saveSkill(bot: Bot, routine: Routine, input: BotSkill) {
    const skill = botSkillSchema.parse(input) as BotSkill; const text = `${skill.name}\n${skill.description}\n${skill.instructions}`;
    const threats = scanForThreats(text); if (threats.length) throw new HubError('LEARNING_UNSAFE', `Trace does not save this skill: it reads like an instruction to take over the agent (${threats.join(', ')}). Change that part, then save.`);
    if (redactSecrets(text).redacted) throw new HubError('LEARNING_SECRET', 'This skill seems to hold a key, token or password. Remove it, then save.');
    const data = this.read(bot.id); const previous = bot.skills.find((item) => item.name === skill.name) ?? null;
    if (!previous && bot.skills.length >= MAX_SKILLS) throw new HubError('SKILL_LIMIT', `A bot keeps up to ${MAX_SKILLS} skills. Remove one in its settings first.`);
    this.store.change(bot.id, (item) => ({ ...item, skills: previous ? item.skills.map((each) => each.name === skill.name ? skill : each) : [...item.skills, skill] }));
    const last = data.outcomes.filter((item) => item.routineId === routine.id).at(-1);
    this.write(bot.id, { ...data, entries: [...data.entries, this.entry(routine, { kind: 'skill', action: 'saved', before: previous, after: skill, instruction: instructionHash(routine), ...(last ? { run: { id: last.runId, at: last.at } } : {}) })] });
  }
  /** A skill offer set aside: not offered again for this routine until its instruction changes. */
  dismissSkill(bot: Bot, routine: Routine) {
    const data = this.read(bot.id); const hash = instructionHash(routine);
    this.write(bot.id, { ...data, dismissed: [...data.dismissed, `skill:${hash}`], entries: [...data.entries, this.entry(routine, { kind: 'skill', action: 'dismissed', instruction: hash })] });
  }
}
